import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '@/stores/appStore';

/**
 * 开屏（2026-11-25，银杏版）。
 *
 * 两套皮肤都是「一片银杏飘下来」：
 * - 默认：暖纸色背景 + 飘落的银杏叶；
 * - room：房间图 + 银杏叶落到桌面上（图本身有桌面、灯和窗）。
 *
 * 纯 CSS + 内联 SVG，不加载图片/模型；1.7 秒后淡出，点一下跳过；
 * `prefers-reduced-motion` 时叶子静止、只做淡出。
 */
const HOLD_MS = 1700;
const FADE_MS = 520;

interface Leaf {
  left: number;
  size: number;
  delay: number;
  duration: number;
  sway: number;
  spin: number;
  opacity: number;
}

/** 固定的一组叶子（不是每次随机，避免刷新时闪来闪去） */
const LEAVES: Leaf[] = Array.from({ length: 22 }, (_, i) => {
  const seed = (i * 9301 + 49297) % 233280;
  const r = seed / 233280;
  return {
    left: ((i * 47 + 5) % 100) + r * 4,
    size: 26 + ((i * 9) % 22),
    delay: -((i * 1.37) % 7),
    duration: 5.2 + ((i * 1.9) % 4.5),
    sway: 18 + ((i * 23) % 46),
    spin: 240 + ((i * 97) % 420),
    opacity: 0.7 + ((i * 13) % 30) / 100,
  };
});

function GinkgoLeaf({ leaf }: { leaf: Leaf }) {
  return (
    <span
      className="ginkgo-leaf"
      style={{
        left: `${leaf.left}%`,
        width: leaf.size,
        height: leaf.size,
        opacity: leaf.opacity,
        animationDelay: `${leaf.delay}s`,
        animationDuration: `${leaf.duration}s`,
        // 让每片叶子左右摆动的幅度/方向不同
        ['--sway' as string]: `${leaf.sway}px`,
        ['--spin' as string]: `${leaf.spin}deg`,
      }}
    >
      <svg viewBox="0 0 32 32" className="h-full w-full">
        {/* 银杏叶：底部叶柄 + 上面扇形叶片，顶端一个小缺口 */}
        <path
          d="M16 21 L5 10 A13 13 0 0 1 15 5 L16 8 L17 5 A13 13 0 0 1 27 10 Z"
          fill="#d9a63f"
          stroke="#b97f2c"
          strokeWidth="0.6"
          strokeLinejoin="round"
        />
        <path d="M16 21V29" stroke="#a97c34" strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
      </svg>
    </span>
  );
}

export function SplashScreen() {
  const skin = useAppStore((s) => s.skin);
  const key = `blueberry.splash.ginkgo.${skin}`;
  const [visible, setVisible] = useState(() => {
    try {
      return !sessionStorage.getItem(key);
    } catch {
      return true;
    }
  });
  const [fading, setFading] = useState(false);
  const reduce = useRef(false);

  useEffect(() => {
    try {
      reduce.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      reduce.current = false;
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    try {
      sessionStorage.setItem(key, '1');
    } catch {
      /* 隐私模式忽略 */
    }
    const hold = reduce.current ? 800 : HOLD_MS;
    const t1 = window.setTimeout(() => setFading(true), hold);
    const t2 = window.setTimeout(() => setVisible(false), hold + FADE_MS);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [visible, key]);

  if (!visible) return null;

  const skip = () => {
    if (fading) return;
    setFading(true);
    window.setTimeout(() => setVisible(false), 360);
  };

  const room = skin === 'jupiter';

  return createPortal(
    <div
      data-testid="splash-screen"
      onClick={skip}
      onTouchStart={skip}
      className="fixed inset-0 z-[5000] overflow-hidden transition-opacity duration-[520ms]"
      style={{ opacity: fading ? 0 : 1, pointerEvents: fading ? 'none' : 'auto' }}
      aria-hidden
    >
      {room ? (
        <>
          <img
            src="/splash/room-home.jpg"
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            style={{ animation: reduce.current ? undefined : 'room-push 7s cubic-bezier(0.22, 1, 0.36, 1) both' }}
          />
          <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(20,12,6,0.35),rgba(20,12,6,0.08)_40%,rgba(20,12,6,0.45))]" />
        </>
      ) : (
        <>
          <div className="absolute inset-0 bg-[#f2eee4]" />
          <div className="absolute inset-0 bg-[radial-gradient(80%_60%_at_50%_20%,rgba(255,252,245,0.95),transparent_70%),radial-gradient(70%_50%_at_80%_90%,rgba(214,196,160,0.35),transparent_70%)]" />
          <div className="pointer-events-none absolute -left-10 top-1/3 h-40 w-40 rounded-full bg-[#d9c38f]/20 blur-3xl" />
          <div className="pointer-events-none absolute -right-12 bottom-1/4 h-52 w-52 rounded-full bg-[#c9a25a]/15 blur-3xl" />
        </>
      )}

      {/* 银杏叶：两层，深浅错开 */}
      <div className="pointer-events-none absolute inset-0">
        {LEAVES.map((leaf, i) => (
          <GinkgoLeaf key={i} leaf={leaf} />
        ))}
      </div>

      {/* 底部只有一层很淡的暖光，不再放品牌字，保持“一片银杏落下来”的感觉 */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[26%] bg-gradient-to-t from-black/25 to-transparent" />
    </div>,
    document.body,
  );
}
