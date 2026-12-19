import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memories, tokenUsage } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import type { ChatMessage, Usage } from '../adapters/types.js';
import { getModelConfig, getAdapterConfig } from './stations.js';
import { getAutoMemoryEnabled } from './settings.js';

const MEMORY_CATEGORIES = ['fact', 'event', 'relation', 'anchor'] as const;
type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

function normalizeCategory(c?: string): MemoryCategory {
  return c === 'event' || c === 'relation' || c === 'anchor' ? c : 'fact';
}

/** 记忆来源白名单（M7）：export/import 与筛选都以这四个为准；导入时其余值回落 manual。 */
const MEMORY_SOURCES: readonly string[] = ['manual', 'model', 'ticket', 'theater'];

/** 单次导入上限（M7）：超出直接 400，避免一次把库写爆。 */
const IMPORT_MAX = 1000;

function normalizeSource(v: unknown): string {
  return typeof v === 'string' && MEMORY_SOURCES.includes(v) ? v : 'manual';
}

/**
 * 解析「整数毫秒」查询参数（M7 的 from/to）：非法值一律返回 null 被忽略，**不 400**。
 * 只认纯整数写法（`-?\\d+`），`1.5` / `1e3` / 空串都算非法。
 */
function parseMsParam(v: unknown): number | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) ? v : null;
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!/^-?\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}

/** 导入条目里的 createdAt：合法整数毫秒（>=0）才采用，否则由调用方回落 now()。 */
function validTimestamp(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

/** 导入条目里的 importance：数字或数字字符串取整；缺省/非法/越界回落 fallback。 */
function toIntOr(v: unknown, fallback: number): number {
  let n: number;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && v.trim() !== '') n = Number(v);
  else return fallback;
  if (!Number.isFinite(n)) return fallback;
  const t = Math.trunc(n);
  return Number.isSafeInteger(t) ? t : fallback;
}

/** `GET /memories/export` 的单条形态：不带 id，只保留可迁移的七个字段（M7 契约）。 */
interface MemoryExportItem {
  category: string;
  content: string;
  source: string;
  importance: number;
  relatedEntity: string | null;
  active: boolean;
  createdAt: number;
}

/** 把文本切成关键词集合：中文用逐字 bigram（兼顾词与短语），英文/数字按词。 */
function keywordsOf(text: string): Set<string> {
  const cleaned = text.replace(/[^\p{L}\p{N}]+/gu, ' ').toLowerCase();
  const grams = new Set<string>();
  for (const w of cleaned.split(/\s+/)) {
    if (!w) continue;
    if (/^[一-鿿]+$/.test(w)) {
      for (let i = 0; i < w.length - 1; i++) grams.add(w.slice(i, i + 2));
    }
    grams.add(w);
  }
  return grams;
}

