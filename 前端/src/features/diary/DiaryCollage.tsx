import { useMemo } from 'react';

/**
 * 日记本里的「每日拼贴」装饰层。
 *
 * 用户 2026-12-10 给了 9 张排版参考：格纹纸、低饱和色块、细线、圆点、
 * 小圆弧和胶带。这里不换掉正文排版，只在纸面上随机铺一层「拼贴底」：
 * - 同一天 / 同一本书永远抽到同一版（按 date + bookId 做稳定哈希）；
 * - 我的日记：完整拼贴；
 * - TA 的日记：一部分日子纯文字，一部分只贴 1~2 个小装饰（按性格/书随机），
 *   不抢正文。
 */
interface Props {
  date: string;
  bookId: string;
  kind: 'me' | 'partner';
  w: number;
  h: number;
  /** 空页可以稍微明显一点；有正文时压得更淡 */
  hasContent: boolean;
}

type Shape = {
  x: number;
  y: number;
  w: number;
  h: number;
  rotate?: number;
  radius?: string;
  className: string;
};

type Preset = {
  shapes: Shape[];
  /** 一条很细的曲线 / 点线，null = 这版不画 */
  doodle: string | null;
  /** 极淡的方格纸底 */
  grid?: boolean;
};

const BLUE = 'bg-[#A9C7E8] dark:bg-[#33465C]';
const PINK = 'bg-[#F2C6D4] dark:bg-[#553947]';
const YELLOW = 'bg-[#F4DE8A] dark:bg-[#5A5130]';
const GREEN = 'bg-[#BFD8A6] dark:bg-[#3D513B]';
const LILAC = 'bg-[#C9C4E8] dark:bg-[#48435F]';
const CORAL = 'bg-[#F0A48F] dark:bg-[#5D3B35]';

