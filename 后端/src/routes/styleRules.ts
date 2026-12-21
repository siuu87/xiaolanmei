import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { styleRules } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { DOCUMENT_MAX_BYTES, DocumentParseError, parseDocumentBuffer } from '../services/document.js';

/**
 * 世界书条目：「他的资料 → 世界书」里那个可以按 + 增删的列表。
 *
 * 交互：右上角 + 新增、可上下调序、每条带启用开关。
 * 原全局「世界书」就在这里：世界设定与说话方式都写成条目，
 * 由 `buildSystemPrompt()` 按 `position` **插进五模块拼成的角色设定正文里**。
 *
 * `module` 是**展示分组**：把条目归到不同模块（如「背景设定」「说话方式」），
 * 只影响资料页里怎么归组展示，不影响注入顺序（注入仍按 position + sortOrder）。
 */

/**
 * 插入位置（相对「角色设定」这块正文）：
 * - `before` 前：整块角色设定之前
 * - `middle` 中：角色设定**正文中间** —— 插在模块序列的正中（见 prompts.ts 的 insertion）
 * - `after`  后：整块角色设定之后
 */
export const STYLE_POSITIONS = ['before', 'middle', 'after'] as const;
export type StylePosition = (typeof STYLE_POSITIONS)[number];

export function normPosition(v: unknown): StylePosition | null {
  return typeof v === 'string' && (STYLE_POSITIONS as readonly string[]).includes(v)
    ? (v as StylePosition)
    : null;
}

/**
 * R9（2026-12-21）：世界书 @深度（参考小手机 / SillyTavern）。
 * - `injectAt='prompt'`：老行为，拼进 system prompt（按 position 前/中/后）；
 * - `injectAt='depth'`：不拼 system，命中后按 depth 插入会话消息（聊天记录中 @深度）。
 */
export const STYLE_INJECT_ATS = ['prompt', 'depth'] as const;
export type StyleInjectAt = (typeof STYLE_INJECT_ATS)[number];

export const DEPTH_ROLES = ['system', 'user', 'assistant'] as const;
export type DepthRole = (typeof DEPTH_ROLES)[number];

export const DEPTH_MIN = 0;
export const DEPTH_MAX = 20;
export const DEPTH_MAX_ENTRIES = 8;
export const DEPTH_MAX_CHARS = 6000;

export function normInjectAt(v: unknown): StyleInjectAt | null {
  return typeof v === 'string' && (STYLE_INJECT_ATS as readonly string[]).includes(v)
    ? (v as StyleInjectAt)
    : null;
}

export function normDepthRole(v: unknown): DepthRole | null {
  return typeof v === 'string' && (DEPTH_ROLES as readonly string[]).includes(v) ? (v as DepthRole) : null;
}

/** 深度取整并 clamp 到 0–20；非数字回落默认 4 */
export function normDepth(v: unknown): number {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return 4;
  const n = Number(v);
  if (!Number.isFinite(n)) return 4;
  return Math.min(DEPTH_MAX, Math.max(DEPTH_MIN, Math.round(n)));
}

/** 优先级取整；非数字回落默认 100 */
export function normPriority(v: unknown): number {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return 100;
  const n = Number(v);
  if (!Number.isFinite(n)) return 100;
  return Math.min(1_000_000, Math.max(-1_000_000, Math.round(n)));
}

interface StyleRuleBody {
  name?: string;
  content?: string;
  position?: string;
  enabled?: boolean;
  sortOrder?: number;
  module?: string;
  keys?: string;
  constant?: boolean;
  caseSensitive?: boolean;
  scanDepth?: number;
  injectAt?: string;
  depth?: number;
  depthRole?: string;
  priority?: number;
}

/** 关键词 / 常驻 / 扫描深度命中判断（system 注入与 depth 注入共用同一套规则） */
function ruleHits(r: { constant: boolean; keys: string; caseSensitive: boolean; scanDepth: number }, recentMessages: string[]): boolean {
  const keys = splitKeys(r.keys);
  if (r.constant || keys.length === 0) return true;
  const depth = Math.min(Math.max(Number(r.scanDepth) || 6, 1), 30);
  const recent = (recentMessages ?? []).slice(-depth).join('\n');
  const haystack = r.caseSensitive ? recent : recent.toLowerCase();
  return keys.some((k) => (r.caseSensitive ? haystack.includes(k) : haystack.includes(k.toLowerCase())));
}

/** 未删除的条目，按 sortOrder 升序（同序按创建时间兜底，与其它面板一致） */
function liveRows() {
  return db
    .select()
    .from(styleRules)
    .all()
    .filter((r) => r.deletedAt == null)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
}

