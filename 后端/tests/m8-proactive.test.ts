// M8-BE（2026-12-19）主动纪律 / 读工具 / to-life / C3 静音回归：
//  1) services/proactive.ts：开关合并、静音、PROACTIVE_QUIET_WINDOW 运行期读取、配额、事件已读
//  2) HTTP /api/proactive：GET 面板 / PUT controls 校验 / clear-mute / events/read
//  3) 工具 gate：incoming_call / send_gift / assign_task / invite_ticket 被拒返回 `未执行：…` 且不落库；
//     通过才落库 + recordProactiveEvent
//  4) C3：invitationQuotaError(ai|page) + createInvitation + POST /tickets/invitations/:id/decline mute
//  5) 读工具：read_todos / read_schedule / read_diaries / read_projects 输出与空态
//  6) filterBuiltinTools：普通对话含 4 读工具；剧目聊天不含
//  7) to-life：target note / todo / wish 与校验
// 独立临时库（tests/_setup.ts 指到系统临时目录）；不动真实库、不起真实端口。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase } from '../src/db/client.js';
import {
  artifactVersions,
  artifacts,
  automations,
  conversations,
  courses,
  diaries,
  gifts,
  messages,
  notes,
  pluginWishlist,
  proactiveEvents,
  ragCollections,
  ragDocumentCollections,
  ragDocuments,
  settings,
  tasks,
  ticketInvitations,
  tickets,
  timetableConfig,
  todos,
  workTaskSteps,
  workTasks,
} from '../src/db/schema.js';
import { workRoutes } from '../src/routes/work.js';
import { ticketRoutes } from '../src/routes/tickets.js';
import { proactiveRoutes } from '../src/routes/proactive.js';
import { filterBuiltinTools } from '../src/routes/chat.js';
import { getBuiltinTool, listBuiltinTools } from '../src/tools/registry.js';
import {
  createInvitation,
  declineInvitation,
  invitationQuotaError,
} from '../src/services/ticketFlow.js';
import {
  callQuotaError,
  clearMute,
  gateProactive,
  getMuteUntil,
  getProactiveControls,
  getQuietWindowRaw,
  getTicketMuteUntil,
  giftQuotaError,
  isMuted,
  isQuietNow,
  isTicketMuted,
  listProactiveEvents,
  markProactiveEventsRead,
  quietLabel,
  recordProactiveEvent,
  setMuteUntil,
  setProactiveControls,
  setTicketMuteUntil,
  taskQuotaError,
} from '../src/services/proactive.js';
import { newId, now } from '../src/utils/id.js';

/* ------------------------------ 测试环境 ------------------------------ */

let app: FastifyInstance;

/** 清空本文件涉及的所有业务表 + proactive 相关 settings（保留其它种子设置） */
function resetAll(): void {
  for (const t of [
    artifactVersions,
    artifacts,
    workTaskSteps,
    workTasks,
    proactiveEvents,
    automations,
    gifts,
    tasks,
    notes,
    ticketInvitations,
    tickets,
    messages,
    todos,
    pluginWishlist,
    courses,
    timetableConfig,
    diaries,
    ragDocumentCollections,
    ragDocuments,
    ragCollections,
    conversations,
  ]) {
    db.delete(t).run();
  }
  for (const row of db.select().from(settings).all()) {
    if (row.key.startsWith('proactive.') || row.key === 'profile.partnerRemark' || row.key === 'profile.user') {
      db.delete(settings).where(eq(settings.id, row.id)).run();
    }
  }
}

