/**
 * 待回应的邀请（AI 递来的票）→ 夜航船 v4 起统一走 TicketInner。
 * 保留这个文件与导出名，只为兼容旧路由/旧链接；页面本身由 TicketInner 渲染
 * （`/tickets/invitations/:id` 与 `/tickets/:id` 共用）。
 */
import { TicketInner } from './TicketInner';

export function TicketInvitationPage() {
  return <TicketInner />;
}

export default TicketInvitationPage;
