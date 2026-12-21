import { useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Trash2, ChevronUp, ChevronDown, ChartColumn, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import {
  listStyleRules,
  createStyleRule,
  patchStyleRule,
  deleteStyleRule,
  STYLE_POSITIONS,
  POSITION_LABEL,
  STYLE_DEPTH_ROLES,
  INJECT_AT_LABEL,
  DEPTH_ROLE_LABEL,
  DEFAULT_DEPTH,
  DEFAULT_PRIORITY,
  DEPTH_MIN,
  DEPTH_MAX,
  type StyleRuleDTO,
  type StylePosition,
  type StyleInjectAt,
  type StyleDepthRole,
} from '@/lib/api/styleRules';
import {
  summarizeWorldbookUsage,
  worldbookUsageWarnings,
  formatWorldbookCharsWithUnit,
  WORLDBOOK_DEPTH_MAX_ENTRIES,
  WORLDBOOK_DEPTH_MAX_CHARS,
} from '@/lib/worldbookUsage';
import { WorldbookImport } from './WorldbookImport';

/**
 * 世界书条目面板（原「语言风格条目」）：右上角 + 新增、可上下调序、
 * 每条带启用开关与插入位置（前 / 中 / 后）。
 *
 * 位置的含义由后端 `buildSystemPrompt()` 决定（见 `routes/prompts.ts`）：
 * 前 = 角色设定整块之前，中 = 插在模块序列正中，后 = 整块之后。
 *
 * **分模块（2026-11-19 用户定）**：每条条目可归到一个 `module`（展示分组），
 * 面板按模块分节展示，上移/下移在**组内**进行。`module` 只影响资料页归组，
 * 注入顺序仍由后端按 position + sortOrder 决定，这里不动注入逻辑。
 */

const SHORT: Record<StylePosition, string> = { before: '前', middle: '中', after: '后' };

/** 空模块的显示名 */
const DEFAULT_MODULE = '默认';

function asPosition(v: string): StylePosition {
  return (STYLE_POSITIONS as string[]).includes(v) ? (v as StylePosition) : 'after';
}

/** 旧后端 / 旧数据没有新字段时的兜底（默认 prompt / 4 / system / 100） */
function asInjectAt(v: unknown): StyleInjectAt {
  return v === 'depth' ? 'depth' : 'prompt';
}

function asDepthRole(v: unknown): StyleDepthRole {
  return v === 'user' || v === 'assistant' ? v : 'system';
}

function clampDepth(v: unknown): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return DEFAULT_DEPTH;
  return Math.min(DEPTH_MAX, Math.max(DEPTH_MIN, n));
}

function asPriority(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : DEFAULT_PRIORITY;
}

interface FormState {
  name: string;
  content: string;
  position: StylePosition;
  enabled: boolean;
  module: string;
  keys: string;
  constant: boolean;
  caseSensitive: boolean;
  scanDepth: number;
  injectAt: StyleInjectAt;
  depth: number;
  depthRole: StyleDepthRole;
  priority: number;
}

const EMPTY_FORM: FormState = {
  name: '',
  content: '',
  position: 'after',
  enabled: true,
  module: '',
  keys: '',
  constant: false,
  caseSensitive: false,
  scanDepth: 6,
  injectAt: 'prompt',
  depth: DEFAULT_DEPTH,
  depthRole: 'system',
  priority: DEFAULT_PRIORITY,
};

const inputCls =
  'w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary';

/** 按模块分组：保留各条目当前 sortOrder，组内按 sortOrder 升序。空 module 归「默认」。 */
function groupByModule(rules: StyleRuleDTO[]): { label: string; items: StyleRuleDTO[] }[] {
  const sorted = [...rules].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  const order: string[] = [];
  const map = new Map<string, StyleRuleDTO[]>();
  for (const r of sorted) {
    const label = r.module.trim() || DEFAULT_MODULE;
    if (!map.has(label)) {
      map.set(label, []);
      order.push(label);
    }
    map.get(label)!.push(r);
  }
  return order.map((label) => ({ label, items: map.get(label)! }));
}

/**
 * 重排 sortOrder：把分组后的扁平顺序写回，保证每组条目在 sortOrder 上连续、
 * 不与其它组撞序（上移/下移只交换组内两条，新增/删除后调这个归位）。
 */
