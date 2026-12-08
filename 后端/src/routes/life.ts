import type { FastifyInstance } from 'fastify';
import { and, eq, gte, lte, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { lifeRecords } from '../db/schema.js';
import { getAdapterConfig, getModelConfig } from './stations.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import type { ChatMessage } from '../adapters/types.js';
import { newId, now } from '../utils/id.js';

/**
 * 生活记录（Kitory 式记录层）。
 *
 * 一张 `life_records` 表按 `kind` 装下：此刻 / 账本 / 习惯 / 目标 / 专注 / 健康 / 待办建议。
 * 时间线只读这一张表 + 现有的日记 / 待办 / 心情 / 心动，不再重复存一份。
 * `/life/parse` 先让模型拆，模型不可用或返回坏 JSON 时退回规则解析，保证离线也能用。
 */

const KINDS = new Set(['quick', 'ledger', 'budget', 'habit', 'habit_log', 'goal', 'focus', 'health', 'todo']);

interface LifeInput {
  id?: string;
  kind?: string;
  title?: string;
  note?: string;
  date?: string;
  time?: string;
  amount?: number | null;
  category?: string;
  status?: string;
  meta?: unknown;
}

type LifeRow = typeof lifeRecords.$inferSelect;

function cleanKind(v: unknown): string {
  return typeof v === 'string' && KINDS.has(v) ? v : 'quick';
}

function cleanDate(v: unknown): string {
  if (typeof v === 'string' && /^\d{4}-\d{1,2}-\d{1,2}$/.test(v)) return v;
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function cleanTime(v: unknown): string {
  return typeof v === 'string' && /^\d{1,2}:\d{2}$/.test(v) ? v.padStart(5, '0') : '';
}

function parseMeta(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toDTO(r: LifeRow) {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    note: r.note,
    date: r.date,
    time: r.time,
    amount: r.amount ?? null,
    category: r.category,
    status: r.status,
    meta: parseMeta(r.meta),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function metaColumn(v: unknown): string {
  const m = parseMeta(v);
  return JSON.stringify(m).slice(0, 4000);
}

function localDate(offset = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */
/* 规则拆条：模型不可用时也能把「午饭 20，晚上跑 5 公里，明天交方案」拆开 */
/* ------------------------------------------------------------------ */

interface ParsedItem {
  kind: 'quick' | 'ledger' | 'health' | 'todo' | 'focus';
  title: string;
  note?: string;
  date: string;
  time?: string;
  amount?: number;
  category?: string;
  unit?: string;
  status?: string;
}

function num(v: string): number {
  return Math.round(Number(v) * 100) / 100;
}

/** 中文数字转阿拉伯数字（二十 / 一百二 / 五）；识别不了返回 undefined */
function cnNumber(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(s)) return num(s);
  const digits: Record<string, number> = {
    零: 0,
    一: 1,
    两: 2,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  let total = 0;
  let section = 0;
  let number = 0;
  for (const ch of s) {
    if (ch in digits) {
      number = digits[ch];
      continue;
    }
    if (ch === '十' || ch === '百' || ch === '千') {
      const unit = ch === '十' ? 10 : ch === '百' ? 100 : 1000;
      section += (number || 1) * unit;
      number = 0;
      continue;
    }
    if (ch === '万') {
      total += (section + number) * 10000;
      section = 0;
      number = 0;
      continue;
    }
    return undefined;
  }
  return total + section + number;
}

function pickNumber(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  return cnNumber(raw);
}

function parseWhen(text: string): { date: string; time?: string } {
  let offset = 0;
  if (/后天/.test(text)) offset = 2;
  else if (/明天/.test(text)) offset = 1;
  else if (/今天|今晚|今晚/.test(text)) offset = 0;
  const md = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
  let date = localDate(offset);
  const iso = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    date = `${iso[1]}-${String(Number(iso[2])).padStart(2, '0')}-${String(Number(iso[3])).padStart(2, '0')}`;
  } else if (md) {
    const y = new Date().getFullYear();
    date = `${y}-${String(Number(md[1])).padStart(2, '0')}-${String(Number(md[2])).padStart(2, '0')}`;
  }
  let time: string | undefined;
  const tm = text.match(/(上午|下午|晚上|中午)?\s*(\d{1,2})\s*[:：点]\s*(\d{1,2})?/);
  if (tm) {
    let h = Number(tm[2]);
    if (tm[1] === '下午' || tm[1] === '晚上') h = h < 12 ? h + 12 : h;
    time = `${String(h).padStart(2, '0')}:${String(tm[3] ? Number(tm[3]) : 0).padStart(2, '0')}`;
  } else if (/下午|晚上|中午/.test(text)) {
    time = '15:00';
  }
  return { date, time };
}

function categoryOf(text: string): string {
  if (/饭|午饭|晚饭|早餐|外卖|咖啡|奶茶|吃/.test(text)) return '餐饮';
  if (/打车|地铁|公交|加油|停车|高铁|机票/.test(text)) return '交通';
  if (/买|购物|淘宝|京东|衣服|鞋/.test(text)) return '购物';
  if (/药|医院|体检|看病/.test(text)) return '医疗';
  if (/房租|水电|物业|宽带/.test(text)) return '居住';
  if (/电影|游戏|演出|会员|娱乐/.test(text)) return '娱乐';
  return '其他';
}

function heuristicParse(text: string): ParsedItem[] {
  const clauses = text
    .split(/[。；;，,\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: ParsedItem[] = [];
  const CN = '零一二两三四五六七八九十百千万';
  const NUM = `(?:\\d+(?:\\.\\d+)?|[${CN}]+)`;

  for (const raw of clauses) {
    const clause = raw.replace(/^(今天|明天|后天|晚上|下午|中午|早上)[，,\s]*/, '').trim();
    if (!clause) continue;
    const when = parseWhen(raw);
    const money =
      clause.match(new RegExp(`(${NUM})\\s*(?:元|块|rmb|¥)`, 'i')) ??
      clause.match(new RegExp(`(?:花了|花|付了|支出|消费|买了|打车|外卖)[^\\d${CN}]{0,8}(${NUM})`));
    const km = clause.match(new RegExp(`(${NUM})\\s*(?:公里|km|千米)`, 'i'));
    const mins = clause.match(/(\d+)\s*(?:分钟|min)/i);

    if (km) {
      out.push({
        kind: 'health',
        title: clause,
        date: when.date,
        time: when.time,
        amount: pickNumber(km[1]),
        unit: '公里',
      });
      continue;
    }

    if (money) {
      const income = /收入|工资|收到|赚了|进账|报销/.test(clause);
      out.push({
        kind: 'ledger',
        title: clause.replace(/\d+(?:\.\d+)?\s*(?:元|块|rmb|¥)?/i, '').trim() || clause,
        note: clause,
        date: when.date,
        time: when.time,
        amount: pickNumber(money[1]),
        category: categoryOf(clause),
        status: income ? 'income' : 'expense',
      });
      continue;
    }

    if (mins && /专注|学习|工作|阅读|写|画画/.test(clause)) {
      out.push({
        kind: 'focus',
        title: clause,
        date: when.date,
        amount: num(mins[1]),
        unit: '分钟',
        category: '专注',
      });
      continue;
    }

    if (/提醒我|记得|待办|要交|要买|要做|交方案|取快递|打电话/.test(clause)) {
      out.push({
        kind: 'todo',
        title: clause.replace(/^(提醒我|记得|待办)[，,\s]*/, '').trim() || clause,
        note: raw,
        date: when.date,
        time: when.time,
      });
      continue;
    }

    out.push({
      kind: 'quick',
      title: clause,
      note: raw,
      date: when.date,
      time: when.time,
    });
  }

  return out.slice(0, 8);
}

/* ------------------------------------------------------------------ */
/* 模型拆条：失败一律回退规则解析，不让用户卡在“识别中” */
/* ------------------------------------------------------------------ */

function extractJsonArray(raw: string): unknown[] | null {
  const s = raw
    .trim()
    .replace(/^```[\w-]*\s*\n?/g, '')
    .replace(/\n?```\s*$/g, '');
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(s.slice(start, end + 1));
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

async function modelParse(text: string): Promise<ParsedItem[] | null> {
  try {
    const cfg = getModelConfig();
    const adapter = openaiCompatibleAdapter(getAdapterConfig());
    const system = [
      '你是生活记录拆条器。把用户的一句话拆成 1~8 条生活记录，只输出 JSON 数组，不要解释。',
      '每条形如：{"kind":"quick|ledger|health|todo|focus","title":"简短标题","note":"原句或补充","date":"YYYY-MM-DD","time":"HH:mm 或空","amount":数字或null,"category":"餐饮/交通/购物/医疗/居住/娱乐/其他","status":"expense|income|active|done|空","unit":"元/公里/分钟"}',
      '规则：',
      '- 花钱/收入 → ledger，status 分别 expense/income；金额放 amount。',
      '- 跑步/走路/运动 → health，amount + unit=公里。',
      '- 提醒/待办/要交/要买 → todo，date 用“明天/后天”推算成具体日期。',
      '- 专注/学习/阅读 + 分钟 → focus。',
      '- 其余 → quick。',
      '不要编造用户没说过的金额、日期、人物；拿不准就归 quick。',
    ].join('\n');
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: `今天：${localDate()}\n${text}` },
    ];
    const r = await adapter.complete({ model: cfg.model, messages, temperature: 0.2, maxTokens: 800 });
    const arr = extractJsonArray(r.content ?? '');
    if (!arr) return null;
    const out: ParsedItem[] = [];
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') continue;
      const o = raw as Record<string, unknown>;
      const kind = cleanKind(o.kind);
      if (!['quick', 'ledger', 'health', 'todo', 'focus'].includes(kind)) continue;
      const title = String(o.title ?? '').trim();
      if (!title) continue;
      const when = parseWhen(String(o.date ?? '') + ' ' + String(o.time ?? ''));
      out.push({
        kind: kind as ParsedItem['kind'],
        title: title.slice(0, 80),
        note: String(o.note ?? '').trim().slice(0, 300) || undefined,
        date: when.date,
        time: when.time,
        amount: typeof o.amount === 'number' && Number.isFinite(o.amount) ? o.amount : undefined,
        category: String(o.category ?? '').trim().slice(0, 12) || undefined,
        unit: String(o.unit ?? '').trim().slice(0, 6) || undefined,
        status: ['expense', 'income', 'active', 'done'].includes(String(o.status)) ? String(o.status) : undefined,
      });
    }
    return out.length ? out.slice(0, 8) : null;
  } catch {
    return null;
  }
}

export async function lifeRoutes(app: FastifyInstance): Promise<void> {
  app.get('/life', async (req) => {
    const q = req.query as { kind?: string; from?: string; to?: string; limit?: string };
    const conditions = [isNull(lifeRecords.deletedAt)];
    if (q.kind && KINDS.has(q.kind)) conditions.push(eq(lifeRecords.kind, q.kind));
    if (q.from) conditions.push(gte(lifeRecords.date, q.from));
    if (q.to) conditions.push(lte(lifeRecords.date, q.to));
    const limit = Math.min(500, Math.max(1, Number(q.limit) || 300));
    const rows = db
      .select()
      .from(lifeRecords)
      .where(and(...conditions))
      .all()
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt)
      .slice(0, limit);
    return rows.map(toDTO);
  });

  app.post('/life', async (req, reply) => {
    const body = (req.body ?? {}) as LifeInput;
    const title = body.title?.trim();
    if (!title) {
      reply.code(400).send({ message: 'title 必填' });
      return;
    }
    const id = body.id?.trim() || newId();
    const ts = now();
    const kind = cleanKind(body.kind);
    db.insert(lifeRecords)
      .values({
        id,
        kind,
        title: title.slice(0, 200),
        note: (body.note ?? '').slice(0, 2000),
        date: cleanDate(body.date),
        time: cleanTime(body.time),
        amount: typeof body.amount === 'number' && Number.isFinite(body.amount) ? body.amount : null,
        category: (body.category ?? '').slice(0, 20),
        status: (body.status ?? '').slice(0, 20),
        meta: metaColumn(body.meta),
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    reply.code(201).send({ id, createdAt: ts });
  });

  app.patch('/life/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as LifeInput;
    const set: Record<string, unknown> = { updatedAt: now() };
    if (body.kind !== undefined) set.kind = cleanKind(body.kind);
    if (body.title !== undefined) set.title = body.title.trim().slice(0, 200);
    if (body.note !== undefined) set.note = body.note.slice(0, 2000);
    if (body.date !== undefined) set.date = cleanDate(body.date);
    if (body.time !== undefined) set.time = cleanTime(body.time);
    if (body.amount !== undefined) set.amount = typeof body.amount === 'number' ? body.amount : null;
    if (body.category !== undefined) set.category = body.category.slice(0, 20);
    if (body.status !== undefined) set.status = body.status.slice(0, 20);
    if (body.meta !== undefined) set.meta = metaColumn(body.meta);
    const result = db.update(lifeRecords).set(set).where(eq(lifeRecords.id, id)).run();
    if (result.changes === 0) {
      reply.code(404).send({ message: '记录不存在' });
      return;
    }
    reply.send({ ok: true });
  });

  app.delete('/life/:id', async (req) => {
    const { id } = req.params as { id: string };
    const ts = now();
    db.update(lifeRecords).set({ deletedAt: ts, updatedAt: ts }).where(eq(lifeRecords.id, id)).run();
    return { ok: true };
  });

  app.post('/life/parse', async (req) => {
    const body = (req.body ?? {}) as { text?: string };
    const text = (body.text ?? '').trim().slice(0, 1000);
    if (!text) return { items: [], via: 'fallback' as const };
    const parsed = await modelParse(text);
    return { items: parsed ?? heuristicParse(text), via: parsed ? ('ai' as const) : ('fallback' as const) };
  });
}