function todayKey(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function weekday1to7(ts: number = Date.now()): number {
  const d = new Date(ts).getDay();
  return d === 0 ? 7 : d;
}

const tool = (name: string) => {
  const t = getBuiltinTool(name);
  assert.ok(t, `缺少内置工具 ${name}`);
  return t;
};

before(async () => {
  initDatabase();
  app = Fastify();
  await app.register(workRoutes, { prefix: '/api' });
  await app.register(ticketRoutes, { prefix: '/api' });
  await app.register(proactiveRoutes, { prefix: '/api' });
  await app.ready();
});

beforeEach(() => {
  resetAll();
  // 测试默认关闭安静时段（否则凌晨跑测试时来电会被安静时段拦下）；安静时段测试单独设 env
  process.env.PROACTIVE_QUIET_WINDOW = 'off';
});

after(async () => {
  await app.close();
  delete process.env.PROACTIVE_QUIET_WINDOW;
});

/* ==========================================================================
 * 1. services/proactive.ts
 * ========================================================================== */

test('开关：默认全开；子集合并；总开关优先于分项；未知 key / 非布尔忽略', () => {
  assert.deepEqual(getProactiveControls(), {
    enabled: true,
    call: true,
    gift: true,
    task: true,
    ticket: true,
    timer: true,
  });
  assert.equal(gateProactive('call'), null);

  const next = setProactiveControls({ gift: false } as never);
  assert.equal(next.gift, false);
  assert.equal(next.call, true);
  assert.equal(getProactiveControls().gift, false);
  assert.equal(gateProactive('gift'), 'TA 关闭了主动礼物，这次先不送礼物。');
  assert.equal(gateProactive('call'), null);

  // 未知 key / 非布尔值不生效
  setProactiveControls({ bogus: false, call: 'x' } as never);
  assert.equal(getProactiveControls().call, true);
  assert.equal(gateProactive('call'), null);

  setProactiveControls({ enabled: false, call: false });
  assert.equal(gateProactive('timer'), 'TA 关闭了「TA 可以主动找我」，这次先不主动。');
  assert.equal(gateProactive('call'), 'TA 关闭了「TA 可以主动找我」，这次先不主动。');
});

test('静音 gate：今天先别找我 / 最近不想开新戏；clearMute 分类清除', () => {
  setMuteUntil(now() + 3600_000);
  assert.equal(isMuted(), true);
  assert.equal(gateProactive('call'), 'TA 说了今天想安静一下（今天先别找我），这次先不主动。');
  assert.equal(gateProactive('gift'), 'TA 说了今天想安静一下（今天先别找我），这次先不主动。');
  assert.equal(gateProactive('ticket'), 'TA 说了今天想安静一下（今天先别找我），这次先不主动。');
  // 静音对定时消息同样生效（automationRunner 也按 gate 跳过）
  assert.equal(gateProactive('timer'), 'TA 说了今天想安静一下（今天先别找我），这次先不主动。');

  clearMute('today');
  assert.equal(isMuted(), false);
  assert.equal(gateProactive('call'), null);

  setTicketMuteUntil(now() + 3600_000);
  assert.equal(isTicketMuted(), true);
  assert.equal(gateProactive('ticket'), 'TA 说了最近不想开新戏，先别发船票。');
  assert.equal(gateProactive('call'), null);
  assert.equal(gateProactive('gift'), null);

  clearMute('ticket');
  assert.equal(gateProactive('ticket'), null);

  // 过期静音不再生效
  setMuteUntil(now() - 1);
  assert.equal(isMuted(), false);
  assert.equal(gateProactive('call'), null);
});

test('PROACTIVE_QUIET_WINDOW 运行期读取：安静时段只拦来电，改 env 立即生效', () => {
  delete process.env.PROACTIVE_QUIET_WINDOW;
  assert.equal(getQuietWindowRaw(), '23:30-8:00');
  assert.equal(quietLabel(), '23:30–8:00');

  process.env.PROACTIVE_QUIET_WINDOW = '00:00-23:59';
  assert.equal(isQuietNow(), true);
  assert.equal(quietLabel(), '0:00–23:59');
  assert.equal(gateProactive('call'), '现在是夜间安静时段（0:00–23:59），先不打电话。');
  assert.equal(gateProactive('gift'), null);
  assert.equal(gateProactive('task'), null);
  assert.equal(gateProactive('ticket'), null);

  process.env.PROACTIVE_QUIET_WINDOW = 'off';
  assert.equal(isQuietNow(), false);
  assert.equal(quietLabel(), '已关闭');
  assert.equal(gateProactive('call'), null);

  // 非法值退回默认，避免笔误让安静时段静默失效
  process.env.PROACTIVE_QUIET_WINDOW = 'oops';
  assert.equal(getQuietWindowRaw(), '23:30-8:00');
  process.env.PROACTIVE_QUIET_WINDOW = 'off';
});

test('配额：来电 1 小时 / 今日 2 通；礼物今日 1 份；任务今日 2 个', () => {
  // 基准用「今天本地中午」而不是 now()：否则凌晨 0–3 点跑测试时 ts-3h 会落到昨天，
  // 「今天已 2 通」断言会随挂钟时间抖动（2026-12-20 00:19 实测踩到过一次）。
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const ts = noon.getTime();
  assert.equal(callQuotaError(ts), null);
  recordProactiveEvent('call', '来电', '', ts - 10 * 60_000);
  assert.equal(callQuotaError(ts), '刚打过一通电话，一小时内先不重复打。');
  // 超过 1 小时但同一自然日已 2 通 → 今日上限
  resetAll();
  recordProactiveEvent('call', '来电', '', ts - 3 * 3600_000);
  recordProactiveEvent('call', '来电', '', ts - 2 * 3600_000);
  assert.equal(callQuotaError(ts), '今天已经打过两通电话了，先不打了。');
  // 昨天的不计入今日
  resetAll();
  recordProactiveEvent('call', '来电', '', ts - 26 * 3600_000);
  assert.equal(callQuotaError(ts), null);

  assert.equal(giftQuotaError(ts), null);
  recordProactiveEvent('gift', '小夜灯', '小摆件', ts - 1000);
  assert.equal(giftQuotaError(ts), '今天已经送过礼物了，明天再说。');

  assert.equal(taskQuotaError(ts), null);
  recordProactiveEvent('task', '任务一', '10 分钟', ts - 2000);
  assert.equal(taskQuotaError(ts), null);
  recordProactiveEvent('task', '任务二', '10 分钟', ts - 1000);
  assert.equal(taskQuotaError(ts), '今天已经布置过两次小任务了，先不派活。');
});

test('事件：listProactiveEvents 倒序 + unread；markProactiveEventsRead 支持单条 / 全部 / 幂等', () => {
  recordProactiveEvent('call', '来电', '想你', now() - 3000);
  recordProactiveEvent('gift', '小夜灯', '小摆件', now() - 2000);
  recordProactiveEvent('task', '喝温水', '10 分钟', now() - 1000);
  const list = listProactiveEvents(20);
  assert.equal(list.length, 3);
  assert.deepEqual(
    list.map((e) => e.type),
    ['task', 'gift', 'call'],
  );
  assert.equal(list[0].title, '喝温水');
  assert.equal(list[0].detail, '10 分钟');
  assert.equal(list[0].unread, true);

  const n1 = markProactiveEventsRead([list[1].id]);
  assert.equal(n1, 1);
  assert.equal(listProactiveEvents(20).find((e) => e.id === list[1].id)?.unread, false);
  const n2 = markProactiveEventsRead();
  assert.equal(n2, 2);
  assert.equal(markProactiveEventsRead(), 0);
  assert.equal(listProactiveEvents(20).every((e) => e.unread === false), true);
});

/* ==========================================================================
 * 2. HTTP /api/proactive
 * ========================================================================== */

test('GET /api/proactive：返回开关 / 静音 / 安静时段 / 事件', async () => {
  recordProactiveEvent('call', '来电', '想和你说说话');
  setMuteUntil(now() + 3600_000);
  const res = await app.inject({ method: 'GET', url: '/api/proactive' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.controls.enabled, true);
  assert.equal(body.muteUntil > now(), true);
  assert.equal(body.ticketMuteUntil, null);
  assert.equal(body.quietWindow, 'off');
  assert.equal(body.quietLabel, '已关闭');
  assert.equal(body.mutedToday, true);
  assert.equal(body.ticketMuted, false);
  assert.equal(body.events.length, 1);
  assert.equal(body.events[0].type, 'call');
  assert.equal(body.events[0].unread, true);
});

test('PUT /api/proactive/controls：子集合并、未知 key 忽略、已知 key 非布尔 400', async () => {
  const r1 = await app.inject({
    method: 'PUT',
    url: '/api/proactive/controls',
    payload: { gift: false, nobody: true },
  });
  assert.equal(r1.statusCode, 200);
  const c = r1.json().controls;
  assert.equal(c.gift, false);
  assert.equal(c.call, true);
  assert.equal(c.enabled, true);
  assert.equal('nobody' in c, false);

  for (const bad of [{ call: 'no' }, { timer: 1 }, { enabled: null }]) {
    const r = await app.inject({ method: 'PUT', url: '/api/proactive/controls', payload: bad });
    assert.equal(r.statusCode, 400);
    assert.equal(r.json().error, 'controls 必须是布尔值');
  }
  // 校验失败不落库
  assert.equal(getProactiveControls().timer, true);
  assert.equal(getProactiveControls().call, true);

  const r2 = await app.inject({ method: 'PUT', url: '/api/proactive/controls', payload: { call: true } });
  assert.equal(r2.statusCode, 200);
  assert.equal(r2.json().controls.gift, false);
  assert.equal(r2.json().controls.call, true);
});

test('POST /api/proactive/clear-mute 与 /events/read', async () => {
  setMuteUntil(now() + 3600_000);
  setTicketMuteUntil(now() + 3600_000);

  const bad = await app.inject({ method: 'POST', url: '/api/proactive/clear-mute', payload: { kind: 'x' } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, 'kind 只能是 today / ticket / all');

  const today = await app.inject({ method: 'POST', url: '/api/proactive/clear-mute', payload: { kind: 'today' } });
  assert.equal(today.statusCode, 200);
  assert.equal(today.json().muteUntil, null);
  assert.equal(today.json().ticketMuteUntil > now(), true);

  const ticket = await app.inject({ method: 'POST', url: '/api/proactive/clear-mute', payload: { kind: 'ticket' } });
  assert.equal(ticket.statusCode, 200);
  assert.equal(ticket.json().ticketMuteUntil, null);

  // 缺省 all
  setMuteUntil(now() + 3600_000);
  setTicketMuteUntil(now() + 3600_000);
  const all = await app.inject({ method: 'POST', url: '/api/proactive/clear-mute', payload: {} });
  assert.equal(all.statusCode, 200);
  assert.equal(all.json().muteUntil, null);
  assert.equal(all.json().ticketMuteUntil, null);

  // events/read
  recordProactiveEvent('call', '来电', 'a', now() - 3000);
  recordProactiveEvent('gift', '小夜灯', '小摆件', now() - 2000);
  recordProactiveEvent('task', '喝温水', '10 分钟', now() - 1000);
  const evs = listProactiveEvents(20);
  const one = await app.inject({
    method: 'POST',
    url: '/api/proactive/events/read',
    payload: { ids: [evs[0].id] },
  });
  assert.equal(one.statusCode, 200);
  assert.equal(one.json().updated, 1);
  const allRead = await app.inject({ method: 'POST', url: '/api/proactive/events/read', payload: {} });
  assert.equal(allRead.json().updated, 2);
  const again = await app.inject({ method: 'POST', url: '/api/proactive/events/read', payload: {} });
  assert.equal(again.json().updated, 0);

  const badIds = await app.inject({
    method: 'POST',
    url: '/api/proactive/events/read',
    payload: { ids: 'not-array' },
  });
  assert.equal(badIds.statusCode, 400);
  assert.equal(badIds.json().error, 'ids 必须是字符串数组');
});

/* ==========================================================================
 * 3. 工具 gate：被拒不落库 / 不发事件；通过才落库
 * ========================================================================== */

test('incoming_call：开关 / 静音 / 安静时段 / 配额拒绝返回「未执行：…」且不记事件；通过记事件', async () => {
  const call = tool('incoming_call');
  setProactiveControls({ call: false });
  assert.equal(await call.execute({ reason: '想你' }), '未执行：TA 关闭了主动来电，这次先不打电话，用文字聊。');
  assert.equal(listProactiveEvents(50).length, 0);

  resetAll();
  setMuteUntil(now() + 3600_000);
  assert.equal(await call.execute({ reason: '想你' }), '未执行：TA 说了今天想安静一下（今天先别找我），这次先不主动。');
  assert.equal(listProactiveEvents(50).length, 0);

  resetAll();
  process.env.PROACTIVE_QUIET_WINDOW = '00:00-23:59';
  assert.equal(await call.execute({}), '未执行：现在是夜间安静时段（0:00–23:59），先不打电话。');
  assert.equal(listProactiveEvents(50).length, 0);
  process.env.PROACTIVE_QUIET_WINDOW = 'off';

  // 配额：一小时内已有来电 → 不新增事件
  recordProactiveEvent('call', '来电', '', now() - 10 * 60_000);
  assert.equal(await call.execute({ reason: '再打一次' }), '未执行：刚打过一通电话，一小时内先不重复打。');
  assert.equal(listProactiveEvents(50).length, 1);

  // 通过：原返回文案不变 + 记一条 call 事件
  resetAll();
  const r1 = await call.execute({ reason: '想你' });
  assert.equal(r1, '已发起一通来电（想你）。等 TA 接。');
  const evs1 = listProactiveEvents(50);
  assert.equal(evs1.length, 1);
  assert.equal(evs1[0].type, 'call');
  assert.equal(evs1[0].title, '来电');
  assert.equal(evs1[0].detail, '想你');

  // 无 reason：默认 detail = 想和你说说话
  resetAll();
  const r2 = await call.execute({});
  assert.equal(r2, '已发起一通来电。等 TA 接。');
  assert.equal(listProactiveEvents(50)[0].detail, '想和你说说话');
});

test('send_gift：gate / 配额拒绝不落 gifts 不记事件；通过才 insert gifts + 事件', async () => {
  const gift = tool('send_gift');
  const args = { kind: 'object', title: '小夜灯', model: 'moonLamp' };

  setProactiveControls({ gift: false });
  assert.equal(await gift.execute(args), '未执行：TA 关闭了主动礼物，这次先不送礼物。');
  assert.equal(db.select().from(gifts).all().length, 0);
  assert.equal(listProactiveEvents(50).length, 0);

  resetAll();
  setMuteUntil(now() + 3600_000);
  assert.equal(await gift.execute(args), '未执行：TA 说了今天想安静一下（今天先别找我），这次先不主动。');
  assert.equal(db.select().from(gifts).all().length, 0);

  resetAll();
  recordProactiveEvent('gift', '昨天的礼物', '花束', now() - 1000);
  assert.equal(await gift.execute(args), '未执行：今天已经送过礼物了，明天再说。');
  assert.equal(db.select().from(gifts).all().length, 0);
  assert.equal(listProactiveEvents(50).length, 1);

  // 通过
  resetAll();
  const out = await gift.execute(args);
  assert.match(out, /^已把「小夜灯」放进礼物盒/);
  const rows = db.select().from(gifts).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, '小夜灯');
  assert.equal(rows[0].giftType, 'object');
  const evs = listProactiveEvents(50);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'gift');
  assert.equal(evs[0].title, '小夜灯');
  assert.equal(evs[0].detail, '小摆件');
});

test('assign_task：gate / 配额拒绝不落 tasks 不记事件；通过才 insert tasks + 事件', async () => {
  const assign = tool('assign_task');
  const args = { title: '喝一杯温水', minutes: 10 };

  setProactiveControls({ task: false });
  assert.equal(await assign.execute(args), '未执行：TA 关闭了主动布置任务，这次先不派活。');
  assert.equal(db.select().from(tasks).all().length, 0);
  assert.equal(listProactiveEvents(50).length, 0);

  resetAll();
  setMuteUntil(now() + 3600_000);
  assert.equal(await assign.execute(args), '未执行：TA 说了今天想安静一下（今天先别找我），这次先不主动。');
  assert.equal(db.select().from(tasks).all().length, 0);

  resetAll();
  recordProactiveEvent('task', '一', '10 分钟', now() - 2000);
  recordProactiveEvent('task', '二', '10 分钟', now() - 1000);
  assert.equal(await assign.execute(args), '未执行：今天已经布置过两次小任务了，先不派活。');
  assert.equal(db.select().from(tasks).all().length, 0);
  assert.equal(listProactiveEvents(50).length, 2);

  // 通过
  resetAll();
  const out = await assign.execute(args);
  assert.match(out, /^已布置任务「喝一杯温水」（限时 10 分钟）。/);
  const rows = db.select().from(tasks).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, '喝一杯温水');
  assert.equal(rows[0].status, 'pending');
  assert.equal(rows[0].dueAt > now(), true);
  const evs = listProactiveEvents(50);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'task');
  assert.equal(evs[0].title, '喝一杯温水');
  assert.equal(evs[0].detail, '10 分钟');
});

