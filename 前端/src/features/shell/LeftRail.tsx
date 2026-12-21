import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Briefcase,
  Heart,
  Home,
  Menu,
  MessageSquare,
  MessagesSquare,
  Search,
  Settings,
  Sparkles,
  Target,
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

/**
 * 顶部「导航区」：页面级入口（2026-12-20 侧栏分区改版）。
 * 原 5 个标签里的「我的」已移除——它被「设置」取代、挪到侧栏最底部（/me 路由本身保留，
 * 页面内入口不动）；这里只留 聊天 / 小屋 / 拾光 / ST 四个主页面。
 */
const NAV: NavTab[] = [
  { to: '/chat', label: '聊天', icon: MessageSquare },
  { to: '/home', label: '小屋', icon: Home },
  { to: '/together', label: '拾光', icon: Sparkles },
  { to: '/tavern', label: 'ST', icon: Wine },
];

const PREFETCH: Record<string, () => Promise<unknown>> = {
  '/home': () => import('@/features/home/HomePage'),
  '/tavern': () => import('@/features/tavern/TavernPage'),
  '/together': () => import('@/features/sky/TogetherPage'),
  // 2026-12-20：设置挪到侧栏底部后，悬停/触碰时提前拉取 SettingsPage 分包
  '/settings': () => import('@/features/settings/SettingsPage'),
};
const prefetched = new Set<string>();

function prefetch(to: string) {
  if (prefetched.has(to) || !PREFETCH[to]) return;
  prefetched.add(to);
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;
  void PREFETCH[to]();
}

/**
 * 条目外框：图标在上、小字在下（沿用原底部导航的排版与配色，只换了位置与方向）。
 * 2026-12-21 体验修复轮：抽屉 56→64px、标签 8.5→11px、条目 46→50px 高；
 * 加一层很淡的 hover 底色与 focus-visible 描边（纯图标+小字的 56px 竖栏既难点也难认）。
 */
const ITEM_CLS =
  'group relative flex h-[50px] w-full shrink-0 flex-col items-center justify-center gap-[3px] rounded-[14px] px-0.5 transition-colors duration-200 hover:bg-foreground/[0.045] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 active:scale-95';
const toneCls = (active: boolean) =>
  active ? 'text-foreground' : 'text-muted-foreground/65 hover:text-foreground';

/**
 * 活跃条目的「页面反尖角」：原底部导航的 `nav-page-peak`（页面底色从导航上沿垂下来一个
 * 小三角，尖端指着当前图标），现在把整条导航搬到左侧，小三角旋转 90° 贴在抽屉右缘、
 * 尖端指向条目——同一套视觉语言，只改了方向与位置。
 *
 * 2026-12-19 二次改版：抽屉是覆盖在页面上的 fixed 层，尖角必须是 nav 的直接子元素
 * （不能放在条目里，否则会被滚动容器/内边距/右边框挡住）：绝对定位在 nav 右缘（`-right-px`
 * 正好贴到 nav 外缘、盖住 border-r），填充页面底色 `--cal-bg`，与页面连成一体、不留空隙。
 *
 * 2026-12-20 侧栏分区改版：条目分到导航区 / 工具区 / 底部固定区三处，尖角不再按「NAV 下标」
 * 找目标，而是量 `[aria-current="page"]`（导航链接、工作台条目、底部设置链接都会带），
 * 所以尖角可能出现在任意一区；为避免被滚动区裁切，仍由 nav 直接渲染、绝对定位在右缘。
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
  /** 该条目代表「当前页面」时带 aria-current="page"（工作台）：尖角定位靠它 */
  current?: boolean;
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
  current = false,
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
      aria-current={current ? 'page' : undefined}
      data-testid={testid}
      {...data}
      className={cn(
        ITEM_CLS,
        active ? (accent ? 'text-chat-accent' : 'text-foreground') : 'text-muted-foreground/65 hover:text-foreground',
      )}
    >
      <span className="relative flex items-center justify-center">
        {icon}
        {extra}
      </span>
      <span
        data-rail-label=""
        className={cn('text-[11px] font-medium leading-none tracking-[0.04em]', active && 'font-semibold')}
      >
        {label}
      </span>
    </button>
  );
}

