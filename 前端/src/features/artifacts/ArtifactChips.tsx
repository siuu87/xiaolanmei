import { useMemo } from 'react';
import { Code2, ExternalLink } from 'lucide-react';
import { parseArtifacts, type Artifact } from './artifactParse';

/** 消息里的代码块入口：短代码不打扰，完整的 HTML/SVG/组件才出现 */
export function ArtifactChips({ content, onOpen }: { content: string; onOpen: (a: Artifact) => void }) {
  const artifacts = useMemo(() => parseArtifacts(content), [content]);
  if (artifacts.length === 0) return null;
  return (
    <div className="mt-2 space-y-1.5" data-testid="artifact-chips">
      {artifacts.map((a) => (
        <button
          key={a.id}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpen(a);
          }}
          onPointerDown={(e) => e.stopPropagation()}
          className="flex w-full items-center gap-2 rounded-xl border border-[var(--cal-line)] bg-[var(--cal-panel)] px-3 py-2 text-left transition hover:border-foreground/30"
        >
          <Code2 className="h-4 w-4 shrink-0 text-foreground/70" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12px] text-foreground/90">{a.title}</span>
            <span className="block text-[9px] uppercase tracking-[0.18em] text-muted-foreground">{a.lang}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
            打开 <ExternalLink className="h-3 w-3" />
          </span>
        </button>
      ))}
    </div>
  );
}
