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
  { to: '/home', label: '小屋', en: 'HOME', icon: Home },
  { to: '/tavern', label: 'ST', en: 'TAVERN', icon: Wine },
  { to: '/chat', label: '聊天', en: 'CHAT', icon: MessageSquare },
  { to: '/together', label: '拾光', en: 'MOMENTS', icon: Sparkles },
  { to: '/me', label: '我的', en: 'PROFILE', icon: UserRound },
];

/**
 * 底部导航（2026-12-05 二次精修）
 * 小屋 / ST / 聊天 / 拾光 / 我的，聊天居中并作为默认页。
 *
 * 这一版把「每个图标都在呼吸」收成了：
 * - 一层很薄的玻璃胶囊 + 顶部高光细线
 * - 选中项一块柔和的凹槽底，聊天单独做成居中的圆形主按钮
 * - 只有选中图标做呼吸，未选中保持安静，底部不再显得一直在抖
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
    (to === '/together' && pathname === '/goodnight');
  const activeIndex = Math.max(0, TABS.findIndex((t) => isActive(t.to)));

  return (
    <nav
      data-testid="bottom-nav"
      className="fixed inset-x-0 bottom-0 z-[1100] flex justify-center px-3"
      style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 8px)' }}
    >
      <div className="nav-glass relative flex w-full max-w-md items-center justify-between gap-0.5 overflow-visible rounded-[30px] p-2">
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-white/80 to-transparent dark:via-white/15"
        />
        <span
          aria-hidden
          className="nav-glass-tail"
          style={{ left: `calc(${((activeIndex + 0.5) / TABS.length) * 100}% - 8px)` }}
        />

        {TABS.map((t) => {
          const active = isActive(t.to);
          const isChat = t.to === '/chat';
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
                'group relative flex h-[46px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[19px] transition-colors duration-200 active:scale-95',
                active ? 'text-foreground' : 'text-muted-foreground/55 hover:text-foreground/80',
              )}
            >
              {/* 选中项的凹槽底：比原来的独立光晕更干净 */}
              {active && (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0.5 rounded-[17px] bg-foreground/[0.045] shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:bg-white/[0.065] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
                />
              )}

              {isChat ? (
                <span
                  className={cn(
                    'relative z-10 flex h-[30px] w-[30px] items-center justify-center rounded-full border transition-all duration-300',
                    active
                      ? 'border-transparent bg-foreground text-background shadow-[0_7px_18px_-9px_rgba(0,0,0,0.7)] dark:bg-white dark:text-black'
                      : 'border-[var(--cal-line)] bg-foreground/[0.035] text-current group-hover:bg-foreground/[0.07]',
                  )}
                >
                  <MessageSquare
                    className={cn('h-[15px] w-[15px]', active && 'nav-breathe')}
                    strokeWidth={active ? 2 : 1.6}
                  />
                </span>
              ) : (
                <t.icon
                  className={cn(
                    'relative z-10 h-[18px] w-[18px] transition-transform duration-300 group-hover:-translate-y-px',
                    active && 'nav-breathe text-foreground',
                  )}
                  strokeWidth={active ? 2 : 1.5}
                />
              )}

              <span
                className={cn(
                  'relative z-10 text-[8.5px] tracking-[0.1em]',
                  active ? 'font-semibold text-foreground' : 'text-muted-foreground/55',
                )}
              >
                {t.label}
              </span>
            </NavLink>
          );
        })}
      </div>
    </nav>
  );
}
