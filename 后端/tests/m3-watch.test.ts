// M3-BE（2026-12-17）观影可用化后端回归：
//   - 找片目录：全量 ≥8 条、字段合法（免费直链 + 许可署名）、q 搜索 / category 分类 / 组合 / 404
//   - 片单 url：GET 带 url、PUT 往返、空串/null/缺省、非法 400 且整个 PUT 不落库、旧形状兼容、软删照旧
//   - 陪看：messages、opening（幂等 / 并发去重 / 已有对话复用 / 失败 503 不落库）、
//     chat（先落 user、失败 503 保留 user、同句重试复用 user、20 条上下文、进度进 prompt）、
//     review（上下文 + 观后感、无观后感复用、失败 503 不落 assistant）
//   - 迁移：旧 watch_items（无 url 列）initDatabase 自动补列、旧行可查且 url=null；initDatabase 两次幂等
// 独立临时库（tests/_setup.ts 把 DATABASE_PATH 指到系统临时目录，不碰真 data/ 与 后端/data/blueberry.db）；
// 模型走本地 mock HTTP，不连真模型；所有条目均为静态目录数据，不联网。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase } from '../src/db/client.js';
import { stations, watchCompanionMessages, watchItems } from '../src/db/schema.js';
import { watchlistRoutes } from '../src/routes/watchlist.js';
import { watchCatalogRoutes } from '../src/routes/watchCatalog.js';
import { watchCompanionRoutes } from '../src/routes/watchCompanion.js';
import { setSetting } from '../src/routes/settings.js';

/* ------------------------------ mock 模型服务 ------------------------------ */

let failCount = 0; // >0 时先回 500（并减一）；适配器最多 3 次尝试，所以失败场景用 999
let mockDelayMs = 0; // 延迟响应，用来制造并发重叠
let mockContent = '';
let mockRequests: { url: string; body: any }[] = [];
let mockBase = '';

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
    const respond = () => {
      if (failCount > 0) {
        failCount -= 1;
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mock model down' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'mock-completion',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: mockContent }, finish_reason: 'stop' }],
        }),
      );
    };
    if (mockDelayMs > 0) setTimeout(respond, mockDelayMs);
    else respond();
  });
});

/* ------------------------------ 脚手架 ------------------------------ */

const SESSION = 'watch-sintel-trailer-720p-2026-12-17';
const TITLE = '辛特尔 · 预告片（720p）';
const CATALOG_ID = 'sintel-trailer-720p';

let app: FastifyInstance;

