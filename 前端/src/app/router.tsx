import { createBrowserRouter, Navigate } from 'react-router-dom';
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { AppLayout } from './layout/AppLayout';

/**
 * 路由级代码分割（2026-11-24，手机端首屏优化）
 *
 * 之前所有页面都是静态 import：`index-*.js` 打出来 1.74 MB（gzip 550 KB），
 * 手机上首屏要等整包下完才开始渲染——弱网 4G 就是 3~8 秒白屏。
 * 聊天页是常驻底座（AppLayout 里直接挂），必须留在主包；其余覆盖层页面
 * 改成进入哪页才下载哪页，首屏只付聊天 + 基础库的代价。
 *
 * 用 `lazy(() => import(...).then(m => ({ default: m.Xxx })))` 是因为各页都是
 * 具名导出；不为了分割把三十个文件都改成 default export。
 */
const lazyPage = <T extends string>(loader: () => Promise<Record<T, ComponentType>>, name: T) =>
  lazy(() => loader().then((m) => ({ default: m[name] })));

const HomePage = lazyPage(() => import('@/features/home/HomePage'), 'HomePage');
const TokenPage = lazyPage(() => import('@/features/home/TokenPage'), 'TokenPage');
const StudioPage = lazyPage(() => import('@/features/studio/StudioPage'), 'StudioPage');
const TogetherPage = lazyPage(() => import('@/features/sky/TogetherPage'), 'TogetherPage');
const WatchTogetherPage = lazyPage(() => import('@/features/sky/WatchTogetherPage'), 'WatchTogetherPage');
const GoodnightPage = lazyPage(() => import('@/features/sky/GoodnightPage'), 'GoodnightPage');
const FoodPage = lazyPage(() => import('@/features/sky/FoodPage'), 'FoodPage');
const FoodDetailPage = lazyPage(() => import('@/features/sky/FoodDetailPage'), 'FoodDetailPage');
const ReadPage = lazyPage(() => import('@/features/sky/ReadPage'), 'ReadPage');
const LibraryPage = lazyPage(() => import('@/features/sky/LibraryPage'), 'LibraryPage');
const XinchaoPage = lazyPage(() => import('@/features/xinchao/XinchaoPage'), 'XinchaoPage');
const TavernPage = lazyPage(() => import('@/features/tavern/TavernPage'), 'TavernPage');
const BookReaderPage = lazyPage(() => import('@/features/sky/BookReaderPage'), 'BookReaderPage');
const SettingsPage = lazyPage(() => import('@/features/settings/SettingsPage'), 'SettingsPage');
const DiaryPage = lazyPage(() => import('@/features/diary/DiaryPage'), 'DiaryPage');
const DiaryStatsPage = lazyPage(() => import('@/features/diary/DiaryStatsPage'), 'DiaryStatsPage');
const TimelinePage = lazyPage(() => import('@/features/timeline/TimelinePage'), 'TimelinePage');
const LedgerPage = lazyPage(() => import('@/features/life/LedgerPage'), 'LedgerPage');
const HabitsPage = lazyPage(() => import('@/features/life/HabitsPage'), 'HabitsPage');
const GoalsPage = lazyPage(() => import('@/features/life/GoalsPage'), 'GoalsPage');
const FocusPage = lazyPage(() => import('@/features/life/FocusPage'), 'FocusPage');
const ToolboxPage = lazyPage(() => import('@/features/life/ToolboxPage'), 'ToolboxPage');
const GalleryPage = lazyPage(() => import('@/features/gallery/GalleryPage'), 'GalleryPage');
const MemorialPage = lazyPage(() => import('@/features/memorial/MemorialPage'), 'MemorialPage');
const WishlistPage = lazyPage(() => import('@/features/wishlist/WishlistPage'), 'WishlistPage');
const NotesPage = lazyPage(() => import('@/features/notes/NotesPage'), 'NotesPage');
const SchedulePage = lazyPage(() => import('@/features/schedule/SchedulePage'), 'SchedulePage');
const MemoHomePage = lazyPage(() => import('@/features/memo/MemoHomePage'), 'MemoHomePage');
const GiftBoxPage = lazyPage(() => import('@/features/gifts/GiftBoxPage'), 'GiftBoxPage');
const MomentsPage = lazyPage(() => import('@/features/moments/MomentsPage'), 'MomentsPage');
const MePage = lazyPage(() => import('@/features/me/MePage'), 'MePage');
const MeEditPage = lazyPage(() => import('@/features/me/MeEditPage'), 'MeEditPage');
const GamesPage = lazyPage(() => import('@/features/games/GamesPage'), 'GamesPage');
const GameEntry = lazyPage(() => import('@/features/games/GameEntry'), 'GameEntry');
const ProjectsPage = lazyPage(() => import('@/features/projects/ProjectsPage'), 'ProjectsPage');
const ProjectDetailPage = lazyPage(() => import('@/features/projects/ProjectDetailPage'), 'ProjectDetailPage');
const UserProfilePage = lazyPage(() => import('@/features/profile/UserProfilePage'), 'UserProfilePage');
const McpPage = lazyPage(() => import('@/features/mcp/McpPage'), 'McpPage');
// M5 工作台（`/workbench`：任务与产出 / 项目空间 / 定时任务 / 记忆中心 / 能力与权限）
const WorkbenchPage = lazyPage(() => import('@/features/workbench/WorkbenchPage'), 'WorkbenchPage');
const CharacterPage = lazyPage(() => import('@/features/chat/CharacterPage'), 'CharacterPage');
const CallsPage = lazyPage(() => import('@/features/chat/CallsPage'), 'CallsPage');
const CallDetailPage = lazyPage(() => import('@/features/chat/CallsPage'), 'CallDetailPage');
// 夜航船：票夹 → 票摞 → 票内页 / 小剧场阅读页 → 联系人窗口 → 剧目独立聊天页
const TicketsPage = lazyPage(() => import('@/features/tickets/TicketsPage'), 'TicketsPage');
const TicketInvitationPage = lazyPage(() => import('@/features/tickets/TicketInvitationPage'), 'TicketInvitationPage');
const TicketDetailPage = lazyPage(() => import('@/features/tickets/TicketDetailPage'), 'TicketDetailPage');
const TheaterReadPage = lazyPage(() => import('@/features/tickets/TheaterReadPage'), 'TheaterReadPage');
const TicketContactsPage = lazyPage(() => import('@/features/tickets/TicketContactsPage'), 'TicketContactsPage');
const TicketChatPage = lazyPage(() => import('@/features/tickets/TicketChatPage'), 'TicketChatPage');

