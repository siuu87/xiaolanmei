import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Check, ChevronDown, Layers3, MessageCircle, Plus, Sparkles, Ticket as TicketIcon } from 'lucide-react';
import { PageShell } from '@/components/PageShell';
import { cn } from '@/lib/utils';
import {
  acceptInvitation,
  createTicket,
  declineInvitation,
  getPendingInvitation,
  listTickets,
  regenerateInvitation,
  type TicketDTO,
  type TicketInvitation,
} from '@/lib/api/tickets';
import { TicketArt } from './TicketArt';
import { defaultCast } from './cast';

/**
 * 开拍主页 `/tickets`（2026-12-15）。
 *
 * 这里不是钱包，也不是票夹陈列，是「开拍」里的剧本票根：
 *   直接摊开一摞剧本票根（图四 / 图二）→ 点一张进单票详情（图三）→ 进去写设定、进聊天。
 * 票根上写世界观与分类；顶部是一个小小的「世界观」按钮，点一下就地展开世界观列表。
 * 右上角「窗口」是聊天联系人窗口，按分类挑一个剧本直接进聊天。
 */
export function TicketsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const worldview = params.get('worldview') || '';
  const [tickets, setTickets] = useState<TicketDTO[]>([]);
  const [invite, setInvite] = useState<TicketInvitation | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [catOpen, setCatOpen] = useState(false);
  const catRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    try {
      const [list, inv] = await Promise.all([listTickets(), getPendingInvitation()]);
      setTickets(list);
      setInvite(inv.pending);
    } catch (e) {
      setErr((e as Error).message || '剧本读不出来');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 戏外邀请没有系统推送：AI 在聊天里放邀请后，开拍页在可见时静默轮询一次，
  // 用户切回来/停留一会就能看到；不打扰、不弹窗。
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      void getPendingInvitation()
        .then((r) => setInvite(r.pending))
        .catch(() => {});
    };
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  useEffect(() => {
    if (!catOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCatOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (catRef.current && !catRef.current.contains(e.target as Node)) setCatOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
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
      const nextNo = Math.max(0, ...tickets.map((t) => Number.parseInt(t.no, 10) || 0)) + 1;
      const { id } = await createTicket({
        title: '未命名剧本',
        no: String(nextNo).padStart(3, '0'),
        ...cast,
      });
      navigate(`/tickets/${id}`);
    } catch (e) {
      setErr((e as Error).message || '新建失败');
    } finally {
      setBusy(false);
    }
  };

  const onAcceptInvite = async (inv: TicketInvitation) => {
    if (inviteBusy) return;
    setInviteBusy(true);
    setErr('');
    try {
      const { ticketId } = await acceptInvitation(inv.id);
      setInvite(null);
      navigate(`/tickets/${ticketId}`);
    } catch (e) {
      setErr((e as Error).message || '开拍没开起来，再点一次试试');
    } finally {
      setInviteBusy(false);
    }
  };

  const onDeclineInvite = async (inv: TicketInvitation) => {
    if (inviteBusy) return;
    setInviteBusy(true);
    setErr('');
    try {
      await declineInvitation(inv.id);
      setInvite(null);
    } catch (e) {
      setErr((e as Error).message || '操作没成功，再点一次');
    } finally {
      setInviteBusy(false);
    }
  };

  const onSwapInvite = async (inv: TicketInvitation) => {
    if (inviteBusy) return;
    if (inv.swapCount >= 2) {
      setErr('已经换过两次了，先看看这张吧');
      return;
    }
    setInviteBusy(true);
    setErr('');
    try {
      const cast = defaultCast();
      const { invitation } = await regenerateInvitation(inv.id, { ...cast });
      setInvite(invitation);
    } catch (e) {
      setErr((e as Error).message || '换一个没成功，再点一次');
    } finally {
      setInviteBusy(false);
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

        <div ref={catRef} className="relative mb-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCatOpen((v) => !v)}
              data-testid="tickets-category"
              aria-expanded={catOpen}
              className="inline-flex items-center gap-1 rounded-full border border-chat-line bg-surface px-2 py-1 text-[11px] text-foreground shadow-sm transition active:scale-[0.98]"
            >
              <Layers3 className="h-3 w-3 text-muted-foreground" />
              <span className="text-muted-foreground">世界观</span>
              <span className="font-medium">{worldview || '全部'}</span>
              <ChevronDown
                className={cn('h-3 w-3 text-muted-foreground transition-transform', catOpen && 'rotate-180')}
              />
            </button>
          </div>

          {catOpen && (
            <div
              data-testid="ticket-category-panel"
              className="absolute left-0 top-full z-40 mt-1.5 w-[200px] rounded-[12px] border border-chat-line bg-surface p-1 shadow-[0_14px_30px_-14px_rgba(0,0,0,0.5)]"
            >
              <div className="space-y-0.5">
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
                        'flex w-full items-center justify-between gap-1.5 rounded-[9px] px-2.5 py-1.5 text-left text-[11.5px] transition',
                        active ? 'bg-foreground text-background' : 'bg-surface-2 text-foreground active:opacity-80',
                      )}
                    >
                      <span className="min-w-0 truncate">{item.label}</span>
                      <span className="flex shrink-0 items-center gap-1.5 text-[10px] opacity-65">
                        {item.count} 张
                        {active && <Check className="h-2.5 w-2.5 opacity-100" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {err && <p className="mb-2 text-[11.5px] text-destructive">{err}</p>}

        {invite && (
          <TicketInviteCard
            invitation={invite}
            busy={inviteBusy}
            onAccept={() => void onAcceptInvite(invite)}
            onDecline={() => void onDeclineInvite(invite)}
            onSwap={() => void onSwapInvite(invite)}
          />
        )}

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

    </PageShell>
  );
}

/**
 * 预留票根（戏外邀请）：和正式票根同一套黑票+白副券，只是票面写的是“TA 想邀你演的一出戏”。
 * 不进 ticket_messages、不占 80 条；只能在这里点开拍/换一个/先不了。
 */
function TicketInviteCard({
  invitation: inv,
  busy,
  onAccept,
  onDecline,
  onSwap,
}: {
  invitation: TicketInvitation;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
  onSwap: () => void;
}) {
  return (
    <div data-testid="ticket-invite" className="mb-4 rounded-[16px] border border-chat-line bg-surface p-3 shadow-sm">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[10px] tracking-[0.14em] text-muted-foreground">
          <Sparkles className="h-3 w-3" /> 戏外邀约 · 预留票根
        </span>
        {inv.reason && <span className="truncate text-[10px] text-muted-foreground">“{inv.reason}”</span>}
      </div>
      <div className="relative overflow-hidden rounded-[12px] shadow-[0_10px_22px_-14px_rgba(0,0,0,0.55)]">
        <TicketArt
          ticket={{
            title: inv.title || '未命名剧目',
            no: '邀请',
            charName: inv.charName,
            userName: inv.userName,
            worldview: inv.worldview,
            category: inv.category,
          }}
          seed={inv.id}
        />
        <span className="absolute left-3 top-3 rounded-full bg-background/90 px-2 py-0.5 text-[9px] font-medium tracking-[0.12em] text-foreground">
          戏外邀请
        </span>
      </div>
      {inv.hook && <p className="mt-2.5 text-[12.5px] leading-relaxed text-foreground">“{inv.hook}”</p>}
      {inv.opening && (
        <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">开场：{inv.opening}</p>
      )}
      <div className="mt-3 grid grid-cols-[1fr_auto_auto] gap-2">
        <button
          type="button"
          onClick={onAccept}
          disabled={busy}
          data-testid="ticket-invite-accept"
          className="rounded-full bg-foreground px-4 py-2 text-[12px] font-medium text-background transition active:scale-[0.98] disabled:opacity-50"
        >
          开拍
        </button>
        <button
          type="button"
          onClick={onSwap}
          disabled={busy || inv.swapCount >= 2}
          data-testid="ticket-invite-swap"
          className="rounded-full border border-chat-line px-3 py-2 text-[11.5px] text-foreground transition active:scale-[0.98] disabled:opacity-40"
        >
          换一个
        </button>
        <button
          type="button"
          onClick={onDecline}
          disabled={busy}
          data-testid="ticket-invite-decline"
          className="rounded-full border border-chat-line px-3 py-2 text-[11.5px] text-muted-foreground transition active:scale-[0.98] disabled:opacity-40"
        >
          先不了
        </button>
      </div>
    </div>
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
          className="relative -mb-[3.5%] pt-3 first:pt-0 last:mb-0"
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
