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
import { isMuted, isTicketMuted } from './proactive.js';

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
export type TicketMode = 'roleplay' | 'side';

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
  /** 玩法：roleplay=对戏（默认）；side=小剧场（需同时给 content 指令） */
  mode?: TicketMode;
  /** 小剧场指令原文（mode=side 时必填） */
  content?: string;
  /** 世界观/背景（对戏票面 / 小剧场生成上下文） */
  world?: string;
  /** 前情提要（对戏票面） */
  recap?: string;
  /** world 是否为 AI 代填（用户手改 world 未带本字段时自动置 false） */
  worldAuto?: boolean;
  /**
   * 用户从哪张剧目票根回来反馈这张船票（「回去跟 TA 说」跳回 /tickets/chat/:id）。
   * 只在新建邀请时生效；PATCH / revise 不会改它。传了不存在的票 id 会安全落成 null。
   */
  sourceTicketId?: string | null;
}

export interface FinalizeFields {
  title: string;
  worldview: string;
  category: string;
  charIdentity: string;
  userIdentity: string;
}

export type InviteRow = typeof ticketInvitations.$inferSelect;
type TicketRow = typeof tickets.$inferSelect;

/** 邀请对外 DTO：worldAuto 由库里的 0/1 转成 boolean，mode 归一为 roleplay|side。 */
export type InvitationDTO = Omit<InviteRow, 'mode' | 'worldAuto'> & { mode: TicketMode; worldAuto: boolean };

export function invitationToDTO(inv: InviteRow): InvitationDTO {
  return { ...inv, mode: inv.mode === 'side' ? 'side' : 'roleplay', worldAuto: !!inv.worldAuto };
}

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

/**
 * 新邀请的硬频控；换一个（同一条邀请内重生成）不占新配额。
 * M8（C3，2026-12-19）：source === 'ai' 时多两道静音闸——TA 说了「今天先别找我」/「最近不想开新戏」，
 * AI 就不主动发船票；开拍页用户自己点「邀约」（source === 'page'）不受影响。
 */
export function invitationQuotaError(source: InvitationSource = 'ai'): string | null {
  const list = db.select().from(ticketInvitations).all();
  const pending = list.find((x) => x.status === 'pending');
  if (pending) return '已经有一张邀请在等你了，先看看那张';
  const ts = now();
  if (source === 'ai') {
    if (isMuted(ts)) return 'TA 说了今天先别找我，先不邀请';
    if (isTicketMuted(ts)) return 'TA 说了最近不想开新戏，先不邀请';
  }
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

/** 邀请可编辑字段（与 createInvitation 的 trim / 长度上限保持一致；顺序即提示/回报顺序） */
export type InvitationFieldKey =
  | 'title'
  | 'worldview'
  | 'category'
  | 'charName'
  | 'userName'
  | 'charIdentity'
  | 'userIdentity'
  | 'opening'
  | 'hook'
  | 'reason'
  | 'content'
  | 'world'
  | 'recap';

export const INVITATION_FIELDS: { key: InvitationFieldKey; max: number; label: string }[] = [
  { key: 'title', max: 40, label: '剧目名' },
  { key: 'worldview', max: 40, label: '世界观' },
  { key: 'category', max: 24, label: '分类' },
  { key: 'charName', max: 24, label: 'AI 参演人' },
  { key: 'userName', max: 24, label: 'TA 的参演人' },
  { key: 'charIdentity', max: 8000, label: 'AI 身份' },
  { key: 'userIdentity', max: 8000, label: 'TA 的身份' },
  { key: 'opening', max: 8000, label: '开场' },
  { key: 'hook', max: 240, label: '邀约短句' },
  { key: 'reason', max: 120, label: '邀请理由' },
  { key: 'content', max: 20000, label: '小剧场指令' },
  { key: 'world', max: 8000, label: '世界观/背景' },
  { key: 'recap', max: 8000, label: '前情提要' },
];

/** sourceTicketId 只接受真实存在（未删除）的剧目票根；不存在的 id 一律落成 null，绝不报错。 */
function normalizeSourceTicketId(raw: unknown): string | null {
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!id) return null;
  return liveTicket(id) ? id : null;
}

/** 把 boolean / 0 / 1 / '0' / '1' / 'true' / 'false' 统一成 boolean；其它值视为未提供。 */
export function toWorldAutoFlag(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (raw === 1 || raw === '1' || raw === 'true') return true;
  if (raw === 0 || raw === '0' || raw === 'false') return false;
  return undefined;
}

