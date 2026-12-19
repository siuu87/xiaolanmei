import type { FastifyInstance } from 'fastify';
import { WATCH_CATALOG, findCatalogItem, searchCatalog, type WatchCatalogItem } from '../watch/catalog.js';

/**
 * 找片目录（M3 观影可用化，2026-12-17）。
 *
 * - `GET /watch/catalog?q=&category=` → `{ items, total }`；q 对标题/英文名/简介/标签/分类
 *   做小写分词匹配（多词 AND），category 精确匹配中文短标签；两个都空 = 全量目录。
 * - `GET /watch/catalog/:id` → 单条目录条目（**不包一层**，与前端 `fetchWatchCatalogItem` 对齐）；
 *   找不到 404 `{ message: '找不到这部片' }`。
 *
 * 目录是写死的静态数据（见 `src/watch/catalog.ts`），不读库、不联网，因此无需鉴权/限流。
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
}

/** 目录总条数（测试/排查用） */
export const WATCH_CATALOG_TOTAL = WATCH_CATALOG.length;
