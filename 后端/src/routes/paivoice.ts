import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { IncomingMessage } from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { env } from '../config/env.js';
import { buildSystemPrompt } from './prompts.js';
import { getAdapterConfig, getModelConfig } from './stations.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import type { ChatMessage } from '../adapters/types.js';

/**
 * PaiVoice 实时语音层状态（2026-10-20，2026-11-10 改为 React 原生通话界面）。
 *
 * PaiVoice 核心只开 WebSocket，没有 HTTP 健康端点，所以这里用 TCP 探活：
 * 连得上 8780 就认为「可接通」，前端据此走 PaiVoice 实时语音界面（已并入通话浮层，不再是独立页）。
 * 探不通也不影响原来的通话浮层（回退）。
 *
 * 2026-12-20 语音通话接入 MiniMax：
 * - 侧车（pai-voice/realtime-core/server.py）负责 ASR（MiniMax asr-1.0）与 TTS（MiniMax speech-02-turbo / 音色 baiqi_8787），
 *   听懂后把这一轮的转写文字 POST 到本文件的 `/api/paivoice/turn`（adapter），拿回 `{ reply }` 再合成语音；
 *   通话开始/结束时侧车还会 POST `/api/paivoice/event`（call_end 用来清掉该通电话的短期上下文）。
 * - 通话回复复用站点当前默认模型（DeepSeek），提示词复用聊天那套人设/世界书/说话风格，再加一段「语音通话」约束（口语、短、无 Markdown）。
 * - 线上页面是 HTTPS（Cloudflare → 源站 80），浏览器不能直连 ws://公网IP:8780（混合内容），
 *   所以 status 下发同源 wss://域名/pv-ws（nginx 代理到 127.0.0.1:8780），本机开发仍用 PAIVOICE_WS_URL 直连。
 */

const HISTORY_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_HISTORY_TURNS = 24;

interface VoiceTurn {
  role: 'user' | 'assistant';
  content: string;
  at: number;
}

const histories = new Map<string, { turns: VoiceTurn[]; updatedAt: number }>();

const VOICE_CALL_NOTE = [
  '【语音通话模式】对方正在和你打电话，你们在用语音实时说话，不是打字。',
  '- 你的话会被直接念出来：只写自然口语，不要用 Markdown、不要列点、不要写表情符号，也不要写括号里的动作或神态描写。',
  '- 每次回答 1～3 句、尽量不超过 80 个字，像真人接电话一样直接回应对方这句话；别复述对方的话，也别总结画面。',
  '- 对方的话可能是语音转写，有同音字或断句错误，理解大意即可，不要指出错别字。',
  '- 如果下面给了【此刻画面】，可以顺着话头自然提一句，但不要每次都将画面念一遍。',
].join('\n');

/** 取当前画面之外还会被塞进用户消息里的「引导语」；这里没有引导语，只有可选画面。 */
function pruneHistories(now = Date.now()): void {
  for (const [key, entry] of histories) {
    if (now - entry.updatedAt > HISTORY_TTL_MS) histories.delete(key);
  }
}

export function clearVoiceHistory(key?: string): void {
  if (key) histories.delete(key);
  else histories.clear();
}

function sessionKey(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim().slice(0, 80) : '';
  return s || 'default';
}

function getTurns(key: string): VoiceTurn[] {
  pruneHistories();
  return histories.get(key)?.turns ?? [];
}

function pushTurn(key: string, role: VoiceTurn['role'], content: string): void {
  const entry = histories.get(key) ?? { turns: [], updatedAt: Date.now() };
  entry.turns.push({ role, content, at: Date.now() });
  if (entry.turns.length > MAX_HISTORY_TURNS) entry.turns.splice(0, entry.turns.length - MAX_HISTORY_TURNS);
  entry.updatedAt = Date.now();
  histories.set(key, entry);
}

/** 语音回复清洗：模型偶尔还是会带 Markdown/思维链标记，TTS 念出来很难听。 */
export function cleanVoiceReply(raw: string): string {
  let text = String(raw ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^[ \t]*[-*•]\s+/gm, '')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length > 220) {
    const cut = text.slice(0, 220);
    const p = Math.max(
      cut.lastIndexOf('。'),
      cut.lastIndexOf('！'),
      cut.lastIndexOf('？'),
      cut.lastIndexOf('…'),
      cut.lastIndexOf('\n'),
    );
    text = p >= 40 ? cut.slice(0, p + 1) : `${cut}…`;
  }
  return text.trim();
}

function authorized(req: FastifyRequest): boolean {
  const expected = env.paivoiceAdapterToken;
  if (!expected) return true;
  const header = String(req.headers.authorization ?? '').trim();
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : header;
  return token.length > 0 && token === expected;
}

function withToken(url: string, token: string): string {
  if (!token) return url;
  try {
    const u = new URL(url);
    u.searchParams.set('token', token);
    return u.toString();
  } catch {
    return url;
  }
}

