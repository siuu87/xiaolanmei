import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Briefcase,
  FileText,
  GitBranch,
  Heart,
  Home,
  ListTodo,
  Menu,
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

/** 上组：原来的底部 5 个标签（2026-12-19 从底部搬到左侧抽屉；顺序按参考图把「聊天」放最上） */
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
 * 小三角，尖端指着当前图标），现在把整条导航搬到左侧，小三角旋转 90° 贴在抽屉右缘、
 * 尖端指向条目——同一套视觉语言，只改了方向与位置。
 *
 * 2026-12-19 二次改版：抽屉是覆盖在页面上的 fixed 层，尖角必须是 nav 的直接子元素
 * （不能放在条目里，否则会被滚动容器/内边距/右边框挡住）：绝对定位在 nav 右缘（`-right-px`
 * 正好贴到 nav 外缘、盖住 border-r），填充页面底色 `--cal-bg`，与页面连成一体、不留空隙。
 */
function RailNotch({ top }: { top: number }) {
  return (
    <svg
      aria-hidden
      width="9"
      height="36"
      viewBox="0 0 9 36"
      data-testid="nav-page-peak"
      className="pointer-events-none absolute -right-px z-20 -translate-y-1/2"
      style={{ top }}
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
    </button>
  );
}

/**
 * 左侧抽屉导航（2026-12-19，参考图改版；同日二次改版为「汉堡按钮 + 弹出侧边栏」）
 *
 * 常驻竖栏会和内部页面抢宽度（页面不是按 56px 侧栏设计的），所以默认收起、页面占满全宽：
 *  - 左上角一个 ☰ 汉堡按钮（`rail-toggle`，fixed，38×38 圆角按钮），点一下滑出 56px 抽屉（覆盖在页面上）；
 *  - 点抽屉外的任何地方（透明遮罩）/ 再点一下 ☰ / 按 Esc / 点任一导航或工具 / 切路由 → 自动收起；
 *  - 上组 = 原底部导航 5 个页面；下组 = 原主聊顶栏的 9 个控件
 *    （搜索 / 通话 / 清单 / 线程 / 工作台 / 产出物 / 模式 / 专注 / 模型）；
 *  - 主聊顶栏只剩头像 + 名字，底部只剩输入条。
 *  - 页面左上若有返回钮/日期等页头内容，由页面侧加 `.rail-inset`（右移）或 `.rail-push`（下移）避让，
 *    见 index.css 末尾。
 *
 * 配色：抽屉/汉堡按钮按「`--cal-panel` 叠在 `--cal-bg` 上」合成（与旧常驻竖栏盖在页面底色上的
 * 观感一致），只改位置与出现方式，不改颜色 token。
 *
 * 工具动作的真实状态在 ChatPage（常驻挂载）：抽屉只发意图（railStore.request），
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

  /** 抽屉开合（局部状态：只有本组件与测试关心） */
  const [open, setOpen] = useState(false);
  /** 当前页面对应导航项的中心 y（相对 nav 顶），决定反尖角位置 */
  const [notchTop, setNotchTop] = useState<number | null>(null);
  const navRef = useRef<HTMLElement>(null);

  const isNavActive = (to: string) =>
    pathname === to ||
    (to !== '/chat' && pathname.startsWith(`${to}/`)) ||
    (to === '/together' && (pathname === '/goodnight' || pathname === '/notes' || pathname === '/gifts'));

  // 切路由就收起抽屉（导航项 onClick 也会收，双保险）
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  // Esc 收起
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  /** 量当前页面导航项的位置：nav 里 5 个 <a> 与 NAV 同序 */
  const measure = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const links = nav.querySelectorAll<HTMLElement>('a');
    const idx = NAV.findIndex((t) => {
      const to = t.to;
      return (
        pathname === to ||
        (to !== '/chat' && pathname.startsWith(`${to}/`)) ||
        (to === '/together' && (pathname === '/goodnight' || pathname === '/notes' || pathname === '/gifts'))
      );
    });
    const active = idx >= 0 ? links[idx] : undefined;
    if (!active) {
      setNotchTop(null);
      return;
    }
    const nr = nav.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
    setNotchTop(ar.top - nr.top + ar.height / 2);
  }, [pathname]);

  useLayoutEffect(() => {
    measure();
    // 首帧字体/布局稳定后再补量一次，避免尖角错位
    const raf = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(raf);
  }, [measure, open]);

  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  /** 发工具意图：不在主聊页时先回 /chat（ChatPage 常驻，effect 会消费意图并打开面板）；同时收起抽屉 */
  const fire = (intent: RailIntent) => {
    if (!pathname.startsWith('/chat')) navigate('/chat');
    request(intent);
    setOpen(false);
  };

  const close = useCallback(() => setOpen(false), []);

  const intimate = mode === 'intimate';

  return (
    <>
      {/* 汉堡按钮：固定在左上角。抽屉打开时按钮仍在原位、浮在抽屉之上（z 更高），再点一下收起；
          点遮罩 / 按 Esc / 点条目也会收起（2026-12-19 二次改版：从「左缘中部耳片」改成左上角按钮） */}
      <button
        type="button"
        data-testid="rail-toggle"
        aria-label={open ? '收起导航菜单' : '打开导航菜单'}
        aria-expanded={open}
        aria-controls="left-rail"
        title="导航菜单"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'fixed left-[10px] top-[calc(var(--safe-t,0px)+8px)] flex h-[38px] w-[38px] items-center justify-center rounded-[12px] border border-[var(--cal-line)]/80 text-muted-foreground shadow-md transition-[color,transform] duration-200 hover:text-foreground active:scale-95',
          open ? 'z-[1106]' : 'z-[1102]',
        )}
        style={{
          backgroundColor: 'var(--cal-bg)',
          backgroundImage: 'linear-gradient(var(--cal-panel), var(--cal-panel))',
        }}
      >
        <Menu className="h-[18px] w-[18px]" strokeWidth={1.9} />
      </button>

      {/* 抽屉遮罩：透明（不压暗页面，尖角才能和页面连成一体）；点空白处收起 */}
      {open && (
        <div
          data-testid="rail-backdrop"
          aria-hidden
          onClick={close}
          className="fixed inset-0 z-[1101]"
        />
      )}

      <nav
        ref={navRef}
        id="left-rail"
        data-testid="left-rail"
        data-open={open ? '1' : '0'}
        aria-label="主导航"
        aria-hidden={!open}
        className={cn(
          'fixed inset-y-0 left-0 z-[1105] flex w-[56px] flex-col items-center border-r border-[var(--cal-line)]/80 transition-transform duration-200 ease-out',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
        style={{
          // 与旧常驻竖栏一致的观感：--cal-panel 叠在页面底色 --cal-bg 上（不随底下页面内容透出）
          backgroundColor: 'var(--cal-bg)',
          backgroundImage: 'linear-gradient(var(--cal-panel), var(--cal-panel))',
          paddingTop: 'calc(var(--safe-t, 0px) + 6px)',
          paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 6px)',
        }}
      >
        {/* 反尖角：nav 直接子元素，竖直位置由 measure() 跟着当前页面导航项走 */}
        {notchTop !== null && <RailNotch top={notchTop} />}

        {/* 顶部留出 ☰ 按钮的位置（不放进滚动容器，滚动时条目不会钻到按钮底下） */}
        <div aria-hidden className="h-[46px] w-full shrink-0" />

        <div
          className="scrollbar-hide flex min-h-0 w-full flex-1 flex-col items-center gap-0.5 overflow-y-auto px-1"
          onScroll={measure}
        >
          {/* 上组：页面导航（原底部导航 5 个标签） */}
          {NAV.map((t) => {
            const active = isNavActive(t.to);
            return (
              <Link
                key={t.to}
                to={t.to}
                aria-label={t.label}
                aria-current={active ? 'page' : undefined}
                onClick={close}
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
              </Link>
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
            onClick={() => {
              setOpen(false);
              navigate('/workbench');
            }}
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
          {/* 模型：原顶栏 ModelPicker 小圆钮 → 抽屉条目（弹窗仍是同一个「模型切换」sheet；开弹窗前先收起抽屉） */}
          <ModelPicker
            variant="rail"
            stationId={stationId}
            model={model}
            onChange={(sid, m) => setSelected(sid, m)}
            onBeforeOpen={close}
          />
        </div>
      </nav>
    </>
  );
}