export function createInvitation(
  input: InvitationInput,
  opts: {
    source?: InvitationSource;
    bypassQuota?: boolean;
    swapCount?: number;
    sourceTicketId?: string | null;
  } = {},
): { ok: true; invitation: InviteRow } | { ok: false; code: 'invalid' | 'quota'; message: string } {
  const source = opts.source ?? 'ai';
  const mode: TicketMode = input.mode === 'side' ? 'side' : 'roleplay';
  const content = trimText(input.content, 20000);
  if (mode === 'side' && !content) {
    return { ok: false, code: 'invalid', message: '小剧场要给一段指令' };
  }
  const world = trimText(input.world, 8000);
  const recap = trimText(input.recap, 8000);
  if (source === 'page') {
    // 手动点“邀约”时，若已有 pending 就复用；其它配额限制仍生效
    const pending = db.select().from(ticketInvitations).all().find((x) => x.status === 'pending');
    if (pending) return { ok: true, invitation: pending };
  }
  if (!opts.bypassQuota) {
    const blocked = invitationQuotaError(source === 'page' ? 'page' : 'ai');
    if (blocked) return { ok: false, code: 'quota', message: blocked };
  }
  const cast = getTicketCast();
  const id = newId();
  const ts = now();
  const sourceTicketId = normalizeSourceTicketId(opts.sourceTicketId ?? input.sourceTicketId ?? null);
  const autoFlag = toWorldAutoFlag(input.worldAuto);
  // worldAuto 规则：显式给值优先；否则 AI 邀请里给了 world → true；页面手填 → false
  const worldAuto = autoFlag === undefined ? (source === 'ai' && !!world ? 1 : 0) : autoFlag ? 1 : 0;
  const row = {
    id,
    title: trimText(input.title, 40) || (mode === 'side' ? '小剧场' : '未命名剧目'),
    worldview: trimText(input.worldview, 40),
    category: trimText(input.category, 24),
    charName: trimText(input.charName, 24) || cast.charName,
    userName: trimText(input.userName, 24) || cast.userName,
    charIdentity: trimText(input.charIdentity, 8000),
    userIdentity: trimText(input.userIdentity, 8000),
    opening: trimText(input.opening, 8000),
    hook: trimText(input.hook, 240),
    reason: trimText(input.reason, 120),
    mode,
    content,
    world,
    recap,
    worldAuto,
    status: 'pending',
    source,
    swapCount: Math.max(0, Math.min(2, opts.swapCount ?? 0)),
    ticketId: null,
    sourceTicketId,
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

/** 按 id 查任意状态的邀请；不存在返回 null。 */
export function invitationById(id: string): InviteRow | null {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) return null;
  return db.select().from(ticketInvitations).all().find((x) => x.id === key) ?? null;
}

export type InvitationUpdateCode = 'not_found' | 'not_pending' | 'empty' | 'invalid';

export type InvitationUpdateResult =
  | { ok: true; invitation: InviteRow }
  | { ok: false; code: InvitationUpdateCode; message: string };

/**
 * 原地修改一张 pending 船票（夜航船：用户在船票详情页编辑保存，或聊天里让 AI 按反馈改）。
 * - 只更新 input 中显式给出（!== undefined 且为字符串）的字段，trim / 截断规则与 createInvitation 一致；
 * - title 清空回退 '未命名剧目'，charName / userName 清空回退当前装订名（与新建一致）；
 * - 不改 status / source / swapCount / ticketId / sourceTicketId / createdAt / resolvedAt；
 * - 一个可编辑字段都没给 → code: 'empty'；仅 pending 可改。
 */
export function updateInvitation(id: string, input: InvitationInput): InvitationUpdateResult {
  const inv = invitationById(id);
  if (!inv) return { ok: false, code: 'not_found', message: '这张船票不存在' };
  if (inv.status !== 'pending') {
    return { ok: false, code: 'not_pending', message: '这张船票已经处理过了，不能再改' };
  }
  const modeProvided = input.mode === 'roleplay' || input.mode === 'side';
  const nextMode: TicketMode = modeProvided ? (input.mode as TicketMode) : inv.mode === 'side' ? 'side' : 'roleplay';
  const set: Record<string, unknown> = {};
  let cast: { charName: string; userName: string } | null = null;
  let worldProvided = false;
  let touched = false;
  for (const field of INVITATION_FIELDS) {
    const raw = (input as Record<string, unknown>)[field.key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') continue;
    touched = true;
    let value = trimText(raw, field.max);
    if (field.key === 'title') value = value || (nextMode === 'side' ? '小剧场' : '未命名剧目');
    if (field.key === 'charName' || field.key === 'userName') {
      cast ??= getTicketCast();
      if (!value) value = field.key === 'charName' ? cast.charName : cast.userName;
    }
    if (field.key === 'world') worldProvided = true;
    set[field.key] = value;
  }
  if (modeProvided) {
    set.mode = nextMode;
    touched = true;
  }
  const autoFlag = toWorldAutoFlag(input.worldAuto);
  if (autoFlag !== undefined) {
    set.worldAuto = autoFlag ? 1 : 0;
    touched = true;
  } else if (worldProvided) {
    // PATCH world 且没显式带 worldAuto：视为用户手改，取消“AI 代填”标记
    set.worldAuto = 0;
    touched = true;
  }
  if (!touched) {
    return {
      ok: false,
      code: 'empty',
      message: `至少要改一个字段（${INVITATION_FIELDS.map((f) => f.key).join(' / ')} / mode / worldAuto）`,
    };
  }
  const effectiveContent = typeof set.content === 'string' ? set.content : (inv.content ?? '');
  if (nextMode === 'side' && !effectiveContent.trim()) {
    return { ok: false, code: 'invalid', message: '小剧场要给一段指令' };
  }
  db.update(ticketInvitations).set(set).where(eq(ticketInvitations.id, inv.id)).run();
  const fresh = invitationById(inv.id);
  return { ok: true, invitation: fresh ?? { ...inv, ...(set as Partial<InviteRow>) } };
}

/** 给 AI 的系统提示块：当前有待回应的夜航船船票时注入；没有返回空串。 */
export function pendingInvitationBlock(): string {
  const inv = invitationPending();
  if (!inv) return '';
  // 身份/开场可能很长：截断注入，避免每轮 system prompt 被一张船票撑爆；截断时注明原文长度。
  const clip = (text: string, max: number): string => {
    const t = (text ?? '').trim();
    if (!t) return '（未填写）';
    if (t.length <= max) return t;
    return `${t.slice(0, max)}…（已截断，原文共 ${t.length} 字）`;
  };
  const sourceLabel = inv.source === 'page' ? '夜航船新建' : 'AI 邀约';
  const origin = inv.sourceTicketId
    ? `；TA 是从剧目票根 ${inv.sourceTicketId} 点回来反馈这张船票的`
    : '';
  const mode = inv.mode === 'side' ? 'side' : 'roleplay';
  const worldAutoNote = inv.worldAuto ? '（AI 代填，用户手改后会变成非代填）' : '';
  return [
    '【待回应的夜航船船票】',
    `现在有一张已经发给 TA、还没被处理（pending）的船票，邀请 id=${inv.id}；它是戏外邀请，不属于当前聊天的剧情，不要写进剧情，也不要假装已经开演。`,
    `玩法：${mode === 'side' ? '小剧场（mode=side，一段完整番外故事）' : '对戏（mode=roleplay，两人对演）'}`,
    `剧目：《${inv.title || (mode === 'side' ? '小剧场' : '未命名剧目')}》；世界观=${inv.worldview || '（未填）'}；分类=${inv.category || '（未填）'}；AI 参演人=${inv.charName || '（未填）'}；TA 的参演人=${inv.userName || '（未填）'}`,
    `来源：${sourceLabel}（source=${inv.source}）${origin}`,
    `邀约短句（票面）：${inv.hook || '（未填）'}`,
    `邀请理由（票面）：${inv.reason || '（未填）'}`,
    ...(mode === 'side' ? [`【小剧场指令（content）】\n${clip(inv.content, 800)}`] : []),
    `【世界观/背景（world）】${worldAutoNote}\n${clip(inv.world, 800)}`,
    `【前情提要（recap）】\n${clip(inv.recap, 800)}`,
    `【AI 身份】\n${clip(inv.charIdentity, 600)}`,
    `【TA 的身份】\n${clip(inv.userIdentity, 600)}`,
    `【开场】\n${clip(inv.opening, 1200)}`,
    '',
    '【这张船票怎么处理（必须遵守）】',
    '1. 用户如果说这张船票哪里不对、想改成什么（改标题/玩法/世界观/背景/前情/身份/开场/短句/理由/小剧场指令等），调用 revise_invitation 原地修改对应字段：只传要改的字段和改后的值，按用户意见改；不要再用 invite_ticket 新建，也不要 revise 完又去 invite_ticket。',
    '2. 用户如果说不要了/收回/算了，调用 withdraw_invitation 把这张 pending 船票收回。',
    '3. 只有用户明确想要一张全新的邀请时，才在确认后调用 invite_ticket；已有这张 pending 时 invite_ticket 会被拒绝。',
    '4. 用户也可以自己在夜航船里点开船票直接编辑保存；你改完/收回后在回复里自然说一句就好，不要念 JSON 或字段名。',
    '5. 如果用户这轮说的和船票无关，就正常聊天，不要主动提起或改动这张船票。',
  ].join('\n');
}

export function acceptInvitation(id: string): { ok: true; ticketId: string } | { ok: false; message: string } {
  const inv = db.select().from(ticketInvitations).all().find((x) => x.id === id);
  if (!inv) return { ok: false, message: '这张邀请已经不在场了，回夜航船看看新的' };
  if (inv.status !== 'pending') return { ok: false, message: '这张邀请已经处理过了' };
  const cast = getTicketCast();
  const ts = now();
  const ticketId = newId();
  const mode: TicketMode = inv.mode === 'side' ? 'side' : 'roleplay';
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
      title: inv.title || (mode === 'side' ? '小剧场' : '未命名剧目'),
      no: nextTicketNo(),
      charName: inv.charName || cast.charName,
      userName: inv.userName || cast.userName,
      charIdentity: inv.charIdentity,
      userIdentity: inv.userIdentity,
      worldview: inv.worldview,
      category: inv.category,
      mode,
      hook: inv.hook || '',
      world: inv.world || '',
      recap: inv.recap || inv.opening || '',
      content: inv.content || '',
      worldAuto: inv.worldAuto ? 1 : 0,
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
  // 换一个：沿用旧票的玩法/小剧场指令/世界观/前情等，除非入参显式覆盖
  const merged: InvitationInput = {
    mode: old.mode === 'side' ? 'side' : 'roleplay',
    content: old.content ?? '',
    world: old.world ?? '',
    recap: old.recap ?? '',
    ...input,
  };
  const worldAuto = input.worldAuto ?? (input.world !== undefined ? false : !!old.worldAuto);
  return createInvitation({ ...merged, worldAuto }, {
    source: old.source as InvitationSource,
    bypassQuota: true,
    swapCount: old.swapCount + 1,
    sourceTicketId: old.sourceTicketId ?? null,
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
  'hook',
  'world',
  'recap',
  'content',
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
    .set({ finalizedAt: null, finalizedSummary: '', finalizedSourceCount: 0, updatedAt: now() })
    .where(eq(tickets.id, ticketId))
    .run();
}

export interface FinalizeProposal {
  fields: FinalizeFields;
  summary: string;
  sourceCount: number;
  /** M9（2026-12-19）：本次整理依据的聊天时间 = 最新一条票聊消息 createdAt；无消息则 now()。 */
  sourceAt: number;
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
function readAllMessages(ticketId: string): {
  text: string;
  count: number;
  truncated: boolean;
  lastAt: number;
} {
  const all = db
    .select()
    .from(ticketMessages)
    .all()
    .filter((m) => m.ticketId === ticketId && m.deletedAt == null)
    .sort((a, b) => a.createdAt - b.createdAt);
  // M9（D1）：本次整理依据的聊天时间 = 最新一条消息的 createdAt（升序最后一条）；无消息则 now()
  const lastAt = all.length ? all[all.length - 1].createdAt : now();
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
  return { text: lines.join('\n'), count: all.length, truncated, lastAt };
}

export async function proposeFinalize(ticketId: string): Promise<{ ok: true; proposal: FinalizeProposal } | { ok: false; message: string }> {
  const t = liveTicket(ticketId);
  if (!t) return { ok: false, message: '这张票不存在' };
  const { text, count, truncated, lastAt } = readAllMessages(ticketId);
  if (!count) return { ok: false, message: '还没有聊过，先聊几句再定稿' };
  const before = currentFields(t);
  const base: FinalizeProposal = {
    fields: before,
    summary: t.finalizedSummary || '',
    sourceCount: count,
    sourceAt: lastAt,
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
        sourceAt: lastAt,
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
  // M9（D1）：定稿来源条数（与 ticket_finalizations.source_count 同值，0..9999）
  // 非数字/NaN/Infinity 一律按 0 兜底（避免脏 body 写库失败），小数取整。
  const rawSourceCount =
    typeof input.sourceCount === 'number' && Number.isFinite(input.sourceCount) ? input.sourceCount : 0;
  const sourceCount = Math.max(0, Math.min(9999, Math.trunc(rawSourceCount)));
  db.update(tickets)
    .set({
      ...fields,
      finalizedAt: ts,
      finalizedSummary: summary,
      finalizeVersion: version,
      finalizedSourceCount: sourceCount,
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
      sourceCount,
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
  let prevSourceCount = 0;
  if (prev) {
    prevSummary = prev.summary;
    prevAt = prev.createdAt;
    // M9（D1）：撤销后恢复上一版定稿的来源条数；没有上一版则回到 0
    prevSourceCount = Math.max(0, prev.sourceCount ?? 0);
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
      finalizedSourceCount: prevSourceCount,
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
    mode: inv.mode === 'side' ? 'side' : 'roleplay',
    content: inv.content ?? '',
    world: inv.world ?? '',
    recap: inv.recap || inv.opening || '',
    hook: inv.hook ?? '',
    worldAuto: !!inv.worldAuto,
  };
}
