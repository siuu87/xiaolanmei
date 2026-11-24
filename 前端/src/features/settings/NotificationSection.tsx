/**
 * 手机系统通知 / 安装到主屏幕（2026-11-23）。
 *
 * 设置页里的一块，常驻，随时开关。真正的推送由后端 pushService 发，点亮屏也收得到。
 * （聊天页顶部的一次性安装引导条已按用户要求移除，2026-11-24。）
 */
import { useEffect, useState } from 'react';
import { Bell, BellOff, Download } from 'lucide-react';
import { IOSSettingGroup } from '@/components/ios/IOSSettingGroup';
import { IOSSettingItem } from '@/components/ios/IOSSettingItem';
import {
  checkNotifyState,
  disableNotifications,
  enableNotifications,
  getNotifyState,
  isIos,
  type NotifyState,
} from '@/lib/notifications';

export function NotificationSection() {
  const [state, setState] = useState<NotifyState>(getNotifyState);
  const [busy, setBusy] = useState(false);
  const [tip, setTip] = useState('');

  useEffect(() => {
    void checkNotifyState().then(setState);
  }, []);

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    setTip('');
    const r = state.subscribed ? await disableNotifications() : await enableNotifications();
    setTip(r.message);
    setState(await checkNotifyState());
    setBusy(false);
  };

  return (
    <IOSSettingGroup title="手机通知">
      <IOSSettingItem
        icon={state.subscribed ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
        iconBg={state.subscribed ? 'bg-emerald-400' : 'bg-slate-400'}
        title={state.subscribed ? '系统通知已开启' : '开启系统通知'}
        subtitle={
          state.supported
            ? state.standalone
              ? '来电、礼物、任务会弹在手机上'
              : '建议先「添加到主屏幕」再开启'
            : '当前浏览器不支持，请用手机 Chrome / Safari'
        }
        value={busy ? '处理中…' : undefined}
        showChevron={state.supported}
        onClick={state.supported ? toggle : undefined}
      />
      {!state.standalone && (
        <IOSSettingItem
          icon={<Download className="h-4 w-4" />}
          iconBg="bg-violet-400"
          title="装成手机软件"
          subtitle={isIos() ? 'Safari 分享 → 添加到主屏幕' : '浏览器菜单 → 添加到主屏幕 / 安装应用'}
          showChevron
          onClick={() => setTip(isIos() ? '点底部「分享」按钮 → 往下找「添加到主屏幕」→ 完成。' : '点浏览器右上角菜单 → 「添加到主屏幕」或「安装应用」。')}
        />
      )}
      {tip && <p className="px-4 py-2 text-[12px] leading-relaxed text-muted-foreground">{tip}</p>}
    </IOSSettingGroup>
  );
}
