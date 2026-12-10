import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Check, Minus, Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { periodSummary } from '@/lib/cycle';
import { diaryDayKey, AUTHOR_LABEL } from '@/features/diary/diaryData';
import { useDiaryStore } from '@/features/diary/diaryStore';
import { generateDiaryFromMoments } from '@/lib/api/home';
import {
  CollapsibleCalendar,
  type CalendarDayDecoration,
} from '@/features/calendar/CollapsibleCalendar';
import { daySpecial, dayWorkFlag } from '@/features/calendar/chineseCalendar';
import { lunarTextOf } from '@/features/calendar/almanac';
import { AlmanacPage } from '@/features/calendar/AlmanacPage';
import {
  usePeriodStore,
  periodDayIndexOf,
  predictNextStart,
  isPredictedDay,
  careMessage,
} from './periodStore';
import { useMemorialStore, memorialOnDate } from './memorialStore';
import { useLifeStore } from '@/features/life/lifeStore';

const WEEK_LABELS = ['日', '一', '二', '三', '四', '五', '六'];
const PANEL_TITLE = 'text-[12px] font-medium text-muted-foreground';

/**
 * 首页日历（2026-12-03）：
 * - 恢复最早那版「可收起」的整月日历：展开是完整月视图，收起是一条横向日期胶囊。
 * - 点击日期在卡片下方展开当天详情（农历 / 纪念日 / 节日 / 日记 / 经期）。
 * - 颜色走当前北欧 token，不再使用旧版深蓝。
 */