/**
 * 覆盖层懒加载的兜底：只在「切页那一瞬」出现，用和页面同色的不透明底，
 * 不闪白、不跳布局。聊天页常驻在它下面，所以这个底不会盖住对话。
 */
function RoutePending() {
  return (
    <div className="min-h-full bg-page-bg" aria-busy="true">
      <div className="mx-auto flex min-h-[40vh] w-full max-w-md items-center justify-center">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-border border-t-foreground/60" />
      </div>
    </div>
  );
}

const withSuspense = (node: ReactNode) => <Suspense fallback={<RoutePending />}>{node}</Suspense>;

/** 聊天是底座常驻层（AppLayout 里直接挂），路由上留个空位只为给个 URL */
const Noop = () => null;

/**
 * 首页固定回聊天：room 主题已移除，不再按皮肤分流。
 */
function HomeRedirect() {
  return <Navigate to="/chat" replace />;
}

/**
 * 路由表（双层结构）：
 * - `/chat` 是主聊天流，默认进入；AppLayout 把它作为常驻底座，这里渲染空。
 * - 其余路由都是「覆盖层」，叠在聊天上面，一键返回即回到对话（聊天不重载）。
 * - `/tavern`（酒馆小手机）例外：整页沉浸替换，不挂聊天底座。
 * - `/home` 保留旧首页作为备用路由。
 */
