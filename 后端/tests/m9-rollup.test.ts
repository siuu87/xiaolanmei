// M9-BE（2026-12-19）B4 票聊滚动前情提要回归：
//  1) ≤80 条不生成（且清掉陈旧缓存）；81–89 条也不生成（步长 10 / 阈值 90）；90 条起生成 upToCount=10
//  2) 缓存复用与步长 10：边界推进 <10 不重调模型；推进到 10 才重建（90→10，100→20，110→30）
//  3) /chat/stream：ticketId 时在票设块之后注入前情提要块；摘要是独立调用、不写票面 recap/updatedAt；
//     contextMessages 仍只带最近 80 条原文；缓存命中时第二轮不再调模型
//  4) /chat/stream：80 条消息不触发摘要、system 不含前情块
//  5) 清理点：删全部消息 / 改单条 / 删单条 / 删某条之后 / 删票 → ticket_rollups 缓存被清
//  6) 塌缩失败：无缓存时 500/空内容 → 不抛不写库，/chat/stream 照常且不注入
//  7) 塌缩失败：已有旧缓存时重建失败 → 保留旧缓存（DB 不变）并注入旧摘要
//  8) 越界重建：直接删消息使缓存越界 → 按新边界重建；总条数落到 <90 → 清缓存且不生成
//  9) 边界：空摘要行视为无缓存；formatTicketRollupBlock 空串 → ''；deleteTicketRollup 幂等
// 独立临时库（tests/_setup.ts 指到系统临时目录）；本地 mock HTTP，不联网、不碰真实库。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase } from '../src/db/client.js';
import { stations, ticketMessages, ticketRollups, tickets } from '../src/db/schema.js';
import { ticketRoutes } from '../src/routes/tickets.js';
import { chatRoutes } from '../src/routes/chat.js';
import { setSetting } from '../src/routes/settings.js';
import {
  TICKET_RECENT_KEEP,
  TICKET_ROLLUP_STEP,
  deleteTicketRollup,
  ensureTicketRollup,
  formatTicketRollupBlock,
  getTicketRollup,
  getTicketRollupBlock,
} from '../src/services/ticketRollup.js';
import { newId, now } from '../src/utils/id.js';

/* ------------------------------ mock 模型服务 ------------------------------ */

type RollupMockMode = 'ok' | 'empty' | 'http500';
let mockRollupMode: RollupMockMode = 'ok';
let mockRollupText = '较早剧情摘要：两人在旧书店重逢，约好明晚一起整理旧书。';
let mockStreamText = '（点头）好，明晚见。';
let mockRequests: { url: string; body: any }[] = [];

/** rollup 请求的 system 以 `【票聊滚动前情提要】` 开头（QA MockLLM 也按这个分支） */
function isRollupReq(r: { body: any }): boolean {
  const msgs = Array.isArray(r.body?.messages) ? r.body.messages : [];
  const sys = String(msgs[0]?.role === 'system' ? msgs[0]?.content ?? '' : '');
  return sys.startsWith('【票聊滚动前情提要】');
}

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

    if (isRollupReq({ body })) {
      if (mockRollupMode === 'http500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mock rollup down' } }));
        return;
      }
      const content = mockRollupMode === 'empty' ? '   ' : mockRollupText;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'mock-rollup',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        }),
      );
      return;
    }

    // /chat/stream 的聊天模型调用：上游 SSE delta
    if (body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: mockStreamText } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    // 其他非流式调用：空内容
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock-completion',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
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
  db.delete(ticketRollups).run();
  db.delete(ticketMessages).run();
  db.delete(tickets).run();
  mockRollupMode = 'ok';
  mockRollupText = '较早剧情摘要：两人在旧书店重逢，约好明晚一起整理旧书。';
  mockStreamText = '（点头）好，明晚见。';
  mockRequests = [];
}

const BASE_TS = 1_760_000_000_000;
const FIXED_UPDATED_AT = BASE_TS;

