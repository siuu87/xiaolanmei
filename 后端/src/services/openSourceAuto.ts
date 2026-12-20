/**
 * 开源汇总自动检查（2026-12-20）：把「技能 · 提示词」分组的项目（当前即
 * LoveNest《小机恋爱进修指南》）每 15 天自动去 GitHub 查一次有没有新版本。
 *
 * 约定：
 * - 只自动检查 `kind='skill'`、未删除的项目；其它分组（已接入 / 参考资料）仍靠用户点「检查更新」，
 *   免得一次自动检查把 GitHub 未鉴权的 60 次/小时额度烧光；
 * - 周期默认 15 天（env `OPEN_SOURCE_AUTO_DAYS` 可调，测试用）；状态存 settings `open_source.auto.state`：
 *   `{ lastRunAt, items, failed, notified }`；第一次没有记录 → 首 tick 立即跑一次（部署后马上能看到结果），之后每 15 天一次；
 * - 判定「到点」与「执行」分开：单测/脚本可直接调 `runDueOpenSourceAutoCheck(ts)`，不依赖定时器；
 * - 发现新版本（本次刷新后出现「有更新」且 latestVersion 变了或之前没有更新）→ 发一条 Web Push 提醒，
 *   点开进「工作台 → 开源」；不自动替换技能内容（只查更新、提醒，由用户决定）；
 * - 任何异常都吞掉：自动检查是增强功能，绝不影响聊天/主流程；
 * - tick：启动后 ~12s 首 tick，之后每 30 分钟扫一次（env `OPEN_SOURCE_AUTO_TICK_MS` / `OPEN_SOURCE_AUTO_FIRST_DELAY_MS` 可调）。
 */
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { openSourceProjects } from '../db/schema.js';
import { refreshOpenSource } from '../routes/openSource.js';
import { getSettingValue, setSetting } from '../routes/settings.js';
import { now } from '../utils/id.js';
import { sendPush, type PushPayload } from './pushService.js';

const STATE_KEY = 'open_source.auto.state';
const DAY = 24 * 60 * 60 * 1000;
const DEFAULT_INTERVAL_DAYS = 15;
const DEFAULT_TICK_MS = 30 * 60 * 1000;
const DEFAULT_FIRST_DELAY_MS = 12_000;

export interface AutoItemResult {
  id: string;
  name: string;
  /** 本次检查前的已知最新版本（上次检查时 GitHub 上的 release） */
  beforeVersion: string | null;
  /** 本次检查后的最新版本 */
  afterVersion: string | null;
  /** 检查后是否处于「有更新」状态（latest 比 seen 新） */
  hasUpdate: boolean;
  /** 本次自动检查是否发现了新版本（用于推送提醒，避免重复提醒同一版本） */
  hasNewRelease: boolean;
  error: string | null;
}

export interface OpenSourceAutoState {
  lastRunAt: number;
  items: AutoItemResult[];
  failed: { id: string; name: string; error: string }[];
  /** 本次发了推送提醒的项目名 */
  notified: string[];
}

/** 给 `GET /api/open-source` 的 summary 用：前端显示「每 15 天自动检查」与上次/下次时间 */
export interface OpenSourceAutoInfo {
  intervalDays: number;
  lastRunAt: number | null;
  nextRunAt: number;
  lastItems: AutoItemResult[];
  lastFailed: { id: string; name: string; error: string }[];
}

export interface RunAutoOptions {
  /** 测试注入：默认用 refreshOpenSource 真去 GitHub 查（每项 2 个请求） */
  refresh?: (id?: string) => Promise<{
    updated: number;
    failed: { id: string; name: string; error: string }[];
    checkedAt: number;
  }>;
  /** 测试注入：默认真发 Web Push */
  push?: (payload: PushPayload) => Promise<void>;
}

