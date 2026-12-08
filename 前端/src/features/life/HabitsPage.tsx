import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Flame, Plus, Repeat2 } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { useLifeStore, todayKey } from './lifeStore';

function dayKey(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 习惯：habit 是目标，habit_log 是每天打勾；连续天数从日志倒推。 */
export function HabitsPage() {
  const goBack = useBack();
  const records = useLifeStore((s) => s.records);
  const loaded = useLifeStore((s) => s.loaded);
  const load = useLifeStore((s) => s.load);
  const add = useLifeStore((s) => s.add);
  const remove = useLifeStore((s) => s.remove);

  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const today = todayKey();

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const habits = useMemo(() => records.filter((r) => r.kind === 'habit' && r.status !== 'archived'), [records]);
  const logs = useMemo(() => records.filter((r) => r.kind === 'habit_log'), [records]);

  const isDone = (habitId: string) => logs.some((l) => l.title === habitId && l.date === today);
  const streak = (habitId: string) => {
    let n = 0;
    for (let i = isDone(habitId) ? 0 : 1; i < 365; i++) {
      if (logs.some((l) => l.title === habitId && l.date === dayKey(-i))) n++;
      else break;
    }
    return n;
  };

  const toggle = async (habitId: string) => {
    const log = logs.find((l) => l.title === habitId && l.date === today);
    if (log) {
      remove(log.id);
      return;
    }
    await add({ kind: 'habit_log', title: habitId, note: '', date: today, status: 'done' });
  };

  const save = async () => {
    if (!text.trim() || adding) return;
    setAdding(true);
    try {
      await add({ kind: 'habit', title: text.trim(), note: '', date: today, status: 'active' });
      setText('');
    } finally {
      setAdding(false);
    }
  };

  return (
    <div data-testid="habits-page" className="relative min-h-full pb-8">
      <header className="sticky top-0 z-20 flex items-center gap-3 bg-[var(--page-bg)]/90 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))] backdrop-blur-xl">
        <button type="button" aria-label="返回" onClick={goBack} className="flex h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-background/70">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">HABITS</p>
          <h1 className="text-[22px] font-semibold tracking-tight">习惯</h1>
        </div>
      </header>

      <div className="px-4">
        <div className="paper-card px-3.5 py-3">
          <div className="flex items-center gap-2">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void save()}
              placeholder="想坚持什么？比如 每天喝水 / 早睡"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground/55"
            />
            <button
              type="button"
              disabled={!text.trim() || adding}
              onClick={() => void save()}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-foreground text-background disabled:opacity-30"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          {habits.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-border/60 py-14 text-center">
              <Repeat2 className="mx-auto h-5 w-5 text-muted-foreground/40" />
              <p className="mt-3 text-[11.5px] text-muted-foreground">还没有习惯，先加一个</p>
            </div>
          ) : (
            habits.map((h) => {
              const done = isDone(h.id);
              const n = streak(h.id);
              return (
                <div key={h.id} className="flex items-center gap-3 rounded-2xl border border-border/50 bg-background/55 px-3.5 py-3">
                  <button
                    type="button"
                    aria-label={done ? `取消${h.title}` : `完成${h.title}`}
                    onClick={() => void toggle(h.id)}
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition ${
                      done ? 'border-foreground bg-foreground text-background' : 'border-border/80 text-muted-foreground'
                    }`}
                  >
                    <Check className="h-4 w-4" />
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12.5px] font-medium">{h.title}</p>
                    <p className="mt-0.5 flex items-center gap-1 text-[9.5px] text-muted-foreground">
                      <Flame className="h-3 w-3" /> {n > 0 ? `连续 ${n} 天` : '今天开始'}
                    </p>
                  </div>
                  {done && <span className="text-[9.5px] text-emerald-600">今天已完成</span>}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
