// M4-BE（2026-12-18）票聊线 A 组后端回归：
//   - POST /tickets/:id/messages { clientId }：同票同 clientId 幂等（二次 200 同 id、不重复插入、不改已有行；不同票可同 clientId）
//   - PATCH /tickets/:id/messages/:msgId：content/meta 分改与同改、meta 整体替换、trim、404/400 校验、跨票/已删 404
//   - DELETE /tickets/:id/messages/:msgId：无 after 只软删单条；after=1 软删本条及之后（前面保留）；已删再删 404
//   - 既有清空路由 DELETE /tickets/:id/messages 不回归
//   - POST /chat/draft { ticketId }：system 注入票聊人格块 + 最近 10 条对话；无 ticketId 与 M1 一致；票不存在 404；不写库
//   - POST /chat/stream 票聊 + intent:'continue'：system 含票聊块与【继续写】、末条 assistant 放行、不走小剧场旁路
//   - 迁移幂等：旧库副本（合成 + 真备份副本）与 initDatabase() 重复执行，client_id 列 + 部分唯一索引存在、行数不变
// 独立临时库（tests/_setup.ts 把 DATABASE_PATH 指到系统临时目录）；模型用本地 mock HTTP（流式 + 非流式）。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { db, initDatabase, migrateTicketMessageClientId } from '../src/db/client.js';
import {
  memories,
  messages,
  stations,
  ticketInvitations,
  ticketMessages,
  tickets,
  tokenUsage,
} from '../src/db/schema.js';
import { ticketRoutes } from '../src/routes/tickets.js';
import { chatRoutes } from '../src/routes/chat.js';
import { setSetting } from '../src/routes/settings.js';

/* ------------------------------ mock 模型服务 ------------------------------ */

let mockMode: 'ok' | 'fail' = 'fail';
let mockStreamText = '';
let mockContent = '';
let mockRequests: { url: string; body: any }[] = [];

const mockServer: Server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    let body: any = {};
    try {
      body = JSON.parse(raw || '{}');
    } catch {
      body = { raw };
    }
    mockRequests.push({ url: req.url ?? '', body });
    if (mockMode === 'fail') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'mock model down' } }));
      return;
    }
    // 流式请求（/chat/stream 的聊天模型调用）：SSE delta
    if (body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: mockStreamText } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    // 非流式请求（/chat/draft 等）：普通 chat.completion JSON
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock-completion',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: mockContent }, finish_reason: 'stop' }],
      }),
    );
  });
});

/* ------------------------------ 脚手架 ------------------------------ */

let app: FastifyInstance;

function inject(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url: `/api${url}`,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

/** 每个用例独立：清空消息/记忆/票表 + mock 状态 */
function reset(): void {
  db.delete(tokenUsage).run();
  db.delete(ticketMessages).run();
  db.delete(ticketInvitations).run();
  db.delete(tickets).run();
  db.delete(messages).run();
  db.delete(memories).run();
  mockMode = 'fail';
  mockStreamText = '';
  mockContent = '';
  mockRequests = [];
}

before(async () => {
  initDatabase();
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockServer.address() as AddressInfo).port;
  db.delete(stations).run();
  setSetting('api.baseUrl', `http://127.0.0.1:${port}/v1`);
  setSetting('api.apiKey', 'test-key');
  setSetting('model.default', 'mock-model');
  setSetting('model.viaPhone', false);
  app = Fastify();
  await app.register(ticketRoutes, { prefix: '/api' });
  await app.register(chatRoutes, { prefix: '/api' });
  await app.ready();
});

beforeEach(() => reset());

after(async () => {
  try {
    await app.close();
  } catch {
    /* ignore */
  }
  await new Promise<void>((resolve) => mockServer.close(() => resolve()));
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
        /* 临时目录，尽力而为 */
      }
    }
  }
});

/* ------------------------------ 小工具 ------------------------------ */

async function createTicket(fields: Record<string, unknown> = {}): Promise<string> {
  const res = await inject('POST', '/tickets', fields);
  assert.equal(res.statusCode, 201, res.body);
  return res.json().id as string;
}

function postMsg(ticketId: string, body: Record<string, unknown>) {
  return inject('POST', `/tickets/${ticketId}/messages`, body);
}

async function addMsg(ticketId: string, role: 'user' | 'assistant', content: string, extra: Record<string, unknown> = {}) {
  const res = await postMsg(ticketId, { role, content, ...extra });
  assert.equal(res.statusCode, 201, res.body);
  return res.json() as { id: string; createdAt: number };
}

async function listMsgs(ticketId: string): Promise<any[]> {
  const res = await inject('GET', `/tickets/${ticketId}/messages`);
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

/** 直接读库（含已软删行），用于核对落库真实状态 */
function rawRows(ticketId?: string) {
  const rows = db.select().from(ticketMessages).all();
  return ticketId ? rows.filter((r) => r.ticketId === ticketId) : rows;
}

function parseSse(raw: string): any[] {
  return raw
    .split('\n\n')
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.startsWith('data:'))
    .map((chunk) => JSON.parse(chunk.slice(5).trim()));
}

/** 聊天模型调用（流式，/chat/stream 主循环） */
function chatStreamRequests() {
  return mockRequests.filter((r) => r.body?.stream === true);
}

/** 代笔调用（非流式，system 里带「替用户写下一句」） */
function draftRequests() {
  return mockRequests.filter(
    (r) =>
      Array.isArray(r.body?.messages) &&
      r.body.messages[0]?.role === 'system' &&
      String(r.body.messages[0]?.content ?? '').includes('替用户写下一句'),
  );
}

