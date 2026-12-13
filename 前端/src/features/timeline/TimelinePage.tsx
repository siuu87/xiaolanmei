import { useEffect, useMemo } from 'react';
import { ArrowLeft, BookOpen, CheckSquare, Clapperboard, CloudSun, HeartPulse, Sparkles, Timer, Wallet } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useBack } from '@/lib/navigateBack';
import { useDiaryStore } from '@/features/diary/diaryStore';
import { useTodoStore, isTodoDone, todayKey as todoTodayKey } from '@/features/home/todoStore';
import { useMoodStore, moodInfo } from '@/features/home/moodStore';
import { useLifeStore } from '@/features/life/lifeStore';

type Filter = 'all' | 'diary' | 'quick' | 'todo' | 'mood' | 'ledger' | 'health' | 'focus';

type Item = {
  id: string;
  filter: Exclude<Filter, 'all'>;
  date: string;
  time: string;
  title: string;
  detail: string;
  amount?: number | null;
  direction?: 1 | -1;
  to?: string;
  owner: 'me' | 'ta';
  images?: string[];
};

const BRANCH = {
  me: { color: '#6f886f', label: '我' },
  ta: { color: '#b4846c', label: 'TA' },
} as const;

const FILTER_LABEL: Record<Exclude<Filter, 'all'>, string> = {
  diary: '日记',
  quick: '此刻',
  todo: '待办',
  mood: '心情',
  ledger: '账本',
  health: '健康',
  focus: '专注',
};

const ICON: Record<Exclude<Filter, 'all'>, typeof Sparkles> = {
  diary: BookOpen,
  quick: Sparkles,
  todo: CheckSquare,
  mood: CloudSun,
  ledger: Wallet,
  health: HeartPulse,
  focus: Timer,
};

function keyOf(raw: string): string {
  const m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return raw;
  return `${m[1]}-${String(Number(m[2])).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}`;
}

function parseKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function dayTitle(key: string): string {
  const d = parseKey(key);
  const today = new Date();
  const todayK = `${today.getFullYear()}-${today.getMonth() + 1}-${today.getDate()}`;
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  const yK = `${y.getFullYear()}-${y.getMonth() + 1}-${y.getDate()}`;
  const week = '日一二三四五六'[d.getDay()];
  if (key === todayK) return `今天 · 周${week}`;
  if (key === yK) return `昨天 · 周${week}`;
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 · 周${week}`;
}

function moneyText(n: number): string {
  return `¥${Math.abs(n).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
}

/**
 * 时间线：把「此刻 / 日记 / 待办 / 心情 / 账本 / 健康 / 专注」汇成一条。
 * 不改原数据，只读 store，所以任何地方新记一笔，这里都会自己长出来。
 */
export function TimelinePage() {
  const goBack = useBack();
  const navigate = useNavigate();

  const lifeRecords = useLifeStore((s) => s.records);
  const lifeLoaded = useLifeStore((s) => s.loaded);
  const loadLife = useLifeStore((s) => s.load);
  const diaryEntries = useDiaryStore((s) => s.entries);
  const diaryLoaded = useDiaryStore((s) => s.loaded);
  const loadDiary = useDiaryStore((s) => s.load);
  const todos = useTodoStore((s) => s.todos);
  const todoLoaded = useTodoStore((s) => s.loaded);
  const loadTodos = useTodoStore((s) => s.load);
  const moodDays = useMoodStore((s) => s.days);
  const moodLoaded = useMoodStore((s) => s.loaded);
  const loadMoods = useMoodStore((s) => s.load);

  useEffect(() => {
    if (!lifeLoaded) void loadLife();
    if (!diaryLoaded) void loadDiary();
    if (!todoLoaded) void loadTodos();
    if (!moodLoaded) void loadMoods();
  }, [lifeLoaded, loadLife, diaryLoaded, loadDiary, todoLoaded, loadTodos, moodLoaded, loadMoods]);

  const items = useMemo(() => {
    const out: Item[] = [];

    for (const r of lifeRecords) {
      const kind = r.kind;
      if (!['quick', 'ledger', 'health', 'focus'].includes(kind)) continue;
      const imgs = Array.isArray(r.meta?.images)
        ? (r.meta.images as unknown[]).filter((x): x is string => typeof x === 'string')
        : [];
      out.push({
        id: `life-${r.id}`,
        filter: kind as Exclude<Filter, 'all'>,
        date: keyOf(r.date),
        time: r.time || '',
        title: r.title,
        detail: [r.category, r.note].filter(Boolean).join(' · '),
        amount: r.amount,
        direction: r.status === 'income' ? 1 : -1,
        owner: 'me',
        images: imgs,
      });
    }

    for (const e of diaryEntries) {
      const text = e.content.replace(/\s+/g, ' ').trim();
      out.push({
        id: `diary-${e.id}`,
        filter: 'diary',
        date: keyOf(e.date),
        time: e.time || '',
        title: text || (e.images?.length ? '一页照片' : '一页日记'),
        detail: e.author === 'me' ? '我写的' : 'TA 写的',
        to: `/diary?date=${keyOf(e.date)}`,
        owner: e.author === 'me' ? 'me' : 'ta',
        images: e.images ?? [],
      });
    }

    const today = todoTodayKey();
    for (const t of todos) {
      if (t.done && t.repeat === 'none') continue;
      out.push({
        id: `todo-${t.id}`,
        filter: 'todo',
        date: today,
        time: '',
        title: t.text,
        detail: isTodoDone(t) ? '已完成' : t.note || '待办',
        to: '/chat?todo=1',
        owner: 'me',
      });
    }

    for (const [date, m] of Object.entries(moodDays)) {
      const me = moodInfo(m.me);
      const ai = moodInfo(m.ai);
      if (!me && !ai) continue;
      out.push({
        id: `mood-${date}`,
        filter: 'mood',
        date: keyOf(date),
        time: '',
        title: [me && `我：${me.label}`, ai && `TA：${ai.label}`].filter(Boolean).join(' · '),
        detail: '这一天的心情',
        to: '/calendar',
        owner: 'ta',
      });
    }

    return out.sort((a, b) => (a.date === b.date ? b.time.localeCompare(a.time) : b.date.localeCompare(a.date)));
  }, [lifeRecords, diaryEntries, todos, moodDays]);

  const groups = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const it of items) {
      const list = map.get(it.date) ?? [];
      list.push(it);
      map.set(it.date, list);
    }
    return Array.from(map.entries());
  }, [items]);

  const loading = !lifeLoaded || !diaryLoaded || !todoLoaded || !moodLoaded;

  return (
    <div data-testid="timeline-page" className="relative min-h-full pb-8">
      <header className="sticky top-0 z-20 flex items-center gap-3 bg-[var(--page-bg)]/90 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))] backdrop-blur-xl">
        <button
          type="button"
          aria-label="返回"
          onClick={goBack}
          className="flex h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-background/70 text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">TIMELINE</p>
          <h1 className="text-[22px] font-semibold tracking-tight text-foreground">时间线</h1>
        </div>
      </header>

      <button
        type="button"
        data-testid="timeline-kaipai-entry"
        onClick={() => navigate('/kaipai')}
        className="relative mx-4 mb-4 mt-3 flex h-[106px] w-[calc(100%-2rem)] overflow-hidden rounded-[14px] bg-[#efe4d3] text-left text-[#1b211f] shadow-[0_18px_36px_-24px_rgba(0,0,0,0.55)]"
      >
        <span className="relative flex w-[62px] flex-none flex-col items-center justify-center border-r border-dashed border-[#1b211f]/25">
          <span className="text-[7px] tracking-[0.2em] text-[#816a4d]">IF</span>
          <span className="mt-0.5 font-serif text-[24px] leading-none">01</span>
          <span className="mt-2 text-[5.5px] tracking-[0.18em] text-[#1b211f]/45">ADMIT ONE</span>
          <span className="absolute -top-2 right-[-8px] h-4 w-4 rounded-full bg-[var(--page-bg)]" />
          <span className="absolute -bottom-2 right-[-8px] h-4 w-4 rounded-full bg-[var(--page-bg)]" />
        </span>
        <span className="relative flex min-w-0 flex-1 flex-col justify-between px-4 py-3">
          <span className="flex items-center gap-1.5 text-[7px] tracking-[0.2em] text-[#8a6844]">
            <Clapperboard className="h-3 w-3" /> 票夹 · 一张票根
          </span>
          <span className="block truncate font-serif text-[20px] leading-tight">另一条街，也在下雨</span>
          <span className="block truncate text-[7.5px] tracking-[0.06em] text-[#1b211f]/50">不带新角色 · 只换世界 · 进去聊一场</span>
          <span className="absolute bottom-3 right-3 flex h-6 w-6 items-center justify-center rounded-full border border-[#1b211f]/20 text-[11px] text-[#1b211f]/55">
            →
          </span>
        </span>
      </button>

      <div className="relative px-4 pt-4">

        <div
          aria-hidden
          className="pointer-events-none absolute bottom-8 left-[22px] top-0 w-px bg-gradient-to-b from-border/60 via-border/55 to-transparent"
        />
        {loading ? (
          <div className="space-y-2.5">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-2xl bg-foreground/[0.035]" />
            ))}
          </div>
        ) : groups.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-border/60 px-6 py-16 text-center">
            <Sparkles className="h-5 w-5 text-muted-foreground/50" />
            <p className="mt-3 text-[12px] text-muted-foreground">这一栏还没有记录</p>
            <button
              type="button"
              onClick={() => navigate('/home')}
              className="mt-3 rounded-full bg-foreground px-4 py-2 text-[11px] text-background"
            >
              回到小屋，记一笔
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            {groups.map(([date, list]) => (
              <section key={date}>
                <div className="relative z-10 mb-2 flex items-center gap-2 bg-[var(--page-bg)] px-1 py-1">
                  <span className="text-[10px] tracking-[0.1em] text-muted-foreground">{dayTitle(date)}</span>
                  <span className="h-px flex-1 bg-border/55" />
                  <span className="text-[9px] text-muted-foreground/60">{list.length} 条</span>
                </div>
                <div className="relative pt-1">
                  <div className="space-y-3">
                    {list.map((it) => {
                      const Icon = ICON[it.filter];
                      const branch = BRANCH[it.owner];
                      const body = (
                        <>
                          <div className="flex items-center gap-1.5 text-[8.5px] tracking-[0.06em] text-muted-foreground">
                            <span className="font-medium" style={{ color: branch.color }}>
                              {branch.label}
                            </span>
                            <span className="opacity-40">·</span>
                            <span className="tabular-nums">{it.time || FILTER_LABEL[it.filter]}</span>
                            <Icon className="ml-auto h-3 w-3 opacity-45" />
                          </div>
                          <p className="mt-1 line-clamp-3 text-[11.5px] font-medium leading-[1.45] text-foreground">
                            {it.title}
                          </p>
                          {!!it.images?.length && (
                            <div className="mt-1.5 flex gap-1">
                              {it.images.slice(0, 2).map((src) => (
                                <img
                                  key={src}
                                  src={src}
                                  alt=""
                                  loading="lazy"
                                  className="h-11 w-11 rounded-lg object-cover"
                                />
                              ))}
                            </div>
                          )}
                          {it.detail && (
                            <p className="mt-1 line-clamp-2 text-[9px] leading-4 text-muted-foreground">
                              {it.detail}
                            </p>
                          )}
                          {typeof it.amount === 'number' && it.amount !== 0 && (
                            <p className="mt-0.5 text-[9px] tabular-nums text-muted-foreground">
                              {(it.direction ?? -1) > 0 ? '+' : '-'}
                              {moneyText(it.amount)}
                            </p>
                          )}
                        </>
                      );
                      return (
                        <div
                          key={it.id}
                          className="relative min-h-[78px] pl-11"
                        >
                          <span
                            aria-hidden
                            className="absolute left-[17px] top-[19px] h-2.5 w-2.5 rounded-full border-2 border-[var(--page-bg)] bg-foreground/35"
                          />
                          <span
                            aria-hidden
                            className="absolute left-[27px] top-[23px] h-px w-[17px] bg-border/70"
                          />
                          {it.to ? (
                            <button
                              type="button"
                              onClick={() => navigate(it.to!)}
                              className="relative w-full rounded-2xl border p-2.5 text-left shadow-[0_10px_24px_-22px_rgba(0,0,0,0.35)] transition hover:brightness-[1.02]"
                              style={{
                                borderColor: `${branch.color}88`,
                                backgroundColor: `${branch.color}20`,
                              }}
                            >
                              {body}
                            </button>
                          ) : (
                            <div
                              className="relative w-full rounded-2xl border p-2.5 text-left shadow-[0_10px_24px_-22px_rgba(0,0,0,0.35)]"
                              style={{
                                borderColor: `${branch.color}88`,
                                backgroundColor: `${branch.color}20`,
                              }}
                            >
                              {body}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
