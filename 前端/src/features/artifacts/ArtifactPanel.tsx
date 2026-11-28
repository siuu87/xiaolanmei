import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Code2, Copy, Download, Eye, X } from 'lucide-react';
import { Markdown } from '@/components/Markdown';
import { isPreviewable, type Artifact } from './artifactParse';

function downloadName(a: Artifact): string {
  const ext: Record<string, string> = {
    html: 'html',
    svg: 'svg',
    markdown: 'md',
    md: 'md',
    tsx: 'tsx',
    jsx: 'jsx',
    javascript: 'js',
    js: 'js',
    typescript: 'ts',
    ts: 'ts',
    python: 'py',
    css: 'css',
    json: 'json',
  };
  const safe = (a.title || 'artifact').replace(/[\\/:*?"<>|]/g, '-').slice(0, 40);
  return `${safe}.${ext[a.lang] ?? 'txt'}`;
}

/** Artifact 右侧面板：HTML/SVG/Markdown 预览，或代码高亮文本；支持复制/下载 */
export function ArtifactPanel({ artifact, onClose }: { artifact: Artifact | null; onClose: () => void }) {
  const [tab, setTab] = useState<'preview' | 'code'>('preview');
  const [copied, setCopied] = useState(false);
  const preview = artifact ? isPreviewable(artifact.lang) : false;

  useEffect(() => {
    if (!artifact) return;
    setTab(isPreviewable(artifact.lang) ? 'preview' : 'code');
    setCopied(false);
  }, [artifact]);

  useEffect(() => {
    if (!artifact) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [artifact, onClose]);

  const srcdoc = useMemo(() => {
    if (!artifact) return '';
    if (artifact.lang === 'markdown' || artifact.lang === 'md') return '';
    return artifact.code;
  }, [artifact]);

  if (!artifact) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(artifact.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  };

  const download = () => {
    const blob = new Blob([artifact.code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadName(artifact);
    a.click();
    URL.revokeObjectURL(url);
  };

  return createPortal(
    <div className="fixed inset-0 z-[120] flex justify-end" data-testid="artifact-panel">
      <button type="button" aria-label="关闭预览" onClick={onClose} className="absolute inset-0 bg-black/55" />
      <section className="relative flex h-full w-full max-w-[620px] flex-col border-l border-cyan-200/15 bg-[#07151d] text-[#e7f3f5] shadow-2xl md:max-w-[680px]">
        <header className="flex items-center gap-2 border-b border-cyan-200/10 px-4 py-3">
          <Code2 className="h-4 w-4 text-cyan-300" />
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-serif text-[14px]">{artifact.title}</h2>
            <p className="text-[10px] uppercase tracking-[0.2em] text-cyan-100/35">{artifact.lang}</p>
          </div>
          <button type="button" onClick={() => void copy()} className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-cyan-300/10" aria-label="复制">
            {copied ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />}
          </button>
          <button type="button" onClick={download} className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-cyan-300/10" aria-label="下载">
            <Download className="h-4 w-4" />
          </button>
          <button type="button" onClick={onClose} className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-cyan-300/10" aria-label="关闭">
            <X className="h-4 w-4" />
          </button>
        </header>

        {preview && (
          <div className="flex gap-1 border-b border-cyan-200/10 px-3 py-1.5">
            <button
              type="button"
              onClick={() => setTab('preview')}
              className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] ${tab === 'preview' ? 'bg-cyan-300/15 text-cyan-100' : 'text-cyan-100/45'}`}
            >
              <Eye className="h-3 w-3" /> 预览
            </button>
            <button
              type="button"
              onClick={() => setTab('code')}
              className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] ${tab === 'code' ? 'bg-cyan-300/15 text-cyan-100' : 'text-cyan-100/45'}`}
            >
              <Code2 className="h-3 w-3" /> 代码
            </button>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-auto">
          {tab === 'preview' && preview ? (
            artifact.lang === 'markdown' || artifact.lang === 'md' ? (
              <div className="prose prose-invert max-w-none px-4 py-4 text-[14px]">
                <Markdown>{artifact.code}</Markdown>
              </div>
            ) : (
              <iframe
                title={artifact.title}
                sandbox="allow-scripts allow-forms allow-modals allow-popups"
                srcDoc={srcdoc}
                className="h-full min-h-[420px] w-full border-0 bg-white"
              />
            )
          ) : (
            <pre className="whitespace-pre-wrap break-words px-4 py-4 font-mono text-[12px] leading-6 text-cyan-50/85">
              <code>{artifact.code}</code>
            </pre>
          )}
        </div>
      </section>
    </div>,
    document.body,
  );
}
