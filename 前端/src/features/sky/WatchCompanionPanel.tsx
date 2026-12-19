/**
 * TA 陪看面板（M3 观影可用化）
 *
 * 嵌在观影页：移动端在播放器下方（可折叠），桌面是右侧栏。固定深色电影页里的暖纸色气泡，不跳戏。
 *
 * 生命周期：
 *  - 一段「一起看」= sessionKey `watch-${itemId || title}-${YYYY-MM-DD}`；挂载/换片时拉历史。
 *  - 开播（用户点播放且片源标题非空）自动 opening 一次；已有开场白（历史里 kind='open'）不重复要。
 *  - 发送走 chat（timeSec = 当前 video.currentTime）；结束（onended / 剩余<1s）或点「看完了，说两句」→ review。
 *  - 短评卡：收进片单（watchlist 标 watched + note 追加短评）/ 写进日记（现有日记 API，失败降级复制文本）/
 *    写进记忆（现有 memories API，失败提示）。
 *  - 模型不在（后端 503）→ 状态显示「模型不在，先没法陪你聊」+ 可重试；不挡播放。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  ListPlus,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { newId } from '@/lib/id';
import { createDiary } from '@/lib/api/home';
import { createMemory } from '@/lib/api/memories';
import type { WatchCatalogItem } from '@/lib/api/watchCatalog';
import {
  companionChat,
  companionOpening,
  companionReview,
  listCompanionMessages,
  type CompanionMessage,
} from '@/lib/api/watchCompanion';
import {
  isPlayableUrl,
  normalizeCategory,
  useWatchListStore,
  type WatchItem,
} from './watchListStore';

const MODEL_DOWN_TEXT = '模型不在，先没法陪你聊';

export interface WatchCompanionPanelProps {
  /** 当前 sessionKey；没有片子时为空串（面板仍显示，但输入/短评禁用） */
  sessionKey: string;
  title: string;
  itemId?: string | null;
  description?: string;
  /** 是否有片子挂上来了（片单条目或片源） */
  active: boolean;
  playing: boolean;
  /** 播放结束信号：onended / 剩余 <1s 时 +1（换片时归零） */
  endTick: number;
  /** 读当前播放秒数（video.currentTime） */
  getTimeSec: () => number;
  /** 当前挂在银幕上的片单条目（收进片单时优先更新它） */
  currentItem: WatchItem | null;
  /** 当前正在放的找片目录条目（新建片单条目时取分类/许可） */
  catalogItem: WatchCatalogItem | null;
  /** 当前片源地址（含 url 的片单条目 / 找片 / 手动连接） */
  sourceUrl: string | null;
  onToast: (msg: string) => void;
}

function errText(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e ?? '');
  return s.trim().slice(0, 140) || '请求失败';
}

function roundTime(sec: number): number {
  if (!Number.isFinite(sec) || sec < 0) return 0;
  return Math.round(sec * 10) / 10;
}

