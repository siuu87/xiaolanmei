import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Circle, Plus, Target } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { useLifeStore, todayKey } from './lifeStore';

function fmt(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${y}.${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')}`;
}

/** 目标：轻量版，不拆 OKR，只有「想做到 / 什么时候 / 完成了」。 */
export function GoalsPage() {
  const goBack = useBack();
  const records = useLifeStore((s) => s.records);
  const loaded = useLifeStore((s) => s.loaded);
  const load = useLifeStore((s) => s.load);
  const add = useLifeStore((s) => s.add);
  const patch = useLifeStore((s) => s.patch);

  const [text, setText] = useState('');
  const [date, setDate] = useState(todayKey());
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const goals = useMemo(
    () => records.filter((r) => r.kind === 'goal').sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done')),
    [records],
  );

  const save = async () => {
    if (!text.trim() || adding) return;
    setAdding(true);
    try {
      await add({ kind: 'goal', title: text.trim(), note: '', date, status: 'active' });
      setText('');
    } finally {
      setAdding(false);
    }
  };

  return (
    <div data-testid="goals-page" className="relative min-h-full pb-8">
      <header className="sticky top-0 z-20 flex items-center gap-3 bg-[var(--page-bg)]/90 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))] backdrop-blur-xl">
        <button type="button" aria-label="返回" onClick={goBack} className="flex h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-background/70">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">GOALS</p>
          <h1 className="text-[22px] font-semibold tracking-tight">目标</h1>
        </div>
      </header>

      <div className="px-4">
        <div className="paper-card px-3.5 py-3">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
            placeholder="想完成的一件事"
            className="w-full bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground/55"
          />
          <div className="mt-2 flex items-center gap-2 border-t border-border/50 pt-2">
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-[10px] text-muted-foreground outline-none"
            />
            <button
              type="button"
              disabled={!text.trim() || adding}
              onClick={() => void save()}
              className="flex h-7 items-center gap-1 rounded-full bg-foreground px-2.5 text-[10px] text-background disabled:opacity-30"
            >
              <Plus className="h-3 w-3" /> 加目标
            </button>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          {goals.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-border/60 py-14 text-center">
              <Target className="mx-auto h-5 w-5 text-muted-foreground/40" />
              <p className="mt-3 text-[11.5px] text-muted-foreground">先写一个想做到的事</p>
            </div>
          ) : (
            goals.map((g) => {
              const done = g.status === 'done';
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => patch(g.id, { status: done ? 'active' : 'done' })}
                  className={`flex w-full items-start gap-3 rounded-2xl border px-3.5 py-3 text-left transition ${
                    done ? 'border-border/35 bg-background/35 opacity-60' : 'border-border/50 bg-background/55'
                  }`}
                >
                  <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${done ? 'border-foreground bg-foreground text-background' : 'border-border/80 text-muted-foreground'}`}>
                    {done ? <Check className="h-3.5 w-3.5" /> : <Circle className="h-3 w-3" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-[12.5px] font-medium ${done ? 'line-through' : ''}`}>{g.title}</span>
                    <span className="mt-0.5 block text-[9.5px] text-muted-foreground">目标日 {fmt(g.date)}</span>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
