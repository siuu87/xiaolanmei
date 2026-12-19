import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { workThreads, workTasks, workTaskSteps, artifacts, artifactVersions } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { runAgentLoop } from '../agent/loop.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import type { ChatAdapter, ChatMessage, ToolDef } from '../adapters/types.js';
import { getAdapterConfig, getModelConfig } from '../routes/stations.js';
import { getBuiltinTool, builtinToolDef } from '../tools/registry.js';
import { runTool, getToolMode } from './toolRunner.js';
import type { WorkSource } from './workDto.js';

/**
 * M10（2026-12-19）：后台工作线程 / 深度研究 runner（E7 + E10 共用一套模型）。
 *
 * 依赖方向（避免循环 import）：
 *   路由(workThreads.ts / work.ts) → services/workRunner.ts → { db, schema, agent/loop, adapters, stations(只读配置), tools/registry, services/toolRunner }
 *   runner 不 import 任何路由文件；DTO / 公共 helper 在 services/workDto.ts，由路由各自引用。
 *
 * 内存状态：
 *   activeRuns: threadId → { controller, promise }（在跑的线程，finally 清理）
 *   taskToThread: taskId → threadId（供 PATCH / DELETE / retry 的 stopTaskRun 按任务卡定位线程）
 * 后台执行不阻塞主聊天：startWorkThread 只负责登记 + 触发，不 await 步骤循环；所有异常在 runner 内收敛落库，
 * 不产生 unhandledRejection。
 */

type ThreadRow = typeof workThreads.$inferSelect;
type TaskRow = typeof workTasks.$inferSelect;
type StepRow = typeof workTaskSteps.$inferSelect;
type ArtifactRow = typeof artifacts.$inferSelect;

interface ActiveRun {
  controller: AbortController;
  promise: Promise<void>;
}

const activeRuns = new Map<string, ActiveRun>();
const taskToThread = new Map<string, string>();

/* ───────────────────────── 常量（契约 §3） ───────────────────────── */

/** thread 模式固定 3 步（与 POST /api/work/threads 创建时写入的步骤一致） */
export const THREAD_STEPS: readonly string[] = ['拆解目标，明确要交付什么', '执行（查资料 / 动手做）', '整理结果，给出要点'];

/** research 计划生成失败 / 解析失败时的兜底 4 步 */
export const RESEARCH_FALLBACK_STEPS: readonly string[] = ['检索相关资料', '核对关键事实与来源', '整理结论与要点', '撰写研究报告'];

const RESEARCH_PLAN_SYSTEM_PROMPT =
  '你是任务规划助手。把用户的研究目标拆成 3–5 个可顺序执行的步骤，只输出 JSON 字符串数组（如 ["检索资料","核对来源","撰写报告"]），不要输出任何其它文字。';

const THREAD_SYSTEM_PROMPT =
  '你是小蓝莓的后台工作线程，正在用户不盯着的情况下独立完成一项工作。直接做事、少说客套；需要查资料用 web_search / web_fetch；产出必须通过 artifact_save 保存；不要调用需要用户确认的工具，不要和用户闲聊。';

const RESEARCH_SYSTEM_PROMPT =
  '你是小蓝莓的深度研究线程：按计划逐步检索、核对来源，最后撰写结构化研究报告。引用来源写成 [标题](URL) 或直接写 URL；不要编造链接；不要调用需要用户确认的工具。';

/** §3.3 工具白名单（基础集合；registry 里不存在的自动跳过，如 artifact_read / artifact_list） */
const WORK_TOOL_WHITELIST: readonly string[] = [
  'web_search',
  'web_fetch',
  'memo_add',
  'todo_add',
  'wishlist_add',
  'open_source_add',
  'save_courses',
  'artifact_save',
  'read_todos',
  'read_schedule',
  'read_diaries',
  'read_projects',
  'artifact_read',
  'artifact_list',
];

/** 计划生成超时（毫秒）：超时走兜底 4 步，绝不让 POST /work/threads 卡死或 500 */
const PLAN_TIMEOUT_MS = 20_000;
/** 计划数组最多取 5 步 / 最少 3 步 */
const PLAN_MIN_STEPS = 3;
const PLAN_MAX_STEPS = 5;
/** 每步 agent 循环最多迭代次数（一次模型调用 + 最多 3 轮工具后收束） */
const STEP_MAX_ITERATIONS = 4;
/** 来源上限 */
const MAX_SOURCES = 20;
/** artifact 内容上限 */
const ARTIFACT_CONTENT_LIMIT = 60_000;

