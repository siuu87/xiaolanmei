import { request } from './conversations';

/** 夜航船 v4：两种票共用一套票面——roleplay = 对戏（默认）；side = 小剧场（聊天里发 $ 指令生成） */
export type TicketMode = 'roleplay' | 'side';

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
  /** 玩法：对戏 / 小剧场 */
  mode: TicketMode;
  /** 一句话（印在票上，标题下方那行小字） */
  hook: string;
  /** 世界观 / 背景（对戏用） */
  world: string;
  /** 前情提要（对戏用；可按剧情总结） */
  recap: string;
  /** 小剧场：指令原文 */
  content: string;
  /** 小剧场：生成的正文（全文） */
  story: string;
  /** 世界观 / 背景是不是 AI 补全的（页面上标「AI 补全」） */
  worldAuto: boolean;
  /** 开船时间；null = 待开船（旧票迁移时：聊过的视为已开船） */
  openedAt: number | null;
  /** 小剧场生成时间；null = 还没生成 */
  generatedAt: number | null;
  /** 关联的长期记忆 id；null = 还没进记忆 */
  memoryId: string | null;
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
  /** M9：最近一次定稿依据的聊天条数（旧接口可能缺省，前端按 0 兜底） */
  finalizedSourceCount?: number;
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
    | 'mode'
    | 'hook'
    | 'world'
    | 'recap'
    | 'content'
    | 'worldAuto'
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

/** 票聊消息的一次「重写」版本（M4 A1）：旧版全量保留，可 ‹ n/m › 翻回 */
export interface TicketMessageVersion {
  content: string;
  ticket?: TicketCard;
  /** 这一版里助手发的表情包（R9）：内置 emoji 本身，或自定义表情包 name */
  stickers?: string[];
}

export interface TicketMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** 挂在这条消息上的票卡（聊天里 $ 指令生成的小剧场）；M4 起还带重写版本 */
  meta?: {
    ticket?: TicketCard;
    /** 重写产生的全部版本（含当前版），rewriteIndex 指向当前版 */
    rewrites?: TicketMessageVersion[];
    rewriteIndex?: number;
    /** 这条消息里助手发的表情包（R9）：内置 emoji 本身，或自定义表情包 name */
    stickers?: string[];
  } | null;
  createdAt: number;
}

/** 聊天里递到手里的那张票（SSE ticket_sent / 消息 meta 里挂的紧凑票卡，不含正文全文） */
export interface TicketCard {
  ticketId: string;
  title: string;
  no: string;
  mode: TicketMode;
  charName: string;
  userName: string;
  worldview: string;
  category: string;
  hook: string;
  /** 小剧场：正文字数（约值） */
  storyChars?: number;
  generatedAt?: number | null;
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
  /** 玩法：对戏 / 小剧场（v4） */
  mode: TicketMode;
  /** 小剧场：指令 */
  content: string;
  /** 世界观 / 背景 */
  world: string;
  /** 前情提要 */
  recap: string;
  /** 世界观 / 背景是否 AI 补全 */
  worldAuto: boolean;
  status: 'pending' | 'accepted' | 'declined' | 'swapped';
  source: 'ai' | 'page';
  swapCount: number;
  ticketId: string | null;
  /** 这张船票是从哪个剧目聊天里递出来的（回去跟 TA 说就回这个聊天；没有就回主聊天） */
  sourceTicketId: string | null;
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
  mode?: TicketMode;
  content?: string;
  world?: string;
  recap?: string;
  worldAuto?: boolean;
}

/** 新建/编辑票时「AI 代填 / 按剧情总结」请求体 */
export interface TicketAssistInput {
  /** 要补哪一格：world = 世界观/背景；recap = 前情提要 */
  field: 'world' | 'recap';
  /** 已有的票（开船后 / 编辑态）；新建时可不传 */
  ticketId?: string;
  /** 待回应的邀请（邀请内页里点 AI 代填 / 按剧情总结） */
  invitationId?: string;
  /** 主聊天会话 id（上下文来源；不传则由后端取最近活跃会话） */
  chatId?: string;
  /** 新建弹层里还没存盘的草稿（用来喂上下文） */
  draft?: {
    title?: string;
    hook?: string;
    charName?: string;
    userName?: string;
    world?: string;
    recap?: string;
    content?: string;
  };
  /** 用户已经写了草稿时，让 AI 在草稿上整理/续写而不是重写 */
  existing?: string;
}

export interface TicketAssistResult {
  text: string;
  /** model = 模型生成；fallback = 模型不通时的本地兜底；none = 什么都没得到 */
  source: 'model' | 'fallback' | 'none';
  note?: string;
}

