// M9-BE（2026-12-19）D1 定稿来源字段回归：
//  1) migrateM9 幂等：旧 tickets 表缺列自动补 finalized_source_count（旧行默认 0）+ 建 ticket_rollups
//  2) FinalizeProposal.sourceAt = 最新票聊消息 createdAt（无消息则 now）；正常/fallback 两条返回都有
//  3) applyFinalize：finalizedSourceCount 与 ticket_finalizations.sourceCount 同值（0..9999 夹紧）；toDTO 带出
//  4) undoFinalize：恢复上一版 sourceCount；没有上一版回 0；无定稿 409
//  5) clearFinalized 置 0
// 独立临时库（tests/_setup.ts 指到系统临时目录）；定稿整理用本地 mock HTTP，不联网、不碰真实库。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase, migrateM9 } from '../src/db/client.js';
import { ticketFinalizations, ticketMessages, tickets } from '../src/db/schema.js';
import { ticketRoutes } from '../src/routes/tickets.js';
import { setSetting } from '../src/routes/settings.js';
import { clearFinalized } from '../src/services/ticketFlow.js';
import { newId, now } from '../src/utils/id.js';

/* ------------------------------ mock 模型服务（定稿整理） ------------------------------ */

type FinalizeMockMode = 'ok' | 'bad' | 'http500' | 'empty';
let mockFinalizeMode: FinalizeMockMode = 'ok';
let mockRequests: { url: string; body: any }[] = [];

const MOCK_FINALIZE_JSON = JSON.stringify({
  title: '雨夜重逢·定稿',
  worldview: '梅雨旧书店·定稿',
  category: '日常',
  charIdentity: '旧书店店主阿岚（定稿）',
  userIdentity: '常客阿青（定稿）',
  summary: '两人约好明晚一起整理旧书。',
});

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
    // 定稿整理是唯一会打模型的非流式请求
    if (mockFinalizeMode === 'http500') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'mock finalize down' } }));
      return;
    }
    const content = mockFinalizeMode === 'bad' ? '这次没按格式返回，不是 JSON' : mockFinalizeMode === 'empty' ? '' : MOCK_FINALIZE_JSON;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock-finalize',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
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
  db.delete(ticketFinalizations).run();
  db.delete(ticketMessages).run();
  db.delete(tickets).run();
  mockFinalizeMode = 'ok';
  mockRequests = [];
}

const BASE_TS = 1_760_000_000_000;

let seq = 0;
function seedTicket(overrides: Partial<typeof tickets.$inferInsert> = {}): string {
  const id = newId();
  const ts = now();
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
      recap: '原前情提要',
      createdAt: ts,
      updatedAt: ts,
      ...overrides,
    })
    .run();
  return id;
}

/** 直接落库票聊消息（createdAt 递增，返回 [id, createdAt] 列表） */
function seedMessages(ticketId: string, count: number, startAt = BASE_TS): { id: string; createdAt: number }[] {
  const out: { id: string; createdAt: number }[] = [];
  for (let i = 0; i < count; i += 1) {
    const mid = newId();
    const createdAt = startAt + i * 1000;
    db.insert(ticketMessages)
      .values({
        id: mid,
        ticketId,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `第 ${i + 1} 句：今天在旧书店聊了很多。`,
        createdAt,
      })
      .run();
    out.push({ id: mid, createdAt });
  }
  return out;
}

function ticketRow(id: string) {
  return db.select().from(tickets).all().find((t) => t.id === id)!;
}

function finalizationRows(ticketId: string) {
  return db
    .select()
    .from(ticketFinalizations)
    .all()
    .filter((x) => x.ticketId === ticketId)
    .sort((a, b) => a.version - b.version);
}

async function propose(ticketId: string) {
  return inject('POST', `/tickets/${ticketId}/finalize/propose`);
}

async function apply(ticketId: string, body: Record<string, unknown>) {
  return inject('POST', `/tickets/${ticketId}/finalize`, body);
}

async function undo(ticketId: string) {
  return inject('POST', `/tickets/${ticketId}/finalize/undo`);
}

