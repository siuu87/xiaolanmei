/**
 * 夜航船 v4 票券小工具（纯函数，前端各处共用）：
 * 分类列表、字数口径、正文分段、把「世界观 / 背景」提炼成票根上的短标签。
 */

/** 票面「分类」可选值（沿用旧票夹的分类口径） */
export const TICKET_CATEGORIES = ['都市', '古风', '校园', '奇幻', '悬疑', '其他'] as const;

/** 字数口径：去掉空白后的字符数（中文按字、英文按字符） */
export function countChars(text: string): number {
  return [...(text || '').replace(/\s+/g, '')].length;
}

/**
 * 小剧场指令里的目标字数：与后端 parseTheaterCommand 同口径
 * （`不少于 N 字` / `N 字`，缺省 1500，clamp 300–8000）。
 */
export function estimateTheaterChars(content: string): number {
  const text = content || '';
  const m = /不少于\s*(\d+)\s*字/.exec(text) || /约?\s*(\d+)\s*字/.exec(text);
  const n = m ? Number(m[1]) : 1500;
  if (!Number.isFinite(n)) return 1500;
  return Math.max(300, Math.min(8000, Math.round(n)));
}

/** 「约 3,200 字」/「约 3000 字」；comma=true 时千分位（阅读页用） */
export function formatChars(n: number, comma = false): string {
  const num = Math.max(0, Math.round(n || 0));
  return `约 ${comma ? num.toLocaleString('en-US') : String(num)} 字`;
}

/** 阅读页正文分段：按空行切；没有空行就整篇一段 */
export function splitStoryParagraphs(story: string): string[] {
  return (story || '')
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * 从「世界观 / 背景」提炼票根上的世界观短标签：
 * 取第一句（到句号/问叹/换行），把中文逗号类的停顿换成 ` · `，最多 20 字。
 * 例：「现代都市，雨夜旧书店。白起守着…」→「现代都市 · 雨夜旧书店」
 */
export function deriveWorldview(world: string): string {
  const firstLine = (world || '').trim().split(/\n/)[0] || '';
  const firstSentence = firstLine.split(/[。！？!?；;]/)[0]?.trim() || '';
  const cleaned = firstSentence
    .replace(/^[「『“"'《【\[（(]+/, '')
    .replace(/[「『“"'》】\]）)]+$/, '')
    .replace(/[，,、/|]+/g, ' · ')
    .replace(/\s*·\s*/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 20);
}

/** 小剧场票的指令里 `$` 开头的部分（用于金色高亮） */
export function splitDollarCommand(content: string): { dollar: string; rest: string } {
  const text = content || '';
  if (!text.startsWith('$')) return { dollar: '', rest: text };
  return { dollar: '$', rest: text.slice(1) };
}

/* ───────────── 夜航船表单/按钮的共用样式（新建弹层与内页编辑共用，跟草图 f03–f09 对齐） ───────────── */

/** 输入框：高 46、圆角 14、浅色卡片底；聚焦描金边 */
export const TICKET_INPUT_CLS =
  'w-full rounded-[14px] border border-border bg-card px-3.5 py-2.5 text-[13.5px] leading-relaxed text-foreground outline-none transition placeholder:text-[hsl(var(--muted-foreground)/0.55)] focus:border-gold';

/** 字段小标签 */
export const TICKET_LABEL_CLS = 'text-[10.5px] tracking-wide text-muted-foreground';

/** 金色小胶囊（「AI 代填」「按剧情总结」「AI 补全」） */
export const TICKET_GOLD_CHIP_CLS =
  'inline-flex shrink-0 items-center gap-1 rounded-full border border-[hsl(var(--gold)/0.3)] bg-gold-soft px-2.5 py-1 text-[10px] font-medium leading-none text-gold transition active:scale-[0.97] disabled:opacity-50';

/** P2-1：可点的金色小胶囊（「AI 代填」「按剧情总结」）——命中区 ≥40px；静态标签仍用 TICKET_GOLD_CHIP_CLS */
export const TICKET_GOLD_BTN_CLS =
  'inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full border border-[hsl(var(--gold)/0.3)] bg-gold-soft px-3.5 text-[11px] font-medium leading-none text-gold transition active:scale-[0.97] disabled:opacity-50';

/** 灰胶囊（「约 3000 字」「一次生成」「记入记忆 · 标【小剧场】」） */
export const TICKET_CHIP_CLS =
  'inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1.5 text-[10.5px] leading-none text-muted-foreground';

/** 底部主按钮（反色：浅色黑底白字 / 深色近白底深字） */
export const TICKET_BTN_PRIMARY_CLS =
  'inline-flex h-[46px] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full bg-foreground px-4 text-[13.5px] font-medium text-background transition active:scale-[0.99] disabled:opacity-50';

/** 底部次按钮（ghost） */
export const TICKET_BTN_GHOST_CLS =
  'inline-flex h-[46px] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full border border-border bg-surface px-4 text-[13.5px] text-foreground transition active:scale-[0.99] disabled:opacity-50';