/** 9 个排版，坐标都是百分比，尺寸跟着纸页走 */
const PRESETS: Preset[] = [
  {
    shapes: [
      { x: 7, y: 6, w: 20, h: 7, rotate: -2, radius: '2px', className: BLUE },
      { x: 7, y: 14, w: 10, h: 4, rotate: -3, radius: '1px', className: PINK },
      { x: 84, y: 12, w: 11, h: 11, radius: '999px', className: BLUE },
      { x: 7, y: 79, w: 32, h: 1, radius: '999px', className: LILAC },
      { x: 83, y: 76, w: 8, h: 3, radius: '1px', className: GREEN },
    ],
    doodle: 'M 18 26 C 26 33, 33 35, 35 43 M 21 25 l 0 4 M 20 28 l 4 0',
    grid: true,
  },
  {
    shapes: [
      { x: 8, y: 5, w: 8, h: 3, radius: '1px', className: GREEN },
      { x: 70, y: 4, w: 22, h: 7, rotate: 1, radius: '1px', className: YELLOW },
      { x: 76, y: 14, w: 12, h: 12, radius: '999px', className: PINK },
      { x: 76, y: 45, w: 16, h: 26, rotate: -1, radius: '2px', className: BLUE },
      { x: 8, y: 52, w: 45, h: 1, radius: '999px', className: LILAC },
      { x: 9, y: 65, w: 7, h: 7, radius: '999px', className: GREEN },
    ],
    doodle: 'M 14 39 C 18 42, 22 42, 25 39 M 55 20 l 3 0 M 58 23 l 0 3',
    grid: true,
  },
  {
    shapes: [
      { x: 34, y: 5, w: 28, h: 5, rotate: -1, radius: '1px', className: YELLOW },
      { x: 79, y: 29, w: 15, h: 18, rotate: 1, radius: '2px', className: BLUE },
      { x: 81, y: 50, w: 11, h: 28, rotate: -1, radius: '2px', className: BLUE },
      { x: 10, y: 72, w: 17, h: 1, radius: '999px', className: LILAC },
      { x: 79, y: 25, w: 5, h: 2, radius: '1px', className: CORAL },
    ],
    doodle: 'M 24 30 C 31 37, 31 48, 25 54 M 27 31 l 5 2 M 26 33 l 2 5',
    grid: true,
  },
  {
    shapes: [
      { x: 12, y: 28, w: 23, h: 10, rotate: -2, radius: '2px', className: LILAC },
      { x: 69, y: 17, w: 20, h: 14, rotate: 2, radius: '2px', className: GREEN },
      { x: 15, y: 44, w: 28, h: 1, radius: '999px', className: BLUE },
      { x: 80, y: 67, w: 8, h: 8, radius: '999px', className: PINK },
      { x: 9, y: 73, w: 26, h: 1, radius: '999px', className: YELLOW },
    ],
    doodle: 'M 48 34 C 55 32, 59 40, 55 45 M 59 45 l -1 4 M 57 44 l 4 1',
    grid: true,
  },
  {
    shapes: [
      { x: 37, y: 31, w: 30, h: 27, rotate: -2, radius: '50%', className: BLUE },
      { x: 66, y: 27, w: 13, h: 6, rotate: 1, radius: '1px', className: YELLOW },
      { x: 16, y: 61, w: 9, h: 4, rotate: -3, radius: '1px', className: GREEN },
      { x: 71, y: 72, w: 18, h: 1, radius: '999px', className: PINK },
      { x: 16, y: 78, w: 7, h: 2, radius: '1px', className: CORAL },
    ],
    doodle: 'M 22 45 C 28 48, 32 47, 36 44 M 78 38 l 3 4 M 78 42 l 4 0',
    grid: true,
  },
  {
    shapes: [
      { x: 8, y: 5, w: 24, h: 4, rotate: -1, radius: '1px', className: PINK },
      { x: 8, y: 10, w: 14, h: 4, rotate: 1, radius: '1px', className: BLUE },
      { x: 80, y: 6, w: 12, h: 20, rotate: 2, radius: '2px', className: YELLOW },
      { x: 8, y: 72, w: 18, h: 8, rotate: -2, radius: '2px', className: GREEN },
      { x: 72, y: 79, w: 18, h: 1, radius: '999px', className: LILAC },
    ],
    doodle: 'M 44 18 C 52 22, 55 29, 51 34 M 52 30 l 4 1 M 51 33 l 1 4',
    grid: true,
  },
  {
    shapes: [
      { x: 6, y: 24, w: 27, h: 2, rotate: -1, radius: '999px', className: PINK },
      { x: 6, y: 28, w: 18, h: 2, rotate: -1, radius: '999px', className: CORAL },
      { x: 69, y: 35, w: 19, h: 13, rotate: -2, radius: '2px', className: BLUE },
      { x: 75, y: 51, w: 12, h: 12, radius: '999px', className: PINK },
      { x: 7, y: 78, w: 35, h: 1, radius: '999px', className: GREEN },
      { x: 82, y: 76, w: 5, h: 5, radius: '999px', className: YELLOW },
    ],
    doodle: 'M 37 17 C 43 21, 44 28, 40 32 M 41 30 l 4 2 M 40 32 l 0 4',
    grid: true,
  },
  {
    shapes: [
      { x: 64, y: 5, w: 24, h: 18, radius: '50%', className: BLUE },
      { x: 70, y: 10, w: 12, h: 8, rotate: -2, radius: '1px', className: YELLOW },
      { x: 8, y: 32, w: 8, h: 8, radius: '999px', className: PINK },
      { x: 8, y: 45, w: 31, h: 1, radius: '999px', className: LILAC },
      { x: 8, y: 67, w: 26, h: 7, rotate: 1, radius: '2px', className: GREEN },
      { x: 76, y: 73, w: 10, h: 2, radius: '1px', className: CORAL },
    ],
    doodle: 'M 24 57 C 30 61, 34 60, 37 56 M 37 56 l 3 2 M 37 56 l 1 4',
    grid: true,
  },
  {
    shapes: [
      { x: 8, y: 6, w: 13, h: 13, rotate: -2, radius: '2px', className: PINK },
      { x: 21, y: 10, w: 16, h: 4, rotate: 1, radius: '1px', className: YELLOW },
      { x: 72, y: 22, w: 16, h: 10, rotate: 1, radius: '2px', className: BLUE },
      { x: 8, y: 68, w: 17, h: 10, rotate: -3, radius: '50%', className: GREEN },
      { x: 28, y: 73, w: 9, h: 9, radius: '999px', className: CORAL },
      { x: 71, y: 78, w: 19, h: 1, radius: '999px', className: LILAC },
    ],
    doodle: 'M 48 23 C 53 18, 59 20, 59 25 C 59 29, 52 30, 50 26 M 84 37 l 4 2 M 85 39 l 0 3',
    grid: true,
  },
];

