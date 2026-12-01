import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, FileText, MessageSquare, Plus, Trash2, Upload } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import {
  createRagDocument,
  deleteRagDocument,
  listRagCollections,
  listRagDocuments,
  type RagDocumentDTO,
} from '@/lib/api/rag';
import { parseWorldbookDocument } from '@/lib/api/styleRules';
import { useProjectStore } from './projectStore';

/** 单个项目：文档列表 + 上传/粘贴；「进入项目聊天」后只检索这个 collection */
export function ProjectDetailPage() {
  const { id = '' } = useParams();
  const goBack = useBack('/projects');
  const navigate = useNavigate();
  const setActive = useProjectStore((s) => s.setActive);
  const clearActive = useProjectStore((s) => s.clear);
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [docs, setDocs] = useState<RagDocumentDTO[]>([]);
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = () => {
    void Promise.all([listRagCollections(), listRagDocuments({ collectionId: id })])
      .then(([cols, ds]) => {
        const col = cols.find((c) => c.id === id);
        setName(col?.name ?? '项目');
        setDocs(ds);
      })
      .catch((e) => setErr((e as Error).message));
  };
  useEffect(load, [id]);

  const addText = async () => {
    const content = text.trim();
    if (!content) return;
    setBusy(true);
    setErr('');
    try {
      await createRagDocument({
        title: title.trim() || content.slice(0, 24),
        content,
        collectionId: id,
        category: 'general',
      });
      setText('');
      setTitle('');
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (f: File | null) => {
    if (!f) return;
    setBusy(true);
    setErr('');
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result || ''));
        r.onerror = () => reject(new Error('读取文件失败'));
        r.readAsDataURL(f);
      });
      const { text: content } = await parseWorldbookDocument({ name: f.name, data });
      await createRagDocument({
        title: f.name.replace(/\.[^.]+$/, ''),
        content,
        collectionId: id,
        fileType: f.name.split('.').pop()?.toLowerCase() ?? null,
        category: 'general',
      });
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const remove = async (docId: string) => {
    if (!confirm('删除这份文档？')) return;
    try {
      await deleteRagDocument(docId);
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const enterChat = () => {
    setActive(id, name);
    navigate('/chat');
  };

  return (
    <div className="min-h-full bg-page-bg px-4 py-6 text-foreground">
      <div className="mx-auto w-full max-w-md">
        <header className="mb-5 flex items-center gap-2">
          <button
            type="button"
            onClick={goBack}
            aria-label="返回"
            className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-2"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] tracking-[0.3em] text-muted-foreground">PROJECT</p>
            <h1 className="truncate font-serif text-xl font-semibold">{name}</h1>
          </div>
        </header>

        <button
          type="button"
          onClick={enterChat}
          className="mb-4 flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-2.5 text-[13px] font-medium text-primary-foreground transition hover:opacity-90"
        >
          <MessageSquare className="h-4 w-4" /> 在这个项目里聊天
        </button>
        <button
          type="button"
          onClick={() => {
            clearActive();
            navigate('/chat');
          }}
          className="mb-4 w-full rounded-xl border py-2 text-[12px] text-muted-foreground"
        >
          退出项目，回到全局记忆
        </button>

        <input
          ref={fileRef}
          type="file"
          accept=".pdf,.docx,.txt,.md,.markdown,.json,.html"
          hidden
          onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          className="mb-3 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed py-2.5 text-[12px] text-muted-foreground disabled:opacity-50"
        >
          <Upload className="h-4 w-4" /> 上传文档（PDF/DOCX/TXT/MD）
        </button>

        <div className="mb-4 space-y-2 rounded-2xl border bg-background p-3">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="文档标题（可空）"
            className="w-full rounded-lg border bg-background px-3 py-2 text-[12px] outline-none"
          />
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            placeholder="或者直接粘贴设定/资料…"
            className="w-full resize-y rounded-lg border bg-background px-3 py-2 text-[12px] outline-none"
          />
          <button
            type="button"
            onClick={() => void addText()}
            disabled={busy || !text.trim()}
            className="flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-[12px] text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> 加入项目
          </button>
        </div>

        {err && <p className="mb-2 text-[11.5px] text-destructive">{err}</p>}

        <div className="space-y-2">
          {docs.length === 0 && (
            <p className="py-8 text-center text-[12px] text-muted-foreground">项目里还没有文档。</p>
          )}
          {docs.map((d) => (
            <div key={d.id} className="flex items-center gap-2 rounded-xl border bg-background px-3 py-2">
              <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px]">{d.title || '未命名文档'}</p>
                <p className="text-[10px] text-muted-foreground">
                  {d.fileType ?? '文本'} · {d.chunkCount} 段
                </p>
              </div>
              <button
                type="button"
                onClick={() => void remove(d.id)}
                aria-label="删除文档"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