let seq = 0;
function seedTicket(overrides: Partial<typeof tickets.$inferInsert> = {}): string {
  const id = newId();
  seq += 1;
  db.insert(tickets)
    .values({
      id,
      title: '雨夜重逢',
      no: `NO.${String(seq).padStart(3, '0')}`,
      charName: '阿岚',
      userName: '阿青',
      charIdentity: '旧书店店主阿岚',
      userIdentity: '常客阿青',
      worldview: '梅雨旧书店',
      category: '日常',
      recap: '票面原前情提要',
      createdAt: BASE_TS,
      updatedAt: FIXED_UPDATED_AT,
      ...overrides,
    })
    .run();
  return id;
}

/** 直接往 ticket_messages 塞 count 条（偶数下标 user=我，奇数下标 assistant=TA），时间递增 */
function seedMessages(ticketId: string, count: number, startIndex = 0): void {
  const rows = [];
  for (let i = 0; i < count; i++) {
    const n = startIndex + i + 1;
    rows.push({
      id: newId(),
      ticketId,
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `第 ${n} 句：旧书店的雨下了一整夜，第 ${n} 盏灯还亮着。`,
      createdAt: BASE_TS + n * 1000,
    });
  }
  if (rows.length) db.insert(ticketMessages).values(rows).run();
}

function liveMessages(ticketId: string) {
  return db
    .select()
    .from(ticketMessages)
    .where(eq(ticketMessages.ticketId, ticketId))
    .all()
    .filter((m) => m.deletedAt == null)
    .sort((a, b) => a.createdAt - b.createdAt);
}

function rollupRows(ticketId: string) {
  return db.select().from(ticketRollups).where(eq(ticketRollups.ticketId, ticketId)).all();
}

function ticketRow(ticketId: string) {
  return db.select().from(tickets).where(eq(tickets.id, ticketId)).all()[0];
}

function rollupReqs() {
  return mockRequests.filter(isRollupReq);
}

function streamReqs() {
  return mockRequests.filter((r) => r.body?.stream === true);
}

/** 最近一次 /chat/stream 聊天请求的 system prompt */
function lastChatSystem(): string {
  const reqs = streamReqs();
  assert.ok(reqs.length > 0, '应至少有一次 /chat/stream 聊天模型请求');
  const msgs = reqs[reqs.length - 1].body.messages as { role: string; content: string }[];
  assert.equal(msgs[0]?.role, 'system', '聊天请求首条应为 system');
  return String(msgs[0].content);
}

/** 把 /chat/stream 的 SSE 响应体里的 delta 文本拼起来 */
function sseDeltas(raw: string): string {
  return raw
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => {
      try {
        return JSON.parse(l.slice(6));
      } catch {
        return null;
      }
    })
    .filter((e) => e && e.type === 'delta')
    .map((e) => String(e.content ?? ''))
    .join('');
}

/** 发一轮票聊（/chat/stream，不带 conversationId：情绪/记忆等重流程跳过，只留 rollup + 流式聊天） */
function chatStream(ticketId: string, content = '继续') {
  return inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content }],
    ticketId,
    rag: false,
    longChat: false,
  });
}

const PRELUDE_MARK = '【前情提要（较早剧情的滚动摘要';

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

/* ------------------------------ 1) 阈值 / 步长 / 首次生成 ------------------------------ */

