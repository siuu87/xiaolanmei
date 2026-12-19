/**
 * 夜航船船票（2026-12-16）后端单测：临时库，不碰 data/blueberry.db。
 * 跑法（在 后端 目录）：
 *   node node_modules/tsx/dist/cli.mjs --test tests/nightferry.test.ts
 *
 * 覆盖：
 * - ticket_invitations.source_ticket_id 旧库迁移（临时库会走 CREATE TABLE + PRAGMA/ALTER 幂等路径）；
 * - GET/PATCH /api/tickets/invitations/:id（路由不被 /tickets/:id 抢占、错误字段、空字段、非 pending、404）；
 * - sourceTicketId 只落真实票根、不存在→null、复用 pending 不重写、换一个（regenerate/swap）继承；
 * - updateInvitation 字段白名单/trim/上限/回退/不改状态与时间；
 * - pendingInvitationBlock 文案、来源、截断与指令；无 pending 为空串；
 * - 工具：invite_ticket 写 ctx.ticketId、revise_invitation 原地改、withdraw_invitation 收回且 72h 冷却照旧；
 * - 长对话工具过滤：ticketMode 与普通模式下 invite/revise/withdraw 均可见；
 * - chat.ts 接线静态检查（pending block 注入两处聊天、runTool 传 ticketId）。
 */
import './_setup.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Fastify from 'fastify';
import { eq } from 'drizzle-orm';
import { ticketRoutes } from '../src/routes/tickets.js';
import { filterBuiltinTools } from '../src/routes/chat.js';
import { initDatabase, db } from '../src/db/client.js';
import { tickets, ticketInvitations, ticketMessages } from '../src/db/schema.js';
import {
  INVITATION_FIELDS,
  createInvitation,
  declineInvitation,
  invitationById,
  invitationPending,
  pendingInvitationBlock,
  updateInvitation,
} from '../src/services/ticketFlow.js';
import { runTool } from '../src/services/toolRunner.js';
import { now } from '../src/utils/id.js';
import {
  builtinToolDef,
  getBuiltinTool,
  hasBuiltinTool,
  listBuiltinTools,
} from '../src/tools/registry.js';

type App = Awaited<ReturnType<typeof buildApp>>;

async function buildApp() {
  initDatabase();
  const app = Fastify();
  await app.register(ticketRoutes, { prefix: '/api' });
  await app.ready();
  return app;
}

let app: App;
before(async () => {
  app = await buildApp();
});

/** 清空临时库里与船票相关的三张表（每个用例独立配额/冷却状态） */
function reset(): void {
  db.delete(ticketInvitations).run();
  db.delete(ticketMessages).run();
  db.delete(tickets).run();
}

async function makeTicket(title = '雨停之前'): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/tickets', payload: { title } });
  assert.equal(res.statusCode, 201);
  return res.json().id as string;
}

/** 一份完整的船票内容（各字段都填，方便断言“没传的字段不动”） */
const fullInvite = {
  title: '雨停之前',
  worldview: '现代都市 · 雨夜旧书店',
  category: '都市',
  charName: '小蓝莓',
  userName: '我',
  charIdentity: '旧书店老板，克制，话少，记得你每次来躲雨的样子。',
  userIdentity: '下班路过的人，嘴硬，先动心。',
  opening: '雨夜，旧书店快打烊，你推门进来，带进一身潮气。',
  hook: '雨好像没有要停的意思。',
  reason: '想看看这次我们会走到哪里',
};

const postInvite = (payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/api/tickets/invitations', payload });

const getInvite = (id: string) =>
  app.inject({ method: 'GET', url: `/api/tickets/invitations/${encodeURIComponent(id)}` });

const patchInvite = (id: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'PATCH', url: `/api/tickets/invitations/${encodeURIComponent(id)}`, payload });

after(async () => {
  try {
    await app.close();
  } catch {
    /* ignore */
  }
  try {
    (db.$client as unknown as { close?: () => void }).close?.();
  } catch {
    /* ignore */
  }
  const dbPath = process.env.DATABASE_PATH;
  if (dbPath) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(dbPath + suffix);
      } catch {
        /* 文件可能不存在或仍被占用；临时目录，尽力而为 */
      }
    }
  }
});

/* ------------------------------ HTTP：详情 / 修改 ------------------------------ */

