import { useEffect, useState } from 'react';
import { Check, Plus, Repeat, X } from 'lucide-react';
import { BottomSheet } from '@/components/BottomSheet';
import { cn } from '@/lib/utils';
import { isTodoDone, todayKey, useTodoStore, type RepeatType } from '@/features/home/todoStore';
import { deleteWish, fetchWishes, patchWish, type WishItem } from '@/features/wishlist/inspiration';

const REPEAT_LABEL: Record<RepeatType, string> = {
  none: '',
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
};

function dateStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
}

function weekdayName(): string {
  return ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][new Date().getDay()];
}

/**
 * 聊天左上角的小票待办。
 *
 * 数据有两个来源：
 * - 手动/以前 todo 表里的待办（useTodoStore）；
 * - AI 用 `wishlist_add(isTodo=true)` 写进灵感库的任务（plugin_wishlist）。
 * 两套历史数据都存在，所以这里合并成一张小票，不迁移、不丢旧数据。
 */
export function TodoReceiptSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const todos = useTodoStore((s) => s.todos);
  const loadTodos = useTodoStore((s) => s.load);
  const addTodo = useTodoStore((s) => s.addTodo);
  const toggleTodo = useTodoStore((s) => s.toggleTodo);
  const removeTodo = useTodoStore((s) => s.removeTodo);

  const [wishes, setWishes] = useState<WishItem[]>([]);
  const [draft, setDraft] = useState('');
  const [daily, setDaily] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    void Promise.all([loadTodos(), fetchWishes()])
      .then(([, list]) => {
        if (alive) setWishes(list);
      })
      .catch(() => {
        /* 灵感库没连上时，至少保留本地看到的 todo 列表 */
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pendingTodos = todos.filter((t) => !isTodoDone(t));
  const aiTodos = wishes.filter((w) => w.isTodo && !w.completed);
  const pending = pendingTodos.length + aiTodos.length;
  const today = todayKey();

  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    addTodo({ text, repeat: daily ? 'daily' : 'none' });
    setDraft('');
    setDaily(false);
  };

  const completeWish = async (item: WishItem) => {
    setWishes((prev) => prev.filter((w) => w.id !== item.id));
    try {
      await patchWish(item.id, { completed: true });
    } catch {
      setWishes((prev) => [item, ...prev]);
    }
  };

  const removeWish = async (item: WishItem) => {
    setWishes((prev) => prev.filter((w) => w.id !== item.id));
    try {
      await deleteWish(item.id);
    } catch {
      setWishes((prev) => [item, ...prev]);
    }
  };

  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} testid="chat-todo-sheet" maxHeight="max-h-[86vh]">
      <div className="px-4 pb-5 pt-1">
        <div className="todo-receipt mx-auto max-w-[390px] px-5 pb-5 pt-4">
          <div className="text-center">
            <p className="font-mono text-[8.5px] tracking-[0.34em] opacity-55">CALLISTO / DAILY</p>
            <h2 className="mt-1 font-serif text-[25px] font-semibold tracking-tight">今日小票</h2>
            <p className="mt-1 font-mono text-[9.5px] tracking-[0.12em] opacity-60">
              {dateStamp()} · {weekdayName()}
            </p>
          </div>

          <div className="my-3.5 border-t border-dashed border-current/25" />

          <div className="flex items-center justify-between font-mono text-[8.5px] uppercase tracking-[0.16em] opacity-50">
            <span>Item</span>
            <span>Qty</span>
          </div>

          <div className="mt-1.5 space-y-0.5">
            {pending === 0 && !loading ? (
              <div className="py-10 text-center">
                <p className="font-serif text-[17px] opacity-75">今天还没有要记的事</p>
                <p className="mt-2 font-mono text-[9px] leading-relaxed tracking-wide opacity-45">
                  对 TA 说「记一下 …」
                  <br />
                  或者在这张小票最下面写一笔
                </p>
              </div>
            ) : (
              <>
                {pendingTodos.map((t, i) => (
                  <div key={t.id} className="group flex items-start gap-2.5 border-b border-dashed border-current/15 py-3 last:border-0">
                    <button
                      type="button"
                      onClick={() => toggleTodo(t.id)}
                      aria-label="标记完成"
                      className="mt-[1px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-current/45 transition hover:border-current/80"
                    >
                      <Check className="h-2.5 w-2.5 opacity-0 transition group-hover:opacity-30" />
                    </button>
                    <span className="w-5 shrink-0 pt-[2px] font-mono text-[9px] opacity-35">
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] leading-snug tracking-wide">{t.text}</p>
                      {t.note && <p className="mt-0.5 text-[9.5px] leading-relaxed opacity-45">{t.note}</p>}
                      {t.repeat !== 'none' && (
                        <p className="mt-1 inline-flex items-center gap-1 rounded-sm border border-current/20 px-1.5 py-[1px] font-mono text-[8px] tracking-wider opacity-60">
                          <Repeat className="h-2.5 w-2.5" />
                          {REPEAT_LABEL[t.repeat]}
                        </p>
                      )}
                    </div>
                    <span className="w-5 shrink-0 pt-[2px] text-center font-mono text-[9px] opacity-30">1</span>
                    <button
                      type="button"
                      onClick={() => removeTodo(t.id)}
                      aria-label="删除"
                      className="mt-1 shrink-0 opacity-20 transition hover:opacity-70"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}

                {aiTodos.map((w, i) => (
                  <div key={w.id} className="group flex items-start gap-2.5 border-b border-dashed border-current/15 py-3 last:border-0">
                    <button
                      type="button"
                      onClick={() => void completeWish(w)}
                      aria-label="标记完成"
                      className="mt-[1px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-current/45 transition hover:border-current/80"
                    >
                      <Check className="h-2.5 w-2.5 opacity-0 transition group-hover:opacity-30" />
                    </button>
                    <span className="w-5 shrink-0 pt-[2px] font-mono text-[9px] opacity-35">
                      {String(pendingTodos.length + i + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] leading-snug tracking-wide">{w.content}</p>
                      <p className="mt-1 inline-flex items-center gap-1 rounded-sm border border-current/20 px-1.5 py-[1px] font-mono text-[8px] tracking-wider opacity-55">
                        <span className="h-1 w-1 rounded-full bg-current" />
                        TA 记的
                      </p>
                    </div>
                    <span className="w-5 shrink-0 pt-[2px] text-center font-mono text-[9px] opacity-30">1</span>
                    <button
                      type="button"
                      onClick={() => void removeWish(w)}
                      aria-label="删除"
                      className="mt-1 shrink-0 opacity-20 transition hover:opacity-70"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </>
            )}
          </div>

          <div className="mt-3 border-t border-dashed border-current/25 pt-3">
            <div className="flex items-center justify-between font-mono text-[9px] tracking-[0.12em]">
              <span className="opacity-50">TOTAL</span>
              <span className="opacity-70">
                {pending} OPEN / {pendingTodos.length + aiTodos.length} ITEMS
              </span>
            </div>
            <p className="mt-1 font-mono text-[8px] tracking-[0.12em] opacity-35">
              STORE #{today.replace(/-/g, '')} · THANK YOU
            </p>
          </div>

          <div className="mt-3 flex h-5 items-end gap-[2px] opacity-25" aria-hidden>
            {Array.from({ length: 38 }).map((_, i) => (
              <span
                key={i}
                className="block bg-current"
                style={{ width: i % 5 === 0 ? 2 : 1, height: i % 3 === 0 ? 16 : 11 }}
              />
            ))}
          </div>
        </div>

        <div className="mx-auto mt-4 flex max-w-[390px] items-center gap-2">
          <button
            type="button"
            onClick={() => setDaily((v) => !v)}
            aria-pressed={daily}
            className={cn(
              'flex h-9 shrink-0 items-center gap-1 rounded-full border px-3 font-mono text-[9px] tracking-wider transition',
              daily
                ? 'border-foreground/30 bg-foreground text-background'
                : 'border-border bg-surface-2 text-muted-foreground',
            )}
          >
            <Repeat className="h-3 w-3" />
            每天
          </button>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit();
            }}
            placeholder="记一笔要做的…"
            aria-label="新增待办"
            className="paper-inset h-9 min-w-0 flex-1 px-3 text-[12px] text-foreground outline-none placeholder:text-muted-foreground/50 focus:border-primary/40"
          />
          <button
            type="button"
            onClick={submit}
            disabled={!draft.trim()}
            aria-label="添加待办"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition active:scale-95 disabled:opacity-30"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