test('ensureTicketRollup：≤80 条不生成并清旧缓存；81–89 条也不生成；90 条起生成 upToCount=10 且请求文案/入库正确', async () => {
  assert.equal(TICKET_RECENT_KEEP, 80);
  assert.equal(TICKET_ROLLUP_STEP, 10);

  const id = seedTicket();
  // 预置一条陈旧缓存：总条数 ≤80 时必须被清掉、且不调模型
  db.insert(ticketRollups).values({ ticketId: id, upToCount: 10, summary: '陈旧缓存', updatedAt: now() }).run();
  seedMessages(id, 80);
  const r80 = await ensureTicketRollup(id);
  assert.equal(r80, null);
  assert.equal(rollupReqs().length, 0, '≤80 条不应调用模型');
  assert.equal(rollupRows(id).length, 0, '≤80 条应清掉陈旧缓存');
  assert.equal(getTicketRollup(id), null);

  // 81–89 条：最近 80 条之外不足 10 条，不生成（阈值 90 / 步长 10）
  seedMessages(id, 9, 80);
  assert.equal(liveMessages(id).length, 89);
  const r89 = await ensureTicketRollup(id);
  assert.equal(r89, null);
  assert.equal(rollupReqs().length, 0, '81–89 条不应调用模型');
  assert.equal(rollupRows(id).length, 0);

  // 90 条：边界 = 90-80 = 10 → 首次生成
  seedMessages(id, 1, 89);
  assert.equal(liveMessages(id).length, 90);
  const r90 = await ensureTicketRollup(id);
  assert.deepEqual(r90, { summary: mockRollupText, upToCount: 10 });

  const reqs = rollupReqs();
  assert.equal(reqs.length, 1, '90 条应恰好调用一次摘要模型');
  const msgs = reqs[0].body.messages as { role: string; content: string }[];
  assert.equal(msgs.length, 2, '摘要请求只带 system + user 两条');
  assert.equal(msgs[0].role, 'system');
  assert.ok(msgs[0].content.startsWith('【票聊滚动前情提要】'), `摘要 system 应以【票聊滚动前情提要】开头: ${msgs[0].content.slice(0, 40)}`);
  assert.equal(msgs[1].role, 'user');
  assert.ok(
    msgs[1].content.startsWith('【较早的票聊（从旧到新，共 10 条，最近 80 条之前的剧情）】\n'),
    `摘要 user 开头不符: ${msgs[1].content.slice(0, 60)}`,
  );
  const earlier = msgs[1].content;
  // 只含前 10 条（从旧到新），不含第 11 句与之后
  assert.ok(earlier.includes('我：第 1 句：'), '应以「我：」标注 user 消息');
  assert.ok(earlier.includes('TA：第 2 句：'), '应以「TA：」标注 assistant 消息');
  assert.ok(earlier.includes('第 9 句：'));
  assert.ok(earlier.includes('TA：第 10 句：'));
  assert.ok(!earlier.includes('第 11 句：'), '不应包含最近 80 条原文里的第 11 句');
  assert.ok(!earlier.includes('第 90 句：'));
  const pos1 = earlier.indexOf('第 1 句：');
  const pos10 = earlier.indexOf('第 10 句：');
  assert.ok(pos1 >= 0 && pos1 < pos10, '较早票聊应按从旧到新排列');
  assert.equal(reqs[0].body.stream, undefined, '摘要调用应为非流式');

  // 入库与读取
  const rows = rollupRows(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].upToCount, 10);
  assert.equal(rows[0].summary, mockRollupText);
  assert.ok(rows[0].updatedAt > 0);
  assert.deepEqual(getTicketRollup(id), { summary: mockRollupText, upToCount: 10 });
  assert.equal(getTicketRollupBlock(id), formatTicketRollupBlock(mockRollupText));

  // 不写票面任何字段
  const t = ticketRow(id);
  assert.equal(t.recap, '票面原前情提要', '摘要不得改动票面 recap');
  assert.equal(t.updatedAt, FIXED_UPDATED_AT, '摘要不得改动票面 updatedAt');
});

/* ------------------------------ 2) 缓存复用与步长 10 ------------------------------ */

