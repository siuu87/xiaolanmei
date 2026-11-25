import { useEffect } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence } from 'framer-motion';
import { useAppStore, ACCENT_HSL, type Accent, type NumFont, type Theme } from '@/stores/appStore';
import { useBubbleTheme, type BubbleTheme } from '@/features/chat/bubbleTheme';
import { useImmersiveStore } from '@/stores/immersiveStore';
import { useShellStore } from '@/stores/shellStore';
import { cn } from '@/lib/utils';
import { Sidebar } from './Sidebar';
import { ChatPage } from '@/features/chat/ChatPage';
import { Drawer } from '@/features/shell/Drawer';
import { LetterSheetModal } from '@/features/notes/LetterSheetModal';
import { useNotesStore } from '@/features/notes/notesStore';
import { useEdgeSwipe } from '@/features/shell/useEdgeSwipe';
import { CallRingingLayer } from '@/features/chat/CallRingingLayer';
import { UpdateWatcher } from '@/features/shell/UpdateWatcher';
import { triggerIncomingCall } from '@/features/chat/callSession';
import { useAppHeight } from '@/lib/useAppHeight';
import { syncThemeColor } from '@/lib/themeColor';
import { useProfileStore } from '@/stores/profileStore';
import { getSettings } from '@/lib/api/settings';

/**
 * 全局布局（双层结构）
 *
 * 第一层 = 主聊天流，常驻挂载、永不卸载。第二层 = 覆盖层路由（<Outlet />），
 * 二级模块叠在聊天上面，返回即露出底下的对话——所以聊天上下文与滚动位置
 * 在整个穿梭过程中都不受影响（Keep-Alive）。
 *
 * 例外：酒馆小手机（/tavern）走整页沉浸替换，此时不挂聊天底座。
 *
 * 桌面（≥md）保留左侧常驻栏；抽屉与边缘手势只在移动端生效。
 */