function inject(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

function putWatchlist(items: unknown) {
  return inject('PUT', '/api/watchlist', { items });
}

function opening(sessionKey: string, extra: Record<string, unknown> = {}) {
  return inject('POST', '/api/watch/companion/opening', {
    sessionKey,
    title: TITLE,
    itemId: CATALOG_ID,
    timeSec: 0,
    ...extra,
  });
}

function chat(sessionKey: string, text: string, extra: Record<string, unknown> = {}) {
  return inject('POST', '/api/watch/companion/chat', {
    sessionKey,
    title: TITLE,
    itemId: CATALOG_ID,
    text,
    ...extra,
  });
}

function review(sessionKey: string, extra: Record<string, unknown> = {}) {
  return inject('POST', '/api/watch/companion/review', {
    sessionKey,
    title: TITLE,
    itemId: CATALOG_ID,
    ...extra,
  });
}

async function messages(sessionKey: string, query = ''): Promise<any[]> {
  const r = await inject('GET', `/api/watch/companion/messages?sessionKey=${encodeURIComponent(sessionKey)}${query}`);
  assert.equal(r.statusCode, 200);
  return r.json().messages;
}

/** 直接拿底层 SQLite 连接（迁移 / 表结构断言用） */
function rawDb(): { prepare(sql: string): { all(): any[]; run(): unknown }; exec(sql: string): void } {
  return db.$client as unknown as { prepare(sql: string): { all(): any[]; run(): unknown }; exec(sql: string): void };
}

function reset(): void {
  db.delete(watchCompanionMessages).run();
  db.delete(watchItems).run();
  db.delete(stations).run();
  failCount = 0;
  mockDelayMs = 0;
  mockContent = '';
  mockRequests = [];
}

before(async () => {
  initDatabase();
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockServer.address() as AddressInfo).port;
  mockBase = `http://127.0.0.1:${port}/v1`;
  db.delete(stations).run();
  setSetting('api.baseUrl', mockBase);
  setSetting('api.apiKey', 'test-key');
  setSetting('model.default', 'mock-model');
  setSetting('model.viaPhone', false);
  app = Fastify();
  await app.register(watchlistRoutes, { prefix: '/api' });
  await app.register(watchCatalogRoutes, { prefix: '/api' });
  await app.register(watchCompanionRoutes, { prefix: '/api' });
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

/* ============================== 找片目录 ============================== */

test('GET /api/watch/catalog：全量 ≥8 条，字段合法、免费直链、许可署名齐全', async () => {
  const r = await inject('GET', '/api/watch/catalog');
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.ok(Array.isArray(body.items));
  assert.equal(body.total, body.items.length);
  assert.ok(body.items.length >= 8, `目录至少 8 条，实际 ${body.items.length}`);

  const ids = new Set<string>();
  for (const it of body.items) {
    assert.equal(typeof it.id, 'string');
    assert.ok(it.id.length > 0);
    assert.ok(!ids.has(it.id), `id 不能重复：${it.id}`);
    ids.add(it.id);
    assert.equal(typeof it.title, 'string');
    assert.ok(it.title.trim().length > 0);
    assert.equal(typeof it.description, 'string');
    assert.ok(it.description.trim().length >= 10, `${it.id} 简介太短`);
    assert.equal(typeof it.category, 'string');
    assert.ok(it.category.trim().length > 0);
    assert.ok(Array.isArray(it.tags) && it.tags.length > 0, `${it.id} 缺 tags`);
    assert.ok(it.tags.every((t: unknown) => typeof t === 'string' && t.trim().length > 0));
    assert.equal(typeof it.license, 'string');
    assert.ok(it.license.trim().length > 0, `${it.id} 缺 license`);
    assert.equal(typeof it.credit, 'string');
    assert.ok(it.credit.trim().length > 0, `${it.id} 缺 credit`);
    // 免费直链：http(s) 且是合法 URL；mp4 直链（页面已约定不代理/不下载）
    assert.equal(typeof it.url, 'string');
    assert.match(it.url, /^https?:\/\//, `${it.id} 不是 http(s) 直链`);
    const u = new URL(it.url);
    assert.ok(u.hostname.length > 0);
    assert.match(u.pathname, /\.mp4$/i, `${it.id} 应为 mp4 直链`);
    if (it.durationSec != null) {
      assert.equal(typeof it.durationSec, 'number');
      assert.ok(it.durationSec > 0 && it.durationSec < 3600, `${it.id} durationSec 异常`);
    }
  }
  // 目录覆盖多分类（前端 chips 依赖）
  const cats = new Set(body.items.map((i: any) => i.category));
  assert.ok(cats.size >= 3, `分类太少：${[...cats].join('/')}`);
});

test('GET /api/watch/catalog?q=：标题/英文名/标签/简介小写匹配，多词 AND，大小写不敏感', async () => {
  // 英文原名 + 标签：sintel 三版
  let items = (await inject('GET', '/api/watch/catalog?q=sintel')).json().items;
  assert.deepEqual(
    items.map((i: any) => i.id),
    ['sintel-trailer-720p', 'sintel-trailer-1080p', 'sintel-trailer-480p'],
  );
  // 大小写不敏感
  const upper = await inject('GET', '/api/watch/catalog?q=SINTEL');
  assert.equal(upper.json().total, 3);

  // 中文标签：森林
  items = (await inject('GET', `/api/watch/catalog?q=${encodeURIComponent('森林')}`)).json().items;
  assert.deepEqual(
    items.map((i: any) => i.id),
    ['autumn-forest-aerial', 'forest-waterfall'],
  );

  // 多词 AND、词序无关
  const a = (await inject('GET', '/api/watch/catalog?q=forest%20waterfall')).json();
  const b = (await inject('GET', '/api/watch/catalog?q=waterfall%20forest')).json();
  assert.deepEqual(a.items.map((i: any) => i.id), ['forest-waterfall']);
  assert.equal(a.total, 1);
  assert.deepEqual(b.items.map((i: any) => i.id), ['forest-waterfall']);

  // 标签命中（描述里没有“小狗”以外的词也可搜到）
  items = (await inject('GET', `/api/watch/catalog?q=${encodeURIComponent('小狗')}`)).json().items;
  assert.deepEqual(items.map((i: any) => i.id), ['puppy-grass']);

  // 搜不到
  const none = await inject('GET', '/api/watch/catalog?q=zzz-no-such-film');
  assert.equal(none.statusCode, 200);
  assert.deepEqual(none.json(), { items: [], total: 0 });

  // 空 q = 全量
  const all = (await inject('GET', '/api/watch/catalog?q=')).json();
  assert.ok(all.total >= 8 && all.total === all.items.length);
});

test('GET /api/watch/catalog?category=：中文短标签精确匹配，可与 q 组合', async () => {
  const expectCounts: Record<string, number> = { 动画: 4, 自然: 3, 城市: 2, 治愈: 3, 剧情: 2 };
  let total = 0;
  for (const [cat, count] of Object.entries(expectCounts)) {
    const r = await inject('GET', `/api/watch/catalog?category=${encodeURIComponent(cat)}`);
    assert.equal(r.statusCode, 200);
    const body = r.json();
    assert.equal(body.total, count, `${cat} 应有 ${count} 条`);
    assert.ok(body.items.every((i: any) => i.category === cat), `${cat} 混入了其他分类`);
    total += count;
  }
  // 全量 = 各分类之和
  const all = (await inject('GET', '/api/watch/catalog')).json();
  assert.equal(all.total, total);

  // 未知分类 → 空
  const unknown = (await inject('GET', `/api/watch/catalog?category=${encodeURIComponent('科幻')}`)).json();
  assert.deepEqual(unknown, { items: [], total: 0 });

  // 组合：q 与 category 同时生效（AND）
  const combo = (await inject('GET', `/api/watch/catalog?q=sintel&category=${encodeURIComponent('动画')}`)).json();
  assert.equal(combo.total, 3);
  const miss = (await inject('GET', `/api/watch/catalog?q=${encodeURIComponent('小狗')}&category=${encodeURIComponent('动画')}`)).json();
  assert.deepEqual(miss, { items: [], total: 0 });
  const dog = (await inject('GET', `/api/watch/catalog?q=${encodeURIComponent('狗')}&category=${encodeURIComponent('治愈')}`)).json();
  assert.deepEqual(dog.items.map((i: any) => i.id), ['puppy-grass']);
});

test('GET /api/watch/catalog/:id：直接返回条目本身；未知 id → 404「找不到这部片」', async () => {
  const r = await inject('GET', `/api/watch/catalog/${CATALOG_ID}`);
  assert.equal(r.statusCode, 200);
  const item = r.json();
  // 对齐前端 fetchWatchCatalogItem：响应就是条目本身，不是 { item }
  assert.equal(item.id, CATALOG_ID);
  assert.equal(item.title, TITLE);
  assert.equal(item.category, '动画');
  assert.match(item.url, /^https:\/\/download\.blender\.org\/durian\/trailer\/sintel_trailer-720p\.mp4$/);
  assert.equal('item' in item, false);
  assert.equal('items' in item, false);

  for (const bad of ['no-such-film', 'sintel-trailer-4k', '..%2F..%2Fetc']) {
    const nf = await inject('GET', `/api/watch/catalog/${bad}`);
    assert.equal(nf.statusCode, 404, `${bad} 应 404`);
    assert.deepEqual(nf.json(), { message: '找不到这部片' });
  }
});

/* ============================== 片单 url ============================== */

test('watchlist：PUT 带 url 往返；缺省 url 存 null；旧形状照常工作', async () => {
  const put = await putWatchlist([
    {
      id: 'w1',
      title: '辛特尔 · 预告片（720p）',
      category: 'anime',
      status: 'planned',
      source: 'manual',
      url: 'https://download.blender.org/durian/trailer/sintel_trailer-720p.mp4',
      createdAt: 100,
      updatedAt: 100,
    },
    { id: 'w2', title: '旧片', category: 'movie', status: 'watched', createdAt: 200, updatedAt: 200 },
  ]);
  assert.equal(put.statusCode, 200);
  assert.deepEqual(put.json(), { ok: true });

  const list = (await inject('GET', '/api/watchlist')).json();
  const w1 = list.items.find((i: any) => i.id === 'w1');
  const w2 = list.items.find((i: any) => i.id === 'w2');
  assert.equal(w1.url, 'https://download.blender.org/durian/trailer/sintel_trailer-720p.mp4');
  assert.equal(w1.category, 'anime');
  assert.equal(w1.createdAt, 100);
  assert.equal(w2.url, null, '旧形状不带 url → null');
  assert.equal(w2.source, 'manual', 'source 缺省仍为 manual');
  // 按 createdAt 倒序（原行为不变）
  assert.deepEqual(list.items.map((i: any) => i.id), ['w2', 'w1']);
});

test('watchlist：url 空串 / null 清成 null；旧形状（不带 url 键）更新不覆盖已有 url', async () => {
  const base = {
    id: 'w1',
    title: 'A',
    category: 'movie',
    status: 'planned',
    source: 'manual',
    createdAt: 1,
    updatedAt: 1,
  };
  // 带 url
  await putWatchlist([{ ...base, url: 'https://example.com/a.mp4' }]);
  assert.equal((await inject('GET', '/api/watchlist')).json().items[0].url, 'https://example.com/a.mp4');

  // 空串 → null
  await putWatchlist([{ ...base, url: '' }]);
  assert.equal((await inject('GET', '/api/watchlist')).json().items[0].url, null);

  // 恢复后 null → null
  await putWatchlist([{ ...base, url: 'https://example.com/b.mp4' }]);
  await putWatchlist([{ ...base, url: null }]);
  assert.equal((await inject('GET', '/api/watchlist')).json().items[0].url, null);

  // 恢复后旧形状（不带 url 键）只改标题 → 保留库里原 url
  await putWatchlist([{ ...base, url: 'https://example.com/c.mp4' }]);
  const oldShape = await putWatchlist([{ ...base, title: 'A2', updatedAt: 2 }]);
  assert.equal(oldShape.statusCode, 200);
  let item = (await inject('GET', '/api/watchlist')).json().items[0];
  assert.equal(item.title, 'A2');
  assert.equal(item.url, 'https://example.com/c.mp4', '旧形状更新不应清掉已有 url');

  // 新形状更新为新 url
  await putWatchlist([{ ...base, title: 'A2', url: 'https://example.com/d.mp4', updatedAt: 3 }]);
  item = (await inject('GET', '/api/watchlist')).json().items[0];
  assert.equal(item.url, 'https://example.com/d.mp4');

  // 软删墓碑照旧：全量替换为空 → 列表为空
  await putWatchlist([]);
  assert.deepEqual((await inject('GET', '/api/watchlist')).json().items, []);
});

test('watchlist：非法 url → 400「url 只能是 http(s) 地址」，且整个 PUT 不落任何改动', async () => {
  await putWatchlist([
    {
      id: 'w1',
      title: '原片',
      category: 'movie',
      status: 'planned',
      source: 'manual',
      url: 'https://example.com/ok.mp4',
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  const bads: unknown[] = [
    'javascript:alert(1)',
    'ftp://example.com/a.mp4',
    'file:///C:/a.mp4',
    'not a url',
    'example.com/a.mp4',
    'https://',
    '//example.com/a.mp4',
    123,
    { u: 'https://example.com/a.mp4' },
    true,
  ];
  for (const bad of bads) {
    const r = await putWatchlist([
      // 改了已有行的标题与 url（如果 400 生效，这些都不该落库）
      {
        id: 'w1',
        title: '被改了',
        category: 'movie',
        status: 'planned',
        source: 'manual',
        url: 'https://example.com/changed.mp4',
        createdAt: 1,
        updatedAt: 9,
      },
      // 新片
      {
        id: 'w2',
        title: '新片',
        category: 'anime',
        status: 'planned',
        source: 'manual',
        url: 'https://example.com/new.mp4',
        createdAt: 2,
        updatedAt: 2,
      },
      // 坏 url 的那条
      {
        id: 'w3',
        title: '坏片',
        category: 'movie',
        status: 'planned',
        source: 'manual',
        url: bad,
        createdAt: 3,
        updatedAt: 3,
      },
    ]);
    assert.equal(r.statusCode, 400, `url=${JSON.stringify(bad)} 应 400`);
    assert.deepEqual(r.json(), { message: 'url 只能是 http(s) 地址' });
  }
  // 全部 400 之后，库里只有原来的 w1，原样未动
  const list = (await inject('GET', '/api/watchlist')).json();
  assert.deepEqual(list.items.map((i: any) => i.id), ['w1']);
  assert.equal(list.items[0].title, '原片');
  assert.equal(list.items[0].url, 'https://example.com/ok.mp4');
  assert.equal(list.items[0].updatedAt, 1);
});

/* ============================== 陪看 · 历史 ============================== */

test('companion/messages：sessionKey 必填 400；无记录返回空列表', async () => {
  for (const url of [
    '/api/watch/companion/messages',
    '/api/watch/companion/messages?sessionKey=',
    '/api/watch/companion/messages?sessionKey=%20%20',
    '/api/watch/companion/messages?sessionKey=%E3%80%80',
  ]) {
    const r = await inject('GET', url);
    assert.equal(r.statusCode, 400, `${url} 应 400`);
    assert.deepEqual(r.json(), { message: 'sessionKey 必填' });
  }
  assert.deepEqual(await messages('no-such-session'), []);
});

test('companion/messages：升序返回；limit 取最近 N 条，非法 limit 走默认', async () => {
  const session = 'sess-limit';
  mockContent = '开场白。';
  await opening(session);
  for (let i = 0; i < 2; i++) {
    mockContent = `回复${i}`;
    const r = await chat(session, `问题${i}`, { timeSec: 10 + i });
    assert.equal(r.statusCode, 200);
  }
  const all = await messages(session);
  assert.equal(all.length, 5);
  // 升序（user 在 assistant 之前）
  assert.deepEqual(
    all.map((m: any) => `${m.role}:${m.kind}`),
    ['assistant:open', 'user:chat', 'assistant:chat', 'user:chat', 'assistant:chat'],
  );
  for (let i = 1; i < all.length; i++) assert.ok(all[i].createdAt >= all[i - 1].createdAt);

  const last2 = await messages(session, '&limit=2');
  assert.deepEqual(last2.map((m: any) => m.id), all.slice(-2).map((m: any) => m.id));
  const last1 = await messages(session, '&limit=1');
  assert.deepEqual(last1.map((m: any) => m.id), [all[all.length - 1].id]);
  // 非法 / 超大 limit：abc 按默认 100 → 全量；9999 触顶 500，但只有 5 条 → 全量
  assert.equal((await messages(session, '&limit=abc')).length, 5);
  assert.equal((await messages(session, '&limit=9999')).length, 5);
});

/* ============================== 陪看 · opening ============================== */

test('opening：生成 1 条白起开场白并落库；prompt 带片名/简介/开场指令', async () => {
  mockContent = '雪落在屏幕上，像真的冷。我们慢慢看。';
  const r = await opening(SESSION);
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.reused, false);
  const reply = body.reply;
  assert.equal(typeof reply.id, 'string');
  assert.ok(reply.id.length > 0);
  assert.equal(reply.sessionKey, SESSION);
  assert.equal(reply.title, TITLE);
  assert.equal(reply.itemId, CATALOG_ID);
  assert.equal(reply.timeSec, 0);
  assert.equal(reply.role, 'assistant');
  assert.equal(reply.kind, 'open');
  assert.equal(reply.content, '雪落在屏幕上，像真的冷。我们慢慢看。');
  assert.equal(typeof reply.createdAt, 'number');

  // 模型请求：片名 + 简介（itemId 兜底 catalog 简介）+ 刚开场 + 开场指令
  assert.equal(mockRequests.length, 1);
  const req = mockRequests[0].body;
  assert.equal(req.model, 'mock-model');
  const sys = req.messages.find((m: any) => m.role === 'system');
  const user = req.messages.find((m: any) => m.role === 'user');
  assert.ok(sys, '应有 system 消息');
  assert.ok(user, '应有 user 消息');
  assert.match(sys.content, /白起/);
  assert.ok(sys.content.includes(`片名：《${TITLE}》`), 'system 应带片名');
  assert.match(sys.content, /简介：/);
  assert.match(sys.content, /少女辛特尔/, '未传 description 时按 itemId 从目录补简介');
  assert.match(sys.content, /刚开场/);
  assert.match(user.content, /说第一句/);
  assert.equal(req.temperature, 0.9);
  assert.equal(req.max_tokens, 160);

  // 落库 + GET 可见
  const list = await messages(SESSION);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], reply);
});

test('opening：同 session 幂等 —— 已有开场不再调模型、不重复落库、原样复用', async () => {
  mockContent = '第一句开场白。';
  const first = await opening(SESSION);
  assert.equal(first.statusCode, 200);
  const firstBody = first.json();

  mockContent = '第二句（不该被调用）';
  const second = await opening(SESSION, { title: '别的片名', timeSec: 300 });
  assert.equal(second.statusCode, 200);
  const body = second.json();
  assert.equal(body.reused, true);
  assert.equal(body.reply.id, firstBody.reply.id);
  assert.equal(body.reply.content, '第一句开场白。');
  assert.equal(body.reply.title, TITLE, '复用时原样返回首次那条');
  assert.equal(mockRequests.length, 1);
  assert.equal((await messages(SESSION)).length, 1);
});

test('opening：并发两次只生成一条 open（in-flight 去重）', async () => {
  mockContent = '并发时也只说一句。';
  mockDelayMs = 60;
  const [a, b] = await Promise.all([opening(SESSION), opening(SESSION)]);
  assert.equal(a.statusCode, 200);
  assert.equal(b.statusCode, 200);
  const ab = a.json();
  const bb = b.json();
  assert.equal(ab.reply.id, bb.reply.id, '两个并发请求拿到同一条开场白');
  assert.equal([ab.reused, bb.reused].filter(Boolean).length, 1, '一个 reused:false，一个 reused:true');
  assert.equal(mockRequests.length, 1, '只调用一次模型');
  const list = await messages(SESSION);
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'open');
});

test('opening：模型失败 → 503 且不落库；恢复后重试只落一条 open', async () => {
  mockContent = '恢复后的开场白。';
  failCount = 999;
  const fail = await opening(SESSION);
  assert.equal(fail.statusCode, 503);
  const fb = fail.json();
  assert.equal(fb.error, '模型不在，先没法陪你聊');
  assert.equal(typeof fb.message, 'string');
  assert.ok(fb.message.length > 0);
  assert.match(fb.message, /模型/);
  assert.equal(mockRequests.length, 3, '适配器 3 次尝试都失败');
  assert.deepEqual(await messages(SESSION), [], '失败不落库');

  failCount = 0;
  mockRequests = [];
  const ok = await opening(SESSION);
  assert.equal(ok.statusCode, 200);
  const ob = ok.json();
  assert.equal(ob.reused, false);
  assert.equal(ob.reply.content, '恢复后的开场白。');
  const list = await messages(SESSION);
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'open');
});

test('opening：没有 open 但已有白起对话 → 复用最近一条白起的话，不再补生成', async () => {
  mockContent = '我先陪你聊着。';
  const c = await chat(SESSION, '你好呀');
  assert.equal(c.statusCode, 200);
  const cj = c.json();
  assert.equal(mockRequests.length, 1);

  mockContent = '不该再生成开场白';
  const r = await opening(SESSION);
  assert.equal(r.statusCode, 200);
  const b = r.json();
  assert.equal(b.reused, true);
  assert.equal(b.reply.id, cj.reply.id);
  assert.equal(b.reply.kind, 'chat');
  assert.equal(mockRequests.length, 1, '已有对话时不再调模型');
  const list = await messages(SESSION);
  assert.equal(list.length, 2);
  assert.ok(!list.some((m: any) => m.kind === 'open'));
});

/* ============================== 陪看 · chat ============================== */

test('chat：先落 user 再落 assistant；prompt 带片名、进度 mm:ss 与开场白上下文', async () => {
  mockContent = '刚开场，雪原的风很轻。';
  await opening(SESSION);
  mockContent = '嗯，河水的声音像在替我们说话。';
  const r = await chat(SESSION, '这条河好安静', { timeSec: 95 });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.userMessage.role, 'user');
  assert.equal(body.userMessage.kind, 'chat');
  assert.equal(body.userMessage.content, '这条河好安静');
  assert.equal(body.userMessage.timeSec, 95);
  assert.equal(body.userMessage.title, TITLE);
  assert.equal(body.userMessage.itemId, CATALOG_ID);
  assert.equal(body.userMessage.sessionKey, SESSION);
  assert.equal(body.reply.role, 'assistant');
  assert.equal(body.reply.kind, 'chat');
  assert.equal(body.reply.content, '嗯，河水的声音像在替我们说话。');
  assert.equal(body.reply.timeSec, 95);
  assert.ok(body.reply.createdAt > body.userMessage.createdAt, '回复时间应晚于用户消息');

  // 模型请求：system 带片名 + 01:35 进度 + 目录简介；上下文含开场白；最后是本次 user
  assert.equal(mockRequests.length, 2);
  const req = mockRequests[1].body;
  const msgs = req.messages;
  assert.equal(msgs[0].role, 'system');
  assert.ok(msgs[0].content.includes(`片名：《${TITLE}》`));
  assert.match(msgs[0].content, /当前进度：01:35/);
  assert.match(msgs[0].content, /少女辛特尔/);
  assert.equal(msgs.length, 3, 'system + 开场白 assistant + 本次 user');
  assert.equal(msgs[1].role, 'assistant');
  assert.equal(msgs[1].content, '刚开场，雪原的风很轻。');
  assert.equal(msgs[2].role, 'user');
  assert.equal(msgs[2].content, '这条河好安静');
  assert.equal(req.temperature, 0.85);
  assert.equal(req.max_tokens, 250);

  // 落库与顺序
  const list = await messages(SESSION);
  assert.deepEqual(
    list.map((m: any) => `${m.role}:${m.kind}`),
    ['assistant:open', 'user:chat', 'assistant:chat'],
  );
  assert.equal(list[1].id, body.userMessage.id);
  assert.equal(list[2].id, body.reply.id);
  assert.ok(list[0].createdAt < list[1].createdAt && list[1].createdAt < list[2].createdAt);
});

