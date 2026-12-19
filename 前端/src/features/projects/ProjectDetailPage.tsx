import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronRight,
  FileText,
  Loader2,
  MessageSquare,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import {
  createRagDocument,
  deleteRagDocument,
  listRagCollections,
  listRagDocuments,
  updateRagCollection,
  type RagDocumentDTO,
} from '@/lib/api/rag';
import { parseWorldbookDocument } from '@/lib/api/styleRules';
import {
  artifactKindLabel,
  formatWorkTime,
  getWorkProject,
  type ProjectDetailDTO,
} from '@/lib/api/work';
import { ArtifactSidebar } from '@/features/artifacts/ArtifactSidebar';
import { useProjectStore } from './projectStore';

/** 单个项目：资料 + 项目指令 + 关联对话 + 产出物；「进入项目聊天」后只检索这个 collection */
export function ProjectDetailPage() {
  const { id = '' } = useParams();
  const goBack = useBack('/projects');
  const navigate = useNavigate();
  const setActive = useProjectStore((s) => s.setActive);
  const clearActive = useProjectStore((s) => s.clear);
  const fileRef = useRef<HTMLInputElement>(null);
  const instrTouchedRef = useRef(false);
  const [name, setName] = useState('');
  const [docs, setDocs] = useState<RagDocumentDTO[]>([]);
  const [project, setProject] = useState<ProjectDetailDTO | null>(null);
  const [instructionDraft, setInstructionDraft] = useState('');
  const [savingInstr, setSavingInstr] = useState(false);
  const [instrSaved, setInstrSaved] = useState(false);
  const [artifactOpen, setArtifactOpen] = useState<{ openId: string | null } | null>(null);
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = () => {
    void Promise.all([
      listRagCollections(),
      listRagDocuments({ collectionId: id }),
      // M6：项目聚合（指令 / 关联对话 / 产出物）；失败不影响资料区
      getWorkProject(id).catch(() => null),
    ])
      .then(([cols, ds, pd]) => {
        const col = cols.find((c) => c.id === id);
        setName(pd?.name ?? col?.name ?? '项目');
        setDocs(ds);
        setProject(pd);
        // 用户正在编辑指令时不要用远端值覆盖草稿
        if (!instrTouchedRef.current) {
          setInstructionDraft(pd?.instructions ?? col?.instructions ?? '');
        }
      })
      .catch((e) => setErr((e as Error).message));
  };
  // 切换项目：重置指令草稿的「已编辑」标记
  useEffect(() => {
    instrTouchedRef.current = false;
    setInstrSaved(false);
  }, [id]);
  useEffect(load, [id]);

  const saveInstructions = async () => {
    if (savingInstr) return;
    setSavingInstr(true);
    setErr('');
    try {
      await updateRagCollection(id, { instructions: instructionDraft.trim() });
      instrTouchedRef.current = false;
      setInstrSaved(true);
      window.setTimeout(() => setInstrSaved(false), 2200);
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSavingInstr(false);
    }
  };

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

  /** 进入这个项目的聊天；带 convId 时链接到具体会话（`/chat?c=<id>`，ChatPage 目前不读 c，仅作定位提示） */
  const enterChat = (convId?: string) => {
    setActive(id, name);
    navigate(convId ? `/chat?c=${encodeURIComponent(convId)}` : '/chat');
  };

  const conversations = project?.conversations ?? [];
  const artifacts = project?.artifacts ?? [];

  return (
    <div className="min-h-full bg-page-bg px-4 py-6 text-foreground">
      <div className="mx-auto w-full max-w-md">
      <header className="rail-inset rail-inset-p16 mb-5 flex items-center gap-2">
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
          onClick={() => enterChat()}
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

        {/* ===== M6：项目指令 / 风格（聊天时注入 system prompt；实测以项目当前指令为准） ===== */}
        <section data-testid="project-instructions-section" className="mt-6 rounded-2xl border bg-background p-3">
          <div className="mb-1 flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-muted-foreground" />
            <h2 className="text-[12.5px] font-semibold">项目指令 / 风格</h2>
          </div>
          <p className="mb-2 text-[11px] leading-5 text-muted-foreground">
            在这个项目里聊天时会带上这段指令（语气、角色、输出格式都可以写）。
          </p>
          <textarea
            data-testid="project-instructions"
            value={instructionDraft}
            onChange={(e) => {
              instrTouchedRef.current = true;
              setInstructionDraft(e.target.value);
            }}
            rows={3}
            placeholder="例：用温柔、简短的口语回答；输出表格时用 Markdown 表格。"
            className="w-full resize-y rounded-lg border bg-background px-3 py-2 text-[12px] leading-5 outline-none focus:border-primary/50"
          />
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              data-testid="project-instructions-save"
              onClick={() => void saveInstructions()}
              disabled={savingInstr}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-[12px] text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
            >
              {savingInstr && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {savingInstr ? '保存中…' : '保存指令'}
            </button>
            {instrSaved && (
              <span data-testid="project-instructions-saved" className="text-[11px] text-emerald-600 dark:text-emerald-300">
                已保存
              </span>
            )}
          </div>
        </section>

        {/* ===== M6：关联对话 ===== */}
        <section data-testid="project-conversations" className="mt-5">
          <div className="mb-2 flex items-center gap-1.5 px-0.5">
            <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />
            <h2 className="text-[12.5px] font-semibold">关联对话</h2>
            <span className="text-[11px] text-muted-foreground">{conversations.length}</span>
          </div>
          {conversations.length === 0 ? (
            <p
              data-testid="project-conversations-empty"
              className="rounded-xl border border-dashed py-4 text-center text-[11.5px] text-muted-foreground"
            >
              还没有关联对话 · 在这个项目里聊一句就会出现在这里
            </p>
          ) : (
            <div data-testid="project-conversation-list" className="space-y-2">
              {conversations.map((c) => (
                <Link
                  key={c.id}
                  to={`/chat?c=${encodeURIComponent(c.id)}`}
                  data-testid={`project-conversation-${c.id}`}
                  onClick={() => setActive(id, name)}
                  className="flex w-full items-center gap-2 rounded-xl border bg-background px-3 py-2 text-left transition hover:bg-surface-2 active:scale-[0.99]"
                >
                  <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium">{c.title || '未命名对话'}</span>
                    <span className="mt-0.5 block text-[10px] text-muted-foreground">
                      {formatWorkTime(c.updatedAt)}
                    </span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </Link>
              ))}
            </div>
          )}
        </section>

        {/* ===== M6：产出物 ===== */}
        <section data-testid="project-artifacts" className="mt-5">
          <div className="mb-2 flex items-center gap-1.5 px-0.5">
            <FileText className="h-3.5 w-3.5 text-muted-foreground" />
            <h2 className="text-[12.5px] font-semibold">产出物</h2>
            <span className="text-[11px] text-muted-foreground">{artifacts.length}</span>
          </div>
          {artifacts.length === 0 ? (
            <p
              data-testid="project-artifacts-empty"
              className="rounded-xl border border-dashed py-4 text-center text-[11.5px] text-muted-foreground"
            >
              还没有产出物 · 在这个项目里让它保存成文稿、表格或网页
            </p>
          ) : (
            <div data-testid="project-artifact-list" className="space-y-2">
              {artifacts.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  data-testid={`project-artifact-${a.id}`}
                  onClick={() => setArtifactOpen({ openId: a.id })}
                  className="flex w-full items-center gap-2 rounded-xl border bg-background px-3 py-2 text-left transition hover:bg-surface-2 active:scale-[0.99]"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <FileText className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium">{a.title || '未命名产出物'}</span>
                    <span className="mt-0.5 block text-[10px] text-muted-foreground">
                      {artifactKindLabel(a.kind)} · v{a.version}
                      {a.lang ? ` · ${a.lang}` : ''} · {formatWorkTime(a.updatedAt)}
                    </span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* M6 产出物抽屉：按项目 artifacts；保存/回滚后刷新项目详情 */}
      {artifactOpen && (
        <ArtifactSidebar
          artifacts={artifacts}
          openId={artifactOpen.openId}
          onClose={() => setArtifactOpen(null)}
          onChanged={load}
        />
      )}
    </div>
  );
}
