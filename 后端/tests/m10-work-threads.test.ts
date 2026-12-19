import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase, migrateM10 } from '../src/db/client.js';
import {
  agentTasks,
  artifactVersions,
  artifacts,
  conversations,
  messages,
  notes,
  stations,
  tokenUsage,
  toolCalls,
  workTaskSteps,
  workTasks,
  workThreads,
} from '../src/db/schema.js';
import { workRoutes } from '../src/routes/work.js';
import { workThreadRoutes } from '../src/routes/workThreads.js';
import { chatRoutes } from '../src/routes/chat.js';
import { setSetting } from '../src/routes/settings.js';
import {
  RESEARCH_FALLBACK_STEPS,
  THREAD_STEPS,
  buildWorkThreadContext,
  extractSources,
  isThreadRunning,
  parseResearchPlan,
  recoverStaleWorkRuns,
  stopWorkThread,
  waitForWorkThread,
} from '../src/services/workRunner.js';

/**
 * M10 后端测试（E7 并行工作线程 + E10 研究 / 多步任务）：
 * - 纯函数：extractSources / parseResearchPlan / buildWorkThreadContext；
 * - 路由与状态机：POST/GET/stop/read/DELETE /work/threads、PUT plan、PATCH failed、retry、DELETE task；
 * - runner 端到端：起本地 HTTP mock 作为 LLM 端点（流式 SSE + 非流式计划 + 供 web_fetch 抓取的页面），
 *   覆盖 3 步执行、工具白名单/权限治理、artifact_save 归档、来源抽取、失败 retry、停止收敛、并发上限。
 * 注意：本文件只使用临时库（_setup.ts 设置 DATABASE_PATH）与内存 mock，不触碰真实库 / 3001 进程。
 */

/* ───────────────────────── 测试用 DTO 类型 ───────────────────────── */

interface SourceDTO {
  url: string;
  title: string;
}

interface ThreadDTO {
  id: string;
  title: string;
  prompt: string;
  mode: string;
  status: string;
  taskId: string | null;
  artifactId: string | null;
  summary: string;
  sources: SourceDTO[];
  conversationId: string | null;
  error: string | null;
  unread: boolean;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

interface StepDTO {
  id: string;
  idx: number;
  title: string;
  status: string;
  detail: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}

interface ArtifactMetaDTO {
  id: string;
  title: string;
  kind: string;
  lang: string | null;
  version: number;
  conversationId: string | null;
  taskId: string | null;
  projectId: string | null;
  source: string;
  contentLength: number;
  createdAt: number;
  updatedAt: number;
}

interface ArtifactDetailDTO extends ArtifactMetaDTO {
  content: string;
  versions: { version: number; note: string | null; createdAt: number; contentLength: number }[];
}

interface TaskDTO {
  id: string;
  title: string;
  goal: string | null;
  status: string;
  summary: string | null;
  taskType: string;
  sources: SourceDTO[];
  conversationId: string | null;
  projectId: string | null;
  createdAt: number;
  updatedAt: number;
  steps: StepDTO[];
}

interface ThreadDetailDTO {
  thread: ThreadDTO;
  task: TaskDTO | null;
  artifact: ArtifactMetaDTO | null;
}

/* ───────────────────────── mock LLM / 页面服务 ───────────────────────── */

interface StreamScenario {
  text?: string;
  toolCalls?: { name: string; args?: Record<string, unknown> }[];
}

interface HeldResp {
  res: ServerResponse;
  sc: StreamScenario;
}

const DEFAULT_PLAN = '["检索资料","核对来源","撰写报告"]';
const DEFAULT_STREAM_TEXT = '默认完成';

let planResponse = DEFAULT_PLAN;
let planErrorStatus: number | null = null;
let streamQueue: StreamScenario[] = [];
let streamErrorStatus: number | null = null;
let streamHold = false;
let held: HeldResp[] = [];
let pageText = '';
let mockRequests: { url: string; body: any }[] = [];
let mockPort = 0;
let app: FastifyInstance;
let dbFile = '';
let server: Server;

function sendStream(res: ServerResponse, sc: StreamScenario): void {
  if (res.destroyed || res.writableEnded) return;
  try {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    if (sc.text) {
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: sc.text } }] })}\n\n`);
    }
    if (sc.toolCalls && sc.toolCalls.length > 0) {
      sc.toolCalls.forEach((tc, i) => {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: i,
                      id: `call_mock_${i + 1}`,
                      type: 'function',
                      function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
      });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
    } else {
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  } catch {
    try {
      res.destroy();
    } catch {
      /* ignore */
    }
  }
}

function releaseHeld(): void {
  streamHold = false;
  const list = held.splice(0);
  for (const h of list) sendStream(h.res, h.sc);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
    });
    req.on('end', () => resolve(raw));
  });
}

const mockServer: Server = createServer((req, res) => {
  void (async () => {
    try {
      const raw = await readBody(req);
      let body: any = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      const url = req.url ?? '';
      mockRequests.push({ url, body });

      // web_fetch 抓取用的静态页面
      if (url.startsWith('/page')) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(pageText);
        return;
      }

      if (url.includes('/chat/completions')) {
        const streaming = body.stream === true;
        if (!streaming) {
          // 非流式：研究计划生成（complete）
          if (planErrorStatus != null) {
            res.writeHead(planErrorStatus, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'mock 计划错误' } }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'mock-completion',
              object: 'chat.completion',
              choices: [{ index: 0, message: { role: 'assistant', content: planResponse }, finish_reason: 'stop' }],
            }),
          );
          return;
        }
        // 流式：步骤执行
        if (streamErrorStatus != null) {
          res.writeHead(streamErrorStatus, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'mock 模型错误' } }));
          return;
        }
        const sc = streamQueue.shift() ?? { text: DEFAULT_STREAM_TEXT };
        if (streamHold) {
          held.push({ res, sc });
          res.on('close', () => {
            held = held.filter((h) => h.res !== res);
          });
          return;
        }
        sendStream(res, sc);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    } catch {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    }
  })();
});

/* ───────────────────────── 通用 helper ───────────────────────── */

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function inject(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  const opts: Record<string, unknown> = { method, url: `/api${url}` };
  if (payload !== undefined) opts.payload = payload;
  return app.inject(opts as any);
}

async function getThreadDetail(id: string): Promise<ThreadDetailDTO> {
  const res = await inject('GET', `/work/threads/${id}`);
  assert.equal(res.statusCode, 200, `GET /work/threads/${id} 应为 200：${res.body}`);
  return res.json() as ThreadDetailDTO;
}

async function createThread(payload: Record<string, unknown>): Promise<{ thread: ThreadDTO; task: TaskDTO }> {
  const res = await inject('POST', '/work/threads', payload);
  assert.equal(res.statusCode, 201, `POST /work/threads 应为 201：${res.body}`);
  return res.json() as { thread: ThreadDTO; task: TaskDTO };
}

function seedThread(over: Partial<typeof workThreads.$inferInsert> & { id: string }): void {
  const ts = over.createdAt ?? 1000;
  db.insert(workThreads)
    .values({
      id: over.id,
      title: over.title ?? 'seed-thread',
      prompt: over.prompt ?? 'seed prompt',
      mode: over.mode ?? 'thread',
      status: over.status ?? 'done',
      taskId: over.taskId ?? null,
      artifactId: over.artifactId ?? null,
      summary: over.summary ?? '',
      sources: over.sources ?? '[]',
      conversationId: over.conversationId ?? null,
      seenAt: over.seenAt ?? null,
      error: over.error ?? null,
      createdAt: ts,
      updatedAt: over.updatedAt ?? ts,
      finishedAt: over.finishedAt ?? null,
      deletedAt: over.deletedAt ?? null,
    })
    .run();
}

function seedTask(over: Partial<typeof workTasks.$inferInsert> & { id: string }): void {
  const ts = over.createdAt ?? 1000;
  db.insert(workTasks)
    .values({
      id: over.id,
      conversationId: over.conversationId ?? null,
      projectId: over.projectId ?? null,
      title: over.title ?? 'seed-task',
      goal: over.goal ?? 'seed goal',
      status: over.status ?? 'running',
      summary: over.summary ?? null,
      taskType: over.taskType ?? 'thread',
      sources: over.sources ?? '[]',
      createdAt: ts,
      updatedAt: over.updatedAt ?? ts,
      deletedAt: over.deletedAt ?? null,
    })
    .run();
}

function seedStep(
  taskId: string,
  idx: number,
  title: string,
  status: string,
  over: Partial<typeof workTaskSteps.$inferInsert> = {},
): void {
  db.insert(workTaskSteps)
    .values({
      id: over.id ?? `step-${taskId}-${idx}`,
      taskId,
      idx,
      title,
      status,
      detail: over.detail ?? null,
      startedAt: over.startedAt ?? null,
      finishedAt: over.finishedAt ?? null,
    })
    .run();
}

function noRunningSteps(task: TaskDTO): void {
  for (const s of task.steps) {
    assert.notEqual(s.status, 'running', `步骤 ${s.idx} 不应残留 running`);
  }
}

function threadRow(id: string) {
  return db.select().from(workThreads).all().find((t) => t.id === id);
}

/* ───────────────────────── 生命周期 ───────────────────────── */

async function cleanupRuns(): Promise<void> {
  // 先停掉任何仍在跑的线程（被 hold 的 fetch 会被 abort）
  const running = db
    .select()
    .from(workThreads)
    .all()
    .filter((t) => t.status === 'running');
  for (const t of running) {
    await stopWorkThread(t.id);
  }
  streamHold = false;
  for (const h of held.splice(0)) {
    try {
      h.res.destroy();
    } catch {
      /* ignore */
    }
  }
  streamErrorStatus = null;
  streamQueue = [];
  planErrorStatus = null;
  planResponse = DEFAULT_PLAN;
  mockRequests = [];
  pageText = '';
}

function resetRows(): void {
  db.delete(artifactVersions).run();
  db.delete(artifacts).run();
  db.delete(workTaskSteps).run();
  db.delete(workThreads).run();
  db.delete(workTasks).run();
  db.delete(notes).run();
  db.delete(toolCalls).run();
  db.delete(tokenUsage).run();
  db.delete(agentTasks).run();
  db.delete(messages).run();
  db.delete(conversations).run();
  setSetting('tool.permissions', {});
  setSetting('tool.allowList', []);
  setSetting('ui.ai.preset', null);
}

before(async () => {
  dbFile = path.join(os.tmpdir(), `xiaolanmei-m10-test-${process.pid}.db`);
  initDatabase();

  await new Promise<void>((resolve) => {
    mockServer.listen(0, '127.0.0.1', () => resolve());
  });
  mockPort = (mockServer.address() as AddressInfo).port;

  db.delete(stations).run();
  setSetting('api.baseUrl', `http://127.0.0.1:${mockPort}/v1`);
  setSetting('api.apiKey', 'test-key');
  setSetting('model.default', 'mock-model');
  setSetting('model.viaPhone', false);
  setSetting('tool.permissions', {});
  setSetting('tool.allowList', []);
  setSetting('ui.ai.preset', null);

  app = Fastify();
  await app.register(workRoutes, { prefix: '/api' });
  await app.register(workThreadRoutes, { prefix: '/api' });
  await app.register(chatRoutes, { prefix: '/api' });
  await app.ready();
});

