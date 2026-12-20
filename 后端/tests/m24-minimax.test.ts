// MiniMax TTS（2026-12-20）离线单测：不联网，用本机 mock HTTP 模拟 t2a_v2。
//   - 配置/音色映射/模型/超时优先级；
//   - 请求体与鉴权（只带 Bearer，不带 GroupId 查询参数；用户 key 带 GroupId 实测 1004）；
//   - 响应解析：base_resp 业务码（1004 token not match group 等）、data.audio hex → mp3、非 mp3 拒绝；
//   - synthesizeMinimaxMp3 全链路（成功 / 业务错误 / 缺 key / 长文本分块拼接）；
//   - tts.ts 接入：providers=['minimax'] → provider=minimax/ext=mp3/独立缓存（minimax:<model>|<voice_id>|<text>|<voice>），
//     命中缓存不重复请求；失败抛 TtsUnavailableError（503 文案 + 内部原因）。
import './_setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  MINIMAX_DEFAULT_VOICE,
  MINIMAX_TTS_DEFAULT_MODEL,
  MINIMAX_VOICE_BY_RADIO,
  minimaxChatVoice,
  minimaxConfigured,
  minimaxModel,
  minimaxTimeoutMs,
  minimaxVoiceForRadio,
  parseMinimaxAudioResponse,
  synthesizeMinimaxMp3,
} from '../src/radio/minimaxTts.js';
import {
  TTS_UNAVAILABLE_MESSAGE,
  TtsUnavailableError,
  minimaxVoiceForRadio as radioMinimaxVoice,
  radioAudioDir,
  synthesizeSpeech,
  synthesizeSpeechCachedOnly,
} from '../src/radio/tts.js';

/** 构造 MiniMax 风格 CBR 帧：MPEG1 Layer III / 128kbps / 32kHz / mono，每帧 576 字节。 */
function makeMinimaxMp3(frames: number): Buffer {
  const frame = Buffer.alloc(576);
  frame[0] = 0xff;
  frame[1] = 0xfb;
  frame[2] = 0x98; // bitrate idx 9=128kbps, sample rate idx 2=32000Hz, padding 0
  frame[3] = 0xc0; // mono
  for (let i = 4; i < frame.length; i++) frame[i] = (i * 7) & 0xff; // 非零负载，避免全零被跳过
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

const MP3 = makeMinimaxMp3(8); // 4608B，可被 isMp3Buffer / parseMp3 识别（128kbps 32000Hz 0.144s）

function withEnv<T>(patch: Record<string, string | undefined>, fn: () => T | Promise<T>): Promise<T> | T {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(patch)) {
    saved[k] = process.env[k];
    if (patch[k] === undefined) delete process.env[k];
    else process.env[k] = patch[k] as string;
  }
  const restore = () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
  try {
    const r = fn();
    if (r && typeof (r as Promise<T>).then === 'function') return (r as Promise<T>).finally(restore);
    restore();
    return r;
  } catch (e) {
    restore();
    throw e;
  }
}

/* ------------------------------ 配置 / 音色映射 ------------------------------ */

