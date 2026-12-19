import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  workTasks,
  workTaskSteps,
  workThreads,
  artifacts,
  artifactVersions,
  notes,
  todos,
  pluginWishlist,
  ragCollections,
  ragDocumentCollections,
  conversations,
} from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { toTaskDTO, toArtifactMeta, settleSteps, getLiveTask, getLiveArtifact } from '../services/workDto.js';
import { startWorkThread, stopTaskRun, isTaskRunning } from '../services/workRunner.js';

/**
 * M6（2026-12-19）：工作台路由（任务卡 / 产出物 / 项目）。
 * 契约：.workbuddy/m-audit/m6-work-contract.md 第二、三节。
 * 约定：JSON 字段 camelCase（DB 列 snake_case）；错误统一 `{ error: string }` + 400/404，不抛 500。
 */

const ARTIFACT_KINDS = ['doc', 'table', 'code', 'html', 'svg'] as const;
type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

/** PATCH 任务允许的 status（failed 不允许通过 PATCH 设置，由 retry 恢复） */
const TASK_PATCH_STATUSES = ['running', 'paused', 'done', 'cancelled'] as const;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_TASK_STEPS = 20;

function clampLimit(v: unknown): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, n);
}

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function isArtifactKind(v: unknown): v is ArtifactKind {
  return typeof v === 'string' && (ARTIFACT_KINDS as readonly string[]).includes(v);
}

/* ------------------------------ DTO ------------------------------ */

// M10（2026-12-19）：toStepDTO / toTaskDTO / toArtifactMeta / settleSteps / getLiveTask / getLiveArtifact
// 已抽到 services/workDto.ts，供 work.ts 与 workThreads.ts 共用（避免 route→route 依赖）。

function toArtifactDetail(a: typeof artifacts.$inferSelect) {
  const versions = db
    .select()
    .from(artifactVersions)
    .where(eq(artifactVersions.artifactId, a.id))
    .all()
    .sort((x, y) => y.version - x.version)
    .map((v) => ({
      version: v.version,
      note: v.note,
      createdAt: v.createdAt,
      contentLength: v.content.length,
    }));
  return { ...toArtifactMeta(a), content: a.content, versions };
}

