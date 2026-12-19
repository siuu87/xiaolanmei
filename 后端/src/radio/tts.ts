import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';

/**
 * 夜间电台 TTS 与 WAV 工具（2026-12-17 M2）。
 *
 * - 只用 Windows 自带 OneCore 离线语音（powershell.exe + WinRT SpeechSynthesizer，见 tts-winrt.ps1）；
 *   Edge TTS 已确认不可用（403），不要用；非 Windows 一律视为不可用。
 * - 合成结果按 sha1(text + '|' + voice) 缓存为 `radio-audio/<sha1>.wav`，同句重复点播不重复合成。
 * - 合成走子进程，模块内用串行队列排队（避免多个 PowerShell 同时抢语音引擎），单次 20s 超时。
 * - 任何失败统一抛 TtsUnavailableError（带内部原因），路由 catch 后对前端只回 503「本机语音服务不可用」。
 * - 数据目录按 env.databasePath 所在目录推导（生产 cwd=后端 时为 后端/data；测试临时库时落到临时目录，
 *   这样测试不会碰真实 data/）。小剧场追加写 `sleep-audio/ep-<episodeId>.wav`，与 sleepAudio.ts 同目录。
 * - WAV 说明：WinRT 合成出来的 WAV 头部 fmt chunk size=18、data chunk 在 offset 38（不是 44），
 *   所以解析必须按 chunk 遍历；我们写回的 WAV 用标准 44 字节头（fmt size=16, data size=len-44）。
 */

export type RadioVoice = 'kangkang' | 'huihui' | 'yaoyao';
export const RADIO_VOICES: RadioVoice[] = ['kangkang', 'huihui', 'yaoyao'];
const DEFAULT_VOICE: RadioVoice = 'kangkang';
const VOICE_DISPLAY: Record<RadioVoice, string> = {
  kangkang: 'Kangkang',
  huihui: 'Huihui',
  yaoyao: 'Yaoyao',
};

const SYNTH_TIMEOUT_MS = 20_000;
const TTS_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tts-winrt.ps1');

/** 本机语音合成不可用 / 失败；message 是内部原因（记日志用），对外文案由路由统一成 503。 */
export class TtsUnavailableError extends Error {
  constructor(message = '本机语音服务不可用') {
    super(message);
    this.name = 'TtsUnavailableError';
  }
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

// 串行队列：TTS 子进程一次只跑一个，避免 Concurrent 抢语音引擎；失败不阻塞后续任务。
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
  /** 可直接给前端 <audio> 的 URL：/api/radio/files/<sha1>.wav */
  url: string;
  voice: RadioVoice;
  cached: boolean;
  filePath: string;
}

/**
 * 合成一段语音（带缓存）。失败抛 TtsUnavailableError（message 为内部原因）。
 * 注意：调用方应保证 text 已 trim 且非空；空文本这里直接抛。
 */
export async function synthesizeSpeech(rawText: string, rawVoice?: string): Promise<SynthesizedSpeech> {
  const text = String(rawText ?? '').trim();
  if (!text) throw new TtsUnavailableError('text 为空，不能合成');
  if (process.platform !== 'win32') throw new TtsUnavailableError('本机语音服务只支持 Windows');

  const voice = normalizeVoice(rawVoice);
  const hash = crypto.createHash('sha1').update(`${text}|${voice}`).digest('hex');
  const filePath = path.join(radioAudioDir(), `${hash}.wav`);
  const url = `/api/radio/files/${hash}.wav`;

  const hit = (): boolean => {
    try {
      return fs.existsSync(filePath) && fs.statSync(filePath).size > 44;
    } catch {
      return false;
    }
  };
  if (hit()) return { url, voice, cached: true, filePath };

  return enqueue(async () => {
    if (hit()) return { url, voice, cached: true, filePath };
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
      return { url, voice, cached: false, filePath };
    } catch (err) {
      if (err instanceof TtsUnavailableError) throw err;
      throw new TtsUnavailableError(
        `语音合成失败：${err instanceof Error ? err.message : String(err)}`,
      );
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
