import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, MessageCircle, Search, Ticket as TicketIcon, X } from 'lucide-react';
import { PageShell } from '@/components/PageShell';
import { AvatarContent } from '@/components/AvatarContent';
import { useProfileStore } from '@/stores/profileStore';
import { listTicketMessages, listTickets, type TicketDTO } from '@/lib/api/tickets';

/**
 * 快速进聊天的「联系人窗口」 `/tickets/chat`（2026-12-15）。
 *
 * 照聊天通讯录的样子：居中标题 + 搜索框 + 一整张圆角卡片列表，
 * 每个剧目是一行「联系人」，副标题写世界观 · 分类和这出剧最近一句话；
 * 点一行直接进**这个剧目自己的聊天页**。最上面固定一行主聊天快捷入口。
 */
export function TicketContactsPage() {
  const navigate = useNavigate();
  const { partnerAvatar, partnerRemark, partnerName } = useProfileStore();
  const [tickets, setTickets] = useState<TicketDTO[]>([]);
  const [lastLines, setLastLines] = useState<Record<string, string>>({});
  const [query, setQuery] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = await listTickets();
        if (!alive) return;
        setTickets(list);
        // 每行附最近一句，让这扇窗口看着像真的会话列表
        const pairs = await Promise.all(
          list.slice(0, 30).map(async (t) => {
            try {
              const msgs = await listTicketMessages(t.id);
              return [t.id, msgs[msgs.length - 1]?.content?.replace(/\s+/g, ' ').slice(0, 40) ?? ''] as const;
            } catch {
              return [t.id, ''] as const;
            }
          }),
        );
        if (alive) setLastLines(Object.fromEntries(pairs));
      } catch (e) {
        if (alive) setErr((e as Error).message || '读取剧目失败');
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const list = useMemo(() => {
    const kw = query.trim().toLowerCase();
    if (!kw) return tickets;
    return tickets.filter((t) =>
      `${t.title} ${t.worldview} ${t.category} ${t.charName} ${t.userName}`.toLowerCase().includes(kw),
    );
  }, [tickets, query]);

  return (
    <PageShell title="窗口" eyebrow="CHAT CONTACTS" className="tickets-page">
      <div className="flex h-9 items-center gap-1.5 rounded-[10px] border border-chat-line bg-surface px-2.5 shadow-sm">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索剧目 / 世界观 / 参演人"
          className="h-full flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
        />
        {query && (
          <button type="button" onClick={() => setQuery('')} aria-label="清空" className="text-muted-foreground">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {err && <p className="mt-2 text-[11.5px] text-destructive">{err}</p>}

      {/* 主聊天快捷入口：剧目是支线，主对话仍然一键可达 */}
      <button
        type="button"
        onClick={() => navigate('/chat')}
        data-testid="contacts-main-chat"
        className="mt-3 flex w-full items-center gap-3 rounded-[14px] bg-surface px-3.5 py-2.5 text-left shadow-sm"
      >
        <span className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-foreground/10 text-xl">
          <AvatarContent value={partnerAvatar || ''} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium text-foreground">
            {partnerRemark || partnerName || '小蓝莓'}
          </span>
          <span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">主聊天 · 日常对话与共同记忆</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>

      <div className="mb-2 mt-4 flex items-center gap-2 px-0.5">
        <span className="text-[10.5px] tracking-[0.18em] text-muted-foreground">剧目 · TICKETS</span>
        <span className="h-px flex-1 bg-border/70" aria-hidden />
        <span className="text-[10.5px] text-muted-foreground">{list.length} 出</span>
      </div>

      {list.length === 0 ? (
        <div className="rounded-[14px] bg-surface px-6 py-9 text-center shadow-sm">
          <TicketIcon className="mx-auto h-7 w-7 text-muted-foreground" strokeWidth={1.6} />
          <p className="mt-3 text-[14px] font-medium text-foreground">
            {query ? '没有匹配的剧目' : '还没有剧目'}
          </p>
          <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
            {query ? '换个关键词试试' : '回开拍新建一个剧本，它就会出现在这里。'}
          </p>
          {!query && (
            <button
              type="button"
              onClick={() => navigate('/tickets')}
              className="mt-4 rounded-full bg-foreground px-4 py-2 text-[12px] text-background"
            >
              回开拍
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-[14px] bg-surface shadow-sm" data-testid="ticket-contacts">
          {list.map((t, i) => (
            <button
              key={t.id}
              type="button"
              onClick={() => navigate(`/tickets/chat/${t.id}`)}
              data-testid={`contact-${t.id}`}
              className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition active:bg-surface-2"
            >
              <span className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[10px] bg-[#151617] text-[15px] font-serif tracking-wider text-[#f3f3f0]">
                {(t.no || String(i + 1)).slice(-2)}
              </span>
              <span
                className={`flex min-w-0 flex-1 flex-col justify-center py-1 ${i < list.length - 1 ? 'border-b border-border/70' : ''}`}
              >
                <span className="truncate text-[14px] font-medium text-foreground">{t.title}</span>
                <span className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                  {lastLines[t.id] || [t.worldview || '未归类', t.category].filter(Boolean).join(' · ') || '还没开演'}
                </span>
              </span>
              <MessageCircle className="h-4 w-4 shrink-0 text-muted-foreground" />
            </button>
          ))}
        </div>
      )}

      <p className="mt-4 px-1 text-[10.5px] leading-relaxed text-muted-foreground">
        每出剧目有自己的聊天页；但聊出来的事仍会进主 AI 的记忆里，记忆不分家。
      </p>
    </PageShell>
  );
}
