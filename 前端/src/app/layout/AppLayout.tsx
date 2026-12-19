import { lazy, Suspense, useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAppStore, type Accent, type NumFont, type Theme } from '@/stores/appStore';
import { useBubbleTheme, type BubbleTheme } from '@/features/chat/bubbleTheme';
import { useImmersiveStore } from '@/stores/immersiveStore';
import { cn } from '@/lib/utils';
import { ChatPage } from '@/features/chat/ChatPage';
import { LeftRail } from '@/features/shell/LeftRail';
import { useNotesStore } from '@/features/notes/notesStore';
import { CallRingingLayer } from '@/features/chat/CallRingingLayer';
import { triggerIncomingCall } from '@/features/chat/callSession';
import { useAppHeight } from '@/lib/useAppHeight';
import { syncThemeColor } from '@/lib/themeColor';
import { useProfileStore } from '@/stores/profileStore';
import { getSettings } from '@/lib/api/settings';
import { LayoutTuningStyle } from '@/features/studio/LayoutTuningStyle';

/** 信件弹窗只在点开一封信时下载；它带着 framer-motion，不该压进首屏。 */
const LetterSheetModal = lazy(() =>
  import('@/features/notes/LetterSheetModal').then((m) => ({ default: m.LetterSheetModal })),
);

/**
 * 全局布局（双层结构）
 *
 * 第一层 = 主聊天流，常驻挂载、永不卸载。第二层 = 覆盖层路由（<Outlet />），
 * 二级模块叠在聊天上面，返回即露出底下的对话——所以聊天上下文与滚动位置
 * 在整个穿梭过程中都不受影响（Keep-Alive）。
 *
 * 例外：酒馆小手机（/tavern）走整页沉浸替换，此时不挂聊天底座。
 *
 * 2026-12-19：按参考图改版——原底部 5 个标签 + 主聊顶栏 9 个控件全部搬进左侧导航（LeftRail），
 * 底部不再有导航栏（主聊底部只剩输入条）；/tavern 仍为整页沉浸（自带「返回聊天」）。
 * 同日二次改版：常驻竖栏会和内部页面抢宽度，改成「左缘 ☰ 汉堡按钮 → 点开弹出 56px 侧边抽屉」
 * （fixed 覆盖在页面上，默认收起，页面占满全宽）；颜色/材质/圆角沿用原 token，只改位置与出现方式。
 */
