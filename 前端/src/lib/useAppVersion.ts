import { useEffect, useState } from 'react';
import { fetchAppVersion, type AppVersionInfo } from './appVersion';

/**
 * 读一次 /version.json，给侧边栏 / 抽屉底部显示当前版本用。
 * 只在挂载时请求一次，失败就显示 null（不阻塞界面）。
 */
export function useAppVersion(): AppVersionInfo | null {
  const [info, setInfo] = useState<AppVersionInfo | null>(null);
  useEffect(() => {
    let alive = true;
    fetchAppVersion()
      .then((v) => {
        if (alive) setInfo(v);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return info;
}
