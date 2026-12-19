// M5-BE（2026-12-18）工具权限三档 + 能力中心 + 专注模式后端回归：
//  1) GET /tools/center：builtin + code 清单、默认 mode/defaultMode、permissions={}
//  2) PUT /tools/permissions：off 后 center/tools 同步（allowed=false）、非法 key/mode 400、mcp key 接受
//  3) POST /tools/run：off → 403 tool_disabled；ask 未确认 → 409；auto → 200；ask + confirm:true → 200
//  4) 流式 chat：focus 提示词捕获 / off 工具过滤（builtin+code+longChat:false）/ ask allow+deny / off 工具强行调用被拒
//  5) GET /tool-calls?date=&limit=：摘要、日期过滤、limit、旧 {calls} 兼容、非法 date 400
// 独立临时库（tests/_setup.ts 指到系统临时目录）；模型用本地 mock HTTP（流式 tool_calls / SSE）。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase } from '../src/db/client.js';
import { agentTasks, stations, toolCalls, tokenUsage } from '../src/db/schema.js';
import { toolRoutes } from '../src/routes/tools.js';
import { chatRoutes } from '../src/routes/chat.js';
import { agentRoutes } from '../src/routes/agent.js';
import { getSettingValue, setSetting } from '../src/routes/settings.js';

/* ------------------------------ mock 模型服务 ------------------------------ */

interface MockToolCall {
  name: string;
  arguments: Record<string, unknown>;
  id?: string;
}
let mockToolCall: MockToolCall | null = null;
let mockStreamText = '';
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
    // 流式请求：SSE delta；需要时先返回一轮 tool_calls，收到 tool 结果后再回文本
    if (body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      const msgs: any[] = Array.isArray(body.messages) ? body.messages : [];
      const hasToolResult = msgs.some((m) => m.role === 'tool');
      if (mockToolCall && !hasToolResult) {
        const tc = {
          index: 0,
          id: mockToolCall.id ?? 'call_mock_1',
          type: 'function',
          function: { name: mockToolCall.name, arguments: JSON.stringify(mockToolCall.arguments) },
        };
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [tc] } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: mockStreamText } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    // 非流式（情绪预分析 / 摘要等）：普通 chat.completion JSON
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

