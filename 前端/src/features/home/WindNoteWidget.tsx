import { useEffect, useState } from 'react';
import {
  Cloud,
  CloudRain,
  CloudSnow,
  CloudSun,
  Moon,
  Sun,
  Thermometer,
  Wind,
  type LucideIcon,
} from 'lucide-react';
import { getWeather, type WeatherNow } from '@/lib/api/weather';

/**
 * 首页「风场与牵挂」天气组件。
 *
 * 待办已经搬到聊天左上角的「今日小票」，这里只保留天气。
 * 深海微光极简风：深蓝渐变、青色细边、毛玻璃、低饱和。
 */

function iconOf(desc: string, night: boolean): LucideIcon {
  const d = desc.toLowerCase();
  if (/雨|rain|drizzle|shower/.test(d)) return CloudRain;
  if (/雪|snow|sleet/.test(d)) return CloudSnow;
  if (/雷|thunder/.test(d)) return CloudRain;
  if (/云|cloud|overcast/.test(d)) return Cloud;
  if (/晴|clear|sun/.test(d)) return night ? Moon : Sun;
  return CloudSun;
}

export function WindNoteWidget({ compact = false }: { compact?: boolean }) {
  const [weather, setWeather] = useState<WeatherNow | null>(null);
  const [weatherFailed, setWeatherFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let alive = true;
    let cached: WeatherNow | null = null;
    try {
      const raw = localStorage.getItem('bb-weather-cache');
      if (raw) cached = JSON.parse(raw) as WeatherNow;
    } catch {
      cached = null;
    }
    if (cached) setWeather(cached);

    const load = () => {
      void getWeather()
        .then((w) => {
          if (!alive) return;
          setWeather(w);
          setWeatherFailed(false);
          try {
            localStorage.setItem('bb-weather-cache', JSON.stringify(w));
          } catch {
            /* ignore */
          }
        })
        .catch(() => {
          if (!alive) return;
          if (!cached) setWeatherFailed(true);
        });
    };
    load();
    // 6 秒还没回来就先别一直「读取中」，给个可重试的兜底
    const guard = window.setTimeout(() => {
      if (alive && !cached) setWeatherFailed(true);
    }, 6000);
    const t = setInterval(load, 10 * 60_000);
    const clock = setInterval(() => setNow(new Date()), 60_000);
    return () => {
      alive = false;
      window.clearTimeout(guard);
      clearInterval(t);
      clearInterval(clock);
    };
  }, [retry]);

  const night = now.getHours() >= 19 || now.getHours() < 6;
  const WeatherIcon = iconOf(weather?.desc ?? '', night);

  if (compact) {
    return (
      <div
        data-testid="wind-note-widget"
        className="relative h-[96px] w-[118px] shrink-0 select-none overflow-hidden rounded-[18px] border border-[var(--cal-line)] bg-[var(--cal-panel)] p-2.5 text-[var(--cal-ink)] shadow-[0_14px_36px_-24px_rgba(0,0,0,0.28)]"
      >
        <div className="pointer-events-none absolute -right-8 -top-8 h-20 w-20 rounded-full bg-[var(--cal-accent-soft)] blur-2xl" />
        <div className="relative flex items-center gap-1.5">
          <WeatherIcon className="h-4 w-4 shrink-0 text-[var(--cal-accent)]" />
          <span className="truncate text-[9px] tracking-[0.14em] text-[var(--cal-muted)]">
            {weather?.city ?? '天气'}
          </span>
        </div>
        <div className="relative mt-1 flex items-end gap-1">
          <span className="font-serif text-[26px] leading-none tabular-nums text-[var(--cal-ink)]">
            {weather?.temp != null ? Math.round(weather.temp) : '--'}
          </span>
          <span className="mb-0.5 text-[10px] text-[var(--cal-muted)]">°C</span>
        </div>
        <p className="relative mt-1 truncate text-[9px] leading-tight text-[var(--cal-muted)]">
          {weather?.desc ?? (weatherFailed ? '暂不可用' : '读取中…')}
          {weatherFailed && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setWeatherFailed(false);
                setRetry((v) => v + 1);
              }}
              className="ml-1 text-[var(--cal-accent)] underline-offset-2 hover:underline"
            >
              重试
            </button>
          )}
        </p>
      </div>
    );
  }

  return (
    <div
      data-testid="wind-note-widget"
      className="relative h-[166px] w-full select-none overflow-hidden rounded-[20px] border border-[var(--cal-line)] bg-[var(--cal-panel)] p-3 text-[var(--cal-ink)] shadow-[0_18px_50px_-24px_rgba(0,0,0,0.25)]"
    >
      <div className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-[var(--cal-accent-soft)] blur-3xl" />
      <div className="relative flex h-full gap-3 pt-1">
        {/* 天气：整宽；鱼缸/来信/礼物已移到拾光，待办已移到聊天左上角 */}
        <div className="flex w-full min-w-0 flex-col justify-between rounded-2xl border border-[var(--cal-line)] bg-[var(--cal-bg)] p-3">
              <div className="flex items-center gap-2">
                <WeatherIcon className="h-5 w-5 text-[var(--cal-accent)]" />
                <span className="truncate text-[11px] tracking-[0.14em] text-[var(--cal-muted)]">
                  {weather?.city ?? '天气'}
                </span>
                <Thermometer className="ml-auto h-3.5 w-3.5 text-[var(--cal-muted)]" />
              </div>
              <div className="flex items-end gap-1.5">
                <span className="font-serif text-[30px] leading-none tabular-nums text-[var(--cal-ink)]">
                  {weather?.temp != null ? Math.round(weather.temp) : '--'}
                </span>
                <span className="mb-0.5 text-[12px] text-[var(--cal-muted)]">°C</span>
              </div>
              <div className="flex items-center gap-2 text-[10px] text-[var(--cal-muted)]">
                <span className="truncate">
                  {weather?.desc ?? (weatherFailed ? '暂不可用' : '读取中…')}
                </span>
                {weatherFailed && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setWeatherFailed(false);
                      setRetry((v) => v + 1);
                    }}
                    className="shrink-0 text-[var(--cal-accent)] underline-offset-2 hover:underline"
                  >
                    重试
                  </button>
                )}
                {weather?.windKmph != null && (
                  <span className="flex shrink-0 items-center gap-0.5">
                    <Wind className="h-3 w-3" />
                    {weather.windDir} {weather.windKmph}km/h
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
  );
}
