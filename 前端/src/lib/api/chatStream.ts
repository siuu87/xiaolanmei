import type { TicketCard } from '@/lib/api/tickets';

export interface ChatPayloadMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** 这条消息的发送时刻（ms）：后端送模型前据此渲染 [时间 · 间隔]，存档不写 */
  createdAt?: number;
  /** 多模态图片（阶段 7）：base64 data URL，仅 user 消息发给模型 */
  images?: string[];
}

export interface ChatDocument {
  name: string;
  text: string;
  pages?: number;
  kind?: string;
}

export interface StreamChatOptions {
  signal?: AbortSignal;
  conversationId?: string;
  /** 这一轮的用户消息 id：后端用它给情绪前置分析做幂等（同一条消息不重复累积） */
  userMessageId?: string;
  model?: string;
  stationId?: string;
  web?: boolean;
  /** 对白风格：`fragmented` 微信碎片流 / `immersive` 沉浸纯对话流（按请求注入提示词） */
  chatStyle?: 'fragmented' | 'immersive';
  /** 对话模式：daily 日常短气泡 / intimate 私密深聊长气泡 */
  chatMode?: 'daily' | 'intimate';
  /** 长短对话：`false` = 短对话（空心爱心）——不调工具、纯文本口语回复；默认长对话 */
  longChat?: boolean;
  /** 项目知识库：只检索这个 collection */
  collectionId?: string | null;
  /** 深度研究：多步搜索 + 读正文 + 引用报告 */
  research?: boolean;
  /**
   * M5 专注模式：`true` 时后端 systemPrompt 追加 `FOCUS_NOTE`（用工具做事）。
   * 只在专注模式下传；日常不传（不要传 false，保持与旧请求体一致）。
   */
  focus?: boolean;
  /** 本轮附带的文档（原文 + 页码/工作表），由后端注入系统上下文 */
  documents?: ChatDocument[];
  /** R9 表情包：本轮可用的表情名字（内置 12 个 emoji + 自定义表情包的 name），后端据此注入提示词、模型用 `[表情:名字]` 点单 */
  stickerNames?: string[];
  /** 剧目票聊天页：后端据此注入该票的设定与选中的世界书（记忆仍归主 AI） */
  ticketId?: string;
  /**
   * M1（A1「继续写」）：`'continue'` = 这次请求是接着最后一条 assistant 回复往下写。
   * 后端据此允许 messages 末条是 assistant 并追加续写指令；普通聊天不要传。
   */
  intent?: 'continue';
  onDelta?: (text: string) => void;
  onReasoning?: (text: string) => void;
  /** M5：SSE `tool_call` 的 `args` 一并透传，聊天里的工具进度卡用它显示参数摘要 */
  onToolCall?: (name: string, args?: Record<string, unknown>) => void;
  onNeedsConfirm?: (confirmId: string, toolName: string, summary: string) => void;
  onMemoAdded?: (id: string | undefined, title: string, fromWho?: string, toWho?: string) => void;
  /** 模型自己决定「想打个电话」：后端工具 incoming_call 成功后推来的意图 */
  onIncomingCall?: (reason?: string) => void;
  /** 模型送了礼物：后端 send_gift 工具落库后推来的礼物快照（挂到当前回复的 meta.gift） */
  onGiftSent?: (gift: { giftId: string; giftType: string; title: string }) => void;
  /** 模型布置了小任务：后端 assign_task 工具落库后推来的任务快照（挂 meta.task + 亮灵动岛） */
  onTaskSent?: (task: { taskId: string; title: string; note: string; dueAt: number }) => void;
  /** 模型递来一张船票（`$` 小剧场 / 邀约）：挂到当前回复的 meta.ticket（夜航船 v4） */
  onTicketSent?: (ticket: TicketCard) => void;
  onDone?: () => void;
  onError?: (message: string) => void;
}

/**
 * 流式调用后端 /api/chat/stream（阶段 2；阶段 9 支持联网工具调用）。
 * fetch + ReadableStream 解析 SSE；AbortController 中断；结束回调。
 */
