import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Check, FileUp, Loader2, MessageCircle, Save, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { PageShell } from '@/components/PageShell';
import { cn } from '@/lib/utils';
import {
  createStyleRule,
  listStyleRules,
  type StyleRuleDTO,
} from '@/lib/api/styleRules';
import {
  deleteTicket,
  getTicket,
  parseTicketPrompt,
  patchTicket,
  type TicketDTO,
  type TicketInput,
} from '@/lib/api/tickets';
import { TicketArt } from './TicketArt';
import { defaultCast } from './cast';

/** 只把可编辑字段抽出来做草稿，避免把 id / 时间戳也 PATCH 回去 */
type Draft = Pick<
  TicketDTO,
  | 'title'
  | 'no'
  | 'charName'
  | 'userName'
  | 'charIdentity'
  | 'userIdentity'
  | 'worldview'
  | 'category'
  | 'rawPrompt'
  | 'worldbookIds'
>;

const draftOf = (t: TicketDTO): Draft => ({
  title: t.title,
  no: t.no,
  charName: t.charName,
  userName: t.userName,
  charIdentity: t.charIdentity,
  userIdentity: t.userIdentity,
  worldview: t.worldview,
  category: t.category,
  rawPrompt: t.rawPrompt,
  worldbookIds: t.worldbookIds,
});

const inputCls =
  'w-full rounded-lg border border-chat-line bg-surface px-3 py-2 text-[13px] text-foreground outline-none shadow-sm focus:border-primary';
const labelCls = 'mb-1 block text-[11px] tracking-wide text-muted-foreground';

/** 长文按 ~1200 字切段，与「他的资料 → 世界书导入」同一套口径 */
function chunkText(text: string): string[] {
  const clean = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  const chunks: string[] = [];
  let buf = '';
  const push = () => {
    if (buf.trim()) chunks.push(buf.trim());
    buf = '';
  };
  for (const p of clean.split(/\n{2,}/)) {
    if (p.length > 1200) {
      push();
      for (let i = 0; i < p.length; i += 1200) chunks.push(p.slice(i, i + 1200).trim());
      continue;
    }
    if (buf.length + p.length + 2 > 1200) push();
    buf = buf ? `${buf}\n\n${p}` : p;
  }
  push();
  return chunks.filter(Boolean);
}

/**
 * 单票详情 `/tickets/:id`（图三 + 票背）。
 *
 * 上面一张完整的纪念票；下面先是详细资料，再是**导入的一大段提示词**，
 * 一个「一键填写」按钮把这段提示词拆成 char 身份 / user 身份 / 世界观 / 分类 / 世界书，
 * 最后是要用到的世界书（启用已有的，或单独导入一份）。
 */
