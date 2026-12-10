import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { galleryItems } from '../db/schema.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from '../routes/stations.js';
import { getVisionConfig } from '../routes/vision.js';

/**
 * 相册 AI 分类（2026-11-24）。
 *
 * 用户的原话：「之后聊的内容都要存，然后分类让他自己直接分类」——
 * 所以分类不能只靠相册页那个按钮：
 * 1. 新图进相册（聊天发图 / 手动上传）后，后台**自动**排队分类（`queueAutoClassify`）；
 * 2. 服务启动后每 5 分钟扫一次「仍未分类」的图（`sweepPending`），
 *    这样先有图、后配识图模型的顺序也能补上；
 * 3. 每次只处理少量（默认 2 张），避免一次把模型额度打空、也不挡接口响应。
 *
 * 没配识图模型时全部静默跳过，图保持「待整理」，等模型配好下一轮自动补。
 */

export const GALLERY_CATEGORIES = [
  '自拍',
  '合照',
  '美食',
  '风景',
  '宠物',
  '物件',
  '截图',
  '表情包',
  '其他',
] as const;
export type GalleryCategory = (typeof GALLERY_CATEGORIES)[number];

const UPLOAD_DIR = path.resolve(process.cwd(), 'data', 'uploads');

const CLASSIFY_PROMPT = [
  '你是「小蓝莓」的相册整理助手，正在帮主人整理 TA 发过来的照片。',
  '请从下面这些类别里选**一个最贴切**的：自拍、合照、美食、风景、宠物、物件、截图、表情包、其他。',
  '再给 1~3 个不超过 6 个字的标签（例如：夜景、咖啡、聊天记录、可爱），以及一句 20 字以内的中文描述。',
  '只输出一个 JSON 对象，形如 {"category":"美食","tags":["咖啡","下午茶"],"note":"桌上的拿铁和可颂"}，不要输出 JSON 以外的任何文字。',
].join('\n');

type Row = typeof galleryItems.$inferSelect;

function readTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map((t) => String(t)) : [];
  } catch {
    return [];
  }
}

function normalizeCategory(raw: unknown): GalleryCategory | '' {
  const s = String(raw ?? '').trim();
  return (GALLERY_CATEGORIES as readonly string[]).includes(s) ? (s as GalleryCategory) : s ? '其他' : '';
}

/** `/api/files/xxx.png` → data/uploads/xxx.png → data URL；读不到返回 null */
function imageDataUrl(url: string): string | null {
  const m = /^\/api\/files\/([A-Za-z0-9._-]+)$/.exec(url);
  if (!m) return null;
  const name = m[1];
  const full = path.join(UPLOAD_DIR, name);
  if (!fs.existsSync(full)) return null;
  const ext = path.extname(name).slice(1).toLowerCase();
  const mime =
    ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : '';
  if (!mime) return null;
  const buf = fs.readFileSync(full);
  if (buf.length > 8 * 1024 * 1024) return null;
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function parseClassify(raw: string): { category: string; tags: string[]; note: string } | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(raw.slice(start, end + 1)) as { category?: unknown; tags?: unknown; note?: unknown };
    const category = normalizeCategory(obj.category);
    const tags = Array.isArray(obj.tags) ? obj.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 3) : [];
    const note = typeof obj.note === 'string' ? obj.note.trim().slice(0, 60) : '';
    return category ? { category, tags, note } : null;
  } catch {
    return null;
  }
}

export interface ClassifyResult {
  ok: boolean;
  classified: number;
  failed: number;
  remaining: number;
  model?: string;
  skipped?: boolean;
  message?: string;
}

/** 是否配了识图模型（配了才自动跑） */
export function hasVisionModel(): boolean {
  const v = getVisionConfig();
  return !!(v.model || getModelConfig().model);
}

async function classifyRows(rows: Row[], remainingBase: number): Promise<ClassifyResult> {
  const vision = getVisionConfig();
  const model = vision.model || getModelConfig().model;
  if (!model) {
    return { ok: true, classified: 0, failed: 0, remaining: remainingBase, skipped: true, message: '未配置识图模型' };
  }
  const adapterCfg = vision.baseUrl
    ? { baseUrl: vision.baseUrl, apiKey: vision.apiKey ?? '' }
    : getAdapterConfig(vision.stationId);
  const adapter = openaiCompatibleAdapter(adapterCfg);
  let classified = 0;
  let failed = 0;
  let firstError = '';
  for (const row of rows) {
    const dataUrl = imageDataUrl(row.url);
    if (!dataUrl) {
      failed += 1;
      continue;
    }
    try {
      const r = await adapter.complete({
        model,
        messages: [
          { role: 'system', content: CLASSIFY_PROMPT },
          { role: 'user', content: '请整理这张照片。', images: [dataUrl] },
        ],
      });
      const parsed = parseClassify(r.content ?? '');
      if (!parsed) {
        failed += 1;
        continue;
      }
      const tags = [...new Set([...readTags(row.tags), ...parsed.tags])].slice(0, 6);
      db.update(galleryItems)
        .set({ category: parsed.category, tags: JSON.stringify(tags), note: parsed.note || row.note, updatedAt: Date.now() })
        .where(eq(galleryItems.id, row.id))
        .run();
      classified += 1;
    } catch (err) {
      failed += 1;
      if (!firstError) firstError = (err as Error).message;
    }
  }
  return {
    ok: true,
    classified,
    failed,
    remaining: Math.max(0, remainingBase - classified),
    model,
    ...(classified === 0 && failed > 0 && !vision.model
      ? { message: `识图模型没跑通（${firstError || '模型通道不可达'}）` }
      : {}),
  };
}

