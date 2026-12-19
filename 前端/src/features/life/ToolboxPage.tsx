import { ArrowLeft } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { LifeGrid } from '@/features/home/LifeGrid';
import { HomeWidgets } from '@/features/home/HomeWidgets';

/** 小屋组件：和首页同一套六张卡，不再维护第二套工具入口。 */
export function ToolboxPage() {
  const goBack = useBack();

  return (
    <div data-testid="toolbox-page" className="relative min-h-full pb-8">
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
          <p className="eyebrow">WIDGETS</p>
          <h1 className="text-[22px] font-semibold tracking-tight">小屋组件</h1>
        </div>
      </header>

      <div className="mt-2 space-y-2.5">
        <LifeGrid />
        <HomeWidgets />
      </div>
    </div>
  );
}
