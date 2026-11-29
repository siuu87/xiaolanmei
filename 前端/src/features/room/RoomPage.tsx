import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MessageSquare, CloudSun } from 'lucide-react';
import { getWeather, type WeatherNow } from '@/lib/api/weather';

/**
 * 房间首页（2026-11-25）。
 *
 * 用户给的那张「Nuageux」房间图做整页首页：不加载 3D、不跑 Three.js，
 * 一张底图 + 可点热点。桌上的手机点一下进聊天，其他物件分别进对应功能。
 *
 * 图片用 object-contain 的计算版：先按视口算出「图片实际显示矩形」，
 * 热点按百分比叠在同一个矩形里，换机型/横竖屏都不会错位。
 */
const IMG_W = 1080;
const IMG_H = 1961;
const IMG_SRC = '/splash/room-home.jpg';

interface Hotspot {
  id: string;
  to: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  primary?: boolean;
  gift?: boolean;
}

const HOTSPOTS: Hotspot[] = [
  { id: 'phone', to: '/chat', label: '手机 · 进聊天', x: 65, y: 71, w: 23, h: 20, primary: true },
  { id: 'gifts', to: '/gifts', label: '银杏 · 礼物盒', x: 43, y: 50, w: 17, h: 15, gift: true },
  { id: 'window', to: '/together', label: '花园 · together', x: 0, y: 0, w: 46, h: 46 },
  { id: 'vinyl', to: '/goodnight', label: '唱片 · 晚安电台', x: 68, y: 0, w: 32, h: 14 },
  { id: 'frames', to: '/gallery', label: '相框 · 相册', x: 70, y: 14, w: 30, h: 24 },
  { id: 'lamp', to: '/goodnight', label: '台灯 · 梦境', x: 44, y: 28, w: 34, h: 30 },
  { id: 'shelf', to: '/library', label: '书架 · 书房', x: 70, y: 38, w: 30, h: 26 },
  { id: 'letter', to: '/notes', label: '信 · 深夜来信', x: 0, y: 54, w: 20, h: 20 },
  { id: 'notebook', to: '/diary', label: '本子 · 日记', x: 14, y: 60, w: 46, h: 24 },
];

/** 礼物盒的银杏标记：三片叶子叠在一起，点它进礼物盒 */
function GinkgoGiftMark() {
  const leaf = 'M16 21 L5 10 A13 13 0 0 1 15 5 L16 8 L17 5 A13 13 0 0 1 27 10 Z';
  return (
    <svg viewBox="0 0 64 64" className="h-full w-full">
      <g transform="translate(2 6) rotate(-18 32 32)" opacity="0.95">
        <path d={leaf} fill="#d9a63f" stroke="#b97f2c" strokeWidth="0.6" />
        <path d="M16 21V29" stroke="#a97c34" strokeWidth="1.2" strokeLinecap="round" />
      </g>
      <g transform="translate(14 0) rotate(6 32 32)">
        <path d={leaf} fill="#e2b453" stroke="#b97f2c" strokeWidth="0.6" />
        <path d="M16 21V29" stroke="#a97c34" strokeWidth="1.2" strokeLinecap="round" />
      </g>
      <g transform="translate(26 8) rotate(26 32 32)" opacity="0.9">
        <path d={leaf} fill="#cf9a35" stroke="#b97f2c" strokeWidth="0.6" />
        <path d="M16 21V29" stroke="#a97c34" strokeWidth="1.2" strokeLinecap="round" />
      </g>
    </svg>
  );
}

