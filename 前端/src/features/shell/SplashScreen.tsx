import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * 开屏（2026-11-25）。
 *
 * 两档合在一起：
 * - 底是「房间」那张图，缓慢推近（一张画假装 3D，不加载模型、不跑 Three.js）；
 * - 上面叠品牌：🫐 + 小蓝莓 + 一句「欢迎回家」。
 *
 * 规则：
 * - 只在冷启动出现一次（sessionStorage），同一次会话里切页不会反复弹；
 * - 最长约 1.1 秒，点一下立刻跳过；
 * - `prefers-reduced-motion` 时不做推近，直接淡出；
 * - 图片没加载出来就退回奶油底色 + 品牌，不会白屏。
 */
const KEY = 'blueberry.splash.shown';

export function SplashScreen() {
  const [visible, setVisible] = useState(() => {
    try {
      return !sessionStorage.getItem(KEY);
    } catch {
      return true;
    }
  });
  const [fading, setFading] = useState(false);
  const [imgReady, setImgReady] = useState(false);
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
    const hold = reduce.current ? 500 : 1100;
    const fade = 420;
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
    window.setTimeout(() => setVisible(false), 320);
  };

  return createPortal(
    <div
      data-testid="splash-screen"
      onClick={skip}
      onTouchStart={skip}
      className="fixed inset-0 z-[5000] overflow-hidden bg-[#f6f0e7] transition-opacity duration-[420ms]"
      style={{ opacity: fading ? 0 : 1, pointerEvents: fading ? 'none' : 'auto' }}
      aria-hidden
    >
      {/* 房间底图：慢推近 */}
      <img
        src="/splash/room-03.jpg"
        alt=""
        onLoad={() => setImgReady(true)}
        className="absolute inset-0 h-full w-full object-cover"
        style={{
          opacity: imgReady ? 1 : 0,
          transition: 'opacity 500ms ease-out',
          animation: reduce.current ? undefined : 'splash-zoom 6s cubic-bezier(0.22, 1, 0.36, 1) both',
        }}
      />
      {/* 压暗一点，品牌字才看得清 */}
      <div className="absolute inset-0 bg-[radial-gradient(120%_90%_at_50%_20%,rgba(30,18,10,0.05),rgba(24,14,8,0.55))]" />
      {/* 底部再压一层，名字和「跳过」不糊在灯上 */}
      <div className="absolute inset-x-0 bottom-0 h-[42%] bg-gradient-to-t from-black/60 via-black/25 to-transparent" />

      {/* 品牌 */}
      <div className="absolute inset-x-0 bottom-[18%] flex flex-col items-center px-6 text-center">
        <div className="flex items-center gap-2 text-[#fff8ee]">
          <span className="text-[26px] leading-none">🫐</span>
          <span
            className="text-[30px] font-semibold tracking-[0.18em]"
            style={{
              fontFamily: "'Playfair Display', Georgia, 'Songti SC', serif",
              textShadow: '0 2px 18px rgba(0,0,0,0.35)',
            }}
          >
            小蓝莓
          </span>
        </div>
        <p className="mt-2 text-[12px] tracking-[0.32em] text-[#fff8ee]/80">WELCOME HOME</p>
        <p className="mt-3 text-[11px] tracking-[0.12em] text-[#fff8ee]/55">点一下跳过</p>
      </div>
    </div>,
    document.body,
  );
}
