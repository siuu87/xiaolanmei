import { useRef, useState } from 'react';
import { FileUp, Loader2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import {
  createStyleRule,
  listStyleRules,
  parseWorldbookDocument,
} from '@/lib/api/styleRules';

/**
 * 世界书导入（2026-11-25）。
 *
 * 两种来源：
 * 1. 文档：PDF / DOCX / TXT / MD / JSON / HTML → 服务端抽文字（pdf-parse / mammoth）；
 * 2. 直接粘贴：把网上的世界书、设定、文档内容整段贴进来。
 *
 * 长文按 ~1200 字切段，每段建一条世界书条目（默认启用、位置「后」、同属一个模块），
 * 这样可以在列表里逐条开关，而不是把一整本 PDF 塞进每轮 system prompt。
 */
const CHUNK_SIZE = 1200;

function chunkText(text: string): string[] {
  const clean = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  const paras = clean.split(/\n{2,}/);
  const chunks: string[] = [];
  let buf = '';
  const push = () => {
    if (buf.trim()) chunks.push(buf.trim());
    buf = '';
  };
  for (const p of paras) {
    if (p.length > CHUNK_SIZE) {
      push();
      for (let i = 0; i < p.length; i += CHUNK_SIZE) chunks.push(p.slice(i, i + CHUNK_SIZE).trim());
      continue;
    }
    if (buf.length + p.length + 2 > CHUNK_SIZE) push();
    buf = buf ? `${buf}\n\n${p}` : p;
  }
  push();
  return chunks.filter(Boolean);
}

export function WorldbookImport({ onDone }: { onDone: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [module, setModule] = useState('');
  const [keys, setKeys] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const onFile = async (f: File | null) => {
    if (!f) return;
    setErr('');
    setMsg('');
    setBusy(true);
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取文件失败'));
        reader.readAsDataURL(f);
      });
      const r = await parseWorldbookDocument({ name: f.name, data });
      setText(r.text);
      setSourceName(f.name.replace(/\.[^.]+$/, ''));
      if (!module) setModule(`导入 · ${f.name.replace(/\.[^.]+$/, '')}`);
      setMsg(`已解析 ${f.name}：${r.chars.toLocaleString()} 字，切成 ${chunkText(r.text).length} 段待导入`);
    } catch (e) {
      setErr((e as Error).message || '解析失败');
    } finally {
      setBusy(false);
    }
  };

  const doImport = async () => {
    setErr('');
    setMsg('');
    const chunks = chunkText(text);
    if (!chunks.length) {
      setErr('还没有内容：先选文档或粘贴文本');
      return;
    }
    setBusy(true);
    try {
      const existing = await listStyleRules();
      const max = existing.reduce((m, r) => Math.max(m, r.sortOrder), 0);
      const base = (sourceName || '粘贴内容').trim().slice(0, 20);
      const mod = module.trim() || `导入 · ${base}`;
      for (let i = 0; i < chunks.length; i++) {
        await createStyleRule({
          name: `${base} · 第${i + 1}段`,
          content: chunks[i],
          module: mod,
          position: 'after',
          enabled,
          keys,
          constant: false,
          caseSensitive: false,
          scanDepth: 6,
          sortOrder: max + (i + 1) * 10,
        });
      }
      setMsg(`已导入 ${chunks.length} 条世界书条目${enabled ? '（已启用）' : '（先关着，你挑着开）'}`);
      setText('');
      setKeys('');
      if (fileRef.current) fileRef.current.value = '';
      onDone();
    } catch (e) {
      setErr((e as Error).message || '导入失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="worldbook-import">
      <CardHeader>
        <CardTitle>从文档导入</CardTitle>
        <CardDescription>
          PDF / DOCX / TXT / MD 直接抽文字，也可以把网上的世界书整段粘贴进来；长文自动按 ~1200 字切段。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <input
          ref={fileRef}
          type="file"
          accept=".pdf,.docx,.txt,.md,.markdown,.json,.html,.htm,.csv"
          hidden
          onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={busy}>
            <FileUp className="h-4 w-4" /> 选择文档
          </Button>
          <span className="text-[11px] text-muted-foreground">或直接在下面粘贴</span>
        </div>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={5}
          placeholder="把世界书 / 设定 / 文档内容粘到这里…"
          data-testid="worldbook-import-text"
          className="w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary"
        />

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-[12px] text-muted-foreground">来源名称</span>
            <input
              value={sourceName}
              onChange={(e) => setSourceName(e.target.value)}
              placeholder="如 白起世界书 / 世界观"
              className="w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] text-muted-foreground">模块（分组）</span>
            <input
              value={module}
              onChange={(e) => setModule(e.target.value)}
              placeholder="如 导入 · 世界观"
              className="w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
            />
          </label>
        </div>

        <label className="block">
          <span className="mb-1 block text-[12px] text-muted-foreground">
            触发关键词（逗号分隔，整批共用；留空 = 每次注入）
          </span>
          <input
            value={keys}
            onChange={(e) => setKeys(e.target.value)}
            placeholder="如 特遣署, 白起, 恋与"
            className="w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
          />
        </label>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
          导入后默认启用（不勾就先关着，等你在列表里挑）
        </label>

        {text ? (
          <p className="text-[11px] text-muted-foreground">
            {text.replace(/\s+/g, '').length.toLocaleString()} 字，将切成 {chunkText(text).length} 段
          </p>
        ) : null}
        {msg ? <p className="text-[11.5px] text-emerald-600">{msg}</p> : null}
        {err ? <p className="text-[11.5px] text-destructive">{err}</p> : null}

        <div className="flex justify-end">
          <Button onClick={() => void doImport()} disabled={busy || !text.trim()} data-testid="worldbook-import-go">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            拆分为条目并导入
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
