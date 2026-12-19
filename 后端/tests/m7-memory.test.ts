// M7（2026-12-19）：记忆管理增强 —— 筛选 / export-import / autoMemory 开关 / 开船与小剧场 memoryId 回写。
// 独立临时库（tests/_setup.ts 把 DATABASE_PATH 指到系统临时目录）；模型用本地 mock HTTP 服务。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase } from '../src/db/client.js';
import {
  memories,
  messages,
  settings,
  stations,
  ticketInvitations,
  ticketMessages,
  tickets,
  tokenUsage,
} from '../src/db/schema.js';
import { memoryRoutes } from '../src/routes/memories.js';
import { setSetting, settingsRoutes } from '../src/routes/settings.js';
import { ticketRoutes } from '../src/routes/tickets.js';
import { newId, now } from '../src/utils/id.js';

/* ------------------------------ mock 模型服务 ------------------------------ */

let mockRequests: Record<string, any>[] = [];
/** extract 时模型返回的 JSON 文本（默认空数组） */
let extractContent = '[]';
/** 小剧场生成时模型返回的正文 */
let storyContent = '番外正文第一版。';
/** 其余（对戏代填 world/recap 等）返回的文本 */
let genericContent = '模型补全文本。';

const mockServer: Server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    let body: Record<string, any> = {};
    try {
      body = JSON.parse(raw || '{}');
    } catch {
      body = { raw };
    }
    mockRequests.push(body);
    const msgs: { role?: string; content?: unknown }[] = Array.isArray(body.messages) ? body.messages : [];
    const allText = msgs.map((m) => String(m.content ?? '')).join('\n');
    let content = genericContent;
    let usage: { prompt_tokens: number; completion_tokens: number } | undefined;
    if (allText.includes('记忆提取器')) {
      content = extractContent;
      usage = { prompt_tokens: 12, completion_tokens: 8 };
    } else if (allText.includes('【小剧场：最高优先级】')) {
      content = storyContent;
      usage = { prompt_tokens: 20, completion_tokens: 30 };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock-completion',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        ...(usage ? { usage } : {}),
      }),
    );
  });
});

/* ------------------------------ 脚手架 ------------------------------ */

let app: FastifyInstance;
let mockBaseUrl = '';

