import { db } from '../db/client.js';
import { toolCalls } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { getSettingValue, setSetting } from '../routes/settings.js';
import { getBuiltinTool, listBuiltinTools, builtinToolDef } from '../tools/registry.js';
import { runServerTool, listAllMcpTools } from '../mcp/manager.js';
import type { ToolDef } from '../adapters/types.js';
import { TOOL_PRESETS, type ToolPreset } from './toolPresets.js';

/**
 * 统一工具执行 + 权限确认层（阶段 9，MCP 与智能编程共用）。
 * - 内置只读工具（联网读网页/搜索）：默认免确认。
 * - MCP 工具：默认需确认，除非在允许列表，或调用方显式 confirm=true。
 * - 每次执行都落 tool_calls 记录（含延迟与状态）。
 */

const ALLOW_KEY = 'tool.allowList';
const PERM_KEY = 'tool.permissions';
const PRESET_KEY = 'tool.preset';

/** 允许列表（免确认），存 settings，形如 ["builtin:web_fetch", "mcp:<id>:*"] */
export function getAllowList(): string[] {
  return getSettingValue<string[]>(ALLOW_KEY, []);
}

export function addAllow(key: string): void {
  const list = new Set(getAllowList());
  list.add(key);
  setSetting(ALLOW_KEY, [...list]);
}

export function removeAllow(key: string): void {
  setSetting(ALLOW_KEY, getAllowList().filter((k) => k !== key));
}

/**
 * M5（2026-12-18）：工具权限三档。
 * - `auto`：直接执行（模型可自行调用，不再弹确认）
 * - `ask`：先弹确认条，用户点「允许」才执行
 * - `off`：关闭（不暴露给模型；强行调用也会被拒）
 */
export type ToolMode = 'auto' | 'ask' | 'off';
export const TOOL_MODES: readonly ToolMode[] = ['auto', 'ask', 'off'] as const;
const TOOL_KEY_RE = /^(?:(?:builtin|code):[A-Za-z0-9_]+|mcp:[^:]+:.+)$/;

export function isValidToolKey(key: string): boolean {
  return TOOL_KEY_RE.test(key);
}

export function isValidToolMode(mode: unknown): mode is ToolMode {
  return mode === 'auto' || mode === 'ask' || mode === 'off';
}

/** 工具权限键：`builtin:<name>` | `code:<name>` | `mcp:<serverId>:<toolName>` */
export function toolKey(kind: 'builtin' | 'code' | 'mcp', name: string, serverId?: string): string {
  return kind === 'mcp' ? `mcp:${serverId ?? ''}:${name}` : `${kind}:${name}`;
}

