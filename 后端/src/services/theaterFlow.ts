import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memories, messages as messagesTable, ticketMessages, tickets } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from '../routes/stations.js';
import { buildMemoryContext, retrieveMemories } from '../routes/memories.js';
import { buildSystemPrompt } from '../routes/prompts.js';
import { ticketSystemBlock } from '../routes/tickets.js';
import {
  getTicketCast,
  invitationById,
  liveTicket,
  nextTicketNo,
  type InviteRow,
  type TicketMode,
} from './ticketFlow.js';

/**
 * 夜航船 v4（2026-12-17）：对戏 / 小剧场两种票的生成与开船流程。
 *
 * - 对戏（roleplay）：开船时补空字段（world/recap，AI 代填，不挡开船）、写一条 source='ticket' 的长期记忆；
 * - 小剧场（side）：聊天里 `$暂停…` 指令非流式生成一段完整故事，存成一张 side 票 + source='theater' 记忆；
 *   `POST /tickets/:id/generate` 可按 content 指令重生成 story；
 * - `POST /tickets/assist`：按聊天上下文/票面/记忆代填 world 或 recap，只返回文字、不写库；
 * - `POST /tickets/:id/open`：开船（幂等；失败不挡开船）。
 *
 * 所有 AI 步骤都是 best-effort：模型不可用/超时时走本地兜底或直接跳过，不让开船失败。
 */

type TicketRow = typeof tickets.$inferSelect;

/* ------------------------------ 小剧场指令解析 ------------------------------ */

export interface TheaterCommand {
  /** 指令原文（trim 后的整条消息） */
  instruction: string;
  /** 标题：优先取指令里第一个《…》/“…”/「…」/…，没有则「小剧场 · M月D日」 */
  title: string;
  /** 目标字数：解析「N 字 / 不少于 N 字」，clamp 300–8000，默认 1500 */
  chars: number;
}

const DEFAULT_THEATER_CHARS = 1500;

/** 只有 `$暂停…` 开头才算小剧场指令（其它 `$` 消息正常走聊天）。 */
export function isTheaterCommand(text: string): boolean {
  return typeof text === 'string' && /^\$\s*暂停/.test(text.trim());
}

function extractTheaterTitle(text: string): string {
  const patterns = [/《([^》\n]{1,60})》/, /“([^”\n]{1,60})”/, /「([^」\n]{1,60})」/, /"([^"\n]{1,60})"/];
  let best: { index: number; title: string } | null = null;
  for (const re of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const title = (m[1] ?? '').trim().slice(0, 40);
    if (!title) continue;
    if (!best || m.index < best.index) best = { index: m.index, title };
  }
  if (best) return best.title;
  const d = new Date();
  return `小剧场 · ${d.getMonth() + 1}月${d.getDate()}日`;
}

function extractTheaterChars(text: string): number {
  const m = /不少于\s*(\d+)\s*字/.exec(text) ?? /约?\s*(\d+)\s*字/.exec(text);
  if (!m) return DEFAULT_THEATER_CHARS;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return DEFAULT_THEATER_CHARS;
  return Math.max(300, Math.min(8000, Math.round(n)));
}

export function parseTheaterCommand(text: string): TheaterCommand {
  const instruction = (text ?? '').trim();
  return {
    instruction,
    title: extractTheaterTitle(instruction),
    chars: extractTheaterChars(instruction),
  };
}

/** 模型输出清洗：去 ``` 围栏、去一句客套开场白、去首尾空白。 */
function cleanStory(raw: string): string {
  let t = (raw ?? '').replace(/\r\n/g, '\n').trim();
  t = t.replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '').trim();
  const lines = t.split('\n');
  if (
    lines.length > 1 &&
    lines[0].length <= 32 &&
    /[：:]\s*$/.test(lines[0]) &&
    /(好的|当然|这是|以下是|小剧场|故事|如下|给你写)/.test(lines[0])
  ) {
    t = lines.slice(1).join('\n').trim();
  }
  return t;
}

const THEATER_INSTRUCTION = [
  '【小剧场：最高优先级】',
  '这是一段小剧场：只写一段完整的故事，可以有动作、对白、氛围与画面；不解释、不提问、不续写当前聊天、不向用户发问。',
  '按小剧场指令的要求写：题材、人物、风格、字数都照做；动作/神态可写在括号里。',
  '直接输出故事正文：不要标题、不要 markdown、不要代码块、不要前言后语。',
].join('\n');

