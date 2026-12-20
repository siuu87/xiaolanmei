import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';

/**
 * 微信式长按菜单：一块**深色小浮层**，贴着被长按的那条消息弹出（2026-10-18 用户要求
 * 「类似微信长按消息的那个样子」）。
 *
 * 几个刻意为之的细节：
 * - **不铺满屏**：宽度固定 184，只包住菜单本身；外面是一层透明背板，点一下就关。
 * - **上下自动翻面**：消息上方空间够就往上弹（默认，微信也是往上），否则翻到下方，
 *   两边的「小尖角」跟着换边，让人一眼看出这块菜单属于哪条消息。
 * - **横向钳制**：靠近屏幕边缘时菜单会往里推，不会溢出屏幕。
 * - 深色底是写死的 `#4c4c4c`（和微信一致），深浅主题下都保持这个观感 —— 这是全站少数
 *   「故意不走 token」的地方，跟聊天气泡那种跟随主题的规则不冲突。
 *
 * 2026-12-21 稳定轮：`MessageMenu` + `MenuAction` 从 `ChatPage.tsx` 整体原样搬到本文件
 * （含定位 useLayoutEffect / 外部点击关闭 / testid / class / 文案全部不变；仅把
 * `React.CSSProperties` 写成等价的 `CSSProperties` 类型标注）。
 */
export function MessageMenu({
  anchor,
  onClose,
  children,
}: {
  anchor: { top: number; bottom: number; left: number; width: number } | null;
  onClose: () => void;
  children: ReactNode;
}) {
  // 2026-12-20 task-48：长按菜单整体小一号（184→168），保持微信浮层观感（底色仍走 popover token）
  const W = 168;
  const GAP = 8;
  const vw = typeof window === 'undefined' ? 420 : window.innerWidth;
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
  const width = Math.min(W, Math.max(120, vw - 16));
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuH, setMenuH] = useState(0);
  // 菜单实际高度（已受下面的 max-h-[62vh] 限制）：量到后校正上下位置，保证 390 宽 / 矮视口也不被裁
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const h = el.offsetHeight;
    if (h > 0) setMenuH((prev) => (Math.abs(prev - h) > 0.5 ? h : prev));
  }, [children, anchor]);

  // 没有锚点（理论上不会发生）就退回屏幕中央，至少别把菜单丢掉
  const a = anchor ?? { top: vh / 2, bottom: vh / 2, left: vw / 2 - width / 2, width };
  const centerX = a.left + a.width / 2;
  const left = Math.min(Math.max(8, centerX - width / 2), Math.max(8, vw - width - 8));
  const EDGE = 8;
  // 定位：优先放在放得下的一侧（上方贴锚点上沿 / 下方贴锚点下沿）；两侧都放不下就选空间大的一侧，
  // 再把菜单整体夹回视口 [EDGE, vh-EDGE] 内。返回顶部坐标 top。
  const menuTop = (h: number) => {
    const below = a.bottom + GAP;
    const above = a.top - GAP - h;
    const fitsBelow = below + h <= vh - EDGE;
    const fitsAbove = above >= EDGE;
    let t: number;
    if (fitsBelow && fitsAbove) t = a.top > 220 ? above : below;
    else if (fitsBelow) t = below;
    else if (fitsAbove) t = above;
    else t = a.bottom + GAP <= vh / 2 ? below : above; // 都放不下：靠哪边近就贴哪边，再夹回视口
    return Math.min(Math.max(EDGE, t), Math.max(EDGE, vh - EDGE - h));
  };
  const pos: CSSProperties = { left, top: menuTop(menuH || 360), width };

  return createPortal(
    <div data-testid="msg-menu-layer" className="fixed inset-0 z-[1400]" onClick={onClose}>
      <div
        ref={menuRef}
        data-testid="msg-menu"
        data-menu
        role="menu"
        onClick={(e) => e.stopPropagation()}
        style={pos}
        className="animate-bb-pop fixed max-h-[62vh] overflow-y-auto overscroll-contain rounded-[14px] border border-chat-line/70 bg-popover py-1 text-popover-foreground shadow-[0_14px_34px_-18px_hsl(var(--shadow-color)/0.35)]"
      >
        {/* 内层再挂一个 chat-menu：菜单内容的实际尺寸（宽 168、高随菜单项），方便 QA 量尺寸；
            外层 msg-menu 仍负责贴锚点定位 / 限高滚动，testid 不变 */}
        <div data-testid="chat-menu" className="flex flex-col">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * 消息操作菜单里的一行：深色底上的白字 + 图标（微信长按菜单那套观感）。
 * 只在 `MessageMenu` 里用。
 */
export function MenuAction({
  icon,
  label,
  onClick,
  danger,
  testid,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
  testid?: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testid}
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 px-2.5 py-[7px] text-left text-[13px] leading-[1.35] transition',
        'hover:bg-surface-2 active:bg-surface-3',
        danger ? 'text-destructive' : 'text-popover-foreground',
      )}
    >
      <span className={cn('flex h-[15px] w-[15px] shrink-0 items-center justify-center', danger ? 'text-destructive' : 'text-muted-foreground')}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}
