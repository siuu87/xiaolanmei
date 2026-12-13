import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Loader2, Pause, Send } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { newId } from '@/lib/id';
import { listTavernCharacters, streamTavernChat, type TavernCharacter } from '@/lib/api/tavern';
import { streamChat } from '@/lib/api/chatStream';
import { useImmersiveStore } from '@/stores/immersiveStore';
import './kaipai.css';

/**
 * 开拍 · IF 小剧场
 *
 * 和「酒馆」的区别：不新建角色、不改角色基础设定。带入已有角色卡，
 * 只补这一条 IF 线的世界 / 我的身份 / 关系 / 开场；不分幕、不预设结局，
 * 一场长对话，暂停即保存。数据先落在本机 localStorage，聊天走酒馆同一套
 * /api/tavern/chat（ST 在线则走 /api/st/chat）。
 */

type Role = 'me' | 'ta' | 'system';

interface KpMessage {
  id: string;
  role: Role;
  content: string;
  at: number;
  streaming?: boolean;
  error?: boolean;
}

interface Play {
  id: string;
  title: string;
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

const STORE_KEY = 'kaipai.plays.v1';

const FALLBACK_CARD: CharacterLite = {
  id: '',
  name: '白起',
  avatar: null,
  desc: '旧书店老板 · 克制 · 记得你',
  firstMessage: null,
};

const DEFAULT_FIELDS = {
  title: '雨停之前',
  world: '现代都市 · 雨夜旧书店',
  you: '下班路过的人 · 嘴硬，先动心',
  relation: '初识 · 你迟到了，他早到',
  opening: '他把伞留给你，自己退回雨里',
};

type Screen = 'lobby' | 'detail' | 'setup' | 'stage' | 'pause';

function loadPlays(): Play[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is Play => !!x && typeof x === 'object' && typeof (x as Play).id === 'string' && Array.isArray((x as Play).messages))
      .map((p) => ({ ...p, messages: p.messages.filter((m) => m && typeof m.content === 'string') }));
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

function fmtTime(ts: number) {
  try {
    return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts));
  } catch {
    return '';
  }
}

function fmtDate(ts: number) {
  const d = new Date(ts);
  return `${d.getMonth() + 1}.${String(d.getDate()).padStart(2, '0')}`;
}

/** 把「动作（…）」拆出来：动作浅斜体，台词正常。 */
function renderRich(content: string) {
  const parts: { action: boolean; text: string }[] = [];
  const re = /（[^）]*）|\([^)]*\)|\*[^*]+\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    if (m.index > last) parts.push({ action: false, text: content.slice(last, m.index) });
    const raw = m[0];
    const inner = raw.startsWith('*') ? raw.slice(1, -1) : raw.slice(1, -1);
    parts.push({ action: true, text: inner });
    last = m.index + raw.length;
  }
  if (last < content.length) parts.push({ action: false, text: content.slice(last) });
  return parts.length ? parts : [{ action: false, text: content }];
}

function Avatar({ card, size }: { card: CharacterLite; size?: number }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="kp-avatar" style={size ? { width: size, height: size } : undefined}>
      {card.avatar && !broken ? (
        <img src={card.avatar} alt="" onError={() => setBroken(true)} />
      ) : (
        (card.name || 'TA').slice(0, 1)
      )}
    </span>
  );
}

