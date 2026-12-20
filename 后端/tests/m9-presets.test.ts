// M9-BE（2026-12-19）E9 模式预设后端回归：
//  1) daily / focus 两套预设的名字集合 == listBuiltinTools() 名字集合（38 项），模式只有 auto/ask/off
//  2) 未应用预设（无 tool.preset 记录）→ custom；getToolMode 默认判定逻辑不变
//  3) GET /tools/center 带 preset + presets
//  4) POST /tools/presets/apply：写全量 builtin:*、preset 变 daily/focus、保留 code:* / mcp:* 权限键
//  5) PUT /tools/permissions 返回 preset:'custom' 并把 tool.preset 置回 custom
//  6) 非法 preset → 400 { code:'invalid_request', message:'preset 只能是 daily 或 focus' }，且不改权限/预设
//  7) 脏 tool.preset 值一律视为 custom
// 独立临时库（tests/_setup.ts 指到系统临时目录）；不联网、不碰真实库。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase } from '../src/db/client.js';
import { settings, stations } from '../src/db/schema.js';
import { toolRoutes } from '../src/routes/tools.js';
import { setSetting } from '../src/routes/settings.js';
import { listBuiltinTools } from '../src/tools/registry.js';
import { TOOL_PRESET_NAMES, TOOL_PRESETS } from '../src/services/toolPresets.js';
import { applyToolPreset, getToolMode, getToolPermissions, getToolPreset } from '../src/services/toolRunner.js';

/* ------------------------------ 脚手架 ------------------------------ */

let app: FastifyInstance;

