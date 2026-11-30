import type { FastifyInstance } from 'fastify';
import { db } from '../db/client.js';
import { messages } from '../db/schema.js';

/** 把时间戳按服务器本地时区压成 YYYY-MM-DD */
function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let cache: { at: number; key: string; body: unknown } | null = null;

/**
 * 聊天热力图：最近 N 天每天的消息数，给「我的」页的 GitHub 式格子用。
 * 只读、按天聚合；60 秒缓存，避免每次进页面都扫全表。
 */
export async function heatmapRoutes(app: FastifyInstance): Promise<void> {
  app.get('/chat/heatmap', async (req) => {
    const q = (req.query ?? {}) as { days?: string };
    const days = Math.min(365, Math.max(30, Number(q.days) || 182));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(today);
    start.setDate(start.getDate() - days + 1);
    const cacheKey = `${days}:${dayKey(today.getTime())}`;
    if (cache && cache.key === cacheKey && Date.now() - cache.at < 60_000) return cache.body;

    const counts = new Map<string, number>();
    for (const m of db.select().from(messages).all()) {
      if (m.deletedAt != null || m.createdAt < start.getTime()) continue;
      const k = dayKey(m.createdAt);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }

    const out: { date: string; count: number }[] = [];
    for (let t = start.getTime(); t <= today.getTime(); t += 86_400_000) {
      const k = dayKey(t);
      out.push({ date: k, count: counts.get(k) ?? 0 });
    }
    const body = {
      days: out,
      total: out.reduce((s, d) => s + d.count, 0),
      max: out.reduce((m, d) => Math.max(m, d.count), 0),
      start: out[0]?.date ?? null,
    };
    cache = { at: Date.now(), key: cacheKey, body };
    return body;
  });
}
