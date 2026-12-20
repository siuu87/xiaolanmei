// M24（2026-12-20）电台 TTS 多 provider 离线单测（不联网、不依赖 Windows SAPI）：
//   - Sec-MS-GEC v2 token：与可用探针（edge-tts 7.4.2 drm.py 移植）在固定时间戳上的已知向量一致；300s 分桶；
//   - Edge 文本处理：escapeXml / cleanEdgeText / edgeVoiceName / splitEdgeChunks（转义后 ≤ 3600 字节、尽量按句切）；
//   - provider 链：RADIO_TTS_PROVIDER=auto|winrt|minimax|edge|http 的解析与顺序（auto 在 win32 走 winrt，非 win32 走 minimax/edge；
//     配了 MINIMAX_API_KEY 时 minimax 排在 edge 前，没配时保持旧链）；
//   - MP3 解析：Edge 输出（48kbps/24kHz mono）帧解析、时长、ID3 跳过、非 mp3 拒绝（`/radio/files` 与 episodes 拼接用）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TTS_UNAVAILABLE_MESSAGE,
  edgeVoiceForRadio,
  resolveTtsProviderMode,
  ttsProviderChain,
  ttsProviderStatus,
} from '../src/radio/tts.js';
import {
  EDGE_DEFAULT_VOICE,
  cleanEdgeText,
  edgeVoiceName,
  escapeXml,
  secMsGecV2,
  splitEdgeChunks,
} from '../src/radio/edgeTts.js';
import { isMp3Buffer, mp3DurationSec, mp3Summary, parseMp3 } from '../src/radio/mp3.js';

/* ------------------------------ Sec-MS-GEC v2 ------------------------------ */

test('secMsGecV2：固定时间戳的已知向量 + 300 秒分桶 + 格式', () => {
  // 期望值来自本机可用探针（edge-tts 7.4.2 drm.py 移植，2026-12-20 实测可过 Edge 握手）
  assert.equal(
    secMsGecV2(1797000000),
    '3298E4C826B51F7F-28F0607C4078688F95820B34B8BC8919F9CC126FF56D4A86C3076F6D54CDE289',
  );
  assert.equal(
    secMsGecV2(1797000100),
    '3298E4C826B51F7F-28F0607C4078688F95820B34B8BC8919F9CC126FF56D4A86C3076F6D54CDE289',
    '同一 300s 桶内 token 应一致',
  );
  assert.equal(
    secMsGecV2(1797000300),
    '9A7237092EEF955D-8B741264BFF13808B974C02076ED772BE61D43C2A534915CABC435ECD3EE4262',
    '跨桶后 token 应变化',
  );
  assert.match(secMsGecV2(), /^[0-9A-F]{16}-[0-9A-F]{64}$/);
});

/* ------------------------------ Edge 文本处理 ------------------------------ */

test('escapeXml / cleanEdgeText：XML 转义与不可见控制字符清理', () => {
  assert.equal(escapeXml(`a & b <c> "d" 'e'`), 'a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;');
  assert.equal(cleanEdgeText('晚\u000b安\u0001，\n好梦\u0000'), '晚 安 ，\n好梦 ');
  assert.equal(cleanEdgeText('正常文本，无变化。'), '正常文本，无变化。');
});

test('edgeVoiceName：短音色名 → 微软 SSML voice name', () => {
  assert.equal(
    edgeVoiceName('zh-CN-XiaoxiaoNeural'),
    'Microsoft Server Speech Text to Speech Voice (zh-CN, XiaoxiaoNeural)',
  );
  assert.equal(
    edgeVoiceName('zh-CN-YunxiNeural'),
    'Microsoft Server Speech Text to Speech Voice (zh-CN, YunxiNeural)',
  );
  // 已是完整名则原样返回；非法名回退默认音色
  const full = 'Microsoft Server Speech Text to Speech Voice (zh-CN, XiaoxiaoNeural)';
  assert.equal(edgeVoiceName(full), full);
  assert.equal(
    edgeVoiceName('not a voice'),
    'Microsoft Server Speech Text to Speech Voice (zh-CN, XiaoxiaoNeural)',
  );
  assert.equal(EDGE_DEFAULT_VOICE, 'zh-CN-XiaoxiaoNeural');
  const old = process.env.RADIO_TTS_EDGE_VOICE;
  try {
    delete process.env.RADIO_TTS_EDGE_VOICE;
    assert.equal(edgeVoiceForRadio('kangkang'), 'zh-CN-YunxiNeural');
    assert.equal(edgeVoiceForRadio('huihui'), 'zh-CN-XiaoxiaoNeural');
    assert.equal(edgeVoiceForRadio('yaoyao'), 'zh-CN-XiaoyiNeural');
    process.env.RADIO_TTS_EDGE_VOICE = 'zh-CN-XiaomengNeural';
    assert.equal(edgeVoiceForRadio('kangkang'), 'zh-CN-XiaomengNeural');
  } finally {
    if (old === undefined) delete process.env.RADIO_TTS_EDGE_VOICE;
    else process.env.RADIO_TTS_EDGE_VOICE = old;
  }
});