export function AppLayout() {
  const theme = useAppStore((s) => s.theme);
  const skin = useAppStore((s) => s.skin);
  const immersive = useImmersiveStore((s) => s.immersive);
  const numFont = useAppStore((s) => s.numFont);
  const accent = useAppStore((s) => s.accent);
  const openDrawer = useShellStore((s) => s.openDrawer);
  const closeDrawer = useShellStore((s) => s.closeDrawer);
  const closeAppearance = useShellStore((s) => s.closeAppearance);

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

  useEdgeSwipe(openDrawer, !immersive && !fullReplace);

  // 软键盘弹起时把根容器压到「可见视口」高度，否则输入框会被顶到键盘底下
  useAppHeight();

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

  // 皮肤：小蓝莓（默认）/ 木星；标题和 data-skin 一起切
  useEffect(() => {
    document.documentElement.dataset.skin = skin;
    document.title = skin === 'jupiter' ? 'room' : '小蓝莓';
  }, [skin]);

  useEffect(() => {
    document.documentElement.setAttribute('data-num-font', numFont);
  }, [numFont]);

  // 强调色：覆盖 --primary / --ring（浅色与深色都生效）
  useEffect(() => {
    const hsl = ACCENT_HSL[accent];
    const root = document.documentElement;
    root.style.setProperty('--primary', hsl);
    root.style.setProperty('--ring', hsl);
  }, [accent]);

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

  // 进入任何覆盖层路由（非 /chat）时收起抽屉与外观浮层，让覆盖层浮在抽屉之上。
  // 否则从抽屉里点头像进资料页时，抽屉（z-1200）会盖住页面，得先手动关抽屉才看得到；
  // 退出覆盖层（回到 /chat）后抽屉维持关闭，符合「退出直接回聊天底座」。
  useEffect(() => {
    if (location.pathname !== '/chat') {
      closeDrawer();
      closeAppearance();
    }
  }, [location.pathname, closeDrawer, closeAppearance]);

  /**
   * 伴侣备注（就是聊天顶栏显示的名字）以**后端**为准：
   * AI 通过 `set_partner_remark` 工具改的是 settings，localStorage 它碰不到，
   * 所以每次启动都拉一次同步过来。`null`（从没设过）不动本地值，`''` 才是用户主动清空。
   */
  const setPartnerRemark = useProfileStore((s) => s.setPartnerRemark);
  useEffect(() => {
    getSettings()
      .then((s) => {
        if (typeof s.partnerRemark === 'string') setPartnerRemark(s.partnerRemark);
      })
      .catch(() => {});
  }, [setPartnerRemark]);

  return (
    <div
      className="flex h-dvh w-full overflow-hidden bg-background text-foreground"
      // 有 --app-h 时以它为准（键盘/地址栏变化），没有就退回 h-dvh
      // 2026-11-24：用户手机是「系统侧滑返回」手势，不再用 overscroll-behavior-x:none
      // 去挡它——屏幕最左缘那一划交给系统原路返回，抽屉改从最左缘往里一点起手（见 useEdgeSwipe）
      style={{ height: 'var(--app-h, 100dvh)' }}
    >
      {/* 桌面侧边栏（沉浸式时收起）。不做「实体」：无边框，底色直接用聊天页的
          --chat-bg——在聊天页上与页面背景完全同色，导航就像悬浮在页面本身上
          （2026-10-29：之前用 bg-transparent 透出的是 --background，和聊天页差 4%，
          看起来仍是一条实体柱）。 */}
      {!immersive && (
        <aside className="relative hidden w-64 shrink-0 bg-chat-bg md:block">
          <div className="relative h-full">
            <Sidebar />
          </div>
        </aside>
      )}

      {/* 主区：底座 + 覆盖层 */}
      <div className="relative min-w-0 flex-1">
        {/* 第一层：主聊天流（常驻） */}
        {!fullReplace && (
          <div className="absolute inset-0" data-testid="chat-base-layer">
            <ChatPage />
          </div>
        )}

        {/* 第二层：覆盖层路由（阅读页时它也是空的，同样要穿透） */}
        <main
          className={cn(
            'h-full overflow-y-auto',
            !fullReplace && 'absolute inset-0',
            (onChat || !!letterId) && !fullReplace && 'pointer-events-none',
          )}
        >
          <Outlet />
        </main>
      </div>

      {/* 移动端抽屉 */}
      {!immersive && <Drawer />}

      {/* 左边缘把手：点一下/从它往右拖都能开抽屉，比纯贴边手势稳 */}
      {!immersive && (
        <button
          type="button"
          onClick={openDrawer}
          aria-label="打开侧边栏"
          title="打开侧边栏"
          data-testid="drawer-edge-handle"
          className="fixed left-0 top-1/2 z-[1150] flex h-16 w-2 -translate-y-1/2 items-center justify-center rounded-r-full bg-foreground/20 backdrop-blur-sm transition active:w-3 active:bg-foreground/30 md:hidden"
        >
          <span className="h-7 w-0.5 rounded-full bg-background/80" />
        </button>
      )}

      {/* 睡前提醒（设置页「提醒与健康」里开启；22:00–02:59 每天最多一次） */}

      {/* 呼叫中 / 来电弹窗：他会主动打过来，所以挂在布局层，任何页面都能弹 */}
      <CallRingingLayer />

      {/* 版本更新感知：部署后提示「新版本已就绪」，刷新后弹「已更新到 vX」 */}
      <UpdateWatcher />

      {/* 一封信的弹窗：整屏纯色不透明、固定尺寸信纸，叠在抽屉之上，点空白收起。
          挂在这里而不是 Outlet，是为了让 AnimatePresence 有机会播收起动画。 */}
      <AnimatePresence>
        {letterId && <LetterSheetModal key={letterId} id={letterId} onClose={closeLetter} />}
      </AnimatePresence>
    </div>
  );
}
