import { request } from './conversations';

/**
 * M8 定时任务 API（契约见 .workbuddy/m-audit/m8-automation-contract.md §4.2 / §6.1）。
 * 路由统一挂 `/api/automations`；错误体 `{ error: string }`，request 会抛 Error(message)。
 */

export type AutomationKind = 'todo_summary' | 'weekly_report' | 'weather' | 'custom';
export type AutomationFreq = 'daily' | 'weekly';
export type AutomationLastStatus = 'ok' | 'error' | 'skipped';

export interface Automation {
  id: string;
  title: string;
  kind: AutomationKind;
  prompt: string;
  freq: AutomationFreq;
  /** 'HH:MM' 24h */
  time: string;
  /** 0=周日 … 6=周六；daily 为 null */
  weekday: number | null;
  enabled: boolean;
  lastRunAt: number | null;
  lastStatus: AutomationLastStatus | null;
  lastResult: string | null;
  lastError: string | null;
  nextRunAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface AutomationInput {
  title: string;
  kind: AutomationKind;
  prompt?: string;
  freq: AutomationFreq;
  time: string;
  weekday?: number | null;
  enabled?: boolean;
}

export type AutomationPatch = Partial<AutomationInput>;

export const listAutomations = () => request<{ items: Automation[] }>('/api/automations');

export const createAutomation = (input: AutomationInput) =>
  request<{ automation: Automation }>('/api/automations', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const patchAutomation = (id: string, patch: AutomationPatch) =>
  request<{ automation: Automation }>(`/api/automations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const deleteAutomation = (id: string) =>
  request<{ ok: boolean }>(`/api/automations/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const runAutomation = (id: string) =>
  request<{ automation: Automation }>(`/api/automations/${encodeURIComponent(id)}/run`, {
    method: 'POST',
  });
