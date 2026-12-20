import { request } from './conversations';

/**
 * 开源项目关注清单（工作台 → 开源）。
 *
 * 2026-10-18 改版：**清单里只放用户自己加的项目**（后端不再自动扫依赖）。
 * 2026-12-20：加 `kind`（imported 已接入 / skill 技能·提示词 / reference 参考资料），
 * 用来把「导入过的 GitHub 内容」汇总到一处并按类别展示；LoveNest 这类技能仓库
 * 也走同一份清单与更新检查。
 * 「检查更新」按钮 = 后端去 GitHub 拉每个项目的最新 release，比已知版本新就标红。
 * 这是**只读的更新检查**，不会动本地依赖。
 */

/** 清单分类：imported=已接入（代码/服务来自该仓库）；skill=技能/提示词；reference=参考资料 */
export type OpenSourceKind = 'imported' | 'skill' | 'reference';

export interface OpenSourceProjectDTO {
  id: string;
  owner: string;
  repo: string;
  repoUrl: string;
  name: string;
  note: string | null;
  kind: OpenSourceKind | null;
  description: string | null;
  stars: number | null;
  language: string | null;
  homepage: string | null;
  latestVersion: string | null;
  latestPublishedAt: number | null;
  seenVersion: string | null;
  lastCheckedAt: number | null;
  hasUpdate: boolean;
  checkError: string | null;
  sortOrder: number;
  createdAt: number;
}

/** 一次自动检查里单个项目的结果（「技能 · 提示词」分组每 15 天自动查一次） */
export interface OpenSourceAutoItem {
  id: string;
  name: string;
  beforeVersion: string | null;
  afterVersion: string | null;
  hasUpdate: boolean;
  hasNewRelease: boolean;
  error: string | null;
}

/** 自动检查状态：周期天数 + 上次/下次时间（nextRunAt 已到点但还没跑时 ≤ 现在） */
export interface OpenSourceAutoInfo {
  intervalDays: number;
  lastRunAt: number | null;
  nextRunAt: number;
  lastItems: OpenSourceAutoItem[];
  lastFailed: { id: string; name: string; error: string }[];
}

export interface OpenSourceSummary {
  total: number;
  updates: number;
  checkedAt: number | null;
  /** 「技能 · 提示词」分组每 15 天自动检查一次（2026-12-20） */
  autoCheck?: OpenSourceAutoInfo;
}

export interface OpenSourceListResponse {
  items: OpenSourceProjectDTO[];
  summary: OpenSourceSummary;
}

export interface RefreshResult {
  updated: number;
  failed: { id: string; name: string; error: string }[];
  checkedAt: number;
}

export const listOpenSource = () => request<OpenSourceListResponse>('/api/open-source');

export const addOpenSource = (repoUrl: string, note?: string, kind?: OpenSourceKind | null) =>
  request<{ id: string }>('/api/open-source', {
    method: 'POST',
    body: JSON.stringify({ repoUrl, note, kind: kind ?? null }),
  });

export const patchOpenSource = (
  id: string,
  patch: { note?: string; name?: string; kind?: OpenSourceKind | null },
) =>
  request<{ ok: true }>(`/api/open-source/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const removeOpenSource = (id: string) =>
  request<{ ok: true }>(`/api/open-source/${id}`, { method: 'DELETE' });

/** 点「知道了」：把当前最新版本记为已知，红点熄灭 */
export const ackOpenSource = (id: string) =>
  request<{ ok: true }>(`/api/open-source/${id}/ack`, { method: 'POST' });

/** 检查更新：不给 id = 全部刷新；给了就只刷这一个 */
export const refreshOpenSource = (id?: string) =>
  request<RefreshResult>('/api/open-source/refresh', {
    method: 'POST',
    body: JSON.stringify(id ? { id } : {}),
  });