test('chat：多轮上下文带上之前的 user/assistant，最多 20 条（含本次 user）', async () => {
  const base = 1_700_000_000_000;
  const rows = [];
  for (let i = 0; i < 24; i++) {
    rows.push({
      id: `hist-${i}`,
      sessionKey: 'sess-hist',
      title: TITLE,
      itemId: null,
      timeSec: i,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `历史-${i}`,
      kind: 'chat',
      createdAt: base + i,
      deletedAt: null,
    });
  }
  db.insert(watchCompanionMessages).values(rows).run();

  mockContent = '接着你的话说。';
  const r = await chat('sess-hist', '现在这句', { timeSec: 12 });
  assert.equal(r.statusCode, 200);
  const req = mockRequests[0].body;
  assert.equal(req.messages.length, 21, '1 system + 19 历史 + 本次 user');
  assert.equal(req.messages[0].role, 'system');
  assert.match(req.messages[0].content, /当前进度：00:12/);
  // 最近的 19 条历史：hist-5 .. hist-23（偶数下标 user，奇数下标 assistant）
  assert.equal(req.messages[1].content, '历史-5');
  assert.equal(req.messages[1].role, 'assistant');
  assert.equal(req.messages[19].content, '历史-23');
  assert.equal(req.messages[19].role, 'assistant');
  assert.equal(req.messages[20].role, 'user');
  assert.equal(req.messages[20].content, '现在这句');

  // 落库：24 历史 + 1 user + 1 assistant = 26
  const list = await messages('sess-hist');
  assert.equal(list.length, 26);
  assert.equal(list[24].content, '现在这句');
  assert.equal(list[25].role, 'assistant');
});