async function normalizeOrder(rules: StyleRuleDTO[]) {
  const groups = groupByModule(rules);
  const flat = groups.flatMap((g) => g.items);
  await Promise.all(flat.map((r, i) => patchStyleRule(r.id, { sortOrder: i * 10 })));
}

export function StyleRulesPanel() {
  const [rules, setRules] = useState<StyleRuleDTO[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null); // 'new' = 新建
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      setRules(await listStyleRules());
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const groups = useMemo(() => groupByModule(rules), [rules]);

  // R9-D 用量条 / 警告：只依赖 rules 引用；在表单里打字（form 状态变化）不会触发重算。
  // 口径与后端一致（只算已启用；常驻 = constant 或关键词为空；@深度 每轮 8 条 / 6000 字）。
  const usage = useMemo(() => summarizeWorldbookUsage(rules), [rules]);
  const usageWarnings = useMemo(() => worldbookUsageWarnings(usage), [usage]);

  /** 已有模块名（去重、去掉空），给新增/编辑时做输入建议 */
  const moduleOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of rules) if (r.module.trim()) set.add(r.module.trim());
    return [...set].sort((a, b) => a.localeCompare(b, 'zh'));
  }, [rules]);

  const startCreate = () => {
    setForm(EMPTY_FORM);
    setEditingId('new');
  };
  const startEdit = (r: StyleRuleDTO) => {
    setForm({
      name: r.name,
      content: r.content,
      position: asPosition(r.position),
      enabled: r.enabled,
      module: r.module,
      keys: r.keys,
      constant: r.constant,
      caseSensitive: r.caseSensitive,
      scanDepth: r.scanDepth,
      injectAt: asInjectAt(r.injectAt),
      depth: clampDepth(r.depth),
      depthRole: asDepthRole(r.depthRole),
      priority: asPriority(r.priority),
    });
    setEditingId(r.id);
  };
  const cancelEdit = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
  };

  const save = async () => {
    const name = form.name.trim();
    const content = form.content.trim();
    if (!name || !content) return;
    setBusy(true);
    const payload = {
      name,
      content,
      position: form.position,
      enabled: form.enabled,
      module: form.module.trim(),
      keys: form.keys,
      constant: form.constant,
      caseSensitive: form.caseSensitive,
      scanDepth: form.scanDepth,
      injectAt: form.injectAt,
      depth: clampDepth(form.depth),
      depthRole: form.depthRole,
      priority: asPriority(form.priority),
    };
    try {
      if (editingId === 'new') {
        // 序号取**全量**最大值，别用当前列表（列表可能被过滤/为空）
        const max = rules.reduce((m, r) => Math.max(m, r.sortOrder), 0);
        await createStyleRule({ ...payload, sortOrder: max + 10 });
      } else if (editingId) {
        await patchStyleRule(editingId, payload);
      }
      await load();
      await normalizeOrder(await listStyleRules());
      await load();
      setEditingId(null);
      setForm(EMPTY_FORM);
    } catch (e) {
      console.error(e);
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (r: StyleRuleDTO) => {
    try {
      await patchStyleRule(r.id, { enabled: !r.enabled });
      await load();
    } catch (e) {
      console.error(e);
    }
  };

  /** 整组开 / 关：世界书按模块分组后，一次把这一组全打开或全关掉 */
  const toggleGroup = async (group: StyleRuleDTO[], enabled: boolean) => {
    try {
      await Promise.all(group.map((r) => patchStyleRule(r.id, { enabled })));
      await load();
    } catch (e) {
      console.error(e);
    }
  };

  const remove = async (r: StyleRuleDTO) => {
    try {
      await deleteStyleRule(r.id);
      const rest = await listStyleRules();
      await normalizeOrder(rest);
      await load();
    } catch (e) {
      console.error(e);
    }
  };

  /** 组内上移/下移：交换相邻两条的 sortOrder */
  const move = async (group: StyleRuleDTO[], r: StyleRuleDTO, dir: -1 | 1) => {
    const idx = group.findIndex((x) => x.id === r.id);
    const target = idx + dir;
    if (target < 0 || target >= group.length) return;
    const a = group[idx];
    const b = group[target];
    try {
      await Promise.all([
        patchStyleRule(a.id, { sortOrder: b.sortOrder }),
        patchStyleRule(b.id, { sortOrder: a.sortOrder }),
      ]);
      await load();
    } catch (e) {
      console.error(e);
    }
  };

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  return (
    <div className="space-y-4" data-testid="style-rules-panel">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <CardTitle>世界书条目</CardTitle>
              <CardDescription>
                加一条世界设定或说话方式：插进系统提示词（前 / 中 / 后），或按深度插进聊天记录
              </CardDescription>
            </div>
            <Button size="sm" onClick={startCreate} data-testid="style-add">
              <Plus className="h-4 w-4" /> 新增
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* R9-D 用量条 + 提醒：只统计已启用条目；数字口径与后端注入预算一致 */}
          {rules.length > 0 && (
            <div className="min-w-0 space-y-2">
              <div
                data-testid="worldbook-usage"
                title={`按 1 字 ≈ 1 token 粗估：系统提示词全部生效、关键词全部命中、深度条目全部选中时，每轮上限约 ${usage.tokenEstimate.toLocaleString('en-US')} token（仅估算，不是精确 tokenizer）`}
                className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
              >
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground">
                  <ChartColumn className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                  本页用量
                </span>
                <span className="min-w-0 break-words">
                  已启用 <span className="font-semibold tabular-nums text-foreground">{usage.enabled}</span> 条
                  {usage.enabled < usage.total ? (
                    <span className="tabular-nums">（共 {usage.total} 条）</span>
                  ) : null}
                </span>
                {usage.enabled === 0 ? (
                  <span className="min-w-0 break-words">· 当前没有启用的条目，每轮不会带入任何世界书内容</span>
                ) : (
                  <>
                    <span className="min-w-0 break-words">
                      · 系统提示词约{' '}
                      <span className="font-medium tabular-nums text-foreground">
                        {formatWorldbookCharsWithUnit(usage.systemChars)}
                      </span>
                      （常驻 <span className="tabular-nums">{formatWorldbookCharsWithUnit(usage.alwaysChars)}</span> / 关键词{' '}
                      <span className="tabular-nums">{formatWorldbookCharsWithUnit(usage.keywordChars)}</span>，共{' '}
                      {usage.systemCount} 条）
                    </span>
                    <span className="min-w-0 break-words">
                      · 深度 <span className="font-medium tabular-nums text-foreground">{usage.depthCount}</span> 条{' '}
                      <span className="tabular-nums">{formatWorldbookCharsWithUnit(usage.depthChars)}</span>
                      {usage.depthCount > 0
                        ? `（每轮最多 ${WORLDBOOK_DEPTH_MAX_ENTRIES} 条 / ${WORLDBOOK_DEPTH_MAX_CHARS.toLocaleString('en-US')} 字）`
                        : ''}
                    </span>
                    <span className="min-w-0 break-words">
                      · 满命中上限约{' '}
                      <span className="tabular-nums">{formatWorldbookCharsWithUnit(usage.tokenEstimate)}</span>（≈ token 粗估）
                    </span>
                  </>
                )}
              </div>
              {usageWarnings.length > 0 && (
                <div
                  data-testid="worldbook-usage-warn"
                  role="status"
                  className="flex min-w-0 items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11.5px] leading-relaxed text-amber-800 dark:text-amber-200"
                >
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <ul className="min-w-0 flex-1 list-disc space-y-1 pl-4 marker:text-amber-600/70 dark:marker:text-amber-300/70">
                    {usageWarnings.map((w) => (
                      <li key={w.kind} className="break-words">
                        {w.text}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          {rules.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              还没有条目，点「新增」加第一条吧。
            </p>
          ) : (
            groups.map((g) => (
              <div key={g.label} data-testid={`style-group-${g.label}`}>
                <div className="mb-2 flex items-center gap-2">
                  <span className="text-sm font-medium">{g.label}</span>
                  <span className="text-xs text-muted-foreground">
                    {g.items.filter((x) => x.enabled).length}/{g.items.length} 开
                  </span>
                  <div className="ml-auto flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => void toggleGroup(g.items, true)}
                      className="rounded-full bg-primary/10 px-2 py-0.5 text-primary active:scale-95"
                    >
                      全开
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleGroup(g.items, false)}
                      className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground active:scale-95"
                    >
                      全关
                    </button>
                  </div>
                </div>
                <div className="space-y-2">
                  {g.items.map((r, i) => {
                    const injectAt = asInjectAt(r.injectAt);
                    const depth = clampDepth(r.depth);
                    const depthRole = asDepthRole(r.depthRole);
                    const priority = asPriority(r.priority);
                    const pos = asPosition(r.position);
                    return (
                    <div
                      key={r.id}
                      data-testid={`style-row-${i}`}
                      data-position={pos}
                      data-inject-at={injectAt}
                      data-depth={depth}
                      data-depth-role={depthRole}
                      data-priority={priority}
                      className={cn('flex items-center gap-2 rounded-lg border p-3', !r.enabled && 'opacity-60')}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="truncate text-sm font-medium">{r.name}</span>
                          {injectAt === 'depth' ? (
                            <span
                              data-testid={`style-row-${i}-depth`}
                              data-depth={depth}
                              data-depth-role={depthRole}
                              className="shrink-0 rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] text-indigo-600"
                            >
                              深度 {depth} · {DEPTH_ROLE_LABEL[depthRole]}角色
                            </span>
                          ) : (
                            <span
                              data-testid={`style-row-${i}-position`}
                              className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                            >
                              {SHORT[pos]} · {POSITION_LABEL[pos].split(' · ')[1]}
                            </span>
                          )}
                          <span
                            data-testid={`style-row-${i}-priority`}
                            className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                          >
                            优先级 {priority}
                          </span>
                          {r.constant ? (
                            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600">
                              常驻
                            </span>
                          ) : r.keys.trim() ? (
                            <span className="max-w-[9rem] shrink-0 truncate rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-600">
                              🔑 {r.keys}
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">{r.content}</p>
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => void move(g.items, r, -1)}
                          disabled={i === 0}
                          aria-label="上移"
                          className="rounded p-1 text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-30"
                        >
                          <ChevronUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void move(g.items, r, 1)}
                          disabled={i === g.items.length - 1}
                          aria-label="下移"
                          className="rounded p-1 text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-30"
                        >
                          <ChevronDown className="h-4 w-4" />
                        </button>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={r.enabled}
                        aria-label={r.enabled ? `关闭「${r.name}」` : `开启「${r.name}」`}
                        title={r.enabled ? '已启用，点一下关闭' : '已关闭，点一下启用'}
                        data-testid={`style-toggle-${i}`}
                        onClick={() => toggle(r)}
                        className={cn(
                          'relative h-6 w-11 shrink-0 rounded-full transition',
                          r.enabled ? 'bg-primary' : 'bg-muted',
                        )}
                      >
                        <span
                          className={cn(
                            'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all',
                            r.enabled ? 'left-[22px]' : 'left-0.5',
                          )}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(r)}
                        aria-label="编辑"
                        className="shrink-0 rounded p-1 text-muted-foreground transition hover:bg-accent hover:text-foreground"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(r)}
                        aria-label="删除"
                        className="shrink-0 rounded p-1 text-muted-foreground transition hover:bg-accent hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <WorldbookImport onDone={() => void load()} />

      {editingId && (
        <Card>
          <CardHeader>
            <CardTitle>{editingId === 'new' ? '新增条目' : '编辑条目'}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <label className="mb-1 block text-sm font-medium">名称</label>
              <input
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                placeholder="如 多用短句 / 少用感叹号"
                data-testid="style-name"
                className={inputCls}
              />
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium">模块（分组，可选）</label>
              <input
                value={form.module}
                onChange={(e) => set('module', e.target.value)}
                placeholder="如 背景设定 / 说话方式，留空=默认"
                list="style-module-options"
                data-testid="style-module"
                className={inputCls}
              />
              <datalist id="style-module-options">
                {moduleOptions.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              <p className="mt-1 text-xs text-muted-foreground">同模块的条目在资料页归到一组，上移/下移只在组内生效。</p>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium">触发关键词（可选）</label>
              <input
                value={form.keys}
                onChange={(e) => set('keys', e.target.value)}
                placeholder="如 特遣署, 白起, 恋与（逗号分隔）"
                data-testid="style-keys"
                className={inputCls}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                留空 = 每次都注入；填了关键词就只在最近几条聊天命中时注入（网上世界书的做法）。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.constant}
                  onChange={(e) => set('constant', e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                常驻（不看关键词）
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.caseSensitive}
                  onChange={(e) => set('caseSensitive', e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                关键词区分大小写
              </label>
              <label className="flex items-center gap-2 text-sm">
                扫描最近
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={form.scanDepth}
                  onChange={(e) => set('scanDepth', Number(e.target.value) || 6)}
                  className="w-16 rounded-md border bg-background px-2 py-1 text-sm outline-none focus:border-primary"
                />
                条
              </label>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium">注入位置</label>
              <select
                value={form.injectAt}
                onChange={(e) => set('injectAt', asInjectAt(e.target.value))}
                data-testid="srule-inject-at"
                className={inputCls}
              >
                <option value="prompt">{INJECT_AT_LABEL.prompt}</option>
                <option value="depth">{INJECT_AT_LABEL.depth}</option>
              </select>
              <p className="mt-1 text-xs text-muted-foreground">
                {form.injectAt === 'prompt'
                  ? '拼进系统提示词（system），再按下面「插入位置」的前 / 中 / 后插进角色设定。'
                  : '命中关键词时按深度插进聊天记录（对话消息），不再拼进系统提示词；下面「插入位置」的前 / 中 / 后不生效。'}
              </p>
            </div>

            {form.injectAt === 'prompt' && (
              <div>
                <label className="mb-1 block text-sm font-medium">插入位置</label>
                <div className="flex flex-col gap-1.5" data-testid="style-positions">
                  {STYLE_POSITIONS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => set('position', p)}
                      aria-pressed={form.position === p}
                      data-testid={`style-position-${p}`}
                      className={cn(
                        'rounded-lg px-3 py-1.5 text-left text-sm transition',
                        form.position === p
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted/60 text-foreground/80 hover:bg-muted',
                      )}
                    >
                      {POSITION_LABEL[p]}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div
              data-testid="srule-depth-fields"
              data-active={form.injectAt === 'depth'}
              className={cn(
                'space-y-3 rounded-xl border p-3 transition',
                form.injectAt === 'depth' ? 'bg-muted/30' : 'bg-muted/10 opacity-70',
              )}
            >
              <div className="flex flex-wrap items-start gap-3">
                <div>
                  <label className="mb-1 block text-sm font-medium">深度</label>
                  <input
                    type="number"
                    min={DEPTH_MIN}
                    max={DEPTH_MAX}
                    step={1}
                    value={form.depth}
                    disabled={form.injectAt !== 'depth'}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => set('depth', e.target.value === '' ? DEPTH_MIN : clampDepth(Number(e.target.value)))}
                    data-testid="srule-depth"
                    className="w-24 rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60"
                  />
                  <p className="mt-1 max-w-[15rem] text-xs leading-relaxed text-muted-foreground">
                    0–20：0 = 最后一条之后，1 = 最后一条之前，4 = 倒数第 4 条之前；越大越靠前。
                  </p>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium">角色</label>
                  <select
                    value={form.depthRole}
                    disabled={form.injectAt !== 'depth'}
                    onChange={(e) => set('depthRole', asDepthRole(e.target.value))}
                    data-testid="srule-depth-role"
                    className="w-28 rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {STYLE_DEPTH_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {DEPTH_ROLE_LABEL[role]}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    注入消息以谁的身份出现（系统 / 用户 / 助手）。
                  </p>
                </div>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                只有「注入位置」选「聊天记录中（按深度）」时这组才生效；系统提示词模式不看深度和角色。
              </p>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium">优先级</label>
              <input
                type="number"
                step={1}
                value={form.priority}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => set('priority', e.target.value === '' ? 0 : asPriority(Number(e.target.value)))}
                data-testid="srule-priority"
                className="w-24 rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary"
              />
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                数字越大越先（默认 100）；深度注入按优先级从高到低挑（最多 8 条、总长 ≤ 6000 字）；系统提示词注入仍按位置与排序。
              </p>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium">内容</label>
              <textarea
                value={form.content}
                onChange={(e) => set('content', e.target.value)}
                rows={4}
                placeholder="写这条世界设定，会按上面的位置插进 system 提示词…"
                data-testid="style-content"
                className={cn(inputCls, 'resize-y')}
              />
            </div>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => set('enabled', e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              启用（注入对话）
            </label>

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={cancelEdit}>
                取消
              </Button>
              <Button
                onClick={() => void save()}
                disabled={busy || !form.name.trim() || !form.content.trim()}
                data-testid="style-save"
              >
                保存
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
