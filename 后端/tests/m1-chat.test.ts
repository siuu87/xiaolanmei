// M1-BE（2026-12-17）聊天手感后端回归：
//   - POST /chat/stream { intent:'continue' }：允许末条 assistant，systemPrompt 末尾追加「继续写」硬指令，且不走 $ 小剧场旁路
//   - POST /chat/draft：非流式代笔（{ text }），不写库、不调工具、不触发情绪/记忆
//   - PATCH /messages/:id { parentId }：重挂父节点（同会话 / 非自己 / 非后代防环 / null 变根 / 404）
//   - POST /conversations/:id/messages { clientId }：id 或 (会话, clientId) 已存在 → 200 { id } 幂等
//   - messages.client_id 列 + 部分唯一索引 idx_messages_client_id
// 独立临时库（tests/_setup.ts 把 DATABASE_PATH 指到系统临时目录）；模型用本地 mock HTTP（流式 + 非流式）。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db, initDatabase } from '../src/db/client.js';
import { memories, messages, stations, ticketInvitations, ticketMessages, tickets, tokenUsage } from '../src/db/schema.js';
import { messageRoutes } from '../src/routes/messages.js';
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
    // 非流式请求（/chat/draft、$ 小剧场生成等）：普通 chat.completion JSON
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

/** 每个用例独立：清空消息/记忆/token 用量/票表 + mock 状态 */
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
  await app.register(messageRoutes, { prefix: '/api' });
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

async function addMsg(convId: string, id: string, role: 'user' | 'assistant', content: string, parentId: string | null = null) {
  const res = await inject('POST', `/conversations/${convId}/messages`, { id, role, content, parentId });
  assert.equal(res.statusCode, 201, res.body);
  return res;
}

async function listMsgs(convId: string): Promise<any[]> {
  const res = await inject('GET', `/conversations/${convId}/messages`);
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

/* ============================== 1. intent = 'continue' ============================== */

test('POST /chat/stream intent=continue：允许末条 assistant，system 末尾追加「继续写」硬指令', async () => {
  mockMode = 'ok';
  mockStreamText = '雨还在下，我把伞往你那边偏了偏。';
  const res = await inject('POST', '/chat/stream', {
    messages: [
      { role: 'user', content: '后来呢？' },
      { role: 'assistant', content: '我们在便利店门口躲雨。' },
    ],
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
  assert.equal(deltas, '雨还在下，我把伞往你那边偏了偏。');
  assert.equal(events.some((e) => e.type === 'error'), false, `不应有 error 事件：${res.body}`);

  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 1, `应只调一次聊天模型，实际 ${reqs.length}`);
  const req = reqs[0].body;
  assert.equal(req.messages[0]?.role, 'system');
  const sys = String(req.messages[0]?.content ?? '');
  assert.match(sys, /【继续写】用户点了继续/);
  assert.match(sys, /紧接上一条助手回复最后一句往下写/);
  assert.match(sys, /不要重新开头/);
  assert.match(sys, /不要复述前文/);
  // 硬指令在 systemPrompt 最末尾
  assert.ok(sys.lastIndexOf('【继续写】') > sys.length - 400, '「继续写」硬指令应位于 systemPrompt 末尾');
  // 末条 assistant 原样保留给模型
  const last = req.messages[req.messages.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.content, '我们在便利店门口躲雨。');
  // 普通续写分支：无票、无记忆、无消息落库（无 conversationId 时主聊天表不写）
  assert.equal(db.select().from(messages).all().length, 0);
  assert.equal(db.select().from(tickets).all().length, 0);
  assert.equal(db.select().from(memories).all().length, 0);
});

test('POST /chat/stream 普通请求（无 intent）：system 不含「继续写」', async () => {
  mockMode = 'ok';
  mockStreamText = '嗯。';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '在吗' }],
    rag: false,
    longChat: false,
  });
  assert.equal(res.statusCode, 200, res.body);
  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 1);
  const req = reqs[0].body;
  const sys = String(req.messages[0]?.content ?? '');
  assert.equal(sys.includes('【继续写】'), false, '普通请求不应带继续写硬指令');
  assert.equal(sys.includes('用户点了继续'), false);
  const last = req.messages[req.messages.length - 1];
  assert.equal(last.role, 'user');
  assert.equal(last.content, '在吗');
});

