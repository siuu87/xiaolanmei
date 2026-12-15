import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Loader2, Send, Trash2, FileText } from 'lucide-react';
import { AvatarContent } from '@/components/AvatarContent';
import { useBack } from '@/lib/navigateBack';
import { useAppStore } from '@/stores/appStore';
import { useProfileStore } from '@/stores/profileStore';
import { streamChat } from '@/lib/api/chatStream';
import {
  clearTicketMessages,
  getTicket,
  listTicketMessages,
  postTicketMessage,
  type TicketDTO,
  type TicketMessage,
} from '@/lib/api/tickets';
import { cn } from '@/lib/utils';

/**
 * ST 风格的正文渲染：
 * - `（动作）` / `(动作)` / `*动作*` → 透明度降低的黑色斜体，去掉括号/星号；
 * - 其余文字（说出口的话）→ 正常字重、不斜体。
 * 不依赖 Markdown，流式增量也能直接渲染。
 */
function renderStContent(content: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /（[^（）]*）|\([^()]*\)|\*[^*\n]+\*/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;
  while ((match = re.exec(content))) {
    const speech = content.slice(last, match.index).trim();
    if (speech) {
      nodes.push(
        <span key={`t-${i++}`} className="block text-foreground">
          {speech}
        </span>,
      );
    }
    const raw = match[0];
    const inner = raw.slice(1, -1);
    // 动作/旁白不显示括号（也不显示 ST 的星号）；单独成行，避免和台词粘在一起。
    if (inner.trim()) {
      nodes.push(
        <span key={`a-${i++}`} className="block italic text-foreground/50">
          {inner.trim()}
        </span>,
      );
    }
    last = re.lastIndex;
  }
  const tail = content.slice(last).trim();
  if (tail) {
    nodes.push(
      <span key={`t-${i++}`} className="block text-foreground">
        {tail}
      </span>,
    );
  }
  return nodes;
}

/**
 * 单个消息块：去掉气泡；头像在外侧，细线从外侧向内延伸（长度为正文最长行的 1/2），
 * 正文在细线下方。他的话在左、我的话在右，两边同样规则。
 */
