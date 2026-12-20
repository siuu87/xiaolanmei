/**
 * 开源项目关注清单 / 工作台「开源」汇总单测（临时库，不碰真库；不连真实 GitHub——
 * 「AI 工具直接加」那条用桩 fetch 验证，不联网）。
 * 跑法：node node_modules/tsx/dist/cli.mjs --test tests/open-source.test.ts
 *
 * 重点验证「只放用户自己加的项目」这条新约定：
 * - GET 一开始是空的（后端不再自动扫 package.json 依赖）；
 * - 没有 release / 没点过检查更新，都不会凭空报「有更新」。
 */
import './_setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { openSourceRoutes, parseRepo, isNewer } from '../src/routes/openSource.js';
import { initDatabase, db } from '../src/db/client.js';
import { openSourceProjects } from '../src/db/schema.js';
import { newId, now } from '../src/utils/id.js';

type App = Awaited<ReturnType<typeof buildApp>>;

async function buildApp() {
  initDatabase();
  db.delete(openSourceProjects).run();
  const app = Fastify();
  await app.register(openSourceRoutes, { prefix: '/api' });
  await app.ready();
  return app;
}

/** 直接插一条（绕过 GitHub，测纯库逻辑） */
function seed(p: Partial<typeof openSourceProjects.$inferInsert> = {}) {
  const ts = now();
  const id = p.id ?? newId();
  db.insert(openSourceProjects)
    .values({
      id,
      owner: 'acme',
      repo: 'widget',
      repoUrl: 'https://github.com/acme/widget',
      name: 'acme/widget',
      note: null,
      description: null,
      stars: null,
      language: null,
      homepage: null,
      latestVersion: null,
      latestPublishedAt: null,
      seenVersion: null,
      lastCheckedAt: null,
      hasUpdate: false,
      checkError: null,
      sortOrder: 0,
      createdAt: ts,
      updatedAt: ts,
      ...p,
    })
    .run();
  return id;
}

const list = async (app: App) =>
  (await app.inject({ url: '/api/open-source' })).json() as {
    items: { id: string; kind: string | null; hasUpdate: boolean; latestVersion: string | null; seenVersion: string | null }[];
    summary: { total: number; updates: number; checkedAt: number | null };
  };

test('parseRepo 容忍各种写法', () => {
  assert.deepEqual(parseRepo('https://github.com/acme/widget'), { owner: 'acme', repo: 'widget' });
  assert.deepEqual(parseRepo('https://github.com/acme/widget.git'), { owner: 'acme', repo: 'widget' });
  assert.deepEqual(parseRepo('github.com/acme/widget/tree/main'), { owner: 'acme', repo: 'widget' });
  assert.deepEqual(
    parseRepo('https://github.com/K1ssmytear/LoveNest/releases/tag/lianai-jinxiu-v1.0.0'),
    { owner: 'K1ssmytear', repo: 'LoveNest' },
    'releases/tag 地址也要能解析出 owner/repo',
  );
  assert.deepEqual(parseRepo('acme/widget'), { owner: 'acme', repo: 'widget' });
  assert.deepEqual(parseRepo('  https://github.com/acme/widget  '), { owner: 'acme', repo: 'widget' });
  assert.equal(parseRepo(''), null);
  assert.equal(parseRepo('随便一段不是仓库地址的话'), null);
});

test('isNewer：容忍 v 前缀与预发后缀，只比三段数值', () => {
  assert.equal(isNewer('v1.2.3', 'v1.2.2'), true);
  assert.equal(isNewer('v1.3.0', 'v1.2.9'), true);
  assert.equal(isNewer('v2.0.0', 'v1.99.99'), true);
  assert.equal(isNewer('v1.2.3', 'v1.2.3'), false, '同版不算更新');
  assert.equal(isNewer('v1.2.2', 'v1.2.3'), false, '更旧不算更新');
  assert.equal(isNewer('1.2.3-rc.1', '1.2.3'), false, '预发版不算比正式版新');
  assert.equal(isNewer('1.2.3', '1.2.3-rc.1'), true, '正式版比预发版新');
});