/* ============================== 1. POST /tickets/:id/messages { clientId } 幂等 ============================== */

test('POST /tickets/:id/messages clientId 幂等：二次 200 同 id 且行数 1、不改已有行；不同 clientId / 不同票各自插入', async () => {
  const tA = await createTicket({ title: '雨夜重逢' });
  const tB = await createTicket({ title: '另一张票' });

  // 首次 → 201 { id, createdAt }
  const r1 = await postMsg(tA, { role: 'user', content: '第一句', clientId: 'local-1' });
  assert.equal(r1.statusCode, 201, r1.body);
  const first = r1.json();
  assert.equal(typeof first.id, 'string');
  assert.equal(typeof first.createdAt, 'number');

  // 同票同 clientId 二次（即便 content/meta 不同）→ 200 同 id 同 createdAt；不重复插入、不改已有行
  const r2 = await postMsg(tA, { role: 'user', content: '第一句（重放，内容不同）', meta: { x: 1 }, clientId: 'local-1' });
  assert.equal(r2.statusCode, 200, r2.body);
  assert.deepEqual(r2.json(), { id: first.id, createdAt: first.createdAt });
  let rows = rawRows(tA);
  assert.equal(rows.length, 1, '同 clientId 二次不应重复插入');
  assert.equal(rows[0].content, '第一句', '已有行内容不应被重放覆盖');
  assert.equal(rows[0].meta, null, '已有行 meta 不应被重放覆盖');
  assert.equal(rows[0].clientId, 'local-1');
  let list = await listMsgs(tA);
  assert.equal(list.length, 1);
  assert.equal(list[0].content, '第一句');

  // clientId 前后空格：trim 后等价（≤120 字）
  const r2b = await postMsg(tA, { role: 'user', content: '第一句', clientId: '  local-1  ' });
  assert.equal(r2b.statusCode, 200, r2b.body);
  assert.equal(r2b.json().id, first.id);
  assert.equal(rawRows(tA).length, 1);

  // 不同 clientId → 新插一行
  const r3 = await postMsg(tA, { role: 'assistant', content: '第二句', clientId: 'local-2' });
  assert.equal(r3.statusCode, 201, r3.body);
  assert.notEqual(r3.json().id, first.id);
  assert.equal(rawRows(tA).length, 2);

  // 不同票可同 clientId → 各自插入
  const r4 = await postMsg(tB, { role: 'user', content: '另一张票的第一句', clientId: 'local-1' });
  assert.equal(r4.statusCode, 201, r4.body);
  assert.notEqual(r4.json().id, first.id);
  assert.equal(rawRows(tA).length, 2, 'B 票插入不应影响 A 票行数');
  assert.equal(rawRows(tB).length, 1);

  // 空串 / 纯空白 clientId 视为未传：相同内容各插一行（无幂等键）
  const r5 = await postMsg(tA, { role: 'user', content: '无幂等键', clientId: '   ' });
  const r6 = await postMsg(tA, { role: 'user', content: '无幂等键', clientId: '' });
  assert.equal(r5.statusCode, 201, r5.body);
  assert.equal(r6.statusCode, 201, r6.body);
  assert.notEqual(r5.json().id, r6.json().id);
  assert.equal(rawRows(tA).length, 4);
  assert.equal(rawRows(tA).filter((r) => r.clientId == null).length, 2, '空 clientId 入库应为 NULL');

  // 现有校验保持：content 空 → 400（即使带 clientId）；票不存在 → 404
  const bad = await postMsg(tA, { role: 'user', content: '   ', clientId: 'local-1' });
  assert.equal(bad.statusCode, 400, bad.body);
  assert.deepEqual(bad.json(), { message: 'content 必填' });
  const nf = await postMsg('no-such-ticket', { role: 'user', content: 'x', clientId: 'local-1' });
  assert.equal(nf.statusCode, 404, nf.body);
  assert.deepEqual(nf.json(), { message: '票不存在' });
  assert.equal(rawRows(tA).length, 4, '校验失败不应插行');

  // 同一 clientId 在已软删后重放：部分唯一索引仍覆盖 → 200 返回已有（含已删）行，不再插入、不复活
  const one = await addMsg(tA, 'user', '待删', { clientId: 'local-del' });
  const del = await inject('DELETE', `/tickets/${tA}/messages/${one.id}`);
  assert.equal(del.statusCode, 200, del.body);
  const replay = await postMsg(tA, { role: 'user', content: '待删', clientId: 'local-del' });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.deepEqual(replay.json(), { id: one.id, createdAt: one.createdAt });
  assert.equal(rawRows(tA).filter((r) => r.clientId === 'local-del').length, 1, '已删 clientId 也不应重复插入');
  assert.equal((await listMsgs(tA)).some((m) => m.id === one.id), false, '已删行不应被复活/出现在列表里');
});

/* ============================== 2. PATCH /tickets/:id/messages/:msgId ============================== */