export function KaipaiPage() {
  const goBack = useBack();
  const setImmersive = useImmersiveStore((s) => s.setImmersive);

  const [screen, setScreen] = useState<Screen>('lobby');
  const [plays, setPlays] = useState<Play[]>(loadPlays);
  const [activeId, setActiveId] = useState<string | null>(() => loadPlays()[0]?.id ?? null);
  const [cards, setCards] = useState<CharacterLite[]>([]);
  const [cardsLoading, setCardsLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [fields, setFields] = useState(DEFAULT_FIELDS);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [tearing, setTearing] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const carouselRef = useRef<HTMLDivElement | null>(null);
  const tearTimerRef = useRef<number | null>(null);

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

  useEffect(() => {
    savePlays(plays);
  }, [plays]);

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
    if (cards.length) return cards.find((c) => c.name.includes('白起')) ?? cards[0];
    return active
      ? { id: active.cardId, name: active.cardName, avatar: active.cardAvatar, desc: active.cardDesc, firstMessage: null }
      : FALLBACK_CARD;
  }, [active, cards]);

  const draftCard = useMemo(
    () => cards.find((c) => c.name.includes('白起')) ?? cards[0] ?? FALLBACK_CARD,
    [cards],
  );

  useEffect(() => {
    if (screen !== 'stage' || !active) return;
    const t = window.setTimeout(() => bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), 40);
    return () => window.clearTimeout(t);
  }, [screen, active?.messages.length, active]);

  const patchPlay = useCallback((id: string, fn: (p: Play) => Play) => {
    setPlays((prev) => prev.map((p) => (p.id === id ? fn(p) : p)));
  }, []);

  useEffect(() => {
    return () => {
      if (tearTimerRef.current) window.clearTimeout(tearTimerRef.current);
    };
  }, []);

  const sortedPlays = useMemo(
    () => [...plays].sort((a, b) => b.updatedAt - a.updatedAt),
    [plays],
  );

  const openDetail = useCallback((id: string) => {
    setActiveId(id);
    setScreen('detail');
  }, []);

  const tearIn = useCallback(() => {
    if (!active || tearing) return;
    setTearing(true);
    tearTimerRef.current = window.setTimeout(() => {
      setTearing(false);
      setScreen('stage');
    }, 920);
  }, [active, tearing]);

  const onCarouselScroll = useCallback(() => {
    const el = carouselRef.current;
    if (!el) return;
    const cards = Array.from(el.querySelectorAll<HTMLElement>('[data-play-id]'));
    if (!cards.length) return;
    const box = el.getBoundingClientRect();
    const center = box.left + box.width / 2;
    let nearest = cards[0];
    let best = Number.POSITIVE_INFINITY;
    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      const mid = rect.left + rect.width / 2;
      const d = Math.abs(mid - center);
      if (d < best) {
        best = d;
        nearest = card;
      }
    }
    const id = nearest.dataset.playId;
    if (id && id !== activeId) setActiveId(id);
  }, [activeId]);

  const openNew = useCallback(() => {
    setEditing(false);
    setFields({ ...DEFAULT_FIELDS, title: '雨停之前' });
    setScreen('setup');
  }, []);

  const openEdit = useCallback(() => {
    if (!active) return;
    setEditing(true);
    setFields({
      title: active.title,
      world: active.world,
      you: active.you,
      relation: active.relation,
      opening: active.opening,
    });
    setScreen('setup');
  }, [active]);

  const begin = useCallback(() => {
    const title = fields.title.trim() || '未命名 IF';
    if (editing && active) {
      patchPlay(active.id, (p) => ({ ...p, ...fields, title, updatedAt: Date.now() }));
      setScreen('detail');
      return;
    }
    const opening = fields.opening.trim() || '他站在雨里，等你先开口。';
    const now = Date.now();
    const play: Play = {
      id: newId(),
      ...fields,
      title,
      cardId: draftCard.id,
      cardName: draftCard.name,
      cardAvatar: draftCard.avatar,
      cardDesc: draftCard.desc,
      messages: [
        {
          id: newId(),
          role: 'ta',
          content: draftCard.firstMessage?.trim() || `（${opening}）`,
          at: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    setPlays((prev) => [play, ...prev]);
    setActiveId(play.id);
    setScreen('detail');
  }, [active, draftCard, editing, fields, patchPlay]);

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || !active || sending) return;
    const play = active;
    const me: KpMessage = { id: newId(), role: 'me', content: text, at: Date.now() };
    const aiId = newId();
    const placeholder: KpMessage = { id: aiId, role: 'ta', content: '', at: Date.now(), streaming: true };
    patchPlay(play.id, (p) => ({
      ...p,
      messages: [...p.messages, me, placeholder],
      updatedAt: Date.now(),
    }));
    setInput('');
    setSendError(null);
    setSending(true);

    const card = activeCard;

    const setupNote =
      `（这是一条 IF 线，不是原世界。世界：${play.world}。我是：${play.you}。我们的关系：${play.relation}。` +
      `开场：${play.opening || '从这一刻开始'}。请沿用角色卡的基础设定，不要预设结局，让关系自然发展。` +
      `动作写在括号里，台词直接写。）`;

    const history = play.messages
      .filter((m) => !m.streaming && m.content.trim())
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
      if (card.id) {
        await streamTavernChat(
          { characterId: card.id, messages: history },
          (ev) => {
            if (ev.type === 'delta') onDelta(ev.content);
            else if (ev.type === 'error') eventError = ev.message;
          },
        );
      } else {
        // 酒馆里还没有角色卡时，退回主聊天人设（白起）；仍然只把这一条 IF 的设定发过去，不写主聊天记录。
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
            m.id === aiId ? { ...m, content: acc || '（他没有回应，雨声替他说了话。）', streaming: false } : m,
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
  }, [active, activeCard, input, patchPlay, sending]);

  const onBack = () => {
    if (screen === 'detail') {
      setScreen('lobby');
      return;
    }
    if (screen === 'setup') {
      setScreen(editing ? 'detail' : 'lobby');
      return;
    }
    if (screen === 'stage') {
      setScreen('pause');
      return;
    }
    if (screen === 'pause') {
      setScreen('stage');
      return;
    }
    goBack();
  };

  return (
    <div className="kp-root" data-testid="kaipai-page">
      <div className={`kp-bg ${screen === 'pause' ? 'kp-pause-bg' : ''}`}>
        <img src="/kaipai/rain.jpg" alt="" />
      </div>
      <div className={`kp-veil ${screen === 'pause' ? 'kp-pause-veil' : ''}`} />
      <div className="kp-grain" />

      <div className="kp-nav">
        <button type="button" className="kp-icon" aria-label="返回" onClick={onBack}>
          {screen === 'stage' ? '‹' : <ArrowLeft size={14} />}
        </button>
        <div className="kp-mark">
          {screen === 'lobby' ? (
            <>票夹 · <b>IF</b></>
          ) : screen === 'detail' ? (
            <>IF · <b>票根</b></>
          ) : screen === 'setup' ? (
            <>IF · <b>设定</b></>
          ) : (
            <>IF · <b>演出</b></>
          )}
        </div>
        {screen === 'stage' ? (
          <button type="button" className="kp-icon" aria-label="暂停" onClick={() => setScreen('pause')}>
            <Pause size={14} />
          </button>
        ) : (
          <span className="kp-icon" style={{ opacity: 0, pointerEvents: 'none' }} />
        )}
      </div>

      {screen === 'lobby' && (
        <main className="kp-lobby kp-lobby--wallet">
          <header className="kp-wallet-head">
            <div className="kp-eyebrow">TICKET HOLDER · OFF THE RECORD</div>
            <div className="kp-wallet-titlerow">
              <h1>票夹</h1>
              <span className="kp-wallet-count">
                {plays.length ? `${String(sortedPlays.findIndex((p) => p.id === activeId) + 1).padStart(2, '0')} / ${String(plays.length).padStart(2, '0')}` : '空白'}
              </span>
            </div>
            <p className="kp-sub">左右滑动选一张。点开看这场戏，再撕票根入场。</p>
          </header>

          <section className="kp-holder" aria-label="票夹">
            <span className="kp-holder-stitch" aria-hidden />
            <div className="kp-holder-head">
              <span>IF · ADMIT ONE</span>
              <span>{plays.length ? '滑动选择' : '还没有票根'}</span>
            </div>

            <div className="kp-carousel" ref={carouselRef} onScroll={onCarouselScroll}>
              {sortedPlays.map((p, i) => (
                <button
                  key={p.id}
                  type="button"
                  data-play-id={p.id}
                  className={`kp-ticket kp-ticket--carousel ${p.id === activeId ? 'is-active' : ''}`}
                  onClick={() => openDetail(p.id)}
                >
                  <span className="kp-ticket-stub">
                    <span className="kp-ticket-no">IF</span>
                    <b>{String(i + 1).padStart(2, '0')}</b>
                    <span className="kp-ticket-admit">ADMIT</span>
                  </span>
                  <span className="kp-ticket-body">
                    <span className="kp-ticket-kicker">{p.world || '一条未命名的 IF 线'}</span>
                    <b>{p.title}</b>
                    <span className="kp-ticket-meta">
                      {fmtDate(p.updatedAt)} · {p.cardName || draftCard.name} · 点开
                    </span>
                  </span>
                  <span className="kp-ticket-arrow">→</span>
                </button>
              ))}

              <button type="button" className="kp-ticket kp-ticket--blank kp-ticket--carousel" onClick={openNew}>
                <span className="kp-ticket-stub">
                  <span className="kp-ticket-no">NEW</span>
                  <b>＋</b>
                  <span className="kp-ticket-admit">BLANK</span>
                </span>
                <span className="kp-ticket-body">
                  <span className="kp-ticket-kicker">一张空白票根</span>
                  <b>开一场</b>
                  <span className="kp-ticket-meta">写下这个世界、你是谁，再入场</span>
                </span>
                <span className="kp-ticket-arrow">→</span>
              </button>
            </div>

            <div className="kp-holder-foot">
              <span>票夹 · IF</span>
              <span>不预设结局</span>
              <span>OFF THE RECORD</span>
            </div>
          </section>

          <div className="kp-wallet-foot">
            <span>左右滑动 · 点票根</span>
            <span className="kp-dot" />
            <span>票根留在本机</span>
          </div>
        </main>
      )}

      {screen === 'detail' && active && (
        <div className="kp-detail">
          <div className="kp-detail-head">
            <div className="kp-eyebrow">YOUR TICKET · IF</div>
            <h1>{active.title}</h1>
            <p>{active.world}</p>
          </div>

          <button
            type="button"
            className={`kp-detail-ticket ${tearing ? 'is-tearing' : ''}`}
            onClick={tearIn}
            aria-label="撕票根，入场"
          >
            <span className="kp-detail-stub">
              <span>IF</span>
              <b>{fmtDate(active.updatedAt)}</b>
              <small>ADMIT ONE</small>
            </span>
            <span className="kp-detail-main">
              <span className="kp-detail-kicker">{active.cardName || draftCard.name} · 基础设定不变</span>
              <b>{active.title}</b>
              <span>{active.relation}</span>
            </span>
            <span className="kp-detail-tear">撕开</span>
          </button>

          <section className="kp-detail-info">
            <div className="kp-detail-row">
              <span>角色卡</span>
              <b>{active.cardName || draftCard.name}</b>
              <small>{active.cardDesc || draftCard.desc}</small>
            </div>
            <div className="kp-detail-row">
              <span>这次的世界</span>
              <b>{active.world}</b>
            </div>
            <div className="kp-detail-row">
              <span>你是谁</span>
              <b>{active.you}</b>
            </div>
            <div className="kp-detail-row">
              <span>你们的关系</span>
              <b>{active.relation}</b>
            </div>
            <div className="kp-detail-row">
              <span>从哪一刻开始</span>
              <b>{active.opening || '从这一刻开始'}</b>
            </div>
            <div className="kp-detail-row kp-detail-row--plain">
              <span>结局</span>
              <b>不预设 · 让角色自己走</b>
            </div>
          </section>

          <button type="button" className="kp-primary kp-detail-cta" onClick={tearIn}>
            撕票根 · 入场 <span>→</span>
          </button>
          <button type="button" className="kp-secondary" onClick={openEdit}>
            改这张票的设定 · <b>世界 / 身份 / 关系</b>
          </button>
          <div className="kp-foot">撕开存根，进入这条 IF 线</div>
        </div>
      )}

      {screen === 'setup' && (
        <div className="kp-setup">
          <div className="kp-setup-hero">
            <div className="kp-kicker">A STORY OFF THE RECORD</div>
            <h1>{fields.title || '未命名 IF'}</h1>
            <div className="kp-by">
              {draftCard.name} · {draftCard.desc} · 基础设定不变
            </div>
          </div>
          <div className="kp-sheet">
            <div className="kp-auto">
              <Avatar card={draftCard} size={34} />
              <div className="kp-txt">
                <b>角色卡 · {draftCard.name}</b>
                <small>{cardsLoading ? '正在读取角色卡…' : '性格、说话方式、底线自动带入'}</small>
              </div>
              <span className="kp-use">沿用</span>
            </div>

            <div className="kp-field">
              <label>片名</label>
              <input value={fields.title} onChange={(e) => setFields((f) => ({ ...f, title: e.target.value }))} placeholder="给这条 IF 起个名字" />
            </div>
            <div className="kp-field">
              <label>这次的世界</label>
              <input value={fields.world} onChange={(e) => setFields((f) => ({ ...f, world: e.target.value }))} placeholder="现代都市 · 雨夜旧书店" />
              <div className="kp-hint">只换世界，不改他原本的性格与说话方式。</div>
            </div>
            <div className="kp-field">
              <label>你是谁</label>
              <input value={fields.you} onChange={(e) => setFields((f) => ({ ...f, you: e.target.value }))} placeholder="下班路过的人 · 嘴硬，先动心" />
            </div>
            <div className="kp-field">
              <label>你们的关系</label>
              <input value={fields.relation} onChange={(e) => setFields((f) => ({ ...f, relation: e.target.value }))} placeholder="初识 · 你迟到了，他早到" />
            </div>
            <div className="kp-field">
              <label>从哪一刻开始</label>
              <textarea
                rows={2}
                value={fields.opening}
                onChange={(e) => setFields((f) => ({ ...f, opening: e.target.value }))}
                placeholder="他把伞留给你，自己退回雨里"
              />
            </div>
            <div className="kp-open">
              <span>结局不预设</span>
              <b>让角色自己走</b>
            </div>
            <button type="button" className="kp-submit" disabled={cardsLoading} onClick={begin}>
              {editing ? '保存，回到这场雨' : '进入这场雨'} <span>→</span>
            </button>
            <div className="kp-foot">退出即保存 · 下次接着演</div>
          </div>
        </div>
      )}

      {screen === 'stage' && active && (
        <div className="kp-stage">
          <div className="kp-stage-head">
            <div className="kp-now">NOW PLAYING</div>
            <h2>{active.title}</h2>
            <div className="kp-smeta">
              <span>{active.world.split('·').pop()?.trim() || '雨夜'}</span>
              <span>{fmtTime(active.updatedAt)}</span>
              <span className="kp-live">演出中</span>
            </div>
          </div>

          <div className="kp-dialogue">
            {active.messages.map((m) =>
              m.role === 'system' ? (
                <div key={m.id} className="kp-empty">
                  {m.content}
                </div>
              ) : (
                <div key={m.id} className={`kp-line ${m.role === 'me' ? 'is-me' : ''}`}>
                  <div className="kp-actor">{m.role === 'me' ? '你' : active.cardName}</div>
                  {m.streaming && !m.content ? (
                    <div className="kp-typing">
                      <i />
                      <i />
                      <i />
                    </div>
                  ) : m.error ? (
                    <>
                      <div className="kp-error">{m.content.replace(/^（出错了）/, '')}</div>
                      <div className="kp-empty">可以再试一次。</div>
                    </>
                  ) : (
                    renderRich(m.content).map((part, i) =>
                      part.action ? (
                        <div key={i} className="kp-action">
                          {part.text}
                        </div>
                      ) : (
                        <div key={i} className="kp-speech">
                          {part.text}
                        </div>
                      ),
                    )
                  )}
                </div>
              ),
            )}
            <div ref={bottomRef} />
          </div>

          <div className="kp-stage-foot">
            <div className="kp-saved">✓ 已自动保存 · 下次接着演</div>
            <div className="kp-composer">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder="写台词；动作加括号（…）"
                disabled={sending}
              />
              <button type="button" className="kp-send" aria-label="发送" onClick={() => void send()} disabled={sending || !input.trim()}>
                {sending ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
              </button>
            </div>
            <div className="kp-small">
              {sendError ? `连接出错：${sendError}` : '退出即保存 · 不分幕 · 不预设结局'}
            </div>
          </div>
        </div>
      )}

      {screen === 'stage' && !active && (
        <div className="kp-stage">
          <div className="kp-empty" style={{ paddingTop: 80 }}>
            还没有开过场。
          </div>
          <button type="button" className="kp-primary" onClick={openNew}>
            新开一场 <span>→</span>
          </button>
        </div>
      )}

      {screen === 'pause' && (
        <div className="kp-pause-wrap">
          <div className="kp-pause-card">
            <div className="kp-pause-k">PAUSE · {fmtTime(active?.updatedAt ?? Date.now())}</div>
            <h2>先停在这里</h2>
            <p>这场雨还没停。你随时可以回来，从这一句接着往下走。</p>
            <div className="kp-pause-meta">
              已自动保存 · {active?.title ?? '未命名 IF'} · {active?.cardName ?? draftCard.name}
            </div>
            <button type="button" className="kp-primary" onClick={() => setScreen('stage')}>
              继续演出 <span>→</span>
            </button>
            <div className="kp-pause-links">
              <button type="button" onClick={openEdit}>
                改这场设定
              </button>
              <button type="button" onClick={() => setScreen('lobby')}>
                回到票夹
              </button>
            </div>
          </div>
        </div>
      )}

      {tearing && active && (
        <div className="kp-tear-overlay" aria-hidden>
          <div className="kp-tear-piece kp-tear-piece--stub">
            <div className="kp-tear-inner">
              <span>IF</span>
              <b>{fmtDate(active.updatedAt)}</b>
              <small>ADMIT ONE</small>
            </div>
          </div>
          <div className="kp-tear-piece kp-tear-piece--body">
            <div className="kp-tear-inner">
              <span>{active.cardName || draftCard.name} · IF</span>
              <b>{active.title}</b>
              <small>{active.world}</small>
            </div>
          </div>
          <div className="kp-tear-hint">撕票根 · 入场</div>
        </div>
      )}

      {cardsLoading && screen === 'lobby' ? (
        <div className="kp-empty" style={{ position: 'absolute', bottom: 86, left: 0, right: 0, zIndex: 6 }}>
          正在读取角色卡…
        </div>
      ) : null}
    </div>
  );
}
