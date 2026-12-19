import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowLeft, ChevronLeft, ChevronRight, Plus, Wallet } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import { useLifeStore, money, nowTime, todayKey } from './lifeStore';

const CATEGORIES = ['餐饮', '交通', '购物', '医疗', '居住', '娱乐', '其他'];

function monthKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(key: string): string {
  const [y, m] = key.split('-').map(Number);
  return `${y} 年 ${m} 月`;
}

function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split('-').map(Number);
  return monthKey(new Date(y, m - 1 + delta, 1));
}

function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const w = new Date(y, m - 1, d).getDay();
  return `${m} 月 ${d} 日 · 周${'日一二三四五六'[w]}`;
}

/** 账本：月度收支 + 明细。数据仍走 life_records，时间线 / 此刻不再另存。 */
export function LedgerPage() {
  const goBack = useBack();
  const records = useLifeStore((s) => s.records);
  const loaded = useLifeStore((s) => s.loaded);
  const load = useLifeStore((s) => s.load);
  const add = useLifeStore((s) => s.add);
  const patch = useLifeStore((s) => s.patch);

  const [month, setMonth] = useState(monthKey());
  const [open, setOpen] = useState(false);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState('');
  const [busyBudget, setBusyBudget] = useState(false);
  const [err, setErr] = useState('');
  const [amount, setAmount] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('餐饮');
  const [income, setIncome] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const ledger = useMemo(
    () => records.filter((r) => r.kind === 'ledger' && r.date.startsWith(month)),
    [records, month],
  );
  const expense = ledger.filter((r) => r.status !== 'income').reduce((s, r) => s + Math.abs(r.amount ?? 0), 0);
  const incomeSum = ledger.filter((r) => r.status === 'income').reduce((s, r) => s + Math.abs(r.amount ?? 0), 0);
  const net = incomeSum - expense;
  const budgetRec = records.find((r) => r.kind === 'budget' && r.date.startsWith(month));
  const budget = Math.abs(budgetRec?.amount ?? 0);
  const budgetPct = budget > 0 ? Math.min(100, Math.round((expense / budget) * 100)) : 0;

  const saveBudget = async () => {
    const n = Number(budgetDraft);
    if (!Number.isFinite(n) || n <= 0 || busyBudget) return;
    setBusyBudget(true);
    setErr('');
    try {
      if (budgetRec) {
        const ok = await patch(budgetRec.id, { amount: n });
        if (!ok) throw new Error('预算保存失败，已恢复原值');
      } else {
        await add(
          { kind: 'budget', title: `${monthLabel(month)}预算`, amount: n, date: `${month}-01`, category: '预算' },
          { strict: true },
        );
      }
      setBudgetOpen(false);
      setBudgetDraft('');
    } catch {
      setErr('预算保存失败，请检查网络后重试');
    } finally {
      setBusyBudget(false);
    }
  };

  const groups = useMemo(() => {
    const map = new Map<string, typeof ledger>();
    for (const r of [...ledger].sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))) {
      const list = map.get(r.date) ?? [];
      list.push(r);
      map.set(r.date, list);
    }
    return Array.from(map.entries());
  }, [ledger]);

  const save = async () => {
    const n = Number(amount);
    if (!title.trim() || !Number.isFinite(n) || n <= 0 || busy) return;
    setBusy(true);
    setErr('');
    try {
      await add({
        kind: 'ledger',
        title: title.trim(),
        amount: n,
        category,
        status: income ? 'income' : 'expense',
        date: todayKey(),
        time: nowTime(),
      }, { strict: true });
      setTitle('');
      setAmount('');
      setOpen(false);
    } catch {
      setErr('这一笔记账没有保存成功，请检查网络后重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="ledger-page" className="relative min-h-full pb-8">
      <header className="rail-inset rail-inset-full sticky top-0 z-20 flex items-center gap-3 bg-[var(--page-bg)]/90 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))] backdrop-blur-xl">
        <button
          type="button"
          aria-label="返回"
          onClick={goBack}
          className="flex h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-background/70"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">LEDGER</p>
          <h1 className="text-[22px] font-semibold tracking-tight">账本</h1>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex h-9 items-center gap-1 rounded-full bg-foreground px-3 text-[10.5px] text-background"
        >
          <Plus className="h-3.5 w-3.5" /> 记一笔
        </button>
      </header>

      <div className="px-4">
        <div className="paper-card overflow-hidden">
          <div className="flex items-center justify-between border-b border-border/45 px-4 py-2.5">
            <button type="button" aria-label="上个月" onClick={() => setMonth(shiftMonth(month, -1))} className="p-1">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="text-[12px] font-medium tracking-wide">{monthLabel(month)}</span>
            <button type="button" aria-label="下个月" onClick={() => setMonth(shiftMonth(month, 1))} className="p-1">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-3 divide-x divide-border/40 px-1 py-4 text-center">
            <div>
              <p className="text-[9px] tracking-[0.14em] text-muted-foreground">支出</p>
              <p className="mt-1 text-[15px] font-semibold tabular-nums">{money(expense)}</p>
            </div>
            <div>
              <p className="text-[9px] tracking-[0.14em] text-muted-foreground">收入</p>
              <p className="mt-1 text-[15px] font-semibold tabular-nums">{money(incomeSum)}</p>
            </div>
            <div>
              <p className="text-[9px] tracking-[0.14em] text-muted-foreground">结余</p>
              <p className={`mt-1 text-[15px] font-semibold tabular-nums ${net < 0 ? 'text-rose-500' : ''}`}>
                {net < 0 ? '-' : ''}
                {money(Math.abs(net))}
              </p>
            </div>
          </div>
        </div>

        <div className="mt-3 rounded-2xl border border-border/50 bg-background/55 px-3.5 py-3">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium">本月预算</span>
            {budget > 0 ? (
              <span className="text-[10px] text-muted-foreground">
                {money(expense)} / {money(budget)} · {budgetPct}%
              </span>
            ) : (
              <span className="text-[10px] text-muted-foreground">还没设</span>
            )}
            <button
              type="button"
              onClick={() => {
                setBudgetDraft(budget > 0 ? String(budget) : '');
                setBudgetOpen((v) => !v);
              }}
              className="ml-auto rounded-full border border-border/60 px-2.5 py-1 text-[9.5px] text-muted-foreground"
            >
              {budget > 0 ? '改预算' : '设预算'}
            </button>
          </div>
          {budget > 0 && (
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-foreground/[0.06]">
              <div
                className={`h-full rounded-full transition-all ${expense > budget ? 'bg-rose-500' : 'bg-foreground/65'}`}
                style={{ width: `${budgetPct}%` }}
              />
            </div>
          )}
          {budgetOpen && (
            <div className="mt-2 flex items-center gap-2">
              <span className="text-[13px]">¥</span>
              <input
                value={budgetDraft}
                onChange={(e) => setBudgetDraft(e.target.value)}
                inputMode="decimal"
                placeholder="本月预算"
                className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/50"
              />
              <button
                type="button"
                disabled={busyBudget || !Number(budgetDraft)}
                onClick={() => void saveBudget()}
                className="rounded-full bg-foreground px-3 py-1.5 text-[10px] text-background disabled:opacity-30"
              >
                {busyBudget ? '保存中' : '保存'}
              </button>
            </div>
          )}
          {err && (
            <p className="mt-2 flex items-center gap-1.5 text-[10.5px] text-rose-500">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" /> {err}
            </p>
          )}
        </div>

        {open && (
          <div className="mt-3 rounded-2xl border border-border/60 bg-background/60 p-3.5">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setIncome(false)}
                className={`flex-1 rounded-full py-1.5 text-[11px] ${!income ? 'bg-foreground text-background' : 'bg-foreground/[0.05] text-muted-foreground'}`}
              >
                支出
              </button>
              <button
                type="button"
                onClick={() => setIncome(true)}
                className={`flex-1 rounded-full py-1.5 text-[11px] ${income ? 'bg-foreground text-background' : 'bg-foreground/[0.05] text-muted-foreground'}`}
              >
                收入
              </button>
            </div>
            <div className="mt-2 flex items-baseline gap-1 border-b border-border/55 pb-2">
              <span className="text-[18px]">¥</span>
              <input
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="decimal"
                placeholder="0.00"
                className="w-full bg-transparent text-[26px] font-semibold tabular-nums outline-none placeholder:text-muted-foreground/35"
              />
            </div>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={income ? '这笔收入是什么？' : '这笔钱花在哪了？'}
              className="mt-2 w-full bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground/55"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {CATEGORIES.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCategory(c)}
                  className={`rounded-full px-2.5 py-1 text-[10px] ${category === c ? 'bg-foreground text-background' : 'bg-foreground/[0.05] text-muted-foreground'}`}
                >
                  {c}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={busy || !title.trim() || !Number(amount)}
              onClick={() => void save()}
              className="mt-3 w-full rounded-full bg-foreground py-2.5 text-[11.5px] font-medium text-background disabled:opacity-35"
            >
              {busy ? '保存中…' : '保存'}
            </button>
          </div>
        )}

        <div className="mt-4 space-y-4">
          {groups.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-border/60 px-6 py-14 text-center">
              <Wallet className="h-5 w-5 text-muted-foreground/40" />
              <p className="mt-3 text-[11.5px] text-muted-foreground">这个月还没有账</p>
              <button type="button" onClick={() => setOpen(true)} className="mt-3 text-[10.5px] underline underline-offset-4">
                记第一笔
              </button>
            </div>
          ) : (
            groups.map(([date, list]) => (
              <section key={date}>
                <div className="mb-2 flex items-center gap-2 px-1">
                  <span className="text-[10px] text-muted-foreground">{dayLabel(date)}</span>
                  <span className="h-px flex-1 bg-border/50" />
                  <span className="text-[9px] text-muted-foreground/60">{list.length} 笔</span>
                </div>
                <div className="overflow-hidden rounded-2xl border border-border/50 bg-background/55">
                  {list.map((r, i) => (
                    <div key={r.id}>
                      <div className="flex items-center gap-2.5 px-3 py-2.5">
                        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-foreground/[0.055] text-[10px] text-foreground/70">
                          {r.category?.slice(0, 1) || '账'}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12px] text-foreground">{r.title}</span>
                          <span className="text-[9.5px] text-muted-foreground">{r.time || '—'} · {r.category || '其他'}</span>
                        </span>
                        <span className={`shrink-0 text-[12px] tabular-nums ${r.status === 'income' ? 'text-emerald-600' : 'text-foreground'}`}>
                          {r.status === 'income' ? '+' : '-'}
                          {money(Math.abs(r.amount ?? 0))}
                        </span>
                      </div>
                      {i < list.length - 1 && <div className="ml-12 h-px bg-border/40" />}
                    </div>
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
