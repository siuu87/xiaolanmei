import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Pause, Play, RotateCcw, Timer } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { useLifeStore, nowTime, todayKey } from './lifeStore';

const PRESETS = [15, 25, 45, 60];

/** 专注：一个番茄钟，完成后写一条 focus 记录。 */
export function FocusPage() {
  const goBack = useBack();
  const add = useLifeStore((s) => s.add);
  const [minutes, setMinutes] = useState(25);
  const [left, setLeft] = useState(25 * 60);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!running) return;
    tick.current = setInterval(() => setLeft((v) => Math.max(0, v - 1)), 1000);
    return () => {
      if (tick.current) clearInterval(tick.current);
    };
  }, [running]);

  useEffect(() => {
    if (left > 0 || !running) return;
    setRunning(false);
    setDone((v) => v + 1);
    void add({
      kind: 'focus',
      title: `专注 ${minutes} 分钟`,
      note: '',
      amount: minutes,
      category: '专注',
      date: todayKey(),
      time: nowTime(),
      status: 'done',
    });
  }, [left, running, add, minutes]);

  const setPreset = (m: number) => {
    setMinutes(m);
    setLeft(m * 60);
    setRunning(false);
  };

  const mm = Math.floor(left / 60);
  const ss = left % 60;

  return (
    <div data-testid="focus-page" className="relative min-h-full pb-8">
      <header className="rail-inset rail-inset-full sticky top-0 z-20 flex items-center gap-3 bg-[var(--page-bg)]/90 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))] backdrop-blur-xl">
        <button type="button" aria-label="返回" onClick={goBack} className="flex h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-background/70">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">FOCUS</p>
          <h1 className="text-[22px] font-semibold tracking-tight">专注</h1>
        </div>
      </header>

      <div className="flex flex-col items-center px-6 pt-10">
        <div className="relative flex h-64 w-64 items-center justify-center rounded-full border border-border/50 bg-background/40">
          <div className="absolute inset-4 rounded-full border border-dashed border-border/35" />
          <div className="text-center">
            <p className="text-[58px] font-light tabular-nums tracking-tight">
              {String(mm).padStart(2, '0')}:{String(ss).padStart(2, '0')}
            </p>
            <p className="mt-1 text-[10px] tracking-[0.2em] text-muted-foreground">{running ? 'FOCUSING' : 'READY'}</p>
          </div>
        </div>

        <div className="mt-6 flex gap-1.5">
          {PRESETS.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setPreset(m)}
              className={`rounded-full px-3 py-1.5 text-[10.5px] ${minutes === m ? 'bg-foreground text-background' : 'border border-border/60 text-muted-foreground'}`}
            >
              {m} 分
            </button>
          ))}
        </div>

        <div className="mt-6 flex items-center gap-3">
          <button
            type="button"
            onClick={() => setRunning((v) => !v)}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-foreground text-background"
          >
            {running ? <Pause className="h-5 w-5" /> : <Play className="ml-0.5 h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={() => setPreset(minutes)}
            className="flex h-12 w-12 items-center justify-center rounded-full border border-border/60 text-muted-foreground"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <Timer className="h-3.5 w-3.5" /> 今天完成 {done} 个番茄
        </div>
      </div>
    </div>
  );
}