function inject(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  return app.inject({
    method,
    url: `/api${url}`,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

/** 每个用例独立：清空调用记录/token/agent 任务 + 权限/白名单/外观 + mock 状态 */
function reset(): void {
  db.delete(tokenUsage).run();
  db.delete(toolCalls).run();
  db.delete(agentTasks).run();
  setSetting('tool.permissions', {});
  setSetting('tool.allowList', []);
  setSetting('tool.preset', 'custom'); // M9：预设状态每个用例重置为自定义
  setSetting('ui.ai.preset', null);
  mockToolCall = null;
  mockStreamText = '';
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
  setSetting('tool.permissions', {});
  setSetting('tool.allowList', []);
  setSetting('tool.preset', 'custom'); // M9：默认自定义预设
  setSetting('ui.ai.preset', null);
  app = Fastify();
  await app.register(toolRoutes, { prefix: '/api' });
  await app.register(agentRoutes, { prefix: '/api' });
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

function localDateStr(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 轮询待确认请求（chat/stream 在 resolveTool 里 await 确认结果） */
async function waitPendingConfirm(
  timeoutMs = 8000,
): Promise<{ id: string; toolName: string; summary: string }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = await inject('GET', '/agent/pending-confirms');
    assert.equal(r.statusCode, 200, r.body);
    const list = (r.json() as { confirms: { id: string; toolName: string; summary: string }[] }).confirms;
    if (list.length > 0) return list[0];
    if (Date.now() > deadline) throw new Error('等待 needs_confirm 超时（未收到待确认请求）');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/* ============================== 1. /tools/center ============================== */

test('GET /tools/center：builtin+code 齐全，默认权限模式正确（off/ask/auto 由 requiresConfirm 推导）', async () => {
  const res = await inject('GET', '/tools/center');
  assert.equal(res.statusCode, 200, res.body);
  const data = res.json() as {
    tools: {
      kind: string;
      name: string;
      description: string;
      requiresConfirm: boolean;
      mode: string;
      defaultMode: string;
      serverId: string | null;
      serverName?: string;
    }[];
    permissions: Record<string, string>;
  };
  assert.deepEqual(data.permissions, {});
  const byKey = new Map(data.tools.map((t) => [`${t.kind}:${t.name}`, t]));

  // 内置：只读/查询类默认 auto
  assert.equal(byKey.get('builtin:web_search')?.mode, 'auto');
  assert.equal(byKey.get('builtin:web_search')?.defaultMode, 'auto');
  assert.equal(byKey.get('builtin:web_fetch')?.mode, 'auto');
  assert.equal(byKey.get('builtin:web_fetch')?.defaultMode, 'auto');
  // 内置：需要确认的工具默认 ask（adjust_ui 特判已由通用 ask 覆盖）
  assert.equal(byKey.get('builtin:adjust_ui')?.mode, 'ask');
  assert.equal(byKey.get('builtin:adjust_ui')?.defaultMode, 'ask');
  assert.equal(byKey.get('builtin:memo_update')?.mode, 'ask');
  assert.equal(byKey.get('builtin:memo_update')?.defaultMode, 'ask');
  // 注：registry 里 send_gift / incoming_call / invite_ticket 的 requiresConfirm=false，
  // 按契约 §1.1 默认规则 => auto（非 ask）；它们各有既有用户确认点（礼物盒/接不接/开不开船），
  // 用户仍可在能力与权限里手动改成「先问我」或「关闭」。
  for (const name of ['send_gift', 'incoming_call', 'invite_ticket']) {
    assert.equal(byKey.get(`builtin:${name}`)?.mode, 'auto', `${name} 默认应为 auto`);
    assert.equal(byKey.get(`builtin:${name}`)?.defaultMode, 'auto', `${name} defaultMode 应为 auto`);
  }

  // 编程工具：读类 auto，写/命令类 ask
  assert.equal(byKey.get('code:read_file')?.mode, 'auto');
  assert.equal(byKey.get('code:read_file')?.defaultMode, 'auto');
  assert.equal(byKey.get('code:list_dir')?.mode, 'auto');
  assert.equal(byKey.get('code:write_file')?.mode, 'ask');
  assert.equal(byKey.get('code:write_file')?.defaultMode, 'ask');
  assert.equal(byKey.get('code:run_command')?.mode, 'ask');
  assert.equal(byKey.get('code:git_commit')?.mode, 'ask');

  // serverId：builtin/code 为 null
  assert.equal(byKey.get('builtin:web_search')?.serverId, null);
  assert.equal(byKey.get('code:read_file')?.serverId, null);
  // 每项都有 description
  assert.ok(String(byKey.get('builtin:web_search')?.description ?? '').length > 0);

  // 顺序：builtin → code → mcp
  const kinds = data.tools.map((t) => t.kind);
  const lastBuiltin = kinds.lastIndexOf('builtin');
  const firstCode = kinds.indexOf('code');
  const lastCode = kinds.lastIndexOf('code');
  assert.ok(lastBuiltin >= 0, '应含 builtin 工具');
  assert.ok(firstCode > lastBuiltin, `builtin 应在 code 之前：${kinds.join(',')}`);
  const firstMcp = kinds.indexOf('mcp');
  if (firstMcp >= 0) assert.ok(firstMcp > lastCode, `mcp 应在 code 之后：${kinds.join(',')}`);
});

/* ============================== 2. PUT /tools/permissions ============================== */

test('PUT /tools/permissions：off 后 center/tools 同步；非法 key/mode → 400；mcp 前缀 key 也接受', async () => {
  // 关掉 builtin:web_search
  const r1 = await inject('PUT', '/tools/permissions', { key: 'builtin:web_search', mode: 'off' });
  assert.equal(r1.statusCode, 200, r1.body);
  // M9：PUT 返回新增 preset:'custom'（旧字段 permissions 不变）
  assert.deepEqual(r1.json(), { permissions: { 'builtin:web_search': 'off' }, preset: 'custom' });

  // center 同步
  const center = (await inject('GET', '/tools/center')).json() as any;
  assert.deepEqual(center.permissions, { 'builtin:web_search': 'off' });
  const cWs = center.tools.find((t: any) => t.kind === 'builtin' && t.name === 'web_search');
  assert.equal(cWs.mode, 'off');
  assert.equal(cWs.defaultMode, 'auto');

  // 旧 /tools 同步：off → allowed=false；未 off 的 auto 工具 allowed=true
  const tools = (await inject('GET', '/tools')).json() as any;
  const tWs = tools.tools.find((t: any) => t.kind === 'builtin' && t.name === 'web_search');
  assert.equal(tWs.mode, 'off');
  assert.equal(tWs.defaultMode, 'auto');
  assert.equal(tWs.allowed, false);
  const tFetch = tools.tools.find((t: any) => t.kind === 'builtin' && t.name === 'web_fetch');
  assert.equal(tFetch.mode, 'auto');
  assert.equal(tFetch.allowed, true);
  // 旧字段仍在
  assert.equal(typeof tFetch.requiresConfirm, 'boolean');
  assert.equal(tFetch.serverId, null);

  // 非法 key → 400
  for (const key of ['web_search', 'builtin:', 'builtin:bad name', 'mcp::x', 'foo:bar', 'code:a:b']) {
    const r = await inject('PUT', '/tools/permissions', { key, mode: 'off' });
    assert.equal(r.statusCode, 400, `key=${key} 应 400：${r.body}`);
    assert.equal(r.json().code, 'invalid_request');
    assert.ok(String(r.json().message ?? '').length > 0);
  }
  // 格式合法但内置工具不存在 → 400（2026-12-19 加严）
  {
    const r = await inject('PUT', '/tools/permissions', { key: 'builtin:no_such_tool', mode: 'auto' });
    assert.equal(r.statusCode, 400, `未知内置工具应 400：${r.body}`);
    assert.equal(r.json().code, 'invalid_request');
  }
  // 非法 mode → 400
  for (const mode of ['always', 'AUTO', '', undefined]) {
    const r = await inject('PUT', '/tools/permissions', { key: 'builtin:web_search', mode });
    assert.equal(r.statusCode, 400, `mode=${String(mode)} 应 400：${r.body}`);
    assert.equal(r.json().code, 'invalid_request');
  }
  // 缺 key → 400
  const noKey = await inject('PUT', '/tools/permissions', { mode: 'off' });
  assert.equal(noKey.statusCode, 400, noKey.body);
  assert.equal(noKey.json().code, 'invalid_request');

  // mcp: 前缀 key 也接受（不要求 MCP server 已连接）
  const mcp = await inject('PUT', '/tools/permissions', { key: 'mcp:srv1:do_thing', mode: 'ask' });
  assert.equal(mcp.statusCode, 200, mcp.body);
  assert.equal(mcp.json().permissions['mcp:srv1:do_thing'], 'ask');
  // code: 前缀 key 接受
  const code = await inject('PUT', '/tools/permissions', { key: 'code:write_file', mode: 'off' });
  assert.equal(code.statusCode, 200, code.body);
  assert.equal(code.json().permissions['code:write_file'], 'off');

  // 改回 auto → allowed 恢复 true
  const r2 = await inject('PUT', '/tools/permissions', { key: 'builtin:web_search', mode: 'auto' });
  assert.equal(r2.statusCode, 200, r2.body);
  assert.equal(r2.json().permissions['builtin:web_search'], 'auto');
  const tools2 = (await inject('GET', '/tools')).json() as any;
  assert.equal(tools2.tools.find((t: any) => t.kind === 'builtin' && t.name === 'web_search').allowed, true);
});

/* ============================== 3. POST /tools/run ============================== */

test('POST /tools/run：off → 403 tool_disabled；ask 未确认 → 409；auto → 200；ask + confirm:true → 200', async () => {
  // off：403 tool_disabled，不执行、不落库
  const putOff = await inject('PUT', '/tools/permissions', { key: 'builtin:web_search', mode: 'off' });
  assert.equal(putOff.statusCode, 200, putOff.body);
  const off = await inject('POST', '/tools/run', { name: 'web_search', arguments: { query: '今天新闻' } });
  assert.equal(off.statusCode, 403, off.body);
  assert.equal(off.json().code, 'tool_disabled');
  assert.match(off.json().message, /web_search/);
  assert.match(off.json().message, /已关闭/);
  assert.equal(db.select().from(toolCalls).all().length, 0);

  // ask：adjust_ui 默认 ask，不传 confirm → 409 needs_confirm；不执行、不落库
  const ask = await inject('POST', '/tools/run', { name: 'adjust_ui', arguments: { theme: 'dark' } });
  assert.equal(ask.statusCode, 409, ask.body);
  assert.equal(ask.json().code, 'needs_confirm');
  assert.equal(db.select().from(toolCalls).all().length, 0);
  assert.equal(getSettingValue('ui.ai.preset', null), null, '未确认时不应写入外观');

  // ask + confirm:true：用户已确认 → 执行 + 落库
  const confirmed = await inject('POST', '/tools/run', {
    name: 'adjust_ui',
    arguments: { theme: 'dark' },
    confirm: true,
  });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  assert.equal(confirmed.json().ok, true);
  assert.match(String(confirmed.json().result), /已调整界面/);
  assert.equal((getSettingValue<any>('ui.ai.preset', null) as any)?.theme, 'dark');
  const afterConfirmed = db.select().from(toolCalls).all();
  assert.equal(afterConfirmed.length, 1);
  assert.equal(afterConfirmed[0].toolName, 'adjust_ui');
  assert.equal(afterConfirmed[0].kind, 'builtin');
  assert.equal(afterConfirmed[0].status, 'success');

  // auto：set_partner_remark 默认 auto，无需 confirm 直接 200
  const auto = await inject('POST', '/tools/run', {
    name: 'set_partner_remark',
    arguments: { remark: '小蓝莓' },
  });
  assert.equal(auto.statusCode, 200, auto.body);
  assert.equal(auto.json().ok, true);
  assert.equal(getSettingValue('profile.partnerRemark', ''), '小蓝莓');
  assert.equal(db.select().from(toolCalls).all().length, 2);
});

/* ============================== 4. 流式 chat ============================== */

test('chat/stream focus：focus:true 注入专注模式；无 focus 不注入；focus+continue 同时含继续写且专注在前', async () => {
  // focus:true
  mockStreamText = '好的，我来整理。';
  const r1 = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '帮我整理一下今天的任务' }],
    focus: true,
    rag: false,
    longChat: false,
  });
  assert.equal(r1.statusCode, 200, r1.body);
  let reqs = chatStreamRequests();
  assert.equal(reqs.length, 1, `focus:true 应只调一次聊天模型，实际 ${reqs.length}`);
  let sys = String(reqs[0].body.messages[0]?.content ?? '');
  assert.match(sys, /【专注模式/);
  assert.match(sys, /做事优先/);
  assert.match(sys, /少寒暄少撒娇/);
  // 提示只进 system，不进流式输出
  assert.equal(r1.body.includes('【专注模式'), false, '专注提示不应出现在 SSE 输出');

  // 不带 focus
  mockRequests = [];
  mockStreamText = '嗯。';
  const r2 = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '在吗' }],
    rag: false,
    longChat: false,
  });
  assert.equal(r2.statusCode, 200, r2.body);
  reqs = chatStreamRequests();
  assert.equal(reqs.length, 1);
  sys = String(reqs[0].body.messages[0]?.content ?? '');
  assert.equal(sys.includes('【专注模式'), false, '不带 focus 不应出现专注提示');

  // focus + continue：同时含【继续写】；专注在【继续写】之前；【继续写】仍在最末尾
  mockRequests = [];
  mockStreamText = '继续写下去。';
  const r3 = await inject('POST', '/chat/stream', {
    messages: [
      { role: 'user', content: '后来呢？' },
      { role: 'assistant', content: '我们在便利店门口躲雨。' },
    ],
    intent: 'continue',
    focus: true,
    rag: false,
    longChat: false,
  });
  assert.equal(r3.statusCode, 200, r3.body);
  reqs = chatStreamRequests();
  assert.equal(reqs.length, 1);
  sys = String(reqs[0].body.messages[0]?.content ?? '');
  assert.match(sys, /【专注模式/);
  assert.match(sys, /【继续写】/);
  assert.ok(sys.indexOf('【专注模式') < sys.indexOf('【继续写】'), '专注提示应在【继续写】之前');
  assert.ok(sys.lastIndexOf('【继续写】') > sys.length - 500, '【继续写】仍应位于 systemPrompt 末尾');
});

