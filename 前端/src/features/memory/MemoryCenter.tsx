/**
 * M7 记忆中心（工作台 → 记忆中心 tab）。
 *
 * 三个子页：
 * - 记忆：手动/自动提炼的长期记忆（搜索、分类/来源筛选、启停、删除、导出、导入、自动写入开关）；
 * - 定稿：写回内容（对戏 `ticket` / 小剧场 `theater`），只读+忘掉；
 * - 任务产出：最近任务与产出物，点产出物打开详情，可跳到「任务与产出」tab。
 *
 * 数据全部走真实 API（`@/lib/api/memories`、`@/lib/api/work`、`@/lib/api/settings`）。
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
} from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  ListChecks,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  deleteMemory,
  exportMemories,
  importMemories,
  listMemories,
  patchMemory,
  type MemoryCategory,
  type MemoryDTO,
  type MemoryExportItem,
} from '@/lib/api/memories';
import { getSettings, updateSettings } from '@/lib/api/settings';
import {
  artifactKindLabel,
  getWorkArtifacts,
  getWorkTasks,
  type ArtifactMeta,
  type WorkTaskDTO,
  type WorkTaskStatus,
} from '@/lib/api/work';
import { ArtifactSidebar } from '@/features/artifacts/ArtifactSidebar';

const CATEGORY_LABEL: Record<MemoryCategory, string> = {
  fact: '事实',
  event: '事件',
  relation: '关系',
  anchor: '锚点',
};
const CATEGORY_CLS: Record<MemoryCategory, string> = {
  fact: 'bg-primary/15 text-primary',
  event: 'bg-amber-400/15 text-amber-700 dark:text-amber-300',
  relation: 'bg-rose-400/15 text-rose-700 dark:text-rose-300',
  anchor: 'bg-rose-400/20 text-rose-700 dark:text-rose-200',
};
const CATEGORIES: MemoryCategory[] = ['fact', 'event', 'relation', 'anchor'];

const SOURCE_LABEL: Record<string, string> = {
  manual: '手动',
  model: '自动',
  ticket: '对戏',
  theater: '小剧场',
  project: '项目',
};
const sourceLabel = (s: string): string => SOURCE_LABEL[s] ?? (s || '未知');
const isAutoSource = (s: string) => s === 'model';

const STATUS_LABEL: Record<WorkTaskStatus, string> = {
  running: '进行中',
  paused: '已暂停',
  done: '已完成',
  cancelled: '已取消',
  failed: '失败',
};
const STATUS_CLS: Record<WorkTaskStatus, string> = {
  running: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  paused: 'bg-amber-400/15 text-amber-700 dark:text-amber-300',
  done: 'bg-primary/15 text-primary',
  cancelled: 'bg-muted text-muted-foreground',
  failed: 'bg-destructive/15 text-destructive',
};

const pad2 = (n: number) => String(n).padStart(2, '0');
const fmtDateTime = (ts: number): string => {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

const chipCls = (active: boolean) =>
  cn(
    'rounded-full px-2.5 py-1 text-[11px] transition',
    active
      ? 'bg-primary text-primary-foreground'
      : 'bg-muted/60 text-foreground/80 hover:bg-muted',
  );

const CLAMP_STYLE: CSSProperties = {
  display: '-webkit-box',
  WebkitLineClamp: 4,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
};

type SubTab = 'memory' | 'canon' | 'outputs';

export interface MemoryCenterProps {
  /** 切到「任务与产出」tab（工作台传入；缺省兜底走 ?tab=tasks） */
  onGotoTasks?: () => void;
  /** M9：初始子页（工作台从 `?sub=canon` 跳入时直接落在「定稿」子页） */
  initialSub?: SubTab;
}

const SUBTABS: { key: SubTab; label: string }[] = [
  { key: 'memory', label: '记忆' },
  { key: 'canon', label: '定稿' },
  { key: 'outputs', label: '任务产出' },
];