test('invite_ticket：gate（开关 / 静音 / 开新戏静音）拒绝不落邀请不落票；通过才建邀请 + 事件', async () => {
  const invite = tool('invite_ticket');
  const args = { title: '雨夜书店' };

  setProactiveControls({ ticket: false });
  assert.equal(await invite.execute(args), '未执行：TA 关闭了主动邀约，这次先不发船票。');
  assert.equal(db.select().from(ticketInvitations).all().length, 0);
  assert.equal(listProactiveEvents(50).length, 0);

  resetAll();
  setMuteUntil(now() + 3600_000);
  assert.equal(await invite.execute(args), '未执行：TA 说了今天想安静一下（今天先别找我），这次先不主动。');
  assert.equal(db.select().from(ticketInvitations).all().length, 0);

  resetAll();
  setTicketMuteUntil(now() + 3600_000);
  assert.equal(await invite.execute(args), '未执行：TA 说了最近不想开新戏，先别发船票。');
  assert.equal(db.select().from(ticketInvitations).all().length, 0);

  // 通过：建 pending 邀请（source=ai）+ 记 ticket 事件
  resetAll();
  const out = await invite.execute(args);
  assert.match(out, /^已把夜航船船票放在 TA 的夜航船里（《雨夜书店》）/);
  const invs = db.select().from(ticketInvitations).all();
  assert.equal(invs.length, 1);
  assert.equal(invs[0].title, '雨夜书店');
  assert.equal(invs[0].source, 'ai');
  assert.equal(invs[0].status, 'pending');
  assert.equal(db.select().from(tickets).all().length, 0);
  const evs = listProactiveEvents(50);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'ticket');
  assert.equal(evs[0].title, '雨夜书店');
  assert.equal(evs[0].detail, '对戏');

  // 已有 pending：返回原提示、不新建、不重复记事件（即使静音已解除）
  const again = await invite.execute({ title: '第二张' });
  assert.match(again, /^已经有一张夜航船船票在等 TA 了/);
  assert.equal(db.select().from(ticketInvitations).all().length, 1);
  assert.equal(listProactiveEvents(50).length, 1);

  // 小剧场：detail = 小剧场
  resetAll();
  const side = await invite.execute({ title: '番外小剧场', mode: 'side', content: '写一段雪夜重逢' });
  assert.match(side, /^已把夜航船船票放在 TA 的夜航船里（《番外小剧场》，小剧场）/);
  assert.equal(listProactiveEvents(50)[0].detail, '小剧场');
});

