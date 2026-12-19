// M8-BE（2026-12-19）自动化后端回归：
//  1) 迁移幂等：automations / proactive_events 建表且重复执行不丢数据
//  2) computeNextRun：daily/weekly 边界（今天未到→今天；已过/恰好→明天；weekly 星期映射）
//  3) HTTP /automations：CRUD + 校验文案 + 未知字段忽略 + PATCH kind + nextRunAt 重算
//  4) 内容生成：todo_summary / weekly_report / weather（mock `WEATHER_API_BASE`）/ custom（mock 模型）
//  5) runAutomation manual：不受开关/静音/安静时段限制、不记事件、nextRunAt 不变、失败也 200
//  6) runDueAutomations：正常 / 安静时段顺延（不改 last_*）/ 静音 skip / 开关关闭 skip / disabled 不跑
// 独立临时库（tests/_setup.ts 指到系统临时目录）；模型与天气用本地 mock HTTP。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { db, initDatabase, migrateM8Automation } from '../src/db/client.js';
import {
  artifacts,
  automations,
  courses,
  diaries,
  memories,
  proactiveEvents,
  settings,
  stations,
  todos,
  workTasks,
} from '../src/db/schema.js';
import { automationRoutes } from '../src/routes/automations.js';
import { setSetting } from '../src/routes/settings.js';
import {
  computeNextRun,
  runAutomation,
  runDueAutomations,
  stopAutomationScheduler,
} from '../src/services/automationRunner.js';
import {
  getProactiveControls,
  listProactiveEvents,
  setMuteUntil,
  setProactiveControls,
} from '../src/services/proactive.js';

/* ------------------------------ mock 服务（模型 + 天气） ------------------------------ */

let mockLlmContent = '';
let mockLlmFail = false;
let llmRequests: { url: string; body: any }[] = [];
let weatherRequests: string[] = [];

const mockServer: Server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const url = req.url ?? '';
    // 天气：/Testville?format=j1 ；/FailCity?format=j1 返回 500
    if (url.includes('format=j1')) {
      weatherRequests.push(url);
      if (url.includes('FailCity')) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'upstream down' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          current_condition: [{ temp_C: '15', lang_zh: [{ value: '晴' }] }],
          weather: [
            { maxtempC: '20', mintempC: '12', hourly: [{ chanceofrain: '10' }, { chanceofrain: '60' }] },
          ],
        }),
      );
      return;
    }
    // 模型：/v1/chat/completions（非流式）
    let body: any = {};
    try {
      body = JSON.parse(raw || '{}');
    } catch {
      body = { raw };
    }
    llmRequests.push({ url, body });
    if (mockLlmFail) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'mock model down' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock-completion',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: mockLlmContent }, finish_reason: 'stop' }],
      }),
    );
  });
});

/* ------------------------------ 脚手架 ------------------------------ */

let app: FastifyInstance;
let baseUrl = '';
const savedEnv: Record<string, string | undefined> = {};

