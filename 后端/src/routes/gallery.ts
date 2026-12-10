import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { galleryItems } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { syncChatImages } from '../services/gallerySync.js';
import {
  GALLERY_CATEGORIES,
  classifyIds,
  classifyPending,
  composeHisNote,
  hasVisionModel,
  queueAutoClassify,
} from '../services/galleryAI.js';

/**
 * 相册（together → gallery）：本地优先的图片墙。
 *
 * **不重复存图片本体**：图片本体只有一条上传通道（`POST /api/upload` → `data/uploads`），
 * 这里只存 URL + 元数据（备注 / 标签 / 拍摄时间 / 分类）。
 *
 * 2026-11-24：
 * - `POST /gallery/sync-chat`：把聊天里发过的图登记进相册（幂等）；
 * - `POST /gallery/classify`：手动让识图模型整理照片；
 *   新图进相册后也会在后台**自动**分类（见 services/galleryAI.ts），不用人点。
 */

/** 标签统一存 JSON 字符串数组；容忍逗号/换行分隔的输入 */
function parseTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((t) => String(t).trim()).filter(Boolean))];
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return [];
    if (s.startsWith('[')) {
      try {
        const arr = JSON.parse(s);
        if (Array.isArray(arr)) {
          return [...new Set(arr.map((t) => String(t).trim()).filter(Boolean))];
        }
      } catch {
        /* 落到下面的分隔符解析 */
      }
    }
    return [...new Set(s.split(/[,，\n]/).map((t) => t.trim()).filter(Boolean))];
  }
  return [];
}

function readTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map((t) => String(t)) : [];
  } catch {
    return [];
  }
}

/** 只认固定类别，模型胡说时退回「其他」 */
function normalizeCategory(raw: unknown): string {
  const s = String(raw ?? '').trim();
  return (GALLERY_CATEGORIES as readonly string[]).includes(s) ? s : s ? '其他' : '';
}

interface GalleryBody {
  url?: string;
  name?: string;
  mime?: string;
  note?: string;
  hisNote?: string;
  tags?: unknown;
  category?: string;
  takenAt?: number;
  sortOrder?: number;
}

function liveRows() {
  return db
    .select()
    .from(galleryItems)
    .all()
    .filter((g) => g.deletedAt == null)
    .sort((a, b) => a.sortOrder - b.sortOrder || (b.takenAt ?? b.createdAt) - (a.takenAt ?? a.createdAt));
}

function toDTO(g: ReturnType<typeof liveRows>[number]) {
  return {
    id: g.id,
    url: g.url,
    name: g.name,
    mime: g.mime,
    note: g.note,
    hisNote: g.hisNote ?? '',
    tags: readTags(g.tags),
    category: g.category,
    takenAt: g.takenAt,
    sortOrder: g.sortOrder,
    createdAt: g.createdAt,
  };
}

