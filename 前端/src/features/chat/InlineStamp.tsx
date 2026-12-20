/**
 * 组末时间戳（2026-12-20 版式：贴在**该组最后一条气泡**的正下方，随气泡同侧对齐）。
 *
 * 只显示 `H:MM` —— 日期已经由跨天分隔线交代，气泡旁再挂一遍 `MM/DD HH:MM`
 * 会把留白挤没；这也是原稿里「8:06」那种轻量写法。
 *
 * 2026-12-21 稳定轮：从 `ChatPage.tsx` 原样抽出的独立文件（行为/结构/文案不变）。
 * 渲染位置仍由 ChatPage 的 `MsgRow` stamp 槽位决定。
 */
export function InlineStamp({ ts }: { ts?: number }) {
  const d = ts ? new Date(ts) : null;
  if (!d) return null;
  return (
    <span
      data-testid="msg-stamp"
      className="block whitespace-nowrap text-[11px] leading-none tabular-nums text-chat-meta"
    >
      {`${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`}
    </span>
  );
}