test('MiniMax 配置：key 判定、模型优先级、超时、电台音色映射与覆盖', () => {
  const r1 = withEnv(
    {
      MINIMAX_API_KEY: undefined,
      MINIMAX_GROUP_ID: 'baiqi_8787',
      MINIMAX_TTS_MODEL: undefined,
      RADIO_TTS_MINIMAX_MODEL: undefined,
      RADIO_TTS_MINIMAX_VOICE: undefined,
      RADIO_TTS_MINIMAX_TIMEOUT_MS: undefined,
    },
    () => {
      assert.equal(minimaxConfigured(), false, '没 key 时不启用');
      assert.equal(minimaxModel(), MINIMAX_TTS_DEFAULT_MODEL);
      assert.equal(minimaxModel(), 'speech-02-turbo');
      assert.equal(minimaxTimeoutMs(), 20_000);
      // 2026-12-20 用户纠正：音色就是 baiqi_8787（voice_id，不是 GroupId）；电台三个音色位 + 聊天语音统一用它
      assert.equal(MINIMAX_DEFAULT_VOICE, 'baiqi_8787');
      assert.equal(minimaxChatVoice(), 'baiqi_8787');
      assert.deepEqual(MINIMAX_VOICE_BY_RADIO, {
        kangkang: 'baiqi_8787',
        huihui: 'baiqi_8787',
        yaoyao: 'baiqi_8787',
      });
      assert.equal(minimaxVoiceForRadio('kangkang'), 'baiqi_8787');
      assert.equal(minimaxVoiceForRadio('huihui'), 'baiqi_8787');
      assert.equal(minimaxVoiceForRadio('yaoyao'), 'baiqi_8787');
      assert.equal(radioMinimaxVoice('kangkang'), 'baiqi_8787');
      // MINIMAX_GROUP_ID 不参与配置判定/请求
      assert.equal(minimaxConfigured(), false);
    },
  );
  void r1;

  withEnv(
    {
      MINIMAX_API_KEY: '  sk-api-test-key  ',
      MINIMAX_TTS_MODEL: 'speech-02-turbo',
      RADIO_TTS_MINIMAX_MODEL: undefined,
      RADIO_TTS_MINIMAX_VOICE: 'female-yujie',
      RADIO_TTS_MINIMAX_TIMEOUT_MS: '1500',
      MINIMAX_GROUP_ID: 'baiqi_8787',
    },
    () => {
      assert.equal(minimaxConfigured(), true);
      assert.equal(minimaxModel(), 'speech-02-turbo');
      assert.equal(minimaxTimeoutMs(), 3000, '超时最低 3000ms');
      assert.equal(minimaxVoiceForRadio('kangkang'), 'female-yujie', 'RADIO_TTS_MINIMAX_VOICE 整体覆盖');
      assert.equal(radioMinimaxVoice('huihui'), 'female-yujie');
    },
  );
  withEnv({ VOICE_TTS_VOICE: undefined }, () => {
    assert.equal(minimaxChatVoice(), 'baiqi_8787', '聊天语音默认音色 = baiqi_8787');
  });
  withEnv({ VOICE_TTS_VOICE: '  custom_voice_1  ' }, () => {
    assert.equal(minimaxChatVoice(), 'custom_voice_1', 'VOICE_TTS_VOICE 可覆盖聊天语音音色');
  });
  withEnv(
    { MINIMAX_API_KEY: 'sk-x', MINIMAX_TTS_MODEL: 'speech-02-turbo', RADIO_TTS_MINIMAX_MODEL: 'speech-02-hd', RADIO_TTS_MINIMAX_TIMEOUT_MS: '25000' },
    () => {
      assert.equal(minimaxModel(), 'speech-02-hd', 'RADIO_TTS_MINIMAX_MODEL 优先');
      assert.equal(minimaxTimeoutMs(), 25_000);
    },
  );
  withEnv({ MINIMAX_API_KEY: '   ' }, () => assert.equal(minimaxConfigured(), false, '纯空白 key 视为未配置'));
});

/* ------------------------------ 响应解析 ------------------------------ */

test('parseMinimaxAudioResponse：hex → mp3；业务码/空音频/非法 hex/非 mp3 全部拒绝', () => {
  const ok = parseMinimaxAudioResponse({ base_resp: { status_code: 0, status_msg: 'success' }, data: { audio: MP3.toString('hex') } });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.audio, MP3);

  const err = parseMinimaxAudioResponse({ base_resp: { status_code: 1004, status_msg: 'token not match group' } });
  assert.equal(err.ok, false);
  if (!err.ok) {
    assert.match(err.error, /1004/);
    assert.match(err.error, /token not match group/);
  }
  assert.equal(parseMinimaxAudioResponse(null).ok, false);
  assert.equal(parseMinimaxAudioResponse({ data: { audio: MP3.toString('hex') } }).ok, false, '缺 base_resp');
  const empty = parseMinimaxAudioResponse({ base_resp: { status_code: 0 }, data: { audio: '' } });
  assert.equal(empty.ok, false);
  const oddHex = parseMinimaxAudioResponse({ base_resp: { status_code: 0 }, data: { audio: 'abc' } });
  assert.equal(oddHex.ok, false);
  const badHex = parseMinimaxAudioResponse({ base_resp: { status_code: 0 }, data: { audio: 'zz'.repeat(300) } });
  assert.equal(badHex.ok, false);
  const notMp3 = parseMinimaxAudioResponse({
    base_resp: { status_code: 0 },
    data: { audio: Buffer.from('hello-world-not-an-mp3-'.repeat(20)).toString('hex') },
  });
  assert.equal(notMp3.ok, false);
  if (!notMp3.ok) assert.match(notMp3.error, /不是有效 mp3/);
});