before(async () => {
  initDatabase();
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockServer.address() as AddressInfo).port;
  setSetting('api.baseUrl', `http://127.0.0.1:${port}/v1`);
  setSetting('api.apiKey', 'test-key');
  setSetting('model.default', 'mock-model');
  setSetting('model.viaPhone', false);
  app = Fastify();
  await app.register(ticketRoutes, { prefix: '/api' });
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

/* ------------------------------ 1) 迁移 ------------------------------ */

test('migrateM9 幂等：旧库缺列自动补 finalized_source_count（旧行默认 0）并建 ticket_rollups 表', () => {
  // 运行库（initDatabase 后）应已有列与表
  const raw = db.$client as unknown as Database.Database;
  const runtimeCols = (raw.prepare('PRAGMA table_info(tickets)').all() as { name: string }[]).map((c) => c.name);
  assert.ok(runtimeCols.includes('finalized_source_count'), '运行库 tickets 应有 finalized_source_count 列');
  const runtimeTables = (raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(
    (t) => t.name,
  );
  assert.ok(runtimeTables.includes('ticket_rollups'), '运行库应有 ticket_rollups 表');
  // 对已迁移库再调一次不报错（幂等）
  assert.doesNotThrow(() => migrateM9());
  assert.doesNotThrow(() => migrateM9(raw));

  // 模拟 M8 旧库：tickets 表存在但没有 finalized_source_count 列、没有 ticket_rollups 表
  const file = path.join(os.tmpdir(), `xiaolanmei-m9-mig-${process.pid}-${Date.now()}.db`);
  const old = new Database(file);
  try {
    old.exec(`CREATE TABLE tickets (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    old.exec(`INSERT INTO tickets (id, title, created_at, updated_at) VALUES ('old-ticket', '旧票', 1, 1)`);
    assert.equal(
      (old.prepare('PRAGMA table_info(tickets)').all() as { name: string }[]).some((c) => c.name === 'finalized_source_count'),
      false,
      '迁移前旧库不应有该列',
    );

    migrateM9(old);
    const cols = old.prepare('PRAGMA table_info(tickets)').all() as { name: string; notnull: number; dflt_value: string | null }[];
    const added = cols.find((c) => c.name === 'finalized_source_count');
    assert.ok(added, '迁移后应补上 finalized_source_count 列');
    assert.equal(added!.notnull, 1, '列应为 NOT NULL');
    // 旧行默认 0（旧行 null 兜底 0 的落库形态）
    const oldRow = old.prepare("SELECT finalized_source_count AS c FROM tickets WHERE id = 'old-ticket'").get() as { c: number };
    assert.equal(oldRow.c, 0);
    // 新行不写该列也默认 0
    old.prepare("INSERT INTO tickets (id, title, created_at, updated_at) VALUES ('new-ticket', '新票', 2, 2)").run();
    const newRow = old.prepare("SELECT finalized_source_count AS c FROM tickets WHERE id = 'new-ticket'").get() as { c: number };
    assert.equal(newRow.c, 0);
    // ticket_rollups 表已建
    const tables = (old.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name);
    assert.ok(tables.includes('ticket_rollups'));
    const rollupCols = (old.prepare('PRAGMA table_info(ticket_rollups)').all() as { name: string }[]).map((c) => c.name);
    assert.deepEqual(rollupCols.sort(), ['summary', 'ticket_id', 'up_to_count', 'updated_at']);

    // 幂等：再迁移两次不报错、列不重复、旧行值不被改
    assert.doesNotThrow(() => migrateM9(old));
    assert.doesNotThrow(() => migrateM9(old));
    const cols2 = old.prepare('PRAGMA table_info(tickets)').all() as { name: string }[];
    assert.equal(cols2.filter((c) => c.name === 'finalized_source_count').length, 1);
    const still = old.prepare("SELECT finalized_source_count AS c FROM tickets WHERE id = 'old-ticket'").get() as { c: number };
    assert.equal(still.c, 0);
  } finally {
    old.close();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(file + suffix);
      } catch {
        /* 临时目录，尽力而为 */
      }
    }
  }
});

/* ------------------------------ 2) 未定稿 / propose sourceAt ------------------------------ */

test('新票未定稿：DTO finalizedSourceCount=0；propose 返回 sourceAt=最新消息 createdAt、sourceCount=全部条数', async () => {
  const id = seedTicket();
  const msgs = seedMessages(id, 4);
  const lastAt = msgs[msgs.length - 1].createdAt;

  const got = await inject('GET', `/tickets/${id}`);
  assert.equal(got.statusCode, 200);
  assert.equal(got.json().finalizedSourceCount, 0, '未定稿票 finalizedSourceCount 应为 0');
  assert.equal(got.json().finalizeVersion, 0);
  assert.equal(got.json().finalizedAt, null);

  const res = await propose(id);
  assert.equal(res.statusCode, 200);
  const p = res.json();
  assert.equal(p.fallback, false, '模型正常返回 JSON 时 fallback=false');
  assert.equal(p.sourceCount, 4);
  assert.equal(p.sourceAt, lastAt, 'sourceAt 应等于最新一条票聊消息的 createdAt');
  assert.equal(p.sourceAt > 0, true);
  assert.equal(p.fields.title, '雨夜重逢·定稿');
  assert.equal(p.fields.worldview, '梅雨旧书店·定稿');
  assert.equal(p.summary, '两人约好明晚一起整理旧书。');
  assert.ok(p.changedKeys.includes('title'));
  assert.ok(p.changedKeys.includes('worldview'));
  assert.ok(!p.changedKeys.includes('category'), '未改字段不进 changedKeys');

  // 模型确实被调用一次，且 system 是定稿整理提示词
  assert.equal(mockRequests.length, 1);
  const sys = String(mockRequests[0].body.messages?.[0]?.content ?? '');
  assert.ok(sys.startsWith('你在帮用户把一场'), '定稿整理应走 FINALIZE_SYSTEM');
});

test('propose 无消息 → 404「还没有聊过」，不调用模型', async () => {
  const id = seedTicket();
  const res = await propose(id);
  assert.equal(res.statusCode, 404);
  assert.equal(res.json().message, '还没有聊过，先聊几句再定稿');
  assert.equal(mockRequests.length, 0);
});

test('propose fallback（模型非 JSON / 空内容 / 接口 500）仍带 sourceAt=最新消息时间与 sourceCount', async () => {
  const id = seedTicket();
  const msgs = seedMessages(id, 3);
  const lastAt = msgs[msgs.length - 1].createdAt;

  for (const mode of ['bad', 'empty', 'http500'] as FinalizeMockMode[]) {
    mockFinalizeMode = mode;
    const res = await propose(id);
    assert.equal(res.statusCode, 200, `mode=${mode} 应 200 fallback`);
    const p = res.json();
    assert.equal(p.fallback, true, `mode=${mode} 应 fallback=true`);
    assert.equal(p.sourceCount, 3);
    assert.equal(p.sourceAt, lastAt, `mode=${mode} fallback 也要带 sourceAt`);
    assert.equal(typeof p.note, 'string');
    assert.ok(String(p.note).length > 0);
    // fallback 的 fields 是当前票面
    assert.equal(p.fields.title, '雨夜重逢');
    assert.equal(p.summary, '', '未定稿过时 fallback summary 为空');
  }
});

test('不存在的票：propose/finalize → 404，undo → 409，且不写库/不调模型', async () => {
  const missing = newId();
  const p = await propose(missing);
  assert.equal(p.statusCode, 404);
  assert.equal(p.json().message, '这张票不存在');
  const a = await apply(missing, { fields: { title: '无票' }, sourceCount: 3 });
  assert.equal(a.statusCode, 404);
  assert.equal(a.json().message, '这张票不存在');
  const u = await undo(missing);
  assert.equal(u.statusCode, 409);
  assert.equal(u.json().message, '这张票不存在');
  assert.equal(mockRequests.length, 0);
  assert.equal(finalizationRows(missing).length, 0);
});

/* ------------------------------ 3) applyFinalize ------------------------------ */

test('applyFinalize：finalizedSourceCount 与 ticket_finalizations.sourceCount 同值，DTO/列表带出，0..9999 夹紧', async () => {
  const id = seedTicket();

  // 1) 正常 sourceCount=7
  const a1 = await apply(id, { fields: { title: '新标题' }, summary: '新摘要', sourceCount: 7 });
  assert.equal(a1.statusCode, 200);
  const b1 = a1.json();
  assert.equal(b1.ok, true);
  assert.equal(b1.version, 1);
  assert.equal(b1.ticket.finalizedSourceCount, 7);
  assert.equal(b1.ticket.finalizeVersion, 1);
  assert.equal(b1.ticket.title, '新标题');
  assert.equal(b1.ticket.finalizedSummary, '新摘要');
  assert.ok(b1.ticket.finalizedAt > 0);

  // GET 单票 / 列表都带 finalizedSourceCount
  const got = await inject('GET', `/tickets/${id}`);
  assert.equal(got.json().finalizedSourceCount, 7);
  const list = await inject('GET', '/tickets');
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().find((t: any) => t.id === id).finalizedSourceCount, 7);

  // 定稿历史行与票面同值
  let rows = finalizationRows(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].version, 1);
  assert.equal(rows[0].sourceCount, 7);
  assert.equal(rows[0].summary, '新摘要');
  assert.equal(rows[0].undoneAt, null);
  assert.equal(ticketRow(id).finalizedSourceCount, 7);

  // 2) 超大值夹紧到 9999
  const a2 = await apply(id, { sourceCount: 12345 });
  assert.equal(a2.statusCode, 200);
  assert.equal(a2.json().ticket.finalizedSourceCount, 9999);
  rows = finalizationRows(id);
  assert.equal(rows[1].sourceCount, 9999, 'ticket_finalizations.sourceCount 也夹紧');
  assert.equal(ticketRow(id).finalizedSourceCount, 9999);

  // 3) 负数夹紧到 0
  const a3 = await apply(id, { sourceCount: -5 });
  assert.equal(a3.statusCode, 200);
  assert.equal(a3.json().ticket.finalizedSourceCount, 0);
  assert.equal(finalizationRows(id)[2].sourceCount, 0);

  // 4) 不传 sourceCount → 0
  const a4 = await apply(id, { summary: '再定一版' });
  assert.equal(a4.statusCode, 200);
  assert.equal(a4.json().ticket.finalizedSourceCount, 0);
  assert.equal(a4.json().version, 4);
  assert.equal(finalizationRows(id)[3].sourceCount, 0);

  // 5) 非数字/NaN 兜底 0
  const a5 = await apply(id, { sourceCount: 'abc' as unknown as number });
  assert.equal(a5.statusCode, 200);
  assert.equal(a5.json().ticket.finalizedSourceCount, 0);
});

/* ------------------------------ 4) undoFinalize ------------------------------ */

test('undoFinalize：两版定稿撤销恢复上一版 sourceCount；再撤销回 0；无定稿 409', async () => {
  const id = seedTicket();

  // 从未定稿：撤销 → 409
  const none = await undo(id);
  assert.equal(none.statusCode, 409);
  assert.equal(none.json().message, '还没有可撤销的定稿');

  // 第 1 版 sourceCount=5
  await apply(id, { fields: { title: '第一版' }, summary: '一版摘要', sourceCount: 5 });
  // 第 2 版 sourceCount=12
  await apply(id, { fields: { title: '第二版' }, summary: '二版摘要', sourceCount: 12 });
  assert.equal(ticketRow(id).finalizedSourceCount, 12);
  assert.equal(ticketRow(id).finalizeVersion, 2);

  // 撤销第 2 版 → 恢复上一版（第 1 版）的 sourceCount=5 与票面
  const u1 = await undo(id);
  assert.equal(u1.statusCode, 200);
  assert.equal(u1.json().ok, true);
  let ticket = ticketRow(id);
  assert.equal(ticket.finalizedSourceCount, 5, '撤销第 2 版后应恢复第 1 版的 sourceCount');
  assert.equal(ticket.title, '第一版');
  assert.equal(ticket.finalizedSummary, '一版摘要');
  assert.equal(ticket.finalizedAt !== null, true);
  const rows1 = finalizationRows(id);
  assert.equal(rows1[0].undoneAt, null, '第 1 版仍有效');
  assert.equal(rows1[1].undoneAt !== null, true, '第 2 版标记撤销');

  // 撤销第 1 版 → 没有上一版，sourceCount 回 0、清定稿态
  const u2 = await undo(id);
  assert.equal(u2.statusCode, 200);
  ticket = ticketRow(id);
  assert.equal(ticket.finalizedSourceCount, 0, '没有上一版时 sourceCount 回 0');
  assert.equal(ticket.finalizedAt, null);
  assert.equal(ticket.finalizedSummary, '');
  assert.equal(ticket.title, '雨夜重逢', '字段恢复写回前（初始）值');
  const rows2 = finalizationRows(id);
  assert.equal(rows2.every((r) => r.undoneAt !== null), true);

  // 再撤销 → 409
  const u3 = await undo(id);
  assert.equal(u3.statusCode, 409);
  assert.equal(u3.json().message, '还没有可撤销的定稿');
});

test('propose → apply → 再聊 → propose → apply → undo 端到端：sourceCount/sourceAt 跟随消息条数与最新时间', async () => {
  const id = seedTicket();
  const first = seedMessages(id, 3);
  const firstLastAt = first[first.length - 1].createdAt;

  const p1 = await propose(id);
  assert.equal(p1.statusCode, 200);
  const prop1 = p1.json();
  assert.equal(prop1.sourceCount, 3);
  assert.equal(prop1.sourceAt, firstLastAt);

  const a1 = await apply(id, { fields: prop1.fields, summary: prop1.summary, sourceCount: prop1.sourceCount });
  assert.equal(a1.statusCode, 200);
  assert.equal(a1.json().ticket.finalizedSourceCount, 3);
  assert.equal(a1.json().version, 1);

  // 再聊 2 条
  const more = seedMessages(id, 2, firstLastAt + 5000);
  const secondLastAt = more[more.length - 1].createdAt;
  assert.equal(secondLastAt, firstLastAt + 6000);

  const p2 = await propose(id);
  assert.equal(p2.statusCode, 200);
  const prop2 = p2.json();
  assert.equal(prop2.sourceCount, 5);
  assert.equal(prop2.sourceAt, secondLastAt, 'sourceAt 跟随最新消息');

  const a2 = await apply(id, { fields: prop2.fields, summary: prop2.summary, sourceCount: prop2.sourceCount });
  assert.equal(a2.statusCode, 200);
  assert.equal(a2.json().version, 2);
  assert.equal(a2.json().ticket.finalizedSourceCount, 5);
  assert.equal(finalizationRows(id)[1].sourceCount, 5);

  // 撤销回第 1 版：sourceCount 回到 3
  const u = await undo(id);
  assert.equal(u.statusCode, 200);
  assert.equal(u.json().ticket.finalizedSourceCount, 3);
  assert.equal(ticketRow(id).finalizedSourceCount, 3);
});

/* ------------------------------ 5) clearFinalized ------------------------------ */

test('clearFinalized 置 finalizedSourceCount=0 并清定稿态', async () => {
  const id = seedTicket();
  await apply(id, { fields: { title: '已定稿标题' }, summary: '定稿摘要', sourceCount: 9 });
  assert.equal(ticketRow(id).finalizedSourceCount, 9);

  clearFinalized(id);
  const t = ticketRow(id);
  assert.equal(t.finalizedSourceCount, 0);
  assert.equal(t.finalizedAt, null);
  assert.equal(t.finalizedSummary, '');

  const got = await inject('GET', `/tickets/${id}`);
  assert.equal(got.json().finalizedSourceCount, 0);
  assert.equal(got.json().finalizedAt, null);
});
