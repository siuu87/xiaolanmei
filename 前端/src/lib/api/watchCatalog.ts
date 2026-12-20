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

/**
 * 联网找片源（M3+ 「片源可以让 char 上网去找」）
 *
 * 后端 `POST /api/watch/find-source`：Bing（百度兜底）搜片名 → 抽直链/正规平台播放页 → 逐条探测可达性
 * → 模型写一句中文 note。返回的候选全部 verified；总耗时 ≤15s，失败时仍是 200 + 中文 note
 * （`degraded:true` / `engine:'none'` / `noteSource:'template'`），前端不需要区分错误分支，直接展示即可。
 */
export type WatchSourceKind = 'mp4' | 'webm' | 'm3u8' | 'flv' | 'page';

export interface WatchSourceCandidate {
  title: string;
  url: string;
  kind: WatchSourceKind;
  /** 来源：内置片库 / 平台名（腾讯视频、爱奇艺…）/ 必应搜索 / 百度搜索 */
  source: string;
  /** 已实测可达（HEAD/Range 探测通过） */
  verified: boolean;
  /** 是否可直接喂给 <video src>（仅 mp4/webm 直链为 true；播放页/流媒体为 false） */
  inline: boolean;
}

export interface WatchSourceResult {
  /** 用户原话 */
  query: string;
  /** 从原话里抽出的片名（《》优先） */
  title: string;
  candidates: WatchSourceCandidate[];
  /** 中文说明：模型写的一句推荐语，或模板兜底 */
  note: string;
  noteSource: 'model' | 'template';
  model: string | null;
  engine: 'bing' | 'baidu' | 'none';
  /** 联网搜索不可用（api 站子没配 / 出口受限 / 搜索被拦）→ 仅剩内置片库候选 */
  degraded: boolean;
  elapsedMs: number;
}

/** 联网找片源：输入用户原话（也接受纯片名），返回可达候选 + 中文说明；超过 ~15s 后端会自己降级返回 */
export const findWatchSource = (query: string) =>
  request<WatchSourceResult>('/api/watch/find-source', {
    method: 'POST',
    body: JSON.stringify({ query }),
  });
