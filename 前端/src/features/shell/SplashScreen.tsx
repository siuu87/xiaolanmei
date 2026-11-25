import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * 开屏（2026-11-25，木星版）。
 *
 * 用户不要「小蓝莓」了，要「木星」：开屏是一颗慢慢转动的木星。
 * 纯 CSS/SVG，不加载图片、不跑 Three.js：
 * - 星球本体是圆形裁切 + 横向滚动的条纹 + 一个大红斑；
 * - 外面一圈暖光和星尘，整体缓慢呼吸；
 * - 1.4 秒后淡出，点一下跳过；`prefers-reduced-motion` 时停止转动。
 */
const KEY = 'blueberry.splash.jupiter';

export function SplashScreen() {
  const [visible, setVisible] = useState(() => {
    try {
      return !sessionStorage.getItem(KEY);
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
      sessionStorage.setItem(KEY, '1');
    } catch {
      /* 隐私模式忽略 */
    }
    const hold = reduce.current ? 700 : 1400;
    const fade = 480;
    const t1 = window.setTimeout(() => setFading(true), hold);
    const t2 = window.setTimeout(() => setVisible(false), hold + fade);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [visible]);

  if (!visible) return null;

  const skip = () => {
    if (fading) return;
    setFading(true);
    window.setTimeout(() => setVisible(false), 340);
  };

  return createPortal(
    <div
      data-testid="splash-screen"
      onClick={skip}
      onTouchStart={skip}
      className="fixed inset-0 z-[5000] overflow-hidden bg-[#070a14] transition-opacity duration-[480ms]"
      style={{ opacity: fading ? 0 : 1, pointerEvents: fading ? 'none' : 'auto' }}
      aria-hidden
    >
      {/* 星空 */}
      <div className={`jupiter-stars ${reduce.current ? '' : 'is-animated'}`} />
      {/* 星云 */}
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

      {/* 品牌 */}
      <div className="absolute inset-x-0 bottom-[16%] flex flex-col items-center px-6 text-center">
        <div className="flex items-baseline gap-2 text-[#f6ead9]">
          <span
            className="text-[34px] font-semibold tracking-[0.28em]"
            style={{ fontFamily: "'Playfair Display', Georgia, 'Songti SC', serif", textShadow: '0 2px 22px rgba(0,0,0,0.45)' }}
          >
            木星
          </span>
        </div>
        <p className="mt-2 text-[11px] tracking-[0.46em] text-[#f6ead9]/70">JUPITER</p>
        <p className="mt-5 text-[11px] tracking-[0.12em] text-[#f6ead9]/45">点一下跳过</p>
      </div>
    </div>,
    document.body,
  );
}
