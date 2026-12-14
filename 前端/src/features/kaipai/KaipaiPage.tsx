import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AppWindow, ArrowLeft, ChevronLeft, ChevronRight, Loader2, Pause, Plus, Send, Sparkles, X } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { newId } from '@/lib/id';
import { listTavernCharacters, streamTavernChat, type TavernCharacter } from '@/lib/api/tavern';
import { streamChat } from '@/lib/api/chatStream';
import { useImmersiveStore } from '@/stores/immersiveStore';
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
};

type Screen = 'holder' | 'stack' | 'window' | 'setup' | 'chat' | 'pause';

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

function TicketCard({
  ticket,
  index,
  total,
  category,
  state,
  flipping,
  onActivate,
}: {
  ticket: Play;
  index: number;
  total: number;
  category: string;
  state: TicketState;
  flipping: 'next' | 'prev' | null;
  onActivate: () => void;
}) {
  return (
    <button
      type="button"
      className={`kt-ticket kt-ticket--${state} ${state === 'current' ? `is-current ${flipping ? `is-flipping-${flipping}` : ''}` : 'is-side'}`}
      data-testid={state === 'current' ? 'kt-ticket' : 'kt-ticket-side'}
      aria-label={state === 'current' ? `打开本子：${ticket.title}` : `翻到本子：${ticket.title}`}
      onClick={onActivate}
    >
      <span className="kt-ticket-top">
        <small>IF · PICTURES · ADMIT ONE</small>
        <b>
          NO. {String(index + 1).padStart(2, '0')} / {String(total).padStart(2, '0')}
        </b>
      </span>
      <span className="kt-ticket-illustration">
        <svg viewBox="0 0 320 150" fill="none" aria-hidden="true">
          <g stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round">
            <path d="M11 142V31Q11 12 30 12H290Q309 12 309 31V142" opacity=".58" />
            <path d="M22 142V40Q22 24 38 24H282Q298 24 298 40V142" opacity=".22" strokeDasharray="2 5" />
            <path d="M31 39c11 0 18 7 20 19M289 39c-11 0-18 7-20 19M31 115c11 0 18-7 20-19M289 115c-11 0-18-7-20-19" opacity=".55" />
            <g opacity=".32">
              <path d="M48 63l-8 17M71 50l-10 21M94 57l-8 17M118 47l-7 15M196 50l-8 17M221 59l-9 19M246 49l-7 15M272 62l-8 18M292 52l-6 13" />
            </g>
            <circle cx="236" cy="55" r="12" opacity=".7" />
            <path d="M228 48a12 12 0 0016 16" opacity=".4" />
            <path d="M88 105c10-29 36-47 66-47s56 18 66 47" />
            <path d="M88 105c11-7 22-9 32-5M120 96c9-6 19-8 28-5M196 96c9-3 19-1 28 5M210 101c10-4 21-2 32 5" opacity=".45" />
            <path d="M154 105v30c0 8 5 13 13 13s13-5 13-13" />
            <path d="M154 105v30" opacity=".28" />
            <path d="M54 142h70M196 142h70" opacity=".38" />
            <path d="M102 137v-15M111 137v-15M183 137v-15M214 137v-15" opacity=".42" />
            <path d="M48 137h72M180 137h84" opacity=".6" />
            <path d="M64 116c-5-5-12 1 0 10 12-9 5-15 0-10Z" opacity=".5" />
            <path d="M256 112c-4-4-10 1 0 8 10-7 4-12 0-8Z" opacity=".5" />
            <path d="M42 68c2-4 5-4 7 0M270 78c2-4 5-4 7 0M236 92c2-4 5-4 7 0" opacity=".5" />
          </g>
        </svg>
      </span>
      <span className="kt-ticket-title">
        <small>
          {category} · {ticket.cardName}
        </small>
        <b>{ticket.title}</b>
        <span>{ticket.world}</span>
        {ticket.relation ? <em>{ticket.relation}</em> : null}
      </span>
      <span className="kt-ticket-meta">
        <span><small>DATE</small><b>{fmtDate(ticket.updatedAt)}</b></span>
        <span><small>HALL</small><b>{category}</b></span>
        <span><small>SEAT</small><b>{ticket.cardName}</b></span>
        <span><small>ADMIT</small><b>ONE</b></span>
      </span>
      <span className="kt-ticket-tear" aria-hidden />
      <span className="kt-ticket-stub">
        <span><small>ADMIT ONE</small><b>NO. {String(index + 1).padStart(2, '0')}</b></span>
        <span className="kt-ticket-stub-rule" aria-hidden />
        <span><small>DATE</small><b>{fmtDate(ticket.updatedAt)}</b></span>
      </span>
    </button>
  );
}

