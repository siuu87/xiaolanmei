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
