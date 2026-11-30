import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, PenLine } from 'lucide-react';
import { useDiaryStore } from '@/features/diary/diaryStore';
import { diaryDayKey } from '@/features/diary/diaryData';

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 日历 + 日记合体卡（2026-11-30）
 * 月历上每天有日记就点一个小圆点；选中某天，下面直接列出这一天的日记。
 */
export function DiaryCalendarCard() {
  const navigate = useNavigate();
  const entries = useDiaryStore((s) => s.entries);
  const load = useDiaryStore((s) => s.load);
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selected, setSelected] = useState(() => ymd(new Date()));

  useEffect(() => {
    void load();
  }, [load]);

  const byDay = useMemo(() => {
    const map = new Map<string, typeof entries>();
    for (const e of entries) {
      const k = diaryDayKey(e);
      const arr = map.get(k) ?? [];
      arr.push(e);
      map.set(k, arr);
    }
    return map;
  }, [entries]);

  const cells = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const start = new Date(first);
    start.setDate(1 - first.getDay());
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [month]);

  const today = ymd(new Date());
  const selectedEntries = byDay.get(selected) ?? [];
  const monthLabel = `${month.getFullYear()} 年 ${month.getMonth() + 1} 月`;

  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));

  return (
    <div className="paper-card mx-4 p-4" data-testid="diary-calendar">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <p className="text-[10px] tracking-[0.24em] text-muted-foreground">DIARY CALENDAR</p>
          <p className="mt-0.5 text-[14px] font-medium text-foreground">{monthLabel}</p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => shift(-1)}
            aria-label="上个月"
            className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-2"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => shift(1)}
            aria-label="下个月"
            className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-2"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => navigate('/diary?new=1')}
            className="ml-1 flex items-center gap-1 rounded-full bg-primary px-2.5 py-1 text-[10.5px] text-primary-foreground"
          >
            <PenLine className="h-3 w-3" /> 写
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-y-1 text-center text-[10px] text-muted-foreground/70">
        {WEEK.map((w) => (
          <span key={w} className="py-1">
            {w}
          </span>
        ))}
        {cells.map((d) => {
          const key = ymd(d);
          const inMonth = d.getMonth() === month.getMonth();
          const has = (byDay.get(key)?.length ?? 0) > 0;
          const isSelected = key === selected;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setSelected(key)}
              className={`relative mx-auto flex h-8 w-8 items-center justify-center rounded-full text-[11.5px] transition ${
                isSelected
                  ? 'bg-primary text-primary-foreground'
                  : key === today
                    ? 'border border-primary/40 text-foreground'
                    : inMonth
                      ? 'text-foreground/80 hover:bg-surface-2'
                      : 'text-muted-foreground/30'
              }`}
            >
              {d.getDate()}
              {has && (
                <span
                  className={`absolute bottom-0.5 h-1 w-1 rounded-full ${
                    isSelected ? 'bg-primary-foreground' : 'bg-primary'
                  }`}
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="mt-3 border-t border-border/60 pt-3">
        {selectedEntries.length === 0 ? (
          <button
            type="button"
            onClick={() => navigate(`/diary?date=${selected}`)}
            className="w-full text-left text-[11.5px] text-muted-foreground"
          >
            这天还没有日记，点这里去写 →
          </button>
        ) : (
          <div className="space-y-1.5">
            {selectedEntries.slice(0, 3).map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() => navigate(`/diary?date=${selected}`)}
                className="flex w-full items-baseline gap-2 text-left"
              >
                <span className="shrink-0 text-[10px] text-muted-foreground">{e.time || '—'}</span>
                <span className="min-w-0 flex-1 truncate text-[11.5px] text-foreground/80">{e.content}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => navigate(`/diary?date=${selected}`)}
              className="text-[10.5px] text-primary"
            >
              打开这一天的日记 →
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