test('invite_ticket：既有邀请占 24h 配额时返回「这次先不邀请：…」；静音解除后等待中的 pending 仍先拦', async () => {
  const invite = tool('invite_ticket');
  // 一个 2 小时前的已完成邀请 → 24h 配额命中
  db.insert(ticketInvitations)
    .values({
      id: newId(),
      title: '旧邀请',
      status: 'accepted',
      source: 'ai',
      createdAt: now() - 2 * 3600_000,
      resolvedAt: now() - 1 * 3600_000,
      charName: '小蓝莓',
      userName: '我',
    })
    .run();
  const out = await invite.execute({ title: '新邀请' });
  assert.equal(out, '这次先不邀请：今天已经邀请过你了，明天再说');
  assert.equal(db.select().from(ticketInvitations).all().length, 1);
  assert.equal(listProactiveEvents(50).length, 0);

  // 静音但已有 pending：pending 提示优先于「未执行」？
  // 工具层 gate 在 pending 之前（被静音就一律未执行）——见契约 §3.1；这里验证 createInvitation 的 pending 优先只是服务层。
  resetAll();
  db.insert(ticketInvitations)
    .values({
      id: newId(),
      title: '等你的那张',
      status: 'pending',
      source: 'page',
      createdAt: now() - 3600_000,
      charName: '小蓝莓',
      userName: '我',
    })
    .run();
  setMuteUntil(now() + 3600_000);
  const blocked = await invite.execute({ title: '再发一张' });
  assert.equal(blocked, '未执行：TA 说了今天想安静一下（今天先别找我），这次先不主动。');
  assert.equal(db.select().from(ticketInvitations).all().length, 1);
});

