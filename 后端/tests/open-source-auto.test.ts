/**
 * 开源汇总自动检查单测（临时库，不碰真库；不连真实 GitHub——刷新用注入的假实现）。
 * 跑法：node node_modules/tsx/dist/cli.mjs --test tests/open-source-auto.test.ts
 *
 * 约定（2026-12-20）：「技能 · 提示词」分组的项目（小机恋爱进修指南 / LoveNest）每 15 天自动查一次新版：
 * - 首次没有记录 → 立即检查一轮；之后未满 15 天跳过、到点再跑；
 * - 只刷 kind='skill' 的项目，不动已接入 / 参考资料；
 * - 发现新版本 → 标「有更新」+ 推送提醒（同一版本只提醒一次）；失败记 checkError 但不抛；
 * - GET /api/open-source 的 summary 带 autoCheck（每 15 天、上次/下次时间）。
 */
import './_setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { eq } from 'drizzle-orm';
import { openSourceRoutes, isNewer } from '../src/routes/openSource.js';
import {
  getOpenSourceAutoInfo,
  getOpenSourceAutoState,
  openSourceAutoIntervalDays,
  resetOpenSourceAutoState,
  runDueOpenSourceAutoCheck,
  runOpenSourceAutoCheck,
  startOpenSourceAutoScheduler,
  stopOpenSourceAutoScheduler,
} from '../src/services/openSourceAuto.js';
import { initDatabase, db } from '../src/db/client.js';
import { openSourceProjects } from '../src/db/schema.js';
import { newId, now } from '../src/utils/id.js';

const DAY = 24 * 60 * 60 * 1000;

