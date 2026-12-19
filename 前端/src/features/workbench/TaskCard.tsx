/**
 * M6 任务卡：ChatPage 消息区顶部（当前会话最新任务）与 Workbench「任务与产出」共用。
 *
 * testid 约定（契约第四节）：
 * - ChatPage（默认无前缀）：`task-card` / `task-title` / `task-pause` / `task-resume` /
 *   `task-cancel` / `task-retry` / `task-step-<n>` / `task-artifact-<id>`；
 * - Workbench（`testIdPrefix="wb-"`）：`wb-task-<id>` / `wb-task-pause` … / `wb-task-step-<n>`。
 *
 * 操作走 PATCH / retry，返回的 TaskDTO 立即回传给父组件更新本地列表；失败交给 onError（toast）。
 *
 * M10（E7/E10）：类型徽标 `task-type`、来源 `task-sources` / `task-source-<n>`、
 * 改计划 `task-replan` / `task-replan-editor` / `task-replan-input` / `task-replan-save` /
 * `task-replan-cancel` / `task-replan-error`；后台任务（thread/research）隐藏暂停/继续。
 */
import { useEffect, useState } from 'react';
import { Check, FileText, Link2, ListChecks, ListTree, Pause, Play, RotateCcw, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  artifactKindLabel,
  patchWorkTask,
  replanWorkTask,
  retryWorkTask,
  type ArtifactMeta,
  type WorkStepStatus,
  type WorkTaskDTO,
  type WorkTaskStatus,
  type WorkTaskType,
} from '@/lib/api/work';

const STATUS_LABEL: Record<WorkTaskStatus, string> = {
  running: '进行中',
  paused: '已暂停',
  done: '已完成',
  cancelled: '已取消',
  failed: '失败',
};

const STATUS_BADGE: Record<WorkTaskStatus, string> = {
  running: 'border-amber-500/35 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  paused: 'border-sky-500/35 bg-sky-500/15 text-sky-700 dark:text-sky-300',
  done: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  cancelled: 'border-border bg-muted text-muted-foreground',
  failed: 'border-rose-500/35 bg-rose-500/15 text-rose-600 dark:text-rose-300',
};

const TYPE_LABEL: Record<Exclude<WorkTaskType, 'task'>, string> = {
  thread: '工作线程',
  research: '深度研究',
};

const TYPE_BADGE = 'border-primary/35 bg-primary/10 text-primary dark:border-primary/40 dark:bg-primary/15';

