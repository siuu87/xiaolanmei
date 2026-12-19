import { useEffect, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { getTicket, type TicketCard } from '@/lib/api/tickets';
import { listMemories } from '@/lib/api/memories';
import { MemoryReceipt } from '@/features/memory/MemoryReceipt';
import { TicketArt } from './TicketArt';
import '@/features/chat/chatTicket.css';

/**
 * 夜航船 v4 · 聊天里的船票卡（ChatPage 与 TicketChatPage 共用）。
 *
 * 形态（草 f08）：assistant 气泡下方
 *   ● 白起 递来一张船票
 *   [黑白票面 TicketArt]
 *   小剧场 · 约 3,200 字 · 已记入记忆            点开看 →
 * 整卡可点：小剧场（mode==='side'）直接去读正文 `/tickets/:id/read`，
 * 对戏票回内页 `/tickets/:id`（开船 / 看设定）。
 */

/** 字数格式化：≥1000 用千分位（3,200）；不到 1000 原样。 */
export function formatStoryChars(chars: number): string {
  return chars >= 1000 ? chars.toLocaleString('en-US') : String(chars);
}

/** 票卡信息行：`小剧场 · 约 3,200 字 · 已记入记忆`；没有 storyChars 就不显示字数。 */
export function ticketInfoLine(ticket: TicketCard): string {
  if (ticket.mode !== 'side') return '对戏';
  const parts = ['小剧场'];
  if (typeof ticket.storyChars === 'number' && ticket.storyChars > 0) {
    parts.push(`约 ${formatStoryChars(ticket.storyChars)} 字`);
  }
  parts.push('已记入记忆');
  return parts.join(' · ');
}

/** 点开票去哪：小剧场直接读正文；对戏票回内页。 */
export function ticketDetailPath(ticket: Pick<TicketCard, 'ticketId' | 'mode'>): string {
  return ticket.mode === 'side' ? `/tickets/${ticket.ticketId}/read` : `/tickets/${ticket.ticketId}`;
}

export interface ChatTicketCardProps {
  ticket: TicketCard;
  /** 覆盖默认跳转（不传就按 ticketDetailPath 走） */
  onOpen?: () => void;
  className?: string;
}

export function ChatTicketCard({ ticket, onOpen, className }: ChatTicketCardProps) {
  const navigate = useNavigate();
  const info = ticketInfoLine(ticket);
  // 票卡本身不带 memoryId：按 ticketId 取详情，并只在记忆仍存在（未忘掉）时显示回执
  const [memoryId, setMemoryId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setMemoryId(null);
    void (async () => {
      try {
        const [t, list] = await Promise.all([
          getTicket(ticket.ticketId),
          listMemories({ sources: ['ticket', 'theater'] }),
        ]);
        const id = t.memoryId ?? null;
        if (alive) setMemoryId(id && list.some((m) => m.id === id) ? id : null);
      } catch {
        if (alive) setMemoryId(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [ticket.ticketId]);

  const open = () => {
    if (onOpen) onOpen();
    else navigate(ticketDetailPath(ticket));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  };

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        data-testid="chat-ticket-card"
        data-ticket-id={ticket.ticketId}
        data-ticket-mode={ticket.mode}
        aria-label={`${ticket.charName || 'TA'} 递来一张船票：${ticket.title || '小剧场'}，点开看`}
        onClick={open}
        onKeyDown={handleKeyDown}
        className={className ? `chat-ticket ${className}` : 'chat-ticket'}
      >
        <div className="chat-ticket-label">
          <span className="chat-ticket-dot" aria-hidden />
          <span className="truncate">{ticket.charName || 'TA'} 递来一张船票</span>
        </div>
        <TicketArt
          ticket={{
            title: ticket.title,
            no: ticket.no,
            charName: ticket.charName,
            userName: ticket.userName,
            worldview: ticket.worldview,
            category: ticket.category,
            hook: ticket.hook,
          }}
          seed={ticket.ticketId}
          className="chat-ticket-art"
        />
        <div className="chat-ticket-foot">
          <span className="chat-ticket-info" data-testid="chat-ticket-info">
            {info}
          </span>
          <span className="chat-ticket-go" data-testid="chat-ticket-open">
            点开看
            <span className="chat-ticket-arrow" aria-hidden>
              →
            </span>
          </span>
        </div>
      </div>
      {memoryId && (
        <div className="mt-2 w-full max-w-[336px]">
          <MemoryReceipt scope="ticket-card" ids={[memoryId]} />
        </div>
      )}
    </>
  );
}