/* ==========================================================================
 * 4. C3：invitationQuotaError / createInvitation / decline mute
 * ========================================================================== */

test('C3 服务层：仅 ai 受静音约束；pending 优先于静音；page 不受静音影响', () => {
  assert.equal(invitationQuotaError(), null);
  assert.equal(invitationQuotaError('page'), null);

  setMuteUntil(now() + 3600_000);
  assert.equal(invitationQuotaError(), 'TA 说了今天先别找我，先不邀请');
  assert.equal(invitationQuotaError('ai'), 'TA 说了今天先别找我，先不邀请');
  assert.equal(invitationQuotaError('page'), null);
  clearMute('today');

  setTicketMuteUntil(now() + 3600_000);
  assert.equal(invitationQuotaError(), 'TA 说了最近不想开新戏，先不邀请');
  assert.equal(invitationQuotaError('page'), null);

  // pending 在 C3 之前
  db.insert(ticketInvitations)
    .values({
      id: newId(),
      title: '等你的那张',
      status: 'pending',
      source: 'ai',
      createdAt: now() - 1000,
      charName: '小蓝莓',
      userName: '我',
    })
    .run();
  assert.equal(invitationQuotaError(), '已经有一张邀请在等你了，先看看那张');
});

test('C3 服务层：24h / 7 天 3 张 / 婉拒后 72h 原逻辑不变，page 来源不计入配额', () => {
  const ts = now();
  const base = {
    charName: '小蓝莓',
    userName: '我',
  };
  // 24h：1 张 ai 邀请
  db.insert(ticketInvitations)
    .values({ id: newId(), title: 'a', status: 'accepted', source: 'ai', createdAt: ts - 3600_000, ...base })
    .run();
  assert.equal(invitationQuotaError(), '今天已经邀请过你了，明天再说');
  assert.equal(invitationQuotaError('page'), '今天已经邀请过你了，明天再说');

  // page 来源不占 24h
  resetAll();
  db.insert(ticketInvitations)
    .values({ id: newId(), title: 'p', status: 'accepted', source: 'page', createdAt: ts - 3600_000, ...base })
    .run();
  assert.equal(invitationQuotaError(), null);

  // 7 天 3 张
  resetAll();
  for (let i = 0; i < 3; i++) {
    db.insert(ticketInvitations)
      .values({
        id: newId(),
        title: `w${i}`,
        status: 'accepted',
        source: 'ai',
        createdAt: ts - (2 + i) * 24 * 3600_000,
        ...base,
      })
      .run();
  }
  assert.equal(invitationQuotaError(), '这周邀请有点多了，先歇两天');

  // 72h：最近婉拒
  resetAll();
  db.insert(ticketInvitations)
    .values({
      id: newId(),
      title: 'declined',
      status: 'declined',
      source: 'ai',
      createdAt: ts - 4 * 24 * 3600_000,
      resolvedAt: ts - 3600_000,
      ...base,
    })
    .run();
  assert.equal(invitationQuotaError(), '你刚婉拒过，三天内先不打扰');
});

test('createInvitation：静音时 ai 被拒（code=quota），page 仍可发', () => {
  setMuteUntil(now() + 3600_000);
  const ai = createInvitation({ title: 'AI 邀约' }, { source: 'ai' });
  assert.equal(ai.ok, false);
  if (!ai.ok) {
    assert.equal(ai.code, 'quota');
    assert.equal(ai.message, 'TA 说了今天先别找我，先不邀请');
  }
  assert.equal(db.select().from(ticketInvitations).all().length, 0);

  const page = createInvitation({ title: '手点邀约' }, { source: 'page' });
  assert.equal(page.ok, true);
  if (page.ok) {
    assert.equal(page.invitation.source, 'page');
    assert.equal(page.invitation.status, 'pending');
  }
  assert.equal(db.select().from(ticketInvitations).all().length, 1);
});

