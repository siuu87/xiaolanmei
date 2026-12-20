/**
 * 产出物导出文件工具（ArtifactSidebar 导出按钮 × 工作台 ArtifactsPanel 列表下载共用）。
 *
 * 文件名清洗与 MIME 映射沿用旧 ArtifactSidebar 内联实现：doc→md、table→csv、code→按 lang（默认 txt）、
 * html→html、svg→svg；HTML/SVG/CSV 带对应 MIME，其余按纯文本落盘。
 */
import { artifactExportExt, type ArtifactKind } from '@/lib/api/work';

/** 文件名清洗：去掉路径分隔符与控制字符，留个可读的名字 */
export const safeArtifactFileName = (raw: string): string => {
  const s = raw
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return s || 'artifact';
};

const MIME: Record<string, string> = {
  html: 'text/html;charset=utf-8',
  svg: 'image/svg+xml;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
};

/** 生成下载文件名：`<清洗后的标题>.<扩展名>` */
export const artifactFileName = (
  title: string | null | undefined,
  kind: ArtifactKind | string,
  lang?: string | null,
): string => `${safeArtifactFileName(title || 'artifact')}.${artifactExportExt(kind, lang)}`;

/**
 * 把文本内容落盘下载（Blob + 隐藏 `<a download>`；不弹 toast，由调用方决定提示）。
 * 返回实际下载的文件名，方便调用方拼「已导出 …」提示。
 */
export const downloadArtifactContent = (opts: {
  title: string | null | undefined;
  kind: ArtifactKind | string;
  lang?: string | null;
  content: string;
}): string => {
  const ext = artifactExportExt(opts.kind, opts.lang);
  const name = artifactFileName(opts.title, opts.kind, opts.lang);
  const blob = new Blob([opts.content], { type: MIME[ext] ?? 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return name;
};