function inject(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url: `/api${url}`,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const localTs = (y: number, mo: number, d: number, h: number, mi = 0, s = 0, ms = 0): number =>
  new Date(y, mo - 1, d, h, mi, s, ms).getTime();

function dbRow(id: string) {
  return db.select().from(automations).all().find((a) => a.id === id)!;
}

function resetProactive(): void {
  setSetting('proactive.controls', null);
  setSetting('proactive.muteUntil', null);
  setSetting('proactive.ticketMuteUntil', null);
  process.env.PROACTIVE_QUIET_WINDOW = 'off';
}

function reset(): void {
  for (const t of [proactiveEvents, automations, todos, courses, workTasks, artifacts, memories, diaries]) {
    db.delete(t).run();
  }
  mockLlmContent = '';
  mockLlmFail = false;
  llmRequests = [];
  weatherRequests = [];
  resetProactive();
  process.env.WEATHER_CITY = 'Testville';
  process.env.WEATHER_API_BASE = baseUrl;
}

function insertAutomation(fields: Record<string, unknown> = {}): string {
  const ts = fields.createdAt as number ?? localTs(2026, 12, 19, 7, 0);
  const id = (fields.id as string) ?? `auto-${Math.random().toString(36).slice(2, 10)}`;
  db.insert(automations)
    .values({
      id,
      title: '测试任务',
      kind: 'todo_summary',
      prompt: '',
      freq: 'daily',
      time: '08:00',
      weekday: null,
      enabled: true,
      lastRunAt: null,
      lastStatus: null,
      lastResult: null,
      lastError: null,
      nextRunAt: ts - 60000,
      createdAt: ts,
      updatedAt: ts,
      ...fields,
    } as any)
    .run();
  return id;
}

before(async () => {
  initDatabase();
  db.delete(stations).run();
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockServer.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
  setSetting('api.baseUrl', `${baseUrl}/v1`);
  setSetting('api.apiKey', 'test-key');
  setSetting('model.default', 'mock-model');
  setSetting('model.viaPhone', false);
  for (const k of ['PROACTIVE_QUIET_WINDOW', 'WEATHER_CITY', 'WEATHER_API_BASE']) savedEnv[k] = process.env[k];
  app = Fastify();
  await app.register(automationRoutes, { prefix: '/api' });
  await app.ready();
});

beforeEach(() => reset());

after(async () => {
  stopAutomationScheduler();
  try {
    await app.close();
  } catch {
    /* ignore */
  }
  await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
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

/* ------------------------------ 1) 迁移幂等 ------------------------------ */

test('迁移幂等：automations / proactive_events 建表，重复执行不丢数据', () => {
  const id = insertAutomation({ id: 'auto-mig-1', title: '迁移保留' });
  // 重复 initDatabase + 直接再跑一次 migrateM8Automation（走默认连接）
  initDatabase();
  migrateM8Automation(db.$client as unknown as Database.Database);
  const row = dbRow(id);
  assert.equal(row.title, '迁移保留');
  // 表真的存在且可写
  const raw = db.$client as unknown as Database.Database;
  const tables = raw
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('automations','proactive_events')")
    .all() as { name: string }[];
  assert.deepEqual(tables.map((t) => t.name).sort(), ['automations', 'proactive_events']);
});

/* ------------------------------ 2) computeNextRun ------------------------------ */

test('computeNextRun：daily 今天未到→今天，已过/恰好→明天', () => {
  // 2026-12-19 是周六（本地时间）
  const at7 = localTs(2026, 12, 19, 7, 0);
  assert.equal(computeNextRun('daily', '08:00', null, at7), localTs(2026, 12, 19, 8, 0));
  const at9 = localTs(2026, 12, 19, 9, 0);
  assert.equal(computeNextRun('daily', '08:00', null, at9), localTs(2026, 12, 20, 8, 0));
  // 恰好 08:00:00 → 已到点，取明天
  const at8 = localTs(2026, 12, 19, 8, 0);
  assert.equal(computeNextRun('daily', '08:00', null, at8), localTs(2026, 12, 20, 8, 0));
  // '8:00' 也容错
  assert.equal(computeNextRun('daily', '8:00', null, at7), localTs(2026, 12, 19, 8, 0));
});

test('computeNextRun：weekly 星期映射（0=周日..6=周六）', () => {
  const sat10 = localTs(2026, 12, 19, 10, 0); // 周六
  // 周一 09:00 → 下周一 12-21
  assert.equal(computeNextRun('weekly', '09:00', 1, sat10), localTs(2026, 12, 21, 9, 0));
  // 周日 09:00 → 次日 12-20
  assert.equal(computeNextRun('weekly', '09:00', 0, sat10), localTs(2026, 12, 20, 9, 0));
  // 今天周六 11:00 → 今天 11:00
  assert.equal(computeNextRun('weekly', '11:00', 6, sat10), localTs(2026, 12, 19, 11, 0));
  // 今天周六 09:00 已过 → 下周六 12-26
  assert.equal(computeNextRun('weekly', '09:00', 6, sat10), localTs(2026, 12, 26, 9, 0));
  // weekday 为 null 容错当 0（周日）
  assert.equal(computeNextRun('weekly', '09:00', null, sat10), localTs(2026, 12, 20, 9, 0));
});

/* ------------------------------ 3) HTTP CRUD + 校验 ------------------------------ */

test('POST /automations：201 落库；非 custom 的 prompt 存空、daily 的 weekday 存 null', async () => {
  const res = await inject('POST', '/automations', {
    title: '今日早报',
    kind: 'todo_summary',
    prompt: '',
    freq: 'daily',
    time: '08:00',
    weekday: null,
  });
  assert.equal(res.statusCode, 201, res.body);
  const a = (res.json() as any).automation;
  assert.equal(a.title, '今日早报');
  assert.equal(a.kind, 'todo_summary');
  assert.equal(a.prompt, '');
  assert.equal(a.freq, 'daily');
  assert.equal(a.time, '08:00');
  assert.equal(a.weekday, null);
  assert.equal(a.enabled, true);
  assert.equal(a.lastRunAt, null);
  assert.equal(a.lastStatus, null);
  assert.ok(a.nextRunAt > Date.now() - 1000);
  assert.equal(dbRow(a.id).title, '今日早报');

  // weekly + custom：prompt 必填、weekday 保留
  const w = await inject('POST', '/automations', {
    title: '每周小结',
    kind: 'custom',
    prompt: ' 记得夸夸我  ',
    freq: 'weekly',
    time: '8:30',
    weekday: 1,
  });
  assert.equal(w.statusCode, 201, w.body);
  const wa = (w.json() as any).automation;
  assert.equal(wa.prompt, '记得夸夸我');
  assert.equal(wa.time, '08:30');
  assert.equal(wa.weekday, 1);
  assert.equal(wa.freq, 'weekly');

  // 未知字段忽略（m8-fe 编辑表单会带 kind 等）
  const extra = await inject('POST', '/automations', {
    title: '带未知字段',
    kind: 'weather',
    prompt: 'ignored',
    freq: 'daily',
    time: '07:15',
    weekday: 3,
    whatever: 'x',
  });
  assert.equal(extra.statusCode, 201, extra.body);
  const ea = (extra.json() as any).automation;
  assert.equal(ea.prompt, '');
  assert.equal(ea.weekday, null);
});

test('POST /automations：全部校验文案', async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ kind: 'todo_summary', freq: 'daily', time: '08:00', title: '' }, 'title 不能为空'],
    [{ kind: 'todo_summary', freq: 'daily', time: '08:00' }, 'title 不能为空'],
    [{ title: 'x'.repeat(41), kind: 'todo_summary', freq: 'daily', time: '08:00' }, 'title 不能超过 40 字'],
    [{ title: 't', kind: 'nope', freq: 'daily', time: '08:00' }, 'kind 不合法'],
    [{ title: 't', kind: 'custom', prompt: '   ', freq: 'daily', time: '08:00' }, 'custom 需要 prompt'],
    [{ title: 't', kind: 'custom', prompt: 'x'.repeat(501), freq: 'daily', time: '08:00' }, 'prompt 不能超过 500 字'],
    [{ title: 't', kind: 'todo_summary', freq: 'monthly', time: '08:00' }, 'freq 只能是 daily 或 weekly'],
    [{ title: 't', kind: 'todo_summary', freq: 'daily', time: '25:00' }, 'time 必须是 HH:MM'],
    [{ title: 't', kind: 'todo_summary', freq: 'daily', time: '8' }, 'time 必须是 HH:MM'],
    [{ title: 't', kind: 'todo_summary', freq: 'weekly', time: '08:00' }, 'weekday 只能是 0-6'],
    [{ title: 't', kind: 'todo_summary', freq: 'weekly', time: '08:00', weekday: 7 }, 'weekday 只能是 0-6'],
    [{ title: 't', kind: 'todo_summary', freq: 'daily', time: '08:00', enabled: 'yes' }, 'enabled 必须是布尔值'],
  ];
  for (const [body, error] of cases) {
    const res = await inject('POST', '/automations', body);
    assert.equal(res.statusCode, 400, `${JSON.stringify(body)} → ${res.body}`);
    assert.equal((res.json() as any).error, error, JSON.stringify(body));
  }
  assert.equal(db.select().from(automations).all().length, 0);
});