test('POST /tickets/invitations/:id/decline：mute 先校验后婉拒；today=+24h；ticket=+7d；缺省不静音', async () => {
  const makeInvite = () => {
    const r = createInvitation({ title: '待婉拒' }, { bypassQuota: true });
    assert.equal(r.ok, true);
    return r.ok ? r.invitation.id : '';
  };

  // 1) 非法 mute：400 且邀请仍 pending、不设静音
  const id1 = makeInvite();
  const bad = await app.inject({
    method: 'POST',
    url: `/api/tickets/invitations/${id1}/decline`,
    payload: { mute: 'forever' },
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, 'mute 只能是 today 或 ticket');
  assert.equal(db.select().from(ticketInvitations).all().find((x) => x.id === id1)?.status, 'pending');
  assert.equal(getMuteUntil(), null);
  assert.equal(getTicketMuteUntil(), null);

  // 2) 缺省 body：正常婉拒、不设静音
  const ok0 = await app.inject({
    method: 'POST',
    url: `/api/tickets/invitations/${id1}/decline`,
    payload: {},
  });
  assert.equal(ok0.statusCode, 200);
  assert.deepEqual(ok0.json(), { ok: true, muteUntil: null, ticketMuteUntil: null });
  assert.equal(db.select().from(ticketInvitations).all().find((x) => x.id === id1)?.status, 'declined');

  // 3) mute=today → muteUntil = now + 24h；且 AI 邀请被 C3 拦
  resetAll();
  const id2 = makeInvite();
  const tBefore = now();
  const t1 = await app.inject({
    method: 'POST',
    url: `/api/tickets/invitations/${id2}/decline`,
    payload: { mute: 'today' },
  });
  assert.equal(t1.statusCode, 200);
  const b1 = t1.json();
  assert.equal(b1.ok, true);
  assert.equal(b1.ticketMuteUntil, null);
  assert.equal(b1.muteUntil >= tBefore + 24 * 3600_000 - 1000, true);
  assert.equal(b1.muteUntil <= now() + 24 * 3600_000 + 1000, true);
  assert.equal(invitationQuotaError('ai'), 'TA 说了今天先别找我，先不邀请');
  // page 不受 C3 静音约束，但仍受原有 24h 配额约束（刚婉拒的这张是 ai 来源、创建于今天）
  assert.equal(invitationQuotaError('page'), '今天已经邀请过你了，明天再说');

  // 4) mute=ticket → ticketMuteUntil = now + 7d
  resetAll();
  const id3 = makeInvite();
  const tBefore3 = now();
  const t3 = await app.inject({
    method: 'POST',
    url: `/api/tickets/invitations/${id3}/decline`,
    payload: { mute: 'ticket' },
  });
  assert.equal(t3.statusCode, 200);
  const b3 = t3.json();
  assert.equal(b3.ok, true);
  assert.equal(b3.muteUntil, null);
  assert.equal(b3.ticketMuteUntil >= tBefore3 + 7 * 24 * 3600_000 - 1000, true);
  assert.equal(b3.ticketMuteUntil <= now() + 7 * 24 * 3600_000 + 1000, true);
  assert.equal(invitationQuotaError('ai'), 'TA 说了最近不想开新戏，先不邀请');

  // 5) 重复婉拒仍 409（原行为不变）
  const again = await app.inject({
    method: 'POST',
    url: `/api/tickets/invitations/${id3}/decline`,
    payload: {},
  });
  assert.equal(again.statusCode, 409);
});

test('declineInvitation 服务层：已处理的邀请返回 false', () => {
  const r = createInvitation({ title: 'x' }, { bypassQuota: true });
  assert.equal(r.ok, true);
  const id = r.ok ? r.invitation.id : '';
  assert.equal(declineInvitation(id).ok, true);
  assert.equal(declineInvitation(id).ok, false);
});

/* ==========================================================================
 * 5. 读工具
 * ========================================================================== */

test('read_todos：默认只列未完成（重复待办按 doneOn 今天判定）；includeDone 全列；空态', async () => {
  const readTodos = tool('read_todos');
  assert.equal(await readTodos.execute({}), '现在没有待办。');

  const ts = now();
  const today = todayKey();
  const ins = (text: string, extra: Partial<typeof todos.$inferInsert> = {}) =>
    db
      .insert(todos)
      .values({ id: newId(), text, repeat: 'none', done: false, createdAt: ts, updatedAt: ts, ...extra })
      .run();
  ins('买牛奶', { createdAt: ts - 5000 });
  ins('已完成的事', { done: true, createdAt: ts - 4000 });
  ins('每天喝水', { repeat: 'daily', doneOn: today, createdAt: ts - 3000 });
  ins('每天散步', { repeat: 'daily', doneOn: '2000-01-01', createdAt: ts - 2000 });
  ins('每周总结', { repeat: 'weekly', doneOn: today, createdAt: ts - 1000 });

  const def = await readTodos.execute({});
  assert.match(def, /^现在的待办（共 2 条）：\n/);
  assert.match(def, /1\) 买牛奶$/m);
  assert.match(def, /2\) 每天散步（每天重复）$/m);
  assert.equal(def.includes('已完成的事'), false);
  assert.equal(def.includes('每天喝水'), false);
  assert.equal(def.includes('每周总结'), false);

  const all = await readTodos.execute({ includeDone: true });
  assert.match(all, /^全部待办（共 5 条）：\n/);
  assert.equal(all.includes('已完成的事（已完成）'), true);
  assert.equal(all.includes('每天喝水（每天重复）（已完成）'), true);
  assert.equal(all.includes('每周总结（每周重复）（已完成）'), true);
});

test('read_schedule：按星期列课程；无配置省略周次；默认今天；空态', async () => {
  const readSchedule = tool('read_schedule');
  assert.equal(await readSchedule.execute({ day: 1 }), '这天没有课。');

  const ts = now();
  db.insert(courses)
    .values({
      id: newId(),
      name: '数学',
      day: 1,
      startPeriod: 1,
      endPeriod: 2,
      startWeek: 1,
      endWeek: 16,
      teacher: '王老师',
      location: '301',
      color: '#123456',
      createdAt: ts,
      updatedAt: ts,
    })
    .run();
  db.insert(courses)
    .values({
      id: newId(),
      name: '英语',
      day: 1,
      startPeriod: 3,
      endPeriod: 3,
      startWeek: 1,
      endWeek: 16,
      color: '#123456',
      createdAt: ts,
      updatedAt: ts,
    })
    .run();

  // 无 timetable_config：不显示周次
  const noCfg = await readSchedule.execute({ day: 1 });
  assert.equal(noCfg, '周一的课（共 2 门）：\n第 1-2 节 数学（老师：王老师，地点：301）\n第 3 节 英语');

  db.insert(timetableConfig)
    .values({ id: 'default', totalWeeks: 20, periodTimes: '[]', createdAt: ts, updatedAt: ts })
    .run();
  const withCfg = await readSchedule.execute({ day: 1 });
  assert.equal(withCfg, '周一的课（共 20 周）（共 2 门）：\n第 1-2 节 数学（老师：王老师，地点：301）\n第 3 节 英语');
  // 其它星期没课
  assert.equal(await readSchedule.execute({ day: 7 }), '这天没有课。');
});

