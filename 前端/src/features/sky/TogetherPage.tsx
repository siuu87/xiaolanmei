import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Tv,
  BookOpen,
  Moon,
  Utensils,
  Heart,
  Lightbulb,
  GraduationCap,
  Gamepad2,
  ChevronRight,
  ArrowLeft,
  ChevronUp,
  ChevronDown,
  type LucideIcon,
} from 'lucide-react';
import { useBack } from '@/lib/navigateBack';

interface TogetherBlock {
  key: string;
  label: string;
  hint: string;
  to: string;
  icon: LucideIcon;
}

const BLOCKS: TogetherBlock[] = [
  { key: 'watch', label: 'watch', hint: '电视 · 片单', to: '/watch', icon: Tv },
  { key: 'read', label: 'read', hint: '书架 · 管理', to: '/library', icon: BookOpen },
  { key: 'food', label: 'food', hint: '食谱 · 今天吃什么', to: '/food', icon: Utensils },
  { key: 'wishlist', label: 'wishlist', hint: '灵感 · 收进来的句子', to: '/wishlist', icon: Lightbulb },
  { key: 'moments', label: 'moments', hint: '心动收藏', to: '/moments', icon: Heart },
  { key: 'schedule', label: 'schedule', hint: '课程表 · 一周安排', to: '/schedule', icon: GraduationCap },
  { key: 'games', label: 'games', hint: '游戏屋 · 一起玩', to: '/games', icon: Gamepad2 },
  { key: 'goodnight', label: 'goodnight', hint: '晚安 · 哄睡陪睡', to: '/goodnight', icon: Moon },
];

const ITEM_H = 82;

/**
 * 拾光 · 滚轮选择
 *
 * 2026-12-01 根据反馈恢复滚轮，移除钟面；日记 / 相册 / 纪念日回到首页，
 * 晚安并入拾光（底部导航不再单独占一格）。
 */
