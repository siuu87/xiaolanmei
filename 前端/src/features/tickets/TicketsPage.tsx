/**
 * 夜航船（2026-12-17，v4）：票夹列表页（草图 f01）。
 *
 * 一页看全所有船票：
 *   - 最上面是 pending 邀请（金点，点开进邀请页，看详情再决定开不开）；
 *   - 下面是自己的对戏票（→ 票内页）和已生成的小剧场（→ 阅读页）；
 *   - 票堆下方是点阵乌篷船背景（20% 不透明度）和一句提示「点开一张船票，进里面再决定开不开。」；
 *   - 右上「窗口」进通讯录，「+」打开新建船票弹层（只建对戏票；小剧场在聊天里发 `$` 指令生成）。
 *
 * 世界观筛选沿用旧交互：点右上筛选胶囊或点票面右侧白票根，按世界观过滤票堆。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Check, ChevronDown, Layers3, Loader2, MessageCircle, Plus, Ticket as TicketIcon } from 'lucide-react';
import { PageShell } from '@/components/PageShell';
import { getPendingInvitation, listTickets, type TicketDTO, type TicketInvitation } from '@/lib/api/tickets';
import { cn } from '@/lib/utils';
import { BoatBackground } from './BoatBackground';
import { NewTicketSheet } from './NewTicketSheet';
import { TicketArt, type TicketFace } from './TicketArt';

/** 世界观为空的老票统一归到「未归类」 */
const UNGROUPED = '未归类';
const worldKeyOf = (t: { worldview?: string | null }): string => (t.worldview || '').trim() || UNGROUPED;

interface StackRow {
  key: string;
  kind: 'invite' | 'ticket';
  seed: string;
  to: string;
  face: TicketFace;
  /** 整行（含票面文字）的 testid：邀请行是 ticket-invite-card，普通票是 ticket-row-<id> */
  rowTestId: string;
  /** 盖在票面上的透明点击层：邀请行是 ticket-invite-open，普通票是 ticket-open-<id> */
  openTestId: string;
  worldKey: string;
  title: string;
}

