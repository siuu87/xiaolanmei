import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { messages } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { evolveForMessage } from '../emotion/service.js';
import { syncMessageImages } from '../services/gallerySync.js';
import { queueAutoClassify } from '../services/galleryAI.js';

interface CreateMessageBody {
  id?: string;
  role?: 'user' | 'assistant' | 'system' | 'tool';
  content?: string;
  parentId?: string | null;
  status?: string;
  model?: string | null;
  meta?: string | null; // JSON：发图附件引用等（阶段 7）
  /** M1（2026-12-17）：前端乐观消息幂等键（= 前端本地消息 id）；重复提交返回已有 id，不重复插入 */
  clientId?: string;
}

interface PatchMessageBody {
  content?: string;
  status?: string;
  meta?: string | null; // JSON：发图附件引用 / 思考链等（阶段 12）
  /** M1（2026-12-17）A5：重挂父节点（同会话，防环）；null = 变根 */
  parentId?: string | null;
}

/** 消息行 → 前端 DTO（GET / PATCH 共用） */
function messageDto(r: typeof messages.$inferSelect) {
  return {
    id: r.id,
    role: r.role,
    content: r.content,
    parentId: r.parentId,
    status: r.status,
    model: r.model,
    meta: r.meta,
    createdAt: r.createdAt,
  };
}

/** 错误体：新契约用 `error`，前端 request 帮助函数读 `message`——两个都带上，兼容新旧调用方 */
function errorBody(message: string): { error: string; message: string } {
  return { error: message, message };
}

/**
 * 「一轮结束」的信号只有消息写入这边知道，所以情绪自动演进挂在这里。
 *
 * 两个挂载点：
 *   - `POST /conversations/:id/messages` 助手消息**非流式**一次落库（`status` 缺省即 done）
 *   - `PATCH /messages/:id { status: 'done' }` 流式收尾 / 手动中止
 *
 * 只认**显式**的 `done`：`PATCH` 不带 status 是「编辑内容」，不是新一轮，不该演进。
 * `status: 'error'` / `'streaming'` / `'aborted'` 一律跳过。
 * 幂等交给 `evolveForMessage`（`character_state.last_message_id`），所以重复 PATCH 无副作用。
 */
function maybeEvolve(messageId: string, status: string | undefined): void {
  if (status !== 'done') return;
  const row = db.select().from(messages).where(eq(messages.id, messageId)).get();
  if (!row || row.role !== 'assistant') return;
  try {
    const result = evolveForMessage(messageId);
    if (!result.skipped) {
      console.log(`💗 情绪演进 → ${result.state.currentMood}（累计第 ${result.state.turnCount} 轮）`);
    }
  } catch (err) {
    // 情绪演进失败绝不能连累消息落库
    console.error('情绪演进失败', err);
  }
}

/**
 * 消息 CRUD（阶段 3）。树形用 parent_id 链接；删除子树由前端算出 ids 后批量软删。
 */
