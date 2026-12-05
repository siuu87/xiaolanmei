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
import { LetterInboxCard } from '@/features/notes/LetterInboxCard';
import { GiftBoxCard } from '@/features/home/GiftBoxCard';
import { AsciiFishTank } from '@/features/home/AsciiFishTank';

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
const LOOP = [...BLOCKS, ...BLOCKS, ...BLOCKS];
const N = BLOCKS.length;
const START = N;

/**
 * 拾光 · 无限滚轮
 *
 * 2026-12-05：把原来的有限列表改成三份首尾相接的滚轮。
 * 滚到第一份/第三份边缘时，悄悄跳回中间那一份的同一项；
 * 指针、滚轮、触摸都能一直转，不会在 watch / goodnight 卡住。
 */
export function TogetherPage() {
  const navigate = useNavigate();
  const goBack = useBack();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [activeLoop, setActiveLoop] = useState(START);
  const active = ((activeLoop % N) + N) % N;
  const raf = useRef<number | null>(null);
  const recenteringUntil = useRef(0);

  const itemTop = (loopIndex: number) => {
    const el = scrollRef.current;
    const child = el?.children[loopIndex + 1] as HTMLElement | undefined;
    return child ? child.offsetTop : 0;
  };

  const scrollToLoop = (loopIndex: number, smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    const top = itemTop(loopIndex) - (el.clientHeight - ITEM_H) / 2;
    el.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    requestAnimationFrame(() => scrollToLoop(START, false));
  }, []);

  const onScroll = () => {
    if (raf.current || performance.now() < recenteringUntil.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = null;
      const el = scrollRef.current;
      if (!el) return;

      const center = el.scrollTop + el.clientHeight / 2;
      let best = START;
      let dist = Infinity;
      for (let i = 0; i < LOOP.length; i++) {
        const child = el.children[i + 1] as HTMLElement | undefined;
        if (!child) continue;
        const c = child.offsetTop + child.offsetHeight / 2;
        const d = Math.abs(c - center);
        if (d < dist) {
          dist = d;
          best = i;
        }
      }

      // 快到首/尾时，跳到中间副本的同一项，用户感觉不到边界。
      if (best < N / 2 || best >= LOOP.length - N / 2) {
        const target = START + (best % N);
        const child = el.children[target + 1] as HTMLElement | undefined;
        if (child) {
          recenteringUntil.current = performance.now() + 180;
          el.scrollTop = child.offsetTop - (el.clientHeight - ITEM_H) / 2;
          setActiveLoop(target);
          return;
        }
      }

      setActiveLoop(best);
    });
  };

  const choose = (loopIndex: number) => {
    const logical = loopIndex % N;
    if (logical === active) {
      navigate(BLOCKS[logical].to);
      return;
    }
    // 选离当前项最近的方向，不要从第一份横跨到第三份
    let delta = logical - active;
    if (delta > N / 2) delta -= N;
    if (delta < -N / 2) delta += N;
    scrollToLoop(activeLoop + delta);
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
            {LOOP.map((b, i) => {
              const selected = i === activeLoop;
              const Icon = b.icon;
              return (
                <button
                  key={`${b.key}-${i}`}
                  type="button"
                  onClick={() => choose(i)}
                  data-testid={`together-wheel-item-${b.key}`}
                  data-loop-index={i}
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

        {/* 从首页搬来的小物件：深夜来信 / 礼物盒 / 鱼缸 */}
        <section className="mt-8 pb-2" data-testid="together-objects">
          <div className="mb-3 flex items-center gap-2 px-0.5">
            <span className="eyebrow">角落 · CORNER</span>
            <span className="h-px flex-1 bg-border/60" aria-hidden />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <LetterInboxCard className="aspect-[8/5] w-full" />
            <GiftBoxCard />
          </div>
          <div className="paper-card mt-3 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[10px] tracking-[0.22em] text-muted-foreground">鱼缸 · AQUARIUM</span>
              <span className="text-[9px] text-muted-foreground/60">点一下投喂</span>
            </div>
            <div className="h-[148px] overflow-hidden rounded-2xl">
              <AsciiFishTank className="h-full w-full" />
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