function seed(
  p: Partial<typeof openSourceProjects.$inferInsert> = {},
): string {
  const ts = now();
  const id = p.id ?? newId();
  db.insert(openSourceProjects)
    .values({
      id,
      owner: 'K1ssmytear',
      repo: 'LoveNest',
      repoUrl: 'https://github.com/K1ssmytear/LoveNest',
      name: 'K1ssmytear/LoveNest',
      note: '《小机恋爱进修指南》V1.0.0：已装为技能',
      kind: 'skill',
      description: null,
      stars: 50,
      language: 'HTML',
      homepage: null,
      latestVersion: 'lianai-jinxiu-v1.0.0',
      latestPublishedAt: null,
      seenVersion: 'lianai-jinxiu-v1.0.0',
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

function resetAll(): void {
  initDatabase();
  db.delete(openSourceProjects).run();
  resetOpenSourceAutoState();
}

/**
 * 假刷新：模拟 refreshOpenSource 写库；`plan` 里没列出的 id 视为「不变」。
 * 返回 { called: string[] } 供断言只刷了 skill 分组。
 */
function fakeRefresh(plan: Record<string, { latest?: string | null; error?: string }> = {}) {
  const called: string[] = [];
  const refresh = async (id?: string) => {
    called.push(id ?? 'ALL');
    const ts = now();
    const row = db.select().from(openSourceProjects).where(eq(openSourceProjects.id, id!)).get();
    if (!row) return { updated: 0, failed: [], checkedAt: ts };
    const p = plan[row.id] ?? {};
    if (p.error) {
      db.update(openSourceProjects)
        .set({ lastCheckedAt: ts, checkError: p.error, updatedAt: ts })
        .where(eq(openSourceProjects.id, row.id))
        .run();
      return { updated: 0, failed: [{ id: row.id, name: row.name, error: p.error }], checkedAt: ts };
    }
    const latest = p.latest === undefined ? row.latestVersion ?? null : p.latest;
    const hasUpdate = !!(latest && row.seenVersion && isNewer(latest, row.seenVersion));
    db.update(openSourceProjects)
      .set({ latestVersion: latest, lastCheckedAt: ts, hasUpdate, checkError: null, updatedAt: ts })
      .where(eq(openSourceProjects.id, row.id))
      .run();
    return { updated: hasUpdate ? 1 : 0, failed: [], checkedAt: ts };
  };
  return { refresh, called };
}

test('首次（无记录）立即检查：只刷 skill 分组，imported/reference 不动', async () => {
  resetAll();
  const skillId = seed();
  const importedId = seed({
    owner: 'tianyupaipai-cmd',
    repo: 'xinchao-nian',
    repoUrl: 'https://github.com/tianyupaipai-cmd/xinchao-nian',
    name: 'tianyupaipai-cmd/xinchao-nian',
    kind: 'imported',
    latestVersion: 'v4.6.0',
    seenVersion: 'v4.6.0',
  });
  const refId = seed({
    owner: 'Anduin2017',
    repo: 'HowToCook',
    repoUrl: 'https://github.com/Anduin2017/HowToCook',
    name: 'Anduin2017/HowToCook',
    kind: 'reference',
    latestVersion: '1.6.0',
    seenVersion: '1.6.0',
  });

  const { refresh, called } = fakeRefresh();
  const T = now();
  const res = await runDueOpenSourceAutoCheck(T, { refresh, push: async () => {} });

  assert.equal(res.ran, true, '没跑过 → 立即到期');
  assert.deepEqual(called, [skillId], '只刷 kind=skill 的项目');
  assert.equal(res.state?.items.length, 1);
  assert.equal(res.state?.items[0].hasNewRelease, false, '版本没变，不算新版本');
  assert.equal(res.nextRunAt, T + 15 * DAY);

  const imported = db.select().from(openSourceProjects).where(eq(openSourceProjects.id, importedId)).get();
  const ref = db.select().from(openSourceProjects).where(eq(openSourceProjects.id, refId)).get();
  assert.equal(imported?.lastCheckedAt ?? null, null, 'imported 分组不被自动检查触碰');
  assert.equal(ref?.lastCheckedAt ?? null, null, 'reference 分组不被自动检查触碰');
});

test('周期：未满 15 天跳过；满 15 天再跑', async () => {
  resetAll();
  seed();
  const { refresh, called } = fakeRefresh();
  const T = now();

  const first = await runDueOpenSourceAutoCheck(T, { refresh, push: async () => {} });
  assert.equal(first.ran, true);

  const skip = await runDueOpenSourceAutoCheck(T + 14 * DAY, { refresh, push: async () => {} });
  assert.equal(skip.ran, false, '第 14 天不该跑');
  assert.equal(skip.state?.lastRunAt, T, '跳过后上次时间不变');
  assert.equal(skip.nextRunAt, T + 15 * DAY);
  assert.equal(called.length, 1, '跳过时不发请求');

  const due = await runDueOpenSourceAutoCheck(T + 15 * DAY, { refresh, push: async () => {} });
  assert.equal(due.ran, true, '第 15 天到点再跑');
  assert.equal(called.length, 2);
  assert.equal(due.state?.lastRunAt, T + 15 * DAY);
});

test('发现新版本：标有更新 + 推送提醒一次；同一版本不重复提醒', async () => {
  resetAll();
  const id = seed({
    seenVersion: 'lianai-jinxiu-v1.0.0',
    latestVersion: 'lianai-jinxiu-v1.0.0',
  });
  const pushes: { title: string; body: string; url?: string; tag?: string }[] = [];
  const push = async (p: { title: string; body: string; url?: string; tag?: string }) => {
    pushes.push(p);
  };
  // 第一轮：GitHub 出了新 release
  const round1 = fakeRefresh({ [id]: { latest: 'lianai-jinxiu-v1.1.0' } });
  const s1 = await runOpenSourceAutoCheck(now(), { refresh: round1.refresh, push });
  assert.equal(s1.items[0].beforeVersion, 'lianai-jinxiu-v1.0.0');
  assert.equal(s1.items[0].afterVersion, 'lianai-jinxiu-v1.1.0');
  assert.equal(s1.items[0].hasUpdate, true);
  assert.equal(s1.items[0].hasNewRelease, true);
  assert.deepEqual(s1.notified, ['K1ssmytear/LoveNest']);
  assert.equal(pushes.length, 1, '发了一条推送');
  assert.match(pushes[0].title, /有新版/);
  assert.match(pushes[0].body, /lianai-jinxiu-v1\.0\.0 → lianai-jinxiu-v1\.1\.0/);
  assert.equal(pushes[0].url, '/workbench?tab=opensource', '点开进 工作台 → 开源');

  // 第二轮：还是同一个版本（用户还没点「知道了」）→ 不重复提醒
  const round2 = fakeRefresh({ [id]: { latest: 'lianai-jinxiu-v1.1.0' } });
  const s2 = await runOpenSourceAutoCheck(now(), { refresh: round2.refresh, push });
  assert.equal(s2.items[0].hasUpdate, true, '仍处于有更新状态');
  assert.equal(s2.items[0].hasNewRelease, false, '不是新出现的版本');
  assert.deepEqual(s2.notified, []);
  assert.equal(pushes.length, 1, '没有重复推送');

  // 第三轮：又出了 v1.2.0 → 再提醒一次
  const round3 = fakeRefresh({ [id]: { latest: 'lianai-jinxiu-v1.2.0' } });
  const s3 = await runOpenSourceAutoCheck(now(), { refresh: round3.refresh, push });
  assert.equal(s3.items[0].hasNewRelease, true);
  assert.equal(pushes.length, 2);
  assert.match(pushes[1].body, /v1\.1\.0 → lianai-jinxiu-v1\.2\.0/);
});

test('刷新失败不抛：记 checkError / failed，仍更新上次检查时间', async () => {
  resetAll();
  const id = seed();
  const { refresh } = fakeRefresh({ [id]: { error: 'GitHub API 限流了，稍后再试' } });
  const pushes: unknown[] = [];
  const T = now();
  const state = await runOpenSourceAutoCheck(T, {
    refresh,
    push: async (p) => {
      pushes.push(p);
    },
  });
  assert.equal(state.lastRunAt, T);
  assert.equal(state.failed.length, 1);
  assert.equal(state.failed[0].error, 'GitHub API 限流了，稍后再试');
  assert.equal(state.items[0].error, 'GitHub API 限流了，稍后再试');
  assert.equal(state.items[0].hasNewRelease, false);
  assert.equal(pushes.length, 0, '失败不推送');
  const row = db.select().from(openSourceProjects).where(eq(openSourceProjects.id, id)).get();
  assert.equal(row?.checkError, 'GitHub API 限流了，稍后再试');
});

test('info：没跑过时 nextRunAt=现在；跑过后 = 上次 + 15 天（可用 env 调天数）', async () => {
  resetAll();
  seed();
  const T = now();
  const before = getOpenSourceAutoInfo(T);
  assert.equal(before.intervalDays, 15);
  assert.equal(before.lastRunAt, null);
  assert.equal(before.nextRunAt, T, '没跑过 → 现在就该跑');
  assert.deepEqual(before.lastItems, []);

  const { refresh } = fakeRefresh();
  await runOpenSourceAutoCheck(T, { refresh, push: async () => {} });
  const after = getOpenSourceAutoInfo(T + 1000);
  assert.equal(after.lastRunAt, T);
  assert.equal(after.nextRunAt, T + 15 * DAY);
  assert.equal(after.lastItems.length, 1);

  const old = process.env.OPEN_SOURCE_AUTO_DAYS;
  process.env.OPEN_SOURCE_AUTO_DAYS = '10';
  try {
    assert.equal(openSourceAutoIntervalDays(), 10);
    assert.equal(getOpenSourceAutoInfo(T + 1000).nextRunAt, T + 10 * DAY);
  } finally {
    if (old === undefined) delete process.env.OPEN_SOURCE_AUTO_DAYS;
    else process.env.OPEN_SOURCE_AUTO_DAYS = old;
  }
  assert.ok(getOpenSourceAutoState()?.lastRunAt === T);
});

test('GET /api/open-source 的 summary 带 autoCheck（每 15 天 + 上次/下次时间）', async () => {
  resetAll();
  seed();
  const app = Fastify();
  await app.register(openSourceRoutes, { prefix: '/api' });
  await app.ready();

  const first = (await app.inject({ url: '/api/open-source' })).json() as {
    items: unknown[];
    summary: {
      total: number;
      updates: number;
      autoCheck: { intervalDays: number; lastRunAt: number | null; nextRunAt: number };
    };
  };
  assert.equal(first.summary.total, 1);
  assert.equal(first.summary.autoCheck.intervalDays, 15);
  assert.equal(first.summary.autoCheck.lastRunAt, null);

  const T = now();
  const { refresh } = fakeRefresh();
  await runOpenSourceAutoCheck(T, { refresh, push: async () => {} });

  const second = (await app.inject({ url: '/api/open-source' })).json() as typeof first;
  assert.equal(second.summary.autoCheck.lastRunAt, T);
  assert.equal(second.summary.autoCheck.nextRunAt, T + 15 * DAY);
  await app.close();
});

test('调度器启停幂等（不叠定时器、可停）', () => {
  stopOpenSourceAutoScheduler();
  startOpenSourceAutoScheduler();
  startOpenSourceAutoScheduler();
  stopOpenSourceAutoScheduler();
  stopOpenSourceAutoScheduler();
});
