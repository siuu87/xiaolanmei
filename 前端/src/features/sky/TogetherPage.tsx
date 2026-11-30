import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Tv,
  BookOpen,
  Images,
  Moon,
  Utensils,
  NotebookPen,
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
  { key: 'gallery', label: 'gallery', hint: '相册 · 图像记忆', to: '/gallery', icon: Images },
  { key: 'food', label: 'food', hint: '食谱 · 今天吃什么', to: '/food', icon: Utensils },
  { key: 'diary', label: 'diary', hint: '日记 · 一天的时刻', to: '/diary', icon: NotebookPen },
  { key: 'memorial', label: 'memorial', hint: '纪念日 · 一起走过', to: '/memorial', icon: Heart },
  { key: 'wishlist', label: 'wishlist', hint: '灵感 · 收进来的句子', to: '/wishlist', icon: Lightbulb },
  { key: 'moments', label: 'moments', hint: '心动收藏', to: '/moments', icon: Heart },
  { key: 'schedule', label: 'schedule', hint: '课程表 · 一周安排', to: '/schedule', icon: GraduationCap },
  { key: 'games', label: 'games', hint: '游戏屋 · 一起玩', to: '/games', icon: Gamepad2 },
  { key: 'goodnight', label: 'goodnight', hint: '哄睡 · 陪睡', to: '/goodnight', icon: Moon },
];

const ITEM_H = 82;

/**
 * together · 滚轮选择（2026-11-29）
 *
 * 不再是四张平铺卡，而是「日夜相伴」式竖向滚轮：
 * 中间一格高亮，上下滚动吸附；停在哪就选哪，再点「进入」。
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
    <div className="relative flex min-h-full flex-col overflow-hidden bg-[var(--cal-bg)] text-[var(--cal-ink)]">
      <div className="pointer-events-none absolute -left-24 top-10 h-72 w-72 rounded-full bg-cyan-400/10 blur-3xl" />
      <div className="pointer-events-none absolute -right-20 bottom-0 h-64 w-64 rounded-full bg-sky-500/10 blur-3xl" />

      <div className="relative mx-auto flex w-full max-w-md flex-1 flex-col px-5 pb-8 pt-7">
        <header className="relative mb-2 flex items-center">
          <button
            type="button"
            onClick={goBack}
            aria-label="返回"
            className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--cal-muted)] transition hover:bg-[var(--cal-accent-soft)]"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="absolute left-1/2 -translate-x-1/2 text-center">
            <p className="text-[9px] tracking-[0.42em] text-[var(--cal-muted)]">MOMENTS</p>
            <h1 className="mt-1 font-serif text-[17px] tracking-[0.18em] text-[var(--cal-ink)]">拾光</h1>
          </div>
        </header>

        <p className="mb-1 mt-5 text-center text-[11px] tracking-[0.12em] text-[var(--cal-muted)]">
          滚到哪个，就陪你去哪
        </p>

        {/* 滚轮 */}
        <div className="relative mt-3 h-[410px]">
          {/* 中间高亮框 */}
          <div
            className="pointer-events-none absolute inset-x-3 top-1/2 z-10 -translate-y-1/2 rounded-2xl border border-[var(--cal-line)] bg-[var(--cal-accent-soft)]"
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
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border transition ${
                        selected
                          ? 'border-[var(--cal-accent)] bg-[var(--cal-accent-soft)] text-[var(--cal-accent)]'
                          : 'border-[var(--cal-line)] bg-[var(--cal-panel)] text-[var(--cal-muted)]'
                      }`}
                    >
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 text-left">
                      <span
                        className={`block truncate font-serif tracking-[0.14em] ${
                          selected ? 'text-[19px] text-[var(--cal-ink)]' : 'text-[16px] text-[var(--cal-muted)]'
                        }`}
                      >
                        {b.label}
                      </span>
                      <span className="mt-0.5 block text-[10.5px] tracking-[0.1em] text-[var(--cal-muted)]">{b.hint}</span>
                    </span>
                  </span>
                  {selected && <ChevronRight className="h-4 w-4 shrink-0 text-[var(--cal-accent)]" />}
                </button>
              );
            })}
            <div style={{ height: (410 - ITEM_H) / 2 }} aria-hidden />
          </div>
        </div>

        <div className="mt-4 flex items-center justify-center gap-3 text-[var(--cal-muted)]">
          <ChevronUp className="h-3.5 w-3.5" />
          <span className="text-[10px] tracking-[0.25em]">SCROLL</span>
          <ChevronDown className="h-3.5 w-3.5" />
        </div>

        <button
          type="button"
          onClick={() => navigate(Current.to)}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl border border-[var(--cal-line)] bg-[var(--cal-btn)] py-3 text-[13px] tracking-[0.16em] text-[var(--cal-btn-ink)] shadow-[0_14px_40px_-24px_rgba(0,0,0,0.35)] transition hover:opacity-90 active:scale-[0.99]"
        >
          进入 {Current.label}
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