test('PATCH 消息：content / meta 分改与同改、trim、meta 整替、响应字段与校验（404/400）', async () => {
  const tA = await createTicket({ title: '雨夜重逢' });
  const tB = await createTicket({ title: '另一张票' });
  const m1 = await addMsg(tA, 'user', '原来的用户话');
  const oldMeta = { ticket: { ticketId: tA, title: '旧票卡' }, extra: 1 };
  const m2 = await addMsg(tA, 'assistant', '原来的助手话', { meta: oldMeta });
  const other = await addMsg(tB, 'assistant', '别的票的消息', { meta: { ticket: { title: 'B 票卡' } } });

  // 1) 只传 content：trim 后入库；meta 保留；响应 {ok,id,role,content,meta,createdAt}
  let res = await inject('PATCH', `/tickets/${tA}/messages/${m2.id}`, { content: '  改过的助手话  ' });
  assert.equal(res.statusCode, 200, res.body);
  let j = res.json();
  assert.deepEqual(j, {
    ok: true,
    id: m2.id,
    role: 'assistant',
    content: '改过的助手话',
    meta: oldMeta,
    createdAt: m2.createdAt,
  });
  let list = await listMsgs(tA);
  assert.equal(list.find((m) => m.id === m2.id).content, '改过的助手话');
  assert.deepEqual(list.find((m) => m.id === m2.id).meta, oldMeta, '只改 content 不应动 meta');
  assert.equal(rawRows(tA).find((r) => r.id === m2.id).content, '改过的助手话');
  assert.equal(rawRows(tA).find((r) => r.id === m2.id).role, 'assistant', 'role 不应被改');
  assert.equal(rawRows(tA).find((r) => r.id === m2.id).createdAt, m2.createdAt, 'createdAt 不应被改');

  // 2) 只传 meta：整体替换（旧 meta 的 extra 不保留）；content 不动
  const nextMeta = { rewrites: [{ content: '旧版' }, { content: '新版' }], rewriteIndex: 1, ticket: { title: '新版票卡' } };
  res = await inject('PATCH', `/tickets/${tA}/messages/${m2.id}`, { meta: nextMeta });
  assert.equal(res.statusCode, 200, res.body);
  j = res.json();
  assert.equal(j.content, '改过的助手话', '只改 meta 不应动 content');
  assert.deepEqual(j.meta, nextMeta, 'meta 应整体替换');
  assert.equal(j.meta.extra, undefined, '旧 meta 字段不应残留');
  assert.equal(j.role, 'assistant');
  assert.equal(j.createdAt, m2.createdAt);
  assert.deepEqual((await listMsgs(tA)).find((m) => m.id === m2.id).meta, nextMeta);

  // 3) content + meta 同改（版本切换同时换正文与票卡）
  const thirdMeta = { rewrites: [{ content: '旧版' }, { content: '第三版' }], rewriteIndex: 1, ticket: { title: '第三版票卡' } };
  res = await inject('PATCH', `/tickets/${tA}/messages/${m2.id}`, { content: '  第三版  ', meta: thirdMeta });
  assert.equal(res.statusCode, 200, res.body);
  j = res.json();
  assert.equal(j.content, '第三版');
  assert.deepEqual(j.meta, thirdMeta);

  // 4) meta 传 JSON 字符串（旧前端写法）→ 解析后入库、响应为对象
  res = await inject('PATCH', `/tickets/${tA}/messages/${m2.id}`, { meta: JSON.stringify({ ticket: { title: '字符串票卡' } }) });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json().meta, { ticket: { title: '字符串票卡' } });
  assert.equal(res.json().content, '第三版');

  // 5) meta: null 清空 → 响应 meta null，content 不动
  res = await inject('PATCH', `/tickets/${tA}/messages/${m2.id}`, { meta: null });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().meta, null);
  assert.equal(res.json().content, '第三版');
  assert.equal(rawRows(tA).find((r) => r.id === m2.id).meta, null);

  // 6) content 空 / 纯空白 / 非字符串 → 400「content 不能为空」，不改库
  res = await inject('PATCH', `/tickets/${tA}/messages/${m2.id}`, { content: '   ' });
  assert.equal(res.statusCode, 400, res.body);
  assert.deepEqual(res.json(), { message: 'content 不能为空' });
  res = await inject('PATCH', `/tickets/${tA}/messages/${m2.id}`, { content: 123 });
  assert.equal(res.statusCode, 400, res.body);
  assert.deepEqual(res.json(), { message: 'content 不能为空' });
  res = await inject('PATCH', `/tickets/${tA}/messages/${m2.id}`, { content: '   ', meta: { x: 1 } });
  assert.equal(res.statusCode, 400, res.body);
  assert.equal(rawRows(tA).find((r) => r.id === m2.id).content, '第三版', '校验失败不应改库');
  assert.equal(rawRows(tA).find((r) => r.id === m2.id).meta, null, '校验失败不应改 meta');

  // 7) 空 body（content、meta 都没传）→ 400（契约：至少一项），不改库
  res = await inject('PATCH', `/tickets/${tA}/messages/${m2.id}`, {});
  assert.equal(res.statusCode, 400, res.body);
  assert.match(String(res.json().message), /没有要更新的字段/);
  res = await inject('PATCH', `/tickets/${tA}/messages/${m2.id}`, { role: 'user', clientId: 'x' });
  assert.equal(res.statusCode, 400, res.body, 'role/clientId 不是可更新字段');
  assert.equal(rawRows(tA).find((r) => r.id === m2.id).role, 'assistant');

  // 8) 404：票不存在 / 消息不存在 / 跨票消息 / 已软删消息
  res = await inject('PATCH', `/tickets/no-such-ticket/messages/${m2.id}`, { content: 'x' });
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { message: '票不存在' });

  res = await inject('PATCH', `/tickets/${tA}/messages/no-such-msg`, { content: 'x' });
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { message: '消息不存在' });

  res = await inject('PATCH', `/tickets/${tA}/messages/${other.id}`, { content: '跨票改' });
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { message: '消息不存在' });
  res = await inject('PATCH', `/tickets/${tB}/messages/${m2.id}`, { content: '跨票改' });
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { message: '消息不存在' });
  // 跨票尝试不改动任何一边
  assert.equal((await listMsgs(tB)).find((m) => m.id === other.id).content, '别的票的消息');
  assert.deepEqual((await listMsgs(tB)).find((m) => m.id === other.id).meta, { ticket: { title: 'B 票卡' } });
  assert.equal(rawRows(tB).find((r) => r.id === other.id).content, '别的票的消息');
  assert.equal(rawRows(tA).find((r) => r.id === m2.id).content, '第三版');

  // 已软删消息再 PATCH → 404「消息不存在」
  res = await inject('DELETE', `/tickets/${tA}/messages/${m1.id}`);
  assert.equal(res.statusCode, 200, res.body);
  res = await inject('PATCH', `/tickets/${tA}/messages/${m1.id}`, { content: '删后改' });
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { message: '消息不存在' });
  assert.equal((await listMsgs(tA)).some((m) => m.id === m1.id), false);
});