export async function streamChat(
  messages: ChatPayloadMessage[],
  { signal, conversationId, userMessageId, model, stationId, web, chatStyle, chatMode, longChat, collectionId, research, focus, documents, stickerNames, ticketId, intent, onDelta, onReasoning, onToolCall, onNeedsConfirm, onMemoAdded, onIncomingCall, onGiftSent, onTaskSent, onTicketSent, onDone, onError }: StreamChatOptions = {},
): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages,
        ...(conversationId ? { conversationId } : {}),
        ...(userMessageId ? { userMessageId } : {}),
        ...(model ? { model } : {}),
        ...(stationId ? { stationId } : {}),
        ...(web ? { web: true } : {}),
        ...(chatStyle ? { chatStyle } : {}),
        ...(chatMode ? { chatMode } : {}),
        ...(longChat === false ? { longChat: false } : {}),
        ...(collectionId ? { collectionId } : {}),
        ...(research ? { research: true } : {}),
        ...(focus ? { focus: true } : {}),
        ...(documents && documents.length ? { documents } : {}),
        ...(stickerNames && stickerNames.length ? { stickerNames } : {}),
        ...(ticketId ? { ticketId } : {}),
        ...(intent ? { intent } : {}),
      }),
      signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    onError?.(`网络错误：${(err as Error).message}`);
    return;
  }

  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try {
      const data = (await res.json()) as { message?: string };
      if (data?.message) message = data.message;
    } catch {
      /* ignore */
    }
    onError?.(message);
    return;
  }

  if (!res.body) {
    onError?.('未收到响应流');
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;

  try {
    for (;;) {
      const { done: eof, value } = await reader.read();
      if (eof) break;
      buffer += decoder.decode(value, { stream: true });

      let idx: number;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;

        let ev: {
          type?: string;
          content?: string;
          message?: string;
          name?: string;
          args?: Record<string, unknown>;
          confirmId?: string;
          toolName?: string;
          summary?: string;
          id?: string;
          title?: string;
          fromWho?: string;
          toWho?: string;
          reason?: string;
          gift?: { giftId?: string; giftType?: string; title?: string };
          task?: { taskId?: string; title?: string; note?: string; dueAt?: number };
          ticket?: Partial<TicketCard>;
        };
        try {
          ev = JSON.parse(payload);
        } catch {
          continue;
        }

        if (ev.type === 'delta' && typeof ev.content === 'string') {
          onDelta?.(ev.content);
        } else if (ev.type === 'reasoning' && typeof ev.content === 'string') {
          onReasoning?.(ev.content);
        } else if (ev.type === 'tool_call' && typeof ev.name === 'string') {
          onToolCall?.(ev.name, ev.args);
        } else if (ev.type === 'needs_confirm' && ev.confirmId) {
          onNeedsConfirm?.(ev.confirmId, ev.toolName ?? '', ev.summary ?? '');
        } else if (ev.type === 'memo_added') {
          onMemoAdded?.(ev.id, ev.title ?? '', ev.fromWho, ev.toWho);
        } else if (ev.type === 'incoming_call') {
          onIncomingCall?.(ev.reason);
        } else if (ev.type === 'gift_sent' && ev.gift?.giftId) {
          onGiftSent?.({
            giftId: ev.gift.giftId,
            giftType: ev.gift.giftType ?? 'object',
            title: ev.gift.title ?? '礼物',
          });
        } else if (ev.type === 'task_sent' && ev.task?.taskId) {
          onTaskSent?.({
            taskId: ev.task.taskId,
            title: ev.task.title ?? '小任务',
            note: ev.task.note ?? '',
            dueAt: ev.task.dueAt ?? 0,
          });
        } else if (ev.type === 'ticket_sent' && ev.ticket?.ticketId) {
          // 小剧场：后端写完正文、建好 side 票并把记忆写进去后推来票卡快照。
          // 字段缺失时给安全默认值，保证老后端 / 半截数据也能渲染出一张卡。
          const t = ev.ticket;
          const ticketId = t.ticketId;
          if (ticketId) {
            onTicketSent?.({
              ticketId,
              title: t.title ?? '小剧场',
              no: t.no ?? '',
              mode: t.mode === 'side' ? 'side' : 'roleplay',
              charName: t.charName ?? '',
              userName: t.userName ?? '',
              worldview: t.worldview ?? '',
              category: t.category ?? '',
              hook: t.hook ?? '',
              ...(typeof t.storyChars === 'number' ? { storyChars: t.storyChars } : {}),
              generatedAt: t.generatedAt ?? null,
            });
          }
        } else if (ev.type === 'done') {
          done = true;
          onDone?.();
        } else if (ev.type === 'error') {
          onError?.(ev.message ?? '模型服务错误');
          return;
        }
      }
    }
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      // 中止时主动关闭 reader，确保底层流被释放（不依赖 fetch 自身中止）
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      return;
    }
    onError?.(`网络错误：${(err as Error).message}`);
    return;
  }

  if (!done) onDone?.();
}

/** A1-4「帮我写一句」的入参：只带最近几条上下文，让模型替「我」写下一句要发的话。 */
export interface DraftReplyInput {
  messages: ChatPayloadMessage[];
  model?: string;
  stationId?: string;
  chatMode?: 'daily' | 'intimate';
  chatStyle?: 'fragmented' | 'immersive';
  /** 剧目票聊天页：后端据此注入该票设定，替「我」写一句符合这出剧的话（M4 A1） */
  ticketId?: string;
}

/**
 * M1（A1-4）：调后端 `POST /api/chat/draft` 生成一句候选回复（只填输入框、不自动发送）。
 * 失败时抛 Error（message 可直接展示给用户）。
 */
export async function draftReply(input: DraftReplyInput): Promise<{ text: string }> {
  let res: Response;
  try {
    res = await fetch('/api/chat/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: input.messages,
        ...(input.model ? { model: input.model } : {}),
        ...(input.stationId ? { stationId: input.stationId } : {}),
        ...(input.chatMode ? { chatMode: input.chatMode } : {}),
        ...(input.chatStyle ? { chatStyle: input.chatStyle } : {}),
        ...(input.ticketId ? { ticketId: input.ticketId } : {}),
      }),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new Error('已取消');
    throw new Error(`网络错误：${(err as Error).message}`);
  }
  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try {
      const data = (await res.json()) as { message?: string; error?: string };
      if (data?.message) message = data.message;
      else if (data?.error) message = data.error;
    } catch {
      /* ignore */
    }
    throw new Error(message);
  }
  try {
    const data = (await res.json()) as { text?: string };
    return { text: typeof data?.text === 'string' ? data.text : '' };
  } catch {
    throw new Error('代笔结果解析失败');
  }
}
