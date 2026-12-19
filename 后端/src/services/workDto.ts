import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { workTasks, workTaskSteps, artifacts } from '../db/schema.js';

/**
 * M10（2026-12-19）：工作台 DTO / 公共 helper。
 *
 * 为什么单独抽出来：`routes/work.ts` 与 `routes/workThreads.ts` 都要返回任务卡与产出物元信息，
 * 而 `routes/work.ts` 又依赖 `services/workRunner.ts` 的 stopTaskRun/isTaskRunning。
 * 若 workThreads 直接 import work.ts，会形成 route→route→runner 的长链；
 * 把纯 DTO / 查询 / 收尾联动放这里，两个路由都只依赖本文件 + runner，runner 不依赖任何路由文件（仅 stations 的配置读取）。
 */

export interface WorkSource {
  url: string;
  title: string;
}

/** 容错解析 sources JSON：非数组/脏数据一律回 []；每项补成 { url, title }（title 缺省 ''） */
export function parseSources(raw: string | null | undefined): WorkSource[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: WorkSource[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    if (!url) continue;
    out.push({ url, title: typeof rec.title === 'string' ? rec.title : '' });
  }
  return out;
}

export function toStepDTO(s: typeof workTaskSteps.$inferSelect) {
  return {
    id: s.id,
    idx: s.idx,
    title: s.title,
    status: s.status,
    detail: s.detail,
    startedAt: s.startedAt,
    finishedAt: s.finishedAt,
  };
}

export function toTaskDTO(t: typeof workTasks.$inferSelect) {
  const steps = db
    .select()
    .from(workTaskSteps)
    .where(eq(workTaskSteps.taskId, t.id))
    .all()
    .sort((a, b) => a.idx - b.idx);
  return {
    id: t.id,
    title: t.title,
    goal: t.goal,
    status: t.status,
    summary: t.summary,
    taskType: t.taskType ?? 'task',
    sources: parseSources(t.sources),
    conversationId: t.conversationId,
    projectId: t.projectId,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    steps: steps.map(toStepDTO),
  };
}

export function toArtifactMeta(a: typeof artifacts.$inferSelect) {
  return {
    id: a.id,
    title: a.title,
    kind: a.kind,
    lang: a.lang,
    version: a.version,
    conversationId: a.conversationId,
    taskId: a.taskId,
    projectId: a.projectId,
    source: a.source,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    contentLength: a.content.length,
  };
}

/** 收尾任务时的步骤联动：running → done；pending → skipped（task_finish 与 PATCH done/cancelled 共用） */
export function settleSteps(taskId: string, ts: number): void {
  const steps = db.select().from(workTaskSteps).where(eq(workTaskSteps.taskId, taskId)).all();
  for (const s of steps) {
    if (s.status === 'running') {
      db.update(workTaskSteps)
        .set({ status: 'done', finishedAt: s.finishedAt ?? ts })
        .where(eq(workTaskSteps.id, s.id))
        .run();
    } else if (s.status === 'pending') {
      db.update(workTaskSteps)
        .set({ status: 'skipped', finishedAt: ts })
        .where(eq(workTaskSteps.id, s.id))
        .run();
    }
  }
}

export function getLiveTask(id: string) {
  const t = db.select().from(workTasks).where(eq(workTasks.id, id)).get();
  return t && t.deletedAt == null ? t : undefined;
}

export function getLiveArtifact(id: string) {
  const a = db.select().from(artifacts).where(eq(artifacts.id, id)).get();
  return a && a.deletedAt == null ? a : undefined;
}