test('ensureTicketRollup：边界推进 <10 不重调模型；推进到 10 才重建（90→10，91–99 复用，100→20，109 复用，110→30）', async () => {
  const id = seedTicket();
  seedMessages(id, 90);

  const r90 = await ensureTicketRollup(id);
  assert.deepEqual(r90, { summary: mockRollupText, upToCount: 10 });
  assert.equal(rollupReqs().length, 1);

  // 91 条：边界 11，距缓存 10 仅 +1 → 复用缓存，不调模型
  seedMessages(id, 1, 90);
  assert.equal(liveMessages(id).length, 91);
  assert.deepEqual(await ensureTicketRollup(id), { summary: mockRollupText, upToCount: 10 });
  assert.equal(rollupReqs().length, 1, '91 条不应重调模型');
  assert.equal(getTicketRollup(id)?.upToCount, 10);

  // 99 条：边界 19，仍 <10 → 复用
  seedMessages(id, 8, 91);
  assert.equal(liveMessages(id).length, 99);
  assert.deepEqual(await ensureTicketRollup(id), { summary: mockRollupText, upToCount: 10 });
  assert.equal(rollupReqs().length, 1, '99 条不应重调模型');

  // 100 条：边界 20，距缓存 10 恰好 +10 → 重建（覆盖第 1–20 句），缓存内容随之更新
  const secondSummary = '第二版摘要：雨停后两人一起把旧书搬上阁楼。';
  mockRollupText = secondSummary;
  seedMessages(id, 1, 99);
  assert.equal(liveMessages(id).length, 100);
  assert.deepEqual(await ensureTicketRollup(id), { summary: secondSummary, upToCount: 20 });
  assert.equal(rollupReqs().length, 2, '100 条应重建一次摘要');
  const req2 = rollupReqs()[1].body.messages[1].content as string;
  assert.ok(req2.startsWith('【较早的票聊（从旧到新，共 20 条，最近 80 条之前的剧情）】\n'));
  assert.ok(req2.includes('第 1 句：') && req2.includes('第 20 句：'));
  assert.ok(!req2.includes('第 21 句：'), '第 21 句仍在最近 80 条原文内');
  const rowAfter2 = rollupRows(id)[0];
  assert.equal(rowAfter2.upToCount, 20);
  assert.equal(rowAfter2.summary, secondSummary, '重建后缓存摘要应更新');

  // 109 条：边界 29，距缓存 20 +9 → 复用
  seedMessages(id, 9, 100);
  assert.equal(liveMessages(id).length, 109);
  assert.deepEqual(await ensureTicketRollup(id), { summary: secondSummary, upToCount: 20 });
  assert.equal(rollupReqs().length, 2, '109 条不应重调模型');

  // 110 条：边界 30 → 重建
  seedMessages(id, 1, 109);
  assert.equal(liveMessages(id).length, 110);
  const thirdSummary = '第三版摘要：两人约好周末一起去旧书市。';
  mockRollupText = thirdSummary;
  assert.deepEqual(await ensureTicketRollup(id), { summary: thirdSummary, upToCount: 30 });
  assert.equal(rollupReqs().length, 3, '110 条应再重建一次摘要');
  const req3 = rollupReqs()[2].body.messages[1].content as string;
  assert.ok(req3.startsWith('【较早的票聊（从旧到新，共 30 条，最近 80 条之前的剧情）】\n'));
  assert.ok(req3.includes('第 30 句：'));
  assert.ok(!req3.includes('第 31 句：'));
  assert.equal(rollupRows(id)[0].upToCount, 30);
  assert.equal(rollupRows(id)[0].summary, thirdSummary);
});

/* ------------------------------ 3) /chat/stream 注入与缓存 ------------------------------ */

