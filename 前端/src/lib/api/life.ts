import { request } from './conversations';

/** 生活记录（Kitory 式记录层）：此刻 / 账本 / 习惯 / 目标 / 专注 / 健康 / 待办建议 */
export type LifeKind = 'quick' | 'ledger' | 'budget' | 'habit' | 'habit_log' | 'goal' | 'focus' | 'health' | 'todo';

export interface LifeRecord {
  id: string;
  kind: LifeKind;
  title: string;
  note: string;
  date: string;
  time: string;
  amount: number | null;
  category: string;
  status: string;
  meta: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface LifeRecordInput {
  id?: string;
  kind: LifeKind;
  title: string;
  note?: string;
  date?: string;
  time?: string;
  amount?: number | null;
  category?: string;
  status?: string;
  meta?: Record<string, unknown>;
}

export interface ParsedLifeItem {
  kind: 'quick' | 'ledger' | 'health' | 'todo' | 'focus';
  title: string;
  note?: string;
  date: string;
  time?: string;
  amount?: number;
  category?: string;
  unit?: string;
  status?: string;
}

export const listLife = (params: { kind?: string; from?: string; to?: string; limit?: number } = {}) => {
  const q = new URLSearchParams();
  if (params.kind) q.set('kind', params.kind);
  if (params.from) q.set('from', params.from);
  if (params.to) q.set('to', params.to);
  if (params.limit) q.set('limit', String(params.limit));
  return request<LifeRecord[]>(`/api/life${q.size ? `?${q}` : ''}`);
};

export const createLife = (record: LifeRecordInput) =>
  request<{ id: string; createdAt: number }>('/api/life', {
    method: 'POST',
    body: JSON.stringify(record),
  });

export const patchLife = (id: string, patch: Partial<LifeRecordInput>) =>
  request<{ ok: true }>(`/api/life/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const deleteLife = (id: string) =>
  request<{ ok: true }>(`/api/life/${id}`, { method: 'DELETE' });

export const parseLife = (text: string) =>
  request<{ items: ParsedLifeItem[]; via: 'ai' | 'fallback' }>('/api/life/parse', {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