test('chat/stream 工具过滤：off 的 builtin/code 不暴露给模型；longChat:false 不挂任何工具', async () => {
  // 关掉一个 builtin（web_search）和一个 code（write_file）
  const p1 = await inject('PUT', '/tools/permissions', { key: 'builtin:web_search', mode: 'off' });
  assert.equal(p1.statusCode, 200, p1.body);
  const p2 = await inject('PUT', '/tools/permissions', { key: 'code:write_file', mode: 'off' });
  assert.equal(p2.statusCode, 200, p2.body);

  mockStreamText = '好。';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '帮我看看项目里有什么文件' }],
    web: true,
    rag: false,
    longChat: true,
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(parseSse(res.body).some((e) => e.type === 'error'), false, res.body);
  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 1, `无工具调用时应只调一次模型，实际 ${reqs.length}`);
  const body = reqs[0].body;
  assert.ok(Array.isArray(body.tools) && body.tools.length > 0, '长对话应挂工具');
  const names: string[] = body.tools.map((t: any) => t.function?.name);
  assert.equal(names.includes('web_search'), false, 'off 的 builtin:web_search 不应暴露给模型');
  assert.equal(names.includes('web_fetch'), true, '未 off 的 web_fetch 应保留');
  assert.equal(names.includes('write_file'), false, 'off 的 code:write_file 不应暴露给模型');
  assert.equal(names.includes('read_file'), true, '未 off 的 read_file 应保留');
  assert.equal(names.includes('run_command'), true, '未 off 的 code:run_command 应保留');

  // longChat:false：短对话不挂工具（即使开了 web 且有权限配置）
  mockRequests = [];
  mockStreamText = '嗯。';
  const short = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '在吗' }],
    web: true,
    rag: false,
    longChat: false,
  });
  assert.equal(short.statusCode, 200, short.body);
  const reqs2 = chatStreamRequests();
  assert.equal(reqs2.length, 1);
  assert.equal(reqs2[0].body.tools, undefined, 'longChat:false 时请求不应带 tools');
});