export function openSourceAutoIntervalDays(): number {
  const raw = Number(process.env.OPEN_SOURCE_AUTO_DAYS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_INTERVAL_DAYS;
}

function intervalMs(): number {
  return openSourceAutoIntervalDays() * DAY;
}

export function getOpenSourceAutoState(): OpenSourceAutoState | null {
  const raw = getSettingValue<OpenSourceAutoState | null>(STATE_KEY, null);
  if (!raw || typeof raw !== 'object' || typeof raw.lastRunAt !== 'number') return null;
  return raw;
}

/** 测试 / 脚本用：清掉自动检查记录（下次到点判定会当成「没跑过」→ 立即到期） */
export function resetOpenSourceAutoState(): void {
  setSetting(STATE_KEY, null);
}

export function getOpenSourceAutoInfo(ts: number = now()): OpenSourceAutoInfo {
  const state = getOpenSourceAutoState();
  const days = openSourceAutoIntervalDays();
  return {
    intervalDays: days,
    lastRunAt: state?.lastRunAt ?? null,
    // 没跑过 → nextRunAt = 现在（首 tick 马上会跑）；跑过 → 上次 + 15 天
    nextRunAt: state ? state.lastRunAt + days * DAY : ts,
    lastItems: state?.items ?? [],
    lastFailed: state?.failed ?? [],
  };
}

/**
 * 立刻检查一轮「技能 · 提示词」分组的项目（不看周期）。返回本次状态并落库。
 * 只刷新 kind='skill' 且未删除的项目；单个失败不影响其它项目。
 */
export async function runOpenSourceAutoCheck(
  ts: number = now(),
  opts: RunAutoOptions = {},
): Promise<OpenSourceAutoState> {
  const refresh = opts.refresh ?? refreshOpenSource;
  const push = opts.push ?? sendPush;

  const rows = db
    .select()
    .from(openSourceProjects)
    .where(and(eq(openSourceProjects.kind, 'skill'), isNull(openSourceProjects.deletedAt)))
    .all()
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);

  const items: AutoItemResult[] = [];
  const failed: { id: string; name: string; error: string }[] = [];

  for (const row of rows) {
    const beforeVersion = row.latestVersion ?? null;
    const beforeHasUpdate = !!row.hasUpdate;
    try {
      await refresh(row.id);
      // refreshOpenSource 已把结果写库；读回最新行判定是否「本次发现新版」
      const after = db
        .select()
        .from(openSourceProjects)
        .where(eq(openSourceProjects.id, row.id))
        .get();
      const afterVersion = after?.latestVersion ?? null;
      const hasUpdate = !!after?.hasUpdate;
      const err = after?.checkError ?? null;
      // 新版本：现在有更新，且版本号变了（或之前没有更新状态）
      const hasNewRelease =
        hasUpdate && (afterVersion !== beforeVersion || !beforeHasUpdate);
      items.push({
        id: row.id,
        name: after?.name ?? row.name,
        beforeVersion,
        afterVersion,
        hasUpdate,
        hasNewRelease,
        error: err,
      });
      if (err) failed.push({ id: row.id, name: after?.name ?? row.name, error: err });
    } catch (e) {
      const msg = (e as Error).message;
      items.push({
        id: row.id,
        name: row.name,
        beforeVersion,
        afterVersion: beforeVersion,
        hasUpdate: beforeHasUpdate,
        hasNewRelease: false,
        error: msg,
      });
      failed.push({ id: row.id, name: row.name, error: msg });
    }
  }

  // 发现新版本 → 发一条推送提醒（本次没发过的才发；同一版本只提醒一次由「版本变了/之前没更新」保证）
  const fresh = items.filter((i) => i.hasNewRelease && i.afterVersion);
  const notified: string[] = [];
  if (fresh.length > 0) {
    const first = fresh[0];
    const more = fresh.length > 1 ? ` 等 ${fresh.length} 个技能仓库` : '';
    try {
      await push({
        title: '开源汇总 · 有新版了',
        body: `${first.name} 出新版本：${first.beforeVersion ?? '—'} → ${first.afterVersion}${more}。去「工作台 → 开源」看看吧。`,
        url: '/workbench?tab=opensource',
        tag: 'opensource-auto',
      });
      notified.push(...fresh.map((f) => f.name));
    } catch {
      /* 推送失败不影响检查结果 */
    }
  }

  const state: OpenSourceAutoState = { lastRunAt: ts, items, failed, notified };
  setSetting(STATE_KEY, state);
  return state;
}

/**
 * 到点判定：没跑过 → 立即跑；跑过且距上次 < 15 天 → 跳过；到点 → 跑一轮。
 * 返回 `{ ran, state, nextRunAt }`。
 */
export async function runDueOpenSourceAutoCheck(
  ts: number = now(),
  opts: RunAutoOptions = {},
): Promise<{ ran: boolean; state: OpenSourceAutoState | null; nextRunAt: number }> {
  const state = getOpenSourceAutoState();
  const days = openSourceAutoIntervalDays();
  const dueAt = state ? state.lastRunAt + days * DAY : ts;
  if (state && ts < dueAt) {
    return { ran: false, state, nextRunAt: dueAt };
  }
  const next = await runOpenSourceAutoCheck(ts, opts);
  return { ran: true, state: next, nextRunAt: ts + days * DAY };
}

/** 最近一次自动检查是否已经发过「有新版」提醒（调试/报告用） */
export function lastAutoNotified(): string[] {
  return getOpenSourceAutoState()?.notified ?? [];
}

/* ------------------------------ 调度器 ------------------------------ */

let tickTimer: ReturnType<typeof setInterval> | null = null;
let firstTimer: ReturnType<typeof setTimeout> | null = null;
let tickRunning = false;

async function tick(): Promise<void> {
  if (tickRunning) return;
  tickRunning = true;
  try {
    await runDueOpenSourceAutoCheck(now());
  } catch {
    /* 调度 tick 绝不抛 */
  } finally {
    tickRunning = false;
  }
}

/**
 * 启动自动检查调度器：启动后 ~12s 首 tick，之后按 env `OPEN_SOURCE_AUTO_TICK_MS`（默认 30 分钟）轮询。
 * 幂等：重复调用不会叠多个定时器。
 */
export function startOpenSourceAutoScheduler(): void {
  if (tickTimer || firstTimer) return;
  const rawFirst = Number(process.env.OPEN_SOURCE_AUTO_FIRST_DELAY_MS);
  const firstMs =
    Number.isFinite(rawFirst) && rawFirst >= 0 ? Math.floor(rawFirst) : DEFAULT_FIRST_DELAY_MS;
  const rawTick = Number(process.env.OPEN_SOURCE_AUTO_TICK_MS);
  const tickMs = Number.isFinite(rawTick) && rawTick > 0 ? Math.floor(rawTick) : DEFAULT_TICK_MS;
  firstTimer = setTimeout(() => {
    firstTimer = null;
    void tick();
  }, firstMs);
  firstTimer.unref?.();
  tickTimer = setInterval(() => {
    void tick();
  }, tickMs);
  tickTimer.unref?.();
}

/** 停掉调度器（测试 / 优雅退出用） */
export function stopOpenSourceAutoScheduler(): void {
  if (firstTimer) {
    clearTimeout(firstTimer);
    firstTimer = null;
  }
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
  tickRunning = false;
}
