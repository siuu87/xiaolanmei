/**
 * 夜航船 v4 统一内页（2026-12-17）：
 * `/tickets/invitations/:id`（待回应邀请，AI 递来的票）与 `/tickets/:id`（票夹里的票）共用同一个页面。
 *
 * 一张票的三段式：
 *   ① 票面 TicketArt（编辑态由草稿实时喂，改一个字票面就跟着变）
 *   ② 状态行（谁递来的 / 待开船 / 已开船 / 约 N 字；右侧「对戏 / 小剧场」）
 *   ③ 内容卡（查看态只读；编辑态 = 表单）+ 说明卡 + 底部操作栏（sticky，贴底栏上方）
 *
 * 视觉照草图 f03 / f04 / f05：票面恒黑白，不随主题；页面本身走 `.tickets-page` 的浅 / 深 token。
 * 业务口径（契约 §3.5）：
 *   - 邀请页 pending：`开船`（先存编辑 → accept → openTicket → 聊天 / 阅读页）、`不开`（decline → /tickets）；
 *   - 票内页：对戏 待开船「开船」/ 已开船「进聊天」；小剧场 未生成「开船」/ 已生成「点开看」；
 *   - 小剧场在票内页不展示正文：`story` 存在且不在编辑态时直接跳 `/tickets/:id/read`。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Layers3,
  Loader2,
  MessageCircle,
  Pencil,
  Play,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { PageShell } from '@/components/PageShell';
import { useChatStore } from '@/features/chat/chatStore';
import {
  acceptInvitation,
  assistTicketField,
  declineInvitation,
  generateTicket,
  getInvitation,
  getTicket,
  openTicket,
  patchInvitation,
  patchTicket,
  type TicketDTO,
  type TicketInput,
  type TicketInvitation,
  type TicketInvitationInput,
} from '@/lib/api/tickets';
import { cn } from '@/lib/utils';
import { TicketArt } from './TicketArt';
import { MemoryReceipt } from '@/features/memory/MemoryReceipt';
import {
  TICKET_BTN_GHOST_CLS,
  TICKET_BTN_PRIMARY_CLS,
  TICKET_CATEGORIES,
  TICKET_CHIP_CLS,
  TICKET_GOLD_BTN_CLS,
  TICKET_GOLD_CHIP_CLS,
  TICKET_INPUT_CLS,
  TICKET_LABEL_CLS,
  countChars,
  deriveWorldview,
  estimateTheaterChars,
  formatChars,
  splitDollarCommand,
} from './ticketUi';

interface Draft {
  title: string;
  hook: string;
  charName: string;
  userName: string;
  world: string;
  recap: string;
  content: string;
  category: string;
}

const EMPTY_DRAFT: Draft = {
  title: '',
  hook: '',
  charName: '',
  userName: '',
  world: '',
  recap: '',
  content: '',
  category: '',
};

/* ---------------- P1-1：编辑表单本地草稿 ----------------
 * 编辑态输入实时落到 localStorage（`blueberry.ticketEdit.<票 id>`），
 * 返回/误触/刷新后重进编辑能恢复；保存成功或取消时清掉。
 * 注意：不要和票聊输入框的 `blueberry.ticketDraft.<id>`（TicketChatPage）混用。
 */
const EDIT_DRAFT_PREFIX = 'blueberry.ticketEdit.';
/** 草稿最多留 24 小时，过期自动丢弃 */
const EDIT_DRAFT_TTL = 24 * 60 * 60 * 1000;

interface StoredEditDraft {
  savedAt: number;
  draft: Draft;
}

function editDraftKey(id: string): string {
  return `${EDIT_DRAFT_PREFIX}${id}`;
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.title === b.title &&
    a.hook === b.hook &&
    a.charName === b.charName &&
    a.userName === b.userName &&
    a.world === b.world &&
    a.recap === b.recap &&
    a.content === b.content &&
    a.category === b.category
  );
}

function readEditDraft(id: string): Draft | null {
  if (!id) return null;
  try {
    const raw = localStorage.getItem(editDraftKey(id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredEditDraft> | null;
    if (!parsed || typeof parsed !== 'object' || !parsed.draft || typeof parsed.draft !== 'object') return null;
    if (typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt > EDIT_DRAFT_TTL) {
      localStorage.removeItem(editDraftKey(id));
      return null;
    }
    const d = parsed.draft as unknown as Record<string, unknown>;
    const pick = (k: keyof Draft): string => (typeof d[k] === 'string' ? (d[k] as string) : '');
    return {
      title: pick('title'),
      hook: pick('hook'),
      charName: pick('charName'),
      userName: pick('userName'),
      world: pick('world'),
      recap: pick('recap'),
      content: pick('content'),
      category: pick('category'),
    };
  } catch {
    return null;
  }
}

function writeEditDraft(id: string, draft: Draft): void {
  if (!id) return;
  try {
    localStorage.setItem(editDraftKey(id), JSON.stringify({ savedAt: Date.now(), draft } satisfies StoredEditDraft));
  } catch {
    /* 本地存储不可用（隐私模式/配额满）时静默降级，不影响保存 */
  }
}

function clearEditDraft(id: string): void {
  if (!id) return;
  try {
    localStorage.removeItem(editDraftKey(id));
  } catch {
    /* ignore */
  }
}

function draftFromInvitation(inv: TicketInvitation): Draft {
  return {
    title: inv.title || '',
    hook: inv.hook || '',
    charName: inv.charName || '',
    userName: inv.userName || '',
    world: inv.world || '',
    recap: inv.recap || '',
    content: inv.content || '',
    category: inv.category || '',
  };
}

function draftFromTicket(t: TicketDTO): Draft {
  return {
    title: t.title || '',
    hook: t.hook || '',
    charName: t.charName || '',
    userName: t.userName || '',
    world: t.world || '',
    recap: t.recap || '',
    content: t.content || '',
    category: t.category || '',
  };
}

function errText(e: unknown, fallback: string): string {
  if (e instanceof Error && e.message) return e.message;
  return fallback;
}

type DeclineChoice = 'plain' | 'today' | 'ticket';

const DECLINE_OPTIONS: { value: DeclineChoice; testId: string; title: string; desc: string }[] = [
  {
    value: 'plain',
    testId: 'ticket-decline-plain',
    title: '就这次，先不开',
    desc: '只回绝这一张船票，TA 之后还能再约',
  },
  {
    value: 'today',
    testId: 'ticket-decline-mute-today',
    title: '今天先别找我',
    desc: '24 小时内不让 TA 主动来电、送礼、派活、邀约',
  },
  {
    value: 'ticket',
    testId: 'ticket-decline-mute-ticket',
    title: '最近不想开新戏',
    desc: '7 天内不再让 TA 递新船票',
  },
];

/**
 * 邀请「不开」选项面板（M8 C3）。
 * 底部抽屉 + 纯色遮罩，createPortal 到 body 并带 `tickets-page` token，视觉与 `NewTicketSheet` 对齐；
 * 点遮罩 /「再想想」/ Esc 关闭；请求进行中不关闭，失败在面板内 `ticket-decline-error` 显示。
 */
function DeclineSheet({
  busy,
  error,
  onChoice,
  onCancel,
}: {
  busy: DeclineChoice | null;
  error: string;
  onChoice: (choice: DeclineChoice) => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy) return;
      e.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onCancel]);

  return createPortal(
    <div
      className="tickets-page fixed inset-0 z-[1400] flex flex-col justify-end"
      data-testid="ticket-decline-options"
    >
      {/* 遮罩：纯色不透明，点击关闭 */}
      <div
        className="animate-bb-fade-in absolute inset-0 bg-scrim"
        onClick={() => {
          if (!busy) onCancel();
        }}
        aria-hidden
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="不开这张船票"
        className="animate-bb-sheet-up relative flex w-full flex-col overflow-hidden rounded-t-[26px] border-t border-border bg-surface shadow-[0_10px_30px_-20px_hsl(var(--shadow-color)/0.3)]"
      >
        <div className="flex justify-center pb-0.5 pt-2.5">
          <span className="h-1 w-10 rounded-full bg-border" aria-hidden />
        </div>

        <div className="px-5 pb-1 pt-1">
          <h2 className="display text-[19px] font-semibold leading-tight tracking-tight text-foreground">
            先不开这张票？
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
            可以只回绝这一次，也可以让 TA 安静一阵子。
          </p>
        </div>

        {error ? (
          <p
            role="alert"
            data-testid="ticket-decline-error"
            className="mx-5 mt-2 rounded-[12px] bg-[hsl(var(--destructive)/0.1)] px-3 py-2 text-[11.5px] leading-relaxed text-destructive"
          >
            {error}
          </p>
        ) : null}

        <div className="space-y-2 px-5 pb-3 pt-3">
          {DECLINE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              data-testid={opt.testId}
              disabled={busy !== null}
              onClick={() => onChoice(opt.value)}
              className="flex w-full items-center gap-3 rounded-[16px] border border-border bg-card px-4 py-3 text-left transition active:scale-[0.99] disabled:opacity-55"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-medium leading-snug text-foreground">{opt.title}</span>
                <span className="mt-0.5 block text-[11.5px] leading-relaxed text-muted-foreground">{opt.desc}</span>
              </span>
              {busy === opt.value ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
              ) : (
                <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
            </button>
          ))}

          <div className="flex items-center pt-0.5">
            <button
              type="button"
              data-testid="ticket-decline-cancel"
              disabled={busy !== null}
              onClick={onCancel}
              className={TICKET_BTN_GHOST_CLS}
            >
              再想想
            </button>
          </div>
        </div>
        <div className="h-[env(safe-area-inset-bottom)] shrink-0" />
      </div>
    </div>,
    document.body,
  );
}

