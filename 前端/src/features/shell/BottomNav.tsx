import { NavLink } from 'react-router-dom';
import { Home, MessageSquare, Sparkles, Moon, UserRound, type LucideIcon } from 'lucide-react';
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
  { to: '/together', label: '拾光', en: 'MOMENTS', icon: Sparkles },
  { to: '/goodnight', label: '晚安', en: 'MIDNIGHT', icon: Moon },
  { to: '/me', label: '我的', en: 'PROFILE', icon: UserRound },
];

/**
 * 底部导航（2026-11-30）
 *
 * 固定五个主入口：聊天 / 首页 / 拾光 / 晚安 / 我的。
 * 毛玻璃 + 极简图标；安全区单独处理。
 */
export function BottomNav() {
  return (
    <nav
      data-testid="bottom-nav"
      className="fixed inset-x-0 bottom-0 z-[1100] flex justify-center px-3"
      style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 8px)' }}
    >
      <div className="flex w-full max-w-md items-center justify-around rounded-[22px] border border-[var(--cal-line)] bg-[var(--cal-panel)] px-1.5 py-1.5 shadow-[0_-10px_40px_-24px_rgba(0,0,0,0.25)] backdrop-blur-xl dark:shadow-[0_-10px_40px_-24px_rgba(0,220,255,0.45)]">
        {TABS.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.to === '/chat'}
            className={({ isActive }) =>
              cn(
                'relative flex h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl transition active:scale-95',
                isActive ? 'text-[var(--cal-ink)]' : 'text-[var(--cal-muted)] hover:text-[var(--cal-ink)]',
              )
            }
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <span className="absolute inset-x-2 top-0 h-px rounded-full bg-[var(--cal-accent)]" aria-hidden />
                )}
                <t.icon className={cn('h-[17px] w-[17px]', isActive && 'text-[var(--cal-accent)]')} />
                <span className="text-[8.5px] tracking-[0.08em]">{t.label}</span>
              </>
            )}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
