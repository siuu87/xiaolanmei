/**
 * 模型通道健康状态（「线路是顺畅还是缓慢」）。
 *
 * 为什么抽出来：聊天顶栏的小红点（`ConnDot`）与「白起的内心」面板里的重探按钮
 * 都要读同一个状态。各写一份探测 = 两个 30 秒轮询各打一次 `/api/chat/health`，
 * 而且两处颜色可能对不上。这里用模块级单例 + `useSyncExternalStore` 共享，
 * **只有第一个订阅者出现时才开轮询，最后一个订阅者走了就停**。
 *
 * 2026-12-20：用户要求「灯就显示这个线路是顺畅还是缓慢」——
 * 探测成功但耗时超过 `SLOW_MS`（1.8 秒）记为 `slow`（黄灯），否则 `ok`（绿灯）；
 * 失败记为 `bad`（红灯）。文案不再是「模型通道正常/通道不可达」，而是「线路顺畅/线路缓慢/线路不畅」。
 */
import { useSyncExternalStore } from 'react';

export type ModelHealth = 'probing' | 'ok' | 'slow' | 'bad';

const HEALTH_URL = '/api/chat/health';
const POLL_MS = 30_000;
/**
 * 2026-12-20：客户端超时必须 ≥ 后端 /chat/health 的上游探测超时（15 秒）。
 * 之前写 6 秒 < 15 秒 —— 上游 /models 稍慢时后端还在等，前端先把请求 abort 了，
 * 浏览器记一条 `ERR_ABORTED`、灯被误判成「线路不畅」（真实 DeepSeek 测试 run3 的 e3 失败）。
 */
const TIMEOUT_MS = 20000;
/** 超过这个耗时算「线路缓慢」（后端会真探上游 /models，慢通常意味着上游在排队/超时边缘）。 */
const SLOW_MS = 1800;

let health: ModelHealth = 'probing';
const listeners = new Set<() => void>();
let timer: number | null = null;

function emit(): void {
  for (const fn of listeners) fn();
}

/**
 * 立刻探测一次。
 * `showPending: false` 用于 30 秒的例行轮询 —— 不要每次都把小灯闪成黄色。
 */
export async function probeModelHealth(opts?: { showPending?: boolean }): Promise<ModelHealth> {
  if (opts?.showPending !== false) {
    health = 'probing';
    emit();
  }
  try {
    const startedAt = performance.now();
    const ctrl = new AbortController();
    const t = window.setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const res = await fetch(HEALTH_URL, { signal: ctrl.signal });
    window.clearTimeout(t);
    const elapsed = performance.now() - startedAt;
    health = res.ok ? (elapsed > SLOW_MS ? 'slow' : 'ok') : 'bad';
  } catch {
    health = 'bad';
  }
  emit();
  return health;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  if (listeners.size === 1) {
    void probeModelHealth();
    timer = window.setInterval(() => void probeModelHealth({ showPending: false }), POLL_MS);
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && timer != null) {
      window.clearInterval(timer);
      timer = null;
    }
  };
}

const getSnapshot = (): ModelHealth => health;

export function useModelHealth(): ModelHealth {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export const HEALTH_TEXT: Record<ModelHealth, string> = {
  probing: '检测中…',
  ok: '线路顺畅',
  slow: '线路缓慢',
  bad: '线路不畅',
};
