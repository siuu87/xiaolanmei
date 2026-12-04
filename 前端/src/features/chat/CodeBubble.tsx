import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, WrapText } from 'lucide-react';
import { cn } from '@/lib/utils';

const LANG_LABEL: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TSX',
  typescript: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JSX',
  javascript: 'JavaScript',
  html: 'HTML',
  xml: 'HTML',
  css: 'CSS',
  json: 'JSON',
  bash: 'Bash',
  sh: 'Shell',
  shell: 'Shell',
  zsh: 'Shell',
  py: 'Python',
  python: 'Python',
  sql: 'SQL',
  md: 'Markdown',
  markdown: 'Markdown',
  yml: 'YAML',
  yaml: 'YAML',
  text: 'Code',
};

function labelOf(lang: string) {
  return LANG_LABEL[lang.toLowerCase()] ?? (lang ? lang.toUpperCase() : 'Code');
}

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const el = document.createElement('textarea');
    el.value = value;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    el.remove();
  }
}

function highlight(code: string, language: string) {
  const lang = language.toLowerCase();
  const aliases: Record<string, string> = {
    tsx: 'typescript',
    jsx: 'javascript',
    html: 'html',
    xml: 'html',
    sh: 'bash',
    shell: 'bash',
    zsh: 'bash',
    py: 'python',
    md: 'markdown',
    yml: 'yaml',
  };
  return import('@/lib/highlightCode').then(({ highlightToHtml }) =>
    highlightToHtml(code, aliases[lang] ?? lang),
  );
}

/**
 * 代码专用气泡（2026-12-04）
 *
 * 纯代码消息不走普通聊天气泡，而是像一张小终端卡：
 * 语言标签、行号、换行开关、复制，正文用懒加载的 highlight.js 上色。
 */
export function CodeBubble({
  code,
  language,
  streaming,
  caption,
}: {
  code: string;
  language: string;
  streaming?: boolean;
  caption?: string;
}) {
  const [html, setHtml] = useState('');
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);

  const lineCount = useMemo(() => Math.max(1, code.split('\n').length), [code]);

  useEffect(() => {
    if (streaming) {
      setHtml('');
      return;
    }
    let cancelled = false;
    highlight(code, language)
      .then((next) => {
        if (!cancelled) setHtml(next);
      })
      .catch(() => {
        if (!cancelled) setHtml('');
      });
    return () => {
      cancelled = true;
    };
  }, [code, language, streaming]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <div
      data-testid="code-bubble"
      className="code-bubble w-full overflow-hidden rounded-[20px] border border-white/10 bg-[#141416] text-[#e8e8ea] shadow-[0_18px_44px_-34px_rgba(0,0,0,0.6)]"
    >
      <div className="flex items-center gap-2 border-b border-white/10 bg-white/[0.025] px-3 py-2">
        <span className="flex items-center gap-1" aria-hidden>
          <i className="h-1.5 w-1.5 rounded-full bg-white/30" />
          <i className="h-1.5 w-1.5 rounded-full bg-white/20" />
          <i className="h-1.5 w-1.5 rounded-full bg-white/10" />
        </span>
        <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/45">
          {labelOf(language)}
        </span>
        <span className="font-mono text-[10px] text-white/25">{lineCount} 行</span>
        <div className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setWrap((v) => !v)}
            aria-label={wrap ? '取消自动换行' : '自动换行'}
            title={wrap ? '取消自动换行' : '自动换行'}
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-full text-white/45 transition hover:bg-white/10 hover:text-white/80',
              wrap && 'bg-white/10 text-white/80',
            )}
          >
            <WrapText className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              void copyText(code).then(() => setCopied(true));
            }}
            aria-label="复制代码"
            title="复制代码"
            className="flex h-7 w-7 items-center justify-center rounded-full text-white/45 transition hover:bg-white/10 hover:text-white/80"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {caption ? (
        <p className="whitespace-pre-wrap border-b border-white/10 px-3.5 py-2.5 text-[13px] leading-5 text-white/70">
          {caption}
        </p>
      ) : null}

      <div className="max-h-[420px] overflow-auto overscroll-contain">
        <div className="grid min-w-full grid-cols-[auto_1fr]">
          <pre
            aria-hidden
            className="sticky left-0 z-[1] select-none border-r border-white/[0.06] bg-[#141416] px-2.5 py-3 text-right font-mono text-[11px] leading-5 text-white/20"
          >
            {Array.from({ length: lineCount }, (_, i) => String(i + 1)).join('\n')}
          </pre>
          <pre
            className={cn(
              'px-3 py-3 font-mono text-[12.5px] leading-5 text-[#e8e8ea]',
              wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
            )}
          >
            {html ? (
              <code dangerouslySetInnerHTML={{ __html: html }} />
            ) : (
              <code>{code}</code>
            )}
          </pre>
        </div>
      </div>
    </div>
  );
}