function inject(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  return app.inject({
    method,
    url: `/api${url}`,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

/** 让 `tool.preset` 回到「从未应用过预设」的状态（删掉 settings 行，而不是写 custom） */
function clearPresetRow(): void {
  db.delete(settings).where(eq(settings.key, 'tool.preset')).run();
}

function reset(): void {
  setSetting('tool.permissions', {});
  setSetting('tool.allowList', []);
  clearPresetRow();
}

const BUILTIN_NAMES = listBuiltinTools().map((t) => t.name);

before(async () => {
  initDatabase();
  db.delete(stations).run();
  setSetting('model.default', 'mock-model');
  setSetting('model.viaPhone', false);
  app = Fastify();
  await app.register(toolRoutes, { prefix: '/api' });
  await app.ready();
});

beforeEach(() => reset());

after(async () => {
  try {
    await app.close();
  } catch {
    /* ignore */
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

/* ------------------------------ 1) 预设定义 ------------------------------ */

test('两套预设的名字集合 == listBuiltinTools() 名字集合（38 项），每个工具恰好出现一次', () => {
  assert.equal(BUILTIN_NAMES.length, 38, '内置工具数量应为 38');
  assert.equal(new Set(BUILTIN_NAMES).size, 38, '内置工具名不应重复');
  assert.deepEqual([...TOOL_PRESET_NAMES], ['daily', 'focus']);
  for (const preset of TOOL_PRESET_NAMES) {
    const keys = Object.keys(TOOL_PRESETS[preset]);
    assert.equal(keys.length, BUILTIN_NAMES.length, `${preset} 预设应覆盖全部 38 个内置工具`);
    assert.deepEqual(
      [...keys].sort(),
      [...BUILTIN_NAMES].sort(),
      `${preset} 预设的键集合必须与 listBuiltinTools() 完全一致（增删工具后要同步改预设）`,
    );
    for (const name of keys) {
      const mode = TOOL_PRESETS[preset][name];
      assert.ok(mode === 'auto' || mode === 'ask' || mode === 'off', `${preset}.${name} 模式非法：${String(mode)}`);
    }
  }
});

test('daily / focus 语义抽样：日常偏生活、专注偏工作检索；记忆增删与改界面都先问', () => {
  // 日常：电话/礼物/约票等生活类默认开，工作与联网检索默认关
  assert.equal(TOOL_PRESETS.daily.incoming_call, 'auto');
  assert.equal(TOOL_PRESETS.daily.send_gift, 'auto');
  assert.equal(TOOL_PRESETS.daily.web_search, 'off');
  assert.equal(TOOL_PRESETS.daily.web_fetch, 'off');
  assert.equal(TOOL_PRESETS.daily.task_create, 'off');
  assert.equal(TOOL_PRESETS.daily.phone_tap, 'off');
  // 专注：联网检索/任务/读日程常开，电话/礼物等主动生活类与手机控制关
  assert.equal(TOOL_PRESETS.focus.web_search, 'auto');
  assert.equal(TOOL_PRESETS.focus.web_fetch, 'auto');
  assert.equal(TOOL_PRESETS.focus.task_create, 'auto');
  assert.equal(TOOL_PRESETS.focus.read_todos, 'auto');
  // 2026-12-20：开源汇总的添加/检查两套预设都放行——从电脑/手机上让 AI 直接加 GitHub 项目都要能进汇总
  assert.equal(TOOL_PRESETS.daily.open_source_add, 'auto');
  assert.equal(TOOL_PRESETS.focus.open_source_add, 'auto');
  assert.equal(TOOL_PRESETS.focus.open_source_refresh, 'auto');
  assert.equal(TOOL_PRESETS.focus.incoming_call, 'off');
  assert.equal(TOOL_PRESETS.focus.send_gift, 'off');
  assert.equal(TOOL_PRESETS.focus.phone_tap, 'off');
  assert.equal(TOOL_PRESETS.focus.phone_screenshot, 'off');
  // 两个预设都先问：记忆更新/删除、改界面
  for (const preset of TOOL_PRESET_NAMES) {
    assert.equal(TOOL_PRESETS[preset].memo_update, 'ask');
    assert.equal(TOOL_PRESETS[preset].memo_delete, 'ask');
    assert.equal(TOOL_PRESETS[preset].adjust_ui, 'ask');
  }
});

/* ------------------------------ 2) 默认 custom ------------------------------ */

test('未应用预设（无 tool.preset 行）→ 默认 custom；getToolMode 默认逻辑不变', async () => {
  clearPresetRow();
  assert.equal(getToolPreset(), 'custom');
  assert.deepEqual(getToolPermissions(), {});

  // 没有显式权限时，getToolMode 仍按 requiresConfirm 给默认值（M5 行为不变）
  for (const t of listBuiltinTools()) {
    const expected = t.requiresConfirm ? 'ask' : 'auto';
    assert.equal(getToolMode('builtin', t.name, undefined, t.requiresConfirm), expected, `默认模式 ${t.name}`);
  }

  const center = await inject('GET', '/tools/center');
  assert.equal(center.statusCode, 200);
  const c = center.json();
  assert.equal(c.preset, 'custom');
  assert.deepEqual(c.permissions, {});
  assert.deepEqual(c.presets, { daily: TOOL_PRESETS.daily, focus: TOOL_PRESETS.focus });
  // 没应用预设时，返回的 presets 不应被写进 permissions
  assert.deepEqual(getToolPermissions(), {});
  const dailyWebSearch = c.tools.find((x: any) => x.kind === 'builtin' && x.name === 'web_search');
  assert.equal(dailyWebSearch.mode, dailyWebSearch.defaultMode, '未设权限时 mode 应等于 defaultMode');
});

test('tool.preset 是脏值/空串/大写 → 一律视为 custom', async () => {
  for (const dirty of ['weekly', '', 'DAILY', 'Focus', 123, null, true]) {
    setSetting('tool.preset', dirty);
    assert.equal(getToolPreset(), 'custom', `脏值 ${JSON.stringify(dirty)} 应为 custom`);
  }
  setSetting('tool.preset', 'daily');
  assert.equal(getToolPreset(), 'daily');
  setSetting('tool.preset', 'focus');
  assert.equal(getToolPreset(), 'focus');
});

/* ------------------------------ 3) apply ------------------------------ */

test('POST /tools/presets/apply 应用 daily：写全量 builtin:*、预设与 getToolMode 跟随、center 同步', async () => {
  const res = await inject('POST', '/tools/presets/apply', { preset: 'daily' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.preset, 'daily');
  // 返回的 permissions 全量、只含 builtin:*（此前没有 code/mcp 键）
  const keys = Object.keys(body.permissions);
  assert.equal(keys.length, 38);
  for (const k of keys) {
    assert.ok(k.startsWith('builtin:'), `不应出现非 builtin 键：${k}`);
    assert.equal(body.permissions[k], TOOL_PRESETS.daily[k.slice('builtin:'.length)]);
  }
  assert.equal(body.permissions['builtin:incoming_call'], 'auto');
  assert.equal(body.permissions['builtin:web_search'], 'off');
  assert.equal(body.permissions['builtin:memo_delete'], 'ask');

  assert.equal(getToolPreset(), 'daily');
  assert.equal(getToolMode('builtin', 'incoming_call'), 'auto');
  assert.equal(getToolMode('builtin', 'web_search'), 'off');
  assert.equal(getToolMode('builtin', 'memo_delete'), 'ask');

  const center = (await inject('GET', '/tools/center')).json();
  assert.equal(center.preset, 'daily');
  assert.deepEqual(center.permissions, body.permissions);
  const tool = center.tools.find((x: any) => x.kind === 'builtin' && x.name === 'web_search');
  assert.equal(tool.mode, 'off', 'center 的 mode 应反映预设写入的权限');
  assert.equal(tool.defaultMode, 'auto', 'defaultMode 仍是 requiresConfirm 推导值，不被预设改写');
  const memoDel = center.tools.find((x: any) => x.kind === 'builtin' && x.name === 'memo_delete');
  assert.equal(memoDel.defaultMode, 'ask');
  assert.equal(memoDel.mode, 'ask');
  // presets 定义不被 apply 变异
  assert.deepEqual(center.presets, { daily: TOOL_PRESETS.daily, focus: TOOL_PRESETS.focus });
  for (const p of TOOL_PRESET_NAMES) {
    assert.equal(Object.keys(TOOL_PRESETS[p]).length, 38);
  }
});

test('apply focus 保留既有 code:* / mcp:* 权限键，只替换 builtin:*', async () => {
  // 先手动配一条 MCP 和一条 code 权限（同时把预设打成 custom）
  const p1 = await inject('PUT', '/tools/permissions', { key: 'mcp:github:search', mode: 'ask' });
  assert.equal(p1.statusCode, 200);
  const p2 = await inject('PUT', '/tools/permissions', { key: 'code:python_run', mode: 'auto' });
  assert.equal(p2.statusCode, 200);
  assert.deepEqual(p2.json().permissions, { 'mcp:github:search': 'ask', 'code:python_run': 'auto' });

  // 先应用 daily，再改回 focus
  await inject('POST', '/tools/presets/apply', { preset: 'daily' });
  const res = await inject('POST', '/tools/presets/apply', { preset: 'focus' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.preset, 'focus');
  // code / mcp 原样保留
  assert.equal(body.permissions['mcp:github:search'], 'ask');
  assert.equal(body.permissions['code:python_run'], 'auto');
  // builtin 全部被 focus 预设覆盖
  for (const name of BUILTIN_NAMES) {
    assert.equal(body.permissions[`builtin:${name}`], TOOL_PRESETS.focus[name], `focus 应覆盖 builtin:${name}`);
  }
  assert.equal(body.permissions['builtin:web_search'], 'auto');
  assert.equal(body.permissions['builtin:incoming_call'], 'off');
  assert.equal(Object.keys(body.permissions).length, 38 + 2);
  assert.equal(getToolPreset(), 'focus');
  assert.equal(getToolMode('code', 'python_run'), 'auto');
  assert.equal(getToolMode('mcp', 'search', 'github'), 'ask');
});

test('apply 可重复调用（幂等），daily ↔ focus 切换后权限随之更新', async () => {
  await inject('POST', '/tools/presets/apply', { preset: 'daily' });
  const first = getToolPermissions();
  await inject('POST', '/tools/presets/apply', { preset: 'daily' });
  assert.deepEqual(getToolPermissions(), first, '重复应用同一预设权限表不变');
  assert.equal(getToolPreset(), 'daily');

  await inject('POST', '/tools/presets/apply', { preset: 'focus' });
  const focus = getToolPermissions();
  assert.equal(focus['builtin:incoming_call'], 'off');
  assert.equal(focus['builtin:web_search'], 'auto');
  assert.equal(getToolPreset(), 'focus');
  assert.equal(Object.keys(focus).length, 38, '不残留旧的 builtin 键');

  await inject('POST', '/tools/presets/apply', { preset: 'daily' });
  assert.deepEqual(getToolPermissions(), first);
  assert.equal(getToolPreset(), 'daily');
});

/* ------------------------------ 4) PUT 置 custom ------------------------------ */

test('PUT /tools/permissions 返回 preset:"custom"，并把 tool.preset 置回 custom；presets 不再生效', async () => {
  await inject('POST', '/tools/presets/apply', { preset: 'focus' });
  assert.equal(getToolPreset(), 'focus');
  const res = await inject('PUT', '/tools/permissions', { key: 'builtin:web_search', mode: 'off' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.preset, 'custom');
  assert.equal(body.permissions['builtin:web_search'], 'off');
  assert.equal(body.permissions['builtin:incoming_call'], 'off', '其余 builtin 权限保留');
  assert.equal(getToolPreset(), 'custom');
  const center = (await inject('GET', '/tools/center')).json();
  assert.equal(center.preset, 'custom');
  assert.equal(center.permissions['builtin:web_search'], 'off');
});

/* ------------------------------ 5) 非法 400 ------------------------------ */

test('apply 非法 preset → 400 {code:"invalid_request", message:"preset 只能是 daily 或 focus"}，权限/预设不变', async () => {
  const before = { perms: { 'builtin:web_search': 'ask' as const, 'mcp:github:search': 'ask' as const } };
  await inject('PUT', '/tools/permissions', { key: 'builtin:web_search', mode: 'ask' });
  await inject('PUT', '/tools/permissions', { key: 'mcp:github:search', mode: 'ask' });
  const snapshot = { ...getToolPermissions() };
  assert.deepEqual(snapshot, before.perms);

  const bads: unknown[] = ['weekly', 'DAILY', '', '  ', 'custom', 123, null, { a: 1 }, ['daily']];
  for (const preset of bads) {
    const res = await inject('POST', '/tools/presets/apply', { preset });
    assert.equal(res.statusCode, 400, `preset=${JSON.stringify(preset)} 应 400`);
    assert.deepEqual(res.json(), { code: 'invalid_request', message: 'preset 只能是 daily 或 focus' });
  }
  // 缺 body / 空 body 也 400
  const noBody = await app.inject({ method: 'POST', url: '/api/tools/presets/apply' });
  assert.equal(noBody.statusCode, 400);
  assert.deepEqual(noBody.json(), { code: 'invalid_request', message: 'preset 只能是 daily 或 focus' });

  // 非法请求不得改权限、不得改预设
  assert.deepEqual(getToolPermissions(), snapshot);
  assert.equal(getToolPreset(), 'custom');
});

/* ------------------------------ 6) 直接调用 applyToolPreset ------------------------------ */

test('applyToolPreset 直接调用：非法抛错且不落库；大小写/空格不宽容', async () => {
  assert.throws(() => applyToolPreset('weekly' as never), /非法工具预设/);
  assert.throws(() => applyToolPreset('' as never), /非法工具预设/);
  assert.deepEqual(getToolPermissions(), {});
  assert.equal(getToolPreset(), 'custom');
  // 合法调用返回全量权限
  const perms = applyToolPreset('daily');
  assert.equal(Object.keys(perms).length, 38);
  assert.equal(perms['builtin:incoming_call'], 'auto');
  assert.equal(getToolPreset(), 'daily');
});