/* ───────────────────────── 纯函数：计划解析 ───────────────────────── */

function planFromParsed(parsed: unknown): string[] | null {
  if (!Array.isArray(parsed)) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item !== 'string') continue;
    const s = item.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= PLAN_MAX_STEPS) break;
  }
  if (out.length < PLAN_MIN_STEPS) return null;
  return out.slice(0, PLAN_MAX_STEPS);
}

/**
 * 解析研究计划：从模型输出里取 JSON 字符串数组（首个 `[` 到末尾 `]`），
 * 过滤非字符串/空串、trim、去重、取 3–5 条；解析失败或不足 3 条返回 null（调用方走兜底）。
 * 健壮性：先按契约「首个 `[` → 最后一个 `]`」解析；若模型在数组后还附了别的 `[..]` 说明，
 * 再依次尝试其它 `]` 收尾位置，避免无谓兜底。
 */
export function parseResearchPlan(raw: string): string[] | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;

  const starts: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '[') {
      starts.push(i);
      if (starts.length >= 20) break;
    }
  }
  if (starts.length === 0) return null;

  const ends: number[] = [];
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === ']') {
      ends.push(i);
      if (ends.length >= 20) break;
    }
  }
  for (const start of starts) {
    for (const end of ends) {
      if (end <= start) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text.slice(start, end + 1));
      } catch {
        continue;
      }
      // 解析成功即认为找到了计划数组（哪怕内容不达标也按失败处理，不再继续找）
      return planFromParsed(parsed);
    }
  }
  return null;
}

/**
 * 生成研究计划（research 模式）：调用 LLM 生成 3–5 步；
 * 任何异常（网络 / 超时 / 非法 JSON / 不足 3 步）都回退 4 步兜底，绝不抛出。
 */
export async function generateResearchPlan(prompt: string): Promise<string[]> {
  try {
    const cfg = getModelConfig();
    const adapter = openaiCompatibleAdapter(getAdapterConfig());
    const messages: ChatMessage[] = [
      { role: 'system', content: RESEARCH_PLAN_SYSTEM_PROMPT },
      { role: 'user', content: prompt },
    ];
    const r = await adapter.complete(
      { model: cfg.model, messages, temperature: 0.4 },
      { signal: AbortSignal.timeout(PLAN_TIMEOUT_MS) },
    );
    const plan = parseResearchPlan(String(r?.content ?? ''));
    if (plan) return plan;
  } catch {
    /* 失败 / 超时 → 兜底 */
  }
  return [...RESEARCH_FALLBACK_STEPS];
}

/* ───────────────────────── 纯函数：来源抽取 ───────────────────────── */

const URL_RE = /https?:\/\/[^\s"'<>）)】]+/g;
const MD_LINK_RE = /\[([^\]]*)\]\((https?:\/\/[^\s)）]+)\)/g;
/** 尾部多余标点（英文 + 中文）；URL 结尾的句号/逗号/冒号等不算链接本身 */
const TRAILING_PUNCT_RE = /[.,;:!?。，；：！？、…"'”’]+$/u;
/** 同行前缀作为 title 的结尾分隔符（：/:/—/-） */
const PREFIX_SEP_RE = /[：:—\-]$/u;
/** 前缀标题长度上限（≤30 字） */
const PREFIX_TITLE_MAX_LEN = 30;

function normalizeUrl(raw: string): string {
  let u = String(raw ?? '').trim();
  for (;;) {
    const next = u.replace(TRAILING_PUNCT_RE, '');
    if (next === u) break;
    u = next;
  }
  return u;
}

/** 一段文本里所有 markdown 链接 `[title](url)` 的 url → title 映射（同 url 取首个非空 title） */
function collectMarkdownTitles(text: string): Map<string, string> {
  const map = new Map<string, string>();
  MD_LINK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MD_LINK_RE.exec(text))) {
    const title = m[1].trim();
    const url = normalizeUrl(m[2]);
    if (!url) continue;
    if (!map.has(url) || !map.get(url)) map.set(url, title);
  }
  return map;
}

/**
 * 同一行 URL 前若有 ≤30 字的非 URL 文本且以 `：`/`:`/`—`/`-` 结尾 → 取该段作 title（去掉结尾分隔符后 trim）。
 * 例：`参考链接：https://example.com/a` → title `参考链接`。
 */
