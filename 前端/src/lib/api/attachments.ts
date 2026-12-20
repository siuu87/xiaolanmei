import { request } from './conversations';

export interface UploadedImage {
  id: string;
  url: string; // 后端静态地址 /api/files/xxx
  name: string;
  mime: string;
  size: number;
  dataUrl: string; // base64（仅内存，发给模型 / 即时展示）
  /** 是否经过 canvas 压缩/转码（如 HEIC→JPEG、大图→1600px JPEG） */
  converted?: boolean;
  /** 降级上传时的提示（例如浏览器无法解码 HEIC、已原样上传）；正常情况不返回 */
  warning?: string;
}

const MAX_BYTES = 8 * 1024 * 1024;
/** 小图不压缩，避免无谓的有损转码；超过它才走 canvas（手机相机原图经常 5~12MB） */
const COMPRESS_OVER = 1.5 * 1024 * 1024;
/** 与后端 后端/src/routes/upload.ts 的 IMAGE_MIME 保持一致 */
const IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/avif',
]);
const MIME_ALIAS: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/x-png': 'image/png',
  'image/heic-sequence': 'image/heic',
  'image/heif-sequence': 'image/heif',
};
const EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
};
const SUPPORTED_HINT = 'JPG / PNG / GIF / WEBP / HEIC / HEIF / AVIF';

const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

/**
 * 推断图片 mime：浏览器给的 file.type 有时是空串 / application/octet-stream / image/jpg，
 * 手机 HEIC 甚至可能被标成 application/octet-stream —— 统一归一化，并在缺失/非标准时按扩展名兜底。
 * 不支持的格式返回 ''。
 */
export function imageMimeOf(file: { name?: string; type?: string }): string {
  let mime = (file.type || '').toLowerCase().trim();
  if (MIME_ALIAS[mime]) mime = MIME_ALIAS[mime];
  if (IMAGE_MIME.has(mime)) return mime;
  const ext = (file.name || '').toLowerCase().split('.').pop() ?? '';
  return EXT_MIME[ext] ?? '';
}

/** 文件入口（「文件」选择器）判断是否图片：不能只看 file.type（HEIC / 非标准 MIME 会漏），要结合扩展名 */
export function isImageFile(name: string, mime = ''): boolean {
  return imageMimeOf({ name, type: mime }) !== '';
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('读取图片失败，请重新选择'));
    reader.readAsDataURL(file);
  });
}

/** 尝试用浏览器解码图片（HEIC 在 Chrome/Firefox 会失败，Safari 可解码）；失败返回 null 不抛 */
async function decodeImage(dataUrl: string): Promise<HTMLImageElement | null> {
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const timer = window.setTimeout(() => reject(new Error('decode timeout')), 8000);
      el.onload = () => {
        window.clearTimeout(timer);
        resolve(el);
      };
      el.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('decode error'));
      };
      el.src = dataUrl;
    });
  } catch {
    return null;
  }
}

