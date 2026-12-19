import { request } from './conversations';

/**
 * TA 陪看（M3 观影可用化）
 *
 * 一段「一起看」= 一个 sessionKey：`watch-${itemId || title}-${YYYY-MM-DD}`。
 * 后端把开场白 / 聊天 / 短评都落在 watch_companion_messages 表，按 sessionKey 拉历史。
 * 模型不在时 opening/chat/review 一律 503 `{error:'模型不在，先没法陪你聊', message}`（request 会把 message 抛成 Error）。
 */
export type CompanionRole = 'user' | 'assistant';
export type CompanionKind = 'open' | 'chat' | 'review';

export interface CompanionMessage {
  id: string;
  sessionKey: string;
  title: string;
  itemId: string | null;
  timeSec: number;
  role: CompanionRole;
  content: string;
  kind: CompanionKind;
  createdAt: number;
}

export interface CompanionOpeningResult {
  reply: CompanionMessage;
  /** true = 这个 session 已有开场白，原样返回（opening 幂等） */
  reused: boolean;
}

export interface CompanionChatResult {
  userMessage: CompanionMessage;
  reply: CompanionMessage;
}

export interface CompanionReviewResult {
  reply: CompanionMessage;
  /** 短评文本（= reply.content） */
  review: string;
}

/** `watch-${itemId || title}-${YYYY-MM-DD}`（本地日期） */
export function watchSessionKey(itemId: string | null | undefined, title: string, now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  return `watch-${itemId || title}-${day}`;
}

/** 历史消息（升序；sessionKey 必填） */
export const listCompanionMessages = (sessionKey: string, limit = 100) => {
  const qs = new URLSearchParams();
  qs.set('sessionKey', sessionKey);
  if (limit) qs.set('limit', String(limit));
  return request<{ messages: CompanionMessage[] }>(`/api/watch/companion/messages?${qs.toString()}`);
};

/** 开播开场白：同 session 幂等（已有 kind='open' → reused:true） */
export const companionOpening = (input: {
  sessionKey: string;
  title: string;
  itemId?: string | null;
  timeSec?: number;
  description?: string;
}) =>
  request<CompanionOpeningResult>('/api/watch/companion/opening', {
    method: 'POST',
    body: JSON.stringify(input),
  });

/** 跟 TA 说一句：先落 user 行，再回落 reply */
export const companionChat = (input: {
  sessionKey: string;
  title: string;
  itemId?: string | null;
  timeSec?: number;
  text: string;
}) =>
  request<CompanionChatResult>('/api/watch/companion/chat', {
    method: 'POST',
    body: JSON.stringify(input),
  });

/** 看完了说两句 → 白起口吻短评；text 是用户可选的观后感 */
export const companionReview = (input: {
  sessionKey: string;
  title: string;
  itemId?: string | null;
  text?: string;
}) =>
  request<CompanionReviewResult>('/api/watch/companion/review', {
    method: 'POST',
    body: JSON.stringify(input),
  });