function inject(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url: `/api${url}`,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

/** 每个用例独立：清空本测试涉及的表（含 settings，便于验证 autoMemory 缺省 true），重置 mock 状态并重放基础设置。 */
function reset(): void {
  db.delete(tokenUsage).run();
  db.delete(ticketMessages).run();
  db.delete(ticketInvitations).run();
  db.delete(tickets).run();
  db.delete(memories).run();
  db.delete(messages).run();
  db.delete(stations).run();
  db.delete(settings).run();
  mockRequests = [];
  extractContent = '[]';
  storyContent = '番外正文第一版。';
  genericContent = '模型补全文本。';
  setSetting('api.baseUrl', `${mockBaseUrl}/v1`);
  setSetting('api.apiKey', 'test-key');
  setSetting('model.default', 'mock-model');
}

before(async () => {
  initDatabase();
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  mockBaseUrl = `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}`;
  app = Fastify();
  await app.register(memoryRoutes, { prefix: '/api' });
  await app.register(settingsRoutes, { prefix: '/api' });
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

/* ------------------------------ 小工具 ------------------------------ */

interface SeedMemory {
  content: string;
  category?: string;
  source?: string;
  relatedEntity?: string | null;
  importance?: number;
  active?: boolean;
  createdAt?: number;
  deletedAt?: number | null;
}

function seedMemory(fields: SeedMemory): string {
  const ts = fields.createdAt ?? now();
  const id = newId();
  db.insert(memories)
    .values({
      id,
      category: fields.category ?? 'fact',
      content: fields.content,
      source: fields.source ?? 'manual',
      relatedEntity: fields.relatedEntity ?? null,
      importance: fields.importance ?? 0,
      active: fields.active ?? true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: fields.deletedAt ?? null,
    })
    .run();
  return id;
}

function memRows() {
  return db.select().from(memories).all();
}

function usageRows() {
  return db.select().from(tokenUsage).all();
}

async function listMemories(query = ''): Promise<any[]> {
  const res = await inject('GET', `/memories${query}`);
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  assert.ok(Array.isArray(body), 'GET /memories 应返回 MemoryDTO[]');
  return body;
}

function idsOf(rows: any[]): string[] {
  return rows.map((r) => r.id as string);
}

async function createTicket(fields: Record<string, unknown>): Promise<string> {
  const res = await inject('POST', '/tickets', fields);
  assert.equal(res.statusCode, 201, res.body);
  return res.json().id as string;
}

async function getTicket(id: string): Promise<any> {
  const res = await inject('GET', `/tickets/${id}`);
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

/* ============================== 1. GET /memories 筛选 ============================== */

test('GET /memories 筛选：source/sources/from/to 与既有 q/category/active/sort 组合；无参行为不变', async () => {
  // 直插固定 createdAt，便于断言时间范围与排序；m6 已软删不应出现
  const m1 = seedMemory({ content: '喜欢喝热可可', category: 'fact', source: 'manual', importance: 2, createdAt: 1000 });
  const m2 = seedMemory({ content: '今天去了海边', category: 'event', source: 'model', importance: 5, createdAt: 2000 });
  const m3 = seedMemory({
    content: '【对戏】《雨停之前》｜参演：小蓝莓 × 我',
    category: 'event',
    source: 'ticket',
    importance: 3,
    createdAt: 3000,
  });
  const m7 = seedMemory({
    content: '关于海边和热可可的约定',
    category: 'relation',
    source: 'model',
    importance: 2,
    relatedEntity: '海边',
    createdAt: 3500,
  });
  const m4 = seedMemory({
    content: '【小剧场】《雨夜小剧场》：番外正文第一版。',
    category: 'event',
    source: 'theater',
    importance: 4,
    createdAt: 4000,
  });
  const m5 = seedMemory({ content: '已停用的记忆', category: 'fact', source: 'manual', importance: 1, active: false, createdAt: 5000 });
  const m6 = seedMemory({
    content: '已软删的记忆',
    category: 'fact',
    source: 'manual',
    importance: 9,
    createdAt: 6000,
    deletedAt: 6500,
  });

  // 无参：未删、重要度倒序、同重要度按 createdAt 倒序（与改造前完全一致）
  const all = await listMemories();
  assert.deepEqual(idsOf(all), [m2, m4, m3, m7, m1, m5]);
  assert.ok(!idsOf(all).includes(m6), '软删记忆不应出现');
  // DTO 形态仍带 source 等既有字段
  assert.deepEqual(Object.keys(all[0]).sort(), [
    'active',
    'category',
    'content',
    'createdAt',
    'id',
    'importance',
    'relatedEntity',
    'source',
    'updatedAt',
  ]);

  // source 单值精确匹配
  assert.deepEqual(idsOf(await listMemories('?source=ticket')), [m3]);
  assert.deepEqual(idsOf(await listMemories('?source=manual')), [m1, m5]);
  assert.deepEqual(idsOf(await listMemories('?source=theater')), [m4]);
  assert.deepEqual(idsOf(await listMemories('?source=manual&category=fact&active=1')), [m1]);
  assert.deepEqual(idsOf(await listMemories('?source=unknown')), []);

  // sources 逗号多值：优先于 source；trim / 去空 / 去重
  assert.deepEqual(idsOf(await listMemories('?sources=manual,model')), [m2, m7, m1, m5]);
  assert.deepEqual(idsOf(await listMemories('?sources=manual,model&source=ticket')), [m2, m7, m1, m5]);
  assert.deepEqual(idsOf(await listMemories(`?sources=${encodeURIComponent(' ticket , theater ,, ticket ')}`)), [m4, m3]);
  assert.deepEqual(idsOf(await listMemories('?sources=manual,manual')), [m1, m5]);
  assert.deepEqual(idsOf(await listMemories('?sources=ticket,theater')), [m4, m3]);

  // from / to：整数毫秒、含边界；非法值忽略（不 400）
  assert.deepEqual(idsOf(await listMemories('?from=3000&to=4000')), [m4, m3, m7]);
  assert.deepEqual(idsOf(await listMemories('?from=3500')), [m4, m7, m5]);
  assert.deepEqual(idsOf(await listMemories('?to=3000')), [m2, m3, m1]);
  assert.equal((await listMemories('?from=3500&to=3500')).length, 1);
  assert.deepEqual(idsOf(await listMemories('?from=3500&to=3500')), [m7]);
  assert.deepEqual(idsOf(await listMemories('?from=abc&to=xyz')), [m2, m4, m3, m7, m1, m5]);
  assert.deepEqual(idsOf(await listMemories('?from=1.5&to=1e3')), [m2, m4, m3, m7, m1, m5]);
  // 反向区间 → 空
  assert.deepEqual(idsOf(await listMemories('?from=5000&to=1000')), []);

  // 既有筛选不回归：q 同时搜 content 与 relatedEntity；category；active；sort=time
  assert.deepEqual(idsOf(await listMemories(`?q=${encodeURIComponent('海边')}`)), [m2, m7]);
  assert.deepEqual(idsOf(await listMemories('?category=event')), [m2, m4, m3]);
  assert.deepEqual(idsOf(await listMemories('?category=all')), [m2, m4, m3, m7, m1, m5]);
  assert.deepEqual(idsOf(await listMemories('?active=1')), [m2, m4, m3, m7, m1]);
  assert.deepEqual(idsOf(await listMemories('?active=0')), [m5]);
  assert.deepEqual(idsOf(await listMemories('?sort=time')), [m5, m4, m7, m3, m2, m1]);

  // 组合：sources + q + from + sort=time
  assert.deepEqual(
    idsOf(await listMemories(`?sources=model&q=${encodeURIComponent('海边')}&from=2000&sort=time`)),
    [m7, m2],
  );
  // 组合：from/to + category + active + sort（默认重要度）
  assert.deepEqual(idsOf(await listMemories('?from=1000&to=5000&category=event&active=1')), [m2, m4, m3]);
});

/* ============================== 2. export / import 往返 ============================== */

test('GET /memories/export → POST /memories/import 往返：字段/来源/createdAt 保留、去重、坏条跳过', async () => {
  // 1) 种子：四种来源 + 停用 + 软删；另有一条走 POST 新增（createdAt=now，排在最后）
  const e1 = seedMemory({ content: '喜欢喝热可可', category: 'fact', source: 'manual', importance: 2, createdAt: 1000 });
  const e2 = seedMemory({
    content: '海边约定',
    category: 'relation',
    source: 'model',
    relatedEntity: '海边',
    importance: 3,
    createdAt: 2000,
  });
  const e3 = seedMemory({
    content: '【对戏】《雨停之前》｜参演：小蓝莓 × 我',
    category: 'event',
    source: 'ticket',
    importance: 3,
    createdAt: 3000,
  });
  const e4 = seedMemory({
    content: '【小剧场】《雨夜小剧场》：番外正文第一版。',
    category: 'event',
    source: 'theater',
    importance: 4,
    createdAt: 4000,
  });
  const e5 = seedMemory({
    content: '停用但未删的记忆',
    category: 'anchor',
    source: 'manual',
    importance: 1,
    active: false,
    createdAt: 5000,
  });
  seedMemory({ content: '已软删记忆', category: 'fact', source: 'manual', importance: 9, createdAt: 6000, deletedAt: 6500 });
  const postRes = await inject('POST', '/memories', {
    category: 'anchor',
    content: '走接口新增的锚点',
    source: 'manual',
    importance: 4,
    relatedEntity: '锚',
  });
  assert.equal(postRes.statusCode, 201, postRes.body);
  const e7 = postRes.json().id as string;

  // 2) export：未删 6 条、createdAt 升序、无 id、字段恰为七项
  const expRes = await inject('GET', '/memories/export');
  assert.equal(expRes.statusCode, 200, expRes.body);
  const exported = expRes.json();
  assert.equal(exported.version, 1);
  assert.equal(typeof exported.exportedAt, 'number');
  assert.ok(exported.exportedAt > 0);
  const expItems: any[] = exported.memories;
  assert.equal(expItems.length, 6);
  assert.deepEqual(
    expItems.map((m) => m.content),
    ['喜欢喝热可可', '海边约定', '【对戏】《雨停之前》｜参演：小蓝莓 × 我', '【小剧场】《雨夜小剧场》：番外正文第一版。', '停用但未删的记忆', '走接口新增的锚点'],
  );
  for (const item of expItems) {
    assert.deepEqual(Object.keys(item).sort(), [
      'active',
      'category',
      'content',
      'createdAt',
      'importance',
      'relatedEntity',
      'source',
    ]);
    assert.ok(!('id' in item), 'export 不应带 id');
  }
  // 升序
  for (let i = 1; i < expItems.length; i++) assert.ok(expItems[i].createdAt >= expItems[i - 1].createdAt);
  // 原样确认几条关键字段
  assert.equal(expItems[0].source, 'manual');
  assert.equal(expItems[0].importance, 2);
  assert.equal(expItems[1].relatedEntity, '海边');
  assert.equal(expItems[2].source, 'ticket');
  assert.equal(expItems[3].source, 'theater');
  assert.equal(expItems[3].importance, 4);
  assert.equal(expItems[4].active, false);
  assert.equal(expItems[5].relatedEntity, '锚');

  // 3) 清空后导入：全部恢复；与 export 顺序/内容一致（sort=time 为倒序，反转后比较）
  db.delete(memories).run();
  const imp1 = await inject('POST', '/memories/import', { memories: expItems });
  assert.equal(imp1.statusCode, 200, imp1.body);
  assert.deepEqual(imp1.json(), { imported: 6, skipped: 0 });
  const afterRoundtrip = await listMemories('?sort=time');
  assert.equal(afterRoundtrip.length, 6);
  const mapped = afterRoundtrip.map((m) => ({
    category: m.category,
    content: m.content,
    source: m.source,
    importance: m.importance,
    relatedEntity: m.relatedEntity,
    active: m.active,
    createdAt: m.createdAt,
  }));
  assert.deepEqual(mapped, [...expItems].reverse(), '往返后内容/来源/createdAt 等应与导出完全一致');
  // canon 来源保留：sources=ticket,theater 能筛出两条
  const canon = await listMemories('?sources=ticket,theater');
  assert.deepEqual(
    canon.map((m) => [m.id, m.source]),
    [
      [afterRoundtrip[2].id, 'theater'],
      [afterRoundtrip[3].id, 'ticket'],
    ],
  );
  // 新增的 id 不是原来的 id（无 id 迁移）
  assert.ok(idsOf(afterRoundtrip).every((id) => id !== e1 && id !== e2 && id !== e3 && id !== e4 && id !== e5 && id !== e7));

  // 4) 重复导入：全部按 content 去重跳过
  const imp2 = await inject('POST', '/memories/import', { memories: expItems });
  assert.equal(imp2.statusCode, 200, imp2.body);
  assert.deepEqual(imp2.json(), { imported: 0, skipped: 6 });
  assert.equal((await listMemories()).length, 6);

  // 5) 混合导入：重复 + 新增 + 批内重复 + 坏条 + 与「已软删记忆」同名可重新导入 + source 白名单回落
  seedMemory({ content: '已软删但可重新导入', category: 'fact', source: 'manual', createdAt: 900, deletedAt: 950 });
  const beforeMixed = now();
  const mixed = [
    ...expItems, // 6 条重复 → skipped
    { category: 'fact', content: '  新增事实  ', source: 'model', importance: 3, relatedEntity: null, active: true, createdAt: 7000 },
    {
      category: 'weird',
      content: '坏来源条目',
      source: 'evil',
      importance: '4.9',
      relatedEntity: 123,
      active: 'yes',
      createdAt: 'bad',
    },
    { content: '新增事实', source: 'manual', importance: 1 }, // 批内重复 → skipped
    { content: '已软删但可重新导入', source: 'ticket', importance: 3, createdAt: 8000 }, // 未删集合里没有 → imported
    null,
    'bad',
    42,
    [],
    {},
    { content: '' },
    { content: '   ' },
    { content: 123 },
    { content: null },
  ];
  const imp3 = await inject('POST', '/memories/import', { memories: mixed });
  assert.equal(imp3.statusCode, 200, imp3.body);
  assert.deepEqual(imp3.json(), { imported: 3, skipped: 16 });

  const live = memRows().filter((m) => m.deletedAt == null);
  assert.equal(live.length, 9, '6 条原有 + 3 条新导入');
  const byContent = (c: string) => live.filter((m) => m.content === c);
  // 新增事实：content 去空白、source 保留 model、createdAt 用传入值
  const added = byContent('新增事实');
  assert.equal(added.length, 1);
  assert.equal(added[0].category, 'fact');
  assert.equal(added[0].source, 'model');
  assert.equal(added[0].importance, 3);
  assert.equal(added[0].active, true);
  assert.equal(added[0].relatedEntity, null);
  assert.equal(added[0].createdAt, 7000);
  assert.equal(added[0].updatedAt, 7000);
  // 坏来源条目：source 回落 manual、category 回落 fact、importance 取整 4、active 缺省 true、relatedEntity 非字符串→null、createdAt 非法→now
  const bad = byContent('坏来源条目');
  assert.equal(bad.length, 1);
  assert.equal(bad[0].source, 'manual');
  assert.equal(bad[0].category, 'fact');
  assert.equal(bad[0].importance, 4);
  assert.equal(bad[0].active, true);
  assert.equal(bad[0].relatedEntity, null);
  assert.ok(bad[0].createdAt >= beforeMixed && bad[0].createdAt <= now(), '非法 createdAt 应回落 now()');
  assert.equal(bad[0].updatedAt, bad[0].createdAt);
  // 与软删同名：旧行仍在（软删），新导入行 active 且保留 ticket 来源与 createdAt
  const allSameName = memRows().filter((m) => m.content === '已软删但可重新导入');
  assert.equal(allSameName.length, 2);
  const revived = allSameName.find((m) => m.deletedAt == null);
  assert.ok(revived, '与软删记忆同名应可重新导入');
  assert.equal(revived!.source, 'ticket');
  assert.equal(revived!.createdAt, 8000);
  assert.equal(revived!.importance, 3);
  assert.equal(revived!.active, true);
});

/* ============================== 3. import 边界 ============================== */

test('POST /memories/import 边界：空数组 / 非数组 400 / 1000 条可导入 / 1001 条 400 且不写库', async () => {
  // 空数组：成功且什么都不做
  const empty = await inject('POST', '/memories/import', { memories: [] });
  assert.equal(empty.statusCode, 200, empty.body);
  assert.deepEqual(empty.json(), { imported: 0, skipped: 0 });
  assert.equal(memRows().length, 0);

  // 非数组：400 且 message 固定
  for (const payload of [{ memories: 'x' }, { memories: {} }, { memories: null }, { memories: 1 }, {}]) {
    const res = await inject('POST', '/memories/import', payload);
    assert.equal(res.statusCode, 400, `${JSON.stringify(payload)} → ${res.body}`);
    assert.deepEqual(res.json(), { message: 'memories 必须是数组' });
  }
  assert.equal(memRows().length, 0, '400 不应写库');

  // 恰好 1000 条：可导入
  const maxPayload = Array.from({ length: 1000 }, (_, i) => ({
    category: i % 2 === 0 ? 'fact' : 'event',
    content: `批量记忆-${i}`,
    source: i % 3 === 0 ? 'ticket' : 'manual',
    importance: i % 5,
    createdAt: 100000 + i,
  }));
  const okRes = await inject('POST', '/memories/import', { memories: maxPayload });
  assert.equal(okRes.statusCode, 200, okRes.body);
  assert.deepEqual(okRes.json(), { imported: 1000, skipped: 0 });
  assert.equal(memRows().length, 1000);
  const listed = await listMemories('?sort=time');
  assert.equal(listed.length, 1000);
  assert.equal(listed[0].content, '批量记忆-999', 'sort=time 应把 createdAt 最大的排最前');

  // 1001 条：400 且完全不写库
  const overPayload = Array.from({ length: 1001 }, (_, i) => ({ content: `超限记忆-${i}`, source: 'manual' }));
  const overRes = await inject('POST', '/memories/import', { memories: overPayload });
  assert.equal(overRes.statusCode, 400, overRes.body);
  assert.match(String(overRes.json().message), /1000/, '超限 400 的 message 应提到 1000');
  assert.equal(memRows().length, 1000, '超限 400 不应写库');
  assert.equal((await listMemories()).length, 1000);
});

/* ============================== 4. autoMemory 开关 ============================== */

test('autoMemory：默认 true；false 时 extract 不调模型/不写库/不落 tokenUsage；手动与导入不受影响；恢复后正常提取并落 tokenUsage', async () => {
  // 缺省：GET /settings.autoMemory === true
  const s0 = await inject('GET', '/settings');
  assert.equal(s0.statusCode, 200, s0.body);
  assert.equal(s0.json().autoMemory, true);

  // 关闭开关
  const putOff = await inject('PUT', '/settings', { autoMemory: false });
  assert.equal(putOff.statusCode, 200, putOff.body);
  assert.deepEqual(putOff.json(), { ok: true });
  assert.equal((await inject('GET', '/settings')).json().autoMemory, false);

  // 关闭状态下 extract：直接 disabled，不调模型、不写记忆、不落 tokenUsage
  extractContent = JSON.stringify([
    { category: 'fact', content: '用户喜欢热可可' },
    { category: 'event', content: '昨天一起看了电影' },
  ]);
  const callCountBefore = mockRequests.length;
  const disabledRes = await inject('POST', '/memories/extract', {
    text: '今天我们一起去看了电影，我还给你带了热可可。',
  });
  assert.equal(disabledRes.statusCode, 200, disabledRes.body);
  assert.deepEqual(disabledRes.json(), { created: [], disabled: true });
  assert.equal(mockRequests.length, callCountBefore, '关闭时不应调用模型');
  assert.equal(memRows().length, 0, '关闭时不应写记忆');
  assert.equal(usageRows().length, 0, '关闭时不应落 tokenUsage');

  // 关闭状态下手动新增 / 导入不受影响
  const manual = await inject('POST', '/memories', {
    category: 'fact',
    content: '禁用期间手动新增',
    source: 'manual',
    importance: 2,
  });
  assert.equal(manual.statusCode, 201, manual.body);
  const imp = await inject('POST', '/memories/import', {
    memories: [{ content: '禁用期间导入', category: 'relation', source: 'model', importance: 3, createdAt: 5000 }],
  });
  assert.equal(imp.statusCode, 200, imp.body);
  assert.deepEqual(imp.json(), { imported: 1, skipped: 0 });
  assert.equal(memRows().length, 2);

  // 恢复开关
  const putOn = await inject('PUT', '/settings', { autoMemory: true });
  assert.equal(putOn.statusCode, 200, putOn.body);
  assert.equal((await inject('GET', '/settings')).json().autoMemory, true);

  // extract 正常：调模型 1 次、写 2 条 source=model、落 tokenUsage
  mockRequests = [];
  const okRes = await inject('POST', '/memories/extract', {
    text: '今天我们一起去看了电影，我还给你带了热可可。',
  });
  assert.equal(okRes.statusCode, 200, okRes.body);
  const okBody = okRes.json();
  assert.equal(okBody.created.length, 2);
  assert.ok(!('disabled' in okBody), '开启时返回体不带 disabled');
  assert.equal(mockRequests.length, 1, '开启时应调用模型一次');
  assert.equal(mockRequests[0].model, 'mock-model');
  assert.equal(mockRequests[0].messages[0].role, 'system');
  assert.ok(String(mockRequests[0].messages[0].content).includes('记忆提取器'));
  assert.deepEqual(
    okBody.created.map((c: any) => [c.category, c.content]),
    [
      ['fact', '用户喜欢热可可'],
      ['event', '昨天一起看了电影'],
    ],
  );
  for (const c of okBody.created as any[]) {
    assert.equal(typeof c.id, 'string');
    assert.ok(c.id.length > 0);
  }
  assert.equal(memRows().length, 4);
  for (const content of ['用户喜欢热可可', '昨天一起看了电影']) {
    const row = memRows().find((m) => m.content === content);
    assert.ok(row, `应落库：${content}`);
    assert.equal(row!.source, 'model');
    assert.equal(row!.importance, 1);
    assert.equal(row!.active, true);
    assert.equal(row!.relatedEntity, null);
    assert.equal(row!.deletedAt, null);
  }
  const usage = usageRows();
  assert.equal(usage.length, 1);
  assert.equal(usage[0].featureType, 'memory');
  assert.equal(usage[0].model, 'mock-model');
  assert.equal(usage[0].tokenInput, 12);
  assert.equal(usage[0].tokenOutput, 8);
  assert.equal(usage[0].tokenTotal, 20);
  assert.equal(usage[0].status, 'success');

  // 行为不变：同内容再提炼一次 → 去重后 created 为空，但仍调模型并再落一条 tokenUsage
  mockRequests = [];
  const again = await inject('POST', '/memories/extract', {
    text: '今天我们一起去看了电影，我还给你带了热可可。',
  });
  assert.equal(again.statusCode, 200, again.body);
  assert.deepEqual(again.json(), { created: [] });
  assert.equal(mockRequests.length, 1);
  assert.equal(memRows().length, 4, '重复内容不应重复落记忆');
  assert.equal(usageRows().length, 2);
});

/* ============================== 5. 开船 / 小剧场 memoryId 回写 ============================== */

test('开船/生成小剧场：ticket.memoryId 非空、详情保留、memories 有对应 source=ticket/theater 行；autoMemory=false 不影响', async () => {
  // 关闭自动提炼，验证开船/小剧场写记忆不受该开关影响
  const putOff = await inject('PUT', '/settings', { autoMemory: false });
  assert.equal(putOff.statusCode, 200, putOff.body);

  /* ---------- 对戏票：open ---------- */
  mockRequests = [];
  const rpId = await createTicket({
    title: '雨停之前',
    mode: 'roleplay',
    hook: '雨好像没有要停',
    world: '旧书店，雨夜',
    recap: '初次见面，约定一起等雨停',
  });
  const rpOpen = await inject('POST', `/tickets/${rpId}/open`, {});
  assert.equal(rpOpen.statusCode, 200, rpOpen.body);
  const rpBody = rpOpen.json();
  assert.deepEqual(rpBody.filled, { world: false, recap: false });
  assert.equal(rpBody.firstOpen, true);
  const rpMid = rpBody.ticket.memoryId;
  assert.equal(typeof rpMid, 'string');
  assert.ok(rpMid.length > 0, '对戏开船后 ticket.memoryId 应非空');
  assert.equal(mockRequests.length, 0, 'world/recap 已填时开船不应调模型');

  const rpMem = memRows().find((m) => m.id === rpMid);
  assert.ok(rpMem, 'memories 应有 memoryId 对应的行');
  assert.equal(rpMem!.source, 'ticket');
  assert.equal(rpMem!.category, 'event');
  assert.equal(rpMem!.importance, 3);
  assert.equal(rpMem!.active, true);
  assert.equal(rpMem!.deletedAt, null);
  assert.equal(
    rpMem!.content,
    '【对戏】《雨停之前》｜参演：小蓝莓 × 我｜一句话：雨好像没有要停｜世界观/背景：旧书店，雨夜｜前情提要：初次见面，约定一起等雨停',
  );

  // 详情 DTO 保留 memoryId；记忆列表能按 source=ticket 命中
  assert.equal((await getTicket(rpId)).memoryId, rpMid);
  assert.deepEqual(idsOf(await listMemories('?source=ticket')), [rpMid]);
  assert.deepEqual(idsOf(await listMemories('?sources=ticket,theater')), [rpMid]);

  // 再次开船：幂等，不重复建记忆、不调模型，memoryId 不变
  const rpOpen2 = await inject('POST', `/tickets/${rpId}/open`, {});
  assert.equal(rpOpen2.statusCode, 200, rpOpen2.body);
  assert.equal(rpOpen2.json().ticket.memoryId, rpMid);
  assert.equal(rpOpen2.json().firstOpen, false);
  assert.equal(mockRequests.length, 0);
  assert.equal(memRows().length, 1);

  /* ---------- 小剧场票：open（生成正文 + 写 theater 记忆） ---------- */
  storyContent = '番外正文第一版。';
  const sideId = await createTicket({
    title: '雨夜小剧场',
    mode: 'side',
    hook: '雨夜重逢',
    content: '写一段雨夜重逢，1500字',
  });
  const sideOpen = await inject('POST', `/tickets/${sideId}/open`, {});
  assert.equal(sideOpen.statusCode, 200, sideOpen.body);
  const sideBody = sideOpen.json();
  assert.deepEqual(sideBody.filled, { world: false, recap: false });
  assert.equal(sideBody.firstOpen, true);
  assert.equal(sideBody.ticket.story, '番外正文第一版。');
  const sideMid = sideBody.ticket.memoryId;
  assert.equal(typeof sideMid, 'string');
  assert.ok(sideMid.length > 0, '小剧场开船后 ticket.memoryId 应非空');
  assert.equal(mockRequests.length, 1, '小剧场开船应调模型生成正文');
  assert.ok(
    JSON.stringify(mockRequests[0].messages).includes('【小剧场：最高优先级】'),
    '生成正文应走小剧场提示词',
  );

  const sideMem = memRows().find((m) => m.id === sideMid);
  assert.ok(sideMem, 'memories 应有 memoryId 对应的行');
  assert.equal(sideMem!.source, 'theater');
  assert.equal(sideMem!.category, 'event');
  assert.equal(sideMem!.importance, 4);
  assert.equal(sideMem!.active, true);
  assert.equal(sideMem!.deletedAt, null);
  assert.equal(sideMem!.content, '【小剧场】《雨夜小剧场》：番外正文第一版。');

  // 详情 DTO 保留 memoryId；列表命中
  assert.equal((await getTicket(sideId)).memoryId, sideMid);
  assert.deepEqual(idsOf(await listMemories('?source=theater')), [sideMid]);
  assert.deepEqual(idsOf(await listMemories('?sources=ticket,theater')), [sideMid, rpMid]);
  assert.equal(memRows().length, 2);

  /* ---------- 小剧场票：generate（重新生成正文，原地更新同一条记忆） ---------- */
  storyContent = '番外正文第二版。';
  const callsBeforeGen = mockRequests.length;
  const genRes = await inject('POST', `/tickets/${sideId}/generate`, {});
  assert.equal(genRes.statusCode, 200, genRes.body);
  const genBody = genRes.json();
  assert.equal(genBody.ticket.memoryId, sideMid, '重新生成后 memoryId 应保持不变');
  assert.equal(genBody.ticket.story, '番外正文第二版。');
  assert.equal(mockRequests.length, callsBeforeGen + 1, '重新生成应调模型一次');
  assert.equal(memRows().length, 2, '重新生成不应新建记忆');
  assert.equal(
    memRows().find((m) => m.id === sideMid)!.content,
    '【小剧场】《雨夜小剧场》：番外正文第二版。',
  );
  assert.equal((await getTicket(sideId)).memoryId, sideMid);
  const theaterList = await listMemories('?source=theater');
  assert.equal(theaterList.length, 1);
  assert.equal(theaterList[0].content, '【小剧场】《雨夜小剧场》：番外正文第二版。');

  // 开关仍为 false：自动提炼仍被禁用（不调模型），但上面的开船/小剧场记忆照常写入
  assert.equal((await inject('GET', '/settings')).json().autoMemory, false);
  const callsBeforeExtract = mockRequests.length;
  const extractRes = await inject('POST', '/memories/extract', { text: '雨夜重逢，我们约定下次再见。' });
  assert.equal(extractRes.statusCode, 200, extractRes.body);
  assert.deepEqual(extractRes.json(), { created: [], disabled: true });
  assert.equal(mockRequests.length, callsBeforeExtract);
  assert.equal(memRows().length, 2);
  assert.equal(usageRows().length, 0);
});