/** 把已解码的图片画到 canvas 上导出 JPEG（白底，避免透明 PNG 变黑）；失败返回 null */
async function encodeJpeg(img: HTMLImageElement, file: File, max: number, quality: number): Promise<File | null> {
  try {
    const iw = img.naturalWidth || img.width || 1;
    const ih = img.naturalHeight || img.height || 1;
    const scale = Math.min(1, max / Math.max(iw, ih));
    const w = Math.max(1, Math.round(iw * scale));
    const h = Math.max(1, Math.round(ih * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob || blob.size === 0) return null;
    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg' });
  } catch {
    return null;
  }
}

interface PreparedImage {
  file: File;
  mime: string;
  converted: boolean;
  warning?: string;
}

/**
 * 上传前处理：
 * - GIF 原样（动图压成 JPEG 会丢帧）；
 * - HEIC/HEIF：尝试 canvas 转 JPEG（Safari 能解码），失败则原样上传（后端已接受 image/heic，避免用户完全发不了）；
 * - 其它图片 >1.5MB：压到 1600px JPEG 0.82，仍超 8MB 再降到 1280px 0.72；
 * - 解码失败但 ≤8MB：原样上传；>8MB：明确中文报错。
 */
async function prepareImage(file: File, mime: string): Promise<PreparedImage> {
  if (file.size === 0) throw new Error('图片文件是空的，请重新选择一张');
  const heic = mime === 'image/heic' || mime === 'image/heif';

  if (mime === 'image/gif') {
    if (file.size > MAX_BYTES) {
      throw new Error(`图片太大（${mb(file.size)}MB），GIF 无法压缩，需在 1B ~ 8MB 之间，请换一张小一点的图片`);
    }
    return { file, mime, converted: false };
  }

  if (!heic && file.size <= COMPRESS_OVER) return { file, mime, converted: false };

  const dataUrl = await readAsDataUrl(file);
  const img = await decodeImage(dataUrl);
  if (img) {
    let out = await encodeJpeg(img, file, 1600, 0.82);
    if (out && out.size > MAX_BYTES) out = await encodeJpeg(img, file, 1280, 0.72);
    if (out && out.size > 0 && out.size <= MAX_BYTES) {
      return { file: out, mime: 'image/jpeg', converted: true };
    }
    if (out && out.size > MAX_BYTES) {
      throw new Error(`图片太大（${mb(out.size)}MB），压缩后仍超过 8MB 上限，请换一张小一点的图片`);
    }
    // 浏览器能解码但 canvas 导出失败（如内存不足）→ 走下面的原样/报错分支
  }

  if (file.size > MAX_BYTES) {
    throw new Error(
      `图片太大（${mb(file.size)}MB），超过 8MB 上限，当前浏览器无法压缩这张图片；请换一张小一点的图片或转成 JPG 后再试`,
    );
  }
  if (heic) {
    return {
      file,
      mime,
      converted: false,
      warning: '当前浏览器无法把 HEIC 转成 JPG，已原样上传；若预览不显示或模型读不到图，请在相册里转成 JPG 后再发',
    };
  }
  return { file, mime, converted: false, warning: '当前浏览器无法压缩这张图片，已原样上传' };
}

/**
 * 上传一张图片：先读 base64（本地展示/发给模型），再落盘后端拿稳定 URL。
 * 失败时抛出中文可诊断错误（ChatPage 的 pickImages 会 catch 后 setToolStatus 显示）。
 */
export async function uploadImage(file: File): Promise<UploadedImage> {
  const mime = imageMimeOf(file);
  if (!mime) {
    const got = (file.type || '').toLowerCase().trim() || '未知类型';
    throw new Error(`不支持的图片格式（${got}）。支持 ${SUPPORTED_HINT}，请换一张图片或转成 JPG 后重试`);
  }

  const prepared = await prepareImage(file, mime);
  if (prepared.file.size === 0 || prepared.file.size > MAX_BYTES) {
    throw new Error(`图片大小需在 1B ~ ${MAX_BYTES / 1024 / 1024}MB 之间（当前 ${mb(prepared.file.size)}MB），请压缩后再试`);
  }

  const dataUrl = await readAsDataUrl(prepared.file);
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);

  let res: { id: string; url: string; name: string; mime: string; size: number };
  try {
    res = await request<{ id: string; url: string; name: string; mime: string; size: number }>('/api/upload', {
      method: 'POST',
      body: JSON.stringify({ name: prepared.file.name, mime: prepared.mime, data: base64 }),
    });
  } catch (e) {
    const msg = (e as Error)?.message || '';
    if (/too large|payload|413|图片太大/i.test(msg)) {
      throw new Error('图片太大，服务器拒绝接收（超过约 8MB 上传上限），请压缩后再试');
    }
    if (/failed to fetch|network|networkerror|load failed|econnreset|fetch failed/i.test(msg)) {
      throw new Error('网络异常，图片上传失败，请检查网络后重试');
    }
    throw new Error(msg || '图片上传失败，请重试');
  }

  return {
    ...res,
    dataUrl,
    converted: prepared.converted,
    ...(prepared.warning ? { warning: prepared.warning } : {}),
  };
}

/** 把已上传的图片 URL（/api/files/xxx 或 http）拉回并转 base64 data URL（发自定义表情包给模型读图时用） */
export async function urlToDataUrl(url: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new Error('读取图片失败，请检查网络后重试');
  }
  if (!res.ok) throw new Error('读取图片失败');
  const blob = await res.blob();
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}
