import type { FastifyInstance, FastifyReply } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { watchCompanionMessages } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from './stations.js';
import { findCatalogItem } from '../watch/catalog.js';
import {
  WATCH_OPENING_USER,
  toChatMessages,
  watchChatSystem,
  watchOpeningSystem,
  watchReviewSystem,
  watchReviewUserPrompt,
  type WatchHistoryItem,
} from '../watch/prompt.js';

/**
 * TA 陪看（M3 观影可用化，2026-12-17）。
 *
 * 一场「一起看」= 一个 sessionKey（前端约定 `watch-${itemId || title}-${YYYY-MM-DD}`），
 * 开场白 / 聊天 / 短评全部落在 `watch_companion_messages`，kind ∈ open | chat | review。
 * 路由统一挂 `/api` 前缀：
 * - `GET  /watch/companion/messages?sessionKey=&limit=`  历史（升序；limit 取最近 N 条，默认 100，上限 500）
 * - `POST /watch/companion/opening`  开场白；同 session 幂等（已有 open / 已有白起的话 → 原样复用，不再调模型）
 * - `POST /watch/companion/chat`     先落 user 行 → 模型（最近 20 条上下文 + 片名 + 进度）→ 落 assistant 行
 * - `POST /watch/companion/review`   看完短评（可带用户观后感；无观后感且已有短评 → 复用，自动+手动不重复）
 *
 * 失败语义：模型不可用一律 503 `{ error: '模型不在，先没法陪你聊', message }`；
 * opening / chat 的 user 行、review 不会因为模型失败而丢（opening 失败不落库；chat 失败保留 user 行）。
 * 重试幂等：chat 失败后前端会带着同一句重发；若 session 最后一条正是同内容、未回复的 user 行，
 * 复用它而不是再插一条 user 行。
 *
 * 模型复用站子解析：`openaiCompatibleAdapter(getAdapterConfig(stationId))` +
 * `getModelConfig(stationId).model`，也接受请求里可选 `stationId` / `model` 覆盖。
 */

type WatchCompanionRow = typeof watchCompanionMessages.$inferSelect;
type ChatTurn = { role: 'user' | 'assistant'; content: string };

const OPENING_TEMPERATURE = 0.9;
const OPENING_MAX_TOKENS = 160;
const CHAT_TEMPERATURE = 0.85;
const CHAT_MAX_TOKENS = 250;
const REVIEW_TEMPERATURE = 0.85;
const REVIEW_MAX_TOKENS = 220;
const CHAT_CONTEXT_LIMIT = 20;
const REVIEW_CONTEXT_LIMIT = 30;
const MODEL_TIMEOUT_MS = 20_000;
const MESSAGES_DEFAULT_LIMIT = 100;
const MESSAGES_MAX_LIMIT = 500;

const MODEL_DOWN_TEXT = '模型不在，先没法陪你聊';

/** 同 session 并发的 opening 共用一次生成（进程内；生成结束/失败即清理） */
const openingInFlight = new Map<string, Promise<WatchCompanionRow>>();

/** 前端 CompanionMessage 的字段（camelCase）；与 watchCompanion.ts 的类型一一对应 */
interface CompanionMessageDTO {
  id: string;
  sessionKey: string;
  title: string;
  itemId: string | null;
  timeSec: number;
  role: string;
  content: string;
  kind: string;
  createdAt: number;
}

function toDTO(r: WatchCompanionRow): CompanionMessageDTO {
  return {
    id: r.id,
    sessionKey: r.sessionKey,
    title: r.title,
    itemId: r.itemId ?? null,
    timeSec: r.timeSec ?? 0,
    role: r.role,
    content: r.content,
    kind: r.kind,
    createdAt: r.createdAt,
  };
}

/* --------------------------------- 入参清洗 --------------------------------- */

