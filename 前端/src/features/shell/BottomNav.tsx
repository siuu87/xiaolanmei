import { NavLink } from 'react-router-dom';
import { Menu, MessageSquare, Sparkles, Moon, UserRound, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useShellStore } from '@/stores/shellStore';

interface Tab {
  to: string;
  label: string;
  en: string;
  icon: LucideIcon;
}

const TABS: Tab[] = [
  { to: '/chat', label: '聊天', en: 'CHAT', icon: MessageSquare },
  { to: '/together', label: '拾光', en: 'MOMENTS', icon: Sparkles },
  { to: '/goodnight', label: '晚安', en: 'NIGHT', icon: Moon },
  { to: '/me', label: '我', en: 'ME', icon: UserRound },
];

/**
 * 底部导航（2026-11-30）
 *
 * 取代桌面常驻侧栏：左侧只留可滑出的主抽屉，底部是五个入口。
 * 抽屉入口（菜单）放在最左，其余四个是主 Tab。
 */
export function BottomNav() {
  const openDrawer = useShellStore((s) => s.openDrawer);

  return (
    <nav
      data-testid="bottom-nav"
      className="fixed inset-x-0 bottom-0 z-[1100] flex justify-center px-3"
      style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 8px)' }}
    >
      <div className="flex w-full max-w-md items-center justify-around rounded-[22px] border border-cyan-200/12 bg-[#071821]/92 px-1.5 py-1.5 shadow-[0_-10px_40px_-24px_rgba(0,220,255,0.45)] backdrop-blur-xl">
        <button
          type="button"
          onClick={openDrawer}
          aria-label="打开菜单"
          className="flex h-11 w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl text-cyan-100/45 transition active:scale-95 hover:text-cyan-100/80"
        >
          <Menu className="h-[17px] w-[17px]" />
          <span className="text-[8px] tracking-[0.06em]">菜单</span>
        </button>

        {TABS.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.to === '/chat'}
            className={({ isActive }) =>
              cn(
                'relative flex h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl transition active:scale-95',
                isActive ? 'text-cyan-100' : 'text-cyan-100/42 hover:text-cyan-100/70',
              )
            }
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <span className="absolute inset-x-2 top-0 h-px rounded-full bg-cyan-200/70" aria-hidden />
                )}
                <t.icon className={cn('h-[17px] w-[17px]', isActive && 'drop-shadow-[0_0_8px_rgba(120,230,255,0.45)]')} />
                <span className="text-[8.5px] tracking-[0.08em]">{t.label}</span>
              </>
            )}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