/* ------------------------------ mock t2a_v2 全链路 ------------------------------ */

interface MockState {
  mode: 'ok' | 'bizError';
  requests: Array<{ url: string; auth: string; body: any }>;
}

async function startMock(): Promise<{ url: string; state: MockState; close: () => Promise<void> }> {
  const state: MockState = { mode: 'ok', requests: [] };
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      state.requests.push({ url: req.url || '', auth: String(req.headers.authorization || ''), body });
      res.setHeader('Content-Type', 'application/json');
      if (state.mode === 'bizError') {
        res.end(JSON.stringify({ base_resp: { status_code: 1004, status_msg: 'token not match group' } }));
        return;
      }
      res.end(JSON.stringify({ base_resp: { status_code: 0, status_msg: 'success' }, data: { audio: MP3.toString('hex') } }));
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/v1/t2a_v2`,
    state,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

test('synthesizeMinimaxMp3：请求体/鉴权正确（不带 GroupId 查询参数）、hex 解码、长文本分块拼接', async () => {
  const mock = await startMock();
  try {
    const r = await synthesizeMinimaxMp3('晚安，小蓝莓。', {
      apiKey: 'sk-api-test-key',
      voice: 'male-qn-jingying',
      model: 'speech-02-turbo',
      endpoint: mock.url,
    });
    assert.deepEqual(r.audio, MP3);
    assert.equal(r.voice, 'male-qn-jingying');
    assert.equal(r.model, 'speech-02-turbo');
    assert.equal(r.chunks, 1);
    assert.equal(mock.state.requests.length, 1);
    const q = mock.state.requests[0];
    assert.equal(q.auth, 'Bearer sk-api-test-key');
    assert.equal(q.url, '/v1/t2a_v2', '请求不得带 ?GroupId= 查询参数（实测带 1004）');
    assert.deepEqual(q.body, {
      model: 'speech-02-turbo',
      text: '晚安，小蓝莓。',
      stream: false,
      voice_setting: { voice_id: 'male-qn-jingying', speed: 1, vol: 1, pitch: 0 },
      audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
    });

    // 长文本（> 3000 字）→ 按标点切成多块分别请求，mp3 顺序拼接
    const long = '晚安，好梦。'.repeat(600); // 3600 字 → 2 块（3000 + 600）
    const r2 = await synthesizeMinimaxMp3(long, { apiKey: 'sk-api-test-key', voice: 'male-qn-jingying', endpoint: mock.url });
    assert.equal(r2.chunks, 2);
    assert.equal(mock.state.requests.length, 3);
    assert.equal(mock.state.requests[1].body.text + mock.state.requests[2].body.text, long);
    assert.equal(r2.audio.length, MP3.length * 2);
    assert.deepEqual(r2.audio.subarray(0, MP3.length), MP3);
    assert.deepEqual(r2.audio.subarray(MP3.length), MP3);
  } finally {
    await mock.close();
  }
});

test('synthesizeMinimaxMp3：业务错误/缺 key 抛清晰原因，不含密钥', async () => {
  const mock = await startMock();
  mock.state.mode = 'bizError';
  try {
    await assert.rejects(
      () => synthesizeMinimaxMp3('测试', { apiKey: 'sk-api-secret-should-not-leak', endpoint: mock.url }),
      (err: Error) => {
        assert.match(err.message, /1004/);
        assert.match(err.message, /token not match group/);
        assert.ok(!err.message.includes('sk-api-secret-should-not-leak'), '错误信息不得含密钥');
        return true;
      },
    );
    await assert.rejects(
      () => synthesizeMinimaxMp3('测试', { apiKey: '', endpoint: mock.url }),
      /MINIMAX_API_KEY 未配置/,
    );
    await assert.rejects(() => synthesizeMinimaxMp3('   ', { apiKey: 'sk-x', endpoint: mock.url }), /文本为空/);
  } finally {
    await mock.close();
  }
});

test('tts.ts 接入：providers=[minimax] → provider=minimax / mp3 / 独立缓存 key，命中缓存不重复请求，失败报 TtsUnavailableError', async () => {
  const mock = await startMock();
  const envPatched = {
    MINIMAX_API_KEY: 'sk-api-test-key',
    RADIO_TTS_MINIMAX_MODEL: undefined,
    MINIMAX_TTS_MODEL: 'speech-02-turbo',
    RADIO_TTS_MINIMAX_VOICE: undefined,
    RADIO_TTS_MINIMAX_ENDPOINT: mock.url,
    RADIO_TTS_MINIMAX_TIMEOUT_MS: undefined,
    RADIO_TTS_PROVIDER: undefined,
  };
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(envPatched)) {
    saved[k] = process.env[k];
    if (envPatched[k as keyof typeof envPatched] === undefined) delete process.env[k];
    else process.env[k] = envPatched[k] as string;
  }
  try {
    // 随机后缀：radioAudioDir() 落在 os.tmpdir()/radio-audio（跨测试进程共用），避免撞上一次运行留下的缓存
    const text = `今晚的月亮很圆，风也很轻。${crypto.randomBytes(3).toString('hex')}`;
    const out = await synthesizeSpeech(text, 'kangkang', { providers: ['minimax'] });
    assert.equal(out.provider, 'minimax');
    assert.equal(out.voice, 'kangkang');
    assert.equal(out.ext, 'mp3');
    assert.equal(out.mime, 'audio/mpeg');
    assert.equal(out.cached, false);
    assert.match(out.url, /^\/api\/radio\/files\/[a-f0-9]{40}\.mp3$/);
    assert.equal(fs.statSync(out.filePath).size, MP3.length);
    assert.deepEqual(fs.readFileSync(out.filePath), MP3);
    assert.equal(path.dirname(out.filePath), radioAudioDir());
    // 独立缓存 key：minimax:<model>|<voice_id>|<text>|<radio voice> → 不会与 edge/http 共用音频
    const wantHash = crypto.createHash('sha1').update(`minimax:speech-02-turbo|baiqi_8787|${text}|kangkang`).digest('hex');
    assert.equal(path.basename(out.filePath), `${wantHash}.mp3`);
    assert.equal(mock.state.requests.length, 1);
    assert.equal(mock.state.requests[0].body.voice_setting.voice_id, 'baiqi_8787', '电台默认音色 = baiqi_8787');

    // 第二次：命中缓存，不再请求 MiniMax
    const again = await synthesizeSpeech(text, 'kangkang', { providers: ['minimax'] });
    assert.equal(again.cached, true);
    assert.equal(again.provider, 'minimax');
    assert.equal(again.url, out.url);
    assert.equal(mock.state.requests.length, 1, '缓存命中不应重复请求');

    // 仅查缓存也能命中
    const cachedOnly = await synthesizeSpeechCachedOnly(text, 'kangkang', { providers: ['minimax'] });
    assert.ok(cachedOnly);
    assert.equal(cachedOnly!.cached, true);
    assert.equal(cachedOnly!.url, out.url);

    // huihui 现在也用同一个音色 baiqi_8787，但缓存 key 带电台音色位 → 仍独立文件、重新请求
    const huihui = await synthesizeSpeech(text, 'huihui', { providers: ['minimax'] });
    assert.notEqual(huihui.url, out.url);
    assert.equal(mock.state.requests.length, 2);
    assert.equal(mock.state.requests[1].body.voice_setting.voice_id, 'baiqi_8787');

    // 失败路径：业务错误 → TtsUnavailableError（对外 503 文案 + 内部原因带 MiniMax 业务码）
    mock.state.mode = 'bizError';
    await assert.rejects(
      () => synthesizeSpeech('这一句会失败。', 'kangkang', { providers: ['minimax'] }),
      (err: unknown) => {
        assert.ok(err instanceof TtsUnavailableError);
        assert.match((err as Error).message, new RegExp(TTS_UNAVAILABLE_MESSAGE));
        assert.match((err as Error).message, /MiniMax TTS/);
        assert.match((err as Error).message, /1004/);
        return true;
      },
    );
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await mock.close();
  }
});
