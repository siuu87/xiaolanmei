import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Cpu,
  FolderKanban,
  KeyRound,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { PageShell } from '@/components/PageShell';
import { getTokenStats, type TokenStats } from '@/lib/api/token';
import { getBillingBalance, type BillingBalance } from '@/lib/api/billing';
import { useStationStore } from '@/stores/stationStore';
import { CNY_PER_USD, EMPTY_STATS, fmtCny } from '@/features/home/StationPicker';
import { SettingsPage } from '@/features/settings/SettingsPage';

const fmtTokens = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n);

/**
 * 工作室（/studio）：
 * 把原来散在「我的 → 设置」里的 Token、模型、API、识图、项目、记忆与技能
 * 收到一个地方。上半部分是今天/累计的用量概览，下半部分直接复用设置台，
 * 不再让「我的」承担系统配置。
 */
export function StudioPage() {
  const navigate = useNavigate();
  const stations = useStationStore((s) => s.stations);
  const loadStations = useStationStore((s) => s.load);
  const [stats, setStats] = useState<TokenStats>(EMPTY_STATS);
  const [balance, setBalance] = useState<BillingBalance | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = () => {
    setRefreshing(true);
    void Promise.all([
      getTokenStats(0).then(setStats).catch(() => {}),
      getBillingBalance().then(setBalance).catch(() => {}),
    ]).finally(() => setRefreshing(false));
  };

  useEffect(() => {
    void loadStations();
  }, [loadStations]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const t = stats.totals;
  const cost = t.cost * CNY_PER_USD;
  const enabled = stations.filter((s) => s.enabled);
  const models = enabled.reduce((n, s) => n + s.models.length, 0);

  /** 最近 7 天用量，按日期补齐空格子。 */
  const last7 = useMemo(() => {
    const byDate = new Map(stats.byDay.map((d) => [d.date.slice(0, 10), d]));
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - (6 - i));
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
      const hit = byDate.get(key);
      return { key, label: `${d.getMonth() + 1}/${d.getDate()}`, total: hit?.total ?? 0, calls: hit?.calls ?? 0 };
    });
  }, [stats.byDay]);
  const weekMax = Math.max(...last7.map((d) => d.total), 1);
  const weekTotal = last7.reduce((n, d) => n + d.total, 0);

  /** 花费最高的 3 个模型，直接在工作台里看，不用再进明细。 */
  const topModels = useMemo(
    () => [...stats.byModel].sort((a, b) => b.cost - a.cost).slice(0, 3),
    [stats.byModel]
  );
  const topDenom = Math.max(topModels[0]?.cost ?? 0, 1);

  return (
    <PageShell
      title="工作室"
      eyebrow="STUDIO"
      testId="studio-page"
      right={
        <button
          type="button"
          onClick={load}
          aria-label="刷新用量"
          title="刷新用量"
          className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition hover:bg-surface-2"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      }
      bodyClassName="px-0 pb-8 pt-0"
    >
      <div className="px-4">
        <section className="paper-card overflow-hidden rounded-[24px] p-4">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">TODAY / TOTAL</p>
              <p className="mt-1 font-serif text-[22px] leading-tight text-foreground">
                {fmtTokens(t.total)} <span className="text-[11px] font-sans text-muted-foreground">tokens</span>
              </p>
            </div>
            <span className="rounded-full bg-chat-pill px-2.5 py-1 text-[10px] text-chat-meta">
              {t.calls} 次调用
            </span>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2">
            <Metric label="花费" value={fmtCny(cost)} />
            <Metric label="余额" value={balance?.available ? fmtCny(balance.balance) : '—'} />
            <Metric label="可用模型" value={String(models)} />
          </div>
          <button
            type="button"
            onClick={() => navigate('/token')}
            className="mt-4 flex w-full items-center justify-between rounded-xl bg-chat-pill px-3 py-2 text-left text-[11.5px] text-chat-pill-fg transition active:scale-[0.99]"
          >
            <span>查看 Token 明细</span>
            <span className="text-chat-meta">按站子 / 模型 →</span>
          </button>
        </section>

        <section className="paper-card mt-3 rounded-[20px] p-4" data-testid="studio-week">
          <div className="flex items-end justify-between">
            <div>
              <p className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">LAST 7 DAYS</p>
              <p className="mt-1 font-serif text-[16px] text-foreground">近七天用量</p>
            </div>
            <p className="text-right text-[10px] text-muted-foreground">
              <span className="block text-[15px] font-medium tabular-nums text-foreground">{fmtTokens(weekTotal)}</span>
              合计 tokens
            </p>
          </div>
          <div className="mt-4 flex h-16 items-end gap-1.5">
            {last7.map((d) => (
              <div key={d.key} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
                <div
                  className={`flex h-12 w-full items-end overflow-hidden rounded-t-[5px] ${
                    d.total > 0 ? 'bg-surface-2/70' : 'bg-surface-2/25'
                  }`}
                >
                  <div
                    className="w-full rounded-t-[5px] bg-primary/75 transition-all duration-500"
                    style={{ height: `${Math.max(d.total > 0 ? 8 : 0, (d.total / weekMax) * 100)}%` }}
                    title={`${d.label} · ${d.total} tokens · ${d.calls} 次`}
                  />
                </div>
                <span className="truncate text-[8.5px] tabular-nums text-muted-foreground">{d.label}</span>
              </div>
            ))}
          </div>
        </section>

        {topModels.length > 0 && (
          <section className="paper-card mt-3 rounded-[20px] p-4" data-testid="studio-top-models">
            <div className="flex items-center justify-between">
              <p className="font-serif text-[15px] text-foreground">最常用的模型</p>
              <button
                type="button"
                onClick={() => navigate('/token')}
                className="text-[10px] text-muted-foreground transition hover:text-foreground"
              >
                全部 →
              </button>
            </div>
            <div className="mt-3 space-y-3">
              {topModels.map((m) => {
                const pct = Math.min(100, (m.cost / topDenom) * 100);
                return (
                  <div key={`${m.stationName}-${m.model}`}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 flex-1 truncate text-[11.5px] text-foreground/85">
                        {m.model.replace(/^\[[^\]]+\]/, '')}
                      </span>
                      <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                        {fmtCny(m.cost * CNY_PER_USD)} · {m.calls} 次
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
                      <div className="h-full rounded-full bg-primary/60" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <StudioLink
            icon={<KeyRound className="h-4 w-4" />}
            title="模型与 API"
            subtitle={`${enabled.length} 个站子 · ${models} 个模型`}
            onClick={() => navigate('/settings')}
          />
          <StudioLink
            icon={<FolderKanban className="h-4 w-4" />}
            title="项目知识库"
            subtitle="按项目隔离资料"
            onClick={() => navigate('/projects')}
          />
        </div>

        <section className="mt-5">
          <div className="mb-2 flex items-end justify-between px-1">
            <div>
              <p className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">SYSTEM</p>
              <h2 className="mt-1 font-serif text-[17px] text-foreground">设置台</h2>
            </div>
            <span className="text-[10px] text-muted-foreground">模型 · 记忆 · 技能 · 数据</span>
          </div>
          <SettingsPage embedded hideAbout />
        </section>

        <p className="mt-6 flex items-center justify-center gap-1.5 text-[10px] text-muted-foreground/60">
          <Cpu className="h-3 w-3" /> 木星 · STUDIO
          <Sparkles className="h-3 w-3" />
        </p>
      </div>
    </PageShell>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-surface-2/70 px-2.5 py-2">
      <p className="text-[9.5px] text-muted-foreground">{label}</p>
      <p className="mt-1 truncate text-[14px] font-medium tabular-nums text-foreground">{value}</p>
    </div>
  );
}

function StudioLink({
  icon,
  title,
  subtitle,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="paper-card flex min-h-[76px] flex-col items-start justify-between rounded-[18px] p-3 text-left transition active:scale-[0.99]"
    >
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-chat-pill text-chat-pill-fg">
        {icon}
      </span>
      <span className="mt-2 block text-[12.5px] font-medium text-foreground">{title}</span>
      <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">{subtitle}</span>
    </button>
  );
}
