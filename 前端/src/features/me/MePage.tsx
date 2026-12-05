import { useEffect, useState } from 'react';
import { PageShell } from '@/components/PageShell';
import { Sun, Moon } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import { AvatarContent } from '@/components/AvatarContent';
import { ProfileCoverSheet } from '@/components/ProfileCoverSheet';
import { useCroppedUploader } from '@/components/ImageCrop';
import { ChatHeatmap } from './ChatHeatmap';
import { useProfileStore } from '@/stores/profileStore';
import { useChatStore } from '@/features/chat/chatStore';
import {
  EditableCard,
  EditableSubline,
  ExpandCard,
} from '@/features/shell/ProfileInlineEdit';
import { UserProfileEditor } from '@/features/profile/UserProfileEditor';
import { SettingsPage } from '@/features/settings/SettingsPage';
import { fetchAppVersion, type AppVersionInfo } from '@/lib/appVersion';

/**
 * 我的资料页（/me，对齐 2026-11-04 设计稿 130:62）。
 *
 * 与「他的资料」同一套「封面 + 上叠白卡」版式（ProfileCoverSheet）。
 * 编辑改成**区块就地编辑**：每个区块右上角一支小笔，点一下就在框里改，
 * 不再弹一个整页大编辑浮层（2026-11-10 用户定）。
 *
 * 入口：首页刊头点头像、设置 → 个人 → 我的资料。返回回聊天底座（/chat），不回首页。
 * 数据全部来自现有 store / 接口，不新增后端。
 */
export function MePage() {
  const name = useProfileStore((s) => s.name);
  const avatar = useProfileStore((s) => s.avatar);
  const cover = useProfileStore((s) => s.cover);
  const setAvatar = useProfileStore((s) => s.setAvatar);
  const setCover = useProfileStore((s) => s.setCover);
  const description = useProfileStore((s) => s.description);
  const signature = useProfileStore((s) => s.signature);
  const setDescription = useProfileStore((s) => s.setDescription);
  const setSignature = useProfileStore((s) => s.setSignature);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);

  const conversation = useChatStore((s) => s.conversation);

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
  const [version, setVersion] = useState<AppVersionInfo | null>(null);

  useEffect(() => {
    void fetchAppVersion().then(setVersion).catch(() => {});
  }, []);

  const messages = conversation?.messages ?? [];

  // 在线状态：拿我最后一次说话的时间说事，不编造数值
  const lastMine = [...messages].reverse().find((m) => m.role === 'user' && m.content);
  const statusText = lastMine?.createdAt
    ? `在线 · ${relative(lastMine.createdAt)}`
    : '在线';

  return (
    <PageShell
      title="我的资料"
      eyebrow="ME"
      testId="me-page"
      right={
        <>
          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={theme === 'dark' ? '切到浅色' : '切到深色'}
            className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-2"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </>
      }
      bodyClassName="px-0 pb-6 pt-0"
    >
      <ProfileCoverSheet
        avatar={<AvatarContent value={avatar} className="h-full w-full text-[44px]" />}
        onAvatarClick={avatarUploader.trigger}
        avatarLabel="换头像"
        cover={cover}
        coverPill="更换封面"
        onCoverPillClick={coverUploader.trigger}
      >
        {/* 头部居中：名字大字 / 签名小字（头像下唯一可编辑的一行）/ 在线药丸。
            2026-11-18 用户定（与「他的资料」同口径）：名字和签名都在头像下面；
            名字要去「设置 → 个人」改，这里不再放编辑卡。 */}
        <div className="flex flex-col items-center px-4">
          <h2
            data-testid="me-name"
            className="max-w-[80%] truncate text-[24px] font-semibold leading-tight"
          >
            {name.trim() || '我'}
          </h2>
          <EditableSubline
            testId="me-signature"
            ariaLabel="编辑个性签名"
            value={signature}
            displayText={signature.trim() || '还没写签名'}
            placeholder="一句话介绍此刻的自己…"
            maxLength={60}
            onSave={(v) => setSignature(v)}
          />
          <span className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-chat-me px-3 py-1.5 text-[11px] text-chat-me-fg">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden />
            {statusText}
          </span>
        </div>

        {/* 区块就地编辑：设置常开，其余按功能折叠，避免一进页面就是一整屏设置 */}
        <div className="mt-5 space-y-3">
          <ExpandCard
            title="设置"
            hint="模型、外观、通知、数据与同步都在这里"
            defaultOpen
          >
            <SettingsPage embedded />
          </ExpandCard>

          <ExpandCard title="我是谁" hint="你的身份、喜好、近况——告诉 AI 你是谁" defaultOpen={false}>
            <EditableCard
              title="我是谁"
              value={description}
              placeholder="介绍一下你是谁、喜欢什么、最近在忙什么…"
              onSave={(v) => setDescription(v)}
            />
          </ExpandCard>

          {/* 观察手记也收进资料页，抽屉式展开，不再单独出现在设置里 */}
          <ExpandCard
            title="观察手记"
            hint="长期相处边界；1-5 节每轮注入，第 6 节只观察"
            defaultOpen={false}
          >
            <UserProfileEditor compact />
          </ExpandCard>

          <ExpandCard
            title="版本更新"
            hint={version ? `当前 v${version.version}` : '查看最近更新内容'}
            defaultOpen={false}
          >
            {version ? (
              <div className="space-y-3">
                <div>
                  <p className="text-[12px] font-medium text-foreground">v{version.version}</p>
                  <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                    {new Date(version.builtAt).toLocaleString()}
                  </p>
                  <ul className="mt-1.5 space-y-1">
                    {version.notes.map((n, i) => (
                      <li key={i} className="text-[11.5px] leading-5 text-foreground/75">
                        · {n}
                      </li>
                    ))}
                  </ul>
                </div>
                {version.history.slice(1, 4).map((h) => (
                  <div key={h.version} className="border-t border-border/50 pt-2">
                    <p className="text-[11px] text-muted-foreground">
                      v{h.version} {h.date ?? ''}
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-5 text-foreground/55">
                      {h.highlights.join(' · ')}
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11.5px] text-muted-foreground">版本信息读取中…</p>
            )}
          </ExpandCard>

          <ExpandCard
            title="聊天热力图"
            hint="最近 26 周的消息记录"
            defaultOpen={false}
          >
            <ChatHeatmap />
          </ExpandCard>
        </div>
      </ProfileCoverSheet>

      {(avatarUploader.busy || coverUploader.busy) && (
        <p className="mx-4 mt-2 rounded-xl bg-surface-2 px-3 py-2 text-[12px] text-muted-foreground">
          正在上传图片…
        </p>
      )}
      {(avatarUploader.err || coverUploader.err) && (
        <p className="mx-4 mt-2 rounded-xl bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
          图片上传失败：{avatarUploader.err || coverUploader.err}
        </p>
      )}
      {avatarUploader.input}
      {coverUploader.input}
      {avatarUploader.dialog}
      {coverUploader.dialog}
    </PageShell>
  );
}

/** 「刚刚 / N 分钟前 / N 小时前」 */
function relative(ts: number): string {
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return '刚说完话';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}