export function TogetherPage() {
  const navigate = useNavigate();
  const goBack = useBack();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const raf = useRef<number | null>(null);

  const scrollTo = (idx: number, smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    const child = el.children[idx + 1] as HTMLElement | undefined;
    if (!child) return;
    el.scrollTo({ top: child.offsetTop - (el.clientHeight - ITEM_H) / 2, behavior: smooth ? 'smooth' : 'auto' });
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    requestAnimationFrame(() => scrollTo(0, false));
  }, []);

  const onScroll = () => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = null;
      const el = scrollRef.current;
      if (!el) return;
      const center = el.scrollTop + el.clientHeight / 2;
      let best = 0;
      let dist = Infinity;
      for (let i = 0; i < BLOCKS.length; i++) {
        const child = el.children[i + 1] as HTMLElement | undefined;
        if (!child) continue;
        const c = child.offsetTop + child.offsetHeight / 2;
        const d = Math.abs(c - center);
        if (d < dist) {
          dist = d;
          best = i;
        }
      }
      setActive(best);
    });
  };

  const choose = (idx: number) => {
    if (idx === active) {
      navigate(BLOCKS[idx].to);
      return;
    }
    scrollTo(idx);
  };

  const Current = BLOCKS[active];

  return (
    <div className="relative flex min-h-full flex-col overflow-hidden bg-page-bg text-foreground">
      <div className="pointer-events-none absolute -left-24 top-10 h-72 w-72 rounded-full bg-black/[0.035] blur-3xl dark:bg-white/[0.035]" />
      <div className="pointer-events-none absolute -right-20 bottom-0 h-64 w-64 rounded-full bg-black/[0.025] blur-3xl dark:bg-white/[0.025]" />

      <div className="relative mx-auto flex w-full max-w-md flex-1 flex-col px-5 pb-8 pt-7">
        <header className="relative mb-2 flex items-center">
          <button
            type="button"
            onClick={goBack}
            aria-label="返回"
            className="icon-btn flex h-9 w-9 items-center justify-center text-muted-foreground transition hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="absolute left-1/2 -translate-x-1/2 text-center">
            <p className="eyebrow text-[9px] tracking-[0.38em]">MOMENTS</p>
            <h1 className="mt-1 text-[17px] font-medium tracking-[0.14em] text-foreground">拾光</h1>
          </div>
        </header>

        <p className="mb-1 mt-6 text-center text-[11px] tracking-[0.12em] text-muted-foreground">
          滚到哪个，就陪你去哪
        </p>

        <div className="relative mt-4 h-[410px]">
          <div
            className="pointer-events-none absolute inset-x-3 top-1/2 z-10 -translate-y-1/2 rounded-[22px] border border-[var(--cal-line)] bg-[var(--cal-accent-soft)]"
            style={{ height: ITEM_H }}
          />
          <div className="pointer-events-none absolute inset-x-0 top-0 z-20 h-24 bg-gradient-to-b from-[var(--cal-bg)] to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-24 bg-gradient-to-t from-[var(--cal-bg)] to-transparent" />

          <div
            ref={scrollRef}
            onScroll={onScroll}
            data-testid="together-wheel"
            className="wheel-scroll relative z-0 h-[410px] snap-y snap-mandatory overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{ scrollPaddingTop: (410 - ITEM_H) / 2, scrollPaddingBottom: (410 - ITEM_H) / 2 }}
          >
            <div style={{ height: (410 - ITEM_H) / 2 }} aria-hidden />
            {BLOCKS.map((b, i) => {
              const selected = i === active;
              const Icon = b.icon;
              return (
                <button
                  key={b.key}
                  type="button"
                  onClick={() => choose(i)}
                  data-testid={`together-wheel-item-${b.key}`}
                  data-active={selected ? '1' : '0'}
                  className="flex snap-center items-center justify-between gap-3 px-6 transition-[transform,opacity] duration-200"
                  style={{
                    height: ITEM_H,
                    transform: `scale(${selected ? 1 : 0.9})`,
                    opacity: selected ? 1 : 0.42,
                  }}
                >
                  <span className="flex min-w-0 items-center gap-4">
                    <span
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full border transition ${
                        selected
                          ? 'border-[var(--cal-accent)] bg-[var(--cal-accent)] text-[var(--cal-btn-ink)]'
                          : 'border-[var(--cal-line)] bg-[var(--cal-panel)] text-[var(--cal-muted)]'
                      }`}
                    >
                      <Icon className="h-[18px] w-[18px]" strokeWidth={1.6} />
                    </span>
                    <span className="min-w-0 text-left">
                      <span
                        className={`block truncate tracking-[0.02em] ${
                          selected ? 'text-[20px] font-semibold text-foreground' : 'text-[16px] font-normal text-muted-foreground'
                        }`}
                      >
                        {b.label}
                      </span>
                      <span className="mt-0.5 block text-[10.5px] tracking-[0.06em] text-muted-foreground">{b.hint}</span>
                    </span>
                  </span>
                  {selected && <ChevronRight className="h-4 w-4 shrink-0 text-foreground/60" />}
                </button>
              );
            })}
            <div style={{ height: (410 - ITEM_H) / 2 }} aria-hidden />
          </div>
        </div>

        <div className="mt-4 flex items-center justify-center gap-3 text-muted-foreground">
          <ChevronUp className="h-3.5 w-3.5" />
          <span className="text-[10px] tracking-[0.25em]">SCROLL</span>
          <ChevronDown className="h-3.5 w-3.5" />
        </div>

        <button
          type="button"
          onClick={() => navigate(Current.to)}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-full border border-[var(--cal-line)] bg-[var(--cal-btn)] py-3 text-[13px] tracking-[0.14em] text-[var(--cal-btn-ink)] shadow-[0_18px_50px_-30px_rgba(20,20,24,0.5)] transition hover:opacity-90 active:scale-[0.99]"
        >
          进入 {Current.label}
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
