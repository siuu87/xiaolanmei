import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AppWindow, ArrowLeft, ChevronLeft, ChevronRight, FileUp, Loader2, Pause, Plus, Send, Sparkles, X } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { newId } from '@/lib/id';
import {
  createTavernWorldbook,
  listTavernCharacters,
  listTavernWorldbook,
  streamTavernChat,
  type TavernCharacter,
  type TavernWorldbookEntry,
} from '@/lib/api/tavern';
import { streamChat } from '@/lib/api/chatStream';
import { parseWorldbookDocument } from '@/lib/api/styleRules';
import { useImmersiveStore } from '@/stores/immersiveStore';
import { useProfileStore } from '@/stores/profileStore';
import './kaipai.css';

/**
 * 票夹 · 本子与小剧场
 *
 * 每个分类是一只票夹，票根叠在夹子里；点开可以翻页挑本子。
 * 聊天页像酒馆/EVE 线下：只有说出口的话是正常字，动作、旁白、场景都是浅色斜体。
 * 小剧场：暂停当前对话，指定字数和剧情，生成一段可回看的剧情。
 * 数据只落在本机 localStorage。
 */

type Role = 'me' | 'ta' | 'system';

interface KpMessage {
  id: string;
  role: Role;
  content: string;
  at: number;
  streaming?: boolean;
  error?: boolean;
  theater?: boolean;
}

interface Play {
  id: string;
  title: string;
  category: string;
  world: string;
  you: string;
  relation: string;
  opening: string;
  charRole: string;
  userName: string;
  prompt: string;
  worldbookIds: string[];
  cardId: string;
  cardName: string;
  cardAvatar: string | null;
  cardDesc: string;
  messages: KpMessage[];
  createdAt: number;
  updatedAt: number;
}

interface CharacterLite {
  id: string;
  name: string;
  avatar: string | null;
  desc: string;
  firstMessage: string | null;
}

interface Fields {
  title: string;
  category: string;
  world: string;
  you: string;
  relation: string;
  opening: string;
  charRole: string;
  userName: string;
  prompt: string;
  worldbookIds: string[];
}

const STORE_KEY = 'kaipai.plays.v1';
const CATEGORY_KEY = 'kaipai.holders.v1';
const CATEGORIES = ['都市', '古风', '校园', '奇幻', '悬疑', '其他'] as const;
const LENGTHS = [300, 500, 800, 1200] as const;
const FALLBACK_CARD: CharacterLite = {
  id: '',
  name: '白起',
  avatar: null,
  desc: '旧书店老板 · 克制 · 记得你',
  firstMessage: null,
};

const DEFAULT_FIELDS: Fields = {
  title: '雨停之前',
  category: '都市',
  world: '现代都市 · 雨夜旧书店',
  you: '下班路过的人 · 嘴硬，先动心',
  relation: '初识 · 你迟到了，他早到',
  opening: '他把伞留给你，自己退回雨里',
  charRole: '旧书店老板 · 克制 · 记得你',
  userName: '我',
  prompt: '',
  worldbookIds: [],
};

type Screen = 'holder' | 'stack' | 'detail' | 'window' | 'chat' | 'pause';

function guessCategory(world: string): string {
  if (/古|朝|宫|江湖|仙|侠|王府|长安/.test(world)) return '古风';
  if (/校|教室|学|社团|操场/.test(world)) return '校园';
  if (/魔法|异|妖|龙|星|未来|末日/.test(world)) return '奇幻';
  if (/案|悬|侦探|密室|失踪|真相/.test(world)) return '悬疑';
  if (/都市|城|街|店|雨|地铁|公寓/.test(world)) return '都市';
  return '其他';
}

function normalizePlay(x: unknown): Play | null {
  if (!x || typeof x !== 'object') return null;
  const p = x as Partial<Play>;
  if (typeof p.id !== 'string' || !Array.isArray(p.messages)) return null;
  const messages = p.messages.filter((m): m is KpMessage => !!m && typeof m.content === 'string');
  const world = typeof p.world === 'string' ? p.world : '';
  return {
    id: p.id,
    title: typeof p.title === 'string' ? p.title : '未命名本子',
    category:
      typeof p.category === 'string' && p.category.trim()
        ? p.category.trim().slice(0, 12)
        : guessCategory(world),
    world,
    you: typeof p.you === 'string' ? p.you : '',
    relation: typeof p.relation === 'string' ? p.relation : '',
    opening: typeof p.opening === 'string' ? p.opening : '',
    charRole: typeof p.charRole === 'string' ? p.charRole : FALLBACK_CARD.desc,
    userName: typeof p.userName === 'string' && p.userName.trim() ? p.userName.trim().slice(0, 16) : '我',
    prompt: typeof p.prompt === 'string' ? p.prompt : '',
    worldbookIds: Array.isArray(p.worldbookIds)
      ? p.worldbookIds.filter((x): x is string => typeof x === 'string' && !!x)
      : [],
    cardId: typeof p.cardId === 'string' ? p.cardId : '',
    cardName: typeof p.cardName === 'string' ? p.cardName : FALLBACK_CARD.name,
    cardAvatar: typeof p.cardAvatar === 'string' ? p.cardAvatar : null,
    cardDesc: typeof p.cardDesc === 'string' ? p.cardDesc : FALLBACK_CARD.desc,
    messages,
    createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
    updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : Date.now(),
  };
}

function loadExtraHolders(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CATEGORY_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().slice(0, 12));
  } catch {
    return [];
  }
}

function saveExtraHolders(list: string[]) {
  try {
    localStorage.setItem(CATEGORY_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

function loadPlays(): Play[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizePlay).filter((p): p is Play => !!p);
  } catch {
    return [];
  }
}

function savePlays(plays: Play[]) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(plays));
  } catch {
    /* 配额满时静默 */
  }
}

function charDesc(c: TavernCharacter): string {
  const d = (c.description || c.personality || '').replace(/\s+/g, ' ').trim();
  return d ? d.slice(0, 28) : '角色卡 · 基础设定不变';
}

function fmtDate(ts: number) {
  const d = new Date(ts);
  return `${d.getMonth() + 1}.${String(d.getDate()).padStart(2, '0')}`;
}

function fmtTime(ts: number) {
  try {
    return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts));
  } catch {
    return '';
  }
}

