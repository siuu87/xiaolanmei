import { useState } from 'react';
import { Check, Eye, EyeOff, Undo2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { deleteMemory } from '@/lib/api/memories';

export type MemoryReceiptScope = 'main' | 'ticket' | 'ticket-card' | 'open' | 'theater';

export interface MemoryReceiptProps {
  ids: string[];
  items?: { id?: string; content: string }[];
  scope?: MemoryReceiptScope;
  onForgot?: () => void;
  className?: string;
}

/**
 * 「已记住 N 条」回执（M7）。
 * - 查看：有 items 就展开列出 content；没有 items 只提示去记忆中心看，不额外请求。
 * - 忘掉：对 ids 逐个 deleteMemory（软删，allSettled），成功后变成「已忘掉」并隐藏按钮。
 * - 纯本地状态：不轮询、不持久化；忘掉后刷新页面即恢复为未忘（服务端软删后列表自然不再返回）。
 */
export function MemoryReceipt({ ids, items, scope = 'main', onForgot, className }: MemoryReceiptProps) {
  const [open, setOpen] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [forgotten, setForgotten] = useState(false);
  const [err, setErr] = useState('');

  const count = ids.length;
  const list = items ?? [];

  const forge = async () => {
    if (forgetting || forgotten || count === 0) return;
    setForgetting(true);
    setErr('');
    try {
      const results = await Promise.allSettled(ids.map((id) => deleteMemory(id)));
      const ok = results.some((r) => r.status === 'fulfilled');
      if (!ok) {
        setErr('没忘掉，稍后再试');
        return;
      }
      setForgotten(true);
      setOpen(false);
      onForgot?.();
    } catch {
      setErr('没忘掉，稍后再试');
    } finally {
      setForgetting(false);
    }
  };

  return (
    <div
      data-testid="memory-receipt"
      data-scope={scope}
      data-forgotten={forgotten ? '1' : undefined}
      className={cn(
        'inline-flex max-w-full flex-col gap-1 rounded-lg border border-primary/20 bg-primary/5 px-2.5 py-1.5 text-xs text-foreground/85',
        forgotten && 'border-border bg-muted/40 text-muted-foreground',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {forgotten ? (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Undo2 className="h-3 w-3" /> 已忘掉
          </span>
        ) : (
          <>
            <span className="inline-flex items-center gap-1">
              <Check className="h-3 w-3 text-primary" /> 已记住 {count} 条
            </span>
            <button
              type="button"
              data-testid="memory-receipt-view"
              onClick={() => setOpen((v) => !v)}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-primary transition hover:bg-primary/10"
            >
              {open ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              {open ? '收起' : '查看'}
            </button>
            <button
              type="button"
              data-testid="memory-receipt-forget"
              onClick={() => void forge()}
              disabled={forgetting}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
            >
              {forgetting ? '忘掉中…' : '忘掉'}
            </button>
          </>
        )}
      </div>

      {open && !forgotten && (
        <div className="space-y-1 rounded-md border border-border/60 bg-background/60 px-2 py-1.5">
          {list.length > 0 ? (
            <ul className="space-y-1">
              {list.map((it, i) => (
                <li
                  key={it.id ?? i}
                  data-testid={`memory-receipt-item-${it.id ?? i}`}
                  className="break-words text-[11px] leading-5 text-foreground/85"
                >
                  {it.content}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] leading-5 text-muted-foreground">
              已写入记忆，可在 工作台 → 记忆中心 查看
            </p>
          )}
        </div>
      )}

      {err && <span className="text-[11px] text-destructive">{err}</span>}
    </div>
  );
}
