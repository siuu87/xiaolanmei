import { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  Check,
  ExternalLink,
  Github,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  Star,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useOpenSourceStore } from './openSourceStore';
import type { OpenSourceKind, OpenSourceProjectDTO } from '@/lib/api/openSource';

/**
 * 工作台 → 开源：**导入过的 GitHub 内容汇总 + 自查更新**（2026-12-20 重做）。
 *
 * 数据还是原来那份「开源项目关注清单」（后端 `/api/open-source`，只读检查更新、不动本地代码），
 * 但每条多了 `kind` 分类，面板按类别分组，把「导入 / 接入过的东西」收在一处：
 *  - 已接入：代码或服务来自该仓库（如 心潮·念、Ombre-Brain、Remember-Me、小食谱、PaiVoice…）
 *  - 技能 · 提示词：装进「技能」里的 GitHub 内容（如 LoveNest《小机恋爱进修指南》）
 *  - 参考资料：备查用的仓库（菜谱数据、小说下载器、参考工具…）
 * 顶部汇总「共 N 个 · U 个有更新」，「检查更新」= 后端去 GitHub 拉每个仓库最新 release，
 * 比已知版本（seenVersion）新就标「有更新」，点「知道了」记下当前版本。
 */

const KINDS: { kind: OpenSourceKind; label: string; hint: string }[] = [
  { kind: 'imported', label: '已接入', hint: '代码 · 服务来自这里' },
  { kind: 'skill', label: '技能 · 提示词', hint: '装进「技能」的 GitHub 内容' },
  { kind: 'reference', label: '参考资料', hint: '备查 / 参考' },
];

const UNCLASSIFIED = { kind: null as null, label: '未分类', hint: '还没归类' };

/** star 数压成 1.2k 这种短写法，列表里不至于被长数字挤爆 */
function shortStars(n: number | null): string | null {
  if (n == null) return null;
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
}