test('chat/stream ask 确认流（allow）：adjust_ui 弹 needs_confirm，确认后执行+落库，第二轮模型收到工具结果', async () => {
  mockToolCall = { name: 'adjust_ui', arguments: { theme: 'dark' } };
  mockStreamText = '搞定，界面已经切成深色了。';
  const pending = inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '帮我把界面换成深色' }],
    web: true,
    rag: false,
    longChat: true,
  });
  const confirm = await waitPendingConfirm();
  assert.equal(confirm.toolName, 'adjust_ui');
  assert.equal(typeof confirm.summary, 'string');
  // 在用户确认前：工具不应执行、不落库
  assert.equal(getSettingValue('ui.ai.preset', null), null, '确认前不应写入外观');
  assert.equal(db.select().from(toolCalls).all().length, 0);

  const allow = await inject('POST', '/agent/confirm', { confirmId: confirm.id, decision: 'allow' });
  assert.equal(allow.statusCode, 200, allow.body);
  assert.deepEqual(allow.json(), { ok: true, decision: 'allow' });

  const res = await pending;
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.equal(events.some((e) => e.type === 'error'), false, res.body);
  const need = events.find((e) => e.type === 'needs_confirm');
  assert.ok(need, 'SSE 应有 needs_confirm 事件');
  assert.equal(need.confirmId, confirm.id);
  assert.equal(need.toolName, 'adjust_ui');
  const deltas = events.filter((e) => e.type === 'delta').map((e) => e.content).join('');
  assert.equal(deltas, '搞定，界面已经切成深色了。');

  // 工具真正执行
  assert.equal((getSettingValue<any>('ui.ai.preset', null) as any)?.theme, 'dark');
  const calls = db.select().from(toolCalls).all();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].toolName, 'adjust_ui');
  assert.equal(calls[0].status, 'success');

  // 第二轮模型请求：回传 assistant.tool_calls，并带 tool 角色结果
  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 2, `应两轮模型调用，实际 ${reqs.length}`);
  assert.deepEqual((reqs[0].body.tools ?? []).map((t: any) => t.function?.name).includes('adjust_ui'), true);
  const second = reqs[1].body.messages as any[];
  const assistantTc = second.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls));
  assert.ok(assistantTc, '第二轮应回传 assistant.tool_calls');
  const toolMsg = second.find((m) => m.role === 'tool');
  assert.ok(toolMsg, '第二轮应包含 tool 角色消息');
  assert.match(String(toolMsg.content), /已调整界面|外观没有变化/);
});