test('GET/PATCH /api/tickets/invitations/:id：路由不被 /tickets/:id 抢占，可原地改并读回', async () => {
  reset();
  const ticketA = await makeTicket('雨停之前');

  // 1) 开拍页创建（source=page），不带 sourceTicketId → null
  let res = await postInvite(fullInvite);
  assert.equal(res.statusCode, 200);
  const created = res.json().invitation;
  assert.equal(created.source, 'page');
  assert.equal(created.status, 'pending');
  assert.equal(created.sourceTicketId, null, '通知 DTO 必须带 sourceTicketId 且无来源时为 null');
  assert.equal(created.hook, fullInvite.hook);

  // 2) GET /tickets/invitations/:id 命中的是邀请路由，而不是 GET /tickets/:id
  res = await getInvite(created.id);
  assert.equal(res.statusCode, 200);
  const got = res.json().invitation;
  assert.equal(got.id, created.id);
  assert.equal(got.title, '雨停之前');
  assert.equal(got.sourceTicketId, null);
  assert.ok(!('no' in got) && !('rawPrompt' in got) && !('worldbookIds' in got), '不应返回 ticket DTO');

  // GET /tickets/:id 本身仍正常（没被新路由抢）
  res = await app.inject({ method: 'GET', url: `/api/tickets/${ticketA}` });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().id, ticketA);
  assert.equal(res.json().title, '雨停之前');

  // 3) PATCH 改 hook/title/opening：只动传入字段，其它字段与状态/来源/时间不变
  res = await patchInvite(created.id, {
    title: '雨停之后',
    hook: '雨停了，再坐一会儿。',
    opening: '雨声小了，旧书店的灯还亮着。',
  });
  assert.equal(res.statusCode, 200);
  const patched = res.json().invitation;
  assert.equal(patched.title, '雨停之后');
  assert.equal(patched.hook, '雨停了，再坐一会儿。');
  assert.equal(patched.opening, '雨声小了，旧书店的灯还亮着。');
  assert.equal(patched.worldview, fullInvite.worldview, '没传的字段保持不变');
  assert.equal(patched.charIdentity, fullInvite.charIdentity);
  assert.equal(patched.reason, fullInvite.reason);
  assert.equal(patched.status, 'pending');
  assert.equal(patched.source, 'page');
  assert.equal(patched.sourceTicketId, null);
  assert.equal(patched.ticketId, null);
  assert.equal(patched.swapCount, 0);
  assert.equal(patched.createdAt, created.createdAt);
  assert.equal(patched.resolvedAt, null);

  // 4) GET 读回的是修改后的版本
  res = await getInvite(created.id);
  assert.equal(res.json().invitation.title, '雨停之后');
  assert.equal(res.json().invitation.hook, '雨停了，再坐一会儿。');

  // 5) trim / 长度上限 / 空串回退（与 createInvitation 规则一致）
  res = await patchInvite(created.id, {
    title: '   ',
    charName: '   ',
    userName: '',
    worldview: '  新世界  ',
    hook: '句'.repeat(300),
    reason: '由'.repeat(150),
  });
  assert.equal(res.statusCode, 200);
  const afterTrim = res.json().invitation;
  assert.equal(afterTrim.title, '未命名剧目', 'title 空串回退');
  assert.ok(afterTrim.charName.length > 0, 'charName 空串回退当前装订名');
  assert.ok(afterTrim.userName.length > 0, 'userName 空串回退当前装订名');
  assert.equal(afterTrim.worldview, '新世界');
  assert.equal(afterTrim.hook.length, 240);
  assert.equal(afterTrim.reason.length, 120);

  // 6) 空字段 → 400；只传不可改字段同理，且不能改 status/source/ticketId/sourceTicketId
  res = await patchInvite(created.id, {});
  assert.equal(res.statusCode, 400);
  assert.match(res.json().message, /至少要改一个字段/);
  assert.equal(res.json().error, res.json().message, '错误同时带 message 与 error 同文案');

  res = await patchInvite(created.id, {
    status: 'accepted',
    source: 'ai',
    swapCount: 9,
    ticketId: 'hack-ticket',
    sourceTicketId: ticketA,
    createdAt: 1,
    resolvedAt: 1,
    unknownField: 'x',
  });
  assert.equal(res.statusCode, 400);
  res = await getInvite(created.id);
  const still = res.json().invitation;
  assert.equal(still.status, 'pending');
  assert.equal(still.source, 'page');
  assert.equal(still.swapCount, 0);
  assert.equal(still.ticketId, null);
  assert.equal(still.sourceTicketId, null);
  assert.equal(still.createdAt, created.createdAt);
  assert.equal(still.resolvedAt, null);

  // 7) 非 pending：decline 后 PATCH → 409「这张船票已经处理过了，不能再改」
  res = await app.inject({ method: 'POST', url: `/api/tickets/invitations/${created.id}/decline` });
  assert.equal(res.statusCode, 200);
  res = await patchInvite(created.id, { title: '再改一次' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().message, '这张船票已经处理过了，不能再改');
  assert.equal(res.json().error, res.json().message);
  // 任意状态都能 GET，且内容没被改
  res = await getInvite(created.id);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().invitation.status, 'declined');
  assert.equal(res.json().invitation.title, '未命名剧目');
  assert.ok(res.json().invitation.resolvedAt != null);

  // 8) 不存在 → 404（带 message 与 error）
  res = await getInvite('no-such-invitation');
  assert.equal(res.statusCode, 404);
  assert.equal(res.json().message, '这张船票不存在');
  assert.equal(res.json().error, res.json().message);
  res = await patchInvite('no-such-invitation', { title: 'x' });
  assert.equal(res.statusCode, 404);
  assert.equal(res.json().message, '这张船票不存在');
  assert.equal(res.json().error, res.json().message);
});

