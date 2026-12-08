import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Loader2, Sparkles, Trash2, X } from 'lucide-react';
import { parseLife, type ParsedLifeItem } from '@/lib/api/life';
import { useTodoStore } from '@/features/home/todoStore';
import { useLifeStore } from './lifeStore';

const LABEL: Record<ParsedLifeItem['kind'], string> = {
  quick: '此刻',
  ledger: '账本',
  health: '健康',
  todo: '待办',
  focus: '专注',
};

const TONE: Record<ParsedLifeItem['kind'], string> = {
  quick: 'bg-foreground/[0.06] text-foreground/70',
  ledger: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  health: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  todo: 'bg-blue-500/10 text-blue-700 dark:text-blue-300',
  focus: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
};

function itemLine(it: ParsedLifeItem): string {
  if (it.kind === 'ledger') {
    return `${it.status === 'income' ? '收入' : '支出'} ${it.amount != null ? `¥${it.amount}` : ''} ${
      it.category ? `· ${it.category}` : ''
    }`;
  }
  if (it.kind === 'health') return `${it.amount ?? ''}${it.unit ?? '公里'}`;
  if (it.kind === 'focus') return `${it.amount ?? ''}${it.unit ?? '分钟'}`;
  return `${it.date.slice(5).replace('-', '/')}${it.time ? ` ${it.time}` : ''}`;
}

/**
 * 一句话拆多条：调用后端 /life/parse（模型优先，规则兜底），
 * 逐条确认后写进生活记录；待办走现有 todoStore，保持首页/聊天那套待办统一。
 */
export function QuickParseSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [text, setText] = useState('');
  const [items, setItems] = useState<ParsedLifeItem[]>([]);
  const [via, setVia] = useState<'ai' | 'fallback' | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const add = useLifeStore((s) => s.add);

  if (!open) return null;

  const run = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError('');
    setItems([]);
    setVia(null);
    try {
      const r = await parseLife(text.trim());
      setItems(r.items);
      setVia(r.via);
      if (!r.items.length) setError('这句话里没找到可以记的东西');
    } catch {
      setError('识别失败，稍后再试');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!items.length || saving) return;
    setSaving(true);
    try {
      for (const it of items) {
        if (it.kind === 'todo') {
          useTodoStore.getState().addTodo({
            text: it.title,
            note: [it.date, it.time, it.note].filter(Boolean).join(' '),
          });
        } else {
          await add({
            kind: it.kind,
            title: it.title,
            note: it.note ?? '',
            date: it.date,
            time: it.time ?? '',
            amount: it.amount ?? null,
            category: it.category ?? '',
            status: it.status ?? '',
            meta: it.unit ? { unit: it.unit } : {},
          });
        }
      }
      setText('');
      setItems([]);
      setVia(null);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[1200] flex items-end justify-center">
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        className="absolute inset-0 bg-black/35 backdrop-blur-[2px]"
      />
      <div
        data-testid="quick-parse-sheet"
        className="relative z-10 max-h-[88vh] w-full max-w-md overflow-y-auto rounded-t-[28px] border border-border/60 bg-page-bg px-5 pb-6 pt-3 shadow-2xl"
      >
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-foreground/15" />
        <div className="flex items-center justify-between">
          <div>
            <p className="eyebrow">QUICK NOTE</p>
            <h2 className="mt-0.5 text-[19px] font-semibold tracking-tight text-foreground">一句话记</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-foreground/[0.06] text-muted-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
          比如「午饭花了 20，晚上跑了 5 公里，明天下午 3 点提醒我交方案」。
        </p>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          autoFocus
          placeholder="直接说发生了什么…"
          className="mt-3 w-full resize-none rounded-2xl border border-border/60 bg-background/60 px-3.5 py-3 text-[13px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-foreground/25"
        />

        <div className="mt-2.5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => void run()}
            disabled={busy || !text.trim()}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-full bg-foreground py-2.5 text-[12px] font-medium text-background disabled:opacity-35"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            {busy ? '正在拆…' : '拆成记录'}
          </button>
          {via && (
            <span className="shrink-0 text-[9px] text-muted-foreground">
              {via === 'ai' ? 'AI 拆的' : '本地拆的'}
            </span>
          )}
        </div>

        {error && <p className="mt-2 text-[11px] text-destructive">{error}</p>}

        {items.length > 0 && (
          <div className="mt-4 space-y-2">
            <p className="text-[10px] tracking-[0.12em] text-muted-foreground">识别出 {items.length} 条</p>
            {items.map((it, i) => (
              <div key={`${it.kind}-${i}`} className="rounded-2xl border border-border/55 bg-background/50 px-3 py-2.5">
                <div className="flex items-start gap-2">
                  <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[9px] ${TONE[it.kind]}`}>
                    {LABEL[it.kind]}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12.5px] font-medium text-foreground">{it.title}</p>
                    <p className="mt-0.5 text-[10px] text-muted-foreground">{itemLine(it)}</p>
                  </div>
                  <button
                    type="button"
                    aria-label="删掉这条"
                    onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))}
                    className="rounded-full p-1 text-muted-foreground/60 hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-full bg-foreground py-3 text-[12px] font-medium text-background disabled:opacity-40"
            >
              <Check className="h-4 w-4" /> {saving ? '保存中…' : `确认保存 ${items.length} 条`}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
