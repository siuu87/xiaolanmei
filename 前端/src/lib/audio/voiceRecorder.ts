/**
 * 聊天语音录制（2026-12-20 双向语音）：麦克风 → MediaRecorder 收一段音频 →
 * 浏览器解码 → 重采样成 16kHz 单声道 16bit PCM → WAV（base64）→ `POST /api/voice/transcribe`。
 *
 * 为什么不直接把 MediaRecorder 的 webm/opus 丢给 ASR：
 *  - MiniMax ASR 对容器/编码更挑（wav/mp3/m4a/ogg/flac 最稳），而 Chrome 录出来是 webm、Safari 是 mp4；
 *  - 统一转 16k 单声道 WAV 后，服务端还能直接从 WAV 头算真实时长（气泡上的 mm:ss）。
 *
 * `encodeWav` / `resampleLinear` / `blobToWav16k` 都是纯函数（除 AudioContext 解码），便于单测。
 */

export const VOICE_MAX_MS = 60_000;
export const VOICE_TARGET_RATE = 16_000;

export function canRecordVoice(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const md = (navigator as Navigator & { mediaDevices?: MediaDevices }).mediaDevices;
  const MR = (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
  return !!md && typeof md.getUserMedia === 'function' && typeof MR === 'function';
}

/** 线性插值重采样（单声道 Float32）。输入非法采样率时原样返回。 */
export function resampleLinear(input: Float32Array, srcRate: number, dstRate = VOICE_TARGET_RATE): Float32Array {
  if (!(srcRate > 0) || !(dstRate > 0) || srcRate === dstRate || input.length === 0) return input;
  const outLen = Math.max(1, Math.round((input.length * dstRate) / srcRate));
  const out = new Float32Array(outLen);
  const ratio = srcRate / dstRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = pos - i0;
    const a = input[i0] ?? 0;
    const b = input[i1] ?? 0;
    out[i] = a * (1 - frac) + b * frac;
  }
  return out;
}

/** Float32 [-1,1] 单声道 → 16bit PCM WAV（RIFF） */
export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // 单声道
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true); // byteRate
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, dataSize, true);
  let off = 44;
  for (let i = 0; i < samples.length; i++, off += 2) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(off, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return buffer;
}

/** 二进制 → base64（分块，避免大数组 apply 参数上限） */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return btoa(binary);
}

export interface WavPayload {
  base64: string;
  /** 真实录音时长（毫秒，按解码后的采样率换算） */
  ms: number;
  bytes: number;
}

/**
 * 浏览器录到的 Blob（webm/opus、mp4、ogg…）→ 解码 → 混单声道 → 重采样 16kHz → 16bit WAV base64。
 * 解码失败会抛中文错误，调用方据此提示「这段录音没录上，再试一次」。
 */
export async function blobToWav16k(blob: Blob): Promise<WavPayload> {
  if (typeof window === 'undefined') throw new Error('当前环境不支持音频解码');
  const Ctx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) throw new Error('当前浏览器不支持音频解码');
  if (!blob || blob.size === 0) throw new Error('没有录到声音');
  const ctx = new Ctx();
  let buffer: AudioBuffer;
  try {
    const raw = await blob.arrayBuffer();
    buffer = await ctx.decodeAudioData(raw);
  } catch {
    throw new Error('录音解码失败（浏览器不支持这种录音格式）');
  } finally {
    void ctx.close?.().catch(() => {});
  }
  const channels = Math.max(1, buffer.numberOfChannels);
  let mono: Float32Array;
  if (channels === 1) {
    mono = buffer.getChannelData(0);
  } else {
    mono = new Float32Array(buffer.length);
    for (let c = 0; c < channels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < data.length; i++) mono[i] += data[i] / channels;
    }
  }
  const srcRate = buffer.sampleRate || 48_000;
  const resampled = resampleLinear(mono, srcRate, VOICE_TARGET_RATE);
  const wav = encodeWav(resampled, VOICE_TARGET_RATE);
  return {
    base64: bytesToBase64(new Uint8Array(wav)),
    ms: Math.round((buffer.length / srcRate) * 1000),
    bytes: wav.byteLength,
  };
}

export interface VoiceRecording {
  blob: Blob;
  ms: number;
  mime: string;
}

/** 一次录音会话：start() 开始收麦克风，stop() 返回录到的 Blob（取消则返回 null并关麦）。 */
export class VoiceRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private startedAt = 0;
  private cancelled = false;
  private mime = '';

  elapsedMs(): number {
    return this.startedAt ? Math.round(performance.now() - this.startedAt) : 0;
  }

  async start(): Promise<void> {
    if (!canRecordVoice()) throw new Error('当前浏览器不支持录音');
    const MR = (window as unknown as { MediaRecorder: typeof MediaRecorder }).MediaRecorder;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (err) {
      const name = (err as { name?: string })?.name ?? '';
      if (name === 'NotAllowedError' || name === 'SecurityError') throw new Error('麦克风权限被拒绝');
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') throw new Error('没有找到麦克风');
      throw new Error(`无法打开麦克风（${name || (err as Error)?.message || '未知错误'}）`);
    }
    this.stream = stream;
    this.chunks = [];
    this.cancelled = false;
    this.mime = '';
    for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
      try {
        if (typeof MR.isTypeSupported !== 'function' || MR.isTypeSupported(m)) {
          this.mime = m;
          break;
        }
      } catch {
        /* 探测失败就继续下一个 */
      }
    }
    let rec: MediaRecorder;
    try {
      rec = this.mime ? new MR(stream, { mimeType: this.mime }) : new MR(stream);
    } catch {
      rec = new MR(stream);
    }
    this.mime = rec.mimeType || this.mime || 'audio/webm';
    this.recorder = rec;
    rec.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };
    this.startedAt = performance.now();
    rec.start(200);
  }

  /** 停止并返回录到的音频（含时长）；若已取消/未开始返回 null。 */
  stop(): Promise<VoiceRecording | null> {
    const rec = this.recorder;
    if (!rec) return Promise.resolve(null);
    this.recorder = null;
    const ms = Math.round(performance.now() - this.startedAt);
    return new Promise<VoiceRecording | null>((resolve) => {
      let settled = false;
      const finish = (value: VoiceRecording | null) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      rec.onstop = () => {
        const blob = new Blob(this.chunks, { type: this.mime || rec.mimeType || 'audio/webm' });
        this.cleanupStream();
        finish(this.cancelled ? null : { blob, ms, mime: blob.type || this.mime || 'audio/webm' });
      };
      rec.onerror = () => {
        this.cleanupStream();
        finish(null);
      };
      try {
        if (rec.state !== 'inactive') rec.stop();
        else finish(null);
      } catch {
        this.cleanupStream();
        finish(null);
      }
      // 某些浏览器 onstop 可能迟迟不来：1.5s 后按已收到的块兜底
      window.setTimeout(() => {
        if (settled) return;
        const blob = new Blob(this.chunks, { type: this.mime || 'audio/webm' });
        this.cleanupStream();
        finish(this.cancelled || blob.size === 0 ? null : { blob, ms, mime: blob.type || this.mime || 'audio/webm' });
      }, 1500);
    });
  }

  /** 取消：停掉录音并关麦，不产出消息 */
  cancel(): void {
    this.cancelled = true;
    void this.stop();
  }

  private cleanupStream(): void {
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* ignore */
    }
    this.stream = null;
  }
}
