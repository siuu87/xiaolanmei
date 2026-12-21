// R9（2026-12-21）：世界书 @深度（小手机 / SillyTavern 式「聊天记录中 @深度」）+ 表情包提示词块。
// 独立临时库（tests/_setup.ts 把 DATABASE_PATH 指到系统临时目录）；模型用本地 mock HTTP。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase } from '../src/db/client.js';
import { stations, styleRules } from '../src/db/schema.js';
import { styleRuleRoutes } from '../src/routes/styleRules.js';
import { chatRoutes } from '../src/routes/chat.js';
import { setSetting } from '../src/routes/settings.js';

/* ------------------------------ mock 模型服务 ------------------------------ */

let mockMode: 'ok' | 'fail' = 'ok';
let mockStreamText = '好的。';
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
    if (body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: mockStreamText } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock-completion',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: '好。' }, finish_reason: 'stop' }],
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

function reset(): void {
  db.delete(styleRules).run();
  mockMode = 'ok';
  mockStreamText = '好的。';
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
  await app.register(styleRuleRoutes, { prefix: '/api' });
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

async function addRule(body: Record<string, unknown>): Promise<string> {
  const res = await inject('POST', '/style-rules', { name: '规则', content: '内容', ...body });
  assert.equal(res.statusCode, 201, res.body);
  return res.json().id as string;
}

async function getRules(): Promise<any[]> {
  const res = await inject('GET', '/style-rules');
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

function msgs(n: number): { role: 'user' | 'assistant'; content: string }[] {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `m${i + 1}`,
  }));
}

/** 调一次 /chat/stream（不带 conversationId，不落库），返回发给模型的 messages 数组 */
async function runChat(messages: any[], extra: Record<string, unknown> = {}): Promise<{ req: any; res: any }> {
  mockRequests = [];
  const res = await inject('POST', '/chat/stream', {
    messages,
    rag: false,
    longChat: false,
    ...extra,
  });
  assert.equal(res.statusCode, 200, res.body);
  const reqs = mockRequests.filter((r) => r.body?.stream === true);
  assert.equal(reqs.length, 1, `应只调一次聊天模型，实际 ${reqs.length}`);
  return { req: reqs[0].body, res };
}

function sysOf(req: any): string {
  assert.equal(req.messages[0]?.role, 'system');
  return String(req.messages[0]?.content ?? '');
}

function findIdx(req: any, content: string): number {
  return (req.messages as any[]).findIndex((m) => m.content === content);
}

/* ============================== 1. 迁移 / API ============================== */

test('R9 迁移幂等：style_rules 具备 inject_at/depth/depth_role/priority 四列，旧条目回落默认值', async () => {
  // 再跑一次初始化（迁移必须幂等，不报错）
  assert.doesNotThrow(() => initDatabase());
  const cols = (db.$client as unknown as { prepare: (s: string) => { all: () => { name: string }[] } })
    .prepare('PRAGMA table_info(style_rules)')
    .all()
    .map((c) => c.name);
  for (const c of ['inject_at', 'depth', 'depth_role', 'priority']) assert.ok(cols.includes(c), `缺列 ${c}`);

  // 不传新字段的旧式创建 → 默认 prompt / 4 / system / 100
  const id = await addRule({ name: '旧式条目', content: '旧内容' });
  const row = (await getRules()).find((r) => r.id === id);
  assert.equal(row.injectAt, 'prompt');
  assert.equal(row.depth, 4);
  assert.equal(row.depthRole, 'system');
  assert.equal(row.priority, 100);
});

