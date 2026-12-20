// 聊天双向语音（2026-12-20）离线单测：不联网，用本机 mock HTTP 模拟 MiniMax t2a_v2 与 speech_to_text。
//   - wavDurationMs / truncateForSpeech / splitSpeechChunks / mimeToExt；
//   - transcribeMinimaxAudio：multipart(model+file)、Bearer、响应解析、业务错误；
//   - /api/voice/status、/api/voice/transcribe、/api/voice/tts、/api/voice/files/:name（Fastify inject）；
//   - 音色 baiqi_8787（用户纠正：它是 voice_id 不是 GroupId），VOICE_TTS_VOICE 可覆盖，缓存 key / 命中 / 截断 / 缺 key / 上游失败；
//   - 长文本分块合成：每块 ≤400 字逐块请求、按顺序拼成一个完整 mp3、时长按总帧数算、单块瞬时失败重试、ID3 头剥离、缓存命中。
import './_setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import Fastify from 'fastify';
import {
  MINIMAX_ASR_DEFAULT_ENDPOINT,
  MINIMAX_ASR_DEFAULT_MODEL,
  mimeToExt,
  minimaxAsrTimeoutMs,
  parseMinimaxAsrResponse,
  transcribeMinimaxAudio,
} from '../src/radio/minimaxAsr.js';
import { MINIMAX_DEFAULT_VOICE } from '../src/radio/minimaxTts.js';
import { splitSpeechChunks, truncateForSpeech, voiceNotesDir, voiceRoutes, wavDurationMs } from '../src/routes/voice.js';

/** 构造 MiniMax 风格 CBR MP3 帧：MPEG1 Layer III / 128kbps / 32kHz / mono，每帧 576 字节（1 帧≈0.036s）。 */
function makeMp3(frames: number): Buffer {
  const frame = Buffer.alloc(576);
  frame[0] = 0xff;
  frame[1] = 0xfb;
  frame[2] = 0x98;
  frame[3] = 0xc0;
  for (let i = 4; i < frame.length; i++) frame[i] = (i * 11) & 0xff;
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}
const MP3 = makeMp3(25); // 14400B = 0.9s

/** 构造 16kHz mono 16bit PCM WAV（ms 毫秒）。 */
function makeWav(ms: number, sampleRate = 16000): Buffer {
  const samples = Math.round((sampleRate * ms) / 1000);
  const dataLen = samples * 2;
  const b = Buffer.alloc(44 + dataLen);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + dataLen, 4);
  b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24);
  b.writeUInt32LE(sampleRate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(dataLen, 40);
  for (let i = 0; i < samples; i++) b.writeInt16LE(Math.round(Math.sin((i / sampleRate) * Math.PI * 2 * 220) * 8000), 44 + i * 2);
  return b;
}
const WAV = makeWav(1000);

function withEnv<T>(patch: Record<string, string | undefined>, fn: () => T | Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(patch)) {
    saved[k] = process.env[k];
    if (patch[k] === undefined) delete process.env[k];
    else process.env[k] = patch[k] as string;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of Object.keys(saved)) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    });
}

