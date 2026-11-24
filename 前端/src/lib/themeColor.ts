/**
 * 手机状态栏配色（2026-11-24）。
 *
 * 之前 index.html 里写死 `theme-color = #0b1220`（深蓝黑）。用户把主题切成浅色后，
 * 小米 / 安卓的状态栏仍是深色块，和浅灰页面接不上，刘海机还会在顶部留一条黑边。
 *
 * 这里直接读页面真正的 `--background` token（主题切换后由 AppLayout 重新调用），
 * 换算成 hex 写回 `<meta name="theme-color">`，同时同步原生 `color-scheme`：
 * - 状态栏、地址栏取色跟页面一致；
 * - 原生控件（输入框、下拉、滚动条）跟着深浅主题走，不闪白块。
 */
export type ThemeKind = 'light' | 'dark';

/** 把 `210 6% 92%` 这种 token 值转成 `#rrggbb`；解析不了就返回兜底色 */
function hslTokenToHex(token: string, fallback: string): string {
  const m = /^\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\s*$/.exec(token);
  if (!m) return fallback;
  const h = Number(m[1]) / 360;
  const s = Number(m[2]) / 100;
  const l = Number(m[3]) / 100;
  const hue2rgb = (p: number, q: number, t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const to = (v: number) =>
    Math.round(v * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${to(hue2rgb(p, q, h + 1 / 3))}${to(hue2rgb(p, q, h))}${to(hue2rgb(p, q, h - 1 / 3))}`;
}

/** 把状态栏 / 原生控件配色对齐当前主题 */
export function syncThemeColor(theme: ThemeKind): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const fallback = theme === 'dark' ? '#0b1220' : '#f4f4f5';
  const bg = getComputedStyle(root).getPropertyValue('--background').trim();
  const hex = hslTokenToHex(bg, fallback);

  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', hex);

  const scheme = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  scheme?.setAttribute('content', theme === 'dark' ? 'dark' : 'light');
  root.style.colorScheme = theme;
  // 状态栏取色也写进 token，个别 WebView 会读 --status-bar
  root.style.setProperty('--status-bar', hex);
}
