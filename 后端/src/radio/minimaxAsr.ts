import { minimaxApiKey } from './minimaxTts.js';

/**
 * MiniMax 语音识别（ASR，2026-12-20 聊天双向语音）—— 与 TTS 同一把 key、同一个域名。
 *
 * 接口（本机实测 2026-12-20 21:46）：
 *  - POST https://api.minimaxi.com/v1/speech_to_text ，`Authorization: Bearer <MINIMAX_API_KEY>`，`multipart/form-data`；
 *  - 表单字段：`model=asr-1.0` + `file`（音频文件；实测 mp3 可用：拿 TTS 的「现在几点了？我有点困了，你陪我聊会儿天好不好？」
 *    回传 → `{"text":"现在几点了？我有点困了，你陪我聊会儿天好不好？","duration":5.436,"trace_id":"…"}`，约 1s）；
 *  - 同样**不要带 GroupId 查询参数**（`baiqi_8787` 是音色 voice_id，不是分组）；
 *  - 支持格式：wav / mp3 / m4a / aac / ogg / opus / flac / aiff（≤500s、≤50MB）；前端会把浏览器录音统一转成
 *    16k/单声道/16bit WAV 再上传，兼容性最好；
 *  - 响应成功体：`{ text, duration(秒), trace_id }`；业务失败可能是 `{ base_resp: { status_code, status_msg } }`
 *    或 `{ error: … }`，统一转成普通 Error（message 不含密钥）。
 */

export const MINIMAX_ASR_DEFAULT_MODEL = 'asr-1.0';
export const MINIMAX_ASR_DEFAULT_ENDPOINT = 'https://api.minimaxi.com/v1/speech_to_text';
export const MINIMAX_ASR_MAX_BYTES = 50 * 1024 * 1024;

export function minimaxAsrModel(): string {
  return String(process.env.MINIMAX_ASR_MODEL ?? '').trim() || MINIMAX_ASR_DEFAULT_MODEL;
}

/** 仅测试/代理覆盖用；生产走官方域名。 */
export function minimaxAsrEndpoint(): string {
  return String(process.env.MINIMAX_ASR_ENDPOINT ?? '').trim() || MINIMAX_ASR_DEFAULT_ENDPOINT;
}

export function minimaxAsrTimeoutMs(): number {
  const n = Number(process.env.MINIMAX_ASR_TIMEOUT_MS ?? 30_000);
  return Number.isFinite(n) && n > 0 ? Math.max(3000, Math.round(n)) : 30_000;
}

export type MinimaxAsrParse =
  | { ok: true; text: string; durationMs?: number }
  | { ok: false; error: string };

/** 解析 MiniMax speech_to_text 响应（兼容 text 直接返回 / base_resp 业务错误 / error 对象）。 */
export function parseMinimaxAsrResponse(json: unknown): MinimaxAsrParse {
  const j = json as
    | {
        text?: unknown;
        duration?: unknown;
        base_resp?: { status_code?: unknown; status_msg?: unknown };
        error?: { message?: unknown } | string;
      }
    | null
    | undefined;
  if (!j || typeof j !== 'object') return { ok: false, error: 'MiniMax ASR 返回格式异常' };
  const base = j.base_resp;
  if (base && typeof base.status_code === 'number' && base.status_code !== 0) {
    return {
      ok: false,
      error: `MiniMax ASR 业务错误 ${base.status_code}：${String(base.status_msg ?? '').slice(0, 160)}`,
    };
  }
  if (j.error) {
    const msg = typeof j.error === 'string' ? j.error : String(j.error.message ?? '');
    return { ok: false, error: `MiniMax ASR 错误：${msg.slice(0, 160) || '未知错误'}` };
  }
  if (typeof j.text === 'string') {
    const text = j.text.trim();
    if (!text) return { ok: false, error: 'MiniMax ASR 未识别到语音内容' };
    const dur = Number(j.duration);
    return {
      ok: true,
      text,
      ...(Number.isFinite(dur) && dur > 0 ? { durationMs: Math.round(dur * 1000) } : {}),
    };
  }
  return { ok: false, error: 'MiniMax ASR 返回格式异常（缺 text）' };
}