/** 关键词检索：按与 query 的重叠度召回记忆；无 query 或无命中时回退「高重要度前 N 条」。 */
export function retrieveMemories(query?: string, limit = 8) {
  const rows = db
    .select()
    .from(memories)
    .all()
    .filter((m) => m.deletedAt == null && m.active);
  if (rows.length === 0) return [];
  const byImportance = () =>
    rows.sort((a, b) => b.importance - a.importance || a.createdAt - b.createdAt);

  const q = query?.trim();
  if (!q) return byImportance().slice(0, limit);

  const qgrams = keywordsOf(q);
  const scored = rows
    .map((m) => {
      let score = 0;
      for (const g of qgrams) if (m.content.includes(g)) score++;
      return { m, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || b.m.importance - a.m.importance)
    .map((s) => s.m);

  if (scored.length === 0) return byImportance().slice(0, limit);
  // 命中优先，不足 limit 用高重要度补齐，避免每次都塞满 30 条稀释上下文
  const hitIds = new Set(scored.map((m) => m.id));
  const fill = rows
    .filter((m) => !hitIds.has(m.id))
    .sort((a, b) => b.importance - a.importance || a.createdAt - b.createdAt);
  return [...scored, ...fill].slice(0, limit);
}

const THEATER_MEMORY_CLIP = 900;
const TICKET_MEMORY_CLIP = 500;

/**
 * 记忆注入时的截断策略：
 * - 小剧场（source='theater'）：正文太长会把 system 撑爆，截到 900 字并提示「全文见夜航船」（不查库、不解析标题）；
 * - 对戏设定（source='ticket'）：截到 ≤500 字；其余来源原样。
 */
function memoryClipContent(m: { content: string; source: string }): string {
  const content = m.content ?? '';
  if (m.source === 'theater' && content.length > THEATER_MEMORY_CLIP) {
    // 不查库/不解析标题：直接截正文 + 指向夜航船；正文里有没有标题都能用
    return `${content.slice(0, THEATER_MEMORY_CLIP)}…（全文见夜航船）`;
  }
  if (m.source === 'ticket' && content.length > TICKET_MEMORY_CLIP) {
    return `${content.slice(0, TICKET_MEMORY_CLIP - 1)}…`;
  }
  return content;
}

/** 注入到 system 的长期记忆块：按当前 query 关键词检索，最多 8 条。 */
export function buildMemoryContext(query?: string): string {
  const selected = retrieveMemories(query);
  if (selected.length === 0) return '';
  const lines = selected.map((m) => `- [${m.category}] ${memoryClipContent(m)}`);
  return `以下是与你相关的长期记忆（可在合适时自然引用，不必逐条复述）：\n${lines.join('\n')}`;
}

function toDTO(m: typeof memories.$inferSelect) {
  return {
    id: m.id,
    category: m.category,
    content: m.content,
    source: m.source,
    relatedEntity: m.relatedEntity,
    importance: m.importance,
    active: m.active,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

/** 从模型输出里尽量解析出 JSON 数组（本地小模型输出可能带前后缀，取第一对 []）。 */
function parseExtracted(raw: string): { category: MemoryCategory; content: string }[] {
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  try {
    const arr = JSON.parse(raw.slice(start, end + 1));
    if (!Array.isArray(arr)) return [];
    const out: { category: MemoryCategory; content: string }[] = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const content = String(item.content ?? '').trim();
      if (!content) continue;
      out.push({ category: normalizeCategory(String(item.category ?? '')), content });
    }
    return out;
  } catch {
    return [];
  }
}

interface MemoryBody {
  category?: string;
  content?: string;
  source?: string;
  relatedEntity?: string | null;
  importance?: number;
  active?: boolean;
}

/**
 * 记忆路由（阶段 6）：
 * - CRUD 手动记忆（fact/event/relation）；
 * - POST /memories/extract 用模型从对话文本里自动提取并落库（source=model）；
 * - buildMemoryContext 供 chat/stream 注入 system 提示词。
 */
export async function memoryRoutes(app: FastifyInstance): Promise<void> {
  /**
   * 记忆列表。「白起的内心」面板要用 `q` / `category` / `sort` 做检索，
   * 但**不传任何参数时行为与改造前完全一致**（按重要度倒序、只给未删除的）。
   */
  app.get('/memories', async (req) => {
    const query = (req.query ?? {}) as {
      q?: string;
      category?: string;
      active?: string;
      sort?: string;
      source?: string;
      sources?: string;
      from?: string;
      to?: string;
    };
    const needle = query.q?.trim().toLowerCase() ?? '';
    const category = query.category?.trim() ?? '';
    // M7：来源筛选 —— `sources`（逗号分隔多值）优先于 `source`（单值）；
    // 两边都先 trim / 去空 / 去重，再按集合匹配。
    const rawSources = typeof query.sources === 'string' ? query.sources.trim() : '';
    const rawSource = typeof query.source === 'string' ? query.source.trim() : '';
    let sourceFilter: Set<string> | null = null;
    if (rawSources) {
      const list = [...new Set(rawSources.split(',').map((s) => s.trim()).filter(Boolean))];
      if (list.length > 0) sourceFilter = new Set(list);
    } else if (rawSource) {
      sourceFilter = new Set([rawSource]);
    }
    // M7：时间范围（整数毫秒）—— 非法值忽略（不 400）
    const fromMs = parseMsParam(query.from);
    const toMs = parseMsParam(query.to);

    const rows = db
      .select()
      .from(memories)
      .all()
      .filter((m) => m.deletedAt == null)
      .filter((m) => (query.active === '0' ? !m.active : query.active === '1' ? m.active : true))
      .filter((m) => (!category || category === 'all' ? true : m.category === category))
      .filter((m) => (sourceFilter ? sourceFilter.has(m.source) : true))
      .filter((m) => (fromMs == null ? true : m.createdAt >= fromMs))
      .filter((m) => (toMs == null ? true : m.createdAt <= toMs))
      .filter((m) =>
        needle
          ? m.content.toLowerCase().includes(needle) ||
            (m.relatedEntity ?? '').toLowerCase().includes(needle)
          : true,
      );

    rows.sort(
      query.sort === 'time'
        ? (a, b) => b.createdAt - a.createdAt
        : (a, b) => b.importance - a.importance || b.createdAt - a.createdAt,
    );
    return rows.map(toDTO);
  });

  /**
   * M7：导出全部未删记忆（备份/迁移用）。不含 id、不含软删，按 createdAt 升序，
   * 每条只带 `category/content/source/importance/relatedEntity/active/createdAt`。
   */
  app.get('/memories/export', async () => {
    const items: MemoryExportItem[] = db
      .select()
      .from(memories)
      .all()
      .filter((m) => m.deletedAt == null)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((m) => ({
        category: m.category,
        content: m.content,
        source: m.source,
        importance: m.importance,
        relatedEntity: m.relatedEntity ?? null,
        active: m.active,
        createdAt: m.createdAt,
      }));
    return { version: 1, exportedAt: now(), memories: items };
  });

  /**
   * M7：导入记忆（与 export 往返）。规则：
   * - `memories` 非数组 → 400 `{message:'memories 必须是数组'}`；>1000 条 → 400；
   * - content 去空白后为空、与未删记忆重复（含批内重复）、非对象条目 → 跳过并计入 skipped；
   * - source 只认 manual|model|ticket|theater，其余回落 manual（保持 canon 来源可导入）；
   * - category 走 normalizeCategory；importance 取整缺省 0；active 缺省 true；
   * - createdAt/updatedAt 采用传入 createdAt（非法用 now）；单条写入失败只跳过、不 500。
   */
  app.post('/memories/import', async (req, reply) => {
    const body = (req.body ?? {}) as { memories?: unknown };
    const raw = body.memories;
    if (!Array.isArray(raw)) {
      reply.code(400).send({ message: 'memories 必须是数组' });
      return;
    }
    if (raw.length > IMPORT_MAX) {
      reply.code(400).send({ message: `一次最多导入 ${IMPORT_MAX} 条记忆` });
      return;
    }
    const existing = new Set(
      db
        .select()
        .from(memories)
        .all()
        .filter((m) => m.deletedAt == null)
        .map((m) => m.content),
    );
    let imported = 0;
    let skipped = 0;
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        skipped += 1;
        continue;
      }
      const item = entry as Record<string, unknown>;
      const content = typeof item.content === 'string' ? item.content.trim() : '';
      if (!content || existing.has(content)) {
        skipped += 1;
        continue;
      }
      const ts = validTimestamp(item.createdAt) ?? now();
      try {
        db.insert(memories)
          .values({
            id: newId(),
            category: normalizeCategory(typeof item.category === 'string' ? item.category : undefined),
            content,
            source: normalizeSource(item.source),
            relatedEntity: typeof item.relatedEntity === 'string' ? item.relatedEntity : null,
            importance: toIntOr(item.importance, 0),
            active: typeof item.active === 'boolean' ? item.active : true,
            createdAt: ts,
            updatedAt: ts,
            deletedAt: null,
          })
          .run();
        existing.add(content);
        imported += 1;
      } catch (err) {
        console.warn('导入记忆失败（跳过该条）：', (err as Error).message);
        skipped += 1;
      }
    }
    return { imported, skipped };
  });

  app.post('/memories', async (req, reply) => {
    const body = (req.body ?? {}) as MemoryBody;
    const content = body.content?.trim();
    if (!content) {
      reply.code(400).send({ message: 'content 必填' });
      return;
    }
    const id = newId();
    const ts = now();
    db.insert(memories)
      .values({
        id,
        category: normalizeCategory(body.category),
        content,
        source: body.source ?? 'manual',
        relatedEntity: body.relatedEntity ?? null,
        importance: body.importance ?? 0,
        active: body.active ?? true,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    reply.code(201).send({ id, createdAt: ts });
  });

  app.patch('/memories/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as MemoryBody;

    const set: Record<string, unknown> = { updatedAt: now() };
    if (body.category !== undefined) set.category = normalizeCategory(body.category);
    if (body.content !== undefined) set.content = body.content.trim();
    if (body.relatedEntity !== undefined) set.relatedEntity = body.relatedEntity;
    if (body.importance !== undefined) set.importance = body.importance;
    if (body.active !== undefined) set.active = body.active;

    const result = db.update(memories).set(set).where(eq(memories.id, id)).run();
    if (result.changes === 0) {
      reply.code(404).send({ message: '记忆不存在' });
      return;
    }
    reply.send({ ok: true });
  });

  app.delete('/memories/:id', async (req) => {
    const { id } = req.params as { id: string };
    const ts = now();
    db.update(memories).set({ deletedAt: ts, updatedAt: ts }).where(eq(memories.id, id)).run();
    return { ok: true };
  });

  // 模型自动提取记忆：从最近对话文本里抽取值得记住的事实/事件/关系，去重后落库。
  app.post('/memories/extract', async (req, reply) => {
    // M7：自动写入开关 —— 关掉时直接返回 disabled，不调模型、不写记忆、不落 token_usage
    if (!getAutoMemoryEnabled()) {
      return { created: [], disabled: true };
    }
    const body = (req.body ?? {}) as { text?: string; model?: string };
    const text = body.text?.trim();
    if (!text) {
      reply.code(400).send({ message: 'text 必填' });
      return;
    }
    const model = body.model?.trim() || getModelConfig().model;
    const adapter = openaiCompatibleAdapter(getAdapterConfig());

    const prompt: ChatMessage[] = [
      {
        role: 'system',
        content:
          '你是「小蓝莓」的记忆提取器。从对话里提取值得长期记住的、关于用户两人的事实/事件/关系。只输出一个 JSON 数组，每项形如 {"category":"fact|event|relation","content":"一句话记忆"}。没有值得记住的就输出 []，不要输出 JSON 以外的任何文字。',
      },
      { role: 'user', content: text },
    ];

    const created: { id: string; category: string; content: string }[] = [];
    const started = now();
    let usage: Usage | undefined;
    try {
      const r = await adapter.complete({ model, messages: prompt });
      usage = r.usage;
      const items = parseExtracted(r.content);
      const existing = new Set(
        db
          .select()
          .from(memories)
          .all()
          .filter((m) => m.deletedAt == null)
          .map((m) => m.content),
      );
      for (const item of items) {
        if (existing.has(item.content)) continue;
        existing.add(item.content);
        const id = newId();
        const ts = now();
        db.insert(memories)
          .values({
            id,
            category: item.category,
            content: item.content,
            source: 'model',
            relatedEntity: null,
            importance: 1,
            active: true,
            createdAt: ts,
            updatedAt: ts,
          })
          .run();
        created.push({ id, category: item.category, content: item.content });
      }
    } catch (err) {
      console.error('提取记忆失败', err);
    }

    // 落 token_usage（featureType: memory），让花费统计自动覆盖记忆提取
    try {
      db.insert(tokenUsage)
        .values({
          id: newId(),
          timestamp: now(),
          conversationId: null,
          messageId: null,
          featureType: 'memory',
          model,
          tokenInput: usage?.input ?? 0,
          tokenOutput: usage?.output ?? 0,
          tokenTotal: (usage?.input ?? 0) + (usage?.output ?? 0),
          latencyMs: now() - started,
          status: 'success',
          createdAt: now(),
          updatedAt: now(),
        })
        .run();
    } catch {
      /* 落库失败不阻断 */
    }

    reply.send({ created });
  });
}
