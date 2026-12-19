import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { automations } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import {
  AUTOMATION_FREQS,
  AUTOMATION_KINDS,
  computeNextRun,
  runAutomation,
  toAutomationDTO,
  type AutomationFreq,
  type AutomationKind,
} from '../services/automationRunner.js';

/**
 * M8（2026-12-19）：定时消息（E5）路由（契约 §4.2）。
 * - GET    /automations            列表（nextRunAt 升序，tie createdAt 升序）
 * - POST   /automations            新建（201）
 * - PATCH  /automations/:id        编辑（PATCH 也接受 kind：m8-fe 编辑表单与新建共用，未知字段忽略）
 * - DELETE /automations/:id        删除
 * - POST   /automations/:id/run    手动立即运行（不受开关/静音/安静时段限制；失败也 200）
 *
 * 校验失败统一 `{ error }` + 400；找不到统一 404 `{ error: '定时任务不存在' }`。
 */

const TITLE_MAX = 40;
const PROMPT_MAX = 500;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function parseKind(v: unknown): AutomationKind | null {
  return typeof v === 'string' && (AUTOMATION_KINDS as readonly string[]).includes(v)
    ? (v as AutomationKind)
    : null;
}

function parseFreq(v: unknown): AutomationFreq | null {
  return typeof v === 'string' && (AUTOMATION_FREQS as readonly string[]).includes(v)
    ? (v as AutomationFreq)
    : null;
}

/** 'HH:MM'（也接受 'H:MM'）→ 归一化 'HH:MM'；非法返回 null */
function normalizeTime(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (!Number.isInteger(h) || h < 0 || h > 23 || mi < 0 || mi > 59) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

function parseWeekday(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 6 ? v : null;
}

function readRow(id: string) {
  return db.select().from(automations).where(eq(automations.id, id)).get() ?? null;
}

interface NormalizedInput {
  title: string;
  kind: AutomationKind;
  prompt: string;
  freq: AutomationFreq;
  time: string;
  weekday: number | null;
  enabled: boolean;
}

type FieldResult = { ok: true; value: NormalizedInput } | { ok: false; error: string };

/**
 * 校验并归一化输入（POST 与 PATCH 合并后共用）。
 * base 为 PATCH 时的现有值；为 undefined 表示 POST。
 * 非 custom 的 prompt 一律存 ''；daily 的 weekday 一律存 null。
 */
function validateInput(
  body: Record<string, unknown>,
  base?: {
    title: string;
    kind: AutomationKind;
    prompt: string;
    freq: AutomationFreq;
    time: string;
    weekday: number | null;
    enabled: boolean;
  },
): FieldResult {
  const isPatch = base !== undefined;

  // title
  let title = base?.title ?? '';
  if (body.title !== undefined || !isPatch) {
    const raw = body.title;
    if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: 'title 不能为空' };
    title = raw.trim();
    if (title.length > TITLE_MAX) return { ok: false, error: `title 不能超过 ${TITLE_MAX} 字` };
  }

  // kind
  let kind: AutomationKind;
  if (body.kind !== undefined || !isPatch) {
    const k = parseKind(body.kind);
    if (k === null) return { ok: false, error: 'kind 不合法' };
    kind = k;
  } else {
    kind = base!.kind;
  }

  // prompt（custom 必填 ≤500；非 custom 忽略并存 ''）
  let prompt = '';
  if (kind === 'custom') {
    const raw = body.prompt !== undefined ? body.prompt : (base?.prompt ?? '');
    if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: 'custom 需要 prompt' };
    prompt = raw.trim();
    if (prompt.length > PROMPT_MAX) return { ok: false, error: `prompt 不能超过 ${PROMPT_MAX} 字` };
  }

  // freq
  let freq: AutomationFreq;
  if (body.freq !== undefined || !isPatch) {
    const f = parseFreq(body.freq);
    if (f === null) return { ok: false, error: 'freq 只能是 daily 或 weekly' };
    freq = f;
  } else {
    freq = base!.freq;
  }

  // time
  let time: string;
  if (body.time !== undefined || !isPatch) {
    const t = normalizeTime(body.time);
    if (t === null) return { ok: false, error: 'time 必须是 HH:MM' };
    time = t;
  } else {
    time = base!.time;
  }

  // weekday（weekly 必填 0-6；daily 忽略存 null）
  let weekday: number | null = null;
  if (freq === 'weekly') {
    const raw = body.weekday !== undefined ? body.weekday : (base?.weekday ?? null);
    const wd = parseWeekday(raw);
    if (wd === null) return { ok: false, error: 'weekday 只能是 0-6' };
    weekday = wd;
  }

  // enabled
  let enabled: boolean;
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') return { ok: false, error: 'enabled 必须是布尔值' };
    enabled = body.enabled;
  } else {
    enabled = base?.enabled ?? true;
  }

  return { ok: true, value: { title, kind, prompt, freq, time, weekday, enabled } };
}

