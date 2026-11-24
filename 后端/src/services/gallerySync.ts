import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { galleryItems, messages } from '../db/schema.js';
import { newId, now } from '../utils/id.js';

/**
 * 把「聊天里发过的图」同步进相册（2026-11-24）。
 *
 * 发图通道只有一条（`POST /api/upload` → `data/uploads`），聊天消息把引用存在
 * `messages.meta.images = [{url,name,mime}]` 里，相册表只存 URL + 元数据。
 * 所以这里不搬文件，只把「已经存在的引用」登记成相册条目：
 * - 以 url 去重，同一条上传被多条消息引用也只进相册一次；
 * - `takenAt` 用消息时间，照片墙按天分组才对得上；
 * - 默认打 `聊天` 标签、`category` 留空等「他」来分类。
 */

export interface ChatImageRef {
  url: string;
  name?: string;
  mime?: string;
}

/** 从消息 meta 里取图片引用；坏 JSON / 老格式一律返回空数组 */
export function parseImagesFromMeta(meta?: string | null): ChatImageRef[] {
  if (!meta) return [];
  try {
    const obj = JSON.parse(meta) as { images?: unknown };
    if (!Array.isArray(obj.images)) return [];
    return obj.images
      .filter((i): i is ChatImageRef => !!i && typeof (i as ChatImageRef).url === 'string')
      .map((i) => ({ url: i.url, name: i.name, mime: i.mime }));
  } catch {
    return [];
  }
}

function existingUrls(): Set<string> {
  const rows = db.select().from(galleryItems).all();
  return new Set(rows.filter((g) => g.deletedAt == null).map((g) => g.url));
}

/**
 * 登记一批图片。返回新增条目的 id（已存在的不重复插），
 * 调用方可以拿 id 去排队自动分类。
 * `note` 只在显式传入时写；聊天图默认写「聊天里发过的一张图」。
 */
export function addImagesToGallery(
  images: ChatImageRef[],
  opts: { createdAt?: number; note?: string; tags?: string[]; category?: string } = {},
): string[] {
  if (!images.length) return [];
  const seen = existingUrls();
  const ids: string[] = [];
  for (const img of images) {
    if (!img.url || seen.has(img.url)) continue;
    seen.add(img.url);
    const ts = opts.createdAt ?? now();
    const id = newId();
    db.insert(galleryItems)
      .values({
        id,
        url: img.url,
        name: img.name ?? null,
        mime: img.mime ?? null,
        note: opts.note ?? '聊天里发过的一张图',
        tags: JSON.stringify(opts.tags ?? ['聊天']),
        category: opts.category ?? '',
        takenAt: ts,
        sortOrder: 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    ids.push(id);
  }
  return ids;
}

/**
 * 扫一遍全部消息，把 meta.images 里的图补进相册。
 * 给「相册 → 从聊天导入」按钮用；幂等，重复点不会重复加。
 */
export function syncChatImages(): { scanned: number; withImages: number; added: number; ids: string[] } {
  const rows = db.select().from(messages).all().filter((m) => m.deletedAt == null && !!m.meta);
  let withImages = 0;
  const ids: string[] = [];
  const seen = existingUrls();
  for (const m of rows) {
    const imgs = parseImagesFromMeta(m.meta);
    if (!imgs.length) continue;
    withImages += 1;
    for (const img of imgs) {
      if (!img.url || seen.has(img.url)) continue;
      seen.add(img.url);
      const id = newId();
      const ts = m.createdAt;
      db.insert(galleryItems)
        .values({
          id,
          url: img.url,
          name: img.name ?? null,
          mime: img.mime ?? null,
          note: '聊天里发过的一张图',
          tags: JSON.stringify(['聊天']),
          category: '',
          takenAt: ts,
          sortOrder: 0,
          createdAt: now(),
          updatedAt: now(),
        })
        .run();
      ids.push(id);
    }
  }
  return { scanned: rows.length, withImages, added: ids.length, ids };
}

/** 单条消息落库后顺手登记（发图即时进相册，不用等用户点导入） */
export function syncMessageImages(messageId: string): string[] {
  const row = db.select().from(messages).where(eq(messages.id, messageId)).get();
  if (!row) return [];
  return addImagesToGallery(parseImagesFromMeta(row.meta), { createdAt: row.createdAt });
}