/* ============================== 3. DELETE /tickets/:id/messages/:msgId ============================== */

test('DELETE 单条 vs after=1：单条只删一行、after=1 删本条及之后（前面保留）、已删再删 404、跨票 404', async () => {
  const tA = await createTicket({ title: '删除单条测试' });
  const tB = await createTicket({ title: '旁票' });
  const ms = [] as { id: string; createdAt: number }[];
  for (const [role, content] of [
    ['user', '一'],
    ['assistant', '二'],
    ['user', '三'],
    ['assistant', '四'],
  ] as const) {
    ms.push(await addMsg(tA, role, content));
  }
  const bMsg = await addMsg(tB, 'user', 'B 票消息');

  // 1) 无 after：只软删这一条，前后都保留
  let res = await inject('DELETE', `/tickets/${tA}/messages/${ms[1].id}`);
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { ok: true, deleted: 1 });
  let list = await listMsgs(tA);
  assert.deepEqual(
    list.map((m) => m.id),
    [ms[0].id, ms[2].id, ms[3].id],
    '只应删掉第 2 条，前后保留',
  );
  let rows = rawRows(tA);
  assert.notEqual(rows.find((r) => r.id === ms[1].id).deletedAt, null, '目标行应被软删');
  for (const i of [0, 2, 3]) assert.equal(rows.find((r) => r.id === ms[i].id).deletedAt, null, `第 ${i + 1} 条不应被删`);
  assert.equal((await listMsgs(tB)).length, 1, 'A 票删除不应影响 B 票');

  // 2) 已删再删 → 404「消息不存在」
  res = await inject('DELETE', `/tickets/${tA}/messages/${ms[1].id}`);
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { message: '消息不存在' });

  // 3) after 非 '1'（如 after=0）按单条处理
  res = await inject('DELETE', `/tickets/${tA}/messages/${ms[2].id}?after=0`);
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { ok: true, deleted: 1 });
  list = await listMsgs(tA);
  assert.deepEqual(
    list.map((m) => m.id),
    [ms[0].id, ms[3].id],
    'after=0 不应批量删',
  );

  // 4) after=1：删本条及之后（含本条；中间已删的不重复计数）；前面保留
  res = await inject('DELETE', `/tickets/${tA}/messages/${ms[0].id}?after=1`);
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { ok: true, deleted: 2 }, 'ms[0] 与 ms[3] 本次新删；ms[1]/ms[2] 已删不重复计数');
  assert.deepEqual(await listMsgs(tA), [], '第一条及之后应全部删掉');
  rows = rawRows(tA);
  assert.ok(rows.every((r) => r.deletedAt != null), 'A 票全部行应已软删');
  assert.equal(rows.length, 4, '软删不应物理删行');
  // B 票不受影响
  assert.deepEqual(
    (await listMsgs(tB)).map((m) => m.id),
    [bMsg.id],
  );
  assert.equal(rawRows(tB).find((r) => r.id === bMsg.id).deletedAt, null);

  // 5) after=1 从中间删：前面保留（重新建一张票，覆盖「已删的不计数」）
  const tC = await createTicket({ title: 'after 中段' });
  const cms = [] as { id: string }[];
  for (const c of ['甲', '乙', '丙', '丁']) cms.push(await addMsg(tC, 'user', c));
  // 先单删「丙」
  res = await inject('DELETE', `/tickets/${tC}/messages/${cms[2].id}`);
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { ok: true, deleted: 1 });
  // 再删「乙」及之后：新删「乙」「丁」=2（「丙」已删不计数）
  res = await inject('DELETE', `/tickets/${tC}/messages/${cms[1].id}?after=1`);
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { ok: true, deleted: 2 });
  list = await listMsgs(tC);
  assert.deepEqual(
    list.map((m) => m.id),
    [cms[0].id],
    '只应保留「甲」',
  );
  assert.equal(list[0].content, '甲');

  // 6) after=1 删最后一条：只删它自己，前面保留
  const tD = await createTicket({ title: 'after 末条' });
  const d1 = await addMsg(tD, 'user', '前');
  const d2 = await addMsg(tD, 'assistant', '后');
  res = await inject('DELETE', `/tickets/${tD}/messages/${d2.id}?after=1`);
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { ok: true, deleted: 1 });
  list = await listMsgs(tD);
  assert.deepEqual(
    list.map((m) => m.id),
    [d1.id],
  );

  // 7) 404：票不存在 / 消息不存在 / 跨票消息
  res = await inject('DELETE', `/tickets/no-such-ticket/messages/${d1.id}`);
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { message: '票不存在' });

  res = await inject('DELETE', `/tickets/${tD}/messages/no-such-msg`);
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { message: '消息不存在' });

  res = await inject('DELETE', `/tickets/${tD}/messages/${bMsg.id}`);
  assert.equal(res.statusCode, 404, res.body);
  assert.deepEqual(res.json(), { message: '消息不存在' });
  assert.equal((await listMsgs(tB)).length, 1, '跨票删除不应影响 B 票消息');
  assert.equal((await listMsgs(tD)).length, 1, '跨票删除不应影响本票消息');
});

