import { Quote } from 'lucide-react';

/**
 * 微信式引用卡（2026-12-20）：不再挂在气泡外面，而是嵌在**当前这条消息气泡内部顶部**。
 * 灰底小字、左侧竖线、「谁：原文摘要」最多两行截断；引用内容直接跟着这条消息一起被看到。
 *
 * 能定位到被引用的原消息时，它是一颗按钮：点击滚动到原消息并闪一下（原消息同时带
 * 「被引用」小标记 + 淡高亮）；定位不到（原消息在别的分支/已删除）就退化成纯展示。
 * `data-testid="quote-card"` 保留。
 *
 * 2026-12-21 稳定轮：从 `ChatPage.tsx` 原样抽出的独立文件（DOM/class/testid/文案不变）；
 * 引用关系解析 `quoteLinks` 与跳转 `jumpToMessage` 仍留在 ChatPage，通过 props 传入。
 */
export function QuoteCard({
  label,
  targetId,
  onJump,
}: {
  label: string;
  /** 被引用原消息的 id；找不到时为 undefined */
  targetId?: string;
  onJump?: (targetId: string) => void;
}) {
  // 「谁：原文摘要」拆成加粗的说话人和正文；没有冒号就整段当正文
  const cut = label.indexOf('：');
  const who = cut > 0 ? label.slice(0, cut) : '';
  const text = cut > 0 ? label.slice(cut + 1) : label;
  const body = (
    <span className="chat-quote-text">
      {who ? <span className="chat-quote-who">{who}：</span> : null}
      {text}
    </span>
  );
  if (targetId && onJump) {
    return (
      <button
        type="button"
        data-testid="quote-card"
        data-quote-target={targetId}
        aria-label={`引用自${who || '上一条'}：${text}（点击查看原消息）`}
        onClick={(e) => {
          e.stopPropagation();
          onJump(targetId);
        }}
        className="chat-quote-card"
      >
        <Quote aria-hidden />
        {body}
      </button>
    );
  }
  return (
    <div data-testid="quote-card" className="chat-quote-card">
      <Quote aria-hidden />
      {body}
    </div>
  );
}