function toProjectDTO(c: typeof ragCollections.$inferSelect) {
  const allConvs = db.select().from(conversations).all();
  const allArts = db.select().from(artifacts).all();
  const links = db.select().from(ragDocumentCollections).all();
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    instructions: c.instructions ?? '',
    color: c.color,
    embeddingModel: c.embeddingModel,
    documentCount: links.filter((l) => l.collectionId === c.id).length,
    conversationCount: allConvs.filter((x) => x.deletedAt == null && x.projectId === c.id).length,
    artifactCount: allArts.filter((x) => x.deletedAt == null && x.projectId === c.id).length,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

export async function workRoutes(app: FastifyInstance): Promise<void> {
  /* ------------------------------ 任务卡 ------------------------------ */

  app.get('/work/tasks', async (req) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const conversationId = strOrNull(q.conversationId);
    const projectId = strOrNull(q.projectId);
    const status = strOrNull(q.status);
    const limit = clampLimit(q.limit);
    const items = db
      .select()
      .from(workTasks)
      .all()
      .filter((t) => t.deletedAt == null)
      .filter((t) => (conversationId ? t.conversationId === conversationId : true))
      .filter((t) => (projectId ? t.projectId === projectId : true))
      .filter((t) => (status ? t.status === status : true))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map(toTaskDTO);
    return { items };
  });

  app.post('/work/tasks', async (req, reply) => {
    const body = (req.body ?? {}) as {
      title?: unknown;
      goal?: unknown;
      steps?: unknown;
      conversationId?: unknown;
      projectId?: unknown;
    };
    const title = strOrNull(body.title);
    if (!title) {
      reply.code(400).send({ error: 'title 必填' });
      return;
    }
    let rawSteps: unknown[] = [];
    if (body.steps !== undefined) {
      if (!Array.isArray(body.steps)) {
        reply.code(400).send({ error: 'steps 必须是字符串数组' });
        return;
      }
      rawSteps = body.steps;
    }
    // 容忍 0–20 步：空数组建 0 步；超过 20 步只取前 20 步（与 task_create 工具一致）
    const steps = rawSteps
      .map((s) => (typeof s === 'string' ? s.trim() : ''))
      .filter(Boolean)
      .slice(0, MAX_TASK_STEPS);
    const goal = typeof body.goal === 'string' && body.goal.trim() ? body.goal.trim() : null;
    const conversationId = strOrNull(body.conversationId);
    const projectId = strOrNull(body.projectId);
    const ts = now();
    const id = newId();
    db.transaction((tx) => {
      tx.insert(workTasks)
        .values({
          id,
          conversationId,
          projectId,
          title,
          goal,
          status: 'running', // 创建即 running（契约）
          summary: null,
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
      steps.forEach((stepTitle, idx) => {
        tx.insert(workTaskSteps)
          .values({
            id: newId(),
            taskId: id,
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
    const created = getLiveTask(id)!;
    reply.code(201).send(toTaskDTO(created));
  });

  app.patch('/work/tasks/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as {
      title?: unknown;
      goal?: unknown;
      summary?: unknown;
      status?: unknown;
    };
    const task = getLiveTask(id);
    if (!task) {
      reply.code(404).send({ error: '任务不存在' });
      return;
    }
    const ts = now();
    const set: Partial<typeof workTasks.$inferInsert> = {};
    // 先完成全部字段校验，再决定是否触碰在跑的后台 runner（校验失败不应误杀线程）
    if (body.title !== undefined) {
      const title = strOrNull(body.title);
      if (!title) {
        reply.code(400).send({ error: 'title 不能为空' });
        return;
      }
      set.title = title;
    }
    if (body.goal !== undefined) {
      set.goal = typeof body.goal === 'string' && body.goal.trim() ? body.goal.trim() : null;
    }
    if (body.summary !== undefined) {
      set.summary = typeof body.summary === 'string' ? body.summary : null;
    }
    const isBackendTask = task.taskType === 'thread' || task.taskType === 'research';
    let requestedStatus: string | undefined;
    if (body.status !== undefined) {
      const status = String(body.status);
      // M10（2026-12-19）：后台任务额外允许 PATCH failed（契约 §2.2-9：running → abort 后 failed→thread error）；
      // 普通任务保持 M6 口径（failed → 400，既有 m6 回归依赖）。
      const allowed: readonly string[] = isBackendTask ? [...TASK_PATCH_STATUSES, 'failed'] : TASK_PATCH_STATUSES;
      if (!allowed.includes(status)) {
        reply.code(400).send({ error: `status 不合法（允许 ${allowed.join(' / ')}）` });
        return;
      }
      requestedStatus = status;
      set.status = status;
    }
    set.updatedAt = ts;

    // done / cancelled 与 task_finish 同语义：running 步 → done，pending 步 → skipped
    const finish = requestedStatus === 'done' || requestedStatus === 'cancelled';
    // M10（2026-12-19）：后台任务在跑且被收尾（cancelled / done / failed）→ 先 abort runner 并等它收敛落库，
    // 再按请求状态覆盖，避免 runner 的 abort 收敛把用户刚写的终态改回 stopped/cancelled。
    const wasRunning = isBackendTask && (finish || requestedStatus === 'failed') && isTaskRunning(id);
    if (wasRunning) await stopTaskRun(id);

    db.update(workTasks).set(set).where(eq(workTasks.id, id)).run();
    if (finish) settleSteps(id, ts);

    if (isBackendTask) {
      const thread = db
        .select()
        .from(workThreads)
        .all()
        .find((t) => t.taskId === id && t.deletedAt == null);
      if (thread) {
        if (requestedStatus === 'cancelled') {
          // 在跑：stopTaskRun 已置 stopped；不在跑但 thread 仍 running：这里补置 stopped（无 running 残留）
          if (thread.status === 'running' || wasRunning) {
            db.update(workThreads)
              .set({
                status: 'stopped',
                finishedAt: thread.finishedAt ?? ts,
                updatedAt: ts,
                error: null,
              })
              .where(eq(workThreads.id, thread.id))
              .run();
          }
        } else if (requestedStatus === 'done') {
          if (thread.status === 'running' || wasRunning) {
            db.update(workThreads)
              .set({ status: 'done', finishedAt: ts, updatedAt: ts, error: null })
              .where(eq(workThreads.id, thread.id))
              .run();
          }
        } else if (requestedStatus === 'failed') {
          // M10：后台任务被标记失败 → thread error（保留已有 error，否则写「任务被标记为失败」）。
          // 在跑的已由 stopTaskRun 收敛；不在跑但 DB 仍 running 时补收敛，running 步骤 → failed，pending 保留供 retry。
          if (thread.status === 'running' || wasRunning) {
            if (!wasRunning) {
              const stepRows = db.select().from(workTaskSteps).where(eq(workTaskSteps.taskId, id)).all();
              for (const s of stepRows) {
                if (s.status === 'running') {
                  db.update(workTaskSteps)
                    .set({ status: 'failed', detail: '任务被标记为失败', finishedAt: ts })
                    .where(eq(workTaskSteps.id, s.id))
                    .run();
                }
              }
            }
            db.update(workThreads)
              .set({
                status: 'error',
                error: thread.error ?? '任务被标记为失败',
                finishedAt: thread.finishedAt ?? ts,
                updatedAt: ts,
              })
              .where(eq(workThreads.id, thread.id))
              .run();
          }
        }
      }
    }
    return toTaskDTO(getLiveTask(id)!);
  });

  app.post('/work/tasks/:id/retry', async (req, reply) => {
    const { id } = req.params as { id: string };
    const task = getLiveTask(id);
    if (!task) {
      reply.code(404).send({ error: '任务不存在' });
      return;
    }
    const ts = now();
    // M10（2026-12-19）：线程 / 研究任务的 retry 要同时把 thread 拉回 running 并重新启动 runner
    // （普通 taskType='task' 保持 M6 既有行为：failed → pending）。
    if (task.taskType === 'thread' || task.taskType === 'research') {
      const thread = db
        .select()
        .from(workThreads)
        .all()
        .find((t) => t.taskId === id && t.deletedAt == null);
      if (!thread) {
        reply.code(409).send({ error: '找不到对应的工作线程' });
        return;
      }
      if (task.status === 'running') {
        reply.code(409).send({ error: '任务还在进行中' });
        return;
      }
      const steps = db.select().from(workTaskSteps).where(eq(workTaskSteps.taskId, id)).all();
      db.transaction((tx) => {
        for (const s of steps) {
          if (s.status === 'done') continue;
          // 非 done 步（pending / skipped / failed / running）→ pending：起止时间清空，detail 保留
          tx.update(workTaskSteps)
            .set({ status: 'pending', startedAt: null, finishedAt: null })
            .where(eq(workTaskSteps.id, s.id))
            .run();
        }
        tx.update(workTasks).set({ status: 'running', updatedAt: ts }).where(eq(workTasks.id, id)).run();
        tx.update(workThreads)
          .set({ status: 'running', error: null, finishedAt: null, updatedAt: ts })
          .where(eq(workThreads.id, thread.id))
          .run();
      });
      // 先固化「全部重置为 pending」的快照（契约 §2.2-10），再启动 runner；
      // 否则 executeThread 的同步段会立刻把第一步置 running，响应状态不稳定。
      const resetDto = toTaskDTO(getLiveTask(id)!);
      // 路由不 await 完成；runner 幂等（已在跑则忽略）
      void startWorkThread(thread.id);
      return resetDto;
    }
    const steps = db.select().from(workTaskSteps).where(eq(workTaskSteps.taskId, id)).all();
    db.transaction((tx) => {
      for (const s of steps) {
        if (s.status === 'failed') {
          // failed → pending：详情保留，起止时间清空重新计时
          tx.update(workTaskSteps)
            .set({ status: 'pending', startedAt: null, finishedAt: null })
            .where(eq(workTaskSteps.id, s.id))
            .run();
        }
      }
      tx.update(workTasks).set({ status: 'running', updatedAt: ts }).where(eq(workTasks.id, id)).run();
    });
    return toTaskDTO(getLiveTask(id)!);
  });

  app.delete('/work/tasks/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const task = getLiveTask(id);
    if (!task) {
      reply.code(404).send({ error: '任务不存在' });
      return;
    }
    const ts = now();
    // M10（2026-12-19）：后台任务在跑 → 先 abort 并等收敛落库；再软删 task 与对应 thread
    // （不删 artifact；线程软删后不再出现在列表 / 回流中）。
    // stopTaskRun 内部兼容「内存里没有 run 但 DB 里线程仍 running」的残留，因此这里无条件调用。
    await stopTaskRun(id);
    db.update(workTasks).set({ deletedAt: ts, updatedAt: ts }).where(eq(workTasks.id, id)).run();
    const threads = db
      .select()
      .from(workThreads)
      .all()
      .filter((t) => t.taskId === id && t.deletedAt == null);
    for (const thread of threads) {
      const patch: Partial<typeof workThreads.$inferInsert> = { deletedAt: ts, updatedAt: ts };
      if (thread.status === 'running') {
        patch.status = 'stopped';
        patch.finishedAt = thread.finishedAt ?? ts;
        patch.error = null;
      }
      db.update(workThreads).set(patch).where(eq(workThreads.id, thread.id)).run();
    }
    return { ok: true };
  });

  /* ------------------------------ 产出物 ------------------------------ */

  app.get('/work/artifacts', async (req) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const conversationId = strOrNull(q.conversationId);
    const projectId = strOrNull(q.projectId);
    const taskId = strOrNull(q.taskId);
    const limit = clampLimit(q.limit);
    const items = db
      .select()
      .from(artifacts)
      .all()
      .filter((a) => a.deletedAt == null)
      .filter((a) => (conversationId ? a.conversationId === conversationId : true))
      .filter((a) => (projectId ? a.projectId === projectId : true))
      .filter((a) => (taskId ? a.taskId === taskId : true))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map(toArtifactMeta);
    return { items };
  });

  app.get('/work/artifacts/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const a = getLiveArtifact(id);
    if (!a) {
      reply.code(404).send({ error: '产出物不存在' });
      return;
    }
    return toArtifactDetail(a);
  });

  app.post('/work/artifacts', async (req, reply) => {
    const body = (req.body ?? {}) as {
      title?: unknown;
      kind?: unknown;
      lang?: unknown;
      content?: unknown;
      taskId?: unknown;
      projectId?: unknown;
      conversationId?: unknown;
      source?: unknown;
    };
    const title = strOrNull(body.title);
    if (!title) {
      reply.code(400).send({ error: 'title 必填' });
      return;
    }
    if (typeof body.content !== 'string') {
      reply.code(400).send({ error: 'content 必填' });
      return;
    }
    const content = body.content;
    const kindArg = body.kind === undefined ? 'doc' : body.kind;
    if (!isArtifactKind(kindArg)) {
      reply.code(400).send({ error: `kind 必须是 ${ARTIFACT_KINDS.join(' / ')} 之一` });
      return;
    }
    const sourceArg = body.source === undefined ? 'ai' : body.source;
    if (sourceArg !== 'ai' && sourceArg !== 'manual') {
      reply.code(400).send({ error: 'source 必须是 ai / manual 之一' });
      return;
    }
    const lang = body.lang === undefined || body.lang === null || body.lang === '' ? null : String(body.lang).trim() || null;
    const ts = now();
    const id = newId();
    const taskId = strOrNull(body.taskId);
    const projectId = strOrNull(body.projectId);
    const conversationId = strOrNull(body.conversationId);
    db.transaction((tx) => {
      tx.insert(artifacts)
        .values({
          id,
          title,
          kind: kindArg,
          lang,
          content,
          version: 1,
          conversationId,
          taskId,
          projectId,
          source: sourceArg,
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
      tx.insert(artifactVersions)
        .values({ id: newId(), artifactId: id, version: 1, content, note: '初版', createdAt: ts })
        .run();
    });
    reply.code(201).send(toArtifactDetail(getLiveArtifact(id)!));
  });

  app.patch('/work/artifacts/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { title?: unknown; content?: unknown; kind?: unknown; lang?: unknown };
    const a = getLiveArtifact(id);
    if (!a) {
      reply.code(404).send({ error: '产出物不存在' });
      return;
    }
    const ts = now();
    const set: Partial<typeof artifacts.$inferInsert> = { updatedAt: ts };
    if (body.title !== undefined) {
      const title = strOrNull(body.title);
      if (!title) {
        reply.code(400).send({ error: 'title 不能为空' });
        return;
      }
      set.title = title;
    }
    if (body.kind !== undefined) {
      if (!isArtifactKind(body.kind)) {
        reply.code(400).send({ error: `kind 必须是 ${ARTIFACT_KINDS.join(' / ')} 之一` });
        return;
      }
      set.kind = body.kind;
    }
    if (body.lang !== undefined) {
      set.lang = body.lang === null || body.lang === '' ? null : String(body.lang).trim() || null;
    }
    const contentChanged = typeof body.content === 'string' && body.content !== a.content;
    if (body.content !== undefined && typeof body.content !== 'string') {
      reply.code(400).send({ error: 'content 必须是字符串' });
      return;
    }
    db.transaction((tx) => {
      if (contentChanged) {
        // 旧内容已在版本表里；新版本落一行（note='编辑'），artifact.version 递增
        const newVersion = a.version + 1;
        set.content = body.content as string;
        set.version = newVersion;
        tx.insert(artifactVersions)
          .values({ id: newId(), artifactId: id, version: newVersion, content: body.content as string, note: '编辑', createdAt: ts })
          .run();
      }
      tx.update(artifacts).set(set).where(eq(artifacts.id, id)).run();
    });
    return toArtifactDetail(getLiveArtifact(id)!);
  });

  app.post('/work/artifacts/:id/rollback', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { version?: unknown };
    const a = getLiveArtifact(id);
    if (!a) {
      reply.code(404).send({ error: '产出物不存在' });
      return;
    }
    const version = Number(body.version);
    if (!Number.isInteger(version)) {
      reply.code(400).send({ error: 'version 必须是整数' });
      return;
    }
    const target = db
      .select()
      .from(artifactVersions)
      .where(eq(artifactVersions.artifactId, id))
      .all()
      .find((v) => v.version === version);
    if (!target) {
      reply.code(404).send({ error: '版本不存在' });
      return;
    }
    const ts = now();
    const newVersion = a.version + 1;
    db.transaction((tx) => {
      tx.update(artifacts)
        .set({ content: target.content, version: newVersion, updatedAt: ts })
        .where(eq(artifacts.id, id))
        .run();
      tx.insert(artifactVersions)
        .values({
          id: newId(),
          artifactId: id,
          version: newVersion,
          content: target.content,
          note: `回滚到 v${target.version}`,
          createdAt: ts,
        })
        .run();
    });
    return toArtifactDetail(getLiveArtifact(id)!);
  });

  app.post('/work/artifacts/:id/to-life', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { target?: unknown };
    const a = getLiveArtifact(id);
    if (!a) {
      reply.code(404).send({ error: '产出物不存在' });
      return;
    }
    // M8（E6，2026-12-19）：产出物不只是搬进笔记——还能变成明天的一条待办、或灵感库里的一条想做的事。
    const target = body.target === undefined ? 'note' : body.target;
    if (target !== 'note' && target !== 'todo' && target !== 'wish') {
      reply.code(400).send({ error: 'target 只能是 note / todo / wish' });
      return;
    }
    const ts = now();
    // 摘要：去掉代码围栏、换行折叠成空格、trim 后取前 300 字（todo.note / wish.content 用）
    const summary = a.content
      .split(/\r?\n/)
      .filter((line) => !/^\s*```/.test(line))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);
    if (target === 'todo') {
      const todoId = newId();
      db.insert(todos)
        .values({
          id: todoId,
          text: ('处理产出物：' + a.title).slice(0, 80),
          note: summary,
          repeat: 'none',
          done: false,
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
      return { type: 'todo', id: todoId, title: a.title };
    }
    if (target === 'wish') {
      const wishId = newId();
      const maxSort = db
        .select()
        .from(pluginWishlist)
        .all()
        .reduce((m, w) => Math.max(m, w.sortOrder ?? 0), 0);
      db.insert(pluginWishlist)
        .values({
          id: wishId,
          content: `产出物：${a.title}\n\n${summary}`,
          isTodo: false,
          completed: false,
          completedAt: null,
          sortOrder: maxSort + 10,
          folderId: '',
          tags: '产出物',
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
      return { type: 'wish', id: wishId, title: a.title };
    }
    // notes 表没有 title 字段：把标题拼进正文
    let bodyText = a.content;
    if (a.kind === 'code' || a.kind === 'html' || a.kind === 'svg') {
      const fenceLang = a.lang || a.kind;
      bodyText = '```' + fenceLang + '\n' + a.content + '\n```';
    }
    const content = `产出物：${a.title}\n\n${bodyText}`;
    const noteId = newId();
    db.insert(notes)
      .values({
        id: noteId,
        content,
        letterTheme: 'default',
        letterLook: '',
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    return { type: 'note', id: noteId, title: a.title };
  });

  app.delete('/work/artifacts/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const a = getLiveArtifact(id);
    if (!a) {
      reply.code(404).send({ error: '产出物不存在' });
      return;
    }
    const ts = now();
    db.update(artifacts).set({ deletedAt: ts, updatedAt: ts }).where(eq(artifacts.id, id)).run();
    return { ok: true };
  });

  /* ------------------------------ 项目（rag_collections） ------------------------------ */

  app.get('/work/projects', async () => {
    const items = db
      .select()
      .from(ragCollections)
      .all()
      .filter((c) => c.deletedAt == null)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(toProjectDTO);
    return { items };
  });

  app.get('/work/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = db.select().from(ragCollections).where(eq(ragCollections.id, id)).get();
    if (!c || c.deletedAt != null) {
      reply.code(404).send({ error: '项目不存在' });
      return;
    }
    const convs = db
      .select()
      .from(conversations)
      .all()
      .filter((x) => x.deletedAt == null && x.projectId === c.id)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 20)
      .map((x) => ({ id: x.id, title: x.title, updatedAt: x.updatedAt }));
    const arts = db
      .select()
      .from(artifacts)
      .all()
      .filter((x) => x.deletedAt == null && x.projectId === c.id)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 20)
      .map(toArtifactMeta);
    return { ...toProjectDTO(c), conversations: convs, artifacts: arts };
  });
}
