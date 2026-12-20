/**
 * 极简 MP3 解析工具（2026-12-20 M24）—— 给电台 TTS / 往期录音用。
 *
 * 线上 VPS 没有 ffmpeg，Edge TTS 与 HTTP TTS 都直接返回 mp3；这里不依赖任何库，
 * 只按 MPEG 帧头（Layer III）解析帧长 / 采样率 / 码率来估算时长（用于 sleep_audio.duration 与往期列表展示）。
 * 只做「校验 + 时长估算」，不解码音频（播放交给浏览器 <audio>）。
 */

const BITRATE_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATE_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLE_RATE_V1 = [44100, 48000, 32000];
const SAMPLE_RATE_V2 = [22050, 24000, 16000];
const SAMPLE_RATE_V25 = [11025, 12000, 8000];

export interface Mp3FrameInfo {
  /** 整帧字节数（含帧头） */
  frameLen: number;
  /** 每帧采样数（MPEG1=1152，MPEG2/2.5=576） */
  samples: number;
  sampleRate: number;
  bitrateKbps: number;
}

export interface Mp3Info {
  durationSec: number;
  frames: number;
  sampleRate: number;
  bitrateKbps: number;
  bytes: number;
}

/** 解析一个 MPEG Layer III 帧头；不是合法帧头返回 null。 */
export function parseMp3Frame(buf: Buffer, off: number): Mp3FrameInfo | null {
  if (off < 0 || off + 4 > buf.length) return null;
  if (buf[off] !== 0xff || (buf[off + 1] & 0xe0) !== 0xe0) return null;
  const verBits = (buf[off + 1] >> 3) & 0x03;
  const layerBits = (buf[off + 1] >> 1) & 0x03;
  if (verBits === 1 || layerBits !== 1) return null; // 只认 Layer III（mp3）
  const brIdx = (buf[off + 2] >> 4) & 0x0f;
  const srIdx = (buf[off + 2] >> 2) & 0x03;
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const ver = verBits === 3 ? 1 : verBits === 2 ? 2 : 25;
  const bitrateKbps = (ver === 1 ? BITRATE_V1_L3 : BITRATE_V2_L3)[brIdx];
  const sampleRate = (ver === 1 ? SAMPLE_RATE_V1 : ver === 2 ? SAMPLE_RATE_V2 : SAMPLE_RATE_V25)[srIdx];
  if (!bitrateKbps || !sampleRate) return null;
  const padding = (buf[off + 2] >> 1) & 0x01;
  const samples = ver === 1 ? 1152 : 576;
  const frameLen = Math.floor(((ver === 1 ? 144 : 72) * bitrateKbps * 1000) / sampleRate) + padding;
  if (frameLen < 24) return null;
  return { frameLen, samples, sampleRate, bitrateKbps };
}

/** 跳过开头的 ID3v2 标签（若存在），返回音频帧起始偏移。 */
export function skipId3v2(buf: Buffer): number {
  if (buf.length >= 10 && buf.toString('latin1', 0, 3) === 'ID3') {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    const footer = (buf[5] & 0x10) !== 0 ? 10 : 0;
    const off = 10 + size + footer;
    if (off < buf.length) return off;
  }
  return 0;
}

/**
 * 扫描 MP3 帧估算时长。允许拼接的多段 CBR 文件（Edge 分块 / 多段往期）：
 * 从首个帧起按帧长前进，遇到坏帧就向后找下一个同步字（最多连续跳 4KB）；至少 2 帧才算有效。
 */
export function parseMp3(buf: Buffer): Mp3Info | null {
  if (!Buffer.isBuffer(buf) || buf.length < 100) return null;
  let off = skipId3v2(buf);
  // 定位第一个合法帧头（最多前 4KB）
  const first = findFrame(buf, off, Math.min(buf.length, off + 4096));
  if (first === -1) return null;
  off = first;
  let frames = 0;
  let totalSamples = 0;
  let sampleRate = 0;
  let bitrateKbps = 0;
  let bytes = 0;
  while (off + 4 <= buf.length) {
    const info = parseMp3Frame(buf, off);
    if (info && off + info.frameLen <= buf.length) {
      if (frames === 0) {
        sampleRate = info.sampleRate;
        bitrateKbps = info.bitrateKbps;
      }
      frames++;
      totalSamples += info.samples;
      bytes += info.frameLen;
      off += info.frameLen;
      continue;
    }
    // 坏帧 / 标签：向后找下一个同步字（跳过可能嵌在中间的 ID3v1/ID3v2/APIC 等）
    if (buf.toString('latin1', off, off + 3) === 'TAG') {
      off += 128;
      continue;
    }
    const next = findFrame(buf, off + 1, Math.min(buf.length, off + 4096));
    if (next === -1) break;
    off = next;
  }
  if (frames < 2 || !sampleRate) return null;
  return {
    durationSec: totalSamples / sampleRate,
    frames,
    sampleRate,
    bitrateKbps,
    bytes,
  };
}

function findFrame(buf: Buffer, from: number, to: number): number {
  for (let i = Math.max(0, from); i + 4 <= to; i++) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      const info = parseMp3Frame(buf, i);
      if (info && i + info.frameLen <= buf.length) return i;
    }
  }
  return -1;
}

/** 是否像一段可播放的 mp3：合法帧序列，或 ID3 开头且足够长（部分编码器首帧特殊）。 */
export function isMp3Buffer(buf: Buffer): boolean {
  if (!Buffer.isBuffer(buf) || buf.length < 100) return false;
  if (parseMp3(buf) !== null) return true;
  return buf.length > 512 && buf.toString('latin1', 0, 3) === 'ID3';
}

/** mp3 时长（秒）；解析不出来返回 0。 */
export function mp3DurationSec(buf: Buffer): number {
  const info = parseMp3(buf);
  return info ? info.durationSec : 0;
}

/** 给日志/诊断用的一行描述。 */
export function mp3Summary(buf: Buffer): string {
  const info = parseMp3(buf);
  if (!info) return `mp3? bytes=${buf.length}`;
  return `mp3 bytes=${buf.length} frames=${info.frames} ${info.bitrateKbps}kbps ${info.sampleRate}Hz ${info.durationSec.toFixed(2)}s`;
}