/** mock MiniMax 上游（既当 TTS 又当 ASR），记录请求。 */
function startMock(): Promise<{ server: http.Server; base: string; state: { mode: string; flakyLeft: number; reqs: { url: string; auth: string; ctype: string; body: string; text: string }[] } }> {
  const state = { mode: 'ok', flakyLeft: 0, reqs: [] as { url: string; auth: string; ctype: string; body: string; text: string }[] };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      state.reqs.push({ url: req.url || '', auth: String(req.headers.authorization || ''), ctype: String(req.headers['content-type'] || ''), body: body.toString('latin1'), text: body.toString('utf8') });
      res.setHeader('content-type', 'application/json');
      if (state.mode === 'asrError') {
        res.end(JSON.stringify({ error: 'audio decode failed' }));
        return;
      }
      if (state.mode === 'ttsBizError') {
        res.end(JSON.stringify({ base_resp: { status_code: 1004, status_msg: 'token not match group' } }));
        return;
      }
      if (state.mode === 'ttsFlaky' && state.flakyLeft > 0) {
        // 模拟上游瞬时故障（503 + HTML 非 JSON）：应被重试，而不是让整条长语音失败
        state.flakyLeft -= 1;
        res.statusCode = 503;
        res.setHeader('content-type', 'text/html');
        res.end('<html><body>503 Service Temporarily Unavailable</body></html>');
        return;
      }
      if (state.mode === 'ttsId3') {
        // 模拟真实 MiniMax：每块 mp3 自带 ID3v2 头（40 字节标签体），分块拼接前应逐块剥掉
        const tagSize = 40;
        const tag = Buffer.alloc(10 + tagSize);
        tag.write('ID3', 0, 'latin1');
        tag[3] = 3;
        tag[4] = 0;
        tag[5] = 0;
        tag[6] = 0;
        tag[7] = 0;
        tag[8] = 0;
        tag[9] = tagSize;
        tag.fill(0x41, 10);
        res.end(JSON.stringify({ base_resp: { status_code: 0, status_msg: 'success' }, data: { audio: Buffer.concat([tag, MP3]).toString('hex') } }));
        return;
      }
      if ((req.url || '').startsWith('/asr')) {
        res.end(JSON.stringify({ text: '现在几点了？我有点困了，你陪我聊会儿天好不好。', duration: 5.436, trace_id: 'mock' }));
        return;
      }
      res.end(JSON.stringify({ base_resp: { status_code: 0, status_msg: 'success' }, data: { audio: MP3.toString('hex') } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, base: `http://127.0.0.1:${port}`, state });
    });
  });
}

test('m24-voice: wavDurationMs / truncateForSpeech / mimeToExt / 配置', () => {
  assert.equal(wavDurationMs(makeWav(1000)), 1000);
  assert.equal(wavDurationMs(makeWav(1500, 24000)), 1500);
  assert.equal(wavDurationMs(Buffer.from('not a wav')), null, '非 wav 返回 null');

  assert.deepEqual(truncateForSpeech('  晚安。  '), { text: '晚安。', truncated: false });
  assert.deepEqual(truncateForSpeech(''), { text: '', truncated: false });
  const short = '今天也辛苦啦。'.repeat(100); // 700 字
  assert.equal(truncateForSpeech(short).truncated, false);
  const mid = '今天也辛苦啦。'.repeat(600); // 4200 字：现在低于 6000 上限，不再截断
  assert.deepEqual(truncateForSpeech(mid), { text: mid, truncated: false });
  const long = '今天也辛苦啦。'.repeat(900); // 6300 字
  const t = truncateForSpeech(long);
  assert.equal(t.truncated, true);
  assert.ok(t.text.length <= 6000 && t.text.length >= 4800, `切点应落在 80%–100%（实际 ${t.text.length}）`);
  assert.ok(t.text.endsWith('。'), '优先在句末标点切');
  assert.equal(truncateForSpeech('a'.repeat(6500)).text.length, 6000, '无标点硬切到 6000');

  // splitSpeechChunks：短文本原样一块；长文本按句末标点切、每块 ≤ 上限、拼起来不丢字；无标点硬切；不劈开 emoji 代理对
  assert.deepEqual(splitSpeechChunks('  晚安。  '), ['晚安。']);
  assert.deepEqual(splitSpeechChunks(''), []);
  const parts = splitSpeechChunks('今天也辛苦啦。'.repeat(100), 400); // 700 字
  assert.equal(parts.length, 2);
  assert.ok(parts.every((c) => c.length > 0 && c.length <= 400), `每块 ≤400（实际 ${parts.map((c) => c.length).join('/')}）`);
  assert.equal(parts.join(''), '今天也辛苦啦。'.repeat(100), '按句末标点切、不丢字');
  assert.deepEqual(splitSpeechChunks('a'.repeat(900), 400).map((c) => c.length), [400, 400, 100], '无标点硬切');
  assert.equal(splitSpeechChunks('a'.repeat(900), 400).join(''), 'a'.repeat(900));
  const emojiText = '哈'.repeat(399) + '😀😀😀' + '。'.repeat(10); // 415 字，切点正好落在 emoji 高代理位
  const emojiChunks = splitSpeechChunks(emojiText, 400);
  assert.equal(emojiChunks.join(''), emojiText);
  assert.ok(emojiChunks.every((c) => !/[\uD800-\uDBFF]$/.test(c) && !/^[\uDC00-\uDFFF]/.test(c)), '不劈开 emoji 代理对');

  assert.equal(mimeToExt('audio/wav'), 'wav');
  assert.equal(mimeToExt('audio/wav;codecs=1'), 'wav');
  assert.equal(mimeToExt('audio/mp4'), 'm4a');
  assert.equal(mimeToExt('audio/webm;codecs=opus'), 'webm');
  assert.equal(mimeToExt('audio/mpeg'), 'mp3');
  assert.equal(mimeToExt('video/mp4'), '');

  assert.equal(MINIMAX_ASR_DEFAULT_MODEL, 'asr-1.0');
  assert.equal(MINIMAX_ASR_DEFAULT_ENDPOINT, 'https://api.minimaxi.com/v1/speech_to_text');
  assert.equal(MINIMAX_DEFAULT_VOICE, 'baiqi_8787');
  assert.equal(minimaxAsrTimeoutMs(), 30_000);
  assert.equal(parseMinimaxAsrResponse({ text: ' 你好 ', duration: 1.2 }).text, '你好');
  const badErr = parseMinimaxAsrResponse({ error: 'bad' });
  assert.equal(badErr.ok, false);
  assert.match(badErr.error, /MiniMax ASR 错误：bad/);
  const badBiz = parseMinimaxAsrResponse({ base_resp: { status_code: 1004, status_msg: 'invalid api key' } });
  assert.equal(badBiz.ok, false);
  assert.match(badBiz.error, /业务错误 1004/);
  const emptyText = parseMinimaxAsrResponse({ text: '   ' });
  assert.equal(emptyText.ok, false);
  assert.match(emptyText.error, /未识别到语音内容/);
});