export function TicketDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [ticket, setTicket] = useState<TicketDTO | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [books, setBooks] = useState<StyleRuleDTO[]>([]);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importName, setImportName] = useState('');

  const load = useCallback(async () => {
    try {
      const [t, b] = await Promise.all([getTicket(id), listStyleRules()]);
      setTicket(t);
      setDraft(draftOf(t));
      setBooks(b);
    } catch (e) {
      setErr((e as Error).message || '这张票读不出来');
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(
    () => !!ticket && !!draft && JSON.stringify(draft) !== JSON.stringify(draftOf(ticket)),
    [ticket, draft],
  );

  // 返回键 / 系统返回 / 刷新 / 切后台时，把未保存的草稿兜底落库，避免改了白改。
  const draftRef = useRef<Draft | null>(null);
  const ticketRef = useRef<TicketDTO | null>(null);
  const deletedRef = useRef(false);
  draftRef.current = draft;
  ticketRef.current = ticket;
  deletedRef.current = deleted;
  useEffect(() => {
    const flush = () => {
      const d = draftRef.current;
      const t = ticketRef.current;
      if (!d || !t || deletedRef.current) return;
      if (JSON.stringify(d) === JSON.stringify(draftOf(t))) return;
      void patchTicket(id, d as TicketInput).catch(() => {});
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [id]);

  const patch = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d));

  const save = async (next?: Draft): Promise<boolean> => {
    if (!draft) return false;
    const body = (next ?? draft) as TicketInput;
    setSaving(true);
    setErr('');
    try {
      await patchTicket(id, body);
      const fresh = await getTicket(id);
      setTicket(fresh);
      setDraft(draftOf(fresh));
      setNote('已保存');
      return true;
    } catch (e) {
      setErr((e as Error).message || '保存失败');
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** 离开详情页去聊天/回票根墙之前，先把未保存的修改落库，避免“改了但没保存”悄悄丢掉。 */
  const goChat = async () => {
    if (dirty && !(await save())) return;
    navigate(`/tickets/chat/${id}`);
  };

  const goWorldview = async () => {
    if (dirty && !(await save())) return;
    navigate(`/tickets?worldview=${encodeURIComponent(draft?.worldview || '未归类')}`);
  };

  /** 一键填写：模型拆 + 本地规则兜底，结果先落草稿再整张保存 */
  const autoFill = async () => {
    if (!draft) return;
    setParsing(true);
    setErr('');
    setNote('');
    try {
      const r = await parseTicketPrompt(draft.rawPrompt);
      const next: Draft = {
        ...draft,
        ...(r.fields.title ? { title: r.fields.title } : {}),
        ...(r.fields.charIdentity ? { charIdentity: r.fields.charIdentity } : {}),
        ...(r.fields.userIdentity ? { userIdentity: r.fields.userIdentity } : {}),
        ...(r.fields.worldview ? { worldview: r.fields.worldview } : {}),
        ...(r.fields.category ? { category: r.fields.category } : {}),
        ...(r.fields.worldbookIds?.length ? { worldbookIds: r.fields.worldbookIds } : {}),
      };
      setDraft(next);
      await save(next);
      setNote(
        r.source === 'model'
          ? '模型拆好了，缺的字段由本地规则补上'
          : r.source === 'local'
            ? '模型没通，按提示词里的小标题拆好了'
            : `没有认出字段，请手填：${r.note}`,
      );
    } catch (e) {
      setErr((e as Error).message || '一键填写失败');
    } finally {
      setParsing(false);
    }
  };

  const toggleBook = (bid: string) => {
    if (!draft) return;
    const has = draft.worldbookIds.includes(bid);
    patch({ worldbookIds: has ? draft.worldbookIds.filter((x) => x !== bid) : [...draft.worldbookIds, bid] });
  };

  /** 单独导入世界书：拆成条目写进 style_rules，并直接挂到这张票上 */
  const doImport = async () => {
    const chunks = chunkText(importText);
    if (!chunks.length) return;
    setSaving(true);
    setErr('');
    try {
      const base = (importName.trim() || '本剧目世界书').slice(0, 20);
      const created: string[] = [];
      for (let i = 0; i < chunks.length; i++) {
        const { id: bid } = await createStyleRule({
          name: `${base} · 第${i + 1}段`,
          content: chunks[i],
          module: `剧目 · ${draft?.title || '未命名'}`,
          position: 'after',
          // 剧目专属：默认不启用全局注入；ticketSystemBlock 会按本票 worldbookIds 注入。
          enabled: false,
          keys: '',
          constant: false,
        });
        created.push(bid);
      }
      const [freshBooks, freshTicket] = await Promise.all([listStyleRules(), getTicket(id)]);
      setBooks(freshBooks);
      setTicket(freshTicket);
      const next: Draft = {
        ...(draft ?? draftOf(freshTicket)),
        worldbookIds: [...(draft?.worldbookIds ?? []), ...created],
      };
      setDraft(next);
      await patchTicket(id, { worldbookIds: next.worldbookIds });
      const after = await getTicket(id);
      setTicket(after);
      setDraft(draftOf(after));
      setImportText('');
      setImportName('');
      setImportOpen(false);
      setNote(`已导入 ${created.length} 条世界书并挂到这张票上`);
    } catch (e) {
      setErr((e as Error).message || '导入失败');
    } finally {
      setSaving(false);
    }
  };

  const onRemove = async () => {
    if (!window.confirm(`删掉「${ticket?.title || '这张票'}」？票背的提示词也会一起删。`)) return;
    try {
      setDeleted(true);
      await deleteTicket(id);
      navigate('/tickets', { replace: true });
    } catch (e) {
      setDeleted(false);
      setErr((e as Error).message || '删除失败');
    }
  };

  if (!ticket || !draft) {
    return (
      <PageShell title="剧本票" eyebrow="SCRIPT TICKET" className="tickets-page">
        <p className="py-10 text-center text-[12px] text-muted-foreground">{err || '正在翻开这张票…'}</p>
      </PageShell>
    );
  }

  const worldbooksForTicket = books.filter((b) => draft.worldbookIds.includes(b.id));

  return (
    <PageShell
      title={draft.title || '未命名剧目'}
      eyebrow={`TICKET · NO.${draft.no || '—'}`}
      className="tickets-page"
      right={
        <button
          type="button"
          onClick={() => { void goChat(); }}
          aria-label="进入这个剧目的聊天"
          title="进入这个剧目的聊天"
          data-testid="ticket-to-chat"
          className="icon-btn h-8 w-8"
        >
          <MessageCircle className="h-4 w-4" />
        </button>
      }
    >
      {/* ── 图三：完整的一张票 ── */}
      <div className="rounded-[12px] shadow-[0_14px_30px_-20px_rgba(0,0,0,0.7)]">
        <TicketArt
          ticket={draft}
          seed={id}
          onStubClick={() => { void goWorldview(); }}
        />
      </div>
      <p className="mt-2 text-center text-[11px] text-muted-foreground">点右边白色票根，回开拍看同一世界观</p>

      {(note || err) && (
        <p className={cn('mt-3 text-center text-[11.5px]', err ? 'text-destructive' : 'text-muted-foreground')}>
          {err || note}
        </p>
      )}

      {ticket.finalizedAt && (
        <div
          data-testid="ticket-finalized-info"
          className="mt-3 rounded-[14px] border border-chat-line bg-surface/70 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground"
        >
          <p className="flex items-center gap-1.5 font-medium text-foreground">
            <Check className="h-3.5 w-3.5 text-emerald-600" /> 已定稿 · 第 {ticket.finalizeVersion} 版
          </p>
          {ticket.finalizedSummary && <p className="mt-1">{ticket.finalizedSummary}</p>}
          <p className="mt-1 text-[10px]">聊天时这段会优先带上；直接改上面的内容会让定稿失效，需要回聊天重新定稿。</p>
        </div>
      )}

      {/* ── 详细资料 ── */}
      <section className="mt-4 rounded-[16px] bg-surface p-3.5" data-testid="ticket-fields">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[13px] font-semibold text-foreground">详细资料</h2>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !dirty}
            data-testid="ticket-save"
            className={cn(
              'flex items-center gap-1 rounded-full border border-chat-line px-3 py-1.5 text-[11.5px] shadow-sm transition',
              dirty ? 'bg-foreground text-background' : 'text-muted-foreground',
            )}
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            {dirty ? '保存改动' : '已保存'}
          </button>
        </div>

        <div className="space-y-3">
          <div className="grid grid-cols-[1fr_92px] gap-2">
            <label>
              <span className={labelCls}>剧目名（票面大字）</span>
              <input className={inputCls} value={draft.title} onChange={(e) => patch({ title: e.target.value })} />
            </label>
            <label>
              <span className={labelCls}>NO.</span>
              <input className={inputCls} value={draft.no} onChange={(e) => patch({ no: e.target.value })} />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label>
              <span className={labelCls}>PARTY A · AI 参演人</span>
              <input className={inputCls} value={draft.charName} onChange={(e) => patch({ charName: e.target.value })} />
            </label>
            <label>
              <span className={labelCls}>PARTY B · 我的名字</span>
              <input className={inputCls} value={draft.userName} onChange={(e) => patch({ userName: e.target.value })} />
            </label>
          </div>
          <button
            type="button"
            onClick={() => patch(defaultCast())}
            className="text-[11px] text-muted-foreground underline underline-offset-2"
          >
            用资料页里两个人的名字填
          </button>

          <label className="block">
            <span className={labelCls}>char 身份（AI 这一方）</span>
            <textarea
              className={cn(inputCls, 'min-h-[96px] resize-y leading-relaxed')}
              value={draft.charIdentity}
              onChange={(e) => patch({ charIdentity: e.target.value })}
              placeholder="一键填写会把提示词里 char 的身份设定放到这里"
            />
          </label>
          <label className="block">
            <span className={labelCls}>user 身份（我这一方）</span>
            <textarea
              className={cn(inputCls, 'min-h-[80px] resize-y leading-relaxed')}
              value={draft.userIdentity}
              onChange={(e) => patch({ userIdentity: e.target.value })}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label>
              <span className={labelCls}>世界观（票根）</span>
              <input className={inputCls} value={draft.worldview} onChange={(e) => patch({ worldview: e.target.value })} />
            </label>
            <label>
              <span className={labelCls}>分类（票根）</span>
              <input className={inputCls} value={draft.category} onChange={(e) => patch({ category: e.target.value })} />
            </label>
          </div>
        </div>
      </section>

      {/* ── 导入的一大段提示词 + 一键填写 ── */}
      <section className="mt-3 rounded-[16px] bg-surface p-3.5" data-testid="ticket-prompt">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[13px] font-semibold text-foreground">导入的提示词</h2>
            <p className="mt-0.5 text-[10.5px] text-muted-foreground">整段粘进来，下面一个按钮拆成上面的字段</p>
          </div>
          <label className="flex cursor-pointer items-center gap-1 rounded-full border border-chat-line px-2.5 py-1.5 text-[11px] shadow-sm">
            <FileUp className="h-3.5 w-3.5" /> 选文件
            <input
              type="file"
              accept=".txt,.md,.markdown,.json,.html,.htm"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const reader = new FileReader();
                reader.onload = () => patch({ rawPrompt: String(reader.result ?? '') });
                reader.readAsText(f);
                setImportName(f.name.replace(/\.[^.]+$/, ''));
              }}
            />
          </label>
        </div>
        <textarea
          className={cn(inputCls, 'min-h-[160px] resize-y font-mono text-[12px] leading-relaxed')}
          value={draft.rawPrompt}
          onChange={(e) => patch({ rawPrompt: e.target.value })}
          placeholder={'把一整段角色扮演提示词粘到这里…\n\n例如：\n【char身份】…\n【user身份】…\n【世界观】…'}
          data-testid="ticket-prompt-text"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-[10.5px] text-muted-foreground">
            {draft.rawPrompt.replace(/\s+/g, '').length.toLocaleString()} 字
          </span>
          <button
            type="button"
            onClick={() => void autoFill()}
            disabled={parsing || !draft.rawPrompt.trim()}
            data-testid="ticket-autofill"
            className="flex items-center gap-1.5 rounded-full bg-foreground px-4 py-2 text-[12px] text-background shadow-sm transition active:scale-[0.98] disabled:opacity-45"
          >
            {parsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
            一键填写资料
          </button>
        </div>
        <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted-foreground">
          <Sparkles className="mr-1 inline h-3 w-3" />
          先用模型拆成 char / user 身份、世界观、分类和要用的世界书；模型不通就按提示词里的小标题拆，认不出的留空，不会编。
        </p>
      </section>

      {/* ── 要用到世界书：启用已有的 / 单独导入 ── */}
      <section className="mt-3 rounded-[16px] bg-surface p-3.5" data-testid="ticket-worldbook">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-[13px] font-semibold text-foreground">要用到世界书</h2>
          <span className="text-[11px] text-muted-foreground">已选 {draft.worldbookIds.length} 条</span>
        </div>
        <p className="mb-2 text-[10.5px] leading-relaxed text-muted-foreground">
          只在这张票的聊天里注入，不改全局世界书的开关；可以启用已有的，也可以单独导入一份。
        </p>

        {worldbooksForTicket.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {worldbooksForTicket.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => toggleBook(b.id)}
                className="rounded-full border border-chat-line bg-foreground px-2.5 py-1 text-[10.5px] text-background"
              >
                {b.name} ×
              </button>
            ))}
          </div>
        )}

        <div className="max-h-[220px] space-y-1 overflow-y-auto overscroll-contain">
          {books.length === 0 && (
            <p className="py-3 text-center text-[11px] text-muted-foreground">还没有世界书条目，下面可以单独导入</p>
          )}
          {books.map((b) => (
            <label key={b.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-1.5">
              <input
                type="checkbox"
                checked={draft.worldbookIds.includes(b.id)}
                onChange={() => toggleBook(b.id)}
                className="h-3.5 w-3.5 accent-primary"
              />
              <span className="min-w-0 flex-1 truncate text-[12px] text-foreground">{b.name}</span>
              {b.module && <span className="shrink-0 text-[10px] text-muted-foreground">{b.module}</span>}
            </label>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setImportOpen((v) => !v)}
          className="mt-2 flex items-center gap-1.5 rounded-full border border-chat-line px-3 py-1.5 text-[11.5px] shadow-sm"
        >
          <FileUp className="h-3.5 w-3.5" /> 单独导入一份世界书
        </button>

        {importOpen && (
          <div className="mt-2 space-y-2 rounded-[12px] border border-chat-line p-2.5">
            <input
              className={inputCls}
              value={importName}
              onChange={(e) => setImportName(e.target.value)}
              placeholder="这份世界书的名字"
            />
            <textarea
              className={cn(inputCls, 'min-h-[100px] resize-y text-[12px] leading-relaxed')}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="粘进世界书 / 设定文档，长文会按 ~1200 字切成条目"
            />
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] text-muted-foreground">将切成 {chunkText(importText).length} 条</span>
              <button
                type="button"
                onClick={() => void doImport()}
                disabled={saving || !importText.trim()}
                className="rounded-full bg-foreground px-3 py-1.5 text-[11.5px] text-background disabled:opacity-45"
              >
                导入并挂到这张票
              </button>
            </div>
          </div>
        )}

        {dirty && (
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="mt-3 w-full rounded-full border border-chat-line py-2 text-[12px] text-foreground shadow-sm"
          >
            保存资料与世界书选择
          </button>
        )}
      </section>

      {/* ── 底部动作 ── */}
      <div className="mt-4 flex flex-col gap-2">
        <button
          type="button"
          onClick={() => { void goChat(); }}
          className="flex items-center justify-center gap-2 rounded-full bg-foreground py-3 text-[13px] text-background shadow-sm"
        >
          <MessageCircle className="h-4 w-4" /> 进入这个剧目的聊天
        </button>
        <div className="flex items-center justify-between px-1">
          <button
            type="button"
            onClick={() => navigate('/tickets/chat')}
            className="text-[11px] text-muted-foreground underline underline-offset-2"
          >
            打开窗口挑一个
          </button>
          <button
            type="button"
            onClick={() => void onRemove()}
            className="flex items-center gap-1 text-[11px] text-muted-foreground"
          >
            <Trash2 className="h-3 w-3" /> 删掉这张票
          </button>
        </div>
      </div>
    </PageShell>
  );
}