const PROMPT_LABELS = {
  title: ['剧目', '剧名', '标题', '本子名', '剧本名', 'title'],
  charRole: ['char身份', '角色身份', '角色设定', 'char', '角色'],
  userRole: ['user身份', '用户身份', '我的身份', 'user'],
  userName: ['我的名字', '用户名字', 'userName', 'user name', '我'],
  world: ['世界观', '世界背景', '背景设定', '背景', 'world', 'setting'],
  category: ['分类', '类别', '类型', 'category'],
} as const;

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 从一大段提示词里抓「标签: 内容」或「## 标签」下的第一行。 */
function pickPromptLabel(text: string, keys: readonly string[]): string {
  const lines = text.replace(/\r/g, '').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const plain = raw.replace(/^[-*#>\s]+/, '').trim();
    for (const key of keys) {
      const inline = plain.match(new RegExp(`^${escapeRe(key)}\\s*[：:]\\s*(.+)$`, 'i'));
      if (inline && inline[1].trim()) return inline[1].trim().slice(0, 120);
      if (new RegExp(`^${escapeRe(key)}\\s*$`, 'i').test(plain)) {
        for (let j = i + 1; j < lines.length; j += 1) {
          const next = lines[j].trim();
          if (!next) continue;
          if (/^[#>*]/.test(next)) break;
          return next.replace(/^[-*]\s*/, '').trim().slice(0, 160);
        }
      }
    }
  }
  return '';
}

/** 自动填写：优先读标签，没写标签时用分类猜测兜底；命中的世界书一并勾上。 */
function autoFillFields(
  prompt: string,
  base: Fields,
  cardDescText: string,
  categories: string[],
  worldbook: TavernWorldbookEntry[],
) {
  const text = prompt.trim();
  const title = pickPromptLabel(text, PROMPT_LABELS.title);
  const charRole = pickPromptLabel(text, PROMPT_LABELS.charRole);
  const userRole = pickPromptLabel(text, PROMPT_LABELS.userRole);
  const userName = pickPromptLabel(text, PROMPT_LABELS.userName);
  const world = pickPromptLabel(text, PROMPT_LABELS.world);
  const category = pickPromptLabel(text, PROMPT_LABELS.category);
  const low = text.toLowerCase();
  const matched = worldbook
    .filter((w) => {
      const nameHit = w.name && low.includes(w.name.toLowerCase());
      const keyHit = (w.keywords || []).some((k) => k && low.includes(k.toLowerCase()));
      return nameHit || keyHit;
    })
    .map((w) => w.id);
  const pickedCategory = category
    ? categories.includes(category)
      ? category
      : guessCategory(`${category}\n${world}\n${text}`)
    : guessCategory(`${world}\n${text}`) || base.category;
  const next: Fields = {
    ...base,
    title: title || base.title,
    category: pickedCategory || base.category,
    world: world || base.world,
    you: userRole || base.you,
    charRole: charRole || cardDescText || base.charRole,
    userName: userName || base.userName,
    worldbookIds: Array.from(new Set([...base.worldbookIds, ...matched])),
  };
  const filled: string[] = [];
  if (title) filled.push('剧目');
  if (charRole) filled.push('char身份');
  if (userRole) filled.push('user身份');
  if (userName) filled.push('名字');
  if (world) filled.push('世界观');
  if (category) filled.push('分类');
  return { fields: next, filled, matched };
}

type RichPart = { kind: 'speech' | 'action' | 'narration'; text: string };

/**
 * 只有引号里、或整句没有动作标记的话，算“说出来的话”；
 * 括号动作、星号动作、引号外的旁白都变浅色斜体。
 */
function renderRich(content: string, role: Role = 'ta'): RichPart[] {
  const source = content.replace(/\r\n/g, '\n');
  const re = /（[^）]*）|\([^)]*\)|【[^】]*】|\*[^*]+\*|“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/g;
  const tokens: { kind: 'quote' | 'action' | 'speech'; text: string }[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source))) {
    if (match.index > cursor) tokens.push({ kind: 'speech', text: source.slice(cursor, match.index) });
    const raw = match[0];
    const quote = /^[“「『"]/.test(raw);
    tokens.push({
      kind: quote ? 'quote' : 'action',
      text: quote ? raw : raw.replace(/^（|^\(|^【|^\*/, '').replace(/）$|\)$|】$|\*$/, ''),
    });
    cursor = match.index + raw.length;
  }
  if (cursor < source.length) tokens.push({ kind: 'speech', text: source.slice(cursor) });

  const hasQuote = tokens.some((t) => t.kind === 'quote');
  const out: RichPart[] = [];

  for (const token of tokens) {
    if (!token.text) continue;
    if (token.kind === 'action') {
      out.push({ kind: 'action', text: token.text });
      continue;
    }
    if (token.kind === 'quote') {
      out.push({ kind: 'speech', text: token.text });
      continue;
    }
    // 有引号台词时，引号外是旁白；没有引号时，整句默认为台词。
    out.push({ kind: hasQuote || role === 'system' ? 'narration' : 'speech', text: token.text });
  }

  if (!out.length) return [{ kind: role === 'system' ? 'narration' : 'speech', text: source }];
  return out;
}

function RichText({ content, role = 'ta' }: { content: string; role?: Role }) {
  return (
    <div className="kt-rich">
      {renderRich(content, role).map((part, i) => (
        <span key={i} className={`kt-rich-${part.kind}`}>{part.text}</span>
      ))}
    </div>
  );
}

function Avatar({ card, size = 32 }: { card: CharacterLite; size?: number }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="kt-avatar" style={{ width: size, height: size }}>
      {card.avatar && !broken ? <img src={card.avatar} alt="" onError={() => setBroken(true)} /> : (card.name || 'TA').slice(0, 1)}
    </span>
  );
}

type TicketState = 'prev' | 'current' | 'next';

interface TicketLike {
  title: string;
  world: string;
  category: string;
  cardName: string;
  userName: string;
  updatedAt: number;
}