export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppLayout />,
    children: [
      { index: true, element: <HomeRedirect /> },
      { path: 'chat', element: <Noop /> },
      { path: 'room', element: <Navigate to="/chat" replace /> },
      { path: 'home', element: withSuspense(<HomePage />) },
      { path: 'token', element: withSuspense(<TokenPage />) },
      { path: 'studio', element: withSuspense(<StudioPage />) },
      { path: 'together', element: withSuspense(<TogetherPage />) },
      { path: 'projects', element: withSuspense(<ProjectsPage />) },
      { path: 'projects/:id', element: withSuspense(<ProjectDetailPage />) },
      { path: 'profile', element: withSuspense(<UserProfilePage />) },
      { path: 'watch', element: withSuspense(<WatchTogetherPage />) },
      { path: 'goodnight', element: withSuspense(<GoodnightPage />) },
      // 旧「星空」地址重定向到 together，避免旧链接失效
      { path: 'sky', element: <Navigate to="/together" replace /> },
      // together 里的功能星（非 Tab）
      { path: 'food', element: withSuspense(<FoodPage />) },
      { path: 'food/:id', element: withSuspense(<FoodDetailPage />) },
      { path: 'read', element: withSuspense(<ReadPage />) },
      { path: 'library', element: withSuspense(<LibraryPage />) },
      { path: 'xinchao', element: withSuspense(<XinchaoPage />) },
      { path: 'tavern', element: withSuspense(<TavernPage />) },
      { path: 'read/:id', element: withSuspense(<BookReaderPage />) },
      { path: 'settings', element: withSuspense(<SettingsPage />) },
      { path: 'mcp', element: withSuspense(<McpPage />) },
      // M5 工作台：抽屉「工作台」卡 / 设置「工具与权限」/ 聊天顶栏与专注条进入；`?tab=` 选分区
      { path: 'workbench', element: withSuspense(<WorkbenchPage />) },
      // 详情子页（非 Tab）。gallery 入口在 together；diary 归抽屉「生活小趣味」，路由本身不变。
      { path: 'diary', element: withSuspense(<DiaryPage />) },
      { path: 'diary/stats', element: withSuspense(<DiaryStatsPage />) },
      { path: 'timeline', element: withSuspense(<TimelinePage />) },
      // 旧「开拍」并入拾光的夜航船（/tickets）；旧地址保留跳转
      { path: 'kaipai', element: <Navigate to="/tickets" replace /> },
      { path: 'ledger', element: withSuspense(<LedgerPage />) },
      { path: 'habits', element: withSuspense(<HabitsPage />) },
      { path: 'goals', element: withSuspense(<GoalsPage />) },
      { path: 'focus', element: withSuspense(<FocusPage />) },
      { path: 'toolbox', element: withSuspense(<ToolboxPage />) },
      { path: 'gallery', element: withSuspense(<GalleryPage />) },
      { path: 'memorial', element: withSuspense(<MemorialPage />) },
      { path: 'wishlist', element: withSuspense(<WishlistPage />) },
      { path: 'moments', element: withSuspense(<MomentsPage />) },
      { path: 'notes', element: withSuspense(<NotesPage />) },
      // 一封来信的独立阅读页：内容由 AppLayout 叠在侧边栏之上（这里渲染空）
      { path: 'letter/:id', element: <Noop /> },
      { path: 'schedule', element: withSuspense(<SchedulePage />) },
      { path: 'memo', element: withSuspense(<MemoHomePage />) },
      { path: 'gifts', element: withSuspense(<GiftBoxPage />) },
      // 我的资料页（设计稿 130:62 版式；入口在首页刊头点头像）
      { path: 'me', element: withSuspense(<MePage />) },
      { path: 'me/edit', element: withSuspense(<MeEditPage />) },
      // 游戏屋（2026-11-11）：卡片墙 + 对战页
      { path: 'games', element: withSuspense(<GamesPage />) },
      { path: 'games/:gameId', element: withSuspense(<GameEntry />) },
      // 他的资料页（设计稿 97:4 版式；入口在首页 / 抽屉点 TA 头像；2026-11-10 改为就地编辑）
      { path: 'partner', element: withSuspense(<CharacterPage />) },
      // 通话记录两级页（设计稿 130:4 / 126:58；入口在角色页 / 我的页统计卡「通话」）
      { path: 'calls', element: withSuspense(<CallsPage />) },
      { path: 'calls/:id', element: withSuspense(<CallDetailPage />) },
      // 夜航船（静态段 chat / invitations / read 优先于 :id，React Router 会自己按权重排）
      { path: 'tickets', element: withSuspense(<TicketsPage />) },
      { path: 'tickets/chat', element: withSuspense(<TicketContactsPage />) },
      { path: 'tickets/chat/:id', element: withSuspense(<TicketChatPage />) },
      { path: 'tickets/invitations/:id', element: withSuspense(<TicketInvitationPage />) },
      // 小剧场阅读页（v4）：放在 tickets/:id 前面，避免被当成票内页
      { path: 'tickets/:id/read', element: withSuspense(<TheaterReadPage />) },
      { path: 'tickets/:id', element: withSuspense(<TicketDetailPage />) },
      // 兜底：未知路径（含已移除的旧路由）回聊天底座，避免客户端 404，也不把人扔回首页
      { path: '*', element: <Navigate to="/chat" replace /> },
    ],
  },
]);