test('chat/stream ask 确认流（deny）：拒绝后工具不执行、不落库，模型收到拒绝文案并继续回复', async () => {
  mockToolCall = { name: 'adjust_ui', arguments: { theme: 'dark' } };
  mockStreamText = '好的，那就不改界面了。';
  const pending = inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '帮我把界面换成深色' }],
    web: true,
    rag: false,
    longChat: true,
  });
  const confirm = await waitPendingConfirm();
  assert.equal(confirm.toolName, 'adjust_ui');
  const deny = await inject('POST', '/agent/confirm', { confirmId: confirm.id, decision: 'deny' });
  assert.equal(deny.statusCode, 200, deny.body);
  assert.deepEqual(deny.json(), { ok: true, decision: 'deny' });

  const res = await pending;
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.equal(events.some((e) => e.type === 'error'), false, res.body);
  // 拒绝后：外观不变、不落调用记录
  assert.equal(getSettingValue('ui.ai.preset', null), null, '拒绝后不应写入外观');
  assert.equal(db.select().from(toolCalls).all().length, 0, '拒绝后不应落调用记录');

  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 2, `拒绝后仍应把拒绝结果回给模型，实际 ${reqs.length}`);
  const toolMsg = (reqs[1].body.messages as any[]).find((m) => m.role === 'tool');
  assert.ok(toolMsg, '第二轮应包含 tool 角色消息');
  assert.match(String(toolMsg.content), /拒绝/);
  const deltas = events.filter((e) => e.type === 'delta').map((e) => e.content).join('');
  assert.equal(deltas, '好的，那就不改界面了。');
});

