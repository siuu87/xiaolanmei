import { request } from './conversations';
import { uploadImage } from './attachments';

/**
 * 相册（together → gallery）。
 *
 * 上传**复用发图那条通道**（`uploadImage` → `POST /api/upload` → `data/uploads`），
 * 这里只提交 URL + 元数据。图片本体永远只有一份，所以别在这条路上再加 base64。
 */

export interface GalleryItemDTO {
  id: string;
  url: string;
  name: string | null;
  mime: string | null;
  note: string | null;
  /** 白起留在照片背面的那句话；空 = 这张没留 */
  hisNote: string;
  tags: string[];
  /** 分类：自拍 / 合照 / 美食 / 风景 / 宠物 / 物件 / 截图 / 表情包 / 其他；空 = 待分类 */
  category: string;
  takenAt: number | null;
  sortOrder: number;
  createdAt: number;
}

export interface GalleryTagCount {
  tag: string;
  count: number;
}

export interface GalleryCategoryCount {
  category: string;
  count: number;
}

/** 相册分类（和后端 GALLERY_CATEGORIES 保持一致） */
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

export const listGallery = (opts?: { tag?: string; category?: string }) => {
  const q = new URLSearchParams();
  if (opts?.tag) q.set('tag', opts.tag);
  if (opts?.category) q.set('category', opts.category);
  const s = q.toString();
  return request<GalleryItemDTO[]>(`/api/gallery${s ? `?${s}` : ''}`);
};

export const listGalleryTags = () => request<GalleryTagCount[]>('/api/gallery/tags');

export const listGalleryCategories = () =>
  request<GalleryCategoryCount[]>('/api/gallery/categories');

/** 把聊天里发过的图登记进相册（幂等） */
export const syncChatImages = () =>
  request<{ ok: true; scanned: number; withImages: number; added: number }>('/api/gallery/sync-chat', {
    method: 'POST',
  });

/** 让他整理照片：一次一小批，返回 remaining，前端循环到 0 */
export const classifyGallery = (opts?: { ids?: string[]; limit?: number }) =>
  request<{ ok: true; classified: number; failed: number; remaining: number; model?: string; message?: string }>(
    '/api/gallery/classify',
    { method: 'POST', body: JSON.stringify(opts ?? {}) },
  );

export const createGalleryItem = (input: {
  url: string;
  name?: string;
  mime?: string;
  note?: string;
  tags?: string[];
  category?: string;
}) =>
  request<{ id: string; createdAt: number }>('/api/gallery', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const patchGalleryItem = (
  id: string,
  patch: Partial<{ name: string; note: string; tags: string[]; category: string; takenAt: number; sortOrder: number }>,
) => request<{ ok: true }>(`/api/gallery/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const deleteGalleryItem = (id: string) =>
  request<{ ok: true }>(`/api/gallery/${id}`, { method: 'DELETE' });

/** 让他给这张照片留一句话（不是每张都会写） */
export const requestPhotoNote = (id: string) =>
  request<{ ok: boolean; note: string; skipped?: boolean; message?: string }>(
    `/api/gallery/${id}/his-note`,
    { method: 'POST' },
  );

/** Remember-Me 侧车状态（2026-10-19）：后端探活 8787，前端不跨域 */
export interface RememberMeStatus {
  up: boolean;
  base: string;
  dashboard: string;
}

export const getRememberMeStatus = () =>
  request<RememberMeStatus>('/api/gallery/remember/status');

/** 一步到位：先上传图片，再建一条相册记录 */
export async function uploadToGallery(
  file: File,
  extra?: { note?: string; tags?: string[] },
): Promise<{ id: string; url: string }> {
  const up = await uploadImage(file);
  const created = await createGalleryItem({
    url: up.url,
    name: up.name ?? file.name,
    mime: file.type,
    note: extra?.note,
    tags: extra?.tags,
  });
  return { id: created.id, url: up.url };
}
