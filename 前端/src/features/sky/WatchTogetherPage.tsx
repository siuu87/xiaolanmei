/**
 * WATCH · 一起看（设计稿 6:8）
 *
 * 主视图 = 沉浸式播放器：一块银幕 + 同步进度 + 邀 TA。
 * 原「电视机 + 片单管理」没有删，收进底部「放映厅片单」整屏浮层里，
 * 对应设计稿说明⑤：不邀 TA 时播放逻辑不变，「一起看」是同界面的同步增强。
 */
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBack } from '@/lib/navigateBack';
import { X } from 'lucide-react';
import { WatchPlayer } from './WatchPlayer';
import { WatchlistTV } from './WatchlistTV';
import { WatchlistPage } from './WatchlistPage';
import type { WatchItem } from './watchListStore';

export function WatchTogetherPage() {
  const goBack = useBack();
  const [listOpen, setListOpen] = useState(false);
  /** 片单浮层里点「播放」：把条目交给播放器（关浮层 → 换片源 → 试播） */
  const [playRequest, setPlayRequest] = useState<{ item: WatchItem; nonce: number } | null>(null);
  const playFromList = useCallback((item: WatchItem) => {
    setListOpen(false);
    setPlayRequest({ item, nonce: Date.now() });
  }, []);

  // Esc 在 window capture 阶段截住，避免冒泡到常驻聊天底座的全局监听
  useEffect(() => {
    if (!listOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      setListOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [listOpen]);

  return (
    <>
      <WatchPlayer onBack={goBack} onOpenList={() => setListOpen(true)} playRequest={playRequest} />

      {/* 片单：整屏纯色不透明浮层（不用半透明遮罩 / backdrop-blur） */}
      {listOpen &&
        createPortal(
          <div className="fixed inset-0 z-[1250] overflow-y-auto bg-page-bg text-foreground" role="dialog" aria-modal="true" aria-label="放映厅片单">
            <div className="page-topbar sticky top-0 z-10 flex items-center justify-between border-b px-4 py-3">
              <span className="text-[12px] tracking-[0.2em]">放映厅片单</span>
              <button
                type="button"
                onClick={() => setListOpen(false)}
                className="flex items-center gap-1 rounded-full bg-surface-2 px-3 py-[6px] text-[12px] text-foreground"
              >
                <X className="h-[13px] w-[13px]" /> 退出片单
              </button>
            </div>
            <div className="mx-auto w-full max-w-md px-4 py-6">
              <WatchlistTV hidePageButton onPlayItem={playFromList} />
              <div className="mt-8">
                <p className="mb-3 text-center text-[10px] tracking-[0.35em] text-muted-foreground">片单</p>
                <WatchlistPage inline onPlayItem={playFromList} />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export default WatchTogetherPage;