/** 消息气泡时间：mm:ss（超过一小时按总分钟数显示，如 62:05） */
function fmtClock(sec: number): string {
  const t = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function todayStr(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 合并消息：按 id 去重 + 按 createdAt 升序（同一毫秒 user 在前） */
function mergeMessages(prev: CompanionMessage[], incoming: CompanionMessage[]): CompanionMessage[] {
  const byId = new Map<string, CompanionMessage>();
  for (const m of prev) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  const rank = (m: CompanionMessage) => (m.role === 'user' ? 0 : 1);
  return [...byId.values()].sort(
    (a, b) => a.createdAt - b.createdAt || rank(a) - rank(b),
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 走下面的兜底 */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

type RetryAction =
  | { kind: 'opening' }
  | { kind: 'review'; text?: string }
  | { kind: 'chat'; text: string; tempId: string; timeSec: number }
  | null;
type Busy = 'list' | 'diary' | 'memory' | null;

export function WatchCompanionPanel({
  sessionKey,
  title,
  itemId,
  description,
  active,
  playing,
  endTick,
  getTimeSec,
  currentItem,
  catalogItem,
  sourceUrl,
  onToast,
}: WatchCompanionPanelProps) {
  const [messages, setMessages] = useState<CompanionMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [opening, setOpening] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [review, setReview] = useState('');
  const [offline, setOffline] = useState(false);
  const [errorDetail, setErrorDetail] = useState('');
  const [retryAction, setRetryAction] = useState<RetryAction>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [listed, setListed] = useState(false);
  const [diaryDone, setDiaryDone] = useState(false);
  const [memoryDone, setMemoryDone] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const openingCalledRef = useRef(false);
  const reviewingRef = useRef(false);
  const autoReviewedRef = useRef(false);
  /** 当前 session 的历史是否已拉过（切片时先拉历史再决定是否发开场白，避免「已有开场白还重复发」的竞态） */
  const histLoadedRef = useRef('');
  const [histFor, setHistFor] = useState('');
  /** 发送/回顾时用的最新标题等，避免异步闭包拿旧值 */
  const sessionRef = useRef({ sessionKey, title, itemId: itemId ?? null, description: description ?? '' });
  sessionRef.current = { sessionKey, title, itemId: itemId ?? null, description: description ?? '' };

  const bubbles = useMemo(() => messages.filter((m) => m.kind !== 'review'), [messages]);

  const setOnline = useCallback(() => {
    setOffline(false);
    setErrorDetail('');
    setRetryAction(null);
  }, []);

  /* ------------------------- 换片/首次：重置 + 拉历史 ------------------------- */
  useEffect(() => {
    setMessages([]);
    setDraft('');
    setReview('');
    setOffline(false);
    setErrorDetail('');
    setRetryAction(null);
    setListed(false);
    setDiaryDone(false);
    setMemoryDone(false);
    openingCalledRef.current = false;
    reviewingRef.current = false;
    autoReviewedRef.current = false;
    histLoadedRef.current = '';
    setHistFor('');
    if (!sessionKey) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await listCompanionMessages(sessionKey);
        if (cancelled) return;
        const list = Array.isArray(res.messages) ? res.messages : [];
        if (list.some((m) => m.kind === 'open')) openingCalledRef.current = true;
        const lastReview = [...list].reverse().find((m) => m.kind === 'review');
        if (lastReview) setReview(lastReview.content);
        setMessages((prev) => mergeMessages(prev, list));
      } catch {
        /* 历史拉不到不挡事：开播时 opening 仍会尝试；失败会落到状态提示 */
      } finally {
        if (!cancelled) {
          histLoadedRef.current = sessionKey;
          setHistFor(sessionKey);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionKey]);

  /* ------------------------------- 开播自动 opening ------------------------------- */
  const runOpening = useCallback(async () => {
    const s = sessionRef.current;
    if (!s.sessionKey || !s.title) return;
    setOpening(true);
    try {
      const res = await companionOpening({
        sessionKey: s.sessionKey,
        title: s.title,
        itemId: s.itemId ?? undefined,
        timeSec: roundTime(getTimeSec()),
        description: s.description || undefined,
      });
      if (res.reply && res.reply.sessionKey === s.sessionKey) {
        setMessages((prev) => mergeMessages(prev, [res.reply]));
      }
      setOpening(false);
      setOnline();
    } catch (e) {
      setOpening(false);
      setOffline(true);
      setErrorDetail(errText(e));
      setRetryAction({ kind: 'opening' });
    }
  }, [getTimeSec, setOnline]);

  useEffect(() => {
    if (!active || !playing || !sessionKey) return;
    // 等这个 session 的历史回来再判断：历史上已有开场白 → 不再重复发；历史拉不到 → 仍尝试一次
    if (histFor !== sessionKey) return;
    if (openingCalledRef.current) return;
    openingCalledRef.current = true;
    void runOpening();
  }, [active, playing, sessionKey, histFor, runOpening]);

  /* --------------------------------- 发送聊天 --------------------------------- */
  /**
   * 发一句给 TA。
   * - 正常发送：先在界面放一条乐观 user 气泡（tempId），成功后用后端落库的 userMessage + reply 替换。
   * - 失败重试（retry）：沿用失败时留在界面上的那条 user 气泡（existingTempId），不重复插入。
   */
  const sendText = useCallback(
    async (raw: string, retryOpts?: { existingTempId?: string; timeSec?: number }) => {
      const s = sessionRef.current;
      const text = raw.trim();
      if (!text || sending || !active || !s.sessionKey || !s.title) return;
      // 万一没点播放就先开口：补一次开场白（每个 session 仍只一次）
      if (!openingCalledRef.current && histLoadedRef.current === s.sessionKey) {
        openingCalledRef.current = true;
        void runOpening();
      }
      const timeSec = retryOpts?.timeSec ?? roundTime(getTimeSec());
      let tempId = retryOpts?.existingTempId ?? '';
      if (!tempId) {
        tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const optimistic: CompanionMessage = {
          id: tempId,
          sessionKey: s.sessionKey,
          title: s.title,
          itemId: s.itemId,
          timeSec,
          role: 'user',
          content: text,
          kind: 'chat',
          createdAt: Date.now(),
        };
        setMessages((prev) => [...prev, optimistic]);
      }
      setDraft('');
      setSending(true);
      try {
        const res = await companionChat({
          sessionKey: s.sessionKey,
          title: s.title,
          itemId: s.itemId ?? undefined,
          timeSec,
          text,
        });
        setMessages((prev) => {
          const cleaned = prev.filter((m) => m.id !== tempId);
          const incoming = [res.userMessage, res.reply].filter(Boolean) as CompanionMessage[];
          return mergeMessages(cleaned, incoming);
        });
        setOnline();
      } catch (e) {
        // 用户那句留在界面上（后端也保留了 user 行）；状态行提示模型不在
        setOffline(true);
        setErrorDetail(errText(e));
        setRetryAction({ kind: 'chat', text, tempId, timeSec });
      } finally {
        setSending(false);
      }
    },
    [active, getTimeSec, runOpening, sending, setOnline],
  );

  const send = useCallback(() => {
    void sendText(draft);
  }, [draft, sendText]);

  /* --------------------------------- 短评 --------------------------------- */
  const runReview = useCallback(
    async (userText?: string) => {
      const s = sessionRef.current;
      if (!s.sessionKey || !s.title || reviewingRef.current) return;
      reviewingRef.current = true;
      setReviewing(true);
      try {
        const res = await companionReview({
          sessionKey: s.sessionKey,
          title: s.title,
          itemId: s.itemId ?? undefined,
          text: userText?.trim() || undefined,
        });
        const text = (res.review || res.reply?.content || '').trim();
        if (res.reply && res.reply.sessionKey === s.sessionKey) {
          setMessages((prev) => mergeMessages(prev, [res.reply]));
        }
        setReview(text);
        setOnline();
        if (!text) {
          setOffline(true);
          setErrorDetail('短评是空的，再试一次');
          setRetryAction({ kind: 'review', text: userText });
        }
      } catch (e) {
        setOffline(true);
        setErrorDetail(errText(e));
        setRetryAction({ kind: 'review', text: userText });
        if (userText) setDraft((d) => d || userText);
        onToast(MODEL_DOWN_TEXT);
      } finally {
        reviewingRef.current = false;
        setReviewing(false);
      }
    },
    [onToast, setOnline],
  );

  const onReviewClick = () => {
    if (!active || reviewing) return;
    // 输入框里写了的当作「我的观后感」一起带给 TA；没写就让 TA 自己说
    const t = draft.trim();
    if (t) setDraft('');
    void runReview(t || undefined);
  };

  /* -------------------------------- 播放结束自动短评 -------------------------------- */
  useEffect(() => {
    if (!sessionKey || endTick <= 0 || autoReviewedRef.current) return;
    autoReviewedRef.current = true;
    void runReview();
    // 只在结束信号/换片时触发；runReview 内部读 sessionRef 最新值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endTick, sessionKey]);

  const retry = () => {
    const r = retryAction;
    if (!r || !active || !sessionKey || sending || reviewing) return;
    setRetryAction(null);
    if (r.kind === 'opening') void runOpening();
    else if (r.kind === 'review') void runReview(r.text);
    else void sendText(r.text, { existingTempId: r.tempId, timeSec: r.timeSec });
  };

  /* ------------------------------- 短评卡三件事 ------------------------------- */
  const addReviewToList = () => {
    if (!review || busy) return;
    const store = useWatchListStore.getState();
    const url = isPlayableUrl(sourceUrl)
      ? sourceUrl!.trim()
      : isPlayableUrl(currentItem?.url)
        ? currentItem!.url!.trim()
        : null;
    const existing = currentItem
      ? store.items.find((x) => x.id === currentItem.id)
      : store.items.find((x) => (url && x.url === url) || x.title === title);
    const appendNote = (old?: string) => {
      const base = (old ?? '').trim();
      if (base.includes(review)) return base;
      return base ? `${base}\n${review}` : review;
    };
    if (existing) {
      store.update(existing.id, {
        status: 'watched',
        note: appendNote(existing.note),
        ...(url && !isPlayableUrl(existing.url) ? { url } : {}),
      });
    } else {
      store.add({
        title,
        category: currentItem?.category ?? normalizeCategory(catalogItem?.category ?? ''),
        status: 'watched',
        note: review,
        source: 'manual',
        url,
      });
    }
    setListed(true);
    onToast('已收进片单 · 标记为看完的');
  };

  const writeDiary = async () => {
    if (!review || busy) return;
    setBusy('diary');
    const now = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    const date = todayStr(now);
    const time = `${p(now.getHours())}:${p(now.getMinutes())}`;
    const lines = messages
      .filter((m) => m.kind === 'chat')
      .slice(-6)
      .map((m) => `${m.role === 'user' ? '我' : '白起'}：${m.content}`);
    const content = [
      `一起看《${title}》`,
      '',
      review,
      ...(lines.length ? ['', '—— 放映时的几句对话 ——', ...lines] : []),
    ].join('\n');
    try {
      await createDiary({
        id: newId(),
        date,
        author: 'me',
        content,
        time,
        tags: ['一起看', title],
      });
      setDiaryDone(true);
      onToast('已写进今天的日记');
    } catch {
      // 降级：复制文本 + 提示，用户可手动贴进日记
      const copied = await copyText(content);
      onToast(
        copied
          ? '日记没写成，内容已复制，可以手动贴进日记'
          : '日记没写成，稍后再试',
      );
    } finally {
      setBusy(null);
    }
  };

  const writeMemory = async () => {
    if (!review || busy) return;
    setBusy('memory');
    try {
      await createMemory({
        category: 'event',
        content: `和 TA 一起看了《${title}》：${review}`,
        importance: 3,
        relatedEntity: title,
      });
      setMemoryDone(true);
      onToast('已写进记忆');
    } catch {
      onToast('记忆没存上，稍后再试');
    } finally {
      setBusy(null);
    }
  };

  /* --------------------------------- 滚动到底 --------------------------------- */
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [bubbles.length, opening, review]);

  const typing = opening || (sending && bubbles.length === 0);
  const bodyHidden = collapsed;

  return (
    <section
      data-testid="watch-companion"
      aria-label="TA 陪看"
      className="w-full rounded-[16px] border border-white/10 bg-watch-surface p-3 text-watch-fg shadow-[0_18px_40px_-28px_rgba(0,0,0,0.9)]"
    >
      {/* 标题 + 状态 */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <span
            aria-hidden
            className="mt-[1px] flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-watch-gold/15 text-[11px] text-watch-gold ring-1 ring-watch-gold/30"
          >
            起
          </span>
          <div className="min-w-0">
            <p className="text-[13px] font-medium leading-tight tracking-[0.04em] text-watch-fg">TA 陪看</p>
            <div className="mt-[3px] flex items-center gap-1.5">
              <span
                aria-hidden
                className={cn(
                  'h-[6px] w-[6px] shrink-0 rounded-full',
                  offline ? 'bg-red-400' : 'bg-emerald-400',
                )}
              />
              <span
                data-testid="watch-companion-status"
                data-state={offline ? 'offline' : 'online'}
                className={cn(
                  'truncate text-[10px] leading-none',
                  offline ? 'text-red-300' : 'text-watch-meta',
                )}
              >
                {offline ? MODEL_DOWN_TEXT : '在线'}
              </span>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-label={collapsed ? '展开 TA 陪看' : '收起 TA 陪看'}
          aria-expanded={!collapsed}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-watch-capsule text-watch-meta transition hover:text-watch-fg lg:hidden"
        >
          {collapsed ? <ChevronDown className="h-[15px] w-[15px]" /> : <ChevronUp className="h-[15px] w-[15px]" />}
        </button>
      </div>

      {offline && errorDetail && (
        <div className="mt-2 flex items-start justify-between gap-2 rounded-[10px] bg-red-500/10 px-2.5 py-1.5">
          <p className="min-w-0 flex-1 break-words text-[10px] leading-relaxed text-red-200/85">
            原因：{errorDetail}
          </p>
          {retryAction && active && (
            <button
              type="button"
              data-testid="watch-companion-retry"
              onClick={retry}
              className="flex shrink-0 items-center gap-1 rounded-full bg-watch-capsule px-2 py-[3px] text-[10px] text-watch-gold"
            >
              <RefreshCw className="h-[11px] w-[11px]" /> 再试一次
            </button>
          )}
        </div>
      )}

      {!bodyHidden && (
        <>
          {/* 消息气泡 */}
          <div
            ref={listRef}
            data-testid="watch-companion-messages"
            className="scrollbar-none mt-3 max-h-[280px] space-y-2.5 overflow-y-auto overscroll-contain pr-0.5 lg:max-h-[42vh]"
          >
            {bubbles.length === 0 && !typing && (
              <p className="rounded-[12px] bg-watch-capsule/70 px-3 py-3 text-center text-[11px] leading-relaxed text-watch-meta">
                {active
                  ? '点播放，TA 就坐过来陪你一起看；想说什么也可以直接在这儿说。'
                  : '挑一部片开播，TA 就坐过来陪你一起看。'}
              </p>
            )}
            {bubbles.map((m) => {
              const mine = m.role === 'user';
              return (
                <div
                  key={m.id}
                  data-testid="watch-companion-msg"
                  data-role={m.role}
                  data-kind={m.kind}
                  className={cn('flex w-full gap-1.5', mine ? 'flex-row-reverse' : 'flex-row')}
                >
                  {!mine && (
                    <span
                      aria-hidden
                      className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-watch-gold/15 text-[10px] text-watch-gold"
                    >
                      起
                    </span>
                  )}
                  <div className={cn('flex max-w-[84%] flex-col', mine ? 'items-end' : 'items-start')}>
                    <div
                      className={cn(
                        'whitespace-pre-wrap break-words rounded-[14px] px-3 py-2 text-[12px] leading-[1.65]',
                        mine
                          ? 'rounded-br-[4px] bg-watch-gold text-[#2b1c0e]'
                          : 'rounded-bl-[4px] bg-[#f4ead6] text-[#2b241b]',
                      )}
                    >
                      {m.content}
                    </div>
                    <span className="mt-[3px] px-1 text-[9px] tabular-nums leading-none text-watch-dim">
                      {mine ? '我' : '白起'} · {fmtClock(m.timeSec)}
                    </span>
                  </div>
                </div>
              );
            })}
            {typing && (
              <div className="flex w-full gap-1.5" data-testid="watch-companion-typing">
                <span
                  aria-hidden
                  className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-watch-gold/15 text-[10px] text-watch-gold"
                >
                  起
                </span>
                <div className="flex items-center gap-1.5 rounded-[14px] rounded-bl-[4px] bg-watch-capsule px-3 py-2 text-[11px] text-watch-meta">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {opening ? 'TA 正在坐过来…' : 'TA 正在想…'}
                </div>
              </div>
            )}
          </div>

          {/* 短评卡 */}
          {review && (
            <div
              data-testid="watch-review-card"
              className="mt-3 rounded-[14px] border border-watch-gold/35 bg-[#f6eedc] p-3 text-[#2b241b] shadow-[0_14px_30px_-22px_rgba(0,0,0,0.9)]"
            >
              <div className="flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-[#a07a2c]" />
                <span className="text-[11px] font-medium tracking-[0.08em] text-[#7a5a22]">
                  TA 的短评 · 《{title}》
                </span>
              </div>
              <p className="mt-2 whitespace-pre-wrap break-words text-[12px] leading-[1.75]">{review}</p>
              <div className="mt-3 grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  data-testid="watch-review-to-list"
                  onClick={addReviewToList}
                  disabled={busy !== null || listed}
                  className={cn(
                    'flex h-[34px] items-center justify-center gap-1 rounded-[10px] px-1 text-[10.5px] font-medium transition active:scale-[0.98] disabled:opacity-70',
                    listed ? 'bg-[#2f5d50] text-[#f4ead6]' : 'bg-[#2b241b] text-[#f6eedc] hover:bg-[#3a3024]',
                  )}
                >
                  {listed ? <Check className="h-3 w-3" /> : <ListPlus className="h-3 w-3" />}
                  {listed ? '已收进片单' : '收进片单'}
                </button>
                <button
                  type="button"
                  data-testid="watch-review-to-diary"
                  onClick={() => void writeDiary()}
                  disabled={busy !== null || diaryDone}
                  className={cn(
                    'flex h-[34px] items-center justify-center gap-1 rounded-[10px] px-1 text-[10.5px] font-medium transition active:scale-[0.98] disabled:opacity-70',
                    diaryDone ? 'bg-[#2f5d50] text-[#f4ead6]' : 'bg-[#2b241b] text-[#f6eedc] hover:bg-[#3a3024]',
                  )}
                >
                  {busy === 'diary' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : diaryDone ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <BookOpen className="h-3 w-3" />
                  )}
                  {diaryDone ? '已写进日记' : '写进日记'}
                </button>
                <button
                  type="button"
                  data-testid="watch-review-to-memory"
                  onClick={() => void writeMemory()}
                  disabled={busy !== null || memoryDone}
                  className={cn(
                    'flex h-[34px] items-center justify-center gap-1 rounded-[10px] px-1 text-[10.5px] font-medium transition active:scale-[0.98] disabled:opacity-70',
                    memoryDone ? 'bg-[#2f5d50] text-[#f4ead6]' : 'bg-[#2b241b] text-[#f6eedc] hover:bg-[#3a3024]',
                  )}
                >
                  {busy === 'memory' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : memoryDone ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <Brain className="h-3 w-3" />
                  )}
                  {memoryDone ? '已写进记忆' : '写进记忆'}
                </button>
              </div>
            </div>
          )}

          {/* 输入 + 发送 */}
          <form
            className="mt-3 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <input
              data-testid="watch-companion-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={active ? '跟 TA 说点什么…' : '先挑一部片开播，TA 就坐过来'}
              aria-label="跟 TA 说点什么"
              disabled={!active || sending}
              maxLength={500}
              autoComplete="off"
              className="h-[38px] min-w-0 flex-1 rounded-full border border-white/10 bg-watch-capsule px-3.5 text-[12px] text-watch-fg outline-none transition placeholder:text-watch-dim focus:border-watch-gold/50 disabled:opacity-60"
            />
            <button
              type="submit"
              data-testid="watch-companion-send"
              aria-label="发送"
              disabled={!active || sending}
              className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full bg-watch-gold text-[#2b1c0e] transition hover:brightness-105 active:scale-95 disabled:opacity-40"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </button>
          </form>

          {/* 看完了，说两句 */}
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="min-w-0 flex-1 text-[10px] leading-snug text-watch-dim">
              看完想说两句？先写在上面再点这里，TA 会把你的话一起写进短评。
            </p>
            <button
              type="button"
              data-testid="watch-review"
              onClick={onReviewClick}
              disabled={!active || reviewing}
              className="flex h-[32px] shrink-0 items-center gap-1.5 rounded-full bg-watch-capsule px-3 text-[11px] text-watch-gold ring-1 ring-watch-gold/30 transition hover:bg-watch-gold/10 active:scale-[0.98] disabled:opacity-40"
            >
              {reviewing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {reviewing ? '正在写短评…' : '看完了，说两句'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export default WatchCompanionPanel;
