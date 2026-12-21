import { Fragment, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { DayPicker, type DayButtonProps } from 'react-day-picker';
import { zhCN } from 'date-fns/locale';
import { cn } from '@/lib/utils';
import { daySpecial } from './chineseCalendar';

/** 周一起始的中文单字星期（2026-12-21 体验修复轮：原英文首字母 M/T/W/T/F/S/S 与中文界面不一致） */
const WEEKDAYS_CN = ['一', '二', '三', '四', '五', '六', '日'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const COLLAPSED_KEY = 'blueberry.calendar.collapsed.v2';

function toKey(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 某天的周几（周一起始：一/二/三/四/五/六/日） */
function weekdayCharOf(y: number, m: number, d: number): string {
  return WEEKDAYS_CN[(new Date(y, m - 1, d).getDay() + 6) % 7];
}

/** 某天在日历上的标注（经期 / 纪念日 / 节假日 / 节日节气 / 日程）—— 心情 2026-11-18 删 */
export interface CalendarDayDecoration {
  period?: 'solid' | 'predicted'; // 经期实心 / 预测虚环
  memorial?: boolean; // 纪念日：日期数字着琥珀色（不在下面标点）
  /** 当天有日记：底部一个小点，点开详情可看摘要 */
  diary?: boolean;
  /** 手机日历那套右上角角标：休 = 休息/放假，班 = 调休补班（只标法定节假日和补班日，普通周末不标） */
  workFlag?: '休' | '班';
  label?: string; // 节日/节气名称（标注文本）
  labelKind?: 'holiday' | 'term' | 'festival'; // 标注配色
  scheduleColors?: string[]; // 当日日程颜色（小方块，最多 3 个）
}

/** 右上角「休 / 班」角标：休用绿（法定节假日），班用橙（避开纪念日琥珀与经期玫瑰） */
function WorkBadge({ flag }: { flag: '休' | '班' }) {
  return (
    <span
      aria-label={flag === '休' ? '休息' : '调休补班'}
      className={cn(
        'absolute right-0 top-0 text-[9px] font-medium leading-none',
        flag === '休'
          ? 'text-emerald-600/80 dark:text-emerald-300/65'
          : 'text-orange-500/80 dark:text-orange-300/65',
      )}
    >
      {flag}
    </span>
  );
}

/* ---------------------------- 日历日期按钮 ---------------------------- */

/**
 * DayPicker 的日期按钮：继续由我们画数字、农历/节日小字、经期/纪念日/日记标记。
 * 数据仍来自 CalendarCard 的 dayDecoration + chineseCalendar，不让日历库接管业务。
 */
function CalendarDayButton({ day, modifiers, className, ...props }: DayButtonProps) {
  const [y, m, d] = day.isoDate.split('-').map(Number);
  const special = daySpecial(y, m, d);
  const labelClass =
    special?.kind === 'holiday'
      ? 'text-rose-500/85 dark:text-rose-300/85'
      : special?.kind === 'term'
        ? 'text-amber-600/85 dark:text-amber-300/80'
        : 'text-muted-foreground';

  return (
    <button
      type="button"
      {...props}
      className={className}
    >
      <span
        className={cn(
          'relative flex h-8 w-8 items-center justify-center font-serif text-[17px] leading-none transition',
          modifiers.selected
            ? 'font-medium text-foreground after:absolute after:bottom-0.5 after:left-1/2 after:h-px after:w-4 after:-translate-x-1/2 after:bg-foreground after:content-[""]'
            : modifiers.period
              ? 'text-rose-500 dark:text-rose-300'
              : modifiers.memorial
                ? 'text-amber-600 dark:text-amber-300'
                : 'text-foreground/85 hover:text-foreground',
          modifiers.today && !modifiers.selected && 'font-medium text-primary',
          modifiers.predicted && !modifiers.selected && 'text-rose-400/75 dark:text-rose-300/55',
        )}
      >
        {modifiers.workOff && <WorkBadge flag="休" />}
        {modifiers.workMakeup && <WorkBadge flag="班" />}
        {d}
      </span>
      <span className={cn('jp-day-label', labelClass)}>{special?.label ?? ''}</span>
      <span className="jp-day-dots" aria-hidden>
        {modifiers.today && <span className="h-1 w-1 rounded-full bg-primary/85" />}
        {modifiers.diary && <span className="jp-diary-dot" />}
      </span>
    </button>
  );
}

/** 收起态胶囊里的标注：日程缩成小方块（经期/纪念日已挪到数字上）；心情点已删 */
function CompactDots({ dec }: { dec?: CalendarDayDecoration }) {
  return (
    <span className="flex h-1 items-center gap-0.5">
      {(dec?.scheduleColors ?? []).slice(0, 3).map((c, i) => (
        <span key={`s${i}`} className="h-1 w-1 rounded-[1px]" style={{ backgroundColor: c }} />
      ))}
    </span>
  );
}

const DAY_COMPONENTS = { DayButton: CalendarDayButton };
const CALENDAR_FORMATTERS = {
  // 展开态表头也改中文单字（周一起始，与下面的日期网格一致）；不再用 M/T/W/Th/Fri/Sat/Sun
  formatWeekdayName: (date: Date) =>
    WEEKDAYS_CN[(date.getDay() + 6) % 7],
};

/**
 * 折叠日历（无外壳卡片，由外层提供底色/圆角/阴影，便于与下方详情「相接」）：
 * - 展开态 = 完整月视图网格（周一起始，星期为中文单字「一…日」，日期下带标注）；
 * - 收起态 = 连续跨月的横向日期胶囊：当月正常色、上/下月灰色，点灰色跳到那月；
 * - 「back to today」回到今天并选中；
 * - 收起/展开把手在底部；状态记忆上次（localStorage）。
 */
export function CollapsibleCalendar({
  value,
  onChange,
  dayDecoration,
  onCollapsedChange,
  compact = false,
}: {
  value: string | null; // yyyy-mm-dd（选中日期）
  onChange: (date: string | null) => void;
  dayDecoration?: (date: string) => CalendarDayDecoration | undefined;
  onCollapsedChange?: (collapsed: boolean) => void;
  /** 紧凑模式：缩小格子与间距，用于单卡两栏布局的左栏（约 186px 宽） */
  compact?: boolean;
}) {
  const today = new Date();
  const todayKey = toKey(today.getFullYear(), today.getMonth() + 1, today.getDate());

  const [view, setView] = useState(() => {
    if (value) return { year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)) };
    return { year: today.getFullYear(), month: today.getMonth() + 1 };
  });
  const [collapsed, setCollapsed] = useState(() => {
    try {
      // 默认收起；只有用户手动展开过（'0'）才保持展开
      return localStorage.getItem(COLLAPSED_KEY) !== '0';
    } catch {
      return true;
    }
  });

  /**
   * 一次算好当前视图前后两个月的标注，供月格和收起胶囊共用。
   * 之前每个 modifier 都对同一天重复算 6 次，日记/经期数据一多就会白跑。
   */
  const decorationCache = useMemo(() => {
    const map = new Map<string, CalendarDayDecoration | undefined>();
    if (!dayDecoration) return map;
    const cursor = new Date(view.year, view.month - 2, 1);
    const end = new Date(view.year, view.month + 1, 0);
    while (cursor <= end) {
      const key = toKey(cursor.getFullYear(), cursor.getMonth() + 1, cursor.getDate());
      map.set(key, dayDecoration(key));
      cursor.setDate(cursor.getDate() + 1);
    }
    return map;
  }, [dayDecoration, view.year, view.month]);

  const decOf = (date: Date) =>
    decorationCache.get(toKey(date.getFullYear(), date.getMonth() + 1, date.getDate()));

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      /* ignore */
    }
    onCollapsedChange?.(next);
  };

  // 收起时把今天/选中日期滚到可见处
  useEffect(() => {
    if (!collapsed) return;
    const target = value || todayKey;
    document
      .getElementById(`cal-pill-${target}`)
      ?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [collapsed, value, todayKey]);

  const goPrevMonth = () =>
    setView((v) => (v.month === 1 ? { year: v.year - 1, month: 12 } : { year: v.year, month: v.month - 1 }));
  const goNextMonth = () =>
    setView((v) => (v.month === 12 ? { year: v.year + 1, month: 1 } : { year: v.year, month: v.month + 1 }));

  // 回到今天：只把视图切回当月并滚动到今天，不选中日期（不弹出详情）
  const goToday = () => {
    setView({ year: today.getFullYear(), month: today.getMonth() + 1 });
    onChange(null);
    setTimeout(() => {
      document.getElementById(`cal-pill-${todayKey}`)?.scrollIntoView({ inline: 'center', block: 'nearest' });
    }, 0);
  };

  // 收起态：连续跨月日期串（上月1号 ~ 下月最后一天）。展开时不生成，省掉 90 个对象。
  const strip = useMemo(() => {
    if (!collapsed) return [] as { y: number; m: number; d: number; isMonthStart: boolean }[];
    const rows: { y: number; m: number; d: number; isMonthStart: boolean }[] = [];
    const start = new Date(view.year, view.month - 2, 1);
    const end = new Date(view.year, view.month + 1, 0);
    const cursor = new Date(start);
    while (cursor <= end) {
      rows.push({
        y: cursor.getFullYear(),
        m: cursor.getMonth() + 1,
        d: cursor.getDate(),
        isMonthStart: cursor.getDate() === 1,
      });
      cursor.setDate(cursor.getDate() + 1);
    }
    return rows;
  }, [collapsed, view.year, view.month]);

  return (
    <div
      className={
        compact
          ? 'compact-cal [&_.cal-head]:!px-2 [&_.cal-head]:!pt-3 [&_.cal-body]:!px-2 [&_.cal-body]:!pt-2 [&_.cal-grid]:!gap-0.5 [&_.cal-cell]:!h-5 [&_.cal-cell]:!w-5 [&_.cal-cell-text]:!text-[11px] [&_.cal-week]:!text-[8px] [&_.cal-pill]:!h-10 [&_.cal-pill]:!min-w-7 [&_.cal-pill]:!text-[12px] [&_.cal-marker]:!h-2 [&_.cal-month]:!text-base'
          : undefined
      }
    >
      {/* 排版式头部：大月份 + 数字年月，不套卡片 */}
      <div className="cal-head px-5 pt-5">
        <div className="flex items-start justify-between gap-4">
          <button
            type="button"
            onClick={toggleCollapsed}
            title={collapsed ? '展开整月' : '收起日历'}
            className="cal-month shrink-0 text-left font-serif text-[30px] leading-none tracking-[-0.045em] text-foreground transition hover:text-primary"
          >
            {MONTHS[view.month - 1]}
          </button>

          <div className="flex flex-col items-end gap-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={goPrevMonth}
                aria-label="上个月"
                className={cn(
                  'flex h-6 w-5 items-center justify-center text-muted-foreground/45 transition hover:text-foreground',
                  collapsed && 'invisible',
                )}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={goToday}
                title="回到今天"
                className="font-sans text-[18px] font-medium leading-none tracking-[0.02em] tabular-nums text-foreground/90 transition hover:text-primary"
              >
                {view.year}.{String(view.month).padStart(2, '0')}
              </button>
              <button
                type="button"
                onClick={goNextMonth}
                aria-label="下个月"
                className={cn(
                  'flex h-6 w-5 items-center justify-center text-muted-foreground/45 transition hover:text-foreground',
                  collapsed && 'invisible',
                )}
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <button
              type="button"
              onClick={goToday}
              className="text-[9px] uppercase tracking-[0.2em] text-muted-foreground/55 transition hover:text-foreground"
            >
              today
            </button>
          </div>
        </div>
      </div>

      {/* 内容 */}
      <div className={cn('cal-body', collapsed ? 'px-4 pt-2' : 'px-5 pt-8')}>
        {collapsed ? (
          <div className="flex items-center gap-2 overflow-x-auto px-3 py-1 [scrollbar-width:none] [scroll-padding-inline:12px] [&::-webkit-scrollbar]:hidden">
            {strip.map(({ y, m, d, isMonthStart }) => {
              const ds = toKey(y, m, d);
              const selected = value === ds;
              const isCurrent = m === view.month;
              const isToday = ds === todayKey;
              const dec = decorationCache.get(ds);
              return (
                <Fragment key={ds}>
                  {isMonthStart && (
                    <span className="shrink-0 font-serif text-[9px] uppercase tracking-wider text-muted-foreground">
                      {MONTHS[m - 1].slice(0, 3)}
                    </span>
                  )}
                  <button
                    type="button"
                    id={`cal-pill-${ds}`}
                    onClick={() => {
                      onChange(ds);
                      if (!isCurrent) setView({ year: y, month: m });
                    }}
                    aria-pressed={selected}
                    aria-label={ds}
                    className={cn(
                      'cal-pill relative flex h-12 min-w-9 shrink-0 flex-col items-center justify-center gap-0.5 rounded-full px-2 font-serif text-sm transition',
                      selected
                        ? 'bg-primary text-primary-foreground shadow-[0_4px_10px_-6px_hsl(var(--shadow-color)/0.35)]'
                        : isCurrent
                          ? 'bg-muted text-foreground shadow-[0_2px_6px_-4px_hsl(var(--shadow-color)/0.3)]'
                          : 'bg-muted text-muted-foreground',
                      isToday && !selected && 'ring-2 ring-primary/60',
                    )}
                  >
                    {dec?.workFlag && <WorkBadge flag={dec.workFlag} />}
                    <span className="text-[10px] leading-none opacity-70">
                      {weekdayCharOf(y, m, d)}
                    </span>
                    <span
                      className={cn(
                        'cal-cell-text leading-none',
                        isToday && !selected && 'text-primary',
                        dec?.period === 'solid' && 'text-rose-400',
                        // 纪念日：数字着琥珀色（不在下面标点）；选中/经期实心优先
                        dec?.memorial && dec?.period !== 'solid' && !selected && 'text-amber-400',
                        dec?.period === 'predicted' &&
                          'flex h-6 w-6 items-center justify-center rounded-full ring-[1.5px] ring-rose-400/55',
                      )}
                    >
                      {d}
                    </span>
                    <CompactDots dec={dec} />
                  </button>
                </Fragment>
              );
            })}
          </div>
        ) : (
          <DayPicker
            className="jp-daypicker w-full"
            month={new Date(view.year, view.month - 1, 1)}
            onMonthChange={(month) => setView({ year: month.getFullYear(), month: month.getMonth() + 1 })}
            selected={value ? new Date(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10))) : undefined}
            onSelect={(date) => onChange(date ? toKey(date.getFullYear(), date.getMonth() + 1, date.getDate()) : null)}
            mode="single"
            weekStartsOn={1}
            showOutsideDays={false}
            hideNavigation
            locale={zhCN}
            formatters={CALENDAR_FORMATTERS}
            components={DAY_COMPONENTS}
            classNames={{
              root: 'jp-daypicker',
              months: 'jp-months',
              month: 'jp-month',
              month_grid: 'jp-grid',
              weekdays: 'jp-weekdays',
              // 中文单字比原英文缩写宽：字号 10→11、改无衬线、收窄字距，避免在紧凑的七列里发虚
              weekday: 'jp-weekday !font-sans !text-[11px] !tracking-[0.08em]',
              week: 'jp-week',
              day: 'jp-day',
              day_button: 'jp-day-button',
              selected: 'jp-selected',
              today: 'jp-today',
              outside: 'jp-outside',
              disabled: 'jp-disabled',
              hidden: 'jp-hidden',
              month_caption: 'jp-hidden',
            }}
            modifiers={{
              period: (date) => decOf(date)?.period === 'solid',
              predicted: (date) => decOf(date)?.period === 'predicted',
              memorial: (date) => !!decOf(date)?.memorial,
              diary: (date) => !!decOf(date)?.diary,
              workOff: (date) => decOf(date)?.workFlag === '休',
              workMakeup: (date) => decOf(date)?.workFlag === '班',
            }}
          />
        )}
      </div>

      {/* 底部收起/展开把手 */}
      <button
        type="button"
        onClick={toggleCollapsed}
        aria-label={collapsed ? '展开日历' : '收起日历'}
        aria-expanded={!collapsed}
        className="flex w-full items-center justify-center py-2 text-primary transition hover:text-primary/80"
      >
        {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
      </button>
    </div>
  );
}
