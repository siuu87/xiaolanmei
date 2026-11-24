import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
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
}

interface PatchMessageBody {
  content?: string;
  status?: string;
  meta?: string | null; // JSON：发图附件引用 / 思考链等（阶段 12）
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
      .map((r) => ({
        id: r.id,
        role: r.role,
        content: r.content,
        parentId: r.parentId,
        status: r.status,
        model: r.model,
        meta: r.meta,
        createdAt: r.createdAt,
      }));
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
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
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

    const result = db
      .update(messages)
      .set({
        ...(body.content !== undefined ? { content: body.content } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.meta !== undefined ? { meta: body.meta } : {}),
        updatedAt: now(),
      })
      .where(eq(messages.id, id))
      .run();

    if (result.changes === 0) {
      reply.code(404).send({ message: '消息不存在' });
      return;
    }
    maybeEvolve(id, body.status);
    reply.send({ ok: true });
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
