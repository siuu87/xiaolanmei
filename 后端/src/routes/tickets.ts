import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { tickets, ticketMessages, styleRules } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from './stations.js';
import {
  getMuteUntil,
  getTicketMuteUntil,
  setMuteUntil,
  setTicketMuteUntil,
} from '../services/proactive.js';
import {
  acceptInvitation,
  applyFinalize,
  clearFinalized,
  createInvitation,
  declineInvitation,
  finalizedCanonBlock,
  getTicketCast,
  invitationById,
  invitationToDTO,
  invitationPending,
  liveTicket,
  nextTicketNo,
  proposeFinalize,
  swapInvitation,
  ticketContentChanged,
  undoFinalize,
  updateInvitation,
  type FinalizeFields,
  type InvitationInput,
  type TicketMode,
} from '../services/ticketFlow.js';
import {
  assistTicketField,
  generateTicketStory,
  openTicket,
  softDeleteTicketMemory,
  syncTicketMemory,
  type AssistDraft,
  type AssistField,
} from '../services/theaterFlow.js';
import { deleteTicketRollup } from '../services/ticketRollup.js';

/**
 * 剧目票夹路由（2026-12-15）。
 *
 * 一张票 = 一个剧目：票面大字 = 剧目名，PARTY A/B = AI 与「我」两位参演人，
 * 白色票根 = 世界观 / 分类。票背存导入的一整段提示词和拆出来的结构化字段。
 *
 * 两个特别端点：
 * - `/tickets/parse`：把一大段提示词拆成 char 身份 / user 身份 / 世界观 / 分类 /
 *   要用的世界书。**优先模型拆，模型不通时用本地标题规则兜底，绝不编造内容**。
 * - `/tickets/:id/messages`：剧目独立聊天页的消息；与主聊天分表，但记忆仍归主 AI
 *   （聊天走 /api/chat/stream，memories / memo 工具是同一套）。
 */

type TicketRow = typeof tickets.$inferSelect;

interface TicketBody {
  title?: string;
  no?: string;
  charName?: string;
  userName?: string;
  charIdentity?: string;
  userIdentity?: string;
  worldview?: string;
  category?: string;
  rawPrompt?: string;
  worldbookIds?: string[];
  sortOrder?: number;
  /* 夜航船 v4 */
  mode?: string;
  hook?: string;
  world?: string;
  recap?: string;
  content?: string;
  worldAuto?: boolean | number | string;
}

export interface TicketFields {
  title?: string;
  charIdentity?: string;
  userIdentity?: string;
  worldview?: string;
  category?: string;
  worldbookIds?: string[];
}

