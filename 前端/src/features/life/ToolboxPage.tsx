import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, BarChart3, BookOpen, CalendarDays, Flame, Heart, Target, Timer, Wallet, Sparkles } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { useLifeStore } from './lifeStore';

const TOOLS = [
  { to: '/ledger', label: '账本', note: '收支 · 月度结余', Icon: Wallet },
  { to: '/habits', label: '习惯', note: '每天打一个勾', Icon: Flame },
  { to: '/goals', label: '目标', note: '想做到的事', Icon: Target },
  { to: '/focus', label: '专注', note: '一个番茄钟', Icon: Timer },
  { to: '/timeline', label: '时间线', note: '所有记录汇成一条', Icon: Sparkles },
  { to: '/diary', label: '日记', note: '一页一页写', Icon: BookOpen },
  { to: '/diary/stats', label: '手帐统计', note: '天数 · 字数 · 连续', Icon: BarChart3 },
  { to: '/schedule', label: '课程表', note: '这周上什么', Icon: CalendarDays },
  { to: '/memorial', label: '纪念日', note: '一起走过的日子', Icon: Heart },
];

/** 工具箱：把记录类工具收在一页，首页只留一个入口，不抢关系主线。 */
export function ToolboxPage() {
  const goBack = useBack();
  const records = useLifeStore((s) => s.records);

  const count = (kind: string) => records.filter((r) => r.kind === kind).length;
  const stats = [
    { label: '此刻', value: count('quick') },
    { label: '账本', value: count('ledger') },
    { label: '习惯', value: count('habit') },
    { label: '目标', value: count('goal') },
  ];

  return (
    <div data-testid="toolbox-page" className="relative min-h-full pb-8">
      <header className="sticky top-0 z-20 flex items-center gap-3 bg-[var(--page-bg)]/90 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))] backdrop-blur-xl">
        <button type="button" aria-label="返回" onClick={goBack} className="flex h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-background/70">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">TOOLBOX</p>
          <h1 className="text-[22px] font-semibold tracking-tight">工具箱</h1>
        </div>
      </header>

      <div className="px-4">
        <div className="paper-card grid grid-cols-4 divide-x divide-border/40 py-4">
          {stats.map((s) => (
            <div key={s.label} className="text-center">
              <p className="text-[18px] font-semibold tabular-nums">{s.value}</p>
              <p className="mt-0.5 text-[9px] tracking-[0.1em] text-muted-foreground">{s.label}</p>
            </div>
          ))}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          {TOOLS.map(({ to, label, note, Icon }) => (
            <Link
              key={to}
              to={to}
              className="group flex min-h-[92px] flex-col justify-between rounded-2xl border border-border/50 bg-background/55 p-3.5 transition hover:border-border"
            >
              <div className="flex items-start justify-between">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-foreground/[0.055] text-foreground/65">
                  <Icon className="h-4 w-4" />
                </span>
                <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground/40 transition group-hover:text-muted-foreground" />
              </div>
              <div>
                <p className="text-[12.5px] font-medium">{label}</p>
                <p className="mt-0.5 text-[9.5px] text-muted-foreground">{note}</p>
              </div>
            </Link>
          ))}
        </div>

        <p className="mt-5 text-center text-[9px] tracking-[0.14em] text-muted-foreground/50">CALLISTO · LIFE TOOLS</p>
      </div>
    </div>
  );
}