/**
 * 左侧抽屉导航（2026-12-19，参考图改版；同日二次改版为「汉堡按钮 + 弹出侧边栏」；
 * **2026-12-20 侧栏分区改版**：相似功能合并 + 分区留白，不再把所有入口堆成一列）
 *
 * 常驻竖栏会和内部页面抢宽度（页面不是按 64px 侧栏设计的），所以默认收起、页面占满全宽：
 *  - 左上角一个 ☰ 汉堡按钮（`rail-toggle`，fixed，38×38 圆角按钮），点一下滑出 64px 抽屉（覆盖在页面上）；
 *    2026-12-21 体验修复轮：抽屉 56→64px（`--rail-w-px`，与 index.css 的 `.rail-inset` 避让同一份宽度）、
 *    标签 8.5→11px、条目 46→50px；☰ 在 64px 抽屉里水平居中（left 10→13，top/尺寸/行为不变）。
 *  - 点抽屉外的任何地方（透明遮罩）/ 再点一下 ☰ / 按 Esc / 点任一导航或工具 / 切路由 → 自动收起；
 *  - 抽屉内分三区（视觉上留空 + 细线分隔，不再全堆在一起）：
 *      1. 顶部「导航区」：聊天 `/chat`、小屋 `/home`、拾光 `/together`、ST `/tavern`（带 aria-current 与尖角）；
 *      2. 中间「工具区」：搜索 / 工作台 / 日常·私密（对话模式）/ 专注；
 *      3. 底部固定区（flex 弹性空间撑到最底）：模型选择 + 设置（`rail-settings` → `/settings`，替代原「我的」）；
 *  - 2026-12-20 移出的入口：通话 / 清单 归入聊天页「+」面板；线程 / 产出物 归入工作台；
 *    「我的」不再出现在侧栏（`/me` 路由与页面内入口保留，不要删路由）；`railStore` 的
 *    `RailIntent` 联合类型保持不变（ChatPage 的 switch 仍保留 call/todo/threads/artifacts 兜底），
 *    只是侧栏不再发这四个意图。
 *  - 主聊顶栏只剩头像 + 名字，底部只剩输入条。
 *  - 页面左上若有返回钮/日期等页头内容，由页面侧加 `.rail-inset`（右移）或 `.rail-push`（下移）避让，
 *    见 index.css 末尾。
 *
 * 配色：抽屉/汉堡按钮按「`--cal-panel` 叠在 `--cal-bg` 上」合成（与旧常驻竖栏盖在页面底色上的
 * 观感一致），只改位置与出现方式，不改颜色 token。
 *
 * 工具动作的真实状态在 ChatPage（常驻挂载）：抽屉只发意图（railStore.request），
 * 由 ChatPage 消费；若当前不在聊天页，先回 /chat 再发意图（面板由 ChatPage 渲染）。
 * 搜索 / 模式 / 专注仍走 `fire(intent)`；工作台 / 设置直接跳转（不入 railIntent）。
 */