function TicketMessageRow({
  role,
  content,
  pending = false,
}: {
  role: 'user' | 'assistant';
  content: string;
  pending?: boolean;
}) {
  const { partnerAvatar, avatar } = useProfileStore();
  const isUser = role === 'user';
  const textRef = useRef<HTMLDivElement>(null);
  const [lineWidth, setLineWidth] = useState(0);

  // 细线长度 = 实际最长一行的 1/2（按渲染后的行盒量，换行/字体/宽度变化都会重算）。
  const measureLine = useCallback(() => {
    const el = textRef.current;
    if (!el || pending) {
      setLineWidth(0);
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
    const rows: { top: number; left: number; right: number }[] = [];
    for (const r of rects) {
      const top = Math.round(r.top);
      const row = rows.find((item) => Math.abs(item.top - top) <= 2);
      if (row) {
        row.left = Math.min(row.left, r.left);
        row.right = Math.max(row.right, r.right);
      } else {
        rows.push({ top, left: r.left, right: r.right });
      }
    }
    const longest = rows.reduce((max, row) => Math.max(max, row.right - row.left), 0);
    setLineWidth(Math.round(longest / 2));
  }, [pending, content]);

  useLayoutEffect(() => {
    measureLine();
    const el = textRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => measureLine());
    observer.observe(el);
    const timer = window.setTimeout(measureLine, 120);
    document.fonts?.ready.then(measureLine).catch(() => {});
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [measureLine, content, pending]);

  return (
    <div
      className={cn('flex items-start gap-2.5', isUser ? 'flex-row-reverse' : 'flex-row')}
      data-ticket-message={role}
    >
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-foreground/[0.08] text-sm">
        <AvatarContent value={isUser ? avatar : partnerAvatar} />
      </span>
      <div className={cn('flex w-fit max-w-[82%] flex-col', isUser ? 'items-end' : 'items-start')}>
        <div className={cn('flex w-full', isUser ? 'justify-end' : 'justify-start')}>
          <span
            className="h-px bg-foreground/25 transition-[width] duration-200"
            style={{ width: lineWidth }}
          />
        </div>
        <div
          ref={textRef}
          className={cn(
            'mt-2 max-w-full whitespace-pre-wrap break-words text-[14px] leading-[1.95] text-foreground [overflow-wrap:anywhere]',
            isUser && 'text-right',
          )}
        >
          {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : renderStContent(content)}
        </div>
      </div>
    </div>
  );
}

/**
 * 剧目独立聊天页 `/tickets/chat/:id`（2026-12-15）。
 *
 * 聊天窗口形态，跟主聊天 ChatPage 一样不套 PageShell（要整屏定高 + 输入框贴底）。
 * 消息存 `ticket_messages`，不混进 /chat 的消息流；但**记忆不分家**：
 * 仍走 /api/chat/stream（带 ticketId），后端把这张票的设定 + 选中的世界书注入 system，
 * 长期记忆（memories / memo 工具）与主 AI 共用一套，所以这里聊出来的事会进主 AI 的记忆里。
 */
export function TicketChatPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const back = useBack();
  const theme = useAppStore((state) => state.theme);
  const [ticket, setTicket] = useState<TicketDTO | null>(null);
  const [messages, setMessages] = useState<TicketMessage[]>([]);
  const [text, setText] = useState('');
  const [streaming, setStreaming] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [loaded, setLoaded] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    try {
      const [t, ms] = await Promise.all([getTicket(id), listTicketMessages(id)]);
      setTicket(t);
      setMessages(ms);
    } catch (e) {
      setErr((e as Error).message || '这出剧打不开');
    } finally {
      setLoaded(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, streaming]);

  // 输入框随内容长高（小米上固定单行很难写长句），到上限后内部滚动。
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  }, [text]);

  const send = async () => {
    const content = text.trim();
    if (!content || busy || !ticket) return;
    setText('');
    setErr('');
    setBusy(true);
    const optimistic: TicketMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      content,
      createdAt: Date.now(),
    };
    const history = [...messages, optimistic];
    setMessages(history);
    // 退出页面即暂停：controller 必须在保存用户消息前就挂上，
    // 否则刚点发送就离开时，POST 完成后仍会在后台继续开始生成。
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await postTicketMessage(id, 'user', content);
    } catch (e) {
      if (controller.signal.aborted) {
        setStreaming('');
        setBusy(false);
        if (abortRef.current === controller) abortRef.current = null;
        return;
      }
      // 发消息都没落库就不要再让 AI 接着演：否则退出后这句会丢，回来只剩半截对话。
      // 撤回本地乐观气泡、把文字放回输入框，用户点发送即可重试。
      setMessages((prev) => prev.filter((m) => m.id !== optimistic.id));
      setText((prev) => prev || content);
      const reason = (e as Error).message || '';
      setErr(reason ? `这条消息没发出去（${reason}），已放回输入框，请重试` : '这条消息没发出去，已放回输入框，请重试');
      setStreaming('');
      setBusy(false);
      if (abortRef.current === controller) abortRef.current = null;
      return;
    }
    if (controller.signal.aborted) {
      setStreaming('');
      setBusy(false);
      if (abortRef.current === controller) abortRef.current = null;
      return;
    }

    let acc = '';
    setStreaming('');
    try {
      await streamChat(
        // 长线小剧场：只带最近 80 条给模型，避免请求体无限增长；完整记录仍在 ticket_messages
        history.slice(-80).map((m) => ({ role: m.role, content: m.content })),
        {
          ticketId: id,
          signal: controller.signal,
          onDelta: (delta) => {
            acc += delta;
            setStreaming(acc);
          },
          onError: (message) => setErr(message),
        },
      );
      if (acc.trim()) {
        const saved = await postTicketMessage(id, 'assistant', acc);
        setMessages((prev) => [
          ...prev,
          { id: saved.id, role: 'assistant', content: acc, createdAt: saved.createdAt },
        ]);
      }
    } catch (e) {
      if (controller.signal.aborted) {
        // 暂停时保留已经生成的那半句，再点开还能接着看；不会丢成“只有我问、没有回答”。
        if (acc.trim()) {
          try {
            await postTicketMessage(id, 'assistant', acc);
          } catch {
            /* 保存半句失败就让它随这一轮一起结束，不打断退出 */
          }
        }
        return;
      }
      setErr((e as Error).message || '这一轮没发出去');
    } finally {
      setStreaming('');
      setBusy(false);
      abortRef.current = null;
    }
  };

  const onClear = async () => {
    if (!window.confirm('清空这出剧的聊天记录？主 AI 的共同记忆不受影响。')) return;
    try {
      await clearTicketMessages(id);
      setMessages([]);
      setErr('');
    } catch (e) {
      setErr((e as Error).message || '清空失败');
    }
  };

  return (
    <div
      className={cn(
        'tickets-page flex h-full flex-col bg-page-bg text-foreground',
        theme === 'dark' && 'tickets-chat-dark',
      )}
      data-testid="ticket-chat"
    >
      {/* 顶栏：像聊天窗口，不透明实底 */}
      <header className="flex shrink-0 items-center gap-2.5 border-b bg-page-bg px-3 pb-2.5"
        style={{ paddingTop: 'calc(var(--safe-t, 0px) + 0.625rem)' }}>
        <button type="button" onClick={back} aria-label="返回" className="icon-btn h-8 w-8">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold leading-tight">{ticket?.title || '剧目聊天'}</p>
          <p className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
            {[ticket?.worldview || '未归类', ticket?.category].filter(Boolean).join(' · ')}
            {ticket ? ` · ${ticket.charName || 'AI'} / ${ticket.userName || '我'}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onClear}
          aria-label="清空记录"
          title="清空记录"
          className="icon-btn h-8 w-8"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => navigate(`/tickets/${id}`)}
          aria-label="看剧目资料"
          title="看剧目资料"
          className="icon-btn h-8 w-8"
        >
          <FileText className="h-3.5 w-3.5" />
        </button>
      </header>

      {!ticket ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
          <p>{err || (loaded ? '这张票不存在，可能已经被删掉了。' : '加载中…')}</p>
          <button
            type="button"
            onClick={back}
            className="rounded-xl bg-muted px-4 py-1.5 text-xs text-foreground transition hover:bg-muted/80"
          >
            返回
          </button>
        </div>
      ) : (
        <>
      {/* 消息流 */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4">
        {messages.length === 0 && !streaming && (
          <div className="mx-auto mt-16 max-w-[260px] text-center">
            <p className="display text-[17px] text-foreground">{ticket?.title || '这出剧'}</p>
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
              {ticket?.charIdentity
                ? ticket.charIdentity.replace(/\s+/g, ' ').slice(0, 90)
                : '发第一句话，这出剧就开演了。'}
            </p>
            <p className="mt-3 text-[10.5px] text-muted-foreground">设定与选中的世界书会自动带上</p>
          </div>
        )}
        <div className="space-y-5">
          {messages.map((m) => (
            <TicketMessageRow key={m.id} role={m.role} content={m.content} />
          ))}
          {(streaming || busy) && (
            <TicketMessageRow key="streaming" role="assistant" content={streaming} pending={!streaming} />
          )}
        </div>
      </div>

      {err && <p className="shrink-0 px-3 pb-1 text-center text-[11px] text-destructive">{err}</p>}

      {/* 输入栏 */}
      <div className="flex shrink-0 items-end gap-2 border-t bg-page-bg px-3 py-2.5">
        <textarea
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              void send();
            }
          }}
          rows={1}
          placeholder="说点什么…"
          className="max-h-28 flex-1 resize-none rounded-[18px] border border-chat-line bg-surface px-3.5 py-2.5 text-[13.5px] leading-relaxed outline-none shadow-sm focus:border-primary"
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={busy || !text.trim()}
          aria-label="发送"
          data-testid="ticket-chat-send"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-foreground text-background shadow-sm transition active:scale-95 disabled:opacity-45"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </div>
        </>
      )}
    </div>
  );
}