test('chat：参数校验 —— sessionKey 必填 / 空文本 400（不调模型）；超长文本截到 500', async () => {
  let r = await inject('POST', '/api/watch/companion/chat', { text: '你好' });
  assert.equal(r.statusCode, 400);
  assert.deepEqual(r.json(), { message: 'sessionKey 必填' });

  for (const payload of [
    { sessionKey: SESSION, text: '   ', title: TITLE },
    { sessionKey: SESSION, text: '', title: TITLE },
    { sessionKey: SESSION, title: TITLE },
  ]) {
    r = await inject('POST', '/api/watch/companion/chat', payload);
    assert.equal(r.statusCode, 400);
    assert.deepEqual(r.json(), { message: '说点什么吧' });
  }
  assert.equal(mockRequests.length, 0, '400 不应调模型');
  assert.deepEqual(await messages(SESSION), []);

  // 超长截断保留前 500 字
  mockContent = '嗯。';
  const long = '长'.repeat(600);
  r = await chat(SESSION, long);
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.userMessage.content.length, 500);
  assert.equal(body.userMessage.content, '长'.repeat(500));
  assert.equal(mockRequests[0].body.messages.at(-1).content.length, 500);
});

test('chat：模型失败 → 503 保留 user 行；同句重试复用同一条 user（不重复落库）', async () => {
  const session = 'sess-chat-retry';
  failCount = 999;
  const fail = await chat(session, '你看到了吗', { timeSec: 30 });
  assert.equal(fail.statusCode, 503);
  const fb = fail.json();
  assert.equal(fb.error, '模型不在，先没法陪你聊');
  assert.match(fb.message, /模型/);
  assert.equal(mockRequests.length, 3);

  // user 行已落库，assistant 没有
  let list = await messages(session);
  assert.equal(list.length, 1);
  assert.equal(list[0].role, 'user');
  assert.equal(list[0].kind, 'chat');
  assert.equal(list[0].content, '你看到了吗');
  assert.equal(list[0].timeSec, 30);
  const keptId = list[0].id;

  // 恢复后重试同一句（进度往后走了）：复用 user 行、刷新进度，只补 assistant
  failCount = 0;
  mockRequests = [];
  mockContent = '看到了，雾里有光。';
  const ok = await chat(session, '你看到了吗', { timeSec: 64 });
  assert.equal(ok.statusCode, 200);
  const body = ok.json();
  assert.equal(body.userMessage.id, keptId, '重试应复用同一条 user 行');
  assert.equal(body.userMessage.timeSec, 64, '重试刷新进度');
  assert.equal(body.reply.content, '看到了，雾里有光。');

  list = await messages(session);
  assert.equal(list.length, 2, 'user 仍只有一条，不重复落库');
  assert.deepEqual(
    list.map((m: any) => `${m.role}:${m.kind}`),
    ['user:chat', 'assistant:chat'],
  );
  assert.equal(list[0].timeSec, 64);
  // 模型请求里这句 user 只出现一次
  const req = mockRequests[0].body;
  const userMsgs = req.messages.filter((m: any) => m.role === 'user');
  assert.equal(userMsgs.length, 1);
  assert.equal(userMsgs[0].content, '你看到了吗');
});

