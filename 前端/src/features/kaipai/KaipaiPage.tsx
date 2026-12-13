import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, Loader2, Pause, Plus, Send, Sparkles, X } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { newId } from '@/lib/id';
import { listTavernCharacters, streamTavernChat, type TavernCharacter } from '@/lib/api/tavern';
import { streamChat } from '@/lib/api/chatStream';
import { useImmersiveStore } from '@/stores/immersiveStore';
import './kaipai.css';

/**
 * 票夹 · 本子与小剧场
 *
 * 一个票夹，按分类收本子；点开分类，选一个本子直接进聊天。
 * 聊天页和主聊天一样是气泡流，只去掉顶部那行，左上角留本子名。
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

type Screen = 'holder' | 'setup' | 'chat' | 'pause';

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
    category: CATEGORIES.includes(p.category as (typeof CATEGORIES)[number]) ? (p.category as string) : guessCategory(world),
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

/** 括号里的动作和 *星号动作* 变浅斜体，台词保持正常。 */
function renderRich(content: string) {
  const parts: { action: boolean; text: string }[] = [];
  const re = /（[^）]*）|\([^)]*\)|\*[^*]+\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    if (m.index > last) parts.push({ action: false, text: content.slice(last, m.index) });
    const raw = m[0];
    parts.push({ action: true, text: raw.startsWith('*') ? raw.slice(1, -1) : raw.slice(1, -1) });
    last = m.index + raw.length;
  }
  if (last < content.length) parts.push({ action: false, text: content.slice(last) });
  return parts.length ? parts : [{ action: false, text: content }];
}

function Avatar({ card, size = 32 }: { card: CharacterLite; size?: number }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="kt-avatar" style={{ width: size, height: size }}>
      {card.avatar && !broken ? <img src={card.avatar} alt="" onError={() => setBroken(true)} /> : (card.name || 'TA').slice(0, 1)}
    </span>
  );
}

export function KaipaiPage() {
  const goBack = useBack();
  const setImmersive = useImmersiveStore((s) => s.setImmersive);

  const [screen, setScreen] = useState<Screen>('holder');
  const [plays, setPlays] = useState<Play[]>(loadPlays);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [holderOpen, setHolderOpen] = useState(true);
  const [openCategory, setOpenCategory] = useState<string>('都市');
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

  const active = useMemo(() => plays.find((p) => p.id === activeId) ?? null, [plays, activeId]);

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
    for (const cat of CATEGORIES) map.set(cat, []);
    for (const p of plays) {
      const cat = CATEGORIES.includes(p.category as (typeof CATEGORIES)[number]) ? p.category : '其他';
      map.get(cat)?.push(p);
    }
    for (const list of map.values()) list.sort((a, b) => b.updatedAt - a.updatedAt);
    return map;
  }, [plays]);

  useEffect(() => {
    if (screen !== 'chat' || !active) return;
    const t = window.setTimeout(() => bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), 40);
    return () => window.clearTimeout(t);
  }, [screen, active?.messages.length, active]);

  const patchPlay = useCallback((id: string, fn: (p: Play) => Play) => {
    setPlays((prev) => prev.map((p) => (p.id === id ? fn(p) : p)));
  }, []);

  const openPlay = useCallback((id: string) => {
    setActiveId(id);
    setInput('');
    setSendError(null);
    setScreen('chat');
  }, []);

  const openNew = useCallback(() => {
    setEditing(false);
    setFields({ ...DEFAULT_FIELDS, category: openCategory });
    setScreen('setup');
  }, [openCategory]);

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
      setOpenCategory(category);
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
    setOpenCategory(category);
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
      setScreen(active ? 'chat' : 'holder');
      return;
    }
    if (screen === 'chat') {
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
            <span className="kt-icon kt-icon--ghost" />
          </header>

          <div className="kt-holder-head">
            <p className="kt-eyebrow">SCRIPTS, KEPT TOGETHER</p>
            <h1>票夹</h1>
            <p className="kt-sub">按分类收好。点开票夹，选一个本子。</p>
          </div>

          <section className={`kt-holder ${holderOpen ? 'is-open' : ''}`} aria-label="票夹">
            <button
              type="button"
              className="kt-holder-cover"
              onClick={() => setHolderOpen((v) => !v)}
              aria-expanded={holderOpen}
            >
              <span className="kt-holder-band" aria-hidden />
              <span className="kt-holder-cover-main">
                <span className="kt-holder-kicker">TICKET HOLDER</span>
                <b>票夹</b>
                <span className="kt-holder-meta">
                  {plays.length} 个本子 · {CATEGORIES.filter((c) => (grouped.get(c)?.length ?? 0) > 0).length} 类
                </span>
              </span>
              <span className={`kt-holder-chevron ${holderOpen ? 'is-up' : ''}`}>
                <ChevronDown size={17} />
              </span>
            </button>

            {holderOpen && (
              <div className="kt-holder-inside">
                {CATEGORIES.map((cat) => {
                  const list = grouped.get(cat) ?? [];
                  const isOpen = openCategory === cat;
                  return (
                    <div className={`kt-cat ${isOpen ? 'is-open' : ''}`} key={cat}>
                      <button
                        type="button"
                        className="kt-cat-head"
                        onClick={() => setOpenCategory(isOpen ? '' : cat)}
                        aria-expanded={isOpen}
                      >
                        <span className="kt-cat-name">{cat}</span>
                        <span className="kt-cat-count">{list.length ? `${list.length} 本` : '空'}</span>
                        <ChevronDown size={14} className={`kt-cat-chev ${isOpen ? 'is-up' : ''}`} />
                      </button>
                      {isOpen && (
                        <div className="kt-scripts">
                          {list.length ? (
                            list.map((p) => (
                              <button type="button" key={p.id} className="kt-script" onClick={() => openPlay(p.id)}>
                                <span className="kt-script-no">{fmtDate(p.updatedAt)}</span>
                                <span className="kt-script-main">
                                  <b>{p.title}</b>
                                  <small>
                                    {p.world} · {p.cardName}
                                  </small>
                                </span>
                                <span className="kt-script-arrow">→</span>
                              </button>
                            ))
                          ) : (
                            <p className="kt-cat-empty">这一类还没有本子。</p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                <button type="button" className="kt-new-script" onClick={openNew}>
                  <span className="kt-new-plus">
                    <Plus size={15} />
                  </span>
                  <span>
                    <b>新本子</b>
                    <small>写下世界、你是谁，再开场</small>
                  </span>
                  <span className="kt-script-arrow">→</span>
                </button>
              </div>
            )}
          </section>

          <p className="kt-holder-foot">票夹只在本机 · 点开本子直接聊天</p>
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
                {CATEGORIES.map((c) => (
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
                      renderRich(m.content).map((part, i) =>
                        part.action ? <p key={i} className="kt-action">{part.text}</p> : <p key={i}>{part.text}</p>,
                      )
                    )}
                  </div>
                );
              }
              if (m.role === 'system') {
                return <div className="kt-system" key={m.id}>{m.content}</div>;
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
                        renderRich(m.content).map((part, i) =>
                          part.action ? <p key={i} className="kt-action">{part.text}</p> : <p key={i}>{part.text}</p>,
                        )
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
            <button type="button" className="kt-primary" onClick={openNew}>新本子 <span>→</span></button>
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
