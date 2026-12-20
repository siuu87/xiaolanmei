import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * 思考链内联块（2026-12-20，task-48）：直接显示在助手消息**最上面**（在「〉白起想说」与气泡之上）。
 *
 * - 默认展开：流式期间 `reasoning` 实时增长就长在这里，用户直接看得见；完成后也保留。
 * - 小号灰字 + 左上「思考」标识；短思考不出现多余按钮。
 * - 超过约 7 行 → 限高（11.5rem）内部滚动并跟随到底；同时右上给「收起/展开」，
 *   收起只露两行带渐隐，免得长思考把消息主体顶出屏幕。
 * - 旧的 `thought-entry`（〉白起想说）与 `thought-sheet` 下弹窗仍保留：点 label 可看全文；
 *   本块正文容器 `data-testid="thought-text"`（可见），弹窗内正文改用 `thought-sheet-text` 避免重名。
 *
 * 2026-12-21 稳定轮：从 `ChatPage.tsx` 原样抽出的独立文件（DOM/class/testid/文案/样式不变）。
 */
export function ThoughtInline({
  text,
  streaming,
  hasContent = false,
}: {
  text: string;
  streaming: boolean;
  /** 正文是否已经开始输出：正文都出来了但还没留下思考（非推理模型）时，不再提示「还在想」 */
  hasContent?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [overlong, setOverlong] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyText = text.trim();
  // 量一下是否「超长」：流式增长到阈值时按钮才出现，收完后保持
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const long = el.scrollHeight > 150;
    setOverlong((v) => (v === long ? v : long));
  }, [bodyText, streaming]);
  // 流式期间自动把内部滚动跟到底，最新想到的那句总在视野里
  useEffect(() => {
    if (!streaming || collapsed) return;
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [bodyText, streaming, collapsed]);
  return (
    <div
      data-testid="thought-inline"
      data-thought-streaming={streaming ? '1' : undefined}
      className="chat-thought"
    >
      <div className="chat-thought-head">
        <span>{streaming ? '思考中' : '思考'}</span>
        {streaming ? (
          <span className="ml-0.5 flex items-center gap-[3px]" aria-hidden>
            <span className="think-dot h-1 w-1 rounded-full bg-current" style={{ animationDelay: '0ms' }} />
            <span className="think-dot h-1 w-1 rounded-full bg-current" style={{ animationDelay: '150ms' }} />
            <span className="think-dot h-1 w-1 rounded-full bg-current" style={{ animationDelay: '300ms' }} />
          </span>
        ) : null}
        {overlong ? (
          <button
            type="button"
            data-testid="thought-inline-toggle"
            aria-expanded={!collapsed}
            className="chat-thought-toggle"
            onClick={() => setCollapsed((v) => !v)}
          >
            {collapsed ? '展开' : '收起'}
            <ChevronDown className={cn('h-3 w-3 transition-transform', collapsed && 'rotate-180')} />
          </button>
        ) : null}
      </div>
      {bodyText ? (
        <div
          ref={bodyRef}
          data-testid="thought-text"
          className={cn(
            'chat-thought-body',
            overlong && !collapsed && 'chat-thought-body--long',
            overlong && collapsed && 'chat-thought-body--collapsed',
          )}
        >
          {bodyText}
        </div>
      ) : streaming && !hasContent ? (
        <div className="chat-thought-body chat-thought-hint">还在想，没落笔…</div>
      ) : null}
    </div>
  );
}
