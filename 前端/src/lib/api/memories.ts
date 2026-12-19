import { request } from './conversations';

/** anchor = OB 记忆锚点（「白起的内心」面板里的第一种卡片），其它三种是原来的分类 */
export type MemoryCategory = 'fact' | 'event' | 'relation' | 'anchor';

/**
 * 记忆来源：
 * - `manual` 手动   - `model` 自动提炼   - `ticket` 对戏   - `theater` 小剧场
 * - `project` 项目   - 其余字符串（后端未来新增的来源）原样透传
 */
export type MemorySource = 'manual' | 'model' | 'ticket' | 'theater' | 'project' | (string & {});

export interface MemoryDTO {
  id: string;
  category: MemoryCategory;
  content: string;
  source: MemorySource;
  relatedEntity: string | null;
  importance: number;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

/** 导出/导入用的记忆条目（不含 id/时间戳，导入时由后端重新生成） */
export interface MemoryExportItem {
  category: MemoryCategory;
  content: string;
  source: MemorySource;
  importance: number;
  relatedEntity: string | null;
  active: boolean;
  createdAt: number;
}

export interface SummaryDTO {
  id: string;
  conversationId: string;
  fromMessageId: string | null;
  toMessageId: string | null;
  content: string;
  model: string | null;
  createdAt: number;
}

/**
 * 记忆列表。**不传参数时行为与改造前完全一致**（重要度倒序、只给未删除的）；
 * `q` / `category` / `sort='time'` 是「白起的内心」面板做检索用的。
 */
export const listMemories = (opts?: {
  q?: string;
  category?: MemoryCategory | 'all';
  active?: boolean;
  sort?: 'importance' | 'time';
  /** 单一来源筛选（如 `ticket` / `theater`） */
  source?: string;
  /** 多来源筛选（逗号分隔；如 `['ticket', 'theater']`） */
  sources?: string[];
  /** 创建时间下界（毫秒时间戳，含） */
  from?: number;
  /** 创建时间上界（毫秒时间戳，含） */
  to?: number;
}) => {
  const params = new URLSearchParams();
  if (opts?.q?.trim()) params.set('q', opts.q.trim());
  if (opts?.category && opts.category !== 'all') params.set('category', opts.category);
  if (opts?.active !== undefined) params.set('active', opts.active ? '1' : '0');
  if (opts?.sort === 'time') params.set('sort', 'time');
  if (opts?.source?.trim()) params.set('source', opts.source.trim());
  if (opts?.sources?.length) params.set('sources', opts.sources.join(','));
  if (opts?.from !== undefined) params.set('from', String(opts.from));
  if (opts?.to !== undefined) params.set('to', String(opts.to));
  const qs = params.toString();
  return request<MemoryDTO[]>(`/api/memories${qs ? `?${qs}` : ''}`);
};

export const createMemory = (input: {
  category: MemoryCategory;
  content: string;
  importance?: number;
  relatedEntity?: string | null;
}) =>
  request<{ id: string }>('/api/memories', {
    method: 'POST',
    body: JSON.stringify({ ...input, source: 'manual' }),
  });

export const patchMemory = (
  id: string,
  patch: Partial<{
    category: MemoryCategory;
    content: string;
    importance: number;
    relatedEntity: string | null;
    active: boolean;
  }>,
) => request<{ ok: true }>(`/api/memories/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const deleteMemory = (id: string) =>
  request<{ ok: true }>(`/api/memories/${id}`, { method: 'DELETE' });

/** 导出全部未删除记忆（GET /api/memories/export） */
export const exportMemories = () =>
  request<{ version: number; exportedAt: number; memories: MemoryExportItem[] }>(
    '/api/memories/export',
  );

/** 批量导入记忆（POST /api/memories/import）；重复的条目由后端跳过并计入 skipped */
export const importMemories = (items: MemoryExportItem[]) =>
  request<{ imported: number; skipped: number }>('/api/memories/import', {
    method: 'POST',
    body: JSON.stringify({ memories: items }),
  });

export const extractMemories = (text: string) =>
  request<{ created: { id: string; category: string; content: string }[]; disabled?: boolean }>(
    '/api/memories/extract',
    { method: 'POST', body: JSON.stringify({ text }) },
  );

export const listSummaries = (conversationId?: string) =>
  request<SummaryDTO[]>(
    `/api/summaries${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ''}`,
  );

export const generateSummary = (
  conversationId: string,
  fromMessageId?: string,
  toMessageId?: string,
) =>
  request<{ id: string; content: string; createdAt: number }>('/api/summaries/generate', {
    method: 'POST',
    body: JSON.stringify({ conversationId, fromMessageId, toMessageId }),
  });

export const deleteSummary = (id: string) =>
  request<{ ok: true }>(`/api/summaries/${id}`, { method: 'DELETE' });
