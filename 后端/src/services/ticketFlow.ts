import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  profiles,
  ticketFinalizations,
  ticketInvitations,
  ticketMessages,
  tickets,
} from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from '../routes/stations.js';
import { getSettingValue } from '../routes/settings.js';

/**
 * 剧目流程（2026-12-16）：
 * 1. 戏外邀请：AI 或开拍页生成一张“预留票根”，用户点开拍才真正建票；
 * 2. 聊天内定稿：从完整票聊里总结票面，用户确认/可改后写回，存版本、可撤销；
 * 3. 定稿后的最高优先级 canon 块，供 ticketSystemBlock 注入。
 *
 * 这里不直接 import 工具注册表，避免循环依赖；`invite_ticket` 工具只调用 createInvitation。
 */

export type InvitationSource = 'ai' | 'page';
export type InvitationStatus = 'pending' | 'accepted' | 'declined' | 'swapped';

export interface InvitationInput {
  title?: string;
  worldview?: string;
  category?: string;
  charName?: string;
  userName?: string;
  charIdentity?: string;
  userIdentity?: string;
  opening?: string;
  hook?: string;
  reason?: string;
}

export interface FinalizeFields {
  title: string;
  worldview: string;
  category: string;
  charIdentity: string;
  userIdentity: string;
}

type InviteRow = typeof ticketInvitations.$inferSelect;
type TicketRow = typeof tickets.$inferSelect;

/* ------------------------------ 共性 ------------------------------ */