test('accept 后 PATCH 409；GET :id 仍可读；sourceTicketId 随接收后的船票 DTO 返回、不写到 ticket', async () => {
  reset();
  const ticketA = await makeTicket('雨停之前');

  let res = await postInvite({ ...fullInvite, sourceTicketId: ticketA });
  assert.equal(res.statusCode, 200);
  const inv = res.json().invitation;
  assert.equal(inv.sourceTicketId, ticketA, '创建时传真实票根 id 应落库');

  res = await getInvite(inv.id);
  assert.equal(res.json().invitation.sourceTicketId, ticketA);

  // PATCH 不会丢 sourceTicketId
  res = await patchInvite(inv.id, { hook: '换一句。' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().invitation.sourceTicketId, ticketA);

  // accept：开拍成功后 PATCH → 409
  res = await app.inject({ method: 'POST', url: `/api/tickets/invitations/${inv.id}/accept` });
  assert.equal(res.statusCode, 200);
  const ticketId = res.json().ticketId as string;
  assert.ok(ticketId);

  res = await patchInvite(inv.id, { title: '改不了' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().message, '这张船票已经处理过了，不能再改');

  res = await getInvite(inv.id);
  assert.equal(res.statusCode, 200);
  const accepted = res.json().invitation;
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.ticketId, ticketId);
  assert.equal(accepted.sourceTicketId, ticketA);

  // 新开的剧目票本身是 /tickets/:id 的 DTO，没有 sourceTicketId 字段（accept 不把 source 写到 ticket）
  res = await app.inject({ method: 'GET', url: `/api/tickets/${ticketId}` });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().title, '雨停之前');
  assert.ok(!('sourceTicketId' in res.json()));
});

test('sourceTicketId：不存在的票根 id 静默落 null；复用 pending 不重写；换一个继承来源', async () => {
  // 不存在的票根 id
  reset();
  let res = await postInvite({ ...fullInvite, sourceTicketId: 'ticket-does-not-exist' });
  assert.equal(res.statusCode, 200);
  const invNone = res.json().invitation;
  assert.equal(invNone.sourceTicketId, null);

  // 已有 pending 时，page 创建复用旧 pending（既有行为不变），不重写 sourceTicketId
  const ticketA = await makeTicket('雨停之前');
  res = await postInvite({ ...fullInvite, title: '另一张', sourceTicketId: ticketA });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().invitation.id, invNone.id, '已有 pending 时复用而非新建');
  assert.equal(res.json().invitation.sourceTicketId, null, '复用的旧 pending 不重写来源');
  assert.equal(invitationPending()?.id, invNone.id);

  // 换一个（HTTP regenerate）：新邀请继承旧票的 sourceTicketId
  reset();
  const ticketB = await makeTicket('雨停之前 B');
  res = await postInvite({ ...fullInvite, sourceTicketId: ticketB });
  const invB = res.json().invitation;
  assert.equal(invB.sourceTicketId, ticketB);

  res = await app.inject({
    method: 'POST',
    url: `/api/tickets/invitations/${invB.id}/regenerate`,
    payload: { ...fullInvite, title: '换一个剧目' },
  });
  assert.equal(res.statusCode, 200);
  const swapped = res.json().invitation;
  assert.notEqual(swapped.id, invB.id);
  assert.equal(swapped.sourceTicketId, ticketB, '换一个必须继承旧船票的 sourceTicketId');
  assert.equal(swapped.swapCount, 1);
  assert.equal(swapped.title, '换一个剧目');
  assert.equal(swapped.status, 'pending');
  res = await getInvite(invB.id);
  assert.equal(res.json().invitation.status, 'swapped');

  // 再换一次仍继承
  res = await app.inject({
    method: 'POST',
    url: `/api/tickets/invitations/${swapped.id}/regenerate`,
    payload: { ...fullInvite, title: '再换一个' },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().invitation.sourceTicketId, ticketB);
  assert.equal(res.json().invitation.swapCount, 2);
});