test('isNewer：非 semver tag 也能判出更新', () => {
  // 带名字前缀的 tag（LoveNest 的 lianai-jinxiu-v1.0.0 这种）
  assert.equal(isNewer('lianai-jinxiu-v1.0.1', 'lianai-jinxiu-v1.0.0'), true);
  assert.equal(isNewer('lianai-jinxiu-v1.0.0', 'lianai-jinxiu-v1.0.0'), false, '同一个 tag 不算更新');
  assert.equal(isNewer('lianai-jinxiu-v1.1.0', 'lianai-jinxiu-v1.0.0'), true);
  // 日期 + build 号（番茄小说下载器 unsigned-v2026.10.17-428-r739 这种）
  assert.equal(isNewer('unsigned-v2026.10.30-500-r800', 'unsigned-v2026.10.17-428-r739'), true, '日期更新');
  assert.equal(isNewer('unsigned-v2026.10.17-429-r740', 'unsigned-v2026.10.17-428-r739'), true, '同日 build 号更大');
  assert.equal(isNewer('unsigned-v2026.10.17-428-r739', 'unsigned-v2026.10.17-428-r739'), false);
  // 纯文字 tag：不同即算更新，相同不算
  assert.equal(isNewer('nightly', 'nightly'), false);
  assert.equal(isNewer('nightly-2', 'nightly-1'), true);
});

test('新清单是空的 —— 后端不再自动扫依赖', async () => {
  const app = await buildApp();
  const r = await list(app);
  assert.deepEqual(r.items, []);
  assert.equal(r.summary.total, 0);
  assert.equal(r.summary.updates, 0);
  assert.equal(r.summary.checkedAt, null, '没检查过就没有检查时间');
  await app.close();
});

test('地址不合法 → 400，不会往清单里塞东西', async () => {
  const app = await buildApp();
  const res = await app.inject({
    method: 'POST',
    url: '/api/open-source',
    payload: { repoUrl: '这不是仓库地址' },
  });
  assert.equal(res.statusCode, 400);
  assert.equal((await list(app)).summary.total, 0);
  await app.close();
});

test('有更新数只数 hasUpdate 的条；ack 之后红点熄灭', async () => {
  const app = await buildApp();
  seed({ latestVersion: 'v2.0.0', seenVersion: 'v1.0.0', hasUpdate: true });
  const id2 = seed({ owner: 'x', repo: 'y', name: 'x/y', latestVersion: 'v1.0.0', seenVersion: 'v1.0.0' });

  let r = await list(app);
  assert.equal(r.summary.total, 2);
  assert.equal(r.summary.updates, 1);

  // 不存在的 id → 404
  assert.equal((await app.inject({ method: 'POST', url: '/api/open-source/nope/ack' })).statusCode, 404);

  await app.inject({ method: 'POST', url: `/api/open-source/${id2}/ack` });
  r = await list(app);
  assert.equal(r.summary.updates, 1, '本来就最新的那条 ack 完也不该变');
  await app.close();
});

test('ack 把当前版本记为已知 → hasUpdate 归零', async () => {
  const app = await buildApp();
  const id = seed({ latestVersion: 'v2.0.0', seenVersion: 'v1.0.0', hasUpdate: true });
  await app.inject({ method: 'POST', url: `/api/open-source/${id}/ack` });
  const r = await list(app);
  const row = r.items.find((i) => i.id === id)!;
  assert.equal(row.hasUpdate, false);
  assert.equal(row.seenVersion, 'v2.0.0', '已知版本跟到最新');
  assert.equal(r.summary.updates, 0);
  await app.close();
});

test('移除是软删：清单里看不到，但行还在', async () => {
  const app = await buildApp();
  const id = seed();
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/open-source/${id}` })).statusCode, 200);
  assert.equal((await list(app)).summary.total, 0);

  const still = db.select().from(openSourceProjects).all().find((p) => p.id === id);
  assert.ok(still && still.deletedAt != null, '软删：deleted_at 被写上但行还在');

  // 再删一次 → 404
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/open-source/${id}` })).statusCode, 404);
  await app.close();
});

