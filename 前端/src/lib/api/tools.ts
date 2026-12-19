/**
 * M5 工具中心 API（工作台「能力与权限」用）。
 *
 * 后端接口（M5-BE，见 `后端/src/routes/tools.ts`）：
 * - GET  /api/tools/center              → { tools: ToolCenterItem[], permissions: Record<key, mode>, preset, presets }
 * - PUT  /api/tools/permissions         → { key, mode } → { permissions, preset: 'custom' }
 * - POST /api/tools/presets/apply       → { preset } → { preset, permissions }
 * - GET  /api/tool-calls?date=today&limit=50 → { calls, summary }
 *
 * `mode` 三档：auto（自动执行）/ ask（先问我，执行前走确认条）/ off（关闭，模型看不到）。
 * 权限 key 与后端一致：builtin/编程工具是 `<kind>:<name>`，MCP 工具是 `mcp:<serverId>:<name>`。
 */
import { request } from './conversations';
import type { ToolCallDTO } from './mcp';

export type ToolMode = 'auto' | 'ask' | 'off';
export type ToolKind = 'builtin' | 'code' | 'mcp';
/** M9：模式预设（日常 / 专注）；用户手动改任一权限后变为 custom */
export type ToolPreset = 'daily' | 'focus';

export interface ToolCenterItem {
  kind: ToolKind;
  name: string;
  description: string;
  requiresConfirm: boolean;
  /** 当前生效档位（有显式权限用显式值，否则是 defaultMode） */
  mode: ToolMode;
  /** 没显式设置时的默认档位（requiresConfirm → ask，否则 auto） */
  defaultMode: ToolMode;
  /** MCP 工具所属服务器；非 MCP 为 null */
  serverId: string | null;
  serverName?: string;
}

export interface ToolsCenterDTO {
  tools: ToolCenterItem[];
  permissions: Record<string, ToolMode>;
  /** M9：当前匹配的预设；手动改过权限后为 'custom'（旧后端缺省时前端兜底为 'custom'） */
  preset: ToolPreset | 'custom';
  /** M9：两套预设的权限表（日常 / 专注） */
  presets: Record<ToolPreset, Record<string, ToolMode>>;
}

export interface ToolCallByTool {
  toolName: string;
  kind: string;
  count: number;
  success: number;
  error: number;
}

export interface ToolCallSummary {
  date: string;
  total: number;
  success: number;
  error: number;
  byTool: ToolCallByTool[];
}

export interface ToolCallsDTO {
  calls: ToolCallDTO[];
  summary: ToolCallSummary;
}

/** 权限 key：与后端同一规则（MCP 带 serverId，其余 kind:name） */
export function toolKeyOf(
  item: Pick<ToolCenterItem, 'kind' | 'name' | 'serverId'>,
): string {
  if (item.kind === 'mcp') return `mcp:${item.serverId ?? ''}:${item.name}`;
  return `${item.kind}:${item.name}`;
}

export const getToolsCenter = () => request<ToolsCenterDTO>('/api/tools/center');

export const setToolPermission = (key: string, mode: ToolMode) =>
  request<{ permissions: Record<string, ToolMode>; preset?: 'custom' }>('/api/tools/permissions', {
    method: 'PUT',
    body: JSON.stringify({ key, mode }),
  });

/** M9：一键应用模式预设（日常 / 专注）→ 后端批量写权限并返回最新 permissions + preset */
export const applyToolPreset = (preset: ToolPreset) =>
  request<{ preset: ToolPreset | 'custom'; permissions: Record<string, ToolMode> }>(
    '/api/tools/presets/apply',
    {
      method: 'POST',
      body: JSON.stringify({ preset }),
    },
  );

export function getToolCalls(opts: { date?: string; limit?: number } = {}): Promise<ToolCallsDTO> {
  const date = opts.date ?? 'today';
  const limit = opts.limit ?? 50;
  const q = new URLSearchParams({ date, limit: String(limit) });
  return request<ToolCallsDTO>(`/api/tool-calls?${q.toString()}`);
}
