import { useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, BookOpen, Camera, PenLine, Sticker } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { useDiaryStore } from './diaryStore';

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function monthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(key: string): string {
  return `${Number(key.slice(5, 7))} 月`;
}

/** 手帐统计：日记本 / 记录天数 / 字数 / 照片 / 贴纸 / 连续天数 / 近半年。 */
export function DiaryStatsPage() {
  const goBack = useBack();
  const entries = useDiaryStore((s) => s.entries);
  const books = useDiaryStore((s) => s.books);
  const stickers = useDiaryStore((s) => s.stickers);
  const slips = useDiaryStore((s) => s.slips);
  const load = useDiaryStore((s) => s.load);

  useEffect(() => {
    void load();
  }, [load]);

  const stats = useMemo(() => {
    const days = new Set(entries.map((e) => e.date));
    const words = entries.reduce((sum, e) => sum + (e.content || '').replace(/\s/g, '').length, 0);
    const photos = entries.reduce((sum, e) => sum + (e.images?.length ?? 0), 0);
    const today = new Date();
    let streak = 0;
    for (let i = 0; i < 400; i += 1) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      if (!days.has(iso(d))) break;
      streak += 1;
    }
    const months = Array.from({ length: 6 }, (_, i) => {
      const d = new Date(today.getFullYear(), today.getMonth() - (5 - i), 1);
      const key = monthKey(d);
      return { key, label: monthLabel(key), count: entries.filter((e) => e.date.startsWith(key)).length };
    });
    const max = Math.max(1, ...months.map((m) => m.count));
    const byBook = new Map<string, number>();
    for (const e of entries) byBook.set(e.bookId || 'book-me', (byBook.get(e.bookId || 'book-me') || 0) + 1);
    const topBooks = [...byBook.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id, count]) => ({ name: books.find((b) => b.id === id)?.name || '我的日记', count }));
    return { days: days.size, words, photos, streak, months, max, topBooks };
  }, [books, entries]);

  return (
    <div data-testid="diary-stats-page" className="relative min-h-full pb-8">
      <header className="rail-inset rail-inset-full sticky top-0 z-20 flex items-center gap-3 bg-[var(--page-bg)]/90 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))] backdrop-blur-xl">
        <button
          type="button"
          aria-label="返回"
          onClick={goBack}
          className="flex h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-background/70"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">DIARY / STATS</p>
          <h1 className="text-[22px] font-semibold tracking-tight">手帐统计</h1>
        </div>
      </header>

      <div className="space-y-3 px-4">
        <div className="paper-card grid grid-cols-4 divide-x divide-border/40 py-4 text-center">
          {[
            { label: '天', value: stats.days },
            { label: '篇', value: entries.length },
            { label: '字', value: stats.words },
            { label: '照片', value: stats.photos },
          ].map((item) => (
            <div key={item.label}>
              <p className="text-[18px] font-semibold tabular-nums">{item.value}</p>
              <p className="mt-0.5 text-[9px] tracking-[0.12em] text-muted-foreground">{item.label}</p>
            </div>
          ))}
        </div>

        <div className="paper-card px-4 py-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[11px] font-medium">连续记录</p>
              <p className="mt-0.5 text-[9.5px] text-muted-foreground">今天也算，断了就从今天重新数</p>
            </div>
            <p className="text-[24px] font-semibold tabular-nums">
              {stats.streak}
              <span className="ml-1 text-[10px] font-normal text-muted-foreground">天</span>
            </p>
          </div>
        </div>

        <div className="paper-card px-4 py-3">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-medium">近半年</p>
            <p className="text-[9.5px] text-muted-foreground">按天写入</p>
          </div>
          <div className="mt-3 grid grid-cols-6 gap-2">
            {stats.months.map((m) => (
              <div key={m.key} className="flex min-w-0 flex-col items-center">
                <span className="h-3 text-[9px] text-muted-foreground">{m.count || ''}</span>
                <div className="mt-1 flex h-16 w-full items-end">
                  <div
                    className="w-full rounded-t-md bg-foreground/65 transition-all"
                    style={{ height: `${Math.max(4, (m.count / stats.max) * 56)}px` }}
                  />
                </div>
                <span className="mt-1 text-[8.5px] text-muted-foreground">{m.label}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="paper-card overflow-hidden">
          <div className="flex items-center gap-2 px-4 py-3">
            <BookOpen className="h-4 w-4 text-muted-foreground" />
            <span className="text-[11px] font-medium">本子</span>
            <span className="ml-auto text-[9.5px] text-muted-foreground">{books.length} 本</span>
          </div>
          {stats.topBooks.length === 0 ? (
            <p className="px-4 pb-4 text-[10.5px] text-muted-foreground">还没有写下第一页。</p>
          ) : (
            stats.topBooks.map((b) => (
              <div key={b.name} className="flex items-center gap-2 border-t border-border/40 px-4 py-2.5">
                <PenLine className="h-3.5 w-3.5 text-muted-foreground/60" />
                <span className="min-w-0 flex-1 truncate text-[11.5px]">{b.name}</span>
                <span className="text-[10px] tabular-nums text-muted-foreground">{b.count} 篇</span>
              </div>
            ))
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="rounded-2xl border border-border/50 bg-background/55 px-3.5 py-3">
            <Camera className="h-4 w-4 text-muted-foreground/60" />
            <p className="mt-2 text-[12px] font-medium">{stats.photos} 张照片</p>
            <p className="mt-0.5 text-[9.5px] text-muted-foreground">贴在纸上的瞬间</p>
          </div>
          <div className="rounded-2xl border border-border/50 bg-background/55 px-3.5 py-3">
            <Sticker className="h-4 w-4 text-muted-foreground/60" />
            <p className="mt-2 text-[12px] font-medium">{stickers.length} 张贴纸</p>
            <p className="mt-0.5 text-[9.5px] text-muted-foreground">还有 {slips.length} 张纸条</p>
          </div>
        </div>

        <Link
          to="/diary"
          className="flex items-center justify-center gap-1.5 rounded-full border border-border/60 py-2.5 text-[11px] text-muted-foreground"
        >
          打开手帐本 <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </div>
  );
}
