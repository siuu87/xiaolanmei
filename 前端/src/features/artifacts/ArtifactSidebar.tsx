/**
 * M6 产出物侧栏 / 抽屉（ChatPage、Workbench、ProjectDetail 共用）。
 *
 * 通过 portal 挂到 body：桌面右侧 420px 固定抽屉、移动端全宽；同一时刻只有一个实例，
 * 所以内部统一用 `artifact-*` testid（契约第四节）。
 *
 * 自己负责：按选中项 GET 详情、保存（PATCH title+content）、版本列表与回滚、导出 Blob、
 * 收进生活（to-life → 笔记）；列表由父组件传入（`artifacts`），变更后通过 `onChanged` 让父组件刷新。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  BookmarkPlus,
  Check,
  Download,
  Eye,
  FileText,
  ListTodo,
  Loader2,
  Pencil,
  RotateCcw,
  Star,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  artifactExportExt,
  artifactKindLabel,
  artifactToLife,
  formatWorkTime,
  getWorkArtifact,
  patchWorkArtifact,
  rollbackWorkArtifact,
  type ArtifactDetail,
  type ArtifactLifeTarget,
  type ArtifactMeta,
} from '@/lib/api/work';

export interface ArtifactSidebarProps {
  /** 当前列表（会话 / 全局 / 项目）；空数组时展示空态「还没有产出物」 */
  artifacts: ArtifactMeta[];
  /** 打开时定位到的产出物 id；缺省选中第一个 */
  openId?: string | null;
  onClose: () => void;
  /** 保存/回滚/收进生活后通知父组件重新拉列表 */
  onChanged?: () => void;
}

/** 文件名清洗：去掉路径分隔符与控制字符，留个可读的名字 */
const safeFileName = (raw: string): string => {
  const s = raw
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return s || 'artifact';
};

const MIME: Record<string, string> = {
  html: 'text/html;charset=utf-8',
  svg: 'image/svg+xml;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
};

