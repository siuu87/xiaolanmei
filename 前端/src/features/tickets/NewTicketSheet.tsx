import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Layers3, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useChatStore } from '@/features/chat/chatStore';
import { assistTicketField, createTicket } from '@/lib/api/tickets';
import { defaultCast } from './cast';
import {
  TICKET_CATEGORIES,
  TICKET_BTN_GHOST_CLS,
  TICKET_BTN_PRIMARY_CLS,
  TICKET_GOLD_BTN_CLS,
  TICKET_INPUT_CLS,
  TICKET_LABEL_CLS,
  deriveWorldview,
} from './ticketUi';

/**
 * 夜航船 · 新建船票（对戏）底部弹层（2026-12-17，v4 草图 f09）。
 *
 * 只建「对戏」票：小剧场不在这里建，在聊天里发 `$` 指令生成。
 *   - 票面标题必填；参演人两个名字默认带出档案里的「TA / 我」，可改可清空（后端兜底）；
 *   - 「一句话」印在票面标题下方；
 *   - 「世界观 / 背景」「前情提要」可空：开船时后端会按人物+聊天上下文自动补；
 *     也可以在弹层里点「AI 代填 / 按剧情总结」先写出来（`assistTicketField`）；
 *   - `worldAuto`：世界观是 AI 代填且用户没改过 → true；用户手改 → false。
 *
 * 不用共享 BottomSheet：草图 f09 是「左标题 + 右关闭」的自定义头，弹层里还要带
 * 表单与底部按钮；但遮罩仍沿用全站纯色背板 token（bg-scrim），不做半透明黑 + 模糊。
 */
export interface NewTicketSheetProps {
  open: boolean;
  onClose: () => void;
  /** 存盘成功，带新票 id（调用方负责跳转） */
  onCreated?: (ticketId: string) => void;
}

type AssistField = 'world' | 'recap';