function StepMark({ status }: { status: WorkStepStatus }) {
  // 语义字形（✓/●/○/✕）以 sr-only 文本保留，方便读屏与文本断言；视觉仍用图标/圆点
  const mark =
    status === 'done' ? '✓' : status === 'failed' ? '✕' : status === 'running' ? '●' : status === 'skipped' ? '–' : '○';
  return (
    <span className="mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden>
      {status === 'done' && <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" strokeWidth={2.6} />}
      {status === 'failed' && <X className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" strokeWidth={2.6} />}
      {status === 'running' && <span className="h-2 w-2 animate-pulse rounded-full bg-amber-500" />}
      {status === 'skipped' && <span className="h-[2px] w-2 rounded bg-current opacity-40" />}
      {(status === 'pending' || !status) && (
        <span className="h-2 w-2 rounded-full border border-current opacity-45" />
      )}
      <span className="sr-only">{mark}</span>
    </span>
  );
}

export interface TaskCardProps {
  task: WorkTaskDTO;
  /** chat = 聊天气泡风格；workbench = 纸面卡片风格 */
  mode?: 'chat' | 'workbench';
  /** 非空时：卡片 testid 为 `<prefix>task-<id>`，按钮/步骤为 `<prefix>task-*`（workbench 传 `wb-`） */
  testIdPrefix?: string;
  /** 挂在任务下的产出物 chips（ChatPage 传；点击打开 Artifact 侧栏） */
  artifacts?: ArtifactMeta[];
  onUpdated?: (task: WorkTaskDTO) => void;
  onError?: (message: string) => void;
  onArtifactOpen?: (artifactId: string) => void;
}

export function TaskCard({
  task,
  mode = 'chat',
  testIdPrefix = '',
  artifacts,
  onUpdated,
  onError,
  onArtifactOpen,
}: TaskCardProps) {
  const [acting, setActing] = useState<'pause' | 'resume' | 'cancel' | 'retry' | null>(null);
  const [replanOpen, setReplanOpen] = useState(false);
  const [replanText, setReplanText] = useState('');
  const [replanErr, setReplanErr] = useState<string | null>(null);
  const [replanSaving, setReplanSaving] = useState(false);
  const isChat = mode === 'chat';
  const prefix = testIdPrefix;
  const cardTestId = prefix ? `${prefix}task-${task.id}` : 'task-card';
  const taskType: WorkTaskType = task.taskType ?? 'task';
  const isBackground = taskType !== 'task';
  const typeLabel = taskType === 'task' ? null : TYPE_LABEL[taskType];
  const sources = Array.isArray(task.sources) ? task.sources : [];

  const act = async (kind: 'pause' | 'resume' | 'cancel' | 'retry') => {
    if (acting) return;
    setActing(kind);
    try {
      const next =
        kind === 'retry'
          ? await retryWorkTask(task.id)
          : await patchWorkTask(task.id, {
              status: kind === 'pause' ? 'paused' : kind === 'resume' ? 'running' : 'cancelled',
            });
      onUpdated?.(next ?? { ...task, status: kind === 'pause' ? 'paused' : kind === 'resume' ? 'running' : 'cancelled' });
    } catch (e) {
      onError?.((e as Error).message || '操作失败，请重试');
    } finally {
      setActing(null);
    }
  };

  const chip = isChat
    ? 'border-chat-line bg-chat-pill/95 text-chat-pill-fg shadow-md backdrop-blur-md'
    : 'paper-card text-foreground';
  const muted = isChat ? 'text-chat-meta' : 'text-muted-foreground';
  const accent = isChat ? 'text-chat-accent' : 'text-primary';
  const iconBox = isChat ? 'bg-chat-line/70 text-chat-accent' : 'bg-primary/10 text-primary';
  const divider = isChat ? 'border-chat-line/70' : 'border-border/60';
  const primaryBtn = isChat
    ? 'border-chat-accent/40 bg-chat-accent/15 text-chat-accent hover:bg-chat-accent/25'
    : 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15';
  const dangerBtn = 'border-rose-500/30 bg-rose-500/10 text-rose-600 hover:bg-rose-500/15 dark:text-rose-300';
  const btnBase =
    'inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11.5px] font-medium transition active:scale-95 disabled:opacity-50';

  const steps = task.steps ?? [];
  const showArtifacts = (artifacts?.length ?? 0) > 0;

  // 任务结束/被取消后自动收起改计划编辑器，避免残留旧输入
  useEffect(() => {
    if (replanOpen && task.status !== 'running') {
      setReplanOpen(false);
      setReplanErr(null);
    }
  }, [replanOpen, task.status]);

  const openReplan = () => {
    if (task.status !== 'running') return;
    const pendingLines = (task.steps ?? [])
      .filter((s) => s.status === 'pending')
      .map((s) => s.title.trim())
      .filter(Boolean);
    setReplanText(pendingLines.join('\n'));
    setReplanErr(null);
    setReplanOpen(true);
  };

  const closeReplan = () => {
    if (replanSaving) return;
    setReplanOpen(false);
    setReplanErr(null);
  };

  const saveReplan = async () => {
    if (replanSaving) return;
    const lines = replanText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      // 本地拦截：不允许把待执行步骤清空（与后端 400 口径一致）
      setReplanErr('至少保留一步');
      return;
    }
    setReplanSaving(true);
    setReplanErr(null);
    try {
      const next = await replanWorkTask(task.id, lines);
      onUpdated?.(next);
      setReplanOpen(false);
      setReplanErr(null);
    } catch (e) {
      setReplanErr((e as Error).message || '改计划失败，请重试');
    } finally {
      setReplanSaving(false);
    }
  };

  return (
    <div
      data-testid={cardTestId}
      data-task-id={task.id}
      data-status={task.status}
      className={cn('mb-3 rounded-2xl border p-3', chip)}
    >
      <div className="flex items-start gap-2.5">
        <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-xl', iconBox)}>
          <ListChecks className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span
              data-testid={`${prefix}task-title`}
              className={cn('break-words text-[13.5px] font-semibold leading-5', isChat ? 'text-chat-pill-fg' : 'text-foreground')}
            >
              {task.title || '未命名任务'}
            </span>
            <span
              data-testid={`${prefix}task-status`}
              data-status={task.status}
              className={cn(
                'inline-flex shrink-0 items-center rounded-full border px-2 py-[1px] text-[10.5px] font-medium leading-4',
                STATUS_BADGE[task.status] ?? STATUS_BADGE.running,
              )}
            >
              {STATUS_LABEL[task.status] ?? task.status}
            </span>
            {typeLabel && (
              <span
                data-testid={`${prefix}task-type`}
                data-task-type={taskType}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-[1px] text-[10.5px] font-medium leading-4',
                  TYPE_BADGE,
                )}
              >
                {typeLabel}
              </span>
            )}
          </div>
          {task.goal && (
            <p className={cn('mt-1 break-words text-[12px] leading-5', muted)}>{task.goal}</p>
          )}
        </div>
        {(task.status === 'running' || task.status === 'paused' || task.status === 'failed') && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            {task.status === 'running' && isBackground && !replanOpen && (
              <button
                type="button"
                data-testid={`${prefix}task-replan`}
                onClick={openReplan}
                disabled={acting !== null}
                className={cn(btnBase, primaryBtn)}
              >
                <ListTree className="h-3 w-3" aria-hidden />
                改计划
              </button>
            )}
            {task.status === 'running' && !isBackground && (
              <button
                type="button"
                data-testid={`${prefix}task-pause`}
                onClick={() => void act('pause')}
                disabled={acting !== null}
                className={cn(btnBase, primaryBtn)}
              >
                <Pause className="h-3 w-3" aria-hidden />
                {acting === 'pause' ? '暂停中…' : '暂停'}
              </button>
            )}
            {task.status === 'paused' && !isBackground && (
              <button
                type="button"
                data-testid={`${prefix}task-resume`}
                onClick={() => void act('resume')}
                disabled={acting !== null}
                className={cn(btnBase, primaryBtn)}
              >
                <Play className="h-3 w-3" aria-hidden />
                {acting === 'resume' ? '继续中…' : '继续'}
              </button>
            )}
            {task.status === 'failed' && (
              <button
                type="button"
                data-testid={`${prefix}task-retry`}
                onClick={() => void act('retry')}
                disabled={acting !== null}
                className={cn(btnBase, primaryBtn)}
              >
                <RotateCcw className="h-3 w-3" aria-hidden />
                {acting === 'retry' ? '重试中…' : '重试'}
              </button>
            )}
            <button
              type="button"
              data-testid={`${prefix}task-cancel`}
              onClick={() => void act('cancel')}
              disabled={acting !== null}
              className={cn(btnBase, dangerBtn)}
            >
              <X className="h-3 w-3" aria-hidden />
              {acting === 'cancel' ? '取消中…' : '取消'}
            </button>
          </div>
        )}
      </div>

      {replanOpen && task.status === 'running' && (
        <div
          data-testid={`${prefix}task-replan-editor`}
          className={cn(
            'mt-2.5 rounded-xl border p-2.5',
            isChat ? 'border-chat-line/70 bg-chat-line/30' : 'border-border/60 bg-surface-2/50',
          )}
        >
          <p className={cn('mb-1.5 break-words text-[11.5px] leading-[18px]', muted)}>
            改计划：每行一步，将替换尚未执行的步骤；已开始/已完成的步骤会保留。
          </p>
          <textarea
            data-testid={`${prefix}task-replan-input`}
            value={replanText}
            onChange={(e) => {
              setReplanText(e.target.value);
              if (replanErr) setReplanErr(null);
            }}
            rows={Math.min(8, Math.max(3, replanText.split(/\r?\n/).length + 1))}
            placeholder={'每行输入一步，例如：\n检索最新资料\n整理来源并撰写报告'}
            disabled={replanSaving}
            aria-label="改计划：每行一步"
            className={cn(
              'block w-full resize-y rounded-lg border px-2.5 py-2 text-[12.5px] leading-5 outline-none transition focus:ring-2 focus:ring-primary/30 disabled:opacity-60',
              isChat
                ? 'border-chat-line bg-chat-pill text-chat-pill-fg placeholder:text-chat-meta'
                : 'border-border bg-surface text-foreground placeholder:text-muted-foreground',
            )}
          />
          {replanErr && (
            <p
              data-testid={`${prefix}task-replan-error`}
              role="alert"
              className="mt-1.5 break-words rounded-lg border border-rose-500/35 bg-rose-500/10 px-2 py-1.5 text-[11.5px] leading-[18px] text-rose-600 dark:text-rose-300"
            >
              {replanErr}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              data-testid={`${prefix}task-replan-cancel`}
              onClick={closeReplan}
              disabled={replanSaving}
              className={cn(
                btnBase,
                isChat
                  ? 'border-chat-line bg-chat-line/40 text-chat-pill-fg hover:bg-chat-line'
                  : 'border-border bg-surface text-foreground hover:bg-surface-2',
              )}
            >
              取消
            </button>
            <button
              type="button"
              data-testid={`${prefix}task-replan-save`}
              onClick={() => void saveReplan()}
              disabled={replanSaving}
              className={cn(btnBase, primaryBtn)}
            >
              {replanSaving ? '保存中…' : '保存计划'}
            </button>
          </div>
        </div>
      )}

      {steps.length > 0 && (
        <ol className={cn('mt-2.5 space-y-1.5 border-t pt-2.5', divider)}>
          {steps.map((step) => (
            <li
              key={step.id}
              data-testid={`${prefix}task-step-${step.idx + 1}`}
              data-status={step.status}
              className="flex items-start gap-2"
            >
              <StepMark status={step.status} />
              <div className="min-w-0 flex-1">
                <span
                  className={cn(
                    'break-words text-[12.5px] leading-5',
                    step.status === 'skipped' ? cn(muted, 'line-through') : isChat ? 'text-chat-pill-fg' : 'text-foreground',
                  )}
                >
                  {step.title}
                </span>
                {step.detail && (
                  <p className={cn('mt-0.5 whitespace-pre-wrap break-words text-[11.5px] leading-[18px]', muted)}>
                    {step.detail}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}

      {task.summary && (
        <p
          className={cn(
            'mt-2.5 whitespace-pre-wrap break-words rounded-xl border px-2.5 py-2 text-[12px] leading-5',
            isChat ? 'border-chat-line/70 bg-chat-line/30 text-chat-pill-fg' : 'border-border/60 bg-surface-2/50 text-foreground',
          )}
        >
          {task.summary}
        </p>
      )}

      {sources.length > 0 && (
        <div
          data-testid={`${prefix}task-sources`}
          className={cn('mt-2.5 border-t pt-2.5', divider)}
        >
          <p className={cn('mb-1.5 flex items-center gap-1 text-[11px] font-medium', muted)}>
            <Link2 className={cn('h-3 w-3 shrink-0', accent)} aria-hidden />
            来源 {sources.length}
          </p>
          <ol className="space-y-1">
            {sources.map((src, i) => {
              const href = (src.url || '').trim();
              const label = (src.title || '').trim() || href || '未命名来源';
              return (
                <li key={`${href}-${i}`} className="flex min-w-0 items-start gap-1.5">
                  <span className={cn('mt-[2px] w-4 shrink-0 text-right text-[10.5px] leading-[18px]', muted)}>
                    {i + 1}.
                  </span>
                  <a
                    data-testid={`${prefix}task-source-${i + 1}`}
                    href={href || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={label}
                    className={cn(
                      'min-w-0 flex-1 break-all text-[12px] leading-[18px] underline decoration-1 underline-offset-2 transition hover:opacity-80',
                      accent,
                    )}
                  >
                    {label}
                  </a>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {showArtifacts && (
        <div className={cn('mt-2.5 flex flex-wrap gap-1.5 border-t pt-2.5', divider)}>
          {artifacts!.map((a) => (
            <button
              key={a.id}
              type="button"
              data-testid={`${prefix}task-artifact-${a.id}`}
              onClick={() => onArtifactOpen?.(a.id)}
              className={cn(
                'inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition active:scale-95',
                isChat
                  ? 'border-chat-line bg-chat-line/40 text-chat-pill-fg hover:bg-chat-line'
                  : 'border-border bg-surface-2/70 text-foreground hover:bg-surface-2',
              )}
            >
              <FileText className={cn('h-3 w-3 shrink-0', accent)} aria-hidden />
              <span className="max-w-[150px] truncate">{a.title || '未命名产出物'}</span>
              <span className={cn('shrink-0 text-[10.5px]', muted)}>
                {artifactKindLabel(a.kind)} · v{a.version}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