test('splitEdgeChunks：每块转义后 ≤ 3600 字节、尽量按句切、拼回原文', () => {
  // 单块
  assert.deepEqual(splitEdgeChunks('晚安，小蓝莓。', 3600), ['晚安，小蓝莓。']);
  // 长文本：按句号切，不丢字（无空格文本 join 后应与原文一致）
  const sentence = '今晚的月亮很圆，风也很轻。';
  const long = sentence.repeat(400); // 12 字 * 400 = 4800 字 → 至少 2 块（UTF-8 每字 3 字节 ≈ 14400B）
  const chunks = splitEdgeChunks(long, 3600);
  assert.ok(chunks.length >= 4, `应切成多块，实际 ${chunks.length}`);
  for (const c of chunks) {
    assert.ok(Buffer.byteLength(escapeXml(c), 'utf8') <= 3600, `块转义后超限：${Buffer.byteLength(escapeXml(c), 'utf8')}`);
    assert.ok(c.length > 0);
    assert.equal(c, c.trim());
  }
  assert.equal(chunks.join(''), long, '分块后拼回应等于原文');
  // XML 特殊字符按转义后长度计：& < > 会放大
  const special = '&'.repeat(800) + '。' + 'a'.repeat(10); // 800 个 & 转义后 4000B > 3600 → 必须切
  const specialChunks = splitEdgeChunks(special, 3600);
  assert.ok(specialChunks.length >= 2);
  for (const c of specialChunks) {
    assert.ok(Buffer.byteLength(escapeXml(c), 'utf8') <= 3600);
  }
  assert.equal(specialChunks.join(''), special);
  // 无标点长串也必须切开
  const noPunct = '啊'.repeat(2000);
  const np = splitEdgeChunks(noPunct, 3600);
  assert.ok(np.length >= 2);
  assert.equal(np.join(''), noPunct);
});

/* ------------------------------ provider 链 ------------------------------ */

test('resolveTtsProviderMode：auto|winrt|minimax|edge|http，大小写/空白/非法值', () => {
  assert.equal(resolveTtsProviderMode(undefined), 'auto');
  assert.equal(resolveTtsProviderMode(''), 'auto');
  assert.equal(resolveTtsProviderMode('  EDGE '), 'edge');
  assert.equal(resolveTtsProviderMode('http'), 'http');
  assert.equal(resolveTtsProviderMode('winrt'), 'winrt');
  assert.equal(resolveTtsProviderMode('minimax'), 'minimax');
  assert.equal(resolveTtsProviderMode('  MiniMax '), 'minimax');
  assert.equal(resolveTtsProviderMode('bing'), 'auto');
});