export function AppLayout() {
  const theme = useAppStore((s) => s.theme);
  const skin = useAppStore((s) => s.skin);
  const setSkin = useAppStore((s) => s.setSkin);
  const immersive = useImmersiveStore((s) => s.immersive);
  const numFont = useAppStore((s) => s.numFont);

  const location = useLocation();
  const navigate = useNavigate();

  // 纯聊天态：覆盖层为空，必须让点击穿透到底座
  const onChat = location.pathname === '/chat';
  // 整页沉浸替换（不挂聊天底座）
  const fullReplace = location.pathname.startsWith('/tavern');
  // 一封来信的阅读页：路由上渲染空，实际由下面这层叠在侧边栏之上。
  // 两条来源：/letter/:id 直达链接，或点信封卡 / 首页收信匣（store 里记 id）。
  const routeLetterId = location.pathname.startsWith('/letter/')
    ? decodeURIComponent(location.pathname.slice('/letter/'.length))
    : null;
  const storeLetterId = useNotesStore((s) => s.openLetterId);
  const dismissLetter = useNotesStore((s) => s.dismissLetter);
  const letterId = routeLetterId ?? storeLetterId;

  // 关信件页 = 先清 store；若是路由直达，再原路返回（没上一条历史就退到信箱列表）
  const closeLetter = () => {
    dismissLetter();
    if (routeLetterId) {
      if (location.key && location.key !== 'default') navigate(-1);
      else navigate('/notes');
    }
  };

  // 路由都换了就别把上一页点开的信继续挂着
  useEffect(() => {
    if (storeLetterId) dismissLetter();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  useAppHeight();

  // 覆盖层页面切页时回到顶部；聊天底座保持自己的滚动位置，不能被重置。
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (location.pathname !== '/chat') {
      mainRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [location.pathname]);

  // ?incoming=1：立刻弹一通来电（预览 / 验收用）。用完把参数抹掉，刷新不会重复弹。
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.get('incoming') !== '1') return;
    q.delete('incoming');
    const search = q.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '' }, { replace: true });
    const t = window.setTimeout(() => triggerIncomingCall(), 500);
    return () => window.clearTimeout(t);
    // 只在进 App 时检查一次，后续路由变化不再触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    // 状态栏 / 原生控件配色跟着主题走（之前写死的 #0b1220 在浅色主题下会留一条黑边）
    syncThemeColor(theme);
  }, [theme]);

  // 皮肤：room 主题已移除；历史 localStorage 里的 jupiter 自动回默认
  useEffect(() => {
    if (skin !== 'blueberry') setSkin('blueberry');
    document.documentElement.dataset.skin = skin;
    document.title = '木星';
  }, [skin, setSkin]);

  useEffect(() => {
    document.documentElement.setAttribute('data-num-font', numFont);
  }, [numFont]);

  // 排版工作台的 CSS 按 html[data-path] 隔离到具体页面
  useEffect(() => {
    document.documentElement.dataset.path = location.pathname;
  }, [location.pathname]);

  // 北欧中性：不再按彩色 accent 覆盖，浅色用墨黑、深色用近白，保证按钮对比
  useEffect(() => {
    const root = document.documentElement;
    const dark = theme === 'dark';
    root.style.setProperty('--primary', dark ? '0 0% 96%' : '240 6% 10%');
    root.style.setProperty('--primary-foreground', dark ? '240 6% 10%' : '0 0% 98%');
    root.style.setProperty('--ring', dark ? '0 0% 96%' : '240 6% 10%');
  }, [theme]);

  /**
   * 内置 AI 调外观：后端存带 version 的白名单预设，前端只在 version 变化时应用一次。
   * 用户之后自己改的设置不会被每次刷新覆盖；AI 下次改了才会再应用。
   */
  useEffect(() => {
    const APPLIED_KEY = 'blueberry.ai-ui-applied';
    fetch('/api/ui/preset')
      .then((r) => (r.ok ? r.json() : null))
      .then((p: { version?: number; theme?: Theme; accent?: Accent; numFont?: NumFont; bubble?: BubbleTheme } | null) => {
        if (!p || !p.version) return;
        let applied = '';
        try { applied = localStorage.getItem(APPLIED_KEY) ?? ''; } catch { /* ignore */ }
        if (applied === String(p.version)) return;
        const store = useAppStore.getState();
        if (p.theme) store.setTheme(p.theme);
        if (p.accent) store.setAccent(p.accent);
        if (p.numFont) store.setNumFont(p.numFont);
        if (p.bubble) useBubbleTheme.getState().setTheme(p.bubble);
        try { localStorage.setItem(APPLIED_KEY, String(p.version)); } catch { /* ignore */ }
      })
      .catch(() => { /* 老后端没这个接口，静默跳过 */ });
  }, []);

  /**
   * 伴侣备注（就是聊天顶栏显示的名字）以**后端**为准：
   * AI 通过 `set_partner_remark` 工具改的是 settings，localStorage 它碰不到，
   * 所以每次启动都拉一次同步过来。`null`（从没设过）不动本地值，`''` 才是用户主动清空。
   */
  const setPartnerRemark = useProfileStore((s) => s.setPartnerRemark);
  const hydrateProfile = useProfileStore((s) => s.hydrateFromCloud);
  const syncReadIds = useNotesStore((s) => s.syncReadIds);
  useEffect(() => {
    getSettings()
      .then((s) => {
        if (typeof s.partnerRemark === 'string') setPartnerRemark(s.partnerRemark);
        // 旧版本/尚未保存过时后端可能返回空档案；空档案不要拿空串覆盖本机已有资料
        if (s.userProfile && Object.values(s.userProfile).some((v) => typeof v === 'string' && v.trim())) {
          hydrateProfile(s.userProfile);
        }
        if (Array.isArray(s.notesRead)) syncReadIds(s.notesRead);
      })
      .catch(() => {});
  }, [setPartnerRemark, hydrateProfile, syncReadIds]);

  return (
    <div
      className="flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground"
      // 有 --app-h 时以它为准（键盘/地址栏变化），没有就退回 h-dvh
      // 2026-11-24：用户手机是「系统侧滑返回」手势，不再用 overscroll-behavior-x:none 去挡它
      // ——屏幕最左缘那一划交给系统原路返回；旧版左抽屉与边缘滑出已删除（2026-12 清理）
      // 旧 WebView/小米浏览器不支持 100dvh 时退回 100vh；useAppHeight 会优先写 --app-h
      style={{ height: 'var(--app-h, 100vh)' }}
    >
      {/* 左侧抽屉导航（☰ 按钮 + 弹出侧边栏，fixed 覆盖层、不占布局宽度；酒馆整页沉浸时不显示） */}
      {!immersive && !fullReplace && <LeftRail />}

      {/* 主区：主聊天底座 / 覆盖层路由，占满全宽 */}
      <div className="relative min-h-0 min-w-0 flex-1">
        {/* 第一层：主聊天流（只在 /chat 可见；其他路由隐藏但保持挂载，返回时不丢滚动/草稿） */}
        {!fullReplace && (
          <div className={cn('absolute inset-0', !onChat && 'hidden')} data-testid="chat-base-layer">
            <ChatPage />
          </div>
        )}

        {/* 第二层：路由页面。聊天态下它是空的且不接事件；其他页面独立占满主区 */}
        <main
          ref={mainRef}
          className={cn(
            'h-full overflow-y-auto',
            !fullReplace && onChat && 'absolute inset-0',
            (onChat || !!letterId) && !fullReplace && 'pointer-events-none',
          )}
        >
          <Outlet />
        </main>
      </div>

      {/* 睡前提醒（设置页「提醒与健康」里开启；22:00–02:59 每天最多一次） */}

      {/* 呼叫中 / 来电弹窗：他会主动打过来，所以挂在布局层，任何页面都能弹 */}
      <CallRingingLayer />
      <LayoutTuningStyle />

      {/* 版本更新说明已收进「我的资料 → 版本更新」，不再浮在聊天输入框上方 */}

      {/* 一封信的弹窗：只在打开时懒加载，避免 framer-motion 进入首屏。 */}
      {letterId && (
        <Suspense fallback={null}>
          <LetterSheetModal key={letterId} id={letterId} onClose={closeLetter} />
        </Suspense>
      )}
    </div>
  );
}