test('GET /automations 排序；PATCH 编辑/换 kind/重算 nextRunAt/未知字段忽略；DELETE', async () => {
  // 两条：nextRunAt 不同
  const idA = insertAutomation({
    id: 'auto-a',
    title: 'A',
    kind: 'todo_summary',
    time: '09:00',
    nextRunAt: localTs(2026, 12, 20, 9, 0),
    createdAt: localTs(2026, 12, 19, 7, 0),
  });
  const idB = insertAutomation({
    id: 'auto-b',
    title: 'B',
    kind: 'weather',
    time: '07:00',
    nextRunAt: localTs(2026, 12, 20, 7, 0),
    createdAt: localTs(2026, 12, 19, 7, 1),
  });
  const list = await inject('GET', '/automations');
  assert.equal(list.statusCode, 200, list.body);
  const items = (list.json() as any).items;
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((x: any) => x.id), [idB, idA]);

  // PATCH：改 title + 换 kind 为 custom（带 prompt）+ 未知字段
  const p1 = await inject('PATCH', `/automations/${idA}`, {
    title: 'A（改）',
    kind: 'custom',
    prompt: '写点东西',
    unknownField: 123,
  });
  assert.equal(p1.statusCode, 200, p1.body);
  const a1 = (p1.json() as any).automation;
  assert.equal(a1.title, 'A（改）');
  assert.equal(a1.kind, 'custom');
  assert.equal(a1.prompt, '写点东西');
  // 仅改 title 不重算 nextRunAt
  assert.equal(a1.nextRunAt, localTs(2026, 12, 20, 9, 0));

  // PATCH：改 time → 重算 nextRunAt
  const p2 = await inject('PATCH', `/automations/${idA}`, { time: '06:30' });
  assert.equal(p2.statusCode, 200, p2.body);
  const a2 = (p2.json() as any).automation;
  assert.equal(a2.time, '06:30');
  assert.ok(a2.nextRunAt > Date.now() - 1000, 'time 变化后 nextRunAt 应重算到未来');
  assert.equal(a2.kind, 'custom');

  // PATCH：custom → todo_summary，prompt 清空；非法 kind 400
  const p3 = await inject('PATCH', `/automations/${idA}`, { kind: 'todo_summary', prompt: '被忽略' });
  assert.equal(p3.statusCode, 200, p3.body);
  assert.equal((p3.json() as any).automation.prompt, '');
  const pBad = await inject('PATCH', `/automations/${idA}`, { kind: 'bad' });
  assert.equal(pBad.statusCode, 400);
  assert.equal((pBad.json() as any).error, 'kind 不合法');

  // PATCH：enabled false→true 重算 nextRunAt；只改 enabled=false 不重算
  const pOff = await inject('PATCH', `/automations/${idA}`, { enabled: false });
  assert.equal(pOff.statusCode, 200, pOff.body);
  const offNext = (pOff.json() as any).automation.nextRunAt;
  assert.equal(offNext, a2.nextRunAt);
  const pOn = await inject('PATCH', `/automations/${idA}`, { enabled: true });
  assert.equal(pOn.statusCode, 200, pOn.body);
  assert.ok((pOn.json() as any).automation.nextRunAt > Date.now() - 1000);

  // 404 系列
  assert.equal((await inject('PATCH', '/automations/nope', { title: 'x' })).statusCode, 404);
  assert.equal((await inject('PATCH', '/automations/nope', { title: 'x' })).json().error, '定时任务不存在');
  assert.equal((await inject('DELETE', '/automations/nope')).statusCode, 404);
  assert.equal((await inject('POST', '/automations/nope/run')).statusCode, 404);

  // DELETE
  const del = await inject('DELETE', `/automations/${idB}`);
  assert.equal(del.statusCode, 200, del.body);
  assert.deepEqual(del.json(), { ok: true });
  assert.equal((await inject('DELETE', `/automations/${idB}`)).statusCode, 404);
  assert.deepEqual((await inject('GET', '/automations')).json().items.map((x: any) => x.id), [idA]);
});

