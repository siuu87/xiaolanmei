/**
 * 设置「TA 主动找我」（M8，契约 `.workbuddy/m-audit/m8-automation-contract.md` §6.3 / §7）。
 *
 * - 挂载时 `getProactive()` 一次；总开关 + 5 个分项（总开关关掉时子项置灰 disabled、保留原值）；
 * - 安静时段说明（用后端 `quietLabel`，`quietWindow === 'off'` 时说明已关闭）；
 * - 静音状态容器 `proactive-mute-status` 总是渲染：今天先别找我 / 最近不想开新戏 / 现在没有静音；
 * - 「最近主动」事件列表（最多 10 条）+ 全部标为已读（无未读时仍渲染但 disabled）；
 * - 请求失败在区块内 `proactive-error` 轻提示；切换开关乐观更新，失败回滚。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BellRing,
  CheckCheck,
  Gift,
  ListTodo,
  Loader2,
  Moon,
  Phone,
  Sparkles,
  Ticket,
  Timer,
  VolumeX,
  type LucideIcon,
} from 'lucide-react';
import { IOSSettingGroup } from '@/components/ios/IOSSettingGroup';
import { IOSSettingItem } from '@/components/ios/IOSSettingItem';
import { cn } from '@/lib/utils';
import {
  clearMute,
  getProactive,
  markProactiveRead,
  putProactiveControls,
  type ProactiveControls,
  type ProactiveEvent,
  type ProactiveKind,
  type ProactiveState,
} from '@/lib/api/proactive';

type ChildKey = Exclude<keyof ProactiveControls, 'enabled'>;

/** 分项 5 行：testid 与后端控件字段同名（proactive-<key>） */
const CHILD_ROWS: { key: ChildKey; label: string; desc: string; icon: LucideIcon; bg: string }[] = [
  { key: 'call', label: '主动来电', desc: '想你了会打给你，聊两句', icon: Phone, bg: 'bg-emerald-400' },
  { key: 'gift', label: '主动礼物', desc: '偶尔悄悄塞一份小礼物', icon: Gift, bg: 'bg-rose-400' },
  { key: 'task', label: '主动布置小任务', desc: '派点小活，陪你一起做', icon: ListTodo, bg: 'bg-amber-400' },
  { key: 'ticket', label: '主动邀约船票', desc: '想约你上船看一场小剧场', icon: Ticket, bg: 'bg-violet-400' },
  { key: 'timer', label: '定时消息', desc: '到点主动给你发一条消息', icon: Timer, bg: 'bg-sky-400' },
];

const EVENT_KIND_LABEL: Record<ProactiveKind, string> = {
  call: '来电',
  gift: '礼物',
  task: '任务',
  ticket: '船票',
  timer: '定时消息',
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 本地时间 `MM-DD HH:MM`（静音截止 / 事件时间统一格式） */
function fmtTime(ts: number | null | undefined): string {
  if (ts == null) return '—';
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function errText(e: unknown, fallback: string): string {
  const m = (e as Error)?.message;
  return m && m.trim() ? m : fallback;
}

/** 本地开关（样式对齐 IOSSwitch，但带 data-testid；IOSSwitch 不透传 testid） */
function Toggle({
  testId,
  checked,
  disabled,
  ariaLabel,
  onChange,
}: {
  testId: string;
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      data-testid={testId}
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-8 w-14 shrink-0 rounded-full transition-colors duration-200',
        checked ? 'bg-green-500' : 'bg-muted',
        disabled && 'cursor-not-allowed',
      )}
    >
      <span
        className={cn(
          'absolute left-0.5 top-0.5 h-7 w-7 rounded-full bg-white shadow transition-transform duration-200',
          checked && 'translate-x-6',
        )}
      />
    </button>
  );
}