function trimText(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

export function getTicketCast(): { charName: string; userName: string } {
  const rows = db.select().from(profiles).all();
  const me = rows.find((r) => r.isMe) ?? rows.find((r) => r.id === 'me');
  const partner = rows.find((r) => !r.isMe && r.id === 'partner') ?? rows.find((r) => r.id === 'partner');
  const remark = getSettingValue<string>('profile.partnerRemark', '') || '';
  const userProfile = getSettingValue<Record<string, string> | null>('profile.user', null);
  return {
    charName: (remark || partner?.nickname || '小蓝莓').trim().slice(0, 24),
    userName: ((userProfile?.name || me?.nickname || '我') as string).trim().slice(0, 24),
  };
}

function liveTickets(): TicketRow[] {
  return db
    .select()
    .from(tickets)
    .all()
    .filter((t) => t.deletedAt == null);
}

function parseIds(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function liveTicket(id: string): TicketRow | null {
  return liveTickets().find((t) => t.id === id) ?? null;
}

export function nextTicketNo(): string {
  const nums = liveTickets()
    .map((t) => (/^\d+$/.test(t.no) ? Number(t.no) : 0))
    .filter((n) => Number.isFinite(n));
  const next = Math.max(0, ...nums) + 1;
  return String(next).padStart(3, '0');
}

/* ------------------------------ 邀请 ------------------------------ */

/** 新邀请的硬频控；换一个（同一条邀请内重生成）不占新配额。 */
export function invitationQuotaError(): string | null {
  const list = db.select().from(ticketInvitations).all();
  const pending = list.find((x) => x.status === 'pending');
  if (pending) return '已经有一张邀请在等你了，先看看那张';
  const ts = now();
  const day = 24 * 3600 * 1000;
  const fresh = list.filter((x) => x.source !== 'page' && x.status !== 'swapped');
  const createdLast24 = fresh.filter((x) => ts - x.createdAt < day);
  if (createdLast24.length >= 1) return '今天已经邀请过你了，明天再说';
  const week = fresh.filter((x) => ts - x.createdAt < 7 * day);
  if (week.length >= 3) return '这周邀请有点多了，先歇两天';
  const lastResolved = list
    .filter((x) => x.status === 'declined' && x.resolvedAt != null)
    .sort((a, b) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0))[0];
  if (lastResolved && ts - (lastResolved.resolvedAt ?? 0) < 72 * 3600 * 1000) {
    return '你刚婉拒过，三天内先不打扰';
  }
  return null;
}

export function createInvitation(
  input: InvitationInput,
  opts: { source?: InvitationSource; bypassQuota?: boolean; swapCount?: number } = {},
): { ok: true; invitation: InviteRow } | { ok: false; message: string } {
  const source = opts.source ?? 'ai';
  if (source === 'page') {
    // 手动点“邀约”时，若已有 pending 就复用；其它配额限制仍生效
    const pending = db.select().from(ticketInvitations).all().find((x) => x.status === 'pending');
    if (pending) return { ok: true, invitation: pending };
  }
  if (!opts.bypassQuota) {
    const blocked = invitationQuotaError();
    if (blocked) return { ok: false, message: blocked };
  }
  const cast = getTicketCast();
  const id = newId();
  const ts = now();
  const row = {
    id,
    title: trimText(input.title, 40) || '未命名剧目',
    worldview: trimText(input.worldview, 40),
    category: trimText(input.category, 24),
    charName: trimText(input.charName, 24) || cast.charName,
    userName: trimText(input.userName, 24) || cast.userName,
    charIdentity: trimText(input.charIdentity, 8000),
    userIdentity: trimText(input.userIdentity, 8000),
    opening: trimText(input.opening, 8000),
    hook: trimText(input.hook, 240),
    reason: trimText(input.reason, 120),
    status: 'pending',
    source,
    swapCount: Math.max(0, Math.min(2, opts.swapCount ?? 0)),
    ticketId: null,
    createdAt: ts,
    resolvedAt: null,
  };
  db.insert(ticketInvitations).values(row).run();
  return { ok: true, invitation: row };
}

export function invitationPending(): InviteRow | null {
  return (
    db
      .select()
      .from(ticketInvitations)
      .all()
      .filter((x) => x.status === 'pending')
      .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
  );
}

export function acceptInvitation(id: string): { ok: true; ticketId: string } | { ok: false; message: string } {
  const inv = db.select().from(ticketInvitations).all().find((x) => x.id === id);
  if (!inv) return { ok: false, message: '这张邀请已经不在场了，回开拍看看新的' };
  if (inv.status !== 'pending') return { ok: false, message: '这张邀请已经处理过了' };
  const cast = getTicketCast();
  const ts = now();
  const ticketId = newId();
  const prompt = [
    inv.hook && `【邀约】${inv.hook}`,
    inv.opening && `【开场】${inv.opening}`,
    inv.reason && `【为什么是现在】${inv.reason}`,
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 50000);
  db.insert(tickets)
    .values({
      id: ticketId,
      title: inv.title || '未命名剧本',
      no: nextTicketNo(),
      charName: inv.charName || cast.charName,
      userName: inv.userName || cast.userName,
      charIdentity: inv.charIdentity,
      userIdentity: inv.userIdentity,
      worldview: inv.worldview,
      category: inv.category,
      rawPrompt: prompt,
      worldbookIds: '[]',
      finalizedAt: null,
      finalizedSummary: '',
      finalizeVersion: 0,
      sortOrder: ts,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    })
    .run();
  db.update(ticketInvitations)
    .set({ status: 'accepted', ticketId, resolvedAt: ts })
    .where(eq(ticketInvitations.id, id))
    .run();
  return { ok: true, ticketId };
}

export function declineInvitation(id: string): { ok: boolean } {
  const inv = db.select().from(ticketInvitations).all().find((x) => x.id === id);
  if (!inv || inv.status !== 'pending') return { ok: false };
  db.update(ticketInvitations)
    .set({ status: 'declined', resolvedAt: now() })
    .where(eq(ticketInvitations.id, id))
    .run();
  return { ok: true };
}

/** 换一个：同一条 pending 内重生成，最多 2 次，不占新配额。 */
export function swapInvitation(
  id: string,
  input: InvitationInput,
): { ok: true; invitation: InviteRow } | { ok: false; message: string } {
  const old = db.select().from(ticketInvitations).all().find((x) => x.id === id);
  if (!old) return { ok: false, message: '这张邀请已经不在场了' };
  if (old.status !== 'pending') return { ok: false, message: '这张邀请已经处理过了' };
  if (old.swapCount >= 2) return { ok: false, message: '已经换过两次了，先看看这张吧' };
  const ts = now();
  db.update(ticketInvitations)
    .set({ status: 'swapped', resolvedAt: ts })
    .where(eq(ticketInvitations.id, id))
    .run();
  return createInvitation(input, {
    source: old.source as InvitationSource,
    bypassQuota: true,
    swapCount: old.swapCount + 1,
  });
}

/* ------------------------------ 定稿 ------------------------------ */

const TICKET_CONTENT_FIELDS = [
  'title',
  'charName',
  'userName',
  'charIdentity',
  'userIdentity',
  'worldview',
  'category',
  'rawPrompt',
  'worldbookIds',
] as const;

/** PATCH 时判断票面内容是否真的改了（用于清掉已定稿状态；避免全量保存误清）。 */
export function ticketContentChanged(
  old: TicketRow,
  body: Partial<Record<(typeof TICKET_CONTENT_FIELDS)[number], unknown>>,
): boolean {
  for (const key of TICKET_CONTENT_FIELDS) {
    if (body[key] === undefined) continue;
    let next = body[key];
    let prev: unknown = old[key];
    if (key === 'worldbookIds') {
      next = JSON.stringify(Array.isArray(next) ? next.slice(0, 30) : []);
      prev = old.worldbookIds;
    } else if (typeof next === 'string') {
      next = next.trim();
      prev = String(prev ?? '').trim();
    }
    if (JSON.stringify(next) !== JSON.stringify(prev)) return true;
  }
  return false;
}

export function clearFinalized(ticketId: string): void {
  db.update(tickets)
    .set({ finalizedAt: null, finalizedSummary: '', updatedAt: now() })
    .where(eq(tickets.id, ticketId))
    .run();
}

export interface FinalizeProposal {
  fields: FinalizeFields;
  summary: string;
  sourceCount: number;
  truncated: boolean;
  fallback: boolean;
  note?: string;
  changedKeys: string[];
}

function extractJson(raw: string): Record<string, unknown> | null {
  const t = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  const body = fenced ? fenced[1] : t;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(body.slice(start, end + 1));
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const FINALIZE_SYSTEM = `你在帮用户把一场“开拍”长对话定稿成票面设定。
只输出 JSON，不要 Markdown、不要解释：
{"title":"","worldview":"","category":"","charIdentity":"","userIdentity":"","summary":""}

规则：
1. 只根据聊天里已经明确出现/确认的内容写；没聊到、没确认的不要编。
2. 当前票面已有的设定，如果聊天没有明确推翻，保持原值；聊天明确改了才改。
3. title 是剧目名（<=40字）；worldview 是世界观（<=40字）；category 是分类（<=24字）。
4. charIdentity 是 AI 这一方的身份/性格/关系（<=8000字）；userIdentity 是“我”这一方的身份（<=8000字）。
5. summary 用 2-5 句话总结“已经定下来的核心 canon”：关系、已发生的关键事实、称呼/禁忌/承诺、当前状态。不要写未来走向，不要控制用户。
6. 不要输出任何新的剧情，不要替用户行动。`;

const DEFAULT_FIELDS: FinalizeFields = {
  title: '',
  worldview: '',
  category: '',
  charIdentity: '',
  userIdentity: '',
};

function currentFields(t: TicketRow): FinalizeFields {
  return {
    title: t.title,
    worldview: t.worldview,
    category: t.category,
    charIdentity: t.charIdentity,
    userIdentity: t.userIdentity,
  };
}

function changedKeys(a: FinalizeFields, b: FinalizeFields): string[] {
  return (Object.keys(DEFAULT_FIELDS) as (keyof FinalizeFields)[]).filter((k) => a[k] !== b[k]);
}

/** 读完整的票聊（不只 80 条）；为模型窗口设上限，并从最新往前取。 */
function readAllMessages(ticketId: string): { text: string; count: number; truncated: boolean } {
  const all = db
    .select()
    .from(ticketMessages)
    .all()
    .filter((m) => m.ticketId === ticketId && m.deletedAt == null)
    .sort((a, b) => a.createdAt - b.createdAt);
  const MAX_MSGS = 160;
  const MAX_CHARS = 24000;
  let truncated = all.length > MAX_MSGS;
  const slice = all.slice(-MAX_MSGS);
  const lines: string[] = [];
  let chars = 0;
  for (let i = slice.length - 1; i >= 0; i--) {
    const m = slice[i];
    const content = (m.content || '').slice(0, 1600);
    const line = `${m.role === 'assistant' ? 'TA' : '我'}：${content}`;
    if (chars + line.length > MAX_CHARS) {
      truncated = true;
      break;
    }
    lines.unshift(line);
    chars += line.length + 1;
  }
  return { text: lines.join('\n'), count: all.length, truncated };
}

export async function proposeFinalize(ticketId: string): Promise<{ ok: true; proposal: FinalizeProposal } | { ok: false; message: string }> {
  const t = liveTicket(ticketId);
  if (!t) return { ok: false, message: '这张票不存在' };
  const { text, count, truncated } = readAllMessages(ticketId);
  if (!count) return { ok: false, message: '还没有聊过，先聊几句再定稿' };
  const before = currentFields(t);
  const base: FinalizeProposal = {
    fields: before,
    summary: t.finalizedSummary || '',
    sourceCount: count,
    truncated,
    fallback: true,
    changedKeys: [],
  };
  try {
    const config = getAdapterConfig();
    if (!config.baseUrl?.trim()) throw new Error('没有可用的模型 Base URL');
    const adapter = openaiCompatibleAdapter(config);
    const res = await adapter.complete(
      {
        model: getModelConfig().model,
        messages: [
          { role: 'system', content: FINALIZE_SYSTEM },
          {
            role: 'user',
            content: `【当前票面】\n${JSON.stringify(before, null, 2)}\n\n【完整票聊（从旧到新，最近 ${count} 条）】\n${text}`,
          },
        ],
        temperature: 0,
        maxTokens: 1800,
      },
      { signal: AbortSignal.timeout(45000) },
    );
    const obj = extractJson(res.content ?? '');
    if (!obj) throw new Error('模型没有返回 JSON');
    const fields: FinalizeFields = {
      title: trimText(obj.title, 40) || before.title,
      worldview: trimText(obj.worldview, 40) || before.worldview,
      category: trimText(obj.category, 24) || before.category,
      charIdentity: trimText(obj.charIdentity, 8000) || before.charIdentity,
      userIdentity: trimText(obj.userIdentity, 8000) || before.userIdentity,
    };
    const summary = trimText(obj.summary, 2000);
    return {
      ok: true,
      proposal: {
        fields,
        summary: summary || t.finalizedSummary || '',
        sourceCount: count,
        truncated,
        fallback: false,
        changedKeys: changedKeys(before, fields),
      },
    };
  } catch (err) {
    return {
      ok: true,
      proposal: {
        ...base,
        fallback: true,
        note: `AI 总结没成功（${(err as Error).message || '未知错误'}），下面按当前票面给你确认；可以手动改完再定稿`,
        changedKeys: [],
      },
    };
  }
}

export function applyFinalize(
  ticketId: string,
  input: { fields?: Partial<FinalizeFields>; summary?: string; sourceCount?: number },
): { ok: true; version: number } | { ok: false; message: string } {
  const t = liveTicket(ticketId);
  if (!t) return { ok: false, message: '这张票不存在' };
  const before = currentFields(t);
  const fields: FinalizeFields = {
    title: trimText(input.fields?.title, 40) || before.title,
    worldview: trimText(input.fields?.worldview, 40) || before.worldview,
    category: trimText(input.fields?.category, 24) || before.category,
    charIdentity: trimText(input.fields?.charIdentity, 8000) || before.charIdentity,
    userIdentity: trimText(input.fields?.userIdentity, 8000) || before.userIdentity,
  };
  const summary = trimText(input.summary, 2000);
  const ts = now();
  const version = Math.max(0, t.finalizeVersion || 0) + 1;
  db.update(tickets)
    .set({
      ...fields,
      finalizedAt: ts,
      finalizedSummary: summary,
      finalizeVersion: version,
      updatedAt: ts,
    })
    .where(eq(tickets.id, ticketId))
    .run();
  db.insert(ticketFinalizations)
    .values({
      id: newId(),
      ticketId,
      version,
      summary,
      fields: JSON.stringify(fields),
      before: JSON.stringify(before),
      sourceCount: Math.max(0, Math.min(9999, input.sourceCount ?? 0)),
      createdAt: ts,
      undoneAt: null,
    })
    .run();
  return { ok: true, version };
}

/** 撤销最近一次定稿：恢复写回前字段；若还有更早的有效定稿，则回到上一版 canon。 */
export function undoFinalize(ticketId: string): { ok: true } | { ok: false; message: string } {
  const t = liveTicket(ticketId);
  if (!t) return { ok: false, message: '这张票不存在' };
  const rows = db
    .select()
    .from(ticketFinalizations)
    .all()
    .filter((x) => x.ticketId === ticketId && x.undoneAt == null)
    .sort((a, b) => b.version - a.version);
  if (!rows.length) return { ok: false, message: '还没有可撤销的定稿' };
  const latest = rows[0];
  let beforeFields: Partial<FinalizeFields> = {};
  try {
    beforeFields = JSON.parse(latest.before || '{}') as Partial<FinalizeFields>;
  } catch {
    beforeFields = {};
  }
  const ts = now();
  db.update(ticketFinalizations).set({ undoneAt: ts }).where(eq(ticketFinalizations.id, latest.id)).run();
  const prev = rows[1];
  let prevSummary = '';
  let prevAt: number | null = null;
  if (prev) {
    prevSummary = prev.summary;
    prevAt = prev.createdAt;
  }
  const restored: FinalizeFields = {
    title: trimText(beforeFields.title, 40) || t.title,
    worldview: trimText(beforeFields.worldview, 40) || t.worldview,
    category: trimText(beforeFields.category, 24) || t.category,
    charIdentity: trimText(beforeFields.charIdentity, 8000) || t.charIdentity,
    userIdentity: trimText(beforeFields.userIdentity, 8000) || t.userIdentity,
  };
  db.update(tickets)
    .set({
      ...restored,
      finalizedAt: prevAt,
      finalizedSummary: prevSummary,
      updatedAt: ts,
    })
    .where(eq(tickets.id, ticketId))
    .run();
  return { ok: true };
}

/** 定稿后的最高优先级 canon 块；未定稿返回空串。 */
export function finalizedCanonBlock(t: TicketRow): string {
  if (!t.finalizedAt) return '';
  const summary = (t.finalizedSummary || '').trim();
  const lines = [
    '【已定稿设定 · 最高优先级】',
    '以下内容是用户确认过的 canon，后续演出必须遵守；除非用户明确要求修改设定，否则不得推翻。',
    summary ? `定稿摘要：${summary}` : '',
    `定稿票面：剧目=${t.title || '未命名'}；AI=${t.charName || 'TA'}；我=${t.userName || '我'}；世界观=${t.worldview || '未归类'}；分类=${t.category || '未分类'}；char身份=${(t.charIdentity || '').slice(0, 800)}；user身份=${(t.userIdentity || '').slice(0, 800)}`,
  ].filter(Boolean);
  return lines.join('\n');
}

/** 给 createTicket / 测试用：从邀请行拼票面（不建库）。 */
export function invitationToDraft(inv: InviteRow) {
  return {
    title: inv.title,
    worldview: inv.worldview,
    category: inv.category,
    charName: inv.charName,
    userName: inv.userName,
    charIdentity: inv.charIdentity,
    userIdentity: inv.userIdentity,
    rawPrompt: inv.opening,
  };
}