test('chat：已回复后再发同一句仍新增一轮（只有未回复的相同 user 才复用）', async () => {
  const session = 'sess-chat-repeat';
  mockContent = '第一轮回。';
  let r = await chat(session, '再说一遍', { timeSec: 10 });
  assert.equal(r.statusCode, 200);
  const first = r.json();
  mockContent = '第二轮回。';
  r = await chat(session, '再说一遍', { timeSec: 20 });
  assert.equal(r.statusCode, 200);
  const second = r.json();
  assert.notEqual(second.userMessage.id, first.userMessage.id);
  const list = await messages(session);
  assert.deepEqual(
    list.map((m: any) => `${m.role}:${m.content}`),
    ['user:再说一遍', 'assistant:第一轮回。', 'user:再说一遍', 'assistant:第二轮回。'],
  );
});

test('chat：请求里可选 model 覆盖全局模型（stationId/model 可选）', async () => {
  mockContent = '好。';
  const r = await chat('sess-model', '你好', { model: 'override-model' });
  assert.equal(r.statusCode, 200);
  assert.equal(mockRequests[0].body.model, 'override-model');
});

/* ============================== 陪看 · review ============================== */

test('review：带对话上下文与用户观后感生成短评并落库（review === reply.content）', async () => {
  const session = 'sess-review';
  mockContent = '这个开头我看得心里一紧。';
  await opening(session);
  mockContent = '我也注意到那束光了。';
  await chat(session, '刚才那束光好美', { timeSec: 20 });
  mockRequests = [];
  mockContent = '看完像被雪水洗过一遍，安静得想再坐一会儿。';
  const r = await review(session, { text: '我觉得像一封写给自己的信' });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.review, '看完像被雪水洗过一遍，安静得想再坐一会儿。');
  assert.equal(body.reply.content, body.review);
  assert.equal(body.reply.role, 'assistant');
  assert.equal(body.reply.kind, 'review');
  assert.equal(body.reply.timeSec, 0);
  assert.equal(body.reply.title, TITLE);
  assert.equal(body.reply.sessionKey, session);

  // prompt：system 带片名 + 看完规则、不带进度；上下文=开场白+一轮聊天；最后是用户观后感
  assert.equal(mockRequests.length, 1);
  const req = mockRequests[0].body;
  const msgs = req.messages;
  assert.equal(msgs[0].role, 'system');
  assert.ok(msgs[0].content.includes(`片名：《${TITLE}》`));
  assert.match(msgs[0].content, /看完以后/);
  assert.ok(!/当前进度/.test(msgs[0].content), '短评 prompt 不该带进度');
  assert.equal(req.temperature, 0.85);
  assert.equal(req.max_tokens, 220);
  assert.deepEqual(
    msgs.map((m: any) => m.role),
    ['system', 'assistant', 'user', 'assistant', 'user'],
  );
  assert.equal(msgs[1].content, '这个开头我看得心里一紧。');
  assert.equal(msgs[2].content, '刚才那束光好美');
  assert.equal(msgs[3].content, '我也注意到那束光了。');
  assert.match(msgs[4].content, /看完了。/);
  assert.match(msgs[4].content, /我觉得像一封写给自己的信/);

  // 落库：只有 1 条 review；用户观后感不单独落 user 行
  const list = await messages(session);
  assert.deepEqual(
    list.map((m: any) => `${m.role}:${m.kind}`),
    ['assistant:open', 'user:chat', 'assistant:chat', 'assistant:review'],
  );
  assert.equal(list[list.length - 1].id, body.reply.id);
});