test('R9 API：POST 新字段写入并回读；越界 depth / 小数取整；非法值回落默认', async () => {
  const id1 = await addRule({
    name: '深度条目',
    content: '深度内容',
    injectAt: 'depth',
    depth: 7,
    depthRole: 'assistant',
    priority: 250,
  });
  let row = (await getRules()).find((r) => r.id === id1);
  assert.deepEqual(
    { injectAt: row.injectAt, depth: row.depth, depthRole: row.depthRole, priority: row.priority },
    { injectAt: 'depth', depth: 7, depthRole: 'assistant', priority: 250 },
  );

  // 越界 / 小数
  const id2 = await addRule({ name: 'a', content: 'a', injectAt: 'depth', depth: 99, priority: 1 });
  const id3 = await addRule({ name: 'b', content: 'b', injectAt: 'depth', depth: -3, priority: 2 });
  const id4 = await addRule({ name: 'c', content: 'c', injectAt: 'depth', depth: 3.6, priority: 3 });
  const rules = await getRules();
  assert.equal(rules.find((r) => r.id === id2).depth, 20);
  assert.equal(rules.find((r) => r.id === id3).depth, 0);
  assert.equal(rules.find((r) => r.id === id4).depth, 4);

  // 非法 injectAt / depthRole → 默认 prompt / system
  const id5 = await addRule({ name: 'd', content: 'd', injectAt: 'wat', depthRole: 'tool' });
  row = (await getRules()).find((r) => r.id === id5);
  assert.equal(row.injectAt, 'prompt');
  assert.equal(row.depthRole, 'system');
});

test('R9 API：PATCH 只改给出的字段；非法 injectAt / depthRole / depth / priority 返回 400', async () => {
  const id = await addRule({ name: 'patch', content: 'p', injectAt: 'depth', depth: 5, depthRole: 'user', priority: 30 });

  const ok = await inject('PATCH', `/style-rules/${id}`, {
    depth: 12,
    depthRole: 'assistant',
    priority: 80,
  });
  assert.equal(ok.statusCode, 200, ok.body);
  let row = (await getRules()).find((r) => r.id === id);
  assert.equal(row.injectAt, 'depth'); // 未给的字段不变
  assert.equal(row.depth, 12);
  assert.equal(row.depthRole, 'assistant');
  assert.equal(row.priority, 80);

  // 切回 prompt
  const back = await inject('PATCH', `/style-rules/${id}`, { injectAt: 'prompt', depth: 30 });
  assert.equal(back.statusCode, 200, back.body);
  row = (await getRules()).find((r) => r.id === id);
  assert.equal(row.injectAt, 'prompt');
  assert.equal(row.depth, 20); // clamp

  for (const bad of [
    { injectAt: 'chat' },
    { depthRole: 'tool' },
    { depth: 'abc' },
    { depth: null },
    { priority: 'high' },
  ]) {
    const r = await inject('PATCH', `/style-rules/${id}`, bad);
    assert.equal(r.statusCode, 400, `应拒绝 ${JSON.stringify(bad)}：${r.body}`);
  }
  // 400 后原值未被改坏
  row = (await getRules()).find((r) => r.id === id);
  assert.equal(row.injectAt, 'prompt');
  assert.equal(row.depth, 20);
  assert.equal(row.depthRole, 'assistant');
  assert.equal(row.priority, 80);

  // 面板的开关 / 上移下移只发部分 PATCH（{enabled} / {sortOrder}）：不得冲掉 @深度四字段
  const toDepth = await inject('PATCH', `/style-rules/${id}`, {
    injectAt: 'depth',
    depth: 9,
    depthRole: 'user',
    priority: 45,
  });
  assert.equal(toDepth.statusCode, 200, toDepth.body);
  assert.equal((await inject('PATCH', `/style-rules/${id}`, { enabled: false })).statusCode, 200);
  assert.equal((await inject('PATCH', `/style-rules/${id}`, { sortOrder: 7 })).statusCode, 200);
  row = (await getRules()).find((r) => r.id === id);
  assert.equal(row.enabled, false);
  assert.equal(row.sortOrder, 7);
  assert.equal(row.injectAt, 'depth');
  assert.equal(row.depth, 9);
  assert.equal(row.depthRole, 'user');
  assert.equal(row.priority, 45);
});

/* ============================== 2. 深度注入的位置 / 角色 ============================== */

