import { request } from './conversations';

export interface UploadedImage {
  id: string;
  url: string; // 后端静态地址 /api/files/xxx
  name: string;
  mime: string;
  size: number;
  dataUrl: string; // base64（仅内存，发给模型 / 即时展示）
}

const MAX_BYTES = 8 * 1024 * 1024;
const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

/** 手机相机原图经常 5~12MB，先压到 1600px / JPEG 0.82，避免上传超时或超过 8MB */
async function compressImage(file: File): Promise<File> {
  if (file.type === 'image/gif' || file.size <= 1.5 * 1024 * 1024) return file;
  const dataUrl = await readAsDataUrl(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('图片解码失败'));
    el.src = dataUrl;
  });
  const max = 1600;
  const scale = Math.min(1, max / Math.max(img.width || 1, img.height || 1));
  const w = Math.max(1, Math.round((img.width || 1) * scale));
  const h = Math.max(1, Math.round((img.height || 1) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return file;
  ctx.drawImage(img, 0, 0, w, h);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  if (!blob) return file;
  const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
  return new File([blob], name, { type: 'image/jpeg' });
}

/** 上传一张图片：先读 base64（本地展示/发给模型），再落盘后端拿稳定 URL。 */
export async function uploadImage(file: File): Promise<UploadedImage> {
  if (!IMAGE_MIME.has(file.type)) throw new Error('仅支持 png / jpeg / gif / webp 图片');
  const prepared = await compressImage(file);
  if (prepared.size === 0 || prepared.size > MAX_BYTES) {
    throw new Error(`图片大小需在 1B ~ ${MAX_BYTES / 1024 / 1024}MB 之间`);
  }

  const dataUrl = await readAsDataUrl(prepared);
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);

  const res = await request<{ id: string; url: string; name: string; mime: string; size: number }>(
    '/api/upload',
    {
      method: 'POST',
      body: JSON.stringify({ name: prepared.name, mime: prepared.type, data: base64 }),
    },
  );

  return { ...res, dataUrl };
}

/** 把已上传的图片 URL（/api/files/xxx 或 http）拉回并转 base64 data URL（发自定义表情包给模型读图时用） */
export async function urlToDataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error('读取图片失败');
  const blob = await res.blob();
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}
