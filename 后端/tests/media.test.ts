/**
 * 图片上传 / 文档解析路由单测（临时库 + 真路由，不碰真库；落盘到 data/uploads 的测试文件在 after 里清理）。
 * 覆盖 2026-12-20 修复：
 *  - /api/upload 路由级 bodyLimit（原全局 1MB → 800KB 图就 413）
 *  - MIME 放宽：heic/heif/avif、image/jpg 归一化、mime 缺失/octet-stream 按扩展名兜底
 *  - 中文可诊断错误 + 413 中文提示
 *  - /api/style-rules/parse-document：TXT/MD/JSON/HTML（含 GBK）/DOCX/PDF/XLSX/CSV 中文解析、错误分支
 * 跑法：node node_modules/tsx/dist/cli.mjs --test tests/media.test.ts
 */
import './_setup.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import { uploadRoutes, normalizeImageMime } from '../src/routes/upload.js';
import { styleRuleRoutes } from '../src/routes/styleRules.js';
import { initDatabase } from '../src/db/client.js';
import { decodeText, parseDocumentBuffer } from '../src/services/document.js';

const FIX = path.resolve(process.cwd(), 'tests', 'fixtures', 'media');
const UPLOAD_DIR = path.resolve(process.cwd(), 'data', 'uploads');

initDatabase();
const app = Fastify({ logger: false });
await app.register(uploadRoutes, { prefix: '/api' });
await app.register(styleRuleRoutes, { prefix: '/api' });
await app.ready();

const createdFiles: string[] = [];
after(async () => {
  await app.close();
  for (const f of createdFiles) {
    try {
      fs.unlinkSync(path.join(UPLOAD_DIR, f));
    } catch {
      /* ignore */
    }
  }
});