/** 相对时间：3 天前 / 刚刚 */
function ago(ts: number | null): string | null {
  if (!ts) return null;
  const d = Date.now() - ts;
  if (d < 60_000) return '刚刚';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟前`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小时前`;
  if (d < 2_592_000_000) return `${Math.floor(d / 86_400_000)} 天前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

/** 下次自动检查：到点还没跑 → 马上；否则显示几月几日 */
function nextLabel(ts: number | null): string | null {
  if (!ts) return null;
  if (ts <= Date.now()) return '马上';
  const d = new Date(ts);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

const pillBtn =
  'inline-flex items-center gap-1 rounded-full border border-border/70 bg-surface-2/60 px-2 py-1 text-[11px] font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-40';

/** 一条项目：名称 / 分类 / 说明 / 版本，有更新高亮；底部「检查 / 知道了 / GitHub / 移除」 */
function ProjectRow({ p }: { p: OpenSourceProjectDTO }) {
  const refresh = useOpenSourceStore((s) => s.refresh);
  const ack = useOpenSourceStore((s) => s.ack);
  const remove = useOpenSourceStore((s) => s.remove);
  const refreshing = useOpenSourceStore((s) => s.refreshing);
  const [busy, setBusy] = useState(false);

  const stars = shortStars(p.stars);
  const releasedAt = ago(p.latestPublishedAt);

  return (
    <div
      data-testid="opensource-row"
      data-kind={p.kind ?? ''}
      data-has-update={p.hasUpdate ? '1' : '0'}
      className={cn(
        'rounded-xl border p-3 transition',
        p.hasUpdate ? 'border-primary/40 bg-primary/5' : 'border-border/70 bg-surface-2/40',
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="truncate text-[13px] font-semibold text-foreground">{p.name}</span>
        {p.hasUpdate && (
          <span
            data-testid="opensource-update-tag"
            className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary"
          >
            有更新
          </span>
        )}
        {p.language && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{p.language}</span>
        )}
        {stars && (
          <span className="flex items-center gap-0.5 text-[10px] text-muted-foreground">
            <Star className="h-3 w-3" /> {stars}
          </span>
        )}
      </div>

      {p.note && <p className="mt-1 text-[12px] leading-relaxed text-foreground/85">{p.note}</p>}
      {p.description && (
        <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-muted-foreground">{p.description}</p>
      )}

      <p className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
        {p.latestVersion ? (
          <>
            <span>{p.seenVersion ?? '—'}</span>
            {p.hasUpdate && (
              <>
                <span className="text-primary">→</span>
                <span className="text-primary">{p.latestVersion}</span>
              </>
            )}
            {!p.hasUpdate && <Package className="h-3 w-3" />}
          </>
        ) : (
          <span>还没有 release（只记录仓库）</span>
        )}
        {releasedAt && <span className="font-sans">· {releasedAt}</span>}
      </p>

      {p.checkError && <p className="mt-1 text-[11px] text-destructive">上次没查到：{p.checkError}</p>}

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={refreshing || busy}
          onClick={async () => {
            setBusy(true);
            await refresh(p.id);
            setBusy(false);
          }}
          aria-label={`检查 ${p.name} 的更新`}
          title="去 GitHub 看这个仓库有没有新 release"
          data-testid="opensource-refresh-one"
          className={pillBtn}
        >
          <RefreshCw className={cn('h-3 w-3', busy && 'animate-spin')} /> 检查
        </button>
        {p.hasUpdate && (
          <button
            type="button"
            onClick={() => void ack(p.id)}
            aria-label="知道了"
            title="记下这个版本，不再提示"
            data-testid="opensource-ack"
            className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary transition hover:bg-primary/20"
          >
            <Check className="h-3 w-3" /> 知道了
          </button>
        )}
        <a
          href={p.repoUrl}
          target="_blank"
          rel="noreferrer"
          title={`打开 ${p.name} 的仓库`}
          data-testid="opensource-link"
          className={pillBtn}
        >
          <Github className="h-3 w-3" /> GitHub <ExternalLink className="h-2.5 w-2.5" />
        </a>
        <button
          type="button"
          onClick={() => void remove(p.id)}
          aria-label="移出清单"
          title="移出清单"
          data-testid="opensource-remove"
          className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-muted-foreground transition hover:bg-muted hover:text-destructive"
        >
          <Trash2 className="h-3 w-3" /> 移除
        </button>
      </div>
    </div>
  );
}

export function OpenSourcePanel() {
  const items = useOpenSourceStore((s) => s.items);
  const summary = useOpenSourceStore((s) => s.summary);
  const loading = useOpenSourceStore((s) => s.loading);
  const refreshing = useOpenSourceStore((s) => s.refreshing);
  const error = useOpenSourceStore((s) => s.error);
  const load = useOpenSourceStore((s) => s.load);
  const add = useOpenSourceStore((s) => s.add);
  const refresh = useOpenSourceStore((s) => s.refresh);

  const [onlyUpdates, setOnlyUpdates] = useState(false);
  const [draft, setDraft] = useState('');
  const [draftKind, setDraftKind] = useState<OpenSourceKind>('reference');
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(
    () => (onlyUpdates ? items.filter((i) => i.hasUpdate) : items),
    [items, onlyUpdates],
  );

  const grouped = useMemo(() => {
    const groups = [...KINDS, UNCLASSIFIED].map((g) => ({
      ...g,
      list: shown.filter((i) => (i.kind ?? null) === g.kind),
    }));
    return groups.filter((g) => g.list.length > 0);
  }, [shown]);

  const submit = async () => {
    const url = draft.trim();
    if (!url || adding) return;
    setAdding(true);
    try {
      await add(url, undefined, draftKind);
      setDraft('');
    } catch {
      /* 失败原因由 store 的 error 显示在面板里 */
    } finally {
      setAdding(false);
    }
  };

  return (
    <div data-testid="opensource-panel" className="space-y-3">
      {/* 说明 + 汇总 + 检查更新 */}
      <div className="paper-card p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="display flex items-center gap-1.5 text-[17px] font-semibold leading-tight text-foreground">
              <Github className="h-4 w-4" /> 开源与导入
            </h2>
            <p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">
              汇总你导入 / 接入过的 GitHub 内容（已接入的代码与服务、装的技能、备查资料）。点「检查更新」让后端去 GitHub
              拉每个仓库的最新 release，比已知版本新就标红；只读检查，不改本地代码。「技能 · 提示词」分组每 15
              天会自动检查一次，有新版会推送提醒。
            </p>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span data-testid="opensource-summary" className="text-[12px] text-muted-foreground">
            共 {summary?.total ?? items.length} 个
            {summary ? ` · ${summary.updates} 个有更新` : ''}
          </span>
          <div className="flex-1" />
          {items.length > 0 && (
            <button
              type="button"
              data-testid="opensource-only-updates"
              onClick={() => setOnlyUpdates((v) => !v)}
              className={cn(
                'rounded-full px-2.5 py-1 text-[11.5px] transition',
                onlyUpdates
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:bg-muted/70',
              )}
            >
              只看有更新
            </button>
          )}
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing || items.length === 0}
            aria-label="检查更新"
            data-testid="opensource-refresh-all"
            className="flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-[11.5px] font-medium text-primary transition hover:bg-primary/20 disabled:opacity-40"
          >
            {refreshing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {refreshing ? '检查中…' : '检查更新'}
          </button>
        </div>
        {summary?.checkedAt && (
          <p className="mt-1.5 text-[11px] text-muted-foreground">上次检查：{ago(summary.checkedAt)}</p>
        )}
        {summary?.autoCheck && (
          <p
            data-testid="opensource-auto"
            className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground"
          >
            <CalendarClock className="h-3 w-3 shrink-0" />
            <span>自动检查：每 {summary.autoCheck.intervalDays} 天查一次「技能 · 提示词」</span>
            {summary.autoCheck.lastRunAt && <span>· 上次 {ago(summary.autoCheck.lastRunAt)}</span>}
            {summary.autoCheck.nextRunAt && (
              <span>· 下次 {nextLabel(summary.autoCheck.nextRunAt)}</span>
            )}
            {summary.autoCheck.lastItems.some((i) => i.hasUpdate) && (
              <span className="text-primary">· 上次查到有新版</span>
            )}
          </p>
        )}
      </div>

      {/* 添加：粘贴 GitHub 仓库 / release 地址 + 选分类 */}
      <div className="flex items-center gap-1.5">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') void submit();
          }}
          placeholder="粘贴 GitHub 仓库 / release 地址"
          aria-label="GitHub 仓库地址"
          data-testid="opensource-input"
          className="min-w-0 flex-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs outline-none placeholder:text-muted-foreground focus:border-primary focus:ring-1 focus:ring-primary"
        />
        <select
          value={draftKind}
          onChange={(e) => setDraftKind(e.target.value as OpenSourceKind)}
          aria-label="分类"
          data-testid="opensource-kind-select"
          className="shrink-0 rounded-lg border bg-background px-1.5 py-1.5 text-[11px] text-foreground outline-none focus:border-primary"
        >
          {KINDS.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => void submit()}
          disabled={adding || !draft.trim()}
          data-testid="opensource-add"
          className="flex shrink-0 items-center gap-1 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground transition disabled:opacity-50"
        >
          {adding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          添加
        </button>
      </div>

      {error && (
        <p data-testid="opensource-error" className="text-xs text-destructive">
          {error}
        </p>
      )}

      {!loading && items.length === 0 && !error && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          清单还是空的 —— 把导入过的 GitHub 仓库 / release 地址粘到上面加进来，选好分类；以后点「检查更新」就能看有没有新版。
        </p>
      )}

      {!loading && items.length > 0 && shown.length === 0 && (
        <p className="py-4 text-center text-xs text-muted-foreground">
          {onlyUpdates ? '都已是最新版本。' : '没有可显示的项目。'}
        </p>
      )}

      {loading && items.length === 0 && <p className="py-6 text-center text-xs text-muted-foreground">读取中…</p>}

      {grouped.map((g) => (
        <div key={g.kind ?? 'none'} data-testid={`opensource-group-${g.kind ?? 'none'}`} className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5 px-0.5">
            <h3 className="text-[11.5px] font-semibold uppercase tracking-wider text-muted-foreground">{g.label}</h3>
            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {g.list.length}
            </span>
            <span className="text-[10.5px] text-muted-foreground/70">{g.hint}</span>
          </div>
          {g.list.map((p) => (
            <ProjectRow key={p.id} p={p} />
          ))}
        </div>
      ))}
    </div>
  );
}