function pendingRows(limit: number): Row[] {
  return db
    .select()
    .from(galleryItems)
    .all()
    .filter((g) => g.deletedAt == null && !g.category)
    .sort((a, b) => (a.takenAt ?? a.createdAt) - (b.takenAt ?? b.createdAt))
    .slice(0, limit);
}

function pendingCount(): number {
  return db.select().from(galleryItems).all().filter((g) => g.deletedAt == null && !g.category).length;
}

/** 认领一批待分类（给接口用） */
export async function classifyPending(limit = 6): Promise<ClassifyResult> {
  const total = pendingCount();
  const rows = pendingRows(limit);
  if (!rows.length) return { ok: true, classified: 0, failed: 0, remaining: 0 };
  return classifyRows(rows, total);
}

/** 指定 id 分类（单张「让他整理」用） */
export async function classifyIds(ids: string[]): Promise<ClassifyResult> {
  const wanted = new Set(ids);
  const rows = db
    .select()
    .from(galleryItems)
    .all()
    .filter((g) => g.deletedAt == null && wanted.has(g.id));
  const pending = rows.filter((g) => !g.category);
  if (!pending.length) return { ok: true, classified: 0, failed: 0, remaining: 0 };
  return classifyRows(pending, pending.length);
}

/** 写在照片背面的那句话：不是每张都写，让模型自己判断值不值得 */
const HIS_NOTE_PROMPT = [
  '你是白起，正在整理你们一起留下的照片。',
  '看这张照片，只有当你真的被这一刻打动、或它值得被记住时，才在照片背面写一句话。',
  '普通照片、截图、表情包、随手拍，不要硬写。',
  '如果写：第一人称、像写在拍立得背面的短句，18 个字以内，不要解释，不要说“这张照片”。',
  '只输出 JSON：{"his_note":"..."}；不写就输出 {"his_note":""}。',
].join('\n');

function parseHisNote(raw: string): string | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(raw.slice(start, end + 1)) as { his_note?: unknown };
    return typeof obj.his_note === 'string' ? obj.his_note.trim().slice(0, 40) : '';
  } catch {
    return null;
  }
}

export interface HisNoteResult {
  ok: boolean;
  note: string;
  skipped?: boolean;
  message?: string;
}

/** 给一张照片生成「他的话」；已经写过就直接返回 */
export async function composeHisNote(id: string): Promise<HisNoteResult> {
  const row = db.select().from(galleryItems).all().find((g) => g.id === id && g.deletedAt == null);
  if (!row) return { ok: false, note: '', message: '照片不存在' };
  if (row.hisNote?.trim()) return { ok: true, note: row.hisNote.trim() };
  if (row.category === '截图' || row.category === '表情包') {
    return { ok: true, note: '', skipped: true, message: '这张不适合留话' };
  }
  const vision = getVisionConfig();
  const model = vision.model || getModelConfig().model;
  if (!model) return { ok: true, note: '', skipped: true, message: '未配置识图模型' };
  const dataUrl = imageDataUrl(row.url);
  if (!dataUrl) return { ok: false, note: '', message: '图片文件读不到' };
  const adapterCfg = vision.baseUrl
    ? { baseUrl: vision.baseUrl, apiKey: vision.apiKey ?? '' }
    : getAdapterConfig(vision.stationId);
  const adapter = openaiCompatibleAdapter(adapterCfg);
  const when = new Date(row.takenAt ?? row.createdAt).toLocaleDateString('zh-CN');
  try {
    const r = await adapter.complete({
      model,
      messages: [
        { role: 'system', content: HIS_NOTE_PROMPT },
        {
          role: 'user',
          content: `日期：${when}\n分类：${row.category || '未分类'}\n已有描述：${row.note || '无'}\n请看看这张照片。`,
          images: [dataUrl],
        },
      ],
    });
    const note = parseHisNote(r.content ?? '');
    if (note === null) return { ok: false, note: '', message: '模型返回格式不对' };
    if (note) {
      db.update(galleryItems)
        .set({ hisNote: note, updatedAt: Date.now() })
        .where(eq(galleryItems.id, id))
        .run();
    }
    return { ok: true, note, skipped: !note };
  } catch (err) {
    return { ok: false, note: '', message: (err as Error).message };
  }
}

/* ------------------------- 自动队列（进程内串行） ------------------------- */

let chain: Promise<unknown> = Promise.resolve();

/**
 * 新图进相册后调用：后台排队分类，不阻塞消息落库。
 * 没配识图模型就跳过（留给 5 分钟一次的 sweep 补）。
 */
export function queueAutoClassify(ids: string[]): void {
  const list = ids.filter(Boolean);
  if (!list.length || !hasVisionModel()) return;
  chain = chain
    .then(async () => {
      for (const id of list) {
        try {
          await classifyIds([id]);
        } catch {
          /* 单张失败不影响队列 */
        }
      }
    })
    .catch(() => undefined);
}

/** 服务启动 / 定时扫描：把积压的「待整理」慢慢补完 */
export function startGalleryAutoClassify(intervalMs = 5 * 60 * 1000): void {
  const tick = async () => {
    try {
      if (!hasVisionModel()) return;
      await classifyPending(2);
    } catch {
      /* 静默 */
    }
  };
  // 启动 30 秒后先补一次（等设置/站子加载完），之后每 5 分钟一次
  setTimeout(() => void tick(), 30_000);
  setInterval(() => void tick(), intervalMs).unref?.();
}