/** 黑金机票式票根：左边黑票身，右边白色副券（世界观 / 票夹 / 分类）。 */
function FlightTicket({
  ticket,
  index,
  total,
  state,
  flipping,
  onActivate,
  testId,
  static: isStatic = false,
}: {
  ticket: TicketLike;
  index: number;
  total: number;
  state?: TicketState;
  flipping?: 'next' | 'prev' | null;
  onActivate?: () => void;
  testId?: string;
  static?: boolean;
}) {
  const stateCls = state ? `kt-flight-ticket--${state}` : '';
  const cls = `kt-flight-ticket ${stateCls} ${state === 'current' ? `is-current ${flipping ? `is-flipping-${flipping}` : ''}` : ''} ${state === 'prev' || state === 'next' ? 'is-side' : ''} ${isStatic ? 'is-static' : ''}`;
  const content = (
    <>
      <span className="kt-flight-main">
        <span className="kt-flight-top">
          <small>FLIGHT TICKET · ADMIT ONE</small>
          <b>
            NO. {String(index + 1).padStart(2, '0')}
            {total > 1 ? ` / ${String(total).padStart(2, '0')}` : ''}
          </b>
        </span>
        <span className="kt-flight-route" aria-hidden>
          <svg viewBox="0 0 300 46" fill="none" preserveAspectRatio="none">
            <path d="M2 34C64 4 228 4 298 34" stroke="currentColor" strokeWidth="1" strokeDasharray="1 5" opacity=".42" />
            <path d="M242 14l17-5-7 14-6-5-7 2 3-6Z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" opacity=".7" />
            <path d="M254 23c8-2 15-1 21 3" stroke="currentColor" strokeWidth=".9" opacity=".3" />
          </svg>
        </span>
        <span className="kt-flight-title">{ticket.title || '未命名本子'}</span>
        <span className="kt-flight-parties">
          <span>
            <small>PARTY A · 参演人</small>
            <b>{ticket.cardName || 'AI'}</b>
          </span>
          <span>
            <small>PARTY B · 参演人</small>
            <b>{ticket.userName || '我'}</b>
          </span>
        </span>
        <span className="kt-flight-foot">
          <small>WORLDVIEW · {fmtDate(ticket.updatedAt)}</small>
          <b>{ticket.world || '未命名世界'}</b>
        </span>
      </span>
      <span className="kt-flight-stub">
        <span className="kt-flight-stub-block">
          <small>世界观 / WORLDVIEW</small>
          <b>{ticket.world || '未命名世界'}</b>
        </span>
        <span className="kt-flight-stub-block">
          <small>票夹 / COLLECTION</small>
          <b>{ticket.category || '其他'}</b>
        </span>
        <span className="kt-flight-bars" aria-hidden />
        <span className="kt-flight-stub-admit">
          <small>ADMIT ONE</small>
          <span className="kt-flight-stamp" aria-hidden>
            {ticket.cardName?.slice(0, 1) || '票'}
          </span>
        </span>
      </span>
    </>
  );
  const label =
    state === 'current' ? `打开票根：${ticket.title}` : `翻到票根：${ticket.title}`;
  if (isStatic || !onActivate) {
    return (
      <div className={cls} data-testid={testId ?? 'kt-flight-ticket'}>
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      className={cls}
      data-testid={testId ?? (state === 'current' ? 'kt-ticket' : 'kt-ticket-side')}
      aria-label={label}
      onClick={onActivate}
    >
      {content}
    </button>
  );
}

export function KaipaiPage() {
  const goBack = useBack();
  const setImmersive = useImmersiveStore((s) => s.setImmersive);
  const profileName = useProfileStore((s) => s.name);
  const myDefaultName = profileName.trim().slice(0, 12) || '我';

  const [screen, setScreen] = useState<Screen>('holder');
  const [plays, setPlays] = useState<Play[]>(loadPlays);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [extraHolders, setExtraHolders] = useState<string[]>(loadExtraHolders);
  const [windowCategory, setWindowCategory] = useState<string>('全部');
  const [windowFrom, setWindowFrom] = useState<'holder' | 'stack' | 'detail'>('holder');
  const [chatFrom, setChatFrom] = useState<'stack' | 'window' | 'detail'>('stack');
  const [detailFrom, setDetailFrom] = useState<'holder' | 'stack' | 'window' | 'chat'>('stack');
  const [stackCategory, setStackCategory] = useState<string>('都市');
  const [stackIndex, setStackIndex] = useState(0);
  const [flipDir, setFlipDir] = useState<'next' | 'prev' | null>(null);
  const [dragX, setDragX] = useState(0);
  const [newHolderOpen, setNewHolderOpen] = useState(false);
  const [newHolderName, setNewHolderName] = useState('');
  const [cards, setCards] = useState<CharacterLite[]>([]);
  const [cardsLoading, setCardsLoading] = useState(true);
  const [worldbook, setWorldbook] = useState<TavernWorldbookEntry[]>([]);
  const [wbLoading, setWbLoading] = useState(true);
  const [wbImportOpen, setWbImportOpen] = useState(false);
  const [wbName, setWbName] = useState('');
  const [wbText, setWbText] = useState('');
  const [wbBusy, setWbBusy] = useState(false);
  const [wbError, setWbError] = useState('');
  const [autoHint, setAutoHint] = useState('');
  const [promptBusy, setPromptBusy] = useState(false);
  const [promptError, setPromptError] = useState('');
  const [editing, setEditing] = useState(false);
  const [fields, setFields] = useState<Fields>(DEFAULT_FIELDS);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [theaterOpen, setTheaterOpen] = useState(false);
  const [theaterPrompt, setTheaterPrompt] = useState('');
  const [theaterLength, setTheaterLength] = useState<number>(500);
  const [theaterBusy, setTheaterBusy] = useState(false);
  const [theaterError, setTheaterError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const flipTimerRef = useRef<number | null>(null);
  const dragRef = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const swipeGuardRef = useRef(false);
  const promptFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setImmersive(true);
    return () => setImmersive(false);
  }, [setImmersive]);

  useEffect(() => {
    void (async () => {
      try {
        const list = await listTavernCharacters();
        const lite = list.map((c) => ({ id: c.id, name: c.name, avatar: c.avatar, desc: charDesc(c), firstMessage: c.firstMessage }));
        setCards(lite.length ? lite : [FALLBACK_CARD]);
      } catch {
        setCards([FALLBACK_CARD]);
      } finally {
        setCardsLoading(false);
      }
    })();
  }, []);

  const loadWorldbook = useCallback(async () => {
    setWbLoading(true);
    try {
      const list = await listTavernWorldbook();
      setWorldbook(list);
      return list;
    } catch {
      setWorldbook([]);
      return [] as TavernWorldbookEntry[];
    } finally {
      setWbLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorldbook();
  }, [loadWorldbook]);

  useEffect(() => savePlays(plays), [plays]);
  useEffect(() => saveExtraHolders(extraHolders), [extraHolders]);

  const active = useMemo(() => plays.find((p) => p.id === activeId) ?? null, [plays, activeId]);

  const allCategories = useMemo(() => {
    const set = new Set<string>([...CATEGORIES, ...extraHolders, ...plays.map((p) => p.category)]);
    return Array.from(set).filter(Boolean);
  }, [extraHolders, plays]);

  const activeCard = useMemo<CharacterLite>(() => {
    if (active?.cardId) {
      const hit = cards.find((c) => c.id === active.cardId);
      if (hit) return hit;
    }
    if (active?.cardName) {
      const hit = cards.find((c) => c.name === active.cardName);
      if (hit) return hit;
    }
    return active
      ? { id: active.cardId, name: active.cardName, avatar: active.cardAvatar, desc: active.cardDesc, firstMessage: null }
      : FALLBACK_CARD;
  }, [active, cards]);

  const draftCard = useMemo(
    () => cards.find((c) => c.name.includes('白起')) ?? cards[0] ?? FALLBACK_CARD,
    [cards],
  );

  const grouped = useMemo(() => {
    const map = new Map<string, Play[]>();
    for (const cat of allCategories) map.set(cat, []);
    for (const p of plays) {
      const cat = p.category || '其他';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(p);
    }
    for (const list of map.values()) list.sort((a, b) => b.updatedAt - a.updatedAt);
    return map;
  }, [allCategories, plays]);

  const stackList = grouped.get(stackCategory) ?? [];
  const currentTicket = stackList[stackIndex] ?? null;
  const carousel = useMemo(() => {
    const total = stackList.length;
    if (!total) return [] as { ticket: Play; index: number; state: TicketState }[];
    if (total === 1) return [{ ticket: stackList[0], index: 0, state: 'current' as TicketState }];
    return [
      { ticket: stackList[(stackIndex - 1 + total) % total], index: (stackIndex - 1 + total) % total, state: 'prev' as TicketState },
      { ticket: stackList[stackIndex], index: stackIndex, state: 'current' as TicketState },
      { ticket: stackList[(stackIndex + 1) % total], index: (stackIndex + 1) % total, state: 'next' as TicketState },
    ];
  }, [stackIndex, stackList]);

  const windowCats = useMemo(
    () => [
      { name: '全部', count: plays.length },
      ...allCategories.map((name) => ({ name, count: grouped.get(name)?.length ?? 0 })),
    ],
    [allCategories, grouped, plays.length],
  );

  const windowList = useMemo(() => {
    const list = windowCategory === '全部' ? Array.from(grouped.values()).flat() : (grouped.get(windowCategory) ?? []);
    return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [grouped, windowCategory]);

  useEffect(() => {
    if (screen !== 'chat' || !active) return;
    const t = window.setTimeout(() => bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), 40);
    return () => window.clearTimeout(t);
  }, [screen, active?.messages.length, active]);

  const patchPlay = useCallback((id: string, fn: (p: Play) => Play) => {
    setPlays((prev) => prev.map((p) => (p.id === id ? fn(p) : p)));
  }, []);

  useEffect(() => {
    setStackIndex((i) => Math.max(0, Math.min(i, Math.max(0, stackList.length - 1))));
  }, [stackList.length]);

  useEffect(() => () => {
    if (flipTimerRef.current) window.clearTimeout(flipTimerRef.current);
  }, []);

  const openPlay = useCallback((id: string, from: 'stack' | 'window' | 'detail' = 'stack') => {
    setChatFrom(from);
    setActiveId(id);
    setInput('');
    setSendError(null);
    setScreen('chat');
  }, []);

  const openStack = useCallback((category: string) => {
    setStackCategory(category);
    setStackIndex(0);
    setFlipDir(null);
    setDragX(0);
    setScreen('stack');
  }, []);

  const openWindow = useCallback((from: 'holder' | 'stack' | 'detail') => {
    setWindowFrom(from);
    setWindowCategory('全部');
    setScreen('window');
  }, []);

  const turnPage = useCallback((dir: 'next' | 'prev') => {
    const total = stackList.length;
    if (!total || flipDir) return;
    setFlipDir(dir);
    setStackIndex((i) => (dir === 'next' ? (i + 1) % total : (i - 1 + total) % total));
    if (flipTimerRef.current) window.clearTimeout(flipTimerRef.current);
    flipTimerRef.current = window.setTimeout(() => setFlipDir(null), 500);
  }, [flipDir, stackList.length]);

  const jumpToPage = useCallback((index: number) => {
    if (index === stackIndex || flipDir) return;
    setFlipDir(index > stackIndex ? 'next' : 'prev');
    setStackIndex(index);
    if (flipTimerRef.current) window.clearTimeout(flipTimerRef.current);
    flipTimerRef.current = window.setTimeout(() => setFlipDir(null), 500);
  }, [flipDir, stackIndex]);

  const openDetail = useCallback(
    (id: string, from: 'holder' | 'stack' | 'window' | 'chat' = 'stack') => {
      const p = plays.find((x) => x.id === id);
      if (!p) return;
      setDetailFrom(from);
      setActiveId(p.id);
      setEditing(true);
      setAutoHint('');
      setPromptError('');
      setFields({
        title: p.title,
        category: p.category,
        world: p.world,
        you: p.you,
        relation: p.relation,
        opening: p.opening,
        charRole: p.charRole || p.cardDesc || FALLBACK_CARD.desc,
        userName: p.userName || myDefaultName,
        prompt: p.prompt,
        worldbookIds: p.worldbookIds || [],
      });
      setScreen('detail');
    },
    [myDefaultName, plays],
  );

  const openNew = useCallback(
    (category?: string, from: 'stack' | 'window' = 'stack') => {
      setDetailFrom(from);
      setActiveId(null);
      setEditing(false);
      setAutoHint('');
      setPromptError('');
      setFields({
        ...DEFAULT_FIELDS,
        category: category || stackCategory || '其他',
        userName: myDefaultName,
        charRole: draftCard.desc || DEFAULT_FIELDS.charRole,
        worldbookIds: [],
      });
      setScreen('detail');
    },
    [draftCard.desc, myDefaultName, stackCategory],
  );

  const createHolder = useCallback(() => {
    const name = newHolderName.trim().slice(0, 12);
    if (!name) return;
    setExtraHolders((prev) => (prev.includes(name) || (CATEGORIES as readonly string[]).includes(name) ? prev : [...prev, name]));
    setNewHolderName('');
    setNewHolderOpen(false);
    openStack(name);
  }, [newHolderName, openStack]);

  const saveDetail = useCallback((goChat = false) => {
    const title = fields.title.trim() || '未命名本子';
    const category = fields.category || '其他';
    const now = Date.now();
    const cleanFields = {
      ...fields,
      title,
      category,
      charRole: fields.charRole.trim() || draftCard.desc || FALLBACK_CARD.desc,
      userName: fields.userName.trim().slice(0, 16) || myDefaultName,
      worldbookIds: fields.worldbookIds,
    };
    if (active) {
      patchPlay(active.id, (p) => ({ ...p, ...cleanFields, updatedAt: now }));
      setStackCategory(category);
      setEditing(true);
      if (goChat) {
        setChatFrom('detail');
        setInput('');
        setSendError(null);
        setScreen('chat');
      } else {
        setAutoHint('已保存这张票根');
      }
      return;
    }
    const opening = fields.opening.trim() || '他站在门口，等你先开口。';
    const play: Play = {
      id: newId(),
      ...cleanFields,
      opening,
      cardId: draftCard.id,
      cardName: draftCard.name,
      cardAvatar: draftCard.avatar,
      cardDesc: draftCard.desc,
      messages: [{ id: newId(), role: 'ta', content: draftCard.firstMessage?.trim() || `（${opening}）`, at: now }],
      createdAt: now,
      updatedAt: now,
    };
    setPlays((prev) => [play, ...prev]);
    setActiveId(play.id);
    setEditing(true);
    setStackCategory(category);
    if (goChat) {
      setChatFrom('detail');
      setInput('');
      setSendError(null);
      setScreen('chat');
    } else {
      setAutoHint('已收进票夹，可以继续补充资料');
    }
  }, [active, draftCard, fields, myDefaultName, patchPlay]);

  const buildSetupNote = useCallback(
    (play: Play) => {
      const parts = [
        `（这是一条单独的本子，不是主聊天。剧目：${play.title}。` +
          `AI 参演人：${play.cardName}。我：${play.userName}。` +
          `角色身份：${play.charRole || '沿用角色卡'}。我的身份：${play.you}。` +
          `世界观：${play.world}。我们的关系：${play.relation}。` +
          `开场：${play.opening || '从这一刻开始'}。请沿用角色卡的基础设定，不要预设结局。` +
          `动作写在括号里，台词直接写。）`,
      ];
      if (play.prompt.trim()) {
        parts.push(`【本子设定 / 提示词】\n${play.prompt.trim().slice(0, 12000)}`);
      }
      const selected = worldbook.filter((w) => (play.worldbookIds || []).includes(w.id));
      if (selected.length) {
        parts.push(
          `【本子世界书】\n${selected
            .map((w) => `〔${w.name}〕\n${w.content}`)
            .join('\n\n')
            .slice(0, 9000)}`,
        );
      }
      return parts.join('\n\n');
    },
    [worldbook],
  );

  const applyAutoFill = useCallback(() => {
    const prompt = fields.prompt.trim();
    if (!prompt) {
      setAutoHint('先把提示词贴进上面的框里，再点自动填写。');
      return;
    }
    const cardDescText = active?.cardDesc || activeCard.desc || draftCard.desc;
    const result = autoFillFields(prompt, fields, cardDescText, allCategories, worldbook);
    setFields(result.fields);
    const filledText = result.filled.length ? `已填写：${result.filled.join('、')}` : '没识别到标签，已按内容猜了分类';
    setAutoHint(
      `${filledText}${result.matched.length ? `；世界书命中 ${result.matched.length} 条` : ''}。没认出来的字段保留原值，可以继续手改。`,
    );
  }, [active?.cardDesc, activeCard.desc, allCategories, draftCard.desc, fields, worldbook]);

  const onPromptFile = useCallback(async (file: File | null) => {
    if (!file) return;
    setPromptBusy(true);
    setPromptError('');
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取文件失败'));
        reader.readAsDataURL(file);
      });
      let text = '';
      try {
        const r = await parseWorldbookDocument({ name: file.name, data });
        text = r.text;
      } catch {
        if (/\.(txt|md|markdown|json)$/i.test(file.name)) text = await file.text();
        else throw new Error('文档解析失败，试试粘贴文本');
      }
      if (!text.trim()) throw new Error('文档里没有读到文字');
      setFields((f) => ({ ...f, prompt: text }));
      setAutoHint(`已导入 ${file.name}，${text.length.toLocaleString()} 字；点自动填写试试。`);
    } catch (e) {
      setPromptError((e as Error).message || '导入失败');
    } finally {
      setPromptBusy(false);
      if (promptFileRef.current) promptFileRef.current.value = '';
    }
  }, []);

  const toggleWorldbook = useCallback((id: string) => {
    setFields((f) => ({
      ...f,
      worldbookIds: f.worldbookIds.includes(id) ? f.worldbookIds.filter((x) => x !== id) : [...f.worldbookIds, id],
    }));
  }, []);

  const importWorldbook = useCallback(async () => {
    const name = (wbName.trim() || `开拍世界书 · ${fields.title.trim() || '未命名'}`).slice(0, 32);
    const content = wbText.trim();
    if (!content) {
      setWbError('先把世界书内容贴进来');
      return;
    }
    setWbBusy(true);
    setWbError('');
    try {
      const r = await createTavernWorldbook({
        name,
        content: content.slice(0, 20000),
        keywords: [],
        enabled: true,
        position: 'after',
        priority: 10,
      });
      const list = await loadWorldbook();
      const hit = list.find((w) => w.id === r.id) ?? list.find((w) => w.name === name);
      const id = hit?.id ?? r.id;
      setFields((f) => ({ ...f, worldbookIds: Array.from(new Set([...f.worldbookIds, id])) }));
      setWbName('');
      setWbText('');
      setWbImportOpen(false);
      setAutoHint(`已导入世界书「${name}」并勾选`);
    } catch (e) {
      setWbError((e as Error).message || '导入世界书失败');
    } finally {
      setWbBusy(false);
    }
  }, [fields.title, loadWorldbook, wbName, wbText]);

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || !active || sending || theaterBusy) return;
    const play = active;
    const me: KpMessage = { id: newId(), role: 'me', content: text, at: Date.now() };
    const aiId = newId();
    const placeholder: KpMessage = { id: aiId, role: 'ta', content: '', at: Date.now(), streaming: true };
    patchPlay(play.id, (p) => ({ ...p, messages: [...p.messages, me, placeholder], updatedAt: Date.now() }));
    setInput('');
    setSendError(null);
    setSending(true);

    const setupNote = buildSetupNote(play);
    const history = play.messages
      .filter((m) => !m.streaming && m.content.trim() && !m.theater)
      .slice(-24)
      .map((m) => ({ role: m.role === 'me' ? ('user' as const) : ('assistant' as const), content: m.content }));
    history.unshift({ role: 'user' as const, content: setupNote });

    let acc = '';
    let eventError = '';
    const onDelta = (chunk: string) => {
      acc += chunk;
      patchPlay(play.id, (p) => ({
        ...p,
        messages: p.messages.map((m) => (m.id === aiId ? { ...m, content: acc } : m)),
      }));
    };
    try {
      if (activeCard.id) {
        await streamTavernChat({ characterId: activeCard.id, messages: history }, (ev) => {
          if (ev.type === 'delta') onDelta(ev.content);
          else if (ev.type === 'error') eventError = ev.message;
        });
      } else {
        await streamChat(history, {
          chatStyle: 'immersive',
          longChat: true,
          onDelta,
          onError: (message) => {
            eventError = message;
          },
        });
      }
      if (eventError) {
        patchPlay(play.id, (p) => ({
          ...p,
          messages: p.messages.map((m) =>
            m.id === aiId ? { ...m, content: `（出错了）${eventError}`, streaming: false, error: true } : m,
          ),
        }));
      } else {
        patchPlay(play.id, (p) => ({
          ...p,
          messages: p.messages.map((m) =>
            m.id === aiId ? { ...m, content: acc || '（他没有回应。）', streaming: false } : m,
          ),
          updatedAt: Date.now(),
        }));
      }
    } catch (e) {
      const msg = (e as Error).message || '连接不上';
      setSendError(msg);
      patchPlay(play.id, (p) => ({
        ...p,
        messages: p.messages.map((m) =>
          m.id === aiId ? { ...m, content: `（出错了）${msg}`, streaming: false, error: true } : m,
        ),
      }));
    } finally {
      setSending(false);
    }
  }, [active, activeCard, buildSetupNote, input, patchPlay, sending, theaterBusy]);

  const runTheater = useCallback(async () => {
    if (!active || theaterBusy || sending) return;
    const play = active;
    const target = theaterLength;
    const idea = theaterPrompt.trim();
    const instruction =
      `（小剧场模式：先暂停当前对话。请只写一段约 ${target} 字的剧情，作为这一段的小剧场。` +
      `可以写动作、对白和氛围，但不要解释、不要问问题、不要继续原来的聊天。` +
      `动作写在括号里。${idea ? `这一段想发生的事：${idea}` : '让这一段自然发生。'}）`;
    const history = play.messages
      .filter((m) => !m.streaming && m.content.trim() && !m.theater)
      .slice(-16)
      .map((m) => ({ role: m.role === 'me' ? ('user' as const) : ('assistant' as const), content: m.content }));
    history.unshift({ role: 'user' as const, content: buildSetupNote(play) });
    history.push({ role: 'user' as const, content: instruction });

    const theaterId = newId();
    const placeholder: KpMessage = {
      id: theaterId,
      role: 'system',
      theater: true,
      content: '',
      at: Date.now(),
      streaming: true,
    };
    patchPlay(play.id, (p) => ({ ...p, messages: [...p.messages, placeholder], updatedAt: Date.now() }));
    setTheaterOpen(false);
    setTheaterPrompt('');
    setTheaterError(null);
    setTheaterBusy(true);

    let acc = '';
    let eventError = '';
    const onDelta = (chunk: string) => {
      acc += chunk;
      patchPlay(play.id, (p) => ({
        ...p,
        messages: p.messages.map((m) => (m.id === theaterId ? { ...m, content: acc } : m)),
      }));
    };
    try {
      if (activeCard.id) {
        await streamTavernChat({ characterId: activeCard.id, messages: history }, (ev) => {
          if (ev.type === 'delta') onDelta(ev.content);
          else if (ev.type === 'error') eventError = ev.message;
        });
      } else {
        await streamChat(history, {
          chatStyle: 'immersive',
          longChat: true,
          onDelta,
          onError: (message) => {
            eventError = message;
          },
        });
      }
      if (eventError) throw new Error(eventError);
      patchPlay(play.id, (p) => ({
        ...p,
        messages: p.messages.map((m) =>
          m.id === theaterId ? { ...m, content: acc || '（小剧场没有写出内容。）', streaming: false } : m,
        ),
        updatedAt: Date.now(),
      }));
    } catch (e) {
      const msg = (e as Error).message || '生成失败';
      setTheaterError(msg);
      patchPlay(play.id, (p) => ({
        ...p,
        messages: p.messages.map((m) =>
          m.id === theaterId ? { ...m, content: `（小剧场出错了）${msg}`, streaming: false, error: true } : m,
        ),
      }));
    } finally {
      setTheaterBusy(false);
    }
  }, [active, activeCard, buildSetupNote, patchPlay, sending, theaterBusy, theaterLength, theaterPrompt]);

  const onBack = () => {
    if (screen === 'detail') {
      setScreen(detailFrom);
      return;
    }
    if (screen === 'window') {
      setScreen(windowFrom);
      return;
    }
    if (screen === 'chat') {
      setScreen(chatFrom);
      return;
    }
    if (screen === 'stack') {
      setScreen('holder');
      return;
    }
    if (screen === 'pause') {
      setScreen('chat');
      return;
    }
    goBack();
  };

  const myName = fields.userName.trim() || myDefaultName;
  const detailCardName = active?.cardName || draftCard.name;
  const previewTicket: TicketLike = {
    title: fields.title.trim() || '未命名本子',
    world: fields.world.trim() || '还没写世界观',
    category: fields.category || '其他',
    cardName: detailCardName,
    userName: myName,
    updatedAt: active?.updatedAt || Date.now(),
  };
  const selectedWbCount = fields.worldbookIds.length;

  return (
    <div className="kp-root kt-root" data-testid="kaipai-page">
      {screen === 'holder' && (
        <main className="kt-holder-page">
          <header className="kt-top">
            <button type="button" className="kt-icon" aria-label="返回" onClick={goBack}>
              <ArrowLeft size={16} />
            </button>
            <span className="kt-top-title">票夹</span>
            <button
              type="button"
              className="kt-window-btn"
              aria-label="打开窗口"
              data-testid="kt-window-btn"
              onClick={() => openWindow('holder')}
            >
              <AppWindow size={13} />
              <span>窗口</span>
            </button>
          </header>

          <div className="kt-holder-head">
            <p className="kt-eyebrow">SCRIPTS, KEPT TOGETHER</p>
            <h1>票夹</h1>
            <p className="kt-sub">一只长钱包夹着一摞票根。点开抽出来。</p>
          </div>

          <section className="kt-wallets" aria-label="票夹">
            {allCategories.map((cat) => {
              const list = grouped.get(cat) ?? [];
              const top = list[0];
              return (
                <button
                  type="button"
                  key={cat}
                  className={`kt-wallet ${list.length ? 'has-tickets' : 'is-empty'}`}
                  onClick={() => openStack(cat)}
                  data-testid={`kt-wallet-${cat}`}
                >
                  <span className="kt-wallet-spine" aria-hidden />
                  <span className="kt-wallet-body">
                    <span className="kt-wallet-kicker">TRAVEL TICKET HOLDER</span>
                    <span className="kt-wallet-name">{cat}</span>
                    <span className="kt-wallet-count">{list.length ? `${list.length} 张票根` : '空夹子'}</span>
                    <span className="kt-wallet-sample">{top ? top.title : '还没有本子'}</span>
                  </span>
                  <span className="kt-wallet-stack" aria-hidden>
                    {[2, 1, 0].map((n) =>
                      list[n] ? (
                        <span key={n} className="kt-wallet-ticket" style={{ '--n': n } as CSSProperties}>
                          <i />
                          <b>WORLDVIEW</b>
                        </span>
                      ) : null,
                    )}
                  </span>
                  <span className="kt-wallet-arrow">↗</span>
                </button>
              );
            })}
            <button type="button" className="kt-wallet kt-wallet--new" onClick={() => setNewHolderOpen((v) => !v)}>
              <span className="kt-wallet-spine" aria-hidden />
              <span className="kt-wallet-body">
                <span className="kt-wallet-kicker">A NEW HOLDER</span>
                <span className="kt-wallet-name">新票夹</span>
                <span className="kt-wallet-count">自己起一个分类</span>
                <span className="kt-wallet-sample">把另一类本子收进来</span>
              </span>
              <span className="kt-wallet-plus"><Plus size={17} /></span>
            </button>
          </section>

          {newHolderOpen && (
            <div className="kt-new-holder">
              <input
                value={newHolderName}
                onChange={(e) => setNewHolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') createHolder();
                }}
                placeholder="比如：民国、海盗、末日…"
                maxLength={12}
                autoFocus
              />
              <button type="button" onClick={createHolder} disabled={!newHolderName.trim()}>
                做一只
              </button>
            </div>
          )}

          <p className="kt-holder-foot">每一类是一只长票夹 · 票根叠着 · 点开抽出来</p>
        </main>
      )}

      {screen === 'stack' && (
        <main className="kt-holder-page kt-stack-page">
          <header className="kt-top">
            <button type="button" className="kt-icon" aria-label="回到票夹" onClick={() => setScreen('holder')}>
              <ArrowLeft size={16} />
            </button>
            <span className="kt-top-title">{stackCategory} · 票夹</span>
            <button
              type="button"
              className="kt-window-btn"
              aria-label="打开窗口"
              onClick={() => openWindow('stack')}
            >
              <AppWindow size={13} />
              <span>窗口</span>
            </button>
          </header>

          <div className="kt-holder-head kt-stack-head">
            <p className="kt-eyebrow">TICKET HOLDER · {String(stackList.length).padStart(2, '0')}</p>
            <h1>{stackCategory}</h1>
            <p className="kt-sub">
              {stackList.length ? '左右滑着挑一张，旁边露出来的就是下一张。点票根直接进本子。' : '这只票夹还是空的。'}
            </p>
          </div>

          {currentTicket ? (
            <>
              <div className={`kt-flight-stage ${stackList.length === 1 ? 'is-single' : ''}`}>
                <div
                  className="kt-flight-rail"
                  data-testid="kt-rail"
                  onPointerDown={(e) => {
                    if (stackList.length < 2) return;
                    dragRef.current = { x: e.clientX, y: e.clientY, dragging: false };
                    swipeGuardRef.current = false;
                  }}
                  onPointerMove={(e) => {
                    const start = dragRef.current;
                    if (!start) return;
                    const dx = e.clientX - start.x;
                    const dy = e.clientY - start.y;
                    if (!start.dragging) {
                      if (Math.abs(dx) < 7) return;
                      if (Math.abs(dy) > Math.abs(dx) * 1.1) {
                        dragRef.current = null;
                        return;
                      }
                      start.dragging = true;
                      swipeGuardRef.current = true;
                      e.currentTarget.setPointerCapture?.(e.pointerId);
                    }
                    setDragX(Math.max(-120, Math.min(120, dx)));
                  }}
                  onPointerUp={(e) => {
                    const start = dragRef.current;
                    dragRef.current = null;
                    if (!start || !start.dragging) return;
                    const dx = e.clientX - start.x;
                    setDragX(0);
                    if (Math.abs(dx) > 36) turnPage(dx < 0 ? 'next' : 'prev');
                  }}
                  onPointerCancel={() => {
                    dragRef.current = null;
                    setDragX(0);
                  }}
                >
                  <div
                    className={`kt-flight-track ${dragX ? 'is-dragging' : ''}`}
                    style={{ '--kt-drag': `${dragX}px`, '--kt-i': stackIndex } as CSSProperties}
                  >
                    {carousel.map(({ ticket, index, state }) => (
                      <FlightTicket
                        key={`${state}-${ticket.id}`}
                        ticket={{
                          title: ticket.title,
                          world: ticket.world,
                          category: ticket.category || stackCategory,
                          cardName: ticket.cardName,
                          userName: ticket.userName || '我',
                          updatedAt: ticket.updatedAt,
                        }}
                        index={index}
                        total={stackList.length}
                        state={state}
                        flipping={state === 'current' ? flipDir : null}
                        testId={`kt-flight-${state}-${index}`}
                        onActivate={() => {
                          if (swipeGuardRef.current) return;
                          if (state === 'current') openDetail(ticket.id, 'stack');
                          else jumpToPage(index);
                        }}
                      />
                    ))}
                  </div>
                </div>
              </div>

              <div className="kt-flight-controls">
                <button
                  type="button"
                  className="kt-stack-arrow"
                  aria-label="上一张"
                  disabled={stackList.length < 2}
                  onClick={() => turnPage('prev')}
                >
                  <ChevronLeft size={17} />
                </button>
                <div className="kt-stack-dots" aria-hidden>
                  {stackList.map((p, i) => (
                    <button
                      type="button"
                      key={p.id}
                      tabIndex={-1}
                      className={`kt-stack-dot ${i === stackIndex ? 'is-on' : ''}`}
                      onClick={() => {
                        setStackIndex(i);
                        setFlipDir(i > stackIndex ? 'next' : 'prev');
                        if (flipTimerRef.current) window.clearTimeout(flipTimerRef.current);
                        flipTimerRef.current = window.setTimeout(() => setFlipDir(null), 500);
                      }}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  className="kt-stack-arrow"
                  aria-label="下一张"
                  disabled={stackList.length < 2}
                  onClick={() => turnPage('next')}
                >
                  <ChevronRight size={17} />
                </button>
              </div>

              <div className="kt-flight-actions">
                <button
                  type="button"
                  className="kt-primary kt-flight-detail-btn"
                  data-testid="kt-stack-detail"
                  onClick={() => openDetail(currentTicket.id, 'stack')}
                >
                  看票根资料 <span>→</span>
                </button>
                <button
                  type="button"
                  className="kt-flight-chat-btn"
                  data-testid="kt-stack-enter"
                  onClick={() => openPlay(currentTicket.id, 'stack')}
                >
                  直接进入聊天 <span>→</span>
                </button>
              </div>
            </>
          ) : (
            <div className="kt-stack-empty">
              <p>夹子里还没有票根。写下第一个本子，它就会叠在这里。</p>
            </div>
          )}

          <button type="button" className="kt-new-script kt-stack-new" onClick={() => openNew(stackCategory, 'stack')}>
            <span className="kt-new-plus"><Plus size={15} /></span>
            <span>
              <b>新票根</b>
              <small>收进「{stackCategory}」这只票夹</small>
            </span>
            <span className="kt-script-arrow">→</span>
          </button>
        </main>
      )}

      {screen === 'window' && (
        <main className="kt-holder-page kt-window-page" data-testid="kaipai-window">
          <header className="kt-top">
            <button type="button" className="kt-icon" aria-label="回到票夹" onClick={() => setScreen(windowFrom)}>
              <ArrowLeft size={16} />
            </button>
            <span className="kt-top-title">窗口</span>
            <span className="kt-icon kt-icon--ghost" />
          </header>

          <div className="kt-holder-head">
            <p className="kt-eyebrow">A SMALL WINDOW</p>
            <h1>窗口</h1>
            <p className="kt-sub">按分类找本子。点名字下面那条长按键，直接进去聊天。</p>
          </div>

          <section className="kt-window" aria-label="本子窗口">
            <div className="kt-window-bar">
              <span className="kt-window-dots" aria-hidden>
                <i />
                <i />
                <i />
              </span>
              <span className="kt-window-bar-title">IF · SCRIPT WINDOW</span>
              <button
                type="button"
                className="kt-window-close"
                aria-label="关闭窗口"
                onClick={() => setScreen(windowFrom)}
              >
                <X size={14} />
              </button>
            </div>
            <div className="kt-window-body">
              <div className="kt-window-tabs" role="group" aria-label="分类">
                {windowCats.map(({ name, count }) => (
                  <button
                    type="button"
                    key={name}
                    className={`kt-window-tab ${windowCategory === name ? 'is-on' : ''}`}
                    aria-pressed={windowCategory === name}
                    onClick={() => setWindowCategory(name)}
                  >
                    {name}
                    <small>{count}</small>
                  </button>
                ))}
              </div>

              {windowList.length ? (
                <div className="kt-window-list">
                  {windowList.map((p) => (
                    <article className="kt-window-item" key={p.id}>
                      <div className="kt-window-item-head">
                        <span className="kt-window-item-name">{p.title}</span>
                        <span className="kt-window-item-meta">
                          {p.category} · {p.cardName}
                        </span>
                      </div>
                      {p.world ? <p className="kt-window-item-world">{p.world}</p> : null}
                      <button
                        type="button"
                        className="kt-window-enter"
                        data-testid="kt-window-enter"
                        onClick={() => openPlay(p.id, 'window')}
                      >
                        <span>进入这个本子</span>
                        <span>→</span>
                      </button>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="kt-window-empty">
                  <p>这个分类还没有本子。</p>
                  <button
                    type="button"
                    className="kt-window-empty-btn"
                    onClick={() => openNew(windowCategory === '全部' ? '其他' : windowCategory, 'window')}
                  >
                    写一个新本子 <span>→</span>
                  </button>
                </div>
              )}
            </div>
          </section>

          {windowList.length ? (
            <button
              type="button"
              className="kt-new-script kt-window-new"
              onClick={() => openNew(windowCategory === '全部' ? '其他' : windowCategory, 'window')}
            >
              <span className="kt-new-plus"><Plus size={15} /></span>
              <span>
                <b>新本子</b>
                <small>写好后会出现在这个窗口里</small>
              </span>
              <span className="kt-script-arrow">→</span>
            </button>
          ) : null}
        </main>
      )}

      {screen === 'detail' && (
        <main className="kt-detail-page" data-testid="kaipai-detail">
          <header className="kt-top">
            <button type="button" className="kt-icon" aria-label="返回" onClick={onBack}>
              <ArrowLeft size={16} />
            </button>
            <span className="kt-top-title">{editing ? '票根资料' : '新票根'}</span>
            <button
              type="button"
              className="kt-window-btn"
              aria-label="打开窗口"
              onClick={() => openWindow('detail')}
            >
              <AppWindow size={13} />
              <span>窗口</span>
            </button>
          </header>

          <div className="kt-detail-head">
            <p className="kt-eyebrow">TICKET DETAIL · {editing ? 'SAVED' : 'DRAFT'}</p>
            <h1>{fields.title.trim() || '未命名本子'}</h1>
            <p className="kt-sub">
              {detailCardName} × {myName} · 参演人
            </p>
          </div>

          <div className="kt-detail-stack" aria-label="票根预览">
            <span className="kt-detail-stack-shadow" aria-hidden />
            <FlightTicket
              ticket={previewTicket}
              index={0}
              total={1}
              state="current"
              testId="kt-detail-ticket"
              static
            />
          </div>

          <div className="kt-detail-sheet">
            <div className="kt-detail-sec">
              <div className="kt-detail-sec-head">
                <span>票面信息</span>
                <small>点开票根看到的就是这些</small>
              </div>
              <div className="kt-field">
                <label>剧目名</label>
                <input
                  data-testid="kt-title-input"
                  value={fields.title}
                  onChange={(e) => setFields((f) => ({ ...f, title: e.target.value }))}
                  placeholder="给这个本子起个名字"
                  maxLength={18}
                />
              </div>
              <div className="kt-field">
                <label>票夹 / 分类</label>
                <div className="kt-chips">
                  {allCategories.map((c) => (
                    <button
                      type="button"
                      key={c}
                      className={`kt-chip ${fields.category === c ? 'is-on' : ''}`}
                      onClick={() => setFields((f) => ({ ...f, category: c }))}
                    >
                      {c}
                    </button>
                  ))}
                </div>
                <input
                  className="kt-cat-input"
                  value={fields.category}
                  onChange={(e) => setFields((f) => ({ ...f, category: e.target.value }))}
                  placeholder="也可以直接写新分类"
                  maxLength={8}
                  aria-label="分类"
                />
              </div>
              <div className="kt-field">
                <label>世界观</label>
                <input
                  value={fields.world}
                  onChange={(e) => setFields((f) => ({ ...f, world: e.target.value }))}
                  placeholder="现代都市 · 雨夜旧书店"
                />
              </div>
              <div className="kt-field">
                <label>你们的关系</label>
                <input
                  value={fields.relation}
                  onChange={(e) => setFields((f) => ({ ...f, relation: e.target.value }))}
                  placeholder="初识 · 你迟到了，他早到"
                />
              </div>
              <div className="kt-field">
                <label>从哪一刻开始</label>
                <textarea
                  rows={2}
                  value={fields.opening}
                  onChange={(e) => setFields((f) => ({ ...f, opening: e.target.value }))}
                  placeholder="他把伞留给你，自己退回雨里"
                />
              </div>
            </div>

            <div className="kt-detail-sec">
              <div className="kt-detail-sec-head">
                <span>参演人</span>
                <small>AI 和我的名字会印在票面上</small>
              </div>
              <div className="kt-cast">
                <div className="kt-cast-ai">
                  <Avatar card={activeCard} size={36} />
                  <div>
                    <b>{detailCardName}</b>
                    <small>{cardsLoading ? '正在读取角色卡…' : '沿用角色卡 · 基础设定不变'}</small>
                  </div>
                </div>
                <div className="kt-cast-fields">
                  <div className="kt-field">
                    <label>char身份 · {detailCardName}</label>
                    <input
                      value={fields.charRole}
                      onChange={(e) => setFields((f) => ({ ...f, charRole: e.target.value }))}
                      placeholder="角色在这个本子里的身份"
                    />
                  </div>
                  <div className="kt-field">
                    <label>user · 我的名字</label>
                    <input
                      value={fields.userName}
                      onChange={(e) => setFields((f) => ({ ...f, userName: e.target.value }))}
                      placeholder={myDefaultName}
                      maxLength={16}
                    />
                  </div>
                  <div className="kt-field">
                    <label>user身份 · 我</label>
                    <input
                      value={fields.you}
                      onChange={(e) => setFields((f) => ({ ...f, you: e.target.value }))}
                      placeholder="下班路过的人 · 嘴硬，先动心"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="kt-detail-sec kt-prompt-sec">
              <div className="kt-detail-sec-head">
                <span>本子资料 · 提示词</span>
                <small>导入或粘贴，点自动填写</small>
              </div>
              <div className="kt-prompt-tools">
                <input
                  ref={promptFileRef}
                  type="file"
                  className="sr-only"
                  accept=".txt,.md,.markdown,.json,.pdf,.docx,.doc,image/*"
                  onChange={(e) => void onPromptFile(e.target.files?.[0] ?? null)}
                />
                <button
                  type="button"
                  className="kt-tool-btn"
                  onClick={() => promptFileRef.current?.click()}
                  disabled={promptBusy}
                >
                  {promptBusy ? <Loader2 size={13} className="animate-spin" /> : <FileUp size={13} />}
                  导入文档
                </button>
                <button
                  type="button"
                  className="kt-tool-btn kt-tool-btn--accent"
                  data-testid="kt-autofill"
                  onClick={applyAutoFill}
                >
                  <Sparkles size={13} /> 自动填写
                </button>
              </div>
              <textarea
                className="kt-prompt-text"
                data-testid="kt-prompt"
                rows={8}
                value={fields.prompt}
                onChange={(e) => {
                  setAutoHint('');
                  setFields((f) => ({ ...f, prompt: e.target.value }));
                }}
                placeholder="把整段设定/提示词贴进来，或点「导入文档」。点「自动填写」会识别 char身份、user身份、世界观、分类、世界书。"
              />
              {promptError && <p className="kt-error-text">{promptError}</p>}
              {autoHint && <p className="kt-auto-hint">{autoHint}</p>}
            </div>

            <div className="kt-detail-sec">
              <div className="kt-detail-sec-head">
                <span>世界书</span>
                <small>{selectedWbCount ? `已选 ${selectedWbCount} 条` : '可启用已有或单独导入'}</small>
              </div>
              {wbLoading ? (
                <p className="kt-wb-empty">正在读取世界书…</p>
              ) : worldbook.length ? (
                <div className="kt-wb-list">
                  {worldbook.map((w) => (
                    <label className={`kt-wb-item ${fields.worldbookIds.includes(w.id) ? 'is-on' : ''}`} key={w.id}>
                      <input
                        type="checkbox"
                        checked={fields.worldbookIds.includes(w.id)}
                        onChange={() => toggleWorldbook(w.id)}
                      />
                      <span className="kt-wb-check" aria-hidden />
                      <span className="kt-wb-copy">
                        <b>{w.name}</b>
                        <small>
                          {w.keywords?.length ? `关键词 ${w.keywords.length}` : '整条注入'} · {w.enabled ? '已启用' : '已停用'}
                        </small>
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="kt-wb-empty">还没有世界书。可以点下面单独导入一条，只给这个本子用。</p>
              )}
              <button
                type="button"
                className="kt-wb-toggle"
                onClick={() => {
                  setWbError('');
                  setWbImportOpen((v) => !v);
                }}
              >
                <Plus size={13} /> {wbImportOpen ? '收起' : '导入新世界书'}
              </button>
              {wbImportOpen && (
                <div className="kt-wb-import">
                  <input
                    value={wbName}
                    onChange={(e) => setWbName(e.target.value)}
                    placeholder="世界书名（比如：雨夜书店）"
                    maxLength={32}
                  />
                  <textarea
                    rows={4}
                    value={wbText}
                    onChange={(e) => setWbText(e.target.value)}
                    placeholder="贴世界书内容，只在这个本子启用。"
                  />
                  {wbError && <p className="kt-error-text">{wbError}</p>}
                  <div className="kt-wb-import-actions">
                    <button type="button" className="kt-detail-save" onClick={() => setWbImportOpen(false)}>
                      取消
                    </button>
                    <button type="button" className="kt-tool-btn kt-tool-btn--accent" onClick={() => void importWorldbook()} disabled={wbBusy}>
                      {wbBusy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
                      保存并勾选
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="kt-detail-actions">
              <button
                type="button"
                className="kt-primary"
                data-testid="kt-detail-chat"
                disabled={cardsLoading || promptBusy || wbBusy}
                onClick={() => saveDetail(true)}
              >
                {editing ? '保存并进入聊天' : '收进票夹并进入聊天'} <span>→</span>
              </button>
              <button
                type="button"
                className="kt-detail-save"
                data-testid="kt-detail-save"
                disabled={cardsLoading || promptBusy || wbBusy}
                onClick={() => saveDetail(false)}
              >
                {editing ? '只保存修改' : '只保存票根'}
              </button>
            </div>
            <p className="kt-foot">退出即保存 · 不预设结局 · 提示词和世界书只用于这个本子</p>
          </div>
        </main>
      )}

      {screen === 'chat' && active && (
        <main className="kt-chat">
          <header className="kt-chat-top">
            <button type="button" className="kt-icon" aria-label="回到票夹" onClick={onBack}>
              <ArrowLeft size={16} />
            </button>
            <div className="kt-chat-title">
              <h1>{active.title}</h1>
              <span>
                {active.userName || myDefaultName} × {active.cardName}
              </span>
            </div>
            <button type="button" className="kt-icon" aria-label="暂停" onClick={() => setScreen('pause')}>
              <Pause size={15} />
            </button>
          </header>

          <div className="kt-chat-list">
            {active.messages.map((m) => {
              if (m.role === 'system' && m.theater) {
                return (
                  <div className="kt-theater-msg" key={m.id}>
                    <div className="kt-theater-head">
                      <span>
                        <Sparkles size={12} /> 小剧场
                      </span>
                      <small>{m.streaming ? '正在写…' : '一段插曲'}</small>
                    </div>
                    {m.streaming && !m.content ? (
                      <div className="kt-typing"><i /><i /><i /></div>
                    ) : m.error ? (
                      <p className="kt-error-text">{m.content.replace(/^（小剧场出错了）/, '')}</p>
                    ) : (
                      <RichText content={m.content} role="system" />
                    )}
                  </div>
                );
              }
              if (m.role === 'system') {
                return (
                  <div className="kt-system" key={m.id}>
                    <RichText content={m.content} role="system" />
                  </div>
                );
              }
              const isMe = m.role === 'me';
              return (
                <div className={`kt-msg ${isMe ? 'is-me' : ''}`} key={m.id}>
                  {!isMe && <Avatar card={activeCard} size={30} />}
                  <div className="kt-msg-main">
                    {!isMe && <div className="kt-msg-name">{active.cardName}</div>}
                    <div className={`kt-bubble ${m.error ? 'is-error' : ''}`}>
                      {m.streaming && !m.content ? (
                        <div className="kt-typing"><i /><i /><i /></div>
                      ) : m.error ? (
                        <p>{m.content.replace(/^（出错了）/, '')}</p>
                      ) : (
                        <RichText content={m.content} role={isMe ? 'me' : 'ta'} />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>

          <div className="kt-composer-wrap">
            <div className="kt-composer">
              <button
                type="button"
                className="kt-composer-tool"
                aria-label="小剧场"
                title="小剧场"
                onClick={() => {
                  setTheaterError(null);
                  setTheaterOpen(true);
                }}
              >
                <Sparkles size={16} />
              </button>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder={theaterBusy ? '小剧场正在写…' : '说点什么，或写动作（…）'}
                disabled={sending || theaterBusy}
              />
              <button
                type="button"
                className="kt-send"
                aria-label="发送"
                onClick={() => void send()}
                disabled={sending || theaterBusy || !input.trim()}
              >
                {sending ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
              </button>
            </div>
            <p className="kt-composer-note">
              {sendError ? `连接出错：${sendError}` : theaterBusy ? '小剧场生成中，原对话暂停' : '退出即保存'}
            </p>
          </div>

          {theaterOpen && (
            <div className="kt-sheet-mask" onClick={() => setTheaterOpen(false)}>
              <div className="kt-sheet-modal" onClick={(e) => e.stopPropagation()}>
                <div className="kt-sheet-head">
                  <div>
                    <span className="kt-sheet-kicker">PAUSE & PLAY</span>
                    <h2>小剧场</h2>
                  </div>
                  <button type="button" className="kt-icon" aria-label="关闭" onClick={() => setTheaterOpen(false)}>
                    <X size={15} />
                  </button>
                </div>
                <p className="kt-sheet-desc">当前对话先暂停。写一段插曲，写完再回来。</p>
                <div className="kt-lengths">
                  {LENGTHS.map((n) => (
                    <button
                      type="button"
                      key={n}
                      className={`kt-chip ${theaterLength === n ? 'is-on' : ''}`}
                      onClick={() => setTheaterLength(n)}
                    >
                      {n} 字
                    </button>
                  ))}
                </div>
                <textarea
                  rows={3}
                  value={theaterPrompt}
                  onChange={(e) => setTheaterPrompt(e.target.value)}
                  placeholder="这一段想发生什么？（可以留空，让角色自己走）"
                />
                {theaterError && <p className="kt-error-text">{theaterError}</p>}
                <button type="button" className="kt-primary" onClick={() => void runTheater()}>
                  暂停并生成 <span>→</span>
                </button>
              </div>
            </div>
          )}
        </main>
      )}

      {screen === 'chat' && !active && (
        <main className="kt-chat">
          <header className="kt-chat-top">
            <button type="button" className="kt-icon" aria-label="回到票夹" onClick={onBack}>
              <ArrowLeft size={16} />
            </button>
            <h1>还没有本子</h1>
            <span className="kt-icon kt-icon--ghost" />
          </header>
          <div className="kt-chat-empty">
            <button type="button" className="kt-primary" onClick={() => openNew()}>新本子 <span>→</span></button>
          </div>
        </main>
      )}

      {screen === 'pause' && (
        <div className="kt-pause-wrap">
          <div className="kt-pause-card">
            <span className="kt-eyebrow">PAUSED · {fmtTime(active?.updatedAt ?? Date.now())}</span>
            <h2>先停在这里</h2>
            <p>本子会留在票夹里，下次从这一句接着走。</p>
            <div className="kt-pause-meta">{active?.title ?? '未命名本子'} · {active?.category ?? '未分类'}</div>
            <button type="button" className="kt-primary" onClick={() => setScreen('chat')}>继续 <span>→</span></button>
            <div className="kt-pause-links">
              <button type="button" onClick={() => active && openDetail(active.id, 'chat')}>改本子设定</button>
              <button type="button" onClick={() => setScreen('holder')}>回到票夹</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