test('/chat/stream：95 条消息触发摘要注入（在票设块之后），不写票面 recap/updatedAt，contextMessages 仍只带最近 80 条原文；第二轮命中缓存不重调模型', async () => {
  const id = seedTicket();
  seedMessages(id, 95);
  const before = ticketRow(id);

  const res = await chatStream(id, '继续');
  assert.equal(res.statusCode, 200, res.body.slice(0, 300));
  assert.match(String(res.headers['content-type'] ?? ''), /text\/event-stream/);
  assert.equal(sseDeltas(res.body), mockStreamText, 'SSE 应正常流式返回聊天内容');

  // 调用顺序：先独立的摘要调用（非流式），再聊天流式调用
  assert.equal(rollupReqs().length, 1, '95 条消息应触发一次摘要调用');
  assert.equal(streamReqs().length, 1, '应有一次聊天流式调用');

  const system = lastChatSystem();
  const block = formatTicketRollupBlock(mockRollupText);
  const ticketMark = '【当前剧目】雨夜重逢';
  const formatMark = '【回复格式（必须遵守）】';
  assert.ok(system.includes(ticketMark), 'system 应含票设块');
  assert.ok(system.includes(block), 'system 应注入前情提要块');
  const idxTicket = system.indexOf(ticketMark);
  const idxFormat = system.indexOf(formatMark);
  const idxBlock = system.indexOf(block);
  assert.ok(idxTicket >= 0 && idxFormat > idxTicket, '票设块应在 system 中');
  assert.ok(idxBlock > idxFormat, '前情提要块应在票设块（含回复格式）之后，而非之前');
  assert.ok(system.includes('【前情提要（较早剧情的滚动摘要，非票面「前情提要」recap）】'));

  // 摘要请求只喂了前 10 条（95-80=15 边界，首次生成按边界 15? 不——首次无缓存时 boundary=15，取前 15 条）
  const rollReq = rollupReqs()[0].body.messages as { role: string; content: string }[];
  // 95 条：boundary = 15，首次无缓存 → 直接按 boundary=15 生成（不是 10），步长 10 只约束后续重建
  assert.ok(
    rollReq[1].content.startsWith('【较早的票聊（从旧到新，共 15 条，最近 80 条之前的剧情）】\n'),
    `95 条首次应覆盖前 15 条: ${rollReq[1].content.slice(0, 50)}`,
  );
  assert.ok(rollReq[1].content.includes('第 15 句：'));
  assert.ok(!rollReq[1].content.includes('第 16 句：'));
  assert.equal(rollupRows(id)[0].upToCount, 15);

  // 票面字段与消息原文都不被摘要改动
  const afterRow = ticketRow(id);
  assert.equal(afterRow.recap, before.recap, '不得改写 recap');
  assert.equal(afterRow.updatedAt, before.updatedAt, '不得改写 updatedAt');
  assert.equal(afterRow.title, before.title);
  assert.equal(liveMessages(id).length, 95, '摘要不得增删消息');
  assert.equal(liveMessages(id)[0].content, '第 1 句：旧书店的雨下了一整夜，第 1 盏灯还亮着。');

  // 聊天请求的上下文：user 消息仍是请求体里的那条（票聊原文只经 system 摘要块参与，不整段塞进 messages）
  const chatMsgs = streamReqs()[0].body.messages as { role: string; content: string }[];
  assert.equal(chatMsgs.length, 2, '请求体 messages 只有 system + 本轮 user');
  assert.equal(chatMsgs[1].role, 'user');
  assert.equal(chatMsgs[1].content, '继续');

  // 第二轮：95 条、缓存 upToCount=15、boundary=15 → 命中缓存，不再调模型，注入同一块
  const res2 = await chatStream(id, '再说一句');
  assert.equal(res2.statusCode, 200);
  assert.equal(sseDeltas(res2.body), mockStreamText);
  assert.equal(rollupReqs().length, 1, '缓存命中时第二轮不应再调摘要模型');
  assert.equal(streamReqs().length, 2);
  assert.ok(lastChatSystem().includes(block), '第二轮仍注入同一摘要块');
  assert.equal(rollupRows(id)[0].upToCount, 15);
});

/* ------------------------------ 4) 80 条不触发 ------------------------------ */

test('/chat/stream：80 条消息不生成摘要、不发起摘要调用、system 不含前情块', async () => {
  const id = seedTicket();
  seedMessages(id, 80);

  const res = await chatStream(id, '继续');
  assert.equal(res.statusCode, 200, res.body.slice(0, 300));
  assert.equal(sseDeltas(res.body), mockStreamText);
  assert.equal(rollupReqs().length, 0, '80 条消息不应调用摘要模型');
  assert.equal(streamReqs().length, 1);
  const system = lastChatSystem();
  assert.ok(system.includes('【当前剧目】雨夜重逢'), '票设块仍应正常注入');
  assert.ok(!system.includes(PRELUDE_MARK), '无摘要时 system 不应出现前情块（零噪音）');
  assert.ok(!system.includes('【前情提要（较早剧情的滚动摘要'), '无摘要时 system 不应出现前情块');
  assert.equal(rollupRows(id).length, 0);
});

