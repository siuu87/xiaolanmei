import type { FastifyInstance } from 'fastify';
import { WATCH_CATALOG, findCatalogItem, searchCatalog, type WatchCatalogItem } from '../watch/catalog.js';
import { findWatchSource } from '../watch/findSource.js';

/**
 * 找片目录（M3 观影可用化，2026-12-17）+ 联网找片源（M24，2026-12-20）。
 *
 * - `GET /watch/catalog?q=&category=` → `{ items, total }`；q 对标题/英文名/简介/标签/分类
 *   做小写分词匹配（多词 AND），category 精确匹配中文短标签；两个都空 = 全量目录。
 * - `GET /watch/catalog/:id` → 单条目录条目（**不包一层**，与前端 `fetchWatchCatalogItem` 对齐）；
 *   找不到 404 `{ message: '找不到这部片' }`。
 * - `POST /watch/find-source` `{ query }` → 联网找片源（见 `src/watch/findSource.ts`）：
 *   内置片库 + 真实搜索（必应主/百度兜底）+ 逐条实测探测 + 中文说明 note。搜索不可用时
 *   仍返回 200（`engine:'none'`、`degraded:true` + 中文 note），不挂起；`query` 为空 400。
 *
 * 目录是写死的静态数据（见 `src/watch/catalog.ts`），不读库、不联网，因此无需鉴权/限流；
 * 找片源会联网（搜索 + 探测）并调一次模型写说明，超时与降级都在 findSource 内兜住。
 */
export async function watchCatalogRoutes(app: FastifyInstance): Promise<void> {
  app.get('/watch/catalog', async (req): Promise<{ items: WatchCatalogItem[]; total: number }> => {
    const { q, category } = (req.query ?? {}) as { q?: unknown; category?: unknown };
    const items = searchCatalog(q, category);
    return { items, total: items.length };
  });

  app.get('/watch/catalog/:id', async (req, reply) => {
    const { id } = req.params as { id?: string };
    const item = id ? findCatalogItem(id) : null;
    if (!item) {
      reply.code(404).send({ message: '找不到这部片' });
      return;
    }
    // 直接回条目本身（不是 { item }）——前端 fetchWatchCatalogItem 就是按单条解析的。
    reply.send(item);
  });

  app.post('/watch/find-source', async (req, reply) => {
    const body = (req.body ?? {}) as { query?: unknown };
    const raw = typeof body.query === 'string' ? body.query.trim() : '';
    if (!raw) {
      reply.code(400).send({ error: 'query_required', message: '请告诉我想找哪部片' });
      return;
    }
    if (raw.length > 200) {
      reply.code(400).send({ error: 'query_too_long', message: '片名太长了，短一点再试' });
      return;
    }
    // 任何内部异常都兜成 200 + 中文说明：找片源失败不该让聊天/观影页报错挂起。
    try {
      return await findWatchSource(raw);
    } catch {
      return {
        query: raw,
        title: raw.slice(0, 40),
        candidates: [],
        note: '这次联网找片源没成功（服务内部出了点小状况），稍后再让我试一次吧。',
        noteSource: 'template',
        model: null,
        engine: 'none',
        degraded: true,
        elapsedMs: 0,
      };
    }
  });
}

/** 目录总条数（测试/排查用） */
export const WATCH_CATALOG_TOTAL = WATCH_CATALOG.length;
