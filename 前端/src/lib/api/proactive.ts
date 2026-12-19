import { request } from './conversations';

/**
 * M8 「TA 主动找我」设置 / 最近主动事件 API（契约见 .workbuddy/m-audit/m8-automation-contract.md §4.3 / §6.1）。
 * 路由统一挂 `/api/proactive` 与 `/api/proactive/controls` 等。
 */

export type ProactiveKind = 'call' | 'gift' | 'task' | 'ticket' | 'timer';

export interface ProactiveControls {
  enabled: boolean;
  call: boolean;
  gift: boolean;
  task: boolean;
  ticket: boolean;
  timer: boolean;
}

export interface ProactiveEvent {
  id: string;
  type: ProactiveKind;
  title: string;
  detail: string;
  readAt: number | null;
  createdAt: number;
  unread: boolean;
}

export interface ProactiveState {
  controls: ProactiveControls;
  muteUntil: number | null;
  ticketMuteUntil: number | null;
  /** 生效值原串，如 '23:30-8:00' 或 'off' */
  quietWindow: string;
  quietLabel: string;
  mutedToday: boolean;
  ticketMuted: boolean;
  events: ProactiveEvent[];
}

export const getProactive = () => request<ProactiveState>('/api/proactive');

export const putProactiveControls = (patch: Partial<ProactiveControls>) =>
  request<{ controls: ProactiveControls }>('/api/proactive/controls', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });

export const clearMute = (kind: 'today' | 'ticket' | 'all' = 'all') =>
  request<{ muteUntil: number | null; ticketMuteUntil: number | null }>('/api/proactive/clear-mute', {
    method: 'POST',
    body: JSON.stringify({ kind }),
  });

export const markProactiveRead = (ids?: string[]) =>
  request<{ ok: true; updated: number }>('/api/proactive/events/read', {
    method: 'POST',
    body: JSON.stringify(ids && ids.length ? { ids } : {}),
  });
