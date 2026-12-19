/**
 * 小剧场阅读页（2026-12-17，夜航船 v4）：`/tickets/:id/read`（草 f06 / f07）。
 *
 * 小剧场是「一次生成整篇」的番外：不写回主线对话，只记进记忆（`source='theater'`）。
 * 页面按草图做成纯阅读版式：衬线正文、按空行分段、不渲染 Markdown；
 * 底部说明卡讲清「已记入记忆 · 标【小剧场】」，并给「回夜航船」「改指令，再生成一版」。
 */
import { useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { Loader2, Pencil, Sparkles } from 'lucide-react';
import { PageShell } from '@/components/PageShell';
import { getTicket, type TicketDTO } from '@/lib/api/tickets';
import { listMemories } from '@/lib/api/memories';
import { MemoryReceipt } from '@/features/memory/MemoryReceipt';
import { cn } from '@/lib/utils';
import {
  TICKET_BTN_GHOST_CLS,
  TICKET_BTN_PRIMARY_CLS,
  countChars,
  formatChars,
  splitStoryParagraphs,
} from './ticketUi';

export function TheaterReadPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [ticket, setTicket] = useState<TicketDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  /** M7：已写回记忆的回执（只在记忆仍存在时显示；软删后刷新消失） */
  const [receiptId, setReceiptId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr('');
    if (!id) {
      setErr('这篇小剧场不见了');
      setLoading(false);
      return;
    }
    getTicket(id)
      .then((t) => {
        if (alive) setTicket(t);
      })
      .catch((e: unknown) => {
        if (alive) setErr(e instanceof Error && e.message ? e.message : '这篇小剧场没读出来');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [id]);

  // M7：按 ticket.memoryId 校验记忆是否还在（忘掉后不再显示回执）
  useEffect(() => {
    const mid = ticket?.memoryId ?? null;
    if (!mid) {
      setReceiptId(null);
      return;
    }
    let alive = true;
    void listMemories({ sources: ['ticket', 'theater'] })
      .then((list) => {
        if (alive) setReceiptId(list.some((m) => m.id === mid) ? mid : null);
      })
      .catch(() => {
        if (alive) setReceiptId(null);
      });
    return () => {
      alive = false;
    };
  }, [ticket?.memoryId]);

  const story = (ticket?.story || '').trim();
  const paragraphs = useMemo(() => splitStoryParagraphs(story), [story]);
  const charName = ticket?.charName?.trim() || 'TA';
  const remembered = !!ticket?.memoryId;
  const hasStory = story.length > 0;

  const shellProps = {
    eyebrow: 'NIGHT FERRY · 小剧场',
    backTo: '/tickets',
    className: 'tickets-page',
    testId: 'theater-read',
    bodyClassName: 'pb-10',
  } as const;

  const editBtn = ticket ? (
    <button
      type="button"
      data-testid="theater-read-edit"
      aria-label="编辑小剧场指令"
      className="icon-btn h-8 w-8"
      onClick={() => navigate(`/tickets/${ticket.id}?edit=1`)}
    >
      <Pencil className="h-4 w-4" aria-hidden />
    </button>
  ) : null;

  if (loading) {
    return (
      <PageShell {...shellProps} title="小剧场">
        <div className="flex items-center justify-center gap-2 py-24 text-[12px] text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          正在翻到这一页…
        </div>
      </PageShell>
    );
  }

  if (!ticket) {
    return (
      <PageShell {...shellProps} title="小剧场">
        <div className="mt-6 rounded-[20px] border border-border bg-card px-6 py-10 text-center">
          <p className="text-[13px] leading-relaxed text-muted-foreground">{err || '这篇小剧场不见了。'}</p>
          <button
            type="button"
            className="mt-5 inline-flex h-10 items-center rounded-full bg-foreground px-5 text-[12.5px] text-background transition active:scale-[0.98]"
            onClick={() => navigate('/tickets')}
          >
            回夜航船
          </button>
        </div>
      </PageShell>
    );
  }

  // 对戏票没有「阅读页」：走错地址就回票内页
  if (ticket.mode !== 'side') {
    return <Navigate to={`/tickets/${ticket.id}`} replace />;
  }

  return (
    <PageShell {...shellProps} title={ticket.title || '小剧场'} right={editBtn}>
      {/* 状态行：谁递来的 / 约多少字 / 记没记进记忆 */}
      <div className="mt-3 flex items-center justify-between gap-2">
        <p data-testid="theater-read-status" className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground">
          <span aria-hidden className="h-[6px] w-[6px] shrink-0 rounded-full bg-gold" />
          <span className="truncate">
            {charName} 递来的小剧场 · {hasStory ? formatChars(countChars(story), true) : '还没生成'}
          </span>
        </p>
        {hasStory ? (
          <span
            data-testid="theater-read-memory-state"
            className={cn(
              'inline-flex shrink-0 items-center gap-1 text-[10.5px] leading-none',
              remembered ? 'text-gold' : 'text-muted-foreground',
            )}
          >
            <Sparkles className="h-3 w-3" aria-hidden />
            {remembered ? '已记入记忆' : '还没记入记忆'}
          </span>
        ) : null}
      </div>

      {/* M7：这篇小剧场写回的记忆回执（查看 / 忘掉） */}
      {receiptId && (
        <div className="mt-3">
          <MemoryReceipt scope="theater" ids={[receiptId]} />
        </div>
      )}

      {hasStory ? (
        <>
          {/* 正文：衬线、行距 1.92、按空行分段；不做 Markdown 渲染 */}
          <div
            data-testid="theater-read-body"
            className="mt-4 space-y-3 font-serif text-[15px] leading-[1.92] text-foreground"
          >
            {paragraphs.map((p, i) => (
              <p key={i} className="whitespace-pre-wrap break-words">
                {p}
              </p>
            ))}
          </div>
          <p className="mt-7 text-center text-[10.5px] tracking-[0.3em] text-muted-foreground">— 全文完 —</p>
        </>
      ) : (
        <div className="mt-6 rounded-[20px] border border-border bg-card px-5 py-9 text-center">
          <p className="text-[13px] leading-relaxed text-muted-foreground">这篇小剧场还没生成。</p>
          <button
            type="button"
            className="mt-4 inline-flex h-10 items-center gap-1.5 rounded-full bg-foreground px-5 text-[12.5px] text-background transition active:scale-[0.98]"
            onClick={() => navigate(`/tickets/${ticket.id}`)}
          >
            回船票，点「开船」
          </button>
        </div>
      )}

      {/* 记忆说明卡：已记入记忆【小剧场】 */}
      <div
        data-testid="theater-read-memory"
        className={cn(
          'mt-4 rounded-[15px] border px-3.5 py-3',
          remembered ? 'border-[hsl(var(--gold)/0.22)] bg-[hsl(var(--gold)/0.075)]' : 'border-border bg-card',
        )}
      >
        <p
          className={cn(
            'flex items-center gap-1.5 text-[11.5px] font-medium',
            remembered ? 'text-gold' : 'text-muted-foreground',
          )}
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden />
          {remembered ? '已记入记忆' : '还没记入记忆'}
          <span
            className={cn(
              'rounded-full px-2 py-0.5 text-[9.5px] font-medium leading-none',
              remembered ? 'bg-gold-soft text-gold' : 'bg-surface-2 text-muted-foreground',
            )}
          >
            【小剧场】
          </span>
        </p>
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
          主线聊到相关的事，TA 会记得这篇，也看得出它是番外；没有写回主线对话，不用回复。
        </p>
      </div>

      {/* 底部操作：回夜航船 / 改指令，再生成一版（回内页编辑态） */}
      <div className="mt-4 flex items-center gap-2.5">
        <button
          type="button"
          data-testid="theater-read-back"
          className={TICKET_BTN_GHOST_CLS}
          onClick={() => navigate('/tickets')}
        >
          回夜航船
        </button>
        <button
          type="button"
          data-testid="theater-read-regen"
          className={TICKET_BTN_PRIMARY_CLS}
          onClick={() => navigate(`/tickets/${ticket.id}?edit=1`)}
        >
          <Pencil className="h-4 w-4" aria-hidden />
          改指令，再生成一版
        </button>
      </div>
    </PageShell>
  );
}

export default TheaterReadPage;