export function NewTicketSheet({ open, onClose, onCreated }: NewTicketSheetProps) {
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [charName, setCharName] = useState('');
  const [userName, setUserName] = useState('');
  const [hook, setHook] = useState('');
  const [world, setWorld] = useState('');
  const [recap, setRecap] = useState('');
  const [category, setCategory] = useState('');
  const [worldAuto, setWorldAuto] = useState(false);
  const [assist, setAssist] = useState<AssistField | null>(null);
  const [assistErr, setAssistErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // 每次打开重置：标题不预填（用户自己写），参演人带出档案里的 TA / 我
  useEffect(() => {
    if (!open) return;
    const cast = defaultCast();
    setTitle('');
    setCharName(cast.charName);
    setUserName(cast.userName);
    setHook('');
    setWorld('');
    setRecap('');
    setCategory('');
    setWorldAuto(false);
    setAssist(null);
    setAssistErr('');
    setErr('');
    setBusy(false);
    const timer = window.setTimeout(() => titleRef.current?.focus(), 80);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Esc 关闭（跟共享 BottomSheet 一致：捕获阶段，别让下面的页面也收到）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, busy, onClose]);

  if (!open) return null;

  const runAssist = async (field: AssistField) => {
    if (assist || busy) return;
    setAssist(field);
    setAssistErr('');
    try {
      const chatId = useChatStore.getState().conversation?.id;
      const existing = (field === 'world' ? world : recap).trim();
      const res = await assistTicketField({
        field,
        ...(chatId ? { chatId } : {}),
        draft: {
          title: title.trim(),
          hook: hook.trim(),
          charName: charName.trim(),
          userName: userName.trim(),
          world,
          recap,
          content: '',
        },
        ...(existing ? { existing } : {}),
      });
      const text = (res.text || '').trim();
      if (!text) {
        setAssistErr(res.note || '没写出来，稍后再试');
        return;
      }
      if (field === 'world') {
        setWorld(text);
        setWorldAuto(true);
      } else {
        setRecap(text);
      }
    } catch {
      setAssistErr('没写出来，稍后再试');
    } finally {
      setAssist(null);
    }
  };

  const submit = async () => {
    if (busy) return;
    const t = title.trim();
    if (!t) {
      setErr('先给这张船票起个名');
      titleRef.current?.focus();
      return;
    }
    setErr('');
    setBusy(true);
    try {
      const w = world.trim();
      const r = recap.trim();
      const res = await createTicket({
        mode: 'roleplay',
        title: t,
        charName: charName.trim(),
        userName: userName.trim(),
        hook: hook.trim(),
        world: w,
        recap: r,
        category,
        worldAuto,
        worldview: deriveWorldview(w) || category || '',
      });
      onCreated?.(res.id);
      onClose();
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : '船票没存上，稍后再试');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="tickets-page fixed inset-0 z-[1400] flex flex-col justify-end"
      data-testid="new-ticket-sheet"
    >
      {/* 背板：纯色不透明，底下的页面不穿透（与 BottomSheet 同款约定） */}
      <div
        className="animate-bb-fade-in absolute inset-0 bg-scrim"
        onClick={() => {
          if (!busy) onClose();
        }}
        aria-hidden
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="新建船票"
        className="animate-bb-sheet-up relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[26px] border-t border-border bg-surface shadow-[0_10px_30px_-20px_hsl(var(--shadow-color)/0.3)]"
      >
        {/* 抓手 */}
        <div className="flex shrink-0 justify-center pb-0.5 pt-2.5">
          <span className="h-1 w-10 rounded-full bg-border" aria-hidden />
        </div>

        {/* 头：左「新建船票」+ 右关闭 */}
        <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-2 pt-1">
          <h2 className="display text-[19px] font-semibold leading-tight tracking-tight text-foreground">
            新建船票
          </h2>
          <button
            type="button"
            aria-label="关闭"
            data-testid="new-ticket-close"
            onClick={() => {
              if (!busy) onClose();
            }}
            className="icon-btn h-8 w-8 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-3 pt-1 scrollbar-thin">
          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
            <span
              aria-hidden
              className="mt-[5px] h-[5px] w-[5px] shrink-0 rounded-full bg-gold"
            />
            默认按「对戏」建票；小剧场在聊天里转发指令就行。
          </p>

          <div className="mt-3 space-y-3.5">
            {/* 票面标题 */}
            <label className="block">
              <span className={cn(TICKET_LABEL_CLS, 'mb-1 block')}>票面标题</span>
              <input
                ref={titleRef}
                className={TICKET_INPUT_CLS}
                value={title}
                maxLength={40}
                placeholder="给这张船票起个名字"
                data-testid="new-ticket-title"
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (err) setErr('');
                }}
              />
            </label>

            {/* 参演人 */}
            <div>
              <span className={cn(TICKET_LABEL_CLS, 'mb-1 block')}>参演人 · 两个人对戏</span>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="block">
                  <span className="mb-1 block text-[9.5px] tracking-[0.08em] text-muted-foreground">
                    PARTY A · AI
                  </span>
                  <input
                    className={TICKET_INPUT_CLS}
                    value={charName}
                    maxLength={24}
                    placeholder="白起"
                    data-testid="new-ticket-charName"
                    onChange={(e) => setCharName(e.target.value)}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[9.5px] tracking-[0.08em] text-muted-foreground">
                    PARTY B · 我
                  </span>
                  <input
                    className={TICKET_INPUT_CLS}
                    value={userName}
                    maxLength={24}
                    placeholder="我"
                    data-testid="new-ticket-userName"
                    onChange={(e) => setUserName(e.target.value)}
                  />
                </label>
              </div>
              <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                AI 演 PARTY A，你演 PARTY B；票面就印这两个名字。
              </p>
            </div>

            {/* 一句话 */}
            <label className="block">
              <span className={cn(TICKET_LABEL_CLS, 'mb-1 block')}>一句话（印在票上）</span>
              <input
                className={TICKET_INPUT_CLS}
                value={hook}
                maxLength={80}
                placeholder="一句话，印在标题下面"
                data-testid="new-ticket-hook"
                onChange={(e) => setHook(e.target.value)}
              />
            </label>

            {/* 世界观 / 背景 + AI 代填 */}
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className={TICKET_LABEL_CLS}>世界观 / 背景</span>
                <button
                  type="button"
                  disabled={assist !== null || busy}
                  onClick={() => void runAssist('world')}
                  data-testid="new-ticket-assist-world"
                  className={TICKET_GOLD_BTN_CLS}
                >
                  {assist === 'world' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3" />
                  )}
                  {assist === 'world' ? 'AI 在写…' : 'AI 代填'}
                </button>
              </div>
              <textarea
                className={cn(TICKET_INPUT_CLS, 'min-h-[72px] resize-y')}
                value={world}
                maxLength={4000}
                placeholder="这是一个什么样的世界、你和 TA 各自是谁、从哪儿开始"
                data-testid="new-ticket-world"
                onChange={(e) => {
                  setWorld(e.target.value);
                  // 用户手改了世界观 → 不再算 AI 补全
                  if (worldAuto) setWorldAuto(false);
                }}
              />
              <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                不填也行：开船时按人物和聊天上下文自动补。
              </p>
            </div>

            {/* 前情提要 + 按剧情总结 */}
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className={TICKET_LABEL_CLS}>前情提要</span>
                <button
                  type="button"
                  disabled={assist !== null || busy}
                  onClick={() => void runAssist('recap')}
                  data-testid="new-ticket-assist-recap"
                  className={TICKET_GOLD_BTN_CLS}
                >
                  {assist === 'recap' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  {assist === 'recap' ? '在总结…' : '按剧情总结'}
                </button>
              </div>
              <textarea
                className={cn(TICKET_INPUT_CLS, 'min-h-[72px] resize-y')}
                value={recap}
                maxLength={2000}
                placeholder="故事走到这儿之前，发生了什么"
                data-testid="new-ticket-recap"
                onChange={(e) => setRecap(e.target.value)}
              />
              <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                故事往下走之后，随时能按最近剧情重新总结；不填也行。
              </p>
            </div>

            {/* 世界观 · 分类（选填） */}
            <label className="flex items-center gap-2 rounded-[14px] bg-surface-2 px-3.5 py-3">
              <Layers3 className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="shrink-0 text-[12px] text-muted-foreground">世界观 · 分类（选填）</span>
              <span className="ml-auto min-w-0 flex-1">
                <select
                  value={category}
                  data-testid="new-ticket-category"
                  aria-label="世界观 · 分类"
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full appearance-none bg-transparent text-right text-[12.5px] font-medium text-foreground outline-none"
                >
                  <option value="">先不选</option>
                  {TICKET_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </span>
              <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            </label>

            {assistErr ? (
              <p
                role="alert"
                data-testid="new-ticket-assist-error"
                className="text-[11px] leading-relaxed text-destructive"
              >
                {assistErr}
              </p>
            ) : null}
            {err ? (
              <p
                role="alert"
                data-testid="new-ticket-error"
                className="text-[11px] leading-relaxed text-destructive"
              >
                {err}
              </p>
            ) : null}
          </div>
        </div>

        {/* 底部按钮：取消 + 存成船票 */}
        <div className="shrink-0 border-t border-border px-5 pb-[calc(env(safe-area-inset-bottom)+12px)] pt-2.5">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              data-testid="new-ticket-cancel"
              className={cn(TICKET_BTN_GHOST_CLS, 'flex-none basis-[108px]')}
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void submit()}
              data-testid="new-ticket-submit"
              className={TICKET_BTN_PRIMARY_CLS}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {busy ? '正在存…' : '存成船票'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default NewTicketSheet;