/* ------------------------------ 5) 清理点 ------------------------------ */

test('清理点：删全部消息 / 改单条消息 / 删单条消息 / 删某条及之后 / 删票 → 均清掉 ticket_rollups 缓存', async () => {
  type Case = {
    name: string;
    act: (ticketId: string) => Promise<{ statusCode: number }>;
  };

  const cases: Case[] = [
    {
      name: 'DELETE /tickets/:id/messages',
      act: async (id) => inject('DELETE', `/tickets/${id}/messages`),
    },
    {
      name: 'PATCH /tickets/:id/messages/:msgId',
      act: async (id) => {
        const msg = liveMessages(id)[5];
        return inject('PATCH', `/tickets/${id}/messages/${msg.id}`, { content: '改一句：雨小了些。' });
      },
    },
    {
      name: 'DELETE /tickets/:id/messages/:msgId',
      act: async (id) => {
        const msg = liveMessages(id)[5];
        return inject('DELETE', `/tickets/${id}/messages/${msg.id}`);
      },
    },
    {
      name: 'DELETE /tickets/:id/messages/:msgId?after=1',
      act: async (id) => {
        const msg = liveMessages(id)[5];
        return inject('DELETE', `/tickets/${id}/messages/${msg.id}?after=1`);
      },
    },
    {
      name: 'DELETE /tickets/:id',
      act: async (id) => inject('DELETE', `/tickets/${id}`),
    },
  ];

  for (const c of cases) {
    reset();
    const id = seedTicket();
    seedMessages(id, 95);
    // 先确认缓存确实建起来了，再执行清理动作
    assert.deepEqual(await ensureTicketRollup(id), { summary: mockRollupText, upToCount: 15 }, c.name);
    assert.equal(rollupRows(id).length, 1, c.name);
    assert.equal(rollupReqs().length, 1, c.name);

    const res = await c.act(id);
    assert.equal(res.statusCode, 200, `${c.name} 应成功: ${JSON.stringify(res)}`);
    assert.equal(rollupRows(id).length, 0, `${c.name} 之后应清掉 ticket_rollups 缓存`);
    assert.equal(getTicketRollup(id), null, `${c.name} 之后 getTicketRollup 应为 null`);
  }
});

/* ------------------------------ 6) 塌缩失败：无缓存 ------------------------------ */

test('塌缩失败（无缓存）：500 / 空内容 → ensure 返回 null 不抛、不写库；/chat/stream 照常 200 且不注入前情块', async () => {
  // 6a) 直接调用：HTTP 500
  const id1 = seedTicket();
  seedMessages(id1, 90);
  mockRollupMode = 'http500';
  let r: unknown = 'unset';
  await assert.doesNotReject(async () => {
    r = await ensureTicketRollup(id1);
  });
  assert.equal(r, null, '摘要失败应兜底返回 null');
  assert.equal(rollupRows(id1).length, 0, '失败不应写 ticket_rollups');
  // 适配器对 HTTP 500 可能内部重试，所以只断言「确实发起过」而不锁死次数
  assert.ok(rollupReqs().length >= 1, '应尝试过调用摘要模型');

  // 6b) 直接调用：模型回空内容（trim 后为空）
  reset();
  const id2 = seedTicket();
  seedMessages(id2, 90);
  mockRollupMode = 'empty';
  const r2 = await ensureTicketRollup(id2);
  assert.equal(r2, null, '空摘要应视为失败并返回 null');
  assert.equal(rollupRows(id2).length, 0, '空摘要不应写库');

  // 6c) /chat/stream：失败不挡聊天、不注入前情块、票面与消息不变
  reset();
  const id3 = seedTicket();
  seedMessages(id3, 90);
  mockRollupMode = 'http500';
  const res = await chatStream(id3, '继续');
  assert.equal(res.statusCode, 200, res.body.slice(0, 300));
  assert.equal(sseDeltas(res.body), mockStreamText, '摘要失败不影响聊天流式返回');
  assert.ok(rollupReqs().length >= 1, '仍会尝试摘要（500 可能被适配器重试）');
  assert.equal(streamReqs().length, 1, '聊天流式调用应恰好一次（摘要失败不影响聊天）');
  const system = lastChatSystem();
  assert.ok(system.includes('【当前剧目】雨夜重逢'), '票设块照常');
  assert.ok(!system.includes(PRELUDE_MARK), '摘要失败时不应注入前情块');
  assert.equal(rollupRows(id3).length, 0);
  assert.equal(ticketRow(id3).recap, '票面原前情提要');
  assert.equal(ticketRow(id3).updatedAt, FIXED_UPDATED_AT);
  assert.equal(liveMessages(id3).length, 90);
});