/* ------------------------------ service：updateInvitation ------------------------------ */

test('updateInvitation：字段白名单、trim/上限/回退、不改状态与来源、空→empty、非 pending→not_pending', async () => {
  reset();
  const ticketA = await makeTicket('雨停之前');
  const created = createInvitation(fullInvite, { source: 'ai', bypassQuota: true, sourceTicketId: ticketA });
  if (!created.ok) throw new Error(created.message);
  const inv = created.invitation;
  assert.equal(inv.sourceTicketId, ticketA);

  // 空 fields → empty
  let r = updateInvitation(inv.id, {});
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, 'empty');
    assert.match(r.message, /至少要改一个字段/);
    for (const f of INVITATION_FIELDS) assert.ok(r.message.includes(f.key), `错误文案应列出 ${f.key}`);
  }

  // 不存在 → not_found
  r = updateInvitation('no-such', { title: 'x' });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'not_found');

  // 只改 hook；夹带不可改字段一律忽略
  r = updateInvitation(inv.id, {
    hook: '  新短句  ',
    sourceTicketId: 'hack',
    status: 'accepted',
    ticketId: 'hack',
    source: 'page',
    swapCount: 9,
    createdAt: 1,
    resolvedAt: 1,
  } as Parameters<typeof updateInvitation>[1]);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.invitation.hook, '新短句');
    assert.equal(r.invitation.title, inv.title);
    assert.equal(r.invitation.sourceTicketId, ticketA, '不能改来源票根');
    assert.equal(r.invitation.status, 'pending');
    assert.equal(r.invitation.source, 'ai');
    assert.equal(r.invitation.ticketId, null);
    assert.equal(r.invitation.swapCount, 0);
    assert.equal(r.invitation.createdAt, inv.createdAt);
    assert.equal(r.invitation.resolvedAt, null);
  }

  // 空串回退
  r = updateInvitation(inv.id, { title: '   ', charName: '', userName: '   ' });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.invitation.title, '未命名剧目');
    assert.ok(r.invitation.charName.length > 0);
    assert.ok(r.invitation.userName.length > 0);
  }

  // 上限与 createInvitation 一致
  r = updateInvitation(inv.id, {
    title: '题'.repeat(60),
    worldview: '界'.repeat(60),
    category: '类'.repeat(30),
    charName: '名'.repeat(30),
    userName: '我'.repeat(30),
    charIdentity: '身'.repeat(9000),
    userIdentity: '份'.repeat(9000),
    opening: '开'.repeat(9000),
    hook: '句'.repeat(300),
    reason: '由'.repeat(150),
  });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.invitation.title.length, 40);
    assert.equal(r.invitation.worldview.length, 40);
    assert.equal(r.invitation.category.length, 24);
    assert.equal(r.invitation.charName.length, 24);
    assert.equal(r.invitation.userName.length, 24);
    assert.equal(r.invitation.charIdentity.length, 8000);
    assert.equal(r.invitation.userIdentity.length, 8000);
    assert.equal(r.invitation.opening.length, 8000);
    assert.equal(r.invitation.hook.length, 240);
    assert.equal(r.invitation.reason.length, 120);
  }

  // 非字符串/undefined 字段被忽略；只有 undefined 时返回 empty
  r = updateInvitation(inv.id, { title: undefined, hook: undefined } as unknown as Parameters<typeof updateInvitation>[1]);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'empty');

  // 非 pending → not_pending
  assert.equal(declineInvitation(inv.id).ok, true);
  r = updateInvitation(inv.id, { title: '再改' });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, 'not_pending');
    assert.equal(r.message, '这张船票已经处理过了，不能再改');
  }
  const fresh = invitationById(inv.id);
  assert.ok(fresh);
  assert.equal(fresh!.title.length, 40, 'declined 后内容不再变化');
  assert.equal(fresh!.status, 'declined');
  assert.equal(invitationById('no-such'), null);
  assert.equal(invitationPending(), null);
});