/* ------------------------------ 4) 内容生成 ------------------------------ */

test('todo_summary：待办（含重复今日已完成过滤）+ 今日课程 + 今日未完成任务卡', async () => {
  const ts = localTs(2026, 12, 19, 8, 0); // 周六
  db.insert(todos)
    .values([
      { id: 'td-1', text: '买牛奶', repeat: 'none', done: false, createdAt: ts - 1000, updatedAt: ts - 1000 },
      { id: 'td-2', text: '已经做完的', repeat: 'none', done: true, createdAt: ts - 900, updatedAt: ts - 900 },
      { id: 'td-3', text: '每天喝水', repeat: 'daily', done: false, doneOn: '2026-12-19', createdAt: ts - 800, updatedAt: ts - 800 },
      { id: 'td-4', text: '每天跑步', repeat: 'daily', done: false, createdAt: ts - 700, updatedAt: ts - 700 },
    ])
    .run();
  db.insert(courses)
    .values([
      { id: 'c-1', name: '高等数学', teacher: '张老师', location: '教 101', day: 6, startPeriod: 1, endPeriod: 2, startWeek: 1, endWeek: 16, color: '#123456', createdAt: ts - 500, updatedAt: ts - 500 },
      { id: 'c-2', name: '周日课', day: 0, startPeriod: 3, endPeriod: 3, startWeek: 1, endWeek: 16, color: '#654321', createdAt: ts - 400, updatedAt: ts - 400 },
    ])
    .run();
  db.insert(workTasks)
    .values([
      { id: 'wt-1', title: '写周报', status: 'running', createdAt: ts - 3000, updatedAt: ts - 2000 },
      { id: 'wt-2', title: '已完成任务', status: 'done', createdAt: ts - 3000, updatedAt: ts - 2000 },
    ])
    .run();
  const id = insertAutomation({ id: 'auto-sum', kind: 'todo_summary', nextRunAt: ts - 60000 });
  const dto = await runAutomation(id, { manual: true, ts });
  assert.ok(dto);
  assert.equal(dto!.lastStatus, 'ok');
  assert.equal(dto!.lastRunAt, ts);
  assert.equal(dto!.lastError, null);
  const text = dto!.lastResult!;
  assert.ok(text.startsWith('早安，今天的小纸条：'), text);
  assert.ok(text.includes('待办 2 条：1) 买牛奶 2) 每天跑步'), text);
  assert.ok(!text.includes('已经做完的'), text);
  assert.ok(!text.includes('每天喝水'), text);
  assert.ok(text.includes('课程：今天 2 节'), text);
  assert.ok(text.includes('第 1-2 节 高等数学（地点：教 101）'), text);
  assert.ok(!text.includes('周日课'), text);
  assert.ok(text.includes('任务：1) 写周报'), text);
  assert.ok(!text.includes('已完成任务'), text);
  // manual 不记 proactive 事件、不改 nextRunAt
  assert.equal(listProactiveEvents().length, 0);
  assert.equal(dbRow(id).nextRunAt, ts - 60000);
  // 落库与 DTO 一致
  assert.equal(dbRow(id).lastResult, text);
});

