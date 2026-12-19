import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { workThreads, workTasks, workTaskSteps, artifacts } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { toTaskDTO, toArtifactMeta, parseSources, getLiveTask, getLiveArtifact } from '../services/workDto.js';
import {
  THREAD_STEPS,
  generateResearchPlan,
  startWorkThread,
  stopWorkThread,
} from '../services/workRunner.js';

/**
 * M10（2026-12-19）：后台工作线程 / 深度研究路由（E7 并行工作线程 + E10 研究 / 多步任务）。
 * 契约：.workbuddy/m-audit/m10-e7-e10-contract.md §2.2。
 *
 * 端点数：GET/POST /work/threads、GET/DELETE /work/threads/:id、POST /work/threads/:id/stop、
 * POST /work/threads/:id/read、PUT /work/tasks/:id/plan（共 7 条；retry / PATCH / DELETE /work/tasks/:id
 * 的扩展在既有 routes/work.ts 中）。错误统一 `{ error: '...' }`。
 *
 * 依赖方向：workThreads.ts → services/workRunner.ts（runner 不 import 本文件 / work.ts / stations 以外路由），
 * DTO 与查询 helper 在 services/workDto.ts，避免 route→route 循环依赖。
 */

const DEFAULT_THREAD_LIMIT = 30;
const MAX_THREAD_LIMIT = 100;
const MAX_PROMPT_LEN = 2000;
const MAX_TITLE_LEN = 40;
const DEFAULT_TITLE_LEN = 20;
const MAX_RUNNING_THREADS = 3;
const MAX_PLAN_STEPS = 20;

function clampLimit(v: unknown): number {
  if (v === undefined || v === null || v === '') return DEFAULT_THREAD_LIMIT;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return DEFAULT_THREAD_LIMIT;
  return Math.min(MAX_THREAD_LIMIT, Math.max(1, n));
}

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

type ThreadRow = typeof workThreads.$inferSelect;

/** ThreadDTO（§2.1）：unread = seenAt == null && status !== 'running'；sources 容错解析 */
function toThreadDTO(t: ThreadRow) {
  return {
    id: t.id,
    title: t.title,
    prompt: t.prompt,
    mode: t.mode,
    status: t.status,
    taskId: t.taskId,
    artifactId: t.artifactId,
    summary: t.summary ?? '',
    sources: parseSources(t.sources),
    conversationId: t.conversationId,
    error: t.error,
    unread: t.seenAt == null && t.status !== 'running',
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    finishedAt: t.finishedAt,
  };
}

function getThreadRow(id: string): ThreadRow | undefined {
  const t = db.select().from(workThreads).where(eq(workThreads.id, id)).get();
  return t && t.deletedAt == null ? t : undefined;
}

/** 线程对应任务卡（软删的 task 不返回） */
function threadTaskDTO(taskId: string | null) {
  if (!taskId) return null;
  const t = getLiveTask(taskId);
  return t ? toTaskDTO(t) : null;
}

/** 线程产出物：优先 thread.artifactId，否则按 taskId 取最新未删 artifact（§2.2-3） */
function threadArtifactMeta(thread: ThreadRow) {
  if (thread.artifactId) {
    const a = getLiveArtifact(thread.artifactId);
    if (a) return toArtifactMeta(a);
  }
  if (!thread.taskId) return null;
  const latest = db
    .select()
    .from(artifacts)
    .all()
    .filter((a) => a.taskId === thread.taskId && a.deletedAt == null)
    .sort((x, y) => y.updatedAt - x.updatedAt || y.createdAt - x.createdAt)[0];
  return latest ? toArtifactMeta(latest) : null;
}