export function ArtifactSidebar({ artifacts, openId, onClose, onChanged }: ArtifactSidebarProps) {
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (openId && artifacts.some((a) => a.id === openId)) return openId;
    return artifacts[0]?.id ?? null;
  });
  const [detail, setDetail] = useState<ArtifactDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [titleDraft, setTitleDraft] = useState('');
  const [contentDraft, setContentDraft] = useState('');
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<'rollback' | 'to-life' | 'to-todo' | 'to-wish' | null>(null);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = (text: string) => {
    setToast(text);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  };
  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  // 列表变化时保持选中项有效：用户手动选过的项还在就保留（保存/回滚后的刷新不能把选中项拽回 openId），
  // 否则退回第一个。openId 只在挂载时（或列表首次到达时）钉一次，之后不再干预选择。
  const pinnedRef = useRef<string | null>(openId ?? null);
  useEffect(() => {
    setSelectedId((prev) => {
      const pinned = pinnedRef.current;
      if (!prev && pinned && artifacts.some((a) => a.id === pinned)) {
        pinnedRef.current = null;
        return pinned;
      }
      if (prev && artifacts.some((a) => a.id === prev)) return prev;
      return artifacts[0]?.id ?? null;
    });
  }, [artifacts]);

  // 按选中项拉详情；切走时作废旧请求
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailLoading(false);
      return;
    }
    let alive = true;
    setDetail(null);
    setDetailLoading(true);
    setErr('');
    setPreview(false);
    getWorkArtifact(selectedId)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        setTitleDraft(d.title ?? '');
        setContentDraft(d.content ?? '');
      })
      .catch((e) => {
        if (alive) setErr((e as Error).message || '产出物加载失败');
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedId, reloadKey]);

  const applyDetail = (d: ArtifactDetail) => {
    setDetail(d);
    setTitleDraft(d.title ?? '');
    setContentDraft(d.content ?? '');
  };

  const save = async () => {
    if (!detail || saving) return;
    setSaving(true);
    setErr('');
    try {
      const title = titleDraft.trim() || detail.title || '未命名产出物';
      const next = await patchWorkArtifact(detail.id, { title, content: contentDraft });
      applyDetail(next);
      onChanged?.();
      showToast(`已保存（v${next.version}）`);
    } catch (e) {
      const msg = (e as Error).message || '保存失败';
      setErr(msg);
      showToast(msg);
    } finally {
      setSaving(false);
    }
  };

  const rollback = async (version: number) => {
    if (!detail || busyAction) return;
    setBusyAction('rollback');
    setErr('');
    try {
      const next = await rollbackWorkArtifact(detail.id, version);
      applyDetail(next);
      onChanged?.();
      showToast(`已回滚到 v${version}`);
    } catch (e) {
      const msg = (e as Error).message || '回滚失败';
      setErr(msg);
      showToast(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const doExport = () => {
    if (!detail) return;
    try {
      const ext = artifactExportExt(detail.kind, detail.lang);
      const name = `${safeFileName(titleDraft || detail.title || 'artifact')}.${ext}`;
      const blob = new Blob([contentDraft], { type: MIME[ext] ?? 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast(`已导出 ${name}`);
    } catch {
      showToast('导出失败');
    }
  };

  /** 收进生活（M8 E6）：note → 笔记（旧行为，toast 已收进笔记）/ todo → 待办 / wish → 灵感库 */
  const toLife = async (target: ArtifactLifeTarget = 'note') => {
    if (!detail || busyAction) return;
    setBusyAction(target === 'note' ? 'to-life' : target === 'todo' ? 'to-todo' : 'to-wish');
    setErr('');
    try {
      const life = await artifactToLife(detail.id, target);
      showToast(life.type === 'note' ? '已收进笔记' : life.type === 'todo' ? '已变成待办' : '已收藏到灵感库');
    } catch (e) {
      const msg =
        (e as Error).message ||
        (target === 'note' ? '收进笔记失败' : target === 'todo' ? '变成待办失败' : '收藏到灵感库失败');
      setErr(msg);
      showToast(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const canPreview = detail?.kind === 'html' || detail?.kind === 'svg';
  /** 预览 iframe 的 srcDoc：svg 包一层白底居中页面；html 原样。sandbox 只给 allow-scripts（不给 same-origin） */
  const previewDoc = useMemo(() => {
    if (!detail || !canPreview) return '';
    if (detail.kind === 'svg') {
      return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#fff;display:flex;align-items:center;justify-content:center}svg{max-width:100%;max-height:100%}</style></head><body>${contentDraft}</body></html>`;
    }
    return contentDraft;
  }, [detail, canPreview, contentDraft]);

  return createPortal(
    <>
      <div
        data-testid="artifact-backdrop"
        aria-hidden
        onClick={onClose}
        className="fixed inset-0 z-[1190] bg-black/40 backdrop-blur-[1px]"
      />
      <aside
        data-testid="artifact-sidebar"
        role="dialog"
        aria-modal="true"
        aria-label="产出物"
        className="fixed inset-y-0 right-0 z-[1200] flex h-full w-full flex-col border-l border-border bg-background text-foreground shadow-[0_24px_60px_-20px_hsl(var(--shadow-color)/0.55)] sm:w-[420px]"
      >
        {/* 头部 */}
        <div className="flex shrink-0 items-center gap-2 border-b border-border/70 px-4 py-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <FileText className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[9.5px] uppercase leading-none tracking-[0.24em] text-muted-foreground">Artifacts</p>
            <h2 className="mt-0.5 truncate text-[15px] font-semibold leading-tight">产出物</h2>
          </div>
          <span data-testid="artifact-count" className="chip shrink-0 !px-2 !py-0.5 !text-[10px]">
            {artifacts.length}
          </span>
          <button
            type="button"
            data-testid="artifact-close"
            onClick={onClose}
            aria-label="关闭产出物"
            className="icon-btn h-8 w-8 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {artifacts.length === 0 ? (
          <div data-testid="artifact-empty" className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-2 text-muted-foreground/70">
              <FileText className="h-6 w-6" aria-hidden />
            </span>
            <p className="text-[13.5px] font-medium text-foreground">还没有产出物</p>
            <p className="text-[11.5px] leading-5 text-muted-foreground">
              让它把结果保存成文稿、表格、代码或网页，就会出现在这里。
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-2 rounded-full border border-border px-3 py-1.5 text-[12px] text-foreground transition hover:bg-surface-2"
            >
              关闭
            </button>
          </div>
        ) : (
          <>
            {/* 上：产出物列表 */}
            <div data-testid="artifact-list" className="max-h-[28%] shrink-0 overflow-y-auto border-b border-border/70 p-2">
              {artifacts.map((a) => {
                const active = a.id === selectedId;
                return (
                  <button
                    key={a.id}
                    type="button"
                    data-testid={`artifact-item-${a.id}`}
                    data-active={active}
                    aria-pressed={active}
                    onClick={() => {
                      if (a.id !== selectedId) setSelectedId(a.id);
                    }}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition',
                      active ? 'border-primary/40 bg-primary/10' : 'border-transparent hover:bg-surface-2',
                    )}
                  >
                    <FileText
                      className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-primary' : 'text-muted-foreground')}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium text-foreground">
                        {a.title || '未命名产出物'}
                      </span>
                      <span className="block text-[10.5px] text-muted-foreground">
                        {artifactKindLabel(a.kind)} · v{a.version}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            {/* 下：选中项详情 */}
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3">
              {detailLoading && !detail ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-[12.5px] text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
                </div>
              ) : !detail ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
                  <AlertCircle className="h-5 w-5 text-destructive" aria-hidden />
                  <p className="text-[12px] text-destructive">{err || '产出物加载失败'}</p>
                  <button
                    type="button"
                    onClick={() => setReloadKey((k) => k + 1)}
                    className="rounded-full border border-border px-3 py-1.5 text-[12px] text-foreground transition hover:bg-surface-2"
                  >
                    重试
                  </button>
                </div>
              ) : (
                <>
                  {/* 标题 + 保存 */}
                  <div className="flex shrink-0 items-center gap-2">
                    <input
                      data-testid="artifact-title-input"
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      placeholder="产出物标题"
                      aria-label="产出物标题"
                      className="min-w-0 flex-1 rounded-lg border border-border bg-surface-2/60 px-2.5 py-1.5 text-[13px] font-medium text-foreground outline-none transition focus:border-primary/50"
                    />
                    <button
                      type="button"
                      data-testid="artifact-save"
                      onClick={() => void save()}
                      disabled={saving}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-primary px-3 text-[12px] font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
                    >
                      {saving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      ) : (
                        <Check className="h-3.5 w-3.5" aria-hidden />
                      )}
                      {saving ? '保存中…' : '保存'}
                    </button>
                  </div>

                  {/* 元信息 + 操作 */}
                  <div className="flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-muted-foreground">
                    <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px]">
                      {artifactKindLabel(detail.kind)}
                      {detail.lang ? ` · ${detail.lang}` : ''}
                    </span>
                    <span data-testid="artifact-version-badge" className="rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px]">
                      v{detail.version}
                    </span>
                    <span>{contentDraft.length} 字</span>
                    <span className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
                      {canPreview && (
                        <button
                          type="button"
                          data-testid="artifact-preview-toggle"
                          onClick={() => setPreview((v) => !v)}
                          aria-pressed={preview}
                          className="inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-[11.5px] font-medium text-foreground transition hover:bg-surface-2"
                        >
                          {preview ? <Pencil className="h-3 w-3" aria-hidden /> : <Eye className="h-3 w-3" aria-hidden />}
                          {preview ? '编辑' : '预览'}
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid="artifact-export"
                        onClick={doExport}
                        className="inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-[11.5px] font-medium text-foreground transition hover:bg-surface-2"
                      >
                        <Download className="h-3 w-3" aria-hidden />
                        导出
                      </button>
                      <button
                        type="button"
                        data-testid="artifact-to-life"
                        onClick={() => void toLife('note')}
                        disabled={busyAction === 'to-life'}
                        className="inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-[11.5px] font-medium text-foreground transition hover:bg-surface-2 disabled:opacity-50"
                      >
                        {busyAction === 'to-life' ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                        ) : (
                          <BookmarkPlus className="h-3 w-3" aria-hidden />
                        )}
                        收进生活
                      </button>
                      <button
                        type="button"
                        data-testid="artifact-to-todo"
                        onClick={() => void toLife('todo')}
                        disabled={busyAction === 'to-todo'}
                        className="inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-[11.5px] font-medium text-foreground transition hover:bg-surface-2 disabled:opacity-50"
                      >
                        {busyAction === 'to-todo' ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                        ) : (
                          <ListTodo className="h-3 w-3" aria-hidden />
                        )}
                        变成待办
                      </button>
                      <button
                        type="button"
                        data-testid="artifact-to-wish"
                        onClick={() => void toLife('wish')}
                        disabled={busyAction === 'to-wish'}
                        className="inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-[11.5px] font-medium text-foreground transition hover:bg-surface-2 disabled:opacity-50"
                      >
                        {busyAction === 'to-wish' ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                        ) : (
                          <Star className="h-3 w-3" aria-hidden />
                        )}
                        收藏到灵感库
                      </button>
                    </span>
                  </div>

                  {err && <p className="shrink-0 text-[11.5px] text-destructive">{err}</p>}

                  {/* 正文：编辑 / 预览（html/svg 才有预览） */}
                  {preview && canPreview ? (
                    <iframe
                      data-testid="artifact-preview"
                      title="产出物预览"
                      sandbox="allow-scripts"
                      srcDoc={previewDoc}
                      className="min-h-[160px] w-full flex-1 rounded-xl border border-border bg-white"
                    />
                  ) : (
                    <textarea
                      data-testid="artifact-editor"
                      value={contentDraft}
                      onChange={(e) => setContentDraft(e.target.value)}
                      spellCheck={false}
                      placeholder="正文…"
                      aria-label="产出物内容"
                      className="min-h-[160px] w-full flex-1 resize-none rounded-xl border border-border bg-surface-2/50 p-3 font-mono text-[12px] leading-5 text-foreground outline-none transition focus:border-primary/50"
                    />
                  )}

                  {/* 版本记录 */}
                  <div
                    data-testid="artifact-versions"
                    className="max-h-[26%] shrink-0 overflow-y-auto rounded-xl border border-border/70 bg-surface-2/40"
                  >
                    <div className="sticky top-0 flex items-center justify-between border-b border-border/60 bg-surface-2/95 px-2.5 py-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground backdrop-blur">
                      <span>版本记录</span>
                      <span>{detail.versions?.length ?? 0}</span>
                    </div>
                    <ul className="divide-y divide-border/50">
                      {(detail.versions ?? []).map((v) => {
                        const current = v.version === detail.version;
                        return (
                          <li
                            key={v.version}
                            data-testid={`artifact-version-${v.version}`}
                            data-current={current}
                            className="flex items-center gap-2 px-2.5 py-1.5"
                          >
                            <span
                              className={cn(
                                'shrink-0 rounded-full px-1.5 py-[1px] text-[10.5px] font-medium',
                                current ? 'bg-primary/15 text-primary' : 'bg-surface-2 text-muted-foreground',
                              )}
                            >
                              v{v.version}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                              {formatWorkTime(v.createdAt)}
                              {v.note ? ` · ${v.note}` : ''}
                            </span>
                            {!current && (
                              <button
                                type="button"
                                data-testid="artifact-rollback"
                                data-version={v.version}
                                onClick={() => void rollback(v.version)}
                                disabled={busyAction === 'rollback'}
                                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-border px-2 text-[10.5px] font-medium text-foreground transition hover:bg-surface-2 disabled:opacity-50"
                              >
                                <RotateCcw className="h-2.5 w-2.5" aria-hidden />
                                回滚
                              </button>
                            )}
                            {current && <span className="shrink-0 text-[10px] font-medium text-primary">当前</span>}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </>
              )}
            </div>
          </>
        )}

        {/* 轻提示：固定在底部；聊天的 chat-flash 是 z-1500，这里让到 1600 保证在抽屉之上 */}
        {toast && (
          <div data-testid="artifact-toast" className="pointer-events-none fixed inset-x-0 bottom-6 z-[1600] flex justify-center px-6">
            <span className="animate-bb-pop rounded-full bg-foreground/90 px-3.5 py-1.5 text-[12px] font-medium text-background shadow-[0_8px_24px_-10px_hsl(var(--shadow-color)/0.55)]">
              {toast}
            </span>
          </div>
        )}
      </aside>
    </>,
    document.body,
  );
}
