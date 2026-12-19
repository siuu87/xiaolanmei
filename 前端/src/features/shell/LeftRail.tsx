import { type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Briefcase,
  FileText,
  GitBranch,
  Heart,
  Home,
  ListTodo,
  MessageSquare,
  MessagesSquare,
  Phone,
  Search,
  Sparkles,
  Target,
  UserRound,
  Wine,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useRailStore, type RailIntent } from '@/stores/railStore';
import { useStationStore } from '@/stores/stationStore';
import { ModelPicker } from '@/features/chat/ModelPicker';

interface NavTab {
  to: string;
  label: string;
  icon: LucideIcon;
}

/** 上组：原来的底部 5 个标签（2026-12-19 从底部搬到左竖栏；顺序按参考图把「聊天」放最上） */
const NAV: NavTab[] = [
  { to: '/chat', label: '聊天', icon: MessageSquare },
  { to: '/home', label: '小屋', icon: Home },
  { to: '/together', label: '拾光', icon: Sparkles },
  { to: '/tavern', label: 'ST', icon: Wine },
  { to: '/me', label: '我的', icon: UserRound },
];

const PREFETCH: Record<string, () => Promise<unknown>> = {
  '/home': () => import('@/features/home/HomePage'),
  '/tavern': () => import('@/features/tavern/TavernPage'),
  '/together': () => import('@/features/sky/TogetherPage'),
  '/me': () => import('@/features/me/MePage'),
};
const prefetched = new Set<string>();

function prefetch(to: string) {
  if (prefetched.has(to) || !PREFETCH[to]) return;
  prefetched.add(to);
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;
  void PREFETCH[to]();
}

/** 条目外框：图标在上、小字在下（沿用原底部导航的排版与配色，只换了位置与方向） */
const ITEM_CLS =
  'group relative flex h-[46px] w-full shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 transition-colors duration-200 active:scale-95';
const toneCls = (active: boolean) =>
  active ? 'text-foreground' : 'text-muted-foreground/55 hover:text-foreground/80';

/**
 * 活跃条目的「页面反尖角」：原底部导航的 `nav-page-peak`（页面底色从导航上沿垂下来一个
 * 小三角，尖端指着当前图标），现在把整条导航搬到左侧，小三角旋转 90° 贴在竖栏右缘、
 * 尖端指向条目——同一套视觉语言，只改了方向与位置。
 */
function RailNotch() {
  return (
    <svg
      aria-hidden
      width="9"
      height="36"
      viewBox="0 0 9 36"
      data-testid="nav-page-peak"
      className="pointer-events-none absolute -right-px top-1/2 z-20 -translate-y-1/2"
    >
      <path d="M9 0 L9 36 L0 18 Z" fill="var(--cal-bg)" />
      <path
        d="M9 0.5 L0.5 18 L9 35.5"
        fill="none"
        stroke="var(--cal-line)"
        strokeWidth="1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface ToolItemProps {
  testid: string;
  icon: ReactNode;
  label: ReactNode;
  title: string;
  ariaLabel: string;
  onClick: () => void;
  /** 激活态（模式/专注/工作台）；默认用前景色，accent 时用聊天强调色（沿用顶栏原配色） */
  active?: boolean;
  accent?: boolean;
  pressed?: boolean;
  data?: Record<string, string | number>;
  /** 图标角上的小点/数字角标 */
  extra?: ReactNode;
  /** 右缘反尖角（页面类入口才画） */
  notch?: boolean;
}

function ToolItem({
  testid,
  icon,
  label,
  title,
  ariaLabel,
  onClick,
  active = false,
  accent = false,
  pressed,
  data,
  extra,
  notch = false,
}: ToolItemProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      data-testid={testid}
      {...data}
      className={cn(
        ITEM_CLS,
        active ? (accent ? 'text-chat-accent' : 'text-foreground') : 'text-muted-foreground/55 hover:text-foreground/80',
      )}
    >
      <span className="relative flex items-center justify-center">
        {icon}
        {extra}
      </span>
      <span className={cn('text-[8.5px] tracking-[0.1em]', active && 'font-semibold')}>{label}</span>
      {notch && <RailNotch />}
    </button>
  );
}