test('清空路由 DELETE /tickets/:id/messages 不回归：只软删该票全部消息，返回 {ok:true}', async () => {
  const tA = await createTicket({ title: '清空 A' });
  const tB = await createTicket({ title: '清空 B' });
  await addMsg(tA, 'user', 'A1');
  await addMsg(tA, 'assistant', 'A2');
  const b = await addMsg(tB, 'user', 'B1');

  const res = await inject('DELETE', `/tickets/${tA}/messages`);
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { ok: true });
  assert.deepEqual(await listMsgs(tA), []);
  assert.equal(rawRows(tA).every((r) => r.deletedAt != null), true, '清空应为软删');
  assert.equal(rawRows(tB).length, 1, '不应影响其它票');
  assert.deepEqual(
    (await listMsgs(tB)).map((m) => m.id),
    [b.id],
  );

  // 清空后仍可继续发新消息（新 clientId）
  const again = await postMsg(tA, { role: 'user', content: '清空后再发', clientId: 'fresh' });
  assert.equal(again.statusCode, 201, again.body);
  assert.equal((await listMsgs(tA)).length, 1);

  // 清空不存在的票：保持既有行为（不校验票、返回 {ok:true}）
  const nf = await inject('DELETE', '/tickets/no-such-ticket/messages');
  assert.equal(nf.statusCode, 200, nf.body);
  assert.deepEqual(nf.json(), { ok: true });
});

/* ============================== 4. POST /chat/draft { ticketId } ============================== */

test('POST /chat/draft ticketId：system 注入票聊人格块 + 最近 10 条对话；不写库、不调工具', async () => {
  const tid = await createTicket({
    title: '雨夜重逢',
    charName: '阿岚',
    userName: '阿青',
    charIdentity: '旧书店店主，话少，习惯把伞往你那边偏',
    userIdentity: '常来躲雨的客人',
    worldview: '梅雨季的旧书店',
    category: '对戏',
  });
  mockMode = 'ok';
  mockContent = '"（把伞往你那边偏了偏）雨还没停，再坐会儿。"';

  const res = await inject('POST', '/chat/draft', {
    messages: [
      { role: 'user', content: '那我再坐一会儿' },
      { role: 'assistant', content: '（合上手里的书）好。' },
    ],
    ticketId: tid,
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { text: '（把伞往你那边偏了偏）雨还没停，再坐会儿。' });

  const reqs = draftRequests();
  assert.equal(reqs.length, 1, `应只调一次代笔模型，实际 ${reqs.length}`);
  const req = reqs[0].body;
  assert.equal(req.stream ?? false, false, '代笔应走非流式');
  assert.equal(req.messages.length, 2, '代笔只发 system + 1 条 user');
  assert.equal(req.temperature, 0.7);
  assert.equal(req.max_tokens, 300);
  const sys = String(req.messages[0]?.content ?? '');
  // M1 代笔指令仍在 system 首段 + 票聊人格块（与 stream 一致）
  assert.match(sys, /替用户写下一句/);
  assert.ok(sys.indexOf('替用户写下一句') < sys.indexOf('【当前剧目】'), '代笔指令在前，票聊人格块随后');
  assert.match(sys, /【当前剧目】雨夜重逢/);
  assert.match(sys, /AI 参演人：阿岚/);
  assert.match(sys, /我的参演人：阿青/);
  assert.match(sys, /旧书店店主，话少，习惯把伞往你那边偏/);
  assert.match(sys, /常来躲雨的客人/);
  assert.match(sys, /【世界观】梅雨季的旧书店/);
  assert.match(sys, /【分类】对戏/);
  assert.match(sys, /【回复格式（必须遵守）】/);
  // 请求自带 messages 的最近上下文照常映射为 我/对方
  const user = String(req.messages[1]?.content ?? '');
  assert.ok(user.includes('我：那我再坐一会儿'), `应带用户上下文：${user}`);
  assert.ok(user.includes('对方：（合上手里的书）好。'), `应带对方上下文：${user}`);
  assert.ok(user.includes('请替「我」写下一句'));
  // 不写任何库
  assert.equal(db.select().from(ticketMessages).all().length, 0, '代笔不应写 ticket_messages');
  assert.equal(db.select().from(messages).all().length, 0, '代笔不应写 messages');
  assert.equal(db.select().from(memories).all().length, 0, '代笔不应写 memories');
  assert.equal(db.select().from(tokenUsage).all().length, 0, '代笔不应写 token_usage');

  // 最近 10 条上限：12 条只带最后 10 条（与 M1 一致）
  mockRequests = [];
  const many = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `消息${i + 1}`,
  }));
  const res2 = await inject('POST', '/chat/draft', { messages: many, ticketId: tid });
  assert.equal(res2.statusCode, 200, res2.body);
  const reqs2 = draftRequests();
  assert.equal(reqs2.length, 1);
  const user2 = String(reqs2[0].body.messages[1]?.content ?? '');
  // 用带换行的完整行匹配，避免「消息1」误命中「消息10/11/12」
  assert.equal(user2.includes('我：消息1\n'), false, '超过 10 条时更早的上下文应被截掉');
  assert.equal(user2.includes('对方：消息2\n'), false, '超过 10 条时更早的上下文应被截掉');
  assert.equal(user2.includes('我：消息3\n'), true, '应保留第 3 条（最近 10 条起点）');
  assert.equal(user2.includes('对方：消息12\n'), true, '应保留最后一条');
});

