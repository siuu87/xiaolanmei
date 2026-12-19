import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { proactiveEvents } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { getSettingValue, setSetting } from '../routes/settings.js';

/**
 * M8（2026-12-19）：主动纪律（C1 开关 / C2 配额 / C3 静音 / C4 最近主动）。
 *
 * 契约：.workbuddy/m-audit/m8-automation-contract.md §2。
 * 约定：
 * - 开关 / 静音截止时间都存 settings（`proactive.*`），老库无 key 即默认全开、无静音；
 * - 安静时段每次调用时读 env `PROACTIVE_QUIET_WINDOW`（`HH:MM-HH:MM` 或 `off`），
 *   这样测试 / QA 临时后端改 env 即可生效，不用重启逻辑；
 * - 配额只数**成功记录**（`proactive_events`），被拒的尝试不落库、不消耗配额。
 */

export type ProactiveKind = 'call' | 'gift' | 'task' | 'ticket' | 'timer';

export interface ProactiveControls {
  enabled: boolean;
  call: boolean;
  gift: boolean;
  task: boolean;
  ticket: boolean;
  timer: boolean;
}

export interface ProactiveEventDTO {
  id: string;
  type: ProactiveKind;
  title: string;
  detail: string;
  readAt: number | null;
  createdAt: number;
  unread: boolean;
}

const CONTROLS_KEY = 'proactive.controls';
const MUTE_KEY = 'proactive.muteUntil';
const TICKET_MUTE_KEY = 'proactive.ticketMuteUntil';

const CONTROL_KEYS = ['enabled', 'call', 'gift', 'task', 'ticket', 'timer'] as const;
const DEFAULT_CONTROLS: ProactiveControls = {
  enabled: true,
  call: true,
  gift: true,
  task: true,
  ticket: true,
  timer: true,
};

const HOUR = 3600 * 1000;

/** 安静时段默认值：23:30–8:00（本地时间，跨夜） */
const DEFAULT_QUIET_WINDOW = '23:30-8:00';

/* ------------------------------ 本地时间小工具 ------------------------------ */

/** 本地自然日 00:00:00 的 ms（配额 / 今日统计用） */
export function localDayStart(ts: number = now()): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** 本地日期 key（YYYY-MM-DD），参考 mailScheduler.dateKey */
export function localDateKey(ts: number = now()): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 本地日期 key（不补零：YYYY-M-D，兼容老数据 doneOn 写法） */
export function localDateKeyLoose(ts: number = now()): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/* ------------------------------ 开关（C1） ------------------------------ */

export function getProactiveControls(): ProactiveControls {
  const raw = getSettingValue<Partial<ProactiveControls> | null>(CONTROLS_KEY, null);
  const out: ProactiveControls = { ...DEFAULT_CONTROLS };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const k of CONTROL_KEYS) {
      const v = (raw as Record<string, unknown>)[k];
      if (typeof v === 'boolean') out[k] = v;
    }
  }
  return out;
}

/** 合并保存：只接受 6 个开关的布尔值，未知 key / 非布尔值忽略（路由层已负责 400 校验）。 */
export function setProactiveControls(patch: Partial<ProactiveControls>): ProactiveControls {
  const next = getProactiveControls();
  if (patch && typeof patch === 'object') {
    for (const k of CONTROL_KEYS) {
      const v = (patch as Record<string, unknown>)[k];
      if (typeof v === 'boolean') next[k] = v;
    }
  }
  setSetting(CONTROLS_KEY, next);
  return next;
}

/* ------------------------------ 安静时段 ------------------------------ */

/** 'HH:MM' → 当天分钟数；非法返回 null */
function parseHHMM(raw: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
  return h * 60 + mi;
}

function parseQuietWindow(raw: string): { start: number; end: number } | null {
  if (raw.trim().toLowerCase() === 'off') return null;
  const parts = raw.trim().split('-');
  if (parts.length !== 2) return null;
  const start = parseHHMM(parts[0]);
  const end = parseHHMM(parts[1]);
  if (start == null || end == null) return null;
  return { start, end };
}

/** 生效的安静时段原串：env 优先；`off`；非法值退回默认（避免一个笔误让安静时段静默失效）。 */
export function getQuietWindowRaw(): string {
  const raw = (process.env.PROACTIVE_QUIET_WINDOW ?? '').trim();
  if (!raw) return DEFAULT_QUIET_WINDOW;
  if (raw.toLowerCase() !== 'off' && !parseQuietWindow(raw)) return DEFAULT_QUIET_WINDOW;
  return raw;
}

