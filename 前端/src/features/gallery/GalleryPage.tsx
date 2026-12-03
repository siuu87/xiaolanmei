/**
 * 相册（2026-11-18 三十五改造，2026-11-24 加「聊天图自动入册 + 他分类」）＝ 两个标签页：
 *
 * - **照片墙**（默认）：本地相册——复用 `POST /api/upload` 落盘 + `galleryItems` 表存元数据
 *   （后端 /api/gallery 全套 CRUD）。按天分组照片墙，多选上传、点开大图、写备注、删除（软删）。
 *   2026-11-24 起：聊天里发过的图会自动登记进来（打开相册时静默同步一次），
 *   顶部可按「他」分好的类别筛选，点「他分类」让识图模型逐张写类别 + 标签 + 一句话描述。
 * - **记忆相册**：Remember-Me 的 Dusk Archive Dashboard（2026-10-20 起的形态保留），
 *   侧车在线给入口卡、离线给启动说明。
 *
 * 图片本体永远只有一条上传通道，这里只存 URL + 元数据。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ExternalLink,
  HardDrive,
  Images,
  ImagePlus,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { PageShell } from '@/components/PageShell';
import { ExitButton } from '@/components/ExitButton';
import { cn } from '@/lib/utils';
import { createPortal } from 'react-dom';
import {
  GALLERY_CATEGORIES,
  classifyGallery,
  deleteGalleryItem,
  getRememberMeStatus,
  listGallery,
  syncChatImages,
  uploadToGallery,
  type GalleryItemDTO,
  type RememberMeStatus,
} from '@/lib/api/gallery';

type Tab = 'wall' | 'remember';
type CatFilter = '全部' | '未分类' | (typeof GALLERY_CATEGORIES)[number];

/** 「今天 / 昨天 / M月D日 / YYYY年M月D日」 */
function dayLabel(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86_400_000);
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function GalleryPage() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('wall');

  return (
    <PageShell
      title="相册"
      eyebrow="GALLERY"
      testId="gallery-page"
      className="bg-page-bg"
      bodyClassName="p-0"
    >
      {/* 标签切换：放内容区顶部（顶栏右侧太窄放不下两个带字的按钮） */}
      <div className="flex gap-1 px-4 pt-2">
        {(
          [
            ['wall', '照片墙', Images],
            ['remember', '记忆相册', HardDrive],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            data-testid={`gallery-tab-${key}`}
            aria-pressed={tab === key}
            className={cn(
              'flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] transition',
              tab === key
                ? 'bg-foreground text-background'
                : 'bg-surface-2 text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon size={13} />
            {label}
          </button>
        ))}
      </div>
      {tab === 'wall' ? <PhotoWall /> : <RememberMe navigate={navigate} />}
    </PageShell>
  );
}

/* ------------------------------------------------------------------ */
/* 照片墙：本地相册（按天分组 + 多选上传 + 大图回看 + 分类）             */
/* ------------------------------------------------------------------ */

function PhotoWall() {
  const [items, setItems] = useState<GalleryItemDTO[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState('');
  const [viewing, setViewing] = useState<GalleryItemDTO | null>(null);
  const [cat, setCat] = useState<CatFilter>('全部');
  const [syncing, setSyncing] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const [classifyMsg, setClassifyMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const syncedRef = useRef(false);

  const load = useCallback(async () => {
    try {
      setItems(await listGallery());
    } catch {
      setItems([]);
    }
  }, []);

  // 首次打开：静默把聊天里发过的图补进相册，再拉列表
  useEffect(() => {
    let alive = true;
    (async () => {
      if (!syncedRef.current) {
        syncedRef.current = true;
        try {
          const r = await syncChatImages();
          if (alive && r.added > 0) setClassifyMsg(`从聊天里找到 ${r.added} 张图，已放进相册`);
        } catch {
          /* 后端老版本没有这个接口也不影响看照片 */
        }
      }
      if (alive) await load();
    })();
    return () => {
      alive = false;
    };
  }, [load]);

  const pick = () => fileRef.current?.click();

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    setUploadErr('');
    setClassifyMsg('');
    let failed = 0;
    for (const f of Array.from(files)) {
      try {
        await uploadToGallery(f);
      } catch {
        failed += 1;
      }
    }
    setUploading(false);
    if (failed) setUploadErr(`${failed} 张没传上（仅支持 png/jpg/gif/webp，8MB 内）`);
    if (fileRef.current) fileRef.current.value = '';
    void load();
  };

  const manualSync = async () => {
    setSyncing(true);
    setClassifyMsg('');
    try {
      const r = await syncChatImages();
      setClassifyMsg(r.added ? `又找到 ${r.added} 张聊天图，已放进相册` : '聊天里的图都已经在相册里了');
      await load();
    } catch {
      setClassifyMsg('同步失败：后端还没更新到这个版本');
    } finally {
      setSyncing(false);
    }
  };

  const classify = async (ids?: string[]) => {
    if (classifying) return;
    setClassifying(true);
    setClassifyMsg(ids ? '让他看看这张…' : '让他一张张看过去…');
    let done = 0;
    let failed = 0;
    try {
      for (let round = 0; round < 60; round++) {
        const r = await classifyGallery({ ids, limit: ids ? ids.length : 6 });
        done += r.classified;
        failed += r.failed;
        setClassifyMsg(`整理中… 已分好 ${done} 张${failed ? `（${failed} 张没看懂）` : ''}`);
        await load();
        if (ids || r.remaining <= 0 || r.classified === 0) break;
      }
      setClassifyMsg(ids ? '这张整理好了' : `整理完成：分好 ${done} 张${failed ? `，${failed} 张没看懂` : ''}`);
    } catch (e) {
      const msg = (e as Error)?.message ?? '';
      setClassifyMsg(
        msg.includes('识图') || msg.includes('模型')
          ? '还没配识图模型：去「设置 → AI 伴侣 → 识图模型」填一个能看图的模型'
          : '整理失败：检查后端/模型通道',
      );
    } finally {
      setClassifying(false);
      void load();
    }
  };

  /** 分类计数（全部来自当前列表，切分类不重新请求） */
  const catCounts = useMemo(() => {
    const m = new Map<string, number>();
    m.set('全部', items?.length ?? 0);
    for (const g of items ?? []) {
      const key = g.category || '未分类';
      m.set(key, (m.get(key) ?? 0) + 1);
    }
    return m;
  }, [items]);

  const cats: CatFilter[] = useMemo(() => {
    const present = GALLERY_CATEGORIES.filter((c) => (catCounts.get(c) ?? 0) > 0);
    return ['全部', ...present, ...((catCounts.get('未分类') ?? 0) > 0 ? (['未分类'] as CatFilter[]) : [])];
  }, [catCounts]);

  const filtered = useMemo(() => {
    if (!items) return [];
    if (cat === '全部') return items;
    return items.filter((g) => (cat === '未分类' ? !g.category : g.category === cat));
  }, [items, cat]);

  /** 按天分组（takenAt 缺了用 createdAt），新的天在前 */
  const groups = useMemo(() => {
    const map = new Map<string, GalleryItemDTO[]>();
    for (const g of filtered) {
      const key = dayLabel(g.takenAt ?? g.createdAt);
      const arr = map.get(key) ?? [];
      arr.push(g);
      map.set(key, arr);
    }
    return [...map.entries()];
  }, [filtered]);

  const remove = async (id: string) => {
    setItems((prev) => (prev ? prev.filter((g) => g.id !== id) : prev));
    setViewing(null);
    void deleteGalleryItem(id).catch(() => {});
  };

  const pending = items?.filter((g) => !g.category).length ?? 0;

  return (
    <div className="px-4 py-4" data-testid="photo-wall">
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        hidden
        onChange={(e) => void onFiles(e.target.files)}
      />

      {/* 顶栏：计数 + 两个「他」的动作 + 传照片 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] text-muted-foreground">
          {items ? `${items.length} 张照片` : '…'}
          {pending ? <span className="ml-1 text-[11px] text-amber-500">{pending} 张待他整理</span> : null}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void manualSync()}
            disabled={syncing || classifying}
            data-testid="gallery-sync-chat"
            className="flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1.5 text-[11.5px] text-muted-foreground transition active:scale-95 disabled:opacity-50"
          >
            {syncing ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            从聊天导入
          </button>
          <button
            type="button"
            onClick={() => void classify()}
            disabled={classifying || !items?.length}
            data-testid="gallery-classify"
            className="flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] font-medium text-amber-600 transition active:scale-95 disabled:opacity-50 dark:text-amber-400"
          >
            {classifying ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
            他分类
          </button>
          <button
            type="button"
            onClick={pick}
            data-testid="photo-upload"
            disabled={uploading}
            className="flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-[12px] font-medium text-primary-foreground transition active:scale-95 disabled:opacity-60"
          >
            {uploading ? <Loader2 size={13} className="animate-spin" /> : <ImagePlus size={13} />}
            {uploading ? '上传中…' : '传照片'}
          </button>
        </div>
      </div>
      {uploadErr ? <p className="mb-2 text-[11.5px] text-destructive">{uploadErr}</p> : null}
      {classifyMsg ? (
        <p className="mb-2 text-[11.5px] leading-5 text-muted-foreground" data-testid="gallery-classify-msg">
          {classifyMsg}
        </p>
      ) : null}

      {/* 分类筛选条：只有真有照片时才占位置 */}
      {items && items.length > 0 ? (
        <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          {cats.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCat(c)}
              data-testid={`gallery-cat-${c}`}
              aria-pressed={cat === c}
              className={cn(
                'shrink-0 rounded-full px-2.5 py-1 text-[11.5px] transition',
                cat === c
                  ? 'bg-foreground text-background'
                  : 'bg-surface-2 text-muted-foreground hover:text-foreground',
              )}
            >
              {c}
              <span className="ml-1 text-[10px] opacity-60">{catCounts.get(c) ?? 0}</span>
            </button>
          ))}
        </div>
      ) : null}

      {!items ? (
        <div className="flex items-center gap-2 py-10 text-[13px] text-muted-foreground">
          <Loader2 size={15} className="animate-spin" /> 正在打开相册…
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center py-14 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-primary/15 bg-primary/10 text-primary">
            <Images size={22} />
          </span>
          <p className="mt-3 text-[13px] text-foreground">还没有照片</p>
          <p className="mt-1 text-[11.5px] leading-5 text-muted-foreground">
            聊天里发过的图会自动收进来；也可以点右上「传照片」手动加
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <p className="py-10 text-center text-[12px] text-muted-foreground">
          这个分类下还没有照片
        </p>
      ) : (
        <div className="flex flex-col gap-5">
          {groups.map(([label, list]) => (
            <section key={label}>
              <h3 className="mb-2 flex items-baseline gap-2 text-[12px] text-muted-foreground">
                {label}
                <span className="text-[10.5px] opacity-70">{list.length} 张</span>
              </h3>
              <div className="grid grid-cols-3 gap-1.5">
                {list.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setViewing(g)}
                    data-testid="photo-cell"
                    className="group relative aspect-square overflow-hidden rounded-[10px] bg-surface-2"
                  >
                    <img
                      src={g.url}
                      alt={g.name ?? ''}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover transition group-active:scale-[1.03]"
                    />
                    {g.category ? (
                      <span className="absolute bottom-1 left-1 rounded-full bg-black/55 px-1.5 py-0.5 text-[9px] leading-none text-white">
                        {g.category}
                      </span>
                    ) : (
                      <span className="absolute bottom-1 left-1 rounded-full bg-amber-500/80 px-1.5 py-0.5 text-[9px] leading-none text-white">
                        待整理
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* 大图回看：portal 到 body，z 走浮层规矩（>1200） */}
      {viewing &&
        createPortal(
          <div
            data-testid="photo-viewer"
            className="fixed inset-0 z-[1600] flex flex-col bg-black"
            onClick={() => setViewing(null)}
          >
            <div className="flex items-center justify-between p-4" style={{ paddingTop: 'calc(var(--safe-t, 0px) + 1rem)' }}>
              <span className="text-[12px] text-white/70">
                {dayLabel(viewing.takenAt ?? viewing.createdAt)}
              </span>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setViewing(null)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white transition active:scale-95"
              >
                <X size={17} />
              </button>
            </div>
            <div className="flex flex-1 items-center justify-center px-4 pb-4">
              <img
                src={viewing.url}
                alt={viewing.name ?? ''}
                decoding="async"
                onClick={(e) => e.stopPropagation()}
                className="max-h-full max-w-full rounded-lg object-contain"
              />
            </div>
            <div
              className="flex items-center justify-between gap-3 p-5"
              style={{ paddingBottom: 'calc(var(--safe-b, 0px) + 1.25rem)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12px] text-white/80">
                  {viewing.note || viewing.name || ''}
                </p>
                <p className="mt-0.5 truncate text-[10.5px] text-white/45">
                  {viewing.category ? `#${viewing.category}` : '他还没整理这张'}
                  {viewing.tags.length ? ` · ${viewing.tags.map((t) => `#${t}`).join(' ')}` : ''}
                </p>
              </div>
              {!viewing.category ? (
                <button
                  type="button"
                  aria-label="让他整理这张照片"
                  data-testid="photo-classify-one"
                  onClick={() => void classify([viewing.id])}
                  disabled={classifying}
                  className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-amber-500/20 px-3 text-[11.5px] text-amber-300 transition active:scale-95 disabled:opacity-50"
                >
                  <Sparkles size={13} /> 让他整理
                </button>
              ) : null}
              <button
                type="button"
                aria-label="删除这张照片"
                data-testid="photo-delete"
                onClick={() => void remove(viewing.id)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-red-300 transition active:scale-95"
              >
                <Trash2 size={16} />
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 记忆相册：Remember-Me 侧车（原样保留）                                */
/* ------------------------------------------------------------------ */

function RememberMe({ navigate }: { navigate: (to: string) => void }) {
  const [status, setStatus] = useState<RememberMeStatus | null>(null);
  const [loading, setLoading] = useState(true);
  // 记忆相册经后端反代挂在同源 3001 的 /dashboard，浏览器走公网 3001 即可，侧车 8787 不必对外暴露
  const galleryUrl = `${window.location.origin}/dashboard`;

  const check = useCallback(async () => {
    setLoading(true);
    try {
      setStatus(await getRememberMeStatus());
    } catch {
      setStatus({ up: false, base: '', dashboard: '' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  if (loading && !status) {
    return (
      <div className="flex items-center gap-2 px-5 py-10 text-[13px] text-muted-foreground">
        <Loader2 size={15} className="animate-spin" /> 正在打开记忆相册…
      </div>
    );
  }

  if (status?.up) {
    return (
      <div className="relative min-h-[calc(100dvh-120px)]">
        <ExitButton
          variant="solid"
          label="退出"
          ariaLabel="退出相册"
          onExit={() => navigate('/together')}
          testId="gallery-exit"
          className="top-[54px]"
        />
        {/* Remember-Me 出于安全策略禁止内嵌（X-Frame-Options），给入口卡让用户新标签页打开 */}
        <div className="flex h-[calc(100dvh-140px)] flex-col items-center justify-center px-6 text-center">
          <div className="paper-card w-full max-w-sm p-6" data-testid="remember-me-launch">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-primary/15 bg-primary/10 text-primary">
              <Images size={22} />
            </div>
            <h2 className="text-[15px] font-semibold text-foreground">记忆相册 · Dusk Archive</h2>
            <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
              Remember-Me 的图像记忆库以独立页面运行，出于安全策略不允许内嵌到本应用。
              点击下方按钮在新标签页打开，看完随时可返回。
            </p>
            <a
              href={galleryUrl}
              target="_blank"
              rel="noreferrer"
              data-testid="remember-me-open"
              className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-primary px-4 py-2.5 text-[12px] font-medium text-primary-foreground transition active:scale-[0.98]"
            >
              <ExternalLink size={14} /> 打开记忆相册
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="px-4 py-5">
      <div data-testid="remember-me-setup" className="paper-card p-5 text-card-foreground">
        <div className="flex items-center gap-2 text-[13px] text-foreground">
          <HardDrive size={15} className="text-gold" /> 记忆相册还没启动
        </div>
        <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
          侧车监听 8787 端口，启动后点右上角刷新；日常的照片放「照片墙」就够了。
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-surface-2 px-3 py-2 text-[10px] leading-4 text-muted-foreground">
          {String.raw`cd remember-me
.venv\Scripts\python.exe -m remember_me serve --data-root .data`}
        </pre>
        <button
          type="button"
          onClick={() => void check()}
          className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-[11px] font-medium text-primary-foreground transition active:scale-95"
        >
          <RefreshCw size={12} className={cn(loading && 'animate-spin')} /> 重新检测
        </button>
      </div>
    </div>
  );
}