function prefixTitleAt(text: string, urlIndex: number): string {
  const lineStart = text.lastIndexOf('\n', urlIndex - 1) + 1;
  const before = text.slice(lineStart, urlIndex).trim();
  if (!before) return '';
  if (before.length > PREFIX_TITLE_MAX_LEN) return '';
  if (/https?:\/\//i.test(before)) return '';
  if (!PREFIX_SEP_RE.test(before)) return '';
  const title = before.replace(/[：:—\-]+$/u, '').trim();
  return title.length > PREFIX_TITLE_MAX_LEN ? title.slice(0, PREFIX_TITLE_MAX_LEN) : title;
}

/**
 * 抽取来源链接（契约 §3.5）：
 * - 从 texts 里用正则抽 `https?://...`，去尾部多余标点；
 * - title：优先取同文本里的 markdown 链接 `[title](url)`；否则取「同一行 URL 前 ≤30 字且以 ：/:/—/- 结尾」的文本；否则 ''；
 * - 先按 texts 出现顺序收集，再补 urls（web_fetch 调用参数）里没在文本中出现过的链接（title ''）；
 * - 去重（按 url 首次出现，保序）；后续出现带 title 时可补全空 title；上限 20。
 */
export function extractSources(texts: string[], urls: string[]): WorkSource[] {
  const out: WorkSource[] = [];
  const index = new Map<string, number>();

  const add = (rawUrl: string, title: string): void => {
    const url = normalizeUrl(rawUrl);
    if (!url) return;
    const hit = index.get(url);
    if (hit !== undefined) {
      // 去重按首次出现；只补全空 title（不覆盖已有 title）
      if (!out[hit].title && title) out[hit].title = title;
      return;
    }
    if (out.length >= MAX_SOURCES) return;
    index.set(url, out.length);
    out.push({ url, title: title || '' });
  };

  for (const text of Array.isArray(texts) ? texts : []) {
    if (typeof text !== 'string' || !text) continue;
    const mdTitles = collectMarkdownTitles(text);
    URL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = URL_RE.exec(text))) {
      const url = normalizeUrl(m[0]);
      if (!url) continue;
      const title = mdTitles.get(url) ?? prefixTitleAt(text, m.index);
      add(url, title);
    }
  }
  for (const raw of Array.isArray(urls) ? urls : []) {
    if (typeof raw !== 'string') continue;
    add(raw, '');
  }
  return out.slice(0, MAX_SOURCES);
}

/* ───────────────────────── DB 小 helper ───────────────────────── */

function getThreadRow(threadId: string): ThreadRow | undefined {
  return db.select().from(workThreads).where(eq(workThreads.id, threadId)).get();
}

function getTaskRow(taskId: string): TaskRow | undefined {
  return db.select().from(workTasks).where(eq(workTasks.id, taskId)).get();
}

function listSteps(taskId: string): StepRow[] {
  return db
    .select()
    .from(workTaskSteps)
    .where(eq(workTaskSteps.taskId, taskId))
    .all()
    .sort((a, b) => a.idx - b.idx);
}

/**
 * 停止收敛（§2.2-4 / §3.4 abort 路径共用）：
 * thread → stopped（finishedAt、updatedAt，error=null，summary 保留）；
 * task → cancelled；running / pending 步骤 → skipped（finishedAt=now）；不留 running/pending。
 * 仅当 thread 仍 running 时生效（已被外部收敛的终态不覆盖）。
 */
function convergeStopped(threadId: string): void {
  const ts = now();
  const thread = getThreadRow(threadId);
  if (!thread || thread.status !== 'running') return;
  db.update(workThreads)
    .set({ status: 'stopped', finishedAt: thread.finishedAt ?? ts, updatedAt: ts, error: null })
    .where(eq(workThreads.id, threadId))
    .run();
  if (!thread.taskId) return;
  db.update(workTasks).set({ status: 'cancelled', updatedAt: ts }).where(eq(workTasks.id, thread.taskId)).run();
  for (const s of listSteps(thread.taskId)) {
    if (s.status === 'running' || s.status === 'pending') {
      db.update(workTaskSteps).set({ status: 'skipped', finishedAt: ts }).where(eq(workTaskSteps.id, s.id)).run();
    }
  }
}

/**
 * 循环开头发现「thread 仍 running 但 task 已被外部置终态」时的按状态收尾：
 * cancelled → 走停止收敛；done → settleSteps + thread done；failed → 当前 running 步 failed、thread error。
 */
