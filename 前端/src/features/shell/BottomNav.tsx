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
  { to: '/chat', label: '聊天', en: 'CHAT', icon: MessageSquare },
  { to: '/home', label: '首页', en: 'HOME', icon: Home },
  { to: '/tavern', label: 'ST', en: 'TAVERN', icon: Wine },
  { to: '/together', label: '拾光', en: 'MOMENTS', icon: Sparkles },
  { to: '/me', label: '我的', en: 'PROFILE', icon: UserRound },
];

/**
 * 底部导航（2026-12-01）
 * 聊天 / 首页 / ST / 拾光 / 我的。
 * 晚安并入拾光（拾光滚轮里进入），所以空出的位置给 ST。
 */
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
        {TABS.map((t) => {
          const active = isActive(t.to);
          return (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.to === '/chat'}
              aria-label={t.label}
              className={cn(
                'relative flex h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl transition duration-200 active:scale-95',
                active ? 'text-foreground' : 'text-muted-foreground/55 hover:text-foreground/80',
              )}
            >
              <t.icon
                className={cn('h-[17px] w-[17px]', active ? 'text-foreground' : 'text-current')}
                strokeWidth={active ? 2 : 1.5}
              />
              <span className={cn('text-[8.5px] tracking-[0.08em]', active && 'font-semibold')}>{t.label}</span>
            </NavLink>
          );
        })}
      </div>
    </nav>
  );
}