beforeEach(async () => {
  await cleanupRuns();
  resetRows();
});

after(async () => {
  await cleanupRuns();
  await app.close();
  await new Promise<void>((resolve) => {
    try {
      mockServer.closeAllConnections?.();
    } catch {
      /* ignore */
    }
    mockServer.close(() => resolve());
  });
  try {
    (db.$client as unknown as { close?: () => void }).close?.();
  } catch {
    /* ignore */
  }
  for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch {
      /* ignore */
    }
  }
});

/* ═════════════════════════ 1. 纯函数 ═════════════════════════ */

test('extractSources：markdown 链接 title / 前缀 title / 去重补全 / 顺序', () => {
  const text1 =
    '先看 [官方文档](https://example.com/a)。\n' +
    '参考链接：https://example.com/b\n' +
    '另外看 https://example.com/c。\n' +
    'https://example.com/no-title';
  const text2 = '再次出现 https://example.com/b 和 [补标题](https://example.com/c) 以及 https://example.com/extra,';
  const out = extractSources([text1, text2], ['https://example.com/d', 'https://example.com/a']);

  assert.deepEqual(
    out.map((s) => s.url),
    [
      'https://example.com/a',
      'https://example.com/b',
      'https://example.com/c',
      'https://example.com/no-title',
      'https://example.com/extra',
      'https://example.com/d',
    ],
  );
  assert.deepEqual(
    out.map((s) => s.title),
    ['官方文档', '参考链接', '补标题', '', '', ''],
  );

  // 已有 title 不被后续覆盖；空 title 可被后续前缀补全
  assert.deepEqual(extractSources(['参考：https://example.com/fill'], []), [
    { url: 'https://example.com/fill', title: '参考' },
  ]);
  assert.deepEqual(extractSources(['https://example.com/fill', '参考：https://example.com/fill'], []), [
    { url: 'https://example.com/fill', title: '参考' },
  ]);
  assert.deepEqual(extractSources(['[正式标题](https://example.com/keep)', '参考：https://example.com/keep'], []), [
    { url: 'https://example.com/keep', title: '正式标题' },
  ]);
});

test('extractSources：前缀 title 规则（：/:/—/-、≤30 字、含 URL 不取、尾部标点归一）', () => {
  const longPrefix = '长'.repeat(31);
  const text =
    '参考：https://example.com/t1\n' +
    '来源:https://example.com/t2\n' +
    '出处—https://example.com/t3\n' +
    '链接-https://example.com/t4\n' +
    '：https://example.com/t5\n' +
    `${longPrefix}：https://example.com/t6\n` +
    '看看 https://example.com/t7。\n' +
    '前文 https://example.com/t8，\n' +
    'https://example.com/x 和 https://example.com/y';
  const out = extractSources([text], []);
  const byUrl = new Map(out.map((s) => [s.url, s.title]));

  assert.equal(byUrl.get('https://example.com/t1'), '参考');
  assert.equal(byUrl.get('https://example.com/t2'), '来源');
  assert.equal(byUrl.get('https://example.com/t3'), '出处');
  assert.equal(byUrl.get('https://example.com/t4'), '链接');
  assert.equal(byUrl.get('https://example.com/t5'), '');
  assert.equal(byUrl.get('https://example.com/t6'), '');
  // 句号/逗号等尾部标点不进入 URL
  assert.equal(byUrl.get('https://example.com/t7'), '');
  assert.equal(byUrl.get('https://example.com/t8'), '');
  assert.equal(byUrl.get('https://example.com/x'), '');
  assert.equal(byUrl.get('https://example.com/y'), '');
  assert.ok(!byUrl.has('https://example.com/t7。'));
  assert.ok(!byUrl.has('https://example.com/t8，'));

  // 尾部标点：。，；：！？ 都应剥离
  for (const punct of ['。', '，', '；', '：', '！', '？']) {
    const r = extractSources([`https://example.com/p${punct} 结束`], []);
    assert.deepEqual(r, [{ url: 'https://example.com/p', title: '' }], `标点 ${punct} 应被剥离`);
  }
});

test('extractSources：上限 20、urls 参数续接、去重保序', () => {
  const lines = Array.from({ length: 25 }, (_, i) => `https://example.com/u${i + 1}`).join('\n');
  const out = extractSources([lines], ['https://example.com/u2', 'https://example.com/extra']);
  assert.equal(out.length, 20);
  assert.equal(out[0].url, 'https://example.com/u1');
  assert.equal(out[19].url, 'https://example.com/u20');
  assert.ok(!out.some((s) => s.url === 'https://example.com/extra'));

  // 文本不足 20 时 urls 参数补足，且去重
  const out2 = extractSources(['https://example.com/a1'], ['https://example.com/a2', 'https://example.com/a1', 'https://example.com/a3']);
  assert.deepEqual(
    out2.map((s) => s.url),
    ['https://example.com/a1', 'https://example.com/a2', 'https://example.com/a3'],
  );
  // 空输入
  assert.deepEqual(extractSources([], []), []);
});

