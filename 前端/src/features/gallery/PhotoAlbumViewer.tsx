import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Loader2, Sparkles, Trash2, X } from 'lucide-react';
import type { GalleryItemDTO } from '@/lib/api/gallery';
import { HAND_FONT } from '@/features/diary/diaryData';

interface Props {
  items: GalleryItemDTO[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
  onDelete: (item: GalleryItemDTO) => void;
  onClassify: (id: string) => void;
  classifying: boolean;
  onNoteUpdated: (id: string, note: string) => void;
  onRequestNote: (id: string) => Promise<{ ok: boolean; note: string; skipped?: boolean; message?: string }>;
}

/**
 * 照片大图 / 拍立得翻页。
 *
 * 2026-12-10 用户要的：
 * - 点开照片后，再点一下可以翻下一张；
 * - 有些照片背面有白起留下的话，像拍立得一样写在白边里；
 * - 不是每张都有，只有值得记的才有。
 */
export function PhotoAlbumViewer({
  items,
  index,
  onIndex,
  onClose,
  onDelete,
  onClassify,
  classifying,
  onNoteUpdated,
  onRequestNote,
}: Props) {
  const item = items[index];
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteMsg, setNoteMsg] = useState('');
  const touch = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const suppressTap = useRef(false);
  const autoTried = useRef<Set<string>>(new Set());

