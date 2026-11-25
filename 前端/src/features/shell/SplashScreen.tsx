import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '@/stores/appStore';

/**
 * 开屏（2026-11-25，银杏 SSR 版）。
 *
 * 参考白起 SSR 的感觉：**一片**银杏叶在风里慢慢落下来，不是一堆叶子。
 * - 默认主题：暖纸色 / 墨色（跟随系统深浅）背景 + 风线 + 微尘；
 * - room 主题：房间图 + 那片叶子落到桌面上。
 * 颜色跟随 `prefers-color-scheme`；系统切深浅时开屏当场跟着变。
 * 纯 CSS + 内联 SVG，不加载图片/模型；2.6 秒后淡出，点一下跳过。
 */
const HOLD_MS = 2600;
const FADE_MS = 600;

function GinkgoLeaf({ size = 58 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden>
      <path
        d="M16 21 L5 10 A13 13 0 0 1 15 5 L16 8 L17 5 A13 13 0 0 1 27 10 Z"
        fill="url(#ssr-gold)"
        stroke="#b97f2c"
        strokeWidth="0.5"
        strokeLinejoin="round"
      />
      <path d="M16 21V29" stroke="#a97c34" strokeWidth="1.1" strokeLinecap="round" opacity="0.7" />
      <defs>
        <linearGradient id="ssr-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f7d98d" />
          <stop offset="55%" stopColor="#dca743" />
          <stop offset="100%" stopColor="#b57c28" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function SplashScreen() {
  const skin = useAppStore((s) => s.skin);
  const key = `blueberry.splash.ssr.${skin}`;
  const [visible, setVisible] = useState(() => {
    try {
      return !sessionStorage.getItem(key);
    } catch {
      return true;
    }
  });
  const [fading, setFading] = useState(false);
  const [dark, setDark] = useState(() => {
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return true;
    }
  });
  const reduce = useRef(false);

  useEffect(() => {
    try {
      reduce.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      reduce.current = false;
    }
  }, []);

  // 跟随系统深浅：开屏期间系统切了也马上变
  useEffect(() => {
    let mq: MediaQueryList | null = null;
    try {
      mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = (e: MediaQueryListEvent) => setDark(e.matches);
      setDark(mq.matches);
      mq.addEventListener?.('change', onChange);
      return () => mq?.removeEventListener?.('change', onChange);
    } catch {
      return;
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    try {
      sessionStorage.setItem(key, '1');
    } catch {
      /* 隐私模式忽略 */
    }
    const hold = reduce.current ? 900 : HOLD_MS;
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
    window.setTimeout(() => setVisible(false), 380);
  };

  const room = skin === 'jupiter';
  const bg = dark ? 'bg-[#080a0f]' : 'bg-[#f4efe3]';

  return createPortal(
    <div
      data-testid="splash-screen"
      onClick={skip}
      onTouchStart={skip}
      className={`fixed inset-0 z-[5000] overflow-hidden ${bg} transition-opacity duration-[600ms]`}
      style={{ opacity: fading ? 0 : 1, pointerEvents: fading ? 'none' : 'auto' }}
      aria-hidden
    >
      {room ? (
        <>
          <img
            src="/splash/room-home.jpg"
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            style={{ animation: reduce.current ? undefined : 'ssr-room-push 8s cubic-bezier(0.22, 1, 0.36, 1) both' }}
          />
          <div
            className={
              dark
                ? 'absolute inset-0 bg-[linear-gradient(180deg,rgba(6,6,10,0.72),rgba(6,6,10,0.25)_42%,rgba(6,6,10,0.78))]'
                : 'absolute inset-0 bg-[linear-gradient(180deg,rgba(40,26,12,0.34),rgba(40,26,12,0.05)_42%,rgba(40,26,12,0.42))]'
            }
          />
        </>
      ) : (
        <>
          {dark ? (
            <>
              <div className="absolute inset-0 bg-[radial-gradient(85%_60%_at_50%_12%,rgba(150,96,42,0.28),transparent_62%),radial-gradient(60%_45%_at_82%_86%,rgba(58,74,118,0.22),transparent_70%)]" />
              <div className="ssr-stars" />
            </>
          ) : (
            <>
              <div className="absolute inset-0 bg-[radial-gradient(85%_60%_at_50%_18%,rgba(255,252,244,0.98),transparent_70%),radial-gradient(65%_50%_at_82%_88%,rgba(210,188,148,0.38),transparent_72%)]" />
              <div className="absolute -left-16 top-1/4 h-52 w-52 rounded-full bg-[#d9c38f]/20 blur-3xl" />
            </>
          )}
          {/* 斜着的一束柔光，像 SSR 里的天光 */}
          <div
            className={
              dark
                ? 'ssr-beam absolute -left-1/4 top-[-10%] h-[140%] w-[80%] rotate-[18deg] bg-[linear-gradient(90deg,transparent,rgba(255,220,160,0.10),transparent)]'
                : 'ssr-beam absolute -left-1/4 top-[-10%] h-[140%] w-[80%] rotate-[18deg] bg-[linear-gradient(90deg,transparent,rgba(255,255,255,0.55),transparent)]'
            }
          />
        </>
      )}

      {/* 风线：细、慢、只做气氛 */}
      <div className={`ssr-wind ${dark ? 'opacity-40' : 'opacity-25'}`} />
      <div className={`ssr-wind ssr-wind-2 ${dark ? 'opacity-30' : 'opacity-20'}`} />

      {/* 中间一团很淡的暖光，让那片叶子有“落点” */}
      <div
        className={`pointer-events-none absolute left-1/2 top-[30%] h-64 w-64 -translate-x-1/2 rounded-full blur-3xl ${
          dark ? 'bg-amber-500/15' : 'bg-amber-200/35'
        }`}
      />

      {/* 微尘 */}
      <div className={`ssr-dust ${dark ? 'opacity-70' : 'opacity-40'}`} />

      {/* 那一片叶子 */}
      <div className={`ssr-leaf-stage ${reduce.current ? 'is-static' : ''}`}>
        <div className="ssr-leaf">
          <GinkgoLeaf size={72} />
        </div>
      </div>

      {/* 暗角 */}
      <div className={`pointer-events-none absolute inset-0 ${dark ? 'bg-[radial-gradient(120%_90%_at_50%_50%,transparent_45%,rgba(0,0,0,0.55))]' : 'bg-[radial-gradient(120%_90%_at_50%_50%,transparent_50%,rgba(80,58,28,0.22))]'}`} />
    </div>,
    document.body,
  );
}
