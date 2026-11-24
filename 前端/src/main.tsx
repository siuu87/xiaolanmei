import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { useAppStore } from './stores/appStore';
import { syncThemeColor } from './lib/themeColor';

/**
 * 首帧之前先把主题类和状态栏配色定下来（2026-11-24）。
 *
 * 之前这一步在 AppLayout 的 useEffect 里，也就是「React 挂载之后」：
 * 浅色主题的用户每次打开都会先看到一帧默认深色 + 深色状态栏，再跳成浅色
 * （手机上尤其明显，状态栏会闪一条深色）。在 createRoot 之前同步一次，
 * 首帧就是对的；AppLayout 里的 effect 继续负责后续切换。
 */
const bootTheme = useAppStore.getState().theme;
document.documentElement.classList.toggle('dark', bootTheme === 'dark');
syncThemeColor(bootTheme);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