/* ------------------------------ pendingInvitationBlock ------------------------------ */

test('pendingInvitationBlock：无 pending 为空串；有 pending 含字段/来源/截断/处理指令', async () => {
  reset();
  assert.equal(pendingInvitationBlock(), '');

  const ticketA = await makeTicket('雨停之前');
  const longIdentity = '旧'.repeat(700);
  const longOpening = '开'.repeat(1300);
  const created = createInvitation(
    { ...fullInvite, charIdentity: longIdentity, opening: longOpening },
    { source: 'ai', bypassQuota: true, sourceTicketId: ticketA },
  );
  if (!created.ok) throw new Error(created.message);
  const inv = created.invitation;

  const block = pendingInvitationBlock();
  assert.match(block, /^【待回应的夜航船船票】/);
  assert.ok(block.includes(`邀请 id=${inv.id}`));
  assert.ok(block.includes('《雨停之前》'));
  assert.ok(block.includes('世界观=现代都市 · 雨夜旧书店'));
  assert.ok(block.includes('分类=都市'));
  assert.ok(block.includes('AI 参演人=小蓝莓'));
  assert.ok(block.includes('TA 的参演人=我'));
  assert.ok(block.includes('来源：AI 邀约（source=ai）'));
  assert.ok(block.includes(`剧目票根 ${ticketA}`), '有来源票根时应提示 TA 从哪张票根点回来');
  assert.ok(block.includes('邀约短句（票面）：雨好像没有要停的意思。'));
  assert.ok(block.includes('邀请理由（票面）：想看看这次我们会走到哪里'));
  assert.ok(block.includes('旧'.repeat(600)), 'charIdentity 保留前 600 字');
  assert.ok(block.includes('已截断，原文共 700 字'), 'charIdentity 超 600 截断并注明');
  assert.ok(block.includes('已截断，原文共 1300 字'), 'opening 超 1200 截断并注明');
  assert.ok(!block.includes('旧'.repeat(650)));
  // 指令：原地改 / 收回 / 不要重复邀请 / 用户也可自改
  assert.ok(block.includes('revise_invitation'));
  assert.ok(block.includes('withdraw_invitation'));
  assert.ok(block.includes('invite_ticket'));
  assert.match(block, /不要再用 invite_ticket 新建/);
  assert.match(block, /不要 revise 完又去 invite_ticket/);
  assert.match(block, /用户也可以自己在夜航船里点开船票直接编辑保存/);
  assert.match(block, /和船票无关/);

  // page 来源 + 无 sourceTicketId：不出现票根提示、不出现「AI 邀约」
  reset();
  const pageCreated = createInvitation(fullInvite, { source: 'page', bypassQuota: true });
  if (!pageCreated.ok) throw new Error(pageCreated.message);
  const block2 = pendingInvitationBlock();
  assert.ok(block2.includes('来源：夜航船新建（source=page）'));
  assert.ok(!block2.includes('剧目票根'));
  assert.ok(block2.includes(`邀请 id=${pageCreated.invitation.id}`));

  // 未填字段显示占位，不伪造
  reset();
  createInvitation({ title: '' }, { source: 'ai', bypassQuota: true });
  const block3 = pendingInvitationBlock();
  assert.ok(block3.includes('《未命名剧目》'));
  assert.ok(block3.includes('世界观=（未填）'));
  assert.ok(block3.includes('【AI 身份】\n（未填写）'));
  assert.ok(block3.includes('邀约短句（票面）：（未填）'));
});

/* ------------------------------ 工具：revise / withdraw / invite_ticket ctx ------------------------------ */