export interface MinimaxAsrOptions {
  mime?: string;
  filename?: string;
  model?: string;
  endpoint?: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface MinimaxAsrResult {
  text: string;
  /** 上游返回的音频时长（毫秒），可能缺省 */
  durationMs?: number;
  elapsedMs: number;
}

/**
 * 语音转文字：音频字节 → 文本。失败抛普通 Error（message 带原因、不含密钥）；
 * 由 /api/voice/transcribe 路由转成 502 `{ error }` 给前端提示重试。
 */
export async function transcribeMinimaxAudio(
  audio: Buffer,
  opts: MinimaxAsrOptions = {},
): Promise<MinimaxAsrResult> {
  const started = Date.now();
  const buf = Buffer.isBuffer(audio) ? audio : Buffer.from(audio ?? []);
  if (buf.length === 0) throw new Error('MiniMax ASR 音频为空');
  if (buf.length > MINIMAX_ASR_MAX_BYTES) {
    throw new Error(`MiniMax ASR 音频过大（${(buf.length / 1024 / 1024).toFixed(1)}MB，上限 50MB）`);
  }
  const apiKey = String(opts.apiKey ?? minimaxApiKey()).trim();
  if (!apiKey) throw new Error('MINIMAX_API_KEY 未配置');
  const model = String(opts.model ?? '').trim() || minimaxAsrModel();
  const endpoint = String(opts.endpoint ?? '').trim() || minimaxAsrEndpoint();
  const mime = String(opts.mime ?? 'audio/wav').trim() || 'audio/wav';
  const filename = String(opts.filename ?? '').trim() || `voice.${mimeToExt(mime) || 'wav'}`;
  const timeoutMs = Math.max(3000, Number(opts.timeoutMs ?? minimaxAsrTimeoutMs()) || 30_000);
  const doFetch = opts.fetchImpl ?? fetch;

  const form = new FormData();
  form.append('model', model);
  form.append('file', new Blob([new Uint8Array(buf)], { type: mime }), filename);

  let res: Response;
  try {
    res = await doFetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const e = err as { name?: string; message?: string };
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      throw new Error(`MiniMax ASR 超时（${Math.round(timeoutMs / 1000)}s）`);
    }
    throw new Error(`MiniMax ASR 网络错误：${String(e?.message ?? err).slice(0, 200)}`);
  }
  const raw = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error(`MiniMax ASR 返回非 JSON（HTTP ${res.status}，${raw.length}B）`);
  }
  const parsed = parseMinimaxAsrResponse(json);
  if (!parsed.ok) throw new Error(`${parsed.error}${res.ok ? '' : `（HTTP ${res.status}）`}`);
  return {
    text: parsed.text,
    ...(parsed.durationMs ? { durationMs: parsed.durationMs } : {}),
    elapsedMs: Date.now() - started,
  };
}

/** mime → 扩展名（仅语音相关格式；未知返回空串，由调用方给兜底）。 */
export function mimeToExt(mime: string): string {
  const m = String(mime ?? '').toLowerCase().split(';')[0].trim();
  switch (m) {
    case 'audio/wav':
    case 'audio/x-wav':
    case 'audio/wave':
      return 'wav';
    case 'audio/mpeg':
    case 'audio/mp3':
      return 'mp3';
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/x-m4a':
      return 'm4a';
    case 'audio/ogg':
      return 'ogg';
    case 'audio/opus':
      return 'opus';
    case 'audio/webm':
      return 'webm';
    case 'audio/aac':
      return 'aac';
    case 'audio/flac':
    case 'audio/x-flac':
      return 'flac';
    case 'audio/aiff':
    case 'audio/x-aiff':
      return 'aiff';
    default:
      return '';
  }
}
