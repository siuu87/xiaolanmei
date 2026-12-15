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
  /** 本轮附带的文档（原文 + 页码/工作表），由后端注入系统上下文 */
  documents?: ChatDocument[];
  /** 剧目票聊天页：后端据此注入该票的设定与选中的世界书（记忆仍归主 AI） */
  ticketId?: string;
  onDelta?: (text: string) => void;
  onReasoning?: (text: string) => void;
  onToolCall?: (name: string) => void;
  onNeedsConfirm?: (confirmId: string, toolName: string, summary: string) => void;
  onMemoAdded?: (id: string | undefined, title: string, fromWho?: string, toWho?: string) => void;
  /** 模型自己决定「想打个电话」：后端工具 incoming_call 成功后推来的意图 */
  onIncomingCall?: (reason?: string) => void;
  /** 模型送了礼物：后端 send_gift 工具落库后推来的礼物快照（挂到当前回复的 meta.gift） */
  onGiftSent?: (gift: { giftId: string; giftType: string; title: string }) => void;
  /** 模型布置了小任务：后端 assign_task 工具落库后推来的任务快照（挂 meta.task + 亮灵动岛） */
  onTaskSent?: (task: { taskId: string; title: string; note: string; dueAt: number }) => void;
  onDone?: () => void;
  onError?: (message: string) => void;
}

/**
 * 流式调用后端 /api/chat/stream（阶段 2；阶段 9 支持联网工具调用）。
 * fetch + ReadableStream 解析 SSE；AbortController 中断；结束回调。
 */
export async function streamChat(
  messages: ChatPayloadMessage[],
  { signal, conversationId, userMessageId, model, stationId, web, chatStyle, chatMode, longChat, collectionId, research, documents, ticketId, onDelta, onReasoning, onToolCall, onNeedsConfirm, onMemoAdded, onIncomingCall, onGiftSent, onTaskSent, onDone, onError }: StreamChatOptions = {},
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
        ...(documents && documents.length ? { documents } : {}),
        ...(ticketId ? { ticketId } : {}),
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
          onToolCall?.(ev.name);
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
