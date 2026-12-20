/**
 * M5 工作台（`/workbench`）。
 *
 * 八个 tab（2026-12-20 第三轮：侧栏「线程」「产出物」入口并入工作台，与「工作台」合并为 8 个分区）：
 * - 任务与产出：M6 真实数据（GET /api/work/tasks、GET /api/work/artifacts），任务卡可暂停/继续/取消/重试；
 * - 线程：自取数（GET /api/work/threads），内嵌 `<ThreadsPanel/>`：新建/停止/重试/删除工作线程，展开看步骤与来源；
 * - 产出物：自取数（GET /api/work/artifacts），内嵌 `<ArtifactsPanel/>`：列表预览/下载，点开复用全局 ArtifactSidebar；
 * - 项目空间：M6 真实数据（GET /api/work/projects），项目卡展示资料/对话/产出物计数；
 * - 记忆中心：M7 真实数据（`<MemoryCenter/>`：记忆 / 定稿 / 任务产出三子页，搜索、来源分类、自动写入开关、导出导入）；
 * - 定时任务：M8 才做实，这里只放说明与现有入口；
 * - 能力与权限：M5 真实数据——工具三档权限（自动 / 先问我 / 关闭）+ 今日调用记录。
 *
 * 真实数据走 `@/lib/api/tools` 与 `@/lib/api/work`；失败就出错误态，不假装空数据。
 * 切换 tab 用 `?tab=`（replace），从设置页/抽屉/工具架进入可直接落在 `?tab=tools`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Brain,
  Check,
  ChevronRight,
  Clock,
  FileText,
  FolderKanban,
  Github,
  Info,
  ListChecks,
  ListTree,
  Loader2,
  Plug,
  RefreshCw,
  Shield,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { cn } from '@/lib/utils';
import { toolLabel } from '@/features/chat/toolRack';
import {
  applyToolPreset,
  getToolCalls,
  getToolsCenter,
  setToolPermission,
  toolKeyOf,
  type ToolCallsDTO,
  type ToolCenterItem,
  type ToolKind,
  type ToolMode,
  type ToolPreset,
  type ToolsCenterDTO,
} from '@/lib/api/tools';
import { ArtifactSidebar } from '@/features/artifacts/ArtifactSidebar';
import { MemoryCenter } from '@/features/memory/MemoryCenter';
import { OpenSourcePanel } from '@/features/openSource/OpenSourcePanel';
import { TaskCard } from './TaskCard';
import { AutomationsPanel } from './AutomationsPanel';
import { ThreadsPanel } from './ThreadsPanel';
import { ArtifactsPanel } from './ArtifactsPanel';
import {
  artifactKindLabel,
  getWorkArtifacts,
  getWorkProjects,
  getWorkTasks,
  type ArtifactMeta,
  type ProjectDTO,
  type WorkTaskDTO,
} from '@/lib/api/work';

const TABS = [
  { key: 'tasks', label: '任务与产出', icon: ListChecks },
  { key: 'threads', label: '线程', icon: ListTree },
  { key: 'artifacts', label: '产出物', icon: FileText },
  { key: 'projects', label: '项目空间', icon: FolderKanban },
  { key: 'automations', label: '定时任务', icon: Clock },
  { key: 'memory', label: '记忆中心', icon: Brain },
  { key: 'tools', label: '能力与权限', icon: Wrench },
  { key: 'opensource', label: '开源', icon: Github },
] as const;

type TabKey = (typeof TABS)[number]['key'];
const TAB_KEYS = TABS.map((t) => t.key) as readonly string[];

const MODE_OPTIONS: { mode: ToolMode; label: string; dot: string; activeCls: string }[] = [
  {
    mode: 'auto',
    label: '自动',
    dot: 'bg-emerald-500',
    activeCls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  {
    mode: 'ask',
    label: '先问我',
    dot: 'bg-amber-500',
    activeCls: 'bg-amber-500/20 text-amber-700 dark:text-amber-300',
  },
  {
    mode: 'off',
    label: '关闭',
    dot: 'bg-rose-400',
    activeCls: 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
  },
];

const KIND_GROUPS: {
  kind: ToolKind;
  title: string;
  desc: string;
  icon: typeof Sparkles;
}[] = [
  { kind: 'builtin', title: '内置工具', desc: '记事、送礼、查资料这些 TA 自带的本事', icon: Sparkles },
  { kind: 'code', title: '编程工具', desc: '在工作区读写文件、跑命令', icon: Terminal },
  { kind: 'mcp', title: 'MCP 工具', desc: '外部插件提供的工具，在「MCP 插件」里增删', icon: Plug },
];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function fmtClock(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '--:--';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 参数 JSON → 一行可读摘要（`query: 天气 · limit: 3`） */
function argsSummary(raw: string | null): string {
  if (!raw) return '';
  try {
    const obj = JSON.parse(raw) as unknown;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return raw;
    return Object.entries(obj as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
      .join(' · ');
  } catch {
    return raw;
  }
}

function callStatusLabel(status: string): { text: string; cls: string } {
  if (status === 'success' || status === 'ok') return { text: '成功', cls: 'text-emerald-600 dark:text-emerald-400' };
  if (status === 'error') return { text: '失败', cls: 'text-rose-500 dark:text-rose-400' };
  if (status === 'denied') return { text: '已拒绝', cls: 'text-muted-foreground' };
  if (status === 'pending') return { text: '待确认', cls: 'text-amber-600 dark:text-amber-400' };
  return { text: status, cls: 'text-muted-foreground' };
}

export function WorkbenchPage() {
  const goBack = useBack();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const rawTab = searchParams.get('tab');
  const tab: TabKey = rawTab && TAB_KEYS.includes(rawTab) ? (rawTab as TabKey) : 'tasks';
  // M9：`/workbench?tab=memory&sub=canon` 直接落在记忆中心的「定稿」子页（不支持的 sub 忽略）
  const rawSub = searchParams.get('sub');
  const initialMemorySub =
    rawSub === 'memory' || rawSub === 'canon' || rawSub === 'outputs' ? rawSub : undefined;

  const selectTab = (key: TabKey) => {
    if (key === tab) return;
    const next = new URLSearchParams(searchParams);
    next.set('tab', key);
    // M9：切 tab 时清掉记忆子页参数，回记忆中心默认落在「记忆」子页
    next.delete('sub');
    setSearchParams(next, { replace: true });
  };

  // P1-2：切 tab / 深链进入（?tab=tools|memory|automations）时把当前 tab 滚到 tab 条中间，
  // 避免激活项在 390 下溢出屏外完全不可见。
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const bar = tabBarRef.current;
    if (!bar) return;
    const raf = requestAnimationFrame(() => {
      const el = bar.querySelector<HTMLElement>(`[data-tab="${tab}"]`);
      if (!el) return;
      const barRect = bar.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const target = bar.scrollLeft + (elRect.left + elRect.width / 2) - (barRect.left + barRect.width / 2);
      bar.scrollTo({ left: Math.max(0, target), behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [tab]);

  // —— 能力与权限（真实数据）——
  const [center, setCenter] = useState<ToolsCenterDTO | null>(null);
  const [centerLoading, setCenterLoading] = useState(false);
  const [centerErr, setCenterErr] = useState('');
  const [calls, setCalls] = useState<ToolCallsDTO | null>(null);
  const [callsLoading, setCallsLoading] = useState(false);
  const [callsErr, setCallsErr] = useState('');
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [permErr, setPermErr] = useState('');
  /** M9：模式预设：正在应用哪个预设 / 应用失败的提示 */
  const [presetBusy, setPresetBusy] = useState<ToolPreset | null>(null);
  const [presetErr, setPresetErr] = useState('');

  const loadCenter = useCallback(async () => {
    setCenterLoading(true);
    setCenterErr('');
    setPresetErr('');
    try {
      setCenter(await getToolsCenter());
    } catch (e) {
      setCenterErr((e as Error).message || '加载失败');
    } finally {
      setCenterLoading(false);
    }
  }, []);

  const loadCalls = useCallback(async () => {
    setCallsLoading(true);
    setCallsErr('');
    try {
      setCalls(await getToolCalls({ date: 'today', limit: 50 }));
    } catch (e) {
      setCallsErr((e as Error).message || '加载失败');
    } finally {
      setCallsLoading(false);
    }
  }, []);

  // 进「能力与权限」才拉数据；切走再回来会刷新（聊天里刚调用过工具也能看到最新记录）
  useEffect(() => {
    if (tab !== 'tools') return;
    void loadCenter();
    void loadCalls();
  }, [tab, loadCenter, loadCalls]);

  // —— 任务与产出 / 项目空间（M6 真实数据）——
  const [workTasks, setWorkTasks] = useState<WorkTaskDTO[]>([]);
  const [workArtifacts, setWorkArtifacts] = useState<ArtifactMeta[]>([]);
  const [workLoading, setWorkLoading] = useState(false);
  const [workErr, setWorkErr] = useState('');
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsErr, setProjectsErr] = useState('');
  /** 产出物抽屉：null=关闭；openId=null 默认选中第一个 */
  const [artifactOpen, setArtifactOpen] = useState<{ openId: string | null } | null>(null);
  /** 轻提示（任务暂停/继续/取消/重试失败等）：2.4s 自动消失 */
  const [workFlash, setWorkFlash] = useState<string | null>(null);
  const showWorkFlash = (msg: string) => {
    setWorkFlash(msg);
    window.setTimeout(() => setWorkFlash((cur) => (cur === msg ? null : cur)), 2400);
  };

  const loadWorks = useCallback(async () => {
    setWorkLoading(true);
    setWorkErr('');
    try {
      const [tasksRes, artifactsRes] = await Promise.all([
        getWorkTasks({ limit: 50 }),
        getWorkArtifacts({ limit: 50 }),
      ]);
      setWorkTasks(tasksRes.items ?? []);
      setWorkArtifacts(artifactsRes.items ?? []);
    } catch (e) {
      setWorkErr((e as Error).message || '加载失败');
    } finally {
      setWorkLoading(false);
    }
  }, []);

  const loadProjects = useCallback(async () => {
    setProjectsLoading(true);
    setProjectsErr('');
    try {
      const res = await getWorkProjects();
      setProjects(res.items ?? []);
    } catch (e) {
      setProjectsErr((e as Error).message || '加载失败');
    } finally {
      setProjectsLoading(false);
    }
  }, []);

  // 进 tab 才拉数据；切走再回来会刷新（聊天里刚做完的事也能看到）
  useEffect(() => {
    if (tab === 'tasks') void loadWorks();
    if (tab === 'projects') void loadProjects();
  }, [tab, loadWorks, loadProjects]);

  const grouped = useMemo(() => {
    const list = center?.tools ?? [];
    return KIND_GROUPS.map((g) => ({ ...g, items: list.filter((t) => t.kind === g.kind) })).filter(
      (g) => g.items.length > 0,
    );
  }, [center]);

  const changeMode = async (item: ToolCenterItem, mode: ToolMode) => {
    const key = toolKeyOf(item);
    // M9：应用预设期间不接受逐项改档（避免与预设批量写入互相覆盖）
    if (savingKey || presetBusy) return;
    if (item.mode === mode) return;
    setSavingKey(key);
    setPermErr('');
    setPresetErr('');
    try {
      const res = await setToolPermission(key, mode);
      setCenter((prev) => {
        if (!prev) return prev;
        const permissions = res.permissions ?? prev.permissions;
        const nextMode = permissions[key] ?? mode;
        return {
          ...prev,
          permissions,
          // M9：手动改任一权限后预设不再匹配 → 自定义（旧后端缺省也按自定义）
          preset: res.preset ?? 'custom',
          tools: prev.tools.map((t) => (toolKeyOf(t) === key ? { ...t, mode: nextMode } : t)),
        };
      });
    } catch (e) {
      setPermErr(`保存「${toolLabel(item.name)}」失败：${(e as Error).message || '请重试'}`);
    } finally {
      setSavingKey(null);
    }
  };

  /** M9：一键应用模式预设（日常 / 专注）；成功后刷新 center 并 toast，失败保留错误提示 */
  const applyPreset = async (preset: ToolPreset) => {
    if (presetBusy || savingKey) return;
    const label = preset === 'daily' ? '日常预设' : '专注预设';
    setPresetBusy(preset);
    setPresetErr('');
    setPermErr('');
    try {
      const res = await applyToolPreset(preset);
      // 先用返回值即时更新（permissions / preset / 每行 mode），再拉一次 center 保证与后端一致
      setCenter((prev) => {
        if (!prev) return prev;
        const permissions = res.permissions ?? prev.permissions;
        return {
          ...prev,
          preset: res.preset ?? preset,
          permissions,
          tools: prev.tools.map((t) => {
            const key = toolKeyOf(t);
            return { ...t, mode: permissions[key] ?? t.mode };
          }),
        };
      });
      showWorkFlash(`已应用${label}`);
      void loadCenter();
    } catch (e) {
      setPresetErr(`应用${label}失败：${(e as Error).message || '请重试'}`);
    } finally {
      setPresetBusy(null);
    }
  };

  /** M9：当前预设（旧后端缺 preset 时按「自定义」兜底） */
  const activePreset: ToolPreset | 'custom' = center?.preset ?? 'custom';
  const presetLabel =
    activePreset === 'daily' ? '日常预设' : activePreset === 'focus' ? '专注预设' : '自定义';

  const summary = calls?.summary;
  const callList = calls?.calls ?? [];

  return (
    <div
      data-testid="workbench-page"
      data-tab={tab}
      className="relative min-h-full bg-page-bg pb-14 text-foreground"
    >
      <div aria-hidden className="page-wash pointer-events-none absolute inset-x-0 top-0 h-52" />

      {/* 顶栏：内容与正文同宽居中（P2-5：桌面 1440 不再贴左）；tab 条窄屏可横向滑动 */}
      <header className="page-topbar sticky top-0 z-20 border-b">
          <div className="rail-inset mx-auto w-full max-w-md px-4">
          <div className="relative flex items-center gap-2.5 pb-2.5 pt-3">
            <button
              type="button"
              data-testid="workbench-back"
              onClick={goBack}
              aria-label="返回"
              className="icon-btn h-8 w-8 shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="eyebrow mb-0.5 leading-none">Workbench</span>
              <h1 className="display truncate text-[22px] font-semibold leading-tight tracking-tight text-foreground">
                工作台
              </h1>
            </div>
            <span className="chip shrink-0 !text-[10px]">任务 · 产出 · 能力</span>
          </div>

            {/* 八个 tab：窄屏可横向滑动；P1-2 激活项自动滚入视野 */}
          <div
            ref={tabBarRef}
            role="tablist"
            aria-label="工作台分区"
            className="scrollbar-none rail-bleed relative -mx-4 flex gap-1.5 overflow-x-auto px-4 pb-2.5"
          >
            {TABS.map((t) => {
              const active = tab === t.key;
              const Icon = t.icon;
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  id={`wb-tab-${t.key}`}
                  aria-controls="wb-panel"
                  aria-selected={active}
                  data-testid={`workbench-tab-${t.key}`}
                  data-tab={t.key}
                  onClick={() => selectTab(t.key)}
                  className={cn(
                    'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition',
                    active
                      ? 'border-primary/40 bg-primary/10 text-foreground shadow-sm'
                      : 'border-transparent bg-surface-2/70 text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Icon className={cn('h-3.5 w-3.5', active ? 'text-primary' : 'opacity-70')} />
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <div
        role="tabpanel"
        id="wb-panel"
        aria-labelledby={`wb-tab-${tab}`}
        data-testid="workbench-panel"
        data-tab={tab}
        className="relative mx-auto w-full max-w-md px-4 pt-4"
      >
        {/* ============ 任务与产出（M6 真实数据） ============ */}
        {tab === 'tasks' && (
          <div data-testid="wb-tasks-panel" className="space-y-3">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="display text-[17px] font-semibold leading-tight text-foreground">任务与产出</h2>
                <p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">
                  在聊天里让 TA 替你办事，任务卡和产出物会出现在这里。
                </p>
              </div>
              <button
                type="button"
                data-testid="wb-tasks-refresh"
                onClick={() => void loadWorks()}
                aria-label="刷新任务与产出"
                title="刷新"
                className="icon-btn h-8 w-8 shrink-0"
              >
                <RefreshCw className={cn('h-4 w-4', workLoading && 'animate-spin')} />
              </button>
            </div>

            {workErr && (
              <div
                data-testid="wb-tasks-error"
                className="paper-card flex items-center gap-2 px-4 py-3 text-[12.5px] text-destructive"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1">{workErr}</span>
              </div>
            )}

            {workLoading && workTasks.length === 0 && workArtifacts.length === 0 ? (
              <div
                data-testid="wb-tasks-loading"
                className="paper-card flex items-center justify-center gap-2 px-4 py-8 text-[12.5px] text-muted-foreground"
              >
                <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
              </div>
            ) : workTasks.length === 0 && workArtifacts.length === 0 ? (
              <div data-testid="wb-tasks-empty" className="paper-card px-4 py-8 text-center">
                <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
                  <ListChecks className="h-5 w-5" />
                </span>
                <p className="mt-2.5 text-[13px] font-medium text-foreground">还没有任务与产出 · 去聊天里让它帮你做事</p>
                <p className="mt-1 text-[11.5px] leading-5 text-muted-foreground">
                  打开专注模式，让它把一件事拆成几步做完；结果会保存成产出物。
                </p>
                <button
                  type="button"
                  data-testid="workbench-goto-chat"
                  onClick={() => navigate('/chat')}
                  className="mt-3 inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1.5 text-[12px] font-medium text-primary-foreground transition hover:opacity-90 active:scale-95"
                >
                  回聊天 <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <>
                {workTasks.length > 0 && (
                  <div data-testid="wb-tasks-list" className="space-y-0.5">
                    {workTasks.map((t) => (
                      <TaskCard
                        key={t.id}
                        task={t}
                        mode="workbench"
                        testIdPrefix="wb-"
                        artifacts={workArtifacts.filter((a) => a.taskId === t.id)}
                        onUpdated={(next) => {
                          setWorkTasks((prev) => prev.map((x) => (x.id === next.id ? next : x)));
                          void loadWorks();
                        }}
                        onError={(msg) => {
                          setWorkErr(msg);
                          showWorkFlash(msg);
                        }}
                        onArtifactOpen={(aid) => setArtifactOpen({ openId: aid })}
                      />
                    ))}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center gap-2 px-0.5">
                    <h3 className="text-[12.5px] font-semibold text-foreground">产出物</h3>
                    <span className="text-[11px] text-muted-foreground">{workArtifacts.length}</span>
                  </div>
                  {workArtifacts.length === 0 ? (
                    <p
                      data-testid="wb-artifacts-empty"
                      className="paper-card px-4 py-5 text-center text-[12px] text-muted-foreground"
                    >
                      还没有产出物
                    </p>
                  ) : (
                    <div data-testid="wb-artifacts-list" className="space-y-2">
                      {workArtifacts.map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          data-testid={`wb-artifact-${a.id}`}
                          onClick={() => setArtifactOpen({ openId: a.id })}
                          className="paper-card flex w-full items-center gap-2.5 px-3.5 py-3 text-left transition active:scale-[0.99]"
                        >
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                            <FileText className="h-4 w-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13.5px] font-medium text-foreground">
                              {a.title || '未命名产出物'}
                            </span>
                            <span className="mt-0.5 block text-[11px] text-muted-foreground">
                              {artifactKindLabel(a.kind)} · v{a.version}
                              {a.lang ? ` · ${a.lang}` : ''}
                              {a.source === 'manual' ? ' · 手动' : ''}
                            </span>
                          </span>
                          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* ============ 线程（2026-12-20 并入：自取数 + 内嵌 ThreadsContent） ============ */}
        {tab === 'threads' && <ThreadsPanel />}

        {/* ============ 产出物（2026-12-20 并入：自取数 + 复用全局 ArtifactSidebar） ============ */}
        {tab === 'artifacts' && <ArtifactsPanel />}

        {/* ============ 项目空间（M6 真实数据） ============ */}
        {tab === 'projects' && (
          <div data-testid="wb-projects-panel" className="space-y-3">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="display text-[17px] font-semibold leading-tight text-foreground">项目空间</h2>
                <p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">
                  一个项目 = 资料 + 对话 + 产出物；聊天时只检索当前项目的资料，并带上项目指令。
                </p>
              </div>
              <button
                type="button"
                data-testid="wb-projects-refresh"
                onClick={() => void loadProjects()}
                aria-label="刷新项目空间"
                title="刷新"
                className="icon-btn h-8 w-8 shrink-0"
              >
                <RefreshCw className={cn('h-4 w-4', projectsLoading && 'animate-spin')} />
              </button>
            </div>

            {projectsErr && (
              <div
                data-testid="wb-projects-error"
                className="paper-card flex items-center gap-2 px-4 py-3 text-[12.5px] text-destructive"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1">{projectsErr}</span>
              </div>
            )}

            {projectsLoading && projects.length === 0 ? (
              <div
                data-testid="wb-projects-loading"
                className="paper-card flex items-center justify-center gap-2 px-4 py-8 text-[12.5px] text-muted-foreground"
              >
                <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
              </div>
            ) : projects.length === 0 ? (
              <div data-testid="wb-projects-empty" className="paper-card px-4 py-8 text-center">
                <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-600 dark:text-sky-300">
                  <FolderKanban className="h-5 w-5" />
                </span>
                <p className="mt-2.5 text-[13px] font-medium text-foreground">还没有项目</p>
                <p className="mt-1 text-[11.5px] leading-5 text-muted-foreground">
                  新建一个项目，把资料、对话和产出物收在一起。
                </p>
                <button
                  type="button"
                  data-testid="workbench-goto-projects"
                  onClick={() => navigate('/projects')}
                  className="mt-3 inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1.5 text-[12px] font-medium text-primary-foreground transition hover:opacity-90 active:scale-95"
                >
                  去项目管理 <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <>
                <div data-testid="wb-projects-list" className="space-y-2.5">
                  {projects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      data-testid={`wb-project-${p.id}`}
                      onClick={() => navigate(`/projects/${p.id}`)}
                      className="paper-card block w-full p-4 text-left transition active:scale-[0.99]"
                    >
                      <span className="flex items-start gap-3">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-600 dark:text-sky-300">
                          <FolderKanban className="h-5 w-5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14.5px] font-semibold text-foreground">{p.name}</span>
                          {p.description && (
                            <span className="mt-1 line-clamp-2 block text-[12px] leading-5 text-muted-foreground">
                              {p.description}
                            </span>
                          )}
                          <span className="mt-1.5 line-clamp-2 block text-[11.5px] leading-5 text-muted-foreground">
                            <span className="font-medium text-foreground/70">指令</span> ·{' '}
                            {p.instructions?.trim() ? p.instructions.trim() : '还没写项目指令'}
                          </span>
                          <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                            <span>资料 {p.documentCount}</span>
                            <span aria-hidden>·</span>
                            <span>对话 {p.conversationCount}</span>
                            <span aria-hidden>·</span>
                            <span>产出物 {p.artifactCount}</span>
                          </span>
                        </span>
                      </span>
                      <span className="mt-3 flex w-full items-center justify-center gap-1 rounded-xl border border-border/70 bg-surface-2/60 py-2 text-[12.5px] font-medium text-foreground">
                        打开项目 <ChevronRight className="h-3.5 w-3.5" />
                      </span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  data-testid="workbench-goto-projects"
                  onClick={() => navigate('/projects')}
                  className="flex w-full items-center justify-center gap-1 rounded-xl border border-dashed border-border px-3 py-2.5 text-[12px] text-muted-foreground transition hover:bg-surface-2 hover:text-foreground"
                >
                  去项目管理 · 新建 / 编辑资料 <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        )}

        {/* ============ 定时任务（M8：真实数据，AutomationsPanel 自拉取 / 新建编辑 / 启停 / 立即运行 / 删除） ============ */}
        {tab === 'automations' && <AutomationsPanel />}

        {/* ============ 记忆中心（M7：记忆 / 定稿 / 任务产出） ============ */}
        {tab === 'memory' && (
          <div className="space-y-3">
            <div className="px-1">
              <h2 className="display text-[15px] font-semibold text-foreground">记忆中心</h2>
              <p className="mt-0.5 text-[11px] leading-5 text-muted-foreground">
                记忆 / 定稿 / 任务产出分开放
              </p>
            </div>
            <MemoryCenter onGotoTasks={() => selectTab('tasks')} initialSub={initialMemorySub} />
          </div>
        )}

        {/* ============ 能力与权限（真实） ============ */}
        {tab === 'tools' && (
          <div className="space-y-5">
            {/* P2-6：相关入口提到工具清单之前（原「More」在 47 个工具 + 调用记录之后，要滚 7.5 屏） */}
            <section data-testid="wb-tools-links">
              <div className="mb-1.5 flex items-center gap-2 px-1">
                <span className="eyebrow leading-none">相关入口</span>
                <span className="h-px flex-1 bg-border/70" aria-hidden />
              </div>
              <div className="paper-card divide-y divide-border/55 overflow-hidden !rounded-2xl">
                <button
                  type="button"
                  data-testid="workbench-link-mcp"
                  onClick={() => navigate('/mcp')}
                  className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left transition active:bg-muted/60"
                >
                  <Plug className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-medium text-foreground">MCP 插件</span>
                    <span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">
                      增删 MCP 服务器、测试工具、看允许列表
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </button>
                {/* P2-6：原「技能」与「记忆与技能」两个重复入口合并为一行（都进设置的「记忆与技能」） */}
                <button
                  type="button"
                  data-testid="workbench-link-skills"
                  onClick={() => navigate('/settings?open=memory-skills')}
                  className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left transition active:bg-muted/60"
                >
                  <Sparkles className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-medium text-foreground">技能与记忆</span>
                    <span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">
                      在设置里管理 TA 的长期记忆与聊天时可触发的技能
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </button>
                {/* 2026-12-19 打磨二轮：调用记录入口提到工具清单之前（原要滚约 7.7 屏） */}
                <button
                  type="button"
                  data-testid="workbench-link-calls"
                  onClick={() =>
                    document.getElementById('wb-calls')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  }
                  className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left transition active:bg-muted/60"
                >
                  <Clock className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-medium text-foreground">调用记录</span>
                    <span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">
                      看 TA 今天调用了哪些工具、成功还是失败
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </button>
              </div>
            </section>

            {/* 能力与权限：工具三档权限 */}
            <section>
              <div className="mb-2 flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2">
                  <Shield className="h-4 w-4 text-primary" />
                  <h2 className="display text-[15px] font-semibold text-foreground">能力与权限</h2>
                  {center && (
                    <span className="chip !px-2 !py-0.5 !text-[10px]">{center.tools.length} 个工具</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void loadCenter()}
                  disabled={centerLoading}
                  aria-label="刷新工具清单"
                  className="icon-btn h-7 w-7"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', centerLoading && 'animate-spin')} />
                </button>
              </div>
              <p className="mb-2.5 px-1 text-[12px] leading-5 text-muted-foreground">
                每一档对 TA 都一样：<span className="text-foreground">自动</span> 直接执行；
                <span className="text-foreground">先问我</span> 执行前弹确认条等你点允许；
                <span className="text-foreground">关闭</span> 的工具 TA 根本看不到。
              </p>

              {/* M9：模式预设——一键切「日常 / 专注」；手动改任一权限后变「自定义」 */}
              <div data-testid="tool-presets" className="paper-card mb-2.5 px-3.5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <span className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                    <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden />
                    模式预设
                  </span>
                  <span
                    data-testid="tool-preset-active"
                    data-preset={activePreset}
                    className="rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px] leading-none text-muted-foreground"
                  >
                    当前：{presetLabel}
                  </span>
                </div>
                <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
                  日常：陪伴/生活工具开，工作/任务工具关；专注：工作/任务/检索工具开，主动生活类关；手机控制两个预设都关；记忆增删/改界面保持先问我。
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="tool-preset-daily"
                    disabled={presetBusy !== null || savingKey !== null}
                    onClick={() => void applyPreset('daily')}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-medium transition active:scale-[0.98] disabled:opacity-55',
                      activePreset === 'daily'
                        ? 'border-primary/40 bg-primary/10 text-primary'
                        : 'border-border bg-surface text-foreground hover:border-primary/40',
                    )}
                  >
                    {presetBusy === 'daily' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                    应用日常预设
                  </button>
                  <button
                    type="button"
                    data-testid="tool-preset-focus"
                    disabled={presetBusy !== null || savingKey !== null}
                    onClick={() => void applyPreset('focus')}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-medium transition active:scale-[0.98] disabled:opacity-55',
                      activePreset === 'focus'
                        ? 'border-primary/40 bg-primary/10 text-primary'
                        : 'border-border bg-surface text-foreground hover:border-primary/40',
                    )}
                  >
                    {presetBusy === 'focus' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                    应用专注预设
                  </button>
                </div>
                {presetErr && (
                  <p
                    data-testid="tool-preset-error"
                    role="alert"
                    className="mt-2 flex items-start gap-1.5 rounded-xl border border-rose-500/25 bg-rose-500/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-rose-600 dark:text-rose-300"
                  >
                    <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1">{presetErr}</span>
                  </p>
                )}
              </div>

              {permErr && (
                <div
                  data-testid="tool-perm-error"
                  role="alert"
                  className="mb-2.5 flex items-start gap-2 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[12px] leading-5 text-rose-600 dark:text-rose-300"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1">{permErr}</span>
                </div>
              )}

              {centerLoading && !center && (
                <div
                  data-testid="tool-perms-state"
                  data-state="loading"
                  className="paper-card flex items-center gap-2 px-4 py-5 text-[13px] text-muted-foreground"
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  正在加载工具清单…
                </div>
              )}

              {!centerLoading && centerErr && !center && (
                <div
                  data-testid="tool-perms-state"
                  data-state="error"
                  className="paper-card flex flex-col items-start gap-2 px-4 py-4"
                >
                  <p className="flex items-start gap-2 text-[12.5px] leading-5 text-rose-600 dark:text-rose-300">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    工具清单加载失败：{centerErr}
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadCenter()}
                    className="rounded-full bg-primary/10 px-3 py-1 text-[12px] font-medium text-primary"
                  >
                    重试
                  </button>
                </div>
              )}

              {center && (
                <div className="space-y-3.5">
                  {grouped.map((g) => {
                    const GIcon = g.icon;
                    return (
                      <div key={g.kind}>
                        <div className="mb-1.5 flex items-baseline gap-2 px-1">
                          <span className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
                            <GIcon className="h-3.5 w-3.5 text-muted-foreground" />
                            {g.title}
                          </span>
                          <span className="text-[11px] text-muted-foreground">{g.desc}</span>
                        </div>
                        <div className="paper-card divide-y divide-border/55 overflow-hidden !rounded-2xl">
                          {g.items.map((item) => {
                            const key = toolKeyOf(item);
                            const saving = savingKey === key;
                            return (
                              <div
                                key={key}
                                data-testid="tool-perm-row"
                                data-tool-key={key}
                                data-tool-name={item.name}
                                data-kind={item.kind}
                                data-mode={item.mode}
                                className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center sm:gap-3"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                    <span className="text-[14px] font-medium leading-tight text-foreground">
                                      {toolLabel(item.name)}
                                    </span>
                                    <span className="font-mono text-[10.5px] leading-none text-muted-foreground/80">
                                      {item.name}
                                    </span>
                                    {item.kind === 'mcp' && item.serverName && (
                                      <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] leading-none text-primary">
                                        {item.serverName}
                                      </span>
                                    )}
                                    {saving && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
                                  </div>
                                  {item.description && (
                                    <p className="mt-1 line-clamp-2 text-[12px] leading-5 text-muted-foreground">
                                      {item.description}
                                    </p>
                                  )}
                                </div>
                                <div
                                  role="group"
                                  aria-label={`${toolLabel(item.name)} 权限`}
                                  className="flex shrink-0 items-center gap-0.5 self-start rounded-xl bg-surface-2 p-0.5 sm:self-center"
                                >
                                  {MODE_OPTIONS.map((opt) => {
                                    const active = item.mode === opt.mode;
                                    return (
                                      <button
                                        key={opt.mode}
                                        type="button"
                                        data-testid="tool-perm-btn"
                                        data-tool-key={key}
                                        data-mode={opt.mode}
                                        aria-pressed={active}
                                        disabled={savingKey !== null || presetBusy !== null}
                                        onClick={() => void changeMode(item, opt.mode)}
                                        className={cn(
                                          'flex items-center gap-1 rounded-[10px] px-2 py-1.5 text-[11.5px] font-medium leading-none transition disabled:opacity-60',
                                          active
                                            ? cn('shadow-sm', opt.activeCls)
                                            : 'text-muted-foreground hover:text-foreground',
                                        )}
                                      >
                                        <span
                                          className={cn(
                                            'h-1.5 w-1.5 rounded-full',
                                            active ? opt.dot : 'bg-muted-foreground/35',
                                          )}
                                          aria-hidden
                                        />
                                        {opt.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                  {grouped.length === 0 && (
                    <div
                      data-testid="tool-perms-state"
                      data-state="empty"
                      className="paper-card px-4 py-6 text-center text-[12.5px] text-muted-foreground"
                    >
                      暂时没有任何可用工具。
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 今日调用记录（入口在 top 的 wb-tools-links 里，点「调用记录」平滑滚到这里） */}
            <section id="wb-calls">
              <div className="mb-2 flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-primary" />
                  <h2 className="display text-[15px] font-semibold text-foreground">调用记录</h2>
                  <span className="text-[11px] text-muted-foreground">今天 · 最近 50 条</span>
                </div>
                <button
                  type="button"
                  data-testid="tool-calls-refresh"
                  onClick={() => void loadCalls()}
                  disabled={callsLoading}
                  className="flex items-center gap-1 rounded-full border border-border/70 bg-surface px-2.5 py-1 text-[11.5px] font-medium text-muted-foreground transition hover:text-foreground disabled:opacity-60"
                >
                  <RefreshCw className={cn('h-3 w-3', callsLoading && 'animate-spin')} />
                  刷新
                </button>
              </div>

              {/* 摘要 */}
              <div
                data-testid="tool-call-summary"
                data-state={callsErr ? 'error' : callsLoading && !summary ? 'loading' : 'ready'}
                className="paper-card mb-2.5 !rounded-2xl px-3.5 py-3"
              >
                {summary ? (
                  <>
                    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] font-medium text-foreground">
                      <span>
                        今日调用 <span className="tabular-nums text-primary">{summary.total}</span>
                      </span>
                      <span className="text-muted-foreground/60">·</span>
                      <span>
                        成功{' '}
                        <span className="tabular-nums text-emerald-600 dark:text-emerald-400">
                          {summary.success}
                        </span>
                      </span>
                      <span className="text-muted-foreground/60">·</span>
                      <span>
                        失败{' '}
                        <span
                          className={cn(
                            'tabular-nums',
                            summary.error > 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-muted-foreground',
                          )}
                        >
                          {summary.error}
                        </span>
                      </span>
                    </p>
                    {summary.byTool.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {summary.byTool.map((b) => (
                          <span
                            key={`${b.kind}-${b.toolName}`}
                            className="chip !gap-1 !px-2 !py-0.5 !text-[11px]"
                            title={`${b.toolName}：共 ${b.count} 次，成功 ${b.success}，失败 ${b.error}`}
                          >
                            {toolLabel(b.toolName)}
                            <span className="tabular-nums text-foreground">×{b.count}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                ) : callsLoading ? (
                  <p className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    正在加载调用记录…
                  </p>
                ) : callsErr ? (
                  <p className="flex items-start gap-2 text-[12.5px] leading-5 text-rose-600 dark:text-rose-300">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    调用记录加载失败：{callsErr}
                  </p>
                ) : (
                  <p className="text-[12.5px] text-muted-foreground">今天还没有工具调用。</p>
                )}
              </div>

              {/* 记录列表 */}
              <div data-testid="tool-calls-list" className="paper-card divide-y divide-border/55 overflow-hidden !rounded-2xl">
                {callsErr && !calls && (
                  <p className="px-4 py-4 text-[12.5px] text-muted-foreground">
                    调用记录暂时拉不到，稍后点右上角「刷新」再试。
                  </p>
                )}
                {!callsErr && calls && callList.length === 0 && (
                  <p className="flex items-center gap-2 px-4 py-5 text-[12.5px] text-muted-foreground">
                    <Info className="h-3.5 w-3.5 shrink-0" />
                    今天还没有工具调用。在聊天里让 TA 用一次工具，这里就会出现记录。
                  </p>
                )}
                {callsLoading && !calls && (
                  <p className="flex items-center gap-2 px-4 py-5 text-[12.5px] text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    正在加载调用记录…
                  </p>
                )}
                {callList.map((c) => {
                  const st = callStatusLabel(c.status);
                  const args = argsSummary(c.arguments);
                  const resultText =
                    c.status !== 'success' && c.status !== 'ok' && c.result ? c.result : '';
                  return (
                    <div
                      key={c.id}
                      data-testid="tool-call-row"
                      data-tool={c.toolName}
                      data-kind={c.kind}
                      data-status={c.status}
                      className="flex items-start gap-2.5 px-3.5 py-2.5"
                    >
                      <span className="mt-[2px] w-9 shrink-0 text-[11px] tabular-nums leading-[18px] text-muted-foreground">
                        {fmtClock(c.createdAt)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="text-[13px] font-medium leading-[18px] text-foreground">
                            {toolLabel(c.toolName)}
                          </span>
                          <span className="font-mono text-[10.5px] leading-none text-muted-foreground/80">
                            {c.toolName}
                          </span>
                          <span className={cn('text-[11px] font-medium leading-[18px]', st.cls)}>
                            {st.text}
                          </span>
                          {typeof c.latencyMs === 'number' && (
                            <span className="text-[11px] tabular-nums leading-[18px] text-muted-foreground/80">
                              {c.latencyMs}ms
                            </span>
                          )}
                        </div>
                        {args && (
                          <p
                            className="mt-0.5 truncate text-[11.5px] leading-5 text-muted-foreground"
                            title={args}
                          >
                            {args}
                          </p>
                        )}
                        {resultText && (
                          <p
                            className="mt-0.5 line-clamp-1 text-[11.5px] leading-5 text-rose-600/90 dark:text-rose-300/90"
                            title={resultText}
                          >
                            {resultText}
                          </p>
                        )}
                      </div>
                      {c.status === 'success' && (
                        <Check className="mt-[3px] h-3.5 w-3.5 shrink-0 text-emerald-500/80" aria-hidden />
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

          </div>
        )}

        {/* ============ 开源与导入（GitHub 内容汇总 + 自查更新） ============ */}
        {tab === 'opensource' && <OpenSourcePanel />}
      </div>

      {/* M6 产出物抽屉：全局 artifacts 列表；保存/回滚后刷新 */}
      {artifactOpen && (
        <ArtifactSidebar
          artifacts={workArtifacts}
          openId={artifactOpen.openId}
          onClose={() => setArtifactOpen(null)}
          onChanged={() => {
            void loadWorks();
          }}
        />
      )}

      {/* 轻提示：与 ChatPage 的 chat-flash / 抽屉的 artifact-toast 同风格 */}
      {workFlash && (
        <div data-testid="wb-toast" className="pointer-events-none fixed inset-x-0 bottom-6 z-[1600] flex justify-center px-6">
          <span className="animate-bb-pop rounded-full bg-foreground/90 px-3.5 py-1.5 text-[12px] font-medium text-background shadow-[0_8px_24px_-10px_hsl(var(--shadow-color)/0.55)]">
            {workFlash}
          </span>
        </div>
      )}
    </div>
  );
}
