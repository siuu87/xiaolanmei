export interface Artifact {
  id: string;
  lang: string;
  title: string;
  code: string;
}

const FENCE = /```([\w+#.-]*)\s*\n([\s\S]*?)```/g;

const PREVIEWABLE = new Set(['html', 'svg', 'markdown', 'md']);

function guessLang(code: string): string {
  if (/^\s*<!doctype html|<html[\s>]/i.test(code)) return 'html';
  if (/^\s*<svg[\s>]/i.test(code)) return 'svg';
  if (/^\s*(import|export)\s/.test(code) && /from ['"]react/.test(code)) return 'tsx';
  if (/^\s*(def|class)\s+\w+/.test(code) && /:/.test(code)) return 'python';
  return 'text';
}

function titleOf(code: string, lang: string, index: number): string {
  const first = code
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('//') && !l.startsWith('#') && !l.startsWith('*'));
  if (lang === 'html' || lang === 'svg') {
    const m = code.match(/<title>([^<]{1,60})<\/title>/i);
    if (m?.[1]) return m[1].trim();
  }
  const cleaned = (first ?? '').replace(/^#+\s*/, '').slice(0, 36);
  return cleaned || `代码片段 ${index + 1}`;
}

/**
 * 从一条消息里找可独立打开的 Artifact（代码块）。
 * 太短的普通内联代码不打扰；HTML/SVG/完整组件即使不长也给入口。
 */
export function parseArtifacts(content: string): Artifact[] {
  if (!content.includes('```')) return [];
  const out: Artifact[] = [];
  let m: RegExpExecArray | null;
  FENCE.lastIndex = 0;
  while ((m = FENCE.exec(content))) {
    const lang = (m[1] || '').toLowerCase() || guessLang(m[2]);
    const code = m[2].trim();
    if (!code) continue;
    if (code.length < 120 && !PREVIEWABLE.has(lang)) continue;
    out.push({
      id: `a${out.length}-${lang}`,
      lang,
      title: titleOf(code, lang, out.length),
      code,
    });
    if (out.length >= 4) break;
  }
  return out;
}

export function isPreviewable(lang: string): boolean {
  return PREVIEWABLE.has(lang) || lang === 'md';
}