export function LeftRail() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const request = useRailStore((s) => s.request);
  const mode = useRailStore((s) => s.mode);
  const focus = useRailStore((s) => s.focus);
  const stationId = useStationStore((s) => s.selectedStationId);
  const model = useStationStore((s) => s.selectedModel);
  const setSelected = useStationStore((s) => s.setSelected);

  /** 抽屉开合（局部状态：只有本组件与测试关心） */
  const [open, setOpen] = useState(false);
  /** 当前页面对应条目的中心 y（相对 nav 顶），决定反尖角位置 */
  const [notchTop, setNotchTop] = useState<number | null>(null);
  const navRef = useRef<HTMLElement>(null);

  const isNavActive = (to: string) =>
    pathname === to ||
    (to !== '/chat' && pathname.startsWith(`${to}/`)) ||
    (to === '/together' && (pathname === '/goodnight' || pathname === '/notes' || pathname === '/gifts'));

  // 2026-12-20：工作台（工具区）与设置（底部固定区）也是「当前页面」，各自高亮并参与尖角定位
  const workbenchActive = pathname === '/workbench' || pathname.startsWith('/workbench/');
  const settingsActive = pathname === '/settings' || pathname.startsWith('/settings/');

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

  /**
   * 量当前页面条目的位置（2026-12-20 侧栏分区改版）：
   * 导航区 / 工具区 / 底部固定区都可能有当前页条目，底部还多了设置链接，不能再按 NAV 下标去数 <a>；
   * 直接量带 `aria-current="page"` 的条目——导航链接、工作台按钮、设置链接三者互斥，同一时刻只有一个。
   */
  const measure = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const active = nav.querySelector<HTMLElement>('[aria-current="page"]');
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
          'fixed left-[13px] top-[calc(var(--safe-t,0px)+8px)] flex h-[38px] w-[38px] items-center justify-center rounded-[12px] border border-[var(--cal-line)]/80 text-muted-foreground shadow-md transition-[color,transform] duration-200 hover:text-foreground active:scale-95',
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
          'fixed inset-y-0 left-0 z-[1105] flex w-[var(--rail-w-px,64px)] flex-col items-center border-r border-[var(--cal-line)]/80 transition-transform duration-200 ease-out',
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
        {/* 反尖角：nav 直接子元素，竖直位置由 measure() 跟着当前页面条目（[aria-current="page"]）走 */}
        {notchTop !== null && <RailNotch top={notchTop} />}

        {/* 顶部留出 ☰ 按钮的位置（不放进滚动容器，滚动时条目不会钻到按钮底下） */}
        <div aria-hidden className="h-[46px] w-full shrink-0" />

        {/* 可滚动区：导航区 + 工具区（底部固定区单独放在滚动区外，见下） */}
        <div
          className="scrollbar-hide flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto px-1"
          onScroll={measure}
        >
          {/* ── 顶部「导航区」：页面级入口（2026-12-20：去掉「我的」，4 个主页面） ── */}
          <div data-rail-section="nav" className="flex w-full shrink-0 flex-col items-center gap-1">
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
                    className={cn('transition-all duration-300', active ? 'h-[22px] w-[22px]' : 'h-[20px] w-[20px]')}
                    strokeWidth={active ? 1.9 : 1.5}
                  />
                  <span
                    data-rail-label=""
                    className={cn(
                      'text-[11px] font-medium leading-none tracking-[0.04em]',
                      active && 'font-semibold',
                    )}
                  >
                    {t.label}
                  </span>
                </Link>
              );
            })}
          </div>

          {/* 分区留白：导航区与工具区之间空出一段 + 一条短细线（2026-12-20 分区改版），不再堆成一列 */}
          <span aria-hidden className="my-3 h-px w-7 shrink-0 rounded-full bg-[var(--cal-line)]/70" />

          {/* ── 中间「工具区」：搜索 / 工作台 / 日常·私密 / 专注（通话、清单→聊天「+」；线程、产出物→工作台） ── */}
          <div data-rail-section="tools" className="flex w-full shrink-0 flex-col items-center gap-1">
            <ToolItem
              testid="chat-search"
              icon={<Search className="h-[19px] w-[19px]" strokeWidth={1.7} />}
              label="搜索"
              title="搜索记录"
              ariaLabel="搜索记录"
              onClick={() => fire('search')}
            />
            <ToolItem
              testid="chat-workbench"
              icon={<Briefcase className="h-[19px] w-[19px]" strokeWidth={1.7} />}
              label="工作台"
              title="工作台"
              ariaLabel="工作台"
              active={workbenchActive}
              current={workbenchActive}
              onClick={() => {
                setOpen(false);
                navigate('/workbench');
              }}
            />
            <ToolItem
              testid="chat-mode-toggle"
              icon={
                intimate ? (
                  <Heart className="h-[19px] w-[19px] fill-current" strokeWidth={1.7} />
                ) : (
                  <MessagesSquare className="h-[19px] w-[19px]" strokeWidth={1.7} />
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
              icon={<Target className="h-[19px] w-[19px]" strokeWidth={1.7} />}
              label="专注"
              title={focus ? '专注中，点击回到日常' : '进入专注模式'}
              ariaLabel={focus ? '专注中，点击回到日常' : '进入专注模式'}
              active={focus}
              accent
              pressed={focus}
              data={{ 'data-focus': focus ? 'focus' : 'daily' }}
              onClick={() => fire('focus')}
            />
          </div>
        </div>

        {/* ── 底部固定区（2026-12-20）：滚动区之外的 footer 段，由 flex 弹性空间撑到最底；
            模型选择 + 设置（设置替代原「我的」固定在侧栏最底下；/me 路由保留） ── */}
        <div
          data-rail-section="bottom"
          className="mt-auto flex w-full shrink-0 flex-col items-center gap-1 border-t border-[var(--cal-line)]/70 px-1 pt-2"
        >
          {/* 模型：原顶栏 ModelPicker 小圆钮 → 抽屉条目（弹窗仍是同一个「模型切换」sheet；开弹窗前先收起抽屉） */}
          {/* ModelPicker 在 features/chat 下（本轮写范围之外），rail 变体里还是旧的 46px / 8.5px 尺寸；
              这里用父级任意变体把同一个按钮的外观对齐到新抽屉（不改它的 props / 交互 / testid）。 */}
          <div className="w-full [&>button:hover]:bg-foreground/[0.045] [&>button:hover]:text-foreground [&>button>span]:text-[11px] [&>button>span]:font-medium [&>button>span]:leading-none [&>button>span]:tracking-[0.04em] [&>button]:h-[50px] [&>button]:gap-[3px] [&>button]:rounded-[14px] [&>button]:text-muted-foreground/65">
            <ModelPicker
              variant="rail"
              stationId={stationId}
              model={model}
              onChange={(sid, m) => setSelected(sid, m)}
              onBeforeOpen={close}
            />
          </div>
          {/* 设置：替代原「我的」固定在抽屉最底部；/settings 时高亮并带 aria-current（尖角指向这里） */}
          <Link
            to="/settings"
            data-testid="rail-settings"
            aria-label="设置"
            aria-current={settingsActive ? 'page' : undefined}
            onClick={close}
            onPointerEnter={() => prefetch('/settings')}
            onTouchStart={() => prefetch('/settings')}
            onFocus={() => prefetch('/settings')}
            className={cn(ITEM_CLS, toneCls(settingsActive))}
          >
            <Settings
              className={cn('transition-all duration-300', settingsActive ? 'h-[22px] w-[22px]' : 'h-[20px] w-[20px]')}
              strokeWidth={settingsActive ? 1.9 : 1.5}
            />
            <span
              data-rail-label=""
              className={cn(
                'text-[11px] font-medium leading-none tracking-[0.04em]',
                settingsActive && 'font-semibold',
              )}
            >
              设置
            </span>
          </Link>
        </div>
      </nav>
    </>
  );
}