export async function automationRoutes(app: FastifyInstance): Promise<void> {
  // 列表：nextRunAt 升序，tie createdAt 升序
  app.get('/automations', async () => {
    const items = db
      .select()
      .from(automations)
      .all()
      .sort((a, b) => a.nextRunAt - b.nextRunAt || a.createdAt - b.createdAt)
      .map(toAutomationDTO);
    return { items };
  });

  app.post('/automations', async (req, reply) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const checked = validateInput(body);
    if (!checked.ok) return reply.code(400).send({ error: checked.error });
    const v = checked.value;
    const ts = now();
    const id = newId();
    const nextRunAt = computeNextRun(v.freq, v.time, v.weekday, ts);
    db.insert(automations)
      .values({
        id,
        title: v.title,
        kind: v.kind,
        prompt: v.prompt,
        freq: v.freq,
        time: v.time,
        weekday: v.weekday,
        enabled: v.enabled,
        lastRunAt: null,
        lastStatus: null,
        lastResult: null,
        lastError: null,
        nextRunAt,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    const row = readRow(id);
    return reply.code(201).send({ automation: toAutomationDTO(row!) });
  });

  app.patch('/automations/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = readRow(id);
    if (!row) return reply.code(404).send({ error: '定时任务不存在' });
    const body = isPlainObject(req.body) ? req.body : {};
    const current = toAutomationDTO(row);
    const checked = validateInput(body, {
      title: current.title,
      kind: current.kind,
      prompt: current.prompt,
      freq: current.freq,
      time: current.time,
      weekday: current.weekday,
      enabled: current.enabled,
    });
    if (!checked.ok) return reply.code(400).send({ error: checked.error });
    const v = checked.value;

    // 计划变化（freq/time/weekday）或 disabled→enabled 时重算 nextRunAt
    const scheduleChanged =
      v.freq !== current.freq || v.time !== current.time || v.weekday !== current.weekday;
    const enabledBecame = !current.enabled && v.enabled;
    const ts = now();
    const nextRunAt = scheduleChanged || enabledBecame
      ? computeNextRun(v.freq, v.time, v.weekday, ts)
      : current.nextRunAt;

    db.update(automations)
      .set({
        title: v.title,
        kind: v.kind,
        prompt: v.prompt,
        freq: v.freq,
        time: v.time,
        weekday: v.weekday,
        enabled: v.enabled,
        nextRunAt,
        updatedAt: ts,
      })
      .where(eq(automations.id, id))
      .run();
    const fresh = readRow(id);
    return { automation: toAutomationDTO(fresh!) };
  });

  app.delete('/automations/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const result = db.delete(automations).where(eq(automations.id, id)).run();
    if (result.changes === 0) return reply.code(404).send({ error: '定时任务不存在' });
    return { ok: true };
  });

  app.post('/automations/:id/run', async (req, reply) => {
    const { id } = req.params as { id: string };
    // 手动运行：不受开关/静音/安静时段限制；不推送、不记事件；next_run_at 不变；失败也 200
    const dto = await runAutomation(id, { manual: true });
    if (!dto) return reply.code(404).send({ error: '定时任务不存在' });
    return { automation: dto };
  });
}