test('parseResearchPlan：正常解析 / prose 包裹 / 去重截断 / 非法兜底', () => {
  assert.deepEqual(parseResearchPlan('["检索相关文献","核对关键事实","撰写研究报告"]'), [
    '检索相关文献',
    '核对关键事实',
    '撰写研究报告',
  ]);
  assert.deepEqual(
    parseResearchPlan('好的，计划如下：\n["检索相关文献","核对关键事实","撰写研究报告"]\n请确认。'),
    ['检索相关文献', '核对关键事实', '撰写研究报告'],
  );
  // 去重 + 截断到 5 步
  assert.deepEqual(parseResearchPlan('[" a ","b","a","c","d","e","f"]'), ['a', 'b', 'c', 'd', 'e']);
  // 过滤非字符串 / 空串
  assert.deepEqual(parseResearchPlan('["a", 1, null, "b", "  ", "c"]'), ['a', 'b', 'c']);
  // 不足 3 条 → null
  assert.equal(parseResearchPlan('["a","b"]'), null);
  assert.equal(parseResearchPlan('[]'), null);
  // 无数组 / 非法
  assert.equal(parseResearchPlan('抱歉，这次没想好步骤。'), null);
  assert.equal(parseResearchPlan(''), null);
  // 数组后附带说明（含其它 [..]）仍应取到计划数组
  assert.deepEqual(parseResearchPlan('["检索","核对","撰写"]（依据 [1]）'), ['检索', '核对', '撰写']);
  assert.deepEqual(parseResearchPlan('["a","b","c"] 说明 ["x","y"]'), ['a', 'b', 'c']);
});

/* ═════════════════════════ 2. 迁移 ═════════════════════════ */

test('migrateM10 幂等：重复调用 / 重复 initDatabase 不抛错且数据保留', async () => {
  seedTask({ id: 'mig-task', title: '迁移任务', status: 'done', taskType: 'research', sources: '[{"url":"https://example.com/m","title":"M"}]' });
  seedThread({ id: 'mig-thread', title: '迁移线程', prompt: 'p', taskId: 'mig-task', status: 'done', summary: 's' });

  assert.doesNotThrow(() => migrateM10());
  assert.doesNotThrow(() => migrateM10());
  assert.doesNotThrow(() => initDatabase());
  assert.doesNotThrow(() => initDatabase());

  const task = db.select().from(workTasks).all().find((t) => t.id === 'mig-task');
  assert.equal(task?.taskType, 'research');
  assert.equal(task?.sources, '[{"url":"https://example.com/m","title":"M"}]');
  const thread = threadRow('mig-thread');
  assert.equal(thread?.title, '迁移线程');
  assert.equal(thread?.summary, 's');

  // work_threads 表可用（可插入 / 可查询）
  seedThread({ id: 'mig-thread-2', title: '第二个', prompt: 'p2', status: 'error', error: 'x' });
  assert.equal(threadRow('mig-thread-2')?.error, 'x');
});

/* ═════════════════════════ 3. 创建校验 / 标题 / 列表 ═════════════════════════ */

test('POST /work/threads 参数校验：400 文案与顺序、校验失败不落库', async () => {
  const bad: [Record<string, unknown>, string][] = [
    [{}, 'prompt 必填'],
    [{ prompt: '   ' }, 'prompt 必填'],
    [{ prompt: 123 }, 'prompt 必填'],
    [{ prompt: 'x'.repeat(2001) }, 'prompt 太长了（最多 2000 字）'],
    [{ prompt: 'x', mode: 'bad' }, 'mode 只能是 thread 或 research'],
    [{ prompt: 'x', mode: '' }, 'mode 只能是 thread 或 research'],
    [{ mode: 'bad' }, 'prompt 必填'],
  ];
  for (const [payload, error] of bad) {
    const res = await inject('POST', '/work/threads', payload);
    assert.equal(res.statusCode, 400, `payload=${JSON.stringify(payload)} 应 400：${res.body}`);
    assert.deepEqual(res.json(), { error }, `payload=${JSON.stringify(payload)} 文案`);
  }
  // 校验失败不落库
  assert.equal(db.select().from(workThreads).all().length, 0);
  assert.equal(db.select().from(workTasks).all().length, 0);

  // prompt 恰好 2000 字可创建（边界）；随后让模型报错快速收敛
  streamErrorStatus = 400;
  const ok = await createThread({ prompt: 'a'.repeat(2000) });
  assert.equal(ok.thread.title, 'a'.repeat(20));
  await waitForWorkThread(ok.thread.id);
  assert.equal(threadRow(ok.thread.id)?.status, 'error');
});

test('标题派生与 GET /work/threads 列表 limit 夹取', async () => {
  streamErrorStatus = 400;

  const longPrompt = '  帮我   研究一下   这个很长很长很长很长很长很长的问题  ';
  const t1 = await createThread({ prompt: longPrompt });
  await waitForWorkThread(t1.thread.id);
  const expectedDefault = longPrompt.trim().replace(/\s+/g, ' ').slice(0, 20);
  assert.equal(t1.thread.title, expectedDefault);

  await sleep(5);
  const t2 = await createThread({ prompt: 'p2', title: '  我的标题  ' });
  await waitForWorkThread(t2.thread.id);
  assert.equal(t2.thread.title, '我的标题');

  await sleep(5);
  const t3 = await createThread({ prompt: 'p3', title: '长'.repeat(50) });
  await waitForWorkThread(t3.thread.id);
  assert.equal(t3.thread.title, '长'.repeat(40));

  await sleep(5);
  const t4 = await createThread({ prompt: 'p4', title: '   ' });
  await waitForWorkThread(t4.thread.id);
  assert.equal(t4.thread.title, 'p4');

  // 顺序：createdAt 倒序
  const all = (await inject('GET', '/work/threads')).json() as { threads: ThreadDTO[] };
  assert.equal(all.threads.length, 4);
  assert.deepEqual(
    all.threads.map((t) => t.id),
    [t4.thread.id, t3.thread.id, t2.thread.id, t1.thread.id],
  );

  // limit 夹取：默认 30；≤0 夹到 1；非法回默认；超大夹到 100
  const lim1 = (await inject('GET', '/work/threads?limit=1')).json() as { threads: ThreadDTO[] };
  assert.deepEqual(lim1.threads.map((t) => t.id), [t4.thread.id]);
  const lim2 = (await inject('GET', '/work/threads?limit=2')).json() as { threads: ThreadDTO[] };
  assert.deepEqual(lim2.threads.map((t) => t.id), [t4.thread.id, t3.thread.id]);
  const lim0 = (await inject('GET', '/work/threads?limit=0')).json() as { threads: ThreadDTO[] };
  assert.deepEqual(lim0.threads.map((t) => t.id), [t4.thread.id]);
  const limAbc = (await inject('GET', '/work/threads?limit=abc')).json() as { threads: ThreadDTO[] };
  assert.equal(limAbc.threads.length, 4);
  const limBig = (await inject('GET', '/work/threads?limit=999')).json() as { threads: ThreadDTO[] };
  assert.equal(limBig.threads.length, 4);

  // 软删一条后列表不再包含
  const del = await inject('DELETE', `/work/threads/${t2.thread.id}`);
  assert.equal(del.statusCode, 200);
  const afterDel = (await inject('GET', '/work/threads')).json() as { threads: ThreadDTO[] };
  assert.equal(afterDel.threads.length, 3);
  assert.ok(!afterDel.threads.some((t) => t.id === t2.thread.id));
});

test('线程 404 文案：详情 / 停止 / 已读 / 删除 / 改计划', async () => {
  for (const [method, url] of [
    ['GET', '/work/threads/nope'],
    ['POST', '/work/threads/nope/stop'],
    ['POST', '/work/threads/nope/read'],
    ['DELETE', '/work/threads/nope'],
  ] as const) {
    const res = await inject(method, url);
    assert.equal(res.statusCode, 404, `${method} ${url} 应 404`);
    assert.deepEqual(res.json(), { error: '线程不存在' });
  }
  const plan = await inject('PUT', '/work/tasks/nope/plan', { steps: ['a'] });
  assert.equal(plan.statusCode, 404);
  assert.deepEqual(plan.json(), { error: '任务不存在' });
});

/* ═════════════════════════ 4. 研究计划（research 模式） ═════════════════════════ */