function convergeByTerminalTask(thread: ThreadRow, task: TaskRow): void {
  if (task.status === 'cancelled') {
    convergeStopped(thread.id);
    return;
  }
  const ts = now();
  const steps = listSteps(task.id);
  if (task.status === 'done') {
    for (const s of steps) {
      if (s.status === 'running') {
        db.update(workTaskSteps)
          .set({ status: 'done', finishedAt: s.finishedAt ?? ts })
          .where(eq(workTaskSteps.id, s.id))
          .run();
      } else if (s.status === 'pending') {
        db.update(workTaskSteps).set({ status: 'skipped', finishedAt: ts }).where(eq(workTaskSteps.id, s.id)).run();
      }
    }
    if (thread.status === 'running') {
      db.update(workThreads)
        .set({ status: 'done', finishedAt: thread.finishedAt ?? ts, updatedAt: ts, error: null })
        .where(eq(workThreads.id, thread.id))
        .run();
    }
    return;
  }
  // failed：当前 running 步 → failed；pending 保持 pending（保留现场供 retry）
  for (const s of steps) {
    if (s.status === 'running') {
      db.update(workTaskSteps)
        .set({ status: 'failed', detail: (s.detail ?? '任务已失败').slice(0, 200), finishedAt: ts })
        .where(eq(workTaskSteps.id, s.id))
        .run();
    }
  }
  if (thread.status === 'running') {
    db.update(workThreads)
      .set({
        status: 'error',
        error: thread.error ?? '任务已失败',
        finishedAt: thread.finishedAt ?? ts,
        updatedAt: ts,
      })
      .where(eq(workThreads.id, thread.id))
      .run();
  }
}

/* ───────────────────────── 步骤 prompt / 工具集 ───────────────────────── */

interface RunState {
  /** 各步最终回复（原始 trim 后文本，用于来源 / artifact 兜底） */
  stepTexts: string[];
  /** 最后一步回复（用于摘要 / artifact 兜底内容） */
  lastStepText: string;
  /** web_fetch 调用参数里的 url（来源收集） */
  urls: string[];
  /** web_search / web_fetch 的结果文本（来源抽取正文） */
  webTexts: string[];
  /** 本轮 artifact_save 成功落库的 artifact id（用于回填 taskId / 选最终产出） */
  savedArtifactIds: string[];
}