test('chat/stream 强行调用 off 工具：不执行、不落库，模型收到「已被关闭」', async () => {
  const putOff = await inject('PUT', '/tools/permissions', { key: 'builtin:web_search', mode: 'off' });
  assert.equal(putOff.statusCode, 200, putOff.body);
  mockToolCall = { name: 'web_search', arguments: { query: '今天的新闻' } };
  mockStreamText = '这个工具现在用不了，我换个方式。';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '帮我搜一下今天的新闻' }],
    web: true,
    rag: false,
    longChat: true,
  });
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.equal(events.some((e) => e.type === 'error'), false, res.body);
  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 2, `off 工具被强行调用后仍应把结果回给模型，实际 ${reqs.length}`);
  const firstNames: string[] = (reqs[0].body.tools ?? []).map((t: any) => t.function?.name);
  assert.equal(firstNames.includes('web_search'), false, 'off 工具不应出现在 tools 列表');
  const toolMsg = (reqs[1].body.messages as any[]).find((m) => m.role === 'tool');
  assert.ok(toolMsg, '第二轮应包含 tool 角色消息');
  assert.match(String(toolMsg.content), /已被关闭/);
  assert.match(String(toolMsg.content), /web_search/);
  assert.equal(db.select().from(toolCalls).all().length, 0, 'off 工具不应落调用记录');
  const deltas = events.filter((e) => e.type === 'delta').map((e) => e.content).join('');
  assert.equal(deltas, '这个工具现在用不了，我换个方式。');
});