test('research：LLM 计划解析 → 3 步执行；失败时保留 pending 现场', async () => {
  planResponse = '好的，计划如下：\n["检索相关文献","核对关键事实","撰写研究报告"]';
  streamErrorStatus = 400;

  const created = await createThread({ prompt: '研究一下 AI 陪伴产品', mode: 'research' });
  assert.equal(created.thread.mode, 'research');
  assert.equal(created.task.taskType, 'research');
  assert.deepEqual(
    created.task.steps.map((s) => s.title),
    ['检索相关文献', '核对关键事实', '撰写研究报告'],
  );

  // 计划请求是非流式 complete，且带规划 system prompt
  const planReqs = mockRequests.filter((r) => r.url === '/v1/chat/completions' && r.body.stream !== true);
  assert.equal(planReqs.length, 1);
  assert.equal(planReqs[0].body.messages[0].role, 'system');
  assert.ok(String(planReqs[0].body.messages[0].content).includes('任务规划助手'));
  assert.equal(planReqs[0].body.messages[1].content, '研究一下 AI 陪伴产品');

  await waitForWorkThread(created.thread.id);

  const detail = await getThreadDetail(created.thread.id);
  assert.equal(detail.thread.status, 'error');
  assert.equal(detail.thread.unread, true);
  assert.ok(String(detail.thread.error).includes('模型服务错误 (400)'));
  assert.equal(detail.task?.status, 'failed');
  assert.equal(detail.task?.taskType, 'research');
  assert.equal(detail.task?.steps[0].status, 'failed');
  assert.ok((detail.task?.steps[0].detail ?? '').length > 0);
  assert.equal(detail.task?.steps[1].status, 'pending');
  assert.equal(detail.task?.steps[2].status, 'pending');
  assert.equal(detail.artifact, null);
});

test('research：计划非法 / 计划请求失败 → 兜底 4 步；计划合法且执行成功 → done + 归档', async () => {
  // (a) 模型输出不是合法计划 → 兜底 4 步
  planResponse = '抱歉，这次没想好步骤。';
  streamErrorStatus = 400;
  const a = await createThread({ prompt: '研究二号', mode: 'research' });
  assert.deepEqual(
    a.task.steps.map((s) => s.title),
    [...RESEARCH_FALLBACK_STEPS],
  );
  await waitForWorkThread(a.thread.id);
  assert.equal(threadRow(a.thread.id)?.status, 'error');

  // (b) 计划请求直接 400 → 兜底 4 步
  planErrorStatus = 400;
  const b = await createThread({ prompt: '研究三号', mode: 'research' });
  assert.deepEqual(
    b.task.steps.map((s) => s.title),
    [...RESEARCH_FALLBACK_STEPS],
  );
  await waitForWorkThread(b.thread.id);
  assert.equal(threadRow(b.thread.id)?.status, 'error');

  // (c) 计划合法 + 执行成功 → 3 步全 done，兜底归档 artifact，来源从产出内容抽取
  planErrorStatus = null;
  streamErrorStatus = null;
  planResponse = '["检索相关文献","核对关键事实","撰写研究报告"]';
  streamQueue = [
    { text: '已完成检索。' },
    { text: '已核对事实。' },
    { text: '# 报告\n\n结论：值得做。\n\n来源：https://example.com/r1' },
  ];
  const c = await createThread({ prompt: '研究四号', mode: 'research' });
  await waitForWorkThread(c.thread.id);

  const detail = await getThreadDetail(c.thread.id);
  assert.equal(detail.thread.status, 'done');
  assert.equal(detail.task?.status, 'done');
  assert.equal(detail.task?.taskType, 'research');
  assert.deepEqual(
    detail.task?.steps.map((s) => s.status),
    ['done', 'done', 'done'],
  );
  assert.ok(detail.artifact);
  assert.equal(detail.artifact?.title, '研究四号');
  assert.equal(detail.artifact?.kind, 'doc');
  assert.deepEqual(detail.thread.sources, [{ url: 'https://example.com/r1', title: '来源' }]);
  assert.equal(detail.thread.summary, '# 报告 结论：值得做。 来源：https://example.com/r1');
  assert.equal(detail.thread.unread, true);
});

/* ═════════════════════════ 5. 停止 / 已读 / 删除 / 并发 ═════════════════════════ */

test('停止线程：running → stopped，task cancelled，步骤全 skipped，无 running 残留；再 stop 409', async () => {
  streamHold = true;
  const created = await createThread({ prompt: '做一个长期任务' });
  const id = created.thread.id;
  const taskId = created.task.id;

  let detail = await getThreadDetail(id);
  assert.equal(detail.thread.status, 'running');
  assert.equal(detail.thread.unread, false);
  assert.equal(detail.task?.status, 'running');
  assert.equal(detail.task?.steps[0].status, 'running');
  assert.equal(detail.task?.steps[1].status, 'pending');
  assert.equal(detail.task?.steps[2].status, 'pending');
  assert.equal(isThreadRunning(id), true);

  const stop = await inject('POST', `/work/threads/${id}/stop`);
  assert.equal(stop.statusCode, 200, stop.body);
  const stopped = (stop.json() as { thread: ThreadDTO }).thread;
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.finishedAt != null, true);
  assert.equal(stopped.error, null);

  detail = await getThreadDetail(id);
  assert.equal(detail.thread.status, 'stopped');
  assert.equal(detail.thread.unread, true);
  assert.equal(detail.task?.status, 'cancelled');
  assert.deepEqual(
    detail.task?.steps.map((s) => s.status),
    ['skipped', 'skipped', 'skipped'],
  );
  noRunningSteps(detail.task!);
  assert.equal(isThreadRunning(id), false);
  assert.equal(threadRow(id)?.status, 'stopped');

  // 再 stop → 409
  const again = await inject('POST', `/work/threads/${id}/stop`);
  assert.equal(again.statusCode, 409);
  assert.deepEqual(again.json(), { error: '线程已经结束了' });

  // 释放被 hold 的响应：不得把已停止的线程改回 done；不产生 unhandledRejection
  releaseHeld();
  await sleep(50);
  detail = await getThreadDetail(id);
  assert.equal(detail.thread.status, 'stopped');
  assert.equal(detail.task?.status, 'cancelled');
  assert.equal(db.select().from(artifacts).all().length, 0);
  assert.equal(isThreadRunning(id), false);
});

test('已读：unread 计算、read 幂等且不触碰 updatedAt', async () => {
  streamErrorStatus = 400;
  const created = await createThread({ prompt: '失败线程' });
  const id = created.thread.id;
  await waitForWorkThread(id);

  let detail = await getThreadDetail(id);
  assert.equal(detail.thread.status, 'error');
  assert.equal(detail.thread.unread, true);

  const before = threadRow(id)!;
  await sleep(8);
  const r1 = await inject('POST', `/work/threads/${id}/read`);
  assert.equal(r1.statusCode, 200, r1.body);
  const t1 = (r1.json() as { thread: ThreadDTO }).thread;
  assert.equal(t1.unread, false);
  const seen1 = threadRow(id)!.seenAt;
  assert.notEqual(seen1, null);
  assert.equal(threadRow(id)!.updatedAt, before.updatedAt, 'read 不应触碰 updatedAt');

  await sleep(8);
  const r2 = await inject('POST', `/work/threads/${id}/read`);
  assert.equal(r2.statusCode, 200);
  assert.equal(threadRow(id)!.seenAt, seen1, 'read 幂等：seenAt 不变');
  assert.equal(threadRow(id)!.updatedAt, before.updatedAt);

  detail = await getThreadDetail(id);
  assert.equal(detail.thread.unread, false);
});

test('删除线程（软删）：运行中先收敛再软删；task 保留 cancelled；再删 404', async () => {
  streamHold = true;
  const created = await createThread({ prompt: '要删的线程' });
  const id = created.thread.id;
  const taskId = created.task.id;
  assert.equal(isThreadRunning(id), true);

  const del = await inject('DELETE', `/work/threads/${id}`);
  assert.equal(del.statusCode, 200, del.body);
  assert.deepEqual(del.json(), { ok: true });

  const row = threadRow(id)!;
  assert.notEqual(row.deletedAt, null);
  assert.equal(row.status, 'stopped');
  assert.equal(isThreadRunning(id), false);

  const detail = await inject('GET', `/work/threads/${id}`);
  assert.equal(detail.statusCode, 404);
  assert.deepEqual(detail.json(), { error: '线程不存在' });

  // task 保留并收敛为 cancelled；步骤无 running/pending
  const taskRow = db.select().from(workTasks).all().find((t) => t.id === taskId)!;
  assert.equal(taskRow.status, 'cancelled');
  assert.equal(taskRow.deletedAt, null);
  const steps = db.select().from(workTaskSteps).all().filter((s) => s.taskId === taskId);
  assert.deepEqual(
    steps.map((s) => s.status),
    ['skipped', 'skipped', 'skipped'],
  );
  // 列表不含；任务列表仍含该任务
  const list = (await inject('GET', '/work/threads')).json() as { threads: ThreadDTO[] };
  assert.equal(list.threads.length, 0);
  const tasks = (await inject('GET', '/work/tasks')).json() as { items: TaskDTO[] };
  assert.ok(tasks.items.some((t) => t.id === taskId));

  // 再删 → 404；release 后无副作用
  const again = await inject('DELETE', `/work/threads/${id}`);
  assert.equal(again.statusCode, 404);
  assert.deepEqual(again.json(), { error: '线程不存在' });

  releaseHeld();
  await sleep(50);
  assert.equal(threadRow(id)?.status, 'stopped');
  assert.equal(isThreadRunning(id), false);

  // 已结束的线程可删除（软删），task 保留原状态
  streamErrorStatus = 400;
  const failed = await createThread({ prompt: '失败后删除' });
  await waitForWorkThread(failed.thread.id);
  const del2 = await inject('DELETE', `/work/threads/${failed.thread.id}`);
  assert.equal(del2.statusCode, 200);
  assert.equal(threadRow(failed.thread.id)?.status, 'error');
  assert.equal(db.select().from(workTasks).all().find((t) => t.id === failed.task.id)?.status, 'failed');
});