export function TicketsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const worldview = searchParams.get('worldview') || '';

  const [tickets, setTickets] = useState<TicketDTO[]>([]);
  const [invite, setInvite] = useState<TicketInvitation | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [catOpen, setCatOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const catRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [list, pend] = await Promise.all([listTickets(), getPendingInvitation()]);
      setTickets(list);
      setInvite(pend.pending ?? null);
      setErr('');
    } catch (e) {
      if (!silent) setErr(e instanceof Error && e.message ? e.message : '船票没读出来，稍后再试');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // pending 邀请每 5s 静默刷一次（聊天里刚生成的票，列表顶上能及时冒出来）；回前台时整页静默刷新
  useEffect(() => {
    const tick = () => {
      getPendingInvitation()
        .then(({ pending }) => setInvite(pending ?? null))
        .catch(() => {});
    };
    const timer = window.setInterval(tick, 5000);
    const onFocus = () => {
      void load(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [load]);

  // 点下拉外面收起世界观筛选
  useEffect(() => {
    if (!catOpen) return;
    const onDown = (e: PointerEvent) => {
      if (catRef.current && !catRef.current.contains(e.target as Node)) setCatOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [catOpen]);

  const goWorldview = (w: string) => {
    const next = new URLSearchParams(searchParams);
    if (w) next.set('worldview', w);
    else next.delete('worldview');
    setSearchParams(next, { replace: true });
  };

  const pendingInvite = invite && invite.status === 'pending' ? invite : null;

  // 筛选胶囊：全部 + 按世界观分组（含 pending 邀请，票堆里它也在）
  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of tickets) {
      const k = worldKeyOf(t);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    if (pendingInvite) {
      const k = worldKeyOf(pendingInvite);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const groups = Array.from(counts.entries())
      .map(([value, count]) => ({ value, label: value, count }))
      .sort((a, b) => {
        const ua = a.value === UNGROUPED ? 1 : 0;
        const ub = b.value === UNGROUPED ? 1 : 0;
        return ua - ub || b.count - a.count || a.value.localeCompare(b.value, 'zh');
      });
    return [{ value: '', label: '全部', count: tickets.length + (pendingInvite ? 1 : 0) }, ...groups];
  }, [tickets, pendingInvite]);

  const shown = useMemo(
    () => (worldview ? tickets.filter((t) => worldKeyOf(t) === worldview) : tickets),
    [tickets, worldview],
  );
  const showInvite = !!pendingInvite && (!worldview || worldKeyOf(pendingInvite) === worldview);
  const total = shown.length + (showInvite ? 1 : 0);

  const rows = useMemo<StackRow[]>(() => {
    const out: StackRow[] = [];
    if (pendingInvite && showInvite) {
      out.push({
        key: `invite-${pendingInvite.id}`,
        kind: 'invite',
        seed: pendingInvite.id,
        to: `/tickets/invitations/${pendingInvite.id}`,
        face: {
          title: pendingInvite.title || '新到的船票',
          no: '邀请',
          charName: pendingInvite.charName || '—',
          userName: pendingInvite.userName || '—',
          worldview: pendingInvite.worldview || '',
          category: pendingInvite.category || '',
          hook: pendingInvite.hook || '',
        },
        rowTestId: 'ticket-invite-card',
        openTestId: 'ticket-invite-open',
        worldKey: worldKeyOf(pendingInvite),
        title: pendingInvite.title || '新到的船票',
      });
    }
    for (const t of shown) {
      const hasStory = t.mode === 'side' && !!((t.story || '').trim());
      out.push({
        key: `ticket-${t.id}`,
        kind: 'ticket',
        seed: t.id,
        to: hasStory ? `/tickets/${t.id}/read` : `/tickets/${t.id}`,
        face: {
          title: t.title || '未命名船票',
          no: t.no || '',
          charName: t.charName || '—',
          userName: t.userName || '—',
          worldview: t.worldview || '',
          category: t.category || '',
          hook: t.hook || '',
        },
        rowTestId: `ticket-row-${t.id}`,
        openTestId: `ticket-open-${t.id}`,
        worldKey: worldKeyOf(t),
        title: t.title || '未命名船票',
      });
    }
    return out;
  }, [pendingInvite, showInvite, shown]);

  const emptyHint = worldview ? '这个世界观里还没有船票' : '还没有船票';

  return (
    <PageShell
      title="夜航船"
      eyebrow="NIGHT FERRY"
      backTo="/chat"
      className="tickets-page"
      testId="tickets-page"
      bodyClassName="pb-5"
      right={
        <>
          <button
            type="button"
            onClick={() => navigate('/tickets/chat')}
            aria-label="打开窗口"
            title="打开窗口"
            data-testid="tickets-to-chat"
            className="flex h-8 items-center gap-1.5 rounded-full border border-chat-line bg-surface px-3 text-[11px] text-muted-foreground transition active:scale-[0.98]"
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden /> 窗口
          </button>
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            aria-label="新建船票"
            title="新建船票"
            data-testid="tickets-new"
            className="icon-btn h-8 w-8"
          >
            <Plus className="h-4 w-4" aria-hidden />
          </button>
        </>
      }
    >
      {/* 内容不足一屏时，把「船 + 提示」推到页面底部（mt-auto），票多时自然跟在票堆后 */}
      <div data-testid="tickets-open" className="tickets-list-fill flex flex-col">
        {/* 一行：张数 + 世界观筛选 */}
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-[12px] text-muted-foreground">
            {worldview ? <span className="text-foreground">「{worldview}」· </span> : null}
            {total} 张船票
          </p>
          <div ref={catRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setCatOpen((v) => !v)}
              data-testid="tickets-category"
              aria-expanded={catOpen}
              aria-haspopup="listbox"
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-[11px] text-foreground shadow-sm transition active:scale-[0.98]"
            >
              <Layers3 className="h-3 w-3 text-muted-foreground" aria-hidden />
              <span className="text-muted-foreground">世界观</span>
              <span className="max-w-[110px] truncate font-medium">{worldview || '全部'}</span>
              <ChevronDown
                className={cn('h-3 w-3 text-muted-foreground transition-transform', catOpen && 'rotate-180')}
                aria-hidden
              />
            </button>

            {catOpen && (
              <div
                data-testid="ticket-category-panel"
                className="absolute right-0 top-full z-40 mt-1.5 w-[220px] rounded-[12px] border border-border bg-surface p-1 shadow-[0_14px_30px_-14px_rgba(0,0,0,0.5)]"
              >
                <div className="max-h-[264px] space-y-0.5 overflow-y-auto">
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
                          active
                            ? 'bg-foreground text-background'
                            : 'bg-surface-2 text-foreground active:opacity-80',
                        )}
                      >
                        <span className="min-w-0 truncate">{item.label}</span>
                        <span className="flex shrink-0 items-center gap-1.5 text-[10px] opacity-65">
                          {item.count} 张
                          {active && <Check className="h-2.5 w-2.5 opacity-100" aria-hidden />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {err && rows.length === 0 ? (
          <div className="rounded-[16px] border border-border bg-card px-6 py-10 text-center shadow-sm">
            <p className="text-[13px] leading-relaxed text-muted-foreground">{err}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-4 rounded-full bg-foreground px-4 py-2 text-[12px] text-background transition active:scale-[0.98]"
            >
              再读一次
            </button>
          </div>
        ) : loading && rows.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-20 text-[12px] text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            正在翻船票…
          </div>
        ) : rows.length === 0 ? (
          <div
            data-testid="tickets-empty"
            className="rounded-[16px] border border-border bg-card px-6 py-10 text-center shadow-sm"
          >
            <TicketIcon className="mx-auto h-7 w-7 text-muted-foreground" strokeWidth={1.6} aria-hidden />
            <p className="mt-3 text-[14px] font-medium text-foreground">{emptyHint}</p>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
              新建一张船票，写个标题和两个人，开船就有戏了。
            </p>
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              className="mt-4 rounded-full bg-foreground px-4 py-2 text-[12px] text-background transition active:scale-[0.98]"
            >
              新建一张船票
            </button>
          </div>
        ) : (
          <div data-testid="ticket-stack" className="relative pt-1.5">
            {/* 左竖栏后内容区变窄（390 屏为 334），票面等比缩小（高 ~96）；重叠从 11px 收到 6px，
                否则第 2/3 张右侧「世界观」stub 会被上一张票盖住（点不到本行）。 */}
            {rows.map((row, i) => (
              <div
                key={row.key}
                data-testid={row.rowTestId}
                className={cn('relative', i > 0 && '-mt-[6px]')}
                style={{
                  zIndex: rows.length - i,
                  transform: `rotate(${i % 2 === 0 ? -0.6 : 0.7}deg) translateX(${(i % 3) * 4 - 4}px)`,
                }}
              >
                {/* pending 邀请：左上角一枚金点，跟普通票区分开 */}
                {row.kind === 'invite' && (
                  <span
                    aria-hidden
                    data-testid="ticket-invite-dot"
                    className="absolute -left-1 -top-1 z-20 h-[11px] w-[11px] rounded-full bg-gold ring-[3px] ring-page-bg"
                  />
                )}
                <div className="rounded-[12px] shadow-[0_10px_24px_-14px_rgba(25,20,14,0.55)]">
                  <TicketArt
                    ticket={row.face}
                    seed={row.seed}
                    onStubClick={() => goWorldview(row.worldKey)}
                  />
                </div>
                <button
                  type="button"
                  data-testid={row.openTestId}
                  aria-label={row.kind === 'invite' ? `打开邀请：${row.title}` : `打开船票：${row.title}`}
                  onClick={() => navigate(row.to)}
                  className="absolute inset-y-0 left-0 w-[79%] rounded-l-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/60"
                />
              </div>
            ))}
          </div>
        )}

        {/* 页面底部：点阵乌篷船背景（整船 20%，不拦点击）+ 一句提示；票少时贴底、票多时跟后。
            2026-12-21 体验修复轮：0 张票时只剩上面一个空状态，不再放「点开一张船票…」——
            没票可点，两段引导会互相打架；有票（rows.length > 0）才显示。 */}
        {!loading && rows.length > 0 && (
          <div className="mt-auto pt-2">
            <BoatBackground className="mx-auto w-full" />
            <p className="mt-1 text-center text-[11.5px] leading-relaxed text-muted-foreground">
              点开一张船票，进里面再决定开不开。
            </p>
          </div>
        )}
      </div>

      <NewTicketSheet
        open={sheetOpen}
        onClose={() => {
          setSheetOpen(false);
          void load(true);
        }}
        onCreated={(ticketId) => {
          setSheetOpen(false);
          navigate(`/tickets/${ticketId}`);
        }}
      />
    </PageShell>
  );
}

export default TicketsPage;