test('todo_summary：全空给兜底文案；weekly_report：有/无数据两种文案', async () => {
  const ts = localTs(2026, 12, 19, 8, 0);
  const id1 = insertAutomation({ id: 'auto-empty', kind: 'todo_summary', nextRunAt: ts - 60000 });
  const d1 = await runAutomation(id1, { manual: true, ts });
  assert.equal(d1!.lastStatus, 'ok');
  assert.equal(d1!.lastResult, '今天没有待办也没有课，好好休息。');

  // weekly_report（本周一 2026-12-14 ~ 周日 12-20；ts 12-19 属于本周）
  const id2 = insertAutomation({ id: 'auto-week-empty', kind: 'weekly_report', nextRunAt: ts - 60000 });
  const d2 = await runAutomation(id2, { manual: true, ts });
  assert.equal(d2!.lastStatus, 'ok');
  assert.equal(d2!.lastResult, '这周没有记录到任务，下周再一起加油。');

  // 本周有数据：完成任务 1、产出物 1、记忆 1、日记 1
  db.insert(workTasks).values({ id: 'wt-done', title: '交作业', status: 'done', createdAt: ts - 2 * 86400000, updatedAt: ts - 86400000 }).run();
  db.insert(artifacts).values({ id: 'art-1', title: '报告', kind: 'doc', content: 'c', createdAt: ts - 86400000, updatedAt: ts - 86400000 }).run();
  db.insert(memories).values({ id: 'mem-1', category: 'event', content: '一起看了电影', createdAt: ts - 86400000, updatedAt: ts - 86400000 }).run();
  db.insert(diaries).values({ id: 'dia-1', date: '2026-12-18', author: 'me', content: '今天很充实', createdAt: ts - 86400000, updatedAt: ts - 86400000 }).run();
  const id3 = insertAutomation({ id: 'auto-week-full', kind: 'weekly_report', nextRunAt: ts - 60000 });
  const d3 = await runAutomation(id3, { manual: true, ts });
  assert.equal(d3!.lastStatus, 'ok');
  const w = d3!.lastResult!;
  assert.ok(w.includes('本周小结（12-14 ~ 12-20）'), w);
  assert.ok(w.includes('完成任务 1 个、产出物 1 个、新记忆 1 条、日记 1 篇'), w);
  assert.ok(w.includes('完成的任务：1) 交作业'), w);
});

