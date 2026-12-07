import { NavLink, useLocation } from 'react-router-dom';
import { Home, MessageSquare, Sparkles, UserRound, Wine, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

interface Tab {
  to: string;
  label: string;
  en: string;
  icon: LucideIcon;
}

const TABS: Tab[] = [
  { to: '/tavern', label: 'ST', en: 'TAVERN', icon: Wine },
  { to: '/home', label: '小屋', en: 'HOME', icon: Home },
  { to: '/chat', label: '聊天', en: 'CHAT', icon: MessageSquare },
  { to: '/together', label: '拾光', en: 'MOMENTS', icon: Sparkles },
  { to: '/me', label: '我的', en: 'PROFILE', icon: UserRound },
];

/**
 * 底部导航（2026-12-08 和页面连成一体）
 *
 * 不再是浮在页面上的玻璃胶囊：它是根布局里的正常一块，页面高度自动缩到
 * 导航上方，滚动内容不会钻到导航下面。顶边是一整条细线，当前 tab 的位置
 * 有一个从页面垂下来的反尖角，尖端指着当前图标；切页时尖角平移过去。
 */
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

export function BottomNav() {
  const { pathname } = useLocation();
  const isActive = (to: string) =>
    pathname === to ||
    (to !== '/chat' && pathname.startsWith(`${to}/`)) ||
    (to === '/together' &&
      (pathname === '/goodnight' || pathname === '/notes' || pathname === '/gifts'));

  const activeIndex = TABS.findIndex((t) => isActive(t.to));
  const peakLeft = activeIndex >= 0
    ? `calc(${((activeIndex + 0.5) / TABS.length) * 100}% - 21px)`
    : '50%';

  return (
    <nav
      data-testid="bottom-nav"
      className="relative z-[1100] w-full shrink-0 bg-[var(--cal-panel)]"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <div className="relative h-[64px] w-full border-t border-[var(--cal-line)]/80">
        {activeIndex >= 0 && (
          <svg
            aria-hidden
            width="42"
            height="14"
            viewBox="0 0 42 14"
            className="pointer-events-none absolute top-0 z-20 -translate-y-px transition-[left] duration-300 ease-out"
            style={{ left: peakLeft }}
            data-testid="nav-page-peak"
          >
            <path d="M0 0 H42 L21 14 Z" fill="var(--cal-bg)" />
            <path
              d="M0.5 0 L21 13.5 L41.5 0"
              fill="none"
              stroke="var(--cal-line)"
              strokeWidth="1"
              strokeLinejoin="round"
            />
          </svg>
        )}

        <div className="grid h-full grid-cols-5 items-stretch">
          {TABS.map((t) => {
            const active = isActive(t.to);
            return (
              <NavLink
                key={t.to}
                to={t.to}
                end={t.to === '/chat'}
                aria-label={t.label}
                onPointerEnter={() => prefetch(t.to)}
                onTouchStart={() => prefetch(t.to)}
                onFocus={() => prefetch(t.to)}
                className={cn(
                  'group relative z-10 flex min-w-0 flex-col items-center justify-start pt-4 pb-1.5 transition-colors duration-200 active:scale-95',
                  active ? 'text-foreground' : 'text-muted-foreground/55 hover:text-foreground/80',
                )}
              >
                <t.icon
                  className={cn(
                    'relative z-10 transition-all duration-300',
                    active
                      ? 'h-[21px] w-[21px] -translate-y-[1px]'
                      : 'h-[18px] w-[18px] group-hover:-translate-y-px',
                  )}
                  strokeWidth={active ? 1.9 : 1.5}
                />
                <span
                  className={cn(
                    'relative z-10 mt-1 text-[8.5px] tracking-[0.1em]',
                    active ? 'font-semibold text-foreground' : 'text-muted-foreground/55',
                  )}
                >
                  {t.label}
                </span>
              </NavLink>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