  useEffect(() => {
    setNoteBusy(false);
    setNoteMsg('');
  }, [item?.id]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // 打开一张没写过的照片时，先让他自己看；值不值得留由模型决定。
  // 失败/没配模型就静默停下，不打扰用户；手动按钮仍可再试。
  useEffect(() => {
    if (!item || item.hisNote || autoTried.current.has(item.id)) return;
    autoTried.current.add(item.id);
    let alive = true;
    setNoteBusy(true);
    void onRequestNote(item.id)
      .then((r) => {
        if (!alive || !r.note) return;
        onNoteUpdated(item.id, r.note);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setNoteBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [item, onNoteUpdated, onRequestNote]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft') onIndex(Math.max(0, index - 1));
      if (e.key === 'ArrowRight') onIndex(Math.min(items.length - 1, index + 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, items.length, onClose, onIndex]);

  if (!item) return null;

  const atStart = index <= 0;
  const atEnd = index >= items.length - 1;

  const go = (delta: number) => {
    const next = Math.min(items.length - 1, Math.max(0, index + delta));
    if (next !== index) onIndex(next);
  };

  const touchStart = (e: React.TouchEvent) => {
    touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, moved: false };
  };
  const touchMove = (e: React.TouchEvent) => {
    if (!touch.current) return;
    if (Math.abs(e.touches[0].clientX - touch.current.x) > 12 || Math.abs(e.touches[0].clientY - touch.current.y) > 12) {
      touch.current.moved = true;
    }
  };
  const touchEnd = (e: React.TouchEvent) => {
    const start = touch.current;
    touch.current = null;
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.x;
    if (Math.abs(dx) > 48) {
      suppressTap.current = true;
      window.setTimeout(() => {
        suppressTap.current = false;
      }, 350);
      go(dx < 0 ? 1 : -1);
    }
  };

  const tapImage = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressTap.current) {
      suppressTap.current = false;
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (x < rect.width * 0.32) go(-1);
    else go(1);
  };

  const leaveNote = async () => {
    if (noteBusy) return;
    setNoteBusy(true);
    setNoteMsg('');
    try {
      const r = await onRequestNote(item.id);
      if (r.note) {
        onNoteUpdated(item.id, r.note);
        setNoteMsg('他写好了');
      } else {
        setNoteMsg(r.message || '这次他没有留话');
      }
    } catch (e) {
      setNoteMsg((e as Error).message || '没写成，稍后再试');
    } finally {
      setNoteBusy(false);
    }
  };

  return (
    <div
      data-testid="photo-viewer"
      className="fixed inset-0 z-[1600] flex flex-col bg-black"
      onClick={onClose}
    >
      <div
        className="flex items-center justify-between p-4"
        style={{ paddingTop: 'calc(var(--safe-t, 0px) + 1rem)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="text-[11px] tracking-[0.16em] text-white/55">
          {new Date(item.takenAt ?? item.createdAt).toLocaleDateString('zh-CN', {
            month: '2-digit',
            day: '2-digit',
          })}
          <span className="ml-2 tabular-nums text-white/30">
            {index + 1} / {items.length}
          </span>
        </span>
        <button
          type="button"
          aria-label="关闭"
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white transition active:scale-95"
        >
          <X size={17} />
        </button>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-4">
        {!atStart && (
          <button
            type="button"
            aria-label="上一张"
            data-testid="photo-prev"
            onClick={(e) => {
              e.stopPropagation();
              go(-1);
            }}
            className="absolute left-2 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white/80 backdrop-blur transition active:scale-95"
          >
            <ChevronLeft size={20} />
          </button>
        )}
        {!atEnd && (
          <button
            type="button"
            aria-label="下一张"
            data-testid="photo-next"
            onClick={(e) => {
              e.stopPropagation();
              go(1);
            }}
            className="absolute right-2 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white/80 backdrop-blur transition active:scale-95"
          >
            <ChevronRight size={20} />
          </button>
        )}

        <div
          className="flex max-h-full w-full flex-col items-center justify-center"
          onTouchStart={touchStart}
          onTouchMove={touchMove}
          onTouchEnd={touchEnd}
          onClick={(e) => e.stopPropagation()}
        >
          {/* 拍立得：白框 + 下方手写白边 */}
          <div
            role="button"
            tabIndex={0}
            aria-label="点一下翻到下一张"
            onClick={tapImage}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') go(1);
            }}
            className="relative max-h-[62vh] max-w-[82vw] -rotate-1 cursor-pointer rounded-[2px] bg-[#fbf8ef] p-[9px] pb-2 shadow-[0_20px_55px_rgba(0,0,0,0.55)] transition-transform active:scale-[0.99]"
            data-testid="photo-polaroid"
          >
            <img
              src={item.url}
              alt={item.name ?? ''}
              decoding="async"
              draggable={false}
              className="max-h-[52vh] max-w-full select-none object-contain"
            />
            <div className="px-1 pt-2">
              {item.hisNote ? (
                <>
                  <p
                    data-testid="photo-his-note"
                    className="whitespace-pre-wrap text-[14px] leading-[1.7] text-[#4a4238]"
                    style={{ fontFamily: HAND_FONT }}
                  >
                    {item.hisNote}
                  </p>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-[8px] tracking-[0.18em] text-[#9a8e7c]">白起 · 留在背面</span>
                    <span className="text-[8px] tabular-nums text-[#b0a594]">{index + 1} / {items.length}</span>
                  </div>
                </>
              ) : (
                <div className="flex items-center justify-between gap-2 py-1">
                  <span className="text-[9px] tracking-[0.12em] text-[#a59a88]">
                    {noteBusy ? '他在看这张…' : '这张没有留下字'}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void leaveNote();
                    }}
                    disabled={noteBusy}
                    data-testid="photo-leave-note"
                    className="flex shrink-0 items-center gap-1 rounded-full bg-[#e9dfcc] px-2 py-1 text-[10px] text-[#6f6352] transition active:scale-95 disabled:opacity-50"
                  >
                    {noteBusy ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                    让他留一句
                  </button>
                </div>
              )}
            </div>
          </div>

          <p className="mt-3 text-[10px] tracking-[0.14em] text-white/30">
            {noteMsg || (item.hisNote ? '点照片翻下一张' : '左右滑动 · 点照片翻页')}
          </p>
        </div>
      </div>

      <div
        className="flex items-center justify-between gap-3 px-5 py-4"
        style={{ paddingBottom: 'calc(var(--safe-b, 0px) + 1rem)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12px] text-white/75">{item.note || item.name || '一张照片'}</p>
          <p className="mt-0.5 truncate text-[10px] text-white/35">
            {item.category ? `#${item.category}` : '他还没整理这张'}
            {item.tags.length ? ` · ${item.tags.map((t) => `#${t}`).join(' ')}` : ''}
          </p>
        </div>
        {!item.category && (
          <button
            type="button"
            aria-label="让他整理这张照片"
            data-testid="photo-classify-one"
            onClick={() => onClassify(item.id)}
            disabled={classifying}
            className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-amber-500/20 px-3 text-[11.5px] text-amber-300 transition active:scale-95 disabled:opacity-50"
          >
            <Sparkles size={13} /> 让他整理
          </button>
        )}
        <button
          type="button"
          aria-label="删除这张照片"
          data-testid="photo-delete"
          onClick={() => onDelete(item)}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-red-300 transition active:scale-95"
        >
          <Trash2 size={16} />
        </button>
      </div>
    </div>
  );
}