test('weather：走 WEATHER_API_BASE（默认 https://wttr.in），成功/失败均不抛', async () => {
  const ts = localTs(2026, 12, 19, 8, 0);
  const ok = insertAutomation({ id: 'auto-w-ok', kind: 'weather', title: '天气提醒', nextRunAt: ts - 60000 });
  const dOk = await runAutomation(ok, { manual: true, ts });
  assert.equal(dOk!.lastStatus, 'ok');
  assert.equal(dOk!.lastResult, '今天 Testville：晴，12~20℃，记得带伞。');
  assert.deepEqual(weatherRequests, ['/Testville?format=j1']);

  // 失败：mock 500 → lastStatus error + 可读 lastError（不抛 500）
  process.env.WEATHER_CITY = 'FailCity';
  const bad = insertAutomation({ id: 'auto-w-bad', kind: 'weather', title: '坏天气', nextRunAt: ts - 60000 });
  const dBad = await runAutomation(bad, { manual: true, ts });
  assert.equal(dBad!.lastStatus, 'error');
  assert.equal(dBad!.lastResult, null);
  assert.ok(dBad!.lastError!.includes('天气获取失败：HTTP 500'), dBad!.lastError!);
});

test('custom：调模型（去围栏/trim）；模型失败写 error 不抛', async () => {
  const ts = localTs(2026, 12, 19, 8, 0);
  mockLlmContent = '\n```\n今天也要加油呀\n```\n';
  const ok = insertAutomation({
    id: 'auto-c-ok',
    kind: 'custom',
    title: '早安',
    prompt: '给 TA 写一句早安',
    nextRunAt: ts - 60000,
  });
  const dOk = await runAutomation(ok, { manual: true, ts });
  assert.equal(dOk!.lastStatus, 'ok');
  assert.equal(dOk!.lastResult, '今天也要加油呀');
  assert.equal(llmRequests.length, 1);
  assert.equal(llmRequests[0].body.messages[1].content, '给 TA 写一句早安');
  assert.equal(llmRequests[0].body.model, 'mock-model');

  mockLlmFail = true;
  const bad = insertAutomation({ id: 'auto-c-bad', kind: 'custom', title: '坏的', prompt: '写一句', nextRunAt: ts - 60000 });
  const dBad = await runAutomation(bad, { manual: true, ts });
  assert.equal(dBad!.lastStatus, 'error');
  assert.equal(dBad!.lastResult, null);
  assert.equal(dBad!.lastError, '无法连接模型服务，稍后再试');
});