test('POST /chat/draft 票不存在 → 404「票不存在」且不调模型；无 ticketId / 空 ticketId 与 M1 完全一致', async () => {
  mockMode = 'ok';
  mockContent = '好呀，那我们晚点见。';

  // 1) 不存在的票 → 404 {error, message}，不调模型
  const bad = await inject('POST', '/chat/draft', {
    messages: [{ role: 'user', content: '在吗' }],
    ticketId: 'no-such-ticket',
  });
  assert.equal(bad.statusCode, 404, bad.body);
  assert.deepEqual(bad.json(), { error: '票不存在', message: '票不存在' });
  assert.equal(mockRequests.length, 0, '票不存在时不应调用模型');
  assert.equal(db.select().from(ticketMessages).all().length, 0);

  // 2) 已软删的票同样视为不存在
  const tid = await createTicket({ title: '将被删除的票' });
  const del = await inject('DELETE', `/tickets/${tid}`);
  assert.equal(del.statusCode, 200, del.body);
  const gone = await inject('POST', '/chat/draft', {
    messages: [{ role: 'user', content: '在吗' }],
    ticketId: tid,
  });
  assert.equal(gone.statusCode, 404, gone.body);
  assert.deepEqual(gone.json(), { error: '票不存在', message: '票不存在' });
  assert.equal(mockRequests.length, 0);

  // 3) 不传 ticketId：与 M1 完全一致（system 只有代笔指令 + 语气提示，无票聊块）
  const plain = await inject('POST', '/chat/draft', {
    messages: [
      { role: 'user', content: '明天有空吗' },
      { role: 'assistant', content: '看情况，怎么了？' },
    ],
    chatMode: 'daily',
  });
  assert.equal(plain.statusCode, 200, plain.body);
  assert.deepEqual(plain.json(), { text: '好呀，那我们晚点见。' });
  let reqs = draftRequests();
  assert.equal(reqs.length, 1);
  let sys = String(reqs[0].body.messages[0]?.content ?? '');
  assert.match(sys, /替用户写下一句/);
  assert.match(sys, /只输出要发的话本身/);
  assert.match(sys, /日常轻快，1–2 句就好。/);
  assert.equal(sys.includes('【当前剧目】'), false, '无 ticketId 不应出现票聊块');
  assert.equal(sys.includes('【回复格式（必须遵守）】'), false, '无 ticketId 不应出现票聊回复格式');

  // 4) 空串 / 纯空白 ticketId 视为未传
  mockRequests = [];
  const blank = await inject('POST', '/chat/draft', {
    messages: [{ role: 'user', content: '在吗' }],
    ticketId: '   ',
  });
  assert.equal(blank.statusCode, 200, blank.body);
  reqs = draftRequests();
  assert.equal(reqs.length, 1);
  sys = String(reqs[0].body.messages[0]?.content ?? '');
  assert.equal(sys.includes('【当前剧目】'), false);
});

/* ============================== 5. POST /chat/stream 票聊 + intent:'continue' ============================== */

test('POST /chat/stream 票聊 + intent:continue：system 含票聊块与【继续写】、末条 assistant 放行、不被小剧场旁路拦截', async () => {
  const tid = await createTicket({
    title: '雨夜重逢',
    charName: '阿岚',
    userName: '阿青',
    charIdentity: '旧书店店主，话少',
    worldview: '梅雨季的旧书店',
    category: '对戏',
  });
  mockMode = 'ok';
  mockStreamText = '（把伞往你那边又偏了偏）那就再坐一会儿。';
  mockContent = '不应走小剧场';

  const res = await inject('POST', '/chat/stream', {
    messages: [
      { role: 'user', content: '$暂停当前剧情，写一篇《雨夜重逢》的小剧场' },
      { role: 'assistant', content: '（合上手里的书）雨还没停。' },
    ],
    ticketId: tid,
    intent: 'continue',
    rag: false,
    longChat: false,
  });
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  const deltas = events
    .filter((e) => e.type === 'delta')
    .map((e) => e.content)
    .join('');
  assert.equal(deltas, '（把伞往你那边又偏了偏）那就再坐一会儿。', '应走普通续写（模型流式输出），而不是小剧场短句');
  assert.equal(events.some((e) => e.type === 'error'), false, `不应有 error 事件：${res.body}`);
  assert.equal(events.some((e) => e.type === 'ticket_sent'), false, '不应走小剧场旁路发 ticket_sent');

  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 1, `应只调一次聊天模型，实际 ${reqs.length}`);
  const req = reqs[0].body;
  assert.equal(req.stream, true);
  const sys = String(req.messages[0]?.content ?? '');
  // 票聊人格块
  assert.match(sys, /【当前剧目】雨夜重逢/);
  assert.match(sys, /AI 参演人：阿岚/);
  assert.match(sys, /我的参演人：阿青/);
  assert.match(sys, /旧书店店主，话少/);
  assert.match(sys, /【世界观】梅雨季的旧书店/);
  assert.match(sys, /【回复格式（必须遵守）】/);
  // 继续写硬指令在 systemPrompt 最末尾
  assert.match(sys, /【继续写】用户点了继续/);
  assert.match(sys, /紧接上一条助手回复最后一句往下写/);
  assert.ok(sys.lastIndexOf('【继续写】') > sys.length - 400, '「继续写」硬指令应位于 systemPrompt 末尾');
  // 末条 assistant 原样保留给模型（票聊上下文只截最近 80 条，不重写/不丢）
  const last = req.messages[req.messages.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.content, '（合上手里的书）雨还没停。');
  // 未走小剧场旁路：不建 side 票、不写 ticket_messages（FE 拿到流后自行落库）、不写 memories
  assert.equal(db.select().from(tickets).all().length, 1, '不应新建 side 票');
  assert.equal(db.select().from(ticketMessages).all().length, 0, 'stream 本身不写 ticket_messages');
  assert.equal(db.select().from(memories).all().length, 0);
});