test('ttsProviderChain：显式强制只走该 provider；auto 按平台 + MINIMAX_API_KEY 是否配置', () => {
  assert.deepEqual(ttsProviderChain('winrt'), ['winrt']);
  assert.deepEqual(ttsProviderChain('minimax'), ['minimax']);
  assert.deepEqual(ttsProviderChain('edge'), ['edge']);
  assert.deepEqual(ttsProviderChain('http'), ['http']);
  const oldKey = process.env.MINIMAX_API_KEY;
  const old = process.env.RADIO_TTS_PROVIDER;
  try {
    // 没配 MiniMax key：保持旧链
    delete process.env.MINIMAX_API_KEY;
    assert.deepEqual(
      ttsProviderChain('auto'),
      process.platform === 'win32' ? ['winrt', 'edge', 'http'] : ['edge', 'http'],
    );
    // 配了 key：minimax 插入到 edge 之前（Windows 仍先 winrt，保留本机 OneCore 语音）
    process.env.MINIMAX_API_KEY = 'sk-test-dummy';
    assert.deepEqual(
      ttsProviderChain('auto'),
      process.platform === 'win32' ? ['winrt', 'minimax', 'edge', 'http'] : ['minimax', 'edge', 'http'],
    );
    assert.deepEqual(ttsProviderChain('minimax'), ['minimax']);

    process.env.RADIO_TTS_PROVIDER = 'edge';
    assert.deepEqual(ttsProviderChain(), ['edge']);
    const status = ttsProviderStatus();
    assert.equal(status.mode, 'edge');
    assert.deepEqual(status.chain, ['edge']);
    assert.equal(status.winrtSupported, process.platform === 'win32');
    assert.deepEqual(status.providers, ['winrt', 'minimax', 'edge', 'http']);
    assert.equal(status.edgeTimeoutMs, 20_000);
    assert.equal(status.httpTimeoutMs, 12_000);
    assert.equal(status.minimaxConfigured, true);
    assert.equal(status.minimaxTimeoutMs, 20_000);
    assert.equal(
      status.minimaxModel,
      process.env.RADIO_TTS_MINIMAX_MODEL?.trim() || process.env.MINIMAX_TTS_MODEL?.trim() || 'speech-02-turbo',
    );
    assert.ok(!JSON.stringify(status).includes('sk-test-dummy'), 'status 不应返回密钥');
    process.env.RADIO_TTS_PROVIDER = 'minimax';
    assert.deepEqual(ttsProviderChain(), ['minimax']);
  } finally {
    if (oldKey === undefined) delete process.env.MINIMAX_API_KEY;
    else process.env.MINIMAX_API_KEY = oldKey;
    if (old === undefined) delete process.env.RADIO_TTS_PROVIDER;
    else process.env.RADIO_TTS_PROVIDER = old;
  }
  assert.equal(TTS_UNAVAILABLE_MESSAGE, '语音合成暂不可用，请稍后重试');
});

/* ------------------------------ MP3 解析 ------------------------------ */

/** 构造 Edge 风格 CBR 帧：48kbps / 24kHz / mono，每帧 144 字节（头 4 字节 + 140 字节负载）。 */
function makeMp3(frames: number, withId3 = false): Buffer {
  const frame = Buffer.alloc(144);
  frame[0] = 0xff;
  frame[1] = 0xf3;
  frame[2] = 0x64;
  frame[3] = 0xc4;
  for (let i = 4; i < frame.length; i++) frame[i] = i & 0xff; // 非零负载，避免被当成全零填充
  const body = Buffer.concat(Array.from({ length: frames }, () => frame));
  return withId3 ? Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20), body]) : body;
}

test('parseMp3 / isMp3Buffer：Edge 48kbps 24kHz mono 帧解析与时长', () => {
  const buf = makeMp3(10);
  assert.equal(isMp3Buffer(buf), true);
  const info = parseMp3(buf);
  assert.ok(info);
  assert.equal(info!.frames, 10);
  assert.equal(info!.bitrateKbps, 48);
  assert.equal(info!.sampleRate, 24000);
  assert.equal(info!.bytes, 1440);
  assert.equal(info!.durationSec, 0.24);
  assert.equal(mp3DurationSec(buf), 0.24);
  assert.equal(mp3Summary(buf), 'mp3 bytes=1440 frames=10 48kbps 24000Hz 0.24s');
});

test('parseMp3：带 ID3v2 头也能跳过；非 mp3 / 过短内容一律拒绝', () => {
  const withId3 = makeMp3(6, true);
  assert.equal(isMp3Buffer(withId3), true);
  assert.equal(mp3DurationSec(withId3), 0.144);
  assert.equal(parseMp3(withId3)?.frames, 6);

  assert.equal(isMp3Buffer(Buffer.from('RIFF....WAVEfmt ')), false);
  assert.equal(isMp3Buffer(Buffer.from('hello world')), false);
  assert.equal(isMp3Buffer(Buffer.alloc(20)), false);
  assert.equal(mp3DurationSec(Buffer.from('not mp3')), 0);
  assert.equal(parseMp3(Buffer.from('not mp3')), null);
});
