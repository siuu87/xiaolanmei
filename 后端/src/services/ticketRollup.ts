import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { ticketMessages, ticketRollups } from '../db/schema.js';
import { now } from '../utils/id.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from '../routes/stations.js';

/**
 * 票聊滚动摘要（M9，2026-12-19，B4）。
 *
 * 背景：票聊（`/chat/stream` 带 `ticketId`）只把**最近 80 条原文**带进上下文；更早的剧情
 * 会随条数增长彻底消失。这里把「最近 80 条之前的全部消息」压缩成一段滚动前情提要，
 * 缓存在 `ticket_rollups`，由 `routes/chat.ts` 作为 system 块注入。
 *
 * 语义：
 * - 最近 80 条原文 + 早期剧情滚动摘要；
 * - 摘要每积累 10 条新消息（边界推进 ≥ 10）才重建；90 条起首次生成（boundary = total - 80 ≥ 10）；
 *   80–89 条时不生成摘要，只带最近 80 条原文；
 * - 摘要只是缓存：**绝不写 `tickets.recap` / `tickets.updatedAt` 或任何票面字段**；
 * - 生成失败只 warn，不挡聊天；删/改消息或删票后由 `routes/tickets.ts` 清缓存，本模块也会处理越界。
 */

export const TICKET_RECENT_KEEP = 80;
export const TICKET_ROLLUP_STEP = 10;

/** 单条消息送进摘要模型的截断上限（字） */
const MAX_MSG_CHARS = 800;
/** 较早消息拼起来的总字符上限（从新往旧累加，超出就截断更旧的） */
const MAX_TOTAL_CHARS = 12000;
/** 摘要请求超时（与定稿的 45s 区分：摘要只是聊天前的附加上下文，不能拖太久） */
const ROLLUP_TIMEOUT_MS = 20000;

/** 固定 system 提示词：必须以 `【票聊滚动前情提要】` 开头（MockLLM / QA 据此分支）。 */
const ROLLUP_SYSTEM = `【票聊滚动前情提要】
你在帮用户把一场长对话里较早的剧情压缩成一段滚动前情提要，供后续角色扮演继续参考。
要求：
1. 用 150–300 字中文写；只写已经发生的事实、关系进展、称呼、承诺、禁忌和当前状态。
2. 不要写未来走向，不要替用户行动，不要编造聊天里没出现的内容。
3. 只输出正文，不要标题、不要解释、不要 JSON、不要 Markdown。`;

export interface TicketRollup {
  summary: string;
  upToCount: number;
}

interface MsgRow {
  role: string;
  content: string;
  createdAt: number;
}