export async function workThreadRoutes(app: FastifyInstance): Promise<void> {
  /* ------------------------------ 线程列表 ------------------------------ */

  app.get('/work/threads', async (req) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const limit = clampLimit(q.limit);
    const threads = db
      .select()
      .from(workThreads)
      .all()
      .filter((t) => t.deletedAt == null)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
      .slice(0, limit)
      .map(toThreadDTO);
    return { threads };
  });

  /* ------------------------------ 创建线程 ------------------------------ */

  app.post('/work/threads', async (req, reply) => {
    const body = (req.body ?? {}) as {
      prompt?: unknown;
      title?: unknown;
      mode?: unknown;
      conversationId?: unknown;
    };

    // 校验顺序固定（§2.2-2）
    if (typeof body.prompt !== 'string' || !body.prompt.trim()) {
      reply.code(400).send({ error: 'prompt 必填' });
      return;
    }
    const prompt = body.prompt.trim();
    if (prompt.length > MAX_PROMPT_LEN) {
      reply.code(400).send({ error: 'prompt 太长了（最多 2000 字）' });
      return;
    }
    if (body.mode !== undefined && body.mode !== null && body.mode !== 'thread' && body.mode !== 'research') {
      reply.code(400).send({ error: 'mode 只能是 thread 或 research' });
      return;
    }
    const mode: 'thread' | 'research' = body.mode === 'research' ? 'research' : 'thread';

    const runningCount = db
      .select()
      .from(workThreads)
      .all()
      .filter((t) => t.status === 'running' && t.deletedAt == null).length;
    if (runningCount >= MAX_RUNNING_THREADS) {
      reply.code(409).send({ error: '同时运行的线程太多了，等一个结束再开' });
      return;
    }

    // 标题：trim 后空/缺省 → prompt 折叠空白前 20 字；超过 40 字截断；必须非空
    const rawTitle = typeof body.title === 'string' ? body.title.trim() : '';
    const title = (rawTitle || prompt.replace(/\s+/g, ' ').trim().slice(0, DEFAULT_TITLE_LEN)).slice(0, MAX_TITLE_LEN);

    const conversationId = strOrNull(body.conversationId);

    // 计划：thread 固定 3 步；research 调 LLM 生成（失败/超时/非法一律兜底 4 步，不抛错、不 500）
    const stepTitles = mode === 'research' ? await generateResearchPlan(prompt) : [...THREAD_STEPS];

    const ts = now();
    const threadId = newId();
    const taskId = newId();
    const taskType = mode === 'research' ? 'research' : 'thread';

    db.transaction((tx) => {
      tx.insert(workTasks)
        .values({
          id: taskId,
          conversationId,
          projectId: null,
          title,
          goal: prompt,
          status: 'running',
          summary: null,
          taskType,
          sources: '[]',
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
      tx.insert(workThreads)
        .values({
          id: threadId,
          title,
          prompt,
          mode,
          status: 'running',
          taskId,
          artifactId: null,
          summary: '',
          sources: '[]',
          conversationId,
          seenAt: null,
          error: null,
          createdAt: ts,
          updatedAt: ts,
          finishedAt: null,
          deletedAt: null,
        })
        .run();
      stepTitles.forEach((stepTitle, idx) => {
        tx.insert(workTaskSteps)
          .values({
            id: newId(),
            taskId,
            idx,
            title: stepTitle,
            status: 'pending',
            detail: null,
            startedAt: null,
            finishedAt: null,
          })
          .run();
      });
    });

    // 先固化响应快照（thread running + steps 全 pending，与契约 §2.2-2 一致），再启动后台 runner。
    // 顺序很重要：executeThread 的同步段会立刻把第一步置 running；先建快照可避免响应里出现半启动状态。
    const threadRow = db.select().from(workThreads).where(eq(workThreads.id, threadId)).get()!;
    const taskRow = getLiveTask(taskId)!;
    const payload = { thread: toThreadDTO(threadRow), task: toTaskDTO(taskRow) };
    // 启动后台 runner（不 await 完成）；runner 幂等、内部收敛异常，不阻塞 / 不 500
    void startWorkThread(threadId);
    reply.code(201).send(payload);
  });

  /* ------------------------------ 线程详情 ------------------------------ */

  app.get('/work/threads/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = getThreadRow(id);
    if (!thread) {
      reply.code(404).send({ error: '线程不存在' });
      return;
    }
    return {
      thread: toThreadDTO(thread),
      task: threadTaskDTO(thread.taskId),
      artifact: threadArtifactMeta(thread),
    };
  });

  /* ------------------------------ 停止线程 ------------------------------ */

  app.post('/work/threads/:id/stop', async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = getThreadRow(id);
    if (!thread) {
      reply.code(404).send({ error: '线程不存在' });
      return;
    }
    if (thread.status !== 'running') {
      reply.code(409).send({ error: '线程已经结束了' });
      return;
    }
    // abort + 等收敛落库完成才返回（running/pending 步骤 → skipped，task → cancelled，thread → stopped）
    await stopWorkThread(id);
    const after = getThreadRow(id) ?? thread;
    return { thread: toThreadDTO(after) };
  });

  /* ------------------------------ 标记已读 ------------------------------ */

  app.post('/work/threads/:id/read', async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = getThreadRow(id);
    if (!thread) {
      reply.code(404).send({ error: '线程不存在' });
      return;
    }
    // 幂等：已有 seenAt 则不变；不触碰 updatedAt（已读不是内容更新）
    if (thread.seenAt == null) {
      const ts = now();
      db.update(workThreads).set({ seenAt: ts }).where(eq(workThreads.id, id)).run();
    }
    const after = getThreadRow(id) ?? thread;
    return { thread: toThreadDTO(after) };
  });

  /* ------------------------------ 删除线程（软删） ------------------------------ */

  app.delete('/work/threads/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = getThreadRow(id);
    if (!thread) {
      reply.code(404).send({ error: '线程不存在' });
      return;
    }
    // 若仍在跑：先按 stop 语义收敛（thread stopped / task cancelled / 步骤 skipped），再软删 thread
    if (thread.status === 'running') {
      await stopWorkThread(id);
    }
    const ts = now();
    const patch: Partial<typeof workThreads.$inferInsert> = { deletedAt: ts, updatedAt: ts };
    const latest = db.select().from(workThreads).where(eq(workThreads.id, id)).get();
    if (latest && latest.status === 'running') {
      // 极端兜底：stopWorkThread 没收敛掉（不应发生）——保证软删后不残留 running
      patch.status = 'stopped';
      patch.finishedAt = latest.finishedAt ?? ts;
      patch.error = null;
    }
    db.update(workThreads).set(patch).where(eq(workThreads.id, id)).run();
    // 不删 task / artifact（契约 §2.2-6）
    return { ok: true };
  });

  /* ------------------------------ 修改计划（PUT /work/tasks/:id/plan） ------------------------------ */

  app.put('/work/tasks/:id/plan', async (req, reply) => {
    const { id } = req.params as { id: string };
    const task = getLiveTask(id);
    if (!task) {
      reply.code(404).send({ error: '任务不存在' });
      return;
    }
    if (task.taskType !== 'thread' && task.taskType !== 'research') {
      reply.code(409).send({ error: '只有线程 / 研究任务才能改计划' });
      return;
    }
    if (task.status !== 'running') {
      reply.code(409).send({ error: '只有进行中的任务才能改计划' });
      return;
    }
    const body = (req.body ?? {}) as { steps?: unknown };
    if (!Array.isArray(body.steps)) {
      reply.code(400).send({ error: 'steps 必须是非空的字符串数组' });
      return;
    }
    // 非字符串项视为非法；trim 过滤空行后为空也 400
    if (body.steps.some((s) => typeof s !== 'string')) {
      reply.code(400).send({ error: 'steps 必须是非空的字符串数组' });
      return;
    }
    const cleaned = (body.steps as string[]).map((s) => s.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      reply.code(400).send({ error: 'steps 必须是非空的字符串数组' });
      return;
    }
    if (cleaned.length > MAX_PLAN_STEPS) {
      reply.code(400).send({ error: 'steps 不能超过 20 步' });
      return;
    }

    const ts = now();
    const existing = db.select().from(workTaskSteps).where(eq(workTaskSteps.taskId, id)).all();
    // 保留 done / running / failed / skipped；删除全部 pending；新 steps 追加为 pending，idx 从保留数起连续编号
    const keptCount = existing.filter((s) => s.status !== 'pending').length;
    db.transaction((tx) => {
      for (const s of existing) {
        if (s.status === 'pending') {
          tx.delete(workTaskSteps).where(eq(workTaskSteps.id, s.id)).run();
        }
      }
      cleaned.forEach((stepTitle, i) => {
        tx.insert(workTaskSteps)
          .values({
            id: newId(),
            taskId: id,
            idx: keptCount + i,
            title: stepTitle,
            status: 'pending',
            detail: null,
            startedAt: null,
            finishedAt: null,
          })
          .run();
      });
      tx.update(workTasks).set({ updatedAt: ts }).where(eq(workTasks.id, id)).run();
    });
    // runner 每步结束会重新读取 pending：新步骤会被执行、被删的 pending 不再执行
    return { task: toTaskDTO(getLiveTask(id)!) };
  });
}
