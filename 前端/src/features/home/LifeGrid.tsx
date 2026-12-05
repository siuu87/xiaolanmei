import { Link } from 'react-router-dom';
import { ArrowUpRight, Heart, Images, NotebookPen, type LucideIcon } from 'lucide-react';

interface LifeEntry {
  to: string;
  label: string;
  hint: string;
  icon: LucideIcon;
}

const ENTRIES: LifeEntry[] = [
  { to: '/memorial', label: '纪念日', hint: '一起走过的日子', icon: Heart },
  { to: '/gallery', label: '相册', hint: '图像与瞬间', icon: Images },
  { to: '/diary', label: '日记本', hint: '一天里的光', icon: NotebookPen },
];

/**
 * 首页的「生活」入口：纪念日 / 相册 / 日记本 / 拾光。
 * 这些入口原先散在拾光钟面里，现在回到首页，拾光只负责滚轮选择。
 */
export function LifeGrid() {
  return (
    <section className="px-4" data-testid="home-life-grid">
      <div className="mb-2.5 flex items-center gap-2 px-0.5">
        <span className="eyebrow">生活 · LIFE</span>
        <span className="h-px flex-1 bg-border/60" aria-hidden />
      </div>
      <div className="grid grid-cols-3 gap-2.5">
        {ENTRIES.map((e) => {
          const Icon = e.icon;
          return (
            <Link
              key={e.to}
              to={e.to}
              data-testid={`home-life-${e.label}`}
              className="paper-card group flex min-h-[104px] flex-col justify-between p-3 transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_28px_60px_-44px_rgba(20,20,24,0.5)] active:scale-[0.985]"
            >
              <span className="flex items-start justify-between">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.055] text-foreground/75 dark:bg-white/[0.07] dark:text-foreground/80">
                  <Icon className="h-[15px] w-[15px]" strokeWidth={1.6} />
                </span>
                <ArrowUpRight className="h-3 w-3 text-muted-foreground/45 transition group-hover:text-foreground/70" />
              </span>
              <span className="mt-3 block">
                <span className="block text-[13px] font-medium tracking-tight text-foreground">{e.label}</span>
                <span className="mt-0.5 block text-[9.5px] leading-tight text-muted-foreground">{e.hint}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
