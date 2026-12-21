import { request } from './conversations';

/** 插入位置：前 / 中 / 后（相对「角色设定」整块正文） */
export type StylePosition = 'before' | 'middle' | 'after';

/** 注入位置：prompt = 拼进系统提示词（沿用 position 前/中/后）；depth = 按深度插进聊天记录（小手机 / ST 式） */
export type StyleInjectAt = 'prompt' | 'depth';
/** 深度注入时，那条注入消息以谁的身份出现 */
export type StyleDepthRole = 'system' | 'user' | 'assistant';

export interface StyleRuleDTO {
  id: string;
  name: string;
  content: string;
  position: string;
  enabled: boolean;
  sortOrder: number;
  module: string;
  /** 触发关键词（逗号/换行分隔）；空 = 每次都注入 */
  keys: string;
  /** 常驻：不看关键词 */
  constant: boolean;
  caseSensitive: boolean;
  scanDepth: number;
  /** 注入位置：prompt（系统提示词）/ depth（聊天记录中按深度插入） */
  injectAt: StyleInjectAt;
  /** 深度 0–20：0 = 最后一条之后，1 = 最后一条之前，4 = 倒数第 4 条之前；越大越靠前（仅 depth 生效） */
  depth: number;
  /** 深度注入时的角色：system / user / assistant */
  depthRole: StyleDepthRole;
  /** 优先级：越大越先（默认 100）；用于 depth 条目的排序与预算挑选 */
  priority: number;
  createdAt: number;
}

export interface StyleRuleInput {
  name: string;
  content: string;
  position?: StylePosition;
  enabled?: boolean;
  sortOrder?: number;
  module?: string;
  keys?: string;
  constant?: boolean;
  caseSensitive?: boolean;
  scanDepth?: number;
  injectAt?: StyleInjectAt;
  depth?: number;
  depthRole?: StyleDepthRole;
  priority?: number;
}

/** 位置标签：UI 与验收都用这一份，别在别处再写一遍文案 */
export const POSITION_LABEL: Record<StylePosition, string> = {
  before: '前 · 角色设定之前',
  middle: '中 · 角色设定之中',
  after: '后 · 角色设定之后',
};

export const STYLE_POSITIONS: StylePosition[] = ['before', 'middle', 'after'];

export const STYLE_INJECT_ATS: StyleInjectAt[] = ['prompt', 'depth'];
export const STYLE_DEPTH_ROLES: StyleDepthRole[] = ['system', 'user', 'assistant'];

/** 注入位置选项文案（UI 与验收共用） */
export const INJECT_AT_LABEL: Record<StyleInjectAt, string> = {
  prompt: '系统提示词（前/中/后）',
  depth: '聊天记录中（按深度）',
};

/** 深度角色短标签；摘要里拼成「系统角色 / 用户角色 / 助手角色」 */
export const DEPTH_ROLE_LABEL: Record<StyleDepthRole, string> = {
  system: '系统',
  user: '用户',
  assistant: '助手',
};

export const DEFAULT_INJECT_AT: StyleInjectAt = 'prompt';
export const DEFAULT_DEPTH = 4;
export const DEFAULT_DEPTH_ROLE: StyleDepthRole = 'system';
export const DEFAULT_PRIORITY = 100;
export const DEPTH_MIN = 0;
export const DEPTH_MAX = 20;

export const listStyleRules = () => request<StyleRuleDTO[]>('/api/style-rules');

export const createStyleRule = (input: StyleRuleInput) =>
  request<{ id: string }>('/api/style-rules', { method: 'POST', body: JSON.stringify(input) });