export async function galleryRoutes(app: FastifyInstance): Promise<void> {
  app.get('/gallery', async (req) => {
    const { tag, category } = (req.query ?? {}) as { tag?: string; category?: string };
    const rows = liveRows();
    const t = typeof tag === 'string' ? tag.trim().toLowerCase() : '';
    const c = typeof category === 'string' ? category.trim() : '';
    return rows
      .filter((g) => (t ? readTags(g.tags).some((x) => x.toLowerCase() === t) : true))
      .filter((g) => (c ? (c === '未分类' ? !g.category : g.category === c) : true))
      .map(toDTO);
  });

  /** 全部标签 + 计数（给筛选条用） */
  app.get('/gallery/tags', async () => {
    const counts = new Map<string, number>();
    for (const g of liveRows()) {
      for (const t of readTags(g.tags)) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  });

  /** 分类 + 计数（frontend 的分类筛选条） */
  app.get('/gallery/categories', async () => {
    const counts = new Map<string, number>();
    for (const g of liveRows()) {
      const key = g.category || '未分类';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [
      ...GALLERY_CATEGORIES.map((c) => ({ category: c, count: counts.get(c) ?? 0 })),
      { category: '未分类', count: counts.get('未分类') ?? 0 },
    ].filter((x) => x.count > 0 || x.category === '未分类');
  });

  app.post('/gallery', async (req, reply) => {
    const body = (req.body ?? {}) as GalleryBody;
    const url = body.url?.trim();
    if (!url) {
      reply.code(400).send({ message: 'url 必填（先用 POST /api/upload 上传图片）' });
      return;
    }
    const id = newId();
    const ts = now();
    db.insert(galleryItems)
      .values({
        id,
        url,
        name: body.name ?? null,
        mime: body.mime ?? null,
        note: body.note ?? null,
        hisNote: body.hisNote?.trim() || null,
        tags: JSON.stringify(parseTags(body.tags)),
        category: normalizeCategory(body.category),
        takenAt: body.takenAt ?? ts,
        sortOrder: body.sortOrder ?? 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    reply.code(201).send({ id, createdAt: ts });
  });

  app.patch('/gallery/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as GalleryBody;

    const set: Record<string, unknown> = { updatedAt: now() };
    if (body.name !== undefined) set.name = body.name;
    if (body.note !== undefined) set.note = body.note;
    if (body.hisNote !== undefined) set.hisNote = body.hisNote.trim() || null;
    if (body.tags !== undefined) set.tags = JSON.stringify(parseTags(body.tags));
    if (body.category !== undefined) set.category = normalizeCategory(body.category);
    if (body.takenAt !== undefined) set.takenAt = body.takenAt;
    if (body.sortOrder !== undefined) set.sortOrder = body.sortOrder;

    const result = db.update(galleryItems).set(set).where(eq(galleryItems.id, id)).run();
    if (result.changes === 0) {
      reply.code(404).send({ message: '相册条目不存在' });
      return;
    }
    reply.send({ ok: true });
  });

  /**
   * 软删除。
   * 有意**不删磁盘文件**：同一条 upload 可能还被别的消息引用（发过的图也用同一个 URL），
   * 删文件会连带把聊天记录里的图弄成裂图。图片本来就小，先留着。
   */
  app.delete('/gallery/:id', async (req) => {
    const { id } = req.params as { id: string };
    const ts = now();
    db.update(galleryItems).set({ deletedAt: ts, updatedAt: ts }).where(eq(galleryItems.id, id)).run();
    return { ok: true };
  });

  /** 把聊天里发过的图补进相册（幂等），新发现的图顺手排队自动分类 */
  app.post('/gallery/sync-chat', async () => {
    const r = syncChatImages();
    if (r.ids.length) queueAutoClassify(r.ids);
    return { ok: true, scanned: r.scanned, withImages: r.withImages, added: r.added };
  });

  /**
   * 手动「他分类」：一次一小批，返回 remaining，前端循环到 0。
   * 新图的后台自动分类不经过这里（见 services/galleryAI.ts 的队列）。
   */
  app.post('/gallery/classify', async (req, reply) => {
    const body = (req.body ?? {}) as { ids?: string[]; limit?: number };
    const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : [];
    const limit = Math.min(Math.max(Number(body.limit) || 6, 1), 12);

    if (!hasVisionModel()) {
      reply.code(400).send({
        message: '还没配置识图模型：去「设置 → AI 伴侣 → 识图模型」填 Base URL、Key 和模型名',
      });
      return;
    }
    const result = ids.length ? await classifyIds(ids) : await classifyPending(limit);
    if (result.classified === 0 && result.failed > 0) {
      reply.code(400).send({
        message: `${result.message ?? '识图失败：检查模型通道'}；去「设置 → AI 伴侣 → 识图模型」检查配置`,
      });
      return;
    }
    return result;
  });

  /**
   * 让白起给一张照片留一句话（写在拍立得背面）。
   * 不是每张都会写：模型自己判断；截图/表情包直接跳过。
   */
  app.post('/gallery/:id/his-note', async (req) => {
    const { id } = req.params as { id: string };
    return composeHisNote(id);
  });

  /**
   * Remember-Me 侧车状态（2026-10-19）。
   * 相册页优先展示 Remember-Me 的 Dusk Archive Dashboard；由后端探活，
   * 前端不用直接跨域打 8787。地址可用 `REMEMBER_ME_URL` 覆盖。
   */
  app.get('/gallery/remember/status', async () => {
    const base = (process.env.REMEMBER_ME_URL ?? 'http://127.0.0.1:8787').replace(/\/+$/, '');
    try {
      const res = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(1200) });
      return { up: res.ok, base, dashboard: `${base}/dashboard` };
    } catch {
      return { up: false, base, dashboard: `${base}/dashboard` };
    }
  });
}