test('R9 深度注入：injectAt=depth 不进 system；depth=4 插在倒数第 4 条之前，role 按 depthRole', async () => {
  await addRule({ name: '甲', content: '【甲】深度条目A', injectAt: 'depth', depth: 4, depthRole: 'assistant', priority: 200 });
  const { req } = await runChat(msgs(6));

  const sys = sysOf(req);
  assert.equal(sys.includes('【甲】深度条目A'), false, 'depth 条目不应拼进 system prompt');
  const idx = findIdx(req, '【甲】深度条目A');
  // 上下文 N=6：system(0) m1(1) m2(2) 注入(3) m3(4) m4(5) m5(6) m6(7)
  assert.equal(idx, 3, `注入位置不对：${JSON.stringify(req.messages.map((m: any) => m.content))}`);
  assert.equal(req.messages[idx].role, 'assistant');
  assert.equal(req.messages[1].content, 'm1');
  assert.equal(req.messages[2].content, 'm2');
  assert.equal(req.messages[4].content, 'm3');
  assert.equal(req.messages[7].content, 'm6');
  assert.equal(req.messages.length, 8);
});

test('R9 深度注入边界：depth=0 在最后一条之后；depth=1 在最后一条之前；depth≥N 在最前', async () => {
  const id0 = await addRule({ name: 'd0', content: 'D0', injectAt: 'depth', depth: 0, depthRole: 'system' });
  const id1 = await addRule({ name: 'd1', content: 'D1', injectAt: 'depth', depth: 1, depthRole: 'user' });
  const id20 = await addRule({ name: 'd20', content: 'D20', injectAt: 'depth', depth: 20, depthRole: 'system' });
  void id0;
  void id1;
  void id20;
  let { req } = await runChat(msgs(3));
  // system, D20, m1, m2, D1, m3, D0   （N=3：depth20→0，depth1→2，depth0→3）
  assert.deepEqual(
    (req.messages as any[]).map((m) => (m.role === 'system' && m.content === sysOf(req) ? '<SYS>' : m.content)),
    ['<SYS>', 'D20', 'm1', 'm2', 'D1', 'm3', 'D0'],
  );
  assert.equal(req.messages[1].role, 'system');
  assert.equal(req.messages[4].role, 'user');
  assert.equal(req.messages[6].role, 'system');

  // N=2、depth=2 → 最前（index 0 = 紧接 system）
  db.delete(styleRules).run();
  await addRule({ name: 'd2', content: 'D2', injectAt: 'depth', depth: 2, depthRole: 'assistant' });
  ({ req } = await runChat(msgs(2)));
  assert.deepEqual(
    (req.messages as any[]).map((m) => (m.role === 'system' && m.content === sysOf(req) ? '<SYS>' : m.content)),
    ['<SYS>', 'D2', 'm1', 'm2'],
  );

  // N=1、depth=5 → 最前
  ({ req } = await runChat(msgs(1)));
  assert.deepEqual(
    (req.messages as any[]).map((m) => (m.role === 'system' && m.content === sysOf(req) ? '<SYS>' : m.content)),
    ['<SYS>', 'D2', 'm1'],
  );
});

/* ============================== 3. 命中 / 未命中 / 常驻 / scanDepth ============================== */

test('R9 深度注入命中：关键词未命中不注入；constant=true 常驻；scanDepth 限制命中窗口', async () => {
  await addRule({
    name: '雨',
    content: '【雨天】带伞',
    injectAt: 'depth',
    depth: 2,
    depthRole: 'system',
    keys: '下雨，雨伞',
    constant: false,
    scanDepth: 2,
  });
  await addRule({ name: '常驻', content: '【常驻】一直在', injectAt: 'depth', depth: 1, depthRole: 'system', constant: true });

  // 最近 2 条里没有关键词 → 雨条目不注入，常驻仍注入
  let { req } = await runChat([
    { role: 'user', content: '今天天气不错' },
    { role: 'assistant', content: '是呀' },
    { role: 'user', content: '出去走走' },
  ]);
  assert.equal(findIdx(req, '【雨天】带伞'), -1);
  const idxConst = findIdx(req, '【常驻】一直在');
  // system, m1, m2, 常驻, m3
  assert.equal(idxConst, 3);

  // 最近 2 条里出现「下雨」→ 注入
  ({ req } = await runChat([
    { role: 'user', content: '外面下雨了' },
    { role: 'assistant', content: '记得带伞' },
  ]));
  assert.notEqual(findIdx(req, '【雨天】带伞'), -1);
  assert.equal(sysOf(req).includes('【雨天】带伞'), false);

  // 关键词只出现在 scanDepth 之外（第 3 条前）→ 不注入
  ({ req } = await runChat([
    { role: 'user', content: '下雨了' },
    { role: 'assistant', content: '嗯' },
    { role: 'user', content: '走吧' },
    { role: 'assistant', content: '好' },
  ]));
  assert.equal(findIdx(req, '【雨天】带伞'), -1, '关键词超出 scanDepth 不应命中');
});

