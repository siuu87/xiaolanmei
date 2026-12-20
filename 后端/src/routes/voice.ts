import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';
import {
  minimaxChatVoice,
  minimaxConfigured,
  minimaxModel,
  synthesizeMinimaxMp3,
} from '../radio/minimaxTts.js';
import { minimaxAsrModel, transcribeMinimaxAudio } from '../radio/minimaxAsr.js';
import { isMp3Buffer, mp3DurationSec } from '../radio/mp3.js';

/**
 * 聊天「双向语音」（2026-12-20 用户要求）：我也能发语音他听、他也能发语音我听。
 *
 *  - `POST /api/voice/transcribe`：前端把麦克风录音（MediaRecorder → 解码 → 16k 单声道 WAV → base64）传上来，
 *    落盘 `voice-notes/v-*.wav`，再走 MiniMax ASR（asr-1.0）转成文字 → 返回 `{ url, ms, text }`；
 *    前端用这段文字当用户消息发给模型（用户"说"给他听），气泡里放真实录音。
 *  - `POST /api/voice/tts`：助手回复正文 → MiniMax TTS（模型 `speech-02-turbo`、音色 `baiqi_8787`，用户指定）
 *    → `voice-notes/<sha1>.mp3`（按文本缓存）→ 返回 `{ url, ms }`；前端挂到该条助手消息上，语音气泡真实播放。
 *  - `GET /api/voice/files/:name`：回读音频（mp3 / wav / …）。
 *
 * 音频目录跟随 DATABASE_PATH 所在目录（`voice-notes/`），测试临时库自动隔离。
 * 密钥只读 `MINIMAX_API_KEY`，任何响应/日志都不回显。
 */

const MAX_UPLOAD_BYTES = 24 * 1024 * 1024;
const TRANSCRIBE_BODY_LIMIT = 34 * 1024 * 1024;
/** 聊天朗读文本上限：助手长回复（几百到几千字）要能整条读出来，不再 3000 字就砍。
 *  6000 字 ≈ 20 多分钟语音；确实超过才按句末标点截断（truncated: true）。 */
const CHAT_TTS_MAX_CHARS = 6000;
/** 分块大小：每块 ≤ 400 字单独合成，再按顺序拼成一个 mp3 —— 长文本不截断、单块失败可重试、总耗时可控。 */
const CHAT_TTS_CHUNK_CHARS = 400;
/** 单块合成超时（毫秒）；可用 VOICE_TTS_CHUNK_TIMEOUT_MS 覆盖。 */
const CHAT_TTS_CHUNK_TIMEOUT_MS = 30_000;
/** 单块最多尝试次数（第 1 次 + 瞬时失败重试 1 次）；MiniMax 业务错误不重试。 */
const CHAT_TTS_MAX_ATTEMPTS = 2;

const AUDIO_MIME: Record<string, string> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/webm': 'webm',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
};

const EXT_MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  webm: 'audio/webm',
  aac: 'audio/aac',
  flac: 'audio/flac',
  aiff: 'audio/aiff',
};

export function voiceNotesDir(): string {
  const dir = path.join(path.dirname(path.resolve(env.databasePath)), 'voice-notes');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 从 WAV 头算时长（毫秒）：data 字节数 / byteRate；非法/非 WAV 返回 null。 */
export function wavDurationMs(buf: Buffer): number | null {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12;
  let byteRate = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ' && off + 16 + 8 <= buf.length) {
      byteRate = buf.readUInt32LE(off + 16);
    } else if (id === 'data') {
      // 有些编码器把 data size 写成 0/0xFFFFFFFF（流式），按剩余字节兜底
      const dataSize = size > 0 && size !== 0xffffffff && off + 8 + size <= buf.length ? size : buf.length - (off + 8);
      if (byteRate > 0 && dataSize > 0) return Math.round((dataSize / byteRate) * 1000);
      return null;
    }
    off += 8 + size + (size % 2);
  }
  return null;
}

/** 朗读文本截断：≤ 上限原样；否则在 [80% 上限, 上限] 内找最后一个句末标点/换行切。 */
export function truncateForSpeech(text: string, max = CHAT_TTS_MAX_CHARS): { text: string; truncated: boolean } {
  const trimmed = String(text ?? '').trim();
  if (trimmed.length <= max) return { text: trimmed, truncated: false };
  const head = trimmed.slice(0, max);
  let cut = -1;
  for (let i = head.length - 1; i >= Math.floor(max * 0.8); i--) {
    if ('。！？!?…\n；;'.includes(head[i])) {
      cut = i + 1;
      break;
    }
  }
  if (cut < 0) {
    // 没有句末标点就退到逗号/顿号，再不行硬切
    for (let i = head.length - 1; i >= Math.floor(max * 0.8); i--) {
      if ('，,、 '.includes(head[i])) {
        cut = i;
        break;
      }
    }
  }
  if (cut < 0) cut = max;
  return { text: head.slice(0, cut).trimEnd(), truncated: true };
}