test('并发上限：同时最多 3 条 running，第 4 条 409；释放后全部 done', async () => {
  streamHold = true;
  const a = await createThread({ prompt: '并发一' });
  const b = await createThread({ prompt: '并发二' });
  const c = await createThread({ prompt: '并发三' });
  for (const t of [a, b, c]) {
    assert.equal(t.thread.status, 'running');
    assert.equal(isThreadRunning(t.thread.id), true);
  }
  const d = await inject('POST', '/work/threads', { prompt: '并发四' });
  assert.equal(d.statusCode, 409);
  assert.deepEqual(d.json(), { error: '同时运行的线程太多了，等一个结束再开' });
  assert.equal(db.select().from(workThreads).all().length, 3);
  assert.equal(db.select().from(workTasks).all().length, 3);

  releaseHeld();
  for (const t of [a, b, c]) {
    await waitForWorkThread(t.thread.id);
    const detail = await getThreadDetail(t.thread.id);
    assert.equal(detail.thread.status, 'done');
    assert.equal(detail.task?.status, 'done');
    assert.equal(detail.artifact?.title, t.thread.title);
    assert.equal(detail.thread.summary, DEFAULT_STREAM_TEXT);
  }
});

/* ═════════════════════════ 6. 失败 / retry / 计划修改 ═════════════════════════ */

test('失败 + retry：failed 现场保留、retry 重置 pending 并恢复执行、运行中 retry 409、孤儿 409', async () => {
  streamErrorStatus = 400;
  const created = await createThread({ prompt: '可重试任务' });
  const id = created.thread.id;
  const taskId = created.task.id;
  await waitForWorkThread(id);

  let detail = await getThreadDetail(id);
  assert.equal(detail.thread.status, 'error');
  assert.equal(detail.thread.unread, true);
  assert.equal(detail.task?.status, 'failed');
  assert.equal(detail.task?.steps[0].status, 'failed');
  assert.equal(detail.task?.steps[1].status, 'pending');
  assert.equal(detail.task?.steps[2].status, 'pending');
  assert.ok((detail.task?.steps[0].detail ?? '').includes('模型服务错误 (400)'));

  // 恢复：按步骤顺序发 3 个成功响应
  streamErrorStatus = null;
  streamQueue = [{ text: 'A1' }, { text: 'A2' }, { text: 'A3 最终' }];
  const retry = await inject('POST', `/work/tasks/${taskId}/retry`);
  assert.equal(retry.statusCode, 200, retry.body);
  const retried = retry.json() as TaskDTO;
  assert.equal(retried.status, 'running');
  assert.deepEqual(
    retried.steps.map((s) => s.status),
    ['pending', 'pending', 'pending'],
  );
  assert.deepEqual(
    retried.steps.map((s) => s.startedAt),
    [null, null, null],
  );

  await waitForWorkThread(id);
  detail = await getThreadDetail(id);
  assert.equal(detail.thread.status, 'done');
  assert.equal(detail.thread.unread, true);
  assert.equal(detail.task?.status, 'done');
  assert.equal(detail.task?.taskType, 'thread');
  assert.deepEqual(
    detail.task?.steps.map((s) => s.status),
    ['done', 'done', 'done'],
  );
  assert.equal(detail.task?.steps[0].detail, 'A1');
  assert.equal(detail.task?.steps[1].detail, 'A2');
  assert.equal(detail.task?.steps[2].detail, 'A3 最终');
  assert.ok(detail.artifact);
  assert.equal(detail.artifact?.title, '可重试任务');
  assert.equal(detail.artifact?.kind, 'doc');
  assert.equal(detail.thread.summary, 'A3 最终');
  assert.equal(detail.task?.summary, 'A3 最终');
  assert.equal(threadRow(id)?.artifactId, detail.artifact?.id);

  // artifact 详情：兜底归档内容 = 最后一步回复；带 v1 版本记录
  const art = await inject('GET', `/work/artifacts/${detail.artifact!.id}`);
  assert.equal(art.statusCode, 200, art.body);
  const artDetail = art.json() as ArtifactDetailDTO;
  assert.equal(artDetail.content, 'A3 最终');
  assert.equal(artDetail.taskId, taskId);
  assert.ok(artDetail.versions.some((v) => v.version === 1));
  assert.equal(artDetail.versions[0].contentLength, 'A3 最终'.length);

  // 运行中 retry → 409
  streamHold = true;
  const running = await createThread({ prompt: '运行中不能重试' });
  const busy = await inject('POST', `/work/tasks/${running.task.id}/retry`);
  assert.equal(busy.statusCode, 409);
  assert.deepEqual(busy.json(), { error: '任务还在进行中' });
  // 收尾
  await inject('POST', `/work/threads/${running.thread.id}/stop`);
  releaseHeld();

  // 孤儿任务（taskType=thread 但没有对应线程）→ 409
  seedTask({ id: 'orphan-task', title: '孤儿', status: 'failed', taskType: 'thread' });
  const orphan = await inject('POST', '/work/tasks/orphan-task/retry');
  assert.equal(orphan.statusCode, 409);
  assert.deepEqual(orphan.json(), { error: '找不到对应的工作线程' });
});

test('PUT /work/tasks/:id/plan：运行中替换 pending、保留 running/done；校验与 409', async () => {
  streamHold = true;
  const created = await createThread({ prompt: '计划会变' });
  const id = created.thread.id;
  const taskId = created.task.id;

  let detail = await getThreadDetail(id);
  assert.equal(detail.task?.steps[0].status, 'running');
  assert.equal(detail.task?.steps[0].title, THREAD_STEPS[0]);
  assert.equal(detail.task?.steps[1].status, 'pending');
  assert.equal(detail.task?.steps[1].title, THREAD_STEPS[1]);
  assert.equal(detail.task?.steps[2].status, 'pending');
  assert.equal(detail.task?.steps[2].title, THREAD_STEPS[2]);

  // 校验
  for (const steps of [[], ['  '], 'x', [1], [null]]) {
    const bad = await inject('PUT', `/work/tasks/${taskId}/plan`, { steps });
    assert.equal(bad.statusCode, 400, `steps=${JSON.stringify(steps)} 应 400`);
    assert.deepEqual(bad.json(), { error: 'steps 必须是非空的字符串数组' });
  }
  const tooMany = await inject('PUT', `/work/tasks/${taskId}/plan`, { steps: Array.from({ length: 21 }, () => 'a') });
  assert.equal(tooMany.statusCode, 400);
  assert.deepEqual(tooMany.json(), { error: 'steps 不能超过 20 步' });

  // 运行中改计划：running 步保留；旧 pending 删；新步骤追加为 pending
  const put = await inject('PUT', `/work/tasks/${taskId}/plan`, { steps: ['新步骤A', '新步骤B'] });
  assert.equal(put.statusCode, 200, put.body);
  const putTask = (put.json() as { task: TaskDTO }).task;
  assert.equal(putTask.steps.length, 3);
  assert.equal(putTask.steps[0].title, THREAD_STEPS[0]);
  assert.equal(putTask.steps[0].status, 'running');
  assert.deepEqual(
    putTask.steps.slice(1).map((s) => ({ idx: s.idx, title: s.title, status: s.status })),
    [
      { idx: 1, title: '新步骤A', status: 'pending' },
      { idx: 2, title: '新步骤B', status: 'pending' },
    ],
  );
  // 旧 pending 已被删除
  const oldPending = db
    .select()
    .from(workTaskSteps)
    .all()
    .filter((s) => s.taskId === taskId && s.status === 'pending');
  assert.deepEqual(
    oldPending.map((s) => s.title),
    ['新步骤A', '新步骤B'],
  );

  // 释放步骤 0 → runner 读新计划继续执行新步骤 1/2
  releaseHeld();
  await waitForWorkThread(id);
  detail = await getThreadDetail(id);
  assert.equal(detail.thread.status, 'done');
  assert.deepEqual(
    detail.task?.steps.map((s) => s.title),
    [THREAD_STEPS[0], '新步骤A', '新步骤B'],
  );
  assert.deepEqual(
    detail.task?.steps.map((s) => s.status),
    ['done', 'done', 'done'],
  );
  assert.ok(!detail.task?.steps.some((s) => s.title === THREAD_STEPS[1] || s.title === THREAD_STEPS[2]));

  // done 后再改 → 409
  const afterDone = await inject('PUT', `/work/tasks/${taskId}/plan`, { steps: ['x'] });
  assert.equal(afterDone.statusCode, 409);
  assert.deepEqual(afterDone.json(), { error: '只有进行中的任务才能改计划' });

  // 普通任务 → 409
  const normal = await inject('POST', '/work/tasks', { title: '普通任务', steps: ['a', 'b'] });
  assert.equal(normal.statusCode, 201, normal.body);
  const normalId = (normal.json() as TaskDTO).id;
  const normalPut = await inject('PUT', `/work/tasks/${normalId}/plan`, { steps: ['x', 'y'] });
  assert.equal(normalPut.statusCode, 409);
  assert.deepEqual(normalPut.json(), { error: '只有线程 / 研究任务才能改计划' });
});