/**
 * 取启用中的条目并按位置分组，交给 `buildSystemPrompt()` 插进角色设定正文。
 *
 * 2026-11-25 起向「网上世界书 / SillyTavern lorebook」靠拢：
 * - `constant = true`：常驻，每次都注入；
 * - `keys` 为空：兼容旧条目，也每次都注入；
 * - `keys` 非空：只有最近 `scanDepth` 条聊天里命中任一关键词才注入；
 * - `caseSensitive` 控制大小写。
 * 组内仍按 sortOrder 排序。
 */
export function enabledStyleRules(recentMessages: string[] = []): Record<StylePosition, string[]> {
  const out: Record<StylePosition, string[]> = { before: [], middle: [], after: [] };
  for (const r of liveRows()) {
    if (!r.enabled) continue;
    // 剧目票单独导入的世界书只属于那张票的聊天：由 ticketSystemBlock 按 worldbookIds 注入，
    // 不能再走全局世界书开关，否则会泄漏到主聊天/其他剧目。
    if ((r.module || '').startsWith('剧目 · ')) continue;
    // R9：@深度条目走聊天记录注入（见 enabledDepthStyleRules），不再拼进 system prompt。
    if ((r.injectAt ?? 'prompt') === 'depth') continue;
    if (!ruleHits(r, recentMessages ?? [])) continue;
    out[normPosition(r.position) ?? 'after'].push(r.content);
  }
  return out;
}

/** depth 注入的一条世界书（已按 priority / sortOrder 排序并完成条数与字数预算挑选） */
export interface DepthStyleEntry {
  id: string;
  content: string;
  depth: number;
  depthRole: DepthRole;
  priority: number;
  sortOrder: number;
}

/**
 * R9：命中且 `injectAt='depth'` 的**全局**世界书条目。
 *
 * 语义对齐小手机 / SillyTavern「聊天记录中 @深度」：
 * - 过滤：启用中、非「剧目 · 」专属（剧目专属世界书暂不支持 @深度，仍由 ticketSystemBlock 按原样进 system）；
 * - 命中：常驻 / keys 为空 / 关键词在最近 scanDepth 条里命中（与 system 世界书同一套规则）；
 * - 挑选：按 priority 降序、sortOrder 升序（同序按创建时间），最多 8 条，内容总长 ≤ 6000 字；
 *   超预算的跳过，继续看后面的；
 * - 返回顺序即最终注入的先后顺序（priority 越大越先）。
 */
