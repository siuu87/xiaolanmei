import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { radioAssets, sleepAudio } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from './stations.js';
import { toSleepAudioDTO } from './sleepAudio.js';
import { parseRadioScript, type RadioChannel } from '../radio/parse.js';
import {
  RADIO_CHANNELS,
  fallbackRadioScript,
  radioChannelPrompt,
  radioUserContext,
} from '../radio/prompt.js';
import {
  TtsUnavailableError,
  buildWav,
  normalizeVoice,
  parseWav,
  radioAudioDir,
  sameWavFormat,
  sleepAudioDir,
  synthesizeSpeech,
  wavDurationSec,
  type WavFormat,
} from '../radio/tts.js';

/**
 * 深夜电台（MIDNIGHT FM，2026-10-19；2026-12-17 M2 可用化）。
 *
 * - `GET  /radio/channels` 四个台的元信息（频率/名字/是否关灯/是否隐藏）
 * - `GET  /radio/assets`   开场 / BGM / 音效 / drama 素材（音频 URL 走 /api/upload）
 * - `POST /radio/assets`   新增素材；`DELETE /radio/assets/:id` 软删
 * - `POST /radio/turn`     生成下一段广播稿 → 解析成可执行片段（带 topic/stationId/model；失败重试 1 次）
 * - `POST /radio/parse`    只解析（排查 / 前端调试）
 * - `POST /radio/tts`      Windows OneCore 离线 TTS（带缓存）→ `{url, voice, cached}`
 * - `GET  /radio/files/:name` 回读 TTS 缓存 wav（只认 `<sha1>.wav`）
 * - `POST /radio/episodes/turn` 小剧场旁白：逐段 TTS → 拼成一条 wav 追加到 `sleep-audio/ep-<episodeId>.wav`，
 *   同时 upsert `sleep_audio` 行（同一 episode 再次调用 = 追加旁白，不新增行）
 *
 * **纯台词**：模型只输出可直接念的文本 + 单独成行的记号；
 * 解析器再兜底洗掉括号旁白，保证 TTS 干净。
 * 故事台不走模型——直接把小说原文切成片段交给前端朗读，保证一字不改。
 */

const CHANNEL_IDS: RadioChannel[] = ['story', 'talk', 'music', 'pillow'];
const ASSET_KINDS = ['opener', 'bgm', 'se', 'drama', 'voice'];
const EPISODE_ID_RE = /^[A-Za-z0-9_-]{3,60}$/;
const TTS_MAX_CHARS = 3000;

function asChannel(v: unknown): RadioChannel {
  return CHANNEL_IDS.includes(v as RadioChannel) ? (v as RadioChannel) : 'talk';
}

/** 把任意模型错误转成能给用户看的中文原因（模型服务不可用时前端会显示在电台里）。 */
function readableModelError(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err ?? '')).trim();
  if (!raw) return '模型服务暂时不可用';
  if (/[\u4e00-\u9fa5]/.test(raw)) {
    // 适配器抛出的中文错误（无法连接模型服务：… / 模型服务错误 (500)：…）已经够可读，保留细节、截断噪音。
    return raw.slice(0, 300);
  }
  if (/abort|timeout|timed out/i.test(raw)) return `模型服务响应超时：${raw}`.slice(0, 300);
  if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket|network/i.test(raw)) {
    return `无法连接模型服务：${raw}`.slice(0, 300);
  }
  return `模型服务暂时不可用：${raw}`.slice(0, 300);
}