/* ═════════════════════════ 7. PATCH / DELETE 任务与后台线程联动 ═════════════════════════ */

test('PATCH cancelled / done 运行时：先 abort 收敛再落库，无 running/pending 残留', async () => {
  // (a) cancelled
  streamHold = true;
  const a = await createThread({ prompt: '改 cancelled' });
  const patchA = await inject('PATCH', `/work/tasks/${a.task.id}`, { status: 'cancelled' });
  assert.equal(patchA.statusCode, 200, patchA.body);
  await sleep(30);
  let detail = await getThreadDetail(a.thread.id);
  assert.equal(detail.thread.status, 'stopped');
  assert.equal(detail.task?.status, 'cancelled');
  assert.deepEqual(
    detail.task?.steps.map((s) => s.status),
    ['skipped', 'skipped', 'skipped'],
  );
  noRunningSteps(detail.task!);
  assert.equal(isThreadRunning(a.thread.id), false);
  releaseHeld();
  await sleep(30);
  detail = await getThreadDetail(a.thread.id);
  assert.equal(detail.thread.status, 'stopped');
  assert.equal(detail.task?.status, 'cancelled');

  // (b) done：abort 收敛后 thread done / task done，无 running/pending 残留
  streamHold = true;
  const b = await createThread({ prompt: '改 done' });
  const patchB = await inject('PATCH', `/work/tasks/${b.task.id}`, { status: 'done' });
  assert.equal(patchB.statusCode, 200, patchB.body);
  await sleep(30);
  detail = await getThreadDetail(b.thread.id);
  assert.equal(detail.thread.status, 'done');
  assert.equal(detail.thread.error, null);
  assert.equal(detail.task?.status, 'done');
  noRunningSteps(detail.task!);
  assert.ok(!detail.task?.steps.some((s) => s.status === 'pending'), 'abort 后不应残留 pending');
  assert.equal(isThreadRunning(b.thread.id), false);
  releaseHeld();
  await sleep(30);
  detail = await getThreadDetail(b.thread.id);
  assert.equal(detail.thread.status, 'done');
});

test('PATCH failed：后台任务 running → failed（thread error、无 running 残留、可 retry）；普通任务 failed → 400', async () => {
  streamHold = true;
  const created = await createThread({ prompt: '标记失败' });
  const id = created.thread.id;
  const taskId = created.task.id;

  const patch = await inject('PATCH', `/work/tasks/${taskId}`, { status: 'failed' });
  assert.equal(patch.statusCode, 200, patch.body);
  await sleep(30);

  const detail = await getThreadDetail(id);
  assert.equal(detail.task?.status, 'failed');
  assert.equal(detail.thread.status, 'error');
  assert.equal(detail.thread.error, '任务被标记为失败');
  assert.equal(detail.thread.unread, true);
  assert.equal(isThreadRunning(id), false);
  noRunningSteps(detail.task!);
  assert.ok(!detail.task?.steps.some((s) => s.status === 'pending'));

  releaseHeld();
  await sleep(30);
  // 释放后仍保持 failed/error（不被 abort 收敛改回 stopped）
  const after = await getThreadDetail(id);
  assert.equal(after.thread.status, 'error');
  assert.equal(after.task?.status, 'failed');

  // 可 retry：重置非 done 步骤并重新执行
  streamErrorStatus = 400;
  streamQueue = [];
  const retry = await inject('POST', `/work/tasks/${taskId}/retry`);
  assert.equal(retry.statusCode, 200, retry.body);
  await waitForWorkThread(id);
  // 此时 mock 错误 → 再次 failed，但至少 step0 从非 failed 状态重新执行过
  const retried = await getThreadDetail(id);
  assert.equal(retried.thread.status, 'error');
  assert.equal(retried.task?.steps[0].status, 'failed');

  // 普通任务 PATCH failed → 400（M6 口径保持不变）
  const normal = await inject('POST', '/work/tasks', { title: '普通任务', steps: ['a'] });
  assert.equal(normal.statusCode, 201, normal.body);
  const normalId = (normal.json() as TaskDTO).id;
  const normalPatch = await inject('PATCH', `/work/tasks/${normalId}`, { status: 'failed' });
  assert.equal(normalPatch.statusCode, 400);
  assert.deepEqual(normalPatch.json(), { error: 'status 不合法（允许 running / paused / done / cancelled）' });

  // 后台任务仍允许常规状态
  const normalOk = await inject('PATCH', `/work/tasks/${normalId}`, { status: 'cancelled' });
  assert.equal(normalOk.statusCode, 200);
});

test('DELETE /work/tasks/:id：运行中后台任务 → 停 runner、task/thread 软删、步骤全 skipped；stale 残留一并收敛', async () => {
  // (a) 运行中
  streamHold = true;
  const created = await createThread({ prompt: '删任务' });
  const id = created.thread.id;
  const taskId = created.task.id;
  assert.equal(isThreadRunning(id), true);

  const del = await inject('DELETE', `/work/tasks/${taskId}`);
  assert.equal(del.statusCode, 200, del.body);
  assert.deepEqual(del.json(), { ok: true });
  assert.equal(isThreadRunning(id), false);

  const tRow = threadRow(id)!;
  assert.notEqual(tRow.deletedAt, null);
  assert.equal(tRow.status, 'stopped');
  const taskRow = db.select().from(workTasks).all().find((t) => t.id === taskId)!;
  assert.notEqual(taskRow.deletedAt, null);
  assert.equal(taskRow.status, 'cancelled');
  const steps = db.select().from(workTaskSteps).all().filter((s) => s.taskId === taskId);
  assert.deepEqual(
    steps.map((s) => s.status),
    ['skipped', 'skipped', 'skipped'],
  );
  // 线程 GET 404，列表无
  assert.equal((await inject('GET', `/work/threads/${id}`)).statusCode, 404);
  assert.equal(((await inject('GET', '/work/threads')).json() as { threads: ThreadDTO[] }).threads.length, 0);
  releaseHeld();
  await sleep(30);
  assert.equal(threadRow(id)?.status, 'stopped');

  // (b) stale 残留（无 runner，但 DB 里 task/thread 仍 running）
  seedTask({ id: 'stale-task', title: '残留任务', status: 'running', taskType: 'thread' });
  seedThread({
    id: 'stale-thread',
    title: '残留线程',
    prompt: 'p',
    status: 'running',
    taskId: 'stale-task',
  });
  seedStep('stale-task', 0, '第一步', 'done', { detail: 'ok' });
  seedStep('stale-task', 1, '第二步', 'running');
  seedStep('stale-task', 2, '第三步', 'pending');

  const delStale = await inject('DELETE', '/work/tasks/stale-task');
  assert.equal(delStale.statusCode, 200, delStale.body);
  assert.deepEqual(delStale.json(), { ok: true });

  const staleThread = threadRow('stale-thread')!;
  assert.equal(staleThread.status, 'stopped');
  assert.notEqual(staleThread.deletedAt, null);
  const staleTask = db.select().from(workTasks).all().find((t) => t.id === 'stale-task')!;
  assert.equal(staleTask.status, 'cancelled');
  assert.notEqual(staleTask.deletedAt, null);
  const staleSteps = db.select().from(workTaskSteps).all().filter((s) => s.taskId === 'stale-task');
  assert.deepEqual(
    staleSteps.map((s) => s.status),
    ['done', 'skipped', 'skipped'],
  );
  assert.equal(isThreadRunning('stale-thread'), false);
});