test('m24-voice: transcribeMinimaxAudio（mock 上游：multipart + Bearer + 解析）', async () => {
  const mock = await startMock();
  try {
    const base = mock.base;
    // 注意：env.ts 会加载 后端/.env（含真实 MINIMAX_API_KEY）——本测试所有调用都必须在 withEnv 内指定 mock endpoint，绝不触达真实 API
    await withEnv({ MINIMAX_API_KEY: 'sk-test-voice', MINIMAX_ASR_ENDPOINT: `${base}/asr` }, async () => {
      const ok = await transcribeMinimaxAudio(WAV, { mime: 'audio/wav', filename: 'voice.wav' });
      assert.equal(ok.text, '现在几点了？我有点困了，你陪我聊会儿天好不好。');
      assert.equal(ok.elapsedMs >= 0, true);
      const last = mock.state.reqs[mock.state.reqs.length - 1];
      assert.equal(last.url, '/asr');
      assert.equal(last.auth, 'Bearer sk-test-voice');
      assert.ok(last.ctype.startsWith('multipart/form-data; boundary='), `content-type=${last.ctype}`);
      assert.ok(last.body.includes('name="model"'), 'multipart 含 model 字段');
      assert.ok(last.body.includes('asr-1.0'), 'model=asr-1.0');
      assert.ok(last.body.includes('name="file"; filename="voice.wav"'), 'multipart 含 file 字段');
      assert.ok(last.body.includes('RIFF'), 'file 内容是 WAV 字节');

      mock.state.mode = 'asrError';
      await assert.rejects(() => transcribeMinimaxAudio(WAV, { mime: 'audio/wav' }), /MiniMax ASR 错误：audio decode failed/);
      mock.state.mode = 'ok';
      await withEnv({ MINIMAX_API_KEY: undefined }, async () => {
        await assert.rejects(() => transcribeMinimaxAudio(WAV, { mime: 'audio/wav' }), /未配置/);
      });
    });
  } finally {
    await new Promise<void>((r) => mock.server.close(() => r()));
  }
});