/* ------------------------------ 7) 塌缩失败：保留旧缓存 ------------------------------ */

test('塌缩失败（已有旧缓存）：重建失败时保留旧缓存（DB 不变）并注入旧摘要，不挡聊天', async () => {
  const id = seedTicket();
  seedMessages(id, 90);
  const oldSummary = '旧摘要：两人在旧书店重逢，约好明晚一起整理旧书。';
  mockRollupText = oldSummary;
  assert.deepEqual(await ensureTicketRollup(id), { summary: oldSummary, upToCount: 10 });
  assert.equal(rollupReqs().length, 1);

  // 加到 100 条：boundary=20，距缓存 10 恰好 +10 → 触发重建；但这次模型挂了
  seedMessages(id, 10, 90);
  assert.equal(liveMessages(id).length, 100);
  mockRollupMode = 'http500';
  const fallback = await ensureTicketRollup(id);
  assert.deepEqual(fallback, { summary: oldSummary, upToCount: 10 }, '重建失败应返回旧缓存');
  const reqsAfterDirectFail = rollupReqs().length;
  assert.ok(reqsAfterDirectFail >= 2, '应尝试过重建（500 可能被适配器重试）');
  // 旧缓存与票面都不被破坏
  const rows = rollupRows(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].summary, oldSummary, '失败不得覆盖旧摘要');
  assert.equal(rows[0].upToCount, 10, '失败不得推进 upToCount');
  assert.equal(ticketRow(id).recap, '票面原前情提要');
  assert.equal(ticketRow(id).updatedAt, FIXED_UPDATED_AT);

  // 再走 /chat/stream：仍会尝试重建并失败 → 注入旧摘要，聊天照常
  const res = await chatStream(id, '继续');
  assert.equal(res.statusCode, 200, res.body.slice(0, 300));
  assert.equal(sseDeltas(res.body), mockStreamText);
  assert.ok(rollupReqs().length > reqsAfterDirectFail, '聊天时会再尝试一次重建');
  assert.equal(streamReqs().length, 1);
  const system = lastChatSystem();
  assert.ok(system.includes(formatTicketRollupBlock(oldSummary)), '应注入旧摘要');
  assert.ok(system.includes(PRELUDE_MARK));
  assert.equal(rollupRows(id)[0].summary, oldSummary);
  assert.equal(rollupRows(id)[0].upToCount, 10);
});

/* ------------------------------ 8) 越界重建 / 落到阈值以下 ------------------------------ */

