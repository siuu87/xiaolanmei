/**
 * 聊天「双向语音」API（2026-12-20 用户要求：我也能发语音他听、他也能发语音我听）。
 *
 *  - 我发语音：麦克风录音 → 16k WAV → `POST /api/voice/transcribe`
 *    → MiniMax ASR（asr-1.0）转文字；返回 `{ text, url, ms }`，用户消息带 `voiceUrl/voiceMs` 与转写正文。
 *  - 他发语音：助手回复正文 → `POST /api/voice/tts`
 *    → MiniMax TTS（speech-02-turbo / 音色 baiqi_8787，用户指定）；返回 `{ url, ms }` 挂进 assistant 消息 meta。
 *    长回复由服务端按 ≤400 字分块合成并拼成一整条 mp3（`chunks` 为块数，`ms` 为整条真实时长），请求不设前端超时。
 *
 * 两个接口都只在服务端读 `MINIMAX_API_KEY`，前端拿不到任何密钥。
 */
import { request } from './conversations';

export interface VoiceStatus {
  ok: boolean;
  configured: boolean;
  /** 聊天朗读音色（用户指定 baiqi_8787） */
  voice: string;
  model: string;
  asrModel: string;
  dir: string;
  maxChars: number;
  /** 长文本分块大小（字/块）；旧后端可能没有此字段 */
  chunkChars?: number;
}

export interface VoiceTranscribeResult {
  ok: true;
  /** 落盘后的可回读地址 `/api/voice/files/v-….wav` */
  url: string;
  ext: string;
  mime: string;
  size: number;
  /** 真实时长（毫秒，服务端按 ASR / WAV 头计算） */
  ms: number;
  /** 转写出来的文字（用户"说"的内容） */
  text: string;
  asr: string;
  elapsedMs?: number;
}

export interface VoiceTtsResult {
  ok: true;
  provider: string;
  url: string;
  ext: string;
  mime: string;
  size: number;
  ms: number;
  voice: string;
  model: string;
  cached?: boolean;
  truncated?: boolean;
  /** 本次合成用了多少块（长文本 >1；旧后端可能没有此字段） */
  chunks?: number;
  elapsedMs?: number;
}

export const getVoiceStatus = () => request<VoiceStatus>('/api/voice/status');

/** 上传一段录音（base64，默认 16k 单声道 WAV）→ 转写文字 + 音频地址 */
export const transcribeVoice = (audioBase64: string, opts?: { mime?: string; ms?: number }) =>
  request<VoiceTranscribeResult>('/api/voice/transcribe', {
    method: 'POST',
    body: JSON.stringify({
      audio: audioBase64,
      mime: opts?.mime ?? 'audio/wav',
      ...(opts?.ms ? { ms: opts.ms } : {}),
    }),
  });

/** 让助手把回复念出来（MiniMax TTS，默认音色 baiqi_8787） */
export const synthesizeVoice = (text: string, voice?: string) =>
  request<VoiceTtsResult>('/api/voice/tts', {
    method: 'POST',
    body: JSON.stringify({ text, ...(voice ? { voice } : {}) }),
  });