function cleanText(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function cleanItemId(v: unknown): string | null {
  const s = cleanText(v, 120);
  return s || null;
}

/** 当前进度（秒）：非负、上限一天、取整；非法值按「刚开场」= 0 */
function cleanTimeSec(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(86_400, Math.round(n));
}

function cleanLimit(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return MESSAGES_DEFAULT_LIMIT;
  return Math.min(MESSAGES_MAX_LIMIT, Math.floor(n));
}

/** 可选站子 / 模型覆盖（不传则沿用全局默认站子） */
function cleanOverrides(body: Record<string, unknown>): { stationId?: string; model?: string } {
  return {
    stationId: cleanText(body.stationId, 120) || undefined,
    model: cleanText(body.model, 120) || undefined,
  };
}

/* --------------------------------- 数据读写 --------------------------------- */

/** 某个 session 的全部有效消息（按时间升序；同毫秒按落库顺序） */
function rowsForSession(sessionKey: string): WatchCompanionRow[] {
  return db
    .select()
    .from(watchCompanionMessages)
    .where(eq(watchCompanionMessages.sessionKey, sessionKey))
    .all()
    .filter((r) => r.deletedAt == null)
    .sort((a, b) => a.createdAt - b.createdAt);
}

function insertRow(row: WatchCompanionRow): WatchCompanionRow {
  db.insert(watchCompanionMessages).values(row).run();
  return row;
}

/** 新一行的时间戳：至少比上一条晚 1ms，保证「先 user 后 assistant」在历史里顺序稳定 */
function nextStamp(rows: WatchCompanionRow[]): number {
  const last = rows.length ? rows[rows.length - 1].createdAt : 0;
  return Math.max(now(), last + 1);
}

/* ---------------------------------- 模型 ---------------------------------- */

/** 把任意模型错误转成能给用户看的中文原因（与 radio.ts 同款口径，前端直接展示 message） */
function readableModelError(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err ?? '')).trim();
  if (!raw) return '模型服务暂时不可用';
  if (/[\u4e00-\u9fa5]/.test(raw)) return raw.slice(0, 300);
  if (/abort|timeout|timed out/i.test(raw)) return `模型服务响应超时：${raw}`.slice(0, 300);
  if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket|network/i.test(raw)) {
    return `无法连接模型服务：${raw}`.slice(0, 300);
  }
  return `模型服务暂时不可用：${raw}`.slice(0, 300);
}

function sendModelDown(reply: FastifyReply, err: unknown, where: string) {
  const message = readableModelError(err);
  console.warn(`[watch-companion] ${where} 模型调用失败：${message}`);
  return reply.code(503).send({ error: MODEL_DOWN_TEXT, message });
}

/** 调一次非流式补全，返回去掉首尾空白的正文；空内容视为失败（抛给调用方转 503） */
async function generateWatchText(input: {
  stationId?: string;
  model?: string;
  system: string;
  history: ChatTurn[];
  temperature: number;
  maxTokens: number;
}): Promise<string> {
  const adapter = openaiCompatibleAdapter(getAdapterConfig(input.stationId));
  const model = input.model || getModelConfig(input.stationId).model;
  const res = await adapter.complete(
    {
      model,
      messages: [{ role: 'system', content: input.system }, ...input.history],
      temperature: input.temperature,
      maxTokens: input.maxTokens,
    },
    { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) },
  );
  const text = (res.content ?? '').trim();
  if (!text) throw new Error('模型返回了空内容');
  return text;
}

/** 把「本次用户输入」接在历史末尾；若历史最后一条也是 user，则合并（避免连续两条 user，兼容严格上游） */
function appendUserTurn(history: ChatTurn[], content: string): ChatTurn[] {
  const last = history[history.length - 1];
  if (last && last.role === 'user') {
    return [...history.slice(0, -1), { role: 'user', content: `${last.content}\n\n${content}` }];
  }
  return [...history, { role: 'user', content }];
}

/** 片名/简介/进度上下文：简介优先用请求里带的，缺省时按 itemId 从找片目录补（聊天/短评不带简介） */
function filmDescription(body: Record<string, unknown>, itemId: string | null): string {
  const given = cleanText(body.description, 500);
  if (given) return given;
  return itemId ? (findCatalogItem(itemId)?.description ?? '') : '';
}

/* --------------------------------- 路由实现 --------------------------------- */