test('工具：invite_ticket 写 ctx.ticketId；revise_invitation 原地改；withdraw_invitation 收回且 72h 冷却照旧', async () => {
  reset();
  const ticketA = await makeTicket('雨停之前');

  // 注册与 schema
  const tools = listBuiltinTools();
  assert.equal(hasBuiltinTool('revise_invitation'), true);
  assert.equal(hasBuiltinTool('withdraw_invitation'), true);
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length, '内置工具名不能重复');
  const revise = getBuiltinTool('revise_invitation')!;
  const withdraw = getBuiltinTool('withdraw_invitation')!;
  assert.equal(revise.requiresConfirm, false);
  assert.equal(withdraw.requiresConfirm, false);
  assert.equal(getBuiltinTool('invite_ticket')!.requiresConfirm, false);

  const rp = revise.parameters as {
    type: string;
    properties: Record<string, { type: string; description: string }>;
    required: string[];
  };
  assert.equal(rp.type, 'object');
  assert.deepEqual([...rp.required], [], 'revise 全部字段可选，至少一个由 execute 校验');
  // 夜航船 v4：revise 在旧字段之外新增 mode（enum）与 worldAuto（boolean）
  assert.deepEqual(
    Object.keys(rp.properties).sort(),
    [...INVITATION_FIELDS.map((f) => f.key), 'mode', 'worldAuto'].sort(),
  );
  for (const f of INVITATION_FIELDS) {
    assert.equal(rp.properties[f.key].type, 'string');
    assert.ok(rp.properties[f.key].description.length >= 6, `${f.key} 应有中文说明`);
  }
  assert.deepEqual((rp.properties.mode as unknown as { enum: string[] }).enum, ['roleplay', 'side']);
  assert.equal((rp.properties.worldAuto as unknown as { type: string }).type, 'boolean');
  const wp = withdraw.parameters as {
    type: string;
    properties: Record<string, { type: string; description?: string }>;
    required: string[];
  };
  assert.equal(wp.type, 'object');
  assert.deepEqual(Object.keys(wp.properties), ['reason']);
  assert.deepEqual([...wp.required], []);
  // 能进入 OpenAI function calling 的 tools 定义
  const defs = tools.map(builtinToolDef);
  assert.ok(defs.some((d) => d.function.name === 'revise_invitation'));
  assert.ok(defs.some((d) => d.function.name === 'withdraw_invitation'));

  // 无 pending：revise / withdraw 都明确拒绝，不凭空造票
  let r = await runTool({ kind: 'builtin', name: 'revise_invitation', arguments: { title: '凭空改' } });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') assert.match(r.result, /现在没有等待回应的船票，不要凭空改/);
  r = await runTool({ kind: 'builtin', name: 'withdraw_invitation', arguments: {} });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') assert.match(r.result, /现在没有等待回应的船票/);
  assert.equal(db.select().from(ticketInvitations).all().length, 0, '无 pending 时不应产生任何邀请');

  // invite_ticket：ctx.ticketId → sourceTicketId；文案是夜航船
  r = await runTool({ kind: 'builtin', name: 'invite_ticket', arguments: { ...fullInvite }, ticketId: ticketA });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') {
    assert.match(r.result, /夜航船船票/);
    assert.match(r.result, /戏外邀请/);
  }
  let pending = invitationPending();
  assert.ok(pending, 'invite_ticket 应创建 pending 船票');
  const firstId = pending!.id;
  assert.equal(pending!.source, 'ai');
  assert.equal(pending!.sourceTicketId, ticketA, 'invite_ticket 应把 ctx.ticketId 写进 sourceTicketId');
  assert.equal(pending!.title, '雨停之前');

  // 已有 pending：invite_ticket 不再新建，返回里带 pending 的 title/id 并指向 revise/withdraw
  r = await runTool({ kind: 'builtin', name: 'invite_ticket', arguments: { ...fullInvite }, ticketId: ticketA });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') {
    assert.match(r.result, /已经有一张夜航船船票在等 TA 了/);
    assert.ok(r.result.includes('《雨停之前》'));
    assert.ok(r.result.includes(firstId));
    assert.match(r.result, /revise_invitation/);
    assert.match(r.result, /withdraw_invitation/);
  }
  assert.equal(db.select().from(ticketInvitations).all().length, 1, '重复 invite 不应新建船票');

  // revise：至少传一个字段
  r = await runTool({ kind: 'builtin', name: 'revise_invitation', arguments: {} });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') assert.match(r.result, /请至少传入要修改的字段/);
  // revise：只传要改的字段 → 原地修改；不新建、不占配额
  r = await runTool({
    kind: 'builtin',
    name: 'revise_invitation',
    arguments: { title: '雨停之后', hook: '雨小了，再坐一会儿。' },
  });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') {
    assert.match(r.result, /已按你的反馈改好《雨停之后》的船票/);
    assert.match(r.result, /剧目名/);
    assert.match(r.result, /邀约短句/);
    assert.match(r.result, /不要再调用 invite_ticket/);
  }
  pending = invitationPending();
  assert.equal(pending!.id, firstId, '原地修改，不新建船票');
  assert.equal(pending!.title, '雨停之后');
  assert.equal(pending!.hook, '雨小了，再坐一会儿。');
  assert.equal(pending!.worldview, fullInvite.worldview, '没传的字段不动');
  assert.equal(pending!.sourceTicketId, ticketA, '来源票根不变');
  assert.equal(db.select().from(ticketInvitations).all().length, 1, 'revise 不新建船票');

  // revise：传的值和当前一致 → 保持原样
  r = await runTool({ kind: 'builtin', name: 'revise_invitation', arguments: { hook: '雨小了，再坐一会儿。' } });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') assert.match(r.result, /保持原样/);

  // revise：带非字符串字段 + 空串 title → 忽略非字符串；title 回退 '未命名剧目'
  r = await runTool({ kind: 'builtin', name: 'revise_invitation', arguments: { title: '', bogus: 1 } });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') assert.match(r.result, /已按你的反馈改好《未命名剧目》的船票/);
  assert.equal(invitationPending()!.title, '未命名剧目');
  // 改回一个有名字的标题，方便验证 withdraw 文案
  r = await runTool({ kind: 'builtin', name: 'revise_invitation', arguments: { title: '雨停之后' } });
  assert.equal(r.status, 'ok');

  // withdraw：收回 → declined、pending 清空、block 清空
  r = await runTool({ kind: 'builtin', name: 'withdraw_invitation', arguments: { reason: '用户说这次先不开了' } });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') {
    assert.match(r.result, /已把《雨停之后》那张船票收回/);
    assert.match(r.result, /不会再看到它/);
    assert.match(r.result, /不要马上重发/);
    assert.match(r.result, /72 小时/);
  }
  assert.equal(invitationPending(), null);
  assert.equal(pendingInvitationBlock(), '');
  const declined = invitationById(firstId)!;
  assert.equal(declined.status, 'declined');
  assert.ok(declined.resolvedAt != null);
  assert.equal(declined.title, '雨停之后');
  assert.equal(declined.sourceTicketId, ticketA);

  // 收回后不绕过 24h 配额：AI 立刻再 invite → 被配额拒绝，pending 仍为空、不新建
  r = await runTool({ kind: 'builtin', name: 'invite_ticket', arguments: { ...fullInvite }, ticketId: ticketA });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') assert.match(r.result, /这次先不邀请：今天已经邀请过你了，明天再说/);

  // 把这条刚收回的记录挪到 24h 之前（7 天内仍只有 1 条，不触发 3 次上限）→ 应命中 72h 婉拒冷却
  db.update(ticketInvitations)
    .set({ createdAt: now() - 25 * 3600 * 1000 })
    .where(eq(ticketInvitations.id, firstId))
    .run();
  r = await runTool({ kind: 'builtin', name: 'invite_ticket', arguments: { ...fullInvite }, ticketId: ticketA });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') assert.match(r.result, /这次先不邀请：你刚婉拒过，三天内先不打扰/);
  assert.equal(invitationPending(), null);
  assert.equal(db.select().from(ticketInvitations).all().length, 1, '冷却期内不新建邀请');

  // 已收回后再 withdraw → 明确提示没有待回应船票
  r = await runTool({ kind: 'builtin', name: 'withdraw_invitation', arguments: {} });
  assert.equal(r.status, 'ok');
  if (r.status === 'ok') assert.match(r.result, /现在没有等待回应的船票/);
});

