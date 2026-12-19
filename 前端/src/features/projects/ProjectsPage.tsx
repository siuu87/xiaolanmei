import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, FolderPlus, Trash2, ChevronRight, BookOpen } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import {
  createRagCollection,
  deleteRagCollection,
  listRagCollections,
  type RagCollectionDTO,
} from '@/lib/api/rag';

/** 项目 / 知识库列表：每个项目是一组文档，聊天时只检索当前项目 */
export function ProjectsPage() {
  const goBack = useBack();
  const navigate = useNavigate();
  const [items, setItems] = useState<RagCollectionDTO[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = () => {
    void listRagCollections()
      .then(setItems)
      .catch((e) => setErr((e as Error).message));
  };
  useEffect(load, []);

  const create = async () => {
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setErr('');
    try {
      await createRagCollection({ name: n });
      setName('');
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!confirm('删除这个项目？项目里的文档关联会一起删掉。')) return;
    try {
      await deleteRagCollection(id);
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="min-h-full bg-page-bg px-4 py-6 text-foreground">
      <div className="mx-auto w-full max-w-md">
      <header className="rail-inset rail-inset-p16 mb-6 flex items-center gap-2">
          <button
            type="button"
            onClick={goBack}
            aria-label="返回"
            className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-2"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <p className="text-[10px] tracking-[0.3em] text-muted-foreground">PROJECTS</p>
            <h1 className="font-serif text-xl font-semibold">项目 · 知识库</h1>
          </div>
        </header>

        <div className="mb-4 flex gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="新项目名称，如「小说设定」"
            className="min-w-0 flex-1 rounded-xl border bg-background px-3 py-2 text-[13px] outline-none focus:border-primary"
          />
          <button
            type="button"
            disabled={busy || !name.trim()}
            onClick={() => void create()}
            className="flex items-center gap-1 rounded-xl bg-primary px-3 py-2 text-[12px] font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
          >
            <FolderPlus className="h-4 w-4" /> 新建
          </button>
        </div>

        {err && <p className="mb-3 text-[12px] text-destructive">{err}</p>}

        <div className="space-y-2.5">
          {items.length === 0 && (
            <p className="py-10 text-center text-[12px] text-muted-foreground">
              还没有项目。新建一个，把设定/资料放进去，聊天时只检索这个项目。
            </p>
          )}
          {items.map((p) => (
            <div key={p.id} className="paper-card flex items-center gap-3 p-4">
              <button
                type="button"
                onClick={() => navigate(`/projects/${p.id}`)}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <BookOpen className="h-5 w-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-medium">{p.name}</span>
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">
                    {p.documentCount} 份文档 · 点进去管理
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </button>
              <button
                type="button"
                onClick={() => void remove(p.id)}
                aria-label={`删除 ${p.name}`}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