const fixture = (name: string) => fs.readFileSync(path.join(FIX, name));
const b64 = (buf: Buffer) => buf.toString('base64');
const upload = (payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/api/upload', payload: JSON.stringify(payload), headers: { 'content-type': 'application/json' } });
const parseDoc = (payload: Record<string, unknown>) =>
  app.inject({
    method: 'POST',
    url: '/api/style-rules/parse-document',
    payload: JSON.stringify(payload),
    headers: { 'content-type': 'application/json' },
  });
const trackUrl = (url: string) => createdFiles.push(url.split('/').pop() || '');

/* ------------------------------ 图片上传 ------------------------------ */

test('小图 PNG 上传成功 + GET /api/files 可访问且字节一致', async () => {
  const bytes = fixture('small.png');
  const res = await upload({ name: '小蓝莓截图.png', mime: 'image/png', data: b64(bytes) });
  assert.equal(res.statusCode, 200, res.body);
  const j = res.json();
  assert.equal(j.mime, 'image/png');
  assert.equal(j.size, bytes.length);
  assert.equal(j.name, '小蓝莓截图.png');
  assert.match(j.url, /^\/api\/files\/[A-Za-z0-9_-]+\.png$/);
  trackUrl(j.url);

  const got = await app.inject({ method: 'GET', url: j.url });
  assert.equal(got.statusCode, 200);
  assert.equal(got.headers['content-type'], 'image/png');
  assert.equal(got.rawPayload.length, bytes.length);
  assert.ok(got.rawPayload.equals(bytes));
});

test('>2MB 的 JPEG（3MB，base64≈4MB）上传成功——证明 upload 路由 bodyLimit 已突破 1MB', async () => {
  const bytes = Buffer.alloc(3 * 1024 * 1024, 0xab);
  const res = await upload({ name: 'phone-photo.jpg', mime: 'image/jpeg', data: b64(bytes) });
  assert.equal(res.statusCode, 200, res.body);
  const j = res.json();
  assert.equal(j.mime, 'image/jpeg');
  assert.equal(j.size, 3 * 1024 * 1024);
  assert.match(j.url, /\.jpg$/);
  trackUrl(j.url);

  const got = await app.inject({ method: 'GET', url: j.url });
  assert.equal(got.statusCode, 200);
  assert.equal(got.headers['content-type'], 'image/jpeg');
  assert.equal(got.rawPayload.length, 3 * 1024 * 1024);
});

test('HEIC 原样上传成功（后端接受 image/heic，GET 回读也是 image/heic）', async () => {
  // 最小 HEIC 头（ftyp heic），不是真实图片，只验路由接受与落盘
  const bytes = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic', 'ascii'), Buffer.alloc(64, 0x11)]);
  const res = await upload({ name: 'IMG_1024.HEIC', mime: 'image/heic', data: b64(bytes) });
  assert.equal(res.statusCode, 200, res.body);
  const j = res.json();
  assert.equal(j.mime, 'image/heic');
  assert.match(j.url, /\.heic$/);
  trackUrl(j.url);

  const got = await app.inject({ method: 'GET', url: j.url });
  assert.equal(got.statusCode, 200);
  assert.equal(got.headers['content-type'], 'image/heic');
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.equal(got.rawPayload.length, bytes.length);
});

test('HEIF / AVIF / image/jpg / 缺失 mime / octet-stream 按扩展名兜底', async () => {
  const bytes = Buffer.alloc(256, 0x42);
  // image/jpg（非标准）→ 归一化成 image/jpeg
  const r1 = await upload({ name: 'legacy.jpg', mime: 'image/jpg', data: b64(bytes) });
  assert.equal(r1.statusCode, 200, r1.body);
  assert.equal(r1.json().mime, 'image/jpeg');
  assert.match(r1.json().url, /\.jpg$/);
  trackUrl(r1.json().url);

  // HEIF
  const r2 = await upload({ name: 'a.heif', mime: 'image/heif', data: b64(bytes) });
  assert.equal(r2.statusCode, 200, r2.body);
  assert.equal(r2.json().mime, 'image/heif');
  assert.match(r2.json().url, /\.heif$/);
  trackUrl(r2.json().url);

  // AVIF
  const r3 = await upload({ name: 'a.avif', mime: 'image/avif', data: b64(bytes) });
  assert.equal(r3.statusCode, 200, r3.body);
  assert.equal(r3.json().mime, 'image/avif');
  assert.match(r3.json().url, /\.avif$/);
  trackUrl(r3.json().url);

  // 浏览器漏传 mime → 按扩展名
  const r4 = await upload({ name: 'photo.PNG', mime: '', data: b64(bytes) });
  assert.equal(r4.statusCode, 200, r4.body);
  assert.equal(r4.json().mime, 'image/png');
  trackUrl(r4.json().url);

  // 非标准客户端把 HEIC 标成 application/octet-stream → 按扩展名兜底
  const r5 = await upload({ name: 'IMG_9.heic', mime: 'application/octet-stream', data: b64(bytes) });
  assert.equal(r5.statusCode, 200, r5.body);
  assert.equal(r5.json().mime, 'image/heic');
  trackUrl(r5.json().url);

  // data URL 前缀 + data URL 自带 mime
  const r6 = await upload({ name: 'x', mime: '', data: `data:image/webp;base64,${b64(bytes)}` });
  assert.equal(r6.statusCode, 200, r6.body);
  assert.equal(r6.json().mime, 'image/webp');
  trackUrl(r6.json().url);
});

test('不支持的图片格式返回中文可诊断错误（逐条列出收到的类型与支持范围）', async () => {
  const bytes = Buffer.alloc(64, 1);
  const r1 = await upload({ name: 'x.svg', mime: 'image/svg+xml', data: b64(bytes) });
  assert.equal(r1.statusCode, 400);
  assert.match(r1.json().message, /不支持的图片格式（image\/svg\+xml）/);
  assert.match(r1.json().message, /HEIC \/ HEIF \/ AVIF/);

  const r2 = await upload({ name: 'x.bmp', mime: 'image/bmp', data: b64(bytes) });
  assert.equal(r2.statusCode, 400);
  assert.match(r2.json().message, /不支持的图片格式（image\/bmp）/);

  const r3 = await upload({ name: 'x.tiff', mime: 'image/tiff', data: b64(bytes) });
  assert.equal(r3.statusCode, 400);

  // 既没有 mime 也没有可识别扩展名
  const r4 = await upload({ name: 'blob', mime: '', data: b64(bytes) });
  assert.equal(r4.statusCode, 400);
  assert.match(r4.json().message, /未知类型/);
});

test('大小/内容校验：空文件、非法 base64、超 8MB 都有明确中文错误', async () => {
  const bytes = Buffer.alloc(64, 1);
  const rEmpty = await upload({ name: 'empty.jpg', mime: 'image/jpeg', data: '' });
  assert.equal(rEmpty.statusCode, 400);
  assert.match(rEmpty.json().message, /图片大小需在 1B ~ 8MB 之间/);

  const rBad = await upload({ name: 'bad.jpg', mime: 'image/jpeg', data: '@@@not-base64@@@' });
  assert.equal(rBad.statusCode, 400);
  assert.match(rBad.json().message, /不是合法的 base64/);

  // 8MB + 1 字节：路由级校验（不是 Fastify bodyLimit）拦截，提示压缩
  const over = Buffer.alloc(8 * 1024 * 1024 + 1, 3);
  const rOver = await upload({ name: 'huge.jpg', mime: 'image/jpeg', data: b64(over) });
  assert.equal(rOver.statusCode, 400, rOver.body.slice(0, 200));
  assert.match(rOver.json().message, /图片大小需在 1B ~ 8MB 之间（当前 8\.00MB）/);
  assert.match(rOver.json().message, /压缩/);
});

test('请求体超过 12MB 路由级 bodyLimit → 413 且是中文提示（不再是英文 Request body is too large）', async () => {
  // 9MB 二进制 → base64 12MB → JSON 超过 12MB
  const over = Buffer.alloc(9 * 1024 * 1024, 7);
  const res = await upload({ name: 'giant.jpg', mime: 'image/jpeg', data: b64(over) });
  assert.equal(res.statusCode, 413, res.body.slice(0, 300));
  assert.match(res.json().message, /图片太大，超过服务器允许的上传大小（约 8MB）/);
});

test('normalizeImageMime 单元：别名/扩展名/非法组合', () => {
  assert.equal(normalizeImageMime('image/jpg', '', ''), 'image/jpeg');
  assert.equal(normalizeImageMime('IMAGE/PNG', '', ''), 'image/png');
  assert.equal(normalizeImageMime('', 'a.b.heic', ''), 'image/heic');
  assert.equal(normalizeImageMime('application/octet-stream', 'a.JPEG', ''), 'image/jpeg');
  assert.equal(normalizeImageMime('', '', 'data:image/avif;base64,AAAA'), 'image/avif');
  assert.equal(normalizeImageMime('image/svg+xml', 'a.svg', ''), '');
  assert.equal(normalizeImageMime('', 'noext', ''), '');
});

test('GET /api/files：不存在 404、非法文件名 400', async () => {
  const r1 = await app.inject({ method: 'GET', url: '/api/files/not-exist-xyz.png' });
  assert.equal(r1.statusCode, 404);
  assert.match(r1.json().message, /文件不存在/);

  const r2 = await app.inject({ method: 'GET', url: '/api/files/..%2F..%2Fetc%2Fpasswd' });
  assert.equal(r2.statusCode, 400);
});

/* ------------------------------ 文档解析 ------------------------------ */

test('TXT / MD / JSON / HTML 中文解析（含 GBK 回退）', async () => {
  const txt = await parseDoc({ name: 'note-cn.txt', data: b64(fixture('note-cn.txt')) });
  assert.equal(txt.statusCode, 200, txt.body);
  assert.equal(txt.json().kind, 'txt');
  assert.equal(txt.json().pages, 0);
  assert.match(txt.json().text, /小蓝莓中文测试文档/);
  assert.match(txt.json().text, /今晚八点一起看星星/);
  assert.equal(txt.json().chars, txt.json().text.length);

  const md = await parseDoc({ name: 'note-cn.md', data: b64(fixture('note-cn.md')) });
  assert.equal(md.statusCode, 200, md.body);
  assert.equal(md.json().kind, 'md');
  assert.match(md.json().text, /本周计划/);
  assert.match(md.json().text, /番茄牛腩/);

  const json = await parseDoc({ name: 'note-cn.json', data: b64(fixture('note-cn.json')) });
  assert.equal(json.statusCode, 200, json.body);
  assert.equal(json.json().kind, 'json');
  assert.match(json.json().text, /喜欢下雨天/);
  assert.match(json.json().text, /生日是十月十三日/);

  const html = await parseDoc({ name: 'page.html', data: b64(Buffer.from('<h1>中文 HTML</h1><p>世界书导入</p>', 'utf8')) });
  assert.equal(html.statusCode, 200, html.body);
  assert.equal(html.json().kind, 'html');
  assert.match(html.json().text, /中文 HTML/);

  // GBK 编码的中文 txt（Windows 记事本旧版）不能乱码
  const gbk = await parseDoc({ name: 'gbk-cn.txt', data: b64(fixture('gbk-cn.txt')) });
  assert.equal(gbk.statusCode, 200, gbk.body);
  assert.match(gbk.json().text, /这是 GBK 编码的中文笔记：蓝莓、世界书、测试。/);
  assert.match(gbk.json().text, /第二行。/);
  assert.ok(!gbk.json().text.includes('\uFFFD'), 'GBK 文本不应出现替换字符');
});

test('DOCX 中文解析（mammoth）', async () => {
  const res = await parseDoc({ name: 'note-cn.docx', data: b64(fixture('note-cn.docx')) });
  assert.equal(res.statusCode, 200, res.body);
  const j = res.json();
  assert.equal(j.kind, 'docx');
  assert.match(j.text, /小蓝莓中文 DOCX 测试文档/);
  assert.match(j.text, /第一段：这是一份用于验证文档解析的 Word/);
  assert.ok(j.chars > 80);
});

test('PDF 中文解析（pdf-parse，带首页页码标记）', async () => {
  const res = await parseDoc({ name: 'chinese.pdf', data: b64(fixture('chinese.pdf')) });
  assert.equal(res.statusCode, 200, res.body);
  const j = res.json();
  assert.equal(j.kind, 'pdf');
  assert.equal(j.pages, 1);
  assert.match(j.text, /【第 1 页】/);
  assert.match(j.text, /小蓝莓中文 PDF 测试文档/);
  assert.match(j.text, /第一段：这是一份用于验证 PDF/);
});

test('XLSX / CSV 中文解析（xlsx）', async () => {
  // 用 xlsx 自身生成一份中文工作簿，避免额外夹具
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['书名', '作者'],
    ['小王子', '圣埃克苏佩里'],
    ['夜航西飞', '柏瑞尔'],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, '书单');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const xlsxRes = await parseDoc({ name: '书单.xlsx', data: b64(buf) });
  assert.equal(xlsxRes.statusCode, 200, xlsxRes.body);
  assert.equal(xlsxRes.json().kind, 'sheet');
  assert.equal(xlsxRes.json().pages, 1);
  assert.match(xlsxRes.json().text, /【工作表：书单】/);
  assert.match(xlsxRes.json().text, /小王子/);

  const csvRes = await parseDoc({ name: '书单.csv', data: b64(Buffer.from('书名,作者\n小王子,圣埃克苏佩里\n', 'utf8')) });
  assert.equal(csvRes.statusCode, 200, csvRes.body);
  assert.equal(csvRes.json().kind, 'sheet');
  assert.match(csvRes.json().text, /小王子/);
});

