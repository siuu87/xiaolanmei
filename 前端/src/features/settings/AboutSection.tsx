import { useEffect, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { IOSSettingGroup } from '@/components/ios/IOSSettingGroup';
import { IOSSettingItem } from '@/components/ios/IOSSettingItem';
import { fetchAppVersion, type AppVersionInfo } from '@/lib/appVersion';

/**
 * 设置 → 关于：当前版本 + 本版更新 + 最近几版日志。
 *
 * 「以后每次改动都要有新版本的感觉」的落点：
 * 这里能直接看到 vX、这次更新了什么，以及一个「刷新到最新」的入口。
 */
export function AboutSection() {
  const [info, setInfo] = useState<AppVersionInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);

  const load = async () => {
    setChecking(true);
    setInfo(await fetchAppVersion());
    setChecking(false);
  };

  useEffect(() => {
    void load();
  }, []);

  const dateText = info?.builtAt
    ? new Date(info.builtAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';

  return (
    <IOSSettingGroup title="关于">
      <IOSSettingItem
        icon={<Sparkles className="h-4 w-4" />}
        iconBg="bg-amber-400"
        title="版本与更新"
        subtitle={info ? `v${info.version}${dateText ? ` · 构建于 ${dateText}` : ''}` : '读取版本信息…'}
        value={info?.version ? `v${info.version}` : undefined}
        showChevron
        onClick={() => setOpen((v) => !v)}
      />
      {open && (
        <div className="space-y-4 bg-muted/60 px-4 py-4" data-testid="about-panel">
          <div>
            <p className="text-[13px] font-medium text-foreground">本次更新</p>
            {info?.notes?.length ? (
              <ul className="mt-1.5 space-y-1">
                {info.notes.map((n) => (
                  <li key={n} className="flex gap-1.5 text-[11.5px] leading-5 text-muted-foreground">
                    <span className="text-primary">·</span>
                    <span>{n}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-[11.5px] text-muted-foreground">这一版没有写更新说明。</p>
            )}
          </div>

          {info?.history?.length ? (
            <div className="border-t border-border pt-3">
              <p className="text-[12px] font-medium text-foreground">更新日志</p>
              <div className="mt-1.5 space-y-2">
                {info.history.map((h) => (
                  <div key={`${h.version}-${h.date ?? ''}`}>
                    <p className="text-[11.5px] text-foreground">
                      v{h.version}
                      {h.date ? <span className="ml-1.5 text-[10.5px] text-muted-foreground">{h.date}</span> : null}
                    </p>
                    <p className="mt-0.5 text-[10.5px] leading-4 text-muted-foreground">{h.highlights.join(' · ')}</p>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex items-center gap-1 rounded-full bg-primary px-3 py-1.5 text-[11.5px] font-medium text-primary-foreground active:scale-95"
            >
              <RefreshCw className="h-3 w-3" /> 刷新到最新
            </button>
            <button
              type="button"
              onClick={() => void load()}
              disabled={checking}
              className="flex items-center gap-1 rounded-full bg-surface-2 px-3 py-1.5 text-[11.5px] text-muted-foreground active:scale-95 disabled:opacity-60"
            >
              <RefreshCw className={checking ? 'h-3 w-3 animate-spin' : 'h-3 w-3'} /> 检查更新
            </button>
          </div>
        </div>
      )}
    </IOSSettingGroup>
  );
}