/** 读这张票全部未删消息，按 createdAt 升序（同刻保持 SQLite 扫描/插入顺序） */
function readMessagesOldestFirst(ticketId: string): MsgRow[] {
  return db
    .select()
    .from(ticketMessages)
    .all()
    .filter((m) => m.ticketId === ticketId && m.deletedAt == null)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** 读缓存行；没有或摘要为空 → null */
export function getTicketRollup(ticketId: string): TicketRollup | null {
  const row = db
    .select()
    .from(ticketRollups)
    .all()
    .find((r) => r.ticketId === ticketId);
  if (!row || !(row.summary ?? '').trim()) return null;
  return { summary: row.summary, upToCount: row.upToCount };
}

function upsertRollup(ticketId: string, upToCount: number, summary: string, updatedAt: number): void {
  const existing = db
    .select()
    .from(ticketRollups)
    .all()
    .find((r) => r.ticketId === ticketId);
  if (existing) {
    db.update(ticketRollups)
      .set({ upToCount, summary, updatedAt })
      .where(eq(ticketRollups.ticketId, ticketId))
      .run();
  } else {
    db.insert(ticketRollups).values({ ticketId, upToCount, summary, updatedAt }).run();
  }
}

/** 删缓存行（删票 / 清空消息 / 删单条消息 / 重写消息后调用，防止缓存陈旧） */
export function deleteTicketRollup(ticketId: string): void {
  db.delete(ticketRollups).where(eq(ticketRollups.ticketId, ticketId)).run();
}

/**
 * 拼较早消息文本：`TA：` / `我：`，每条内容 ≤ 800 字；从最新的一条往前累加，
 * 总字符超过 ~12000 就停（保持从新到旧完整，更旧的丢弃）。
 */
function buildEarlierText(earlier: MsgRow[]): string {
  const lines: string[] = [];
  let chars = 0;
  for (let i = earlier.length - 1; i >= 0; i--) {
    const m = earlier[i];
    const content = (m.content || '').slice(0, MAX_MSG_CHARS);
    const line = `${m.role === 'assistant' ? 'TA' : '我'}：${content}`;
    if (chars + line.length > MAX_TOTAL_CHARS && lines.length > 0) break;
    lines.unshift(line);
    chars += line.length + 1;
  }
  return lines.join('\n');
}

/**
 * 确保这张票的滚动摘要是最新的（可能调用模型重建）。
 *
 * - total ≤ 80：清掉旧缓存，返回 null（不生成摘要）；
 * - 80–89 条（较早前缀不足一个步长 10 条）：不生成摘要，只带最近 80 条原文；残留的越界缓存作废；
 * - 有缓存且边界未推进 ≥ 10、也没被删/改越界：直接返回缓存（不调模型）；
 * - 需要重建：取 `all.slice(0, boundary)`（最近 80 条之前的全部，从旧到新）压缩成摘要，
 *   成功后 upsert（`up_to_count = boundary`）并返回；
 * - 失败/空：warn 不抛错；旧缓存存在且未越界（`cache.upToCount <= boundary`）则返回旧缓存，否则 null。
 *
 * 注意：本函数只读写 `ticket_messages` 与 `ticket_rollups`，**不写 tickets 任何字段**。
 */
export async function ensureTicketRollup(ticketId: string): Promise<TicketRollup | null> {
  let boundary = 0;
  try {
    const all = readMessagesOldestFirst(ticketId);
    const total = all.length;
    if (total <= TICKET_RECENT_KEEP) {
      // 80 条以内不需要摘要；顺手清掉可能残留的旧缓存（如消息被删回 80 条内）
      deleteTicketRollup(ticketId);
      return null;
    }
    boundary = total - TICKET_RECENT_KEEP;
    const cache = getTicketRollup(ticketId);
    // 80–89 条：较早前缀不足一个步长（10 条），不生成摘要，只带最近 80 条原文（契约 §1.3）。
    // 若还残留更早的缓存（消息被删/改导致越界），顺手作废，避免注入过期前情。
    if (boundary < TICKET_ROLLUP_STEP) {
      if (cache && boundary < cache.upToCount) deleteTicketRollup(ticketId);
      return null;
    }
    const needRebuild =
      !cache ||
      boundary < cache.upToCount || // 消息被删/改，缓存覆盖范围越界
      boundary - cache.upToCount >= TICKET_ROLLUP_STEP;
    if (!needRebuild && cache) {
      return { summary: cache.summary, upToCount: cache.upToCount };
    }

    const earlier = all.slice(0, boundary);
    const text = buildEarlierText(earlier);
    const config = getAdapterConfig();
    if (!config.baseUrl?.trim()) throw new Error('没有可用的模型 Base URL');
    const adapter = openaiCompatibleAdapter(config);
    const res = await adapter.complete(
      {
        model: getModelConfig().model,
        messages: [
          { role: 'system', content: ROLLUP_SYSTEM },
          {
            role: 'user',
            content: `【较早的票聊（从旧到新，共 ${boundary} 条，最近 80 条之前的剧情）】\n${text}`,
          },
        ],
        temperature: 0,
        maxTokens: 600,
      },
      { signal: AbortSignal.timeout(ROLLUP_TIMEOUT_MS) },
    );
    const summary = (res.content ?? '').trim();
    if (!summary) throw new Error('模型返回了空摘要');
    upsertRollup(ticketId, boundary, summary, now());
    return { summary, upToCount: boundary };
  } catch (err) {
    console.warn('[ticketRollup] 生成票聊滚动前情提要失败（不影响聊天）：', (err as Error).message);
    // 失败时尽量退回旧缓存：只有旧缓存仍覆盖当前较早剧情（未越界）才可用
    try {
      const cache = getTicketRollup(ticketId);
      if (cache && cache.upToCount <= boundary) {
        return { summary: cache.summary, upToCount: cache.upToCount };
      }
    } catch {
      /* 读缓存也失败就当作没有 */
    }
    return null;
  }
}

/**
 * 把摘要文本格式化成 system 注入块（无摘要 → 空串）。
 * 文案与 `getTicketRollupBlock` 保持一致；chat.ts 直接用 rollup 结果调用本函数，
 * 保证注入内容与返回的 rollup 一致。
 */
export function formatTicketRollupBlock(summary: string): string {
  const text = (summary ?? '').trim();
  if (!text) return '';
  return `【前情提要（较早剧情的滚动摘要，非票面「前情提要」recap）】\n${text}\n（以上是较早剧情的压缩；最近对话仍以原文为准，不要当作用户刚说的话。）`;
}

/** 同步读缓存并格式化（给需要只读缓存、不触发模型的调用方）；无缓存 → 空串。 */
export function getTicketRollupBlock(ticketId: string): string {
  const cache = getTicketRollup(ticketId);
  return cache ? formatTicketRollupBlock(cache.summary) : '';
}
