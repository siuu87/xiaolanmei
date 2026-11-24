import { useEffect } from 'react';

/**
 * 让根容器的高度跟着**可见视口**走（2026-10-18，移动端软键盘遮挡）。
 *
 * 问题：`100dvh` 只跟浏览器工具栏的收放走，**不跟软键盘走**。安卓 Chrome / 各家 WebView
 * 在键盘弹起时通常只改 `visualViewport.height`，布局视口不变 → 聊天页底部的输入框被顶到
 * 键盘下面，最后一条消息也看不全。
 *
 * 做法：把**可用高度**写进 CSS 变量 `--app-h`，根容器用
 * `height: var(--app-h, 100dvh)`：
 * - 键盘弹起 → 容器变矮 → 输入栏自然被抬到键盘上方，聊天区自己滚动；
 * - 地址栏收起/展开 → 也跟手，不会留白边或溢出；
 * - 浏览器若已经把布局视口缩小（index.html 的 `interactive-widget=resizes-content`），
 *   两个值相等，不会二次压缩。
 *
 * 2026-11-24 补丁（小米 17 Pro / HyperOS）：
 * 部分 HyperOS / Android WebView 弹键盘时**不缩布局视口、也不缩 visualViewport.height**，
 * 而是把可视化区域整体上移（`visualViewport.offsetTop` 变正）。这时只跟 height，
 * 底部输入条仍会压在键盘下面。所以再算一层「可视区底边越过布局底边的量」：
 *   overlap = max(0, offsetTop + height - 布局高度)
 * 可用高度 = 可见高度 - overlap（既缩又移的机型两个值相等，overlap = 0，不会重复减）。
 *
 * 顺带写两个只在键盘弹起时才有的东西，给吸底面板用：
 *   --kb-h  键盘顶起来的像素数；html.kb-open 键盘是否真的弹起（> 80px 才算）。
 *
 * 用 rAF 合并 resize 事件：键盘动画期间会连发几十次，逐次 setProperty 会抖。
 */
export function useAppHeight() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let raf = 0;

    const apply = () => {
      raf = 0;
      const layoutH = document.documentElement.clientHeight || window.innerHeight;
      const overlap = Math.max(0, Math.round(vv.offsetTop + vv.height - layoutH));
      const usable = Math.max(240, Math.round(vv.height) - overlap);
      const root = document.documentElement;
      root.style.setProperty('--app-h', `${usable}px`);
      root.style.setProperty('--kb-h', `${overlap}px`);
      root.classList.toggle('kb-open', overlap > 80);
    };

    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(apply);
    };

    apply();
    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    return () => {
      vv.removeEventListener('resize', schedule);
      vv.removeEventListener('scroll', schedule);
      if (raf) window.cancelAnimationFrame(raf);
      const root = document.documentElement;
      root.style.removeProperty('--app-h');
      root.style.removeProperty('--kb-h');
      root.classList.remove('kb-open');
    };
  }, []);
}
