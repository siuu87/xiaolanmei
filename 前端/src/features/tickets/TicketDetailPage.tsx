/**
 * 票夹里的单张票 → 夜航船 v4 起统一走 TicketInner（与邀请页共用）。
 * 保留这个文件与导出名，只为兼容旧路由/旧链接；页面本身由 TicketInner 渲染。
 */
import { TicketInner } from './TicketInner';

export function TicketDetailPage() {
  return <TicketInner />;
}

export default TicketDetailPage;
