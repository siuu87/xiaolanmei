import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from '../db/client.js';
import { messages } from '../db/schema.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig, resolveStation, firstModel } from '../routes/stations.js';
import { getProfile, saveProfile } from './userProfile.js';

/**
 * 观察手记自动整理（2026-11-30）
 *
 * 低频拉取上次游标之后的新对话，让整理模型按 PDF 的 JSON 协议输出
 * {changed, changes, updated_markdown}，通过 userProfile 的五道校验后才落盘；
 * 失败不推进游标，避免丢一段对话。
 */

const DIR = join(process.cwd(), 'data', 'user-profile');
const CURSOR = join(DIR, 'cursor.json');
const LOCK = join(DIR, 'refresh.lock');
const MODEL = join(DIR, 'model.json');

interface CursorState {
  cursor: number; // 已处理的最后一条消息 createdAt
  lastRunAt: number | null;
  lastError: string | null;
}

function ensureDir() {
  if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true });
}

export function readCursor(): CursorState {
  ensureDir();
  try {
    return { cursor: 0, lastRunAt: null, lastError: null, ...JSON.parse(readFileSync(CURSOR, 'utf8')) };
  } catch {
    return { cursor: 0, lastRunAt: null, lastError: null };
  }
}

function writeCursor(state: CursorState) {
  ensureDir();
  writeFileSync(CURSOR, JSON.stringify(state, null, 2), 'utf8');
}

export function setAutoModel(model: string | null) {
  ensureDir();
  writeFileSync(MODEL, JSON.stringify({ model }), 'utf8');
}

function autoModel(): string | undefined {
  try {
    return (JSON.parse(readFileSync(MODEL, 'utf8')) as { model?: string }).model || undefined;
  } catch {
    return undefined;
  }
}

const AUTO_PROMPT = `你是「观察手记」的增量整理助手。你会收到：
1) 当前手记全文（固定六节 Markdown）；
2) 一批新的真实对话记录（用户发言为主要依据，AI 发言只作上下文）。

口吻：第一人称观察备忘，克制、利落、具体、准确；禁止抒情、心理测评腔、油腻或过度亲昵的外号。

必须遵守：
1. 保持 ## 1. 到 ## 6. 六节完整、按序，不可缺漏、改号、乱序或新增二级标题。
2. 每条以 "- " 开头，建议 60 字以内，单条严禁超过 200 字；1-5 节全文控制在 1200 字以内（硬上限 1500），新增时主动合并同类项、淘汰过时条目。
3. 第 6 节是观察池：首次出现且非本人明确自述的长期规律，只能写成 "- [MM-DD] 一句话观察" 放进第 6 节，严禁直接写进 1-5 节；第 6 节已有线索在新对话再次印证后，才升格进 1-5 节并从第 6 节移除；被推翻或长期不再出现就删除。
4. 禁写：阶段进度、临时日程、单次吃喝/点单吐槽、单次项目细节、单次冲突气话、流水账、排错步骤、过细敏感隐私。
5. 保留 1-5 节已有的长期特征，只做精简润色；新对话明确表明旧状态改变/过时时，直接改写或删除。
6. 如果这批对话没有值得沉淀的新长期特征，返回 changed:false、changes:[]、updated_markdown 原样返回。

只返回合法 JSON，不要 Markdown 代码围栏，不要额外说明：
{"changed":true,"changes":[{"op":"add_watch|promote|merge|update|remove","section":"章节名","summary":"简述改动"}],"updated_markdown":"完整的最新手记正文"}`;

function transcriptSince(cursor: number): { text: string; lastAt: number; count: number } {
  const rows = db
    .select()
    .from(messages)
    .all()
    .filter((m) => m.deletedAt == null && m.createdAt > cursor && (m.role === 'user' || m.role === 'assistant'))
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-240);

  const lines: string[] = [];
  let used = 0;
  for (const m of rows) {
    const body = String(m.content ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 900);
    if (!body) continue;
    const line = `${m.role === 'user' ? '用户' : 'AI'}：${body}`;
    if (used + line.length > 42_000) break;
    lines.push(line);
    used += line.length;
  }
  return {
    text: lines.join('\n'),
    lastAt: rows.length ? rows[rows.length - 1].createdAt : cursor,
    count: rows.length,
  };
}