/**
 * 左竖栏（2026-12-19，按参考图改版）
 *
 * 全 app 全局显示（除 /tavern 整页替换）：上组 = 原底部导航 5 个页面；下组 = 原主聊顶栏
 * 的 9 个控件（搜索 / 通话 / 清单 / 线程 / 工作台 / 产出物 / 模式 / 专注 / 模型）。
 * 主聊顶栏只剩头像 + 名字，底部只剩输入条。颜色、圆角、材质全部沿用原 token，只挪位置。
 *
 * 工具动作的真实状态在 ChatPage（常驻挂载）：竖栏只发意图（railStore.request），
 * 由 ChatPage 消费；若当前不在聊天页，先回 /chat 再发意图（面板由 ChatPage 渲染）。
 */
export function LeftRail() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const request = useRailStore((s) => s.request);
  const mode = useRailStore((s) => s.mode);
  const focus = useRailStore((s) => s.focus);
  const threadsDot = useRailStore((s) => s.threadsDot);
  const artifactsCount = useRailStore((s) => s.artifactsCount);
  const stationId = useStationStore((s) => s.selectedStationId);
  const model = useStationStore((s) => s.selectedModel);
  const setSelected = useStationStore((s) => s.setSelected);

  const isNavActive = (to: string) =>
    pathname === to ||
    (to !== '/chat' && pathname.startsWith(`${to}/`)) ||
    (to === '/together' && (pathname === '/goodnight' || pathname === '/notes' || pathname === '/gifts'));

  /** 发工具意图：不在主聊页时先回 /chat（ChatPage 常驻，effect 会消费意图并打开面板） */
  const fire = (intent: RailIntent) => {
    if (!pathname.startsWith('/chat')) navigate('/chat');
    request(intent);
  };

  const intimate = mode === 'intimate';

  return (
    <nav
      data-testid="left-rail"
      aria-label="主导航"
      className="relative z-[1100] flex w-[56px] shrink-0 flex-col items-center border-r border-[var(--cal-line)]/80 bg-[var(--cal-panel)]"
      style={{
        paddingTop: 'calc(var(--safe-t, 0px) + 6px)',
        paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 6px)',
      }}
    >
      <div className="scrollbar-hide flex min-h-0 w-full flex-1 flex-col items-center gap-0.5 overflow-y-auto px-1">
        {/* 上组：页面导航（原底部导航 5 个标签） */}
        {NAV.map((t) => {
          const active = isNavActive(t.to);
          return (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.to === '/chat'}
              aria-label={t.label}
              onPointerEnter={() => prefetch(t.to)}
              onTouchStart={() => prefetch(t.to)}
              onFocus={() => prefetch(t.to)}
              className={cn(ITEM_CLS, toneCls(active))}
            >
              <t.icon
                className={cn('transition-all duration-300', active ? 'h-[21px] w-[21px]' : 'h-[18px] w-[18px]')}
                strokeWidth={active ? 1.9 : 1.5}
              />
              <span className={cn('text-[8.5px] tracking-[0.1em]', active && 'font-semibold')}>{t.label}</span>
              {active && <RailNotch />}
            </NavLink>
          );
        })}

        <span aria-hidden className="my-1 h-px w-7 shrink-0 bg-[var(--cal-line)]/70" />

        {/* 下组：原主聊顶栏控件（只挪位置；testid / 状态属性沿用，QA 与验收脚本无需改选择器） */}
        <ToolItem
          testid="chat-search"
          icon={<Search className="h-[18px] w-[18px]" strokeWidth={1.7} />}
          label="搜索"
          title="搜索记录"
          ariaLabel="搜索记录"
          onClick={() => fire('search')}
        />
        <ToolItem
          testid="chat-call"
          icon={<Phone className="h-[18px] w-[18px]" strokeWidth={1.7} />}
          label="通话"
          title="语音通话"
          ariaLabel="语音通话"
          onClick={() => fire('call')}
        />
        <ToolItem
          testid="chat-todo-button"
          icon={<ListTodo className="h-[18px] w-[18px]" strokeWidth={1.7} />}
          label="清单"
          title="今日待办小票"
          ariaLabel="今日待办小票"
          onClick={() => fire('todo')}
        />
        <ToolItem
          testid="chat-threads"
          icon={<GitBranch className="h-[18px] w-[18px]" strokeWidth={1.7} />}
          label="线程"
          title="工作线程"
          ariaLabel="工作线程"
          onClick={() => fire('threads')}
          extra={
            threadsDot ? (
              <span
                data-testid="chat-threads-dot"
                aria-hidden
                className="absolute -right-1.5 -top-1 h-2 w-2 rounded-full bg-chat-accent ring-2 ring-[var(--cal-panel)]"
              />
            ) : null
          }
        />
        <ToolItem
          testid="chat-workbench"
          icon={<Briefcase className="h-[18px] w-[18px]" strokeWidth={1.7} />}
          label="工作台"
          title="工作台"
          ariaLabel="工作台"
          active={pathname === '/workbench' || pathname.startsWith('/workbench/')}
          onClick={() => navigate('/workbench')}
        />
        <ToolItem
          testid="chat-artifacts"
          icon={<FileText className="h-[18px] w-[18px]" strokeWidth={1.7} />}
          label="产出物"
          title="产出物"
          ariaLabel={`产出物（${artifactsCount}）`}
          data={{ 'data-count': artifactsCount }}
          onClick={() => fire('artifacts')}
          extra={
            <span
              data-testid="chat-artifacts-count"
              className="absolute -right-2 -top-1.5 flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-chat-accent px-0.5 text-[8px] font-semibold leading-none text-chat-accent-fg shadow-sm"
            >
              {artifactsCount > 99 ? '99+' : artifactsCount}
            </span>
          }
        />
        <ToolItem
          testid="chat-mode-toggle"
          icon={
            intimate ? (
              <Heart className="h-[18px] w-[18px] fill-current" strokeWidth={1.7} />
            ) : (
              <MessagesSquare className="h-[18px] w-[18px]" strokeWidth={1.7} />
            )
          }
          label={intimate ? '私密' : '日常'}
          title={`当前：${intimate ? '私密深聊 · 长气泡' : '日常 · 短气泡'}\n点一下切换`}
          ariaLabel={`对话模式：当前${intimate ? '私密深聊 · 长气泡' : '日常 · 短气泡'}`}
          active={intimate}
          accent
          pressed={intimate}
          data={{ 'data-chat-mode': mode, 'data-mode': intimate ? 'deep' : 'daily' }}
          onClick={() => fire('toggle-mode')}
        />
        <ToolItem
          testid="chat-focus-toggle"
          icon={<Target className="h-[18px] w-[18px]" strokeWidth={1.7} />}
          label="专注"
          title={focus ? '专注中，点击回到日常' : '进入专注模式'}
          ariaLabel={focus ? '专注中，点击回到日常' : '进入专注模式'}
          active={focus}
          accent
          pressed={focus}
          data={{ 'data-focus': focus ? 'focus' : 'daily' }}
          onClick={() => fire('focus')}
        />
        {/* 模型：原顶栏 ModelPicker 小圆钮 → 竖栏条目（弹窗仍是同一个「模型切换」sheet） */}
        <ModelPicker
          variant="rail"
          stationId={stationId}
          model={model}
          onChange={(sid, m) => setSelected(sid, m)}
        />
      </div>
    </nav>
  );
}
