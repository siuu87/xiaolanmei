import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';
import { synthesizeEdgeMp3 } from './edgeTts.js';
import { synthesizeHttpMp3 } from './httpTts.js';
import { isMp3Buffer } from './mp3.js';
import {
  minimaxConfigured,
  minimaxModel,
  minimaxTimeoutMs,
  minimaxVoiceForRadio as minimaxVoiceForRadioRaw,
  synthesizeMinimaxMp3,
} from './minimaxTts.js';

/**
 * 夜间电台 TTS 与 WAV/MP3 工具（2026-12-17 M2；2026-12-20 M24 多 provider 化）。
 *
 * 线上 VPS 是 Linux（无 Windows OneCore / 无 ffmpeg），所以 TTS 改成 provider 链，`RADIO_TTS_PROVIDER` 可配：
 *  - `auto`（默认）：配了 `MINIMAX_API_KEY` 时 Windows → winrt → minimax → edge → http；非 Windows（VPS）→ minimax → edge → http；
 *    没配 MiniMax key 时保持旧链（Windows → winrt → edge → http；非 Windows → edge → http）；
 *  - `winrt`：仅 Windows OneCore（powershell.exe + WinRT SpeechSynthesizer，见 tts-winrt.ps1），输出 wav；
 *  - `minimax`：MiniMax speech-02-turbo（用户 key，见 minimaxTts.ts），输出 mp3（128kbps/32kHz）；首选，失败回退 edge → http；
 *  - `edge`：Edge TTS（微软在线朗读，纯 Node 实现，见 edgeTts.ts），输出 mp3；VPS 实测可用；
 *  - `http`：Google / 百度 / 有道 HTTP TTS（见 httpTts.ts），输出 mp3；VPS 实测出口不可达，作本机/其它网络兜底；
 *  - 强制某个 provider（如 `RADIO_TTS_PROVIDER=http`）用于本机测试 Linux 路径。
 * 任何失败统一抛 TtsUnavailableError（message 带内部原因，路由对前端统一 503 + TTS_UNAVAILABLE_MESSAGE）。
 *
 * 缓存：`radio-audio/<sha1>.wav`（winrt，key=text|voice）、`radio-audio/<sha1>.mp3`（edge/http 共用，key=`mp3:${text}|${voice}`），
 * MiniMax 用独立 mp3 缓存 key（`minimax:<model>|<voice_id>|<text>|<voice>`，避免切 provider/换音色后命中旧音频），
 * 同句重复点播不重复合成；URL 是 `/api/radio/files/<name>`（路由同时认 .wav / .mp3）。
 * 数据目录按 env.databasePath 所在目录推导（生产 cwd=后端 时为 后端/data；测试临时库时落到临时目录）。
 * WAV 说明：WinRT 合成出来的 WAV 头部 fmt chunk size=18、data chunk 在 offset 38（不是 44），
 * 所以解析必须按 chunk 遍历；我们写回的 WAV 用标准 44 字节头（fmt size=16, data size=len-44）。
 */

export type RadioVoice = 'kangkang' | 'huihui' | 'yaoyao';
export const RADIO_VOICES: RadioVoice[] = ['kangkang', 'huihui', 'yaoyao'];
const DEFAULT_VOICE: RadioVoice = 'kangkang';
const VOICE_DISPLAY: Record<RadioVoice, string> = {
  kangkang: 'Kangkang',
  huihui: 'Huihui',
  yaoyao: 'Yaoyao',
};
/** Edge TTS 音色映射（与 winrt 音色气质对齐：kangkang 男声 → Yunxi，huihui 女声 → Xiaoxiao，yaoyao → Xiaoyi）；RADIO_TTS_EDGE_VOICE 可整体覆盖。 */
const EDGE_VOICE_BY_RADIO: Record<RadioVoice, string> = {
  kangkang: 'zh-CN-YunxiNeural',
  huihui: 'zh-CN-XiaoxiaoNeural',
  yaoyao: 'zh-CN-XiaoyiNeural',
};
export function edgeVoiceForRadio(voice: RadioVoice): string {
  return process.env.RADIO_TTS_EDGE_VOICE?.trim() || EDGE_VOICE_BY_RADIO[voice];
}

