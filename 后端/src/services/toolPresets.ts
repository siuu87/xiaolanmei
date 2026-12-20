import type { ToolMode } from './toolRunner.js';

/**
 * 模式预设（M9，2026-12-19）：日常 / 专注两套内置工具权限组合。
 *
 * - 键是**内置工具名**（不含 `builtin:` 前缀），与 `listBuiltinTools()` 的名字一一对应；
 *   单测会断言两个预设的 key 集合 == 当前内置工具集合，防止增删工具后漏配。
 * - 应用预设 = 把 38 个 `builtin:*` 显式写进 `tool.permissions`，不动既有 `code:*` / `mcp:*`。
 * - 只影响权限表，不改变 `getToolMode` 的默认判定逻辑；未应用过预设的库仍是 `custom`。
 * - 本文件只做数据定义（仅 type 依赖 toolRunner，避免运行时循环依赖）。
 */
export type ToolPreset = 'daily' | 'focus';

export const TOOL_PRESET_NAMES: readonly ToolPreset[] = ['daily', 'focus'] as const;

function buildPreset(auto: readonly string[], ask: readonly string[], off: readonly string[]): Record<string, ToolMode> {
  const out: Record<string, ToolMode> = {};
  for (const name of auto) out[name] = 'auto';
  for (const name of ask) out[name] = 'ask';
  for (const name of off) out[name] = 'off';
  return out;
}

export const TOOL_PRESETS: Record<ToolPreset, Record<string, ToolMode>> = {
  // 日常预设：陪伴/生活为主，工作与手机控制关；记忆增删/改界面保持先问我。
  daily: buildPreset(
    [
      'save_courses',
      'memo_add',
      'memo_organize',
      'wishlist_add',
      'todo_add',
      'open_source_add',
      'open_source_refresh',
      'set_partner_remark',
      'incoming_call',
      'invite_ticket',
      'revise_invitation',
      'withdraw_invitation',
      'send_gift',
      'assign_task',
      'create_game',
      'list_games',
    ],
    ['memo_update', 'memo_delete', 'adjust_ui'],
    [
      'web_fetch',
      'web_search',
      'task_create',
      'task_step',
      'task_finish',
      'artifact_save',
      'read_todos',
      'read_schedule',
      'read_diaries',
      'read_projects',
      'phone_ui_tree',
      'phone_screenshot',
      'phone_tap',
      'phone_swipe',
      'phone_input',
      'phone_open_app',
      'phone_home',
      'phone_back',
      'phone_scroll',
    ],
  ),
  // 专注预设：做事/检索/任务为主，主动生活类与手机控制关；记忆增删/改界面保持先问我。
  // 2026-12-20：开源汇总的添加/检查（open_source_add / open_source_refresh）在专注里也放行，
  // 这样从电脑/手机上让 AI 直接加 GitHub 项目、查更新，两套预设下都能进「工作台 → 开源」汇总。
  focus: buildPreset(
    [
      'web_fetch',
      'web_search',
      'save_courses',
      'memo_add',
      'memo_organize',
      'todo_add',
      'open_source_add',
      'open_source_refresh',
      'task_create',
      'task_step',
      'task_finish',
      'artifact_save',
      'read_todos',
      'read_schedule',
      'read_diaries',
      'read_projects',
    ],
    ['memo_update', 'memo_delete', 'adjust_ui'],
    [
      'wishlist_add',
      'set_partner_remark',
      'incoming_call',
      'invite_ticket',
      'revise_invitation',
      'withdraw_invitation',
      'send_gift',
      'assign_task',
      'create_game',
      'list_games',
      'phone_ui_tree',
      'phone_screenshot',
      'phone_tap',
      'phone_swipe',
      'phone_input',
      'phone_open_app',
      'phone_home',
      'phone_back',
      'phone_scroll',
    ],
  ),
};
