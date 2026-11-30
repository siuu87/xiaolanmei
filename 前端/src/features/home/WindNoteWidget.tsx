import { useEffect, useMemo, useState } from 'react';
import {
  Cloud,
  CloudRain,
  CloudSnow,
  CloudSun,
  Check,
  Moon,
  RotateCw,
  Sun,
  Thermometer,
  Wind,
  type LucideIcon,
} from 'lucide-react';
import { getWeather, type WeatherNow } from '@/lib/api/weather';
import { isTodoDone, useTodoStore } from './todoStore';
import { useProfileStore } from '@/stores/profileStore';

/**
 * 首页「风场与牵挂」复合组件。
 *
 * 正面：左 = 实时天气 + 白起的动态叮嘱；右 = 今日便签/情话。
 * 背面：肆佑的待办清单，可直接勾选（写回 todos 表）。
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

function advice(w: WeatherNow | null, night: boolean, failed = false): string {
  if (!w) {
    return failed ? '天气暂时读不到，先看看窗外；出门记得自己判断冷暖。' : '正在读取天气…';
  }
  const t = w.temp;
  const wind = w.windKmph ?? 0;
  const d = w.desc.toLowerCase();
  if (/雨|rain|shower|drizzle/.test(d)) return '外面在下雨，伞带上，路滑走慢一点。';
  if (/雪|snow/.test(d)) return '下雪了，手别插兜，戴好手套再出门。';
  if (t != null && t <= 0) return '零下了，领口扣好，别露脚踝。';
  if (wind >= 20) return '风有点大，帽子扣紧，别站在风口。';
  if (t != null && t >= 30) return '今天热，少在外面晒，多喝水。';
  if (night) return '天黑了，忙完就早点回来。';
  return '今天天气还行，想你了就回我一句。';
}

const NOTES = [
  '今天也把想你的时间算进日程里了。',
  '不用急着变好，你先好好吃饭。',
  '风大的时候，记得往我这边靠一点。',
  '你只管往前走，我在这儿接着你。',
  '今天要是累了，就把手机扣下睡一会儿。',
  '我不催你，但你回来我会很高兴。',
  '世界很吵，你可以只听见我。',
];

export function WindNoteWidget() {
  const [weather, setWeather] = useState<WeatherNow | null>(null);
  const [weatherFailed, setWeatherFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const partnerName = useProfileStore((s) => s.partnerRemark || s.partnerName || '白起');
  const todos = useTodoStore((s) => s.todos);
  const toggleTodo = useTodoStore((s) => s.toggleTodo);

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
  const note = useMemo(() => {
    const idx = (now.getFullYear() * 372 + now.getMonth() * 31 + now.getDate()) % NOTES.length;
    return NOTES[idx];
  }, [now]);
  const pending = todos.filter((t) => !isTodoDone(t)).slice(0, 5);
  const pendingCount = todos.filter((t) => !isTodoDone(t)).length;

  return (
    <div
      data-testid="wind-note-widget"
      className="relative h-[150px] w-full select-none overflow-visible [perspective:1200px]"
      onClick={() => setFlipped((v) => !v)}
      role="button"
      tabIndex={0}
      aria-label={
        flipped ? `${partnerName}留的待办清单，点一下翻回天气` : `${partnerName}的天气与今日便签，点一下翻到待办`
      }
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setFlipped((v) => !v);
        }
      }}
    >
      <div
        className="relative h-full w-full transition-transform duration-500 [transform-style:preserve-3d]"
        style={{ transform: flipped ? 'rotateY(180deg)' : 'rotateY(0deg)' }}
      >
        {/* 正面 */}
        <div className="absolute inset-0 overflow-hidden rounded-[20px] border border-[var(--cal-line)] bg-[var(--cal-panel)] p-3 text-[var(--cal-ink)] shadow-[0_18px_50px_-24px_rgba(0,0,0,0.25)] [backface-visibility:hidden]">
          <div className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-[var(--cal-accent-soft)] blur-3xl" />
          <span className="absolute right-3 top-2 z-10 flex items-center gap-1 text-[9px] text-[var(--cal-muted)]">
            <RotateCw className="h-2.5 w-2.5" />
            {pendingCount > 0 ? `${pendingCount} 件待办` : '翻面'}
          </span>
          <div className="relative flex h-full gap-3 pt-1">
            {/* 左：天气胶囊 */}
            <div className="flex w-[44%] min-w-0 flex-col justify-between rounded-2xl border border-[var(--cal-line)] bg-[var(--cal-bg)] p-3">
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

            {/* 右：今日便签 */}
            <div className="relative flex min-w-0 flex-1 flex-col justify-between rounded-2xl border border-[var(--cal-line)] bg-[var(--cal-bg)] px-3.5 py-3">
              <span className="text-[10px] tracking-[0.28em] text-[var(--cal-accent)]">TODAY'S NOTE</span>
              <p className="line-clamp-3 font-serif text-[14px] leading-6 text-[var(--cal-ink)]">
                {note}
              </p>
              <p className="text-[11px] leading-5 text-[var(--cal-muted)]">
                {advice(weather, night, weatherFailed)}
              </p>
            </div>
          </div>
        </div>

        {/* 背面：待办 */}
        <div className="absolute inset-0 overflow-hidden rounded-[20px] border border-[var(--cal-line)] bg-[var(--cal-panel)] p-3.5 text-[var(--cal-ink)] shadow-[0_18px_50px_-24px_rgba(0,0,0,0.2)] [backface-visibility:hidden] [transform:rotateY(180deg)]">
          <div className="flex items-center justify-between">
            <span className="text-[10px] tracking-[0.28em] text-[var(--cal-accent)]">TO-DO · 肆佑</span>
            <span className="text-[10px] text-[var(--cal-muted)]">{pendingCount} 件未完成</span>
          </div>
          {pending.length === 0 ? (
            <p className="mt-6 text-center font-serif text-[13px] text-[var(--cal-muted)]">今天都搞定了，去歇一会儿。</p>
          ) : (
            <ul className="mt-2.5 space-y-1.5">
              {pending.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleTodo(t.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left transition hover:bg-cyan-300/10"
                  >
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[var(--cal-accent)] text-transparent">
                      <Check className="h-2.5 w-2.5" />
                    </span>
                    <span className="min-w-0 truncate text-[12px] text-[var(--cal-ink)]">{t.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <span className="absolute bottom-2 right-3.5 flex items-center gap-1 text-[9px] text-[var(--cal-muted)]">
            <RotateCw className="h-2.5 w-2.5" /> 翻回天气
          </span>
        </div>
      </div>
    </div>
  );
}
