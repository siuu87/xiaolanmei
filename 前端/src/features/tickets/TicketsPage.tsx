import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Check, ChevronDown, Layers3, MessageCircle, Plus, Ticket as TicketIcon, X } from 'lucide-react';
import { PageShell } from '@/components/PageShell';
import { cn } from '@/lib/utils';
import { createTicket, listTickets, type TicketDTO } from '@/lib/api/tickets';
import { TicketArt } from './TicketArt';
import { defaultCast } from './cast';

/**
 * 开拍主页 `/tickets`（2026-12-15）。
 *
 * 这里不是钱包，也不是票夹陈列，是「开拍」里的剧本票根：
 *   直接摊开一摞剧本票根（图四 / 图二）→ 点一张进单票详情（图三）→ 进去写设定、进聊天。
 * 票根上写世界观与分类；顶部是一个「分类」抽屉按钮，拉开后选一个世界观看这一类。
 * 右上角「窗口」是聊天联系人窗口，按分类挑一个剧本直接进聊天。
 */
export function TicketsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const worldview = params.get('worldview') || '';
  const [tickets, setTickets] = useState<TicketDTO[]>([]);
  const [catOpen, setCatOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    try {
      setTickets(await listTickets());
    } catch (e) {
      setErr((e as Error).message || '剧本读不出来');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!catOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCatOpen(false);
    };
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [catOpen]);

  const shown = useMemo(
    () => (worldview ? tickets.filter((t) => (t.worldview || '未归类') === worldview) : tickets),
    [tickets, worldview],
  );

  const worldviews = useMemo(() => [...new Set(tickets.map((t) => t.worldview || '未归类'))], [tickets]);
  const categories = useMemo(
    () => [
      { value: '', label: '全部', count: tickets.length },
      ...worldviews.map((w) => ({
        value: w,
        label: w,
        count: tickets.filter((t) => (t.worldview || '未归类') === w).length,
      })),
    ],
    [tickets, worldviews],
  );

  const onNew = async () => {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      const cast = defaultCast();
      const { id } = await createTicket({
        title: '未命名剧本',
        no: String(tickets.length + 1).padStart(3, '0'),
        ...cast,
      });
      navigate(`/tickets/${id}`);
    } catch (e) {
      setErr((e as Error).message || '新建失败');
    } finally {
      setBusy(false);
    }
  };

  const goWorldview = (w: string) => {
    setParams(w ? { worldview: w } : {}, { replace: false });
  };

  return (
    <PageShell
      title="开拍"
      eyebrow="SCRIPT TICKETS"
      className="tickets-page"
      right={
        <>
          <button
            type="button"
            onClick={() => navigate('/tickets/chat')}
            aria-label="打开窗口"
            title="打开窗口"
            data-testid="tickets-to-chat"
            className="flex h-8 items-center gap-1.5 rounded-full border border-chat-line px-3 text-[11px] text-muted-foreground transition active:scale-[0.98]"
          >
            <MessageCircle className="h-3.5 w-3.5" /> 窗口
          </button>
          <button
            type="button"
            onClick={() => void onNew()}
            disabled={busy}
            aria-label="新建剧本"
            title="新建剧本"
            data-testid="tickets-new"
            className="icon-btn h-8 w-8"
          >
            <Plus className="h-4 w-4" />
          </button>
        </>
      }
    >
      <div data-testid="tickets-open">
        <div className="mb-3 flex items-end justify-between gap-2">
          <div>
            <h2 className="display text-[20px] font-semibold tracking-tight text-foreground">剧本票根</h2>
            <p className="mt-1 text-[11.5px] text-muted-foreground">
              {worldview ? `世界观「${worldview}」· ` : ''}共 {shown.length} 张 · 点票身写设定，点右边白票根筛选同一世界观
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setCatOpen(true)}
          data-testid="tickets-category"
          aria-haspopup="dialog"
          aria-expanded={catOpen}
          className="mb-3 flex w-full items-center justify-between gap-3 rounded-[14px] border border-chat-line bg-surface px-3.5 py-2.5 text-left shadow-sm transition active:scale-[0.995]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Layers3 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="shrink-0 text-[11.5px] text-muted-foreground">分类</span>
            <span className="truncate text-[13px] font-medium text-foreground">{worldview || '全部'}</span>
            <span className="shrink-0 rounded-full bg-foreground/[0.06] px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {shown.length}
            </span>
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>

        {err && <p className="mb-2 text-[11.5px] text-destructive">{err}</p>}

        {shown.length === 0 ? (
          <div className="rounded-[16px] border border-chat-line bg-surface px-6 py-10 text-center shadow-sm">
            <TicketIcon className="mx-auto h-7 w-7 text-muted-foreground" strokeWidth={1.6} />
            <p className="mt-3 text-[14px] font-medium text-foreground">
              {worldview ? '这个世界观里还没有剧本' : '还没有剧本'}
            </p>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
              新建一个剧本，进去把整段提示词粘进来，一键填好身份和世界观。
            </p>
            <button
              type="button"
              onClick={() => void onNew()}
              className="mt-4 rounded-full bg-foreground px-4 py-2 text-[12px] text-background"
            >
              新建一个剧本
            </button>
          </div>
        ) : (
          <TicketStack
            items={shown}
            onOpen={(id) => navigate(`/tickets/${id}`)}
            onStub={(w) => goWorldview(w)}
          />
        )}
      </div>

      {catOpen && createPortal(
        <div
          className="fixed inset-0 z-[1450] flex items-end justify-center bg-black/35 backdrop-blur-[2px]"
          onClick={() => setCatOpen(false)}
          data-testid="ticket-category-overlay"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="选择分类"
            data-testid="ticket-category-drawer"
            className="max-h-[84vh] w-full max-w-[430px] overflow-y-auto rounded-t-[24px] border-t border-chat-line bg-surface px-4 pb-[calc(24px+env(safe-area-inset-bottom))] pt-2.5 shadow-[0_-18px_50px_rgba(0,0,0,0.28)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-foreground/15" />
            <div className="mb-3 flex items-center justify-between px-1">
              <div>
                <p className="text-[10px] tracking-[0.2em] text-muted-foreground">CATEGORY</p>
                <h3 className="display mt-0.5 text-[20px] font-semibold text-foreground">选一个分类</h3>
              </div>
              <button
                type="button"
                onClick={() => setCatOpen(false)}
                aria-label="关闭分类"
                data-testid="ticket-category-close"
                className="icon-btn h-8 w-8"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-1.5">
              {categories.map((item) => {
                const active = (worldview || '') === item.value;
                return (
                  <button
                    key={item.value || '__all'}
                    type="button"
                    onClick={() => {
                      goWorldview(item.value);
                      setCatOpen(false);
                    }}
                    data-testid={`ticket-category-${item.value || 'all'}`}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-[12px] px-3.5 py-3 text-left text-[13px] transition',
                      active ? 'bg-foreground text-background' : 'bg-surface-2 text-foreground active:opacity-80',
                    )}
                  >
                    <span className="min-w-0 truncate">{item.label}</span>
                    <span className="flex shrink-0 items-center gap-2 text-[11px] opacity-65">
                      {item.count} 张
                      {active && <Check className="h-3.5 w-3.5 opacity-100" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </PageShell>
  );
}

/** 一摞错叠的剧本票（图四 / 图二）：负 margin + 交错角度，票身进详情、票根进归类 */
function TicketStack({
  items,
  onOpen,
  onStub,
}: {
  items: TicketDTO[];
  onOpen: (id: string) => void;
  onStub: (worldview: string) => void;
}) {
  return (
    <div className="pt-1" data-testid="ticket-stack">
      {items.map((t, i) => (
        <div
          key={t.id}
          className="relative -mb-[9%] last:mb-0"
          style={{
            zIndex: items.length - i,
            transform: `rotate(${i % 2 === 0 ? -0.6 : 0.7}deg) translateX(${(i % 3) * 4 - 4}px)`,
          }}
        >
          <div className="overflow-visible rounded-[12px] shadow-[0_10px_22px_-14px_rgba(0,0,0,0.55)]">
            <TicketArt ticket={t} seed={t.id} onStubClick={() => onStub(t.worldview || '未归类')} />
          </div>
          <button
            type="button"
            onClick={() => onOpen(t.id)}
            aria-label={`打开剧本 ${t.title}`}
            data-testid={`ticket-open-${t.id}`}
            className="absolute inset-y-0 left-0 w-[79%] cursor-pointer rounded-l-[12px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          />
        </div>
      ))}
    </div>
  );
}
