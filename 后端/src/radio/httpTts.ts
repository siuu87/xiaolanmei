import https from 'node:https';
import { isMp3Buffer } from './mp3.js';

/**
 * HTTP TTS provider（2026-12-20 M24）—— 不依赖本机语音引擎的兜底方案。
 *
 * 线上 VPS（北京阿里云）实测：Google translate_tts 超时、百度 fanyi gettts 503、有道 dictvoice 500，
 * 所以 VPS 上真正可用的是 Edge TTS（见 edgeTts.ts）；本文件是「出口能通的地方」的备选：
 * 本机 / 其它网络环境，或 Edge 被限流/改动时自动降级。按顺序尝试，整段只用同一个 provider（不混拼不同编码参数）。
 *   - Google translate_tts：https://translate.google.com/translate_tts?ie=UTF-8&q=...&tl=zh-CN&client=tw-ob
 *   - 百度 fanyi gettts：https://fanyi.baidu.com/gettts?lan=zh&text=...&spd=5&source=web
 *   - 有道 dictvoice：https://dict.youdao.com/dictvoice?audio=...&le=zh
 */

const HTTP_TTS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

interface HttpTtsProvider {
  id: string;
  /** 单次请求文本上限（字符）；长文本分块 */
  maxChars: number;
  url: (text: string) => string;
  referer?: string;
}

const HTTP_TTS_PROVIDERS: HttpTtsProvider[] = [
  {
    id: 'google',
    maxChars: 160,
    url: (t) => `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(t)}&tl=zh-CN&client=tw-ob`,
    referer: 'https://translate.google.com/',
  },
  {
    id: 'baidu',
    maxChars: 160,
    url: (t) => `https://fanyi.baidu.com/gettts?lan=zh&text=${encodeURIComponent(t)}&spd=5&source=web`,
    referer: 'https://fanyi.baidu.com/',
  },
  {
    id: 'youdao',
    maxChars: 160,
    url: (t) => `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(t)}&le=zh`,
    referer: 'https://dict.youdao.com/',
  },
];

export const HTTP_TTS_PROVIDER_IDS = HTTP_TTS_PROVIDERS.map((p) => p.id);

interface HttpError extends Error {
  statusCode?: number;
}

function httpGetBuffer(url: string, timeoutMs: number, family: 4 | 0, referer?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        family,
        timeout: timeoutMs,
        headers: {
          'User-Agent': HTTP_TTS_UA,
          Accept: '*/*',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
          'Accept-Encoding': 'identity',
          ...(referer ? { Referer: referer } : {}),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          httpGetBuffer(next, timeoutMs, family, referer).then(resolve, reject);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          if (status !== 200) {
            const err: HttpError = new Error(`HTTP ${status}`);
            err.statusCode = status;
            reject(err);
            return;
          }
          resolve(body);
        });
        res.on('error', (err) => reject(err));
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`请求超时（${Math.round(timeoutMs / 1000)}s）`));
    });
    req.on('error', (err) => reject(err));
  });
}

/** 带 IPv4 优先 + 失败回退 auto 的 GET（本机等环境 IPv6 直连部分站点会 reset）。 */
async function fetchMp3(url: string, timeoutMs: number, referer?: string): Promise<Buffer> {
  let lastErr: unknown;
  for (const family of [4, 0] as const) {
    try {
      const buf = await httpGetBuffer(url, timeoutMs, family, referer);
      if (buf.length < 100) throw new Error(`返回内容过短（${buf.length}B）`);
      if (!isMp3Buffer(buf)) throw new Error(`返回的不是 mp3（${buf.length}B，开头 ${buf.subarray(0, 4).toString('hex')}）`);
      return buf;
    } catch (err) {
      lastErr = err;
      const e = err as HttpError;
      // 有 HTTP 状态码说明网络通、是服务端拒绝 → 换 family 没意义
      if (typeof e.statusCode === 'number') break;
      // 网络错误：试下一个 family
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** 按标点/长度把文本切成 ≤ maxChars 字符的小段（HTTP TTS 一般单次 200 字符内最稳）。 */
export function splitHttpChunks(text: string, maxChars = 160): string[] {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const chunks: string[] = [];
  let rest = clean;
  const boundary = /[。！？!?；;，,、\n]/;
  while (rest.length > maxChars) {
    let cut = maxChars;
    for (let i = maxChars; i > Math.floor(maxChars * 0.5); i--) {
      if (boundary.test(rest[i - 1])) {
        cut = i;
        break;
      }
    }
    const piece = rest.slice(0, cut).trim();
    if (piece) chunks.push(piece);
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export interface HttpSynthOptions {
  /** 整次合成（含所有分块与所有 provider 尝试）超时，默认 12s（可用 RADIO_TTS_HTTP_TIMEOUT_MS 配） */
  timeoutMs?: number;
}

export interface HttpSynthResult {
  audio: Buffer;
  /** 实际成功的 provider：google / baidu / youdao */
  provider: string;
  chunks: number;
  elapsedMs: number;
}

/**
 * HTTP TTS 合成：返回 mp3 字节。失败抛普通 Error（message 汇总各 provider 原因）；由 tts.ts 的 provider 链兜底。
 */
export async function synthesizeHttpMp3(rawText: string, opts: HttpSynthOptions = {}): Promise<HttpSynthResult> {
  const started = Date.now();
  const text = String(rawText ?? '').trim();
  if (!text) throw new Error('HTTP TTS 文本为空');
  const totalTimeout = Math.max(3000, Number(opts.timeoutMs ?? process.env.RADIO_TTS_HTTP_TIMEOUT_MS ?? 12_000) || 12_000);
  const reasons: string[] = [];
  for (const provider of HTTP_TTS_PROVIDERS) {
    const chunks = splitHttpChunks(text, provider.maxChars);
    const parts: Buffer[] = [];
    let failed: string | null = null;
    for (const chunk of chunks) {
      const remaining = totalTimeout - (Date.now() - started);
      // 已经花掉大半预算：后面的 provider 也来不及，直接结束
      if (remaining < 1200) {
        failed = `总超时（${Math.round(totalTimeout / 1000)}s）`;
        break;
      }
      try {
        const buf = await fetchMp3(provider.url(chunk), Math.max(1200, Math.min(remaining, 6000)), provider.referer);
        parts.push(buf);
      } catch (err) {
        failed = err instanceof Error ? err.message : String(err);
        break;
      }
    }
    if (!failed && parts.length > 0) {
      return { audio: Buffer.concat(parts), provider: provider.id, chunks: parts.length, elapsedMs: Date.now() - started };
    }
    reasons.push(`${provider.id}: ${failed ?? '无音频'}`);
    if (Date.now() - started >= totalTimeout - 1200) break;
  }
  throw new Error(`HTTP TTS 全部失败（${reasons.join('；')}）`);
}
