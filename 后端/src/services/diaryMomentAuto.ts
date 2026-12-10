import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { diaries, diaryBooks, lifeRecords } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from '../routes/stations.js';
import type { ChatMessage } from '../adapters/types.js';

/**
 * 「此刻 → 日记」自动整理（2026-12-10）
 *
 * 23:30 把当天 kind=quick 的此刻收成一篇日记，落在「我的日记」23:30 这一刻。
 * - 素材只取真实记录，不编造；
 * - 已经整理过就跳过，避免重启/多实例重复写；
 * - 模型不可用时退回一条朴素的流水句，不让这个功能整天空着；
 * - 生成的条目带 `此刻` 标签，前端据此标「由此刻整理」。
 */

const AUTO_TAG = '此刻';
const AUTO_TIME = '23:30';

function localDate(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseTags(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function prettyTime(hm: string): string {
  if (!/^\d{1,2}:\d{2}$/.test(hm)) return hm;
  const [h, m] = hm.split(':').map(Number);
  const ap = h < 6 ? '凌晨' : h < 12 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : '晚上';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${ap} ${hh}:${String(m).padStart(2, '0')}`;
}

function clip(s: string, n: number): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n)}…` : flat;
}

function cleanDiary(raw: string): string {
  return raw
    .trim()
    .replace(/^```[\w-]*\s*\n?/g, '')
    .replace(/\n?```\s*$/g, '')
    .replace(/^#+\s*[^\n]*\n+/, '')
    .replace(/^["「『]+|["」』]+$/g, '')
    .replace(/\r/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 900);
}

/** 当天的「此刻」素材（quick 才算是此刻；账本/习惯等不混进来） */
function dayMoments(date: string) {
  return db
    .select()
    .from(lifeRecords)
    .all()
    .filter((r) => r.deletedAt == null && r.kind === 'quick' && r.date === date)
    .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99') || a.createdAt - b.createdAt);
}

/** 已经整理过的那一条（只认 23:30 + 此刻标签，避免误伤手写日记） */
function findAuto(date: string) {
  return (
    db
      .select()
      .from(diaries)
      .all()
      .find(
        (d) =>
          d.deletedAt == null &&
          d.date === date &&
          d.author === 'me' &&
          d.time === AUTO_TIME &&
          parseTags(d.tags).includes(AUTO_TAG),
      ) ?? null
  );
}

function stripEnd(s: string): string {
  return s.replace(/[。！？!?；;，,、\s]+$/u, '').trim();
}

function fallbackText(moments: ReturnType<typeof dayMoments>): string {
  const lines = moments.map((m) => {
    const t = m.time ? `${prettyTime(m.time)}，` : '';
    const title = stripEnd(clip(m.title, 70));
    const note = m.note && m.note !== m.title ? `，${stripEnd(clip(m.note, 70))}` : '';
    return `${t}${title}${note}。`;
  });
  return [`今天留下了 ${moments.length} 个此刻。`, '', ...lines].join('\n');
}

/** 最近几页自己的日记，给模型当语气参考（只给短摘，不泄全篇） */
function styleSamples(): string[] {
  return db
    .select()
    .from(diaries)
    .all()
    .filter((d) => d.deletedAt == null && d.author === 'me' && d.content.trim() && d.time !== AUTO_TIME)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 4)
    .map((d) => clip(d.content, 120));
}

export interface AutoDiaryResult {
  ok: boolean;
  reason?: 'empty' | 'exists' | 'failed';
  entryId?: string;
  content?: string;
  skipped?: boolean;
}

export async function generateDiaryFromMoments(
  date = localDate(),
  opts: { force?: boolean } = {},
): Promise<AutoDiaryResult> {
  const moments = dayMoments(date);
  if (moments.length === 0) return { ok: false, reason: 'empty' };

  const existing = findAuto(date);
  if (existing && !opts.force) {
    return { ok: true, reason: 'exists', entryId: existing.id, content: existing.content, skipped: true };
  }

  let content = '';
  try {
    const cfg = getModelConfig();
    const adapter = openaiCompatibleAdapter(getAdapterConfig());
    const material = moments.map((m) => {
      const bits = [m.time || '', m.title, m.note && m.note !== m.title ? m.note : ''].filter(Boolean);
      return `- ${bits.join('｜')}`;
    });
    const samples = styleSamples();
    const system = [
      '你是这个人的日记本。把今天散落的「此刻」整理成一篇日记。',
      '第一人称，像晚上坐下来随手写的一页；具体、克制、有一点温度。',
      '只使用给出的素材，不编造人物、地点、对话或情绪；宁可少写，也不要补不存在的细节。',
      '不要标题、不要列表、不要 Markdown、不要总结腔、不要「今天真是充实的一天」这类套话。',
      '可以按时间顺序，也可以从一个小画面写起；150~300 个汉字，分 2~4 段。',
    ].join('\n');
    const user = [
      `【日期】${date}`,
      samples.length ? `【我以前的日记语气】\n${samples.map((s) => `· ${s}`).join('\n')}` : '',
      `【今天的此刻】\n${material.join('\n')}`,
      '',
      '请直接写正文。',
    ]
      .filter(Boolean)
      .join('\n');
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ];
    const r = await adapter.complete({
      model: cfg.model,
      messages,
      temperature: Math.max(cfg.temperature ?? 0.8, 0.85),
      maxTokens: 700,
    });
    content = cleanDiary(r.content ?? '');
  } catch {
    content = '';
  }

  if (!content) content = fallbackText(moments);

  const ts = now();
  const book = db
    .select()
    .from(diaryBooks)
    .all()
    .filter((b) => b.deletedAt == null && b.kind === 'me')
    .sort((a, b) => a.sortOrder - b.sortOrder)[0];

  if (existing) {
    db.update(diaries)
      .set({
        content,
        bookId: existing.bookId || book?.id || '',
        tags: JSON.stringify([AUTO_TAG]),
        updatedAt: ts,
      })
      .where(eq(diaries.id, existing.id))
      .run();
    return { ok: true, entryId: existing.id, content };
  }

  const id = newId();
  db.insert(diaries)
    .values({
      id,
      date,
      author: 'me',
      content,
      bookId: book?.id ?? '',
      images: '[]',
      time: AUTO_TIME,
      mood: '',
      tags: JSON.stringify([AUTO_TAG]),
      createdAt: ts,
      updatedAt: ts,
    })
    .run();

  return { ok: true, entryId: id, content };
}

let running = false;

/** 到点跑一次；失败静默，明天再来 */
async function run(date: string) {
  if (running) return;
  running = true;
  try {
    const r = await generateDiaryFromMoments(date);
    if (r.ok) console.log(`[diary-auto] ${date} 已整理${r.skipped ? '（已存在）' : ''}`);
    else if (r.reason === 'empty') console.log(`[diary-auto] ${date} 没有此刻，跳过`);
    else console.warn(`[diary-auto] ${date} 整理失败`);
  } catch (err) {
    console.warn('[diary-auto] 整理失败', err instanceof Error ? err.message : err);
  } finally {
    running = false;
  }
}

function msUntilNext2330(): number {
  const n = new Date();
  const target = new Date(n);
  target.setHours(23, 30, 0, 0);
  if (target.getTime() <= n.getTime()) target.setDate(target.getDate() + 1);
  return target.getTime() - n.getTime();
}

/**
 * 23:30 定时器。挂到 server 启动时；不阻塞退出。
 * 如果启动时已经过了 23:30，补跑一次当天（只跑一次，已有条目会跳过）。
 */
export function startDiaryMomentScheduler(): void {
  const schedule = () => {
    const timer = setTimeout(async () => {
      await run(localDate());
      schedule();
    }, msUntilNext2330());
    timer.unref?.();
  };

  const n = new Date();
  const minutes = n.getHours() * 60 + n.getMinutes();
  if (minutes >= 23 * 60 + 30) {
    const catchUp = setTimeout(() => void run(localDate()), 15_000);
    catchUp.unref?.();
  }
  schedule();
}
