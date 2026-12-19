import { request } from './conversations';

/**
 * 找片目录（M3 观影可用化）
 *
 * 后端 `GET /api/watch/catalog?q=&category=` 返回 `{items, total}`；
 * `GET /api/watch/catalog/:id` 直接返回单条 item（不包一层）。
 * 片源都是合法免费直链（CC-BY / Pexels License 等），前端只负责展示与直链播放。
 */
export interface WatchCatalogItem {
  id: string;
  title: string;
  titleEn?: string;
  description: string;
  /** 中文短标签：动画短片 / 电影预告 / 自然 / 城市 / 夜景 …（原样展示，原样回传筛选） */
  category: string;
  tags: string[];
  license: string;
  credit: string;
  /** 合法免费直链（http/https），直接喂给 <video src> */
  url: string;
  durationSec?: number;
  posterEmoji?: string;
}

export interface WatchCatalogQuery {
  q?: string;
  /** 精确匹配的 category；空 = 全部 */
  category?: string;
}

export const fetchWatchCatalog = (query: WatchCatalogQuery = {}) => {
  const qs = new URLSearchParams();
  const q = query.q?.trim();
  if (q) qs.set('q', q);
  if (query.category) qs.set('category', query.category);
  const suffix = qs.toString();
  return request<{ items: WatchCatalogItem[]; total: number }>(`/api/watch/catalog${suffix ? `?${suffix}` : ''}`);
};

/** 单条详情（404 → 抛「找不到这部片」）；找片列表已带全字段，这个留给万一要按 id 回查的场景 */
export const fetchWatchCatalogItem = (id: string) =>
  request<WatchCatalogItem>(`/api/watch/catalog/${encodeURIComponent(id)}`);
