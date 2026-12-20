import { isMp3Buffer } from './mp3.js';
import { splitHttpChunks } from './httpTts.js';

/**
 * MiniMax TTS provider（2026-12-20 用户提供 key：模型 speech-02-turbo）—— 电台首选语音合成。
 *
 * 接口（本机实测）：
 *  - POST https://api.minimaxi.com/v1/t2a_v2 ，`Authorization: Bearer <MINIMAX_API_KEY>`，`Content-Type: application/json`；
 *  - **不要带 GroupId 查询参数**：用户这类 `sk-api-…` key 已内含分组，带 `?GroupId=baiqi_8787` 会返回
 *    `{"base_resp":{"status_code":1004,"status_msg":"token not match group"}}`；不带（或放 header）才成功。
 *    所以 `MINIMAX_GROUP_ID` 只做登记/对账用，不参与请求。
 *  - 请求体：`{model, text, stream:false, voice_setting:{voice_id,speed:1,vol:1,pitch:0}, audio_setting:{sample_rate:32000,bitrate:128000,format:"mp3",channel:1}}`；
 *  - 响应：HTTP 状态恒为 200，业务结果看 `base_resp.status_code`（0=成功）；`data.audio` 是 hex 编码的 mp3
 *    （128kbps / 32kHz mono，CBR，可被 mp3.ts 解析，也可直接做小剧场拼接）；`extra_info` 带时长/字数。
 *  - 错误信息（status_code / status_msg）写入异常 message 供服务端日志排查，但绝不包含密钥。
 *
 * 音色（2026-12-20 用户纠正）：**用户指定的音色就是 `baiqi_8787`** —— 它是 voice_id，不是 GroupId！
 *  - 用 `speech-02-turbo` + `voice_setting.voice_id = 'baiqi_8787'`（不带 GroupId 查询参数）实测 status_code=0、
 *    返回 1 段自然语音（「现在几点了？我有点困了，你陪我聊会儿天好不好？」audio_length≈5.4s、88,692B）；
 *  - 电台 kangkang / huihui / yaoyao 三个"音色位"统一用 `baiqi_8787`（之前误把 baiqi_8787 当 GroupId、
 *    把电台位映射成 male-qn-jingying 等是曲解）；`RADIO_TTS_MINIMAX_VOICE` 仍可整体覆盖；
 *  - 聊天语音（用户发语音 / 回复语音）同样用 `baiqi_8787`（`VOICE_TTS_VOICE` 可覆盖）。
 *  （`MINIMAX_GROUP_ID` 只做登记，不参与请求；`male-qn-*`/`female-*` 等内置音色仅在显式覆盖时才会用到。）
 */

export const MINIMAX_TTS_DEFAULT_MODEL = 'speech-02-turbo';
export const MINIMAX_TTS_DEFAULT_ENDPOINT = 'https://api.minimaxi.com/v1/t2a_v2';
/** 单次请求文本上限（字符）；超过则按标点切成多块分别合成，再把 CBR mp3 顺序拼接（与电台多段拼接同一做法）。 */
export const MINIMAX_TTS_MAX_CHARS = 3000;
/** 用户指定的音色（voice_id）：聊天语音 + 电台统一用这一个。 */
export const MINIMAX_DEFAULT_VOICE = 'baiqi_8787';

export type MinimaxRadioVoice = 'kangkang' | 'huihui' | 'yaoyao';

export const MINIMAX_VOICE_BY_RADIO: Record<MinimaxRadioVoice, string> = {
  kangkang: MINIMAX_DEFAULT_VOICE,
  huihui: MINIMAX_DEFAULT_VOICE,
  yaoyao: MINIMAX_DEFAULT_VOICE,
};

export function minimaxApiKey(): string {
  return String(process.env.MINIMAX_API_KEY ?? '').trim();
}

/** 是否配置了 MiniMax（没配 key 时 auto 链不启用 minimax，保持 winrt→edge→http 旧行为）。 */
export function minimaxConfigured(): boolean {
  return minimaxApiKey().length > 0;
}

/** 模型：`RADIO_TTS_MINIMAX_MODEL` → `MINIMAX_TTS_MODEL` → 默认 `speech-02-turbo`。 */
export function minimaxModel(): string {
  return (
    String(process.env.RADIO_TTS_MINIMAX_MODEL ?? '').trim() ||
    String(process.env.MINIMAX_TTS_MODEL ?? '').trim() ||
    MINIMAX_TTS_DEFAULT_MODEL
  );
}

/** 电台音色 → MiniMax voice_id；`RADIO_TTS_MINIMAX_VOICE` 可整体覆盖。 */
export function minimaxVoiceForRadio(voice: MinimaxRadioVoice): string {
  return String(process.env.RADIO_TTS_MINIMAX_VOICE ?? '').trim() || MINIMAX_VOICE_BY_RADIO[voice] || MINIMAX_VOICE_BY_RADIO.kangkang;
}

/** 聊天语音音色：`VOICE_TTS_VOICE` → 用户指定的 `baiqi_8787`。 */
export function minimaxChatVoice(): string {
  return String(process.env.VOICE_TTS_VOICE ?? '').trim() || MINIMAX_DEFAULT_VOICE;
}

/** 整次合成（含分块）超时，默认 20s（可用 `RADIO_TTS_MINIMAX_TIMEOUT_MS` 配，最低 3s）。 */
export function minimaxTimeoutMs(): number {
  const n = Number(process.env.RADIO_TTS_MINIMAX_TIMEOUT_MS ?? 20_000);
  return Number.isFinite(n) && n > 0 ? Math.max(3000, Math.round(n)) : 20_000;
}

