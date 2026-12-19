import type { FastifyInstance } from 'fastify';
import { and, desc, gte, isNull, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { toolCalls } from '../db/schema.js';
import { listBuiltinTools } from '../tools/registry.js';
import { listAllMcpTools } from '../mcp/manager.js';
import { listCodeTools } from '../agent/codeTools.js';
import {
  runTool,
  getAllowList,
  addAllow,
  removeAllow,
  getToolMode,
  getToolPermissions,
  setToolPermission,
  getToolPreset,
  applyToolPreset,
  isValidToolKey,
  isValidToolMode,
  type ToolMode,
} from '../services/toolRunner.js';
import { TOOL_PRESETS } from '../services/toolPresets.js';

/**
 * 工具路由（阶段 9；M5 能力中心）：工具清单 / 执行 / 调用记录 / 权限三档。
 * 执行统一走 toolRunner（权限 + 记录）；权限按 auto / ask / off 三档存 `tool.permissions`，
 * 旧 `tool.allowList` 仍兼容（在允许列表里 → 视为 auto）。
 */

interface McpToolRow {
  kind: 'mcp';
  name: string;
  description: string;
  requiresConfirm: boolean;
  mode: ToolMode;
  defaultMode: ToolMode;
  serverId: string;
  serverName: string;
}

/** 探测已启用 MCP 工具（失败时按空列表处理，不阻断 /tools、/tools/center） */
async function mcpToolRows(): Promise<McpToolRow[]> {
  try {
    return (await listAllMcpTools()).map(({ serverId, serverName, tool }) => ({
      kind: 'mcp' as const,
      name: tool.name,
      description: tool.description,
      requiresConfirm: true,
      mode: getToolMode('mcp', tool.name, serverId, true),
      defaultMode: 'ask' as const,
      serverId,
      serverName,
    }));
  } catch {
    return [];
  }
}

/* ------------------------------ 日期 / 摘要工具（本地时区） ------------------------------ */

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 毫秒时间戳 → 本地时区 YYYY-MM-DD */
function localDateStr(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 解析 date 参数：`today` 或合法的 YYYY-MM-DD（含真实日历校验，如 2026-02-31 非法） */
function parseDateParam(raw: string): string | null {
  if (raw === 'today') return localDateStr(Date.now());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 0, 0, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return raw;
}

/** 某本地日期 [00:00, 次日 00:00) 的毫秒区间 */
function dayRange(dateStr: string): { start: number; end: number } {
  const [y, m, d] = dateStr.split('-').map(Number);
  return {
    start: new Date(y, m - 1, d, 0, 0, 0, 0).getTime(),
    end: new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime(),
  };
}

interface SummaryRow {
  kind: string;
  toolName: string;
  status: string;
}

function buildSummary(rows: SummaryRow[], date: string) {
  let success = 0;
  let error = 0;
  const byToolMap = new Map<
    string,
    { toolName: string; kind: string; count: number; success: number; error: number }
  >();
  for (const r of rows) {
    if (r.status === 'success') success += 1;
    else if (r.status === 'error') error += 1;
    const k = `${r.kind}\u0000${r.toolName}`;
    const item = byToolMap.get(k) ?? {
      toolName: r.toolName,
      kind: r.kind,
      count: 0,
      success: 0,
      error: 0,
    };
    item.count += 1;
    if (r.status === 'success') item.success += 1;
    else if (r.status === 'error') item.error += 1;
    byToolMap.set(k, item);
  }
  const byTool = [...byToolMap.values()].sort(
    (a, b) => b.count - a.count || a.toolName.localeCompare(b.toolName),
  );
  return { date, total: rows.length, success, error, byTool };
}

export async function toolRoutes(app: FastifyInstance): Promise<void> {
  // 可用工具清单：内置 + 已启用 MCP（MCP 实时探测；McpPage 依赖该形状，勿破坏）
  app.get('/tools', async () => {
    const builtin = listBuiltinTools().map((t) => {
      const mode = getToolMode('builtin', t.name, undefined, t.requiresConfirm);
      return {
        kind: 'builtin' as const,
        name: t.name,
        description: t.description,
        requiresConfirm: t.requiresConfirm,
        allowed: mode === 'auto',
        mode,
        defaultMode: (t.requiresConfirm ? 'ask' : 'auto') as ToolMode,
        serverId: null,
      };
    });
    const mcp = (await mcpToolRows()).map((m) => ({ ...m, allowed: m.mode === 'auto' }));
    return { tools: [...builtin, ...mcp] };
  });

  // 能力中心清单：内置 → 编程(code) → MCP，带权限模式与全量 permissions
  app.get('/tools/center', async () => {
    const builtin = listBuiltinTools().map((t) => {
      const defaultMode: ToolMode = t.requiresConfirm ? 'ask' : 'auto';
      return {
        kind: 'builtin' as const,
        name: t.name,
        description: t.description,
        requiresConfirm: t.requiresConfirm,
        mode: getToolMode('builtin', t.name, undefined, t.requiresConfirm),
        defaultMode,
        serverId: null,
      };
    });
    const code = listCodeTools().map((t) => {
      const defaultMode: ToolMode = t.requiresConfirm ? 'ask' : 'auto';
      return {
        kind: 'code' as const,
        name: t.name,
        description: t.description,
        requiresConfirm: t.requiresConfirm,
        mode: getToolMode('code', t.name, undefined, t.requiresConfirm),
        defaultMode,
        serverId: null,
      };
    });
    const mcp = await mcpToolRows();
    return {
      tools: [...builtin, ...code, ...mcp],
      permissions: getToolPermissions(),
      // M9（2026-12-19）：当前模式预设 + 两套预设定义（键为内置工具名，不含 builtin: 前缀）
      preset: getToolPreset(),
      presets: { daily: TOOL_PRESETS.daily, focus: TOOL_PRESETS.focus },
    };
  });

  // 执行一个工具（body 可带 serverId 表示 MCP 工具；confirm=true 表示用户已确认）
  app.post('/tools/run', async (req, reply) => {
    const body = (req.body ?? {}) as {
      name?: string;
      arguments?: Record<string, unknown>;
      serverId?: string;
      conversationId?: string;
      agentTaskId?: string;
      confirm?: boolean;
    };
    const name = (body.name ?? '').trim();
    if (!name) {
      reply.code(400).send({ code: 'invalid_request', message: '缺少工具名' });
      return;
    }
    const kind = body.serverId ? 'mcp' : 'builtin';
    const res = await runTool({
      kind,
      name,
      serverId: body.serverId,
      arguments: body.arguments ?? {},
      conversationId: body.conversationId ?? null,
      agentTaskId: body.agentTaskId ?? null,
      confirm: body.confirm === true,
    });
    if (res.status === 'disabled') {
      reply.code(403).send({ code: 'tool_disabled', message: res.message });
      return;
    }
    if (res.status === 'needs_confirm') {
      reply.code(409).send({ code: 'needs_confirm', message: res.reason });
      return;
    }
    if (res.status === 'error') {
      reply.code(500).send({ code: 'tool_error', message: res.message });
      return;
    }
    return { ok: true, result: res.result, latencyMs: res.latencyMs };
  });

  // 调用记录（默认最近 50 条）+ 当日摘要；给 date 时 calls 按该本地日过滤
  app.get('/tool-calls', async (req, reply) => {
    const q = (req.query ?? {}) as { date?: string; limit?: string };
    const rawDate = typeof q.date === 'string' ? q.date.trim() : '';
    let dateStr: string;
    if (rawDate) {
      const parsed = parseDateParam(rawDate);
      if (!parsed) {
        reply.code(400).send({ code: 'invalid_request', message: 'date 需为 YYYY-MM-DD 或 today' });
        return;
      }
      dateStr = parsed;
    } else {
      dateStr = localDateStr(Date.now());
    }
    const { start, end } = dayRange(dateStr);
    const rawLimit = typeof q.limit === 'string' && q.limit.trim() !== '' ? Number(q.limit) : NaN;
    const limit = Number.isFinite(rawLimit)
      ? Math.min(200, Math.max(1, Math.trunc(rawLimit)))
      : 50;

    // summary 固定统计「date 参数或今天」的当天全部调用，不受 limit 影响
    const summaryRows = db
      .select({ kind: toolCalls.kind, toolName: toolCalls.toolName, status: toolCalls.status })
      .from(toolCalls)
      .where(
        and(
          isNull(toolCalls.deletedAt),
          gte(toolCalls.createdAt, start),
          lt(toolCalls.createdAt, end),
        ),
      )
      .all();

    let calls;
    if (rawDate) {
      calls = db
        .select()
        .from(toolCalls)
        .where(
          and(
            isNull(toolCalls.deletedAt),
            gte(toolCalls.createdAt, start),
            lt(toolCalls.createdAt, end),
          ),
        )
        .orderBy(desc(toolCalls.createdAt))
        .limit(limit)
        .all();
    } else {
      // 不给 date：保持旧行为（全局最近 limit 条，deletedAt==null）
      calls = db
        .select()
        .from(toolCalls)
        .orderBy(desc(toolCalls.createdAt))
        .limit(limit)
        .all()
        .filter((r) => r.deletedAt == null);
    }
    return { calls, summary: buildSummary(summaryRows, dateStr) };
  });

  // 权限三档（M5）：PUT { key, mode } → { permissions, preset }；非法 key/mode → 400
  app.put('/tools/permissions', async (req, reply) => {
    const body = (req.body ?? {}) as { key?: string; mode?: string };
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!isValidToolKey(key)) {
      reply.code(400).send({
        code: 'invalid_request',
        message: 'key 不合法：应为 builtin:<工具名>、code:<工具名> 或 mcp:<serverId>:<工具名>',
      });
      return;
    }
    // builtin: 前缀还须是当前真实存在的内置工具（2026-12-19：避免给不存在工具写死权限，QA A.2）
    if (key.startsWith('builtin:')) {
      const name = key.slice('builtin:'.length);
      if (!listBuiltinTools().some((t) => t.name === name)) {
        reply.code(400).send({ code: 'invalid_request', message: `key 不合法：未知的内置工具 ${name}` });
        return;
      }
    }
    if (!isValidToolMode(body.mode)) {
      reply.code(400).send({ code: 'invalid_request', message: 'mode 只能是 auto / ask / off' });
      return;
    }
    // M9：手动改任一权限后预设即失效，返回 preset:'custom'（旧字段 permissions 不变）
    return { permissions: setToolPermission(key, body.mode), preset: 'custom' as const };
  });

  // 模式预设（M9）：POST { preset } → { preset, permissions }；非法 preset → 400
  // 只批量写 builtin:* 权限并记录 tool.preset，保留既有 code:* / mcp:* 权限键不动。
  app.post('/tools/presets/apply', async (req, reply) => {
    const body = (req.body ?? {}) as { preset?: unknown };
    const preset = typeof body.preset === 'string' ? body.preset.trim() : '';
    if (preset !== 'daily' && preset !== 'focus') {
      reply.code(400).send({ code: 'invalid_request', message: 'preset 只能是 daily 或 focus' });
      return;
    }
    const permissions = applyToolPreset(preset);
    return { preset, permissions };
  });

  // 旧允许列表（免确认清单）：保留兼容；chat/run 现在优先看 tool.permissions
  app.get('/tool-permissions', async () => ({ allowList: getAllowList() }));

  app.post('/tool-permissions', async (req, reply) => {
    const body = (req.body ?? {}) as { key?: string; remove?: boolean };
    const key = (body.key ?? '').trim();
    if (!key) {
      reply.code(400).send({ code: 'invalid_request', message: '缺少 key' });
      return;
    }
    if (body.remove) removeAllow(key);
    else addAllow(key);
    return { allowList: getAllowList() };
  });
}
