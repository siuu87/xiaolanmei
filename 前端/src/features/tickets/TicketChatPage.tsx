import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowDown,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  Loader2,
  PencilLine,
  RefreshCw,
  RotateCcw,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { AvatarContent } from '@/components/AvatarContent';
import { useBack } from '@/lib/navigateBack';
import { useAppStore } from '@/stores/appStore';
import { useProfileStore } from '@/stores/profileStore';
import { streamChat } from '@/lib/api/chatStream';
import { extractMemories } from '@/lib/api/memories';
import {
  applyFinalize,
  clearTicketMessages,
  deleteTicketMessage,
  getTicket,
  listTicketMessages,
  patchTicketMessage,
  postTicketMessage,
  postTicketMessageWithMeta,
  proposeFinalize,
  undoFinalize,
  type FinalizeFields,
  type FinalizeProposal,
  type TicketCard,
  type TicketDTO,
  type TicketMessage,
  type TicketMessageVersion,
} from '@/lib/api/tickets';
import { cn } from '@/lib/utils';
import { STICKERS, resolveSticker } from '@/features/chat/stickers';
import { useStickerStore } from '@/stores/stickerStore';
import {
  collectStickerNames,
  createReplyPacer,
  isPacingEnabled,
  maskStickerDirectives,
  nextBubbleGap,
  nextFirstDelay,
  resolveStickerKey,
  stripStickerDirectives,
} from '@/features/chat/replyFx';
import { ChatTicketCard } from './ChatTicketCard';

/** 重写版本上限（M4 A1）：只保留最近 8 版，超出的丢最旧并调整 rewriteIndex */
const MAX_REWRITE_VERSIONS = 8;

/**
 * R9-A 票聊表情包（2026-12-21）：
 * 后端票聊消息 `content` 必填非空，所以「纯贴图回复」清洗后文本为空时落这个占位；
 * 渲染时 assistant 带 meta.stickers 且正文等于占位 → 只显示贴图气泡，不显示占位文字。
 */
const TICKET_STICKER_ONLY_CONTENT = '[表情]';

/** R9-B 节奏展示态里「尚未落库的末尾 pending 行」的 key（消息行用各自消息 id） */
const STREAMING_PACED_KEY = '__streaming__';

/** R9-A：把 `[表情:名字]` 解析成贴图 key（内置 emoji 优先，其次自定义表情包按名字忽略大小写）。 */
function resolveTicketSticker(name: string): string | null {
  return resolveStickerKey(name, STICKERS, useStickerStore.getState().stickers);
}

/** R9-A：meta.stickers 规整（去空、最多 2），兼容旧数据 / 脏数据 */
function cleanStickerKeys(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .slice(0, 2);
}

/**
 * R9-A 票聊贴图气泡：key 可以是内置 emoji（渲染本地贴图，缺图回退 emoji 字符），
 * 也可以是自定义表情包的 url（直接显示）。data-sticker-key 给 QA 断言用。
 */
function TicketStickerBubble({ stickerKey }: { stickerKey: string }) {
  const img = resolveSticker(stickerKey);
  return (
    <div
      data-testid="chat-sticker-bubble"
      data-sticker-key={stickerKey}
      data-role="assistant"
      aria-label="表情包"
      className="chat-sticker-bubble mt-1.5"
    >
      {img ? (
        <img src={img} alt="表情" draggable={false} className="h-24 w-24 select-none object-contain" />
      ) : (
        <span className="text-6xl leading-none">{stickerKey}</span>
      )}
    </div>
  );
}

/** R9-B 票聊节奏句柄：对 replyFx.createReplyPacer 的薄包装（票聊不拆条，固定单段）。 */
interface TicketPacerHandle {
  /** 流式增量：掩码后的当前整段文本（可能为空） */
  push(raw: string): void;
  /** 流结束：定稿文本/贴图，并推进「首条延迟 / 贴图 +1 gap」节奏；返回清洗结果 */
  finish(raw: string): { text: string; stickers: string[] };
  /** 等节奏把文本与贴图都揭示完（含贴图 gap）；dispose 后永不 resolve */
  whenRevealed(): Promise<void>;
  dispose(): void;
}

/**
 * R9-B 票聊节奏包装（复用 replyFx.createReplyPacer）：
 *  - 票聊保持「一条回复一行 ST 正文」不拆条：segments 始终只有一段（首条延迟后出现、随流增长）；
 *  - 贴图：流结束后再 +1 个 gap 出现（纯贴图 = 首条延迟后出现）；
 *  - onChange 把当前应显示的文本 / 贴图写进 paced 状态；snap.done 时 resolve whenRevealed。
 */
function createTicketPacer(opts: {
  resolve: (name: string) => string | null | undefined;
  onChange: (view: { text: string; stickers: string[] }) => void;
}): TicketPacerHandle {
  const startedAt = Date.now();
  // 与 pacer 共用同一个随机数：firstDelay / gap 都可在外层复算，时间基准一致
  const rnd = Math.random();
  const random = () => rnd;
  const firstAt = startedAt + nextFirstDelay(random);
  const gap = nextBubbleGap(random);
  let finalStickers: string[] = [];
  let resolveRevealed: (() => void) | null = null;
  const revealed = new Promise<void>((res) => {
    resolveRevealed = res;
  });
  let stickerTimer: number | null = null;
  let disposed = false;
  const pacer = createReplyPacer({
    random,
    startedAt,
    onChange: (snap) => {
      if (disposed) return;
      opts.onChange({ text: snap.bubbles[0] ?? '', stickers: snap.stickers ? finalStickers : [] });
      if (snap.done) {
        resolveRevealed?.();
        resolveRevealed = null;
      }
    },
  });
  const update = (segments: string[], done: boolean, hasStickers: boolean) => {
    if (disposed) return;
    pacer.update({ segments, done, hasStickers });
  };
  return {
    push(raw) {
      const masked = maskStickerDirectives(raw);
      update(masked ? [masked] : [], false, false);
    },
    finish(raw) {
      const { text, stickers } = stripStickerDirectives(raw, opts.resolve);
      finalStickers = stickers.slice(0, 2);
      const finalSegs = text ? [text] : [];
      const hasStickers = finalStickers.length > 0;
      // 先把输入定稿成最终全文（不再增长）；此时若已过首条延迟，文字立即显示
      update(finalSegs, false, false);
      if (!hasStickers) {
        update(finalSegs, true, false);
      } else {
        const endedAt = Date.now();
        // 纯贴图：首条延迟后出现；有文字：文本可见（max(firstAt, endedAt)）后再 +1 gap
        const stickerAt =
          finalSegs.length === 0 ? Math.max(firstAt, endedAt) : Math.max(firstAt, endedAt) + gap;
        const delay = Math.max(0, stickerAt - Date.now());
        if (delay <= 0) {
          update(finalSegs, true, true);
        } else {
          if (stickerTimer != null) window.clearTimeout(stickerTimer);
          stickerTimer = window.setTimeout(() => {
            stickerTimer = null;
            update(finalSegs, true, true);
          }, delay);
        }
      }
      return { text, stickers: finalStickers };
    },
    whenRevealed: () => revealed,
    dispose() {
      disposed = true;
      if (stickerTimer != null) {
        window.clearTimeout(stickerTimer);
        stickerTimer = null;
      }
      pacer.dispose();
    },
  };
}

/**
 * 用户 `$` 小剧场指令：把开头的 `$` 染成金色（草图 f08 同款），其余字符原样。
 * 只改第一个字符，不碰 ST 动作/台词的分行逻辑。
 */
function renderDollar(speech: string): ReactNode {
  if (!speech.startsWith('$')) return speech;
  return (
    <>
      <span className="chat-dollar">$</span>
      {speech.slice(1)}
    </>
  );
}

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
          {renderDollar(speech)}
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
        {renderDollar(tail)}
      </span>,
    );
  }
  return nodes;
}

