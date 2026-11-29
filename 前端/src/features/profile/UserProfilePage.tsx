import { useEffect, useState } from 'react';
import { ArrowLeft, Check, History, RotateCcw, Save, ShieldAlert, Trash2 } from 'lucide-react';
import { useBack } from '@/lib/navigateBack';
import {
  clearUserProfile,
  getUserProfile,
  rollbackUserProfile,
  saveUserProfile,
  type RevisionDTO,
  type UserProfileDTO,
} from '@/lib/api/userProfile';

/**
 * User Profile / 活手记。
 * 1-5 节每轮注入，第 6 节只做观察池、绝不注入。
 */
export function UserProfilePage() {
  const goBack = useBack();
  const [profile, setProfile] = useState<UserProfileDTO | null>(null);
  const [markdown, setMarkdown] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => {
    void getUserProfile()
      .then((p) => {
        setProfile(p);
        setMarkdown(p.markdown);
      })
      .catch((e) => setErr((e as Error).message));
  };
  useEffect(load, []);

  const save = async (force = false) => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await saveUserProfile(markdown, force);
      setMsg('已保存，下一轮对话开始生效');
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const rollback = async (rev: RevisionDTO) => {
    if (!confirm(`回滚到 ${new Date(rev.savedAt).toLocaleString()} 的快照？`)) return;
    try {
      await rollbackUserProfile(rev.id);
      setMsg('已回滚');
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const clear = async () => {
    if (!confirm('清空并恢复空白模板？旧内容会先存快照。')) return;
    try {
      await clearUserProfile();
      setMsg('已清空为空白模板');
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const active = profile?.activeChars ?? 0;
  const over = active > 1500;

  return (
    <div className="min-h-full bg-[#06141c] px-4 py-6 text-[#e7f3f5]">
      <div className="mx-auto w-full max-w-2xl">
        <header className="mb-5 flex items-center gap-2">
          <button
            type="button"
            onClick={goBack}
            aria-label="返回"
            className="flex h-8 w-8 items-center justify-center rounded-full text-cyan-100/60 hover:bg-cyan-300/10"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] tracking-[0.3em] text-cyan-200/40">USER PROFILE</p>
            <h1 className="font-serif text-xl font-semibold">观察手记</h1>
          </div>
          <span className={`text-[11px] tabular-nums ${over ? 'text-rose-300' : 'text-cyan-200/50'}`}>
            {active} / 1500
          </span>
        </header>

        <div className="mb-4 rounded-2xl border border-cyan-200/12 bg-[#0a2029]/70 p-3.5 text-[11.5px] leading-6 text-cyan-100/55">
          <p className="flex items-center gap-1.5 text-cyan-100/80">
            <ShieldAlert className="h-3.5 w-3.5 text-cyan-300/70" />
            第 1-5 节每轮常驻注入；第 6 节只做观察池，代码隔离，绝不进对话。
          </p>
          <p className="mt-1">目标 800-1200 字，硬上限 1500；单条不超过 200 字。保存时会自动留快照。</p>
        </div>

        {err && <p className="mb-2 text-[12px] text-rose-300">{err}</p>}
        {msg && (
          <p className="mb-2 flex items-center gap-1 text-[12px] text-emerald-300">
            <Check className="h-3.5 w-3.5" /> {msg}
          </p>
        )}

        <textarea
          value={markdown}
          onChange={(e) => setMarkdown(e.target.value)}
          spellCheck={false}
          className="h-[440px] w-full resize-y rounded-2xl border border-cyan-200/15 bg-[#071821] p-4 font-mono text-[12px] leading-6 text-cyan-50/85 outline-none focus:border-cyan-300/40"
        />

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(false)}
            className="flex items-center gap-1.5 rounded-xl bg-[#0e4b5b] px-3.5 py-2 text-[12px] text-[#e6f7f9] transition hover:bg-[#126175] disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" /> 保存
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(true)}
            className="rounded-xl border border-cyan-200/15 px-3 py-2 text-[11.5px] text-cyan-100/55 hover:bg-cyan-300/10 disabled:opacity-50"
          >
            强制保存
          </button>
          <button
            type="button"
            onClick={() => void clear()}
            className="ml-auto flex items-center gap-1 rounded-xl px-2.5 py-2 text-[11.5px] text-rose-300/70 hover:bg-rose-400/10"
          >
            <Trash2 className="h-3.5 w-3.5" /> 清空
          </button>
        </div>

        <section className="mt-7">
          <h2 className="mb-2 flex items-center gap-1.5 text-[12px] text-cyan-100/60">
            <History className="h-3.5 w-3.5" /> 历史快照
          </h2>
          <div className="space-y-1.5">
            {(profile?.revisions ?? []).length === 0 && (
              <p className="text-[11.5px] text-cyan-100/35">还没有快照；第一次保存后会出现。</p>
            )}
            {(profile?.revisions ?? []).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => void rollback(r)}
                className="flex w-full items-center gap-2 rounded-xl border border-cyan-200/10 bg-[#0a1f28]/60 px-3 py-2 text-left text-[11.5px] text-cyan-100/60 hover:border-cyan-300/25"
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0 text-cyan-300/60" />
                <span className="min-w-0 flex-1 truncate">{new Date(r.savedAt).toLocaleString()}</span>
                <span className="shrink-0 text-cyan-100/30">{r.chars} 字符</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
