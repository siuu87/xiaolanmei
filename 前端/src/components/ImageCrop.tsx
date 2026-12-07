import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { createPortal } from 'react-dom';
import { ImagePlus, Loader2, RotateCcw, X } from 'lucide-react';
import { uploadImage } from '@/lib/api/attachments';

type CropOptions = {
  aspect: number;
  outputWidth: number;
  outputHeight: number;
  title?: string;
  onUploaded: (url: string) => void;
};

/**
 * 选一张图，先在弹层里裁剪，再上传。
 *
 * 头像/封面/聊天背景共用；不依赖第三方裁剪库，避免把图片编辑器塞进首屏。
 * 裁剪框固定比例，图片可拖动、可缩放，输出按 outputWidth/Height 重新绘制。
 */
export function useCroppedUploader({
  aspect,
  outputWidth,
  outputHeight,
  title = '裁剪图片',
  onUploaded,
}: CropOptions) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const trigger = () => {
    setErr('');
    inputRef.current?.click();
  };

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    if (!picked.size) {
      setErr('这张图片读取失败（文件为空），请换一张 JPG / PNG 图片');
      return;
    }
    if (picked.size > 20 * 1024 * 1024) {
      setErr('图片超过 20MB，请先压缩再试');
      return;
    }
    if (picked.type && !picked.type.startsWith('image/')) {
      setErr('这不是图片文件，请选择 JPG / PNG / WebP');
      return;
    }
    setErr('');
    setFile(picked);
  };

  const input = (
    <input
      ref={inputRef}
      type="file"
      accept="image/*"
      onChange={onPick}
      className="hidden"
    />
  );

  const dialog = file ? (
    <ImageCropDialog
      file={file}
      aspect={aspect}
      outputWidth={outputWidth}
      outputHeight={outputHeight}
      title={title}
      onCancel={() => setFile(null)}
      onDone={async (cropped) => {
        setFile(null);
        setBusy(true);
        setErr('');
        try {
          const up = await uploadImage(cropped);
          onUploaded(up.url.trim());
        } catch (ex) {
          setErr((ex as Error).message || '上传失败');
        } finally {
          setBusy(false);
        }
      }}
    />
  ) : null;

  return { trigger, busy, err, input, dialog };
}

