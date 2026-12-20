/**
 * M10（E7 并行工作线程 / E10 深度研究）：工作线程面板的 BottomSheet 外壳。
 *
 * 2026-12-20 第三轮：线程入口并入工作台后，线程的取数、表单、列表与详情逻辑统一抽到
 * `features/workbench/ThreadsContent.tsx`，由工作台「线程」分区（`ThreadsPanel`，`/workbench?tab=threads`）直接内嵌；
 * 本文件只保留原来的底部抽屉外壳（标题/徽标/关闭/Esc/遮罩），供仍以弹层方式打开线程面板的调用方使用。
 * ChatPage 已改为跳转 `/workbench?tab=threads`，不再渲染本组件；导出 `ThreadsSheet` 与 props 保持兼容（不要删）。
 *
 * testid：threads-sheet-layer / threads-overlay / threads-sheet / threads-close；内容区 testid 见 ThreadsContent。
 */
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import type { WorkThreadDTO } from '@/lib/api/work';
import { ThreadsContent } from '@/features/workbench/ThreadsContent';

export interface ThreadsSheetProps {
  threads: WorkThreadDTO[];
  /** 当前会话 id：创建线程时带入，便于线程完成后在会话里回看 */
  conversationId?: string | null;
  onClose: () => void;
  /** 重新拉取 `getWorkThreads()`（调用方提供） */
  onRefresh: () => Promise<unknown> | void;
}

export function ThreadsSheet({ threads, conversationId, onClose, onRefresh }: ThreadsSheetProps) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const anyBusy = busy !== null;

  const close = useCallback(() => {
    if (anyBusy) return;
    onClose();
  }, [anyBusy, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || anyBusy) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [anyBusy, onClose]);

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

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-3 pt-3">
          <ThreadsContent
            threads={threads}
            conversationId={conversationId}
            onRefresh={onRefresh}
            onBusyChange={(b) => setBusy(b ? 'sheet' : null)}
            onOpenArtifacts={() => {
              navigate('/workbench?tab=tasks');
              onClose();
            }}
            onOpenArtifact={(id) => {
              navigate(`/workbench?tab=artifacts&artifact=${encodeURIComponent(id)}`);
              onClose();
            }}
          />
        </div>
        <div className="h-[env(safe-area-inset-bottom)] shrink-0" />
      </div>
    </div>,
    document.body,
  );
}