/** TA 的日记：只贴一点，甚至什么都不贴 */
const LIGHT_PRESETS: Preset[] = [
  {
    shapes: [
      { x: 8, y: 7, w: 10, h: 4, rotate: -2, radius: '1px', className: PINK },
      { x: 82, y: 79, w: 6, h: 6, radius: '999px', className: GREEN },
    ],
    doodle: 'M 82 22 l 3 3 M 85 22 l 0 4',
    grid: true,
  },
  {
    shapes: [
      { x: 79, y: 10, w: 9, h: 9, radius: '999px', className: BLUE },
      { x: 8, y: 76, w: 22, h: 1, radius: '999px', className: LILAC },
    ],
    doodle: 'M 16 22 C 21 26, 22 31, 19 35',
    grid: true,
  },
  {
    shapes: [
      { x: 8, y: 30, w: 6, h: 2, radius: '1px', className: YELLOW },
      { x: 78, y: 70, w: 11, h: 7, rotate: 2, radius: '2px', className: CORAL },
    ],
    doodle: 'M 70 20 l 3 3 M 73 20 l 0 4',
    grid: true,
  },
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function DiaryCollage({ date, bookId, kind, w, h, hasContent }: Props) {
  const { preset, plain, light } = useMemo(() => {
    const seed = hash(`${bookId}:${date}`);
    const variant = seed % (kind === 'partner' ? 12 : 9);
    // TA 的日记：1/3 纯文字，其余只贴 1~2 个小装饰
    const plain = kind === 'partner' && variant % 3 === 0;
    const light = kind === 'partner' && !plain;
    const pool = light ? LIGHT_PRESETS : PRESETS;
    return {
      preset: pool[variant % pool.length],
      plain,
      light,
    };
  }, [bookId, date, kind]);

  if (plain) return null;

  const opacity = hasContent ? (light ? 'opacity-[0.4]' : 'opacity-[0.44]') : 'opacity-[0.68]';
  const darkOpacity = hasContent ? 'dark:opacity-[0.22]' : 'dark:opacity-[0.38]';

  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute inset-0 z-0 overflow-hidden ${opacity} ${darkOpacity}`}
      style={{ width: w, height: h }}
      data-testid="diary-collage"
      data-collage={light ? 'light' : 'full'}
    >
      {preset.grid && (
        <div
          className="absolute inset-0 opacity-[0.5]"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(122,143,168,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(122,143,168,0.22) 1px, transparent 1px)',
            backgroundSize: '18px 18px',
          }}
        />
      )}

      {preset.shapes.map((s, i) => (
        <span
          key={i}
          className={`absolute ${s.className}`}
          style={{
            left: `${s.x}%`,
            top: `${s.y}%`,
            width: `${s.w}%`,
            height: `${s.h}%`,
            borderRadius: s.radius,
            transform: s.rotate ? `rotate(${s.rotate}deg)` : undefined,
          }}
        />
      ))}

      {/* 有正文时不画小线稿：细竖线容易被误看成输入光标 */}
      {preset.doodle && (!hasContent || light) && (
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 text-[#8AA6C8] dark:text-[#8FA9BE]"
          width={w}
          height={h}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={preset.doodle} />
        </svg>
      )}
    </div>
  );
}
