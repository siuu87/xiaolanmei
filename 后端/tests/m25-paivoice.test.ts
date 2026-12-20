// 语音通话 adapter（PaiVoice ↔ DeepSeek / MiniMax 链路，2026-12-20）离线单测：
//   - 不联网：用本机 mock HTTP 模拟 OpenAI 兼容 /chat/completions；
//   - /api/paivoice/status：同源 wss + token 下发、探活字段；
//   - /api/paivoice/turn：Bearer 鉴权、空 transcript、提示词（人设+语音通话约束）、多轮上下文、观察画面、清洗、LLM 失败兜底；
//   - /api/paivoice/event：call_end 清历史；/api/paivoice/reset 清历史。
import './_setup.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Fastify from 'fastify';

const mock = {
  reply: '**嗯嗯**，我在听呢。\n- 你慢慢说',
  fail: false,
  reqs: [] as { url: string; auth: string; body: Record<string, unknown> }[],
};

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const entry = { url: req.url ?? '', auth: String(req.headers.authorization ?? ''), body: {} as Record<string, unknown> };
    try {
      entry.body = JSON.parse(raw || '{}');
    } catch {
      entry.body = {};
    }
    mock.reqs.push(entry);
    if (mock.fail) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'mock llm down' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-mock',
        object: 'chat.completion',
        model: 'mock-deepseek',
        choices: [{ index: 0, message: { role: 'assistant', content: mock.reply }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 },
      }),
    );
  });
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const addr = server.address() as { port: number };