function buildStepMessages(
  thread: ThreadRow,
  steps: StepRow[],
  pending: StepRow[],
  step: StepRow,
): ChatMessage[] {
  const system = thread.mode === 'research' ? RESEARCH_SYSTEM_PROMPT : THREAD_SYSTEM_PROMPT;
  const isLast = pending.length === 1 && pending[0].id === step.id;
  const doneSteps = steps.filter((s) => s.status === 'done');
  const doneLines = doneSteps.length
    ? doneSteps
        .map((s) => {
          const detail = (s.detail ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
          return `${s.idx + 1}. ${s.title} —— ${detail}`;
        })
        .join('\n')
    : '（无）';
  let user =
    `总目标：${thread.prompt}\n` +
    `标题：${thread.title}\n` +
    `当前步骤 ${step.idx + 1}/${steps.length}：${step.title}\n` +
    `已完成步骤：\n${doneLines}\n` +
    `只做当前这一步；完成后用 1–5 句话给出这一步的结果/要点（不要调用 task_step / task_finish）。`;
  if (isLast) {
    user +=
      `\n这是最后一步：必须调用 artifact_save 保存完整产出（kind='doc'，title 用线程标题；` +
      `research 报告需包含「结论」「要点」「来源」小节），并在回复里给出 ≤300 字要点总结。`;
  }
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/**
 * 当前步骤可暴露给模型的工具：白名单 ∩ registry 实际存在 ∩ 运行时权限 auto。
 * off / ask 的权限不暴露（mid-run 权限变化时由 resolveTool → runTool 兜底）。
 */
function buildWorkTools(): ToolDef[] {
  const defs: ToolDef[] = [];
  for (const name of WORK_TOOL_WHITELIST) {
    const t = getBuiltinTool(name);
    if (!t) continue; // artifact_read / artifact_list 等 registry 不存在的自动跳过
    if (getToolMode('builtin', t.name, undefined, !!t.requiresConfirm) !== 'auto') continue;
    defs.push(builtinToolDef(t));
  }
  return defs;
}

function isWhitelistedTool(name: string): boolean {
  return WORK_TOOL_WHITELIST.includes(name) && !!getBuiltinTool(name);
}

/* ───────────────────────── 收尾归档（§3.6） ───────────────────────── */

function pickArtifact(
  taskId: string,
  savedIds: string[],
  threadTitle: string,
  fallbackContent: string,
  conversationId: string | null,
  ts: number,
): ArtifactRow {
  // 1) 已关联本任务的未删产出物（artifact_save 调用时已注入 task_id；或历史已关联）：取最新
  const linked = db
    .select()
    .from(artifacts)
    .all()
    .filter((a) => a.taskId === taskId && a.deletedAt == null)
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt)[0];
  if (linked) return linked;

  // 2) 模型可能显式传了别的 / 空的 task_id：用本轮记录到的 artifact id 回填归属
  for (let i = savedIds.length - 1; i >= 0; i--) {
    const row = db.select().from(artifacts).where(eq(artifacts.id, savedIds[i])).get();
    if (!row || row.deletedAt != null) continue;
    if (row.taskId == null || row.taskId === taskId) {
      if (row.taskId !== taskId) {
        db.update(artifacts).set({ taskId, updatedAt: ts }).where(eq(artifacts.id, row.id)).run();
      }
      return { ...row, taskId };
    }
  }

  // 3) 模型没调用 artifact_save（或调用失败）：runner 兜底创建 doc 产出物 + v1 版本记录
  const id = newId();
  db.insert(artifacts)
    .values({
      id,
      title: threadTitle,
      kind: 'doc',
      lang: null,
      content: fallbackContent,
      version: 1,
      conversationId,
      taskId,
      projectId: null,
      source: 'ai',
      createdAt: ts,
      updatedAt: ts,
    })
    .run();
  db.insert(artifactVersions)
    .values({
      id: newId(),
      artifactId: id,
      version: 1,
      content: fallbackContent,
      note: '后台线程自动归档',
      createdAt: ts,
    })
    .run();
  return db.select().from(artifacts).where(eq(artifacts.id, id)).get()!;
}

/** 收尾：归档 artifact → 抽取来源 → 写摘要 → thread/task 置 done（§3.6） */
function finalizeThread(thread: ThreadRow, task: TaskRow, state: RunState): void {
  const ts = now();
  const steps = listSteps(task.id);
  const stepDetails = steps
    .map((s) => (s.detail ?? '').trim())
    .filter(Boolean)
    .join('\n\n');
  const fallbackContent = (state.lastStepText || stepDetails || '（未产出内容）').slice(0, ARTIFACT_CONTENT_LIMIT);

  const artifactRow = pickArtifact(
    task.id,
    state.savedArtifactIds,
    thread.title,
    fallbackContent,
    thread.conversationId ?? null,
    ts,
  );
  const artifactContent = artifactRow.content ?? '';

  // 来源：web 结果文本 + 最终产出物内容 + 各步回复 + 最后一步回复；urls = web_fetch 调用参数
  const sourceTexts = [...state.webTexts, artifactContent, ...state.stepTexts, state.lastStepText].filter(
    (t) => typeof t === 'string' && t.length > 0,
  );
  const sources = extractSources(sourceTexts, state.urls);
  const sourcesJson = JSON.stringify(sources);

  const summary =
    (state.lastStepText || artifactContent).replace(/\s+/g, ' ').trim().slice(0, 300) ||
    '（后台线程已完成，未返回文字要点）';

  db.update(workTasks)
    .set({ status: 'done', summary, sources: sourcesJson, updatedAt: ts })
    .where(eq(workTasks.id, task.id))
    .run();
  db.update(workThreads)
    .set({
      status: 'done',
      artifactId: artifactRow.id,
      summary,
      sources: sourcesJson,
      error: null,
      finishedAt: ts,
      updatedAt: ts,
    })
    .where(eq(workThreads.id, thread.id))
    .run();
}

/* ───────────────────────── 步骤驱动循环（§3.4） ───────────────────────── */

async function executeThread(threadId: string, controller: AbortController): Promise<void> {
  const state: RunState = { stepTexts: [], lastStepText: '', urls: [], webTexts: [], savedArtifactIds: [] };
  try {
    let adapter: ChatAdapter | null = null;
    let model = '';
    let temperature = 0.8;

    for (;;) {
      // 每步之间 / 循环开头检查 abort：走停止收敛
      if (controller.signal.aborted) {
        convergeStopped(threadId);
        return;
      }
      // 循环开头重读 thread / task（PUT plan 与 PATCH 可能已改动 DB）
      const thread = getThreadRow(threadId);
      if (!thread) return;
      if (thread.status !== 'running') return; // 外部已把 thread 收尾
      const task = thread.taskId ? getTaskRow(thread.taskId) : undefined;
      if (!task) return;
      if (task.status === 'cancelled' || task.status === 'failed' || task.status === 'done') {
        convergeByTerminalTask(thread, task);
        return;
      }

      // 每步重新读取 steps：PUT plan 新增的 pending 会被执行、被删的 pending 不再执行
      const steps = listSteps(task.id);
      const pending = steps.filter((s) => s.status === 'pending');
      if (pending.length === 0) {
        finalizeThread(thread, task, state);
        return;
      }
      const step = pending[0];

      if (!adapter) {
        const cfg = getModelConfig();
        model = cfg.model;
        temperature = cfg.temperature ?? 0.8;
        adapter = openaiCompatibleAdapter(getAdapterConfig());
      }

      const ts = now();
      db.update(workTaskSteps)
        .set({ status: 'running', startedAt: step.startedAt ?? ts, finishedAt: null })
        .where(eq(workTaskSteps.id, step.id))
        .run();
      db.update(workTasks).set({ updatedAt: ts }).where(eq(workTasks.id, task.id)).run();
      db.update(workThreads).set({ updatedAt: ts }).where(eq(workThreads.id, threadId)).run();

      let stepText = '';
      let errorMsg = '';

      // §3.3 resolveTool：只接受白名单工具；权限 off / needs_confirm 由 runTool 判定并给出可读提示
      const resolveTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
        if (!isWhitelistedTool(name)) return `工具「${name}」不可用。`;
        const rawArgs = args && typeof args === 'object' ? args : {};
        let toolArgs: Record<string, unknown> = rawArgs;
        if (name === 'artifact_save') {
          // 后台线程没有用户交互：模型通常不会主动带 task_id；补上本任务的 id，产出物才能归档到任务卡
          const tid = typeof rawArgs.task_id === 'string' ? rawArgs.task_id.trim() : '';
          if (!tid) toolArgs = { ...rawArgs, task_id: task.id };
        }
        let r;
        try {
          r = await runTool({
            kind: 'builtin',
            name,
            arguments: toolArgs,
            conversationId: thread.conversationId ?? null,
            agentTaskId: task.id,
            projectId: null,
            confirm: false,
          });
        } catch (err) {
          return `工具执行失败：${(err as Error)?.message || '未知错误'}`;
        }
        if (r.status === 'ok') {
          if (name === 'web_search' || name === 'web_fetch') state.webTexts.push(r.result);
          if (name === 'artifact_save') {
            const idMatch = /id=([A-Za-z0-9_-]+)/.exec(r.result);
            if (idMatch) state.savedArtifactIds.push(idMatch[1]);
          }
          return r.result;
        }
        if (r.status === 'disabled') return `工具「${name}」已被关闭，请改用其它方式完成。`;
        if (r.status === 'needs_confirm') {
          return `未执行：后台线程无法等待确认（工具「${name}」需要确认或已关闭），请改用其它方式。`;
        }
        return `工具执行失败：${r.message}`;
      };

      try {
        await runAgentLoop({
          adapter,
          model,
          messages: buildStepMessages(thread, steps, pending, step),
          tools: buildWorkTools(),
          resolveTool,
          temperature,
          signal: controller.signal,
          maxIterations: STEP_MAX_ITERATIONS,
          handlers: {
            onDelta: (text) => {
              stepText += text;
            },
            onError: (message) => {
              errorMsg = message;
            },
            onToolCall: (tc, args) => {
              if (tc.function.name === 'web_fetch') {
                const u = args?.url;
                if (typeof u === 'string' && u.trim()) state.urls.push(u.trim());
              }
            },
          },
        });
      } catch (err) {
        if (!errorMsg) errorMsg = (err as Error)?.message || '后台线程执行异常';
      }

      const doneTs = now();

      // 步骤收敛：abort 优先（用户已停止 → skipped，不记失败）
      if (controller.signal.aborted) {
        convergeStopped(threadId);
        return;
      }
      if (errorMsg) {
        // 失败：当前步 failed + detail；pending 保持 pending（保留现场供 retry）；task failed、thread error
        const errText = errorMsg.slice(0, 200);
        db.update(workTaskSteps)
          .set({ status: 'failed', detail: errText, finishedAt: doneTs })
          .where(eq(workTaskSteps.id, step.id))
          .run();
        db.update(workTasks).set({ status: 'failed', updatedAt: doneTs }).where(eq(workTasks.id, task.id)).run();
        db.update(workThreads)
          .set({ status: 'error', error: errText, finishedAt: doneTs, updatedAt: doneTs })
          .where(eq(workThreads.id, threadId))
          .run();
        return;
      }

      // 成功：当前步 done + detail（折叠空白 ≤200）；继续下一步
      const reply = stepText.trim();
      state.stepTexts.push(reply);
      state.lastStepText = reply;
      db.update(workTaskSteps)
        .set({ status: 'done', detail: stepText.replace(/\s+/g, ' ').trim().slice(0, 200), finishedAt: doneTs })
        .where(eq(workTaskSteps.id, step.id))
        .run();
      db.update(workTasks).set({ updatedAt: doneTs }).where(eq(workTasks.id, task.id)).run();
      db.update(workThreads).set({ updatedAt: doneTs }).where(eq(workThreads.id, threadId)).run();
    }
  } catch (err) {
    // 顶层兜底：任何未预期异常都收敛为 thread error 落库，不让异常冒泡成 unhandledRejection
    try {
      const msg = ((err as Error)?.message || '后台线程异常').slice(0, 200);
      const ts = now();
      const thread = getThreadRow(threadId);
      if (thread && thread.status === 'running') {
        const task = thread.taskId ? getTaskRow(thread.taskId) : undefined;
        if (task) {
          db.update(workTaskSteps)
            .set({ status: 'failed', detail: msg, finishedAt: ts })
            .where(and(eq(workTaskSteps.taskId, task.id), eq(workTaskSteps.status, 'running')))
            .run();
          db.update(workTasks).set({ status: 'failed', updatedAt: ts }).where(eq(workTasks.id, task.id)).run();
        }
        db.update(workThreads)
          .set({ status: 'error', error: msg, finishedAt: ts, updatedAt: ts })
          .where(eq(workThreads.id, threadId))
          .run();
      }
    } catch {
      /* 收敛失败也不向外抛 */
    }
  }
}

