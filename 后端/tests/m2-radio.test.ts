// M2-BE（2026-12-17）电台可用化后端回归：
//   - POST /radio/turn：topic 进 prompt、stationId/model 覆盖、失败重试 1 次、全失败 source='local' + error 中文原因、story 台不调模型
//   - POST /radio/tts + GET /radio/files/:name：Windows OneCore 离线 TTS、缓存命中、空文本 400、非法/不存在 404
//   - POST /radio/episodes/turn：小剧场旁白逐段 TTS → 拼 wav → 追加同 episode 不新增行 → sleep_audio 列表可见
// 独立临时库（tests/_setup.ts 把 DATABASE_PATH 指到系统临时目录，data 目录随之为临时目录，不碰真 data/）；
// 模型用本地 mock HTTP；TTS 走本机真实 OneCore（Windows 才有；非 Windows 环境本文件相关用例会失败，属预期）。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase } from '../src/db/client.js';
import { radioAssets, sleepAudio, stations } from '../src/db/schema.js';
import { radioRoutes } from '../src/routes/radio.js';
import { sleepAudioRoutes } from '../src/routes/sleepAudio.js';
import { setSetting } from '../src/routes/settings.js';
import { parseWav } from '../src/radio/tts.js';

/* ------------------------------ mock 模型服务 ------------------------------ */

let failCount = 0; // >0 时先回 500（并减一），用来模拟模型抖动 / 挂掉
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
  });
});

/* ------------------------------ 脚手架 ------------------------------ */

let app: FastifyInstance;