test('错误分支：不支持格式 / 旧版 .doc 另存提示 / 缺 base64 / 空文件 / 空正文 / PDF 损坏', async () => {
  const bad = await parseDoc({ name: 'virus.exe', data: b64(Buffer.from('MZ')) });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().message, /暂不支持 \.exe/);
  assert.match(bad.json().message, /PDF \/ DOCX/);

  const doc = await parseDoc({ name: 'old.doc', data: b64(Buffer.from('legacy')) });
  assert.equal(doc.statusCode, 400);
  assert.match(doc.json().message, /旧版 \.doc 文件/);
  assert.match(doc.json().message, /另存为 \.docx/);

  const noExt = await parseDoc({ name: 'noext', data: b64(Buffer.from('abc')) });
  assert.equal(noExt.statusCode, 400);
  assert.match(noExt.json().message, /缺少文件扩展名/);

  const missing = await parseDoc({ name: 'a.txt', data: '' });
  assert.equal(missing.statusCode, 400);
  assert.match(missing.json().message, /缺少文件内容/);

  const badB64 = await parseDoc({ name: 'a.txt', data: '@@@' });
  assert.equal(badB64.statusCode, 400);
  assert.match(badB64.json().message, /不是合法的 base64/);

  const empty = await parseDoc({ name: 'empty.txt', data: b64(Buffer.from('  \n\n \t ')) });
  assert.equal(empty.statusCode, 422);
  assert.match(empty.json().message, /文档里没抽到文字/);

  const brokenPdf = await parseDoc({ name: 'broken.pdf', data: b64(Buffer.from('%PDF-1.4\nthis is not a real pdf\n%%EOF', 'latin1')) });
  assert.equal(brokenPdf.statusCode, 500, brokenPdf.body.slice(0, 200));
  assert.match(brokenPdf.json().message, /^解析失败：/);

  // 20MB 上限：20MB+1 字节 → 400（不是 413）
  const over = Buffer.alloc(20 * 1024 * 1024 + 1, 0x41);
  const overRes = await parseDoc({ name: 'huge.txt', data: b64(over) });
  assert.equal(overRes.statusCode, 400, overRes.body.slice(0, 200));
  assert.match(overRes.json().message, /文件需在 1B ~ 20MB 之间/);
});

test('document 服务单元：decodeText BOM/UTF-8/GBK；parseDocumentBuffer 校验', async () => {
  assert.equal(decodeText(Buffer.from('中文 UTF-8', 'utf8')), '中文 UTF-8');
  // UTF-8 BOM 去掉
  assert.equal(decodeText(Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x62])), 'ab');
  // UTF-16LE BOM
  const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('中文', 'utf16le')]);
  assert.equal(decodeText(u16), '中文');

  await assert.rejects(
    () => parseDocumentBuffer('noext', Buffer.from('x')),
    (e: Error & { status?: number }) => e.status === 400 && /缺少文件扩展名/.test(e.message),
  );
  await assert.rejects(
    () => parseDocumentBuffer('a.doc', Buffer.from('x')),
    (e: Error & { status?: number }) => e.status === 400 && /另存为 \.docx/.test(e.message),
  );
  await assert.rejects(
    () => parseDocumentBuffer('a.txt', Buffer.alloc(0)),
    (e: Error & { status?: number }) => e.status === 400 && /文件需在 1B ~ 20MB/.test(e.message),
  );
});