test('POST /chat/stream 票聊普通请求（无 intent）：system 含票聊块但不含【继续写】；带 ticketId 时 $ 指令仍走小剧场旁路', async () => {
  const tid = await createTicket({
    title: '雨夜重逢',
    charName: '阿岚',
    userName: '阿青',
    charIdentity: '旧书店店主，话少',
    worldview: '梅雨季的旧书店',
  });
  mockMode = 'ok';
  mockStreamText = '嗯，我在。';
  mockContent = '小剧场正文不该出现在这里';

  // 1) 普通票聊请求：末条 user，不带继续写
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '你在吗' }],
    ticketId: tid,
    rag: false,
    longChat: false,
  });
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.equal(
    events
      .filter((e) => e.type === 'delta')
      .map((e) => e.content)
      .join(''),
    '嗯，我在。',
  );
  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 1);
  const sys = String(reqs[0].body.messages[0]?.content ?? '');
  assert.match(sys, /【当前剧目】雨夜重逢/);
  assert.equal(sys.includes('【继续写】'), false, '普通票聊请求不应带继续写硬指令');
  const last = reqs[0].body.messages[reqs[0].body.messages.length - 1];
  assert.equal(last.role, 'user');
  assert.equal(last.content, '你在吗');

  // 2) 对照：带 ticketId 但不带 intent:'continue' 时，$ 指令仍走小剧场旁路（不调聊天模型，没有 stream:true 请求）
  mockRequests = [];
  const theater = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '$暂停当前剧情，写一篇《雨夜重逢》的小剧场' }],
    ticketId: tid,
    rag: false,
    longChat: false,
  });
  assert.equal(theater.statusCode, 200, theater.body);
  const theaterEvents = parseSse(theater.body);
  assert.equal(theaterEvents.some((e) => e.type === 'ticket_sent'), true, '非 continue 的 $ 指令应仍走小剧场旁路');
  assert.equal(chatStreamRequests().length, 0, '小剧场旁路不应再调聊天模型');
});

/* ============================== 6. 迁移幂等 ============================== */