export interface TicketOpenResult {
  ticket: TicketDTO;
  /** 这次开船自动补了哪几格（没补就是 false） */
  filled: { world: boolean; recap: boolean };
  /** 是否真的新开了一次船（之前 openedAt 为空） */
  firstOpen: boolean;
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
  /** M9：本次整理的时间戳（旧接口可能缺省，前端按当前时间兜底） */
  sourceAt: number;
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

/**
 * 发一条票聊消息。`clientId`（M4 A3 幂等）：同票同 clientId 已存在时后端返回已有行，
 * 前端重试同一句不会落两条；用乐观消息 id 当 clientId。
 */
export const postTicketMessage = (
  id: string,
  role: 'user' | 'assistant',
  content: string,
  clientId?: string,
) =>
  request<{ id: string; createdAt: number }>(`/api/tickets/${id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ role, content, ...(clientId ? { clientId } : {}) }),
  });

/** 带票卡 meta 的落库（剧目聊天里 $ 指令写完后：短话 + 票卡） */
export const postTicketMessageWithMeta = (
  id: string,
  role: 'user' | 'assistant',
  content: string,
  meta: TicketMessage['meta'],
  clientId?: string,
) =>
  request<{ id: string; createdAt: number }>(`/api/tickets/${id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ role, content, meta, ...(clientId ? { clientId } : {}) }),
  });

/** M4 A1 重写 / 版本切换：原地改一条票聊消息的正文与 meta（不新增消息） */
export const patchTicketMessage = (
  id: string,
  msgId: string,
  patch: { content?: string; meta?: TicketMessage['meta'] },
) =>
  request<{ ok: true }>(`/api/tickets/${id}/messages/${msgId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

/** M4 A5 删除：`after=false` 只删这一条；`after=true` 删这条及之后 */
export const deleteTicketMessage = (id: string, msgId: string, after = false) =>
  request<{ ok: true }>(
    `/api/tickets/${id}/messages/${msgId}${after ? '?after=1' : ''}`,
    { method: 'DELETE' },
  );

export const clearTicketMessages = (id: string) =>
  request<{ ok: true }>(`/api/tickets/${id}/messages`, { method: 'DELETE' });

/* ------------------------- 夜航船 v4：AI 代填 / 开船 / 生成小剧场 ------------------------- */

/** AI 代填（世界观/背景）或按剧情总结（前情提要）；只返回文字，不写库（保存走 patchTicket / patchInvitation） */
export const assistTicketField = (input: TicketAssistInput, signal?: AbortSignal) =>
  request<TicketAssistResult>('/api/tickets/assist', {
    method: 'POST',
    body: JSON.stringify(input),
    signal,
  });

/** 开船（幂等）：对戏票第一次开船时补空的世界观/前情提要、写进记忆；待回应邀请先 accept 再开 */
export const openTicket = (id: string, body: { chatId?: string; signal?: AbortSignal } = {}) =>
  request<TicketOpenResult>(`/api/tickets/${id}/open`, {
    method: 'POST',
    body: JSON.stringify({ chatId: body.chatId }),
    signal: body.signal,
  });

/** 生成 / 重新生成小剧场正文（side 票）：写 story、生成时间、记忆；返回最新票 */
export const generateTicket = (id: string, body: { chatId?: string; signal?: AbortSignal } = {}) =>
  request<{ ticket: TicketDTO }>(`/api/tickets/${id}/generate`, {
    method: 'POST',
    body: JSON.stringify({ chatId: body.chatId }),
    signal: body.signal,
  });

/* ------------------------- 戏外邀请 ------------------------- */

export const getPendingInvitation = () =>
  request<{ pending: TicketInvitation | null }>('/api/tickets/invitations');

export const getInvitation = (id: string) =>
  request<{ invitation: TicketInvitation }>(`/api/tickets/invitations/${encodeURIComponent(id)}`);

/** 改一张还没处理的船票：只传要改的字段；已处理（accept/decline/swap 之后）后端会回 409 */
export const patchInvitation = (id: string, patch: TicketInvitationInput) =>
  request<{ invitation: TicketInvitation }>(`/api/tickets/invitations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const createInvitation = (input: TicketInvitationInput = {}) =>
  request<{ invitation: TicketInvitation }>('/api/tickets/invitations', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const acceptInvitation = (id: string) =>
  request<{ ok: true; ticketId: string }>(`/api/tickets/invitations/${id}/accept`, { method: 'POST' });

/** M8 C3：婉拒时可顺带静音（today=今天先别找我 / ticket=最近不想开新戏）；不传时 body 为空对象保持旧行为 */
export const declineInvitation = (id: string, mute?: 'today' | 'ticket') =>
  request<{ ok: true; muteUntil?: number | null; ticketMuteUntil?: number | null }>(
    `/api/tickets/invitations/${id}/decline`,
    { method: 'POST', body: JSON.stringify(mute ? { mute } : {}) },
  );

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
