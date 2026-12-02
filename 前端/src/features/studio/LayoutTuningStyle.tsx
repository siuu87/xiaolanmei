import { useEffect } from 'react';

const KEY = 'bb.studio.global.v1';
const STYLE_ID = 'bb-studio-global';

/**
 * 把「排版工作台」保存的全局 CSS 挂到真实页面上。
 * 选择器都带 html[data-path="..."] 前缀，所以只影响对应路由。
 */
export function LayoutTuningStyle() {
  useEffect(() => {
    const apply = () => {
      let css = '';
      try { css = localStorage.getItem(KEY) ?? ''; } catch { /* ignore */ }
      let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
      if (!css) {
        el?.remove();
        return;
      }
      if (!el) {
        el = document.createElement('style');
        el.id = STYLE_ID;
        document.head.appendChild(el);
      }
      if (el.textContent !== css) el.textContent = css;
    };
    apply();
    window.addEventListener('bb-studio-apply', apply);
    return () => window.removeEventListener('bb-studio-apply', apply);
  }, []);
  return null;
}