export const patchStyleRule = (id: string, patch: Partial<StyleRuleInput>) =>
  request<{ ok: true }>(`/api/style-rules/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const deleteStyleRule = (id: string) =>
  request<{ ok: true }>(`/api/style-rules/${id}`, { method: 'DELETE' });

/* ------------------------------------------------------------------ *
 * 文档转文字（世界书导入 / 聊天文件解析共用）
 *
 * 2026-12-20：TXT / MD / JSON / HTML 纯文本类改为**浏览器本地解析**（免网络，秒回，不依赖后端）；
 * PDF / DOCX / XLSX / XLS / CSV 仍走后端 /api/style-rules/parse-document（VPS 上依赖已装好）。
 * 失败时抛中文可诊断错误（ChatPage 会 catch 后 setToolStatus 显示）。
 * ------------------------------------------------------------------ */

export const DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;
const DOCUMENT_TEXT_LIMIT = 200_000;
/** 本地解析（免网络）：纯文本类 */
export const LOCAL_DOCUMENT_EXTS = ['txt', 'md', 'markdown', 'json', 'html', 'htm'] as const;
/** 走后端解析：需要 pdf-parse / mammoth / xlsx */
export const REMOTE_DOCUMENT_EXTS = ['pdf', 'docx', 'xlsx', 'xls', 'csv'] as const;
const LEGACY_DOC_EXTS = ['doc', 'wps', 'rtf', 'odt', 'pages'];
const SUPPORTED_DOCUMENT_HINT = 'TXT / MD / JSON / HTML / PDF / DOCX / XLSX / XLS / CSV';

export interface ParsedDocument {
  text: string;
  chars: number;
  pages?: number;
  kind?: string;
}

/** 取小写扩展名（不含点）；没有扩展名返回 '' */
export function documentExt(name: string): string {
  const base = String(name ?? '').trim().split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function isLocalDocument(name: string): boolean {
  return (LOCAL_DOCUMENT_EXTS as readonly string[]).includes(documentExt(name));
}

export function isRemoteDocument(name: string): boolean {
  return (REMOTE_DOCUMENT_EXTS as readonly string[]).includes(documentExt(name));
}

function base64ToBytes(raw: string): Uint8Array {
  const b64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
  const clean = b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/=]*$/.test(clean)) throw new Error('文件内容不是合法的 base64，请重新选择文件');
  let bin = '';
  try {
    bin = atob(clean);
  } catch {
    throw new Error('读取文件失败（base64 解码失败），请重新选择文件');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * 文本字节解码：UTF-16 BOM → 严格 UTF-8 → GBK 回退 → UTF-8 宽松。
 * 中文 txt 常见 GBK（Windows 记事本旧版）与 UTF-8，直接 utf8 解会乱码。
 */
export function decodeTextBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    try {
      return new TextDecoder('gbk').decode(bytes).replace(/^\uFEFF/, '');
    } catch {
      return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
    }
  }
}

/** TXT / MD / JSON / HTML 本地解析（不联网）；输出与后端 parse-document 同一契约 */
export function parseTextDocumentLocal(input: { name: string; data: string }): ParsedDocument {
  const ext = documentExt(input.name);
  const raw = String(input.data ?? '');
  if (!raw) throw new Error('文件是空的，请重新选择文件');
  const bytes = base64ToBytes(raw);
  if (bytes.length === 0) throw new Error('文件是空的，请重新选择文件');
  if (bytes.length > DOCUMENT_MAX_BYTES) {
    throw new Error(`文件需在 1B ~ ${DOCUMENT_MAX_BYTES / 1024 / 1024}MB 之间（当前 ${(bytes.length / 1024 / 1024).toFixed(1)}MB）`);
  }
  const text = decodeTextBytes(bytes)
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) throw new Error('文件里没有可读取的文字（空文件？）');
  return { text: text.slice(0, DOCUMENT_TEXT_LIMIT), chars: text.length, pages: 0, kind: ext };
}

function normalizeRemoteError(e: unknown, ext: string): Error {
  const msg = (e as Error)?.message || '';
  if (/too large|payload|413/i.test(msg)) {
    return new Error(`文件太大，服务器拒绝接收（上限约 20MB），请换小一点的文件或压缩后再试`);
  }
  if (/failed to fetch|network|networkerror|load failed|fetch failed/i.test(msg)) {
    return new Error(`${ext.toUpperCase()} 文件解析失败：网络异常，请检查网络后重试（TXT / MD / JSON 可离线解析，不受影响）`);
  }
  return new Error(msg || '文件解析失败，请重试');
}

/**
 * 文档转文字（世界书导入 / 聊天文件解析共用）。
 * 契约不变：{ text, chars, pages?, kind? }；TXT/MD/JSON/HTML 本地解析，PDF/DOCX/XLSX/XLS/CSV 走后端。
 */
export async function parseWorldbookDocument(input: { name: string; data: string }): Promise<ParsedDocument> {
  const name = String(input?.name ?? '').trim();
  const data = String(input?.data ?? '');
  if (!data) throw new Error('文件内容为空，请重新选择文件');
  const ext = documentExt(name);
  if (!ext) {
    throw new Error(`缺少文件扩展名，无法判断文件类型（支持 ${SUPPORTED_DOCUMENT_HINT}）`);
  }
  if ((LOCAL_DOCUMENT_EXTS as readonly string[]).includes(ext)) {
    return parseTextDocumentLocal({ name, data });
  }
  if ((REMOTE_DOCUMENT_EXTS as readonly string[]).includes(ext)) {
    try {
      return await request<ParsedDocument>('/api/style-rules/parse-document', {
        method: 'POST',
        body: JSON.stringify({ name, data }),
      });
    } catch (e) {
      throw normalizeRemoteError(e, ext);
    }
  }
  if (LEGACY_DOC_EXTS.includes(ext)) {
    throw new Error(`暂不支持旧版 .${ext} 文件，请在 Word / WPS 里另存为 .docx 后再上传`);
  }
  throw new Error(`暂不支持 .${ext} 文件，支持 ${SUPPORTED_DOCUMENT_HINT}`);
}
