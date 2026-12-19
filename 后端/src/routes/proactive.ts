import type { FastifyInstance } from 'fastify';
import {
  clearMute,
  getMuteUntil,
  getProactiveControls,
  getQuietWindowRaw,
  getTicketMuteUntil,
  isMuted,
  isTicketMuted,
  listProactiveEvents,
  markProactiveEventsRead,
  quietLabel,
  setProactiveControls,
  type ProactiveControls,
} from '../services/proactive.js';

/**
 * M8（2026-12-19）：主动纪律面板路由（契约 §4.3）。
 * - GET  /proactive               面板全量：开关 / 静音 / 安静时段 / 最近主动
 * - PUT  /proactive/controls      子集合并开关（未知 key 忽略；已知 key 非布尔 400）
 * - POST /proactive/clear-mute    解除静音（today / ticket / all，缺省 all）
 * - POST /proactive/events/read   标记已读（ids 缺省 = 全部未读）
 */

const CONTROL_KEYS = ['enabled', 'call', 'gift', 'task', 'ticket', 'timer'] as const;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export async function proactiveRoutes(app: FastifyInstance): Promise<void> {
  app.get('/proactive', async () => {
    return {
      controls: getProactiveControls(),
      muteUntil: getMuteUntil(),
      ticketMuteUntil: getTicketMuteUntil(),
      quietWindow: getQuietWindowRaw(),
      quietLabel: quietLabel(),
      mutedToday: isMuted(),
      ticketMuted: isTicketMuted(),
      events: listProactiveEvents(100),
    };
  });

  app.put('/proactive/controls', async (req, reply) => {
    if (!isPlainObject(req.body)) {
      return reply.code(400).send({ error: 'controls 必须是布尔值' });
    }
    const patch: Partial<ProactiveControls> = {};
    for (const key of CONTROL_KEYS) {
      if (!(key in req.body)) continue;
      const v = req.body[key];
      if (typeof v !== 'boolean') {
        return reply.code(400).send({ error: 'controls 必须是布尔值' });
      }
      patch[key] = v;
    }
    // 未知 key 忽略；已知 key 子集合并保存
    const controls = setProactiveControls(patch);
    return { controls };
  });

  app.post('/proactive/clear-mute', async (req, reply) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const kind = body.kind === undefined ? 'all' : body.kind;
    if (kind !== 'today' && kind !== 'ticket' && kind !== 'all') {
      return reply.code(400).send({ error: 'kind 只能是 today / ticket / all' });
    }
    clearMute(kind);
    return { muteUntil: getMuteUntil(), ticketMuteUntil: getTicketMuteUntil() };
  });

  app.post('/proactive/events/read', async (req, reply) => {
    const body = isPlainObject(req.body) ? req.body : {};
    let ids: string[] | undefined;
    if (body.ids !== undefined) {
      if (!Array.isArray(body.ids) || body.ids.some((x) => typeof x !== 'string')) {
        return reply.code(400).send({ error: 'ids 必须是字符串数组' });
      }
      ids = body.ids as string[];
    }
    const updated = markProactiveEventsRead(ids);
    return { ok: true, updated };
  });
}
