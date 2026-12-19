import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  artifacts,
  automations,
  courses,
  diaries,
  memories,
  timetableConfig,
  todos,
  workTasks,
} from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import type { ChatMessage } from '../adapters/types.js';
import { getModelConfig, getAdapterConfig } from '../routes/stations.js';
import { getSettingValue } from '../routes/settings.js';
import { sendPush } from './pushService.js';
import {
  gateProactive,
  isQuietNow,
  localDateKey,
  localDateKeyLoose,
  localDayStart,
  recordProactiveEvent,
} from './proactive.js';

/**
 * M8（2026-12-19）：定时任务执行器（E5）。
 *
 * 契约：.workbuddy/m-audit/m8-automation-contract.md §4。
 * - 时间一律本地时间（Asia/Shanghai），`next_run_at` 是 ms 时间戳；
 * - 手动运行（manual）不受开关/静音/安静时段限制，不推送、不记 proactive 事件；
 * - 定时运行由 `runDueAutomations` 统一调度：安静时段先顺延（不改 last_*），到点后再过 gate；
 * - 内容生成失败不抛 500：写 `lastStatus='error'` + 可读 `lastError`。
 */

export const AUTOMATION_KINDS = ['todo_summary', 'weekly_report', 'weather', 'custom'] as const;
export type AutomationKind = (typeof AUTOMATION_KINDS)[number];
export const AUTOMATION_FREQS = ['daily', 'weekly'] as const;
export type AutomationFreq = (typeof AUTOMATION_FREQS)[number];
export type AutomationLastStatus = 'ok' | 'error' | 'skipped';

export interface AutomationDTO {
  id: string;
  title: string;
  kind: AutomationKind;
  prompt: string;
  freq: AutomationFreq;
  time: string;
  weekday: number | null;
  enabled: boolean;
  lastRunAt: number | null;
  lastStatus: 'ok' | 'error' | 'skipped' | null;
  lastResult: string | null;
  lastError: string | null;
  nextRunAt: number;
  createdAt: number;
  updatedAt: number;
}

type AutomationRow = typeof automations.$inferSelect;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/* ------------------------------ 时间计算 ------------------------------ */

/** 本地 'HH:MM' → 当天分钟数（容错：非法回 0） */
function parseTimeMinutes(time: string): { h: number; m: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(time ?? '').trim());
  if (!match) return { h: 0, m: 0 };
  const h = Math.min(23, Math.max(0, Number(match[1])));
  const m = Math.min(59, Math.max(0, Number(match[2])));
  return { h, m };
}

function dateKeyOf(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 某天本地 08:00:00 的 ms（dayOffset 相对 ts 当天） */
function morning8(ts: number, dayOffset = 0): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + dayOffset, 8, 0, 0, 0).getTime();
}

/**
 * 下一次运行时刻（ms，本地时间）。
 * - daily：今天该 HH:MM:00；若 from ≥ 该时刻 → 明天；
 * - weekly：下一个 weekday（0=周日…6=周六）的 HH:MM:00；今天 weekday 且未到则今天，否则下周。
 */
export function computeNextRun(
  freq: AutomationFreq,
  time: string,
  weekday: number | null,
  fromTs: number = now(),
): number {
  const { h, m } = parseTimeMinutes(time);
  const from = new Date(fromTs);
  if (freq === 'weekly') {
    const target = weekday == null ? 0 : ((Math.trunc(weekday) % 7) + 7) % 7;
    const offset = (target - from.getDay() + 7) % 7;
    const cand = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset, h, m, 0, 0);
    if (cand.getTime() <= fromTs) cand.setDate(cand.getDate() + 7);
    return cand.getTime();
  }
  const cand = new Date(from.getFullYear(), from.getMonth(), from.getDate(), h, m, 0, 0);
  if (cand.getTime() <= fromTs) cand.setDate(cand.getDate() + 1);
  return cand.getTime();
}

/* ------------------------------ 内容生成 ------------------------------ */

function weekday1to7(ts: number): number {
  const d = new Date(ts).getDay();
  return d === 0 ? 7 : d;
}

function coursePeriodText(c: { startPeriod: number; endPeriod: number }): string {
  return c.startPeriod === c.endPeriod
    ? `第 ${c.startPeriod} 节`
    : `第 ${c.startPeriod}-${c.endPeriod} 节`;
}

