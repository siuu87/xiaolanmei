import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { galleryItems } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { syncChatImages } from '../services/gallerySync.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from './stations.js';
import { getVisionConfig } from './vision.js';

/**
 * 相册（together → gallery）：本地优先的图片墙。
 *
 * **不重复存图片本体**：图片本体只有一条上传通道（`POST /api/upload` → `data/uploads`），
 * 这里只存 URL + 元数据（备注 / 标签 / 拍摄时间 / 分类）。
 *
 * 2026-11-24 新增两件事：
 * - `POST /gallery/sync-chat`：把聊天里发过的图登记进相册（幂等）；
 * - `POST /gallery/classify`：用识图模型把照片分到固定类别（自拍 / 合照 / 美食 / …），
 *   写完 `category` + AI 标签 + 一句话描述。没配识图模型时返回可操作的 400。
 */

/** 相册分类（固定集合，frontend 的筛选条按这个顺序排） */
export const GALLERY_CATEGORIES = [
  '自拍',
  '合照',
  '美食',
  '风景',
  '宠物',
  '物件',
  '截图',
  '表情包',
  '其他',
] as const;
type GalleryCategory = (typeof GALLERY_CATEGORIES)[number];

const UPLOAD_DIR = path.resolve(process.cwd(), 'data', 'uploads');

const CLASSIFY_PROMPT = [
  '你是「小蓝莓」的相册整理助手，正在帮主人整理 TA 发过来的照片。',
  '请从下面这些类别里选**一个最贴切**的：自拍、合照、美食、风景、宠物、物件、截图、表情包、其他。',
  '再给 1~3 个不超过 6 个字的标签（例如：夜景、咖啡、聊天记录、可爱），以及一句 20 字以内的中文描述。',
  '只输出一个 JSON 对象，形如 {"category":"美食","tags":["咖啡","下午茶"],"note":"桌上的拿铁和可颂"}，不要输出 JSON 以外的任何文字。',
].join('\n');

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

interface GalleryBody {
  url?: string;
  name?: string;
  mime?: string;
  note?: string;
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
    tags: readTags(g.tags),
    category: g.category,
    takenAt: g.takenAt,
    sortOrder: g.sortOrder,
    createdAt: g.createdAt,
  };
}

/** 只认固定类别，模型胡说时退回「其他」 */
function normalizeCategory(raw: unknown): GalleryCategory | '' {
  const s = String(raw ?? '').trim();
  return (GALLERY_CATEGORIES as readonly string[]).includes(s) ? (s as GalleryCategory) : s ? '其他' : '';
}

/** `/api/files/xxx.png` → data/uploads/xxx.png → data URL；读不到返回 null */
function imageDataUrl(url: string): string | null {
  const m = /^\/api\/files\/([A-Za-z0-9._-]+)$/.exec(url);
  if (!m) return null;
  const name = m[1];
  const full = path.join(UPLOAD_DIR, name);
  if (!fs.existsSync(full)) return null;
  const ext = path.extname(name).slice(1).toLowerCase();
  const mime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : '';
  if (!mime) return null;
  const buf = fs.readFileSync(full);
  if (buf.length > 8 * 1024 * 1024) return null;
  return `data:${mime};base64,${buf.toString('base64')}`;
}

/** 从模型输出里抠出第一个 JSON 对象 */
function parseClassify(raw: string): { category: string; tags: string[]; note: string } | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(raw.slice(start, end + 1)) as { category?: unknown; tags?: unknown; note?: unknown };
    const category = normalizeCategory(obj.category);
    const tags = Array.isArray(obj.tags)
      ? obj.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 3)
      : [];
    const note = typeof obj.note === 'string' ? obj.note.trim().slice(0, 60) : '';
    return category ? { category, tags, note } : null;
  } catch {
    return null;
  }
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

  /** 把聊天里发过的图补进相册（幂等） */
  app.post('/gallery/sync-chat', async () => {
    const r = syncChatImages();
    return { ok: true, ...r };
  });

  /**
   * 让他整理照片：逐张调识图模型，写 category / 标签 / 一句话描述。
   * 每次处理一小批（默认 6 张），前端循环调用直到 remaining = 0，
   * 这样手机弱网也不会一个请求挂太久。
   */
  app.post('/gallery/classify', async (req, reply) => {
    const body = (req.body ?? {}) as { ids?: string[]; limit?: number };
    const all = liveRows();
    let targets = Array.isArray(body.ids) && body.ids.length
      ? all.filter((g) => body.ids!.includes(g.id))
      : all.filter((g) => !g.category);
    const limit = Math.min(Math.max(Number(body.limit) || 6, 1), 12);
    targets = targets.slice(0, limit);
    const remaining = Math.max(0, (Array.isArray(body.ids) && body.ids.length
      ? all.filter((g) => body.ids!.includes(g.id) && !g.category).length
      : all.filter((g) => !g.category).length) - targets.length);

    if (!targets.length) return { ok: true, classified: 0, failed: 0, remaining: 0 };

    const vision = getVisionConfig();
    const model = vision.model || getModelConfig().model;
    if (!model) {
      reply.code(400).send({ message: '还没配置识图模型：去「设置 → API 站子」加一个模型，并在「模型参数」里选好识图模型' });
      return;
    }
    const adapter = openaiCompatibleAdapter(getAdapterConfig(vision.stationId));

    let classified = 0;
    let failed = 0;
    let firstError = '';
    for (const row of targets) {
      const dataUrl = imageDataUrl(row.url);
      if (!dataUrl) {
        failed += 1;
        continue;
      }
      try {
        const r = await adapter.complete({
          model,
          messages: [
            { role: 'system', content: CLASSIFY_PROMPT },
            { role: 'user', content: '请整理这张照片。', images: [dataUrl] },
          ],
        });
        const parsed = parseClassify(r.content ?? '');
        if (!parsed) {
          failed += 1;
          continue;
        }
        const tags = [...new Set([...readTags(row.tags), ...parsed.tags])].slice(0, 6);
        db.update(galleryItems)
          .set({
            category: parsed.category,
            tags: JSON.stringify(tags),
            note: parsed.note || row.note,
            updatedAt: now(),
          })
          .where(eq(galleryItems.id, row.id))
          .run();
        classified += 1;
      } catch (err) {
        failed += 1;
        if (!firstError) firstError = (err as Error).message;
      }
    }

    // 一张都没成、又没配过识图模型：大概率是模型不支持看图 / 连不上，
    // 别回一个「成功但全失败」的 200，让前端能给出可操作提示。
    if (classified === 0 && failed > 0 && !vision.model) {
      reply.code(400).send({
        message: `识图模型没跑通（${firstError || '模型通道不可达'}）：去「设置 → API 站子」加一个能看图的模型，并在「模型参数」里选好识图模型`,
      });
      return;
    }
    return { ok: true, classified, failed, remaining, model };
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