test('review：已有短评且未带观后感 → 复用不重复生成；带观后感 → 重新生成一条', async () => {
  const session = 'sess-review-reuse';
  mockContent = '自动短评一条。';
  const auto = await review(session);
  assert.equal(auto.statusCode, 200);
  const autoBody = auto.json();
  assert.equal(autoBody.review, '自动短评一条。');
  assert.notEqual(autoBody.reused, true, '首次生成不是复用');
  assert.equal(mockRequests.length, 1);

  // 手动再点一次（不带观后感）→ 复用已有短评
  const again = await review(session);
  assert.equal(again.statusCode, 200);
  const againBody = again.json();
  assert.equal(againBody.reused, true);
  assert.equal(againBody.reply.id, autoBody.reply.id);
  assert.equal(againBody.review, '自动短评一条。');
  assert.equal(mockRequests.length, 1, '复用时不再调模型');

  // 带观后感 → 接住 TA 的话重新生成
  mockContent = '接住你的话，再补一句我的。';
  const withText = await review(session, { text: '我很喜欢结尾' });
  assert.equal(withText.statusCode, 200);
  const wtBody = withText.json();
  assert.equal(wtBody.review, '接住你的话，再补一句我的。');
  assert.notEqual(wtBody.reply.id, autoBody.reply.id);
  assert.equal(mockRequests.length, 2);
  assert.match(mockRequests[1].body.messages.at(-1).content, /我很喜欢结尾/);
  const list = await messages(session);
  assert.equal(list.filter((m: any) => m.kind === 'review').length, 2);
});

