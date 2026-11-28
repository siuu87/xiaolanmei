import type { FastifyInstance } from 'fastify';

/**
 * 首页天气胶囊：把 wttr.in 的当前天气裁成一个小对象，缓存 10 分钟。
 * 只读、不需要 Key；失败时回退到上一次成功的数据。
 */
interface WeatherNow {
  city: string;
  temp: number | null;
  feels: number | null;
  desc: string;
  windKmph: number | null;
  windDir: string;
  humidity: number | null;
  updatedAt: number;
}

const CACHE_MS = 10 * 60_000;
const cache = new Map<string, WeatherNow>();

export async function weatherRoutes(app: FastifyInstance): Promise<void> {
  app.get('/weather', async (req, reply) => {
    const q = (req.query ?? {}) as { city?: string };
    const city = (q.city ?? 'Beijing').trim().slice(0, 40) || 'Beijing';
    const hit = cache.get(city);
    if (hit && Date.now() - hit.updatedAt < CACHE_MS) return hit;

    try {
      const res = await fetch(`https://wttr.in/${encodeURIComponent(city)}?format=j1`, {
        headers: { 'User-Agent': 'curl/8.0' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Error(`wttr ${res.status}`);
      const j = (await res.json()) as {
        current_condition?: {
          temp_C?: string;
          FeelsLikeC?: string;
          weatherDesc?: { value?: string }[];
          windspeedKmph?: string;
          winddir16Point?: string;
          humidity?: string;
        }[];
      };
      const c = j.current_condition?.[0];
      const data: WeatherNow = {
        city,
        temp: c?.temp_C != null ? Number(c.temp_C) : null,
        feels: c?.FeelsLikeC != null ? Number(c.FeelsLikeC) : null,
        desc: c?.weatherDesc?.[0]?.value?.trim() || '天气未知',
        windKmph: c?.windspeedKmph != null ? Number(c.windspeedKmph) : null,
        windDir: c?.winddir16Point?.trim() || '',
        humidity: c?.humidity != null ? Number(c.humidity) : null,
        updatedAt: Date.now(),
      };
      cache.set(city, data);
      return data;
    } catch (e) {
      if (hit) return hit;
      reply.code(502).send({ message: `天气获取失败：${(e as Error).message}` });
    }
  });
}
