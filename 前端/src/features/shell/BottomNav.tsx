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
 * 底部导航（2026-12-07 参考泡泡导航重做）
 * 中间聊天键是浮在栏外的圆形主按钮，栏面用一圈 page 色“吃掉”按钮周围，
 * 形成参考图那种内凹的托口；左右四栏保持图标 + 文字。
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

  return (
    <nav
      data-testid="bottom-nav"
      className="fixed inset-x-0 bottom-0 z-[1100] flex justify-center px-3"
      style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 8px)' }}
    >
      <div className="nav-glass relative mx-auto h-[62px] w-full max-w-md rounded-[27px]">
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-12 top-0 h-px bg-gradient-to-r from-transparent via-white/80 to-transparent dark:via-white/15"
        />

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
                  'group relative flex min-w-0 flex-col items-center justify-end pb-2 transition-colors duration-200 active:scale-95',
                  active ? 'text-foreground' : 'text-muted-foreground/55 hover:text-foreground/80',
                )}
              >
                {active ? (
                  <span
                    className="nav-active-bubble"
                    data-testid={t.to === '/chat' ? 'nav-chat-center' : undefined}
                  >
                    <t.icon
                      className="nav-breathe h-[21px] w-[21px]"
                      strokeWidth={1.9}
                    />
                  </span>
                ) : (
                  <t.icon
                    className="relative z-10 mb-1 h-[18px] w-[18px] transition-transform duration-300 group-hover:-translate-y-px"
                    strokeWidth={1.5}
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
      </div>
    </nav>
  );
}