/* ═════════════════════════ 8. 启动恢复 / 主聊注入 ═════════════════════════ */

test('recoverStaleWorkRuns：running 线程 → error，task failed，running 步 failed、pending 步 skipped；幂等', async () => {
  seedTask({ id: 'rec-task', title: '重启任务', status: 'running', taskType: 'thread' });
  seedThread({ id: 'rec-thread', title: '重启线程', prompt: 'p', status: 'running', taskId: 'rec-task' });
  seedStep('rec-task', 0, '已完成步', 'done', { detail: 'ok', finishedAt: 111 });
  seedStep('rec-task', 1, '中断步', 'running', { startedAt: 222 });
  seedStep('rec-task', 2, '未开始步', 'pending');

  seedTask({ id: 'done-task', title: '已完成任务', status: 'done', taskType: 'thread', summary: 's' });
  seedThread({ id: 'done-thread', title: '已完成线程', prompt: 'p', status: 'done', taskId: 'done-task', finishedAt: 999, summary: 's' });

  recoverStaleWorkRuns();
  recoverStaleWorkRuns(); // 幂等

  const rt = threadRow('rec-thread')!;
  assert.equal(rt.status, 'error');
  assert.equal(rt.error, '服务重启，线程已中断');
  assert.notEqual(rt.finishedAt, null);

  const rtask = db.select().from(workTasks).all().find((t) => t.id === 'rec-task')!;
  assert.equal(rtask.status, 'failed');

  const steps = db.select().from(workTaskSteps).all().filter((s) => s.taskId === 'rec-task');
  assert.deepEqual(
    steps.map((s) => s.status),
    ['done', 'failed', 'skipped'],
  );
  assert.equal(steps[0].detail, 'ok');
  assert.equal(steps[1].detail, '服务重启，任务已中断');
  assert.notEqual(steps[2].finishedAt, null);

  // 已完成的线程不受影响
  assert.equal(threadRow('done-thread')!.status, 'done');
  assert.equal(threadRow('done-thread')!.error, null);
  assert.equal(db.select().from(workTasks).all().find((t) => t.id === 'done-task')!.status, 'done');
});

test('buildWorkThreadContext：空 → 空串；仅最近 3 条 done；摘要截断 160；不含 running/error/deleted', () => {
  assert.equal(buildWorkThreadContext(), '');

  seedThread({ id: 't-old', title: '旧线程', prompt: 'p', status: 'done', summary: '旧摘要', finishedAt: 100, createdAt: 100 });
  seedThread({ id: 't-a', title: '线程A', prompt: 'p', status: 'done', summary: '摘要A', finishedAt: 200, createdAt: 200 });
  seedThread({ id: 't-b', title: '线程B', prompt: 'p', status: 'done', summary: '摘要B', finishedAt: 300, createdAt: 300 });
  const longSummary = '长'.repeat(200) + '第161位';
  seedThread({ id: 't-c', title: '线程C', prompt: 'p', status: 'done', summary: longSummary, finishedAt: 400, createdAt: 400 });
  seedThread({ id: 't-run', title: '运行中线程', prompt: 'p', status: 'running', summary: '运行中摘要', createdAt: 500 });
  seedThread({ id: 't-err', title: '失败线程', prompt: 'p', status: 'error', summary: '失败摘要', finishedAt: 500, createdAt: 500 });
  seedThread({ id: 't-del', title: '已删线程', prompt: 'p', status: 'done', summary: '已删摘要', finishedAt: 500, createdAt: 500, deletedAt: 1 });

  const ctx = buildWorkThreadContext();
  assert.ok(ctx.includes('【近期工作线程要点】'));
  assert.ok(ctx.includes('- 《线程C》：' + '长'.repeat(160)));
  assert.ok(ctx.includes('- 《线程B》：摘要B'));
  assert.ok(ctx.includes('- 《线程A》：摘要A'));
  // 顺序：finishedAt 倒序
  assert.ok(ctx.indexOf('线程C') < ctx.indexOf('线程B'));
  assert.ok(ctx.indexOf('线程B') < ctx.indexOf('线程A'));
  // 排除项
  assert.ok(!ctx.includes('旧线程'));
  assert.ok(!ctx.includes('运行中线程'));
  assert.ok(!ctx.includes('失败线程'));
  assert.ok(!ctx.includes('已删线程'));
  assert.ok(!ctx.includes('第161位'));
  // 恰好 3 条列表行
  assert.equal(ctx.split('\n').filter((l) => l.startsWith('- 《')).length, 3);
});

test('chat/stream 的 system prompt 注入工作线程要点块（有 done 线程时）', async () => {
  const ask = async () => {
    const res = await inject('POST', '/chat/stream', {
      messages: [{ role: 'user', content: '你好，最近有什么进展？' }],
      conversationId: 'conv-m10',
      rag: false,
      stream: true,
    });
    assert.equal(res.statusCode, 200, res.body);
    const reqs = mockRequests.filter((r) => r.url === '/v1/chat/completions' && r.body.stream === true);
    assert.ok(reqs.length >= 1, 'chat/stream 应调用模型');
    const last = reqs[reqs.length - 1];
    return String(last.body.messages[0].content ?? '');
  };

  db.insert(conversations).values({ id: 'conv-m10', title: '主聊', createdAt: 1000, updatedAt: 1000 }).run();

  // 无 done 线程 → system 不含注入块
  const before = await ask();
  assert.ok(!before.includes('【近期工作线程要点】'));
  mockRequests = [];

  // 插入 done 线程 + 一条失败线程（不应注入）→ system 含注入块
  seedThread({
    id: 'ctx-thread',
    title: '调研报告',
    prompt: '调研',
    status: 'done',
    summary: '调研要点：三个结论。',
    finishedAt: 2000,
    createdAt: 2000,
  });
  seedThread({ id: 'ctx-err', title: '失败线程', prompt: 'p', status: 'error', summary: '失败摘要', finishedAt: 2001, createdAt: 2001 });

  const after = await ask();
  assert.ok(after.includes('【近期工作线程要点】'), '应注入近期工作线程要点块');
  assert.ok(after.includes('- 《调研报告》：调研要点：三个结论。'));
  assert.ok(!after.includes('失败线程'));
});

/* ═════════════════════════ 9. runner 端到端 ═════════════════════════ */

