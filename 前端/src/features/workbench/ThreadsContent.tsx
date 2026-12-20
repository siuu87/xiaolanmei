/**
 * 工作台「线程」分区内容（创建表单 + 线程列表 + 可展开详情），两处共用：
 * - `features/workbench/ThreadsPanel`：`/workbench?tab=threads` 的内嵌面板（自取数、运行中轮询）；
 * - `features/chat/ThreadsSheet`：ChatPage 旧底部弹层薄壳（保留导出，历史兼容）。
 *
 * 2026-12-20 第三轮：侧栏「线程」入口并入工作台，线程的创建/查看/停止/重试/删除都在工作台完成。
 * 这里不负责列表取数（由外层传入 `threads` + `onRefresh`），也不含任何弹层 chrome（portal/遮罩/拖拽条）。
 * 详情走 `GET /api/work/threads/:id`（线程 + 关联任务步骤 + 产出物元信息），展开时按需拉取；
 * 运行中每 3s 轮询，列表 `updatedAt` 变化（如刚停止/重试）时重取。
 *
 * testid 沿用 M10 契约（§5.2/§6）：
 * threads-error / thread-form / thread-mode-thread / thread-mode-research / thread-title / thread-prompt /
 * thread-create / threads-refresh / thread-list / thread-empty / thread-item-<id> / thread-item-title-<id> /
 * thread-item-status-<id> / thread-item-mode-<id> / thread-item-summary-<id> / thread-item-error-<id> /
 * thread-stop-<id> / thread-open-artifact-<id> / thread-retry-<id> / thread-delete-<id>；
 * 新增（展开详情）：thread-toggle-<id> / thread-detail-<id> / thread-detail-loading-<id> /
 * thread-detail-error-<id> / thread-detail-step-<n> / thread-detail-source-<n> / thread-detail-artifact-<id>。
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  ListTree,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  artifactKindLabel,
  createWorkThread,
  deleteWorkThread,
  formatWorkTime,
  getWorkThreadDetail,
  readWorkThread,
  retryWorkTask,
  stopWorkThread,
  type WorkStepStatus,
  type WorkThreadDetail,
  type WorkThreadDTO,
  type WorkThreadMode,
  type WorkThreadStatus,
} from '@/lib/api/work';

const MODE_LABEL: Record<WorkThreadMode, string> = {
  thread: '工作线程',
  research: '深度研究',
};

const MODE_DESC: Record<WorkThreadMode, string> = {
  thread: '后台执行，不耽误聊天',
  research: '先拆计划，联网检索并整理来源报告',
};

const STATUS_LABEL: Record<WorkThreadStatus, string> = {
  running: '运行中',
  done: '已完成',
  error: '失败',
  stopped: '已停止',
};

const STATUS_BADGE: Record<WorkThreadStatus, string> = {
  running: 'border-amber-500/35 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  done: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  error: 'border-rose-500/35 bg-rose-500/15 text-rose-600 dark:text-rose-300',
  stopped: 'border-border bg-muted text-muted-foreground',
};

const STEP_BADGE: Record<WorkStepStatus, string> = {
  running: 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  done: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  failed: 'border-rose-500/40 bg-rose-500/15 text-rose-600 dark:text-rose-300',
  skipped: 'border-border bg-muted text-muted-foreground',
  pending: 'border-border bg-card text-muted-foreground',
};

const BTN_BASE =
  'inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11.5px] font-medium transition active:scale-95 disabled:opacity-50';
const BTN_PRIMARY =
  'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 disabled:opacity-50';
const BTN_GHOST = 'border-border bg-card text-foreground hover:bg-surface-2 disabled:opacity-50';
const BTN_DANGER =
  'border-rose-500/30 bg-rose-500/10 text-rose-600 hover:bg-rose-500/15 dark:text-rose-300 disabled:opacity-50';

export interface ThreadsContentProps {
  threads: WorkThreadDTO[];
  /** 当前会话 id：创建线程时带入，便于线程完成后在会话里回看 */
  conversationId?: string | null;
  /** 重新拉取 `getWorkThreads()`（面板 / ChatPage 提供） */
  onRefresh: () => Promise<unknown> | void;
  /** 行内「查看产出」：缺省跳 `/workbench?tab=tasks`（契约 F.7）；弹层传入以先关闭自身 */
  onOpenArtifacts?: () => void;
  /** 详情里的产出物：缺省跳 `/workbench?tab=artifacts&artifact=<id>` 直接打开产出物抽屉；弹层传入以先关闭自身 */
  onOpenArtifact?: (artifactId: string) => void;
  /** 提交/操作进行中通知外层（ThreadsSheet 用于禁用关闭按钮与 Esc） */
  onBusyChange?: (busy: boolean) => void;
  /** 列表上方「全部线程 + 刷新」标题行；默认 true（工作台面板也保留，契约 `threads-refresh` 靠它） */
  showListHeader?: boolean;
}

