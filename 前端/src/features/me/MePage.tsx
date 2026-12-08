import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, Cpu, Moon, Sun } from 'lucide-react';
import { PageShell } from '@/components/PageShell';
import { AvatarContent } from '@/components/AvatarContent';
import { useAppStore } from '@/stores/appStore';
import { useProfileStore } from '@/stores/profileStore';
import { useChatStore } from '@/features/chat/chatStore';
import { SettingsPage } from '@/features/settings/SettingsPage';
import { fetchAppVersion, type AppVersionInfo } from '@/lib/appVersion';

/**
 * 我的（/me）：
 * 头像 → 下一层编辑页；主页面只留设置 + 更新历史。
 * 2026-12-07 用户定：头像从小屋移到这里，点头像进资料编辑，不再把设置收进抽屉。
 */
export function MePage() {
  const navigate = useNavigate();
  const name = useProfileStore((s) => s.name);
  const avatar = useProfileStore((s) => s.avatar);
  const signature = useProfileStore((s) => s.signature);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const conversation = useChatStore((s) => s.conversation);
  const [version, setVersion] = useState<AppVersionInfo | null>(null);

  useEffect(() => {
    void fetchAppVersion().then(setVersion).catch(() => {});
  }, []);

  const messages = conversation?.messages ?? [];
  const lastMine = [...messages].reverse().find((m) => m.role === 'user' && m.content);
  const statusText = lastMine?.createdAt
    ? `在线 · ${relative(lastMine.createdAt)}`
    : '在线';

  return (
    <PageShell
      title="我的"
      eyebrow="ME"
      testId="me-page"
      right={
        <button
          type="button"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          aria-label={theme === 'dark' ? '切到浅色' : '切到深色'}
          className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-2"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      }
      bodyClassName="px-0 pb-8 pt-0"
    >
      <button
        type="button"
        onClick={() => navigate('/me/edit')}
        data-testid="me-profile-entry"
        className="paper-card mx-4 flex w-[calc(100%-2rem)] items-center gap-4 rounded-[22px] p-4 text-left transition active:scale-[0.995]"
      >
        <span className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full bg-chat-pill">
          <AvatarContent value={avatar} className="h-full w-full text-[30px]" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[20px] font-semibold leading-tight">{name.trim() || '我'}</span>
          <span className="mt-1 block truncate text-[11.5px] text-muted-foreground">
            {signature.trim() || '还没写签名'}
          </span>
          <span className="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-chat-me px-2.5 py-1 text-[10px] text-chat-me-fg">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden />
            {statusText}
          </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/50" />
      </button>

      <button
        type="button"
        onClick={() => navigate('/studio')}
        data-testid="me-studio-entry"
        className="paper-card mx-4 mt-3 flex w-[calc(100%-2rem)] items-center gap-3 rounded-[20px] p-3.5 text-left transition active:scale-[0.995]"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-chat-pill text-chat-pill-fg">
          <Cpu className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-medium text-foreground">工作室</span>
          <span className="mt-0.5 block truncate text-[10.5px] text-muted-foreground">
            Token、模型、API、记忆与技能
          </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/50" />
      </button>

      <section className="mt-5">
        <p className="mb-2 px-5 text-[10px] uppercase tracking-[0.24em] text-muted-foreground">
          SETTINGS
        </p>
        <SettingsPage embedded hideAbout hideAdvanced />
      </section>

      <section className="mt-5 px-4">
        <p className="mb-2 text-[10px] uppercase tracking-[0.24em] text-muted-foreground">
          VERSION HISTORY
        </p>
        <VersionHistory version={version} />
      </section>
    </PageShell>
  );
}

function VersionHistory({ version }: { version: AppVersionInfo | null }) {
  if (!version) {
    return (
      <div className="paper-card rounded-[22px] px-4 py-4 text-[11.5px] text-muted-foreground">
        版本信息读取中…
      </div>
    );
  }
  return (
    <div className="paper-card rounded-[22px] px-4 py-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[14px] font-medium text-foreground">v{version.version}</p>
        <p className="text-[10px] text-muted-foreground">
          {new Date(version.builtAt).toLocaleString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </p>
      </div>
      <ul className="mt-2 space-y-1">
        {version.notes.map((note, i) => (
          <li key={i} className="flex gap-1.5 text-[11.5px] leading-5 text-foreground/75">
            <span className="text-[var(--jp-shu)]">·</span>
            <span>{note}</span>
          </li>
        ))}
      </ul>
      {version.history.slice(1, 5).map((h) => (
        <div key={h.version} className="mt-3 border-t border-border/60 pt-2">
          <p className="text-[10.5px] text-muted-foreground">
            v{h.version} {h.date ?? ''}
          </p>
          <p className="mt-0.5 line-clamp-2 text-[11px] leading-5 text-foreground/55">
            {h.highlights.join(' · ')}
          </p>
        </div>
      ))}
    </div>
  );
}

function relative(ts: number): string {
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return '刚说完话';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}
