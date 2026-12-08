import { lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import type { EmojiClickData } from 'emoji-picker-react';
import { useAppStore } from '@/stores/appStore';

const Picker = lazy(() => import('emoji-picker-react'));

/**
 * iOS 风格表情面板：Apple 表情图 + 底部分类。
 * 只在用户点开时加载 emoji-picker-react，不占首屏。
 */
export function EmojiPickerSheet({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (emoji: string) => void;
}) {
  const theme = useAppStore((s) => s.theme);
  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[1300] flex items-end justify-center bg-black/25 backdrop-blur-[2px]"
      role="dialog"
      aria-label="选择表情"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-t-[24px] border border-border/70 bg-[var(--cal-panel)] pb-[env(safe-area-inset-bottom)] shadow-[0_-18px_60px_-20px_rgba(0,0,0,0.45)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 pb-1 pt-3">
          <span className="text-[13px] font-medium text-foreground">表情</span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full px-2.5 py-1 text-[11px] text-muted-foreground transition hover:bg-foreground/[0.06] hover:text-foreground"
          >
            收起
          </button>
        </div>
        <div className="h-[350px] overflow-hidden">
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-[11px] text-muted-foreground">
                正在打开表情…
              </div>
            }
          >
            <Picker
              emojiStyle="apple"
              theme={theme}
              lazyLoadEmojis
              height={350}
              width="100%"
              searchPlaceHolder="搜索表情"
              previewConfig={{ showPreview: false }}
              skinTonesDisabled
              categories={[
                { category: 'suggested' as never, name: '常用' },
                { category: 'smileys_people' as never, name: '表情' },
                { category: 'animals_nature' as never, name: '动物' },
                { category: 'food_drink' as never, name: '食物' },
                { category: 'travel_places' as never, name: '出行' },
                { category: 'activities' as never, name: '活动' },
                { category: 'objects' as never, name: '物品' },
                { category: 'symbols' as never, name: '符号' },
                { category: 'flags' as never, name: '旗帜' },
              ]}
              onEmojiClick={(data: EmojiClickData) => {
                onPick(data.emoji);
                onClose();
              }}
            />
          </Suspense>
        </div>
      </div>
    </div>,
    document.body,
  );
}
