import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db/client.js';
import { attachments } from '../db/schema.js';
import { newId, now } from '../utils/id.js';

/** 附件落盘目录（相对后端工作目录），与 data/blueberry.db 同级 */
const UPLOAD_DIR = path.resolve(process.cwd(), 'data', 'uploads');

// 允许的图片 mime（多模态发图用）。手机相册常见 HEIC/HEIF、AVIF，以及部分安卓/旧浏览器的 image/jpg。
const IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/avif',
]);
// 别名 → 规范 mime（落盘扩展名与回读 Content-Type 都用规范 mime）
const MIME_ALIAS: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/x-png': 'image/png',
  'image/heic-sequence': 'image/heic',
  'image/heif-sequence': 'image/heif',
};
const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
};
// 扩展名 → 规范 mime（mime 缺失/非标准时按文件名兜底；GET /files 回读 Content-Type 也用它）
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
const MAX_BYTES = 8 * 1024 * 1024; // 单张图片二进制上限 8MB（超限请前端压缩后上传）
// 路由级 bodyLimit：8MB 二进制 base64 后约 10.7MB，留 JSON 外壳余量。
// 注意 Fastify 默认全局 bodyLimit 只有 1MB（线上 800KB 图就 413 的根因），所以这里必须显式放大。
const UPLOAD_BODY_LIMIT = 12 * 1024 * 1024;
const SUPPORTED_HINT = 'JPG / PNG / GIF / WEBP / HEIC / HEIF / AVIF';

interface UploadBody {
  name?: string;
  mime?: string;
  data?: string; // base64（可带 data:xxx;base64, 前缀）
  messageId?: string | null;
}

/** 把请求里的 mime 归一化：data URL 前缀 / 别名 / 缺失或非标准时按扩展名兜底；不支持返回 '' */
export function normalizeImageMime(rawMime: string | undefined, name: string | undefined, data: string): string {
  let mime = String(rawMime ?? '').toLowerCase().trim();
  if (!mime && data.startsWith('data:')) {
    const semi = data.indexOf(';');
    if (semi > 5) mime = data.slice(5, semi).toLowerCase().trim();
  }
  if (MIME_ALIAS[mime]) mime = MIME_ALIAS[mime];
  if (IMAGE_MIME.has(mime)) return mime;
  const ext = String(name ?? '').toLowerCase().split('.').pop() ?? '';
  return EXT_MIME[ext] ?? '';
}

/**
 * 附件上传与静态服务（阶段 7 发图）。
 * POST /api/upload —— 接收 base64 图片，落盘 data/uploads，写 attachments 行，返回 {id,url,name,mime,size}。
 * GET /api/files/:name —— 按文件名回读图片（供前端 <img> 展示）。
 */
export async function uploadRoutes(app: FastifyInstance): Promise<void> {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });

  // 只作用于本插件（uploadRoutes 以 /api 前缀独立封装注册），不影响其它路由：
  // 把 Fastify 默认英文 413 换成可诊断的中文提示，其它异常也回 { message }。
  app.setErrorHandler((err, _req, reply) => {
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status === 413) {
      reply.code(413).send({
        message: `图片太大，超过服务器允许的上传大小（约 ${MAX_BYTES / 1024 / 1024}MB），请压缩后再试`,
        code: 'FST_ERR_CTP_BODY_TOO_LARGE',
      });
      return;
    }
    reply.code(status).send({ message: (err as Error).message || '上传失败' });
  });

  app.post('/upload', { bodyLimit: UPLOAD_BODY_LIMIT }, async (req, reply) => {
    const body = (req.body ?? {}) as UploadBody;
    const rawMime = String(body.mime ?? '').toLowerCase().trim();
    const mime = normalizeImageMime(body.mime, body.name, String(body.data ?? ''));
    if (!mime) {
      reply.code(400).send({
        message: `不支持的图片格式（${rawMime || '未知类型'}）。支持 ${SUPPORTED_HINT}，请换一张图片或转成 JPG 后重试`,
      });
      return;
    }
    let data = body.data ?? '';
    // 去掉可能的 data URL 前缀
    const comma = data.indexOf(',');
    if (data.startsWith('data:') && comma !== -1) data = data.slice(comma + 1);

    // Node 的 Buffer.from(base64) 对非法 base64 不会抛错而是静默截断，这里先做字符集校验
    if (!/^[A-Za-z0-9+/=\s-_]*$/.test(data)) {
      reply.code(400).send({ message: '图片数据不是合法的 base64' });
      return;
    }
    const buffer = Buffer.from(data, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_BYTES) {
      reply.code(400).send({
        message: `图片大小需在 1B ~ ${MAX_BYTES / 1024 / 1024}MB 之间（当前 ${(buffer.length / 1024 / 1024).toFixed(2)}MB），请压缩后再试`,
      });
      return;
    }

    const id = newId();
    const safeName = `${id}.${EXT[mime]}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, safeName), buffer);

    const ts = now();
    db.insert(attachments)
      .values({
        id,
        messageId: body.messageId ?? '', // 发图时前端会在建消息后补；空串表示待关联
        type: 'image',
        name: body.name ?? safeName,
        mime,
        path: safeName,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();

    return {
      id,
      url: `/api/files/${safeName}`,
      name: body.name ?? safeName,
      mime,
      size: buffer.length,
    };
  });

  app.get('/files/:name', async (req, reply) => {
    const { name } = req.params as { name: string };
    // 防路径穿越：只允许纯文件名（含我们生成的 id.扩展名），不含目录分隔符
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) {
      reply.code(400).send({ message: '非法文件名' });
      return;
    }
    const full = path.join(UPLOAD_DIR, name);
    if (!fs.existsSync(full)) {
      reply.code(404).send({ message: '文件不存在' });
      return;
    }
    const ext = path.extname(name).slice(1).toLowerCase();
    const mime = EXT_MIME[ext] ?? 'application/octet-stream';
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'public, max-age=86400');
    reply.type(mime).send(fs.readFileSync(full));
  });
}
