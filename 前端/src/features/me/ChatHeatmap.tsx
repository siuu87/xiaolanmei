import { useEffect, useMemo, useState } from 'react';
import { getChatHeatmap, type ChatHeatmapData } from '@/lib/api/heatmap';

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** 聊天热力图：最近 26 周的每日消息数，GitHub 贡献图式 */
export function ChatHeatmap() {
  const [data, setData] = useState<ChatHeatmapData | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let alive = true;
    void getChatHeatmap(182)
      .then((d) => {
        if (alive) setData(d);
      })
      .catch(() => {
        if (alive) setErr(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const weeks = useMemo(() => {
    if (!data?.days?.length) return [] as (null | { date: string; count: number })[][];
    const cells: (null | { date: string; count: number })[] = [];
    const first = new Date(`${data.days[0].date}T00:00:00`);
    for (let i = 0; i < first.getDay(); i++) cells.push(null);
    cells.push(...data.days);
    const out: (null | { date: string; count: number })[][] = [];
    for (let i = 0; i < cells.length; i += 7) out.push(cells.slice(i, i + 7));
    return out;
  }, [data]);

  const level = (n: number) => {
    if (!data?.max || n <= 0) return 0;
    const r = n / data.max;
    if (r <= 0.25) return 1;
    if (r <= 0.5) return 2;
    if (r <= 0.75) return 3;
    return 4;
  };

  const color = (lv: number) => {
    if (lv === 0) return 'var(--cal-line)';
    return `color-mix(in srgb, var(--cal-accent) ${20 + lv * 18}%, var(--cal-panel))`;
  };

  return (
    <div className="paper-card mx-4 p-4" data-testid="chat-heatmap">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <p className="text-[11px] tracking-[0.18em] text-muted-foreground">CHAT ACTIVITY</p>
          <p className="mt-0.5 text-[13px] font-medium text-foreground">聊天热力图</p>
        </div>
        <span className="text-[11px] text-muted-foreground">
          {data ? `${data.total} 条 · 近 26 周` : err ? '读取失败' : '读取中…'}
        </span>
      </div>

      <div className="flex gap-2">
        <div className="flex shrink-0 flex-col gap-[3px] pt-[1px] text-[8px] leading-[10px] text-muted-foreground/70">
          {WEEKDAYS.map((d) => (
            <span key={d} className="h-[10px]">
              {d}
            </span>
          ))}
        </div>
        <div className="scrollbar-thin min-w-0 flex-1 overflow-x-auto pb-1">
          <div className="flex gap-[3px]">
            {weeks.map((week, wi) => (
              <div key={wi} className="flex shrink-0 flex-col gap-[3px]">
                {week.map((cell, di) => (
                  <span
                    key={di}
                    title={cell ? `${cell.date} · ${cell.count} 条` : ''}
                    aria-label={cell ? `${cell.date} ${cell.count} 条` : undefined}
                    className="h-[10px] w-[10px] rounded-[2px]"
                    style={{
                      background: cell && cell.count > 0 ? color(level(cell.count)) : 'transparent',
                      boxShadow: cell && cell.count > 0 ? undefined : 'inset 0 0 0 1px var(--cal-line)',
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-2 flex items-center justify-end gap-1 text-[9px] text-muted-foreground">
        <span>少</span>
        {[1, 2, 3, 4].map((lv) => (
          <span key={lv} className="h-[8px] w-[8px] rounded-[2px]" style={{ background: color(lv) }} />
        ))}
        <span>多</span>
      </div>
    </div>
  );
}