test('刷新空清单不打网络、直接返回 0', async () => {
  const app = await buildApp();
  const r = (await app.inject({ method: 'POST', url: '/api/open-source/refresh', payload: {} }).then((x) => x.json())) as {
    updated: number;
    failed: unknown[];
  };
  assert.equal(r.updated, 0);
  assert.deepEqual(r.failed, []);
  await app.close();
});

test('kind 分类：PATCH 可改，非法值 400，GET 带出来', async () => {
  const app = await buildApp();
  const id = seed({ kind: 'imported', note: '已接入' });
  let r = await list(app);
  assert.equal(r.items[0]!.kind, 'imported');

  // 改成 skill
  assert.equal(
    (await app.inject({ method: 'PATCH', url: `/api/open-source/${id}`, payload: { kind: 'skill' } })).statusCode,
    200,
  );
  r = await list(app);
  assert.equal(r.items[0]!.kind, 'skill');

  // 非法 kind → 400
  assert.equal(
    (await app.inject({ method: 'PATCH', url: `/api/open-source/${id}`, payload: { kind: 'bogus' } })).statusCode,
    400,
  );
  // 清空 kind（null）→ 未分类
  assert.equal(
    (await app.inject({ method: 'PATCH', url: `/api/open-source/${id}`, payload: { kind: null } })).statusCode,
    200,
  );
  r = await list(app);
  assert.equal(r.items[0]!.kind, null);

  // POST 非法 kind 也 400（不塞进清单）
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/open-source',
        payload: { repoUrl: 'https://github.com/acme/other', kind: 'bogus' },
      })
    ).statusCode,
    400,
  );
  assert.equal((await list(app)).summary.total, 1);
  await app.close();
});

test('AI 工具 open_source_add：从聊天里直接加也能进汇总，并带对分类（kind）', async () => {
  initDatabase();
  db.delete(openSourceProjects).run();
  const realFetch = globalThis.fetch;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.endsWith('/releases/latest')) return json({ tag_name: 'v0.9.0', published_at: '2026-12-01T00:00:00Z' });
    const m = url.match(/\/repos\/([^/]+)\/([^/]+?)$/);
    if (m) {
      return json({
        full_name: `${m[1]}/${m[2]}`,
        description: '示例仓库',
        stargazers_count: 12,
        language: 'TypeScript',
        homepage: null,
      });
    }
    return json({}, 404);
  }) as typeof fetch;
  try {
    const { getBuiltinTool } = await import('../src/tools/registry.js');
    const tool = getBuiltinTool('open_source_add');
    assert.ok(tool, 'open_source_add 工具应存在');
    const props = tool.parameters.properties as Record<string, { enum?: string[] }>;
    assert.deepEqual(props.kind?.enum, ['imported', 'skill', 'reference'], 'kind 参数枚举 = 三个分类');

    // 1) AI 传 skill + releases/tag 地址 → 已进汇总、归「技能 · 提示词」、拉到最新 tag
    const r1 = await tool.execute({
      repoUrl: 'https://github.com/acme/widget/releases/tag/v0.9.0',
      note: 'AI 加的',
      kind: 'skill',
    });
    assert.match(r1, /已加入「工作台 → 开源」汇总（技能 · 提示词）/);
    let row = db.select().from(openSourceProjects).all().find((p) => p.repo === 'widget')!;
    assert.equal(row.kind, 'skill');
    assert.equal(row.latestVersion, 'v0.9.0');
    assert.equal(row.seenVersion, 'v0.9.0', '加完即已知最新版，不凭空报有更新');
    assert.equal(row.hasUpdate, false);

    // 2) 没传/传错 kind → 默认「参考资料」，不会落到未分类
    const r2 = await tool.execute({ repoUrl: 'acme/other', kind: 'bogus' });
    assert.match(r2, /已加入「工作台 → 开源」汇总（参考资料）/);
    row = db.select().from(openSourceProjects).all().find((p) => p.repo === 'other')!;
    assert.equal(row.kind, 'reference');

    // 3) 重复加 → 提示已存在（不重复插行）
    const r3 = await tool.execute({ repoUrl: 'acme/other' });
    assert.match(r3, /添加失败：已经在清单里了/);
    assert.equal(db.select().from(openSourceProjects).all().length, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});