test('review：模型失败 → 503 且不落 assistant 行；恢复后重试落一条短评', async () => {
  const session = 'sess-review-fail';
  failCount = 999;
  const fail = await review(session);
  assert.equal(fail.statusCode, 503);
  const fb = fail.json();
  assert.equal(fb.error, '模型不在，先没法陪你聊');
  assert.match(fb.message, /模型/);
  assert.equal(mockRequests.length, 3);
  assert.deepEqual(await messages(session), [], '失败不落任何行（含观后感）');

  failCount = 0;
  mockRequests = [];
  mockContent = '补上的短评。';
  const ok = await review(session);
  assert.equal(ok.statusCode, 200);
  const body = ok.json();
  assert.equal(body.review, '补上的短评。');
  const list = await messages(session);
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'review');
  assert.equal(list[0].id, body.reply.id);
});

test('opening / review：sessionKey 必填 400，不调模型', async () => {
  let r = await inject('POST', '/api/watch/companion/review', { title: TITLE });
  assert.equal(r.statusCode, 400);
  assert.deepEqual(r.json(), { message: 'sessionKey 必填' });
  r = await inject('POST', '/api/watch/companion/opening', { title: TITLE });
  assert.equal(r.statusCode, 400);
  assert.deepEqual(r.json(), { message: 'sessionKey 必填' });
  assert.equal(mockRequests.length, 0);
});