export function CalendarCard({
  onMomentDate,
}: {
  onMomentDate?: (date: string) => void;
} = {}) {
  const navigate = useNavigate();
  const entries = useDiaryStore((s) => s.entries);
  const loadDiary = useDiaryStore((s) => s.load);
  const records = usePeriodStore((s) => s.records);
  const settings = usePeriodStore((s) => s.settings);
  const setSetting = usePeriodStore((s) => s.setSetting);
  const toggleDay = usePeriodStore((s) => s.toggleDay);
  const memorialDays = useMemorialStore((s) => s.days);
  const loadMemorials = useMemorialStore((s) => s.load);
  const lifeRecords = useLifeStore((s) => s.records);
  const loadLife = useLifeStore((s) => s.load);

  useEffect(() => {
    loadMemorials();
    loadDiary();
    loadLife();
  }, [loadMemorials, loadDiary, loadLife]);

  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [periodModalOpen, setPeriodModalOpen] = useState(false);
  const [almanacOpen, setAlmanacOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetDragY, setSheetDragY] = useState(0);
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoHint, setAutoHint] = useState('');
  const sheetDragStart = useRef<number | null>(null);
  const sheetCloseTimer = useRef<number | null>(null);

  const [sy, sm, sd] = selectedDate ? selectedDate.split('-').map(Number) : [0, 0, 0];
  const selectedKey = selectedDate ? `${sy}-${sm}-${sd}` : null;
  const selectedISO = selectedDate;
  const selectedWeek = selectedDate
    ? `星期${WEEK_LABELS[new Date(sy, sm - 1, sd).getDay()]}`
    : '';
  const lunarText = selectedDate ? lunarTextOf(sy, sm, sd) : null;
  const selectedMemorial = selectedDate ? memorialOnDate(memorialDays, sy, sm, sd) : null;
  const selectedSpecial = selectedDate ? daySpecial(sy, sm, sd) : null;
  const diaryOfDay = selectedKey
    ? (entries.find((d) => diaryDayKey(d) === selectedKey) ?? null)
    : null;
  /** 23:30 由「此刻」整理出来的那一页；没有就退回当天任意一篇日记 */
  const autoDiaryOfDay = selectedKey
    ? (entries.find(
        (d) =>
          diaryDayKey(d) === selectedKey &&
          d.time === '23:30' &&
          (d.tags ?? []).includes('此刻'),
      ) ?? null)
    : null;
  const shownDiaryOfDay = autoDiaryOfDay ?? diaryOfDay;
  const selectedPeriodIdx = selectedISO ? periodDayIndexOf(selectedISO, records) : null;
  const quickOfDay = useMemo(
    () =>
      selectedISO
        ? lifeRecords
            .filter((r) => r.kind === 'quick' && r.date === selectedISO)
            .sort((a, b) => (b.time || '').localeCompare(a.time || ''))
        : [],
    [lifeRecords, selectedISO],
  );

  const next = predictNextStart(records, settings);
  const periodSummaryText = periodSummary(records, settings);

  // 日记日期先做成 Set：避免 42 个日期格 × 每条日记反复扫一遍。
  const diaryDays = useMemo(() => new Set(entries.map(diaryDayKey)), [entries]);

  const dayDecoration = useCallback(
    (iso: string): CalendarDayDecoration | undefined => {
      const [y, m, d] = iso.split('-').map(Number);
      const memorial = !!memorialOnDate(memorialDays, y, m, d);
      const sp = daySpecial(y, m, d);
      const workFlag = dayWorkFlag(y, m, d) ?? undefined;
      const periodIdx = periodDayIndexOf(iso, records);
      const diary = diaryDays.has(iso);
      const period =
        periodIdx !== null
          ? ('solid' as const)
          : isPredictedDay(iso, next, settings.periodDays)
            ? ('predicted' as const)
            : undefined;
      if (!period && !memorial && !diary && !workFlag && !sp?.label) return undefined;
      return {
        period,
        memorial,
        diary,
        workFlag,
        label: sp?.label,
        labelKind: sp?.kind,
      };
    },
    [diaryDays, memorialDays, next, records, settings.periodDays],
  );

  const handleSelectDate = (date: string | null) => {
    if (sheetCloseTimer.current !== null) {
      window.clearTimeout(sheetCloseTimer.current);
      sheetCloseTimer.current = null;
    }
    if (!date) setSheetOpen(false);
    setSelectedDate((prev) => (prev === date ? null : date));
  };

  const closeSheet = useCallback(() => {
    setSheetOpen(false);
    if (sheetCloseTimer.current !== null) window.clearTimeout(sheetCloseTimer.current);
    sheetCloseTimer.current = window.setTimeout(() => {
      setSelectedDate(null);
      sheetCloseTimer.current = null;
    }, 240);
  }, []);

  useEffect(
    () => () => {
      if (sheetCloseTimer.current !== null) window.clearTimeout(sheetCloseTimer.current);
    },
    [],
  );

  // 首次选中日期时，从底部升起；换日期时只换内容，不重复播动画。
  useEffect(() => {
    if (!selectedDate) return;
    setSheetDragY(0);
    if (sheetOpen) return;
    const frame = window.requestAnimationFrame(() => setSheetOpen(true));
    return () => window.cancelAnimationFrame(frame);
    // sheetOpen 故意不放进依赖：只在“从无到有”时触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate]);

  // 抽屉打开时锁住页面滚动，并支持 Esc 关闭。
  useEffect(() => {
    if (!selectedDate) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSheet();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [selectedDate, closeSheet]);

  const startSheetDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    sheetDragStart.current = event.clientY;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveSheetDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (sheetDragStart.current === null) return;
    setSheetDragY(Math.max(0, event.clientY - sheetDragStart.current));
  };
  const endSheetDrag = () => {
    if (sheetDragStart.current === null) return;
    sheetDragStart.current = null;
    if (sheetDragY > 84) {
      setSheetDragY(0);
      closeSheet();
    } else {
      setSheetDragY(0);
    }
  };

  const generateFromMoments = async () => {
    if (!selectedISO || autoBusy) return;
    setAutoBusy(true);
    setAutoHint('');
    try {
      const r = await generateDiaryFromMoments(selectedISO);
      if (r.ok) {
        await loadDiary();
        setAutoHint(r.skipped ? '已经整理过了' : '已整理成 23:30 的日记');
      } else {
        setAutoHint(r.message || '这天的此刻还没法整理');
      }
    } catch {
      setAutoHint('整理失败，晚点再试');
    } finally {
      setAutoBusy(false);
      window.setTimeout(() => setAutoHint(''), 3200);
    }
  };

  const lastRecord = records.length > 0 ? records[records.length - 1] : null;
  const lastStart = lastRecord?.days[0] ?? null;
  const lastStartLabel = lastStart
    ? `${Number(lastStart.slice(5, 7))}月${Number(lastStart.slice(8, 10))}日`
    : '暂无记录';

  return (
    <div data-testid="calendar-card" className="relative overflow-hidden">
      <CollapsibleCalendar
        value={selectedDate}
        onChange={handleSelectDate}
        dayDecoration={dayDecoration}
        onCollapsedChange={(collapsed) => {
          if (collapsed) setSelectedDate(null);
        }}
      />

      {selectedDate && (
        <DayDetailSheet
          open={sheetOpen}
          dragY={sheetDragY}
          onClose={closeSheet}
          onPointerDown={startSheetDrag}
          onPointerMove={moveSheetDrag}
          onPointerUp={endSheetDrag}
        >
          <div className="flex items-baseline justify-between gap-3">
            <div>
              <span className="text-[14px] font-medium text-foreground">
                {sm} 月 {sd} 日
              </span>
              <span className="ml-2 text-[11px] text-muted-foreground">{selectedWeek}</span>
            </div>
            <button
              type="button"
              onClick={() =>
                selectedKey && navigate(`/diary?date=${selectedKey}${diaryOfDay ? '' : '&new=1'}`)
              }
              className="text-[11px] font-medium text-muted-foreground transition hover:text-foreground"
            >
              {diaryOfDay ? '查看日记' : '记日记'} →
            </button>
          </div>

          <div className="mt-3 space-y-2.5">
            {lunarText && (
              <button
                type="button"
                onClick={() => setAlmanacOpen(true)}
                className="flex w-full items-center justify-between text-left"
              >
                <span className={PANEL_TITLE}>农历</span>
                <span className="text-[12px] text-foreground/80">{lunarText}</span>
              </button>
            )}

            {selectedMemorial && (
              <div className="flex items-center justify-between">
                <span className={PANEL_TITLE}>纪念日</span>
                <span className="max-w-[70%] truncate text-[12px] text-foreground/75">
                  {selectedMemorial.title}
                </span>
              </div>
            )}

            {selectedSpecial && (
              <div className="flex items-center justify-between">
                <span className={PANEL_TITLE}>节日</span>
                <span className="max-w-[70%] truncate text-[12px] text-foreground/65">
                  {selectedSpecial.label}
                </span>
              </div>
            )}

            <div className="border-t border-border/50 pt-2.5">
              <div className="flex items-center justify-between">
                <span className={PANEL_TITLE}>经期</span>
                <button
                  type="button"
                  onClick={() => setPeriodModalOpen(true)}
                  className="text-[11px] font-medium text-muted-foreground transition hover:text-foreground"
                >
                  设置
                </button>
              </div>
              {periodSummaryText && (
                <p className="mt-0.5 text-[10.5px] text-muted-foreground/70">{periodSummaryText}</p>
              )}
              {selectedISO && (
                <p className="mt-1 text-[11.5px] leading-5 text-foreground/70">
                  {careMessage({ records, settings }, selectedISO)}
                </p>
              )}
              <button
                type="button"
                onClick={() => selectedISO && toggleDay(selectedISO)}
                className="mt-2 flex items-center gap-2"
              >
                <span
                  className={cn(
                    'flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition',
                    selectedPeriodIdx !== null
                      ? 'border-foreground bg-foreground text-background'
                      : 'border-border bg-transparent',
                  )}
                >
                  {selectedPeriodIdx !== null && <Check className="h-2.5 w-2.5" />}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {selectedPeriodIdx !== null ? '已记入经期' : '记入经期'}
                </span>
              </button>
            </div>

            {shownDiaryOfDay && (
              <button
                type="button"
                onClick={() => selectedKey && navigate(`/diary?date=${selectedKey}`)}
                className="block w-full border-t border-border/50 pt-2.5 text-left"
              >
                <span className="flex items-center gap-1.5">
                  <span className={PANEL_TITLE}>
                    日记 · {AUTHOR_LABEL[shownDiaryOfDay.author]}
                  </span>
                  {autoDiaryOfDay && (
                    <span className="rounded-full bg-foreground/[0.06] px-1.5 py-0.5 text-[9px] leading-none text-muted-foreground">
                      23:30 · 由此刻整理
                    </span>
                  )}
                </span>
                <p className="mt-1 line-clamp-2 text-[11.5px] leading-5 text-foreground/70">
                  {shownDiaryOfDay.content}
                </p>
              </button>
            )}

            {selectedISO && (
              <div className="border-t border-border/50 pt-2.5">
                <div className="flex items-center justify-between">
                  <span className={PANEL_TITLE}>此刻</span>
                  <button
                    type="button"
                    onClick={() => onMomentDate?.(selectedISO)}
                    className="text-[11px] font-medium text-muted-foreground transition hover:text-foreground"
                  >
                    {quickOfDay.length > 0 ? '再记一条 →' : '留一句 →'}
                  </button>
                </div>
                {quickOfDay.length > 0 ? (
                  <div className="mt-1.5 space-y-1">
                    {quickOfDay.slice(0, 3).map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => onMomentDate?.(selectedISO)}
                        className="flex w-full items-center gap-2 rounded-lg text-left text-[11px] text-foreground/70 transition hover:text-foreground"
                      >
                        <span className="shrink-0 tabular-nums text-muted-foreground/60">
                          {r.time || '—'}
                        </span>
                        <span className="truncate">{r.title}</span>
                        {r.category && <span className="shrink-0">{r.category}</span>}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1 text-[10.5px] text-muted-foreground/60">这天还没有此刻</p>
                )}
                {quickOfDay.length > 0 && (
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={autoBusy || !!autoDiaryOfDay}
                      onClick={() => void generateFromMoments()}
                      className="rounded-full border border-border/70 px-2.5 py-1 text-[10px] font-medium text-foreground/70 transition disabled:opacity-55"
                    >
                      {autoBusy
                        ? '整理中…'
                        : autoDiaryOfDay
                          ? '已整理 · 23:30'
                          : '整理成日记 · 23:30'}
                    </button>
                    {autoHint && (
                      <span className="truncate text-[9.5px] text-muted-foreground/60">{autoHint}</span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </DayDetailSheet>
      )}

      {almanacOpen && selectedDate && (
        <AlmanacPage y={sy} m={sm} d={sd} onBack={() => setAlmanacOpen(false)} />
      )}

      {periodModalOpen && (
        <PeriodSettingsModal
          settings={settings}
          setSetting={setSetting}
          lastStartLabel={lastStartLabel}
          onClose={() => setPeriodModalOpen(false)}
        />
      )}
    </div>
  );
}

/* ---------------------------- 日期详情底部抽屉 ---------------------------- */

function DayDetailSheet({
  open,
  dragY,
  onClose,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  children,
}: {
  open: boolean;
  dragY: number;
  onClose: () => void;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp: () => void;
  children: React.ReactNode;
}) {
  return createPortal(
    <div
      className="fixed inset-0 z-[1400]"
      role="dialog"
      aria-modal="true"
      aria-label="日期详情"
      data-testid="date-detail-sheet"
    >
      <button
        type="button"
        aria-label="关闭日期详情"
        onClick={onClose}
        className={cn(
          'absolute inset-0 bg-black/40 backdrop-blur-[2px] transition-opacity duration-300',
          open ? 'opacity-100' : 'opacity-0',
        )}
      />

      <div
        className={cn(
          'absolute inset-x-0 bottom-0 mx-auto flex max-h-[82dvh] w-full max-w-[520px] flex-col overflow-hidden rounded-t-[26px] border border-b-0 border-border/70 bg-surface shadow-[0_-18px_60px_rgba(0,0,0,0.22)]',
          dragY > 0 ? 'transition-none' : 'transition-transform duration-300 ease-out',
          !open && 'translate-y-full',
        )}
        style={open ? { transform: `translateY(${dragY}px)` } : undefined}
      >
        <div
          className="relative shrink-0 touch-none select-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/25" />
          <div className="h-4" />
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={onClose}
            aria-label="关闭"
            className="absolute right-3 top-2 flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition active:bg-surface-2"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-[calc(env(safe-area-inset-bottom)+20px)]">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ---------------------------- 经期设置弹窗 ---------------------------- */

function StepperRow({
  label,
  value,
  min,
  max,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center justify-between py-2.5">
      <span className="text-[13px] text-foreground/80">{label}</span>
      <div className="flex items-center gap-3">
        <button
          type="button"
          aria-label={`减少${label}`}
          onClick={() => onChange(Math.max(min, value - 1))}
          className="flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted"
        >
          <Minus className="h-4 w-4" />
        </button>
        <span className="w-12 text-center text-[14px] font-medium text-foreground">
          {value} {unit}
        </span>
        <button
          type="button"
          aria-label={`增加${label}`}
          onClick={() => onChange(Math.min(max, value + 1))}
          className="flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

function PeriodSettingsModal({
  settings,
  setSetting,
  lastStartLabel,
  onClose,
}: {
  settings: { periodDays: number; cycleDays: number; regular: boolean };
  setSetting: (s: Partial<{ periodDays: number; cycleDays: number; regular: boolean }>) => void;
  lastStartLabel: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-[1500] flex items-center justify-center bg-scrim p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[320px] rounded-[20px] bg-surface p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        data-testid="period-settings-modal"
      >
        <h3 className="text-[15px] font-semibold text-foreground">经期设置</h3>
        <div className="mt-3 border-t border-border/70" />

        <StepperRow
          label="周期天数"
          value={settings.cycleDays}
          min={15}
          max={60}
          unit="天"
          onChange={(v) => setSetting({ cycleDays: v })}
        />
        <StepperRow
          label="经期天数"
          value={settings.periodDays}
          min={1}
          max={14}
          unit="天"
          onChange={(v) => setSetting({ periodDays: v })}
        />
        <div className="flex items-center justify-between py-2.5">
          <span className="text-[13px] text-foreground/80">上次经期</span>
          <span className="text-[13px] text-muted-foreground">{lastStartLabel}</span>
        </div>
        <div className="flex items-center justify-between py-2.5">
          <span className="text-[13px] text-foreground/80">是否规律</span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.regular}
            onClick={() => setSetting({ regular: !settings.regular })}
            className={cn(
              'relative h-6 w-11 rounded-full transition',
              settings.regular ? 'bg-foreground' : 'bg-muted-foreground/30',
            )}
          >
            <span
              className={cn(
                'absolute top-0.5 h-5 w-5 rounded-full bg-background shadow transition-all',
                settings.regular ? 'left-[22px]' : 'left-0.5',
              )}
            />
          </button>
        </div>
        {!settings.regular && (
          <div className="mt-1 text-[11px] text-muted-foreground/70">
            不规律时按历史记录的平均周期预测
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          className="mt-4 h-10 w-full rounded-[22px] bg-primary text-sm font-medium text-primary-foreground transition hover:opacity-90"
        >
          保存
        </button>
      </div>
    </div>,
    document.body,
  );
}

export default CalendarCard;