/* ============================== 5. GET /tool-calls ============================== */

test('GET /tool-calls：date 过滤 + 当日摘要 + limit + 旧 {calls} 兼容 + 非法 date 400', async () => {
  // 真实跑一次 auto 工具（写入 tool_calls）
  const run = await inject('POST', '/tools/run', {
    name: 'set_partner_remark',
    arguments: { remark: '小蓝莓' },
  });
  assert.equal(run.statusCode, 200, run.body);

  const nowD = new Date();
  const todayStart = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate()).getTime();
  const yesterdayStart = todayStart - 24 * 3600 * 1000;
  // 插入时间落在今天且彼此间隔确定；取「当前时间 + 60s」并钳制在当天内，避免与真实调用的毫秒级先后不确定
  const base = Math.min(todayStart + 86_300_000, Math.max(Date.now(), todayStart) + 60_000);
  const insertCall = (over: {
    id: string;
    kind: string;
    toolName: string;
    status: string;
    createdAt: number;
    result?: string;
  }) => {
    db.insert(toolCalls)
      .values({
        id: over.id,
        kind: over.kind,
        serverId: null,
        toolName: over.toolName,
        arguments: '{}',
        result: over.result ?? 'ok',
        status: over.status,
        latencyMs: 5,
        conversationId: null,
        agentTaskId: null,
        createdAt: over.createdAt,
        updatedAt: over.createdAt,
      })
      .run();
  };
  insertCall({ id: 'tc_err_1', kind: 'builtin', toolName: 'web_search', status: 'error', createdAt: base - 2000, result: '超时' });
  insertCall({ id: 'tc_ok_2', kind: 'builtin', toolName: 'web_search', status: 'success', createdAt: base - 1000 });
  insertCall({ id: 'tc_ok_3', kind: 'builtin', toolName: 'memo_add', status: 'success', createdAt: base });
  insertCall({ id: 'tc_y_1', kind: 'code', toolName: 'read_file', status: 'success', createdAt: yesterdayStart + 3600_000 });

  const today = localDateStr(nowD);

  // 今日 + limit=2：calls 受 limit 限制；summary 固定统计当天全部 4 条（不受 limit 影响）
  const r1 = await inject('GET', '/tool-calls?date=today&limit=2');
  assert.equal(r1.statusCode, 200, r1.body);
  const d1 = r1.json() as any;
  assert.equal(d1.calls.length, 2, 'limit=2 应只返回 2 条');
  // 期望顺序：DB 里今天所有记录 createdAt desc 取前 2（避免与真实调用毫秒级先后耦合）
  const todayRows = db.select().from(toolCalls).all().filter((r) => r.createdAt >= todayStart && r.createdAt < todayStart + 86_400_000);
  const expectedTop2 = todayRows.sort((a, b) => b.createdAt - a.createdAt).slice(0, 2).map((r) => r.id);
  assert.deepEqual(d1.calls.map((c: any) => c.id), expectedTop2, 'calls 应按 createdAt desc 且受 limit 限制');
  // 新字段：参数/结果按旧形状返回
  assert.equal(typeof d1.calls[0].toolName, 'string');
  assert.equal(typeof d1.calls[0].createdAt, 'number');
  assert.equal(d1.summary.date, today);
  assert.equal(d1.summary.total, 4, '今日摘要应统计全部 4 条（含真实调用）');
  assert.equal(d1.summary.success, 3);
  assert.equal(d1.summary.error, 1);
  const byTool = d1.summary.byTool as { toolName: string; kind: string; count: number; success: number; error: number }[];
  assert.equal(byTool[0].toolName, 'web_search', 'byTool 按 count desc，web_search 应为第一');
  assert.equal(byTool[0].kind, 'builtin');
  assert.equal(byTool[0].count, 2);
  assert.equal(byTool[0].success, 1);
  assert.equal(byTool[0].error, 1);
  assert.deepEqual(byTool.map((x) => x.toolName).sort(), ['memo_add', 'set_partner_remark', 'web_search']);
  assert.equal(byTool.find((x) => x.toolName === 'set_partner_remark')?.count, 1);
  assert.equal(byTool.find((x) => x.toolName === 'memo_add')?.count, 1);
  // 按 count desc 排序校验
  for (let i = 1; i < byTool.length; i += 1) assert.ok(byTool[i - 1].count >= byTool[i].count, 'byTool 应按 count desc');

  // 昨天：只有 read_file
  const ymd = localDateStr(new Date(yesterdayStart));
  const r2 = await inject('GET', `/tool-calls?date=${ymd}`);
  assert.equal(r2.statusCode, 200, r2.body);
  const d2 = r2.json() as any;
  assert.deepEqual(d2.calls.map((c: any) => c.toolName), ['read_file']);
  assert.equal(d2.summary.date, ymd);
  assert.equal(d2.summary.total, 1);
  assert.equal(d2.summary.success, 1);
  assert.equal(d2.summary.error, 0);
  assert.deepEqual(d2.summary.byTool, [{ toolName: 'read_file', kind: 'code', count: 1, success: 1, error: 0 }]);

  // 旧形状兼容：不带 date → calls 为全局最近 limit 条（含昨天那条）；summary 仍按今天
  const r3 = await inject('GET', '/tool-calls');
  assert.equal(r3.statusCode, 200, r3.body);
  const d3 = r3.json() as any;
  assert.equal(d3.calls.length, 5, '不带 date 应返回全局最近 5 条（含昨天）');
  assert.equal(d3.summary.date, today);
  assert.equal(d3.summary.total, 4);
  const ids = d3.calls.map((c: any) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  // 全局最近顺序：desc
  for (let i = 1; i < d3.calls.length; i += 1) {
    assert.ok(d3.calls[i - 1].createdAt >= d3.calls[i].createdAt, 'calls 应按 createdAt desc');
  }

  // limit 钳制：limit=1000 → 当天仍 4 条；limit=0 → 至少 1 条
  const r4 = await inject('GET', '/tool-calls?date=today&limit=1000');
  assert.equal(r4.statusCode, 200, r4.body);
  assert.equal(r4.json().calls.length, 4);
  const r5 = await inject('GET', '/tool-calls?date=today&limit=0');
  assert.equal(r5.statusCode, 200, r5.body);
  assert.equal(r5.json().calls.length, 1);

  // 非法 date → 400 { code:'invalid_request', message:'date 需为 YYYY-MM-DD 或 today' }
  for (const bad of ['2026-13-40', 'abc', '2026/12/18']) {
    const rb = await inject('GET', `/tool-calls?date=${encodeURIComponent(bad)}`);
    assert.equal(rb.statusCode, 400, `date=${bad} 应 400：${rb.body}`);
    assert.equal(rb.json().code, 'invalid_request');
    assert.equal(rb.json().message, 'date 需为 YYYY-MM-DD 或 today');
  }
});
