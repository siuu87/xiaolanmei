/**
 * M8 定时任务面板（工作台「定时任务」tab）。
 *
 * 契约：`.workbuddy/m-audit/m8-automation-contract.md` §6.2 / §7。
 * - 列表 / 空态 / 新建编辑（内联表单，新建与编辑共用）/ 启停 / 立即运行 / 直接删除；
 * - 每项显示类型中文标签、日程文案、下次运行（本地 `MM-DD HH:MM`）、上次结果
 *   （ok → 正文；error → `上次失败：…`；skipped → `上次跳过：…`；从未运行不渲染 `wb-auto-result-${id}`）；
 * - 操作后重新 `listAutomations()` 刷新；请求失败在面板顶部 `wb-auto-error` 显示；
 * - 本组件只在 `tab === 'automations'` 时挂载，挂载时拉一次，不轮询。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Clock,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  createAutomation,
  deleteAutomation,
  listAutomations,
  patchAutomation,
  runAutomation,
  type Automation,
  type AutomationFreq,
  type AutomationInput,
  type AutomationKind,
} from '@/lib/api/automations';

/** 类型下拉（新建 / 编辑共用）：value 是后端 kind，label 按契约 §6.2 */
const KIND_OPTIONS: { value: AutomationKind; label: string; short: string }[] = [
  { value: 'todo_summary', label: '今日早报（待办+日程）', short: '今日早报' },
  { value: 'weekly_report', label: '每周小结', short: '每周小结' },
  { value: 'weather', label: '天气提醒', short: '天气提醒' },
  { value: 'custom', label: '自定义消息', short: '自定义消息' },
];

const FREQ_OPTIONS: { value: AutomationFreq; label: string }[] = [
  { value: 'daily', label: '每天' },
  { value: 'weekly', label: '每周' },
];