test('invite_ticket 无 ticketId（普通聊天）时 sourceTicketId 落 null', async () => {
  reset();
  let r = await runTool({ kind: 'builtin', name: 'invite_ticket', arguments: { ...fullInvite } });
  assert.equal(r.status, 'ok');
  const pending = invitationPending();
  assert.ok(pending);
  assert.equal(pending!.source, 'ai');
  assert.equal(pending!.sourceTicketId, null);
  assert.equal(pendingInvitationBlock().includes('剧目票根'), false);
  // 清理：decline 掉，后面用例各自 reset
  assert.equal(declineInvitation(pending!.id).ok, true);
});

/* ------------------------------ 聊天工具过滤 & 接线 ------------------------------ */

test('长对话工具过滤：ticketMode 与普通模式下 invite / revise / withdraw 均可见', () => {
  const all = listBuiltinTools();
  const names = (opts: Parameters<typeof filterBuiltinTools>[1]) => filterBuiltinTools(all, opts).map((t) => t.name);

  // 剧目聊天（ticketMode）：三件套 + 记忆工具；戏外工具不放行
  const ticketOn = names({ ticketMode: true, ragOn: true, hasImage: false, web: false });
  for (const n of ['invite_ticket', 'revise_invitation', 'withdraw_invitation', 'memo_add', 'memo_organize']) {
    assert.ok(ticketOn.includes(n), `ticketMode 应放行 ${n}`);
  }
  for (const n of ['incoming_call', 'send_gift', 'web_search', 'web_fetch', 'adjust_ui', 'save_courses']) {
    assert.ok(!ticketOn.includes(n), `ticketMode 不应放行 ${n}`);
  }
  // 剧目聊天 + 关 RAG：记忆工具不挂，但三件套仍必须可见
  const ticketNoRag = names({ ticketMode: true, ragOn: false, hasImage: false, web: false });
  for (const n of ['invite_ticket', 'revise_invitation', 'withdraw_invitation']) {
    assert.ok(ticketNoRag.includes(n), `ticketMode(ragOn=false) 仍应放行 ${n}`);
  }
  assert.ok(!ticketNoRag.some((n) => n.startsWith('memo_')));

  // 普通长对话（无 ticketId，不联网/不开 RAG/不带图）：三件套与来电/礼物/任务常开
  const normal = names({ ticketMode: false, ragOn: false, hasImage: false, web: false });
  for (const n of ['incoming_call', 'send_gift', 'assign_task', 'invite_ticket', 'revise_invitation', 'withdraw_invitation']) {
    assert.ok(normal.includes(n), `普通长对话应放行 ${n}`);
  }
  assert.ok(!normal.includes('web_search'));
  assert.ok(!normal.includes('save_courses'));
  assert.ok(!normal.includes('adjust_ui'));

  // 普通长对话 + web/RAG/带图：联网类工具回来，三件套仍在
  const normalWeb = names({ ticketMode: false, ragOn: true, hasImage: true, web: true });
  for (const n of ['web_search', 'web_fetch', 'save_courses', 'memo_add', 'invite_ticket', 'revise_invitation', 'withdraw_invitation']) {
    assert.ok(normalWeb.includes(n), `普通长对话(全开)应放行 ${n}`);
  }
});