function isRepeatDoneToday(
  t: { repeat: string; done: boolean | number; doneOn: string | null },
  todayKey: string,
  todayKeyLoose: string,
): boolean {
  if (t.repeat && t.repeat !== 'none') return t.doneOn === todayKey || t.doneOn === todayKeyLoose;
  return !!t.done;
}

/**
 * todo_summary：早安小纸条（待办 + 今日课程 + 今日未完成任务卡）。
 * 说明：`work_tasks` 实际没有 `dueAt` 列，这里用「未完成（running/paused）且 createdAt 或 updatedAt
 * 落在本地今天」近似「今天到期」，最多 3 条。
 */
function buildTodoSummary(ts: number): string {
  const todayKey = localDateKey(ts);
  const todayKeyLoose = localDateKeyLoose(ts);
  const dayStart = localDayStart(ts);
  const dayEnd = dayStart + DAY;

  const pendingTodos = db
    .select()
    .from(todos)
    .all()
    .filter((t) => t.deletedAt == null && !isRepeatDoneToday(t, todayKey, todayKeyLoose))
    .sort((a, b) => a.createdAt - b.createdAt);
  const totalTodos = pendingTodos.length;
  const shownTodos = pendingTodos.slice(0, 5);

  const todayDay = weekday1to7(ts);
  const todayCourses = db
    .select()
    .from(courses)
    .all()
    .filter((c) => c.deletedAt == null && c.day === todayDay)
    .sort((a, b) => a.startPeriod - b.startPeriod || a.createdAt - b.createdAt);

  const unfinishedTasks = db
    .select()
    .from(workTasks)
    .all()
    .filter(
      (t) =>
        t.deletedAt == null &&
        (t.status === 'running' || t.status === 'paused') &&
        ((t.createdAt >= dayStart && t.createdAt < dayEnd) || (t.updatedAt >= dayStart && t.updatedAt < dayEnd)),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 3);

  const lines: string[] = [];
  if (shownTodos.length) {
    const items = shownTodos.map((t, i) => `${i + 1}) ${t.text}`).join(' ');
    const extra = totalTodos > shownTodos.length ? `（等 ${totalTodos} 条）` : '';
    lines.push(`· 待办 ${totalTodos} 条：${items}${extra}`);
  }
  if (todayCourses.length) {
    const periods = todayCourses.reduce((sum, c) => sum + Math.max(1, c.endPeriod - c.startPeriod + 1), 0);
    const items = todayCourses
      .map((c) => `${coursePeriodText(c)} ${c.name}${c.location ? `（地点：${c.location}）` : ''}`)
      .join(' ');
    lines.push(`· 课程：今天 ${periods} 节 · ${items}`);
  } else if (shownTodos.length || unfinishedTasks.length) {
    lines.push('· 课程：今天没课');
  }
  if (unfinishedTasks.length) {
    lines.push(`· 任务：${unfinishedTasks.map((t, i) => `${i + 1}) ${t.title}`).join(' ')}`);
  }
  if (!lines.length) return '今天没有待办也没有课，好好休息。';
  return ['早安，今天的小纸条：', ...lines].join('\n');
}

/**
 * weekly_report：本周小结。
 * 说明：`work_tasks` 实际没有 `completedAt` 列，按契约「以 completedAt 若存在否则 updatedAt」兼容读取。
 */
