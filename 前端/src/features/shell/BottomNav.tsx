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
 * 底部导航（2026-12-02）
 * 小屋 / ST / 聊天 / 拾光 / 我的。
 * 聊天在正中间并作为默认页；晚安并入拾光（滚轮最后一项）。
 *
 * 手指按下 / 鼠标移入 / 键盘聚焦时预取目标页，点开时不再等懒加载 chunk。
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

  return (
    <nav
      data-testid="bottom-nav"
      className="fixed inset-x-0 bottom-0 z-[1100] flex justify-center px-3"
      style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 8px)' }}
    >
      <div className="flex w-full max-w-md items-center justify-around rounded-[26px] border border-[var(--cal-line)] bg-[var(--cal-panel)] px-1.5 py-1.5 shadow-[0_-16px_44px_-30px_rgba(0,0,0,0.32)] backdrop-blur-2xl">
        {TABS.map((t, i) => {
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
                'relative flex h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl transition duration-200 active:scale-95',
                active ? 'text-foreground' : 'text-muted-foreground/55 hover:text-foreground/80',
              )}
            >
              {active && (
                <span
                  aria-hidden
                  className="nav-halo pointer-events-none absolute inset-x-3 top-1 h-7 rounded-full bg-foreground/[0.055] blur-md dark:bg-white/[0.07]"
                />
              )}
              <t.icon
                className={cn(
                  'nav-breathe relative z-10 h-[17px] w-[17px]',
                  isChat && 'h-[18px] w-[18px] rounded-full p-[5px] ring-1 ring-foreground/10',
                  isChat && !active && 'bg-foreground/[0.06] dark:bg-white/[0.08]',
                  isChat && active && 'bg-foreground text-background ring-foreground dark:bg-white dark:text-black',
                  active ? (!isChat && 'text-foreground') : 'text-current',
                )}
                style={{ animationDelay: `${i * 0.28}s` }}
                strokeWidth={active ? 2 : 1.5}
              />
              <span
                className={cn(
                  'relative z-10 text-[8.5px] tracking-[0.08em]',
                  active && 'font-semibold',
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