/** 接口地址（默认官方国内域名；`RADIO_TTS_MINIMAX_ENDPOINT` 仅用于测试/代理覆盖）。 */
export function minimaxEndpoint(): string {
  return String(process.env.RADIO_TTS_MINIMAX_ENDPOINT ?? '').trim() || MINIMAX_TTS_DEFAULT_ENDPOINT;
}

export function buildMinimaxRequestBody(text: string, voiceId: string, model: string) {
  return {
    model,
    text,
    stream: false,
    voice_setting: { voice_id: voiceId, speed: 1, vol: 1, pitch: 0 },
    audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
  };
}

/** 解析 MiniMax t2a_v2 响应：业务错误在 base_resp.status_code，成功音频是 data.audio（hex）。 */
export function parseMinimaxAudioResponse(json: unknown): { ok: true; audio: Buffer } | { ok: false; error: string } {
  const j = json as
    | { base_resp?: { status_code?: unknown; status_msg?: unknown }; data?: { audio?: unknown } }
    | null
    | undefined;
  const base = j?.base_resp;
  if (!base || typeof base.status_code !== 'number') return { ok: false, error: 'MiniMax 返回格式异常（缺 base_resp）' };
  if (base.status_code !== 0) {
    return { ok: false, error: `MiniMax 业务错误 ${base.status_code}：${String(base.status_msg ?? '').slice(0, 160)}` };
  }
  const hex = typeof j?.data?.audio === 'string' ? j.data.audio : '';
  if (!hex) return { ok: false, error: 'MiniMax 未返回音频（data.audio 为空）' };
  if (hex.length % 2 !== 0 || /[^0-9a-fA-F]/.test(hex)) return { ok: false, error: 'MiniMax 音频不是合法 hex' };
  const audio = Buffer.from(hex, 'hex');
  if (!isMp3Buffer(audio)) return { ok: false, error: `MiniMax 返回的不是有效 mp3（${audio.length}B）` };
  return { ok: true, audio };
}

export interface MinimaxSynthOptions {
  /** MiniMax voice_id（不传 = 按电台音色映射 / RADIO_TTS_MINIMAX_VOICE） */
  voice?: string;
  model?: string;
  timeoutMs?: number;
  endpoint?: string;
  apiKey?: string;
  /** 测试注入用；生产用全局 fetch */
  fetchImpl?: typeof fetch;
}

export interface MinimaxSynthResult {
  audio: Buffer;
  voice: string;
  model: string;
  chunks: number;
  elapsedMs: number;
}

/**
 * MiniMax TTS 合成：返回 mp3 字节。失败抛普通 Error（message 带 MiniMax 业务码/原因，不含密钥）；
 * 由 tts.ts 的 provider 链兜底（minimax 失败自动回退 edge → http）。
 */
export async function synthesizeMinimaxMp3(rawText: string, opts: MinimaxSynthOptions = {}): Promise<MinimaxSynthResult> {
  const started = Date.now();
  const text = String(rawText ?? '').trim();
  if (!text) throw new Error('MiniMax TTS 文本为空');
  const apiKey = String(opts.apiKey ?? minimaxApiKey()).trim();
  if (!apiKey) throw new Error('MINIMAX_API_KEY 未配置');
  const voice = String(opts.voice ?? '').trim() || minimaxVoiceForRadio('kangkang');
  const model = String(opts.model ?? '').trim() || minimaxModel();
  const endpoint = String(opts.endpoint ?? '').trim() || minimaxEndpoint();
  const doFetch = opts.fetchImpl ?? fetch;
  const totalTimeout = Math.max(3000, Number(opts.timeoutMs ?? minimaxTimeoutMs()) || 20_000);
  const chunks = splitHttpChunks(text, MINIMAX_TTS_MAX_CHARS);
  if (chunks.length === 0) throw new Error('MiniMax TTS 文本为空');
  const parts: Buffer[] = [];
  for (const chunk of chunks) {
    const remaining = totalTimeout - (Date.now() - started);
    if (remaining < 800) throw new Error(`MiniMax TTS 超时（${Math.round(totalTimeout / 1000)}s）`);
    let res: Response;
    try {
      res = await doFetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(buildMinimaxRequestBody(chunk, voice, model)),
        signal: AbortSignal.timeout(Math.max(1000, remaining)),
      });
    } catch (err) {
      const e = err as { name?: string; message?: string };
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        throw new Error(`MiniMax TTS 超时（${Math.round(totalTimeout / 1000)}s）`);
      }
      throw new Error(`MiniMax TTS 网络错误：${String(e?.message ?? err).slice(0, 200)}`);
    }
    const raw = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new Error(`MiniMax 返回非 JSON（HTTP ${res.status}，${raw.length}B）`);
    }
    const parsed = parseMinimaxAudioResponse(json);
    if (!parsed.ok) throw new Error(`${parsed.error}${res.ok ? '' : `（HTTP ${res.status}）`}`);
    parts.push(parsed.audio);
  }
  const audio = parts.length === 1 ? parts[0] : Buffer.concat(parts);
  if (!isMp3Buffer(audio)) throw new Error(`MiniMax 返回的不是有效 mp3（${audio.length}B）`);
  return { audio, voice, model, chunks: chunks.length, elapsedMs: Date.now() - started };
}
