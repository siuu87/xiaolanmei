import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { styleRules } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
// @ts-expect-error pdf-parse 没有类型声明；且必须引 lib 文件，index.js 会跑它自带的测试
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';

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
    const keys = splitKeys(r.keys);
    if (!r.constant && keys.length > 0) {
      const depth = Math.min(Math.max(Number(r.scanDepth) || 6, 1), 30);
      const recent = (recentMessages ?? []).slice(-depth).join('\n');
      const haystack = r.caseSensitive ? recent : recent.toLowerCase();
      const hit = keys.some((k) => (r.caseSensitive ? haystack.includes(k) : haystack.includes(k.toLowerCase())));
      if (!hit) continue;
    }
    out[normPosition(r.position) ?? 'after'].push(r.content);
  }
  return out;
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
   */
  app.post('/style-rules/parse-document', { bodyLimit: 25 * 1024 * 1024 }, async (req, reply) => {
    const body = (req.body ?? {}) as { name?: string; data?: string };
    const name = String(body.name ?? '').trim();
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    const raw = String(body.data ?? '');
    if (!raw) {
      reply.code(400).send({ message: '缺少文件内容' });
      return;
    }
    const b64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length || buf.length > 20 * 1024 * 1024) {
      reply.code(400).send({ message: '文件需在 1B ~ 20MB 之间' });
      return;
    }
    try {
      let text = '';
      let pages = 0;
      let kind = ext;
      if (ext === 'pdf') {
        const pageTexts: string[] = [];
        const parsed = await pdfParse(buf, {
          // 按页抽文字，保留页码；模型引用时能写 [文件名 p.N]
          pagerender: async (pageData: {
            getTextContent: () => Promise<{ items: { str: string; transform: number[] }[] }>;
          }) => {
            const content = await pageData.getTextContent();
            let lastY: number | null = null;
            let page = '';
            for (const item of content.items) {
              const y = item.transform?.[5] ?? null;
              if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) page += '\n';
              page += item.str;
              lastY = y;
            }
            pageTexts.push(page.trim());
            return page;
          },
        } as never);
        pages = parsed.numpages || pageTexts.length;
        text = pageTexts.length
          ? pageTexts.map((p, i) => `【第 ${i + 1} 页】\n${p}`).join('\n\n')
          : parsed.text;
        kind = 'pdf';
      } else if (ext === 'docx') {
        const parsed = await mammoth.extractRawText({ buffer: buf });
        text = parsed.value;
        kind = 'docx';
      } else if (['xlsx', 'xls', 'csv'].includes(ext)) {
        const wb = XLSX.read(buf, { type: 'buffer', cellDates: true });
        const sheets: string[] = [];
        for (const name of wb.SheetNames) {
          const csv = XLSX.utils.sheet_to_csv(wb.Sheets[name], { blankrows: false });
          sheets.push(`【工作表：${name}】\n${csv}`);
        }
        text = sheets.join('\n\n');
        pages = wb.SheetNames.length;
        kind = 'sheet';
      } else if (['txt', 'md', 'markdown', 'json', 'html', 'htm'].includes(ext)) {
        text = buf.toString('utf8');
      } else {
        reply.code(400).send({ message: `暂不支持 .${ext || '未知'}，支持 PDF / DOCX / XLSX / XLS / CSV / TXT / MD / JSON / HTML` });
        return;
      }
      text = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      if (!text) {
        reply.code(422).send({ message: '文档里没抽到文字（可能是扫描版 PDF）' });
        return;
      }
      return { text: text.slice(0, 200_000), chars: text.length, pages, kind };
    } catch (e) {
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
