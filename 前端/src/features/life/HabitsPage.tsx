import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Flame, Plus, Repeat2, Trash2 } from 'lucide-react';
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
  /** P2-8：行内二次确认要删除的习惯 id（不弹 window.confirm） */
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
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

  /** P2-8：删除习惯连同它的打卡记录（走现有 lifeStore.remove / DELETE /life 接口） */
  const removeHabit = (habitId: string) => {
    logs.filter((l) => l.title === habitId).forEach((l) => remove(l.id));
    remove(habitId);
    setConfirmDel((prev) => (prev === habitId ? null : prev));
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
      <header className="rail-inset rail-inset-full sticky top-0 z-20 flex items-center gap-3 bg-[var(--page-bg)]/95 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))] backdrop-blur-xl">
        <button type="button" aria-label="返回" onClick={goBack} className="flex h-10 w-10 items-center justify-center rounded-full border border-border/60 bg-background/70">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">HABITS</p>
          <h1 className="text-[22px] font-semibold tracking-tight">习惯</h1>
        </div>
      </header>

      <div className="px-4">
        <div className="paper-card px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void save();
                if (e.key === 'Escape') setText('');
              }}
              aria-label="新习惯"
              placeholder="想坚持什么？比如 每天喝水 / 早睡"
              className="min-h-10 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground/55"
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
              aria-label="添加习惯"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition active:scale-95 disabled:opacity-30"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          {habits.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-border/60 py-14 text-center">
              <Repeat2 className="mx-auto h-5 w-5 text-muted-foreground/40" />
              <p className="mt-3 text-[12.5px] text-muted-foreground">还没有习惯，先加一个</p>
            </div>
          ) : (
            habits.map((h) => {
              const done = isDone(h.id);
              const n = streak(h.id);
              return (
                <div key={h.id} className="rounded-2xl border border-border/50 bg-background/55">
                  <div className="flex items-center gap-3 px-3.5 py-3">
                    <button
                      type="button"
                      aria-label={done ? `取消${h.title}` : `完成${h.title}`}
                      onClick={() => void toggle(h.id)}
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition ${
                        done ? 'border-foreground bg-foreground text-background' : 'border-border/80 text-muted-foreground'
                      }`}
                    >
                      <Check className="h-4 w-4" />
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14px] font-medium">{h.title}</p>
                      <p className="mt-0.5 flex items-center gap-1 text-[11.5px] text-muted-foreground">
                        <Flame className="h-3 w-3" /> {n > 0 ? `连续 ${n} 天` : '今天开始'}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {done && <span className="text-[11px] text-emerald-600 dark:text-emerald-400">今天已完成</span>}
                      <button
                        type="button"
                        aria-label={`删除${h.title}`}
                        data-testid={`habit-delete-${h.id}`}
                        onClick={() => setConfirmDel((prev) => (prev === h.id ? null : h.id))}
                        className="flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  {confirmDel === h.id && (
                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/40 px-3.5 py-2.5">
                      <span className="mr-auto text-[12px] leading-relaxed text-muted-foreground">删除这个习惯和打卡记录？</span>
                      <button
                        type="button"
                        data-testid={`habit-delete-cancel-${h.id}`}
                        onClick={() => setConfirmDel(null)}
                        className="h-9 rounded-full border border-border px-3.5 text-[12px] text-foreground"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        data-testid={`habit-delete-confirm-${h.id}`}
                        onClick={() => removeHabit(h.id)}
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