export async function messageRoutes(app: FastifyInstance): Promise<void> {
  app.get('/conversations/:id/messages', async (req) => {
    const { id } = req.params as { id: string };
    const rows = db.select().from(messages).where(eq(messages.conversationId, id)).all();
    return rows
      .filter((r) => r.deletedAt == null)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((r) => messageDto(r));
  });

  app.post('/conversations/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as CreateMessageBody;
    if (body.content == null) {
      reply.code(400).send({ message: 'content 必填' });
      return;
    }
    const mid = body.id ?? newId();
    const status = body.status ?? 'done';
    const ts = now();
    const clientId = typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim().slice(0, 120) : null;

    /**
     * M1（2026-12-17）幂等：前端「乐观消息 + 失败重试补建」可能重复 POST 同一条。
     * 顺序：body.id 已存在 → 返回已有 id；否则同会话 (conversation_id, client_id) 已存在 → 返回已有 id；
     * 都没有才真正插入。命中幂等时**不重复插入、不改内容、不触发情绪/相册**。
     */
    const findExisting = (): { id: string } | undefined => {
      if (body.id) {
        const hit = db.select({ id: messages.id }).from(messages).where(eq(messages.id, body.id)).get();
        if (hit) return hit;
      }
      if (clientId) {
        const hit = db
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.conversationId, id), eq(messages.clientId, clientId)))
          .get();
        if (hit) return hit;
      }
      return undefined;
    };
    const dup = findExisting();
    if (dup) {
      reply.code(200).send({ id: dup.id });
      return;
    }

    try {
      db.insert(messages)
        .values({
          id: mid,
          conversationId: id,
          role: body.role ?? 'user',
          content: body.content,
          parentId: body.parentId ?? null,
          status,
          model: body.model ?? null,
          meta: body.meta ?? null,
          clientId,
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
    } catch (err) {
      // 并发重试撞上唯一索引：再查一次，命中就按幂等返回，避免把重试打成 500
      const again = findExisting();
      if (again) {
        reply.code(200).send({ id: again.id });
        return;
      }
      throw err;
    }
    maybeEvolve(mid, status);
    // 发过的图即时进相册（幂等，失败不影响消息落库），并排队让他自己分类
    try {
      const addedIds = syncMessageImages(mid);
      if (addedIds.length) {
        console.log(`🖼 相册：消息 ${mid} 登记 ${addedIds.length} 张图`);
        queueAutoClassify(addedIds);
      }
    } catch (err) {
      console.error('相册登记失败', err);
    }
    reply.code(201).send({ id: mid, conversationId: id, createdAt: ts });
  });

  app.patch('/messages/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as PatchMessageBody;

    const current = db.select().from(messages).where(eq(messages.id, id)).get();
    if (!current || current.deletedAt != null) {
      reply.code(404).send(errorBody('消息不存在'));
      return;
    }

    /**
     * M1（2026-12-17）A5：重挂父节点。校验目标：同会话、非自己、非自己的后代（从目标沿 parentId 上溯防环）；
     * 允许 null 变根。其余字段（content/status/meta/maybeEvolve）逻辑不变。
     */
    let nextParentId: string | null | undefined;
    if (body.parentId !== undefined) {
      if (body.parentId !== null && typeof body.parentId !== 'string') {
        reply.code(400).send(errorBody('parentId 只能是字符串或 null'));
        return;
      }
      const targetId = body.parentId === null ? null : body.parentId.trim() || null;
      if (targetId !== null) {
        if (targetId === id) {
          reply.code(400).send(errorBody('不能把消息挂到自己下面'));
          return;
        }
        const target = db.select().from(messages).where(eq(messages.id, targetId)).get();
        if (!target || target.deletedAt != null) {
          reply.code(400).send(errorBody('要挂接的目标消息不存在或已删除'));
          return;
        }
        if (target.conversationId !== current.conversationId) {
          reply.code(400).send(errorBody('只能把消息挂到同一个会话里的消息下面'));
          return;
        }
        // 防环：从目标沿 parentId 上溯，若遇到自己 → 目标在自己子树里，挂过去会成环。
        // seen 防既有脏数据成环时死循环。
        const seen = new Set<string>([targetId]);
        let cursor: string | null = target.parentId ?? null;
        while (cursor) {
          if (cursor === id) {
            reply.code(400).send(errorBody('不能把消息挂到自己的后代下面（会成环）'));
            return;
          }
          if (seen.has(cursor)) break;
          seen.add(cursor);
          const parent = db
            .select({ parentId: messages.parentId })
            .from(messages)
            .where(eq(messages.id, cursor))
            .get();
          cursor = parent?.parentId ?? null;
        }
      }
      nextParentId = targetId;
    }

    const result = db
      .update(messages)
      .set({
        ...(body.content !== undefined ? { content: body.content } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.meta !== undefined ? { meta: body.meta } : {}),
        ...(nextParentId !== undefined ? { parentId: nextParentId } : {}),
        updatedAt: now(),
      })
      .where(eq(messages.id, id))
      .run();

    if (result.changes === 0) {
      reply.code(404).send(errorBody('消息不存在'));
      return;
    }
    maybeEvolve(id, body.status);
    // 契约：返回更新后的消息行；同时保留旧的 `ok: true`（老前端 patchMessage 只读 ok）。
    const updated = db.select().from(messages).where(eq(messages.id, id)).get();
    reply.send({ ok: true, ...(updated ? messageDto(updated) : {}) });
  });

  app.post('/messages/batch-delete', async (req) => {
    const body = (req.body ?? {}) as { ids?: string[] };
    const ids = Array.isArray(body.ids) ? body.ids : [];
    const ts = now();
    for (const id of ids) {
      db.update(messages).set({ deletedAt: ts, updatedAt: ts }).where(eq(messages.id, id)).run();
    }
    return { ok: true, count: ids.length };
  });
}