/**
 * 把要朗读的长文本切成 ≤ maxChars 的若干块：优先在句末标点切，其次逗号/顿号/冒号/空白，最后硬切；
 * 不会把代理对（emoji 等）劈成两半。短文本原样返回一块（不改动原有单块请求的文本）。
 * 注意：与 httpTts.splitHttpChunks 不同，这里保留原文空白/换行（朗读节奏）且只在超长时启用。
 */
export function splitSpeechChunks(text: string, maxChars = CHAT_TTS_CHUNK_CHARS): string[] {
  const clean = String(text ?? '').trim();
  if (!clean) return [];
  const rawLimit = Number.isFinite(maxChars) ? Math.floor(maxChars) : CHAT_TTS_CHUNK_CHARS;
  const limit = Math.max(20, rawLimit);
  if (clean.length <= limit) return [clean];
  const hard = /[。！？!?…；;，,、\n]/;
  const soft = /[，,、：:\s]/;
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > limit) {
    let cut = -1;
    for (let i = limit; i > Math.floor(limit * 0.5); i--) {
      if (hard.test(rest[i - 1])) {
        cut = i;
        break;
      }
    }
    if (cut < 0) {
      for (let i = limit; i > Math.floor(limit * 0.5); i--) {
        if (soft.test(rest[i - 1])) {
          cut = i;
          break;
        }
      }
    }
    if (cut < 0) cut = limit;
    // 不把代理对（emoji 等）劈成两半
    if (cut > 1) {
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    }
    const piece = rest.slice(0, cut).trim();
    if (piece) chunks.push(piece);
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/**
 * 去掉一段 mp3 自带的 ID3v2 头 / ID3v1 尾，只保留音频帧，方便多段无缝拼成一个 mp3。
 * 不是 ID3 开头、或去掉后不像 mp3 帧就原样返回（不破坏原有单块数据）。
 */
function mp3AudioPayload(buf: Buffer): Buffer {
  let start = 0;
  if (buf.length >= 10 && buf.toString('latin1', 0, 3) === 'ID3') {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    const footer = (buf[5] & 0x10) !== 0 ? 10 : 0;
    const off = 10 + size + footer;
    if (off < buf.length) start = off;
  }
  let end = buf.length;
  if (end - start > 128 && buf.toString('latin1', end - 128, end - 125) === 'TAG') end -= 128;
  if (start === 0 && end === buf.length) return buf;
  const payload = buf.subarray(start, end);
  if (payload.length < 100 || payload[0] !== 0xff || (payload[1] & 0xe0) !== 0xe0) return buf;
  return payload;
}

/** 分块合成的单块重试策略：网络错误 / 超时 / 5xx / 非 JSON / 空音频可以重试；MiniMax 业务错误（key、参数不对）不重试。 */
function isRetryableTtsError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err);
  if (/业务错误|未配置|文本为空|不合法|格式异常/.test(msg)) return false;
  return true;
}

/**
 * 聊天 TTS 的超时预算：单块默认 30s；整次默认 ≥60s 且随分块数放宽（块数×单块超时+15s），
 * VOICE_TTS_TIMEOUT_MS 显式配置时按配置值作为总预算（兼容旧部署）。
 */