export function MemoryCenter({ onGotoTasks, initialSub }: MemoryCenterProps) {
  const navigate = useNavigate();
  const [subtab, setSubtab] = useState<SubTab>(initialSub ?? 'memory');
  const [toast, setToast] = useState('');
  const toastTimer = useRef<number | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 3000);
  }, []);
  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  // ============ 记忆子页 ============
  const [memories, setMemories] = useState<MemoryDTO[]>([]);
  // 默认 true：切到子页的首帧先显示加载态，避免「还没有记忆」闪现
  const [memLoading, setMemLoading] = useState(true);
  const [memErr, setMemErr] = useState('');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<'all' | MemoryCategory>('all');
  const [source, setSource] = useState<'all' | 'model' | 'manual'>('all');
  const [autoMemory, setAutoMemory] = useState<boolean | null>(null);
  const [autoSaving, setAutoSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // 搜索防抖 250ms
  useEffect(() => {
    const t = window.setTimeout(() => setQ(qInput.trim()), 250);
    return () => window.clearTimeout(t);
  }, [qInput]);

  const loadMemory = useCallback(async () => {
    setMemLoading(true);
    setMemErr('');
    try {
      // 分栏（M7 契约 §四 D）：记忆子页只放手动 / 自动提炼；对戏（ticket）、小剧场（theater）
      // 写回的定稿只在「定稿」子页出现。`all` 时显式向接口要 manual + model 两种来源；
      // 再在客户端兜一层过滤，后端若暂不支持 `sources` 参数也不会把定稿混进记忆子页。
      const wanted = source === 'all' ? ['manual', 'model'] : [source];
      const list = await listMemories({
        q: q || undefined,
        category: category === 'all' ? undefined : category,
        sources: wanted,
        sort: 'time',
      });
      setMemories(
        (Array.isArray(list) ? list : []).filter((m) => wanted.includes(m.source)),
      );
    } catch {
      setMemErr('记忆没加载出来，检查一下后端再试');
    } finally {
      setMemLoading(false);
    }
  }, [q, category, source]);

  useEffect(() => {
    if (subtab === 'memory') void loadMemory();
  }, [subtab, loadMemory]);

  // 自动写入开关初值
  useEffect(() => {
    let alive = true;
    getSettings()
      .then((s) => {
        if (alive) setAutoMemory(typeof s.autoMemory === 'boolean' ? s.autoMemory : true);
      })
      .catch(() => {
        if (alive) setAutoMemory(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const onToggleAuto = async () => {
    if (autoMemory === null || autoSaving) return;
    const prev = autoMemory;
    const next = !prev;
    setAutoMemory(next);
    setAutoSaving(true);
    try {
      await updateSettings({ autoMemory: next });
      showToast(next ? '已打开自动写入记忆' : '已关闭自动写入记忆');
    } catch {
      setAutoMemory(prev);
      showToast('自动写入开关没保存上，稍后再试');
    } finally {
      setAutoSaving(false);
    }
  };

  const onExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const data = await exportMemories();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const now = new Date();
      const name = `memories-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}.json`;
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // 延迟释放：立即 revoke 在部分浏览器里会把刚要落盘的下载掐断（与 M6 产出物导出同款）
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast(`已导出 ${data.memories?.length ?? 0} 条记忆`);
    } catch {
      showToast('导出失败，稍后再试');
    } finally {
      setExporting(false);
    }
  };

  const onImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || importing) return;
    setImporting(true);
    try {
      const text = await f.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        showToast('文件格式不对');
        return;
      }
      const raw = (parsed as { memories?: unknown } | null)?.memories;
      if (!Array.isArray(raw) || !raw.every((it) => it && typeof it === 'object')) {
        showToast('文件格式不对');
        return;
      }
      const res = await importMemories(raw as MemoryExportItem[]);
      const imported = Number(res?.imported) || 0;
      const skipped = Number(res?.skipped) || 0;
      showToast(`导入 ${imported} 条，跳过 ${skipped} 条`);
      await loadMemory();
    } catch {
      showToast('文件格式不对');
    } finally {
      setImporting(false);
    }
  };

  const onToggleMemory = async (m: MemoryDTO) => {
    try {
      await patchMemory(m.id, { active: !m.active });
      await loadMemory();
    } catch {
      showToast('没改成功，稍后再试');
    }
  };

  const onDeleteMemory = async (m: MemoryDTO) => {
    try {
      await deleteMemory(m.id);
      showToast('已忘掉 1 条');
      await loadMemory();
    } catch {
      showToast('没忘掉，稍后再试');
    }
  };

  // ============ 定稿子页 ============
  const [canon, setCanon] = useState<MemoryDTO[]>([]);
  const [canonLoading, setCanonLoading] = useState(true);
  const [canonErr, setCanonErr] = useState('');
  const [canonSource, setCanonSource] = useState<'all' | 'ticket' | 'theater'>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const loadCanon = useCallback(async () => {
    setCanonLoading(true);
    setCanonErr('');
    try {
      const list = await listMemories({ sources: ['ticket', 'theater'], sort: 'time' });
      setCanon(Array.isArray(list) ? list : []);
    } catch {
      setCanonErr('定稿记忆没加载出来，检查一下后端再试');
    } finally {
      setCanonLoading(false);
    }
  }, []);

  useEffect(() => {
    if (subtab === 'canon') void loadCanon();
  }, [subtab, loadCanon]);

  const onDeleteCanon = async (m: MemoryDTO) => {
    try {
      await deleteMemory(m.id);
      showToast('已忘掉 1 条定稿记忆');
      await loadCanon();
    } catch {
      showToast('没忘掉，稍后再试');
    }
  };

  const canonFiltered =
    canonSource === 'all' ? canon : canon.filter((m) => m.source === canonSource);

  // ============ 任务产出子页 ============
  const [tasks, setTasks] = useState<WorkTaskDTO[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactMeta[]>([]);
  const [outputsLoading, setOutputsLoading] = useState(true);
  const [outputsErr, setOutputsErr] = useState('');
  const [artifactOpen, setArtifactOpen] = useState<{ openId: string | null } | null>(null);

  const loadOutputs = useCallback(async () => {
    setOutputsLoading(true);
    setOutputsErr('');
    try {
      const [t, a] = await Promise.all([
        getWorkTasks({ limit: 20 }),
        getWorkArtifacts({ limit: 20 }),
      ]);
      setTasks(Array.isArray(t?.items) ? t.items : []);
      setArtifacts(Array.isArray(a?.items) ? a.items : []);
    } catch {
      setOutputsErr('任务与产出没加载出来，检查一下后端再试');
    } finally {
      setOutputsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (subtab === 'outputs') void loadOutputs();
  }, [subtab, loadOutputs]);

  const gotoOutputs = () => {
    if (onGotoTasks) onGotoTasks();
    else navigate('/workbench?tab=tasks');
  };

  const outputsEmpty =
    !outputsLoading && !outputsErr && tasks.length === 0 && artifacts.length === 0;

  return (
    <div className="space-y-4" data-testid="memory-center">
      {/* 子页切换 */}
      <div className="flex items-center gap-1.5" role="tablist" aria-label="记忆中心子页">
        {SUBTABS.map((s) => (
          <button
            key={s.key}
            type="button"
            role="tab"
            aria-selected={subtab === s.key}
            data-testid={`memory-subtab-${s.key}`}
            data-active={subtab === s.key ? 'true' : 'false'}
            onClick={() => setSubtab(s.key)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[13px] font-medium transition',
              subtab === s.key
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'bg-muted/60 text-foreground/75 hover:bg-muted',
            )}
          >
            {s.label}
          </button>
        ))}
      </div>

      {toast && (
        <div
          role="status"
          data-testid="memory-center-toast"
          className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-foreground"
        >
          {toast}
        </div>
      )}

      {/* ============ 记忆 ============ */}
      {subtab === 'memory' && (
        <div className="space-y-3">
          {/* 自动写入开关 */}
          <div className="flex items-center justify-between gap-3 rounded-2xl border bg-card/60 px-3.5 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">自动写入记忆</p>
              <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                关掉后聊天和对戏不再自动提炼记忆，手动记的仍然保留；已记住的不会自动忘掉。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="memory-auto-toggle"
              aria-checked={autoMemory === true}
              aria-label="自动写入记忆"
              disabled={autoMemory === null || autoSaving}
              onClick={() => void onToggleAuto()}
              className={cn(
                'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 transition disabled:opacity-60',
                autoMemory ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground',
              )}
            >
              <span className="text-[11px] font-medium">
                {autoMemory === null ? '…' : autoMemory ? '开' : '关'}
              </span>
              <span
                className={cn(
                  'flex h-5 w-9 items-center rounded-full p-0.5 transition',
                  autoMemory ? 'justify-end bg-primary' : 'justify-start bg-muted-foreground/40',
                )}
              >
                <span className="h-4 w-4 rounded-full bg-white shadow-sm" />
              </span>
            </button>
          </div>

          {/* 搜索 + 操作 */}
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                data-testid="memory-search"
                value={qInput}
                onChange={(e) => setQInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setQ(qInput.trim());
                }}
                placeholder="搜记忆内容…"
                aria-label="搜索记忆"
                className="w-full rounded-xl border bg-background py-1.5 pl-8 pr-2.5 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary"
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              data-testid="memory-export"
              disabled={exporting}
              onClick={() => void onExport()}
              className="min-h-10 shrink-0 px-2.5"
              aria-label="导出记忆"
              title="导出记忆 JSON"
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              <span className="ml-1 hidden sm:inline">导出</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              data-testid="memory-import"
              disabled={importing}
              onClick={() => fileRef.current?.click()}
              className="min-h-10 shrink-0 px-2.5"
              aria-label="导入记忆"
              title="从 JSON 导入记忆"
            >
              {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              <span className="ml-1 hidden sm:inline">导入</span>
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              data-testid="memory-import-input"
              className="hidden"
              onChange={(e) => void onImportFile(e)}
            />
          </div>

          {/* 分类 chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', ...CATEGORIES] as const).map((c) => (
              <button
                key={c}
                type="button"
                data-testid={`memory-category-${c}`}
                data-active={category === c ? 'true' : 'false'}
                onClick={() => setCategory(c)}
                className={chipCls(category === c)}
              >
                {c === 'all' ? '全部' : CATEGORY_LABEL[c]}
              </button>
            ))}
          </div>
          {/* 来源 chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: '全部来源' },
                { key: 'model', label: '自动' },
                { key: 'manual', label: '手动' },
              ] as const
            ).map((s) => (
              <button
                key={s.key}
                type="button"
                data-testid={`memory-source-${s.key}`}
                data-active={source === s.key ? 'true' : 'false'}
                onClick={() => setSource(s.key)}
                className={chipCls(source === s.key)}
              >
                {s.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadMemory()}
              aria-label="刷新记忆"
              title="刷新"
              className="ml-auto flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-accent hover:text-foreground"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', memLoading && 'animate-spin')} />
            </button>
          </div>

          {/* 列表 */}
          {memErr ? (
            <div className="flex flex-col items-center gap-2 rounded-2xl border bg-card/60 px-4 py-6 text-center">
              <AlertCircle className="h-5 w-5 text-destructive" />
              <p className="text-sm text-muted-foreground">{memErr}</p>
              <Button size="sm" variant="outline" onClick={() => void loadMemory()}>
                重试
              </Button>
            </div>
          ) : memories.length === 0 ? (
            memLoading || q || category !== 'all' || source !== 'all' ? (
              <p className="rounded-2xl border border-dashed bg-card/40 px-4 py-8 text-center text-sm text-muted-foreground">
                {memLoading ? '正在翻记忆…' : '没有找到匹配的记忆'}
              </p>
            ) : (
              /* P2-9：空态不再只有一行字——给「去聊天 / 去开船」两个入口，让新用户知道去哪里攒记忆 */
              <div
                data-testid="memory-empty"
                className="flex flex-col items-center gap-2 rounded-2xl border border-dashed bg-card/40 px-4 py-8 text-center"
              >
                <p className="text-sm text-muted-foreground">还没有记忆</p>
                <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                  聊得多了、开过船，小蓝莓会把值得记住的事留在这里。
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <Button size="sm" variant="outline" data-testid="memory-empty-goto-chat" onClick={() => navigate('/chat')}>
                    去聊天
                  </Button>
                  <Button size="sm" variant="outline" data-testid="memory-empty-goto-tickets" onClick={() => navigate('/tickets')}>
                    去开船
                  </Button>
                </div>
              </div>
            )
          ) : (
            <div className="space-y-2">
              {memories.map((m) => (
                <div
                  key={m.id}
                  data-testid={`memory-item-${m.id}`}
                  data-active={m.active ? 'true' : 'false'}
                  className={cn(
                    'rounded-2xl border bg-card/60 p-3',
                    !m.active && 'opacity-60',
                  )}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={cn(
                        'shrink-0 rounded px-1.5 py-0.5 text-[10px]',
                        CATEGORY_CLS[m.category] ?? 'bg-muted text-muted-foreground',
                      )}
                    >
                      {CATEGORY_LABEL[m.category] ?? m.category}
                    </span>
                    <span
                      className={cn(
                        'inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px]',
                        isAutoSource(m.source)
                          ? 'bg-muted text-muted-foreground'
                          : 'bg-sky-400/15 text-sky-700 dark:text-sky-300',
                      )}
                    >
                      {isAutoSource(m.source) && <Sparkles className="h-2.5 w-2.5" />}
                      {sourceLabel(m.source)}
                    </span>
                    {!m.active && (
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        已停用
                      </span>
                    )}
                    <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">
                      {fmtDateTime(m.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-6 text-foreground/90">
                    {m.content}
                  </p>
                  <div className="mt-2 flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={m.active}
                      aria-label={m.active ? '停用' : '启用'}
                      data-testid={`memory-toggle-${m.id}`}
                      onClick={() => void onToggleMemory(m)}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition',
                        m.active
                          ? 'bg-primary/15 text-primary'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {m.active ? '已启用' : '已停用'}
                    </button>
                    <button
                      type="button"
                      aria-label="忘掉"
                      title="忘掉"
                      data-testid={`memory-delete-${m.id}`}
                      onClick={() => void onDeleteMemory(m)}
                      className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ============ 定稿 ============ */}
      {subtab === 'canon' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: '全部' },
                { key: 'ticket', label: '对戏' },
                { key: 'theater', label: '小剧场' },
              ] as const
            ).map((s) => (
              <button
                key={s.key}
                type="button"
                data-testid={`memory-canon-${s.key}`}
                data-active={canonSource === s.key ? 'true' : 'false'}
                onClick={() => setCanonSource(s.key)}
                className={chipCls(canonSource === s.key)}
              >
                {s.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadCanon()}
              aria-label="刷新定稿"
              title="刷新"
              className="ml-auto rounded-lg p-1.5 text-muted-foreground transition hover:bg-accent hover:text-foreground"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', canonLoading && 'animate-spin')} />
            </button>
          </div>

          {canonErr ? (
            <div className="flex flex-col items-center gap-2 rounded-2xl border bg-card/60 px-4 py-6 text-center">
              <AlertCircle className="h-5 w-5 text-destructive" />
              <p className="text-sm text-muted-foreground">{canonErr}</p>
              <Button size="sm" variant="outline" onClick={() => void loadCanon()}>
                重试
              </Button>
            </div>
          ) : canonFiltered.length === 0 ? (
            <p className="rounded-2xl border border-dashed bg-card/40 px-4 py-8 text-center text-sm text-muted-foreground">
              {canonLoading
                ? '正在翻定稿…'
                : canon.length === 0
                  ? '还没有定稿 / 小剧场记忆'
                  : '这个来源下还没有内容'}
            </p>
          ) : (
            <div className="space-y-2">
              {canonFiltered.map((m) => {
                const open = !!expanded[m.id];
                const long = m.content.length > 90 || m.content.split('\n').length > 4;
                const srcLabel = m.source === 'ticket' ? '对戏' : m.source === 'theater' ? '小剧场' : sourceLabel(m.source);
                return (
                  <div
                    key={m.id}
                    data-testid={`memory-canon-item-${m.id}`}
                    className="rounded-2xl border bg-card/60 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={cn(
                          'shrink-0 rounded px-1.5 py-0.5 text-[10px]',
                          m.source === 'ticket'
                            ? 'bg-violet-400/15 text-violet-700 dark:text-violet-300'
                            : 'bg-amber-400/15 text-amber-700 dark:text-amber-300',
                        )}
                      >
                        {srcLabel}
                      </span>
                      <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">
                        {fmtDateTime(m.createdAt)}
                      </span>
                    </div>
                    <p
                      className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-6 text-foreground/90"
                      style={open || !long ? undefined : CLAMP_STYLE}
                    >
                      {m.content}
                    </p>
                    <div className="mt-2 flex items-center justify-end gap-1.5">
                      {long && (
                        <button
                          type="button"
                          data-testid="memory-canon-expand"
                          aria-expanded={open}
                          onClick={() => setExpanded((prev) => ({ ...prev, [m.id]: !prev[m.id] }))}
                          className="inline-flex items-center gap-0.5 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] text-foreground/80 transition hover:bg-muted"
                        >
                          {open ? (
                            <>
                              <ChevronUp className="h-3 w-3" /> 收起
                            </>
                          ) : (
                            <>
                              <ChevronDown className="h-3 w-3" /> 展开
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="忘掉"
                        title="忘掉"
                        data-testid={`memory-canon-delete-${m.id}`}
                        onClick={() => void onDeleteCanon(m)}
                        className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <p className="rounded-xl bg-muted/40 px-3 py-2 text-[11px] leading-5 text-muted-foreground">
            只有写回（开船 / 小剧场 / 定稿）的内容会进这里；自动提炼的记忆只留在「记忆」。
          </p>
        </div>
      )}

      {/* ============ 任务产出 ============ */}
      {subtab === 'outputs' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] leading-5 text-muted-foreground">
              最近 20 条任务与产出物，详情在「任务与产出」里继续看。
            </p>
            <Button
              size="sm"
              variant="outline"
              data-testid="memory-outputs-goto"
              onClick={gotoOutputs}
              className="shrink-0"
            >
              <ListChecks className="h-3.5 w-3.5" />
              <span className="ml-1">任务与产出</span>
            </Button>
          </div>

          {outputsErr ? (
            <div className="flex flex-col items-center gap-2 rounded-2xl border bg-card/60 px-4 py-6 text-center">
              <AlertCircle className="h-5 w-5 text-destructive" />
              <p className="text-sm text-muted-foreground">{outputsErr}</p>
              <Button size="sm" variant="outline" onClick={() => void loadOutputs()}>
                重试
              </Button>
            </div>
          ) : outputsEmpty ? (
            <p className="rounded-2xl border border-dashed bg-card/40 px-4 py-8 text-center text-sm text-muted-foreground">
              还没有任务与产出
            </p>
          ) : (
            <>
              {tasks.length > 0 && (
                <section className="space-y-2">
                  <div className="flex items-center gap-1.5 px-1">
                    <ListChecks className="h-3.5 w-3.5 text-primary" />
                    <h3 className="text-[13px] font-semibold text-foreground">任务</h3>
                    <span className="text-[10px] text-muted-foreground">{tasks.length} 个</span>
                  </div>
                  {tasks.map((t) => {
                    const total = t.steps?.length ?? 0;
                    const done = t.steps?.filter((s) => s.status === 'done').length ?? 0;
                    return (
                      <div
                        key={t.id}
                        data-testid={`memory-output-task-${t.id}`}
                        className="rounded-2xl border bg-card/60 p-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="min-w-0 break-words text-sm font-medium leading-5 text-foreground">
                            {t.title || '未命名任务'}
                          </p>
                          <span
                            className={cn(
                              'shrink-0 rounded px-1.5 py-0.5 text-[10px]',
                              STATUS_CLS[t.status] ?? 'bg-muted text-muted-foreground',
                            )}
                          >
                            {STATUS_LABEL[t.status] ?? t.status}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[11px] text-muted-foreground">
                          {total > 0 ? `步骤 ${done}/${total}` : '还没有步骤'}
                        </p>
                      </div>
                    );
                  })}
                </section>
              )}

              {artifacts.length > 0 && (
                <section className="space-y-2">
                  <div className="flex items-center gap-1.5 px-1">
                    <FileText className="h-3.5 w-3.5 text-primary" />
                    <h3 className="text-[13px] font-semibold text-foreground">产出物</h3>
                    <span className="text-[10px] text-muted-foreground">{artifacts.length} 个</span>
                  </div>
                  {artifacts.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      data-testid={`memory-output-artifact-${a.id}`}
                      onClick={() => setArtifactOpen({ openId: a.id })}
                      className="flex w-full items-center gap-2 rounded-2xl border bg-card/60 px-3 py-2.5 text-left transition hover:bg-accent/50"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 break-words text-sm leading-5 text-foreground">
                        {a.title || '未命名产出物'}
                      </span>
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {artifactKindLabel(a.kind)}
                      </span>
                      <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                        v{a.version}
                      </span>
                    </button>
                  ))}
                </section>
              )}

              {outputsLoading && tasks.length === 0 && artifacts.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">正在翻任务与产出…</p>
              )}
            </>
          )}
        </div>
      )}

      {/* 产出物详情抽屉（复用 M6 组件） */}
      {artifactOpen && (
        <ArtifactSidebar
          artifacts={artifacts}
          openId={artifactOpen.openId}
          onClose={() => setArtifactOpen(null)}
          onChanged={() => void loadOutputs()}
        />
      )}
    </div>
  );
}
