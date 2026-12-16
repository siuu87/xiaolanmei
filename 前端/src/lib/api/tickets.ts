import { request } from './conversations';

/** 剧目票：一张票 = 一个剧目（票夹 / 纪念票根） */
export interface TicketDTO {
  id: string;
  /** 剧目名：票面那行衬线大字 */
  title: string;
  /** 票号 NO. ___ */
  no: string;
  /** PARTY A · AI 的名字（参演人） */
  charName: string;
  /** PARTY B · 我的名字（参演人） */
  userName: string;
  charIdentity: string;
  userIdentity: string;
  /** 世界观：印在右侧白色票根上 */
  worldview: string;
  /** 分类：票根第二行，可点进去按世界观/分类再分 */
  category: string;
  /** 导入的一大段提示词原文 */
  rawPrompt: string;
  /** 本剧目要用到的世界书条目 id（style_rules） */
  worldbookIds: string[];
  /** 最近一次定稿时间；null = 未定稿 */
  finalizedAt: number | null;
  /** 定稿摘要（最高优先级 canon） */
  finalizedSummary: string;
  /** 定稿版本（只增不减） */
  finalizeVersion: number;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export type TicketInput = Partial<
  Pick<
    TicketDTO,
    | 'title'
    | 'no'
    | 'charName'
    | 'userName'
    | 'charIdentity'
    | 'userIdentity'
    | 'worldview'
    | 'category'
    | 'rawPrompt'
    | 'worldbookIds'
    | 'sortOrder'
  >
>;

export interface TicketFields {
  title?: string;
  charIdentity?: string;
  userIdentity?: string;
  worldview?: string;
  category?: string;
  worldbookIds?: string[];
}

export interface ParseResult {
  fields: TicketFields;
  /** model = 模型拆（缺的本地补）｜local = 模型不通、按小标题拆｜none = 什么都没认出来 */
  source: 'model' | 'local' | 'none';
  note: string;
}

export interface TicketMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

/** 戏外邀请（预留票根）：不进剧目聊天，不占 80 条 */
export interface TicketInvitation {
  id: string;
  title: string;
  worldview: string;
  category: string;
  charName: string;
  userName: string;
  charIdentity: string;
  userIdentity: string;
  opening: string;
  hook: string;
  reason: string;
  status: 'pending' | 'accepted' | 'declined' | 'swapped';
  source: 'ai' | 'page';
  swapCount: number;
  ticketId: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface TicketInvitationInput {
  title?: string;
  worldview?: string;
  category?: string;
  charName?: string;
  userName?: string;
  charIdentity?: string;
  userIdentity?: string;
  opening?: string;
  hook?: string;
  reason?: string;
}

/** 定稿时写回的字段（不含参演人，改参演人仍走详情页/定稿面板） */
export interface FinalizeFields {
  title: string;
  worldview: string;
  category: string;
  charIdentity: string;
  userIdentity: string;
}

export interface FinalizeProposal {
  fields: FinalizeFields;
  summary: string;
  sourceCount: number;
  truncated: boolean;
  fallback: boolean;
  note?: string;
  changedKeys: string[];
}

export const listTickets = () => request<TicketDTO[]>('/api/tickets');

export const getTicket = (id: string) => request<TicketDTO>(`/api/tickets/${id}`);

export const createTicket = (input: TicketInput) =>
  request<{ id: string; createdAt: number }>('/api/tickets', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const patchTicket = (id: string, patch: TicketInput) =>
  request<{ ok: true }>(`/api/tickets/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const deleteTicket = (id: string) =>
  request<{ ok: true }>(`/api/tickets/${id}`, { method: 'DELETE' });

/** 一键填写：把一整段提示词拆成结构化字段 */
export const parseTicketPrompt = (text: string) =>
  request<ParseResult>('/api/tickets/parse', { method: 'POST', body: JSON.stringify({ text }) });

export const listTicketMessages = (id: string) =>
  request<TicketMessage[]>(`/api/tickets/${id}/messages`);

export const postTicketMessage = (id: string, role: 'user' | 'assistant', content: string) =>
  request<{ id: string; createdAt: number }>(`/api/tickets/${id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ role, content }),
  });

export const clearTicketMessages = (id: string) =>
  request<{ ok: true }>(`/api/tickets/${id}/messages`, { method: 'DELETE' });

/* ------------------------- 戏外邀请 ------------------------- */

export const getPendingInvitation = () =>
  request<{ pending: TicketInvitation | null }>('/api/tickets/invitations');

export const createInvitation = (input: TicketInvitationInput = {}) =>
  request<{ invitation: TicketInvitation }>('/api/tickets/invitations', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const acceptInvitation = (id: string) =>
  request<{ ok: true; ticketId: string }>(`/api/tickets/invitations/${id}/accept`, { method: 'POST' });

export const declineInvitation = (id: string) =>
  request<{ ok: true }>(`/api/tickets/invitations/${id}/decline`, { method: 'POST' });

export const regenerateInvitation = (id: string, input: TicketInvitationInput = {}) =>
  request<{ invitation: TicketInvitation }>(`/api/tickets/invitations/${id}/regenerate`, {
    method: 'POST',
    body: JSON.stringify(input),
  });

/* ------------------------- 聊天内定稿 ------------------------- */

export const proposeFinalize = (id: string) =>
  request<FinalizeProposal>(`/api/tickets/${id}/finalize/propose`, { method: 'POST' });

export const applyFinalize = (
  id: string,
  body: { fields: FinalizeFields; summary: string; sourceCount?: number },
) =>
  request<{ ok: true; version: number; ticket: TicketDTO }>(`/api/tickets/${id}/finalize`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const undoFinalize = (id: string) =>
  request<{ ok: true; ticket: TicketDTO }>(`/api/tickets/${id}/finalize/undo`, { method: 'POST' });