function chatTtsBudget(chunkCount: number): { chunkMs: number; totalMs: number } {
  const chunkEnv = Number(process.env.VOICE_TTS_CHUNK_TIMEOUT_MS ?? CHAT_TTS_CHUNK_TIMEOUT_MS);
  const chunkMs = Number.isFinite(chunkEnv) && chunkEnv > 0 ? Math.max(3000, Math.round(chunkEnv)) : CHAT_TTS_CHUNK_TIMEOUT_MS;
  const totalEnvRaw = process.env.VOICE_TTS_TIMEOUT_MS;
  const totalEnv = totalEnvRaw === undefined || totalEnvRaw === '' ? NaN : Number(totalEnvRaw);
  const totalMs =
    Number.isFinite(totalEnv) && totalEnv > 0
      ? Math.max(3000, Math.round(totalEnv))
      : Math.max(60_000, chunkMs * Math.max(1, chunkCount) + 15_000);
  return { chunkMs, totalMs };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function voiceRoutes(app: FastifyInstance): Promise<void> {
  /** 能力探测（不含任何密钥）：前端/QA 可确认聊天语音是否可用。 */
  app.get('/voice/status', async (_req, reply) => {
    reply.send({
      ok: true,
      configured: minimaxConfigured(),
      voice: minimaxChatVoice(),
      model: minimaxModel(),
      asrModel: minimaxAsrModel(),
      dir: path.basename(voiceNotesDir()),
      maxChars: CHAT_TTS_MAX_CHARS,
      chunkChars: CHAT_TTS_CHUNK_CHARS,
    });
  });

  /**
   * 语音 → 文字（用户发语音消息）：上传音频（base64），落盘 + MiniMax ASR 转写。
   * 成功 200 `{ url, ext, mime, size, ms, text, asr:'ok' }`；
   * 识别失败 502 `{ error: '语音转文字失败…' }`（并删掉刚落盘的音频，避免孤儿文件）；未配置 503。
   */
  app.post('/voice/transcribe', { bodyLimit: TRANSCRIBE_BODY_LIMIT }, async (req, reply) => {
    const body = (req.body ?? {}) as { audio?: unknown; mime?: unknown; ms?: unknown };
    if (!minimaxConfigured()) {
      reply.code(503).send({ error: '语音识别暂不可用：服务端未配置 MINIMAX_API_KEY' });
      return;
    }
    let raw = typeof body.audio === 'string' ? body.audio.trim() : '';
    if (!raw) {
      reply.code(400).send({ error: '缺少语音数据（audio）' });
      return;
    }
    const comma = raw.indexOf(',');
    if (raw.startsWith('data:') && comma > 0) raw = raw.slice(comma + 1);
    let buf: Buffer;
    try {
      buf = Buffer.from(raw, 'base64');
    } catch {
      reply.code(400).send({ error: '语音数据不是合法 base64' });
      return;
    }
    if (buf.length === 0) {
      reply.code(400).send({ error: '语音数据为空' });
      return;
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
      reply.code(413).send({ error: `语音太大（${(buf.length / 1024 / 1024).toFixed(1)}MB，上限 ${MAX_UPLOAD_BYTES / 1024 / 1024}MB）` });
      return;
    }
    const reqMime = String(body.mime ?? '').toLowerCase().split(';')[0].trim();
    let ext = AUDIO_MIME[reqMime] ?? '';
    let mime = ext ? (EXT_MIME[ext] ?? reqMime) : '';
    if (!ext) {
      // mime 没给/不规范时按内容兜底：WAV 的 RIFF 头
      if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
        ext = 'wav';
        mime = 'audio/wav';
      } else {
        reply.code(400).send({ error: '不支持的语音格式（支持 WAV / MP3 / M4A / OGG / WEBM / AAC / FLAC）' });
        return;
      }
    }
    const dir = voiceNotesDir();
    const fname = `v-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    const full = path.join(dir, fname);
    fs.writeFileSync(full, buf);

    let asr;
    try {
      asr = await transcribeMinimaxAudio(buf, { mime, filename: `voice.${ext}` });
    } catch (err) {
      try {
        fs.unlinkSync(full);
      } catch {
        /* ignore */
      }
      const detail = String((err as Error)?.message ?? err).slice(0, 160);
      req.log.warn({ err: detail }, '[voice] MiniMax ASR 失败');
      reply.code(502).send({ error: `语音转文字失败，请再试一次（${detail}）` });
      return;
    }
    const fallbackMs = Number(body.ms);
    const wavMs = ext === 'wav' ? wavDurationMs(buf) : null;
    const ms = Math.max(
      300,
      Math.round(asr.durationMs || wavMs || (Number.isFinite(fallbackMs) && fallbackMs > 0 ? fallbackMs : 0) || 1000),
    );
    reply.send({
      ok: true,
      url: `/api/voice/files/${fname}`,
      ext,
      mime,
      size: buf.length,
      ms,
      text: asr.text,
      asr: 'ok',
      elapsedMs: asr.elapsedMs,
    });
  });

  /**
   * 文字 → 语音（助手回复朗读）：`{ text }` → MiniMax TTS（speech-02-turbo / baiqi_8787）→ mp3。
   * 结果按 `sha1(chat-voice|model|voice|text)` 缓存在 voice-notes/<sha1>.mp3；重复同一句直接命中。
   */
  app.post('/voice/tts', async (req, reply) => {
    const body = (req.body ?? {}) as { text?: unknown; voice?: unknown };
    if (!minimaxConfigured()) {
      reply.code(503).send({ error: '语音合成暂不可用：服务端未配置 MINIMAX_API_KEY' });
      return;
    }
    const rawText = typeof body.text === 'string' ? body.text.trim() : '';
    if (!rawText) {
      reply.code(400).send({ error: '缺少要朗读的文字（text）' });
      return;
    }
    const { text, truncated } = truncateForSpeech(rawText);
    if (!text) {
      reply.code(400).send({ error: '缺少要朗读的文字（text）' });
      return;
    }
    const voice =
      typeof body.voice === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(body.voice.trim())
        ? body.voice.trim()
        : minimaxChatVoice();
    const model = minimaxModel();
    const dir = voiceNotesDir();
    const hash = crypto.createHash('sha1').update(`chat-voice|${model}|${voice}|${text}`).digest('hex');
    const fname = `${hash}.mp3`;
    const full = path.join(dir, fname);
    const chunks = splitSpeechChunks(text);
    try {
      if (fs.existsSync(full)) {
        const existed = fs.readFileSync(full);
        if (isMp3Buffer(existed)) {
          const ms = Math.max(300, Math.round(mp3DurationSec(existed) * 1000) || 1000);
          reply.send({ ok: true, provider: 'minimax', url: `/api/voice/files/${fname}`, ext: 'mp3', mime: 'audio/mpeg', size: existed.length, ms, voice, model, cached: true, truncated, chunks: chunks.length });
          return;
        }
      }
    } catch {
      /* 缓存坏了就重新合成 */
    }
    // 长文本分块合成：每块 ≤ CHAT_TTS_CHUNK_CHARS 字、单独超时、瞬时失败重试一次；最后按顺序拼成一个 mp3。
    // 短文本（≤ 一块）仍是原来的单次请求，请求体 / 缓存 / 耗时不变。
    const multi = chunks.length > 1;
    const { chunkMs, totalMs } = chatTtsBudget(chunks.length);
    const startedAt = Date.now();
    const parts: Buffer[] = [];
    try {
      for (let i = 0; i < chunks.length; i++) {
        let lastErr: unknown;
        let ok = false;
        for (let attempt = 1; attempt <= CHAT_TTS_MAX_ATTEMPTS && !ok; attempt++) {
          const remaining = totalMs - (Date.now() - startedAt);
          if (remaining < 1000) {
            lastErr = new Error(`MiniMax TTS 超时（总预算 ${Math.round(totalMs / 1000)}s，已合成 ${i}/${chunks.length} 段）`);
            break;
          }
          try {
            const r = await synthesizeMinimaxMp3(chunks[i], {
              voice,
              model,
              timeoutMs: Math.min(chunkMs, remaining),
            });
            // 多段拼接时逐块去掉 ID3 头/尾，避免中间夹着 ID3 标签让部分播放器卡顿或算短时长；单块保持原样。
            parts.push(multi ? mp3AudioPayload(r.audio) : r.audio);
            ok = true;
          } catch (err) {
            lastErr = err;
            // 瞬时失败（网络/超时/5xx/坏响应）隔一会儿重试一次；MiniMax 业务错误立刻失败
            if (attempt < CHAT_TTS_MAX_ATTEMPTS && isRetryableTtsError(err)) await sleep(250);
            else break;
          }
        }
        if (!ok) throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
      }
    } catch (err) {
      const detail = String((err as Error)?.message ?? err).slice(0, 160);
      req.log.warn({ err: detail, chunks: chunks.length }, '[voice] MiniMax TTS 失败');
      reply.code(502).send({ error: `语音合成失败：${detail}` });
      return;
    }
    const audio = parts.length === 1 ? parts[0] : Buffer.concat(parts);
    if (!isMp3Buffer(audio)) {
      req.log.warn({ bytes: audio.length, chunks: chunks.length }, '[voice] TTS 分块拼接结果不是有效 mp3');
      reply.code(502).send({ error: '语音合成失败：分块拼接结果不是有效 mp3' });
      return;
    }
    try {
      fs.writeFileSync(full, audio);
    } catch (err) {
      req.log.warn({ err: String((err as Error)?.message ?? err) }, '[voice] 写入语音失败');
    }
    const ms = Math.max(300, Math.round(mp3DurationSec(audio) * 1000) || 1000);
    reply.send({
      ok: true,
      provider: 'minimax',
      url: `/api/voice/files/${fname}`,
      ext: 'mp3',
      mime: 'audio/mpeg',
      size: audio.length,
      ms,
      voice,
      model,
      cached: false,
      truncated,
      chunks: chunks.length,
      elapsedMs: Date.now() - startedAt,
    });
  });

  /** 回读语音文件（供 <audio src> 播放 / 下载）。 */
  app.get('/voice/files/:name', async (req, reply) => {
    const { name } = req.params as { name: string };
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) {
      reply.code(400).send({ error: '非法文件名' });
      return;
    }
    const full = path.join(voiceNotesDir(), name);
    if (!fs.existsSync(full)) {
      reply.code(404).send({ error: '文件不存在' });
      return;
    }
    const ext = path.extname(name).slice(1).toLowerCase();
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    reply.type(EXT_MIME[ext] ?? 'application/octet-stream').send(fs.readFileSync(full));
  });
}