test('越界重建：直接删消息使缓存越界 → 按新边界重建且覆盖正确区间；总条数落到 <90 → 清缓存且不再生成', async () => {
  const id = seedTicket();
  seedMessages(id, 100);
  mockRollupText = '第一版摘要：前 20 句。';
  assert.deepEqual(await ensureTicketRollup(id), { summary: '第一版摘要：前 20 句。', upToCount: 20 });
  assert.equal(rollupReqs().length, 1);

  // 直接软删最旧的 5 条（模拟别处数据变动，不经清理路由）：剩 95 条，boundary=15 < 缓存 20 → 越界重建
  for (const m of liveMessages(id).slice(0, 5)) {
    db.update(ticketMessages).set({ deletedAt: now() }).where(eq(ticketMessages.id, m.id)).run();
  }
  assert.equal(liveMessages(id).length, 95);
  mockRollupText = '第二版摘要：删旧后前 15 句。';
  const r95 = await ensureTicketRollup(id);
  assert.deepEqual(r95, { summary: '第二版摘要：删旧后前 15 句。', upToCount: 15 });
  assert.equal(rollupReqs().length, 2, '缓存越界应重建');
  const req2 = rollupReqs()[1].body.messages[1].content as string;
  assert.ok(req2.startsWith('【较早的票聊（从旧到新，共 15 条，最近 80 条之前的剧情）】\n'));
  // 删掉的是原第 1–5 句，剩下的前 15 条是原第 6–20 句
  assert.ok(req2.includes('第 6 句：'), '重建应覆盖现存最旧的消息');
  assert.ok(!req2.includes('第 5 句：'), '已删消息不应出现');
  assert.ok(req2.includes('第 20 句：'));
  assert.ok(!req2.includes('第 21 句：'), '第 21 句仍在最近 80 条原文内');
  const row = rollupRows(id)[0];
  assert.equal(row.upToCount, 15);
  assert.equal(row.summary, '第二版摘要：删旧后前 15 句。');

  // 再删 10 条：剩 85 条（boundary=5 < 10）→ 不生成，且缓存越界被清掉
  for (const m of liveMessages(id).slice(0, 10)) {
    db.update(ticketMessages).set({ deletedAt: now() }).where(eq(ticketMessages.id, m.id)).run();
  }
  assert.equal(liveMessages(id).length, 85);
  const r85 = await ensureTicketRollup(id);
  assert.equal(r85, null);
  assert.equal(rollupReqs().length, 2, '85 条不应再调模型');
  assert.equal(rollupRows(id).length, 0, '缓存越界且不足阈值应被清掉');
  assert.equal(getTicketRollup(id), null);

  // 再删 5 条：剩 80 条 → 即使手工塞回旧缓存，也应清掉且不生成
  db.insert(ticketRollups).values({ ticketId: id, upToCount: 5, summary: '陈旧缓存', updatedAt: now() }).run();
  for (const m of liveMessages(id).slice(0, 5)) {
    db.update(ticketMessages).set({ deletedAt: now() }).where(eq(ticketMessages.id, m.id)).run();
  }
  assert.equal(liveMessages(id).length, 80);
  const r80 = await ensureTicketRollup(id);
  assert.equal(r80, null);
  assert.equal(rollupReqs().length, 2, '≤80 条不应调模型');
  assert.equal(rollupRows(id).length, 0);
});

/* ------------------------------ 9) 边界 ------------------------------ */

test('边界：空摘要行视为无缓存；formatTicketRollupBlock 空串返回空串；deleteTicketRollup 幂等', () => {
  const id = seedTicket();
  db.insert(ticketRollups).values({ ticketId: id, upToCount: 10, summary: '   ', updatedAt: now() }).run();
  assert.equal(getTicketRollup(id), null, '空白摘要行应视为无缓存');
  assert.equal(getTicketRollupBlock(id), '', '空白摘要不应注入任何文字');
  assert.equal(formatTicketRollupBlock(''), '');
  assert.equal(formatTicketRollupBlock('   '), '');
  const block = formatTicketRollupBlock('摘要');
  assert.ok(block.startsWith('【前情提要（较早剧情的滚动摘要，非票面「前情提要」recap）】\n摘要\n'), block);
  assert.ok(block.includes('（以上是较早剧情的压缩；最近对话仍以原文为准，不要当作用户刚说的话。）'), block);

  assert.doesNotThrow(() => deleteTicketRollup(id));
  assert.equal(rollupRows(id).length, 0);
  assert.doesNotThrow(() => deleteTicketRollup(id), '重复删除不应抛错');
  assert.doesNotThrow(() => deleteTicketRollup('not-exist-ticket'));
});