function parseWs(url: string): { host: string; port: number } {
  try {
    const u = new URL(url);
    const port = Number(u.port) || (u.protocol === 'wss:' ? 443 : 80);
    return { host: u.hostname || '127.0.0.1', port };
  } catch {
    return { host: '127.0.0.1', port: 8780 };
  }
}

function probe(host: string, port: number, timeoutMs = 900): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/**
 * 同源 wss 反代（2026-12-20）：线上后端直接监听 80 端口对外（前面只有 Cloudflare，没有 nginx），
 * 浏览器在 HTTPS 页面不能直连 ws://39.107.61.179:8780（混合内容），所以把 `/pv-ws` 的 WebSocket
 * 握手在 HTTP server 的 `upgrade` 事件里原样转发给 PaiVoice 侧车（127.0.0.1:8780）。
 * 有 nginx 的部署由 nginx 的 `location /pv-ws` 处理；到不了这里也不影响本机直连。
 */
function attachWsProxy(app: FastifyInstance): void {
  const server = app.server as unknown as { __pvWsProxy?: boolean };
  if (server.__pvWsProxy) return;
  server.__pvWsProxy = true;
  (app.server as import('node:http').Server).on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = req.url ?? '';
    if (!url.startsWith('/pv-ws')) return;
    const { host, port } = parseWs(env.paivoiceWsUrl);
    const upstream = net.connect(port, host, () => {
      const lines = [`${req.method ?? 'GET'} ${url} HTTP/1.1`];
      for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      upstream.write(lines.join('\r\n') + '\r\n\r\n');
      if (head && head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    });
    socket.on('error', () => {
      try {
        upstream.destroy();
      } catch {
        /* ignore */
      }
    });
    socket.on('close', () => {
      try {
        upstream.destroy();
      } catch {
        /* ignore */
      }
    });
  });
}

export async function paivoiceRoutes(app: FastifyInstance): Promise<void> {
  attachWsProxy(app);
  app.get('/paivoice/status', async () => {
    const { host, port } = parseWs(env.paivoiceWsUrl);
    const up = await probe(host, port);
    // 线上走同源 wss（nginx /pv-ws → 8780）；本机没配 PAIVOICE_WS_PUBLIC 时沿用原直连地址。
    const base = env.paivoiceWsPublic || env.paivoiceWsUrl;
    return {
      configured: true,
      up,
      wsUrl: withToken(base, env.paivoiceToken),
      host,
      port,
      sameOrigin: !!env.paivoiceWsPublic,
    };
  });

  app.post('/paivoice/turn', async (req, reply) => {
    if (!authorized(req)) return reply.code(401).send({ error: 'unauthorized', message: 'adapter token 不匹配' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const transcript = typeof body.transcript === 'string' ? body.transcript.trim().slice(0, 2000) : '';
    if (!transcript) return reply.code(400).send({ error: 'empty_transcript', message: 'transcript 不能为空' });
    const key = sessionKey(body.call_session_id);
    const observation = typeof body.observation === 'string' ? body.observation.trim().slice(0, 600) : '';
    const turns = getTurns(key);
    const lastAt = turns.length ? turns[turns.length - 1].at : null;

    const { model, temperature } = getModelConfig();
    const adapter = openaiCompatibleAdapter(getAdapterConfig());

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: `${buildSystemPrompt(model, {
          lastMessageAt: lastAt,
          recentMessages: turns.slice(-8).map((t) => t.content),
        })}\n\n${VOICE_CALL_NOTE}`,
      },
    ];
    for (const t of turns) messages.push({ role: t.role, content: t.content });
    messages.push({ role: 'user', content: observation ? `${transcript}\n\n【此刻画面】${observation}` : transcript });

    let replyText = '';
    try {
      const result = await adapter.complete({ model, messages, temperature, maxTokens: 280 });
      replyText = cleanVoiceReply(result.content ?? '');
    } catch (err) {
      app.log.warn({ err }, '[paivoice] 语音通话回复生成失败，使用兜底话术');
    }
    if (!replyText) replyText = '我这边刚刚没接上，你再跟我说一遍好吗？';

    pushTurn(key, 'user', transcript);
    pushTurn(key, 'assistant', replyText);
    return { reply: replyText };
  });

  app.post('/paivoice/event', async (req, reply) => {
    if (!authorized(req)) return reply.code(401).send({ error: 'unauthorized', message: 'adapter token 不匹配' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.type === 'call_end') clearVoiceHistory(sessionKey(body.call_session_id));
    return { ok: true };
  });

  // 便于排查：清空当前进程里的通话短期上下文（只在非生产或带 token 时允许）。
  app.post('/paivoice/reset', async (req, reply) => {
    if (!authorized(req)) return reply.code(401).send({ error: 'unauthorized', message: 'adapter token 不匹配' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    clearVoiceHistory(body.call_session_id ? sessionKey(body.call_session_id) : undefined);
    return { ok: true };
  });
}