/** M9：时间戳 → `MM-DD HH:mm`（本地时区；缺省/非法返回 `--`） */
function fmtMonthDayTime(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '--';
  const d = new Date(ms);
  const p = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** M9：定稿差异展示用——压空白 + 截断（超长加 `…`；默认 80 字） */
function clipDiff(raw: string, max = 80): string {
  const s = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

type MenuAnchor = { top: number; bottom: number; left: number; width: number } | null;

/**
 * 票聊长按菜单（M4 A1）：固定在视口上的小浮层，portal 到 body；透明背板点外部关闭。
 * 位置贴着被长按的那条消息（上方空间够就往上弹），靠近屏幕边缘会横向钳制。
 */
function TicketMenu({
  anchor,
  onClose,
  children,
}: {
  anchor: MenuAnchor;
  onClose: () => void;
  children: ReactNode;
}) {
  const W = 184;
  const GAP = 9;
  const vw = typeof window === 'undefined' ? 420 : window.innerWidth;
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
  const a = anchor ?? { top: vh / 2, bottom: vh / 2, left: vw / 2 - W / 2, width: W };
  const centerX = a.left + a.width / 2;
  const left = Math.min(Math.max(8, centerX - W / 2), Math.max(8, vw - W - 8));
  const placeAbove = a.top > 220;
  const pos: React.CSSProperties = placeAbove
    ? { left, bottom: vh - a.top + GAP, width: W }
    : { left, top: a.bottom + GAP, width: W };

  return createPortal(
    <div data-testid="tc-menu-layer" className="fixed inset-0 z-[1400]" onClick={onClose}>
      <div
        data-testid="tc-menu"
        role="menu"
        onClick={(e) => e.stopPropagation()}
        style={pos}
        className="animate-bb-pop fixed max-h-[62vh] overflow-y-auto overscroll-contain rounded-[16px] border border-chat-line bg-popover py-1.5 text-popover-foreground shadow-[0_14px_34px_-18px_hsl(var(--shadow-color)/0.35)]"
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** 票聊长按菜单里的一行（深色底白字 + 图标，和主聊菜单同款观感） */
function TicketMenuAction({
  icon,
  label,
  onClick,
  danger,
  testid,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
  testid?: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testid}
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[14px] transition',
        'hover:bg-surface-2 active:bg-surface-3',
        danger ? 'text-destructive' : 'text-popover-foreground',
      )}
    >
      <span className={cn('shrink-0', danger ? 'text-destructive' : 'text-muted-foreground')}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

/**
 * 单个消息块：去掉气泡；头像在外侧，细线从外侧向内延伸（长度为正文最长行的 1/2），
 * 正文在细线下方。他的话在左、我的话在右，两边同样规则。
 *
 * M4：加了长按 / 右键菜单挂点 + 正文下方的 `below`（重写版本条 `‹ n/m ›`）。
 */
function TicketMessageRow({
  role,
  content,
  pending = false,
  stickers,
  ticket,
  msgId,
  below,
  onPressStart,
  onPressMove,
  onPressEnd,
  onContextMenu,
}: {
  role: 'user' | 'assistant';
  content: string;
  pending?: boolean;
  /** R9-A：这条回复的贴图 key（内置 emoji / 自定义贴图 url，来自 meta.stickers / 版本 / 流式揭示）：渲染在正文下方 */
  stickers?: string[];
  /** 这条回复递来的船票（meta.ticket，夜航船 v4）：渲染在正文下方 */
  ticket?: TicketCard;
  /** 传了 msgId 才挂长按 / 右键菜单（流式 pending 行不挂） */
  msgId?: string;
  /** 正文 / 票卡下方的附加内容（重写版本条） */
  below?: ReactNode;
  onPressStart?: (id: string, el: HTMLElement | null, x: number, y: number) => void;
  onPressMove?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPressEnd?: () => void;
  onContextMenu?: (id: string, el: HTMLElement | null) => void;
}) {
  const { partnerAvatar, avatar } = useProfileStore();
  const isUser = role === 'user';
  const stickerKeys = isUser ? [] : cleanStickerKeys(stickers);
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
      className={cn(
        'flex items-start gap-2.5',
        isUser ? 'flex-row-reverse' : 'flex-row',
        msgId && !pending && 'select-none',
      )}
      data-ticket-message={role}
      data-msg-id={msgId}
      {...(msgId
        ? {
            onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
              // 右键/中键不开始长按计时，交给 contextmenu
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              onPressStart?.(msgId, e.currentTarget, e.clientX, e.clientY);
            },
            onPointerMove: onPressMove,
            onPointerUp: onPressEnd,
            onPointerLeave: onPressEnd,
            onPointerCancel: onPressEnd,
            onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => {
              if (pending) return;
              e.preventDefault();
              onContextMenu?.(msgId, e.currentTarget);
            },
          }
        : {})}
    >
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-foreground/[0.08] text-sm">
        <AvatarContent value={isUser ? avatar : partnerAvatar} />
      </span>
      <div
        data-ticket-bubble
        className={cn('flex w-fit max-w-[82%] flex-col', isUser ? 'items-end' : 'items-start')}
      >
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
        {ticket && (
          <div className="mt-3 w-[336px] max-w-full">
            <ChatTicketCard ticket={ticket} />
          </div>
        )}
        {stickerKeys.map((key) => (
          <TicketStickerBubble key={key} stickerKey={key} />
        ))}
        {below}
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
 *
 * M4（2026-12-17）：补齐 A 组单手操作——长按菜单（继续写 / 重写留旧版 / 复制 / 删除单次 /
 * 删除之后）、失败重试 + clientId 幂等。
 * （2026-12-18 用户新指令「聊天不要帮写」：票聊不再提供「帮我写一句」代笔入口。）
 * （2026-12-21 用户新要求：聊天记录里不再显示「上次停在这里」续接卡与任何「记住」回执；
 * 自动提炼仍静默进行，进票聊默认滚到最后一条。）
 * （2026-12-21 R9：票聊也接入助手表情包 `[表情:名字]`：请求带 stickerNames、流式掩码、
 * 完成后清洗落 meta.stickers / 版本 stickers 并渲染贴图气泡；纯贴图回复因后端 content 必填落占位。
 * 回复节奏：首条延迟 0.8–2.2s、流式单段增长、流结束后贴图再 +1 gap；`blueberry.pacing='off'` 旧行为。）
 */
export function TicketChatPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  // 2026-12-19 打磨二轮：票聊/无效票的「返回」深链兜底回夜航船（原先默认回 /chat）
  const back = useBack('/tickets');
  const theme = useAppStore((state) => state.theme);
  const [ticket, setTicket] = useState<TicketDTO | null>(null);
  const [messages, setMessages] = useState<TicketMessage[]>([]);
  const [text, setText] = useState('');
  /** 新回复的流式文本（send / 继续写 / 重试重流）：显示在末尾 pending 行 */
  const [streaming, setStreaming] = useState('');
  /** 重写的流式文本：原地替换被重写的那条消息行（R9-A：收尾时带贴图，节奏关闭时立即显示） */
  const [rewriteStreaming, setRewriteStreaming] = useState<{
    id: string;
    text: string;
    stickers?: string[];
  } | null>(null);
  /**
   * R9-B 节奏展示态：key = STREAMING_PACED_KEY（尚未落库的末尾 pending 行）或消息 id（重写中的行）。
   * 非 null 时该行按这里的 text / stickers 显示；节奏全部揭示完 / 出错 / 中止后清空并回退到消息自身内容。
   */
  const [paced, setPaced] = useState<{ key: string; text: string; stickers: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  /** 当前 err 是否可「重试」（stream / 继续写 / 重写失败）；POST 用户消息失败走放回输入框，不显示重试 */
  const [retryable, setRetryable] = useState(false);
  /** 版本切换中（PATCH 期间禁用前后按钮） */
  const [switching, setSwitching] = useState(false);
  /** 长按/右键菜单：当前消息 id + 浮层锚点 */
  const [menu, setMenu] = useState<{ id: string; rect: MenuAnchor } | null>(null);
  /** 轻提示（已复制等），1.8s 自动消失 */
  const [flash, setFlash] = useState<string | null>(null);
  const [finishOpen, setFinishOpen] = useState(false);
  const [finishBusy, setFinishBusy] = useState(false);
  const [finishErr, setFinishErr] = useState('');
  /** M9：已定稿再写回时的二次确认态（不调 API；点「确认覆盖」才真正写回） */
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [proposal, setProposal] = useState<FinalizeProposal | null>(null);
  const [fields, setFields] = useState<FinalizeFields>({
    title: '',
    worldview: '',
    category: '',
    charIdentity: '',
    userIdentity: '',
  });
  const [summary, setSummary] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [draftReady, setDraftReady] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** 自动记忆计数器：每 3 条 assistant 回复提炼一次（用 ref，不触发重渲染） */
  const memCountRef = useRef(0);
  /** 最新 messages / text 的 ref：异步回调里拿最新状态，避免闭包旧值 */
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const textRef = useRef(text);
  textRef.current = text;
  /** A3 幂等：POST 用户消息失败时记住（文本 → clientId）；下次发同一句复用同一 clientId */
  const failedSendRef = useRef<{ text: string; clientId: string } | null>(null);
  /** 长按计时 */
  const pressTimerRef = useRef<number | null>(null);
  const pressStartRef = useRef<{ x: number; y: number } | null>(null);
  /** 轻提示计时器 */
  const flashTimerRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    setLoaded(false);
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

  // R9-A：票聊也要能解析自定义表情包（`[表情:名字]` → 贴图 url）并随请求上报名字，进页面确保 store 已加载
  useEffect(() => {
    if (!useStickerStore.getState().loaded) void useStickerStore.getState().load();
  }, []);

  // 退出即暂停：没发出去的输入也留在本机，回来继续写（按票隔离）。
  // 切票时先收住写 effect，等新票草稿读完再放开，避免把上一张票的字写进新 key。
  useEffect(() => {
    if (!id) return;
    setDraftReady(false);
    let saved = '';
    try {
      saved = localStorage.getItem(`blueberry.ticketDraft.${id}`) ?? '';
    } catch {
      /* 隐身模式/存储不可用时忽略 */
    }
    setText(saved);
    setDraftReady(true);
  }, [id]);

  useEffect(() => {
    if (!id || !draftReady) return;
    try {
      if (text) localStorage.setItem(`blueberry.ticketDraft.${id}`, text);
      else localStorage.removeItem(`blueberry.ticketDraft.${id}`);
    } catch {
      /* ignore */
    }
  }, [id, text, draftReady]);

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

  // 卸载时清掉长按 / 轻提示计时器
  useEffect(
    () => () => {
      if (pressTimerRef.current != null) window.clearTimeout(pressTimerRef.current);
      if (flashTimerRef.current != null) window.clearTimeout(flashTimerRef.current);
    },
    [],
  );

  /** 轻提示：1.8 秒自己消失；连点两次重置计时，不会叠出两条 */
  const showFlash = (msg: string) => {
    setFlash(msg);
    if (flashTimerRef.current != null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlash(null), 1800);
  };

  /**
   * 自动记忆（夜航船 v4）：每 3 条 assistant 回复，把最近 4 条票聊消息拼成
   * 「用户：… / ${charName}：…」交给 extractMemories；fire-and-forget，失败静默。
   * 与主聊天 autoDigest 同款节流，但只记票聊里的对话。
   */
  const maybeExtractMemories = useCallback(
    (all: TicketMessage[]) => {
      memCountRef.current += 1;
      if (memCountRef.current % 3 !== 0) return;
      const recent = all.slice(-4);
      if (!recent.length) return;
      const who = ticket?.charName || 'TA';
      const text = recent
        .map((m) => `${m.role === 'user' ? '用户' : who}：${m.content}`)
        .join('\n');
      void extractMemories(text).catch(() => {});
    },
    [ticket?.charName],
  );

  /* ------------------------- 长按 / 右键菜单 ------------------------- */

  const closeMenu = useCallback(() => setMenu(null), []);

  const cancelPress = () => {
    pressStartRef.current = null;
    if (pressTimerRef.current != null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };

  const openMenu = (msgId: string, el: HTMLElement | null) => {
    // 流式期间不弹菜单（busy 覆盖发送/继续写/重写/重试）
    if (busy || streaming || rewriteStreaming) return;
    // 锚点优先取气泡（消息列）本身，而不是整行满宽容器，菜单才会贴着这条消息弹出
    const target = (el?.querySelector('[data-ticket-bubble]') as HTMLElement | null) ?? el;
    const r = target?.getBoundingClientRect();
    setMenu({
      id: msgId,
      rect: r ? { top: r.top, bottom: r.bottom, left: r.left, width: r.width } : null,
    });
  };

  const startPress = (msgId: string, el: HTMLElement | null, x: number, y: number) => {
    if (busy || streaming || rewriteStreaming) return;
    cancelPress();
    pressStartRef.current = { x, y };
    pressTimerRef.current = window.setTimeout(() => {
      pressTimerRef.current = null;
      pressStartRef.current = null;
      openMenu(msgId, el);
    }, 500);
  };

  /** 手指轻微抖动不算滑动；超过 10px 才取消长按 */
  const movePress = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pressStartRef.current;
    if (!start) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancelPress();
  };

  const onRowContextMenu = (msgId: string, el: HTMLElement | null) => {
    cancelPress();
    openMenu(msgId, el);
  };

  // 菜单关闭：Esc / 滚动（含消息区滚动）/ 窗口尺寸变化；点外部靠透明背板
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      closeMenu();
    };
    const onScroll = () => closeMenu();
    const onResize = () => closeMenu();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [menu, closeMenu]);

  /** 复制正文：clipboard 失败降级 execCommand；成功轻提示「已复制」，失败 err */
  const copyMessage = async (content: string) => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = content;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setErr('');
      showFlash('已复制');
    } else {
      setRetryable(false);
      setErr('复制失败，请手动复制');
    }
  };

  /* ------------------------- 流式生成 / 重试 / 重写 ------------------------- */

  /**
   * 生成一条新的 assistant 回复并落库（发送 / 继续写 / 重试重流共用同一套接线）。
   * - history：给模型的线性历史；继续写时末条是 assistant（带 intent:'continue'）
   * - 不重发用户消息；流式文本进 `streaming`（末尾 pending 行）；成功追加并提炼记忆
   * - 失败：保留 err + 可重试；abort（离开页面/切票）时若已有半句照旧保存
   */
  const runNewReplyStream = async (
    history: TicketMessage[],
    opts: { intent?: 'continue'; userMessageId?: string } = {},
  ) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setErr('');
    setRetryable(false);
    setBusy(true);
    setStreaming('');
    let acc = '';
    /** 本轮回复递来的船票（SSE ticket_sent）：结束时和短句一起进 meta.ticket（中止也带） */
    let ticketCard: TicketCard | undefined;
    let streamErr: string | null = null;
    // R9-B：节奏开启时由 createTicketPacer 控制「首条延迟 → 单段增长 → 流结束后贴图 +1 gap」
    const pacer = isPacingEnabled()
      ? createTicketPacer({
          resolve: resolveTicketSticker,
          onChange: (view) => setPaced({ key: STREAMING_PACED_KEY, ...view }),
        })
      : null;
    if (pacer) setPaced({ key: STREAMING_PACED_KEY, text: '', stickers: [] });
    try {
      await streamChat(
        // 长线小剧场：只带最近 80 条给模型，避免请求体无限增长；完整记录仍在 ticket_messages
        history.slice(-80).map((m) => ({ role: m.role, content: m.content })),
        {
          ticketId: id,
          signal: controller.signal,
          // R9-A：告诉模型当前可用表情名字（内置 + 自定义）
          stickerNames: collectStickerNames(STICKERS, useStickerStore.getState().stickers),
          ...(opts.intent ? { intent: opts.intent } : {}),
          ...(opts.userMessageId ? { userMessageId: opts.userMessageId } : {}),
          onDelta: (delta) => {
            acc += delta;
            // R9-A：流式展示层隐藏表情标记；落库/定稿以流结束后的 stripStickerDirectives 为准
            const masked = maskStickerDirectives(acc);
            setStreaming(masked);
            pacer?.push(acc);
          },
          onTicketSent: (card) => {
            ticketCard = card;
          },
          onError: (message) => {
            streamErr = message;
            setErr(message);
          },
        },
      );
      let appended = false;
      // R9-A：清洗表情指令 → 纯文本 + 最多 1 个贴图 key（未知名字只删标记不显示）
      const { text: cleanText, stickers } = stripStickerDirectives(acc, resolveTicketSticker);
      const stickerKeys = stickers.slice(0, 2);
      // 纯贴图回复：票聊后端要求 content 非空 → 落占位，渲染时按 meta.stickers 隐藏占位文字
      const savedContent =
        stickerKeys.length > 0 && !cleanText.trim() ? TICKET_STICKER_ONLY_CONTENT : cleanText;
      if (savedContent) {
        try {
          const meta: NonNullable<TicketMessage['meta']> | null =
            ticketCard || stickerKeys.length
              ? {
                  ...(ticketCard ? { ticket: ticketCard } : {}),
                  ...(stickerKeys.length ? { stickers: stickerKeys } : {}),
                }
              : null;
          const saved = await postTicketMessageWithMeta(id, 'assistant', savedContent, meta);
          const savedMsg: TicketMessage = {
            id: saved.id,
            role: 'assistant',
            content: savedContent,
            meta,
            createdAt: saved.createdAt,
          };
          // R9-B：等节奏把文字/贴图揭示完再落列表，避免先闪现全文再跳变；离开页面中止或失败时不等待
          if (pacer && !controller.signal.aborted && !streamErr) {
            pacer.finish(acc);
            await pacer.whenRevealed();
          }
          setMessages((prev) => [...prev, savedMsg]);
          maybeExtractMemories([...history, savedMsg]);
          appended = true;
        } catch (e) {
          // 正文生成好了但没存进库：保留 err，最后一条仍是 user → 重试会重新生成
          if (!controller.signal.aborted) {
            streamErr = streamErr || (e as Error).message || '这条回复没存下来';
            setErr(streamErr);
          }
        }
      }
      if (!controller.signal.aborted) {
        if (streamErr) {
          setErr(streamErr);
          setRetryable(true);
        } else if (!appended) {
          setErr('这一轮没发出去');
          setRetryable(true);
        } else {
          setErr('');
          setRetryable(false);
        }
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setErr((e as Error).message || '这一轮没发出去');
        setRetryable(true);
      }
    } finally {
      pacer?.dispose();
      setPaced(null);
      setStreaming('');
      setBusy(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const send = async () => {
    const content = text.trim();
    if (!content || busy || !ticket) return;
    // A3 幂等：上次同一句没发出去 → 复用同一个 clientId（= 乐观消息 id），重试不重复落库
    const priorClientId =
      failedSendRef.current && failedSendRef.current.text === content ? failedSendRef.current.clientId : null;
    const clientId = priorClientId ?? `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setText('');
    setErr('');
    setRetryable(false);
    setBusy(true);
    const optimistic: TicketMessage = {
      id: clientId,
      role: 'user',
      content,
      createdAt: Date.now(),
    };
    const history = [...messagesRef.current, optimistic];
    setMessages(history);
    // 退出页面即暂停：controller 必须在保存用户消息前就挂上，
    // 否则刚点发送就离开时，POST 完成后仍会在后台继续开始生成。
    const controller = new AbortController();
    abortRef.current = controller;
    let savedUser: { id: string; createdAt: number } | null = null;
    try {
      savedUser = await postTicketMessage(id, 'user', content, clientId);
      failedSendRef.current = null;
    } catch (e) {
      if (controller.signal.aborted) {
        setStreaming('');
        setBusy(false);
        if (abortRef.current === controller) abortRef.current = null;
        return;
      }
      // 发消息都没落库就不要再让 AI 接着演：否则退出后这句会丢，回来只剩半截对话。
      // 撤回本地乐观气泡、把文字放回输入框，用户点发送即可重试（同文本复用 clientId）。
      setMessages((prev) => prev.filter((m) => m.id !== optimistic.id));
      setText((prev) => prev || content);
      failedSendRef.current = { text: content, clientId };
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
    // 乐观消息 id 是本地 clientId；落库后换成服务端真 id，否则随后对它长按删除/重写会 404。
    const serverId = savedUser?.id ?? clientId;
    const serverCreatedAt = savedUser?.createdAt ?? optimistic.createdAt;
    const mappedHistory = history.map((m) =>
      m.id === clientId ? { ...m, id: serverId, createdAt: serverCreatedAt } : m,
    );
    if (serverId !== clientId) {
      setMessages((prev) =>
        prev.map((m) => (m.id === clientId ? { ...m, id: serverId, createdAt: serverCreatedAt } : m)),
      );
    }
    // 用户消息已落库：接着流式生成回复（与继续写 / 重试重流共用同一套）
    await runNewReplyStream(mappedHistory);
  };

  /**
   * A1-2「继续写」：紧接最后一条 assistant 回复往下写。
   * history = 当前全部消息（含最后 assistant，带 intent:'continue' 后端放行）；
   * 不新增 user 消息、不重头；流式期间末尾 pending 行；结束后追加落库。
   */
  const continueLast = async () => {
    if (busy || streaming || rewriteStreaming || !ticket) return;
    const all = messagesRef.current;
    const last = all[all.length - 1];
    if (!last || last.role !== 'assistant') return;
    const lastUserId = [...all].reverse().find((m) => m.role === 'user')?.id;
    await runNewReplyStream(all, { intent: 'continue', userMessageId: lastUserId });
  };

  /**
   * A1-1「重写」：只重写最后一条 assistant，旧版全量保留进 meta.rewrites。
   * 流式期间该消息行原地替换为 pending/流式文本；成功 PATCH 持久化 + 本地替换；
   * 失败恢复旧内容 + err（不写库）；最多保留最近 MAX_REWRITE_VERSIONS 版。
   */
  const rewriteMessage = async (m: TicketMessage) => {
    if (busy || streaming || rewriteStreaming || !ticket) return;
    if (m.role !== 'assistant') return;
    const all = messagesRef.current;
    const last = all[all.length - 1];
    if (!last || last.id !== m.id) return; // 仅最后一条 assistant 可重写
    const oldContent = m.content;
    const oldMeta = m.meta ?? null;
    const oldTicket = oldMeta?.ticket;
    const controller = new AbortController();
    abortRef.current = controller;
    setErr('');
    setRetryable(false);
    setBusy(true);
    setRewriteStreaming({ id: m.id, text: '' });
    // R9-B：节奏开启时原地按「首条延迟 → 单段增长 → 流结束后贴图 +1 gap」揭示
    const pacer = isPacingEnabled()
      ? createTicketPacer({
          resolve: resolveTicketSticker,
          onChange: (view) => setPaced({ key: m.id, ...view }),
        })
      : null;
    if (pacer) setPaced({ key: m.id, text: '', stickers: [] });
    let acc = '';
    let ticketCard: TicketCard | undefined;
    let streamErr: string | null = null;
    // 重写：把这条 assistant 拿掉（history 以 user 结尾），让模型重新回一遍
    const history = all.slice(0, -1);
    try {
      await streamChat(
        history.slice(-80).map((x) => ({ role: x.role, content: x.content })),
        {
          ticketId: id,
          signal: controller.signal,
          // R9-A：重写也要把可用表情名字带给模型
          stickerNames: collectStickerNames(STICKERS, useStickerStore.getState().stickers),
          onDelta: (delta) => {
            acc += delta;
            // R9-A：流式展示层隐藏表情标记；节奏开启时由 pacer 决定揭示时机
            const masked = maskStickerDirectives(acc);
            if (pacer) pacer.push(acc);
            else setRewriteStreaming({ id: m.id, text: masked });
          },
          onTicketSent: (card) => {
            ticketCard = card;
          },
          onError: (message) => {
            streamErr = message;
            setErr(message);
          },
        },
      );
      if (controller.signal.aborted) {
        // 离开页面：不拿半截覆盖旧版（旧版仍在库里），直接收场
        setErr('');
        setRetryable(false);
        return;
      }
      if (streamErr) {
        setErr(streamErr);
        setRetryable(true);
        return;
      }
      // R9-A：清洗表情指令 → 纯文本 + 最多 1 个贴图 key（未知名字只删标记不显示）
      const { text: cleanText, stickers } = stripStickerDirectives(acc, resolveTicketSticker);
      const stickerKeys = stickers.slice(0, 2);
      // 纯贴图回复：票聊后端要求 content 非空 → 落占位，渲染时按 stickers 隐藏占位文字
      const savedContent =
        stickerKeys.length > 0 && !cleanText.trim() ? TICKET_STICKER_ONLY_CONTENT : cleanText;
      if (!savedContent) {
        setErr('这一轮没发出去');
        setRetryable(true);
        return;
      }
      // 节奏关闭：收尾即现（定稿文本 + 贴图立即进流式行，PATCH 期间不闪旧内容）
      if (!pacer) setRewriteStreaming({ id: m.id, text: cleanText, stickers: stickerKeys });
      const prevRewrites: TicketMessageVersion[] = Array.isArray(oldMeta?.rewrites) ? oldMeta.rewrites : [];
      // R9-A：旧版保留自己的贴图；当前槽位对齐「重写前」时同步旧贴图（切版本时顶层 meta.stickers 跟着走）
      const oldStickers = cleanStickerKeys(oldMeta?.stickers);
      const oldVersion: TicketMessageVersion = {
        content: oldContent,
        ...(oldStickers.length ? { stickers: oldStickers } : {}),
        ...(oldTicket ? { ticket: oldTicket } : {}),
      };
      const newVersion: TicketMessageVersion = {
        content: savedContent,
        ...(stickerKeys.length ? { stickers: stickerKeys } : {}),
        ...(ticketCard ? { ticket: ticketCard } : {}),
      };
      let rewrites: TicketMessageVersion[];
      if (prevRewrites.length === 0) {
        // 首次重写：旧版 + 新版两版都在，rewriteIndex 指向新版
        rewrites = [oldVersion, newVersion];
      } else {
        // 已有旧版：先把当前槽位对齐成「重写前」的内容，再 push 新版；超上限丢最旧
        const curIdx =
          typeof oldMeta?.rewriteIndex === 'number' &&
          oldMeta.rewriteIndex >= 0 &&
          oldMeta.rewriteIndex < prevRewrites.length
            ? oldMeta.rewriteIndex
            : prevRewrites.length - 1;
        const base = prevRewrites.map((v, i) => (i === curIdx ? oldVersion : v));
        rewrites = [...base, newVersion];
        if (rewrites.length > MAX_REWRITE_VERSIONS) {
          rewrites = rewrites.slice(rewrites.length - MAX_REWRITE_VERSIONS);
        }
      }
      const rewriteIndex = rewrites.length - 1;
      const curVersion = rewrites[rewriteIndex];
      // 顶层 meta.ticket / meta.stickers 同步当前版本：当前版有就带，没有就去掉旧的
      const { ticket: _oldTopTicket, stickers: _oldTopStickers, ...restMeta } = oldMeta ?? {};
      const curStickers = cleanStickerKeys(curVersion.stickers);
      const meta: NonNullable<TicketMessage['meta']> = {
        ...restMeta,
        rewrites,
        rewriteIndex,
        ...(curVersion.ticket ? { ticket: curVersion.ticket } : {}),
        ...(curStickers.length ? { stickers: curStickers } : {}),
      };
      try {
        await patchTicketMessage(id, m.id, { content: savedContent, meta });
      } catch (e) {
        // 没落库就不动本地：旧内容原样还在，显示 err + 可重试
        if (!controller.signal.aborted) {
          setErr((e as Error).message || '这一轮没发出去');
          setRetryable(true);
        }
        return;
      }
      // R9-B：等节奏把文字/贴图揭示完再落列表，避免先闪现全文再跳变；中止/失败不等待
      if (pacer && !controller.signal.aborted) {
        pacer.finish(acc);
        await pacer.whenRevealed();
      }
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, content: savedContent, meta } : x)));
      setErr('');
      setRetryable(false);
    } catch (e) {
      if (!controller.signal.aborted) {
        setErr((e as Error).message || '这一轮没发出去');
        setRetryable(true);
      }
    } finally {
      pacer?.dispose();
      setPaced(null);
      setRewriteStreaming(null);
      setStreaming('');
      setBusy(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  /**
   * A3「重试」：按最后一条消息的 role 决定——
   * - 最后一条是 user（assistant 没存下来）：直接重新 stream，不重发用户消息；
   * - 最后一条是 assistant（已存/已恢复）：走重写该条（同一套 rewriteMessage）。
   */
  const onRetry = async () => {
    if (busy || streaming || rewriteStreaming) return;
    const all = messagesRef.current;
    const last = all[all.length - 1];
    if (!last) return;
    if (last.role === 'user') {
      await runNewReplyStream(all);
      return;
    }
    await rewriteMessage(last);
  };

  /** A1-3「版本切换」：‹ n/m › 翻页；PATCH 持久化 + 本地替换；失败恢复并 err */
  const switchVersion = async (m: TicketMessage, dir: -1 | 1) => {
    if (switching || busy || streaming || rewriteStreaming) return;
    const rewrites = m.meta?.rewrites;
    if (!rewrites || rewrites.length < 2) return;
    const cur =
      typeof m.meta?.rewriteIndex === 'number' &&
      m.meta.rewriteIndex >= 0 &&
      m.meta.rewriteIndex < rewrites.length
        ? m.meta.rewriteIndex
        : rewrites.length - 1;
    const next = cur + dir;
    if (next < 0 || next >= rewrites.length) return;
    const target = rewrites[next];
    // R9-A：切版本时顶层 meta.ticket / meta.stickers 一起同步到目标版本（目标版没贴图就去掉旧的）
    const { ticket: _oldTopTicket, stickers: _oldTopStickers, ...restMeta } = m.meta ?? {};
    const targetStickers = cleanStickerKeys(target.stickers);
    const meta: NonNullable<TicketMessage['meta']> = {
      ...restMeta,
      rewrites,
      rewriteIndex: next,
      ...(target.ticket ? { ticket: target.ticket } : {}),
      ...(targetStickers.length ? { stickers: targetStickers } : {}),
    };
    setSwitching(true);
    setErr('');
    setRetryable(false);
    try {
      await patchTicketMessage(id, m.id, { content: target.content, meta });
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, content: target.content, meta } : x)));
    } catch (e) {
      // 本地没先改，失败即原样保留；只提示 err
      setErr((e as Error).message || '切换版本失败');
    } finally {
      setSwitching(false);
    }
  };

  /** A5 删除单次：只删这一条（无 after），成功后本地移除；失败 err 不动本地 */
  const deleteOne = async (m: TicketMessage) => {
    if (busy || streaming || rewriteStreaming) return;
    try {
      await deleteTicketMessage(id, m.id);
      setMessages((prev) => prev.filter((x) => x.id !== m.id));
      setErr('');
      setRetryable(false);
    } catch (e) {
      setRetryable(false);
      setErr(`删除失败：${(e as Error).message || '请稍后再试'}`);
    }
  };

  /** A5 删除这条及之后：confirm 后带 after=1，成功后本地截断；失败 err 不动本地 */
  const deleteAfter = async (m: TicketMessage) => {
    if (busy || streaming || rewriteStreaming) return;
    if (!window.confirm('删除这条及之后的消息？')) return;
    try {
      await deleteTicketMessage(id, m.id, true);
      setMessages((prev) => {
        const idx = prev.findIndex((x) => x.id === m.id);
        return idx < 0 ? prev : prev.slice(0, idx);
      });
      setErr('');
      setRetryable(false);
    } catch (e) {
      setRetryable(false);
      setErr(`删除失败：${(e as Error).message || '请稍后再试'}`);
    }
  };

  /* ------------------------- 清空 / 定稿（原行为不变） ------------------------- */

  const onClear = async () => {
    if (!window.confirm('清空这出剧的聊天记录？主 AI 的共同记忆不受影响。')) return;
    try {
      await clearTicketMessages(id);
      setMessages([]);
      setErr('');
      setRetryable(false);
    } catch (e) {
      setErr((e as Error).message || '清空失败');
    }
  };

  const FINALIZE_LABELS: Record<keyof FinalizeFields, string> = {
    title: '剧目名',
    worldview: '世界观',
    category: '分类',
    charIdentity: 'char 身份',
    userIdentity: 'user 身份',
  };

  const onOpenFinalize = async () => {
    if (!ticket || finishBusy) return;
    setFinishOpen(true);
    setConfirmOpen(false);
    setFinishBusy(true);
    setFinishErr('');
    setProposal(null);
    setFields({
      title: ticket.title || '',
      worldview: ticket.worldview || '',
      category: ticket.category || '',
      charIdentity: ticket.charIdentity || '',
      userIdentity: ticket.userIdentity || '',
    });
    setSummary(ticket.finalizedSummary || '');
    try {
      const p = await proposeFinalize(id);
      // M9：旧后端没有 sourceAt 时用当前时间兜底，保证「整理于」显示稳定（不随重渲染跳动）
      const sourceAt = typeof p.sourceAt === 'number' && p.sourceAt > 0 ? p.sourceAt : Date.now();
      setProposal({ ...p, sourceAt });
      setFields(p.fields);
      setSummary(p.summary);
    } catch (e) {
      setFinishErr((e as Error).message || '定稿没整理出来，再试一次');
    } finally {
      setFinishBusy(false);
    }
  };

  const onApplyFinalize = async () => {
    if (!ticket || finishBusy) return;
    if (!fields.title.trim()) {
      setFinishErr('剧目名不能为空');
      return;
    }
    setFinishBusy(true);
    setFinishErr('');
    try {
      const r = await applyFinalize(id, {
        fields,
        summary: summary.trim(),
        sourceCount: proposal?.sourceCount,
      });
      setTicket(r.ticket);
      setConfirmOpen(false);
      setFinishOpen(false);
    } catch (e) {
      // M9：写回失败退出确认态，保留输入与错误提示，可再次点写回重试
      setConfirmOpen(false);
      setFinishErr((e as Error).message || '定稿没写进去，再试一次');
    } finally {
      setFinishBusy(false);
    }
  };

  /** M9：点「写回船票并定稿」的闸门——已定稿先弹二次确认；未定稿保持 M7 一键写回 */
  const onApplyClick = () => {
    if (!ticket || finishBusy) return;
    if (!fields.title.trim()) {
      setFinishErr('剧目名不能为空');
      return;
    }
    if (ticket.finalizedAt) {
      setFinishErr('');
      setConfirmOpen(true);
      return;
    }
    void onApplyFinalize();
  };

  /** M9：关闭定稿对话框（确认态/写入中不响应遮罩与 X，避免误关） */
  const closeFinish = () => {
    if (finishBusy || confirmOpen) return;
    setFinishOpen(false);
  };

  const onUndoFinalize = async () => {
    if (!ticket || finishBusy) return;
    setFinishBusy(true);
    setFinishErr('');
    try {
      const r = await undoFinalize(id);
      setTicket(r.ticket);
      setFinishOpen(false);
    } catch (e) {
      setFinishErr((e as Error).message || '撤销没成功，再试一次');
    } finally {
      setFinishBusy(false);
    }
  };

  const changedKeys = ticket
    ? (Object.keys(FINALIZE_LABELS) as (keyof FinalizeFields)[]).filter((k) => (fields[k] || '').trim() !== (ticket[k] || '').trim())
    : [];

  /** P2-3：空聊天定稿——后端返回「还没有聊过…」或本地确实没有消息：给引导+返回聊天，不再给无意义的「再试一次」 */
  const finishEmptyChat =
    !proposal && !finishBusy && ((messages.length === 0 && !streaming) || /还没有聊过/.test(finishErr));

  const lastMsg = messages.length ? messages[messages.length - 1] : null;
  const menuMsg = menu ? (messages.find((m) => m.id === menu.id) ?? null) : null;

  /* ------------------------- P2-10：无效票不渲染整页壳 ------------------------- */

  if (!ticket) {
    return (
      <div
        className={cn(
          'tickets-page flex h-full flex-col bg-page-bg text-foreground',
          theme === 'dark' && 'tickets-chat-dark',
        )}
        data-testid="ticket-chat"
      >
        <header
          className="rail-inset rail-inset-full flex shrink-0 items-center gap-2.5 border-b bg-page-bg px-3 pb-2.5"
          style={{ paddingTop: 'calc(var(--safe-t, 0px) + 0.625rem)' }}
        >
          <button type="button" onClick={back} aria-label="返回" className="icon-btn h-10 w-10">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <p className="min-w-0 flex-1 truncate text-[15px] font-semibold leading-tight">剧目聊天</p>
        </header>
        <div
          data-testid="ticket-chat-not-found"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center"
        >
          {loaded ? (
            <>
              <p className="text-[15px] font-medium text-foreground">这张船票不存在</p>
              <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                {err && err !== '票不存在' ? err : '可能已经被删掉了，回夜航船看看别的剧吧。'}
              </p>
              <button
                type="button"
                data-testid="ticket-chat-not-found-back"
                onClick={back}
                className="inline-flex h-10 items-center rounded-full bg-foreground px-5 text-[12.5px] font-medium text-background transition active:scale-[0.98]"
              >
                返回
              </button>
            </>
          ) : (
            <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> 正在读这出剧的聊天…
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'tickets-page flex h-full flex-col bg-page-bg text-foreground',
        theme === 'dark' && 'tickets-chat-dark',
      )}
      data-testid="ticket-chat"
    >
      {/* 顶栏：像聊天窗口，不透明实底 */}
      <header className="rail-inset rail-inset-full flex shrink-0 items-center gap-2.5 border-b bg-page-bg px-3 pb-2.5"
        style={{ paddingTop: 'calc(var(--safe-t, 0px) + 0.625rem)' }}>
        <button type="button" onClick={back} aria-label="返回" className="icon-btn h-10 w-10">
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
          onClick={() => void onOpenFinalize()}
          disabled={busy || finishBusy}
          aria-label="定稿"
          title={busy ? '等这一句说完再定稿' : '把聊天里定下的内容写回船票'}
          data-testid="ticket-finalize"
          className="flex h-10 shrink-0 items-center gap-1 rounded-full border border-chat-line px-3 text-[11.5px] text-muted-foreground transition active:scale-[0.98] disabled:opacity-40"
        >
          <PencilLine className="h-3.5 w-3.5" /> 定稿
        </button>
        <button
          type="button"
          onClick={onClear}
          aria-label="清空记录"
          title="清空记录"
          className="icon-btn h-10 w-10"
        >
          <Trash2 className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => navigate(`/tickets/${id}`)}
          aria-label="看剧目资料"
          title="看剧目资料"
          className="icon-btn h-10 w-10"
        >
          <FileText className="h-4 w-4" />
        </button>
      </header>

      {ticket?.finalizedAt && (
        <div
          data-testid="ticket-finalized-banner"
          className="flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 border-b bg-surface/70 px-3 py-1.5 text-[10.5px] leading-relaxed text-muted-foreground"
        >
          <Check className="h-3 w-3 shrink-0 text-emerald-600" />
          <span className="shrink-0 font-medium text-foreground">已定稿 · 第 {ticket.finalizeVersion} 版</span>
          <span data-testid="ticket-finalized-source" className="min-w-0 max-w-full break-words">
            {(ticket.finalizedSourceCount ?? 0) > 0 ? `来自最近 ${ticket.finalizedSourceCount} 条聊天 · ` : ''}定稿于 {fmtMonthDayTime(ticket.finalizedAt)}
          </span>
          {ticket.finalizedSummary && (
            <span className="min-w-0 max-w-full truncate">· {ticket.finalizedSummary.replace(/\s+/g, ' ')}</span>
          )}
        </div>
      )}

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
          {messages.map((m) => {
            const isRewriting = rewriteStreaming?.id === m.id;
            // R9-B：正在流式 / 重写的行按节奏展示态渲染；其余行按自身持久化内容渲染
            const pacedRow = paced && paced.key === m.id ? paced : null;
            const isAssistant = m.role === 'assistant';
            const rewrites = m.meta?.rewrites;
            const versionCount = rewrites?.length ?? 0;
            const versionIndex = versionCount
              ? typeof m.meta?.rewriteIndex === 'number' &&
                m.meta.rewriteIndex >= 0 &&
                m.meta.rewriteIndex < versionCount
                ? m.meta.rewriteIndex
                : versionCount - 1
              : 0;
            const currentVersion = versionCount && rewrites ? rewrites[versionIndex] : null;
            // 当前版本的票卡：有 rewrites 时以当前版本为准，否则兼容旧数据顶层 meta.ticket
            const card = currentVersion ? currentVersion.ticket : m.meta?.ticket;
            // R9-A：贴图 keys 走「流式态（节奏 / 重写）→ 否则顶层 meta.stickers（已随当前版本同步）」
            const frozenStickers = isAssistant ? cleanStickerKeys(m.meta?.stickers) : [];
            const rowStickers = isRewriting
              ? pacedRow
                ? pacedRow.stickers
                : (rewriteStreaming?.stickers ?? [])
              : frozenStickers;
            const rawRowContent = isRewriting
              ? pacedRow
                ? pacedRow.text
                : (rewriteStreaming?.text ?? '')
              : m.content;
            // 纯贴图占位：assistant 带贴图且正文是占位 → 只显示贴图气泡，不显示占位文字
            const rowContent =
              isAssistant && rowStickers.length > 0 && rawRowContent.trim() === TICKET_STICKER_ONLY_CONTENT
                ? ''
                : rawRowContent;
            const rowPending = isRewriting ? !rowContent && rowStickers.length === 0 : false;
            return (
              <TicketMessageRow
                key={m.id}
                msgId={m.id}
                role={m.role}
                content={rowContent}
                pending={rowPending}
                stickers={rowStickers}
                ticket={isRewriting ? undefined : card}
                onPressStart={startPress}
                onPressMove={movePress}
                onPressEnd={cancelPress}
                onContextMenu={onRowContextMenu}
                below={
                  !isRewriting ? (
                    <>
                      {versionCount > 1 && (
                        <div
                          data-testid="tc-versions"
                          className="mt-2 flex items-center gap-1 text-[10.5px] text-muted-foreground"
                        >
                          <button
                            type="button"
                            data-testid="tc-switch-prev"
                            aria-label="上一版"
                            title="上一版"
                            disabled={versionIndex <= 0 || switching || busy || !!streaming}
                            onClick={() => void switchVersion(m, -1)}
                            className="flex h-5 w-5 items-center justify-center rounded transition hover:bg-foreground/[0.07] disabled:opacity-35"
                          >
                            <ChevronLeft className="h-3 w-3" />
                          </button>
                          <span className="min-w-7 text-center tabular-nums">
                            {versionIndex + 1}/{versionCount}
                          </span>
                          <button
                            type="button"
                            data-testid="tc-switch-next"
                            aria-label="下一版"
                            title="下一版"
                            disabled={
                              versionIndex >= versionCount - 1 || switching || busy || !!streaming
                            }
                            onClick={() => void switchVersion(m, 1)}
                            className="flex h-5 w-5 items-center justify-center rounded transition hover:bg-foreground/[0.07] disabled:opacity-35"
                          >
                            <ChevronRight className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </>
                  ) : undefined
                }
              />
            );
          })}
          {/* 新回复 pending 行（send / 继续写 / 重试重流）；重写时原地流式，不额外加行 */}
          {(streaming || (busy && !rewriteStreaming)) &&
            (() => {
              // R9-B：节奏开启时按 paced 显示（首条延迟内 Loader → 单段增长 → 贴图 +1 gap）；关闭时按旧行为直出 streaming
              const pacedRow = paced && paced.key === STREAMING_PACED_KEY ? paced : null;
              const rowContent = pacedRow ? pacedRow.text : streaming;
              const rowStickers = pacedRow ? pacedRow.stickers : [];
              return (
                <TicketMessageRow
                  key="streaming"
                  role="assistant"
                  content={rowContent}
                  stickers={rowStickers}
                  pending={!rowContent && rowStickers.length === 0}
                />
              );
            })()}
        </div>
      </div>

      {/* 错误 + 重试 / 轻提示（同一条位置，避免挤占输入区） */}
      {(err || flash) && (
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 px-3 pb-1 text-center text-[11px]">
          {err && (
            <>
              <span className="min-w-0 break-words text-destructive">{err}</span>
              {retryable && (
                <button
                  type="button"
                  data-testid="ticket-retry"
                  disabled={busy || !!streaming || switching}
                  onClick={() => void onRetry()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-chat-line bg-surface px-2.5 py-1 text-[11px] text-foreground shadow-sm transition hover:bg-surface-2 active:scale-95 disabled:opacity-50"
                >
                  <RefreshCw className="h-3 w-3" />
                  重试
                </button>
              )}
            </>
          )}
          {!err && flash && (
            <span
              data-testid="tc-flash"
              className="rounded-full bg-surface px-3 py-1 text-muted-foreground shadow-sm"
            >
              {flash}
            </span>
          )}
        </div>
      )}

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
          data-testid="ticket-chat-input"
          className="max-h-28 flex-1 resize-none rounded-[18px] border border-chat-line bg-surface px-3.5 py-2.5 text-[15px] leading-relaxed outline-none shadow-sm focus:border-primary"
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

      {/* M4 A1 长按 / 右键菜单：fixed 浮层 portal 到 body，贴着被长按的那条消息 */}
      {menu && menuMsg && (() => {
        const isLast = lastMsg?.id === menuMsg.id;
        const canContinue = menuMsg.role === 'assistant' && isLast && !busy && !streaming && !rewriteStreaming;
        return (
          <TicketMenu anchor={menu.rect} onClose={closeMenu}>
            {canContinue && (
              <>
                <TicketMenuAction
                  icon={<ArrowDown className="h-3.5 w-3.5" />}
                  label="继续写"
                  testid="tc-menu-continue"
                  onClick={() => {
                    closeMenu();
                    void continueLast();
                  }}
                />
                <TicketMenuAction
                  icon={<RefreshCw className="h-3.5 w-3.5" />}
                  label="重写"
                  testid="tc-menu-rewrite"
                  onClick={() => {
                    closeMenu();
                    void rewriteMessage(menuMsg);
                  }}
                />
              </>
            )}
            <TicketMenuAction
              icon={<Copy className="h-3.5 w-3.5" />}
              label="复制"
              testid="tc-menu-copy"
              onClick={() => {
                closeMenu();
                void copyMessage(menuMsg.content);
              }}
            />
            <TicketMenuAction
              danger
              icon={<Trash2 className="h-3.5 w-3.5" />}
              label="删除单次消息"
              testid="tc-menu-delete-one"
              onClick={() => {
                closeMenu();
                void deleteOne(menuMsg);
              }}
            />
            <TicketMenuAction
              danger
              icon={<Trash2 className="h-3.5 w-3.5" />}
              label="删除这条及之后"
              testid="tc-menu-delete-after"
              onClick={() => {
                closeMenu();
                void deleteAfter(menuMsg);
              }}
            />
          </TicketMenu>
        );
      })()}

      {finishOpen && createPortal(
        <div
          className="fixed inset-0 z-[2000] flex items-end justify-center bg-black/45 p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="聊天内定稿"
          data-testid="ticket-finalize-dialog"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeFinish();
          }}
        >
          <div className="flex max-h-[88vh] w-full max-w-[420px] flex-col overflow-hidden rounded-[22px] border border-chat-line bg-surface shadow-2xl">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-3">
              <div className="min-w-0">
                <p className="text-[10px] tracking-[0.14em] text-muted-foreground">FINALIZE · 写回船票</p>
                <p className="mt-0.5 text-[15px] font-semibold">把聊定的内容定下来</p>
              </div>
              <button
                type="button"
                onClick={closeFinish}
                disabled={finishBusy || confirmOpen}
                aria-label="关闭"
                className="icon-btn h-10 w-10 shrink-0 disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
              {finishBusy && !proposal && (
                <div className="flex flex-col items-center gap-2 py-10 text-center text-[12px] text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  正在读这出剧的聊天，整理已定下的内容…
                </div>
              )}

              {finishErr && !finishEmptyChat && (
                <div className="mb-3 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-[11.5px] leading-relaxed text-destructive">
                  {finishErr}
                </div>
              )}

              {finishBusy && proposal && (
                <div className="mb-3 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" /> 正在写入…
                </div>
              )}

              {!finishBusy && !proposal && (
                <div className="py-8 text-center">
                  {finishEmptyChat ? (
                    <>
                      <p className="text-[13.5px] text-muted-foreground">还没有聊过，先聊几句再定稿</p>
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
                        回到聊天，先和 {ticket?.charName || 'TA'} 聊上几句，再回来定稿。
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-[12px] text-muted-foreground">没有整理出建议。</p>
                      <button
                        type="button"
                        data-testid="finalize-retry"
                        onClick={() => void onOpenFinalize()}
                        className="mt-3 inline-flex min-h-10 items-center rounded-full bg-foreground px-5 text-[12px] text-background"
                      >
                        再试一次
                      </button>
                    </>
                  )}
                </div>
              )}

              {proposal && (
                <>
                  <div className="mb-3 rounded-xl border border-chat-line bg-page-bg px-3 py-2 text-[10.5px] leading-relaxed text-muted-foreground">
                    {proposal.fallback
                      ? proposal.note || '这次模型没接通，先用当前票面和聊天里能认出的内容整理；可直接改，或稍后重试。'
                      : '这些是 AI 从聊天里整理出的“已经定下”的内容。直接改字段也行，点写回才会真的改船票。'}
                    {proposal.truncated && '（聊天较长，只读了最近一部分）'}
                  </div>
                  <div
                    data-testid="finalize-source-info"
                    className="mb-3 -mt-1.5 px-1 text-[10.5px] leading-relaxed text-muted-foreground"
                  >
                    来自最近 {proposal.sourceCount ?? 0} 条聊天 · 整理于 {fmtMonthDayTime(proposal.sourceAt)}
                  </div>

                  {/* 差异汇总容器（每字段明细仍是 finalize-diff-<key>）；给 QA/巡检一个稳定的 finalize-diff 锚点 */}
                  <div data-testid="finalize-diff">
                  {(Object.keys(FINALIZE_LABELS) as (keyof FinalizeFields)[]).map((key) => {
                    const changed = changedKeys.includes(key);
                    const oldRaw = (ticket?.[key] || '').trim();
                    return (
                      <label key={key} className="mb-3 block">
                        <span className="mb-1 flex items-center gap-1.5 text-[10.5px] tracking-[0.08em] text-muted-foreground">
                          {FINALIZE_LABELS[key]}
                          {changed && (
                            <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[9px] text-primary">有改动</span>
                          )}
                        </span>
                        {key === 'charIdentity' || key === 'userIdentity' ? (
                          <textarea
                            value={fields[key]}
                            onChange={(e) => setFields((prev) => ({ ...prev, [key]: e.target.value }))}
                            rows={3}
                            data-testid={`finalize-${key}`}
                            className={cn(
                              'w-full resize-none rounded-xl border bg-page-bg px-3 py-2 text-[12.5px] leading-relaxed outline-none focus:border-primary',
                              changed
                                ? 'border-amber-500/60 ring-1 ring-amber-500/20'
                                : 'border-chat-line',
                            )}
                          />
                        ) : (
                          <input
                            value={fields[key]}
                            onChange={(e) => setFields((prev) => ({ ...prev, [key]: e.target.value }))}
                            data-testid={`finalize-${key}`}
                            className={cn(
                              'w-full rounded-xl border bg-page-bg px-3 py-2 text-[12.5px] outline-none focus:border-primary',
                              changed
                                ? 'border-amber-500/60 ring-1 ring-amber-500/20'
                                : 'border-chat-line',
                            )}
                          />
                        )}
                        {changed && (
                          <div
                            data-testid={`finalize-diff-${key}`}
                            className="mt-1.5 space-y-0.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-2.5 py-1.5 text-[10.5px] leading-relaxed"
                          >
                            {oldRaw && (
                              <p
                                data-testid={`finalize-diff-old-${key}`}
                                className="break-words text-rose-600 line-through decoration-rose-500/50 dark:text-rose-300"
                              >
                                旧：{clipDiff(ticket?.[key] || '', 80)}
                              </p>
                            )}
                            <p
                              data-testid={`finalize-diff-new-${key}`}
                              className="break-words text-emerald-700 dark:text-emerald-300"
                            >
                              {oldRaw ? '新：' : '新增：'}
                              {clipDiff(fields[key] || '', 80)}
                            </p>
                          </div>
                        )}
                      </label>
                    );
                  })}
                  </div>

                  <label className="mb-1 block">
                    <span className="mb-1 flex items-center justify-between text-[10.5px] tracking-[0.08em] text-muted-foreground">
                      <span>定稿摘要（之后每轮都会优先带上）</span>
                      <button
                        type="button"
                        onClick={() => setSummary((prev) => prev || proposal.summary)}
                        disabled={finishBusy || confirmOpen}
                        className="text-[10px] text-primary disabled:opacity-40"
                        title="把 AI 的摘要填回来（清空后点这里）"
                      >
                        用 AI 的建议
                      </button>
                    </span>
                    <textarea
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      rows={4}
                      data-testid="finalize-summary"
                      className="w-full resize-none rounded-xl border border-chat-line bg-page-bg px-3 py-2 text-[12px] leading-relaxed outline-none focus:border-primary"
                      placeholder="2-5 句已定事实，空着也行；之后每轮都会优先注入"
                    />
                  </label>
                </>
              )}
            </div>

            {finishEmptyChat ? (
              <div className="flex shrink-0 items-center justify-end gap-2 border-t px-4 py-3">
                <button
                  type="button"
                  data-testid="finalize-back-chat"
                  onClick={closeFinish}
                  className="inline-flex h-10 items-center gap-1.5 rounded-full bg-foreground px-5 text-[12px] font-medium text-background"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> 返回聊天
                </button>
              </div>
            ) : confirmOpen && ticket?.finalizedAt ? (
              <div
                data-testid="finalize-confirm"
                className="shrink-0 border-t bg-surface px-4 py-3"
              >
                <p className="text-[11.5px] font-medium leading-relaxed text-amber-700 dark:text-amber-300">
                  将覆盖已定稿 · 第 {ticket.finalizeVersion} 版
                </p>
                {changedKeys.length > 0 ? (
                  <ul className="mt-1.5 max-h-[22vh] space-y-1 overflow-y-auto overscroll-contain pr-1 text-[10.5px] leading-relaxed">
                    {changedKeys.map((key) => (
                      <li key={key} data-testid={`finalize-confirm-diff-${key}`} className="break-words">
                        <span className="font-medium text-foreground">{FINALIZE_LABELS[key]}</span>
                        <span className="text-rose-600 line-through decoration-rose-500/50 dark:text-rose-300">
                          {' '}
                          {clipDiff(ticket[key] || '', 32) || '（空）'}
                        </span>
                        <span className="text-muted-foreground"> → </span>
                        <span className="text-emerald-700 dark:text-emerald-300">
                          {clipDiff(fields[key] || '', 32) || '（空）'}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted-foreground">
                    字段没有改动，只更新定稿摘要与来源。
                  </p>
                )}
                <p
                  data-testid="finalize-confirm-source"
                  className="mt-1.5 text-[10px] leading-relaxed text-muted-foreground"
                >
                  来自最近 {proposal?.sourceCount ?? 0} 条聊天 · 整理于 {fmtMonthDayTime(proposal?.sourceAt)}
                </p>
                <div className="mt-2.5 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    data-testid="finalize-confirm-cancel"
                    disabled={finishBusy}
                    onClick={() => {
                      if (finishBusy) return;
                      setConfirmOpen(false);
                      setFinishErr('');
                    }}
                    className="h-10 rounded-full border border-chat-line px-4 text-[12px] text-muted-foreground disabled:opacity-40"
                  >
                    返回修改
                  </button>
                  <button
                    type="button"
                    data-testid="finalize-confirm-apply"
                    disabled={finishBusy || !fields.title.trim()}
                    onClick={() => void onApplyFinalize()}
                    className="inline-flex h-10 items-center gap-1.5 rounded-full bg-foreground px-4 text-[12px] font-medium text-background disabled:opacity-40"
                  >
                    {finishBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                    {finishBusy ? '正在覆盖…' : '确认覆盖'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex shrink-0 items-center gap-2 border-t px-4 py-3">
                {ticket?.finalizedAt && (
                  <button
                    type="button"
                    onClick={() => void onUndoFinalize()}
                    disabled={finishBusy}
                    data-testid="finalize-undo"
                    className="inline-flex h-10 items-center gap-1 rounded-full border border-chat-line px-3.5 text-[12px] text-muted-foreground disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" /> 撤销定稿
                  </button>
                )}
                <div className="flex-1" />
                <button
                  type="button"
                  onClick={closeFinish}
                  disabled={finishBusy}
                  data-testid="finalize-cancel"
                  className="h-10 rounded-full px-4 text-[12px] text-muted-foreground disabled:opacity-40"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={onApplyClick}
                  disabled={finishBusy || !proposal || !fields.title.trim()}
                  data-testid="finalize-apply"
                  className="inline-flex h-10 items-center gap-1.5 rounded-full bg-foreground px-4 text-[12px] font-medium text-background disabled:opacity-40"
                >
                  {finishBusy && proposal ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  写回船票并定稿
                </button>
              </div>
            )}
          </div>
        </div>
      , document.body)}
    </div>
  );
}