test('迁移幂等：旧库副本（合成 + 真备份副本）连跑两遍 → client_id 列 + 部分唯一索引存在、行数/旧数据不变；initDatabase 重复执行无副作用', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm4-ticket-mig-'));
  let oldDb: Database.Database | null = null;
  try {
    // 1) 合成旧库（ticket_messages 无 client_id，列序同旧版）：同一连接连跑两遍迁移
    oldDb = new Database(path.join(dir, 'old.db'));
    oldDb.exec(`
      CREATE TABLE ticket_messages (
        id TEXT PRIMARY KEY,
        ticket_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        deleted_at INTEGER,
        meta TEXT
      );
      CREATE INDEX idx_ticket_messages_ticket ON ticket_messages(ticket_id);
      INSERT INTO ticket_messages (id, ticket_id, role, content, created_at, deleted_at, meta)
        VALUES ('old-1', 'ticket-a', 'user', '旧消息一', 1000, NULL, NULL),
               ('old-2', 'ticket-a', 'assistant', '旧消息二', 1001, NULL, '{"ticket":{"title":"旧票卡"}}');
    `);
    const oldColsBefore = (oldDb.prepare(`PRAGMA table_info(ticket_messages)`).all() as { name: string }[]).map((c) => c.name);
    assert.equal(oldColsBefore.includes('client_id'), false, '合成旧库初始不应有 client_id');
    const rowsBefore = oldDb.prepare(`SELECT * FROM ticket_messages ORDER BY id`).all() as any[];

    migrateTicketMessageClientId(oldDb); // 第一遍
    migrateTicketMessageClientId(oldDb); // 第二遍（幂等）

    const oldCols = (oldDb.prepare(`PRAGMA table_info(ticket_messages)`).all() as { name: string }[]).map((c) => c.name);
    assert.ok(oldCols.includes('client_id'), '迁移后应补上 client_id 列');
    assert.equal(oldCols.filter((c) => c === 'client_id').length, 1, 'client_id 列只应有一列');
    const oldIdx = (oldDb.prepare(`PRAGMA index_list(ticket_messages)`).all() as { name: string; unique: number }[]).filter(
      (i) => i.name === 'idx_ticket_messages_client_id',
    );
    assert.equal(oldIdx.length, 1, '部分唯一索引应存在且只建一次');
    assert.equal(oldIdx[0].unique, 1, 'idx_ticket_messages_client_id 应为 UNIQUE');
    const rowsAfter = oldDb.prepare(`SELECT * FROM ticket_messages ORDER BY id`).all() as any[];
    assert.equal(rowsAfter.length, rowsBefore.length, '迁移不应增删旧消息');
    assert.deepEqual(
      rowsAfter.map((r) => [r.id, r.ticket_id, r.role, r.content, r.meta, r.created_at, r.deleted_at]),
      rowsBefore.map((r) => [r.id, r.ticket_id, r.role, r.content, r.meta, r.created_at, r.deleted_at]),
      '旧数据字段应原样保留',
    );
    assert.ok(rowsAfter.every((r) => r.client_id === null), '旧行 client_id 应为 NULL');

    // 部分唯一索引语义：同票同 clientId 第二行被拒；不同票可同 clientId；NULL 不参与唯一
    const ins = oldDb.prepare(
      `INSERT INTO ticket_messages (id, ticket_id, role, content, created_at, client_id) VALUES (?, ?, 'user', ?, ?, ?)`,
    );
    ins.run('n-1', 'ticket-a', '新一', 2000, 'c-1');
    assert.throws(() => ins.run('n-2', 'ticket-a', '新二', 2001, 'c-1'), /UNIQUE|constraint/i, '同票同 clientId 应撞唯一索引');
    ins.run('n-3', 'ticket-b', '别票', 2002, 'c-1'); // 不同票可同 clientId
    ins.run('n-4', 'ticket-a', '空键一', 2003, null);
    ins.run('n-5', 'ticket-a', '空键二', 2004, null); // NULL 不参与唯一
    assert.equal((oldDb.prepare(`SELECT COUNT(*) AS n FROM ticket_messages`).get() as { n: number }).n, 6);

    oldDb.close();
    oldDb = null;

    // 2) 真旧库副本：把「M1 之前」的备份复制到临时目录再跑两遍（绝不改备份、不碰真库）
    const backup = fileURLToPath(new URL('../../导出/备份/blueberry-before-m1-20261217.db', import.meta.url));
    if (fs.existsSync(backup)) {
      const copy = path.join(dir, 'real-old-copy.db');
      fs.copyFileSync(backup, copy);
      const realDb = new Database(copy);
      try {
        const colsBefore = (realDb.prepare(`PRAGMA table_info(ticket_messages)`).all() as { name: string }[]).map((c) => c.name);
        assert.equal(colsBefore.includes('client_id'), false, '备份应为没有 client_id 的旧库');
        const before = (realDb.prepare(`SELECT COUNT(*) AS n FROM ticket_messages`).get() as { n: number }).n;
        migrateTicketMessageClientId(realDb);
        migrateTicketMessageClientId(realDb);
        const cols = (realDb.prepare(`PRAGMA table_info(ticket_messages)`).all() as { name: string }[]).map((c) => c.name);
        assert.ok(cols.includes('client_id'), '真旧库副本迁移后应补上 client_id');
        assert.equal(cols.filter((c) => c === 'client_id').length, 1);
        const idx = (realDb.prepare(`PRAGMA index_list(ticket_messages)`).all() as { name: string; unique: number }[]).filter(
          (i) => i.name === 'idx_ticket_messages_client_id',
        );
        assert.equal(idx.length, 1, '真旧库副本应有部分唯一索引且只建一次');
        assert.equal(idx[0].unique, 1);
        const after = (realDb.prepare(`SELECT COUNT(*) AS n FROM ticket_messages`).get() as { n: number }).n;
        assert.equal(after, before, '真旧库副本迁移不应增删旧消息');
      } finally {
        realDb.close();
      }
    }
  } finally {
    if (oldDb) {
      try {
        oldDb.close();
      } catch {
        /* ignore */
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 3) 测试库（新库）上 initDatabase() 再重复跑两遍：不抛错、列+索引仍在、已有消息行数/内容不变
  const tid = await createTicket({ title: '迁移测试' });
  const m = await addMsg(tid, 'user', '迁移前的一条', { clientId: 'mig-1' });
  const countBefore = rawRows().length;
  initDatabase();
  initDatabase();
  const client = db.$client as unknown as Database.Database;
  const mainCols = (client.prepare(`PRAGMA table_info(ticket_messages)`).all() as { name: string }[]).map((c) => c.name);
  assert.ok(mainCols.includes('client_id'), '新库应有 client_id 列');
  const mainIdx = (client.prepare(`PRAGMA index_list(ticket_messages)`).all() as { name: string; unique: number }[]).filter(
    (i) => i.name === 'idx_ticket_messages_client_id',
  );
  assert.equal(mainIdx.length, 1, '新库应有部分唯一索引且只建一次');
  assert.equal(mainIdx[0].unique, 1);
  const rows = rawRows();
  assert.equal(rows.length, countBefore, '重复 initDatabase 不应增删消息');
  const kept = rows.find((r) => r.id === m.id);
  assert.ok(kept, '已有消息应保留');
  assert.equal(kept!.content, '迁移前的一条');
  assert.equal(kept!.clientId, 'mig-1');

  // 迁移后幂等仍生效：同 clientId 重放 → 200 同 id
  const replay = await postMsg(tid, { role: 'user', content: '迁移前的一条', clientId: 'mig-1' });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.deepEqual(replay.json(), { id: m.id, createdAt: m.createdAt });
  assert.equal(rawRows().length, countBefore);
});
