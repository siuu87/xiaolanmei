/**
 * 文档转文字（世界书导入 / 聊天文件解析用）。
 *
 * 2026-12-20：从 routes/styleRules.ts 抽出来，便于单测与复用；解析依赖改为「按需动态加载」：
 * 某个依赖在部署环境缺失时，只让对应格式返回明确中文错误，而不是整个后端启动失败。
 * 纯文本类（TXT/MD/JSON/HTML）不依赖任何三方库；PDF/DOCX/XLSX/XLS/CSV 分别用 pdf-parse / mammoth / xlsx。
 */

/** 文档二进制上限（与路由/前端保持一致） */
export const DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;
/** 返回给调用方的正文上限（字符数）；chars 仍返回完整长度 */
export const DOCUMENT_TEXT_LIMIT = 200_000;

export const TEXT_EXTS = ['txt', 'md', 'markdown', 'json', 'html', 'htm'] as const;
export const SHEET_EXTS = ['xlsx', 'xls', 'csv'] as const;

export interface ParsedDocument {
  text: string;
  chars: number;
  pages: number;
  kind: string;
}

/** 带 HTTP 状态码的中文解析错误（路由直接按 status/message 回给前端） */
export class DocumentParseError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'DocumentParseError';
    this.status = status;
  }
}

/** 文本字节解码：UTF-16 BOM → 严格 UTF-8 → GBK 回退 → UTF-8 宽松（中文 txt 常见 GBK/UTF-8 混杂） */
export function decodeText(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('\uFFFD')) return utf8.replace(/^\uFEFF/, '');
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    return utf8.replace(/^\uFEFF/, '');
  }
}

