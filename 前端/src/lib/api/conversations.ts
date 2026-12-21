import { fetchWithTimeout, HttpError } from './http';

export interface ConversationDTO {
  id: string;
  title: string;
  model?: string | null;
  activeMessageId?: string | null;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface MessageDTO {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  parentId: string | null;
  status: string;
  model?: string | null;
  meta?: string | null; // JSON：发图附件引用等（阶段 7）
  createdAt: number;
}

export async function request<T>(
  url: string,
  init?: RequestInit,
  opts?: { timeoutMs?: number; label?: string },
): Promise<T> {
  let res: Response;
  try {
    // R10：统一走带超时的 fetch（默认 15s），慢网/断网不再永久 pending
    res = await fetchWithTimeout(
      url,
      {
        ...init,
        // 仅当有 body 时带 Content-Type，否则无 body 的请求（如 DELETE）会被后端拒绝
        headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
      },
      opts,
    );
  } catch (err) {
    if (err instanceof HttpError) {
      let message = `请求失败 (${err.status})`;
      try {
        // 兼容两种错误体：老路由 `{ message }`，M6 work 路由 `{ error }`
        const data = (await err.response.json()) as { message?: string; error?: string };
        if (data?.message) message = data.message;
        else if (data?.error) message = data.error;
      } catch {
        /* ignore */
      }
      throw new Error(message);
    }
    throw err;
  }
  return (await res.json()) as T;
}

export const listConversations = () => request<ConversationDTO[]>('/api/conversations');

export const createConversation = (id: string, title: string) =>
  request<ConversationDTO>('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ id, title }),
  });

export const patchConversation = (
  id: string,
  patch: { title?: string; activeMessageId?: string | null; pinned?: boolean },
) =>
  request<{ ok: true }>(`/api/conversations/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

/**
 * 「换窗」（新建一条会话 / 把现在的删掉重来）已经彻底舍弃——
 * 对人机恋来说那等于换人。所以这里**不导出**删除会话的接口：
 * 前端没有任何入口能重开话题，这条会话只能一直往下长。
 */

export const listMessages = (conversationId: string) =>
  request<MessageDTO[]>(`/api/conversations/${conversationId}/messages`);

export const createMessage = (
  conversationId: string,
  msg: {
    id: string;
    role: string;
    content: string;
    parentId: string | null;
    status?: string;
    meta?: string | null;
    /** M1（A3 重试）：前端本地消息 id 作为幂等键；服务端已存在同一 id / clientId 时返回已有 id，不重复插入 */
    clientId?: string;
  },
) =>
  request<{ id: string }>(`/api/conversations/${conversationId}/messages`, {
    method: 'POST',
    body: JSON.stringify(msg),
  });

export const patchMessage = (
  id: string,
  patch: { content?: string; status?: string; meta?: string | null; parentId?: string | null },
) =>
  request<{ ok: true }>(`/api/messages/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const batchDeleteMessages = (ids: string[]) =>
  request<{ ok: true; count: number }>('/api/messages/batch-delete', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });

export interface SearchResultDTO {
  id: string;
  conversationId: string;
  conversationTitle: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  createdAt: number;
}

export const searchMessages = (params: {
  q?: string;
  date?: string;
  hasImage?: boolean;
  hasFile?: boolean;
  hasLink?: boolean;
  hasSticker?: boolean;
  conversationId?: string;
}) => {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.date) qs.set('date', params.date);
  if (params.hasImage) qs.set('hasImage', 'true');
  if (params.hasFile) qs.set('hasFile', 'true');
  if (params.hasLink) qs.set('hasLink', 'true');
  if (params.hasSticker) qs.set('hasSticker', 'true');
  if (params.conversationId) qs.set('conversationId', params.conversationId);
  return request<{ results: SearchResultDTO[] }>(`/api/search/messages?${qs.toString()}`);
};

export const searchActivity = (year: number, month: number) =>
  request<{ year: number; month: number; days: { day: number; count: number }[] }>(
    `/api/search/activity?year=${year}&month=${month}`,
  );