function formatMinutes(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

/** 安静时段文案：`23:30–8:00`（小时不补零；off 时给「已关闭」） */
export function quietLabel(): string {
  const raw = getQuietWindowRaw();
  const win = parseQuietWindow(raw);
  if (!win) return '已关闭';
  return `${formatMinutes(win.start)}–${formatMinutes(win.end)}`;
}

/** 本地分钟数 ∈ [start, end)，支持跨夜（23:30–8:00） */
export function isQuietNow(ts: number = now()): boolean {
  const win = parseQuietWindow(getQuietWindowRaw());
  if (!win) return false;
  if (win.start === win.end) return false;
  const d = new Date(ts);
  const cur = d.getHours() * 60 + d.getMinutes();
  if (win.start < win.end) return cur >= win.start && cur < win.end;
  return cur >= win.start || cur < win.end;
}

/* ------------------------------ 静音（C3） ------------------------------ */

export function getMuteUntil(): number | null {
  const v = getSettingValue<number | null>(MUTE_KEY, null);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function getTicketMuteUntil(): number | null {
  const v = getSettingValue<number | null>(TICKET_MUTE_KEY, null);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** 「今天先别找我」截止时间（ms；null 清除）；时长由调用方给，便于复用与测试 */
export function setMuteUntil(until: number | null): void {
  setSetting(MUTE_KEY, until);
}

/** 「最近不想开新戏」截止时间（ms；null 清除） */
export function setTicketMuteUntil(until: number | null): void {
  setSetting(TICKET_MUTE_KEY, until);
}

export function isMuted(ts: number = now()): boolean {
  const until = getMuteUntil();
  return until != null && until > ts;
}

export function isTicketMuted(ts: number = now()): boolean {
  const until = getTicketMuteUntil();
  return until != null && until > ts;
}

export function clearMute(kind: 'today' | 'ticket' | 'all'): void {
  if (kind === 'today' || kind === 'all') setMuteUntil(null);
  if (kind === 'ticket' || kind === 'all') setTicketMuteUntil(null);
}

/* ------------------------------ 主动 gate（C1/C2/C3） ------------------------------ */

const CONTROLS_OFF_REASON: Record<ProactiveKind, string> = {
  call: 'TA 关闭了主动来电，这次先不打电话，用文字聊。',
  gift: 'TA 关闭了主动礼物，这次先不送礼物。',
  task: 'TA 关闭了主动布置任务，这次先不派活。',
  ticket: 'TA 关闭了主动邀约，这次先不发船票。',
  timer: 'TA 关闭了定时消息，这次先不跑。',
};

/** 主动行为总闸：null=允许；否则返回中文原因（直接给模型 / 写 lastError / 记 skipped）。 */
export function gateProactive(kind: ProactiveKind, ts: number = now()): string | null {
  const controls = getProactiveControls();
  if (controls.enabled === false) return 'TA 关闭了「TA 可以主动找我」，这次先不主动。';
  if (controls[kind] === false) return CONTROLS_OFF_REASON[kind];
  if (isMuted(ts)) return 'TA 说了今天想安静一下（今天先别找我），这次先不主动。';
  if (kind === 'ticket' && isTicketMuted(ts)) return 'TA 说了最近不想开新戏，先别发船票。';
  if (kind === 'call' && isQuietNow(ts)) return `现在是夜间安静时段（${quietLabel()}），先不打电话。`;
  return null;
}

/* ------------------------------ 最近主动（C4） ------------------------------ */

/** 记一条成功发生的主动事件（被拒的尝试不要调用）。 */
export function recordProactiveEvent(
  type: ProactiveKind,
  title: string,
  detail = '',
  ts: number = now(),
): void {
  db.insert(proactiveEvents)
    .values({
      id: newId(),
      type,
      title: String(title ?? '').slice(0, 120),
      detail: String(detail ?? '').slice(0, 500),
      readAt: null,
      createdAt: ts,
    })
    .run();
}

/** 最近主动事件（createdAt desc；同毫秒时后写入的在前）；默认 20 条。 */
export function listProactiveEvents(limit = 20): ProactiveEventDTO[] {
  const n = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 20;
  const rows = db.select().from(proactiveEvents).all();
  // 先反转再做稳定排序：createdAt 相同时，后写入的排在前面
  const sorted = rows.reverse().sort((a, b) => b.createdAt - a.createdAt).slice(0, n);
  return sorted.map((r) => ({
    id: r.id,
    type: r.type as ProactiveKind,
    title: r.title,
    detail: r.detail,
    readAt: r.readAt ?? null,
    createdAt: r.createdAt,
    unread: r.readAt == null,
  }));
}

/**
 * 标记已读：无 ids = 全部未读标已读；有 ids = 只标其中仍未读的。
 * 返回实际更新条数（已读的不会重复计入）。
 */
export function markProactiveEventsRead(ids?: string[]): number {
  const ts = now();
  const unread = db
    .select()
    .from(proactiveEvents)
    .all()
    .filter((e) => e.readAt == null);
  const targets = ids === undefined ? unread : unread.filter((e) => ids.includes(e.id));
  for (const e of targets) {
    db.update(proactiveEvents).set({ readAt: ts }).where(eq(proactiveEvents.id, e.id)).run();
  }
  return targets.length;
}

/* ------------------------------ 配额（C2） ------------------------------ */

function eventsOfType(type: ProactiveKind, ts: number): { createdAt: number }[] {
  return db
    .select()
    .from(proactiveEvents)
    .all()
    .filter((e) => e.type === type && e.createdAt <= ts);
}

/** 来电：1 小时内不重复；今天（本地自然日）最多 2 通。 */
export function callQuotaError(ts: number = now()): string | null {
  const list = eventsOfType('call', ts);
  if (list.some((e) => ts - e.createdAt < HOUR)) return '刚打过一通电话，一小时内先不重复打。';
  const dayStart = localDayStart(ts);
  if (list.filter((e) => e.createdAt >= dayStart).length >= 2) return '今天已经打过两通电话了，先不打了。';
  return null;
}

/** 礼物：今天最多 1 份。 */
export function giftQuotaError(ts: number = now()): string | null {
  const dayStart = localDayStart(ts);
  if (eventsOfType('gift', ts).filter((e) => e.createdAt >= dayStart).length >= 1) {
    return '今天已经送过礼物了，明天再说。';
  }
  return null;
}

/** 小任务：今天最多 2 个。 */
export function taskQuotaError(ts: number = now()): string | null {
  const dayStart = localDayStart(ts);
  if (eventsOfType('task', ts).filter((e) => e.createdAt >= dayStart).length >= 2) {
    return '今天已经布置过两次小任务了，先不派活。';
  }
  return null;
}