export async function watchCompanionRoutes(app: FastifyInstance): Promise<void> {
  /** 历史消息（升序）。limit=取最近 N 条；不带 limit 默认 100 条，上限 500 */
  app.get('/watch/companion/messages', async (req, reply) => {
    const { sessionKey: rawKey, limit: rawLimit } = (req.query ?? {}) as { sessionKey?: unknown; limit?: unknown };
    const sessionKey = cleanText(rawKey, 200);
    if (!sessionKey) {
      reply.code(400).send({ message: 'sessionKey 必填' });
      return;
    }
    const limit = cleanLimit(rawLimit);
    const all = rowsForSession(sessionKey);
    return { messages: all.slice(-limit).map(toDTO) };
  });

  /**
   * 开播开场白（幂等）：
   * - 已有 kind='open' → 原样返回 `{reply, reused:true}`，不调模型；
   * - 没有 open 但已经有白起说过的话（上次开场失败后先聊了天/旧数据）→ 不再补生成，复用最近一条白起的话；
   * - 否则生成 1–3 句白起口吻开场白 → 落库 assistant/kind='open' → `{reply, reused:false}`；失败 503 不落库。
   * 同一 session 并发的两次 opening 共用一次生成（进程内 in-flight 去重），只会有一条 open。
   */
  app.post('/watch/companion/opening', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sessionKey = cleanText(body.sessionKey, 200);
    if (!sessionKey) {
      reply.code(400).send({ message: 'sessionKey 必填' });
      return;
    }
    const title = cleanText(body.title, 120);
    const itemId = cleanItemId(body.itemId);
    const timeSec = cleanTimeSec(body.timeSec);
    const description = filmDescription(body, itemId);
    const { stationId, model } = cleanOverrides(body);

    const existing = rowsForSession(sessionKey);
    const openRow = existing.find((r) => r.kind === 'open' && r.role === 'assistant');
    if (openRow) return { reply: toDTO(openRow), reused: true };
    const spoken = existing.filter((r) => r.role === 'assistant');
    if (spoken.length > 0) return { reply: toDTO(spoken[spoken.length - 1]), reused: true };

    const inFlight = openingInFlight.get(sessionKey);
    if (inFlight) {
      try {
        const row = await inFlight;
        return { reply: toDTO(row), reused: true };
      } catch (err) {
        return sendModelDown(reply, err, `opening(等待并发) ${sessionKey}`);
      }
    }

    const task = (async (): Promise<WatchCompanionRow> => {
      const content = await generateWatchText({
        stationId,
        model,
        system: watchOpeningSystem({ title, description, timeSec }),
        history: [{ role: 'user', content: WATCH_OPENING_USER }],
        temperature: OPENING_TEMPERATURE,
        maxTokens: OPENING_MAX_TOKENS,
      });
      // 生成期间可能已有别的写入（并发聊天）：尽量接在末尾，保持时间线顺序
      const latest = rowsForSession(sessionKey);
      const row: WatchCompanionRow = {
        id: newId(),
        sessionKey,
        title,
        itemId,
        timeSec,
        role: 'assistant',
        content,
        kind: 'open',
        createdAt: nextStamp(latest),
        deletedAt: null,
      };
      return insertRow(row);
    })();
    openingInFlight.set(sessionKey, task);
    task
      .finally(() => {
        if (openingInFlight.get(sessionKey) === task) openingInFlight.delete(sessionKey);
      })
      .catch(() => {
        /* 失败由下面的 await 处理；这里只防止 finally 链产生未处理拒绝 */
      });
    try {
      const row = await task;
      return { reply: toDTO(row), reused: false };
    } catch (err) {
      return sendModelDown(reply, err, `opening ${sessionKey}`);
    }
  });

  /**
   * 跟 TA 说一句：
   * 1. 先落库 user/kind='chat'（重试：最后一条是同内容、未回复的 user 行 → 复用，不重复落）；
   * 2. 上下文 = 最近 20 条（含本次 user 那句，最多 19 条历史）+ 片名 + 当前进度 mm:ss；
   * 3. 模型成功 → 落 assistant/kind='chat' → `{userMessage, reply}`；
   * 4. 模型失败 → 503，user 行保留（重试时复用同一行）。
   */
  app.post('/watch/companion/chat', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sessionKey = cleanText(body.sessionKey, 200);
    if (!sessionKey) {
      reply.code(400).send({ message: 'sessionKey 必填' });
      return;
    }
    const text = cleanText(body.text, 500);
    if (!text) {
      reply.code(400).send({ message: '说点什么吧' });
      return;
    }
    const title = cleanText(body.title, 120);
    const itemId = cleanItemId(body.itemId);
    const timeSec = cleanTimeSec(body.timeSec);
    const description = filmDescription(body, itemId);
    const { stationId, model } = cleanOverrides(body);

    const before = rowsForSession(sessionKey);
    // 重试幂等：上一条正是「同一句、还没等到回复」的 user 行 → 复用（刷新进度，不重复插 user）
    const last = before[before.length - 1];
    let userRow: WatchCompanionRow;
    if (last && last.role === 'user' && last.kind === 'chat' && last.content === text) {
      userRow = last;
      if (userRow.timeSec !== timeSec) {
        db.update(watchCompanionMessages)
          .set({ timeSec })
          .where(eq(watchCompanionMessages.id, userRow.id))
          .run();
        userRow = { ...userRow, timeSec };
      }
    } else {
      userRow = insertRow({
        id: newId(),
        sessionKey,
        title,
        itemId,
        timeSec,
        role: 'user',
        content: text,
        kind: 'chat',
        createdAt: nextStamp(before),
        deletedAt: null,
      });
    }

    // 上下文：本次 user 那句固定放最后；之前最多取 19 条（open/chat/review 都算聊过的话）。
    // 若之前最后一条也是没等到回复的 user（上次失败后换了一句话），用 appendUserTurn 合并，避免连续两条 user。
    const prior = before.filter((r) => r.id !== userRow.id).slice(-(CHAT_CONTEXT_LIMIT - 1));
    const history: ChatTurn[] = appendUserTurn(toChatMessages(prior as WatchHistoryItem[]), userRow.content);

    try {
      const content = await generateWatchText({
        stationId,
        model,
        system: watchChatSystem({ title, description, timeSec }),
        history,
        temperature: CHAT_TEMPERATURE,
        maxTokens: CHAT_MAX_TOKENS,
      });
      const latest = rowsForSession(sessionKey);
      const replyRow = insertRow({
        id: newId(),
        sessionKey,
        title,
        itemId,
        timeSec,
        role: 'assistant',
        content,
        kind: 'chat',
        createdAt: nextStamp(latest),
        deletedAt: null,
      });
      return { userMessage: toDTO(userRow), reply: toDTO(replyRow) };
    } catch (err) {
      // user 行已落库（保留），前端可重试；重试时复用同一行
      return sendModelDown(reply, err, `chat ${sessionKey}`);
    }
  });

  /**
   * 看完短评：
   * 上下文 = 片名 + 最近 30 条对话（不含旧短评）+ 用户观后感（可选，≤1000 字）；
   * 模型 → 2–4 句短评 → 落库 assistant/kind='review' → `{ reply, review }`（review = 短评文本 = reply.content）。
   * 没有用户观后感且本 session 已有短评 → 复用已有短评（`reused:true`），避免自动短评 + 手动按钮各生成一遍；
   * 带了用户观后感 → 重新生成一条（接住 TA 的话）。
   */
  app.post('/watch/companion/review', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sessionKey = cleanText(body.sessionKey, 200);
    if (!sessionKey) {
      reply.code(400).send({ message: 'sessionKey 必填' });
      return;
    }
    const title = cleanText(body.title, 120);
    const itemId = cleanItemId(body.itemId);
    const description = filmDescription(body, itemId);
    const userText = cleanText(body.text, 1000);
    const { stationId, model } = cleanOverrides(body);

    const existing = rowsForSession(sessionKey);
    const reviews = existing.filter((r) => r.kind === 'review' && r.role === 'assistant');
    if (reviews.length > 0 && !userText) {
      const lastReview = reviews[reviews.length - 1];
      return { reply: toDTO(lastReview), review: lastReview.content, reused: true };
    }

    const dialogue = existing.filter((r) => r.kind !== 'review').slice(-REVIEW_CONTEXT_LIMIT);
    const history = appendUserTurn(toChatMessages(dialogue as WatchHistoryItem[]), watchReviewUserPrompt(userText));

    try {
      const content = await generateWatchText({
        stationId,
        model,
        system: watchReviewSystem({ title, description }),
        history,
        temperature: REVIEW_TEMPERATURE,
        maxTokens: REVIEW_MAX_TOKENS,
      });
      const latest = rowsForSession(sessionKey);
      const row = insertRow({
        id: newId(),
        sessionKey,
        title,
        itemId,
        timeSec: 0,
        role: 'assistant',
        content,
        kind: 'review',
        createdAt: nextStamp(latest),
        deletedAt: null,
      });
      return { reply: toDTO(row), review: content };
    } catch (err) {
      return sendModelDown(reply, err, `review ${sessionKey}`);
    }
  });
}