function inject(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

function reset(): void {
  db.delete(radioAssets).run();
  db.delete(sleepAudio).run();
  db.delete(stations).run();
  failCount = 0;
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
  await app.register(radioRoutes, { prefix: '/api' });
  await app.register(sleepAudioRoutes, { prefix: '/api' });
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
  // 临时数据目录（DATABASE_PATH 同目录）里的本轮测试产物：TTS 缓存与小剧场 wav
  for (const dir of ['radio-audio', 'sleep-audio']) {
    try {
      fs.rmSync(path.join(os.tmpdir(), dir), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

/* ------------------------------ /radio/turn ------------------------------ */

test('/radio/turn：topic 进 prompt，成功时 source=llm 且不带 error', async () => {
  mockContent = '今晚的雨声很好听。\n晚安。';
  const r = await inject('POST', '/api/radio/turn', {
    channel: 'talk',
    topic: '雨夜和热可可',
    note: '别太吵',
  });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.channel, 'talk');
  assert.equal(body.source, 'llm');
  assert.equal('error' in body, false, '成功响应不应带 error 字段');
  assert.match(body.script, /今晚的雨声/);
  assert.ok(Array.isArray(body.segments) && body.segments.some((s: any) => s.type === 'speak'));

  assert.equal(mockRequests.length, 1);
  const req = mockRequests[0];
  assert.equal(req.body.model, 'mock-model');
  const sys = req.body.messages.find((m: any) => m.role === 'system');
  const user = req.body.messages.find((m: any) => m.role === 'user');
  assert.match(sys.content, /深夜电台/);
  assert.match(user.content, /TA 今晚想听：雨夜和热可可/);
  assert.match(user.content, /不要提「话题」二字/);
  // 纸条仍然照常进上下文
  assert.match(user.content, /别太吵/);
});

test('/radio/turn：stationId 用站子的地址与模型，model 可临时覆盖', async () => {
  const ts = Date.now();
  db.insert(stations)
    .values({
      id: 'st-radio',
      name: '电台测试站',
      baseUrl: mockBase,
      apiKey: 'sk-test',
      models: JSON.stringify(['station-model']),
      enabled: true,
      isDefault: false,
      sortOrder: 0,
      createdAt: ts,
      updatedAt: ts,
    })
    .run();

  mockContent = '站子模型在说话。';
  let r = await inject('POST', '/api/radio/turn', { channel: 'pillow', stationId: 'st-radio' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().source, 'llm');
  assert.equal(mockRequests.length, 1);
  assert.equal(mockRequests[0].body.model, 'station-model');
  assert.equal(mockRequests[0].url, '/v1/chat/completions');

  // body.model 优先于站子的首个模型
  mockRequests = [];
  r = await inject('POST', '/api/radio/turn', {
    channel: 'pillow',
    stationId: 'st-radio',
    model: 'override-model',
  });
  assert.equal(r.json().source, 'llm');
  assert.equal(mockRequests[0].body.model, 'override-model');
});

test('/radio/turn：模型抖动时重试（第一次失败第二次成功 → llm）', async () => {
  mockContent = '重试之后才说出口的话。';
  failCount = 1;
  const r = await inject('POST', '/api/radio/turn', { channel: 'talk' });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.source, 'llm');
  assert.equal('error' in body, false);
  assert.match(body.script, /重试之后/);
  assert.equal(mockRequests.length, 2);
});

test('/radio/turn：第一次全挂（适配器内重试耗尽）后外层再试一次 → 第 4 次成功', async () => {
  mockContent = '第二次机会说的话。';
  failCount = 3; // 适配器最多 3 次尝试：3 次 500 后本轮失败 → 外层再试 1 次（第 4 个请求）成功
  const r = await inject('POST', '/api/radio/turn', { channel: 'talk' });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.source, 'llm');
  assert.match(body.script, /第二次机会/);
  assert.equal(mockRequests.length, 4);
});

test('/radio/turn：全部失败 → 本地稿 + source=local + 可读中文 error', async () => {
  failCount = 999;
  const r = await inject('POST', '/api/radio/turn', { channel: 'talk', note: '今天有点累' });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.source, 'local');
  assert.equal(typeof body.error, 'string');
  assert.ok(body.error.length > 0, 'error 不能为空');
  assert.match(body.error, /模型服务错误 \(500\)/);
  assert.match(body.script, /灯关了吗/); // talk 台本地兜底稿
  assert.ok(Array.isArray(body.segments) && body.segments.length > 0);
  assert.equal(mockRequests.length, 6); // 2 轮 × 适配器 3 次尝试
});

test('/radio/turn：story 台直接读原文，不调模型、不带 error', async () => {
  mockContent = '不应该被请求到。';
  failCount = 999;
  const r = await inject('POST', '/api/radio/turn', {
    channel: 'story',
    chapterText: '  第一章 雨夜\n\n他推开门。  ',
  });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.source, 'local');
  assert.equal(body.script, '第一章 雨夜\n\n他推开门。');
  assert.equal('error' in body, false);
  assert.equal(mockRequests.length, 0);
  assert.ok(body.segments.some((s: any) => s.type === 'speak'));
});

/* ------------------------------ /radio/tts + files ------------------------------ */

test('/radio/tts：合成 wav、可回读、同文本缓存命中、空文本 400', async () => {
  const r1 = await inject('POST', '/api/radio/tts', { text: '晚安，小蓝莓。' });
  assert.equal(r1.statusCode, 200);
  const tts1 = r1.json();
  assert.match(tts1.url, /^\/api\/radio\/files\/[a-f0-9]{40}\.wav$/);
  assert.equal(tts1.voice, 'kangkang');
  assert.equal(tts1.cached, false);

  // 回读：audio/wav + RIFF 头 + 有实际音频数据
  const file = await inject('GET', tts1.url);
  assert.equal(file.statusCode, 200);
  assert.match(String(file.headers['content-type']), /audio\/wav/);
  const raw = file.rawPayload;
  assert.ok(raw.length > 1000, `wav 太小：${raw.length}`);
  assert.equal(raw.toString('ascii', 0, 4), 'RIFF');
  assert.equal(raw.toString('ascii', 8, 12), 'WAVE');

  // 同文本再合成 → 命中缓存，URL 不变，不再新增合成耗时
  const r2 = await inject('POST', '/api/radio/tts', { text: '晚安，小蓝莓。' });
  assert.equal(r2.statusCode, 200);
  const tts2 = r2.json();
  assert.equal(tts2.cached, true);
  assert.equal(tts2.url, tts1.url);
  assert.equal(tts2.voice, 'kangkang');

  // 换文本 → 新文件；不认识的 voice 回退到 kangkang
  const r3 = await inject('POST', '/api/radio/tts', { text: '今晚的月亮很圆。', voice: 'nope' });
  assert.equal(r3.statusCode, 200);
  const tts3 = r3.json();
  assert.equal(tts3.cached, false);
  assert.notEqual(tts3.url, tts1.url);
  assert.equal(tts3.voice, 'kangkang');

  // 空 / 空白 / 缺失 text → 400
  for (const payload of [{ text: '   ' }, { text: '' }, {}, { text: 123 }]) {
    const bad = await inject('POST', '/api/radio/tts', payload);
    assert.equal(bad.statusCode, 400, JSON.stringify(payload));
    assert.equal(bad.json().message, 'text 必填');
  }
});

test('/radio/files/:name：不存在或非法文件名一律 404', async () => {
  const a = await inject('GET', '/api/radio/files/nope.wav');
  assert.equal(a.statusCode, 404);
  assert.equal(a.json().message, '文件不存在');

  const b = await inject('GET', `/api/radio/files/${'a'.repeat(40)}.wav`);
  assert.equal(b.statusCode, 404);
  assert.equal(b.json().message, '文件不存在');

  const c = await inject('GET', '/api/radio/files/not-a-hash.wav');
  assert.equal(c.statusCode, 404);
  assert.equal(c.json().message, '文件不存在');
});

/* ------------------------------ /radio/episodes/turn ------------------------------ */

test('/radio/episodes/turn：无 speak 段 / episodeId 非法 → 400', async () => {
  const noSpeak = await inject('POST', '/api/radio/episodes/turn', {
    episodeId: 'testep0',
    segments: [
      { type: 'song', name: '雨声' },
      { type: 'speak', text: '   ' },
      { kind: 'speak', text: '   ' },
    ],
  });
  assert.equal(noSpeak.statusCode, 400);
  assert.equal(noSpeak.json().message, '没有可存的语音段落');

  const noSeg = await inject('POST', '/api/radio/episodes/turn', { episodeId: 'testep0' });
  assert.equal(noSeg.statusCode, 400);
  assert.equal(noSeg.json().message, '没有可存的语音段落');

  const badId = await inject('POST', '/api/radio/episodes/turn', {
    episodeId: 'a b',
    segments: [{ type: 'speak', text: '晚安' }],
  });
  assert.equal(badId.statusCode, 400);
  assert.equal(badId.json().message, 'episodeId 不合法');

  const shortId = await inject('POST', '/api/radio/episodes/turn', {
    episodeId: 'ab',
    segments: [{ type: 'speak', text: '晚安' }],
  });
  assert.equal(shortId.statusCode, 400);
  assert.equal(shortId.json().message, 'episodeId 不合法');
});

test('/radio/episodes/turn：生成 wav + sleep_audio 行 + 列表可见；同 episode 再调用追加旁白仍一行', async () => {
  const epDir = path.join(os.tmpdir(), 'sleep-audio');
  for (const id of ['testep1', 'testep2']) {
    fs.rmSync(path.join(epDir, `ep-${id}.wav`), { force: true });
  }

  const r1 = await inject('POST', '/api/radio/episodes/turn', {
    episodeId: 'testep1',
    channel: 'talk',
    topic: '雨夜',
    segments: [
      { type: 'speak', text: '今晚下雨了。' },
      { type: 'song', name: '雨声' },
      { type: 'speak', text: '早点睡。' },
    ],
  });
  assert.equal(r1.statusCode, 200);
  const ep1 = r1.json();
  assert.equal(ep1.id, 'ep-testep1');
  assert.match(ep1.title, /^深夜电台 · 雨夜 · \d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(ep1.url, '/api/sleep-audio/files/ep-testep1.wav');
  assert.equal(ep1.mime, 'audio/wav');
  assert.ok(ep1.duration > 0, 'duration 应大于 0');
  assert.ok(ep1.size > 44);
  assert.equal(typeof ep1.sortOrder, 'number');

  // 落盘文件是标准 WAV：44 字节头 + PCM；可被 parseWav 解析
  const filePath = path.join(epDir, 'ep-testep1.wav');
  assert.ok(fs.existsSync(filePath), 'wav 应落在 sleep-audio 目录');
  const buf1 = fs.readFileSync(filePath);
  assert.equal(buf1.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf1.toString('ascii', 36, 40), 'data');
  assert.equal(buf1.readUInt32LE(4), buf1.length - 8);
  assert.equal(buf1.readUInt32LE(40), buf1.length - 44);
  assert.equal(buf1.length, ep1.size);
  const wav1 = parseWav(buf1);
  assert.ok(wav1, '生成的 wav 应可解析');
  assert.equal(wav1!.format.channels, 1);
  assert.equal(wav1!.format.sampleRate, 16000);
  assert.equal(wav1!.format.bitsPerSample, 16);
  assert.equal(wav1!.pcm.length, buf1.length - 44);

  // 列表可见；文件可回读
  const list1 = await inject('GET', '/api/sleep-audio');
  assert.equal(list1.statusCode, 200);
  const rows1 = list1.json() as any[];
  assert.ok(rows1.some((r) => r.id === 'ep-testep1' && r.url === ep1.url && r.mime === 'audio/wav'));
  const served = await inject('GET', ep1.url);
  assert.equal(served.statusCode, 200);
  assert.match(String(served.headers['content-type']), /audio\/wav/);
  assert.equal(served.rawPayload.toString('ascii', 0, 4), 'RIFF');
  assert.equal(served.rawPayload.length, ep1.size);

  // 同一个 episode 再调用 = 追加旁白：仍一行，文件变长，PCM = 旧 + 新，createdAt 不变
  const r2 = await inject('POST', '/api/radio/episodes/turn', {
    episodeId: 'testep1',
    topic: '雨夜',
    segments: [{ type: 'speak', text: '做个好梦。' }],
  });
  assert.equal(r2.statusCode, 200);
  const ep1b = r2.json();
  assert.equal(ep1b.id, 'ep-testep1');
  assert.ok(ep1b.size > ep1.size, '追加后文件应更大');
  assert.ok(ep1b.duration > ep1.duration, '追加后时长应变长');
  assert.equal(ep1b.createdAt, ep1.createdAt);
  assert.ok(ep1b.updatedAt >= ep1.updatedAt);
  const rowsAfter = db.select().from(sleepAudio).all().filter((r) => r.id === 'ep-testep1');
  assert.equal(rowsAfter.length, 1, '同 episode 追加不应新增行');
  const buf2 = fs.readFileSync(filePath);
  const wav2 = parseWav(buf2);
  assert.ok(wav2);
  assert.ok(wav2!.pcm.length > wav1!.pcm.length);
  assert.equal(buf2.length, ep1b.size);

  // 第二个 episode：新行排到末尾（sortOrder = 当前最大 + 10）
  const r3 = await inject('POST', '/api/radio/episodes/turn', {
    episodeId: 'testep2',
    topic: '夜话',
    segments: [
      { type: 'speak', text: '晚上好。' },
      { kind: 'speak', text: '晚安。' },
    ],
  });
  assert.equal(r3.statusCode, 200);
  const ep2 = r3.json();
  assert.equal(ep2.id, 'ep-testep2');
  assert.equal(ep2.sortOrder, ep1.sortOrder + 10);
  assert.equal(ep2.title.includes('夜话'), true);
  const list2 = (await inject('GET', '/api/sleep-audio')).json() as any[];
  assert.equal(list2.length, 2);
  assert.deepEqual(
    list2.map((r) => r.id),
    ['ep-testep1', 'ep-testep2'],
  );
  assert.ok(fs.existsSync(path.join(epDir, 'ep-testep2.wav')));
});