test('chat.ts 接线静态检查：pending block 注入 systemPrompt、runTool 透传 ticketId、过滤函数被使用', () => {
  const src = fs.readFileSync(new URL('../src/routes/chat.ts', import.meta.url), 'utf8');
  // pending block 在 systemPrompt 数组里无条件注入（剧目聊天与普通聊天都看得到）
  // M9（B4）：票设块与 pending block 之间现在允许插入「票聊滚动前情提要」块（无摘要时为空串，零噪音）
  assert.match(
    src,
    /ticketId \? ticketSystemBlock\(ticketId\) : '',\s*\n\s*\/\/[^\n]*\n(?:\s*\/\/[^\n]*\n|\s*rollup\?\.summary \? formatTicketRollupBlock\(rollup\.summary\) : '',\s*\n\s*\/\/[^\n]*\n)*\s*pendingInvitationBlock\(\),/,
  );
  // 长对话工具走 filterBuiltinTools（test 上面已直接验证该函数包含三件套）
  assert.match(src, /filterBuiltinTools\(listBuiltinTools\(\), \{ ticketMode, ragOn, hasImage, web \}\)/);
  // runTool 调用透传当前 ticketId（M5：确认已由 getToolMode 处理，显式传 confirm: true）
  // M6：同一次调用额外透传 projectId，正则只放开该可选字段，ticketId / confirm 校验不变
  assert.match(src, /runTool\(\{\s*\n\s*kind: 'builtin',\s*\n\s*name,\s*\n\s*arguments: args,\s*\n\s*conversationId: convId,\s*\n\s*ticketId,\s*\n(?:\s*\/\/[^\n]*\n)*\s*(?:projectId,\s*\n(?:\s*\/\/[^\n]*\n)*\s*)?confirm: true,\s*\n\s*\}\)/);
});