/* ───────────────────────── 对外 API（§3.2） ───────────────────────── */

/**
 * 启动后台线程：幂等（同一 thread 已在跑则忽略）；登记后立即返回，不等待步骤循环。
 * 后台 promise 内部已 catch（含顶层 finally 清理 Map），不会产生 unhandledRejection。
 */
export async function startWorkThread(threadId: string): Promise<void> {
  if (activeRuns.has(threadId)) return;
  const thread = getThreadRow(threadId);
  if (!thread || thread.deletedAt != null) return;
  if (thread.status !== 'running') return;

  const controller = new AbortController();
  const run: ActiveRun = { controller, promise: Promise.resolve() };
  activeRuns.set(threadId, run);
  if (thread.taskId) taskToThread.set(thread.taskId, threadId);

  const promise = executeThread(threadId, controller)
    .catch(async (err) => {
      // executeThread 自身已有顶层兜底；这里再保一层，确保 promise 永不 reject
      try {
        const msg = ((err as Error)?.message || '后台线程异常').slice(0, 200);
        const ts = now();
        const t = getThreadRow(threadId);
        if (t && t.status === 'running') {
          db.update(workThreads)
            .set({ status: 'error', error: msg, finishedAt: ts, updatedAt: ts })
            .where(eq(workThreads.id, threadId))
            .run();
        }
      } catch {
        /* ignore */
      }
    })
    .finally(() => {
      activeRuns.delete(threadId);
      if (thread.taskId) taskToThread.delete(thread.taskId);
    });
  run.promise = promise;
  // 不 await：后台执行；promise 已有完整 catch/finally，不会被判定为未处理拒绝
  void promise;
}