function theaterMaxTokens(chars: number): number {
  return chars >= 3000 ? 7000 : Math.max(1200, Math.min(7000, chars * 2 + 400));
}

/* ------------------------------ 模型调用小工具 ------------------------------ */

function abortSignalFor(ms: number, external?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  if (!external) return timeout;
  const anyFn = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyFn === 'function') return anyFn([timeout, external]);
  return timeout;
}

const adapter = openaiCompatibleAdapter;

function modelCallConfig(): { model: string } {
  const cfg = getAdapterConfig();
  const baseUrl = (cfg.baseUrl ?? '').trim();
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) throw new Error('没有配置可用的模型接口');
  const model = (getModelConfig().model ?? '').trim();
  if (!model) throw new Error('没有配置可用的模型');
  return { model };
}

function truncateFlat(text: string, max: number): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1))}…`;
}

/* ------------------------------ 长期记忆同步 ------------------------------ */

function buildRoleplayMemoryContent(t: TicketRow): string {
  const cast = getTicketCast();
  const a = (t.charName || cast.charName || 'TA').slice(0, 24);
  const b = (t.userName || cast.userName || '我').slice(0, 24);
  const title = (t.title || '未命名剧目').slice(0, 40);
  const hook = truncateFlat(t.hook || '', 140);
  const world = truncateFlat(t.world || '', 450);
  const recap = truncateFlat(t.recap || '', 450);
  let content = `【对戏】《${title}》｜参演：${a} × ${b}｜一句话：${hook || '（未写）'}｜世界观/背景：${world || '（未写）'}｜前情提要：${recap || '（未写）'}`;
  if (content.length > 1500) content = `${content.slice(0, 1499)}…`;
  return content;
}

function buildTheaterMemoryContent(t: TicketRow): string {
  const title = (t.title || '小剧场').slice(0, 40);
  return `【小剧场】《${title}》：${t.story ?? ''}`;
}

/**
 * 新建/更新剧目票关联的长期记忆（幂等）：
 * - 对戏（roleplay）→ source='ticket'、importance=3、`【对戏】…` 设定摘要；
 * - 小剧场（side）→ source='theater'、importance=4、`【小剧场】《标题》：全文`（正文为空时不写，避免空记忆）；
 * - 已有 memoryId 则原地更新（含被软删过的记忆恢复 active），否则新建并回写 tickets.memoryId。
 */
export function syncTicketMemory(ticketId: string): string | null {
  const t = db.select().from(tickets).all().find((x) => x.id === ticketId);
  if (!t) return null;
  const isSide = t.mode === 'side';
  if (isSide && !(t.story ?? '').trim()) return t.memoryId ?? null;
  const ts = now();
  const content = isSide ? buildTheaterMemoryContent(t) : buildRoleplayMemoryContent(t);
  const source = isSide ? 'theater' : 'ticket';
  const importance = isSide ? 4 : 3;
  if (t.memoryId) {
    const existing = db.select().from(memories).all().find((m) => m.id === t.memoryId);
    if (existing) {
      db.update(memories)
        .set({ content, category: 'event', source, importance, active: true, deletedAt: null, updatedAt: ts })
        .where(eq(memories.id, existing.id))
        .run();
      return existing.id;
    }
  }
  const mid = newId();
  db.insert(memories)
    .values({
      id: mid,
      category: 'event',
      content,
      source,
      relatedEntity: null,
      importance,
      active: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    })
    .run();
  db.update(tickets).set({ memoryId: mid }).where(eq(tickets.id, ticketId)).run();
  return mid;
}

/** 软删剧目票关联的长期记忆（DELETE /tickets/:id 时调用）；返回是否删了记忆。 */
export function softDeleteTicketMemory(ticketId: string): boolean {
  const t = db.select().from(tickets).all().find((x) => x.id === ticketId);
  const mid = t?.memoryId;
  if (!mid) return false;
  const ts = now();
  const res = db
    .update(memories)
    .set({ deletedAt: ts, active: false, updatedAt: ts })
    .where(eq(memories.id, mid))
    .run();
  return Number(res.changes ?? 0) > 0;
}

/* ------------------------------ 票卡 ------------------------------ */

export interface TicketCard {
  ticketId: string;
  title: string;
  no: string;
  mode: TicketMode;
  charName: string;
  userName: string;
  worldview: string;
  category: string;
  hook: string;
  storyChars?: number;
  generatedAt: number | null;
}

/** 聊天里 `ticket_sent` 事件 / `ticket_messages.meta.ticket` 用的票卡摘要。 */
export function buildTicketCard(t: TicketRow): TicketCard {
  const card: TicketCard = {
    ticketId: t.id,
    title: t.title || (t.mode === 'side' ? '小剧场' : '未命名剧目'),
    no: t.no || '',
    mode: t.mode === 'side' ? 'side' : 'roleplay',
    charName: t.charName || '',
    userName: t.userName || '',
    worldview: t.worldview || '',
    category: t.category || '',
    hook: t.hook || '',
    generatedAt: t.generatedAt ?? null,
  };
  if (t.story && t.story.length > 0) card.storyChars = t.story.length;
  return card;
}

/* ------------------------------ 上下文读取 ------------------------------ */

export interface TheaterHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

function normalizeDialog(rows: { role: string; content: string }[], limit: number): TheaterHistoryItem[] {
  return rows
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && (m.content ?? '').trim())
    .map((m) => ({ role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const), content: m.content }))
    .slice(-limit);
}

/** 主聊天最近 ≤limit 条（user/assistant，跳过空）；chatId 缺省取最近活跃会话。 */
export function recentMainChat(chatId?: string | null, limit = 16): TheaterHistoryItem[] {
  let cid = (chatId ?? '').trim();
  if (!cid) {
    const latest = db
      .select({ conversationId: messagesTable.conversationId })
      .from(messagesTable)
      .where(and(isNull(messagesTable.deletedAt), inArray(messagesTable.role, ['user', 'assistant'])))
      .orderBy(desc(messagesTable.createdAt))
      .limit(1)
      .get();
    cid = latest?.conversationId ?? '';
  }
  if (!cid) return [];
  const rows = db
    .select()
    .from(messagesTable)
    .where(and(eq(messagesTable.conversationId, cid), isNull(messagesTable.deletedAt)))
    .all()
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && (m.content ?? '').trim())
    .sort((a, b) => a.createdAt - b.createdAt);
  return normalizeDialog(rows, limit);
}

export function recentTicketChat(ticketId: string, limit = 16): TheaterHistoryItem[] {
  const rows = db
    .select()
    .from(ticketMessages)
    .all()
    .filter((m) => m.ticketId === ticketId && m.deletedAt == null)
    .sort((a, b) => a.createdAt - b.createdAt);
  return normalizeDialog(rows, limit);
}

/* ------------------------------ AI 代填：assist ------------------------------ */

export type AssistField = 'world' | 'recap';

export interface AssistDraft {
  title?: string;
  hook?: string;
  charName?: string;
  userName?: string;
  world?: string;
  recap?: string;
  content?: string;
}

export interface AssistTicketFieldInput {
  field: AssistField;
  ticketId?: string;
  invitationId?: string;
  ticket?: TicketRow | null;
  invitation?: InviteRow | null;
  chatId?: string | null;
  draft?: AssistDraft | null;
  /** 已有草稿：有值时在其基础上整理/续写，而不是另起 */
  existing?: string;
}

export interface AssistTicketFieldResult {
  text: string;
  source: 'model' | 'fallback' | 'none';
  note?: string;
}

function cleanAssistText(raw: string): string {
  let t = (raw ?? '').replace(/\r\n/g, '\n').trim();
  t = t.replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '').trim();
  t = t.replace(/^(?:世界观\s*[\/／]?\s*背景|世界观|背景|前情提要|前情|剧情总结|总结)\s*[:：]\s*/, '').trim();
  t = t.replace(/^[「『“"']+/, '').replace(/[」』”"']+$/, '').trim();
  if (t.length > 400) t = `${t.slice(0, 399)}…`;
  return t;
}

function assistFallback(
  field: AssistField,
  info: { title: string; hook: string; charName: string; userName: string; category: string; content: string },
  existing: string,
): AssistTicketFieldResult {
  if (existing) {
    return { text: existing, source: 'fallback', note: '模型没回上来，先保留你原来的草稿' };
  }
  if (field === 'world') {
    const { title, hook, charName, userName, category, content } = info;
    if (!title && !hook && !charName && !userName && !category && !content) {
      return { text: '', source: 'none', note: '模型没回上来，票面信息也太少；先写一句或稍后再试' };
    }
    const a = charName || 'TA';
    const b = userName || '我';
    const subject = title ? `《${title}》` : '这出戏';
    const lead = `${subject}是一出${category ? `${category}题材的` : ''}${a}与${b}的故事。`;
    const basis = hook || content;
    const second = basis ? `故事从「${truncateFlat(basis, 60)}」说起。` : '';
    return {
      text: `${lead}${second}`,
      source: 'fallback',
      note: '模型没回上来，先按票面信息拼了一段背景；稍后可以再点一次 AI 代填',
    };
  }
  const basis = info.hook || info.title;
  if (!basis) return { text: '', source: 'none', note: '模型没回上来，票面信息也太少；先写一句或稍后再试' };
  return {
    text: `上一段说到：${truncateFlat(basis, 80)}。`,
    source: 'fallback',
    note: '模型没回上来，先按票面信息写了前情提要；稍后可以再点一次按剧情总结',
  };
}

function formatTranscript(items: TheaterHistoryItem[], perMessage = 320): string {
  if (items.length === 0) return '（没有聊天记录）';
  return items
    .map((m) => `${m.role === 'user' ? 'TA' : 'AI'}：${truncateFlat(m.content, perMessage)}`)
    .join('\n');
}

/**
 * AI 代填 / 按剧情总结 world 或 recap（不写库）。
 * 模型不可用/失败/超时 → 本地兜底：existing 有值原样返回；否则按票面信息拼 1–2 句；都没有 → source:'none'。
 */
export async function assistTicketField(input: AssistTicketFieldInput): Promise<AssistTicketFieldResult> {
  const field: AssistField = input.field;
  const ticket = input.ticket ?? (input.ticketId ? liveTicket(input.ticketId) : null);
  const invitation = input.invitation ?? (input.invitationId ? invitationById(input.invitationId) : null);
  const draft = input.draft ?? null;
  const existing = (input.existing ?? '').trim();
  const info = {
    title: (ticket?.title || invitation?.title || draft?.title || '').trim(),
    hook: (ticket?.hook || invitation?.hook || draft?.hook || '').trim(),
    charName: (ticket?.charName || invitation?.charName || draft?.charName || '').trim(),
    userName: (ticket?.userName || invitation?.userName || draft?.userName || '').trim(),
    category: (ticket?.category || invitation?.category || '').trim(),
    content: (ticket?.content || invitation?.content || draft?.content || '').trim(),
    world: (ticket?.world || invitation?.world || draft?.world || '').trim(),
    recap: (ticket?.recap || invitation?.recap || draft?.recap || '').trim(),
    charIdentity: (ticket?.charIdentity || invitation?.charIdentity || '').trim(),
    userIdentity: (ticket?.userIdentity || invitation?.userIdentity || '').trim(),
  };

  try {
    const { model } = modelCallConfig();
    const mainChat = recentMainChat(input.chatId ?? null, 16);
    const relatedTicketId = ticket?.id ?? invitation?.sourceTicketId ?? null;
    const ticketChat = relatedTicketId ? recentTicketChat(relatedTicketId, 16) : [];
    const query = [info.title, info.hook, existing, field === 'world' ? info.world : info.recap].filter(Boolean).join(' ');
    const recalled = retrieveMemories(query || undefined, 6);

    const task =
      field === 'world'
        ? '写「世界观 / 背景」：60–160 字，2–3 句，说清这是什么地方/什么关系/什么氛围，不要写具体剧情。'
        : '写「前情提要」：60–140 字，2–3 句，说清之前发生了什么、现在从哪儿接上，像给下一幕的引子。';
    const system = [
      '你是一个帮用户整理「夜航船」票面文字的助手，不是角色：不要写台词、不要续写剧情、不要扮演任何人。',
      `根据下面的聊天上下文、票面字段与长期记忆，只输出一段可以直接填进票面的纯文本：${task}`,
      existing
        ? '【已有草稿】有值时在草稿的基础上整理/续写，不要另起；但也不要原样抄回。'
        : '',
      '只输出这段文字本身：不要引号、不要 markdown、不要标题、不要解释、不要提问。',
    ]
      .filter(Boolean)
      .join('\n');

    const context = [
      '【票面字段】',
      `剧目：${info.title || '（未填）'}；分类：${info.category || '（未填）'}；AI 参演人：${info.charName || '（未填）'}；TA 的参演人：${info.userName || '（未填）'}`,
      `一句话（hook）：${info.hook || '（未填）'}`,
      `现有世界观/背景（world）：${truncateFlat(info.world, 500) || '（未填）'}`,
      `现有前情提要（recap）：${truncateFlat(info.recap, 500) || '（未填）'}`,
      info.content ? `小剧场指令：${truncateFlat(info.content, 400)}` : '',
      info.charIdentity ? `AI 身份：${truncateFlat(info.charIdentity, 400)}` : '',
      info.userIdentity ? `TA 的身份：${truncateFlat(info.userIdentity, 400)}` : '',
      '',
      '【主聊天最近记录（TA=用户，AI=你）】',
      formatTranscript(mainChat),
      ticketChat.length ? `\n【这张票内的聊天记录】\n${formatTranscript(ticketChat)}` : '',
      recalled.length
        ? `\n【相关长期记忆】\n${recalled.map((m) => `- [${m.category}] ${truncateFlat(m.content, 260)}`).join('\n')}`
        : '',
      existing ? `\n【已有草稿（在此基础整理）】\n${existing}` : '',
      `\n【任务】请输出这段「${field === 'world' ? '世界观 / 背景' : '前情提要'}」。`,
    ]
      .filter(Boolean)
      .join('\n');

    const res = await adapter(getAdapterConfig()).complete(
      {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: context },
        ],
        temperature: 0.4,
        maxTokens: 900,
      },
      { signal: abortSignalFor(30000) },
    );
    const text = cleanAssistText(res.content ?? '');
    if (text) return { text, source: 'model' };
  } catch (err) {
    console.warn('夜航船 AI 代填失败，走本地兜底：', (err as Error).message);
  }
  return assistFallback(field, info, existing);
}

/* ------------------------------ 小剧场生成 ------------------------------ */

export interface GenerateTheaterInput {
  /** 用户原始指令（`$暂停…` 整条消息） */
  command: string;
  /** 历史对话（user/assistant，最近的在前在后都行，内部按序取最后 ≤16 条） */
  history?: TheaterHistoryItem[];
  /** 剧目聊天里发 `$` 时的当前票 id（主聊天为 null） */
  ticketId?: string | null;
  /** 当前会话 id（主聊天） */
  chatId?: string | null;
  /** 当前剧目票行（剧目聊天里发 `$` 时传，用于回退参演人等） */
  sourceTicket?: TicketRow | null;
  /** 客户端断开时中止生成 */
  signal?: AbortSignal;
}

export interface GenerateTheaterResult {
  ticket: TicketRow;
  card: TicketCard;
}

/** 组装小剧场生成用的消息列表（chat `$` 分支与重生成共用）。 */
function buildTheaterMessages(opts: {
  baseSystem: string;
  instruction: string;
  history: TheaterHistoryItem[];
  commandLabel: string;
}): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  const history = opts.history
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && (m.content ?? '').trim())
    .map((m) => ({ role: m.role, content: truncateFlat(m.content, 900) }));
  // 历史末尾如果就是这条指令本身，去掉避免重复（DB 里可能已存了当前 `$` 消息）
  const instr = opts.instruction.trim();
  const instrFlat = truncateFlat(opts.instruction, 900);
  while (
    history.length > 0 &&
    history[history.length - 1].role === 'user' &&
    (history[history.length - 1].content.trim() === instr ||
      truncateFlat(history[history.length - 1].content, 900) === instrFlat)
  ) {
    history.pop();
  }
  const tail = history.slice(-16);
  const memory = buildMemoryContext(opts.instruction);
  const system = [opts.baseSystem, memory, THEATER_INSTRUCTION].filter(Boolean).join('\n\n');
  return [
    { role: 'system', content: system },
    ...tail,
    { role: 'user', content: `${opts.commandLabel}\n${opts.instruction}` },
  ];
}

/**
 * 聊天里 `$暂停…` 指令：非流式生成一段完整小剧场，直接落一张 side 票 + 一条 source='theater' 记忆。
 * 失败（模型不可用/超时/空输出）直接 throw，由调用方走 SSE 失败文案；不创建票、不写记忆。
 */
export async function generateTheaterFromCommand(input: GenerateTheaterInput): Promise<GenerateTheaterResult> {
  const parsed = parseTheaterCommand(input.command);
  const sourceTicket = input.sourceTicket ?? (input.ticketId ? liveTicket(input.ticketId) : null);
  const history = (input.history ?? []).slice(-16);
  const { model } = modelCallConfig();
  let baseSystem: string;
  if (input.ticketId) {
    baseSystem = ticketSystemBlock(input.ticketId);
  } else {
    baseSystem = buildSystemPrompt(model, {
      chatStyle: 'immersive',
      recentMessages: history.map((m) => m.content),
    });
  }
  const messages = buildTheaterMessages({
    baseSystem,
    instruction: parsed.instruction,
    history,
    commandLabel: '【小剧场指令】',
  });
  const res = await adapter(getAdapterConfig()).complete(
    {
      model,
      messages,
      temperature: 0.8,
      maxTokens: theaterMaxTokens(parsed.chars),
    },
    { signal: abortSignalFor(240000, input.signal) },
  );
  const story = cleanStory(res.content ?? '');
  if (!story) throw new Error('模型没有返回小剧场正文');

  const cast = getTicketCast();
  const ts = now();
  const id = newId();
  const title = parsed.title || '小剧场';
  const charName = (sourceTicket?.charName || cast.charName || '').trim().slice(0, 24);
  const userName = (sourceTicket?.userName || cast.userName || '').trim().slice(0, 24);
  db.insert(tickets)
    .values({
      id,
      title: title.slice(0, 40),
      no: nextTicketNo(),
      charName,
      userName,
      charIdentity: '',
      userIdentity: '',
      worldview: '',
      category: '小剧场',
      mode: 'side',
      hook: '',
      world: '',
      recap: '',
      content: parsed.instruction.slice(0, 20000),
      story,
      worldAuto: 0,
      openedAt: ts,
      generatedAt: ts,
      memoryId: null,
      rawPrompt: '',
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
  syncTicketMemory(id);
  const ticket = liveTicket(id);
  if (!ticket) throw new Error('小剧场船票落库失败');
  return { ticket, card: buildTicketCard(ticket) };
}

/**
 * 按 side 票的 content 指令重新生成 story（`POST /tickets/:id/generate`，开船时 story 为空也会调用）。
 * 成功写回 story/generatedAt/openedAt 并同步记忆；失败直接 throw，旧 story 保留。
 */
export async function generateTicketStory(
  ticketId: string,
  opts: { chatId?: string | null; signal?: AbortSignal } = {},
): Promise<TicketRow> {
  const t = liveTicket(ticketId);
  if (!t) throw new Error('TICKET_NOT_FOUND');
  if (t.mode !== 'side') throw new Error('NOT_SIDE_TICKET');
  const instruction = (t.content || '').trim() || `写一篇关于《${t.title || '小剧场'}》的小剧场。`;
  const parsed = parseTheaterCommand(instruction);
  // 标题/字数以票面为准：content 里没写标题就用票面标题，没写字数用默认值
  const title = /^小剧场 · /.test(parsed.title) && t.title ? t.title : parsed.title || t.title || '小剧场';
  const chars = extractTheaterChars(instruction);
  const history = recentMainChat(opts.chatId ?? null, 16);
  const { model } = modelCallConfig();
  const baseSystem = buildSystemPrompt(model, {
    chatStyle: 'immersive',
    recentMessages: history.map((m) => m.content),
  });
  const messages = buildTheaterMessages({
    baseSystem,
    instruction: `【小剧场标题】《${title}》\n【小剧场指令】\n${instruction}\n\n请按上面的指令直接写出小剧场正文。`,
    history,
    commandLabel: '【小剧场指令】',
  });
  const res = await adapter(getAdapterConfig()).complete(
    {
      model,
      messages,
      temperature: 0.8,
      maxTokens: theaterMaxTokens(chars),
    },
    { signal: abortSignalFor(240000, opts.signal) },
  );
  const story = cleanStory(res.content ?? '');
  if (!story) throw new Error('模型没有返回小剧场正文');
  const ts = now();
  db.update(tickets)
    .set({
      story,
      generatedAt: ts,
      openedAt: t.openedAt ?? ts,
      updatedAt: ts,
    })
    .where(eq(tickets.id, ticketId))
    .run();
  syncTicketMemory(ticketId);
  return liveTicket(ticketId) ?? { ...t, story, generatedAt: ts, openedAt: t.openedAt ?? ts, updatedAt: ts };
}

/* ------------------------------ 开船 ------------------------------ */

export interface OpenTicketResult {
  ticket: TicketRow;
  filled: { world: boolean; recap: boolean };
  firstOpen: boolean;
}

/**
 * 开船（幂等；全部 AI 步骤 best-effort，失败不挡开船）：
 * - 对戏：world / recap 为空时按聊天上下文 + 记忆代填（不写前端提示的旧字段，只补新字段；world 补全 → worldAuto=1）；
 * - 小剧场：story 为空时按 content 生成；随后写/更新记忆（source='theater'）；
 * - 首次开船设 openedAt；已开过不覆盖 openedAt；记忆已存在不重复建。
 */
export async function openTicket(
  ticketId: string,
  opts: { chatId?: string | null } = {},
): Promise<OpenTicketResult | null> {
  const t = liveTicket(ticketId);
  if (!t) return null;
  const ts = now();
  const firstOpen = !t.openedAt;
  const filled = { world: false, recap: false };
  const mode: TicketMode = t.mode === 'side' ? 'side' : 'roleplay';

  if (mode === 'roleplay') {
    const patch: Record<string, unknown> = {};
    if (!(t.world ?? '').trim()) {
      try {
        const r = await assistTicketField({ field: 'world', ticket: t, chatId: opts.chatId ?? null });
        if (r.text) {
          patch.world = r.text.slice(0, 8000);
          patch.worldAuto = 1;
          filled.world = true;
        }
      } catch (err) {
        console.warn('开船补全 world 失败（不挡开船）：', (err as Error).message);
      }
    }
    if (!(t.recap ?? '').trim()) {
      try {
        const latest = liveTicket(ticketId) ?? t;
        const r = await assistTicketField({ field: 'recap', ticket: latest, chatId: opts.chatId ?? null });
        if (r.text) {
          patch.recap = r.text.slice(0, 8000);
          filled.recap = true;
        }
      } catch (err) {
        console.warn('开船补全 recap 失败（不挡开船）：', (err as Error).message);
      }
    }
    patch.openedAt = t.openedAt ?? ts;
    patch.updatedAt = ts;
    db.update(tickets).set(patch).where(eq(tickets.id, ticketId)).run();
    try {
      syncTicketMemory(ticketId);
    } catch (err) {
      console.warn('开船写剧目记忆失败（不挡开船）：', (err as Error).message);
    }
    const fresh = liveTicket(ticketId) ?? t;
    return { ticket: fresh, filled, firstOpen };
  }

  // 小剧场：story 为空先补生成；失败也照常开船（只是暂时没有正文/记忆）
  let cur = t;
  if (!(cur.story ?? '').trim()) {
    try {
      cur = await generateTicketStory(ticketId, { chatId: opts.chatId ?? null });
    } catch (err) {
      console.warn('开船生成小剧场正文失败（不挡开船）：', (err as Error).message);
    }
  }
  db.update(tickets)
    .set({ openedAt: cur.openedAt ?? ts, updatedAt: ts })
    .where(eq(tickets.id, ticketId))
    .run();
  try {
    syncTicketMemory(ticketId);
  } catch (err) {
    console.warn('开船写小剧场记忆失败（不挡开船）：', (err as Error).message);
  }
  const fresh = liveTicket(ticketId) ?? cur;
  return { ticket: fresh, filled, firstOpen };
}