test('m24-voice: /api/voice/* 路由（transcribe / tts / files / status / 错误路径）', async () => {
  const mock = await startMock();
  const app = Fastify({ logger: false });
  try {
    const dir = voiceNotesDir();
    fs.mkdirSync(dir, { recursive: true });
    const before = new Set(fs.readdirSync(dir));
    await app.register(voiceRoutes, { prefix: '/api' });
    await app.ready();

    await withEnv({ MINIMAX_API_KEY: 'sk-test-voice', MINIMAX_ASR_ENDPOINT: `${mock.base}/asr`, RADIO_TTS_MINIMAX_ENDPOINT: `${mock.base}/tts`, VOICE_TTS_VOICE: undefined }, async () => {
      // status
      const st = await app.inject({ method: 'GET', url: '/api/voice/status' });
      assert.equal(st.statusCode, 200);
      const std = st.json();
      assert.equal(std.ok, true);
      assert.equal(std.configured, true);
      assert.equal(std.voice, 'baiqi_8787');
      assert.equal(std.model, 'speech-02-turbo');
      assert.equal(std.asrModel, 'asr-1.0');
      assert.equal(std.maxChars, 6000);
      assert.equal(std.chunkChars, 400);
      assert.ok(!JSON.stringify(std).includes('sk-test-voice'), '不泄露 key');

      // transcribe：wav base64 → 200 + 文件可回读
      const tr = await app.inject({ method: 'POST', url: '/api/voice/transcribe', payload: { audio: WAV.toString('base64'), mime: 'audio/wav', ms: 900 } });
      assert.equal(tr.statusCode, 200, tr.body);
      const trd = tr.json();
      assert.equal(trd.ok, true);
      assert.equal(trd.text, '现在几点了？我有点困了，你陪我聊会儿天好不好。');
      assert.equal(trd.ext, 'wav');
      assert.match(trd.url, /^\/api\/voice\/files\/v-[a-z0-9]+-[0-9a-f]{8}\.wav$/);
      assert.equal(trd.size, WAV.length);
      assert.ok(trd.ms >= 4300 && trd.ms <= 5500, `ms 取 ASR duration（实际 ${trd.ms}）`);
      const gf = await app.inject({ method: 'GET', url: trd.url });
      assert.equal(gf.statusCode, 200);
      assert.ok(String(gf.headers['content-type']).startsWith('audio/wav'));
      assert.equal(gf.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.deepEqual(gf.rawPayload, WAV, '回读字节一致');
      assert.ok(fs.existsSync(path.join(dir, path.basename(trd.url))), '落盘 voice-notes/');
      const lastAsr = mock.state.reqs[mock.state.reqs.length - 1];
      assert.ok(lastAsr.body.includes('name="file"; filename="voice.wav"'), 'filename 按 ext 生成');

      // transcribe：非音频 → 400
      const bad = await app.inject({ method: 'POST', url: '/api/voice/transcribe', payload: { audio: Buffer.from('hello world').toString('base64'), mime: 'text/plain' } });
      assert.equal(bad.statusCode, 400, bad.body);
      assert.match(bad.json().error, /不支持/);
      // transcribe：空 → 400
      const empty = await app.inject({ method: 'POST', url: '/api/voice/transcribe', payload: { audio: '' } });
      assert.equal(empty.statusCode, 400);
      // transcribe：上游失败 → 502 且不留半截文件
      mock.state.mode = 'asrError';
      const cntBeforeFail = fs.readdirSync(dir).length;
      const fail = await app.inject({ method: 'POST', url: '/api/voice/transcribe', payload: { audio: WAV.toString('base64'), mime: 'audio/wav' } });
      assert.equal(fail.statusCode, 502, fail.body);
      assert.match(fail.json().error, /^语音转文字失败/);
      assert.equal(fs.readdirSync(dir).length, cntBeforeFail, '失败后不残留上传文件');
      mock.state.mode = 'ok';

      // tts：默认音色 baiqi_8787 → 200 mp3 + 缓存
      const text = `晚安呀，今天也辛苦啦（voice 单测 ${Date.now()}）。`;
      const wantHash = crypto.createHash('sha1').update(`chat-voice|speech-02-turbo|baiqi_8787|${text}`).digest('hex');
      const tr1 = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text } });
      assert.equal(tr1.statusCode, 200, tr1.body);
      const t1 = tr1.json();
      assert.equal(t1.ok, true);
      assert.equal(t1.provider, 'minimax');
      assert.equal(t1.url, `/api/voice/files/${wantHash}.mp3`);
      assert.equal(t1.mime, 'audio/mpeg');
      assert.equal(t1.size, MP3.length);
      assert.equal(t1.voice, 'baiqi_8787');
      assert.equal(t1.model, 'speech-02-turbo');
      assert.equal(t1.cached, false);
      assert.equal(t1.truncated, false);
      assert.equal(t1.chunks, 1, '短文本仍单块合成');
      assert.ok(t1.ms >= 800 && t1.ms <= 1000, `ms 由 mp3 帧时长推算（实际 ${t1.ms}）`);
      const lastTts = mock.state.reqs[mock.state.reqs.length - 1];
      assert.equal(lastTts.url, '/tts');
      assert.equal(lastTts.auth, 'Bearer sk-test-voice');
      assert.ok(!lastTts.url.includes('GroupId'), '不带 GroupId 查询参数');
      const body = JSON.parse(lastTts.text);
      assert.equal(body.model, 'speech-02-turbo');
      assert.equal(body.voice_setting.voice_id, 'baiqi_8787');
      assert.equal(body.text, text);
      const gf2 = await app.inject({ method: 'GET', url: t1.url });
      assert.equal(gf2.statusCode, 200);
      assert.equal(gf2.headers['content-type'], 'audio/mpeg');
      assert.deepEqual(gf2.rawPayload, MP3);

      // 第二次 → 缓存命中，不再请求上游
      const nReq = mock.state.reqs.length;
      const tr2 = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text } });
      const t2 = tr2.json();
      assert.equal(t2.cached, true);
      assert.equal(t2.url, t1.url);
      assert.equal(t2.chunks, 1);
      assert.equal(mock.state.reqs.length, nReq, '缓存命中不请求上游');

      // voice 覆盖 + VOICE_TTS_VOICE 覆盖
      const tr3 = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text: `自定义音色 ${Date.now()}`, voice: 'custom_voice_2' } });
      assert.equal(tr3.statusCode, 200, tr3.body);
      assert.equal(tr3.json().voice, 'custom_voice_2');
      assert.equal(JSON.parse(mock.state.reqs[mock.state.reqs.length - 1].text).voice_setting.voice_id, 'custom_voice_2');

      // 每次运行用唯一尾注，避免上一轮遗留/并发测试的缓存文件影响断言
      const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      // 长文本（3900 字 + 唯一尾注；原 3000 上限会截断）→ 不再截断：切成多块（每块 ≤400 字）逐块合成，按顺序拼成一个完整 mp3
      const longText = '愿今晚的月光轻轻落在你的窗台。'.repeat(260) + `（长文${nonce}）`; // 15 字×260 + 尾注
      const longChunks = splitSpeechChunks(longText);
      assert.ok(longChunks.length >= 10, `3900+ 字应切成 ≥10 块（实际 ${longChunks.length}）`);
      assert.ok(longChunks.every((c) => c.length <= 400), '每块 ≤400 字');
      assert.equal(longChunks.join(''), longText, '分块拼起来不丢字');
      const longHash = crypto.createHash('sha1').update(`chat-voice|speech-02-turbo|baiqi_8787|${longText}`).digest('hex');
      const nBeforeLong = mock.state.reqs.length;
      const tr4 = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text: longText } });
      assert.equal(tr4.statusCode, 200, tr4.body);
      const t4 = tr4.json();
      assert.equal(t4.ok, true);
      assert.equal(t4.truncated, false, '3900 字不再截断');
      assert.equal(t4.chunks, longChunks.length);
      assert.equal(t4.url, `/api/voice/files/${longHash}.mp3`);
      assert.equal(t4.cached, false);
      assert.equal(t4.size, MP3.length * longChunks.length, '多块 mp3 按顺序拼接');
      assert.equal(t4.ms, 900 * longChunks.length, '时长按整条拼接后的 mp3 真实帧数计算（每块 0.9s）');
      const longReqs = mock.state.reqs.slice(nBeforeLong);
      assert.equal(longReqs.length, longChunks.length, '逐块请求上游');
      const longBodies = longReqs.map((r) => JSON.parse(r.text));
      assert.ok(longBodies.every((b) => b.text.length > 0 && b.text.length <= 400), '每块上游文本 ≤400 字');
      assert.equal(longBodies.map((b) => b.text).join(''), longText, '分块拼接还原全文、不丢字');
      assert.ok(longBodies.every((b) => b.voice_setting.voice_id === 'baiqi_8787' && b.model === 'speech-02-turbo'));
      const gfLong = await app.inject({ method: 'GET', url: t4.url });
      assert.equal(gfLong.statusCode, 200);
      assert.deepEqual(gfLong.rawPayload, Buffer.concat(Array.from({ length: longChunks.length }, () => MP3)), '落盘文件 = 各块按序拼接');
      // 同一长文本再次请求 → 缓存命中，不再请求上游
      const nAfterLong = mock.state.reqs.length;
      const tr4b = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text: longText } });
      assert.equal(tr4b.statusCode, 200, tr4b.body);
      assert.equal(tr4b.json().cached, true);
      assert.equal(tr4b.json().chunks, longChunks.length);
      assert.equal(tr4b.json().ms, t4.ms);
      assert.equal(tr4b.json().size, t4.size);
      assert.equal(mock.state.reqs.length, nAfterLong, '长文本缓存命中不请求上游');

      // 分块合成时某块瞬时失败（503 + HTML 非 JSON）→ 自动重试该块，最终仍完整成功
      const flakyText = '瞬时失败重试。'.repeat(60) + `（重试${nonce}）`; // 420 字 + 尾注 → 2 块
      assert.equal(splitSpeechChunks(flakyText).length, 2);
      const flakyHash = crypto.createHash('sha1').update(`chat-voice|speech-02-turbo|baiqi_8787|${flakyText}`).digest('hex');
      mock.state.mode = 'ttsFlaky';
      mock.state.flakyLeft = 1;
      const nBeforeFlaky = mock.state.reqs.length;
      const trFlaky = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text: flakyText } });
      mock.state.mode = 'ok';
      assert.equal(trFlaky.statusCode, 200, trFlaky.body);
      const tf = trFlaky.json();
      assert.equal(tf.ok, true);
      assert.equal(tf.truncated, false);
      assert.equal(tf.chunks, 2);
      assert.equal(tf.size, MP3.length * 2);
      assert.equal(tf.ms, 1800);
      assert.equal(mock.state.reqs.length - nBeforeFlaky, 3, '第一块失败 1 次 + 重试成功 + 第二块成功 = 3 次上游请求');
      assert.equal(fs.existsSync(path.join(dir, `${flakyHash}.mp3`)), true, '重试成功后落盘');

      // 每块自带 ID3v2 头（贴近真实 MiniMax 响应）→ 拼接前逐块剥离标签，只保留音频帧
      const taggedText = '带标签的分块语音。'.repeat(60) + `（标签${nonce}）`; // 540 字 + 尾注 → 2 块
      assert.equal(splitSpeechChunks(taggedText).length, 2);
      mock.state.mode = 'ttsId3';
      const trTagged = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text: taggedText } });
      mock.state.mode = 'ok';
      assert.equal(trTagged.statusCode, 200, trTagged.body);
      const tt2 = trTagged.json();
      assert.equal(tt2.chunks, 2);
      assert.equal(tt2.size, MP3.length * 2, 'ID3 头被剥离，不带进拼接结果');
      assert.equal(tt2.ms, 1800, '剥离标签后按纯音频帧算时长');
      const gfTagged = await app.inject({ method: 'GET', url: tt2.url });
      assert.deepEqual(gfTagged.rawPayload, Buffer.concat([MP3, MP3]), '落盘文件 = 纯音频帧拼接');

      // 超过 6000 字上限（6300 字）→ 按句末标点截断到 ≤6000 字，只合成截断后的全文，truncated=true
      const hugeText = `（${nonce}）` + '今天也辛苦啦。'.repeat(900); // 21 字 + 6300 字 = 6321 字
      const hugeExpected = truncateForSpeech(hugeText);
      const hugeChunks = splitSpeechChunks(hugeExpected.text);
      assert.equal(hugeExpected.truncated, true);
      assert.ok(hugeChunks.length >= 15, `截断后约 6000 字应分为 ≥15 块（实际 ${hugeChunks.length}）`);
      const nBeforeHuge = mock.state.reqs.length;
      const trHuge = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text: hugeText } });
      assert.equal(trHuge.statusCode, 200, trHuge.body);
      const th = trHuge.json();
      assert.equal(th.truncated, true);
      assert.equal(th.chunks, hugeChunks.length);
      const hugeReqs = mock.state.reqs.slice(nBeforeHuge);
      assert.equal(hugeReqs.length, hugeChunks.length);
      const hugeJoined = hugeReqs.map((r) => JSON.parse(r.text).text).join('');
      assert.equal(hugeJoined, hugeExpected.text, '只合成截断后的文本');
      assert.ok(hugeJoined.length <= 6000 && hugeJoined.length >= 4800, `上游共收到 ${hugeJoined.length} 字（截断后）`);
      assert.ok(hugeJoined.endsWith('。'), '优先在句末标点切');
      assert.equal(th.size, MP3.length * hugeChunks.length);
      assert.equal(th.ms, 900 * hugeChunks.length);

      // 上游业务错误 → 502，不落盘
      mock.state.mode = 'ttsBizError';
      const failHash = crypto.createHash('sha1').update(`chat-voice|speech-02-turbo|baiqi_8787|失败合成测试-${Date.now()}`).digest('hex');
      const failText = `失败合成测试-${Date.now()}`;
      const failHash2 = crypto.createHash('sha1').update(`chat-voice|speech-02-turbo|baiqi_8787|${failText}`).digest('hex');
      const failTts = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text: failText } });
      assert.equal(failTts.statusCode, 502, failTts.body);
      assert.match(failTts.json().error, /^语音合成失败/);
      assert.ok(!fs.existsSync(path.join(dir, `${failHash2}.mp3`)), '失败不落盘');
      assert.ok(failHash.length === 40);
      mock.state.mode = 'ok';

      // 文件路由：不存在 404、路径穿越拒绝
      const nf = await app.inject({ method: 'GET', url: '/api/voice/files/no-such-file.mp3' });
      assert.equal(nf.statusCode, 404);
      const trav = await app.inject({ method: 'GET', url: '/api/voice/files/..%2F..%2Fetc%2Fpasswd' });
      assert.ok(trav.statusCode === 400 || trav.statusCode === 404, `status=${trav.statusCode}`);
    });

    // VOICE_TTS_VOICE 覆盖聊天语音音色
    await withEnv({ MINIMAX_API_KEY: 'sk-test-voice', MINIMAX_ASR_ENDPOINT: `${mock.base}/asr`, RADIO_TTS_MINIMAX_ENDPOINT: `${mock.base}/tts`, VOICE_TTS_VOICE: 'my_custom_voice' }, async () => {
      const st = (await app.inject({ method: 'GET', url: '/api/voice/status' })).json();
      assert.equal(st.voice, 'my_custom_voice');
      const r = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text: `覆盖音色 ${Date.now()}` } });
      assert.equal(r.statusCode, 200, r.body);
      assert.equal(r.json().voice, 'my_custom_voice');
      assert.equal(JSON.parse(mock.state.reqs[mock.state.reqs.length - 1].text).voice_setting.voice_id, 'my_custom_voice');
    });

    // 未配置 key：status configured=false；transcribe / tts 503
    await withEnv({ MINIMAX_API_KEY: undefined, VOICE_TTS_VOICE: undefined }, async () => {
      const st = (await app.inject({ method: 'GET', url: '/api/voice/status' })).json();
      assert.equal(st.configured, false);
      const tr = await app.inject({ method: 'POST', url: '/api/voice/transcribe', payload: { audio: WAV.toString('base64'), mime: 'audio/wav' } });
      assert.equal(tr.statusCode, 503, tr.body);
      assert.match(tr.json().error, /未配置 MINIMAX_API_KEY/);
      const tt = await app.inject({ method: 'POST', url: '/api/voice/tts', payload: { text: '你好' } });
      assert.equal(tt.statusCode, 503, tt.body);
      assert.match(tt.json().error, /未配置 MINIMAX_API_KEY/);
    });

    // 清理本测试新建的文件（保留目录里别人可能已有的）
    for (const f of fs.readdirSync(dir)) {
      if (!before.has(f)) {
        try { fs.rmSync(path.join(dir, f)); } catch { /* ignore */ }
      }
    }
  } finally {
    await app.close();
    await new Promise<void>((r) => mock.server.close(() => r()));
  }
});
