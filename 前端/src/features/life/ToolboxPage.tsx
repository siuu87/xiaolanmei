import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, BarChart3, Flame, Sparkles, Target, Timer, Wallet } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { QuickParseSheet } from './QuickParseSheet';

const TOOLS = [
  { to: '/ledger', label: '账本', note: '收支 · 月度结余', Icon: Wallet },
  { to: '/habits', label: '习惯', note: '每天打一个勾', Icon: Flame },
  { to: '/goals', label: '目标', note: '想做到的事', Icon: Target },
  { to: '/focus', label: '专注', note: '一个番茄钟', Icon: Timer },
  { to: '/timeline', label: '时间线', note: '所有记录汇成一条', Icon: Sparkles },
  { to: '/diary/stats', label: '手帐统计', note: '天数 · 字数 · 连续', Icon: BarChart3 },
];

/** 工具箱：把记录类工具收在一页，首页只留一个入口，不抢关系主线。 */
export function ToolboxPage() {
  const goBack = useBack();
  const [quickOpen, setQuickOpen] = useState(false);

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
        <button
          type="button"
          onClick={() => setQuickOpen(true)}
          className="paper-card flex w-full items-center gap-3 p-4 text-left transition active:scale-[0.99]"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] text-foreground/75">
            <Sparkles className="h-4 w-4" strokeWidth={1.6} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium">AI 速记</span>
            <span className="mt-0.5 block text-[10px] text-muted-foreground">
              一句话，AI 拆成此刻 / 待办 / 账本
            </span>
          </span>
          <ArrowUpRight className="h-4 w-4 text-muted-foreground/45" />
        </button>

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

      <QuickParseSheet open={quickOpen} onClose={() => setQuickOpen(false)} />
    </div>
  );
}