/**
 * 停止线程：abort + 等待收敛（落库完成才 resolve）。
 * 若内存里没有在跑的 run（如仅 DB 标记 running 的异常残留），直接按 stop 语义收敛落库。
 */
export async function stopWorkThread(threadId: string): Promise<void> {
  const run = activeRuns.get(threadId);
  if (run) {
    if (!run.controller.signal.aborted) run.controller.abort();
    try {
      await run.promise;
    } catch {
      /* promise 内部已兜底，这里不会走到 */
    }
    // 兜底：run 已结束但 DB 仍 running（例如步骤循环提前 return 的极端情况）→ 同步收敛
    convergeStopped(threadId);
    return;
  }
  // 没有在跑的 run：若 DB 里 thread 仍 running（无 runner 残留），直接收敛，避免 stop 接口 200 后仍留 running
  convergeStopped(threadId);
}

/** 按 taskId 停止在跑的后台线程（供 PATCH / DELETE / retry 用）；不存在 / 不在跑则 no-op */
export async function stopTaskRun(taskId: string): Promise<void> {
  const mapped = taskToThread.get(taskId);
  if (mapped) {
    await stopWorkThread(mapped);
    return;
  }
  // 兜底：内存映射丢失（如启动后残留的 running thread）时按 taskId 找 DB 里 running 的线程
  const stale = db
    .select()
    .from(workThreads)
    .all()
    .find((t) => t.taskId === taskId && t.deletedAt == null && t.status === 'running');
  if (stale) await stopWorkThread(stale.id);
}