export function ThreadsContent({
  threads,
  conversationId,
  onRefresh,
  onOpenArtifacts,
  onOpenArtifact,
  onBusyChange,
  showListHeader = true,
}: ThreadsContentProps) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<WorkThreadMode>('thread');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 展开详情的线程（手风琴：同一时刻只展开一个）
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkThreadDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailErr, setDetailErr] = useState('');
  const [detailTick, setDetailTick] = useState(0);

  // 已尝试标已读的线程 id：轮询刷新不会重复 POST /read；失败也忽略（不弹错）
  const attemptedReadRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const unreadIds = threads
      .filter((t) => t.unread && !attemptedReadRef.current.has(t.id))
      .map((t) => t.id);
    if (unreadIds.length === 0) return;
    unreadIds.forEach((id) => attemptedReadRef.current.add(id));
    let cancelled = false;
    void (async () => {
      // 并发标记已读；失败忽略
      const results = await Promise.allSettled(unreadIds.map((id) => readWorkThread(id)));
      if (cancelled) return;
      if (results.some((r) => r.status === 'fulfilled')) {
        try {
          await onRefresh();
        } catch {
          /* 刷新失败忽略，下一次轮询会补上 */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [threads, onRefresh]);

  // 线程被删除/刷新掉了 → 收起详情
  useEffect(() => {
    setOpenId((prev) => (prev && threads.some((t) => t.id === prev) ? prev : null));
  }, [threads]);

  useEffect(() => {
    onBusyChange?.(busy !== null);
  }, [busy, onBusyChange]);

  const openThread = openId ? threads.find((t) => t.id === openId) ?? null : null;
  const openRunning = openThread?.status === 'running';
  const openUpdatedAt = openThread?.updatedAt ?? 0;

  // 运行中：每 3s 触发一次详情重取（步骤进度会变）
  useEffect(() => {
    if (!openId || !openRunning) return;
    const timer = window.setInterval(() => setDetailTick((n) => n + 1), 3000);
    return () => window.clearInterval(timer);
  }, [openId, openRunning]);

  // 展开时拉详情；切换线程 / 列表 updatedAt 变化（停止、重试等）时重取
  useEffect(() => {
    if (!openId) return;
    let alive = true;
    // 切到别的线程先清空旧详情，避免短暂串台；同一线程轮询刷新则保留旧内容
    setDetail((prev) => (prev && prev.thread.id === openId ? prev : null));
    setDetailLoading(true);
    setDetailErr('');
    getWorkThreadDetail(openId)
      .then((d) => {
        if (alive) setDetail(d);
      })
      .catch((e) => {
        if (alive) setDetailErr((e as Error).message || '详情加载失败');
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [openId, openUpdatedAt, detailTick]);

  const runAction = async (key: string, fn: () => Promise<unknown>, fallback: string) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      await fn();
      await onRefresh();
    } catch (e) {
      setError((e as Error).message || fallback);
    } finally {
      setBusy(null);
    }
  };

  const onCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy('create');
    setError(null);
    try {
      // prompt 为空时交给后端校验，把后端的「prompt 必填」等错误原样展示到 threads-error
      await createWorkThread({
        prompt: prompt.trim(),
        title: title.trim() || undefined,
        mode,
        conversationId: conversationId || undefined,
      });
      setPrompt('');
      setTitle('');
      await onRefresh();
    } catch (err) {
      setError((err as Error).message || '创建失败，请重试');
    } finally {
      setBusy(null);
    }
  };

  const openArtifacts = () => {
    if (busy) return;
    if (onOpenArtifacts) {
      onOpenArtifacts();
      return;
    }
    navigate('/workbench?tab=tasks');
  };

  const openArtifact = (artifactId: string) => {
    if (busy) return;
    if (onOpenArtifact) {
      onOpenArtifact(artifactId);
      return;
    }
    navigate(`/workbench?tab=artifacts&artifact=${encodeURIComponent(artifactId)}`);
  };

  const toggleDetail = (id: string) => {
    setOpenId((prev) => (prev === id ? null : id));
  };

  const anyBusy = busy !== null;
  const openDetail = detail && detail.thread.id === openId ? detail : null;
  const steps = openDetail?.task?.steps ?? [];
  const stepsDone = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const sources = openDetail
    ? openDetail.thread.sources ?? []
    : openThread?.sources ?? [];

  return (
    <div>
      {error && (
        <p
          role="alert"
          data-testid="threads-error"
          className="mb-2.5 break-words rounded-[12px] bg-[hsl(var(--destructive)/0.1)] px-3 py-2 text-[11.5px] leading-relaxed text-destructive"
        >
          {error}
        </p>
      )}

      <form data-testid="thread-form" onSubmit={(e) => void onCreate(e)} className="space-y-2.5">
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="线程模式">
          <button
            type="button"
            data-testid="thread-mode-thread"
            aria-pressed={mode === 'thread'}
            data-active={mode === 'thread' ? 'true' : 'false'}
            onClick={() => setMode('thread')}
            className={cn(
              'min-w-0 rounded-[14px] border px-3 py-2 text-left transition active:scale-[0.99]',
              mode === 'thread'
                ? 'border-primary/50 bg-primary/10 ring-1 ring-primary/30'
                : 'border-border bg-card hover:bg-surface-2',
            )}
          >
            <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-foreground">
              <ListTree className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              {MODE_LABEL.thread}
            </span>
            <span className="mt-0.5 block break-words text-[10.5px] leading-[15px] text-muted-foreground">
              {MODE_DESC.thread}
            </span>
          </button>
          <button
            type="button"
            data-testid="thread-mode-research"
            aria-pressed={mode === 'research'}
            data-active={mode === 'research' ? 'true' : 'false'}
            onClick={() => setMode('research')}
            className={cn(
              'min-w-0 rounded-[14px] border px-3 py-2 text-left transition active:scale-[0.99]',
              mode === 'research'
                ? 'border-primary/50 bg-primary/10 ring-1 ring-primary/30'
                : 'border-border bg-card hover:bg-surface-2',
            )}
          >
            <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-foreground">
              <ListTree className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              {MODE_LABEL.research}
            </span>
            <span className="mt-0.5 block break-words text-[10.5px] leading-[15px] text-muted-foreground">
              {MODE_DESC.research}
            </span>
          </button>
        </div>

        <input
          data-testid="thread-title"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={60}
          placeholder="标题（可选，留空自动生成）"
          aria-label="线程标题"
          disabled={anyBusy}
          className="block h-10 w-full rounded-[12px] border border-border bg-card px-3 text-[13px] text-foreground outline-none transition placeholder:text-muted-foreground focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
        />

        <textarea
          data-testid="thread-prompt"
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value);
            if (error) setError(null);
          }}
          rows={3}
          maxLength={2000}
          placeholder={
            mode === 'research' ? '要研究什么？例如：调研 2026 年国内咖啡市场的主要玩家与差异化' : '要小蓝莓在后台做什么？例如：整理我最近三篇笔记的共同主题'
          }
          aria-label="任务描述"
          disabled={anyBusy}
          className="block w-full resize-y rounded-[12px] border border-border bg-card px-3 py-2 text-[13px] leading-5 text-foreground outline-none transition placeholder:text-muted-foreground focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
        />

        <button
          type="submit"
          data-testid="thread-create"
          disabled={anyBusy}
          className="flex h-10 w-full items-center justify-center gap-1.5 rounded-full border border-primary/40 bg-primary/15 text-[13px] font-medium text-primary transition hover:bg-primary/20 active:scale-[0.99] disabled:opacity-55"
        >
          {busy === 'create' ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              创建中…
            </>
          ) : mode === 'research' ? (
            '开始研究'
          ) : (
            '创建线程'
          )}
        </button>
        <p className="text-[10.5px] leading-[16px] text-muted-foreground">
          {mode === 'research'
            ? '深度研究会先拆解计划，再逐步检索并整理出带来源的报告；完成后在「任务与产出」查看产出。'
            : '工作线程在后台执行，不耽误聊天；完成后在「任务与产出」查看产出。'}
        </p>
      </form>

      {showListHeader && (
        <div className="mt-3.5 flex items-center justify-between gap-2">
          <h3 className="text-[12px] font-medium text-muted-foreground">全部线程</h3>
          <button
            type="button"
            data-testid="threads-refresh"
            aria-label="刷新线程列表"
            onClick={() => void runAction('refresh', async () => {}, '')}
            disabled={anyBusy}
            className="inline-flex h-10 shrink-0 items-center gap-1 rounded-full px-3 text-[12px] text-muted-foreground transition hover:bg-surface-2 hover:text-foreground active:scale-95 disabled:opacity-50"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', busy === 'refresh' && 'animate-spin')} aria-hidden />
            刷新
          </button>
        </div>
      )}

      <ul data-testid="thread-list" className={cn('space-y-2', showListHeader ? 'mt-2' : 'mt-3.5')}>
        {threads.length === 0 && (
          <li
            data-testid="thread-empty"
            className="rounded-[16px] border border-dashed border-border bg-card/60 px-4 py-6 text-center"
          >
            <span data-testid="wb-threads-empty" className="block">
              <ListTree className="mx-auto mb-2 h-5 w-5 text-muted-foreground/60" aria-hidden />
              <span className="block text-[12.5px] font-medium text-foreground">还没有线程</span>
              <span className="mt-0.5 block text-[11.5px] leading-relaxed text-muted-foreground">
                开一个后台线程，让小蓝莓替你干活；完成后在这里看进度和产出。
              </span>
            </span>
          </li>
        )}
        {threads.map((t) => {
          const isRunning = t.status === 'running';
          const isDone = t.status === 'done';
          const isError = t.status === 'error';
          const canRetry = isError || t.status === 'stopped';
          const sourceCount = Array.isArray(t.sources) ? t.sources.length : 0;
          const isOpen = openId === t.id;
          return (
            <li
              key={t.id}
              data-testid={`thread-item-${t.id}`}
              data-status={t.status}
              data-mode={t.mode}
              data-unread={t.unread ? 'true' : 'false'}
              className={cn(
                'rounded-[16px] border bg-card p-3 transition',
                isOpen
                  ? 'border-primary/35'
                  : t.unread
                    ? 'border-primary/40'
                    : 'border-border',
              )}
            >
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span
                      data-testid={`thread-item-title-${t.id}`}
                      className="min-w-0 break-words text-[13.5px] font-semibold leading-5 text-foreground"
                    >
                      {t.title || '未命名线程'}
                    </span>
                    <span
                      data-testid={`thread-item-status-${t.id}`}
                      data-status={t.status}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-[1px] text-[10.5px] font-medium leading-4',
                        STATUS_BADGE[t.status] ?? STATUS_BADGE.running,
                      )}
                    >
                      {isRunning && <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden />}
                      {STATUS_LABEL[t.status] ?? t.status}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] leading-4 text-muted-foreground">
                    <span
                      data-testid={`thread-item-mode-${t.id}`}
                      data-mode={t.mode}
                      className="inline-flex shrink-0 items-center rounded-full border border-border bg-surface-2/60 px-1.5 py-[1px] font-medium text-foreground"
                    >
                      {MODE_LABEL[t.mode] ?? t.mode}
                    </span>
                    {isDone && sourceCount > 0 && (
                      <span className="shrink-0">{sourceCount} 个来源</span>
                    )}
                    {t.unread && (
                      <span className="inline-flex shrink-0 items-center rounded-full bg-primary/15 px-1.5 py-[1px] font-medium text-primary">
                        待查看
                      </span>
                    )}
                  </div>
                  {t.prompt && (
                    <p className="mt-1.5 line-clamp-2 break-words text-[11.5px] leading-[17px] text-muted-foreground">
                      {t.prompt}
                    </p>
                  )}
                </div>
              </div>

              {isDone && t.summary && (
                <p
                  data-testid={`thread-item-summary-${t.id}`}
                  className="mt-2 whitespace-pre-wrap break-words rounded-[10px] border border-primary/20 bg-primary/5 px-2.5 py-1.5 text-[12px] leading-5 text-foreground"
                >
                  {t.summary}
                </p>
              )}

              {isError && (
                <p
                  data-testid={`thread-item-error-${t.id}`}
                  role="alert"
                  className="mt-2 break-words rounded-[10px] border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11.5px] leading-[18px] text-rose-600 dark:text-rose-300"
                >
                  {t.error || '线程执行失败，请重试'}
                </p>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid={`thread-toggle-${t.id}`}
                  aria-expanded={isOpen}
                  aria-controls={`thread-detail-${t.id}`}
                  onClick={() => toggleDetail(t.id)}
                  className={cn(BTN_BASE, BTN_GHOST)}
                >
                  {isOpen ? (
                    <ChevronUp className="h-3 w-3" aria-hidden />
                  ) : (
                    <ChevronDown className="h-3 w-3" aria-hidden />
                  )}
                  {isOpen ? '收起' : '详情'}
                </button>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
                  {isRunning && (
                    <button
                      type="button"
                      data-testid={`thread-stop-${t.id}`}
                      disabled={anyBusy}
                      onClick={() => void runAction(`stop:${t.id}`, () => stopWorkThread(t.id), '停止失败，请重试')}
                      className={cn(BTN_BASE, BTN_DANGER)}
                    >
                      {busy === `stop:${t.id}` ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                      ) : (
                        <Square className="h-3 w-3" aria-hidden />
                      )}
                      {busy === `stop:${t.id}` ? '停止中…' : '停止'}
                    </button>
                  )}
                  {isDone && (
                    <button
                      type="button"
                      data-testid={`thread-open-artifact-${t.id}`}
                      disabled={anyBusy}
                      onClick={openArtifacts}
                      className={cn(BTN_BASE, BTN_PRIMARY)}
                    >
                      <ListTree className="h-3 w-3" aria-hidden />
                      查看产出
                    </button>
                  )}
                  {canRetry && (
                    <button
                      type="button"
                      data-testid={`thread-retry-${t.id}`}
                      disabled={anyBusy || !t.taskId}
                      onClick={() => void runAction(`retry:${t.id}`, () => retryWorkTask(t.taskId), '重试失败，请重试')}
                      className={cn(BTN_BASE, BTN_PRIMARY)}
                    >
                      {busy === `retry:${t.id}` ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                      ) : (
                        <Play className="h-3 w-3" aria-hidden />
                      )}
                      {busy === `retry:${t.id}` ? '重试中…' : '重试'}
                    </button>
                  )}
                  {!isRunning && (
                    <button
                      type="button"
                      data-testid={`thread-delete-${t.id}`}
                      disabled={anyBusy}
                      onClick={() => void runAction(`delete:${t.id}`, () => deleteWorkThread(t.id), '删除失败，请重试')}
                      className={cn(BTN_BASE, BTN_GHOST)}
                    >
                      {busy === `delete:${t.id}` ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                      ) : (
                        <Trash2 className="h-3 w-3" aria-hidden />
                      )}
                      {busy === `delete:${t.id}` ? '删除中…' : '删除'}
                    </button>
                  )}
                </div>
              </div>

              {isOpen && (
                <div
                  id={`thread-detail-${t.id}`}
                  data-testid={`thread-detail-${t.id}`}
                  className="mt-2.5 space-y-2 rounded-[12px] border border-border bg-surface-2/40 p-2.5"
                >
                  {detailLoading && !openDetail && (
                    <p
                      data-testid={`thread-detail-loading-${t.id}`}
                      className="flex items-center gap-1.5 text-[11.5px] leading-[17px] text-muted-foreground"
                    >
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                      正在加载详情…
                    </p>
                  )}
                  {detailErr && (
                    <p
                      data-testid={`thread-detail-error-${t.id}`}
                      role="alert"
                      className="flex items-start gap-1.5 text-[11.5px] leading-[17px] text-destructive"
                    >
                      <AlertCircle className="mt-[2px] h-3 w-3 shrink-0" aria-hidden />
                      <span className="min-w-0 flex-1 break-words">{detailErr}</span>
                      <button
                        type="button"
                        onClick={() => setDetailTick((n) => n + 1)}
                        className="shrink-0 underline underline-offset-2"
                      >
                        重试
                      </button>
                    </p>
                  )}
                  {openDetail && (
                    <>
                      <div>
                        <div className="text-[10.5px] font-medium text-muted-foreground">任务描述</div>
                        <p className="mt-0.5 whitespace-pre-wrap break-words text-[12px] leading-[18px] text-foreground">
                          {t.prompt || openDetail.thread.prompt || '—'}
                        </p>
                      </div>

                      {steps.length > 0 && (
                        <div>
                          <div className="text-[10.5px] font-medium text-muted-foreground">
                            执行步骤（{stepsDone}/{steps.length}）
                          </div>
                          <ol className="mt-1 space-y-1.5">
                            {steps.map((s, i) => (
                              <li
                                key={s.id || i}
                                data-testid={`thread-detail-step-${i + 1}`}
                                data-status={s.status}
                                className="flex items-start gap-1.5"
                              >
                                <span
                                  className={cn(
                                    'mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[9px] font-semibold',
                                    STEP_BADGE[s.status] ?? STEP_BADGE.pending,
                                  )}
                                  aria-hidden
                                >
                                  {s.status === 'running' ? (
                                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                  ) : s.status === 'done' ? (
                                    <Check className="h-2.5 w-2.5" />
                                  ) : s.status === 'failed' ? (
                                    '!'
                                  ) : s.status === 'skipped' ? (
                                    '–'
                                  ) : (
                                    i + 1
                                  )}
                                </span>
                                <span className="min-w-0 flex-1 text-[11.5px] leading-[17px]">
                                  <span
                                    className={cn(
                                      'break-words font-medium',
                                      s.status === 'pending' || s.status === 'skipped'
                                        ? 'text-muted-foreground'
                                        : 'text-foreground',
                                    )}
                                  >
                                    {s.title}
                                  </span>
                                  {s.detail && (
                                    <span className="mt-0.5 block whitespace-pre-wrap break-words text-[11px] leading-[16px] text-muted-foreground">
                                      {s.detail}
                                    </span>
                                  )}
                                </span>
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}

                      {sources.length > 0 && (
                        <div>
                          <div className="text-[10.5px] font-medium text-muted-foreground">
                            来源（{sources.length}）
                          </div>
                          <ul className="mt-1 space-y-1">
                            {sources.map((src, i) => (
                              <li key={`${src.url}-${i}`}>
                                <a
                                  data-testid={`thread-detail-source-${i + 1}`}
                                  href={src.url}
                                  target="_blank"
                                  rel="noreferrer noopener"
                                  className="flex items-start gap-1.5 text-[11.5px] leading-[17px] text-primary hover:underline"
                                >
                                  <ExternalLink className="mt-[2px] h-3 w-3 shrink-0" aria-hidden />
                                  <span className="min-w-0 break-words">
                                    {src.title || src.url}
                                    {src.title && (
                                      <span className="mt-0.5 block truncate text-[10.5px] text-muted-foreground">
                                        {src.url}
                                      </span>
                                    )}
                                  </span>
                                </a>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {openDetail.artifact && (
                        <div className="flex items-center gap-2 rounded-[10px] border border-primary/20 bg-primary/5 px-2.5 py-2">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                          <div className="min-w-0 flex-1">
                            <div className="break-words text-[12px] font-medium leading-[17px] text-foreground">
                              {openDetail.artifact.title || '未命名产出物'}
                            </div>
                            <div className="text-[10.5px] leading-4 text-muted-foreground">
                              {artifactKindLabel(openDetail.artifact.kind)} · v{openDetail.artifact.version} ·{' '}
                              {formatWorkTime(openDetail.artifact.updatedAt)}
                            </div>
                          </div>
                          <button
                            type="button"
                            data-testid={`thread-detail-artifact-${t.id}`}
                            disabled={anyBusy}
                            onClick={() => openArtifact(openDetail.artifact!.id)}
                            className={cn(BTN_BASE, BTN_PRIMARY)}
                          >
                            <FileText className="h-3 w-3" aria-hidden />
                            查看
                          </button>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] leading-4 text-muted-foreground">
                        <span>创建 {formatWorkTime(t.createdAt)}</span>
                        <span>更新 {formatWorkTime(t.updatedAt)}</span>
                        {t.finishedAt && <span>结束 {formatWorkTime(t.finishedAt)}</span>}
                        {openDetail.task && <span>{openDetail.task.steps?.length ?? 0} 步</span>}
                      </div>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