function ImageCropDialog({
  file,
  aspect,
  outputWidth,
  outputHeight,
  title,
  onCancel,
  onDone,
}: {
  file: File;
  aspect: number;
  outputWidth: number;
  outputHeight: number;
  title: string;
  onCancel: () => void;
  onDone: (file: File) => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    distance: number;
    zoom: number;
    cx: number;
    cy: number;
    ox: number;
    oy: number;
  } | null>(null);
  const [url, setUrl] = useState('');
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    setImage(null);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    // 不要在 StrictMode 的 effect 清理里立刻 revoke：开发模式会 mount→cleanup→mount，
    // 第一次创建的 blob URL 会在 <img> 真正加载前被撤销，表现为“待裁剪图片”裂图、无法点“使用这张”。
    // 图片只裁剪一次，交给浏览器 GC 即可。
  }, [file]);

  useEffect(() => {
    const node = frameRef.current;
    if (!node) return;
    const measure = () => setBox({ w: node.clientWidth, h: node.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [url]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const base = image && box.w && box.h
    ? Math.max(box.w / image.naturalWidth, box.h / image.naturalHeight)
    : 1;
  const shownW = image ? image.naturalWidth * base * zoom : 0;
  const shownH = image ? image.naturalHeight * base * zoom : 0;

  const clamp = (next: { x: number; y: number }, z = zoom) => {
    if (!image) return next;
    const maxX = Math.max(0, (image.naturalWidth * base * z - box.w) / 2);
    const maxY = Math.max(0, (image.naturalHeight * base * z - box.h) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, next.x)),
      y: Math.max(-maxY, Math.min(maxY, next.y)),
    };
  };

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!image) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pointers = pointersRef.current;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      dragRef.current = null;
      pinchRef.current = {
        distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
        zoom,
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
        ox: offset.x,
        oy: offset.y,
      };
      return;
    }

    if (pointers.size === 1) {
      dragRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
    }
  };

  const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const pinch = pinchRef.current;
    if (pinch && pointers.size >= 2) {
      const [a, b] = Array.from(pointers.values());
      const distance = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const nextZoom = Math.max(1, Math.min(3, pinch.zoom * (distance / pinch.distance)));
      setZoom(nextZoom);
      setOffset(clamp({
        x: pinch.ox + cx - pinch.cx,
        y: pinch.oy + cy - pinch.cy,
      }, nextZoom));
      return;
    }

    const start = dragRef.current;
    if (!start) return;
    setOffset(clamp({
      x: start.ox + e.clientX - start.x,
      y: start.oy + e.clientY - start.y,
    }));
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    pointers.delete(e.pointerId);
    pinchRef.current = null;
    dragRef.current = null;

    if (pointers.size === 1) {
      const remaining = Array.from(pointers.values())[0];
      dragRef.current = {
        x: remaining.x,
        y: remaining.y,
        ox: offset.x,
        oy: offset.y,
      };
    }
  };

  const changeZoom = (value: number) => {
    const next = Math.max(1, Math.min(3, value));
    setZoom(next);
    setOffset((prev) => clamp(prev, next));
  };

  useEffect(() => {
    const node = frameRef.current;
    if (!node) return;
    const onWheel = (e: WheelEvent) => {
      if (!image) return;
      e.preventDefault();
      changeZoom(zoom - e.deltaY * 0.0015);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
    // changeZoom closes over the latest layout metrics; re-bind when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, zoom, base, box.w, box.h]);

  const save = async () => {
    if (!image || !box.w || !box.h) return;
    setSaving(true);
    setError('');
    try {
      const canvas = document.createElement('canvas');
      canvas.width = outputWidth;
      canvas.height = outputHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('浏览器不支持图片裁剪');
      const k = outputWidth / box.w;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, outputWidth, outputHeight);
      ctx.translate(outputWidth / 2 + offset.x * k, outputHeight / 2 + offset.y * k);
      ctx.scale(base * zoom * k, base * zoom * k);
      ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.9),
      );
      if (!blob) throw new Error('图片导出失败');
      onDone(new File([blob], 'crop.jpg', { type: 'image/jpeg' }));
    } catch (ex) {
      setError((ex as Error).message || '裁剪失败');
      setSaving(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[2400] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-md rounded-[24px] border border-[var(--glass-border)] bg-page-bg p-4 text-foreground shadow-2xl"
      >
        <div className="mb-3 flex items-center justify-between">
          <div>
            <p className="text-[15px] font-semibold">{title}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">拖动调整位置，双指或滑杆缩放</p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="取消裁剪"
            className="icon-btn flex h-8 w-8 items-center justify-center rounded-full"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          className="mx-auto w-full"
          style={{ maxWidth: `min(100%, calc(54vh * ${aspect}))` }}
        >
          <div
            ref={frameRef}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className="relative w-full cursor-grab touch-none overflow-hidden rounded-[18px] bg-black active:cursor-grabbing"
            style={{ aspectRatio: String(aspect) }}
          >
          {url && (
            <img
              src={url}
              alt="待裁剪图片"
              draggable={false}
              onLoad={(e) => {
                setImage(e.currentTarget);
                setError('');
              }}
              onError={() => {
                setImage(null);
                setUrl('');
                setError('这张图片无法预览，可能是 HEIC、损坏文件或空文件；请换 JPG / PNG');
              }}
              className="pointer-events-none absolute left-1/2 top-1/2 max-w-none select-none"
              style={{
                width: shownW || '100%',
                height: shownH || '100%',
                transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px)`,
              }}
            />
          )}
          <div className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/50" />
          {aspect === 1 && (
            <div className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-inset ring-white/60" />
          )}
          <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,transparent_33.33%,rgba(255,255,255,0.22)_33.33%,rgba(255,255,255,0.22)_33.55%,transparent_33.55%,transparent_66.66%,rgba(255,255,255,0.22)_66.66%,rgba(255,255,255,0.22)_66.88%,transparent_66.88%)]" />
          </div>
        </div>

        <div className="mt-4 flex items-center gap-3">
          <ImagePlus className="h-4 w-4 text-muted-foreground" />
          <input
            type="range"
            min={1}
            max={3}
            step={0.01}
            value={zoom}
            onChange={(e) => changeZoom(Number(e.target.value))}
            aria-label="缩放"
            className="h-1.5 flex-1 accent-foreground"
          />
          <span className="w-9 text-right text-[11px] tabular-nums text-muted-foreground">
            {zoom.toFixed(1)}x
          </span>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setOffset({ x: 0, y: 0 });
            }}
            aria-label="重置位置和缩放"
            title="重置位置和缩放"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground transition active:scale-95"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>

        {error && <p className="mt-2 text-[11px] text-destructive">{error}</p>}

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 rounded-full border border-border py-2.5 text-[13px] text-muted-foreground"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={!image || saving}
            className="flex flex-1 items-center justify-center gap-2 rounded-full bg-foreground py-2.5 text-[13px] font-medium text-background disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {saving ? '处理中' : '使用这张'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
