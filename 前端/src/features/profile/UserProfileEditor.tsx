import { useEffect, useState } from 'react';
import { Check, History, RotateCcw, Save, ShieldAlert, Trash2, WandSparkles } from 'lucide-react';
import {
  clearUserProfile,
  getUserProfile,
  refreshUserProfile,
  rollbackUserProfile,
  saveUserProfile,
  type RevisionDTO,
  type UserProfileDTO,
} from '@/lib/api/userProfile';

/** 观察手记编辑器：单独页与「我的资料」抽屉共用一份 */
export function UserProfileEditor({ compact = false }: { compact?: boolean }) {
  const [profile, setProfile] = useState<UserProfileDTO | null>(null);
  const [markdown, setMarkdown] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [autoBusy, setAutoBusy] = useState(false);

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

  const autoRefresh = async () => {
    setAutoBusy(true);
    setErr('');
    setMsg('');
    try {
      const r = await refreshUserProfile();
      setMsg(
        r.changed
          ? `已整理最近 ${r.count ?? 0} 条对话，手记已更新`
          : r.message || '最近没有值得沉淀的新长期特征',
      );
      if (r.changed) load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setAutoBusy(false);
    }
  };

  const active = profile?.activeChars ?? 0;
  const over = active > 1500;

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-[11px] leading-5 text-cyan-100/50">
          第 1-5 节每轮注入；第 6 节只观察，不进对话。目标 800-1200 字，硬上限 1500。
        </p>
        <span className={`shrink-0 text-[11px] tabular-nums ${over ? 'text-rose-300' : 'text-cyan-200/45'}`}>
          {active} / 1500
        </span>
      </div>

      {err && <p className="mb-2 text-[11.5px] text-rose-300">{err}</p>}
      {msg && (
        <p className="mb-2 flex items-center gap-1 text-[11.5px] text-emerald-300">
          <Check className="h-3 w-3" /> {msg}
        </p>
      )}

      <textarea
        value={markdown}
        onChange={(e) => setMarkdown(e.target.value)}
        spellCheck={false}
        className={`w-full resize-y rounded-xl border border-cyan-200/12 bg-[#071821] p-3 font-mono text-[11.5px] leading-6 text-cyan-50/85 outline-none focus:border-cyan-300/35 ${
          compact ? 'h-[300px]' : 'h-[440px]'
        }`}
      />

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={autoBusy}
          onClick={() => void autoRefresh()}
          title="每 12 小时自动整理一次；也可以现在手动跑"
          className="flex items-center gap-1.5 rounded-lg border border-violet-300/25 bg-violet-400/10 px-3 py-1.5 text-[11.5px] text-violet-100/85 hover:bg-violet-400/15 disabled:opacity-50"
        >
          <WandSparkles className={`h-3.5 w-3.5 ${autoBusy ? 'animate-pulse' : ''}`} />
          {autoBusy ? '整理中…' : '整理最近对话'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void save(false)}
          className="flex items-center gap-1.5 rounded-lg bg-[#0e4b5b] px-3 py-1.5 text-[11.5px] text-[#e6f7f9] hover:bg-[#126175] disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" /> 保存
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void save(true)}
          className="rounded-lg border border-cyan-200/12 px-2.5 py-1.5 text-[11px] text-cyan-100/50 hover:bg-cyan-300/10 disabled:opacity-50"
        >
          强制保存
        </button>
        <button
          type="button"
          onClick={() => void clear()}
          className="ml-auto flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] text-rose-300/65 hover:bg-rose-400/10"
        >
          <Trash2 className="h-3 w-3" /> 清空
        </button>
      </div>

      <details className="mt-3 group">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[11.5px] text-cyan-100/50">
          <History className="h-3.5 w-3.5" /> 历史快照
          <span className="text-cyan-100/25">（{(profile?.revisions ?? []).length}）</span>
        </summary>
        <div className="mt-1.5 space-y-1">
          {(profile?.revisions ?? []).slice(0, 8).map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => void rollback(r)}
              className="flex w-full items-center gap-2 rounded-lg border border-cyan-200/8 bg-[#0a1f28]/50 px-2.5 py-1.5 text-left text-[11px] text-cyan-100/55 hover:border-cyan-300/20"
            >
              <RotateCcw className="h-3 w-3 shrink-0 text-cyan-300/55" />
              <span className="min-w-0 flex-1 truncate">{new Date(r.savedAt).toLocaleString()}</span>
              <span className="shrink-0 text-cyan-100/25">{r.chars}</span>
            </button>
          ))}
          {(profile?.revisions ?? []).length === 0 && (
            <p className="text-[10.5px] text-cyan-100/30">第一次保存后会出现。</p>
          )}
        </div>
      </details>

      <p className="mt-3 flex items-start gap-1.5 text-[10px] leading-4 text-cyan-100/30">
        <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
        每 12 小时自动拉增量整理；手动点「整理最近对话」也会走同一套校验。
      </p>
    </div>
  );
}
