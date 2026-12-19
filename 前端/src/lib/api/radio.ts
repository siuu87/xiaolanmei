/**
 * 深夜电台接口客户端（2026-10-19）。
 * 广播稿的解析在后端 `radio/parse.ts`，这里只收「可执行片段」。
 * 2026-12-17（M2 电台可用化）：话题/站子透传、模型失败原因、服务端 TTS、往期自动存。
 */
import { request } from './conversations';
import type { SleepAudioDTO } from './sleepAudio';

export type RadioChannel = 'story' | 'talk' | 'music' | 'pillow';

export type RadioSegment =
  | { type: 'speak'; text: string; tone?: string; ear?: 'left' | 'right' }
  | { type: 'song'; name: string; artist?: string }
  | { type: 'bgm'; mood: string }
  | { type: 'se'; name: string }
  | { type: 'pause'; ms: number }
  | { type: 'outline'; text: string }
  | { type: 'tracks'; text: string }
  | { type: 'summary'; text: string };

export interface RadioChannelMeta {
  id: RadioChannel;
  freq: string;
  name: string;
  subtitle: string;
  accent: string;
  lightsOff?: boolean;
  hidden?: boolean;
}

export interface RadioTurnResult {
  channel: RadioChannel;
  script: string;
  segments: RadioSegment[];
  source: 'llm' | 'local';
  /** 模型不可用时的可读原因（`source==='local'` 且模型调用失败时才有；成功/故事台不带） */
  error?: string;
  outline?: string;
  tracks?: string;
  summary?: string;
}

export const getRadioChannels = () =>
  request<{ channels: RadioChannelMeta[] }>('/api/radio/channels');

export const fetchRadioTurn = (body: {
  channel: RadioChannel;
  note?: string;
  history?: string;
  bookTitle?: string;
  chapterText?: string;
  mood?: string;
  /** 用户「今天想听什么」的话题，随直播循环传入，后端可按此生成内容 */
  topic?: string;
  /** 用哪个 API 站子 / 模型（与主聊同一套偏好）；拿不到就不传，后端用默认配置 */
  stationId?: string;
  model?: string;
}) =>
  request<RadioTurnResult>('/api/radio/turn', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export interface RadioTtsResult {
  /** 合成后的 WAV 地址（`/api/radio/files/<sha1>.wav`），可直接给 <audio> 播 */
  url: string;
  voice: string;
  cached: boolean;
}

export type RadioTtsVoice = 'kangkang' | 'huihui' | 'yaoyao';

/**
 * 服务端 TTS：把一段话合成 WAV（Windows OneCore 语音），返回可播放地址。
 * 非 2xx（如 503「本机语音服务不可用」）由 request 抛出可读 message，调用方据此退回浏览器语音。
 */
export const fetchRadioTts = (body: { text: string; voice?: RadioTtsVoice }) =>
  request<RadioTtsResult>('/api/radio/tts', {
    method: 'POST',
    body: JSON.stringify(body),
  });

/** 往期自动存：把一轮直播里的 speak 段合成并拼进 `ep-<episodeId>.wav`，返回落库的睡眠音频行。 */
export const saveRadioEpisodeTurn = (body: {
  episodeId: string;
  channel?: string;
  topic?: string;
  segments: RadioSegment[];
}) =>
  request<SleepAudioDTO>('/api/radio/episodes/turn', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export interface RadioAssetDTO {
  id: string;
  channel: string;
  kind: string;
  name: string;
  url: string | null;
  meta: Record<string, unknown> | null;
  sortOrder: number;
  createdAt: number;
}

export const listRadioAssets = (channel?: RadioChannel) =>
  request<RadioAssetDTO[]>(`/api/radio/assets${channel ? `?channel=${channel}` : ''}`);
