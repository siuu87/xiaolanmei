import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { tickets, ticketMessages, styleRules } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from './stations.js';
import {
  acceptInvitation,
  applyFinalize,
  clearFinalized,
  createInvitation,
  declineInvitation,
  finalizedCanonBlock,
  invitationPending,
  liveTicket,
  nextTicketNo,
  proposeFinalize,
  swapInvitation,
  ticketContentChanged,
  undoFinalize,
  type FinalizeFields,
  type InvitationInput,
} from '../services/ticketFlow.js';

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

function toDTO(t: TicketRow) {
  return {
    id: t.id,
    title: t.title,
    no: t.no,
    charName: t.charName,
    userName: t.userName,
    charIdentity: t.charIdentity,
    userIdentity: t.userIdentity,
    worldview: t.worldview,
    category: t.category,
    rawPrompt: t.rawPrompt,
    worldbookIds: parseIds(t.worldbookIds),
    finalizedAt: t.finalizedAt,
    finalizedSummary: t.finalizedSummary,
    finalizeVersion: t.finalizeVersion,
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
    db.insert(tickets)
      .values({
        id,
        title: (body.title ?? '').trim().slice(0, 40) || '未命名剧目',
        no: (body.no ?? '').trim().slice(0, 20),
        charName: (body.charName ?? '').trim().slice(0, 24),
        userName: (body.userName ?? '').trim().slice(0, 24),
        charIdentity: (body.charIdentity ?? '').slice(0, 8000),
        userIdentity: (body.userIdentity ?? '').slice(0, 8000),
        worldview: (body.worldview ?? '').trim().slice(0, 40),
        category: (body.category ?? '').trim().slice(0, 24),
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
    return { ok: true };
  });

  /* ------------------------- 戏外邀请 ------------------------- */

  app.get('/tickets/invitations', async () => {
    const inv = invitationPending();
    return inv ? { pending: inv } : { pending: null };
  });

  app.post('/tickets/invitations', async (req, reply) => {
    const body = (req.body ?? {}) as InvitationInput;
    const result = createInvitation(body, { source: 'page' });
    if (!result.ok) {
      reply.code(429).send({ message: result.message });
      return;
    }
    return { invitation: result.invitation };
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
    const result = declineInvitation(id);
    if (!result.ok) {
      reply.code(409).send({ message: '这张邀请已经不在场了' });
      return;
    }
    return { ok: true };
  });

  app.post('/tickets/invitations/:id/regenerate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as InvitationInput;
    const result = swapInvitation(id, body);
    if (!result.ok) {
      reply.code(409).send({ message: result.message });
      return;
    }
    return { invitation: result.invitation };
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
    // 票背的独立聊天随票一起消失；否则消息会变成可被 /messages 读到的孤儿。
    db.update(ticketMessages).set({ deletedAt: ts }).where(eq(ticketMessages.ticketId, id)).run();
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
      .map((m) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt }));
  });

  app.post('/tickets/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!liveTickets().some((t) => t.id === id)) {
      reply.code(404).send({ message: '票不存在' });
      return;
    }
    const body = (req.body ?? {}) as { role?: string; content?: string };
    const role = body.role === 'assistant' ? 'assistant' : 'user';
    const content = (body.content ?? '').slice(0, 20000);
    if (!content.trim()) {
      reply.code(400).send({ message: 'content 必填' });
      return;
    }
    const mid = newId();
    const ts = now();
    db.insert(ticketMessages).values({ id: mid, ticketId: id, role, content, createdAt: ts }).run();
    reply.code(201).send({ id: mid, createdAt: ts });
  });

  app.delete('/tickets/:id/messages', async (req) => {
    const { id } = req.params as { id: string };
    db.update(ticketMessages).set({ deletedAt: now() }).where(eq(ticketMessages.ticketId, id)).run();
    return { ok: true };
  });
}
