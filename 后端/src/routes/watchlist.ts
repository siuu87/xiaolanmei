import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { watchItems } from '../db/schema.js';

/**
 * 追剧片单（阶段 P2 数据单源化）。
 *
 * 与 period 一致的整体替换语义：PUT 带全量 items，本次没出现的 id 打软删墓碑，
 * 便于双端同步（阶段 14）传播删除。前端 store 本来就持有整份列表，全量替换最省事。
 * poster 可能是 data URL（本地海报），字段放宽，只校验分类/状态/来源三个枚举。
 *
 * M3（2026-12-17）观影可用化：新增 url = 可播放直链（http/https）。
 * - GET 永远带 url（旧数据为 null）；
 * - PUT 接受 http(s) 地址、空串、null 或省略：空串/null/省略 → null（省略且库里已有地址时不覆盖）；
 *   非法（非 http(s)、非字符串）→ 400 `{message:'url 只能是 http(s) 地址'}`，且整个 PUT 不落任何改动；
 * - 旧形状（不带 url）仍工作：老数据 url 为 null，新写入的缺省为 null。
 */

const CATEGORIES = ['movie', 'anime', 'show'];
const STATUSES = ['planned', 'watched'];
const SOURCES = ['manual', 'ai'];

interface WatchItemDTO {
  id: string;
  title: string;
  category: string;
  status: string;
  poster?: string | null;
  note?: string | null;
  url: string | null;
  source: string;
  createdAt: number;
  updatedAt: number;
}

interface ParsedItem extends WatchItemDTO {
  /** 请求里是否显式带了 url 键（旧形状不带时，更新已有行要保留库里原 url） */
  urlProvided: boolean;
}

/** url 字段校验：http(s) 地址 → 保留；空串/null/缺省 → null；其余（含非字符串）→ 非法。 */
function parseUrlField(raw: unknown): { ok: true; url: string | null } | { ok: false } {
  if (raw == null) return { ok: true, url: null };
  if (typeof raw !== 'string') return { ok: false };
  const s = raw.trim();
  if (!s) return { ok: true, url: null };
  try {
    const u = new URL(s);
    if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname) return { ok: true, url: s };
  } catch {
    /* 不是合法 URL，走非法分支 */
  }
  return { ok: false };
}

/** 整理入参；任何一条的 url 非法都整体判非法（badUrl=true），由 PUT 先返回 400 再落库 */
function cleanItems(items: unknown): { items: ParsedItem[]; badUrl: boolean } {
  if (!Array.isArray(items)) return { items: [], badUrl: false };
  const out: ParsedItem[] = [];
  for (const x of items) {
    if (!x || typeof x !== 'object') continue;
    const it = x as Record<string, unknown>;
    if (typeof it.id !== 'string' || typeof it.title !== 'string') continue;
    if (typeof it.category !== 'string' || !CATEGORIES.includes(it.category)) continue;
    if (typeof it.status !== 'string' || !STATUSES.includes(it.status)) continue;
    const url = parseUrlField(it.url);
    if (!url.ok) return { items: [], badUrl: true };
    out.push({
      id: it.id,
      title: it.title,
      category: it.category,
      status: it.status,
      poster: typeof it.poster === 'string' ? it.poster : null,
      note: typeof it.note === 'string' ? it.note : null,
      url: url.url,
      urlProvided: Object.prototype.hasOwnProperty.call(it, 'url'),
      source: typeof it.source === 'string' && SOURCES.includes(it.source) ? it.source : 'manual',
      createdAt: typeof it.createdAt === 'number' ? it.createdAt : Date.now(),
      updatedAt: typeof it.updatedAt === 'number' ? it.updatedAt : Date.now(),
    });
  }
  return { items: out, badUrl: false };
}

function toDTO(r: typeof watchItems.$inferSelect): WatchItemDTO {
  return {
    id: r.id,
    title: r.title,
    category: r.category,
    status: r.status,
    poster: r.poster,
    note: r.note,
    url: r.url ?? null,
    source: r.source,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export async function watchlistRoutes(app: FastifyInstance): Promise<void> {
  app.get('/watchlist', async (): Promise<{ items: WatchItemDTO[] }> => ({
    items: db
      .select()
      .from(watchItems)
      .all()
      .filter((r) => r.deletedAt == null)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(toDTO),
  }));

  app.put('/watchlist', async (req, reply) => {
    const body = (req.body ?? {}) as { items?: unknown };
    const { items: incoming, badUrl } = cleanItems(body.items);
    // url 非法：整个 PUT 拒绝，不落任何改动（与「先校验再写」一致）
    if (badUrl) return reply.code(400).send({ message: 'url 只能是 http(s) 地址' });
    const ts = Date.now();
    const incomingIds = new Set(incoming.map((i) => i.id));
    const existing = db.select().from(watchItems).all();

    for (const it of incoming) {
      const cur = existing.find((e) => e.id === it.id);
      if (cur) {
        db.update(watchItems)
          .set({
            title: it.title,
            category: it.category,
            status: it.status,
            poster: it.poster,
            note: it.note,
            // 旧形状（不带 url）更新已有行时保留库里原地址；显式空串/null 才清空
            ...(it.urlProvided ? { url: it.url } : {}),
            source: it.source,
            updatedAt: ts,
            deletedAt: null,
          })
          .where(eq(watchItems.id, it.id))
          .run();
      } else {
        // 保留客户端时间戳（全量替换时维持相对排序），缺省才用服务器时间
        db.insert(watchItems)
          .values({
            id: it.id,
            title: it.title,
            category: it.category,
            status: it.status,
            poster: it.poster,
            note: it.note,
            url: it.url,
            source: it.source,
            createdAt: it.createdAt || ts,
            updatedAt: it.updatedAt || ts,
          })
          .run();
      }
    }
    // 本次没出现的 → 软删墓碑
    for (const e of existing) {
      if (e.deletedAt == null && !incomingIds.has(e.id)) {
        db.update(watchItems).set({ deletedAt: ts, updatedAt: ts }).where(eq(watchItems.id, e.id)).run();
      }
    }
    return { ok: true };
  });
}