/**
 * M9：票根内页「记忆 · 前情」抽屉。
 * 前情提要（recap）+ 关联记忆回执 / 空态 +「去记忆中心看全部定稿」；
 * createPortal 到 body 并带 `tickets-page` token；点遮罩 / 关闭按钮 / Esc 关闭。
 */
function MemorySheet({
  recap,
  memoryId,
  onClose,
  onGoto,
}: {
  recap: string;
  memoryId: string | null;
  onClose: () => void;
  onGoto: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const recapText = recap.trim();
  return createPortal(
    <div
      className="tickets-page fixed inset-0 z-[1400] flex flex-col justify-end"
      data-testid="ticket-memory-layer"
    >
      {/* 遮罩：纯色不透明，点击关闭 */}
      <div
        className="animate-bb-fade-in absolute inset-0 bg-scrim"
        data-testid="ticket-memory-overlay"
        onClick={onClose}
        aria-hidden
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="记忆 · 前情"
        data-testid="ticket-memory-sheet"
        className="animate-bb-sheet-up relative flex max-h-[82vh] w-full flex-col overflow-hidden rounded-t-[26px] border-t border-border bg-surface shadow-[0_10px_30px_-20px_hsl(var(--shadow-color)/0.3)]"
      >
        <div className="flex justify-center pb-0.5 pt-2.5">
          <span className="h-1 w-10 rounded-full bg-border" aria-hidden />
        </div>

        <div className="flex items-start justify-between gap-2 px-5 pb-2 pt-1">
          <div className="min-w-0">
            <h2 className="display text-[19px] font-semibold leading-tight tracking-tight text-foreground">
              记忆 · 前情
            </h2>
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
              这张票的前情提要，和写回记忆的内容。
            </p>
          </div>
          <button
            type="button"
            data-testid="ticket-memory-close"
            onClick={onClose}
            aria-label="关闭"
            className="icon-btn h-8 w-8 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pb-3 pt-1">
          <section>
            <h3 className="mb-1.5 text-[10.5px] tracking-[0.08em] text-muted-foreground">前情提要</h3>
            <div
              data-testid="ticket-memory-recap"
              className="rounded-[14px] border border-border bg-card px-3.5 py-3 text-[12.5px] leading-[1.78] text-foreground"
            >
              {recapText ? (
                <p className="whitespace-pre-wrap break-words">{recapText}</p>
              ) : (
                <p className="text-muted-foreground">还没有前情提要，可在编辑里点『按剧情总结』</p>
              )}
            </div>
          </section>

          <section>
            <h3 className="mb-1.5 text-[10.5px] tracking-[0.08em] text-muted-foreground">写回的记忆</h3>
            {memoryId ? (
              <div
                data-testid="ticket-memory-items"
                className="rounded-[14px] border border-border bg-card px-3.5 py-3"
              >
                <MemoryReceipt scope="open" ids={[memoryId]} />
              </div>
            ) : (
              <p
                data-testid="ticket-memory-empty"
                className="rounded-[14px] border border-dashed border-border bg-card px-3.5 py-3 text-[12px] leading-relaxed text-muted-foreground"
              >
                这张票还没写回记忆；开船/小剧场生成后会记进记忆
              </p>
            )}
          </section>
        </div>

        <div className="px-5 pb-3 pt-1">
          <button
            type="button"
            data-testid="ticket-memory-goto"
            onClick={onGoto}
            className="flex w-full items-center justify-between gap-2 rounded-[16px] border border-border bg-card px-4 py-3 text-left transition active:scale-[0.99]"
          >
            <span className="min-w-0">
              <span className="block text-[13px] font-medium leading-snug text-foreground">
                去记忆中心看全部定稿
              </span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">
                在工作台 · 记忆中心里集中查看与整理
              </span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        </div>
        <div className="h-[env(safe-area-inset-bottom)] shrink-0" />
      </div>
    </div>,
    document.body,
  );
}

/** 字段小标签 + 右侧挂件（AI 胶囊 / 按钮） */
function FieldLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-1.5 flex items-center justify-between gap-2">
      <span className={TICKET_LABEL_CLS}>{children}</span>
      {right}
    </div>
  );
}