/** 0=周日 … 6=周六 */
const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 本地时间 `MM-DD HH:MM`（契约 §6.2 `wb-auto-next` 格式） */
function formatRunTime(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function kindShort(kind: AutomationKind): string {
  return KIND_OPTIONS.find((k) => k.value === kind)?.short ?? kind;
}

/** 日程文案：daily `每天 HH:MM`；weekly `每周X HH:MM` */
function scheduleText(a: Automation): string {
  if (a.freq === 'weekly') return `每周${WEEKDAY_LABELS[a.weekday ?? 0]} ${a.time}`;
  return `每天 ${a.time}`;
}

interface FormState {
  title: string;
  kind: AutomationKind;
  prompt: string;
  freq: AutomationFreq;
  time: string;
  weekday: number;
}

const DEFAULT_FORM: FormState = {
  title: '',
  kind: 'todo_summary',
  prompt: '',
  freq: 'daily',
  time: '08:00',
  weekday: 1,
};

function formFrom(a: Automation): FormState {
  return {
    title: a.title,
    kind: a.kind,
    prompt: a.prompt || '',
    freq: a.freq === 'weekly' ? 'weekly' : 'daily',
    time: a.time || '08:00',
    weekday: typeof a.weekday === 'number' ? a.weekday : 1,
  };
}

const inputCls =
  'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:border-primary focus:ring-1 focus:ring-primary';
const labelCls = 'mb-1 block text-[11.5px] font-medium text-muted-foreground';
const btnBase =
  'inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11.5px] font-medium transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-50';
const btnGhost = 'border-border bg-card text-foreground hover:bg-surface-2';
const btnPrimary = 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15';
const btnDanger = 'border-rose-500/30 bg-rose-500/10 text-rose-600 hover:bg-rose-500/15 dark:text-rose-300';

export function AutomationsPanel() {
  const [items, setItems] = useState<Automation[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [formErr, setFormErr] = useState('');
  /** 正在操作的任务（禁用按钮防连点） */
  const [acting, setActing] = useState<{ id: string; kind: 'toggle' | 'run' | 'delete' } | null>(null);

  /** null=表单关闭；{ id: null }=新建；{ id: string }=编辑该任务 */
  const [editing, setEditing] = useState<{ id: string | null } | null>(null);
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listAutomations();
      setItems(res.items ?? []);
    } catch (e) {
      setErr((e as Error).message || '加载定时任务失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const errText = (e: unknown, fallback: string) => {
    const m = (e as Error)?.message;
    return m && m.trim() ? m : fallback;
  };

  /* ---------------- 表单 ---------------- */

  const openCreate = () => {
    setEditing({ id: null });
    setForm(DEFAULT_FORM);
    setFormErr('');
    setErr('');
  };

  const openEdit = (a: Automation) => {
    setEditing({ id: a.id });
    setForm(formFrom(a));
    setFormErr('');
    setErr('');
  };

  const closeForm = () => {
    setEditing(null);
    setFormErr('');
  };

  const setField = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const save = async () => {
    if (saving || !editing) return;
    const title = form.title.trim();
    const prompt = form.prompt.trim();
    // 与后端校验口径一致（契约 §4.2）：先在本地拦一下，错误文案直接可读
    if (!title) {
      setFormErr('title 不能为空');
      return;
    }
    if (title.length > 40) {
      setFormErr('title 不能超过 40 字');
      return;
    }
    if (form.kind === 'custom' && !prompt) {
      setFormErr('custom 需要 prompt');
      return;
    }
    if (form.kind === 'custom' && prompt.length > 500) {
      setFormErr('prompt 不能超过 500 字');
      return;
    }
    if (!TIME_RE.test(form.time)) {
      setFormErr('time 必须是 HH:MM');
      return;
    }
    const weekday = form.freq === 'weekly' ? form.weekday : null;
    if (form.freq === 'weekly' && (weekday === null || weekday < 0 || weekday > 6)) {
      setFormErr('weekday 只能是 0-6');
      return;
    }
    const payload: AutomationInput = {
      title,
      kind: form.kind,
      prompt: form.kind === 'custom' ? prompt : '',
      freq: form.freq,
      time: form.time,
      weekday,
    };
    setSaving(true);
    setFormErr('');
    setErr('');
    try {
      if (editing.id) await patchAutomation(editing.id, payload);
      else await createAutomation({ ...payload, enabled: true });
      setEditing(null);
      await load();
    } catch (e) {
      setFormErr(errText(e, '保存失败，请稍后再试'));
    } finally {
      setSaving(false);
    }
  };

  /* ---------------- 列表操作 ---------------- */

  const toggle = async (a: Automation) => {
    if (acting) return;
    setActing({ id: a.id, kind: 'toggle' });
    setErr('');
    try {
      await patchAutomation(a.id, { enabled: !a.enabled });
      await load();
    } catch (e) {
      setErr(errText(e, '切换启停失败，请稍后再试'));
    } finally {
      setActing(null);
    }
  };

  const runNow = async (a: Automation) => {
    if (acting) return;
    setActing({ id: a.id, kind: 'run' });
    setErr('');
    try {
      await runAutomation(a.id);
      await load();
    } catch (e) {
      setErr(errText(e, '运行失败，请稍后再试'));
    } finally {
      setActing(null);
    }
  };

  const remove = async (a: Automation) => {
    if (acting) return;
    // 契约约定：直接删除（不二次确认）
    setActing({ id: a.id, kind: 'delete' });
    setErr('');
    try {
      await deleteAutomation(a.id);
      if (editing?.id === a.id) setEditing(null);
      await load();
    } catch (e) {
      setErr(errText(e, '删除失败，请稍后再试'));
    } finally {
      setActing(null);
    }
  };

  const shownErr = err || formErr;
  const showEmpty = !loading && items.length === 0;

  return (
    <div data-testid="wb-automations-panel" className="space-y-3">
      {/* 头部 */}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="display text-[17px] font-semibold leading-tight text-foreground">定时任务</h2>
          <p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">
            到点让 TA 替你做事：早报、周结、天气和自定义消息；跑完结果留在这里。
          </p>
        </div>
        <button
          type="button"
          data-testid="wb-auto-refresh"
          onClick={() => void load()}
          disabled={loading}
          aria-label="刷新定时任务"
          title="刷新"
          className="icon-btn h-8 w-8 shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
        </button>
        <button
          type="button"
          data-testid="wb-auto-new"
          onClick={openCreate}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-primary px-3 text-[12px] font-medium text-primary-foreground transition hover:opacity-90 active:scale-95"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          新建
        </button>
      </div>

      {/* 顶部错误 */}
      {shownErr && (
        <div
          role="alert"
          data-testid="wb-auto-error"
          className="paper-card flex items-start gap-2 px-4 py-3 text-[12.5px] leading-relaxed text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{shownErr}</span>
        </div>
      )}

      {/* 新建 / 编辑表单（内联卡片） */}
      {editing && (
        <form
          data-testid="wb-auto-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="paper-card space-y-3 p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="display text-[15px] font-semibold text-foreground">
              {editing.id ? '编辑定时任务' : '新建定时任务'}
            </h3>
          </div>

          <label className="block">
            <span className={labelCls}>标题（必填，≤40 字）</span>
            <input
              data-testid="wb-auto-form-title"
              value={form.title}
              onChange={(e) => setField('title', e.target.value)}
              maxLength={40}
              placeholder="如：今日早报 / 喝水提醒"
              className={inputCls}
              autoFocus
            />
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className={labelCls}>类型</span>
              <select
                data-testid="wb-auto-form-kind"
                value={form.kind}
                onChange={(e) => setField('kind', e.target.value as AutomationKind)}
                className={inputCls}
              >
                {KIND_OPTIONS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className={labelCls}>频率</span>
                <select
                  data-testid="wb-auto-form-freq"
                  value={form.freq}
                  onChange={(e) => setField('freq', e.target.value as AutomationFreq)}
                  className={inputCls}
                >
                  {FREQ_OPTIONS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className={labelCls}>时间</span>
                <input
                  data-testid="wb-auto-form-time"
                  type="time"
                  value={form.time}
                  onChange={(e) => setField('time', e.target.value)}
                  className={inputCls}
                />
              </label>
            </div>
          </div>

          {form.freq === 'weekly' && (
            <label className="block">
              <span className={labelCls}>每周几</span>
              <select
                data-testid="wb-auto-form-weekday"
                value={String(form.weekday)}
                onChange={(e) => setField('weekday', Number(e.target.value))}
                className={inputCls}
              >
                {WEEKDAY_LABELS.map((name, idx) => (
                  <option key={idx} value={String(idx)}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {form.kind === 'custom' && (
            <label className="block">
              <span className={labelCls}>嘱托内容（必填，≤500 字）</span>
              <textarea
                data-testid="wb-auto-form-prompt"
                value={form.prompt}
                onChange={(e) => setField('prompt', e.target.value)}
                rows={3}
                maxLength={500}
                placeholder="想让 TA 到点对你说什么？比如：提醒我今晚 10 点前交作业"
                className={cn(inputCls, 'resize-y')}
              />
            </label>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              data-testid="wb-auto-form-cancel"
              onClick={closeForm}
              disabled={saving}
              className={cn(btnBase, btnGhost, 'h-8 px-3 text-[12px]')}
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="wb-auto-form-save"
              disabled={saving}
              className={cn(btnBase, btnPrimary, 'h-8 px-3 text-[12px]')}
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </form>
      )}

      {/* 列表 / 空态 / 加载 */}
      {loading && items.length === 0 ? (
        <div
          data-testid="wb-auto-loading"
          className="paper-card flex items-center justify-center gap-2 px-4 py-8 text-[12.5px] text-muted-foreground"
        >
          <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
        </div>
      ) : showEmpty ? (
        <div data-testid="wb-auto-empty" className="paper-card px-4 py-8 text-center">
          <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
            <Clock className="h-5 w-5" />
          </span>
          <p className="mt-2.5 text-[13px] font-medium text-foreground">还没有定时任务，点「新建」安排一条吧</p>
          <p className="mt-1 text-[11.5px] leading-5 text-muted-foreground">
            每天 / 每周到点自动跑：今日早报、每周小结、天气提醒，或自定义一句想听的话。
          </p>
        </div>
      ) : (
        <div data-testid="wb-auto-list" className="space-y-2.5">
          {items.map((a) => {
            const itemBusy = acting?.id === a.id;
            const disabled = acting !== null;
            return (
              <div key={a.id} data-testid={`wb-auto-${a.id}`} className="paper-card p-4">
                <div className="flex items-start gap-2.5">
                  <span
                    className={cn(
                      'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl',
                      a.enabled
                        ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                        : 'bg-muted text-muted-foreground',
                    )}
                  >
                    <Clock className="h-4 w-4" aria-hidden />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="min-w-0 break-words text-[14px] font-semibold leading-snug text-foreground">
                        {a.title}
                      </span>
                      <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] leading-none text-amber-700 dark:text-amber-300">
                        {kindShort(a.kind)}
                      </span>
                      {!a.enabled && (
                        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] leading-none text-muted-foreground">
                          已停用
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted-foreground">
                      <span>{scheduleText(a)}</span>
                      <span aria-hidden>·</span>
                      <span>
                        下次{' '}
                        <span
                          data-testid={`wb-auto-next-${a.id}`}
                          className="font-medium tabular-nums text-foreground/85"
                        >
                          {formatRunTime(a.nextRunAt)}
                        </span>
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    data-testid={`wb-auto-toggle-${a.id}`}
                    aria-checked={a.enabled}
                    aria-label={`启用「${a.title}」`}
                    disabled={disabled}
                    onClick={() => void toggle(a)}
                    className={cn(
                      'relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                      a.enabled ? 'bg-primary' : 'bg-muted-foreground/30',
                    )}
                  >
                    <span
                      className={cn(
                        'absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform',
                        a.enabled && 'translate-x-5',
                      )}
                    />
                  </button>
                </div>

                {/* 上次结果：从未运行（lastStatus 为空）时不渲染 wb-auto-result-${id} */}
                {a.lastStatus && (
                  <p
                    data-testid={`wb-auto-result-${a.id}`}
                    className={cn(
                      'mt-2.5 break-words rounded-xl px-2.5 py-2 text-[11.5px] leading-relaxed',
                      a.lastStatus === 'ok'
                        ? 'bg-emerald-500/10 text-foreground/85'
                        : a.lastStatus === 'error'
                          ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                          : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {a.lastStatus === 'ok'
                      ? a.lastResult || '（这次没有返回内容）'
                      : a.lastStatus === 'error'
                        ? `上次失败：${a.lastError || '未知错误'}`
                        : `上次跳过：${a.lastError || '已跳过'}`}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`wb-auto-run-${a.id}`}
                    onClick={() => void runNow(a)}
                    disabled={disabled}
                    className={cn(btnBase, btnPrimary)}
                  >
                    {itemBusy && acting?.kind === 'run' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <Play className="h-3.5 w-3.5" aria-hidden />
                    )}
                    {itemBusy && acting?.kind === 'run' ? '运行中…' : '立即运行'}
                  </button>
                  <button
                    type="button"
                    data-testid={`wb-auto-edit-${a.id}`}
                    onClick={() => openEdit(a)}
                    disabled={disabled || saving}
                    className={cn(btnBase, btnGhost)}
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden />
                    编辑
                  </button>
                  <button
                    type="button"
                    data-testid={`wb-auto-delete-${a.id}`}
                    onClick={() => void remove(a)}
                    disabled={disabled}
                    className={cn(btnBase, btnDanger)}
                  >
                    {itemBusy && acting?.kind === 'delete' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    )}
                    {itemBusy && acting?.kind === 'delete' ? '删除中…' : '删除'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
