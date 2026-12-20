/**
 * 工作台「产出物」分区（`/workbench?tab=artifacts`）。
 *
 * 2026-12-20 第三轮：侧栏「产出物」入口并入工作台后，产出物列表不再依赖聊天页；这里自取数
 * （GET /api/work/artifacts?limit=50），全宽 max-w-md 单列卡片展示 标题 / 类型 / 版本 / 时间 / 来源：
 * - 点条目（或「预览」）打开既有全局 `ArtifactSidebar` 抽屉（预览 HTML/SVG、编辑保存、版本回滚、收进生活），
 *   抽屉导出与 props 保持不变；关闭抽屉或操作后（onChanged）刷新列表；列表为空时由抽屉展示空态；
 * - 「下载」直接取详情后按 artifactFile 规则落盘（不打开抽屉，失败用面板轻提示）；
 * - `?artifact=<id>` 深链：进入即打开对应产出物抽屉（工作台线程详情里点产出物会带这个参数过来）。
 *
 * testid：wb-artifacts-panel / wb-artifacts-refresh / wb-artifacts-loading / wb-artifacts-error /
 * wb-artifacts-empty / wb-artifacts-goto-chat / wb-artifacts-list / wb-artifact-<id> /
 * wb-artifact-preview-<id> / wb-artifact-download-<id> / wb-artifacts-toast；
 * 抽屉内仍用 `artifact-*`（artifact-sidebar / artifact-backdrop / artifact-item-<id> / artifact-close …）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ChevronRight,
  Download,
  Eye,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  Globe,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  artifactKindLabel,
  formatWorkTime,
  getWorkArtifact,
  getWorkArtifacts,
  type ArtifactKind,
  type ArtifactMeta,
} from '@/lib/api/work';
import { ArtifactSidebar } from '@/features/artifacts/ArtifactSidebar';
import { downloadArtifactContent } from '@/features/artifacts/artifactFile';

const KIND_ICON: Record<ArtifactKind, typeof FileText> = {
  doc: FileText,
  table: FileSpreadsheet,
  code: FileCode2,
  html: Globe,
  svg: FileImage,
};

const KIND_ICON_CLS: Record<ArtifactKind, string> = {
  doc: 'bg-primary/10 text-primary',
  table: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
  code: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300',
  html: 'bg-sky-500/15 text-sky-600 dark:text-sky-300',
  svg: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
};

export function ArtifactsPanel() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const focusId = searchParams.get('artifact');

  const [artifacts, setArtifacts] = useState<ArtifactMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState('');
  const [openId, setOpenId] = useState<string | null>(() => focusId);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const loadedRef = useRef(false);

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

  const load = useCallback(async (silent = false) => {
    if (!silent) {
      if (loadedRef.current) setRefreshing(true);
      else setLoading(true);
      setErr('');
    }
    try {
      const res = await getWorkArtifacts({ limit: 50 });
      setArtifacts(res.items ?? []);
      loadedRef.current = true;
      if (silent) setErr('');
    } catch (e) {
      if (!silent) setErr((e as Error).message || '产出物加载失败，请重试');
    } finally {
      if (!silent) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // `?artifact=<id>` 深链（如从线程详情点产出物）：进入即定位并打开抽屉（列表未加载完则等加载）
  useEffect(() => {
    if (focusId) setOpenId(focusId);
  }, [focusId]);

  // 深链产物不在前 50 条里：单独取详情塞进列表，保证抽屉能选中；取不到就提示并收起
  useEffect(() => {
    if (!focusId || loading || err) return;
    if (artifacts.some((a) => a.id === focusId)) return;
    let alive = true;
    getWorkArtifact(focusId)
      .then((d) => {
        if (!alive) return;
        setArtifacts((prev) => (prev.some((x) => x.id === d.id) ? prev : [d, ...prev]));
      })
      .catch(() => {
        if (!alive) return;
        setOpenId(null);
        showToast('产出物不存在或已删除');
      });
    return () => {
      alive = false;
    };
    // showToast 是非记忆化闭包，故意不放进依赖（只随 focusId/列表加载变化触发）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, loading, err, artifacts]);

  const closeSidebar = () => {
    setOpenId(null);
    if (searchParams.has('artifact')) {
      const next = new URLSearchParams(searchParams);
      next.delete('artifact');
      setSearchParams(next, { replace: true });
    }
  };

  const download = async (a: ArtifactMeta) => {
    if (downloadingId) return;
    setDownloadingId(a.id);
    try {
      const detail = await getWorkArtifact(a.id);
      const name = downloadArtifactContent({
        title: detail.title || a.title,
        kind: detail.kind,
        lang: detail.lang,
        content: detail.content,
      });
      showToast(`已导出 ${name}`);
    } catch (e) {
      showToast((e as Error).message || '下载失败，请重试');
    } finally {
      setDownloadingId(null);
    }
  };

  // 深链目标还在路上时先不挂抽屉，避免抽屉先闪一下「还没有产出物」或选错项
  const sidebarOpen = openId !== null && (!focusId || artifacts.some((a) => a.id === focusId));

  return (
    <div data-testid="wb-artifacts-panel" className="space-y-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="display flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[17px] font-semibold leading-tight text-foreground">
            <span>产出物</span>
            {!loading && !err && (
              <span className="inline-flex shrink-0 items-center rounded-full border border-border bg-surface-2/70 px-2 py-[1px] text-[10.5px] font-medium leading-4 text-muted-foreground">
                {artifacts.length}
              </span>
            )}
          </h2>
          <p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">
            任务结果、研究整理与手动保存的内容都在这里；点开可预览、编辑与版本回滚，也可以直接下载。
          </p>
        </div>
        <button
          type="button"
          data-testid="wb-artifacts-refresh"
          onClick={() => void load()}
          aria-label="刷新产出物列表"
          title="刷新"
          className="icon-btn h-8 w-8 shrink-0"
        >
          <RefreshCw className={cn('h-4 w-4', (loading || refreshing) && 'animate-spin')} />
        </button>
      </div>

      {err && (
        <div
          data-testid="wb-artifacts-error"
          className="paper-card flex items-center gap-2 px-4 py-3 text-[12.5px] text-destructive"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">{err}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="shrink-0 text-[11.5px] font-medium underline underline-offset-2"
          >
            重试
          </button>
        </div>
      )}

      {loading && artifacts.length === 0 ? (
        <div
          data-testid="wb-artifacts-loading"
          className="paper-card flex items-center justify-center gap-2 px-4 py-8 text-[12.5px] text-muted-foreground"
        >
          <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
        </div>
      ) : err && artifacts.length === 0 ? null : artifacts.length === 0 ? (
        <div data-testid="wb-artifacts-empty" className="paper-card px-4 py-8 text-center">
          <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <FileText className="h-5 w-5" aria-hidden />
          </span>
          <p className="mt-2.5 text-[13px] font-medium text-foreground">还没有产出物</p>
          <p className="mt-1 text-[11.5px] leading-5 text-muted-foreground">
            让它把结果保存成文稿、表格、代码或网页，就会出现在这里。
          </p>
          <button
            type="button"
            data-testid="wb-artifacts-goto-chat"
            onClick={() => navigate('/chat')}
            className="mt-3 inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1.5 text-[12px] font-medium text-primary-foreground transition hover:opacity-90 active:scale-95"
          >
            回聊天 <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <ul data-testid="wb-artifacts-list" className="space-y-2">
          {artifacts.map((a) => {
            const KindIcon = KIND_ICON[a.kind] ?? FileText;
            const iconCls = KIND_ICON_CLS[a.kind] ?? KIND_ICON_CLS.doc;
            const busyDl = downloadingId === a.id;
            return (
              <li key={a.id} className="paper-card flex items-center gap-1 pr-1.5 transition">
                <button
                  type="button"
                  data-testid={`wb-artifact-${a.id}`}
                  onClick={() => setOpenId(a.id)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-[inherit] px-3.5 py-3 text-left transition active:scale-[0.99]"
                >
                  <span
                    className={cn(
                      'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl',
                      iconCls,
                    )}
                  >
                    <KindIcon className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium text-foreground">
                      {a.title || '未命名产出物'}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-4 text-muted-foreground">
                      <span>
                        {artifactKindLabel(a.kind)}
                        {a.lang ? ` · ${a.lang}` : ''}
                      </span>
                      <span aria-hidden>·</span>
                      <span>v{a.version}</span>
                      <span aria-hidden>·</span>
                      <span>{formatWorkTime(a.updatedAt)}</span>
                      {a.source === 'manual' && (
                        <>
                          <span aria-hidden>·</span>
                          <span>手动</span>
                        </>
                      )}
                    </span>
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    data-testid={`wb-artifact-preview-${a.id}`}
                    onClick={() => setOpenId(a.id)}
                    aria-label={`预览 ${a.title || '产出物'}`}
                    title="预览 / 编辑"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground active:scale-95"
                  >
                    <Eye className="h-4 w-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    data-testid={`wb-artifact-download-${a.id}`}
                    disabled={busyDl}
                    onClick={() => void download(a)}
                    aria-label={`下载 ${a.title || '产出物'}`}
                    title="下载"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground active:scale-95 disabled:opacity-50"
                  >
                    {busyDl ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    ) : (
                      <Download className="h-4 w-4" aria-hidden />
                    )}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* 轻提示：与 ArtifactSidebar 的 artifact-toast 同款（z-1600，在抽屉之上） */}
      {toast && (
        <div
          data-testid="wb-artifacts-toast"
          role="status"
          className="pointer-events-none fixed inset-x-0 bottom-6 z-[1600] flex justify-center px-6"
        >
          <span className="animate-bb-pop rounded-full bg-foreground/90 px-3.5 py-1.5 text-[12px] font-medium text-background shadow-[0_8px_24px_-10px_hsl(var(--shadow-color)/0.55)]">
            {toast}
          </span>
        </div>
      )}

      {sidebarOpen && (
        <ArtifactSidebar
          artifacts={artifacts}
          openId={openId}
          onClose={closeSidebar}
          onChanged={() => void load()}
        />
      )}
    </div>
  );
}
