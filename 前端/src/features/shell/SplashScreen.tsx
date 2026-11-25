import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '@/stores/appStore';

/**
 * 开屏（2026-11-25）。
 *
 * 两套皮肤共用一套计时/跳过逻辑：
 * - `blueberry`（默认）：奶油蓝底 + 🫐 + 小蓝莓；
 * - `jupiter`：星空 + 缓慢转动的木星 + 木星 / JUPITER。
 *
 * 纯 CSS，不加载图片、不跑 Three.js；1.4 秒后淡出，点一下跳过；
 * `prefers-reduced-motion` 时停止转动。
 */
const HOLD_MS = 1400;
const FADE_MS = 480;

export function SplashScreen() {
  const skin = useAppStore((s) => s.skin);
  const key = `blueberry.splash.${skin}`;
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
    const hold = reduce.current ? 700 : HOLD_MS;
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
    window.setTimeout(() => setVisible(false), 340);
  };

  const jupiter = skin === 'jupiter';

  return createPortal(
    <div
      data-testid="splash-screen"
      onClick={skip}
      onTouchStart={skip}
      className={
        jupiter
          ? 'fixed inset-0 z-[5000] overflow-hidden bg-[#070a14] transition-opacity duration-[480ms]'
          : 'fixed inset-0 z-[5000] overflow-hidden bg-[#f4f1ec] transition-opacity duration-[480ms]'
      }
      style={{ opacity: fading ? 0 : 1, pointerEvents: fading ? 'none' : 'auto' }}
      aria-hidden
    >
      {jupiter ? (
        <>
          {/* 星空 */}
          <div className={`jupiter-stars ${reduce.current ? '' : 'is-animated'}`} />
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_60%_at_50%_18%,rgba(120,78,44,0.32),transparent_65%),radial-gradient(60%_40%_at_80%_80%,rgba(44,66,120,0.22),transparent_70%)]" />
          {/* 木星 */}
          <div className="absolute inset-x-0 top-[16%] flex flex-col items-center">
            <div className={`jupiter ${reduce.current ? '' : 'is-spinning'}`}>
              <div className="jupiter-bands" />
              <div className="jupiter-spot" />
              <div className="jupiter-shade" />
            </div>
            <div className="jupiter-glow" />
          </div>
          <div className="absolute inset-x-0 bottom-[16%] flex flex-col items-center px-6 text-center">
            <span
              className="text-[34px] font-semibold tracking-[0.28em] text-[#f6ead9]"
              style={{ fontFamily: "'Playfair Display', Georgia, 'Songti SC', serif", textShadow: '0 2px 22px rgba(0,0,0,0.45)' }}
            >
              木星
            </span>
            <p className="mt-2 text-[11px] tracking-[0.46em] text-[#f6ead9]/70">JUPITER</p>
            <p className="mt-5 text-[11px] tracking-[0.12em] text-[#f6ead9]/45">点一下跳过</p>
          </div>
        </>
      ) : (
        <>
          {/* 奶油蓝底 + 柔光 */}
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(70%_50%_at_50%_30%,rgba(255,255,255,0.95),transparent_70%),radial-gradient(80%_60%_at_80%_90%,rgba(190,210,235,0.55),transparent_70%)]" />
          <div className={`absolute inset-x-0 top-[24%] flex flex-col items-center ${reduce.current ? '' : 'animate-pulse'}`}>
            <span className="text-[64px] leading-none drop-shadow-[0_10px_24px_rgba(80,110,160,0.25)]">🫐</span>
          </div>
          <div className="absolute inset-x-0 bottom-[20%] flex flex-col items-center px-6 text-center">
            <span
              className="text-[34px] font-semibold tracking-[0.22em] text-[#2b3a4a]"
              style={{ fontFamily: "'Playfair Display', Georgia, 'Songti SC', serif" }}
            >
              小蓝莓
            </span>
            <p className="mt-2 text-[11px] tracking-[0.46em] text-[#5b6b7c]/70">BLUEBERRY</p>
            <p className="mt-5 text-[11px] tracking-[0.12em] text-[#5b6b7c]/50">点一下跳过</p>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