test('POST /automations/:id/run：手动运行不受开关/静音/安静时段限制、不记事件、nextRunAt 不变、失败也 200', async () => {
  // 全关 + 静音 + 安静时段
  setProactiveControls({ enabled: false, timer: false });
  setMuteUntil(Date.now() + 3600 * 1000);
  process.env.PROACTIVE_QUIET_WINDOW = '00:00-23:59';
  const ts = localTs(2026, 12, 19, 23, 40);
  db.insert(todos).values({ id: 'td-x', text: '手动也要跑', repeat: 'none', done: false, createdAt: ts - 1000, updatedAt: ts - 1000 }).run();
  const id = insertAutomation({ id: 'auto-manual', kind: 'todo_summary', title: '手动跑', nextRunAt: ts - 60000 });
  const res = await inject('POST', `/automations/${id}/run`);
  assert.equal(res.statusCode, 200, res.body);
  const a = (res.json() as any).automation;
  assert.equal(a.lastStatus, 'ok');
  assert.ok(a.lastResult.includes('手动也要跑'), a.lastResult);
  assert.equal(a.nextRunAt, ts - 60000);
  assert.equal(listProactiveEvents().length, 0);

  // 失败也 200 + DTO
  process.env.WEATHER_CITY = 'FailCity';
  const wid = insertAutomation({ id: 'auto-manual-fail', kind: 'weather', title: '坏天气', nextRunAt: ts - 60000 });
  const wres = await inject('POST', `/automations/${wid}/run`);
  assert.equal(wres.statusCode, 200, wres.body);
  assert.equal((wres.json() as any).automation.lastStatus, 'error');
});

/* ------------------------------ 5) runDueAutomations ------------------------------ */

test('runDueAutomations：正常到点执行（enabled && nextRunAt<=ts；未到点/禁用不跑）', async () => {
  const ts = localTs(2026, 12, 19, 8, 5); // 08:05，静音/安静时段都关
  db.insert(todos).values({ id: 'td-due', text: '到点任务', repeat: 'none', done: false, createdAt: ts - 5000, updatedAt: ts - 5000 }).run();
  const due = insertAutomation({
    id: 'auto-due',
    kind: 'todo_summary',
    title: '早报',
    time: '08:00',
    nextRunAt: ts - 60000,
  });
  const future = insertAutomation({ id: 'auto-future', kind: 'todo_summary', title: '未到点', time: '09:00', nextRunAt: ts + 3600 * 1000 });
  const disabled = insertAutomation({ id: 'auto-disabled', kind: 'todo_summary', title: '禁用', time: '08:00', nextRunAt: ts - 60000, enabled: false });

  const summary = await runDueAutomations(ts);
  assert.deepEqual(summary, { ran: 1, skipped: 0, deferred: 0 });
  const d = dbRow(due);
  assert.equal(d.lastStatus, 'ok');
  assert.equal(d.lastRunAt, ts);
  assert.ok(d.lastResult!.includes('到点任务'), d.lastResult!);
  assert.equal(d.nextRunAt, localTs(2026, 12, 20, 8, 0), 'nextRunAt 推进到明天 08:00');
  assert.equal(dbRow(future).lastRunAt, null);
  assert.equal(dbRow(future).nextRunAt, ts + 3600 * 1000);
  assert.equal(dbRow(disabled).lastRunAt, null);
  // 记一条 timer 事件
  const events = listProactiveEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'timer');
  assert.equal(events[0].title, '早报');
  assert.equal(events[0].unread, true);
});

test('runDueAutomations：安静时段先顺延（不改 last_*、不记事件、不推送）', async () => {
  // 默认安静时段 23:30-8:00：ts=02:00 → 顺延到今天 08:00
  delete process.env.PROACTIVE_QUIET_WINDOW;
  const ts = localTs(2026, 12, 19, 2, 0);
  const id = insertAutomation({
    id: 'auto-quiet',
    kind: 'todo_summary',
    title: '早上好',
    time: '02:00',
    nextRunAt: ts - 60000,
  });
  const s1 = await runDueAutomations(ts);
  assert.deepEqual(s1, { ran: 0, skipped: 0, deferred: 1 });
  const d1 = dbRow(id);
  assert.equal(d1.lastRunAt, null);
  assert.equal(d1.lastStatus, null);
  assert.equal(d1.lastResult, null);
  assert.equal(d1.nextRunAt, localTs(2026, 12, 19, 8, 0), '顺延到今天 08:00');
  assert.equal(listProactiveEvents().length, 0, '顺延不记事件');

  // 08:00 已过 + 安静时段关闭 → 正常执行（nextRunAt 08:00 <= ts 08:05）
  process.env.PROACTIVE_QUIET_WINDOW = 'off';
  const ts2 = localTs(2026, 12, 19, 8, 5);
  const s2 = await runDueAutomations(ts2);
  assert.deepEqual(s2, { ran: 1, skipped: 0, deferred: 0 });
  assert.equal(dbRow(id).lastStatus, 'ok');
  assert.equal(listProactiveEvents().length, 1);

  // 避免 23:30 这类「永远在安静时段」的任务死循环：今日 08:00 已过且常规 nextRun 仍在安静时段 → 明早 08:00
  delete process.env.PROACTIVE_QUIET_WINDOW;
  const ts3 = localTs(2026, 12, 19, 23, 40);
  const late = insertAutomation({
    id: 'auto-late',
    kind: 'todo_summary',
    title: '深夜任务',
    time: '23:30',
    nextRunAt: ts3 - 60000,
  });
  const s3 = await runDueAutomations(ts3);
  assert.deepEqual(s3, { ran: 0, skipped: 0, deferred: 1 });
  assert.equal(dbRow(late).nextRunAt, localTs(2026, 12, 20, 8, 0), '顺延到明早 08:00');
});