test('intent=continue 时 $ 指令不走小剧场旁路：按普通续写处理，不建 side 票', async () => {
  mockMode = 'ok';
  mockStreamText = '雨水顺着屋檐落下来。';
  mockContent = '不应走旁路';
  const res = await inject('POST', '/chat/stream', {
    messages: [
      { role: 'user', content: '$暂停当前剧情，写一篇《雨夜重逢》的小剧场' },
      { role: 'assistant', content: '前文写到两人在屋檐下躲雨。' },
    ],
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
  assert.equal(deltas, '雨水顺着屋檐落下来。', '应走普通续写（模型流式输出），而不是小剧场短句');
  assert.equal(events.some((e) => e.type === 'ticket_sent'), false, '不应发 ticket_sent');
  assert.equal(db.select().from(tickets).all().length, 0, '不应落 side 票');
  assert.equal(chatStreamRequests().length, 1, '应走聊天模型流式调用');
  const sys = String(chatStreamRequests()[0].body.messages[0]?.content ?? '');
  assert.match(sys, /【继续写】/);
});

/* ============================== 2. POST /chat/draft ============================== */

test('POST /chat/draft：返回 { text }，清洗引号；不写库、不调工具、不触发情绪/记忆', async () => {
  mockMode = 'ok';
  mockContent = '"好呀，那我们晚点见。"';
  const res = await inject('POST', '/chat/draft', {
    messages: [
      { role: 'user', content: '明天有空吗' },
      { role: 'assistant', content: '看情况，怎么了？' },
    ],
    chatMode: 'daily',
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { text: '好呀，那我们晚点见。' });

  const reqs = draftRequests();
  assert.equal(reqs.length, 1, `应只调一次代笔模型，实际 ${reqs.length}`);
  const req = reqs[0].body;
  assert.equal(req.stream ?? false, false, '代笔应走非流式');
  assert.equal(req.messages.length, 2);
  const sys = String(req.messages[0].content);
  assert.match(sys, /替用户写下一句/);
  assert.match(sys, /只输出要发的话本身/);
  const user = String(req.messages[1].content);
  assert.ok(user.includes('我：明天有空吗'), `应带用户上下文：${user}`);
  assert.ok(user.includes('对方：看情况，怎么了？'), `应带对方上下文：${user}`);
  assert.ok(user.includes('请替「我」写下一句'));

  // 不写库、不写 token 用量、不写记忆
  assert.equal(db.select().from(messages).all().length, 0, '代笔不应写 messages');
  assert.equal(db.select().from(memories).all().length, 0, '代笔不应写 memories');
  assert.equal(db.select().from(tokenUsage).all().length, 0, '代笔不应写 token_usage');
});

test('POST /chat/draft 错误：空 messages → 400；模型失败 → 502，均带 error 字段', async () => {
  const empty = await inject('POST', '/chat/draft', { messages: [] });
  assert.equal(empty.statusCode, 400, empty.body);
  assert.equal(typeof empty.json().error, 'string');
  assert.match(empty.json().error, /messages/);

  const blank = await inject('POST', '/chat/draft', { messages: [{ role: 'user', content: '   ' }] });
  assert.equal(blank.statusCode, 400, blank.body);
  assert.equal(typeof blank.json().error, 'string');

  mockMode = 'fail';
  mockRequests = [];
  const fail = await inject('POST', '/chat/draft', { messages: [{ role: 'user', content: '在吗' }] });
  assert.equal(fail.statusCode, 502, fail.body);
  assert.equal(typeof fail.json().error, 'string');
  assert.match(fail.json().error, /模型没回上来/);
  assert.equal(db.select().from(messages).all().length, 0);
  assert.equal(db.select().from(tokenUsage).all().length, 0);
});

/* ============================== 3. PATCH /messages/:id parentId ============================== */

test('PATCH /messages/:id parentId：合法重挂 / null 变根 / 可与其他字段同改 / GET 往返', async () => {
  await addMsg('conv-1', 'u1', 'user', '根');
  await addMsg('conv-1', 'a1', 'assistant', '回一', 'u1');
  await addMsg('conv-1', 'a2', 'assistant', '回二', 'u1');
  await addMsg('conv-1', 'u2', 'user', '追问', 'a1');

  // 1) 合法重挂：a2 从 u1 改挂到 a1
  const r1 = await inject('PATCH', '/messages/a2', { parentId: 'a1' });
  assert.equal(r1.statusCode, 200, r1.body);
  const j1 = r1.json();
  assert.equal(j1.ok, true, '保留旧字段 ok 兼容旧前端');
  assert.equal(j1.id, 'a2');
  assert.equal(j1.parentId, 'a1');
  assert.equal(j1.content, '回二', '未传 content 不应改内容');
  let list = await listMsgs('conv-1');
  assert.equal(list.find((m) => m.id === 'a2').parentId, 'a1', 'GET 应读到新父节点');

  // 2) null 变根
  const r2 = await inject('PATCH', '/messages/a2', { parentId: null });
  assert.equal(r2.statusCode, 200, r2.body);
  assert.equal(r2.json().parentId, null);
  list = await listMsgs('conv-1');
  assert.equal(list.find((m) => m.id === 'a2').parentId, null);

  // 3) 只改 content：parentId 保持不动
  const r3 = await inject('PATCH', '/messages/a1', { content: '改过的回一' });
  assert.equal(r3.statusCode, 200, r3.body);
  assert.equal(r3.json().content, '改过的回一');
  assert.equal(r3.json().parentId, 'u1');
  list = await listMsgs('conv-1');
  assert.equal(list.find((m) => m.id === 'a1').content, '改过的回一');
  assert.equal(list.find((m) => m.id === 'a1').parentId, 'u1');

  // 4) parentId 与 content 同改
  const r4 = await inject('PATCH', '/messages/a2', { parentId: 'u1', content: '改二' });
  assert.equal(r4.statusCode, 200, r4.body);
  assert.equal(r4.json().parentId, 'u1');
  assert.equal(r4.json().content, '改二');
  list = await listMsgs('conv-1');
  assert.equal(list.find((m) => m.id === 'a2').parentId, 'u1');
  assert.equal(list.find((m) => m.id === 'a2').content, '改二');
});

test('PATCH /messages/:id parentId 非法：跨会话 / 自己 / 后代成环 / 目标不存在 → 400，消息不变', async () => {
  await addMsg('conv-1', 'u1', 'user', '根');
  await addMsg('conv-1', 'a1', 'assistant', '回一', 'u1');
  await addMsg('conv-1', 'a2', 'assistant', '回二', 'u1');
  await addMsg('conv-1', 'u2', 'user', '追问', 'a1');
  await addMsg('conv-2', 'x', 'user', '别的会话');

  async function expect400(id: string, parentId: string, label: string) {
    const res = await inject('PATCH', `/messages/${id}`, { parentId });
    assert.equal(res.statusCode, 400, `${label}：${res.body}`);
    assert.equal(typeof res.json().error, 'string', `${label} 应带 error`);
  }
  async function parentOf(id: string, convId = 'conv-1'): Promise<string | null> {
    const list = await listMsgs(convId);
    return list.find((m) => m.id === id)?.parentId ?? null;
  }

  // 跨会话
  await expect400('u2', 'x', '跨会话');
  assert.equal(await parentOf('u2'), 'a1', '跨会话被拒后原父节点不变');
  // 自己
  await expect400('u2', 'u2', '指向自己');
  assert.equal(await parentOf('u2'), 'a1');
  // 直接子节点成环：a1 挂到自己的子节点 u2
  await expect400('a1', 'u2', '挂到直接子节点');
  assert.equal(await parentOf('a1'), 'u1');
  // 深层后代成环：u1 挂到后代 u2（u1 → a1 → u2）
  await expect400('u1', 'u2', '挂到后代');
  assert.equal(await parentOf('u1'), null, '成环被拒后根仍是根');
  // 目标不存在
  await expect400('u2', 'ghost-target', '目标不存在');
  assert.equal(await parentOf('u2'), 'a1');
  // 目标已软删（现有删除入口是 POST /messages/batch-delete）
  const del = await inject('POST', '/messages/batch-delete', { ids: ['a2'] });
  assert.equal(del.statusCode, 200, del.body);
  await expect400('u2', 'a2', '目标已删除');
  assert.equal(await parentOf('u2'), 'a1');

  // 目标/自己都不存在 → 404
  const missing = await inject('PATCH', '/messages/ghost', { parentId: null });
  assert.equal(missing.statusCode, 404, missing.body);
  assert.equal(typeof missing.json().error, 'string');

  // 其它会话的消息树不受影响
  const other = await listMsgs('conv-2');
  assert.equal(other.length, 1);
  assert.equal(other[0].id, 'x');
  assert.equal(other[0].parentId, null);
});

/* ============================== 4. POST /conversations/:id/messages 幂等 ============================== */

test('POST 幂等：id 已存在 → 200 { id } 不重复插入、不改内容；首次 201', async () => {
  const first = await inject('POST', '/conversations/conv-idem/messages', {
    id: 'm1',
    role: 'user',
    content: '第一版',
    parentId: null,
    clientId: 'm1',
  });
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(first.json().id, 'm1');
  assert.equal(first.json().conversationId, 'conv-idem');
  assert.equal(typeof first.json().createdAt, 'number');

  // 同 id 重试（即使 content 不同）：命中幂等，200 + 原 id，不覆盖已有内容、不新增行
  const retry = await inject('POST', '/conversations/conv-idem/messages', {
    id: 'm1',
    role: 'user',
    content: '第二版',
    parentId: null,
    clientId: 'm1',
  });
  assert.equal(retry.statusCode, 200, retry.body);
  assert.deepEqual(retry.json(), { id: 'm1' });
  const rows = await listMsgs('conv-idem');
  assert.equal(rows.length, 1, '不应重复插入');
  assert.equal(rows[0].content, '第一版', '命中幂等不应覆盖已落库内容');
  const row = db.select().from(messages).where(eq(messages.id, 'm1')).get();
  assert.equal(row?.clientId, 'm1', 'client_id 应落库');
});

test('POST 幂等：同会话 clientId 已存在 → 200 { id } 返回已有消息；不同会话可用同一 clientId', async () => {
  // 首次：带 clientId 但 id 与 clientId 不同
  const a = await inject('POST', '/conversations/conv-cid/messages', {
    id: 'm2',
    role: 'user',
    content: '原文',
    clientId: 'cid-1',
  });
  assert.equal(a.statusCode, 201, a.body);
  assert.equal(a.json().id, 'm2');

  // 重试换了新 id、同 clientId：应返回已有 m2，不插入 m3
  const b = await inject('POST', '/conversations/conv-cid/messages', {
    id: 'm3',
    role: 'user',
    content: '重试版',
    clientId: 'cid-1',
  });
  assert.equal(b.statusCode, 200, b.body);
  assert.deepEqual(b.json(), { id: 'm2' });
  const rows = await listMsgs('conv-cid');
  assert.equal(rows.length, 1, '同会话同 clientId 不应重复插入');
  assert.equal(rows[0].id, 'm2');
  assert.equal(rows[0].content, '原文');
  assert.equal(db.select().from(messages).where(eq(messages.id, 'm3')).get(), undefined, 'm3 不应被创建');

  // 同 clientId 到另一个会话：互不冲突，正常插入
  const c = await inject('POST', '/conversations/conv-cid-2/messages', {
    id: 'm4',
    role: 'user',
    content: '另一个会话',
    clientId: 'cid-1',
  });
  assert.equal(c.statusCode, 201, c.body);
  assert.equal(c.json().id, 'm4');
  assert.equal((await listMsgs('conv-cid-2')).length, 1);
  assert.equal((await listMsgs('conv-cid')).length, 1);

  // 不带 clientId 的旧式重复 id：也命中幂等
  const d1 = await inject('POST', '/conversations/conv-cid/messages', { id: 'm5', role: 'user', content: '无 clientId' });
  assert.equal(d1.statusCode, 201, d1.body);
  const d2 = await inject('POST', '/conversations/conv-cid/messages', { id: 'm5', role: 'user', content: '无 clientId 重试' });
  assert.equal(d2.statusCode, 200, d2.body);
  assert.deepEqual(d2.json(), { id: 'm5' });
  assert.equal((await listMsgs('conv-cid')).length, 2, 'conv-cid 仍只有 m2 与 m5');
});

/* ============================== 5. 迁移 ============================== */

test('迁移：messages.client_id 列与部分唯一索引 idx_messages_client_id 已就位且生效', () => {
  const client = (db as unknown as { $client: { prepare: (sql: string) => { all: () => any[]; run: () => unknown } } }).$client;
  const cols = client
    .prepare('PRAGMA table_info(messages)')
    .all()
    .map((c: any) => c.name);
  assert.ok(cols.includes('client_id'), `messages 缺列 client_id：${cols.join(',')}`);

  const indexes = client
    .prepare('PRAGMA index_list(messages)')
    .all()
    .map((i: any) => i.name);
  assert.ok(indexes.includes('idx_messages_client_id'), `缺索引 idx_messages_client_id：${indexes.join(',')}`);
  const ddl = client.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_messages_client_id'").all();
  assert.match(String(ddl[0]?.sql ?? ''), /WHERE\s+client_id\s+IS\s+NOT\s+NULL/i, '应为仅约束非空 client_id 的部分唯一索引');

  // 部分唯一索引真的生效：同会话重复 clientId 被 DB 拦住；client_id 为 NULL 的旧消息可多条
  const insert = (id: string, conv: string, cid: string | null) =>
    client
      .prepare(
        `INSERT INTO messages (id, conversation_id, role, content, status, client_id, created_at, updated_at) VALUES (?, ?, 'user', 'x', 'done', ?, 1, 1)`,
      )
      .run(id, conv, cid);
  insert('raw-null-1', 'conv-raw', null);
  insert('raw-null-2', 'conv-raw', null); // NULL 不参与唯一约束
  insert('raw-a', 'conv-raw', 'same-cid');
  let threw = false;
  try {
    insert('raw-b', 'conv-raw', 'same-cid');
  } catch {
    threw = true;
  }
  assert.equal(threw, true, '同会话重复 client_id 应被唯一索引拦住');
  insert('raw-c', 'conv-raw-2', 'same-cid'); // 不同会话可重复
});