function parseIds(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function normalizeMode(v: unknown): TicketMode {
  return v === 'side' ? 'side' : 'roleplay';
}

/** worldAuto 入参归一：显式 true/1/'1' → 1，false/0/'0' → 0；其它/未传 → null（表示没带） */
function flagInput(v: unknown): number | null {
  if (v === true || v === 1 || v === '1') return 1;
  if (v === false || v === 0 || v === '0') return 0;
  return null;
}

/** ticket_messages.meta：解析成对象；老数据/坏数据 → null */
function parseMeta(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** ticket_messages.meta 入库：仅对象（或对象 JSON 字符串）；序列化后 >4000 字符忽略；不合法 → null */
function serializeMeta(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const text = JSON.stringify(obj);
    return text.length > 4000 ? null : text;
  } catch {
    return null;
  }
}

/**
 * M4（2026-12-18）clientId 幂等查重：同票同 clientId 的消息。
 * 默认只看未删的；`includeDeleted` 用于并发撞唯一索引后的兜底（索引含已软删行）。
 */
function findTicketMessageByClientId(ticketId: string, clientId: string, includeDeleted = false) {
  return (
    db
      .select()
      .from(ticketMessages)
      .all()
      .find((m) => m.ticketId === ticketId && m.clientId === clientId && (includeDeleted || m.deletedAt == null)) ?? null
  );
}

function toDTO(t: TicketRow) {
  return {
    id: t.id,
    title: t.title,
    no: t.no,
    mode: t.mode === 'side' ? ('side' as const) : ('roleplay' as const),
    charName: t.charName,
    userName: t.userName,
    charIdentity: t.charIdentity,
    userIdentity: t.userIdentity,
    worldview: t.worldview,
    category: t.category,
    hook: t.hook,
    world: t.world,
    recap: t.recap,
    content: t.content,
    story: t.story,
    worldAuto: !!t.worldAuto,
    openedAt: t.openedAt ?? null,
    generatedAt: t.generatedAt ?? null,
    memoryId: t.memoryId ?? null,
    rawPrompt: t.rawPrompt,
    worldbookIds: parseIds(t.worldbookIds),
    finalizedAt: t.finalizedAt,
    finalizedSummary: t.finalizedSummary,
    finalizeVersion: t.finalizeVersion,
    finalizedSourceCount: t.finalizedSourceCount ?? 0,
    sortOrder: t.sortOrder,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

function liveTickets(): TicketRow[] {
  return db
    .select()
    .from(tickets)
    .all()
    .filter((t) => t.deletedAt == null)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
}

function liveWorldbooks() {
  return db
    .select()
    .from(styleRules)
    .all()
    .filter((r) => r.deletedAt == null)
    .map((r) => ({ id: r.id, name: r.name, module: r.module, content: r.content, enabled: r.enabled }));
}

/* ------------------------------ 一键填写 ------------------------------ */

/** 本地规则：只认显式小标题 / `key: value` 行，找不到就留空，绝不猜 */
const FIELD_ALIASES: { key: keyof Omit<TicketFields, 'worldbookIds'>; names: string[] }[] = [
  { key: 'title', names: ['剧目名', '剧名', '剧本名', '剧目', '标题', 'title', 'name'] },
  {
    key: 'charIdentity',
    names: ['char身份', 'char 身份', 'char设定', 'char设定', 'char人设', '角色身份', '角色设定', 'AI身份', '对方身份', 'char', 'character'],
  },
  {
    key: 'userIdentity',
    names: ['user身份', 'user 身份', 'user设定', 'user人设', '用户身份', '用户设定', '我的人设', 'user', 'persona'],
  },
  { key: 'worldview', names: ['世界观', 'worldview', '世界设定', '背景设定', '背景'] },
  { key: 'category', names: ['分类', 'category', '题材', '归类', '标签'] },
];

const WORLDBOOK_ALIASES = ['世界书', 'worldbook', 'world info', '设定集', '要用的世界书'];

/** 从一行里试着认出字段名 + 冒号后的内容；认不出返回 null */
function matchHeading(line: string): { key: string; rest: string } | null {
  const clean = line.replace(/^\s*[#>*\-\d.、\s]*/, '').replace(/^\s*[【\[（(]/, '').trim();
  const m = /^([^\s:：\]】）)]{1,20}?)\s*(?:[\]】）)]|\s*[:：])\s*(.*)$/s.exec(clean);
  if (!m) return null;
  return { key: m[1].trim().toLowerCase(), rest: (m[2] ?? '').trim() };
}

function localParse(text: string, worldbooks: { id: string; name: string }[]): TicketFields {
  const out: TicketFields = {};
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const sections: Record<string, string[]> = {};
  let current: string | null = null;
  const allAlias = [...FIELD_ALIASES.flatMap((f) => f.names.map((n) => n.toLowerCase())), ...WORLDBOOK_ALIASES];

  for (const line of lines) {
    const heading = matchHeading(line);
    if (heading && allAlias.some((a) => a === heading.key || heading.key.startsWith(`${a} `))) {
      current = heading.key;
      sections[current] ??= [];
      if (heading.rest) sections[current].push(heading.rest);
      continue;
    }
    // 独立的标题行（如「## 世界观」下一行才是正文）
    const bare = line.replace(/^\s*[#>*\-\s]*/, '').replace(/[【\[\]】]/g, '').trim().toLowerCase();
    if (bare && allAlias.includes(bare)) {
      current = bare;
      sections[current] ??= [];
      continue;
    }
    if (current) sections[current].push(line);
  }

  const blockOf = (names: string[]) => {
    for (const n of names.map((x) => x.toLowerCase())) {
      const hit = sections[n];
      if (hit && hit.join('\n').trim()) return hit.join('\n').trim();
    }
    return '';
  };

  for (const f of FIELD_ALIASES) {
    const value = blockOf(f.names);
    if (value) out[f.key] = value.slice(0, 4000);
  }
  // 单行字段（title / category / worldview）只取第一行，避免整段设定糊进票面
  if (out.title) out.title = out.title.split('\n')[0].slice(0, 40);
  if (out.category) out.category = out.category.split('\n')[0].slice(0, 24);
  if (out.worldview) out.worldview = out.worldview.split('\n')[0].slice(0, 40);

  const wbSection = blockOf(WORLDBOOK_ALIASES);
  const haystack = `${wbSection}\n${text}`.toLowerCase();
  const picked = worldbooks.filter((w) => w.name && haystack.includes(w.name.toLowerCase())).map((w) => w.id);
  if (picked.length) out.worldbookIds = picked.slice(0, 12);
  return out;
}

const PARSE_SYSTEM = `你是提示词整理器，不是角色，不写台词。把用户导入的一大段角色扮演提示词拆成结构化字段。
只输出严格 JSON（不要代码块、不要解释），键固定为：
{"title":"","charIdentity":"","userIdentity":"","worldview":"","category":"","worldbookIds":[]}
- title：剧目/剧本名，没明确写就空字符串，不要编。
- charIdentity：AI（char / 角色）这一方的身份设定，保留原文要点。
- userIdentity：用户（user / 我）这一方的身份设定，保留原文要点。
- worldview：世界观/背景，只写一句到两句概括，没写就空字符串。
- category：题材/分类，一个短词，没写就空字符串。
- worldbookIds：从给定「可用世界书」里挑本剧目要用的 id 数组；没有合适的就空数组。只能填给定 id，不得发明。
所有值必须来自原文或给定的世界书列表，找不到就留空，绝对不要编造。`;

/** 模型输出可能带 ```json 围栏或前后废话，尽量把第一个 JSON 对象抠出来 */
function extractJson(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1));
    return typeof obj === 'object' && obj !== null ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function normalizeModelFields(obj: Record<string, unknown>, worldbooks: { id: string; name: string }[]): TicketFields {
  const str = (k: string, max: number) =>
    typeof obj[k] === 'string' ? (obj[k] as string).trim().slice(0, max) : '';
  const out: TicketFields = {
    title: str('title', 40),
    charIdentity: str('charIdentity', 4000),
    userIdentity: str('userIdentity', 4000),
    worldview: str('worldview', 40),
    category: str('category', 24),
  };
  const ids = Array.isArray(obj.worldbookIds) ? obj.worldbookIds : [];
  const valid = new Set(worldbooks.map((w) => w.id));
  const byName = new Map(worldbooks.map((w) => [w.name.toLowerCase(), w.id]));
  out.worldbookIds = ids
    .map((v) => {
      if (typeof v !== 'string') return '';
      if (valid.has(v)) return v;
      return byName.get(v.toLowerCase()) ?? '';
    })
    .filter(Boolean)
    .slice(0, 12) as string[];
  return out;
}

/* --------------------- 剧目聊天用的提示词块 --------------------- */

/**
 * 剧目聊天页走 /api/chat/stream，带上 ticketId 时把这块塞进 system prompt。
 * 只注入这张票选中的世界书，不动全局世界书开关；最近几条剧目对白也带进来，
 * 让世界书关键词扫描和上下文都能接上。长期记忆（memories / memo 工具）仍是主 AI 那套。
 */
export function ticketSystemBlock(ticketId: string): string {
  const ticket = db.select().from(tickets).all().find((t) => t.id === ticketId && t.deletedAt == null);
  if (!ticket) return '';
  const ids = parseIds(ticket.worldbookIds);
  const books = liveWorldbooks().filter((w) => ids.includes(w.id));
  const parts: string[] = [
    `【当前剧目】${ticket.title || '未命名剧目'}`,
    ticket.charName ? `AI 参演人：${ticket.charName}` : '',
    ticket.userName ? `我的参演人：${ticket.userName}` : '',
    ticket.charIdentity ? `【char 身份】\n${ticket.charIdentity}` : '',
    ticket.userIdentity ? `【user 身份】\n${ticket.userIdentity}` : '',
    ticket.worldview ? `【世界观】${ticket.worldview}` : '',
    ticket.category ? `【分类】${ticket.category}` : '',
  ];
  const canon = finalizedCanonBlock(ticket);
  if (canon) parts.unshift(canon);
  if (books.length) {
    parts.push(`【本剧目启用的世界书】\n${books.map((b) => `· ${b.name}\n${b.content}`).join('\n\n')}`);
  }
  if (ticket.rawPrompt) parts.push(`【剧目原始设定（供参考）】\n${ticket.rawPrompt.slice(0, 6000)}`);
  parts.push(
    [
      '【回复格式（必须遵守）】',
      '你是这出剧里的角色，不是助手。每条回复都写成「动作 + 台词」：',
      '1. 动作、神态、环境、旁白一律放进中文全角括号（）里，例如：（把伞往你那边偏了偏）；',
      '2. 说出口的台词直接写，不要加引号、不要加角色名、不要写“他说/她说”；',
      '3. 不要用星号 *、Markdown、标题、列表或代码块；',
      '4. 可以多段「（动作）台词」自然交替，但不要替用户说话，也不要替用户行动；',
      '5. 回复里至少有一段动作或台词，不要只做旁白解释。',
    ].join('\n'),
  );
  return parts.filter(Boolean).join('\n\n');
}

/** 剧目独立聊天的最近对白，供世界书关键词扫描 */
export function ticketRecentMessages(ticketId: string, limit = 8): string[] {
  return db
    .select()
    .from(ticketMessages)
    .all()
    .filter((m) => m.ticketId === ticketId && m.deletedAt == null)
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-limit)
    .map((m) => m.content)
    .filter(Boolean);
}

/* -------------------------------- 路由 -------------------------------- */

export async function ticketRoutes(app: FastifyInstance): Promise<void> {
  app.get('/tickets', async () => liveTickets().map(toDTO));

  app.get('/tickets/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const hit = liveTickets().find((t) => t.id === id);
    if (!hit) {
      reply.code(404).send({ message: '票不存在' });
      return;
    }
    return toDTO(hit);
  });

  app.post('/tickets', async (req, reply) => {
    const body = (req.body ?? {}) as TicketBody;
    const id = newId();
    const ts = now();
    const mode = normalizeMode(body.mode);
    const cast = getTicketCast();
    const worldAuto = flagInput(body.worldAuto);
    db.insert(tickets)
      .values({
        id,
        title: (body.title ?? '').trim().slice(0, 40) || (mode === 'side' ? '小剧场' : '未命名剧目'),
        no: (body.no ?? '').trim().slice(0, 20),
        charName: (body.charName ?? '').trim().slice(0, 24) || cast.charName,
        userName: (body.userName ?? '').trim().slice(0, 24) || cast.userName,
        charIdentity: (body.charIdentity ?? '').slice(0, 8000),
        userIdentity: (body.userIdentity ?? '').slice(0, 8000),
        worldview: (body.worldview ?? '').trim().slice(0, 40),
        category: (body.category ?? '').trim().slice(0, 24),
        mode,
        hook: (body.hook ?? '').trim().slice(0, 240),
        world: (body.world ?? '').trim().slice(0, 8000),
        recap: (body.recap ?? '').trim().slice(0, 8000),
        content: (body.content ?? '').slice(0, 20000),
        worldAuto: worldAuto ?? 0,
        rawPrompt: (body.rawPrompt ?? '').slice(0, 50000),
        worldbookIds: JSON.stringify(Array.isArray(body.worldbookIds) ? body.worldbookIds.slice(0, 30) : []),
        sortOrder: typeof body.sortOrder === 'number' ? body.sortOrder : ts,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    reply.code(201).send({ id, createdAt: ts });
  });

  app.patch('/tickets/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as TicketBody;
    const old = liveTicket(id);
    if (!old) {
      reply.code(404).send({ message: '票不存在' });
      return;
    }
    const set: Record<string, unknown> = { updatedAt: now() };
    if (body.title !== undefined) set.title = body.title.trim().slice(0, 40);
    if (body.no !== undefined) set.no = body.no.trim().slice(0, 20);
    if (body.charName !== undefined) set.charName = body.charName.trim().slice(0, 24);
    if (body.userName !== undefined) set.userName = body.userName.trim().slice(0, 24);
    if (body.charIdentity !== undefined) set.charIdentity = body.charIdentity.slice(0, 8000);
    if (body.userIdentity !== undefined) set.userIdentity = body.userIdentity.slice(0, 8000);
    if (body.worldview !== undefined) set.worldview = body.worldview.trim().slice(0, 40);
    if (body.category !== undefined) set.category = body.category.trim().slice(0, 24);
    if (body.mode !== undefined) set.mode = normalizeMode(body.mode);
    if (body.hook !== undefined) set.hook = (body.hook ?? '').trim().slice(0, 240);
    if (body.content !== undefined) set.content = (body.content ?? '').slice(0, 20000);
    // worldAuto 规则：显式传了就用显式的；world 真的变了但没带 worldAuto → 视为用户手改，置 0
    const worldAutoIn = flagInput(body.worldAuto);
    if (worldAutoIn !== null) set.worldAuto = worldAutoIn;
    if (body.world !== undefined) {
      const nextWorld = (body.world ?? '').trim().slice(0, 8000);
      set.world = nextWorld;
      if (worldAutoIn === null && nextWorld !== (old.world ?? '')) set.worldAuto = 0;
    }
    if (body.recap !== undefined) set.recap = (body.recap ?? '').trim().slice(0, 8000);
    if (body.rawPrompt !== undefined) set.rawPrompt = body.rawPrompt.slice(0, 50000);
    if (body.worldbookIds !== undefined) {
      set.worldbookIds = JSON.stringify(Array.isArray(body.worldbookIds) ? body.worldbookIds.slice(0, 30) : []);
    }
    if (body.sortOrder !== undefined) set.sortOrder = body.sortOrder;
    // 定稿后如果票面内容真的被改了（不是整表原样保存），自动解除“已定稿”状态，
    // 避免旧 canon 继续压着新设定；版本号保留，下次定稿会继续递增。
    if (old.finalizedAt && ticketContentChanged(old, body)) {
      set.finalizedAt = null;
      set.finalizedSummary = '';
    }
    const result = db.update(tickets).set(set).where(eq(tickets.id, id)).run();
    if (result.changes === 0) {
      reply.code(404).send({ message: '票不存在' });
      return;
    }
    // 已经开过船/写过记忆的票：内容改了同步更新长期记忆（best-effort）
    const fresh = liveTicket(id);
    if (fresh && (fresh.memoryId || fresh.openedAt != null || fresh.generatedAt != null)) {
      try {
        syncTicketMemory(id);
      } catch (err) {
        console.warn('同步剧目记忆失败（不影响保存）：', (err as Error).message);
      }
    }
    return { ok: true };
  });

  /* --------------------- 夜航船 v4：AI 代填 / 开船 / 小剧场重生成 --------------------- */

  /**
   * AI 代填 world / recap（不写库）：按聊天上下文 + 票面 + 记忆整理一段文字。
   * 成功 `{ text, source: 'model', note? }`；模型不可用/超时本地兜底 `source:'fallback'`；没素材 `none`。
   * 400 仅 field 非法。
   */
  app.post('/tickets/assist', async (req, reply) => {
    const body = (req.body ?? {}) as {
      field?: string;
      ticketId?: string;
      invitationId?: string;
      chatId?: string;
      draft?: Record<string, unknown> | null;
      existing?: string;
    };
    if (body.field !== 'world' && body.field !== 'recap') {
      reply.code(400).send({ message: 'field 只能是 world 或 recap', error: 'field 只能是 world 或 recap' });
      return;
    }
    const result = await assistTicketField({
      field: body.field as AssistField,
      ticketId: typeof body.ticketId === 'string' ? body.ticketId : undefined,
      invitationId: typeof body.invitationId === 'string' ? body.invitationId : undefined,
      chatId: typeof body.chatId === 'string' ? body.chatId : null,
      draft: body.draft && typeof body.draft === 'object' ? (body.draft as AssistDraft) : null,
      existing: typeof body.existing === 'string' ? body.existing : '',
    });
    return result;
  });

  /**
   * 开船：补空字段（对戏 world/recap、小剧场 story）+ 写长期记忆 + openedAt。
   * 幂等、best-effort：AI 步骤失败不挡开船；404 票不存在。
   */
  app.post('/tickets/:id/open', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { chatId?: string };
    const result = await openTicket(id, { chatId: typeof body.chatId === 'string' ? body.chatId : null });
    if (!result) {
      reply.code(404).send({ message: '票不存在', error: '票不存在' });
      return;
    }
    return { ticket: toDTO(result.ticket), filled: result.filled, firstOpen: result.firstOpen };
  });

  /** 小剧场重生成：对戏票 400；模型失败 502（旧正文保留）；404 票不存在。 */
  app.post('/tickets/:id/generate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { chatId?: string };
    const t = liveTicket(id);
    if (!t) {
      reply.code(404).send({ message: '票不存在', error: '票不存在' });
      return;
    }
    if (t.mode !== 'side') {
      reply.code(400).send({ message: '对戏票没有小剧场正文', error: '对戏票没有小剧场正文' });
      return;
    }
    try {
      const fresh = await generateTicketStory(id, { chatId: typeof body.chatId === 'string' ? body.chatId : null });
      return { ticket: toDTO(fresh) };
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'TICKET_NOT_FOUND') {
        reply.code(404).send({ message: '票不存在', error: '票不存在' });
        return;
      }
      console.warn('小剧场重生成失败：', msg);
      reply.code(502).send({ message: '小剧场没写出来，稍后再试', error: '小剧场没写出来，稍后再试' });
    }
  });

  /* ------------------------- 戏外邀请 ------------------------- */

  app.get('/tickets/invitations', async () => {
    const inv = invitationPending();
    return inv ? { pending: invitationToDTO(inv) } : { pending: null };
  });

  /** 夜航船船票详情（开拍页点开船票进入 /tickets/invitations/:id 时读取；任意状态都可读） */
  app.get('/tickets/invitations/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const invitation = invitationById(id);
    if (!invitation) {
      reply.code(404).send({ message: '这张船票不存在', error: '这张船票不存在' });
      return;
    }
    return { invitation: invitationToDTO(invitation) };
  });

  /**
   * 夜航船船票原地修改（开拍页编辑保存 / 聊天里 AI 用 revise_invitation 走同一套逻辑）。
   * 只有 pending 能改；只认 InvitationInput 里的字段，其它字段（status/source/ticketId/...）一律忽略。
   * 成功返回 { invitation }；404 不存在；409 已处理；400 没传任何可改字段。
   */
  app.patch('/tickets/invitations/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const current = invitationById(id);
    if (!current) {
      reply.code(404).send({ message: '这张船票不存在', error: '这张船票不存在' });
      return;
    }
    if (current.status !== 'pending') {
      reply.code(409).send({
        message: '这张船票已经处理过了，不能再改',
        error: '这张船票已经处理过了，不能再改',
      });
      return;
    }
    const raw = req.body;
    const body: InvitationInput = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as InvitationInput) : {};
    const result = updateInvitation(id, body);
    if (!result.ok) {
      if (result.code === 'not_found') {
        reply.code(404).send({ message: result.message, error: result.message });
      } else if (result.code === 'not_pending') {
        reply.code(409).send({ message: result.message, error: result.message });
      } else {
        reply.code(400).send({ message: result.message, error: result.message });
      }
      return;
    }
    return { invitation: invitationToDTO(result.invitation) };
  });

  app.post('/tickets/invitations', async (req, reply) => {
    const body = (req.body ?? {}) as InvitationInput;
    const result = createInvitation(body, { source: 'page' });
    if (!result.ok) {
      const code = result.code === 'invalid' ? 400 : 429;
      reply.code(code).send({ message: result.message, error: result.message });
      return;
    }
    return { invitation: invitationToDTO(result.invitation) };
  });

  app.post('/tickets/invitations/:id/accept', async (req, reply) => {
    const { id } = req.params as { id: string };
    const result = acceptInvitation(id);
    if (!result.ok) {
      reply.code(409).send({ message: result.message });
      return;
    }
    return { ok: true, ticketId: result.ticketId };
  });

  app.post('/tickets/invitations/:id/decline', async (req, reply) => {
    const { id } = req.params as { id: string };
    // M8（C3，2026-12-19）：婉拒时可以顺手说一句「今天先别找我」/「最近不想开新戏」。
    // 先把 body 校验完再动邀请——非法 mute 不应该把邀请顺手婉拒掉。
    const body = (req.body ?? {}) as { mute?: string };
    const mute = body.mute;
    if (mute !== undefined && mute !== 'today' && mute !== 'ticket') {
      reply.code(400).send({ error: 'mute 只能是 today 或 ticket', message: 'mute 只能是 today 或 ticket' });
      return;
    }
    const result = declineInvitation(id);
    if (!result.ok) {
      reply.code(409).send({ message: '这张邀请已经不在场了' });
      return;
    }
    const ts = now();
    if (mute === 'today') setMuteUntil(ts + 24 * 3600 * 1000);
    if (mute === 'ticket') setTicketMuteUntil(ts + 7 * 24 * 3600 * 1000);
    return { ok: true, muteUntil: getMuteUntil(), ticketMuteUntil: getTicketMuteUntil() };
  });

  app.post('/tickets/invitations/:id/regenerate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as InvitationInput;
    const result = swapInvitation(id, body);
    if (!result.ok) {
      reply.code(409).send({ message: result.message });
      return;
    }
    return { invitation: invitationToDTO(result.invitation) };
  });

  /* ------------------------- 聊天内定稿 ------------------------- */

  app.post('/tickets/:id/finalize/propose', async (req, reply) => {
    const { id } = req.params as { id: string };
    const result = await proposeFinalize(id);
    if (!result.ok) {
      reply.code(404).send({ message: result.message });
      return;
    }
    return result.proposal;
  });

  app.post('/tickets/:id/finalize', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { fields?: Partial<FinalizeFields>; summary?: string; sourceCount?: number };
    const result = applyFinalize(id, body);
    if (!result.ok) {
      reply.code(404).send({ message: result.message });
      return;
    }
    return { ok: true, version: result.version, ticket: toDTO(liveTicket(id)!) };
  });

  app.post('/tickets/:id/finalize/undo', async (req, reply) => {
    const { id } = req.params as { id: string };
    const result = undoFinalize(id);
    if (!result.ok) {
      reply.code(409).send({ message: result.message });
      return;
    }
    return { ok: true, ticket: toDTO(liveTicket(id)!) };
  });

  app.delete('/tickets/:id', async (req) => {
    const { id } = req.params as { id: string };
    const ts = now();
    const target = liveTickets().find((t) => t.id === id);
    db.update(tickets).set({ deletedAt: ts, updatedAt: ts }).where(eq(tickets.id, id)).run();
    // 夜航船 v4：票删了，关联的长期记忆（对戏/小剧场）也软删，避免已删剧目继续被回忆到。
    try {
      softDeleteTicketMemory(id);
    } catch (err) {
      console.warn('删除剧目记忆失败（不影响删票）：', (err as Error).message);
    }
    // 票背的独立聊天随票一起消失；否则消息会变成可被 /messages 读到的孤儿。
    db.update(ticketMessages).set({ deletedAt: ts }).where(eq(ticketMessages.ticketId, id)).run();
    // M9（B4）：票删了，滚动摘要缓存（ticket_rollups）也一并清掉
    deleteTicketRollup(id);
    // 只清理这张票单独导入、且没有被其他票引用的世界书；不碰全局/其他票仍在用的条目。
    if (target) {
      const otherIds = new Set(
        liveTickets()
          .filter((t) => t.id !== id)
          .flatMap((t) => parseIds(t.worldbookIds)),
      );
      for (const wid of parseIds(target.worldbookIds)) {
        if (otherIds.has(wid)) continue;
        const rule = db.select().from(styleRules).all().find((r) => r.id === wid && r.deletedAt == null);
        if (rule && (rule.module || '').startsWith('剧目 · ')) {
          db.update(styleRules).set({ deletedAt: ts }).where(eq(styleRules.id, wid)).run();
        }
      }
    }
    return { ok: true };
  });

  /** 一键填写：模型拆优先，本地标题规则兜底；都不行就明确报 none，不编造 */
  app.post('/tickets/parse', async (req) => {
    const body = (req.body ?? {}) as { text?: string };
    const text = (body.text ?? '').slice(0, 50000);
    if (!text.trim()) return { fields: {}, source: 'none', note: '还没有导入提示词' };
    const worldbooks = liveWorldbooks();
    const local = localParse(text, worldbooks);

    try {
      const config = getAdapterConfig();
      if (!config.baseUrl?.trim()) throw new Error('没有可用的模型 Base URL');
      const adapter = openaiCompatibleAdapter(config);
      const bookList = worldbooks
        .slice(0, 80)
        .map((w) => `- ${w.id} | ${w.name}`)
        .join('\n');
      const res = await adapter.complete(
        {
          model: getModelConfig().model,
          messages: [
            { role: 'system', content: PARSE_SYSTEM },
            {
              role: 'user',
              content: `【可用世界书（id | 名称）】\n${bookList || '（暂无）'}\n\n【待整理的提示词】\n${text}`,
            },
          ],
          temperature: 0,
          maxTokens: 1600,
        },
        { signal: AbortSignal.timeout(30000) },
      );
      const obj = extractJson(res.content ?? '');
      if (!obj) throw new Error('模型没有返回 JSON');
      const model = normalizeModelFields(obj, worldbooks);
      // 模型漏掉的字段用本地规则补上，仍不猜
      const fields: TicketFields = { ...model };
      for (const f of FIELD_ALIASES) {
        if (!fields[f.key] && local[f.key]) fields[f.key] = local[f.key];
      }
      if (!(fields.worldbookIds?.length) && local.worldbookIds?.length) fields.worldbookIds = local.worldbookIds;
      return { fields, source: 'model', note: '模型拆分，缺的字段由本地规则补齐' };
    } catch (err) {
      console.warn('剧目票一键填写：模型不可用，回退本地规则 ——', (err as Error).message);
      const hasAny = Object.values(local).some((v) => (Array.isArray(v) ? v.length > 0 : !!v));
      return {
        fields: local,
        source: hasAny ? 'local' : 'none',
        note: hasAny ? '模型不可用，按提示词里的小标题/字段行拆出来的' : '模型不可用，也没有认出明确的字段标题；请手动填写',
      };
    }
  });

  /* ------------------- 剧目独立聊天页的消息（记忆仍归主 AI） ------------------- */

  app.get('/tickets/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!liveTickets().some((t) => t.id === id)) {
      reply.code(404).send({ message: '票不存在' });
      return;
    }
    return db
      .select()
      .from(ticketMessages)
      .all()
      .filter((m) => m.ticketId === id && m.deletedAt == null)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        meta: parseMeta(m.meta),
        createdAt: m.createdAt,
      }));
  });

  app.post('/tickets/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!liveTickets().some((t) => t.id === id)) {
      reply.code(404).send({ message: '票不存在' });
      return;
    }
    const body = (req.body ?? {}) as { role?: string; content?: string; meta?: unknown; clientId?: unknown };
    const role = body.role === 'assistant' ? 'assistant' : 'user';
    const content = (body.content ?? '').slice(0, 20000);
    if (!content.trim()) {
      reply.code(400).send({ message: 'content 必填' });
      return;
    }
    // M4（2026-12-18）：clientId 幂等键 —— trim、≤120 字、忽略空串；同票同 clientId 已存在（未删）→ 200 返回已有行。
    // 不同票可同 clientId（唯一索引是 (ticket_id, client_id)）；不重复插入、不改已有行、不触发任何派生逻辑。
    const clientId = typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim().slice(0, 120) : null;
    if (clientId) {
      const existing = findTicketMessageByClientId(id, clientId);
      if (existing) {
        reply.code(200).send({ id: existing.id, createdAt: existing.createdAt });
        return;
      }
    }
    const mid = newId();
    const ts = now();
    try {
      db.insert(ticketMessages)
        .values({ id: mid, ticketId: id, role, content, meta: serializeMeta(body.meta), clientId, createdAt: ts })
        .run();
    } catch (err) {
      // 并发重放撞上 idx_ticket_messages_client_id：再查一次，已有行（含已软删）就按幂等返回 200。
      if (clientId) {
        const existing = findTicketMessageByClientId(id, clientId, true);
        if (existing) {
          reply.code(200).send({ id: existing.id, createdAt: existing.createdAt });
          return;
        }
      }
      throw err;
    }
    reply.code(201).send({ id: mid, createdAt: ts });
  });

  /**
   * M4（2026-12-18）：PATCH /tickets/:id/messages/:msgId —— 重写 / 版本切换。
   * body { content?, meta? }（至少一项）：只更新传入字段；meta 整体替换；content 存 trim 后值（0..20000）。
   * 成功 200 { ok:true, id, role, content, meta, createdAt }（meta 为解析后的对象）。
   */
  app.patch('/tickets/:id/messages/:msgId', async (req, reply) => {
    const { id, msgId } = req.params as { id: string; msgId: string };
    if (!liveTickets().some((t) => t.id === id)) {
      reply.code(404).send({ message: '票不存在' });
      return;
    }
    const body = (req.body ?? {}) as { content?: unknown; meta?: unknown };
    const msg = db
      .select()
      .from(ticketMessages)
      .all()
      .find((m) => m.id === msgId && m.ticketId === id && m.deletedAt == null);
    if (!msg) {
      reply.code(404).send({ message: '消息不存在' });
      return;
    }
    const hasContent = body.content !== undefined;
    const hasMeta = body.meta !== undefined;
    if (!hasContent && !hasMeta) {
      reply.code(400).send({ message: '没有要更新的字段（content 或 meta 至少传一项）' });
      return;
    }
    const set: { content?: string; meta?: string | null } = {};
    if (hasContent) {
      if (typeof body.content !== 'string' || !body.content.trim()) {
        reply.code(400).send({ message: 'content 不能为空' });
        return;
      }
      set.content = body.content.trim().slice(0, 20000);
    }
    if (hasMeta) set.meta = serializeMeta(body.meta);
    db.update(ticketMessages).set(set).where(eq(ticketMessages.id, msgId)).run();
    // M9（B4）：重写 / 版本切换后旧的滚动摘要可能不再准确，缓存作废（下次聊天按需重建）
    deleteTicketRollup(id);
    const content = set.content ?? msg.content;
    const metaRaw = hasMeta ? (set.meta ?? null) : msg.meta;
    return {
      ok: true,
      id: msg.id,
      role: msg.role,
      content,
      meta: parseMeta(metaRaw),
      createdAt: msg.createdAt,
    };
  });

  /**
   * M4（2026-12-18）：DELETE /tickets/:id/messages/:msgId —— 删除单次 / 删除这条及之后。
   * 无 after：只软删这一条；`?after=1`：按 createdAt（同刻按 rowid/插入顺序）软删本条及之后（含本条）。
   * 成功 200 { ok:true, deleted:<新删条数> }；已软删的消息再删 → 404「消息不存在」。
   * 既有 DELETE /tickets/:id/messages（清空全部）保持不动。
   */
  app.delete('/tickets/:id/messages/:msgId', async (req, reply) => {
    const { id, msgId } = req.params as { id: string; msgId: string };
    if (!liveTickets().some((t) => t.id === id)) {
      reply.code(404).send({ message: '票不存在' });
      return;
    }
    const after = ((req.query ?? {}) as { after?: string }).after === '1';
    const rows = db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, id)).all();
    const target = rows.find((m) => m.id === msgId && m.deletedAt == null);
    if (!target) {
      reply.code(404).send({ message: '消息不存在' });
      return;
    }
    const ts = now();
    if (!after) {
      db.update(ticketMessages).set({ deletedAt: ts }).where(eq(ticketMessages.id, target.id)).run();
      // M9（B4）：删了消息，滚动摘要缓存作废
      deleteTicketRollup(id);
      return { ok: true, deleted: 1 };
    }
    // 稳定排序：createdAt 相同时保持 SQLite 扫描/索引顺序（= rowid 插入顺序）。
    const ordered = rows
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((m) => m.id);
    const from = ordered.indexOf(target.id);
    const range = from >= 0 ? ordered.slice(from) : [target.id];
    let deleted = 0;
    for (const mid of range) {
      const hit = rows.find((m) => m.id === mid);
      if (!hit || hit.deletedAt != null) continue;
      db.update(ticketMessages).set({ deletedAt: ts }).where(eq(ticketMessages.id, mid)).run();
      deleted += 1;
    }
    // M9（B4）：删了本条及之后的消息，滚动摘要缓存作废
    deleteTicketRollup(id);
    return { ok: true, deleted };
  });

  app.delete('/tickets/:id/messages', async (req) => {
    const { id } = req.params as { id: string };
    db.update(ticketMessages).set({ deletedAt: now() }).where(eq(ticketMessages.ticketId, id)).run();
    // M9（B4）：清空票聊后滚动摘要缓存一并清掉
    deleteTicketRollup(id);
    return { ok: true };
  });
}
