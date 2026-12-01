import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface IOSSettingItemProps {
  icon?: ReactNode;
  iconBg?: string;
  title: string;
  subtitle?: string;
  value?: string;
  trailing?: ReactNode;
  onClick?: () => void;
  destructive?: boolean;
  showChevron?: boolean;
}

/**
 * iOS 设置条目：左侧彩色圆角图标 + 主标题（可带副标题）+ 右侧 value / trailing / chevron。
 * 点击态用 active:bg 表现；destructive 让标题变红。
 */
export function IOSSettingItem({
  icon,
  iconBg,
  title,
  subtitle,
  value,
  trailing,
  onClick,
  destructive,
  showChevron,
}: IOSSettingItemProps) {
  /**
   * 整行都是点击区（包括右侧的 value / 箭头 / 内边距）。
   * trailing 里的 IOSSwitch 自己会 stopPropagation，点开关不会连带打开这一行。
   */
  return (
    <div
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={(e) => {
        if (!onClick) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      className={cn(
        'flex w-full items-center gap-3 px-4 py-3 text-left transition outline-none',
        onClick ? 'cursor-pointer active:bg-muted focus-visible:bg-muted' : 'cursor-default',
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3 text-left">
        {icon && (
          <span
            className={cn(
              'jp-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-primary-foreground',
              iconBg ?? 'bg-gray-400',
            )}
          >
            {icon}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              'block text-[16px] leading-tight',
              destructive ? 'text-red-500' : 'text-foreground',
            )}
          >
            {title}
          </span>
          {subtitle && (
            <span className="mt-0.5 block text-[13px] text-muted-foreground">
              {subtitle}
            </span>
          )}
        </span>
      </div>
      {value && <span className="shrink-0 text-[16px] text-muted-foreground">{value}</span>}
      {trailing && (
        <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
          {trailing}
        </div>
      )}
      {showChevron && !trailing && (
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      )}
    </div>
  );
}