/** 规范化抽出的正文（与旧实现保持完全一致，避免 chars/切片行为变化） */
function normalizeText(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function loadPdfParse(): Promise<
  (
    buf: Buffer,
    opts?: {
      pagerender?: (pageData: {
        getTextContent: () => Promise<{ items: { str: string; transform: number[] }[] }>;
      }) => Promise<string>;
    },
  ) => Promise<{ text: string; numpages?: number }>
> {
  try {
    // 必须引 lib 文件，index.js 会跑它自带的测试；pdf-parse 没有类型声明
    // @ts-expect-error pdf-parse 没有类型声明（与旧 styleRules.ts 的写法一致）
    const mod = (await import('pdf-parse/lib/pdf-parse.js')) as unknown as {
      default?: unknown;
    };
    const fn = (mod?.default ?? mod) as unknown;
    if (typeof fn !== 'function') throw new Error('pdf-parse 导出异常');
    return fn as never;
  } catch {
    throw new DocumentParseError(
      500,
      '服务器缺少 PDF 解析组件（pdf-parse）。请管理员在后端目录执行 npm install 后重启；临时可先把 PDF 转成 TXT 再上传',
    );
  }
}

async function loadMammoth(): Promise<{ extractRawText: (input: { buffer: Buffer }) => Promise<{ value: string }> }> {
  try {
    const mod = (await import('mammoth')) as unknown as { default?: unknown };
    const m = (mod?.default ?? mod) as { extractRawText?: unknown };
    if (typeof m?.extractRawText !== 'function') throw new Error('mammoth 导出异常');
    return m as never;
  } catch {
    throw new DocumentParseError(
      500,
      '服务器缺少 DOCX 解析组件（mammoth）。请管理员在后端目录执行 npm install 后重启；临时可先把 DOCX 另存为 TXT 再上传',
    );
  }
}

async function loadXlsx(): Promise<{
  read: (data: Buffer | string, opts: { type: 'buffer' | 'string'; cellDates: boolean }) => {
    SheetNames: string[];
    Sheets: Record<string, unknown>;
  };
  utils: { sheet_to_csv: (sheet: unknown, opts: { blankrows: boolean }) => string };
}> {
  try {
    const mod = (await import('xlsx')) as unknown as { default?: unknown };
    const m = (mod?.default ?? mod) as { read?: unknown; utils?: unknown };
    if (typeof m?.read !== 'function' || typeof (m as { utils?: { sheet_to_csv?: unknown } }).utils?.sheet_to_csv !== 'function') {
      throw new Error('xlsx 导出异常');
    }
    return m as never;
  } catch {
    throw new DocumentParseError(
      500,
      '服务器缺少表格解析组件（xlsx）。请管理员在后端目录执行 npm install 后重启；临时可先把表格另存为 CSV 再上传',
    );
  }
}

/**
 * 把上传的文件内容解析成纯文字。
 * @param name 原始文件名（决定格式；旧版 .doc/.wps 会给出明确另存提示）
 * @param buf  文件二进制
 * @throws DocumentParseError（400 不支持 / 422 没抽到文字 / 500 解析失败或缺依赖）
 */
export async function parseDocumentBuffer(name: string, buf: Buffer): Promise<ParsedDocument> {
  const fileName = String(name ?? '').trim();
  const ext = fileName.includes('.') ? (fileName.split('.').pop() ?? '').toLowerCase() : '';
  if (!ext) {
    throw new DocumentParseError(
      400,
      '缺少文件扩展名，无法判断文件类型（支持 PDF / DOCX / XLSX / XLS / CSV / TXT / MD / JSON / HTML）',
    );
  }
  if (!buf.length || buf.length > DOCUMENT_MAX_BYTES) {
    throw new DocumentParseError(400, `文件需在 1B ~ ${DOCUMENT_MAX_BYTES / 1024 / 1024}MB 之间`);
  }

  let text = '';
  let pages = 0;
  let kind = ext;

  try {
    if (ext === 'pdf') {
      const pdfParse = await loadPdfParse();
      const pageTexts: string[] = [];
      const parsed = await pdfParse(buf, {
        // 按页抽文字，保留页码；模型引用时能写 [文件名 p.N]
        pagerender: async (pageData) => {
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
      });
      pages = parsed.numpages || pageTexts.length;
      text = pageTexts.length
        ? pageTexts.map((p, i) => `【第 ${i + 1} 页】\n${p}`).join('\n\n')
        : parsed.text || '';
      kind = 'pdf';
    } else if (ext === 'docx') {
      const mammoth = await loadMammoth();
      const parsed = await mammoth.extractRawText({ buffer: buf });
      text = parsed.value || '';
      kind = 'docx';
    } else if ((SHEET_EXTS as readonly string[]).includes(ext)) {
      const XLSX = await loadXlsx();
      // CSV 是纯文本：先按 UTF-8/GBK 解码再交给 xlsx（直接传 Buffer 会被当二进制按 latin1 解 → 中文乱码）
      const wb =
        ext === 'csv'
          ? XLSX.read(decodeText(buf).replace(/^\uFEFF/, ''), { type: 'string', cellDates: true })
          : XLSX.read(buf, { type: 'buffer', cellDates: true });
      const sheets: string[] = [];
      for (const sheetName of wb.SheetNames) {
        const csv = XLSX.utils.sheet_to_csv(wb.Sheets[sheetName], { blankrows: false });
        sheets.push(`【工作表：${sheetName}】\n${csv}`);
      }
      text = sheets.join('\n\n');
      pages = wb.SheetNames.length;
      kind = 'sheet';
    } else if ((TEXT_EXTS as readonly string[]).includes(ext)) {
      text = decodeText(buf);
    } else if (['doc', 'wps', 'rtf', 'odt', 'pages'].includes(ext)) {
      throw new DocumentParseError(
        400,
        `暂不支持旧版 .${ext} 文件，请在 Word / WPS 里另存为 .docx 后再上传`,
      );
    } else {
      throw new DocumentParseError(
        400,
        `暂不支持 .${ext}，支持 PDF / DOCX / XLSX / XLS / CSV / TXT / MD / JSON / HTML；旧版 .doc/.wps 请先另存为 .docx`,
      );
    }
  } catch (e) {
    if (e instanceof DocumentParseError) throw e;
    const msg = (e as Error)?.message || String(e);
    throw new DocumentParseError(500, `解析失败：${msg}`);
  }

  const normalized = normalizeText(text);
  if (!normalized) {
    throw new DocumentParseError(422, '文档里没抽到文字（可能是扫描版 PDF 或空文件）');
  }
  return {
    text: normalized.slice(0, DOCUMENT_TEXT_LIMIT),
    chars: normalized.length,
    pages,
    kind,
  };
}