// env.ts 在首次 import 时读取 process.env，所以先设环境再动态 import 路由模块。
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${addr.port}/v1`;
process.env.OPENAI_API_KEY = 'sk-mock-llm';
process.env.DEFAULT_MODEL = 'mock-deepseek';
process.env.PAIVOICE_ADAPTER_TOKEN = 'pv-adapter-test';
process.env.PAIVOICE_TOKEN = 'pv-ws-token';
process.env.PAIVOICE_WS_URL = 'ws://127.0.0.1:1';
process.env.PAIVOICE_WS_PUBLIC = 'wss://www.callisto1013.homes/pv-ws/';

const { cleanVoiceReply, paivoiceRoutes } = await import('../src/routes/paivoice.js');
const { initDatabase } = await import('../src/db/client.js');

const AUTH = { authorization: 'Bearer pv-adapter-test' };

test('m25-paivoice: cleanVoiceReply 去 Markdown / 思维链 / 截断', () => {
  assert.equal(cleanVoiceReply('**嗯**，我在听呢。'), '嗯，我在听呢。');
  assert.equal(cleanVoiceReply('<think>想一下</think>好的呀。'), '好的呀。');
  assert.equal(cleanVoiceReply('第一句。\n- 第二句\n- 第三句'), '第一句。\n第二句\n第三句');
  assert.equal(cleanVoiceReply('  `code`  # 标题  '), 'code 标题');
  const long = cleanVoiceReply('好的呀。'.repeat(120));
  assert.ok(long.length <= 221, `截断到 220 左右（实际 ${long.length}）`);
  assert.equal(cleanVoiceReply(''), '');
});

test('m25-paivoice: /api/paivoice/status 下发同源 wss + token', async () => {
  const app = Fastify({ logger: false });
  try {
    await app.register(paivoiceRoutes, { prefix: '/api' });
    await app.ready();
    const res = await app.inject({ method: 'GET', url: '/api/paivoice/status' });
    assert.equal(res.statusCode, 200);
    const d = res.json();
    assert.equal(d.configured, true);
    assert.equal(d.sameOrigin, true);
    assert.equal(d.wsUrl, 'wss://www.callisto1013.homes/pv-ws?token=pv-ws-token');
    assert.equal(d.host, '127.0.0.1');
    assert.equal(d.port, 1);
    assert.equal(d.up, false);
  } finally {
    await app.close();
  }
});

test('m25-paivoice: /api/paivoice/turn 鉴权、上下文、观察画面、清洗、兜底', async () => {
  initDatabase();
  const app = Fastify({ logger: false });
  try {
    await app.register(paivoiceRoutes, { prefix: '/api' });
    await app.ready();

    // 鉴权
    const noAuth = await app.inject({ method: 'POST', url: '/api/paivoice/turn', payload: { transcript: '你好' } });
    assert.equal(noAuth.statusCode, 401);
    const wrongAuth = await app.inject({ method: 'POST', url: '/api/paivoice/turn', headers: { authorization: 'Bearer nope' }, payload: { transcript: '你好' } });
    assert.equal(wrongAuth.statusCode, 401);
    const noAuthEvent = await app.inject({ method: 'POST', url: '/api/paivoice/event', payload: { type: 'call_end' } });
    assert.equal(noAuthEvent.statusCode, 401);
    // 空 transcript
    const empty = await app.inject({ method: 'POST', url: '/api/paivoice/turn', headers: AUTH, payload: { transcript: '   ' } });
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.json().error, 'empty_transcript');

    // 第一轮：真实（mock）LLM 回复；清洗 Markdown
    mock.reqs.length = 0;
    const r1 = await app.inject({ method: 'POST', url: '/api/paivoice/turn', headers: AUTH, payload: { call_session_id: 'call-test-1', transcript: '今天天气怎么样呀？' } });
    assert.equal(r1.statusCode, 200, r1.body);
    assert.equal(r1.json().reply, '嗯嗯，我在听呢。\n你慢慢说');
    assert.equal(mock.reqs.length, 1);
    const req1 = mock.reqs[0];
    assert.equal(req1.url, '/v1/chat/completions');
    assert.equal(req1.auth, 'Bearer sk-mock-llm');
    assert.equal(req1.body.model, 'mock-deepseek');
    assert.equal(req1.body.max_tokens, 280);
    const msgs1 = req1.body.messages as { role: string; content: string }[];
    assert.equal(msgs1[0].role, 'system');
    assert.ok(msgs1[0].content.includes('语音通话模式'), '系统提示带语音通话约束');
    assert.ok(!msgs1[0].content.includes('Markdown 表格'), '只是追加约束，不是替换人设');
    assert.equal(msgs1.length, 2);
    assert.deepEqual(msgs1[1], { role: 'user', content: '今天天气怎么样呀？' });
    assert.ok(!JSON.stringify(msgs1).includes('pv-adapter-test'), '不把 adapter token 拼进提示词');

    // 第二轮：同一通电话 → 带上历史 + 观察画面
    mock.reqs.length = 0;
    const r2 = await app.inject({
      method: 'POST',
      url: '/api/paivoice/turn',
      headers: AUTH,
      payload: { call_session_id: 'call-test-1', transcript: '那我要穿外套吗？', observation: '窗外的天灰蒙蒙的，风把树吹得直晃' },
    });
    assert.equal(r2.statusCode, 200, r2.body);
    const msgs2 = mock.reqs[0].body.messages as { role: string; content: string }[];
    assert.equal(msgs2.length, 4);
    assert.deepEqual(msgs2[1], { role: 'user', content: '今天天气怎么样呀？' });
    assert.deepEqual(msgs2[2], { role: 'assistant', content: '嗯嗯，我在听呢。\n你慢慢说' });
    assert.equal(msgs2[3].role, 'user');
    assert.ok(msgs2[3].content.startsWith('那我要穿外套吗？'));
    assert.ok(msgs2[3].content.includes('【此刻画面】窗外的天灰蒙蒙的，风把树吹得直晃'));

    // 另一通电话互不串上下文
    mock.reqs.length = 0;
    await app.inject({ method: 'POST', url: '/api/paivoice/turn', headers: AUTH, payload: { call_session_id: 'call-test-2', transcript: '喂喂喂' } });
    const msgsOther = mock.reqs[0].body.messages as { role: string; content: string }[];
    assert.equal(msgsOther.length, 2);

    // call_end 清掉该通电话的历史
    const ev = await app.inject({ method: 'POST', url: '/api/paivoice/event', headers: AUTH, payload: { type: 'call_end', call_session_id: 'call-test-1' } });
    assert.equal(ev.statusCode, 200);
    assert.equal(ev.json().ok, true);
    mock.reqs.length = 0;
    await app.inject({ method: 'POST', url: '/api/paivoice/turn', headers: AUTH, payload: { call_session_id: 'call-test-1', transcript: '又是我' } });
    assert.equal((mock.reqs[0].body.messages as unknown[]).length, 2, 'call_end 后上下文清空');

    // LLM 失败 → 200 + 兜底话术（侧车照常合成，不会把整通电话打断）
    mock.fail = true;
    const rf = await app.inject({ method: 'POST', url: '/api/paivoice/turn', headers: AUTH, payload: { call_session_id: 'call-test-3', transcript: '你在吗' } });
    mock.fail = false;
    assert.equal(rf.statusCode, 200);
    assert.equal(rf.json().reply, '我这边刚刚没接上，你再跟我说一遍好吗？');

    // reset 清空全部通话上下文
    const reset = await app.inject({ method: 'POST', url: '/api/paivoice/reset', headers: AUTH, payload: {} });
    assert.equal(reset.statusCode, 200);
    mock.reqs.length = 0;
    await app.inject({ method: 'POST', url: '/api/paivoice/turn', headers: AUTH, payload: { call_session_id: 'call-test-2', transcript: '还在吗' } });
    assert.equal((mock.reqs[0].body.messages as unknown[]).length, 2, 'reset 后不带上旧历史');
  } finally {
    await app.close();
  }
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));