function EventRow({ ev }: { ev: ProactiveEvent }) {
  const unread = ev.unread || ev.readAt == null;
  return (
    <div data-testid={`proactive-event-${ev.id}`} className="flex items-start gap-2.5 px-4 py-2.5">
      <span className="mt-[7px] flex h-2 w-2 shrink-0 items-center justify-center">
        {unread ? (
          <span
            data-testid="proactive-event-unread"
            className="h-2 w-2 rounded-full bg-primary"
            aria-label="未读"
          />
        ) : (
          <span className="h-2 w-2 rounded-full bg-transparent" aria-hidden />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
            {EVENT_KIND_LABEL[ev.type] ?? ev.type}
          </span>
          <span className="min-w-0 break-words text-[13.5px] font-medium leading-snug text-foreground">
            {ev.title}
          </span>
        </div>
        {ev.detail && (
          <p className="mt-0.5 line-clamp-2 break-words text-[11.5px] leading-relaxed text-muted-foreground">
            {ev.detail}
          </p>
        )}
      </div>
      <span className="shrink-0 pt-0.5 text-[11px] tabular-nums text-muted-foreground">
        {fmtTime(ev.createdAt)}
      </span>
    </div>
  );
}

export function ProactiveSection() {
  const [data, setData] = useState<ProactiveState | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  /** 正在提交的控件 key（防连点） */
  const [busyKey, setBusyKey] = useState<ChildKey | 'enabled' | null>(null);
  /** 正在解除的静音 kind */
  const [clearing, setClearing] = useState<'today' | 'ticket' | null>(null);
  const [marking, setMarking] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await getProactive();
      setData(res);
    } catch (e) {
      setErr(errText(e, '读取「TA 主动找我」设置失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 切换控件：先乐观更新，成功后用后端返回的 controls 覆盖，失败回滚并轻提示 */
  const toggleControl = async (key: ChildKey | 'enabled', next: boolean) => {
    if (!data || busyKey) return;
    const prev = data.controls;
    const nextControls: ProactiveControls = { ...prev, [key]: next };
    setData((d) => (d ? { ...d, controls: nextControls } : d));
    setBusyKey(key);
    setErr('');
    try {
      const res = await putProactiveControls({ [key]: next });
      if (res && res.controls) {
        const merged = res.controls;
        setData((d) => (d ? { ...d, controls: merged } : d));
      }
    } catch (e) {
      setData((d) => (d ? { ...d, controls: prev } : d));
      setErr(errText(e, '保存开关失败，请稍后再试'));
    } finally {
      setBusyKey(null);
    }
  };

  const onClear = async (kind: 'today' | 'ticket') => {
    if (clearing) return;
    setClearing(kind);
    setErr('');
    try {
      await clearMute(kind);
      await load(true);
    } catch (e) {
      setErr(errText(e, '解除静音失败，请稍后再试'));
    } finally {
      setClearing(null);
    }
  };

  const onMarkRead = async () => {
    if (marking) return;
    setMarking(true);
    setErr('');
    try {
      await markProactiveRead();
      await load(true);
    } catch (e) {
      setErr(errText(e, '标记已读失败，请稍后再试'));
    } finally {
      setMarking(false);
    }
  };

  const controls = data?.controls;
  const events = data?.events ?? [];
  const unreadCount = events.filter((e) => e.unread || e.readAt == null).length;
  const quietOff = data?.quietWindow === 'off';
  const quietText = quietOff
    ? '安静时段已关闭：来电与定时消息不再受安静时段限制'
    : `安静时段 ${data?.quietLabel || '23:30–8:00'}：不主动来电、定时消息顺延到早上`;

  return (
    <div className="space-y-5">
      <IOSSettingGroup title="TA 主动找我">
        {err && (
          <p
            role="alert"
            data-testid="proactive-error"
            className="flex items-start gap-1.5 px-4 py-2.5 text-[12px] leading-relaxed text-rose-600 dark:text-rose-300"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 break-words">{err}</span>
          </p>
        )}

        {!data || !controls ? (
          <div className="flex items-center justify-center gap-2 px-4 py-6 text-[13px] text-muted-foreground">
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> 正在读设置…
              </>
            ) : (
              <button
                type="button"
                data-testid="proactive-retry"
                onClick={() => {
                  setErr('');
                  void load();
                }}
                className="rounded-full border border-border bg-card px-3 py-1.5 text-[12px] font-medium text-foreground transition hover:bg-surface-2 active:scale-95"
              >
                读取失败，点此重试
              </button>
            )}
          </div>
        ) : (
          <>
            {/* 总开关 */}
            <IOSSettingItem
              icon={<Sparkles className="h-4 w-4" />}
              iconBg="bg-emerald-400"
              title="允许小蓝莓主动找你"
              subtitle="关掉后下面的主动行为都停下"
              trailing={
                <Toggle
                  testId="proactive-enabled"
                  checked={controls.enabled}
                  disabled={busyKey !== null}
                  ariaLabel="允许小蓝莓主动找你"
                  onChange={(next) => void toggleControl('enabled', next)}
                />
              }
            />

            {/* 5 个分项：总开关关掉时整组置灰 + 开关 disabled，原值保留 */}
            <div className={cn('divide-y divide-border transition-opacity', !controls.enabled && 'opacity-50')}>
              {CHILD_ROWS.map((row) => {
                const Icon = row.icon;
                return (
                  <IOSSettingItem
                    key={row.key}
                    icon={<Icon className="h-4 w-4" />}
                    iconBg={row.bg}
                    title={row.label}
                    subtitle={row.desc}
                    trailing={
                      <Toggle
                        testId={`proactive-${row.key}`}
                        checked={controls[row.key]}
                        disabled={!controls.enabled || busyKey !== null}
                        ariaLabel={row.label}
                        onChange={(next) => void toggleControl(row.key, next)}
                      />
                    }
                  />
                );
              })}
            </div>

            {/* 安静时段说明（用后端 quietLabel） */}
            <div data-testid="proactive-quiet-label" className="flex items-start gap-3 px-4 py-3">
              <span className="jp-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] bg-indigo-400 text-primary-foreground">
                <Moon className="h-4 w-4" aria-hidden />
              </span>
              <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-muted-foreground">{quietText}</p>
            </div>

            {/* 静音状态：容器总是渲染 */}
            <div data-testid="proactive-mute-status" className="space-y-2 px-4 py-3">
              {!data.mutedToday && !data.ticketMuted ? (
                <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                  <VolumeX className="h-4 w-4 shrink-0" aria-hidden />
                  现在没有静音
                </p>
              ) : (
                <>
                  {data.mutedToday && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2 text-[13px] text-foreground">
                        <VolumeX className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                        今天先别找我 · 到 {fmtTime(data.muteUntil)}
                      </span>
                      <button
                        type="button"
                        data-testid="proactive-clear-mute"
                        disabled={clearing !== null}
                        onClick={() => void onClear('today')}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-[11.5px] font-medium text-foreground transition hover:bg-surface-2 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {clearing === 'today' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                        解除
                      </button>
                    </div>
                  )}
                  {data.ticketMuted && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2 text-[13px] text-foreground">
                        <VolumeX className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                        最近不想开新戏 · 到 {fmtTime(data.ticketMuteUntil)}
                      </span>
                      <button
                        type="button"
                        data-testid="proactive-clear-ticket-mute"
                        disabled={clearing !== null}
                        onClick={() => void onClear('ticket')}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-[11.5px] font-medium text-foreground transition hover:bg-surface-2 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {clearing === 'ticket' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                        解除
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </IOSSettingGroup>

      {/* 最近主动：事件列表（最多 10 条）+ 全部标为已读 */}
      <section className="mx-4">
        <div className="mb-2 flex items-center justify-between gap-2 px-4">
          <p className="flex items-center gap-1.5 text-[12px] font-medium tracking-wide text-muted-foreground/75">
            <BellRing className="h-3.5 w-3.5" aria-hidden />
            最近主动
          </p>
          <button
            type="button"
            data-testid="proactive-mark-read"
            onClick={() => void onMarkRead()}
            disabled={!data || marking || unreadCount === 0}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-[11.5px] font-medium text-foreground transition hover:bg-surface-2 active:scale-95 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {marking ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
            ) : (
              <CheckCheck className="h-3 w-3" aria-hidden />
            )}
            全部标为已读
          </button>
        </div>
        <div data-testid="proactive-events" className="glass divide-y divide-border overflow-hidden rounded-2xl">
          {!data && loading ? (
            <div className="flex items-center justify-center gap-2 px-4 py-5 text-[12.5px] text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> 加载中…
            </div>
          ) : events.length === 0 ? (
            <div
              data-testid="proactive-events-empty"
              className="flex flex-col items-center justify-center gap-1.5 px-4 py-6 text-center"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
                <Moon className="h-4 w-4" aria-hidden />
              </span>
              <p className="text-[13px] text-muted-foreground">TA 最近很安静</p>
            </div>
          ) : (
            events.slice(0, 10).map((ev) => <EventRow key={ev.id} ev={ev} />)
          )}
        </div>
      </section>
    </div>
  );
}