/** 读取 `tool.permissions`：只保留合法 key / mode（脏数据一律忽略，不参与权限判断） */
export function getToolPermissions(): Record<string, ToolMode> {
  const raw = getSettingValue<Record<string, unknown> | null>(PERM_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, ToolMode> = {};
  for (const [key, mode] of Object.entries(raw)) {
    if (isValidToolKey(key) && isValidToolMode(mode)) out[key] = mode;
  }
  return out;
}

/** 写一条权限（调用方负责先校验；这里再兜底一次），返回最新全量权限表 */
export function setToolPermission(key: string, mode: ToolMode): Record<string, ToolMode> {
  if (!isValidToolKey(key)) throw new Error(`非法工具权限 key：${key}`);
  if (!isValidToolMode(mode)) throw new Error(`非法工具权限 mode：${String(mode)}`);
  const perms = getToolPermissions();
  perms[key] = mode;
  setSetting(PERM_KEY, perms);
  // M9（2026-12-19）：手动改了任一权限，当前模式预设不再成立，统一标记为自定义。
  setSetting(PRESET_KEY, 'custom');
  return perms;
}

/** 当前模式预设（M9）：读 `tool.preset`，非法/缺省一律视为 `custom`（不改 M5 默认行为）。 */
export type ToolPresetState = ToolPreset | 'custom';

export function getToolPreset(): ToolPresetState {
  const raw = getSettingValue<string | null>(PRESET_KEY, null);
  return raw === 'daily' || raw === 'focus' ? raw : 'custom';
}

/**
 * 应用模式预设（M9）：把该预设的全部 `builtin:*` 显式写入 `tool.permissions`，
 * 保留既有 `code:*` / `mcp:*` 权限键不动；成功后 `tool.preset` 记为该预设。
 * 返回全量 permissions。
 */
export function applyToolPreset(preset: ToolPreset): Record<string, ToolMode> {
  if (preset !== 'daily' && preset !== 'focus') {
    throw new Error(`非法工具预设：${String(preset)}`);
  }
  const modes = TOOL_PRESETS[preset];
  const perms = getToolPermissions();
  for (const [name, mode] of Object.entries(modes)) {
    perms[`builtin:${name}`] = mode;
  }
  setSetting(PERM_KEY, perms);
  setSetting(PRESET_KEY, preset);
  return perms;
}

/** 旧 `tool.allowList` 兼容：key（MCP 含 `mcp:<serverId>:*`）在允许列表即视为 auto */
function allowedByLegacyList(kind: string, name: string, serverId?: string): boolean {
  const list = getAllowList();
  if (kind === 'mcp') {
    return (
      list.includes(`mcp:${serverId ?? ''}:${name}`) ||
      list.includes(`mcp:${serverId ?? ''}:*`)
    );
  }
  return list.includes(`${kind}:${name}`);
}

/**
 * 解析一个工具的当前权限模式（M5）：
 * 1) `tool.permissions` 显式设置优先；
 * 2) 旧 `tool.allowList` 里的 key → auto；
 * 3) 默认：builtin/code 按 requiresConfirm（true→ask，false→auto；builtin 未传时查注册表；
 *    code 未传时保守按 ask），MCP 默认 ask。
 */
export function getToolMode(
  kind: 'builtin' | 'code' | 'mcp',
  name: string,
  serverId?: string,
  requiresConfirm?: boolean,
): ToolMode {
  const key = toolKey(kind, name, serverId);
  const configured = getToolPermissions()[key];
  if (configured) return configured;
  if (allowedByLegacyList(kind, name, serverId)) return 'auto';
  if (kind === 'mcp') return 'ask';
  let need: boolean;
  if (requiresConfirm !== undefined) {
    need = requiresConfirm;
  } else if (kind === 'builtin') {
    const t = getBuiltinTool(name);
    need = t ? t.requiresConfirm : false;
  } else {
    need = true;
  }
  return need ? 'ask' : 'auto';
}

export interface RunToolInput {
  kind: 'builtin' | 'mcp';
  name: string;
  serverId?: string;
  arguments: Record<string, unknown>;
  conversationId?: string | null;
  agentTaskId?: string | null;
  /** 当前剧目票 id（剧目聊天里才有）；供内置工具判断来源（如 invite_ticket 记 sourceTicketId） */
  ticketId?: string | null;
  /** M6（2026-12-19）：当前项目 id（= 活跃 collectionId / 会话已关联的 project_id）；任务卡与产出物归到该项目 */
  projectId?: string | null;
  confirm?: boolean; // 用户已点确认
}

export type RunToolResult =
  | { status: 'ok'; result: string; latencyMs: number; toolCallId: string }
  | { status: 'needs_confirm'; reason: string }
  | { status: 'error'; message: string; latencyMs: number }
  | { status: 'disabled'; message: string };

/** 判断某工具是否需要确认（内置只读工具不需要） */
export function toolRequiresConfirm(kind: string, name: string, serverId?: string): boolean {
  if (kind === 'builtin') {
    const t = getBuiltinTool(name);
    return t ? t.requiresConfirm : false;
  }
  return true; // MCP 默认需确认
}

/** 是否允许免确认直接执行（M5：等价于 getToolMode(...) === 'auto'；旧调用形式仍可用） */
export function isAllowed(
  kind: string,
  name: string,
  serverId?: string,
  requiresConfirm?: boolean,
): boolean {
  const k: 'builtin' | 'code' | 'mcp' = kind === 'builtin' || kind === 'code' ? kind : 'mcp';
  return getToolMode(k, name, serverId, requiresConfirm) === 'auto';
}

async function execBuiltin(
  name: string,
  args: Record<string, unknown>,
  ctx?: { conversationId?: string | null; projectId?: string | null; ticketId?: string | null },
): Promise<string> {
  const t = getBuiltinTool(name);
  if (!t) throw new Error(`未知内置工具：${name}`);
  return t.execute(args, {
    ticketId: ctx?.ticketId ?? null,
    conversationId: ctx?.conversationId ?? null,
    projectId: ctx?.projectId ?? null,
  });
}

export function logToolCall(rec: {
  kind: string;
  serverId?: string | null;
  toolName: string;
  args: Record<string, unknown>;
  result: string | null;
  status: string;
  latencyMs: number;
  conversationId?: string | null;
  agentTaskId?: string | null;
}): void {
  try {
    db.insert(toolCalls)
      .values({
        id: newId(),
        kind: rec.kind,
        serverId: rec.serverId ?? null,
        toolName: rec.toolName,
        arguments: JSON.stringify(rec.args),
        result: rec.result ? rec.result.slice(0, 8000) : null,
        status: rec.status,
        latencyMs: rec.latencyMs,
        conversationId: rec.conversationId ?? null,
        agentTaskId: rec.agentTaskId ?? null,
        createdAt: now(),
        updatedAt: now(),
      })
      .run();
  } catch {
    /* 记录失败不阻断执行 */
  }
}

/** 执行一个工具（权限 → 执行 → 落库）。返回结果或 needs_confirm。 */
export async function runTool(input: RunToolInput): Promise<RunToolResult> {
  const { kind, name, serverId, arguments: args } = input;

  const mode = getToolMode(
    kind,
    name,
    serverId,
    toolRequiresConfirm(kind, name, serverId),
  );
  if (mode === 'off') {
    return { status: 'disabled', message: `工具「${name}」已关闭` };
  }
  if (mode === 'ask' && !input.confirm) {
    return {
      status: 'needs_confirm',
      reason: `工具「${name}」需要确认才能执行`,
    };
  }

  const started = now();
  try {
    let result: string;
    if (kind === 'builtin') {
      result = await execBuiltin(name, args, {
        conversationId: input.conversationId,
        projectId: input.projectId,
        ticketId: input.ticketId,
      });
    } else {
      if (!serverId) throw new Error('MCP 工具缺少 serverId');
      const r = await runServerTool(serverId, name, args);
      result = r.isError ? `错误：${r.content}` : r.content;
    }
    const latencyMs = now() - started;
    const toolCallId = newId();
    logToolCall({
      kind,
      serverId,
      toolName: name,
      args,
      result,
      status: 'success',
      latencyMs,
      conversationId: input.conversationId,
      agentTaskId: input.agentTaskId,
    });
    return { status: 'ok', result, latencyMs, toolCallId };
  } catch (err) {
    const latencyMs = now() - started;
    logToolCall({
      kind,
      serverId,
      toolName: name,
      args,
      result: (err as Error).message,
      status: 'error',
      latencyMs,
      conversationId: input.conversationId,
      agentTaskId: input.agentTaskId,
    });
    return { status: 'error', message: (err as Error).message, latencyMs };
  }
}

/** 把某次工具的文本结果转成给模型的 tool 角色消息内容 */
export function toolResultContent(name: string, output: string): string {
  return `[工具 ${name} 结果]\n${output}`;
}

/**
 * 组装给模型的 tools 定义：内置工具 + 所有启用 MCP 的工具。
 * 返回 { defs, resolve }，其中 resolve(name) 能把模型请求的工具名解析成 RunToolInput。
 */
export async function buildToolContext(): Promise<{
  defs: ToolDef[];
  resolve: (name: string) => RunToolInput | null;
}> {
  const builtin = listBuiltinTools();
  const mcp = await listAllMcpTools();

  const defs: ToolDef[] = builtin.map(builtinToolDef);
  for (const { tool } of mcp) {
    defs.push({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description || `MCP 工具 ${tool.name}`,
        parameters: tool.inputSchema ?? { type: 'object', properties: {} },
      },
    });
  }

  const resolve = (name: string): RunToolInput | null => {
    if (builtin.some((b) => b.name === name)) return { kind: 'builtin', name, arguments: {} };
    const hit = mcp.find((m) => m.tool.name === name);
    if (hit) return { kind: 'mcp', name, serverId: hit.serverId, arguments: {} };
    return null;
  };

  return { defs, resolve };
}