/* ============================== 4. 排序 / 合并 / 预算 ============================== */

test('R9 深度注入排序与合并：priority 降序、sortOrder 升序；同 (depth,role) 用 \\n\\n 合成一条', async () => {
  // 同 (depth=2, role='system')：B(priority 50, sort 0) → C(priority 50, sort 1) → A(priority 10, sort 0)
  await addRule({ name: 'A', content: 'A', injectAt: 'depth', depth: 2, depthRole: 'system', priority: 10, sortOrder: 0 });
  await addRule({ name: 'B', content: 'B', injectAt: 'depth', depth: 2, depthRole: 'system', priority: 50, sortOrder: 0 });
  await addRule({ name: 'C', content: 'C', injectAt: 'depth', depth: 2, depthRole: 'system', priority: 50, sortOrder: 1 });
  // 同 depth=2 但 role='assistant'，priority 40 → 排在 B/C(50) 之后、A(10) 之前
  await addRule({ name: 'X', content: 'X', injectAt: 'depth', depth: 2, depthRole: 'assistant', priority: 40, sortOrder: 0 });

  const { req } = await runChat(msgs(5));
  // N=5、depth=2 → 上下文索引 3（即 m4 之前）：system, m1, m2, m3, [B+C+A, X], m4, m5
  assert.equal(req.messages[4].role, 'system');
  assert.equal(req.messages[5].role, 'assistant');
  assert.equal(req.messages[5].content, 'X');
  assert.equal(req.messages[3].content, 'm3');
  assert.equal(req.messages[6].content, 'm4');
  // A 也同组，应在组内最后
  assert.equal(req.messages[4].content.endsWith('A'), true);
  assert.equal(req.messages[4].content, 'B\n\nC\n\nA');
});

test('R9 深度注入预算：最多 8 条；总长 ≤6000 字（超出预算跳过继续看后面的）', async () => {
  // 10 条常驻，priority 从 1000 递减到 991 → 只取前 8 条
  for (let i = 0; i < 10; i++) {
    await addRule({ name: `p${i}`, content: `条${i}`, injectAt: 'depth', depth: 2, depthRole: 'system', priority: 1000 - i });
  }
  let { req } = await runChat(msgs(4));
  const joined = req.messages.find((m: any) => m.role === 'system' && m.content !== sysOf(req))?.content ?? '';
  const picked = String(joined).split('\n\n');
  assert.equal(picked.length, 8, `应只取 8 条，实际 ${picked.length}`);
  assert.deepEqual(picked, ['条0', '条1', '条2', '条3', '条4', '条5', '条6', '条7']);
  assert.equal(sysOf(req).includes('条0'), false);

  // 预算：P1(5000) 先取；P2(2000) 超预算跳过；P3(500) 取；P4(500) 取（5000+2+500+2+500=6004 > 6000 → 不取）
  db.delete(styleRules).run();
  await addRule({ name: 'big', content: 'L'.repeat(5000), injectAt: 'depth', depth: 2, depthRole: 'system', priority: 500 });
  await addRule({ name: 'tooBig', content: 'M'.repeat(2000), injectAt: 'depth', depth: 2, depthRole: 'system', priority: 400 });
  await addRule({ name: 'small1', content: 'N'.repeat(500), injectAt: 'depth', depth: 2, depthRole: 'system', priority: 300 });
  await addRule({ name: 'small2', content: 'O'.repeat(497), injectAt: 'depth', depth: 2, depthRole: 'system', priority: 200 }); // 5000+2+500+2+497=6001>6000 → skip
  await addRule({ name: 'small3', content: 'P'.repeat(496), injectAt: 'depth', depth: 2, depthRole: 'system', priority: 100 }); // 6000 → 取
  ({ req } = await runChat(msgs(4)));
  const group = req.messages.find((m: any) => m.role === 'system' && m.content !== sysOf(req))?.content ?? '';
  assert.equal(group.length, 6000);
  assert.equal(group.startsWith('L'.repeat(5000) + '\n\n' + 'N'.repeat(500) + '\n\n' + 'P'.repeat(496)), true);
  assert.equal(group.includes('M'), false, '超预算条目应跳过');
  assert.equal(group.includes('O'), false, '总长超过 6000 的条目应跳过');
});