/** MiniMax 音色映射（kangkang 男声→male-qn-jingying，huihui→female-tianmei，yaoyao→female-shaonv）；`RADIO_TTS_MINIMAX_VOICE` 可整体覆盖。 */
export function minimaxVoiceForRadio(voice: RadioVoice): string {
  return minimaxVoiceForRadioRaw(voice);
}

/** 对前端统一的 503 文案（不暴露内部原因；内部原因记服务端日志 / TtsUnavailableError.message）。 */
export const TTS_UNAVAILABLE_MESSAGE = '语音合成暂不可用，请稍后重试';

export type TtsProvider = 'winrt' | 'minimax' | 'edge' | 'http';
export type TtsProviderMode = 'auto' | TtsProvider;
export const TTS_PROVIDER_MODES: TtsProviderMode[] = ['auto', 'winrt', 'minimax', 'edge', 'http'];
const TTS_PROVIDERS: TtsProvider[] = ['winrt', 'minimax', 'edge', 'http'];

const SYNTH_TIMEOUT_MS = 20_000;
const TTS_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tts-winrt.ps1');

/** 语音合成不可用 / 失败；message 是内部原因（记日志用），对外文案由路由统一成 TTS_UNAVAILABLE_MESSAGE。 */
export class TtsUnavailableError extends Error {
  constructor(message = TTS_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'TtsUnavailableError';
  }
}

/** 读 `RADIO_TTS_PROVIDER`（auto|winrt|minimax|edge|http），非法/缺省回 auto。 */
export function resolveTtsProviderMode(raw: string | undefined = process.env.RADIO_TTS_PROVIDER): TtsProviderMode {
  const v = String(raw ?? '').trim().toLowerCase();
  return (TTS_PROVIDER_MODES as string[]).includes(v) ? (v as TtsProviderMode) : 'auto';
}

/**
 * 当前环境要尝试的 provider 顺序：
 *  - auto：配了 MINIMAX_API_KEY 时 win32 → [winrt, minimax, edge, http]；非 win32 → [minimax, edge, http]；
 *          没配 key 时 win32 → [winrt, edge, http]；非 win32 → [edge, http]；
 *  - 显式指定：只试那一个（方便测试/排障，如 RADIO_TTS_PROVIDER=edge 在本机验证 Linux 路径）。
 */
export function ttsProviderChain(mode: TtsProviderMode = resolveTtsProviderMode()): TtsProvider[] {
  if (mode === 'auto') {
    const chain: TtsProvider[] =
      process.platform === 'win32' ? ['winrt', 'minimax', 'edge', 'http'] : ['minimax', 'edge', 'http'];
    return minimaxConfigured() ? chain : chain.filter((p) => p !== 'minimax');
  }
  return [mode];
}

/** 诊断信息（/api/radio/tts/status 用；不含任何密钥，MINIMAX_GROUP_ID 也不返回）。 */
export function ttsProviderStatus() {
  return {
    mode: resolveTtsProviderMode(),
    chain: ttsProviderChain(),
    platform: process.platform,
    providers: TTS_PROVIDERS,
    winrtSupported: process.platform === 'win32',
    minimaxConfigured: minimaxConfigured(),
    minimaxModel: minimaxModel(),
    minimaxVoice:
      process.env.RADIO_TTS_MINIMAX_VOICE?.trim() ||
      'auto(kangkang→male-qn-jingying / huihui→female-tianmei / yaoyao→female-shaonv)',
    minimaxTimeoutMs: minimaxTimeoutMs(),
    edgeVoice: process.env.RADIO_TTS_EDGE_VOICE?.trim() || 'auto(kangkang→Yunxi / huihui→Xiaoxiao / yaoyao→Xiaoyi)',
    edgeTimeoutMs: Number(process.env.RADIO_TTS_EDGE_TIMEOUT_MS ?? 20_000) || 20_000,
    httpTimeoutMs: Number(process.env.RADIO_TTS_HTTP_TIMEOUT_MS ?? 12_000) || 12_000,
  };
}

