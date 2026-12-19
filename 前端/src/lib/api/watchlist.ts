import { request } from './conversations';
import type { WatchItem } from '@/features/sky/watchListStore';

export type { WatchItem };

/**
 * 片单（M3：条目可带 `url` 片源直链）。
 * GET 返回 `{items}`，旧数据 `url` 为 null；PUT 全量替换，`url` 传 http(s) / 空串 / null / 不传都行（都存 null），
 * 非法（非 http(s)）后端 400 且整个 PUT 不落任何改动。
 */
export const getWatchlist = () => request<{ items: WatchItem[] }>('/api/watchlist');

/** 整体替换（PUT 全量；本次没出现的条目会在后端打软删墓碑） */
export const putWatchlist = (items: WatchItem[]) =>
  request<{ ok: true }>('/api/watchlist', {
    method: 'PUT',
    body: JSON.stringify({ items }),
  });