function episodeStamp(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function assetDTO(a: typeof radioAssets.$inferSelect) {
  return {
    id: a.id,
    channel: a.channel,
    kind: a.kind,
    name: a.name,
    url: a.url,
    meta: a.meta ? (() => {
      try {
        return JSON.parse(a.meta);
      } catch {
        return null;
      }
    })() : null,
    sortOrder: a.sortOrder,
    createdAt: a.createdAt,
  };
}

export async function radioRoutes(app: FastifyInstance): Promise<void> {
  app.get('/radio/channels', async () => ({ channels: RADIO_CHANNELS }));

  app.get('/radio/assets', async (req) => {
    const { channel } = (req.query ?? {}) as { channel?: string };
    return db
      .select()
      .from(radioAssets)
      .all()
      .filter((a) => a.deletedAt == null && (!channel || a.channel === channel))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
      .map(assetDTO);
  });

  app.post('/radio/assets', async (req, reply) => {
    const body = (req.body ?? {}) as {
      id?: string;
      channel?: string;
      kind?: string;
      name?: string;
      url?: string;
      meta?: unknown;
      sortOrder?: number;
    };
    const name = body.name?.trim();
    const kind = ASSET_KINDS.includes(body.kind ?? '') ? body.kind! : '';
    if (!name || !kind) {
      reply.code(400).send({ message: 'name 与 kind 必填（kind: opener/bgm/se/drama/voice）' });
      return;
    }
    const id = body.id?.trim() || newId();
    const ts = now();
    db.insert(radioAssets)
      .values({
        id,
        channel: asChannel(body.channel),
        kind,
        name,
        url: body.url?.trim() || null,
        meta: body.meta ? JSON.stringify(body.meta) : null,
        sortOrder: Number.isFinite(body.sortOrder) ? Number(body.sortOrder) : 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    reply.code(201).send({ id, createdAt: ts });
  });

  app.delete('/radio/assets/:id', async (req) => {
    const { id } = req.params as { id: string };
    const ts = now();
    db.update(radioAssets).set({ deletedAt: ts, updatedAt: ts }).where(eq(radioAssets.id, id)).run();
    return { ok: true };
  });

  app.post('/radio/parse', async (req) => {
    const body = (req.body ?? {}) as { script?: string };
    return parseRadioScript(String(body.script ?? ''));
  });

  app.post('/radio/turn', async (req) => {
    const body = (req.body ?? {}) as {
      channel?: string;
      note?: string;
      history?: string;
      bookTitle?: string;
      chapterText?: string;
      mood?: string;
      topic?: string;
      stationId?: string;
      model?: string;
    };
    const channel = asChannel(body.channel);

    // 故事台：原文直读，一字不改，也不花 token
    if (channel === 'story') {
      const script = String(body.chapterText ?? '').trim();
      return {
        channel,
        script,
        ...parseRadioScript(script),
        source: 'local' as const,
      };
    }

    const topic = typeof body.topic === 'string' ? body.topic : undefined;
    const context = radioUserContext({
      channel,
      note: body.note,
      history: body.history,
      bookTitle: body.bookTitle,
      chapterText: body.chapterText,
      mood: body.mood,
      topic,
    });

    // 2026-12-17 M2：指定站子 / 临时换模型；不传则沿用全局默认（老行为）。
    const stationId =
      typeof body.stationId === 'string' && body.stationId.trim() ? body.stationId.trim() : undefined;
    const overrideModel =
      typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;

    let script = '';
    let source: 'llm' | 'local' = 'local';
    let lastError: unknown = null;
    // 模型刚被叫醒/偶发抖动时多给一次机会（适配器内部对 5xx/网络错误还会自己退避重试）。
    // 两次都失败才退回本地稿，并在响应里带 error 让前端提示「模型暂时没回上来」。
    for (let attempt = 0; attempt < 2 && !script; attempt++) {
      try {
        const adapter = openaiCompatibleAdapter(getAdapterConfig(stationId));
        const model = overrideModel || getModelConfig(stationId).model;
        const res = await adapter.complete(
          {
            model,
            messages: [
              { role: 'system', content: radioChannelPrompt(channel) },
              { role: 'user', content: context },
            ],
            temperature: 0.9,
            maxTokens: 500,
          },
          { signal: AbortSignal.timeout(20_000) },
        );
        if (res.content?.trim()) {
          script = res.content.trim();
          source = 'llm';
        } else {
          lastError = new Error('模型返回了空内容');
        }
      } catch (err) {
        lastError = err;
        console.warn(`[radio] 广播稿生成失败（第 ${attempt + 1}/2 次）：`, (err as Error).message);
      }
    }

    if (!script) {
      // 电台不能因为模型挂掉就哑掉：退回本地稿，但把原因告诉前端。
      script = fallbackRadioScript(channel, body.note, body.bookTitle);
      source = 'local';
      const error = readableModelError(lastError);
      console.warn('[radio] 两次生成都没成功，使用本地稿：', error);
      return {
        channel,
        script,
        ...parseRadioScript(script),
        source,
        error,
      };
    }

    return {
      channel,
      script,
      ...parseRadioScript(script),
      source,
    };
  });

  /** 2026-12-17 M2：Windows 离线 TTS（OneCore，Kangkang 等中文音色），带磁盘缓存 */
  app.post('/radio/tts', async (req, reply) => {
    const body = (req.body ?? {}) as { text?: unknown; voice?: unknown };
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) {
      reply.code(400).send({ message: 'text 必填' });
      return;
    }
    const voice = normalizeVoice(body.voice);
    try {
      const out = await synthesizeSpeech(text.slice(0, TTS_MAX_CHARS), voice);
      reply.send({ url: out.url, voice: out.voice, cached: out.cached });
    } catch (err) {
      console.warn('[radio] TTS 不可用：', err instanceof Error ? err.message : String(err));
      reply.code(503).send({ message: '本机语音服务不可用' });
    }
  });

  /** 回读 TTS 缓存音频（只认 <sha1>.wav，防目录穿越） */
  app.get('/radio/files/:name', async (req, reply) => {
    const { name } = req.params as { name: string };
    if (!/^[a-f0-9]{12,40}\.wav$/.test(name)) {
      reply.code(404).send({ message: '文件不存在' });
      return;
    }
    let buf: Buffer;
    try {
      buf = fs.readFileSync(path.join(radioAudioDir(), name));
    } catch {
      reply.code(404).send({ message: '文件不存在' });
      return;
    }
    reply.type('audio/wav').send(buf);
  });

  /**
   * 2026-12-17 M2：小剧场旁白落地。
   * 把 segments 里所有 speak 段逐段 TTS → 拼成一条 wav（`sleep-audio/ep-<episodeId>.wav`，同 episode 追加）
   * → upsert sleep_audio 行（id='ep-<episodeId>'），返回与 GET /sleep-audio 一致的 DTO。
   */
  app.post('/radio/episodes/turn', async (req, reply) => {
    const body = (req.body ?? {}) as {
      episodeId?: unknown;
      channel?: unknown;
      topic?: unknown;
      segments?: unknown;
    };
    const episodeId = typeof body.episodeId === 'string' ? body.episodeId.trim() : '';
    if (!EPISODE_ID_RE.test(episodeId)) {
      reply.code(400).send({ message: 'episodeId 不合法' });
      return;
    }
    const rawSegments = Array.isArray(body.segments) ? body.segments : [];
    const texts: string[] = [];
    for (const seg of rawSegments) {
      const s = seg as { type?: unknown; kind?: unknown; text?: unknown } | null;
      // RadioSegment 用 type:'speak'；契约里也写作 kind==='speak'，两种都认，避免调用方字段名不一致。
      if (s && (s.type === 'speak' || s.kind === 'speak') && typeof s.text === 'string' && s.text.trim()) {
        texts.push(s.text.trim().slice(0, TTS_MAX_CHARS));
      }
    }
    if (texts.length === 0) {
      reply.code(400).send({ message: '没有可存的语音段落' });
      return;
    }

    // 逐段合成（命中缓存就复用），解析出 PCM；任何一段失败都整体 503，不写半截文件。
    const chunks: Buffer[] = [];
    let format: WavFormat | null = null;
    try {
      for (const text of texts) {
        const speech = await synthesizeSpeech(text, 'kangkang');
        const parsed = parseWav(fs.readFileSync(speech.filePath));
        if (!parsed) throw new TtsUnavailableError('合成音频不是有效的 WAV');
        if (!format) format = parsed.format;
        else if (!sameWavFormat(format, parsed.format)) {
          throw new TtsUnavailableError('各段语音格式不一致，无法拼接');
        }
        chunks.push(parsed.pcm);
      }
    } catch (err) {
      console.warn('[radio] 小剧场旁白合成失败：', err instanceof Error ? err.message : String(err));
      reply.code(503).send({ message: '本机语音服务不可用' });
      return;
    }
    if (!format) {
      reply.code(503).send({ message: '本机语音服务不可用' });
      return;
    }

    const epId = `ep-${episodeId}`;
    const dir = sleepAudioDir();
    fs.mkdirSync(dir, { recursive: true });
    const fileName = `${epId}.wav`;
    const filePath = path.join(dir, fileName);

    // 同一个 episode 再次调用 = 追加旁白：旧 PCM + 本轮 PCM，重写 RIFF 头；不新增行。
    let pcm: Buffer = Buffer.concat(chunks);
    let finalFormat: WavFormat = format;
    if (fs.existsSync(filePath)) {
      try {
        const oldParsed = parseWav(fs.readFileSync(filePath));
        if (oldParsed && sameWavFormat(oldParsed.format, format)) {
          pcm = Buffer.concat([oldParsed.pcm, ...chunks]);
          finalFormat = oldParsed.format;
        }
      } catch (err) {
        console.warn('[radio] 旧小剧场音频解析失败，按本轮重新写：', (err as Error).message);
      }
    }
    const wav = buildWav(pcm, finalFormat);
    fs.writeFileSync(filePath, wav);

    const ts = now();
    const topic = typeof body.topic === 'string' && body.topic.trim() ? body.topic.trim() : '夜话';
    const title = `深夜电台 · ${topic} · ${episodeStamp(ts)}`.slice(0, 80);
    const duration = Math.round(wavDurationSec(pcm.length, finalFormat) * 10) / 10;
    const existing = db.select().from(sleepAudio).all().find((r) => r.id === epId) ?? null;
    const maxSort = db
      .select({ max: sleepAudio.sortOrder })
      .from(sleepAudio)
      .all()
      .reduce((m, r) => Math.max(m, r.max ?? 0), 0);
    // 新行排到末尾（max+10）；已有行（含之前被软删的）保留原 sortOrder，只更新内容。
    const sortOrder = existing ? existing.sortOrder : maxSort + 10;
    const values = {
      title,
      url: `/api/sleep-audio/files/${fileName}`,
      mime: 'audio/wav',
      duration,
      size: wav.length,
      sortOrder,
      updatedAt: ts,
      deletedAt: null,
    };
    if (existing) {
      db.update(sleepAudio).set(values).where(eq(sleepAudio.id, epId)).run();
    } else {
      db.insert(sleepAudio)
        .values({ id: epId, ...values, createdAt: ts })
        .run();
    }
    const row = db.select().from(sleepAudio).all().find((r) => r.id === epId)!;
    reply.send(toSleepAudioDTO(row));
  });
}
