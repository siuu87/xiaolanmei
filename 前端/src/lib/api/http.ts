/**
 * 带超时的 fetch 封装（R10 体验修复：慢网/断网不再无限加载）。
 * - 默认 15s 超时；超时抛 TimeoutError（name === 'TimeoutError'），可用 isTimeoutError 判断。
 * - 非 2xx 抛 HttpError（携带 status 与原始 Response，错误体由调用方决定是否读取）。
 * - 支持外部传入 signal：外部 abort 与超时任一触发都会取消请求，并正确清理定时器/监听。
 * - 只用于普通请求；流式/SSE 接口（chat/stream、agent/run 等）请勿套用本封装。
 */

export const DEFAULT_TIMEOUT_MS = 15_000;

export interface FetchWithTimeoutOptions {
  /** 超时毫秒数，默认 15000；<= 0 表示不设超时。 */
  timeoutMs?: number;
  /** 可读的请求名（如「加载会话列表」），用于超时/错误提示。 */
  label?: string;
}

export class TimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(timeoutMs: number, label?: string) {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    super(`${label ? `${label}超时` : '请求超时'}（${seconds} 秒），请检查网络后重试`);
    this.name = 'TimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export function isTimeoutError(err: unknown): err is TimeoutError {
  return err instanceof Error && err.name === 'TimeoutError';
}

export class HttpError extends Error {
  readonly status: number;
  readonly response: Response;
  constructor(response: Response, label?: string) {
    super(`${label ? `${label}失败` : '请求失败'} (${response.status})`);
    this.name = 'HttpError';
    this.status = response.status;
    this.response = response;
  }
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init?: RequestInit,
  opts: FetchWithTimeoutOptions = {},
): Promise<Response> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const external = init?.signal;
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
  }
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }
  try {
    const res = await fetch(input, { ...init, signal: controller.signal });
    if (!res.ok) throw new HttpError(res, opts.label);
    return res;
  } catch (err) {
    if (timedOut) throw new TimeoutError(timeoutMs, opts.label);
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    external?.removeEventListener('abort', onExternalAbort);
  }
}