test('runner 端到端：3 步循环、web_fetch、artifact_save 归档、来源抽取、独立 messages', async () => {
  const pageUrl = `http://127.0.0.1:${mockPort}/page`;
  pageText = '这是抓取到的资料正文。\n资料出处：https://example.com/from-page\n';
  const artifactContent =
    '# 报告\n\n' +
    '[参考](https://example.com/ref)\n\n' +
    '来源：https://example.com/plain\n\n' +
    '参考链接：https://example.com/prefixed\n\n' +
    'https://example.com/noprefix';

  streamQueue = [
    { text: '第一步要点：拆解完成。' },
    { toolCalls: [{ name: 'web_fetch', args: { url: pageUrl } }] },
    { text: '第二步查了资料。' },
    { toolCalls: [{ name: 'artifact_save', args: { title: 'E2E 产出', kind: 'doc', content: artifactContent } }] },
    { text: '最终总结：完成了研究报告。' },
  ];

  const created = await createThread({ prompt: '帮我整理一份研究报告' });
  const threadId = created.thread.id;
  const taskId = created.task.id;
  assert.equal(created.task.taskType, 'thread');
  assert.deepEqual(
    created.task.steps.map((s) => s.title),
    [...THREAD_STEPS],
  );

  await waitForWorkThread(threadId);
  const detail = await getThreadDetail(threadId);

  assert.equal(detail.thread.status, 'done');
  assert.equal(detail.thread.unread, true);
  assert.equal(detail.thread.summary, '最终总结：完成了研究报告。');
  assert.equal(detail.task?.status, 'done');
  assert.equal(detail.task?.summary, '最终总结：完成了研究报告。');
  assert.deepEqual(
    detail.task?.steps.map((s) => s.status),
    ['done', 'done', 'done'],
  );
  assert.deepEqual(
    detail.task?.steps.map((s) => s.detail),
    ['第一步要点：拆解完成。', '第二步查了资料。', '最终总结：完成了研究报告。'],
  );

  // artifact：使用 artifact_save 的产出物，并已归属到本任务
  assert.ok(detail.artifact);
  assert.equal(detail.artifact?.title, 'E2E 产出');
  assert.equal(detail.artifact?.kind, 'doc');
  assert.equal(detail.artifact?.taskId, taskId);
  assert.equal(detail.artifact?.contentLength, artifactContent.length);
  assert.equal(detail.thread.artifactId, detail.artifact?.id);

  // 来源顺序：web 结果文本 → 最终产出物 → 各步回复 → web_fetch 参数；去重保序
  const expectedSources: SourceDTO[] = [
    // web_fetch 经 htmlToText 折叠成单行：同一行 URL 前 ≤30 字且以「：」结尾 → 整段作 title（契约 §3.5）
    { url: 'https://example.com/from-page', title: '这是抓取到的资料正文。 资料出处' },
    { url: 'https://example.com/ref', title: '参考' },
    { url: 'https://example.com/plain', title: '来源' },
    { url: 'https://example.com/prefixed', title: '参考链接' },
    { url: 'https://example.com/noprefix', title: '' },
    { url: pageUrl, title: '' },
  ];
  assert.deepEqual(detail.thread.sources, expectedSources);
  assert.deepEqual(detail.task?.sources, expectedSources);

  // artifact 详情：内容一致 + v1 版本记录
  const art = (await inject('GET', `/work/artifacts/${detail.artifact!.id}`)).json() as ArtifactDetailDTO;
  assert.equal(art.content, artifactContent);
  assert.equal(art.taskId, taskId);
  assert.ok(art.versions.some((v) => v.version === 1));
  assert.equal(art.versions[0].contentLength, artifactContent.length);

  // mock 请求断言：5 次流式调用（3 步，其中两步各多一轮工具回传），每步 messages 独立
  const reqs = mockRequests.filter((r) => r.url === '/v1/chat/completions' && r.body.stream === true);
  assert.equal(reqs.length, 5);
  for (const r of reqs) {
    assert.equal(r.body.messages[0].role, 'system');
    assert.equal(r.body.messages[1].role, 'user');
    assert.ok(String(r.body.messages[1].content).includes('总目标：帮我整理一份研究报告'));
  }
  // 每步独立 messages：第 1、2、4 次请求只有 system + user
  assert.equal(reqs[0].body.messages.length, 2);
  assert.equal(reqs[1].body.messages.length, 2);
  assert.equal(reqs[3].body.messages.length, 2);
  assert.ok(String(reqs[1].body.messages[1].content).includes('当前步骤 2/3：执行（查资料 / 动手做）'));
  // 最后一步 prompt 强调调用 artifact_save
  assert.ok(String(reqs[3].body.messages[1].content).includes('这是最后一步：必须调用 artifact_save'));
  assert.ok(String(reqs[4].body.messages[1].content).includes('这是最后一步：必须调用 artifact_save'));
  // 工具结果回传：web_fetch 结果 / artifact_save 成功文案
  assert.ok(
    reqs[2].body.messages.some((m: any) => m.role === 'tool' && String(m.content).includes('这是抓取到的资料正文。')),
  );
  assert.ok(
    reqs[4].body.messages.some((m: any) => m.role === 'tool' && String(m.content).includes('产出物已保存')),
  );
  // 工具集：白名单内实际存在且 auto 的工具；不含危险/交互工具
  const toolNames = ((reqs[0].body.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name);
  assert.ok(toolNames.includes('web_search'));
  assert.ok(toolNames.includes('web_fetch'));
  assert.ok(toolNames.includes('artifact_save'));
  for (const banned of ['task_create', 'task_step', 'task_finish', 'adjust_ui', 'send_gift', 'incoming_call', 'assign_task']) {
    assert.ok(!toolNames.includes(banned), `后台线程不应暴露 ${banned}`);
  }
  assert.equal(db.select().from(artifacts).all().length, 1, '不应产生兜底重复 artifact');
});

test('runner 工具治理：白名单外不可用、off 提示关闭、ask 提示无法确认；仍正常收尾', async () => {
  const pageUrl = `http://127.0.0.1:${mockPort}/page`;
  pageText = '无需抓取';
  // off：web_fetch；ask：memo_add；adjust_ui 不在白名单
  setSetting('tool.permissions', { 'builtin:web_fetch': 'off', 'builtin:memo_add': 'ask' });
  streamQueue = [
    {
      toolCalls: [
        { name: 'adjust_ui', args: {} },
        { name: 'web_fetch', args: { url: pageUrl } },
        { name: 'memo_add', args: { text: 'hi' } },
      ],
    },
    { text: '第一步完成。' },
    { text: '第二步完成。' },
    { text: '第三步完成。' },
  ];

  const created = await createThread({ prompt: '工具治理测试' });
  await waitForWorkThread(created.thread.id);
  const detail = await getThreadDetail(created.thread.id);
  assert.equal(detail.thread.status, 'done');
  assert.equal(detail.task?.status, 'done');

  const reqs = mockRequests.filter((r) => r.url === '/v1/chat/completions' && r.body.stream === true);
  assert.equal(reqs.length, 4);
  const toolNames = ((reqs[0].body.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name);
  assert.ok(!toolNames.includes('web_fetch'), 'off 的工具不应暴露给模型');
  assert.ok(!toolNames.includes('memo_add'), 'ask 的工具不应暴露给模型');
  assert.ok(toolNames.includes('web_search'));
  assert.ok(toolNames.includes('artifact_save'));

  // 第二轮请求携带 3 条 tool 结果（按 tool_calls 顺序）
  const toolMsgs = reqs[1].body.messages.filter((m: any) => m.role === 'tool').map((m: any) => String(m.content));
  assert.deepEqual(toolMsgs, [
    '工具「adjust_ui」不可用。',
    '工具「web_fetch」已被关闭，请改用其它方式完成。',
    '未执行：后台线程无法等待确认（工具「memo_add」需要确认或已关闭），请改用其它方式。',
  ]);
  // 未执行任何危险工具；兜底 artifact 内容 = 最后一步回复
  assert.ok(detail.artifact);
  assert.equal(detail.artifact?.title, '工具治理测试');
  const art = (await inject('GET', `/work/artifacts/${detail.artifact!.id}`)).json() as ArtifactDetailDTO;
  assert.equal(art.content, '第三步完成。');
});

test('runner 兜底 artifact：最后一步未调用 artifact_save 且无文本时，用步骤要点兜底并写版本', async () => {
  streamQueue = [{ text: '要点一' }, { text: '要点二' }, { text: '' }];
  const created = await createThread({ prompt: '兜底产出测试' });
  await waitForWorkThread(created.thread.id);
  const detail = await getThreadDetail(created.thread.id);

  assert.equal(detail.thread.status, 'done');
  assert.ok(detail.artifact);
  assert.equal(detail.artifact?.title, '兜底产出测试');
  assert.equal(detail.artifact?.kind, 'doc');
  assert.equal(detail.artifact?.taskId, created.task.id);
  assert.equal(detail.artifact?.version, 1);

  const art = (await inject('GET', `/work/artifacts/${detail.artifact!.id}`)).json() as ArtifactDetailDTO;
  assert.equal(art.content, '要点一\n\n要点二');
  assert.ok(art.versions.some((v) => v.version === 1 && v.note === '后台线程自动归档'));
  // 最后一步无文字 → 摘要回退到 artifact 内容折叠
  assert.equal(detail.thread.summary, '要点一 要点二');
  assert.equal(detail.task?.summary, '要点一 要点二');
  assert.equal(detail.thread.sources.length, 0);
});