/* ============================== 迁移 / 旧库兼容 ============================== */

test('迁移：initDatabase 连跑两次幂等；表结构与索引就位，数据不丢', async () => {
  // 先写一条片单 + 一条陪看消息，再连续 initDatabase 两次
  await putWatchlist([
    {
      id: 'keep-1',
      title: '留下的片',
      category: 'movie',
      status: 'planned',
      source: 'manual',
      url: 'https://example.com/keep.mp4',
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  mockContent = '开场白。';
  const opened = await opening(SESSION);
  assert.equal(opened.statusCode, 200);

  initDatabase();
  initDatabase();

  const list = (await inject('GET', '/api/watchlist')).json();
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].url, 'https://example.com/keep.mp4');
  const msgs = await messages(SESSION);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].content, '开场白。');

  // 表结构：watch_items.url、watch_companion_messages 全列、索引
  const raw = rawDb();
  const itemCols = raw.prepare(`PRAGMA table_info(watch_items)`).all().map((c: any) => c.name);
  assert.ok(itemCols.includes('url'), 'watch_items 应有 url 列');
  const msgCols = raw.prepare(`PRAGMA table_info(watch_companion_messages)`).all().map((c: any) => c.name);
  assert.deepEqual(msgCols, ['id', 'session_key', 'title', 'item_id', 'time_sec', 'role', 'content', 'kind', 'created_at', 'deleted_at']);
  const idxNames = raw.prepare(`PRAGMA index_list(watch_companion_messages)`).all().map((x: any) => x.name);
  assert.ok(idxNames.includes('idx_watch_companion_session'), '应有 (session_key, created_at) 索引');
  const idxCols = raw.prepare(`PRAGMA index_info(idx_watch_companion_session)`).all().map((x: any) => x.name);
  assert.deepEqual(idxCols, ['session_key', 'created_at']);
});

test('迁移：旧 watch_items（无 url 列）initDatabase 自动补列，旧行可查 url=null，旧形状 PUT 仍工作', async () => {
  const raw = rawDb();
  db.delete(watchItems).run();

  // 模拟老库：去掉 url 列，按旧结构插两条历史数据（旧形状没有任何 url 概念）
  raw.exec(`ALTER TABLE watch_items DROP COLUMN url`);
  const beforeCols = raw.prepare(`PRAGMA table_info(watch_items)`).all().map((c: any) => c.name);
  assert.ok(!beforeCols.includes('url'), '前置：已模拟出无 url 的旧表');
  raw.exec(
    `INSERT INTO watch_items (id, title, category, status, source, created_at, updated_at) VALUES
      ('old-1', '老片一', 'movie', 'planned', 'manual', 10, 10),
      ('old-2', '老片二', 'anime', 'watched', 'ai', 20, 20)`,
  );

  // 启动迁移（连跑两次验证幂等）
  initDatabase();
  initDatabase();
  const afterCols = raw.prepare(`PRAGMA table_info(watch_items)`).all().map((c: any) => c.name);
  assert.ok(afterCols.includes('url'), '迁移后应补上 url 列');

  // 旧行可查、url 为 null、旧数据不丢
  const list = (await inject('GET', '/api/watchlist')).json();
  assert.deepEqual(list.items.map((i: any) => i.id), ['old-2', 'old-1']);
  for (const it of list.items) {
    assert.ok('url' in it, 'GET 应始终返回 url 字段');
    assert.equal(it.url, null);
  }

  // 旧形状 PUT（不带 url）照常工作
  let r = await putWatchlist([
    { id: 'old-1', title: '老片一（改）', category: 'movie', status: 'planned', source: 'manual', createdAt: 10, updatedAt: 30 },
  ]);
  assert.equal(r.statusCode, 200);
  let items = (await inject('GET', '/api/watchlist')).json().items;
  assert.deepEqual(items.map((i: any) => i.id), ['old-1']);
  assert.equal(items[0].title, '老片一（改）');
  assert.equal(items[0].url, null);

  // 新形状给老片加 url，同时带一条旧形状（不带 url）的
  r = await putWatchlist([
    {
      id: 'old-1',
      title: '老片一（改）',
      category: 'movie',
      status: 'planned',
      source: 'manual',
      url: 'https://example.com/old1.mp4',
      createdAt: 10,
      updatedAt: 31,
    },
    { id: 'old-2', title: '老片二', category: 'anime', status: 'watched', source: 'ai', createdAt: 20, updatedAt: 20 },
  ]);
  assert.equal(r.statusCode, 200);
  items = (await inject('GET', '/api/watchlist')).json().items;
  const o1 = items.find((i: any) => i.id === 'old-1');
  const o2 = items.find((i: any) => i.id === 'old-2');
  assert.equal(o1.url, 'https://example.com/old1.mp4');
  assert.equal(o2.url, null);
});