test('R9 深度注入变量渲染：{{model}} 等内置变量生效，{{未知}} 替换为空', async () => {
  await addRule({ name: 'v', content: '模型={{model}}/未知={{no_such_var}}/尾', injectAt: 'depth', depth: 1, depthRole: 'system' });
  const { req } = await runChat(msgs(2));
  assert.ok(req.messages.some((m: any) => m.content === '模型=mock-model/未知=/尾'), JSON.stringify(req.messages.map((m: any) => m.content)));
});

/* ============================== 5. 票聊：depth 相对最近 80 条上下文 ============================== */

test('R9 票聊：depth 相对「最近 80 条上下文」计算，且 system 里不出现 depth 条目', async () => {
  await addRule({ name: '票深度', content: '【票】@深度', injectAt: 'depth', depth: 4, depthRole: 'assistant' });
  const long = msgs(82); // 0..81；上下文 = 最近 80 条 = m3..m82
  const { req } = await runChat(long, { ticketId: 'ticket-not-exist' });
  const sys = sysOf(req);
  assert.equal(sys.includes('【票】@深度'), false, '票聊 depth 条目也不应进 system');
  // system + 80 上下文 + 1 注入 = 82 条；注入位置 = 1 + (80-4) = 77
  assert.equal(req.messages.length, 82, `长度不对：${req.messages.length}`);
  const idx = req.messages.findIndex((m: any) => m.content === '【票】@深度');
  assert.equal(idx, 77, `注入位置不对：${idx}`);
  assert.equal(req.messages[idx].role, 'assistant');
  assert.equal(req.messages[1].content, 'm3');
  assert.equal(req.messages[76].content, 'm78');
  assert.equal(req.messages[78].content, 'm79');
  assert.equal(req.messages[81].content, 'm82');
});

/* ============================== 6. 表情包提示词块 ============================== */

test('R9 表情包：传 stickerNames → system 含【表情包】块与去重后的可用名字；未传/空数组 → 整块不出现', async () => {
  let { req } = await runChat(msgs(2));
  assert.equal(sysOf(req).includes('【表情包】'), false, '未传 stickerNames 不应出现【表情包】');
  ({ req } = await runChat(msgs(2), { stickerNames: [] }));
  assert.equal(sysOf(req).includes('【表情包】'), false, '空数组不应出现【表情包】');
  ({ req } = await runChat(msgs(2), { stickerNames: ['  ', '', 123] }));
  assert.equal(sysOf(req).includes('【表情包】'), false, '全是空/非字符串不应出现【表情包】');

  ({ req } = await runChat(msgs(2), { stickerNames: ['😊', '摸摸头', '😊', ' 摸摸头 ', '😂'] }));
  const sys = sysOf(req);
  assert.ok(sys.includes('【表情包】除了文字，你也可以在合适的时候发一张表情包'), '缺块标题');
  assert.ok(sys.includes('可用名字：😊、摸摸头、😂。'), `名字未去重或顺序不对：${sys.slice(sys.indexOf('可用名字'), sys.indexOf('可用名字') + 60)}`);
  assert.ok(sys.includes('`[表情:名字]`'), '缺输出格式');
  assert.ok(sys.includes('一次回复最多一张'), '缺最多一张规则');
  assert.ok(sys.includes('不要解释这个标记'), '缺不要解释规则');
  // 纯表情名字数量上限 60 且不凭空出现其他块
  assert.equal(sys.split('可用名字：').length, 2);

  // 票聊同样带表情包块
  ({ req } = await runChat(msgs(2), { ticketId: 'ticket-not-exist', stickerNames: ['😊', '摸摸头'] }));
  const sysTicket = sysOf(req);
  assert.ok(sysTicket.includes('可用名字：😊、摸摸头。'));
});