/** 数据目录：与 DATABASE_PATH 同目录（生产 后端/data；测试临时库则自动隔离）。 */
export function appDataDir(): string {
  return path.dirname(path.resolve(env.databasePath));
}

/** TTS 缓存目录：radio-audio/ */
export function radioAudioDir(): string {
  return path.join(appDataDir(), 'radio-audio');
}

/** 晚安页音频 / 小剧场旁白目录：sleep-audio/（sleepAudio.ts 也用这个目录） */
export function sleepAudioDir(): string {
  return path.join(appDataDir(), 'sleep-audio');
}

export function normalizeVoice(voice: unknown): RadioVoice {
  return typeof voice === 'string' && (RADIO_VOICES as string[]).includes(voice)
    ? (voice as RadioVoice)
    : DEFAULT_VOICE;
}

export interface WavFormat {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
}

export interface ParsedWav {
  format: WavFormat;
  pcm: Buffer;
}

/** 解析 WAV（按 chunk 遍历，兼容 fmt size=18 / data 不在 44 字节处的 WinRT 输出）。 */
export function parseWav(buf: Buffer): ParsedWav | null {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let format: WavFormat | null = null;
  let pcm: Buffer | null = null;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= buf.length) {
      format = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      const end = Math.min(buf.length, body + size);
      pcm = buf.subarray(body, end);
    }
    off = body + size + (size % 2); // chunk 按偶数字节对齐
    if (size <= 0 && id !== 'data') break; // 防御坏文件死循环
  }
  if (!format || !pcm || format.audioFormat !== 1) return null;
  return { format, pcm };
}

/** 生成标准 44 字节头的 PCM WAV（16bit / mono / 16kHz 由 format 决定）。 */
export function buildWav(pcm: Buffer, format: WavFormat): Buffer {
  const channels = Math.max(1, format.channels || 1);
  const bits = Math.max(8, format.bitsPerSample || 16);
  const rate = Math.max(8000, format.sampleRate || 16000);
  const blockAlign = channels * (bits / 8);
  const byteRate = rate * blockAlign;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bits, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** PCM 时长（秒）。 */
export function wavDurationSec(pcmLength: number, format: WavFormat): number {
  const bytesPerSec = format.sampleRate * Math.max(1, format.channels) * Math.max(1, format.bitsPerSample / 8);
  return bytesPerSec > 0 ? pcmLength / bytesPerSec : 0;
}

export function sameWavFormat(a: WavFormat, b: WavFormat): boolean {
  return (
    a.audioFormat === b.audioFormat &&
    a.channels === b.channels &&
    a.sampleRate === b.sampleRate &&
    a.bitsPerSample === b.bitsPerSample
  );
}

// 串行队列：TTS 合成一次只跑一个（避免多个 PowerShell 同时抢语音引擎 / 重复合成同一句）；失败不阻塞后续任务。
let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function runPowerShell(script: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
        { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
      );
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    let stderr = '';
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish(new Error(`语音合成超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000);
    });
    child.on('error', (err) => finish(new Error(`启动语音合成失败：${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) finish();
      else
        finish(
          new Error(
            `语音合成进程退出码 ${code}${stderr.trim() ? `：${stderr.trim().slice(0, 300)}` : ''}`,
          ),
        );
    });
  });
}

export interface SynthesizedSpeech {
  /** 可直接给前端 <audio> 的 URL：/api/radio/files/<sha1>.wav 或 .mp3 */
  url: string;
  voice: RadioVoice;
  cached: boolean;
  filePath: string;
  /** audio/wav（winrt）或 audio/mpeg（edge/http） */
  mime: 'audio/wav' | 'audio/mpeg';
  ext: 'wav' | 'mp3';
  /** 实际产出该音频的 provider */
  provider: TtsProvider;
}