test('read_schedule：不传 day 时取今天（独立断言）', async () => {
  const readSchedule = tool('read_schedule');
  const ts = now();
  const today = weekday1to7();
  db.insert(courses)
    .values({
      id: newId(),
      name: '今天的课',
      day: today,
      startPeriod: 5,
      endPeriod: 6,
      startWeek: 1,
      endWeek: 16,
      color: '#123456',
      createdAt: ts,
      updatedAt: ts,
    })
    .run();
  const out = await readSchedule.execute({});
  const names = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  assert.equal(out, `${names[today - 1]}的课（共 1 门）：\n第 5-6 节 今天的课`);
});

test('read_diaries：日期倒序、标题=首行去 #、摘要≤300、query 过滤、limit、空态', async () => {
  const readDiaries = tool('read_diaries');
  assert.equal(await readDiaries.execute({}), '最近没有日记。');

  const ts = now();
  const ins = (date: string, content: string) =>
    db
      .insert(diaries)
      .values({ id: newId(), date, author: 'me', content, createdAt: ts, updatedAt: ts })
      .run();
  ins('2026-12-18', '# 冬日散步\n今天去河边走了走，风很冷。\n\n但是很开心。');
  ins('2026-12-17', '没有标题的一篇\n第二行');
  ins('2026-12-16', '# 关于猫咪\n猫咪今天打翻了杯子。');

  const def = await readDiaries.execute({});
  assert.match(def, /^最近的日记：\n/);
  assert.equal(def.includes('【2026-12-18】冬日散步'), true);
  assert.equal(def.includes('【2026-12-17】没有标题的一篇'), true);
  assert.equal(def.includes('【2026-12-16】关于猫咪'), true);

  // limit
  const one = await readDiaries.execute({ limit: 1 });
  assert.equal(one.includes('【2026-12-18】冬日散步'), true);
  assert.equal(one.includes('【2026-12-17】'), false);

  // query 命中标题或正文
  const cat = await readDiaries.execute({ query: '猫咪' });
  assert.equal(cat.includes('【2026-12-16】关于猫咪'), true);
  assert.equal(cat.includes('冬日散步'), false);
  assert.equal(cat.includes('猫咪今天打翻了杯子。'), true);

  const none = await readDiaries.execute({ query: '不存在的关键词' });
  assert.equal(none, '最近没有日记。');

  // 摘要 ≤300
  db.insert(diaries)
    .values({ id: newId(), date: '2026-12-19', author: 'me', content: '长'.repeat(500), createdAt: ts, updatedAt: ts })
    .run();
  const long = await readDiaries.execute({ limit: 1 });
  const summaryPart = long.split('\n').slice(2).join('\n');
  assert.equal(summaryPart.length <= 300, true);
  assert.equal(summaryPart.length, 300);
});

test('read_projects：项目名 / 简介 / 文件数 / 对话数（与 GET /work/projects 同口径）；空态', async () => {
  const readProjects = tool('read_projects');
  assert.equal(await readProjects.execute({}), '还没有工作项目。');

  const ts = now();
  const c1 = newId();
  const c2 = newId();
  db.insert(ragCollections)
    .values({ id: c1, name: '木星计划', description: '把自动化做起来', createdAt: ts - 3000, updatedAt: ts - 3000 })
    .run();
  db.insert(ragCollections)
    .values({ id: c2, name: '空项目', description: '', createdAt: ts - 2000, updatedAt: ts - 2000 })
    .run();
  const d1 = newId();
  const d2 = newId();
  db.insert(ragDocuments)
    .values({ id: d1, title: '文档一', content: 'a', createdAt: ts, updatedAt: ts })
    .run();
  db.insert(ragDocuments)
    .values({ id: d2, title: '文档二', content: 'b', createdAt: ts, updatedAt: ts })
    .run();
  for (const docId of [d1, d2]) {
    db.insert(ragDocumentCollections).values({ id: newId(), documentId: docId, collectionId: c1, createdAt: ts }).run();
  }
  db.insert(conversations)
    .values({ id: newId(), title: '对话1', projectId: c1, createdAt: ts, updatedAt: ts })
    .run();
  db.insert(conversations)
    .values({ id: newId(), title: '已删对话', projectId: c1, createdAt: ts, updatedAt: ts, deletedAt: ts })
    .run();
  db.insert(conversations)
    .values({ id: newId(), title: '对话2', projectId: c2, createdAt: ts, updatedAt: ts })
    .run();

  const out = await readProjects.execute({});
  assert.equal(
    out,
    '工作项目（共 2 个）：\n《木星计划》— 把自动化做起来 · 文件 2 · 对话 1\n《空项目》— 暂无简介 · 文件 0 · 对话 1',
  );
});

/* ==========================================================================
 * 6. 工具列表 / 可见性
 * ========================================================================== */

