/**
 * 工作台「线程」分区（`/workbench?tab=threads`）。
 *
 * 2026-12-20 第三轮：侧栏「线程」入口并入工作台后，线程面板不再只是聊天页里的 BottomSheet，
 * 这里直接作为工作台一个 tab 的正文渲染，并自取数（GET /api/work/threads?limit=50）：
 * - 面板头：标题「线程」+ 运行中 / 待查看徽标 + 右侧刷新按钮（`wb-threads-refresh`）；说明文案沿用原面板；
 * - 面板级错误 `wb-threads-error`（带重试）；首次加载 `wb-threads-loading`；
 * - 正文复用 `ThreadsContent`：新建表单（模式互斥 / 标题 / 任务描述 / 创建）、线程列表（状态 / 未读 / 来源数 /
 *   摘要 / 错误）、行内操作（停止 / 重试 / 删除 / 查看产出）与展开详情（任务描述、执行步骤、来源、产出物）；
 * - 有 running 线程时每 4s 静默轮询（不闪加载态、不清错误横幅之外的交互）；切走 tab 自动停；
 * - 面板与内容区沿用工作台 `paper-card` / `display` / `text-chat-*` 风格，不做 BottomSheet 弹层。
 *
 * testid：wb-threads-panel / wb-threads-refresh / wb-threads-error / wb-threads-loading；
 * 内容区沿用旧 `thread-*`（thread-form / thread-mode-* / thread-title / thread-prompt / thread-create /
 * thread-list / thread-empty（内嵌 wb-threads-empty）/ thread-item-<id> / thread-item-status-<id> /
 * thread-stop-<id> / thread-retry-<id> / thread-delete-<id> / thread-open-artifact-<id> / thread-toggle-<id> /
 * thread-detail-<id> / thread-detail-step-<n> / thread-detail-artifact-<id> / threads-refresh / threads-error）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getWorkThreads, type WorkThreadDTO } from '@/lib/api/work';
import { ThreadsContent } from './ThreadsContent';

/** 有线程在跑时的静默轮询间隔（与 ChatPage 原来的 4s 保持一致） */
const POLL_MS = 4000;
const INITIAL_LIMIT = 50;

export function ThreadsPanel() {
  const [threads, setThreads] = useState<WorkThreadDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState('');
  const loadedRef = useRef(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) {
      if (loadedRef.current) setRefreshing(true);
      else setLoading(true);
      setErr('');
    }
    try {
      const res = await getWorkThreads(INITIAL_LIMIT);
      setThreads(res.threads ?? []);
      loadedRef.current = true;
      if (silent) setErr('');
    } catch (e) {
      if (!silent) setErr((e as Error).message || '线程列表加载失败，请重试');
    } finally {
      if (!silent) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 有线程在跑才轮询；静默刷新失败不打断界面（下一轮会补上）
  const hasRunning = threads.some((t) => t.status === 'running');
  useEffect(() => {
    if (!hasRunning) return;
    const timer = window.setInterval(() => {
      void load(true);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [hasRunning, load]);

  const runningCount = threads.filter((t) => t.status === 'running').length;
  const unreadCount = threads.filter((t) => t.unread).length;

  return (
    <div data-testid="wb-threads-panel" className="space-y-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="display flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[17px] font-semibold leading-tight text-foreground">
            <span>线程</span>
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
          <p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">
            让小蓝莓在后台替你干活：深度研究、多步任务、整理来源报告；结果会留在这里，不耽误聊天。
          </p>
        </div>
        <button
          type="button"
          data-testid="wb-threads-refresh"
          onClick={() => void load()}
          aria-label="刷新线程列表"
          title="刷新"
          className="icon-btn h-8 w-8 shrink-0"
        >
          <RefreshCw className={cn('h-4 w-4', (loading || refreshing) && 'animate-spin')} />
        </button>
      </div>

      {err && (
        <div
          data-testid="wb-threads-error"
          role="alert"
          className="paper-card flex items-center gap-2 px-4 py-3 text-[12.5px] text-destructive"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{err}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="shrink-0 text-[11.5px] font-medium underline underline-offset-2"
          >
            重试
          </button>
        </div>
      )}

      {loading && threads.length === 0 ? (
        <div
          data-testid="wb-threads-loading"
          className="paper-card flex items-center justify-center gap-2 px-4 py-8 text-[12.5px] text-muted-foreground"
        >
          <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
        </div>
      ) : (
        <ThreadsContent threads={threads} onRefresh={() => load()} />
      )}
    </div>
  );
}