/** 分类下拉胶囊（新建弹层与编辑态共用同款样式）：原生 select 铺满，外观自己画 */
function CategorySelect({
  value,
  onChange,
  testId,
  id,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  testId: string;
  id: string;
  label?: ReactNode;
}) {
  const options = useMemo(() => {
    const list: string[] = [...TICKET_CATEGORIES];
    if (value && !list.includes(value)) list.push(value);
    return list;
  }, [value]);
  return (
    <div>
      {label ? (
        <label htmlFor={id} className={TICKET_LABEL_CLS}>
          {label}
        </label>
      ) : null}
      <div className={cn('relative flex items-center gap-2 rounded-[14px] bg-surface-2 px-3.5', label && 'mt-1.5')}>
        <Layers3 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <select
          id={id}
          data-testid={testId}
          value={options.includes(value) ? value : ''}
          onChange={(e) => onChange(e.target.value)}
          className="h-[42px] w-full min-w-0 appearance-none truncate bg-transparent pr-7 text-[13px] text-foreground outline-none"
        >
          <option value="">先不选</option>
          {options.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-3.5 h-4 w-4 text-muted-foreground" aria-hidden />
      </div>
    </div>
  );
}

export function TicketInner() {
  const { id = '' } = useParams<{ id: string }>();
  const location = useLocation();
  const isInvite = location.pathname.startsWith('/tickets/invitations/');
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const editParam = searchParams.get('edit') === '1';

  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState('');
  const [inv, setInv] = useState<TicketInvitation | null>(null);
  const [ticket, setTicket] = useState<TicketDTO | null>(null);
  const [editing, setEditing] = useState(editParam);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [worldAuto, setWorldAuto] = useState(false);
  const [busy, setBusy] = useState<null | 'save' | 'open' | 'decline' | 'regen'>(null);
  const [assist, setAssist] = useState<null | 'world' | 'recap'>(null);
  const [msg, setMsg] = useState('');
  /** M8：邀请「不开」选项面板（点 ticket-decline 先弹选项，不再直接婉拒） */
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineBusy, setDeclineBusy] = useState<DeclineChoice | null>(null);
  const [declineErr, setDeclineErr] = useState('');
  /** M7：本次「开船 / 再生成」写回的记忆回执（本地显示；跳转后由目标页继续显示） */
  const [openMemoryId, setOpenMemoryId] = useState<string | null>(null);
  const [generateMemoryId, setGenerateMemoryId] = useState<string | null>(null);
  /** M9：记忆 · 前情抽屉 */
  const [memoryOpen, setMemoryOpen] = useState(false);
  /** P1-1：编辑草稿是否刚从本地恢复（用于提示「已恢复草稿」） */
  const [draftRestored, setDraftRestored] = useState(false);
  const draftRestoreDoneRef = useRef(false);
  const titleRef = useRef<HTMLInputElement | null>(null);

  // 换一张邀请 / 船票时收起「不开」面板，避免把上一张的状态带过来
  useEffect(() => {
    setDeclineOpen(false);
    setDeclineBusy(null);
    setDeclineErr('');
    setMemoryOpen(false);
  }, [id]);

  /* ---------------- 读取 ---------------- */

  const load = useCallback(async () => {
    if (!id) {
      setLoadErr('这张船票不见了');
      setLoading(false);
      return;
    }
    setLoadErr('');
    try {
      if (isInvite) {
        const res = await getInvitation(id);
        let shown = res.invitation;
        // 已开船的邀请：世界观/背景、前情提要以实际开出来的船票为准（开船时会自动补全）
        if (res.invitation.status === 'accepted' && res.invitation.ticketId) {
          try {
            const t = await getTicket(res.invitation.ticketId);
            shown = {
              ...res.invitation,
              world: t.world || res.invitation.world,
              recap: t.recap || res.invitation.recap,
              worldAuto: t.worldAuto || res.invitation.worldAuto,
              worldview: res.invitation.worldview || t.worldview,
            };
          } catch {
            /* 读不到船票就按邀请本身展示 */
          }
        }
        setInv(shown);
        setDraft(draftFromInvitation(shown));
        setWorldAuto(!!shown.worldAuto);
      } else {
        const t = await getTicket(id);
        setTicket(t);
        setDraft(draftFromTicket(t));
        setWorldAuto(!!t.worldAuto);
      }
    } catch (e) {
      setLoadErr(errText(e, '这张船票没读出来'));
    } finally {
      setLoading(false);
    }
  }, [id, isInvite]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  /* ---------------- P1-1：编辑草稿本地持久化 ---------------- */

  const editDataLoaded = !loading && !loadErr && (!!inv || !!ticket);

  // `?edit=1` 进入编辑（阅读页「改指令，再生成一版」→ `/tickets/:id?edit=1`）
  useEffect(() => {
    setEditing(editParam);
  }, [editParam]);

  const clearEditParam = useCallback(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('edit');
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);

  /* ---------------- 派生数据 ---------------- */

  const mode = isInvite ? inv?.mode : ticket?.mode;
  const isSide = mode === 'side';
  const canEdit = isInvite ? inv?.status === 'pending' : !!ticket;
  // 票根短标签：老数据 / 只填了 world 的票（开船自动补全等）没有 worldview，就从 world 首句提炼，别让票根显示「未归类」
  const storedWorldview = isInvite ? inv?.worldview : ticket?.worldview;
  const savedWorldview =
    storedWorldview || deriveWorldview((isInvite ? inv?.world : ticket?.world) || '') || '';
  const savedWorldAuto = isInvite ? !!inv?.worldAuto : !!ticket?.worldAuto;
  const charIdentity = (isInvite ? inv?.charIdentity : ticket?.charIdentity) || '';
  const userIdentity = (isInvite ? inv?.userIdentity : ticket?.userIdentity) || '';
  const sourceDraft = useMemo<Draft>(() => {
    if (isInvite) return inv ? draftFromInvitation(inv) : EMPTY_DRAFT;
    return ticket ? draftFromTicket(ticket) : EMPTY_DRAFT;
  }, [isInvite, inv, ticket]);

  /** 票根上的世界观短标签：world 有字就按 world 提炼；world 为空时保留旧标签，别让改标题顺手把标签洗没了 */
  const nextWorldview = (w: string, category: string): string => {
    const ww = w.trim();
    const derived = deriveWorldview(ww);
    return derived || (ww ? category : '') || savedWorldview || category || '';
  };
  const editingWorldview = nextWorldview(draft.world, draft.category);
  const faceWorldview = editing ? editingWorldview : savedWorldview;

  const face = useMemo(
    () => ({
      title: draft.title.trim() || '未命名剧目',
      no: isInvite ? '—' : ticket?.no || '',
      charName: draft.charName.trim() || '—',
      userName: draft.userName.trim() || '—',
      worldview: faceWorldview,
      category: draft.category || '',
      hook: draft.hook.trim(),
    }),
    [draft.title, draft.charName, draft.userName, draft.hook, draft.category, faceWorldview, isInvite, ticket?.no],
  );

  // 数据读完且处于编辑态时，尝试恢复本地草稿（只在每次进入编辑态时恢复一次）
  useEffect(() => {
    if (!editDataLoaded || !editing) {
      if (!editing) draftRestoreDoneRef.current = false;
      return;
    }
    if (draftRestoreDoneRef.current) return;
    draftRestoreDoneRef.current = true;
    const saved = readEditDraft(id);
    if (saved && !sameDraft(saved, sourceDraft)) {
      setDraft(saved);
      setDraftRestored(true);
    }
  }, [editDataLoaded, editing, id, sourceDraft]);

  // 编辑态输入时实时写本地草稿（草稿与服务端一致时不写，避免误把「没改」当草稿）
  useEffect(() => {
    if (!editDataLoaded || !editing) return;
    if (sameDraft(draft, sourceDraft)) return;
    writeEditDraft(id, draft);
  }, [editDataLoaded, editing, id, draft, sourceDraft]);

  /* ---------------- 动作 ---------------- */

  const startEdit = () => {
    if (editing || busy) return;
    setMsg('');
    setDraftRestored(false);
    setDraft(sourceDraft);
    setWorldAuto(savedWorldAuto);
    setEditing(true);
  };

  const cancelEdit = () => {
    if (busy) return;
    setMsg('');
    clearEditDraft(id);
    setDraftRestored(false);
    setDraft(sourceDraft);
    setWorldAuto(savedWorldAuto);
    setEditing(false);
    clearEditParam();
  };

  /**
   * 把草稿存回服务端（邀请 → PATCH 邀请；票 → PATCH 票）。
   * 返回 true 表示已保存；校验失败返回 false 并写好 msg。
   */
  const persistDraft = async (): Promise<boolean> => {
    if (!inv && !ticket) return false;
    const title = draft.title.trim();
    if (!title) {
      setMsg('票面标题不能空着');
      titleRef.current?.focus();
      return false;
    }
    const content = draft.content.trim();
    if (mode === 'side' && !content) {
      setMsg('小剧场要给一段指令');
      return false;
    }
    const hook = draft.hook.trim();
    const world = draft.world.trim();
    const recap = draft.recap.trim();
    const charName = draft.charName.trim();
    const userName = draft.userName.trim();
    const category = draft.category;
    const worldview = nextWorldview(world, category);
    setMsg('');

    const base: TicketInput & TicketInvitationInput = {
      title,
      charName,
      userName,
      world,
      recap,
      content,
      category,
      worldAuto,
      worldview,
    };
    // 对戏才带「一句话」；小剧场票的 hook 不参与票面
    const patch: TicketInput & TicketInvitationInput = isSide ? base : { ...base, hook };

    if (isInvite && inv) {
      const res = await patchInvitation(inv.id, patch);
      setInv(res.invitation);
      setDraft(draftFromInvitation(res.invitation));
      setWorldAuto(!!res.invitation.worldAuto);
      clearEditDraft(id);
      setDraftRestored(false);
      return true;
    }
    if (ticket) {
      await patchTicket(ticket.id, patch);
      // 先把本地状态合上（票面/文字立刻生效），再取一次最新票拿到 updatedAt 等字段
      const local = {
        title,
        hook,
        charName,
        userName,
        world,
        recap,
        content,
        category,
        worldAuto,
        worldview,
      };
      setTicket((prev) => (prev ? { ...prev, ...local } : prev));
      try {
        const fresh = await getTicket(ticket.id);
        setTicket(fresh);
        setDraft(draftFromTicket(fresh));
        setWorldAuto(!!fresh.worldAuto);
      } catch {
        /* 取最新票失败不影响已保存结果，保留本地合并值 */
      }
      clearEditDraft(id);
      setDraftRestored(false);
      return true;
    }
    return false;
  };

  /** 右上「保存」：存完回查看态 */
  const onSave = async () => {
    if (busy) return;
    setBusy('save');
    try {
      const ok = await persistDraft();
      if (ok) {
        setEditing(false);
        clearEditParam();
      }
    } catch (e) {
      setMsg(errText(e, '没保存上，稍后再试'));
    } finally {
      setBusy(null);
    }
  };

  /** 邀请主按钮「开船」：存编辑 → accept → openTicket → 进对应页 */
  const onOpenInvite = async () => {
    if (!inv || busy) return;
    setBusy('open');
    setMsg('');
    try {
      if (editing) {
        const ok = await persistDraft();
        if (!ok) return;
      }
      const accepted = await acceptInvitation(inv.id);
      const ticketId = accepted.ticketId;
      const chatId = useChatStore.getState().conversation?.id;
      const side = inv.mode === 'side';
      let openedMemoryId: string | null = null;
      try {
        const res = await openTicket(ticketId, chatId ? { chatId } : {});
        openedMemoryId = res.ticket.memoryId ?? null;
        if (openedMemoryId) setOpenMemoryId(openedMemoryId);
      } catch (e) {
        // 对戏：开船失败也进聊天（聊天页会按幂等再补）；小剧场：退回票内页，那里还能再点「开船」
        if (side) {
          navigate(`/tickets/${ticketId}`, { replace: true });
          return;
        }
      }
      navigate(side ? `/tickets/${ticketId}/read` : `/tickets/chat/${ticketId}`, {
        replace: true,
        ...(openedMemoryId ? { state: { openMemoryId: openedMemoryId } } : {}),
      });
    } catch (e) {
      setMsg(errText(e, '没开成船，稍后再试'));
    } finally {
      setBusy(null);
    }
  };

  /** 邀请「不开」：choice 决定是否顺带静音（plain / today 24h / ticket 7d）；成功回夜航船 */
  const onDecline = async (choice: DeclineChoice = 'plain') => {
    if (!inv || busy) return;
    setBusy('decline');
    setDeclineBusy(choice);
    setDeclineErr('');
    setMsg('');
    try {
      await declineInvitation(inv.id, choice === 'plain' ? undefined : choice);
      navigate('/tickets', { replace: true });
    } catch (e) {
      const text = errText(e, '没退回成，稍后再试');
      setDeclineErr(text);
      setMsg(text);
    } finally {
      setBusy(null);
      setDeclineBusy(null);
    }
  };

  /** 票内页主按钮：开船 / 进聊天 / 点开看 */
  const onOpenTicket = async () => {
    if (!ticket || busy) return;
    const side = ticket.mode === 'side';
    const hasStory = side && !!ticket.story.trim();
    if (hasStory && !editing) {
      navigate(`/tickets/${ticket.id}/read`);
      return;
    }
    setBusy('open');
    setMsg('');
    try {
      if (editing) {
        const ok = await persistDraft();
        if (!ok) return;
      }
      const chatId = useChatStore.getState().conversation?.id;
      let next = ticket;
      let openedMemoryId: string | null = null;
      try {
        const res = await openTicket(ticket.id, chatId ? { chatId } : {});
        next = res.ticket;
        openedMemoryId = res.ticket.memoryId ?? null;
        if (openedMemoryId) setOpenMemoryId(openedMemoryId);
        setTicket(res.ticket);
        setDraft(draftFromTicket(res.ticket));
        setWorldAuto(!!res.ticket.worldAuto);
      } catch (e) {
        // 已经开过船的票：即使补记忆失败也放人进聊天；没开过的照常报错
        if (!ticket.openedAt) throw e;
      }
      const navState = openedMemoryId ? { state: { openMemoryId: openedMemoryId } } : {};
      if (next.mode === 'side') navigate(`/tickets/${next.id}/read`, { replace: true, ...navState });
      else navigate(`/tickets/chat/${next.id}`, { replace: true, ...navState });
    } catch (e) {
      setMsg(errText(e, '没开成船，稍后再试'));
    } finally {
      setBusy(null);
    }
  };

  /** 小剧场编辑态「保存并再生成」：PATCH → generateTicket → 阅读页 */
  const onSaveAndRegen = async () => {
    if (!ticket || busy) return;
    setBusy('regen');
    setMsg('');
    try {
      const ok = await persistDraft();
      if (!ok) return;
      const chatId = useChatStore.getState().conversation?.id;
      const res = await generateTicket(ticket.id, chatId ? { chatId } : {});
      setTicket(res.ticket);
      setDraft(draftFromTicket(res.ticket));
      const genMemoryId = res.ticket.memoryId ?? null;
      if (genMemoryId) setGenerateMemoryId(genMemoryId);
      navigate(`/tickets/${ticket.id}/read`, {
        replace: true,
        ...(genMemoryId ? { state: { openMemoryId: genMemoryId } } : {}),
      });
    } catch (e) {
      setMsg(errText(e, '小剧场没写出来，稍后再试'));
    } finally {
      setBusy(null);
    }
  };

  /**
   * AI 代填 / 按剧情总结。
   * 编辑态：只填进草稿（等用户点保存）；查看态：总结完直接 PATCH 回写（聊天里没保存的内容不丢）。
   */
  const onAssist = async (field: 'world' | 'recap') => {
    if (assist || busy) return;
    if (field === 'world' && !editing) return;
    if (!ticket && !inv) return;
    setAssist(field);
    setMsg('');
    const chatId = useChatStore.getState().conversation?.id;
    const existing = (field === 'world' ? draft.world : draft.recap).trim();

    let text = '';
    try {
      const res = await assistTicketField({
        field,
        ...(isInvite && inv ? { invitationId: inv.id } : {}),
        ...(!isInvite && ticket ? { ticketId: ticket.id } : {}),
        ...(chatId ? { chatId } : {}),
        draft: {
          title: draft.title.trim(),
          hook: draft.hook.trim(),
          charName: draft.charName.trim(),
          userName: draft.userName.trim(),
          world: draft.world,
          recap: draft.recap,
          content: draft.content,
        },
        ...(existing ? { existing } : {}),
      });
      text = (res.text || '').trim();
      if (!text) {
        setMsg(res.note || 'AI 这次没写出来，稍后再试');
        return;
      }
    } catch (e) {
      setMsg(errText(e, 'AI 这次没写出来，稍后再试'));
      return;
    } finally {
      setAssist(null);
    }

    setDraft({ ...draft, [field]: text });
    if (field === 'world') setWorldAuto(true);

    // 查看态：把结果直接写回服务端，刷新页面也还在
    if (editing) return;
    try {
      if (isInvite && inv) {
        const patch: TicketInvitationInput =
          field === 'world'
            ? { world: text, worldAuto: true, worldview: nextWorldview(text, draft.category) }
            : { recap: text };
        const res = await patchInvitation(inv.id, patch);
        setInv(res.invitation);
        setDraft(draftFromInvitation(res.invitation));
        setWorldAuto(!!res.invitation.worldAuto);
      } else if (ticket) {
        if (field === 'world') {
          const worldview = nextWorldview(text, draft.category);
          await patchTicket(ticket.id, { world: text, worldAuto: true, worldview });
          setTicket((prev) => (prev ? { ...prev, world: text, worldAuto: true, worldview } : prev));
        } else {
          await patchTicket(ticket.id, { recap: text });
          setTicket((prev) => (prev ? { ...prev, recap: text } : prev));
        }
      }
    } catch {
      setMsg('AI 写好了，但没存上；稍后再试一次');
    }
  };

  /* ---------------- 渲染：状态行 ---------------- */

  const charName = draft.charName.trim() || 'TA';
  let statusText = '';
  if (editing) {
    statusText = '正在编辑 · 保存后票面实时更新';
  } else if (isInvite && inv) {
    const isPending = inv.status === 'pending';
    const tail = isPending
      ? '待开船'
      : inv.status === 'accepted'
        ? '已开船'
        : inv.status === 'declined'
          ? '已退回'
          : '已换过';
    statusText = `${charName} 递来的${isSide ? '小剧场' : '船票'} · ${tail}`;
  } else if (ticket) {
    if (isSide) {
      const tail = !ticket.openedAt ? '待开船' : ticket.story.trim() ? formatChars(countChars(ticket.story), true) : '已开船';
      // 票内页是「我自己的小剧场」，不写「递来的」；只有邀请页（AI 递来的票）才用「递来的」
      statusText = `${charName} 的小剧场 · ${tail}`;
    } else {
      statusText = `和 ${charName} 的对戏 · ${ticket.openedAt ? '已开船' : '待开船'}`;
    }
  }

  // P2-9：「待开船 / 已开船」不再埋在灰色状态文字里——拆成可辨识的小徽标（textContent 不变，便于 QA 沿用）
  const statusTail = statusText.endsWith('待开船') ? '待开船' : statusText.endsWith('已开船') ? '已开船' : '';
  const statusPrefix = statusTail ? statusText.slice(0, -statusTail.length) : statusText;

  /* ---------------- 渲染：底栏 ---------------- */

  let footer: ReactNode = null;
  if (isInvite && inv) {
    if (editing || inv.status === 'pending') {
      footer = (
        <>
          <button
            type="button"
            data-testid="ticket-decline"
            className={TICKET_BTN_GHOST_CLS}
            disabled={busy !== null}
            onClick={() => {
              if (busy !== null) return;
              setMsg('');
              setDeclineErr('');
              setDeclineOpen(true);
            }}
          >
            {busy === 'decline' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            不开
          </button>
          <button
            type="button"
            data-testid="ticket-open"
            className={TICKET_BTN_PRIMARY_CLS}
            disabled={busy !== null}
            onClick={() => void onOpenInvite()}
          >
            {busy === 'open' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            开船
            {busy === 'open' ? null : <ArrowRight className="h-4 w-4" aria-hidden />}
          </button>
        </>
      );
    } else if (inv.status === 'accepted' && inv.ticketId) {
      footer = (
        <>
          <button
            type="button"
            data-testid="invitation-back-tickets"
            className={TICKET_BTN_GHOST_CLS}
            onClick={() => navigate('/tickets')}
          >
            回夜航船
          </button>
          <button
            type="button"
            data-testid="invitation-enter-ticket"
            className={TICKET_BTN_PRIMARY_CLS}
            onClick={() => navigate(`/tickets/${inv.ticketId}`)}
          >
            进船票
            <ArrowRight className="h-4 w-4" aria-hidden />
          </button>
        </>
      );
    } else {
      footer = (
        <button
          type="button"
          data-testid="invitation-back-tickets"
          className={TICKET_BTN_PRIMARY_CLS}
          onClick={() => navigate('/tickets')}
        >
          回夜航船
        </button>
      );
    }
  } else if (ticket) {
    if (editing) {
      if (ticket.mode === 'side') {
        footer = (
          <button
            type="button"
            data-testid="ticket-save-regen"
            className={TICKET_BTN_PRIMARY_CLS}
            disabled={busy !== null}
            onClick={() => void onSaveAndRegen()}
          >
            {busy === 'regen' ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <RefreshCw className="h-4 w-4" aria-hidden />
            )}
            {busy === 'regen' ? '正在再生成…' : '保存并再生成'}
          </button>
        );
      }
    } else {
      const side = ticket.mode === 'side';
      const hasStory = side && !!ticket.story.trim();
      const label = side ? (hasStory ? '点开看' : '开船') : ticket.openedAt ? '进聊天' : '开船';
      footer = (
        <button
          type="button"
          data-testid="ticket-open"
          className={TICKET_BTN_PRIMARY_CLS}
          disabled={busy !== null}
          onClick={() => void onOpenTicket()}
        >
          {busy === 'open' ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : side && hasStory ? (
            <BookOpen className="h-4 w-4" aria-hidden />
          ) : (
            <Play className="h-4 w-4" aria-hidden />
          )}
          {label}
          {side && hasStory ? null : <ArrowRight className="h-4 w-4" aria-hidden />}
        </button>
      );
    }
  }

  /* ---------------- 渲染：页头 ---------------- */

  const headerRight = editing ? (
    <>
      <button
        type="button"
        data-testid="ticket-cancel-edit"
        className="inline-flex h-10 items-center gap-1 rounded-full border border-border bg-surface px-3.5 text-[12px] text-foreground transition active:scale-[0.97] disabled:opacity-50"
        disabled={busy !== null}
        onClick={cancelEdit}
      >
        取消
      </button>
      <button
        type="button"
        data-testid="ticket-save"
        className="inline-flex h-10 items-center gap-1 rounded-full bg-foreground px-4 text-[12px] font-medium text-background transition active:scale-[0.97] disabled:opacity-50"
        disabled={busy !== null}
        onClick={() => void onSave()}
      >
        {busy === 'save' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        ) : (
          <Check className="h-3.5 w-3.5" aria-hidden />
        )}
        保存
      </button>
    </>
  ) : canEdit ? (
    <button
      type="button"
      data-testid="ticket-edit"
      className="inline-flex h-10 items-center gap-1 rounded-full border border-border bg-surface px-3.5 text-[12px] text-foreground transition active:scale-[0.97]"
      onClick={startEdit}
    >
      <Pencil className="h-3.5 w-3.5" aria-hidden />
      编辑
    </button>
  ) : null;

  const shellProps = {
    eyebrow: 'NIGHT FERRY · 船票',
    backTo: '/tickets',
    className: 'tickets-page',
    testId: isInvite ? 'invitation-page' : 'ticket-inner-page',
    bodyClassName: 'ticket-body-fill flex flex-col pb-0',
  } as const;

  /* ---------------- 渲染：加载 / 404 ---------------- */

  if (loading) {
    return (
      <PageShell {...shellProps} title={draft.title.trim() || '船票'}>
        <div className="flex items-center justify-center gap-2 py-24 text-[12px] text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          正在读票…
        </div>
      </PageShell>
    );
  }

  if (!inv && !ticket) {
    return (
      <PageShell {...shellProps} title={isInvite ? '没找到邀请' : '没找到船票'}>
        <div
          data-testid={isInvite ? 'invitation-missing' : 'ticket-missing'}
          className="mt-6 rounded-[20px] border border-border bg-card px-6 py-10 text-center"
        >
          <p className="text-[15px] font-semibold text-foreground">
            {isInvite ? '没找到这张邀请' : '这张船票不见了'}
          </p>
          <p className="mt-2 text-[12.5px] leading-relaxed text-muted-foreground">
            {isInvite
              ? '它可能已经被处理（开了/不开）、被收回，或者这个链接不是邀请编号。回夜航船看看有没有新的。'
              : loadErr || '可能已经被收回去了。'}
          </p>
          <button
            type="button"
            data-testid={isInvite ? 'invitation-missing-back' : 'ticket-missing-back'}
            className="mt-5 inline-flex h-10 items-center rounded-full bg-foreground px-5 text-[12.5px] text-background transition active:scale-[0.98]"
            onClick={() => navigate('/tickets')}
          >
            回夜航船
          </button>
        </div>
      </PageShell>
    );
  }

  /* ---------------- 渲染：小剧场已生成 → 阅读页 ---------------- */

  if (!isInvite && ticket && ticket.mode === 'side' && ticket.story.trim() && !editing) {
    return <Navigate to={`/tickets/${ticket.id}/read`} replace />;
  }

  /* ---------------- 渲染：正文 ---------------- */

  const talkHref = isInvite
    ? inv && (inv.source === 'ai' || inv.sourceTicketId) && (inv.status === 'pending' || inv.status === 'accepted')
      ? inv.sourceTicketId
        ? `/tickets/chat/${inv.sourceTicketId}`
        : '/chat'
      : ''
    : ticket && ticket.openedAt
      ? `/tickets/chat/${ticket.id}`
      : '';

  const assistBusy = assist !== null || busy !== null;
  const { dollar, rest } = splitDollarCommand(draft.content);
  const actualWorldAuto = editing ? worldAuto : savedWorldAuto;

  return (
    <PageShell {...shellProps} title={draft.title.trim() || '船票'} right={headerRight}>
      <div data-testid="ticket-inner" className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 pb-4">
          {/* 票面：恒黑白；草稿实时喂 */}
          <div className="relative mt-0.5">
            <TicketArt
              ticket={face}
              seed={inv?.id || ticket?.id || id}
              className="h-auto w-full drop-shadow-[0_10px_18px_rgba(25,20,14,0.20)]"
            />
          </div>

          {/* 状态行 */}
          <div className="mt-3.5 flex items-center justify-between gap-2">
            <p data-testid="ticket-status" className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <span aria-hidden className="h-[6px] w-[6px] shrink-0 rounded-full bg-gold" />
              <span className="truncate">{statusPrefix}</span>
              {statusTail ? (
                <span
                  data-testid="ticket-status-tail"
                  className={cn(
                    'shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none',
                    statusTail === '待开船'
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
                  )}
                >
                  {statusTail}
                </span>
              ) : null}
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-testid="ticket-memory-entry"
                onClick={() => setMemoryOpen(true)}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-border bg-card px-3 text-[11px] leading-none text-foreground transition active:scale-[0.97]"
              >
                <BookOpen className="h-3 w-3 text-muted-foreground" aria-hidden />
                记忆 · 前情
              </button>
              <span
                data-testid="ticket-mode-tag"
                title={isSide ? '小剧场：一次成篇的短剧，看完可以收藏' : '对戏：你一句我一句的互动剧'}
                className="shrink-0 rounded-full border border-gold/40 bg-gold/10 px-2.5 py-1 text-[11px] leading-none text-foreground/80"
              >
                {isSide ? '小剧场' : '对戏'}
              </span>
            </div>
          </div>

          {msg ? (
            <p
              role="alert"
              data-testid="ticket-error"
              className="mt-3 rounded-[12px] bg-[hsl(var(--destructive)/0.1)] px-3 py-2 text-[11.5px] leading-relaxed text-destructive"
            >
              {msg}
            </p>
          ) : null}

          {/* P1-1：恢复了上次没保存的编辑草稿 */}
          {editing && draftRestored ? (
            <p
              data-testid="ticket-edit-draft-restored"
              role="status"
              className="mt-3 rounded-[12px] border border-[hsl(var(--gold)/0.35)] bg-[hsl(var(--gold)/0.1)] px-3 py-2 text-[11.5px] leading-relaxed text-foreground"
            >
              已恢复上次没保存的草稿，保存后生效；点右上角「取消」可放弃。
            </p>
          ) : null}

          {/* M7：开船 / 再生成写回记忆后的回执（跳转后由票聊 / 阅读页继续显示） */}
          {openMemoryId && (
            <div className="mt-3">
              <MemoryReceipt scope="open" ids={[openMemoryId]} />
            </div>
          )}
          {generateMemoryId && (
            <div className="mt-3">
              <MemoryReceipt scope="theater" ids={[generateMemoryId]} />
            </div>
          )}

          {/* ───── 查看态 ───── */}
          {!editing ? (
            <section className="mt-3 rounded-[20px] border border-border bg-card p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="display text-[15px] font-semibold text-foreground">船票内容</h2>
                <span className="shrink-0 text-[10.5px] text-muted-foreground">点右上角「编辑」可改</span>
              </div>

              {isSide ? (
                <div className="space-y-3.5">
                  <div data-testid="ticket-row-content">
                    <FieldLabel>指令</FieldLabel>
                    {draft.content.trim() ? (
                      <div className="rounded-[14px] bg-surface-2 px-3 py-2.5 text-[12.5px] leading-[1.78] text-foreground">
                        <p className="whitespace-pre-wrap break-words">
                          {dollar ? <span className="text-gold">{dollar}</span> : null}
                          {rest}
                        </p>
                      </div>
                    ) : (
                      <p className="text-[12px] leading-relaxed text-muted-foreground">还没写指令</p>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <span className={cn(TICKET_GOLD_CHIP_CLS, 'pointer-events-none')}>
                        识别到：{formatChars(estimateTheaterChars(draft.content))}
                      </span>
                      <span className={TICKET_CHIP_CLS}>一次生成</span>
                      <span className={TICKET_CHIP_CLS}>记入记忆 · 标【小剧场】</span>
                    </div>
                    <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                      开船后按这段话一次生成整篇，你不用回复；读完记进记忆并标【小剧场】。
                    </p>
                  </div>
                  <hr className="border-[hsl(var(--border)/0.7)]" />
                  <div data-testid="ticket-row-cast">
                    <FieldLabel>人物</FieldLabel>
                    <p className="text-[13px] leading-relaxed text-foreground">
                      {draft.charName.trim() || '—'} / {draft.userName.trim() || '—'}
                    </p>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">（从聊天里带过来，可改，也可清空）</p>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div data-testid="ticket-row-hook">
                    <FieldLabel>一句话</FieldLabel>
                    {draft.hook.trim() ? (
                      <p className="font-serif text-[14.5px] leading-relaxed text-foreground">“{draft.hook.trim()}”</p>
                    ) : (
                      <p className="text-[12px] leading-relaxed text-muted-foreground">还没写一句话</p>
                    )}
                  </div>

                  <div data-testid="ticket-row-cast">
                    <FieldLabel>参演人</FieldLabel>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                      <div className="min-w-0">
                        <p className="text-[9.5px] font-medium tracking-[0.08em] text-muted-foreground">PARTY A · AI</p>
                        <p className="mt-0.5 break-words text-[13.5px] font-semibold leading-snug text-foreground">
                          {draft.charName.trim() || '—'}
                        </p>
                        {charIdentity ? (
                          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{charIdentity}</p>
                        ) : null}
                      </div>
                      <div className="min-w-0">
                        <p className="text-[9.5px] font-medium tracking-[0.08em] text-muted-foreground">PARTY B · 我</p>
                        <p className="mt-0.5 break-words text-[13.5px] font-semibold leading-snug text-foreground">
                          {draft.userName.trim() || '—'}
                        </p>
                        {userIdentity ? (
                          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{userIdentity}</p>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div data-testid="ticket-row-world">
                    <FieldLabel
                      right={
                        actualWorldAuto ? (
                          <span data-testid="ticket-row-world-auto" className={cn(TICKET_GOLD_CHIP_CLS, 'pointer-events-none')}>
                            <Sparkles className="h-3 w-3" aria-hidden />
                            AI 补全
                          </span>
                        ) : undefined
                      }
                    >
                      世界观 / 背景
                    </FieldLabel>
                    {draft.world.trim() ? (
                      <p className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.72] text-foreground">
                        {draft.world.trim()}
                      </p>
                    ) : (
                      <p className="text-[12px] leading-relaxed text-muted-foreground">还没填 · 开船时按上下文自动补</p>
                    )}
                  </div>

                  <div data-testid="ticket-row-recap">
                    <FieldLabel
                      right={
                        canEdit ? (
                          <button
                            type="button"
                            data-testid="ticket-assist-recap"
                            className={TICKET_GOLD_BTN_CLS}
                            disabled={assistBusy}
                            onClick={() => void onAssist('recap')}
                          >
                            {assist === 'recap' ? (
                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                            ) : (
                              <RefreshCw className="h-3 w-3" aria-hidden />
                            )}
                            {assist === 'recap' ? '在总结…' : '按剧情总结'}
                          </button>
                        ) : undefined
                      }
                    >
                      前情提要
                    </FieldLabel>
                    {draft.recap.trim() ? (
                      <p className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.72] text-foreground">
                        {draft.recap.trim()}
                      </p>
                    ) : (
                      <p className="text-[12px] leading-relaxed text-muted-foreground">还没填 · 开船后可按剧情总结</p>
                    )}
                  </div>

                  <div data-testid="ticket-row-category">
                    <FieldLabel>世界观 / 分类</FieldLabel>
                    <p className="break-words text-[13px] leading-relaxed text-foreground">
                      {[savedWorldview, draft.category].filter(Boolean).join(' · ') || '还没归类'}
                    </p>
                  </div>
                </div>
              )}
            </section>
          ) : isSide ? (
            /* ───── 编辑态：小剧场（照草图 f05） ───── */
            <div className="mt-3 space-y-3">
              <section className="rounded-[20px] border border-border bg-card p-4">
                <div>
                  <label htmlFor="ticket-title-input" className={TICKET_LABEL_CLS}>
                    票面标题
                  </label>
                  <input
                    id="ticket-title-input"
                    ref={titleRef}
                    data-testid="ticket-title-input"
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    maxLength={40}
                    placeholder="给这张票起个名字"
                    autoComplete="off"
                    className={cn(TICKET_INPUT_CLS, 'mt-1.5 text-[14px]')}
                  />
                </div>
                <div className="mt-3.5">
                  <label htmlFor="ticket-content-input" className={TICKET_LABEL_CLS}>
                    小剧场指令（开船后按这段生成）
                  </label>
                  <textarea
                    id="ticket-content-input"
                    data-testid="ticket-content-input"
                    value={draft.content}
                    onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                    rows={8}
                    maxLength={8000}
                    placeholder="$暂停当前剧情，写一篇番外小剧场：…"
                    className={cn(TICKET_INPUT_CLS, 'mt-1.5 min-h-[168px] resize-y leading-[1.8]')}
                  />
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <span className={cn(TICKET_GOLD_CHIP_CLS, 'pointer-events-none')}>
                      识别到：{formatChars(estimateTheaterChars(draft.content))}
                    </span>
                    <span className={TICKET_CHIP_CLS}>一次生成</span>
                    <span className={TICKET_CHIP_CLS}>记入记忆 · 标【小剧场】</span>
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                    字数、视角、记不记进记忆，都认这段字；改完按新的来。
                  </p>
                </div>
              </section>

              <section className="rounded-[20px] border border-border bg-card p-4">
                <p className="text-[10.5px] font-medium text-muted-foreground">人物信息（选填，清空也能开船）</p>
                <div className="mt-2 grid grid-cols-2 gap-2.5">
                  <div className="min-w-0">
                    <label htmlFor="ticket-charName-input" className="text-[9.5px] font-medium tracking-[0.08em] text-muted-foreground">
                      PARTY A · AI
                    </label>
                    <input
                      id="ticket-charName-input"
                      data-testid="ticket-charName-input"
                      value={draft.charName}
                      onChange={(e) => setDraft({ ...draft, charName: e.target.value })}
                      maxLength={24}
                      placeholder="白起"
                      autoComplete="off"
                      className={cn(TICKET_INPUT_CLS, 'mt-1')}
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="ticket-userName-input" className="text-[9.5px] font-medium tracking-[0.08em] text-muted-foreground">
                      PARTY B · 我
                    </label>
                    <input
                      id="ticket-userName-input"
                      data-testid="ticket-userName-input"
                      value={draft.userName}
                      onChange={(e) => setDraft({ ...draft, userName: e.target.value })}
                      maxLength={24}
                      placeholder="我"
                      autoComplete="off"
                      className={cn(TICKET_INPUT_CLS, 'mt-1')}
                    />
                  </div>
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                  不填人物也行：小剧场按指令里的称呼写，票面参演人留空显示「—」。
                </p>
              </section>

              <CategorySelect
                id="ticket-category-input"
                testId="ticket-category-input"
                label="世界观 · 分类（选填）"
                value={draft.category}
                onChange={(v) => setDraft({ ...draft, category: v })}
              />
            </div>
          ) : (
            /* ───── 编辑态：对戏 ───── */
            <section className="mt-3 rounded-[20px] border border-border bg-card p-4">
              <div className="space-y-4">
                <div>
                  <label htmlFor="ticket-title-input" className={TICKET_LABEL_CLS}>
                    票面标题
                  </label>
                  <input
                    id="ticket-title-input"
                    ref={titleRef}
                    data-testid="ticket-title-input"
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    maxLength={40}
                    placeholder="给这张票起个名字"
                    autoComplete="off"
                    className={cn(TICKET_INPUT_CLS, 'mt-1.5 text-[14px]')}
                  />
                </div>

                <div>
                  <p className={TICKET_LABEL_CLS}>参演人 · 两个人物对戏</p>
                  <div className="mt-1.5 grid grid-cols-2 gap-2.5">
                    <div className="min-w-0">
                      <label
                        htmlFor="ticket-charName-input"
                        className="text-[9.5px] font-medium tracking-[0.08em] text-muted-foreground"
                      >
                        PARTY A · AI
                      </label>
                      <input
                        id="ticket-charName-input"
                        data-testid="ticket-charName-input"
                        value={draft.charName}
                        onChange={(e) => setDraft({ ...draft, charName: e.target.value })}
                        maxLength={24}
                        placeholder="白起"
                        autoComplete="off"
                        className={cn(TICKET_INPUT_CLS, 'mt-1')}
                      />
                    </div>
                    <div className="min-w-0">
                      <label
                        htmlFor="ticket-userName-input"
                        className="text-[9.5px] font-medium tracking-[0.08em] text-muted-foreground"
                      >
                        PARTY B · 我
                      </label>
                      <input
                        id="ticket-userName-input"
                        data-testid="ticket-userName-input"
                        value={draft.userName}
                        onChange={(e) => setDraft({ ...draft, userName: e.target.value })}
                        maxLength={24}
                        placeholder="我"
                        autoComplete="off"
                        className={cn(TICKET_INPUT_CLS, 'mt-1')}
                      />
                    </div>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    AI 演 PARTY A，你演 PARTY B；票面就印这两个名字。
                  </p>
                </div>

                <div>
                  <label htmlFor="ticket-hook-input" className={TICKET_LABEL_CLS}>
                    一句话（印在票上）
                  </label>
                  <input
                    id="ticket-hook-input"
                    data-testid="ticket-hook-input"
                    value={draft.hook}
                    onChange={(e) => setDraft({ ...draft, hook: e.target.value })}
                    maxLength={80}
                    placeholder="雨好像没有要停的意思。"
                    autoComplete="off"
                    className={cn(TICKET_INPUT_CLS, 'mt-1.5')}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="ticket-world-input" className={TICKET_LABEL_CLS}>
                      世界观 / 背景
                    </label>
                    <button
                      type="button"
                      data-testid="ticket-world-assist"
                      className={TICKET_GOLD_BTN_CLS}
                      disabled={assistBusy}
                      onClick={() => void onAssist('world')}
                    >
                      {assist === 'world' ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                      ) : (
                        <Sparkles className="h-3 w-3" aria-hidden />
                      )}
                      {assist === 'world' ? 'AI 在写…' : 'AI 代填'}
                    </button>
                  </div>
                  <textarea
                    id="ticket-world-input"
                    data-testid="ticket-world-input"
                    value={draft.world}
                    onChange={(e) => {
                      setDraft({ ...draft, world: e.target.value });
                      if (worldAuto) setWorldAuto(false);
                    }}
                    rows={4}
                    maxLength={4000}
                    placeholder="例如：现代都市，雨夜旧书店。白起守着一间快打烊的旧书店……"
                    className={cn(TICKET_INPUT_CLS, 'mt-1.5 min-h-[96px] resize-y')}
                  />
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    不填也行：开船时按人物和聊天上下文自动补。
                    {worldAuto ? '（现在是 AI 补全，改了按你写的算）' : ''}
                  </p>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="ticket-recap-input" className={TICKET_LABEL_CLS}>
                      前情提要
                    </label>
                    <button
                      type="button"
                      data-testid="ticket-assist-recap"
                      className={TICKET_GOLD_BTN_CLS}
                      disabled={assistBusy}
                      onClick={() => void onAssist('recap')}
                    >
                      {assist === 'recap' ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                      ) : (
                        <RefreshCw className="h-3 w-3" aria-hidden />
                      )}
                      {assist === 'recap' ? '在总结…' : '按剧情总结'}
                    </button>
                  </div>
                  <textarea
                    id="ticket-recap-input"
                    data-testid="ticket-recap-input"
                    value={draft.recap}
                    onChange={(e) => setDraft({ ...draft, recap: e.target.value })}
                    rows={3}
                    maxLength={2000}
                    placeholder="例如：上周你在这里躲雨，白起借了你一把伞……"
                    className={cn(TICKET_INPUT_CLS, 'mt-1.5 min-h-[84px] resize-y')}
                  />
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    故事往下走之后，随时能按最近剧情重新总结；不填也行。
                  </p>
                </div>

                <CategorySelect
                  id="ticket-category-input"
                  testId="ticket-category-input"
                  label="世界观 · 分类（选填）"
                  value={draft.category}
                  onChange={(v) => setDraft({ ...draft, category: v })}
                />
              </div>
            </section>
          )}

          {/* 「哪里不对？回去跟 TA 说」 */}
          {!editing && talkHref ? (
            <button
              type="button"
              data-testid="ticket-talk"
              onClick={() => navigate(talkHref)}
              className="mt-3 flex w-full items-center justify-between gap-2 rounded-[14px] border border-border bg-card px-3 py-3 text-left transition active:scale-[0.99]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <MessageCircle className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate text-[12.5px] text-foreground">哪里不对？回去跟 TA 说</span>
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">返回聊天 ›</span>
            </button>
          ) : null}
        </div>

        {/* 底部操作栏：sticky 贴在底部导航上方，纯色盖住滚动内容 */}
        {footer ? (
          <div
            data-testid="ticket-action-bar"
            className="sticky bottom-0 z-20 -mx-4 mt-auto border-t border-[hsl(var(--border)/0.7)] bg-page-bg px-4 pb-3 pt-3"
          >
            <div className="flex items-center gap-2.5">{footer}</div>
          </div>
        ) : null}
      </div>

      {/* M8：邀请「不开」选项面板（选择后按静音选项婉拒；成功回列表，失败留在面板显示错误） */}
      {isInvite && inv && declineOpen ? (
        <DeclineSheet
          busy={declineBusy}
          error={declineErr}
          onChoice={(choice) => void onDecline(choice)}
          onCancel={() => {
            setDeclineOpen(false);
            setDeclineErr('');
          }}
        />
      ) : null}

      {/* M9：记忆 · 前情抽屉（前情提要 + 写回的记忆 / 空态 + 去记忆中心） */}
      {memoryOpen ? (
        <MemorySheet
          recap={ticket?.recap || draft.recap || ''}
          memoryId={ticket?.memoryId ?? null}
          onClose={() => setMemoryOpen(false)}
          onGoto={() => {
            setMemoryOpen(false);
            navigate('/workbench?tab=memory&sub=canon');
          }}
        />
      ) : null}
    </PageShell>
  );
}

export default TicketInner;
