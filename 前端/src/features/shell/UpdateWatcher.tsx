import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { RefreshCw, Sparkles, X } from 'lucide-react';
import { fetchAppVersion, type AppVersionInfo } from '@/lib/appVersion';

/**
 * 「更新了」的感知层（2026-11-25）。
 *
 * 用户的要求：以后每次加东西 / 改东西，都要有「更新到新版本」的感觉。
 * 做法：
 * - 每次构建生成新的 buildId；页面每 90 秒 + 每次切回前台拉一次 /version.json；
 * - 发现 buildId 变了 → 顶部浮一条「新版本已就绪 · 点我刷新」；
 * - 点刷新后，跟 localStorage 里上次版本号比对 → 底部弹「已更新到 vX · 本次更新…」。
 *
 * 不自动刷新：聊天页可能有正在输入的内容，交给用户点。
 */
export function UpdateWatcher() {
  const { pathname } = useLocation();
  const [update, setUpdate] = useState<AppVersionInfo | null>(null);
  const [justUpdated, setJustUpdated] = useState<AppVersionInfo | null>(null);
  const baseBuild = useRef<string | null>(null);
  const dismissed = useRef(false);
  // 聊天页底部有输入条，提示条要再抬高一点，别压住输入框
  const bottom = pathname === '/chat' ? 'calc(var(--safe-b, 0px) + 118px)' : 'calc(var(--safe-b, 0px) + 16px)';

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;

    const check = async () => {
      const v = await fetchAppVersion();
      if (!v || stopped) return;
      if (!baseBuild.current) {
        baseBuild.current = v.buildId;
        try {
          const last = localStorage.getItem('blueberry.lastVersion');
          if (last && last !== v.version) {
            setJustUpdated(v);
            window.setTimeout(() => setJustUpdated(null), 8000);
          }
          localStorage.setItem('blueberry.lastVersion', v.version);
        } catch {
          /* 隐私模式忽略 */
        }
        return;
      }
      if (v.buildId !== baseBuild.current && !dismissed.current) setUpdate(v);
    };

    void check();
    timer = window.setInterval(() => void check(), 90_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      if (timer) window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  if (!update && !justUpdated) return null;

  return createPortal(
    <>
      {update ? (
        <div
          data-testid="update-banner"
          className="pointer-events-none fixed inset-x-0 z-[1700] flex justify-center px-3"
          style={{ bottom }}
        >
          <div className="pointer-events-auto flex max-w-md items-center gap-2 rounded-full border border-primary/25 bg-popover/95 px-3 py-2 text-[12px] text-foreground shadow-lg backdrop-blur">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              新版本 v{update.version} 已就绪
              {update.notes[0] ? <span className="text-muted-foreground"> · {update.notes[0]}</span> : null}
            </span>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex shrink-0 items-center gap-1 rounded-full bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground active:scale-95"
            >
              <RefreshCw className="h-3 w-3" /> 刷新
            </button>
            <button
              type="button"
              aria-label="稍后再说"
              onClick={() => {
                dismissed.current = true;
                setUpdate(null);
              }}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      ) : null}

      {justUpdated ? (
        <div
          data-testid="update-toast"
          className="pointer-events-none fixed inset-x-0 z-[1700] flex justify-center px-4"
          style={{ bottom: pathname === '/chat' ? 'calc(var(--safe-b, 0px) + 196px)' : 'calc(var(--safe-b, 0px) + 92px)' }}
        >
          <div className="animate-bb-pop max-w-md rounded-2xl border border-primary/20 bg-popover/95 px-3.5 py-2.5 text-[12px] leading-5 text-foreground shadow-xl backdrop-blur">
            <div className="flex items-center gap-1.5 font-medium">
              <Sparkles className="h-3.5 w-3.5 text-primary" />
              已更新到 v{justUpdated.version}
            </div>
            {justUpdated.notes.length ? (
              <p className="mt-1 text-[11px] text-muted-foreground">{justUpdated.notes.slice(0, 2).join(' · ')}</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </>,
    document.body,
  );
}