function parseJson(text: string): {
  changed?: boolean;
  changes?: { op?: string; section?: string; summary?: string }[];
  updated_markdown?: string;
} | null {
  const raw = text.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

export interface RefreshResult {
  ok: boolean;
  changed?: boolean;
  count?: number;
  changes?: { op?: string; section?: string; summary?: string }[];
  message?: string;
  code?: string;
}

export function startUserProfileScheduler(): void {
  if (process.env.USER_PROFILE_AUTO === 'false') return;
  // 每 12 小时低频整理一次；启动后先等 30 分钟，避免部署瞬间打模型
  const run = () => {
    void refreshUserProfile().catch(() => {});
  };
  const first = setTimeout(run, 30 * 60_000);
  const timer = setInterval(run, 12 * 60 * 60_000);
  first.unref?.();
  timer.unref?.();
}

export async function refreshUserProfile(opts?: { force?: boolean; model?: string }): Promise<RefreshResult> {
  ensureDir();
  if (existsSync(LOCK) && !opts?.force) {
    let age = 0;
    try {
      age = Date.now() - Number(readFileSync(LOCK, 'utf8'));
    } catch {
      age = 0;
    }
    if (Number.isFinite(age) && age < 5 * 60_000) {
      return { ok: false, code: 'BUSY', message: '正在整理中，稍后再试' };
    }
  }
  writeFileSync(LOCK, String(Date.now()), 'utf8');
  const state = readCursor();
  try {
    const old = getProfile().markdown;
    const batch = transcriptSince(state.cursor);
    if (!batch.text) {
      writeCursor({ ...state, lastRunAt: Date.now(), lastError: null });
      return { ok: true, changed: false, count: 0, message: '没有新的对话需要整理' };
    }

    const station = resolveStation();
    const model = opts?.model?.trim() || autoModel() || firstModel(station) || getModelConfig().model;
    if (!model) return { ok: false, code: 'NO_MODEL', message: '没有可用模型' };

    const adapter = openaiCompatibleAdapter(getAdapterConfig(station?.id));
    const res = await adapter.complete({
      model,
      messages: [
        { role: 'system', content: AUTO_PROMPT },
        {
          role: 'user',
          content: `【当前手记】\n${old}\n\n【新对话】\n${batch.text}`,
        },
      ],
      temperature: 0.2,
      maxTokens: 4096,
    });

    const parsed = parseJson(res.content ?? '');
    if (!parsed || typeof parsed.changed !== 'boolean' || typeof parsed.updated_markdown !== 'string') {
      writeCursor({ ...state, lastRunAt: Date.now(), lastError: '整理结果不是合法 JSON' });
      return { ok: false, code: 'BAD_JSON', message: '整理结果不是合法 JSON，游标未推进' };
    }
    if (!parsed.changed) {
      writeCursor({ ...state, cursor: batch.lastAt, lastRunAt: Date.now(), lastError: null });
      return { ok: true, changed: false, count: batch.count, changes: parsed.changes ?? [] };
    }

    const saved = saveProfile(parsed.updated_markdown, false);
    if (!('ok' in saved)) {
      writeCursor({ ...state, lastRunAt: Date.now(), lastError: saved.message });
      return { ok: false, code: saved.code ?? 'INVALID', message: saved.message };
    }
    writeCursor({ ...state, cursor: batch.lastAt, lastRunAt: Date.now(), lastError: null });
    return { ok: true, changed: true, count: batch.count, changes: parsed.changes ?? [] };
  } catch (e) {
    const msg = (e as Error).message;
    writeCursor({ ...state, lastRunAt: Date.now(), lastError: msg });
    return { ok: false, code: 'MODEL_ERROR', message: msg };
  } finally {
    try {
      unlinkSync(LOCK);
    } catch {
      /* ignore */
    }
  }
}