export function enabledDepthStyleRules(recentMessages: string[] = []): DepthStyleEntry[] {
  const rows = liveRows()
    .filter((r) => r.enabled)
    .filter((r) => !(r.module || '').startsWith('剧目 · '))
    .filter((r) => (r.injectAt ?? 'prompt') === 'depth')
    .filter((r) => ruleHits(r, recentMessages ?? []))
    .sort((a, b) => b.priority - a.priority || a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  const picked: DepthStyleEntry[] = [];
  let total = 0;
  for (const r of rows) {
    if (picked.length >= DEPTH_MAX_ENTRIES) break;
    const add = picked.length ? r.content.length + 2 : r.content.length;
    if (total + add > DEPTH_MAX_CHARS) continue; // 超预算跳过，继续看后面的
    picked.push({
      id: r.id,
      content: r.content,
      depth: normDepth(r.depth),
      depthRole: normDepthRole(r.depthRole) ?? 'system',
      priority: r.priority,
      sortOrder: r.sortOrder,
    });
    total += add;
  }
  return picked;
}

/** 关键词：逗号 / 顿号 / 换行分隔，去重去空 */
export function splitKeys(raw: string): string[] {
  return [
    ...new Set(
      String(raw || '')
        .split(/[,，、\n\r]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

export async function styleRuleRoutes(app: FastifyInstance): Promise<void> {
  /**
   * 文档转文字：世界书导入用（2026-11-25）。
   * 支持 PDF / DOCX / TXT / MD / JSON / HTML；前端拿到 text 后自己切片、建条目。
   * 解析在服务端做，浏览器不用装 pdf.js。
   * 2026-12-20：TXT/MD/JSON/HTML 前端已本地解析（免网络、秒回），这里仍保留接口兼容；
   * 路由级 bodyLimit 32MB（20MB 文件 base64 后约 26.7MB，留余量），不再受全局 1MB 限制。
   */
  app.post('/style-rules/parse-document', { bodyLimit: 32 * 1024 * 1024 }, async (req, reply) => {
    const body = (req.body ?? {}) as { name?: string; data?: string };
    const name = String(body.name ?? '').trim();
    const raw = String(body.data ?? '');
    if (!raw) {
      reply.code(400).send({ message: '缺少文件内容' });
      return;
    }
    const b64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
    if (!/^[A-Za-z0-9+/=\s-_]*$/.test(b64)) {
      reply.code(400).send({ message: '文件内容不是合法的 base64' });
      return;
    }
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length || buf.length > DOCUMENT_MAX_BYTES) {
      reply.code(400).send({ message: `文件需在 1B ~ ${DOCUMENT_MAX_BYTES / 1024 / 1024}MB 之间` });
      return;
    }
    try {
      return await parseDocumentBuffer(name, buf);
    } catch (e) {
      if (e instanceof DocumentParseError) {
        reply.code(e.status).send({ message: e.message });
        return;
      }
      reply.code(500).send({ message: `解析失败：${(e as Error).message}` });
    }
  });

  app.get('/style-rules', async () =>
    liveRows().map((r) => ({
      id: r.id,
      name: r.name,
      content: r.content,
      position: r.position,
      enabled: r.enabled,
      sortOrder: r.sortOrder,
      module: r.module,
      keys: r.keys,
      constant: r.constant,
      caseSensitive: r.caseSensitive,
      scanDepth: r.scanDepth,
      injectAt: r.injectAt,
      depth: r.depth,
      depthRole: r.depthRole,
      priority: r.priority,
      createdAt: r.createdAt,
    })),
  );

  app.post('/style-rules', async (req, reply) => {
    const body = (req.body ?? {}) as StyleRuleBody;
    if (!body.name?.trim() || !body.content?.trim()) {
      reply.code(400).send({ message: 'name 与 content 必填' });
      return;
    }
    const id = newId();
    const ts = now();
    db.insert(styleRules)
      .values({
        id,
        name: body.name.trim(),
        content: body.content,
        position: normPosition(body.position) ?? 'after',
        enabled: body.enabled ?? true,
        sortOrder: body.sortOrder ?? 0,
        module: body.module?.trim() ?? '',
        keys: String(body.keys ?? '').trim(),
        constant: body.constant ?? false,
        caseSensitive: body.caseSensitive ?? false,
        scanDepth: Math.min(Math.max(Number(body.scanDepth) || 6, 1), 30),
        // R9：非法值回落默认（prompt / 4 / system / 100），保证旧调用方不受影响
        injectAt: normInjectAt(body.injectAt) ?? 'prompt',
        depth: normDepth(body.depth),
        depthRole: normDepthRole(body.depthRole) ?? 'system',
        priority: normPriority(body.priority),
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    reply.code(201).send({ id, createdAt: ts });
  });

  app.patch('/style-rules/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as StyleRuleBody;

    const set: Record<string, unknown> = { updatedAt: now() };
    if (body.name !== undefined) set.name = body.name.trim();
    if (body.content !== undefined) set.content = body.content;
    if (body.position !== undefined) {
      const p = normPosition(body.position);
      if (!p) {
        reply.code(400).send({ message: 'position 只能是 before / middle / after' });
        return;
      }
      set.position = p;
    }
    if (body.enabled !== undefined) set.enabled = body.enabled;
    if (body.sortOrder !== undefined) set.sortOrder = body.sortOrder;
    if (body.module !== undefined) set.module = body.module.trim();
    if (body.keys !== undefined) set.keys = String(body.keys).trim();
    if (body.constant !== undefined) set.constant = body.constant;
    if (body.caseSensitive !== undefined) set.caseSensitive = body.caseSensitive;
    if (body.scanDepth !== undefined) set.scanDepth = Math.min(Math.max(Number(body.scanDepth) || 6, 1), 30);
    // R9：@深度字段（非法 injectAt / depthRole 直接 400，与 position 校验一致；数值取整并 clamp）
    if (body.injectAt !== undefined) {
      const a = normInjectAt(body.injectAt);
      if (!a) {
        reply.code(400).send({ message: 'injectAt 只能是 prompt / depth' });
        return;
      }
      set.injectAt = a;
    }
    if (body.depthRole !== undefined) {
      const r = normDepthRole(body.depthRole);
      if (!r) {
        reply.code(400).send({ message: 'depthRole 只能是 system / user / assistant' });
        return;
      }
      set.depthRole = r;
    }
    if (body.depth !== undefined) {
      if (typeof body.depth !== 'number' || !Number.isFinite(body.depth)) {
        reply.code(400).send({ message: 'depth 需为 0–20 的数字' });
        return;
      }
      set.depth = normDepth(body.depth);
    }
    if (body.priority !== undefined) {
      if (typeof body.priority !== 'number' || !Number.isFinite(body.priority)) {
        reply.code(400).send({ message: 'priority 需为数字' });
        return;
      }
      set.priority = normPriority(body.priority);
    }

    const result = db.update(styleRules).set(set).where(eq(styleRules.id, id)).run();
    if (result.changes === 0) {
      reply.code(404).send({ message: '语言风格条目不存在' });
      return;
    }
    reply.send({ ok: true });
  });

  app.delete('/style-rules/:id', async (req) => {
    const { id } = req.params as { id: string };
    const ts = now();
    db.update(styleRules).set({ deletedAt: ts, updatedAt: ts }).where(eq(styleRules.id, id)).run();
    return { ok: true };
  });
}