test('runDueAutomations：静音/定时开关/总开关 → skipped（写 lastError、不记事件、nextRunAt 推进）', async () => {
  const ts = localTs(2026, 12, 19, 10, 0);
  process.env.PROACTIVE_QUIET_WINDOW = 'off';

  // 1) 静音 today
  setMuteUntil(ts + 2 * 3600 * 1000);
  const idMute = insertAutomation({ id: 'auto-mute', kind: 'todo_summary', title: '静音任务', time: '10:00', nextRunAt: ts - 1000 });
  const s1 = await runDueAutomations(ts);
  assert.deepEqual(s1, { ran: 0, skipped: 1, deferred: 0 });
  const m = dbRow(idMute);
  assert.equal(m.lastStatus, 'skipped');
  assert.equal(m.lastError, 'TA 说了今天想安静一下（今天先别找我），这次先不主动。');
  assert.equal(m.lastResult, null);
  assert.equal(m.lastRunAt, ts);
  assert.equal(m.nextRunAt, localTs(2026, 12, 20, 10, 0), 'nextRunAt 推进到明天 10:00');
  assert.equal(listProactiveEvents().length, 0);
  setSetting('proactive.muteUntil', null);

  // 2) 定时消息开关关闭（auto-mute 已推到明天，不会再次触发）
  setProactiveControls({ timer: false });
  const idTimer = insertAutomation({ id: 'auto-timer', kind: 'todo_summary', title: '关开关', time: '10:00', nextRunAt: ts - 1000 });
  const s2 = await runDueAutomations(ts);
  assert.deepEqual(s2, { ran: 0, skipped: 1, deferred: 0 });
  assert.equal(dbRow(idTimer).lastStatus, 'skipped');
  assert.equal(dbRow(idTimer).lastError, 'TA 关闭了定时消息，这次先不跑。');
  assert.equal(listProactiveEvents().length, 0);

  // 3) 总开关关闭
  setProactiveControls({ enabled: false });
  const idTotal = insertAutomation({ id: 'auto-total', kind: 'todo_summary', title: '总开关', time: '10:00', nextRunAt: ts - 1000 });
  const s3 = await runDueAutomations(ts);
  assert.deepEqual(s3, { ran: 0, skipped: 1, deferred: 0 });
  assert.equal(dbRow(idTotal).lastStatus, 'skipped');
  assert.equal(dbRow(idTotal).lastError, 'TA 关闭了「TA 可以主动找我」，这次先不主动。');
  assert.equal(listProactiveEvents().length, 0);

  // 恢复开关后正常执行
  setProactiveControls({ enabled: true, timer: true });
  const idBack = insertAutomation({ id: 'auto-back', kind: 'todo_summary', title: '恢复', time: '10:00', nextRunAt: ts - 1000 });
  const s4 = await runDueAutomations(ts);
  assert.deepEqual(s4, { ran: 1, skipped: 0, deferred: 0 });
  assert.equal(dbRow(idBack).lastStatus, 'ok');
  assert.equal(getProactiveControls().timer, true);
  assert.equal(listProactiveEvents().length, 1);
});

