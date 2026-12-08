import { useState } from 'react';
import { WindNoteWidget } from './WindNoteWidget';
import { LifeGrid } from './LifeGrid';
import { HomeWidgets } from './HomeWidgets';
import { CalendarCard } from './CalendarCard';
import { useNotesStore } from '@/features/notes/notesStore';
import { loveDays, LOVE_START } from '@/features/shell/loveDays';
import { MemorialRings } from './MemorialRings';
import { MomentCard } from '@/features/life/MomentCard';
import { useAppVersion } from '@/lib/useAppVersion';

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

/** 取信件正文首行：跳过开头单独成行的日期（YYYY.M.D）与空行，作为「他写的话」 */
function firstLetterLine(content: string): string | null {
  const line = content
    .split('\n')
    .map((s) => s.trim())
    .find((s) => s && !/^\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2}$/.test(s));
  return line ?? null;
}

/**
 * 首页 · 完全对齐设计稿（首页稿 2:1 连续长页）：
 * 刊头 2:2 → DAILY 2:35 → 日历卡 2:38 → 待办卡 77:705 →
 * 小组件一排（左 Token ｜ 右 信封居中 + 小挂件位、礼物盒 + 小程序占位）→
 * 课程卡 2:155 → 模块分隔 5:8 + 模块卡 → 页脚 2:183。
 *
 * 置顶纪念日不再展示（2026-11-04 用户定）；刊头下的一句话 = 他写的最新一封信念首行，
 * 没有信就不显示，不再放本地拼的问候语。
 */
export function HomePage() {
  const appVersion = useAppVersion();
  const notes = useNotesStore((s) => s.notes);
  const [momentDate, setMomentDate] = useState<string | null>(null);
  const now = new Date();
  const days = loveDays(now);
  const startDate = `${LOVE_START.y}.${LOVE_START.m}.${LOVE_START.d}`;

  // 他写的话：最新一封信念的首行（跳过开头单独成行的日期与空行）；没有就不展示
  const latestNote = notes[0] ?? null;
  const aiLine = latestNote ? firstLetterLine(latestNote.content) : null;

  return (
    <div className="relative min-h-full bg-page-bg text-foreground">
      <div className="relative mx-auto w-full max-w-md px-4 py-5">
        {/* 顶部环境光，营造呼吸感 */}
        <div aria-hidden className="page-wash pointer-events-none absolute inset-x-0 top-0 h-52" />

        {/* 刊头：头像已经分到「我的」和聊天页名字里，小屋这里只留在一起的日子。 */}
        <header className="rise-in relative mb-5 pt-1">
          <p className="eyebrow mb-1">
            {startDate} · 周{WEEK[now.getDay()]}
          </p>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="display flex items-baseline gap-1.5 leading-none">
                <span className="text-[13px] font-normal text-muted-foreground">已经在一起</span>
                <span className="text-[34px] font-semibold tracking-tight text-foreground">{days}</span>
                <span className="text-[13px] font-normal text-muted-foreground">天</span>
              </p>
              {aiLine && (
                <p className="mt-2.5 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">
                  {aiLine}
                </p>
              )}
            </div>
            <WindNoteWidget compact />
          </div>
        </header>

        {/* 纪念日圆环倒数排（三十四改）：今天反色高亮、快到的排前面，点进 /memorial */}
        <MemorialRings />

        <div className="mt-4">
          <MomentCard
            date={momentDate ?? undefined}
            onDateReset={() => setMomentDate(null)}
          />
        </div>

        <div className="relative mt-4 space-y-4">
          {/* 日历：一张卡里同时有日期大字和月历 */}
          <CalendarCard
            onMomentDate={(date) => {
              setMomentDate(date);
              window.setTimeout(() => {
                document.getElementById('home-moment')?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'center',
                });
              }, 60);
            }}
          />

          {/* 生活入口与三个小屋小组件：不留分组标题，六张卡直接排成两行 */}
          <LifeGrid />
          <HomeWidgets />

          <footer className="flex items-center justify-between border-t border-border/70 pt-4 text-[11px] text-muted-foreground">
            <span className="tracking-wide">木星 · Callisto · v{appVersion?.version ?? '—'}</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