function buildWeeklyReport(ts: number): string {
  const d = new Date(ts);
  const mondayOffset = (d.getDay() + 6) % 7; // 周一=0
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - mondayOffset, 0, 0, 0, 0);
  const weekStart = monday.getTime();
  const weekEnd = weekStart + 7 * DAY;
  const inWeek = (t: number | null | undefined): boolean => t != null && t >= weekStart && t < weekEnd;
  const finishOf = (t: (typeof workTasks.$inferSelect)): number =>
    (t as typeof t & { completedAt?: number | null }).completedAt ?? t.updatedAt;

  const doneTasks = db
    .select()
    .from(workTasks)
    .all()
    .filter((t) => t.deletedAt == null && t.status === 'done' && inWeek(finishOf(t)))
    .sort((a, b) => finishOf(b) - finishOf(a));
  const artifactCount = db
    .select()
    .from(artifacts)
    .all()
    .filter((a) => a.deletedAt == null && inWeek(a.createdAt)).length;
  const memoryCount = db
    .select()
    .from(memories)
    .all()
    .filter((m) => m.deletedAt == null && inWeek(m.createdAt)).length;
  const diaryCount = db
    .select()
    .from(diaries)
    .all()
    .filter((x) => x.deletedAt == null && inWeek(x.createdAt)).length;

  if (doneTasks.length === 0 && artifactCount === 0 && memoryCount === 0 && diaryCount === 0) {
    return '这周没有记录到任务，下周再一起加油。';
  }
  const md = (t: number) => {
    const x = new Date(t);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(x.getMonth() + 1)}-${p(x.getDate())}`;
  };
  let text = `本周小结（${md(weekStart)} ~ ${md(weekEnd - 1)}）：完成任务 ${doneTasks.length} 个、产出物 ${artifactCount} 个、新记忆 ${memoryCount} 条、日记 ${diaryCount} 篇。`;
  if (doneTasks.length) {
    text += ` 完成的任务：${doneTasks
      .slice(0, 2)
      .map((t, i) => `${i + 1}) ${t.title}`)
      .join(' ')}`;
  }
  return text;
}

/** weather 的 city：env WEATHER_CITY → settings 'weather.city' → 'Beijing' */
function resolveWeatherCity(): string {
  const envCity = (process.env.WEATHER_CITY ?? '').trim();
  if (envCity) return envCity;
  const s = getSettingValue<string | null>('weather.city', null);
  if (typeof s === 'string' && s.trim()) return s.trim();
  return 'Beijing';
}

function numOf(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function textOf(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

interface WttrJson {
  current_condition?: { temp_C?: string | number; lang_zh?: { value?: string }[]; weatherDesc?: { value?: string }[] }[];
  weather?: {
    maxtempC?: string | number;
    mintempC?: string | number;
    hourly?: { chanceofrain?: string | number }[];
  }[];
}

/**
 * weather：`GET <WEATHER_API_BASE 默认 https://wttr.in>/<city>?format=j1`（8s 超时）。
 * 注意：不复用 routes/weather.ts 的 10 分钟缓存，也不改它的默认 base。
 */
async function buildWeather(): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const city = resolveWeatherCity();
  const base = (process.env.WEATHER_API_BASE ?? '').trim() || 'https://wttr.in';
  const url = `${base.replace(/\/+$/, '')}/${encodeURIComponent(city)}?format=j1`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'curl/8.0', Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, error: `天气获取失败：HTTP ${res.status}` };
    const data = (await res.json()) as WttrJson;
    const cur = data?.current_condition?.[0];
    const day = data?.weather?.[0];
    if (!cur && !day) return { ok: false, error: '天气获取失败：返回格式不对' };
    const temp = numOf(cur?.temp_C);
    const desc = textOf(cur?.lang_zh?.[0]?.value) || textOf(cur?.weatherDesc?.[0]?.value) || '天气未知';
    const max = numOf(day?.maxtempC) ?? temp;
    const min = numOf(day?.mintempC) ?? temp;
    const chance = Math.max(0, ...(day?.hourly ?? []).map((h) => numOf(h.chanceofrain) ?? 0));
    const umbrella = chance >= 50;
    const range = min != null && max != null ? `，${min}~${max}℃` : '';
    return {
      ok: true,
      text: `今天 ${city}：${desc}${range}${umbrella ? '，记得带伞' : ''}。`,
    };
  } catch (err) {
    return { ok: false, error: `天气获取失败：${(err as Error)?.message || '网络异常'}` };
  }
}

/** custom：单次 LLM 生成（不接工具循环）；失败给可读 lastError，不抛。 */
async function buildCustom(prompt: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  try {
    const cfg = getModelConfig();
    const adapter = openaiCompatibleAdapter(getAdapterConfig());
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: '你是小蓝莓，按 TA 的嘱托写一条简短消息（不超过 200 字），直接给正文，不要加引号或说明。',
      },
      { role: 'user', content: prompt },
    ];
    const r = await adapter.complete({ model: cfg.model, messages, temperature: cfg.temperature ?? 0.8 });
    const text = String(r?.content ?? '')
      .trim()
      .replace(/^```[\w-]*\s*\n?/, '')
      .replace(/\n?```\s*$/, '')
      .trim()
      .slice(0, 300);
    if (!text) return { ok: false, error: '模型没有返回内容，稍后再试' };
    return { ok: true, text };
  } catch {
    return { ok: false, error: '无法连接模型服务，稍后再试' };
  }
}

