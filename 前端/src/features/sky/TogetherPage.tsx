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

const STEP = 360 / BLOCKS.length;
const DIAL = 300;
const RADIUS = 122;

/** 把角度磨到最近的一格；顺时针/逆时针都取最短的那一格 */
function snapIndex(angle: number): number {
  const raw = Math.round(-angle / STEP);
  return ((raw % BLOCKS.length) + BLOCKS.length) % BLOCKS.length;
}

function angleForIndex(index: number): number {
  return -index * STEP;
}

/**
 * 拾光 · 钟面选择（2026-11-30）
 *
 * 11 个入口围着表盘，12 点方向是当前项；拖表盘 / 滚轮旋转，
 * 松手吸附到最近一格，点中间「进入」或再点当前图标进入。
 */
export function TogetherPage() {
  const navigate = useNavigate();
  const goBack = useBack();
  const dialRef = useRef<HTMLDivElement>(null);
  const [angle, setAngle] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const angleRef = useRef(0);
  const dragRef = useRef<{ pointer: number; start: number } | null>(null);

  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const active = snapIndex(angle);
  const Current = BLOCKS[active];

  const rotateTo = (index: number) => {
    const a = angleForIndex(index);
    angleRef.current = a;
    setAngle(a);
  };

  const pointerAngle = (e: React.PointerEvent<HTMLDivElement>): number => {
    const el = dialRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    return (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI;
  };

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { pointer: pointerAngle(e), start: angleRef.current };
    setDragging(true);
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    let delta = pointerAngle(e) - d.pointer;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    const next = d.start + delta;
    angleRef.current = next;
    setAngle(next);
  };

  const onUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    rotateTo(snapIndex(angleRef.current));
  };

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const dir = e.deltaY > 0 ? -1 : 1;
    const next = angleRef.current + dir * STEP;
    angleRef.current = next;
    setAngle(next);
    window.setTimeout(() => {
      if (!dragRef.current) rotateTo(snapIndex(angleRef.current));
    }, 80);
  };

  const pick = (i: number) => {
    if (i === active) {
      navigate(BLOCKS[i].to);
      return;
    }
    rotateTo(i);
  };

  return (
    <div className="relative flex min-h-full flex-col overflow-hidden bg-[var(--cal-bg)] text-[var(--cal-ink)]">
      <div className="pointer-events-none absolute -left-24 top-10 h-72 w-72 rounded-full bg-[var(--jp-moss)]/[0.08] blur-3xl" />
      <div className="pointer-events-none absolute -right-20 bottom-0 h-64 w-64 rounded-full bg-[var(--jp-shu)]/[0.05] blur-3xl" />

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
          转一圈，挑一个今天想去的地方
        </p>

        <div className="mt-4 flex flex-1 flex-col items-center">
          <div
            ref={dialRef}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onWheel={onWheel}
            data-testid="together-clock"
            className="relative touch-none select-none rounded-full border border-[var(--cal-line)] bg-[var(--cal-panel)] shadow-[0_24px_70px_-40px_rgba(0,0,0,0.45)]"
            style={{ width: DIAL, height: DIAL, maxWidth: '100%' }}
          >
            {/* 12 个钟点刻度 */}
            {Array.from({ length: 12 }).map((_, i) => (
              <span
                key={i}
                aria-hidden
                className="pointer-events-none absolute left-1/2 top-1/2 origin-top bg-[var(--cal-line)]"
                style={{
                  width: i % 3 === 0 ? 2 : 1,
                  height: i % 3 === 0 ? 10 : 6,
                  transform: `rotate(${i * 30}deg) translateY(-${DIAL / 2 - 10}px)`,
                }}
              />
            ))}

            {/* 12 点指针 */}
            <span className="pointer-events-none absolute left-1/2 top-4 z-20 -translate-x-1/2 text-[9px] tracking-[0.2em] text-[var(--cal-accent)]">
              ▲
            </span>

            {/* 表盘上的 11 个入口 */}
            {BLOCKS.map((b, i) => {
              const Icon = b.icon;
              const isActive = i === active;
              const a = i * STEP + angle;
              return (
                <button
                  key={b.key}
                  type="button"
                  onClick={() => pick(i)}
                  aria-label={b.label}
                  data-testid={`together-clock-item-${b.key}`}
                  data-active={isActive ? '1' : '0'}
                  className="absolute left-1/2 top-1/2 flex flex-col items-center gap-1"
                  style={{
                    transform: `translate(-50%, -50%) rotate(${a}deg) translateY(-${RADIUS}px) rotate(${-a}deg)`,
                    transition: dragging ? 'none' : 'transform 320ms cubic-bezier(.22,1,.36,1)',
                  }}
                >
                  <span
                    className={`flex h-10 w-10 items-center justify-center rounded-full border transition ${
                      isActive
                        ? 'border-[var(--cal-accent)] bg-[var(--cal-accent-soft)] text-[var(--cal-accent)] shadow-[0_0_20px_-6px_var(--cal-accent)]'
                        : 'border-[var(--cal-line)] bg-[var(--cal-bg)] text-[var(--cal-muted)]'
                    }`}
                  >
                    <Icon className="h-[17px] w-[17px]" />
                  </span>
                </button>
              );
            })}

            {/* 表盘中心：真实时间 + 当前项 + 进入 */}
            <div className="absolute inset-[70px] flex flex-col items-center justify-center rounded-full border border-[var(--cal-line)] bg-[var(--cal-bg)] px-3 text-center">
              <span className="font-serif text-[13px] tabular-nums tracking-[0.18em] text-[var(--cal-muted)]">
                {now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}
              </span>
              <span className="mt-1 max-w-full truncate font-serif text-[19px] tracking-[0.1em] text-[var(--cal-ink)]">
                {Current.label}
              </span>
              <span className="mt-0.5 max-w-full truncate text-[9.5px] text-[var(--cal-muted)]">{Current.hint}</span>
              <button
                type="button"
                onClick={() => navigate(Current.to)}
                className="mt-2 flex items-center gap-0.5 rounded-full bg-[var(--cal-btn)] px-3 py-1 text-[10.5px] text-[var(--cal-btn-ink)] transition active:scale-95"
              >
                进入 <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          </div>

          <p className="mt-4 flex items-center gap-2 text-[10px] tracking-[0.16em] text-[var(--cal-muted)]">
            <span>拖动表盘</span>
            <span className="h-1 w-1 rounded-full bg-[var(--cal-muted)]" />
            <span>滚轮旋转</span>
            <span className="h-1 w-1 rounded-full bg-[var(--cal-muted)]" />
            <span>12 点方向为当前</span>
          </p>
        </div>
      </div>
    </div>
  );
}
