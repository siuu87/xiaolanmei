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
  TTS_UNAVAILABLE_MESSAGE,
  TtsUnavailableError,
  buildWav,
  normalizeVoice,
  parseWav,
  radioAudioDir,
  sameWavFormat,
  sleepAudioDir,
  synthesizeSpeech,
  ttsProviderChain,
  ttsProviderStatus,
  wavDurationSec,
  type TtsProvider,
  type WavFormat,
} from '../radio/tts.js';
import { isMp3Buffer, mp3DurationSec } from '../radio/mp3.js';

/**
 * 深夜电台（MIDNIGHT FM，2026-10-19；2026-12-17 M2 可用化）。
 *
 * - `GET  /radio/channels` 四个台的元信息（频率/名字/是否关灯/是否隐藏）
 * - `GET  /radio/assets`   开场 / BGM / 音效 / drama 素材（音频 URL 走 /api/upload）
 * - `POST /radio/assets`   新增素材；`DELETE /radio/assets/:id` 软删
 * - `POST /radio/turn`     生成下一段广播稿 → 解析成可执行片段（带 topic/stationId/model；失败重试 1 次）
 * - `POST /radio/parse`    只解析（排查 / 前端调试）
 * - `POST /radio/tts`      TTS（provider 链：minimax→edge→http；Windows auto 为 winrt→minimax→edge→http，见 radio/tts.ts；带缓存）→ `{url, voice, cached, mime, ext, provider}`
 * - `GET  /radio/tts/status` 当前 provider 模式/链路（诊断用，不含密钥）
 * - `GET  /radio/files/:name` 回读 TTS 缓存音频（`<sha1>.wav` 或 `<sha1>.mp3`，分别 audio/wav、audio/mpeg）
 * - `POST /radio/episodes/turn` 小剧场旁白：逐段 TTS → 拼成一条音频（wav 或 mp3，随 provider）追加到
 *   `sleep-audio/ep-<episodeId>.<wav|mp3>`，同时 upsert `sleep_audio` 行（同一 episode 再次调用 = 追加旁白，不新增行）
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

/** 2026-12-20 M24：多 provider TTS（winrt / minimax / edge / http，自动回退，带磁盘缓存）。wav 或 mp3 都可能。 */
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
      reply.send({
        url: out.url,
        voice: out.voice,
        cached: out.cached,
        mime: out.mime,
        ext: out.ext,
        provider: out.provider,
      });
    } catch (err) {
      console.warn('[radio] TTS 不可用：', err instanceof Error ? err.message : String(err));
      reply.code(503).send({ message: TTS_UNAVAILABLE_MESSAGE, code: 'TTS_UNAVAILABLE' });
    }
  });

  /** 诊断：当前生效的 TTS provider 模式/链路（排查线上 503 用；不含任何密钥）。 */
  app.get('/radio/tts/status', async () => ttsProviderStatus());

  /** 回读 TTS 缓存音频（只认 <sha1>.wav / <sha1>.mp3，防目录穿越） */
  app.get('/radio/files/:name', async (req, reply) => {
    const { name } = req.params as { name: string };
    const m = /^[a-f0-9]{12,40}\.(wav|mp3)$/.exec(name);
    if (!m) {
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
    reply.type(m[1] === 'mp3' ? 'audio/mpeg' : 'audio/wav').send(buf);
  });

  /**
   * 2026-12-17 M2 / 2026-12-20 M24：小剧场旁白落地。
   * 把 segments 里所有 speak 段逐段 TTS → 拼成一条音频（`sleep-audio/ep-<episodeId>.<wav|mp3>`，同 episode 追加）
   * → upsert sleep_audio 行（id='ep-<episodeId>'），返回与 GET /sleep-audio 一致的 DTO。
   * 每个 provider 内所有段必须同格式：wav（winrt）→ PCM 拼接；mp3（edge/http）→ 字节顺序拼接。
   * 整条链都失败才 503（不写半截文件）。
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

    const epId = `ep-${episodeId}`;
    const dir = sleepAudioDir();
    fs.mkdirSync(dir, { recursive: true });

    // 按 provider 链逐段合成：同一个 provider 内所有段合成成功才采用（保证格式一致、可拼接）。
    let chosen: { provider: TtsProvider; ext: 'wav' | 'mp3'; mime: 'audio/wav' | 'audio/mpeg'; parts: Buffer[] } | null =
      null;
    const failures: string[] = [];
    for (const provider of ttsProviderChain()) {
      try {
        const parts: Buffer[] = [];
        for (const text of texts) {
          const speech = await synthesizeSpeech(text, 'kangkang', { providers: [provider] });
          const data = fs.readFileSync(speech.filePath);
          if (speech.ext === 'wav') {
            if (!parseWav(data)) throw new TtsUnavailableError('合成音频不是有效的 WAV');
          } else if (!isMp3Buffer(data)) {
            throw new TtsUnavailableError('合成音频不是有效的 MP3');
          }
          parts.push(data);
        }
        if (parts.length > 0) {
          const ext = provider === 'winrt' ? 'wav' : 'mp3';
          chosen = { provider, ext, mime: ext === 'wav' ? 'audio/wav' : 'audio/mpeg', parts };
          break;
        }
      } catch (err) {
        failures.push(`${provider}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!chosen) {
      console.warn('[radio] 小剧场旁白合成失败：', failures.join('；') || '没有可用的语音合成方式');
      reply.code(503).send({ message: TTS_UNAVAILABLE_MESSAGE, code: 'TTS_UNAVAILABLE' });
      return;
    }

    const fileName = `${epId}.${chosen.ext}`;
    const filePath = path.join(dir, fileName);
    // 旧文件若是另一种扩展名（比如之前 winrt 写的 .wav，这次 edge 写 .mp3），删掉旧文件，避免同一行挂两个文件。
    const otherFilePath = path.join(dir, `${epId}.${chosen.ext === 'wav' ? 'mp3' : 'wav'}`);
    if (fs.existsSync(otherFilePath)) {
      try {
        fs.rmSync(otherFilePath, { force: true });
      } catch {
        /* 删不掉不影响新文件写入 */
      }
    }

    let duration: number;
    let size: number;
    if (chosen.ext === 'wav') {
      // 同一个 episode 再次调用 = 追加旁白：旧 PCM + 本轮 PCM，重写 RIFF 头；不新增行。
      const parsedParts = chosen.parts.map((d) => parseWav(d));
      if (parsedParts.some((p) => !p)) {
        reply.code(503).send({ message: TTS_UNAVAILABLE_MESSAGE, code: 'TTS_UNAVAILABLE' });
        return;
      }
      const format: WavFormat = parsedParts[0]!.format;
      if (!parsedParts.every((p) => sameWavFormat(format, p!.format))) {
        console.warn('[radio] 小剧场旁白各段语音格式不一致，无法拼接');
        reply.code(503).send({ message: TTS_UNAVAILABLE_MESSAGE, code: 'TTS_UNAVAILABLE' });
        return;
      }
      let pcm: Buffer = Buffer.concat(parsedParts.map((p) => p!.pcm));
      if (fs.existsSync(filePath)) {
        try {
          const oldParsed = parseWav(fs.readFileSync(filePath));
          if (oldParsed && sameWavFormat(oldParsed.format, format)) {
            pcm = Buffer.concat([oldParsed.pcm, pcm]);
          }
        } catch (err) {
          console.warn('[radio] 旧小剧场音频解析失败，按本轮重新写：', (err as Error).message);
        }
      }
      const wav = buildWav(pcm, format);
      fs.writeFileSync(filePath, wav);
      size = wav.length;
      duration = Math.round(wavDurationSec(pcm.length, format) * 10) / 10;
    } else {
      // mp3（Edge / HTTP）：CBR 帧字节顺序拼接；旧文件同格式则追加在后面；不新增行。
      let all: Buffer = Buffer.concat(chosen.parts);
      if (fs.existsSync(filePath)) {
        try {
          const old = fs.readFileSync(filePath);
          if (isMp3Buffer(old)) all = Buffer.concat([old, all]);
        } catch (err) {
          console.warn('[radio] 旧小剧场 mp3 读取失败，按本轮重新写：', (err as Error).message);
        }
      }
      fs.writeFileSync(filePath, all);
      size = all.length;
      const dur = mp3DurationSec(all);
      // 兜底：解析不出时长时按 Edge 的 48kbps 估算（仅用于列表展示）；正常都能解析出来。
      duration = Math.round((dur > 0 ? dur : (all.length * 8) / 48_000) * 10) / 10;
    }

    const ts = now();
    const topic = typeof body.topic === 'string' && body.topic.trim() ? body.topic.trim() : '夜话';
    const title = `深夜电台 · ${topic} · ${episodeStamp(ts)}`.slice(0, 80);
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
      mime: chosen.mime,
      duration,
      size,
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