/** 任务是否有在跑的后台 run（在跑 / 正在 abort 收敛均算在跑，便于 PATCH/DELETE 等待收敛完成） */
export function isTaskRunning(taskId: string): boolean {
  const threadId = taskToThread.get(taskId);
  if (!threadId) return false;
  return activeRuns.has(threadId);
}

/** 线程是否有在跑的后台 run（测试 / 诊断用） */
export function isThreadRunning(threadId: string): boolean {
  return activeRuns.has(threadId);
}

/** 等待某线程的在跑 run 结束（测试 / 收尾用；超时返回，不抛） */
export async function waitForWorkThread(threadId: string, timeoutMs = 20_000): Promise<void> {
  const run = activeRuns.get(threadId);
  if (!run) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([run.promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 启动恢复（§3.7）：服务重启后，所有仍 running 的 thread 收敛为 error；
 * 对应 task（若 running）→ failed；running 步骤 → failed（detail 写中断原因）；pending 步骤 → skipped。
 * 幂等、不抛错。
 */
export function recoverStaleWorkRuns(): void {
  try {
    const ts = now();
    const runningThreads = db.select().from(workThreads).all().filter((t) => t.status === 'running');
    for (const thread of runningThreads) {
      db.update(workThreads)
        .set({ status: 'error', error: '服务重启，线程已中断', finishedAt: ts, updatedAt: ts })
        .where(eq(workThreads.id, thread.id))
        .run();
      if (!thread.taskId) continue;
      const task = getTaskRow(thread.taskId);
      if (task && task.status === 'running') {
        db.update(workTasks).set({ status: 'failed', updatedAt: ts }).where(eq(workTasks.id, task.id)).run();
      }
      for (const s of listSteps(thread.taskId)) {
        if (s.status === 'running') {
          db.update(workTaskSteps)
            .set({ status: 'failed', detail: '服务重启，任务已中断', finishedAt: ts })
            .where(eq(workTaskSteps.id, s.id))
            .run();
        } else if (s.status === 'pending') {
          db.update(workTaskSteps).set({ status: 'skipped', finishedAt: ts }).where(eq(workTaskSteps.id, s.id)).run();
        }
      }
    }
  } catch {
    /* 启动恢复失败不阻塞服务启动 */
  }
}

/**
 * 主聊 system 注入块（§3.8）：最近 3 条 done 且未删的线程要点（finishedAt desc）；
 * 无内容返回 ''（零噪音）；不包含 running / error / stopped。
 */
export function buildWorkThreadContext(): string {
  const rows = db
    .select()
    .from(workThreads)
    .all()
    .filter((t) => t.status === 'done' && t.deletedAt == null)
    .sort(
      (a, b) =>
        (b.finishedAt ?? 0) - (a.finishedAt ?? 0) ||
        b.createdAt - a.createdAt ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    )
    .slice(0, 3);
  if (rows.length === 0) return '';
  const lines = rows.map((t) => `- 《${t.title}》：${(t.summary ?? '').slice(0, 160)}`);
  return (
    `【近期工作线程要点】\n` +
    `以下是小蓝莓在后台线程里已经完成的要点（细节与产出在工作台「任务与产出」里）：\n` +
    lines.join('\n')
  );
}
