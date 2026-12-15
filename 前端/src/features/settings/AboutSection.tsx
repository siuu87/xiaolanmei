import { useEffect, useState } from 'react';
import { ChevronDown, RefreshCw, Sparkles } from 'lucide-react';
import { IOSSettingGroup } from '@/components/ios/IOSSettingGroup';
import { IOSSettingItem } from '@/components/ios/IOSSettingItem';
import { fetchAppVersion, type AppVersionInfo } from '@/lib/appVersion';
import { cn } from '@/lib/utils';

/**
 * 设置 → 关于：当前版本 + 本版更新 + 最近几版日志。
 *
 * 「以后每次改动都要有新版本的感觉」的落点：
 * 这里能直接看到 vX、这次更新了什么，以及一个「刷新到最新」的入口。
 */
export function AboutSection() {
  const [info, setInfo] = useState<AppVersionInfo | null>(null);
  const [open, setOpen] = useState(false);
  // 2026-12-15：更新说明默认收起，两块各自点按钮展开（再点收起），别一进来铺一长条。
  const [notesOpen, setNotesOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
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
        <div className="space-y-2.5 bg-muted/60 px-4 py-4" data-testid="about-panel">
          {/* 两块信息都是「点按钮才展开」的折叠条，箭头随开合翻转 */}
          <div>
            <button
              type="button"
              onClick={() => setNotesOpen((v) => !v)}
              aria-expanded={notesOpen}
              data-testid="about-notes-toggle"
              className="flex w-full items-center gap-2 rounded-xl bg-surface px-3 py-2 text-left text-[12px] font-medium text-foreground transition active:scale-[0.99]"
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              <span>本次更新</span>
              <span className="ml-auto text-[10.5px] font-normal text-muted-foreground">
                {info?.notes?.length ? `${info.notes.length} 条` : '暂无'}
              </span>
              <ChevronDown
                className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', notesOpen && 'rotate-180')}
              />
            </button>
            {notesOpen && (
              <div className="mt-1.5 rounded-xl bg-surface px-3 py-2" data-testid="about-notes">
                {info?.notes?.length ? (
                  <ul className="space-y-1">
                    {info.notes.map((n) => (
                      <li key={n} className="flex gap-1.5 text-[11.5px] leading-5 text-muted-foreground">
                        <span className="text-primary">·</span>
                        <span>{n}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[11.5px] text-muted-foreground">这一版没有写更新说明。</p>
                )}
              </div>
            )}
          </div>

          {info?.history?.length ? (
            <div>
              <button
                type="button"
                onClick={() => setHistoryOpen((v) => !v)}
                aria-expanded={historyOpen}
                data-testid="about-history-toggle"
                className="flex w-full items-center gap-2 rounded-xl bg-surface px-3 py-2 text-left text-[12px] font-medium text-foreground transition active:scale-[0.99]"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span>更新日志</span>
                <span className="ml-auto text-[10.5px] font-normal text-muted-foreground">{info.history.length} 版</span>
                <ChevronDown
                  className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', historyOpen && 'rotate-180')}
                />
              </button>
              {historyOpen && (
                <div className="mt-1.5 space-y-2 rounded-xl bg-surface px-3 py-2" data-testid="about-history">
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
              )}
            </div>
          ) : null}

          <div className="flex items-center gap-2 pt-1">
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
