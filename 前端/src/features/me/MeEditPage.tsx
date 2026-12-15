import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Camera, Check, ChevronLeft } from 'lucide-react';
import { AlertCircle } from 'lucide-react';
import { PageShell } from '@/components/PageShell';
import { AvatarContent } from '@/components/AvatarContent';
import { useCroppedUploader } from '@/components/ImageCrop';
import { useProfileStore } from '@/stores/profileStore';
import { useBack } from '@/lib/navigateBack';
import { UserProfileEditor } from '@/features/profile/UserProfileEditor';
import { updateSettings } from '@/lib/api/settings';

const field =
  'w-full rounded-2xl border border-[var(--cal-line)] bg-[var(--cal-panel)] px-4 py-3 text-[14px] text-foreground outline-none placeholder:text-muted-foreground/50 focus:border-foreground/25';

export function MeEditPage() {
  const navigate = useNavigate();
  const goBack = useBack();
  const name = useProfileStore((s) => s.name);
  const signature = useProfileStore((s) => s.signature);
  const description = useProfileStore((s) => s.description);
  const avatar = useProfileStore((s) => s.avatar);
  const cover = useProfileStore((s) => s.cover);
  const setName = useProfileStore((s) => s.setName);
  const setSignature = useProfileStore((s) => s.setSignature);
  const setDescription = useProfileStore((s) => s.setDescription);
  const setAvatar = useProfileStore((s) => s.setAvatar);
  const setCover = useProfileStore((s) => s.setCover);

  const [draftName, setDraftName] = useState(name);
  const [draftSignature, setDraftSignature] = useState(signature);
  const [draftDescription, setDraftDescription] = useState(description);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState('');

  // 资料是 localStorage 异步 hydrate 的：直达编辑页时首帧可能还是空，
  // 等 store 值补上来后同步一次。输入过程中 store 不变，因此不会覆盖正在输入的内容。
  useEffect(() => {
    setDraftName(name);
    setDraftSignature(signature);
    setDraftDescription(description);
  }, [name, signature, description]);

  const avatarUploader = useCroppedUploader({
    aspect: 1,
    outputWidth: 512,
    outputHeight: 512,
    title: '裁剪头像',
    onUploaded: setAvatar,
  });
  const coverUploader = useCroppedUploader({
    aspect: 3,
    outputWidth: 1200,
    outputHeight: 400,
    title: '裁剪封面',
    onUploaded: setCover,
  });

  const save = async () => {
    if (saving) return;
    const next = {
      name: draftName.trim(),
      signature: draftSignature.trim(),
      description: draftDescription.trim(),
    };
    setSaving(true);
    setSaveErr('');
    setName(next.name);
    setSignature(next.signature);
    setDescription(next.description);
    try {
      // 资料同时写后端 settings；只存本机的话，换设备/清缓存就丢了
      await updateSettings({ userProfile: { ...next, avatar, cover } });
      navigate('/me', { replace: true });
    } catch {
      setSaveErr('已保存到本机，但云端同步失败；请检查网络后再点一次保存');
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageShell title="编辑资料" eyebrow="PROFILE" testId="me-edit-page">
      <div className="mx-4 overflow-hidden rounded-[22px] border border-[var(--cal-line)] bg-[var(--cal-panel)]">
        <div className="relative h-28 overflow-hidden bg-[var(--cal-bg)]">
          {cover ? (
            <img src={cover} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full items-center justify-center text-[11px] tracking-[0.2em] text-muted-foreground">
              COVER
            </div>
          )}
          <button
            type="button"
            onClick={coverUploader.trigger}
            className="absolute bottom-3 right-3 rounded-full bg-black/45 px-3 py-1.5 text-[10.5px] text-white backdrop-blur-md active:scale-95"
          >
            更换封面
          </button>
        </div>
        <div className="relative flex items-end gap-4 px-5 pb-5">
          <button
            type="button"
            onClick={avatarUploader.trigger}
            aria-label="更换头像"
            className="relative -mt-10 flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full border-4 border-[var(--cal-panel)] bg-[var(--cal-bg)] shadow-sm active:scale-95"
          >
            <AvatarContent value={avatar} className="h-full w-full text-[34px]" />
            <span className="absolute bottom-0 right-0 flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-white">
              <Camera className="h-3 w-3" />
            </span>
          </button>
          <div className="min-w-0 flex-1 pb-1">
            <p className="truncate text-[17px] font-semibold">{draftName.trim() || '我'}</p>
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {draftSignature.trim() || '还没写签名'}
            </p>
          </div>
        </div>
      </div>

      <div className="mt-4 space-y-3 px-4">
        <label className="block">
          <span className="mb-1.5 block text-[11px] text-muted-foreground">名字</span>
          <input
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            maxLength={20}
            placeholder="你的名字"
            className={field}
          />
        </label>

        <label className="block">
          <span className="mb-1.5 block text-[11px] text-muted-foreground">签名</span>
          <input
            value={draftSignature}
            onChange={(e) => setDraftSignature(e.target.value)}
            maxLength={60}
            placeholder="一句话介绍此刻的自己…"
            className={field}
          />
        </label>

        <label className="block">
          <span className="mb-1.5 block text-[11px] text-muted-foreground">我是谁</span>
          <textarea
            value={draftDescription}
            onChange={(e) => setDraftDescription(e.target.value)}
            rows={4}
            maxLength={800}
            placeholder="介绍一下你是谁、喜欢什么、最近在忙什么…"
            className={`${field} resize-none leading-6`}
          />
        </label>

        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="flex w-full items-center justify-center gap-2 rounded-full bg-foreground py-3 text-[13px] font-medium text-background active:scale-[0.99] disabled:opacity-50"
        >
          <Check className="h-4 w-4" /> {saving ? '保存中…' : '保存资料'}
        </button>
        {saveErr && (
          <p className="flex items-start gap-1.5 rounded-2xl border border-rose-500/25 bg-rose-500/[0.06] px-3.5 py-2.5 text-[11px] leading-relaxed text-rose-500">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {saveErr}
          </p>
        )}

        <div className="rounded-[22px] border border-[var(--cal-line)] bg-[var(--cal-panel)] p-4">
          <p className="mb-2 text-[11px] uppercase tracking-[0.2em] text-muted-foreground">
            LONG-TERM NOTES
          </p>
          <UserProfileEditor compact />
        </div>
      </div>

      {avatarUploader.busy && <p className="px-5 pt-2 text-[11px] text-muted-foreground">正在上传头像…</p>}
      {avatarUploader.err && <p className="px-5 pt-2 text-[11px] text-destructive">{avatarUploader.err}</p>}
      {coverUploader.busy && <p className="px-5 pt-2 text-[11px] text-muted-foreground">正在上传封面…</p>}
      {coverUploader.err && <p className="px-5 pt-2 text-[11px] text-destructive">{coverUploader.err}</p>}
      {avatarUploader.input}
      {coverUploader.input}
      {avatarUploader.dialog}
      {coverUploader.dialog}

      <button
        type="button"
        onClick={goBack}
        className="mx-4 mt-4 flex items-center gap-1 text-[12px] text-muted-foreground"
      >
        <ChevronLeft className="h-3.5 w-3.5" /> 返回我的
      </button>
    </PageShell>
  );
}