export function KaipaiPage() {
  const goBack = useBack();
  const setImmersive = useImmersiveStore((s) => s.setImmersive);

  const [screen, setScreen] = useState<Screen>('holder');
  const [plays, setPlays] = useState<Play[]>(loadPlays);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [extraHolders, setExtraHolders] = useState<string[]>(loadExtraHolders);
  const [windowCategory, setWindowCategory] = useState<string>('全部');
  const [windowFrom, setWindowFrom] = useState<'holder' | 'stack'>('holder');
  const [chatFrom, setChatFrom] = useState<'stack' | 'window'>('stack');
  const [stackCategory, setStackCategory] = useState<string>('都市');
  const [stackIndex, setStackIndex] = useState(0);
  const [flipDir, setFlipDir] = useState<'next' | 'prev' | null>(null);
  const [dragX, setDragX] = useState(0);
  const [newHolderOpen, setNewHolderOpen] = useState(false);
  const [newHolderName, setNewHolderName] = useState('');
  const [cards, setCards] = useState<CharacterLite[]>([]);
  const [cardsLoading, setCardsLoading] = useState(true);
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

  const openPlay = useCallback((id: string, from: 'stack' | 'window' = 'stack') => {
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

  const openWindow = useCallback((from: 'holder' | 'stack') => {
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

  const openNew = useCallback((category?: string, from: 'stack' | 'window' = 'stack') => {
    setChatFrom(from);
    setEditing(false);
    setFields({ ...DEFAULT_FIELDS, category: category || stackCategory || '其他' });
    setScreen('setup');
  }, [stackCategory]);

  const createHolder = useCallback(() => {
    const name = newHolderName.trim().slice(0, 12);
    if (!name) return;
    setExtraHolders((prev) => (prev.includes(name) || (CATEGORIES as readonly string[]).includes(name) ? prev : [...prev, name]));
    setNewHolderName('');
    setNewHolderOpen(false);
    openStack(name);
  }, [newHolderName, openStack]);

  const openEdit = useCallback(() => {
    if (!active) return;
    setEditing(true);
    setFields({
      title: active.title,
      category: active.category,
      world: active.world,
      you: active.you,
      relation: active.relation,
      opening: active.opening,
    });
    setScreen('setup');
  }, [active]);

  const begin = useCallback(() => {
    const title = fields.title.trim() || '未命名本子';
    const category = fields.category || '其他';
    const now = Date.now();
    if (editing && active) {
      patchPlay(active.id, (p) => ({ ...p, ...fields, title, category, updatedAt: now }));
      setStackCategory(category);
      setScreen('chat');
      return;
    }
    const opening = fields.opening.trim() || '他站在门口，等你先开口。';
    const play: Play = {
      id: newId(),
      ...fields,
      title,
      category,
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
    setStackCategory(category);
    setScreen('chat');
  }, [active, draftCard, editing, fields, patchPlay]);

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

    const setupNote =
      `（这是一条单独的本子，不是主聊天。世界：${play.world}。我是：${play.you}。我们的关系：${play.relation}。` +
      `开场：${play.opening || '从这一刻开始'}。请沿用角色卡的基础设定，不要预设结局。` +
      `动作写在括号里，台词直接写。）`;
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
  }, [active, activeCard, input, patchPlay, sending, theaterBusy]);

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
  }, [active, activeCard, patchPlay, sending, theaterBusy, theaterLength, theaterPrompt]);

  const onBack = () => {
    if (screen === 'setup') {
      setScreen(active ? 'chat' : chatFrom);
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
            <p className="kt-sub">每一只都是长钱包。票根插在夹子里，点开抽出来。</p>
          </div>

          <section className="kt-shelf" aria-label="票夹">
            {allCategories.map((cat) => {
              const list = grouped.get(cat) ?? [];
              const top = list[0];
              return (
                <button
                  type="button"
                  key={cat}
                  className={`kt-folder ${list.length ? 'has-tickets' : 'is-empty'}`}
                  onClick={() => openStack(cat)}
                >
                  <span className="kt-folder-band" aria-hidden />
                  <span className="kt-folder-slips" aria-hidden>
                    {[2, 1, 0].map((n) =>
                      list[n] ? (
                        <span
                          key={n}
                          className="kt-folder-slip"
                          style={{ transform: `translate(${n * 3}px, ${n * 4}px) rotate(${n % 2 ? -1.5 : 1.5}deg)` }}
                        />
                      ) : null,
                    )}
                  </span>
                  <span className="kt-folder-lip" aria-hidden />
                  <span className="kt-folder-top">
                    <span className="kt-folder-kicker">TICKET HOLDER</span>
                    <span className="kt-folder-name">{cat}</span>
                    <span className="kt-folder-count">{list.length ? `${list.length} 张票根` : '空夹子'}</span>
                  </span>
                  <span className="kt-folder-sample">{top ? top.title : '还没有本子'}</span>
                  <span className="kt-folder-arrow">↗</span>
                </button>
              );
            })}
            <button type="button" className="kt-folder kt-folder--new" onClick={() => setNewHolderOpen((v) => !v)}>
              <span className="kt-folder-top">
                <span className="kt-folder-kicker">A NEW HOLDER</span>
                <span className="kt-folder-name">新票夹</span>
                <span className="kt-folder-count">自己起一个分类</span>
              </span>
              <span className="kt-folder-sample">把另一类本子收进来</span>
              <span className="kt-folder-plus"><Plus size={17} /></span>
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

          <p className="kt-holder-foot">每一类是一只长票夹 · 票根插在夹里 · 点开抽出来翻页</p>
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
              <div className="kt-stack-stage">
                <div className="kt-stack-pocket" aria-hidden>
                  <span className="kt-stack-pocket-stitch" />
                </div>
                <div
                  className="kt-rail"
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
                    setDragX(Math.max(-110, Math.min(110, dx)));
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
                    className={`kt-track ${stackList.length === 1 ? 'is-single' : ''} ${dragX ? 'is-dragging' : ''}`}
                    style={{ '--kt-drag': `${dragX}px` } as CSSProperties}
                  >
                    {carousel.map(({ ticket, index, state }) => (
                      <TicketCard
                        key={`${state}-${ticket.id}`}
                        ticket={ticket}
                        index={index}
                        total={stackList.length}
                        category={ticket.category || stackCategory}
                        state={state}
                        flipping={state === 'current' ? flipDir : null}
                        onActivate={() => {
                          if (swipeGuardRef.current) return;
                          if (state === 'current') openPlay(ticket.id, 'stack');
                          else jumpToPage(index);
                        }}
                      />
                    ))}
                  </div>
                </div>
                <div className="kt-wallet-lip" aria-hidden>
                  <span className="kt-wallet-lip-label">IF · TICKET HOLDER</span>
                  <span className="kt-wallet-lip-count">{stackList.length} 张</span>
                </div>
              </div>

              <div className="kt-stack-controls">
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

              <button type="button" className="kt-primary kt-stack-enter" onClick={() => openPlay(currentTicket.id, 'stack')}>
                进入这个本子 <span>→</span>
              </button>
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

      {screen === 'setup' && (
        <main className="kt-setup-page">
          <header className="kt-top">
            <button type="button" className="kt-icon" aria-label="返回" onClick={onBack}>
              <ArrowLeft size={16} />
            </button>
            <span className="kt-top-title">{editing ? '改本子' : '新本子'}</span>
            <span className="kt-icon kt-icon--ghost" />
          </header>

          <div className="kt-setup-head">
            <p className="kt-eyebrow">A NEW SCRIPT</p>
            <h1>{fields.title || '未命名本子'}</h1>
            <p className="kt-sub">{draftCard.name} · {draftCard.desc} · 基础设定不变</p>
          </div>

          <div className="kt-sheet">
            <div className="kt-card-line">
              <Avatar card={draftCard} size={38} />
              <div className="kt-card-copy">
                <b>角色卡 · {draftCard.name}</b>
                <small>{cardsLoading ? '正在读取角色卡…' : '性格、说话方式、底线自动带入'}</small>
              </div>
              <span className="kt-use">沿用</span>
            </div>

            <div className="kt-field">
              <label>分类</label>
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
            </div>

            <div className="kt-field">
              <label>本子名</label>
              <input
                value={fields.title}
                onChange={(e) => setFields((f) => ({ ...f, title: e.target.value }))}
                placeholder="给这个本子起个名字"
              />
            </div>
            <div className="kt-field">
              <label>这次的世界</label>
              <input
                value={fields.world}
                onChange={(e) => setFields((f) => ({ ...f, world: e.target.value }))}
                placeholder="现代都市 · 雨夜旧书店"
              />
            </div>
            <div className="kt-field">
              <label>你是谁</label>
              <input
                value={fields.you}
                onChange={(e) => setFields((f) => ({ ...f, you: e.target.value }))}
                placeholder="下班路过的人 · 嘴硬，先动心"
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

            <button type="button" className="kt-primary" disabled={cardsLoading} onClick={begin}>
              {editing ? '保存，回到本子' : '翻开第一页'} <span>→</span>
            </button>
            <p className="kt-foot">退出即保存 · 不预设结局</p>
          </div>
        </main>
      )}

      {screen === 'chat' && active && (
        <main className="kt-chat">
          <header className="kt-chat-top">
            <button type="button" className="kt-icon" aria-label="回到票夹" onClick={onBack}>
              <ArrowLeft size={16} />
            </button>
            <h1>{active.title}</h1>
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
              <button type="button" onClick={openEdit}>改本子设定</button>
              <button type="button" onClick={() => setScreen('holder')}>回到票夹</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
