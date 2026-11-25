/**
 * 版本信息（2026-11-25）。
 *
 * 构建时 `scripts/gen-version.mjs` 生成 `public/version.json`：
 * `{ version, buildId, builtAt, notes: 本次更新要点[], history: 最近几版 }`。
 * 前端用它做三件事：
 * 1. 部署后提示「有新版本，点我刷新」（UpdateWatcher 轮询 buildId）；
 * 2. 刷新后弹一条「已更新到 vX」；
 * 3. 设置页「关于」里展示版本号与更新日志。
 */
export interface ReleaseNote {
  version: string;
  date?: string;
  highlights: string[];
}

export interface AppVersionInfo {
  version: string;
  buildId: string;
  builtAt: number;
  notes: string[];
  history: ReleaseNote[];
}

export async function fetchAppVersion(): Promise<AppVersionInfo | null> {
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as AppVersionInfo;
    if (!data?.version || !data?.buildId) return null;
    return data;
  } catch {
    return null;
  }
}