export function RoomPage() {
  const navigate = useNavigate();
  const boxRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const [weather, setWeather] = useState<WeatherNow | null>(null);

  useEffect(() => {
    let alive = true;
    void getWeather()
      .then((w) => {
        if (alive) setWeather(w);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const calc = () => {
      const el = boxRef.current;
      if (!el) return;
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      if (!cw || !ch) return;
      const ratio = IMG_W / IMG_H;
      let w = cw;
      let h = w / ratio;
      if (h > ch) {
        h = ch;
        w = h * ratio;
      }
      setRect({ left: (cw - w) / 2, top: (ch - h) / 2, width: w, height: h });
    };
    calc();
    const ro = new ResizeObserver(calc);
    if (boxRef.current) ro.observe(boxRef.current);
    window.addEventListener('orientationchange', calc);
    return () => {
      ro.disconnect();
      window.removeEventListener('orientationchange', calc);
    };
  }, []);

  const go = (to: string) => navigate(to);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#120c08]" data-testid="room-page">
      {/* 背景：同一张图模糊放大，避免两边留黑 */}
      <img
        src={IMG_SRC}
        alt=""
        aria-hidden
        className="absolute inset-0 h-full w-full scale-110 object-cover opacity-55 blur-2xl"
      />

      <div ref={boxRef} className="absolute inset-0">
        {rect.width > 0 && (
          <div
            className="absolute"
            style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
          >
            <img src={IMG_SRC} alt="木星的房间" className="h-full w-full select-none object-cover" draggable={false} />

            {/* 热点：按图片百分比定位，跟着图片实际显示矩形走 */}
            {HOTSPOTS.map((h) => (
              <button
                key={h.id}
                type="button"
                onClick={() => go(h.to)}
                aria-label={h.label}
                data-testid={`room-hotspot-${h.id}`}
                className={
                  h.primary
                    ? 'absolute rounded-2xl'
                    : h.gift
                      ? 'absolute z-20 rounded-xl transition active:bg-white/10'
                      : 'absolute rounded-xl transition active:bg-white/10'
                }
                style={{ left: `${h.x}%`, top: `${h.y}%`, width: `${h.w}%`, height: `${h.h}%` }}
              >
                {h.primary && (
                  <>
                    <span className="pointer-events-none absolute inset-1 rounded-2xl ring-2 ring-amber-200/80 animate-pulse" />
                    <span className="pointer-events-none absolute bottom-[82%] left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/65 px-2 py-1 text-[10px] font-medium tracking-wide text-amber-100 shadow-lg">
                      手机 · 进聊天
                    </span>
                  </>
                )}
                {h.gift && (
                  <>
                    <span className="pointer-events-none absolute inset-0 flex items-center justify-center drop-shadow-[0_6px_14px_rgba(120,80,20,0.35)]">
                      <GinkgoGiftMark />
                    </span>
                    <span className="pointer-events-none absolute left-1/2 top-[86%] -translate-x-1/2 whitespace-nowrap rounded-full bg-black/60 px-2 py-0.5 text-[10px] tracking-wide text-amber-100">
                      礼物盒
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 顶部：品牌 + 聊天兜底入口 */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between px-4"
        style={{ paddingTop: 'calc(var(--safe-t, 0px) + 12px)' }}
      >
        <span className="pointer-events-auto rounded-full bg-black/35 px-3 py-1.5 text-[12px] tracking-[0.2em] text-white/90 backdrop-blur">
          🪐 room
        </span>
        <button
          type="button"
          onClick={() => go('/home')}
          className="pointer-events-auto flex min-w-0 items-center gap-1 rounded-full bg-black/35 px-2.5 py-1.5 text-[11px] text-white/85 backdrop-blur active:scale-95"
          title="天气与今日便签"
        >
          <CloudSun className="h-3.5 w-3.5 shrink-0 text-cyan-200/80" />
          <span className="truncate">
            {weather?.temp != null ? `${Math.round(weather.temp)}°` : '天气'}
            {weather?.desc ? ` · ${weather.desc}` : ''}
          </span>
        </button>
        <button
          type="button"
          onClick={() => go('/chat')}
          className="pointer-events-auto flex items-center gap-1 rounded-full bg-black/35 px-3 py-1.5 text-[11.5px] text-white/90 backdrop-blur active:scale-95"
        >
          <MessageSquare className="h-3.5 w-3.5" /> 聊天
        </button>
      </div>

      {/* 底部提示 */}
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-4"
        style={{ paddingBottom: 'calc(var(--safe-b, 0px) + 18px)' }}
      >
        <span className="rounded-full bg-black/35 px-3 py-1.5 text-[11px] tracking-wide text-white/75 backdrop-blur">
          点桌上的手机，进聊天
        </span>
      </div>
    </div>
  );
}
