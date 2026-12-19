import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Circle, Plus, Target, Trash2 } from 'lucide-react';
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
  const remove = useLifeStore((s) => s.remove);

  const [text, setText] = useState('');
  const [date, setDate] = useState(todayKey());
  const [adding, setAdding] = useState(false);
  /** P2-8：行内二次确认要删除的目标 id（不弹 window.confirm） */
  const [confirmDel, setConfirmDel] = useState<string | null>(null);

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

  /** P2-8：删除目标（走现有 lifeStore.remove / DELETE /life 接口） */
  const removeGoal = (goalId: string) => {
    remove(goalId);
    setConfirmDel((prev) => (prev === goalId ? null : prev));
  };

  return (
    <div data-testid="goals-page" className="relative min-h-full pb-8">
      <header className="rail-inset rail-inset-full sticky top-0 z-20 flex items-center gap-3 bg-[var(--page-bg)]/95 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))] backdrop-blur-xl">
        <button type="button" aria-label="返回" onClick={goBack} className="flex h-10 w-10 items-center justify-center rounded-full border border-border/60 bg-background/70">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">GOALS</p>
          <h1 className="text-[22px] font-semibold tracking-tight">目标</h1>
        </div>
      </header>

      <div className="px-4">
        <div className="paper-card px-3.5 py-2.5">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
              if (e.key === 'Escape') setText('');
            }}
            aria-label="目标内容"
            placeholder="想完成的一件事"
            className="min-h-10 w-full bg-transparent text-[15px] outline-none placeholder:text-muted-foreground/55"
          />
          <div className="mt-1.5 flex items-center gap-2 border-t border-border/50 pt-2">
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-label="目标日"
              className="min-h-10 min-w-0 flex-1 bg-transparent text-[12px] text-muted-foreground outline-none"
            />
            {text.trim() ? (
              <button
                type="button"
                onClick={() => setText('')}
                aria-label="取消输入"
                className="h-10 shrink-0 rounded-full px-2.5 text-[12px] text-muted-foreground transition hover:text-foreground"
              >
                取消
              </button>
            ) : null}
            <button
              type="button"
              disabled={!text.trim() || adding}
              onClick={() => void save()}
              data-testid="goal-add"
              className="flex h-10 shrink-0 items-center gap-1 rounded-full bg-foreground px-3.5 text-[12px] text-background transition active:scale-95 disabled:opacity-30"
            >
              <Plus className="h-3.5 w-3.5" /> 加目标
            </button>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          {goals.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-border/60 py-14 text-center">
              <Target className="mx-auto h-5 w-5 text-muted-foreground/40" />
              <p className="mt-3 text-[12.5px] text-muted-foreground">先写一个想做到的事</p>
            </div>
          ) : (
            goals.map((g) => {
              const done = g.status === 'done';
              return (
                <div
                  key={g.id}
                  className={`rounded-2xl border transition ${
                    done ? 'border-border/35 bg-background/35 opacity-60' : 'border-border/50 bg-background/55'
                  }`}
                >
                  <div className="flex items-start gap-2 px-3.5 py-3">
                    <button
                      type="button"
                      aria-label={done ? `恢复${g.title}为未完成` : `完成${g.title}`}
                      aria-pressed={done}
                      data-testid={`goal-toggle-${g.id}`}
                      onClick={() => void patch(g.id, { status: done ? 'active' : 'done' })}
                      className="flex min-w-0 flex-1 items-start gap-3 text-left"
                    >
                      <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${done ? 'border-foreground bg-foreground text-background' : 'border-border/80 text-muted-foreground'}`}>
                        {done ? <Check className="h-4 w-4" /> : <Circle className="h-3.5 w-3.5" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`block break-words text-[14px] font-medium leading-snug ${done ? 'line-through' : ''}`}>{g.title}</span>
                        <span className="mt-0.5 block text-[11.5px] text-muted-foreground">目标日 {fmt(g.date)}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`删除${g.title}`}
                      data-testid={`goal-delete-${g.id}`}
                      onClick={() => setConfirmDel((prev) => (prev === g.id ? null : g.id))}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  {confirmDel === g.id && (
                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/40 px-3.5 py-2.5">
                      <span className="mr-auto text-[12px] leading-relaxed text-muted-foreground">删除这个目标？</span>
                      <button
                        type="button"
                        data-testid={`goal-delete-cancel-${g.id}`}
                        onClick={() => setConfirmDel(null)}
                        className="h-9 rounded-full border border-border px-3.5 text-[12px] text-foreground"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        data-testid={`goal-delete-confirm-${g.id}`}
                        onClick={() => removeGoal(g.id)}
                        className="h-9 rounded-full bg-destructive px-3.5 text-[12px] font-medium text-destructive-foreground"
                      >
                        删除
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