test('listBuiltinTools 含 4 个读工具（requiresConfirm=false）；filterBuiltinTools 普通对话常开、剧目聊天不放行', () => {
  const all = listBuiltinTools();
  const names = all.map((t) => t.name);
  for (const n of ['read_todos', 'read_schedule', 'read_diaries', 'read_projects']) {
    assert.equal(names.includes(n), true, `缺少 ${n}`);
    assert.equal(tool(n).requiresConfirm, false);
  }

  const normal = filterBuiltinTools(all, { ticketMode: false, ragOn: false, hasImage: false, web: false }).map(
    (t) => t.name,
  );
  for (const n of [
    'incoming_call',
    'send_gift',
    'assign_task',
    'invite_ticket',
    'revise_invitation',
    'withdraw_invitation',
    'task_create',
    'artifact_save',
    'read_todos',
    'read_schedule',
    'read_diaries',
    'read_projects',
  ]) {
    assert.equal(normal.includes(n), true, `普通对话应可见 ${n}`);
  }
  assert.equal(normal.includes('web_search'), false);
  assert.equal(normal.includes('save_courses'), false);
  assert.equal(normal.includes('memo_add'), false);

  const webOn = filterBuiltinTools(all, { ticketMode: false, ragOn: true, hasImage: true, web: true }).map(
    (t) => t.name,
  );
  assert.equal(webOn.includes('web_search'), true);
  assert.equal(webOn.includes('save_courses'), true);
  assert.equal(webOn.includes('memo_add'), true);

  const ticket = filterBuiltinTools(all, { ticketMode: true, ragOn: false, hasImage: true, web: true }).map(
    (t) => t.name,
  );
  for (const n of ['invite_ticket', 'revise_invitation', 'withdraw_invitation']) {
    assert.equal(ticket.includes(n), true, `剧目聊天应可见 ${n}`);
  }
  for (const n of [
    'read_todos',
    'read_schedule',
    'read_diaries',
    'read_projects',
    'incoming_call',
    'send_gift',
    'assign_task',
    'web_search',
    'save_courses',
  ]) {
    assert.equal(ticket.includes(n), false, `剧目聊天不应可见 ${n}`);
  }
  const ticketRag = filterBuiltinTools(all, { ticketMode: true, ragOn: true, hasImage: false, web: false }).map(
    (t) => t.name,
  );
  assert.equal(ticketRag.includes('memo_add'), true);
});

/* ==========================================================================
 * 7. to-life target note / todo / wish
 * ========================================================================== */

async function createArtifact(title: string, content: string, kind = 'doc'): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/work/artifacts',
    payload: { title, content, kind },
  });
  assert.equal(res.statusCode, 201);
  return res.json().id as string;
}

test('to-life target=todo：文案 / 摘要去围栏 / 不落 notes；缺省仍是 note', async () => {
  const content = '第一段\n\n```js\nconst a = 1;\n```\n最后一段';
  const id = await createArtifact('木星日报', content);
  const expectedSummary = '第一段 const a = 1; 最后一段';

  const res = await app.inject({
    method: 'POST',
    url: `/api/work/artifacts/${id}/to-life`,
    payload: { target: 'todo' },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.type, 'todo');
  assert.equal(body.title, '木星日报');

  const rows = db.select().from(todos).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, body.id);
  assert.equal(rows[0].text, '处理产出物：木星日报');
  assert.equal(rows[0].note, expectedSummary);
  assert.equal(rows[0].repeat, 'none');
  assert.equal(rows[0].done, false);
  assert.equal(db.select().from(notes).all().length, 0);
  assert.equal(db.select().from(pluginWishlist).all().length, 0);

  // 缺省 target = note（原行为不变）
  const noteRes = await app.inject({ method: 'POST', url: `/api/work/artifacts/${id}/to-life`, payload: {} });
  assert.equal(noteRes.statusCode, 200);
  assert.equal(noteRes.json().type, 'note');
  assert.equal(db.select().from(notes).all().length, 1);
  assert.equal(db.select().from(todos).all().length, 1);
});

test('to-life target=wish：content / sortOrder=max+10 / 字段；摘要与标题截断', async () => {
  const ts = now();
  db.insert(pluginWishlist)
    .values({ id: newId(), content: '已有愿望', isTodo: false, completed: false, sortOrder: 100, createdAt: ts, updatedAt: ts })
    .run();

  const id = await createArtifact('超长标题' + '标'.repeat(80), '长'.repeat(400));
  const res = await app.inject({
    method: 'POST',
    url: `/api/work/artifacts/${id}/to-life`,
    payload: { target: 'wish' },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.type, 'wish');

  const wish = db.select().from(pluginWishlist).all().find((w) => w.id === body.id);
  assert.ok(wish);
  assert.equal(wish.content.startsWith(`产出物：超长标题${'标'.repeat(80)}\n\n`), true);
  assert.equal(wish.content.length, '产出物：'.length + '超长标题'.length + 80 + 2 + 300);
  assert.equal(wish.isTodo, false);
  assert.equal(wish.completed, false);
  assert.equal(wish.completedAt, null);
  assert.equal(wish.sortOrder, 110);
  assert.equal(wish.folderId, '');
  assert.equal(wish.tags, '产出物');
  assert.equal(db.select().from(notes).all().length, 0);

  // todo 标题截断：text ≤ 80
  const res2 = await app.inject({
    method: 'POST',
    url: `/api/work/artifacts/${id}/to-life`,
    payload: { target: 'todo' },
  });
  assert.equal(res2.statusCode, 200);
  const todo = db.select().from(todos).all()[0];
  assert.equal(todo.text.length, 80);
  assert.equal(todo.text.startsWith('处理产出物：超长标题'), true);
  assert.equal(todo.note.length, 300);

  // 不过围栏的普通正文：摘要折叠空白
  const id2 = await createArtifact('普通文档', '第一行\n第二行   第三行');
  const r3 = await app.inject({
    method: 'POST',
    url: `/api/work/artifacts/${id2}/to-life`,
    payload: { target: 'todo' },
  });
  assert.equal(r3.statusCode, 200);
  assert.equal(db.select().from(todos).all().find((t) => t.id === r3.json().id)?.note, '第一行 第二行 第三行');
});

test('to-life：非法 target 400 且不落任何行；不存在的产出物 404', async () => {
  const id = await createArtifact('标题', '正文');
  const bad = await app.inject({
    method: 'POST',
    url: `/api/work/artifacts/${id}/to-life`,
    payload: { target: 'diary' },
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, 'target 只能是 note / todo / wish');
  assert.equal(db.select().from(todos).all().length, 0);
  assert.equal(db.select().from(pluginWishlist).all().length, 0);
  assert.equal(db.select().from(notes).all().length, 0);

  const missing = await app.inject({
    method: 'POST',
    url: '/api/work/artifacts/not-exist/to-life',
    payload: { target: 'todo' },
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error, '产出物不存在');
});