async function generateContent(
  row: AutomationRow,
  ts: number,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  try {
    switch (row.kind) {
      case 'todo_summary':
        return { ok: true, text: buildTodoSummary(ts) };
      case 'weekly_report':
        return { ok: true, text: buildWeeklyReport(ts) };
      case 'weather':
        return await buildWeather();
      case 'custom':
        return await buildCustom(row.prompt ?? '');
      default:
        return { ok: false, error: '未知的定时任务类型' };
    }
  } catch (err) {
    return { ok: false, error: `生成失败：${(err as Error)?.message || '未知错误'}` };
  }
}

/* ------------------------------ DTO ------------------------------ */

export function toAutomationDTO(row: AutomationRow): AutomationDTO {
  const kind = (AUTOMATION_KINDS as readonly string[]).includes(row.kind)
    ? (row.kind as AutomationKind)
    : 'custom';
  const lastStatus =
    row.lastStatus === 'ok' || row.lastStatus === 'error' || row.lastStatus === 'skipped'
      ? (row.lastStatus as AutomationLastStatus)
      : null;
  const enabled = row.enabled === true || (row.enabled as unknown) === 1;
  const freq: AutomationFreq = row.freq === 'weekly' ? 'weekly' : 'daily';
  return {
    id: row.id,
    title: row.title,
    kind,
    prompt: row.prompt ?? '',
    freq,
    time: row.time,
    weekday: row.weekday ?? null,
    enabled,
    lastRunAt: row.lastRunAt ?? null,
    lastStatus,
    lastResult: row.lastResult ?? null,
    lastError: row.lastError ?? null,
    nextRunAt: row.nextRunAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/* ------------------------------ 执行 ------------------------------ */

function readRow(id: string): AutomationRow | null {
  return db.select().from(automations).where(eq(automations.id, id)).get() ?? null;
}

function updateRow(id: string, patch: Partial<AutomationRow>): AutomationRow | null {
  db.update(automations).set(patch).where(eq(automations.id, id)).run();
  return readRow(id);
}

/**
 * 手动运行（manual:true）：不 gate、不安静顺延、不推送、不记事件；next_run_at 不变；失败也返回 DTO。
 * 定时运行：先推进 next_run_at（防重复跑）→ gate（skipped 不推送不记事件）→ 生成 → ok 记事件+推送。
 */
export async function runAutomation(
  id: string,
  opts: { manual?: boolean; ts?: number } = {},
): Promise<AutomationDTO | null> {
  const row = readRow(id);
  if (!row) return null;
  const ts = opts.ts ?? now();
  const manual = opts.manual === true;

  if (manual) {
    const gen = await generateContent(row, ts);
    const fresh = updateRow(
      id,
      gen.ok
        ? { lastRunAt: ts, lastStatus: 'ok', lastResult: gen.text, lastError: null, updatedAt: ts }
        : { lastRunAt: ts, lastStatus: 'error', lastResult: null, lastError: gen.error, updatedAt: ts },
    );
    return fresh ? toAutomationDTO(fresh) : null;
  }

  // 定时：先把 next_run_at 推离本次（即使执行失败/被跳过，也不会下一 tick 反复触发）
  const nextRunAt = computeNextRun(row.freq as AutomationFreq, row.time, row.weekday ?? null, ts + 1000);
  const blocked = gateProactive('timer', ts);
  if (blocked) {
    const fresh = updateRow(id, {
      nextRunAt,
      lastRunAt: ts,
      lastStatus: 'skipped',
      lastResult: null,
      lastError: blocked,
      updatedAt: ts,
    });
    return fresh ? toAutomationDTO(fresh) : null;
  }

  const gen = await generateContent(row, ts);
  if (gen.ok) {
    const fresh = updateRow(id, {
      nextRunAt,
      lastRunAt: ts,
      lastStatus: 'ok',
      lastResult: gen.text,
      lastError: null,
      updatedAt: ts,
    });
    recordProactiveEvent('timer', row.title, gen.text.slice(0, 80), ts);
    void sendPush({
      title: '小蓝莓 · ' + row.title,
      body: gen.text.slice(0, 120),
      url: '/workbench?tab=automations',
      tag: 'automation-' + row.id,
    }).catch(() => {});
    return fresh ? toAutomationDTO(fresh) : null;
  }
  const fresh = updateRow(id, {
    nextRunAt,
    lastRunAt: ts,
    lastStatus: 'error',
    lastResult: null,
    lastError: gen.error,
    updatedAt: ts,
  });
  return fresh ? toAutomationDTO(fresh) : null;
}

/**
 * 安静时段的顺延目标。
 * 契约：`今日 08:00`（本地；若该时刻 ≤ ts 则退回 computeNextRun 常规）。
 * 补充（避免死循环）：若退回的常规 nextRun 本身仍落在安静时段（例如任务就排在 23:30，
 * 或测试把安静时段设成 00:00-23:59），则顺延到「下一个 08:00」（今天是 08:00 已过 → 明早 08:00），
 * 否则它永远会在安静时段被反复顺延、永远不执行。
 */
function quietDeferTarget(row: AutomationRow, ts: number): number {
  const today8 = morning8(ts, 0);
  if (today8 > ts) return today8;
  const regular = computeNextRun(row.freq as AutomationFreq, row.time, row.weekday ?? null, ts + 1000);
  if (isQuietNow(regular)) return morning8(ts, 1);
  return regular;
}

/** 调度一轮：对 enabled && next_run_at <= ts 的每个任务，安静优先顺延，其次走定时 runAutomation。 */
export async function runDueAutomations(
  ts: number = now(),
): Promise<{ ran: number; skipped: number; deferred: number }> {
  const summary = { ran: 0, skipped: 0, deferred: 0 };
  const due = db
    .select()
    .from(automations)
    .all()
    .filter((a) => (a.enabled === true || (a.enabled as unknown) === 1) && a.nextRunAt <= ts)
    .sort((a, b) => a.nextRunAt - b.nextRunAt || a.createdAt - b.createdAt);

  for (const a of due) {
    if (isQuietNow(ts)) {
      // 不执行、不改 last_*、不记事件；只把 nextRunAt 顺延，本次不再触发
      db.update(automations)
        .set({ nextRunAt: quietDeferTarget(a, ts), updatedAt: ts })
        .where(eq(automations.id, a.id))
        .run();
      summary.deferred += 1;
      continue;
    }
    const dto = await runAutomation(a.id, { ts });
    if (!dto) continue; // 并发被删：不计入
    if (dto.lastStatus === 'skipped') summary.skipped += 1;
    else summary.ran += 1;
  }
  return summary;
}

/* ------------------------------ 调度器 ------------------------------ */

const FIRST_DELAY_MS = 5000;

let tickTimer: ReturnType<typeof setInterval> | null = null;
let firstTimer: ReturnType<typeof setTimeout> | null = null;
let tickRunning = false;

async function tick(): Promise<void> {
  if (tickRunning) return; // 互斥：上一轮还没跑完就跳过本轮
  tickRunning = true;
  try {
    await runDueAutomations(now());
  } catch {
    /* 调度 tick 绝不抛：单条异常不打断后续 tick */
  } finally {
    tickRunning = false;
  }
}

/**
 * 启动定时任务调度器：启动后 ~5s 首跑，之后按 env `AUTOMATION_TICK_MS`（默认 30000）轮询。
 * 幂等：重复调用不会叠多个定时器。
 */
export function startAutomationScheduler(): void {
  if (tickTimer || firstTimer) return;
  const raw = Number(process.env.AUTOMATION_TICK_MS);
  const tickMs = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 30000;
  firstTimer = setTimeout(() => {
    firstTimer = null;
    void tick();
  }, FIRST_DELAY_MS);
  firstTimer.unref?.();
  tickTimer = setInterval(() => {
    void tick();
  }, tickMs);
  tickTimer.unref?.();
}

/** 停掉调度器（测试 / 优雅退出用；契约固定签名之外的便利导出）。 */
export function stopAutomationScheduler(): void {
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