export interface SynthesizeOptions {
  /** 限定 provider 顺序（不传 = 按 RADIO_TTS_PROVIDER / 平台自动决定） */
  providers?: TtsProvider[];
  /** 覆盖 MiniMax voice_id（默认 RADIO_TTS_MINIMAX_VOICE 或电台音色映射） */
  minimaxVoice?: string;
  /** 覆盖 Edge 音色短名（默认 RADIO_TTS_EDGE_VOICE 或 zh-CN-XiaoxiaoNeural） */
  edgeVoice?: string;
}

function wavCacheHit(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).size > 44;
  } catch {
    return false;
  }
}

function mp3CacheHit(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).size > 500;
  } catch {
    return false;
  }
}

/** Windows OneCore（winrt）合成：wav，key=text|voice。 */
async function synthWinrt(text: string, voice: RadioVoice, cachedOnly = false): Promise<SynthesizedSpeech> {
  if (process.platform !== 'win32') throw new TtsUnavailableError('winrt 只支持 Windows');
  const hash = crypto.createHash('sha1').update(`${text}|${voice}`).digest('hex');
  const filePath = path.join(radioAudioDir(), `${hash}.wav`);
  const url = `/api/radio/files/${hash}.wav`;
  const base = { url, voice, filePath, mime: 'audio/wav' as const, ext: 'wav' as const, provider: 'winrt' as const };
  if (wavCacheHit(filePath)) return { ...base, cached: true };
  if (cachedOnly) throw new TtsUnavailableError('winrt 缓存未命中');

  return enqueue(async () => {
    if (wavCacheHit(filePath)) return { ...base, cached: true };
    const dir = radioAudioDir();
    fs.mkdirSync(dir, { recursive: true });
    const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const textFile = path.join(os.tmpdir(), `blueberry-tts-${token}.txt`);
    const outFile = path.join(dir, `.tmp-${token}.wav`);
    try {
      fs.writeFileSync(textFile, text, 'utf8');
      await runPowerShell(TTS_SCRIPT, [textFile, VOICE_DISPLAY[voice], outFile], SYNTH_TIMEOUT_MS);
      let size = 0;
      try {
        size = fs.statSync(outFile).size;
      } catch {
        size = 0;
      }
      if (size <= 44) throw new TtsUnavailableError('语音合成没有产出有效音频');
      fs.renameSync(outFile, filePath);
      return { ...base, cached: false };
    } catch (err) {
      if (err instanceof TtsUnavailableError) throw err;
      throw new TtsUnavailableError(`语音合成失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      for (const f of [textFile, outFile]) {
        try {
          fs.rmSync(f, { force: true });
        } catch {
          /* ignore */
        }
      }
    }
  });
}

/**
 * MiniMax / Edge / HTTP 合成：mp3。
 * MiniMax 用独立缓存 key（`minimax:<model>|<voice_id>|<text>|<voice>`），换 provider/音色/模型后不会命中旧音频；
 * Edge/HTTP 沿用 `mp3:${text}|${voice}`。
 */
async function synthMp3(
  text: string,
  voice: RadioVoice,
  provider: 'minimax' | 'edge' | 'http',
  opts: SynthesizeOptions,
  cachedOnly = false,
): Promise<SynthesizedSpeech> {
  const cacheKey =
    provider === 'minimax'
      ? `minimax:${minimaxModel()}|${minimaxVoiceForRadio(voice)}|${text}|${voice}`
      : `mp3:${text}|${voice}`;
  const hash = crypto.createHash('sha1').update(cacheKey).digest('hex');
  const filePath = path.join(radioAudioDir(), `${hash}.mp3`);
  const url = `/api/radio/files/${hash}.mp3`;
  const base = { url, voice, filePath, mime: 'audio/mpeg' as const, ext: 'mp3' as const, provider };
  if (mp3CacheHit(filePath)) return { ...base, cached: true };
  if (cachedOnly) throw new TtsUnavailableError(`${provider} 缓存未命中`);

  return enqueue(async () => {
    if (mp3CacheHit(filePath)) return { ...base, cached: true };
    const dir = radioAudioDir();
    fs.mkdirSync(dir, { recursive: true });
    const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const outFile = path.join(dir, `.tmp-${token}.mp3`);
    try {
      const result =
        provider === 'minimax'
          ? await synthesizeMinimaxMp3(text, { voice: opts.minimaxVoice ?? minimaxVoiceForRadio(voice) })
          : provider === 'edge'
            ? await synthesizeEdgeMp3(text, { voice: opts.edgeVoice ?? edgeVoiceForRadio(voice) })
            : await synthesizeHttpMp3(text);
      if (!result.audio || result.audio.length <= 500 || !isMp3Buffer(result.audio)) {
        throw new TtsUnavailableError(`${provider} 返回的不是有效 mp3（${result.audio?.length ?? 0}B）`);
      }
      fs.writeFileSync(outFile, result.audio);
      fs.renameSync(outFile, filePath);
      return { ...base, cached: false };
    } catch (err) {
      if (err instanceof TtsUnavailableError) throw err;
      throw new TtsUnavailableError(`${provider} 合成失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      try {
        fs.rmSync(outFile, { force: true });
      } catch {
        /* ignore */
      }
    }
  });
}

const PROVIDER_LABEL: Record<TtsProvider, string> = {
  winrt: 'WinRT 本机语音',
  minimax: 'MiniMax TTS',
  edge: 'Edge TTS',
  http: 'HTTP TTS',
};

/**
 * 合成一段语音（带缓存，按 provider 链自动回退）。失败抛 TtsUnavailableError（message 带内部原因）。
 * 调用方应保证 text 已 trim 且非空；空文本这里直接抛。
 */
export async function synthesizeSpeech(
  rawText: string,
  rawVoice?: string,
  opts: SynthesizeOptions = {},
): Promise<SynthesizedSpeech> {
  const text = String(rawText ?? '').trim();
  if (!text) throw new TtsUnavailableError('text 为空，不能合成');
  const voice = normalizeVoice(rawVoice);
  const chain = opts.providers && opts.providers.length > 0 ? opts.providers : ttsProviderChain();
  const reasons: string[] = [];
  for (const provider of chain) {
    try {
      if (provider === 'winrt') return await synthWinrt(text, voice);
      return await synthMp3(text, voice, provider, opts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reasons.push(`${PROVIDER_LABEL[provider]}：${msg}`);
      // 非 Windows 下 winrt 必然不可用，不用记成失败原因噪音（auto 链里已排除；显式强制时保留）
      if (provider === 'winrt' && process.platform !== 'win32' && (opts.providers ?? []).length === 0) reasons.pop();
    }
  }
  throw new TtsUnavailableError(`${TTS_UNAVAILABLE_MESSAGE}（${reasons.join('；') || '没有可用的语音合成方式'}）`);
}

/** 仅检查缓存（不触发合成）：往期拼接时优先用已缓存的分段，避免重复合成。 */
export async function synthesizeSpeechCachedOnly(
  rawText: string,
  rawVoice?: string,
  opts: SynthesizeOptions = {},
): Promise<SynthesizedSpeech | null> {
  const text = String(rawText ?? '').trim();
  if (!text) return null;
  const voice = normalizeVoice(rawVoice);
  const chain = opts.providers && opts.providers.length > 0 ? opts.providers : ttsProviderChain();
  for (const provider of chain) {
    try {
      if (provider === 'winrt') return await synthWinrt(text, voice, true);
      return await synthMp3(text, voice, provider, opts, true);
    } catch {
      /* 该 provider 无缓存，继续 */
    }
  }
  return null;
}
