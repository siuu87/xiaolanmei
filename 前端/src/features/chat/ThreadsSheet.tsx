/**
 * M10（E7 并行工作线程 / E10 深度研究）：ChatPage 顶栏「工作线程」面板。
 *
 * - createPortal 到 body；底部抽屉 + 纯色遮罩；点遮罩 / 关闭按钮 / Esc 关闭（提交中不关闭）。
 * - 表单：模式互斥（默认 thread）、可选标题、任务描述；创建成功清空输入并保持面板打开刷新列表。
 * - 列表：running / done / error / stopped 四态；打开面板时对 unread 线程并发调用 `readWorkThread`
 *   （失败忽略）并刷新；create/stop/retry/delete 后立即刷新父级数据。
 * - API 错误显示后端 message/error 到 `threads-error`。
 *
 * testid（契约 §5.2/§6）：
 * threads-sheet / threads-close / threads-error / thread-form / thread-mode-thread / thread-mode-research /
 * thread-title / thread-prompt / thread-create / thread-list / thread-empty / thread-item-<id> /
 * thread-item-title-<id> / thread-item-status-<id> / thread-item-mode-<id> / thread-item-summary-<id> /
 * thread-item-error-<id> / thread-stop-<id> / thread-open-artifact-<id> / thread-retry-<id> / thread-delete-<id>
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ListTree, Loader2, Play, RefreshCw, Square, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  createWorkThread,
  deleteWorkThread,
  readWorkThread,
  retryWorkTask,
  stopWorkThread,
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

const BTN_BASE =
  'inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11.5px] font-medium transition active:scale-95 disabled:opacity-50';
const BTN_PRIMARY =
  'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 disabled:opacity-50';
const BTN_GHOST = 'border-border bg-card text-foreground hover:bg-surface-2 disabled:opacity-50';
const BTN_DANGER =
  'border-rose-500/30 bg-rose-500/10 text-rose-600 hover:bg-rose-500/15 dark:text-rose-300 disabled:opacity-50';

export interface ThreadsSheetProps {
  threads: WorkThreadDTO[];
  /** 当前会话 id：创建线程时带入，便于线程完成后在会话里回看 */
  conversationId?: string | null;
  onClose: () => void;
  /** 重新拉取 `getWorkThreads()`（父级 ChatPage 提供） */
  onRefresh: () => Promise<unknown> | void;
}

export function ThreadsSheet({ threads, conversationId, onClose, onRefresh }: ThreadsSheetProps) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<WorkThreadMode>('thread');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const close = useCallback(() => {
    if (busy) return;
    onClose();
  }, [busy, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onClose]);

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
    navigate('/workbench?tab=tasks');
    onClose();
  };

  const anyBusy = busy !== null;
  const unreadCount = threads.filter((t) => t.unread).length;
  const runningCount = threads.filter((t) => t.status === 'running').length;

  return createPortal(
    <div className="fixed inset-0 z-[1400] flex flex-col justify-end" data-testid="threads-sheet-layer">
      {/* 遮罩：纯色不透明，点击关闭 */}
      <div
        className="animate-bb-fade-in absolute inset-0 bg-scrim"
        data-testid="threads-overlay"
        onClick={close}
        aria-hidden
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="工作线程"
        data-testid="threads-sheet"
        className="animate-bb-sheet-up relative flex max-h-[90vh] w-full flex-col overflow-hidden rounded-t-[26px] border-t border-border bg-surface shadow-[0_10px_30px_-20px_hsl(var(--shadow-color)/0.3)]"
      >
        <div className="flex justify-center pb-0.5 pt-2.5">
          <span className="h-1 w-10 rounded-full bg-border" aria-hidden />
        </div>

        <div className="flex items-start gap-2 px-5 pb-1 pt-1">
          <div className="min-w-0 flex-1">
            <h2 className="display flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[19px] font-semibold leading-tight tracking-tight text-foreground">
              <span>工作线程</span>
              {runningCount > 0 && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-[1px] text-[10.5px] font-medium leading-4 text-amber-700 dark:text-amber-300">
                  <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden />
                  {runningCount} 个在跑
                </span>
              )}
              {unreadCount > 0 && (
                <span className="inline-flex shrink-0 items-center rounded-full border border-primary/35 bg-primary/10 px-2 py-[1px] text-[10.5px] font-medium leading-4 text-primary">
                  {unreadCount} 个待查看
                </span>
              )}
            </h2>
            <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
              让小蓝莓在后台替你干活：深度研究、多步任务、整理来源报告；结果会留在这里，不耽误聊天。
            </p>
          </div>
          <button
            type="button"
            data-testid="threads-close"
            aria-label="关闭工作线程面板"
            disabled={anyBusy}
            onClick={close}
            className="icon-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground active:scale-95 disabled:opacity-50"
          >
            <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        {error && (
          <p
            role="alert"
            data-testid="threads-error"
            className="mx-5 mt-2 break-words rounded-[12px] bg-[hsl(var(--destructive)/0.1)] px-3 py-2 text-[11.5px] leading-relaxed text-destructive"
          >
            {error}
          </p>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-3 pt-3">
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
                ? '深度研究会先拆解计划，再逐步检索并整理出带来源的报告；完成后在「工作台 · 任务」查看产出。'
                : '工作线程在后台执行，不耽误聊天；完成后在「工作台 · 任务」查看产出。'}
            </p>
          </form>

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

          <ul data-testid="thread-list" className="mt-2 space-y-2">
            {threads.length === 0 && (
              <li
                data-testid="thread-empty"
                className="rounded-[16px] border border-dashed border-border bg-card/60 px-4 py-5 text-center text-[12px] leading-relaxed text-muted-foreground"
              >
                还没有线程。开一个后台线程，让小蓝莓替你干活
              </li>
            )}
            {threads.map((t) => {
              const isRunning = t.status === 'running';
              const isDone = t.status === 'done';
              const isError = t.status === 'error';
              const canRetry = isError || t.status === 'stopped';
              const sourceCount = Array.isArray(t.sources) ? t.sources.length : 0;
              return (
                <li
                  key={t.id}
                  data-testid={`thread-item-${t.id}`}
                  data-status={t.status}
                  data-mode={t.mode}
                  data-unread={t.unread ? 'true' : 'false'}
                  className={cn(
                    'rounded-[16px] border bg-card p-3 transition',
                    t.unread ? 'border-primary/40' : 'border-border',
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

                  <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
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
                </li>
              );
            })}
          </ul>
        </div>
        <div className="h-[env(safe-area-inset-bottom)] shrink-0" />
      </div>
    </div>,
    document.body,
  );
}
