// M6-BE（2026-12-19）工作台后端回归：
//  1) 迁移幂等：initDatabase 跑两次不报错不丢数据；旧库 ALTER 补列可重复执行
//  2) 工具：task_create / task_step / task_finish / artifact_save 的返回文案、落库字段与校验
//  3) HTTP /work/tasks：创建/列表过滤/更新/收尾联动/重试/软删/错误码
//  4) HTTP /work/artifacts：创建/列表/详情/编辑升版/回滚/收进生活/软删/错误码
//  5) HTTP /work/projects + /rag/collections instructions 往返与聚合计数
//  6) chat/stream：collectionId 作当前项目（写 conversations.project_id、注入【项目指令】、工具带 projectId）、
//     focus 时 FOCUS_NOTE 之后追加 WORK_TASK_NOTE、filterBuiltinTools 放行四个工作台工具
// 独立临时库（tests/_setup.ts 指到系统临时目录）；模型用本地 mock HTTP。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import Fastify, { type FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { db, initDatabase, migrateM6Workbench } from '../src/db/client.js';
import {
  workTasks,
  workTaskSteps,
  artifacts,
  artifactVersions,
  notes,
  conversations,
  messages,
  ragCollections,
  ragDocuments,
  ragDocumentCollections,
  stations,
  toolCalls,
  tokenUsage,
  agentTasks,
} from '../src/db/schema.js';
import { workRoutes } from '../src/routes/work.js';
import { ragRoutes } from '../src/routes/rag.js';
import { chatRoutes, filterBuiltinTools } from '../src/routes/chat.js';
import { getBuiltinTool, listBuiltinTools } from '../src/tools/registry.js';
import { FOCUS_NOTE, WORK_TASK_NOTE } from '../src/persona/focusMode.js';
import { setSetting } from '../src/routes/settings.js';

/* ------------------------------ mock 模型服务 ------------------------------ */

interface MockToolCall {
  name: string;
  arguments: Record<string, unknown>;
  id?: string;
}
let mockToolCall: MockToolCall | null = null;
/** 多步工具链：按「已回传的 tool 消息数」取第 n 个调用（mockToolCall 仍是单次调用） */
let mockToolQueue: MockToolCall[] = [];
let mockStreamText = '';
let mockRequests: { url: string; body: any }[] = [];

const mockServer: Server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    let body: any = {};
    try {
      body = JSON.parse(raw || '{}');
    } catch {
      body = { raw };
    }
    mockRequests.push({ url: req.url ?? '', body });
    if (body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      const msgs: any[] = Array.isArray(body.messages) ? body.messages : [];
      const hasToolResult = msgs.some((m) => m.role === 'tool');
      const toolResultCount = msgs.filter((m) => m.role === 'tool').length;
      const activeCall = mockToolQueue[toolResultCount] ?? (mockToolCall && !hasToolResult ? mockToolCall : null);
      if (activeCall) {
        const tc = {
          index: 0,
          id: activeCall.id ?? `call_mock_${toolResultCount + 1}`,
          type: 'function',
          function: { name: activeCall.name, arguments: JSON.stringify(activeCall.arguments) },
        };
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [tc] } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: mockStreamText } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock-completion',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
      }),
    );
  });
});

/* ------------------------------ 脚手架 ------------------------------ */

let app: FastifyInstance;

function inject(method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: unknown) {
  return app.inject({
    method,
    url: `/api${url}`,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

function reset(): void {
  db.delete(workTaskSteps).run();
  db.delete(workTasks).run();
  db.delete(artifactVersions).run();
  db.delete(artifacts).run();
  db.delete(notes).run();
  db.delete(messages).run();
  db.delete(conversations).run();
  db.delete(ragDocumentCollections).run();
  db.delete(ragDocuments).run();
  db.delete(ragCollections).run();
  db.delete(toolCalls).run();
  db.delete(tokenUsage).run();
  db.delete(agentTasks).run();
  setSetting('tool.permissions', {});
  setSetting('tool.allowList', []);
  setSetting('ui.ai.preset', null);
  mockToolCall = null;
  mockToolQueue = [];
  mockStreamText = '';
  mockRequests = [];
}

function parseSse(raw: string): any[] {
  return raw
    .split('\n\n')
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.startsWith('data:'))
    .map((chunk) => JSON.parse(chunk.slice(5).trim()));
}

function chatStreamRequests() {
  return mockRequests.filter((r) => r.body?.stream === true);
}

before(async () => {
  initDatabase();
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockServer.address() as AddressInfo).port;
  db.delete(stations).run();
  setSetting('api.baseUrl', `http://127.0.0.1:${port}/v1`);
  setSetting('api.apiKey', 'test-key');
  setSetting('model.default', 'mock-model');
  setSetting('model.viaPhone', false);
  setSetting('tool.permissions', {});
  setSetting('tool.allowList', []);
  setSetting('ui.ai.preset', null);
  app = Fastify();
  await app.register(workRoutes, { prefix: '/api' });
  await app.register(ragRoutes, { prefix: '/api' });
  await app.register(chatRoutes, { prefix: '/api' });
  await app.ready();
});

beforeEach(() => reset());

after(async () => {
  try {
    await app.close();
  } catch {
    /* ignore */
  }
  await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  try {
    (db.$client as unknown as { close?: () => void }).close?.();
  } catch {
    /* ignore */
  }
  const dbPath = process.env.DATABASE_PATH;
  if (dbPath) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(dbPath + suffix);
      } catch {
        /* 临时目录，尽力而为 */
      }
    }
  }
});

/* ============================== 1. 迁移幂等 ============================== */

test('迁移幂等：initDatabase 重复执行不报错不丢数据；旧库 ALTER 补列可重复执行', () => {
  const ts = 1700000000000;
  db.insert(workTasks)
    .values({ id: 'keep-task', title: '保留任务', status: 'running', createdAt: ts, updatedAt: ts })
    .run();
  db.insert(artifacts)
    .values({ id: 'keep-art', title: '保留产出物', kind: 'doc', content: 'x', version: 1, createdAt: ts, updatedAt: ts })
    .run();
  assert.doesNotThrow(() => initDatabase());
  assert.equal(db.select().from(workTasks).all().filter((t) => t.id === 'keep-task').length, 1);
  assert.equal(db.select().from(artifacts).all().filter((a) => a.id === 'keep-art').length, 1);

  // 旧库模拟：只有旧列（无 rag_collections.instructions / conversations.project_id），无 M6 四表
  const oldFile = path.join(os.tmpdir(), `xiaolanmei-m6-old-${process.pid}.db`);
  try {
    fs.unlinkSync(oldFile);
  } catch {
    /* ignore */
  }
  const raw = new Database(oldFile);
  raw.exec(`
    CREATE TABLE rag_collections (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, color TEXT,
      embedding_model TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
    );
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, model TEXT, system_prompt_override TEXT,
      active_message_id TEXT, pinned INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
    );
    INSERT INTO rag_collections (id, name, created_at, updated_at) VALUES ('old-col', '旧项目', 1, 1);
    INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('old-conv', '旧会话', 1, 1);
  `);
  assert.doesNotThrow(() => migrateM6Workbench(raw));
  const colCols = (raw.prepare('PRAGMA table_info(rag_collections)').all() as { name: string }[]).map((c) => c.name);
  const convCols = (raw.prepare('PRAGMA table_info(conversations)').all() as { name: string }[]).map((c) => c.name);
  assert.ok(colCols.includes('instructions'), '旧库应补出 rag_collections.instructions');
  assert.ok(convCols.includes('project_id'), '旧库应补出 conversations.project_id');
  // 旧数据保留，新列为 NULL
  const oldCol = raw.prepare('SELECT * FROM rag_collections WHERE id = ?').get('old-col') as any;
  assert.equal(oldCol.name, '旧项目');
  assert.equal(oldCol.instructions, null);
  const oldConv = raw.prepare('SELECT * FROM conversations WHERE id = ?').get('old-conv') as any;
  assert.equal(oldConv.title, '旧会话');
  assert.equal(oldConv.project_id, null);
  // 新表齐了
  const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
    (t) => t.name,
  );
  for (const t of ['work_tasks', 'work_task_steps', 'artifacts', 'artifact_versions']) {
    assert.ok(tables.includes(t), `旧库迁移后应有表 ${t}`);
  }
  // 再跑一次不报错
  assert.doesNotThrow(() => migrateM6Workbench(raw));
  raw.close();
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(oldFile + suffix);
    } catch {
      /* ignore */
    }
  }
});

/* ============================== 2. 工具行为 ============================== */

test('工具 task_create/task_step/task_finish：返回文案、落库字段（conversationId/projectId）、状态联动与校验', async () => {
  const ctx = { conversationId: 'conv-tool', projectId: 'proj-tool', ticketId: null };
  const create = getBuiltinTool('task_create');
  assert.ok(create, 'task_create 应已注册');
  const out = await create!.execute(
    { title: '整理学习计划', goal: '一周内完成', steps: ['收集资料', '列大纲', '写正文'] },
    ctx,
  );
  assert.match(String(out), /^任务卡已建立（id=[^）]+）。步骤：1\) 收集资料；2\) 列大纲；3\) 写正文；$/);
  const taskId = /id=([^）]+)/.exec(String(out))![1];
  const task = db.select().from(workTasks).all().find((t) => t.id === taskId)!;
  assert.equal(task.status, 'running');
  assert.equal(task.conversationId, 'conv-tool');
  assert.equal(task.projectId, 'proj-tool');
  assert.equal(task.goal, '一周内完成');
  let steps = db.select().from(workTaskSteps).all().filter((s) => s.taskId === taskId).sort((a, b) => a.idx - b.idx);
  assert.deepEqual(
    steps.map((s) => [s.idx, s.title, s.status]),
    [
      [0, '收集资料', 'pending'],
      [1, '列大纲', 'pending'],
      [2, '写正文', 'pending'],
    ],
  );

  // 0 步任务容忍
  const zero = await create!.execute({ title: '空步骤任务', steps: [] }, ctx);
  assert.match(String(zero), /步骤：（无）$/);

  // task_step：1-based → idx 1；running 写 startedAt；done 写 finishedAt
  const step = getBuiltinTool('task_step')!;
  assert.equal(await step.execute({ taskId, step: 2, status: 'running' }, ctx), '步骤 2 已更新为 running');
  steps = db.select().from(workTaskSteps).all().filter((s) => s.taskId === taskId).sort((a, b) => a.idx - b.idx);
  assert.equal(steps[1].status, 'running');
  assert.ok(steps[1].startedAt != null, 'running 应写 startedAt');
  assert.equal(await step.execute({ taskId, step: 2, status: 'done', detail: '大纲已写完' }, ctx), '步骤 2 已更新为 done');
  steps = db.select().from(workTaskSteps).all().filter((s) => s.taskId === taskId).sort((a, b) => a.idx - b.idx);
  assert.equal(steps[1].status, 'done');
  assert.equal(steps[1].detail, '大纲已写完');
  assert.ok(steps[1].finishedAt != null, 'done 应写 finishedAt');

  // 校验错误文案
  assert.match(String(await step.execute({ taskId: 'nope', step: 1, status: 'running' }, ctx)), /^错误：任务不存在$/);
  assert.match(String(await step.execute({ taskId, step: 9, status: 'running' }, ctx)), /^错误：步骤 9 不存在/);
  assert.match(String(await step.execute({ taskId, step: 1, status: 'weird' }, ctx)), /^错误：status 必须是/);

  // task_finish：running 步 → done（补 finishedAt）；pending 步 → skipped；summary/status 更新
  const finish = getBuiltinTool('task_finish')!;
  const fin = await finish.execute({ taskId, summary: '全部完成' }, ctx);
  assert.equal(fin, '任务已结束（done）');
  const task2 = db.select().from(workTasks).all().find((t) => t.id === taskId)!;
  assert.equal(task2.status, 'done');
  assert.equal(task2.summary, '全部完成');
  steps = db.select().from(workTaskSteps).all().filter((s) => s.taskId === taskId).sort((a, b) => a.idx - b.idx);
  assert.deepEqual(steps.map((s) => s.status), ['skipped', 'done', 'skipped']);
  assert.ok(steps[0].finishedAt != null && steps[2].finishedAt != null);
  assert.equal(await finish.execute({ taskId: 'nope' }, ctx), '错误：任务不存在');
});

test('工具 artifact_save：新建/更新升版/同内容不升版/非法 kind/缺失内容；落库 conversationId/projectId/taskId', async () => {
  const ctx = { conversationId: 'conv-a', projectId: 'proj-a', ticketId: null };
  const save = getBuiltinTool('artifact_save')!;
  assert.ok(save, 'artifact_save 应已注册');
  // description 要说明五类用途与多步交付物提醒
  assert.match(String(save.description), /doc/);
  assert.match(String(save.description), /table/);
  assert.match(String(save.description), /code/);
  assert.match(String(save.description), /html/);
  assert.match(String(save.description), /svg/);
  assert.match(String(save.description), /artifact_save/);

  const out = await save.execute(
    { title: '学习计划', kind: 'doc', content: '# 计划\n第一周', task_id: 'task-x' },
    ctx,
  );
  assert.match(String(out), /^产出物已保存：学习计划（id=[^）]+，v1，kind=doc）$/);
  const id = /id=([^，]+)/.exec(String(out))![1];
  let art = db.select().from(artifacts).all().find((a) => a.id === id)!;
  assert.equal(art.version, 1);
  assert.equal(art.source, 'ai');
  assert.equal(art.conversationId, 'conv-a');
  assert.equal(art.projectId, 'proj-a');
  assert.equal(art.taskId, 'task-x');
  assert.equal(art.lang, null);
  let vers = db.select().from(artifactVersions).all().filter((v) => v.artifactId === id).sort((a, b) => b.version - a.version);
  assert.equal(vers.length, 1);
  assert.equal(vers[0].version, 1);
  assert.equal(vers[0].content, '# 计划\n第一周');
  assert.equal(vers[0].note, '初版');

  // 更新：content 变化 → v2，旧内容仍在版本表
  const upd = await save.execute({ artifact_id: id, title: '学习计划', kind: 'doc', content: '# 计划\n第一周\n第二周' }, ctx);
  assert.match(String(upd), new RegExp(`^产出物已更新：学习计划（id=${id}，v2）$`));
  art = db.select().from(artifacts).all().find((a) => a.id === id)!;
  assert.equal(art.version, 2);
  assert.equal(art.content, '# 计划\n第一周\n第二周');
  vers = db.select().from(artifactVersions).all().filter((v) => v.artifactId === id).sort((a, b) => b.version - a.version);
  assert.equal(vers.length, 2);
  assert.equal(vers[1].version, 1);
  assert.equal(vers[1].content, '# 计划\n第一周', '旧内容应保留在版本表');

  // 更新：content 相同 → 不升版
  const same = await save.execute({ artifact_id: id, title: '学习计划', kind: 'doc', content: '# 计划\n第一周\n第二周' }, ctx);
  assert.match(String(same), /v2）$/);
  assert.equal(db.select().from(artifactVersions).all().filter((v) => v.artifactId === id).length, 2);

  // 校验
  assert.match(String(await save.execute({ title: 'x', kind: 'pdf', content: 'y' }, ctx)), /^错误：kind 必须是 doc\/table\/code\/html\/svg 之一$/);
  assert.match(String(await save.execute({ title: 'x', kind: 'doc', content: '' }, ctx)), /^错误：content 必填$/);
  assert.match(String(await save.execute({ artifact_id: 'nope', title: 'x', kind: 'doc', content: 'y' }, ctx)), /^错误：产出物不存在$/);
});

/* ============================== 3. 任务卡 HTTP ============================== */

test('work/tasks：创建/列表过滤/更新/暂停继续/收尾联动/重试/软删/错误码', async () => {
  // 创建
  const c1 = await inject('POST', '/work/tasks', {
    title: '整理本周学习计划',
    goal: '周五前完成',
    steps: ['收集资料', '列大纲', '写正文'],
    conversationId: 'conv-1',
    projectId: 'proj-1',
  });
  assert.equal(c1.statusCode, 201, c1.body);
  const t1 = c1.json() as any;
  assert.equal(t1.title, '整理本周学习计划');
  assert.equal(t1.goal, '周五前完成');
  assert.equal(t1.status, 'running');
  assert.equal(t1.summary, null);
  assert.equal(t1.conversationId, 'conv-1');
  assert.equal(t1.projectId, 'proj-1');
  assert.equal(typeof t1.createdAt, 'number');
  assert.deepEqual(
    t1.steps.map((s: any) => [s.idx, s.title, s.status, s.detail, s.startedAt, s.finishedAt]),
    [
      [0, '收集资料', 'pending', null, null, null],
      [1, '列大纲', 'pending', null, null, null],
      [2, '写正文', 'pending', null, null, null],
    ],
  );

  // 400：缺 title / steps 非数组
  const bad1 = await inject('POST', '/work/tasks', { steps: ['a'] });
  assert.equal(bad1.statusCode, 400, bad1.body);
  assert.equal(typeof (bad1.json() as any).error, 'string');
  const bad2 = await inject('POST', '/work/tasks', { title: 'x', steps: 'not-array' });
  assert.equal(bad2.statusCode, 400, bad2.body);

  // 第二个任务（无会话无项目），等 8ms 保证 createdAt 顺序
  await new Promise((r) => setTimeout(r, 8));
  const c2 = await inject('POST', '/work/tasks', { title: '第二个任务', steps: ['a'] });
  assert.equal(c2.statusCode, 201, c2.body);
  const t2 = c2.json() as any;

  // 列表：createdAt DESC + 过滤
  let list = (await inject('GET', '/work/tasks')).json() as any;
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.items.map((t: any) => t.id), [t2.id, t1.id]);
  list = (await inject('GET', '/work/tasks?conversationId=conv-1')).json() as any;
  assert.deepEqual(list.items.map((t: any) => t.id), [t1.id]);
  assert.equal(((await inject('GET', '/work/tasks?projectId=proj-1')).json() as any).items.length, 1);
  assert.equal(((await inject('GET', '/work/tasks?projectId=nope')).json() as any).items.length, 0);
  assert.equal(((await inject('GET', '/work/tasks?status=running')).json() as any).items.length, 2);
  assert.equal(((await inject('GET', '/work/tasks?status=done')).json() as any).items.length, 0);
  assert.equal(((await inject('GET', '/work/tasks?limit=1')).json() as any).items.length, 1);

  // PATCH：仅改传入字段；paused 不动步骤
  const p1 = await inject('PATCH', `/work/tasks/${t1.id}`, {
    title: '整理学习计划（修订）',
    goal: '周四前',
    summary: '阶段总结',
    status: 'paused',
  });
  assert.equal(p1.statusCode, 200, p1.body);
  const pt1 = p1.json() as any;
  assert.equal(pt1.title, '整理学习计划（修订）');
  assert.equal(pt1.goal, '周四前');
  assert.equal(pt1.summary, '阶段总结');
  assert.equal(pt1.status, 'paused');
  assert.deepEqual(pt1.steps.map((s: any) => s.status), ['pending', 'pending', 'pending'], 'paused 不动步骤');
  assert.equal(pt1.createdAt, t1.createdAt);

  // PATCH failed 不允许 → 400
  const pFail = await inject('PATCH', `/work/tasks/${t1.id}`, { status: 'failed' });
  assert.equal(pFail.statusCode, 400, pFail.body);
  // PATCH 空 title → 400
  assert.equal((await inject('PATCH', `/work/tasks/${t1.id}`, { title: '   ' })).statusCode, 400);
  // 404
  const p404 = await inject('PATCH', '/work/tasks/nope', { title: 'x' });
  assert.equal(p404.statusCode, 404, p404.body);
  assert.equal((p404.json() as any).error, '任务不存在');

  // 收尾联动：把 step0 置 running、step1 置 failed（直接改库模拟），再 PATCH done
  db.update(workTaskSteps).set({ status: 'running', startedAt: 111 }).where(eqStep(t1.id, 0)).run();
  db.update(workTaskSteps).set({ status: 'failed', detail: '写不出来', startedAt: 111, finishedAt: 222 }).where(eqStep(t1.id, 1)).run();
  const pDone = await inject('PATCH', `/work/tasks/${t1.id}`, { status: 'done', summary: '收工' });
  assert.equal(pDone.statusCode, 200, pDone.body);
  const dt = pDone.json() as any;
  assert.equal(dt.status, 'done');
  assert.equal(dt.summary, '收工');
  assert.deepEqual(
    dt.steps.map((s: any) => s.status),
    ['done', 'failed', 'skipped'],
    'running→done；failed 不动；pending→skipped',
  );
  assert.equal(dt.steps[0].startedAt, 111, '已有 startedAt 不被覆盖');
  assert.ok(dt.steps[0].finishedAt != null, '补 finishedAt');
  assert.ok(dt.steps[2].finishedAt != null, 'skipped 补 finishedAt');
  assert.equal(dt.steps[1].detail, '写不出来', 'failed 步详情保留');

  // retry：failed→pending（detail 保留），task 回 running，summary 保留
  const rt = await inject('POST', `/work/tasks/${t1.id}/retry`);
  assert.equal(rt.statusCode, 200, rt.body);
  const rtt = rt.json() as any;
  assert.equal(rtt.status, 'running');
  assert.equal(rtt.summary, '收工');
  assert.equal(rtt.steps[1].status, 'pending');
  assert.equal(rtt.steps[1].detail, '写不出来');
  assert.equal(rtt.steps[0].status, 'done');
  assert.equal(rtt.steps[2].status, 'skipped');
  // 没有 failed 步骤也允许 retry
  assert.equal((await inject('POST', `/work/tasks/${t1.id}/retry`)).statusCode, 200);
  assert.equal((await inject('POST', '/work/tasks/nope/retry')).statusCode, 404);

  // 软删：返回 ok；列表不再出现；steps 保留；重复删 404
  const del = await inject('DELETE', `/work/tasks/${t1.id}`);
  assert.equal(del.statusCode, 200, del.body);
  assert.deepEqual(del.json(), { ok: true });
  list = (await inject('GET', '/work/tasks')).json() as any;
  assert.deepEqual(list.items.map((t: any) => t.id), [t2.id]);
  const rawTask = db.select().from(workTasks).all().find((t) => t.id === t1.id)!;
  assert.ok(rawTask.deletedAt != null, '软删 deleted_at 应写入');
  assert.equal(db.select().from(workTaskSteps).all().filter((s) => s.taskId === t1.id).length, 3, 'steps 不删');
  assert.equal((await inject('DELETE', `/work/tasks/${t1.id}`)).statusCode, 404);
  assert.equal((await inject('PATCH', `/work/tasks/${t1.id}`, { title: 'x' })).statusCode, 404);
  assert.equal((await inject('POST', `/work/tasks/${t1.id}/retry`)).statusCode, 404);
});

test('work/tasks：cancelled 收尾联动 + 空 steps 创建 + 列表按 status/limit 过滤', async () => {
  const c = await inject('POST', '/work/tasks', { title: '取消测试', steps: [] });
  assert.equal(c.statusCode, 201, c.body);
  const t = c.json() as any;
  assert.deepEqual(t.steps, []);
  const p = await inject('PATCH', `/work/tasks/${t.id}`, { status: 'cancelled' });
  assert.equal(p.statusCode, 200, p.body);
  assert.equal((p.json() as any).status, 'cancelled');
  assert.equal(((await inject('GET', '/work/tasks?status=cancelled')).json() as any).items.length, 1);
});

/* ============================== 4. 产出物 HTTP ============================== */

test('work/artifacts：创建/列表/详情/编辑升版/回滚/收进生活/软删/错误码', async () => {
  // 创建
  const c = await inject('POST', '/work/artifacts', {
    title: '学习计划',
    kind: 'doc',
    content: '# 计划\n第一周',
    conversationId: 'conv-a',
    projectId: 'proj-a',
    taskId: 'task-a',
  });
  assert.equal(c.statusCode, 201, c.body);
  const detail = c.json() as any;
  assert.equal(detail.title, '学习计划');
  assert.equal(detail.kind, 'doc');
  assert.equal(detail.lang, null);
  assert.equal(detail.version, 1);
  assert.equal(detail.source, 'ai');
  assert.equal(detail.conversationId, 'conv-a');
  assert.equal(detail.projectId, 'proj-a');
  assert.equal(detail.taskId, 'task-a');
  assert.equal(detail.content, '# 计划\n第一周');
  assert.equal(detail.contentLength, '# 计划\n第一周'.length);
  assert.deepEqual(
    detail.versions.map((v: any) => [v.version, v.note, v.contentLength]),
    [[1, '初版', '# 计划\n第一周'.length]],
  );
  assert.equal('content' in detail.versions[0], false, '版本项不含 content');
  const aid = detail.id;

  // 创建默认 kind=doc / manual source；错误输入
  await new Promise((r) => setTimeout(r, 8));
  const c2 = await inject('POST', '/work/artifacts', { title: '另一个', content: 'x', source: 'manual' });
  assert.equal(c2.statusCode, 201, c2.body);
  const bid = (c2.json() as any).id;
  assert.equal((c2.json() as any).kind, 'doc');
  assert.equal((c2.json() as any).source, 'manual');
  assert.equal((await inject('POST', '/work/artifacts', { title: 'x', kind: 'pdf', content: 'y' })).statusCode, 400);
  assert.equal((await inject('POST', '/work/artifacts', { title: 'x', content: 'y', source: 'robot' })).statusCode, 400);
  assert.equal((await inject('POST', '/work/artifacts', { title: '', content: 'y' })).statusCode, 400);
  assert.equal((await inject('POST', '/work/artifacts', { title: 'x' })).statusCode, 400);

  // 列表：不含 content；过滤；updatedAt DESC
  let list = (await inject('GET', '/work/artifacts?conversationId=conv-a')).json() as any;
  assert.equal(list.items.length, 1);
  const meta = list.items[0];
  assert.equal(meta.id, aid);
  assert.equal(meta.contentLength, '# 计划\n第一周'.length);
  assert.equal('content' in meta, false, '列表项不含 content');
  assert.equal('versions' in meta, false, '列表项不含 versions');
  assert.equal(((await inject('GET', '/work/artifacts?projectId=proj-a')).json() as any).items.length, 1);
  assert.equal(((await inject('GET', '/work/artifacts?taskId=task-a')).json() as any).items.length, 1);
  assert.equal(((await inject('GET', '/work/artifacts?taskId=nope')).json() as any).items.length, 0);
  assert.equal(((await inject('GET', '/work/artifacts?limit=1')).json() as any).items.length, 1);
  const all = (await inject('GET', '/work/artifacts')).json() as any;
  assert.equal(all.items.length, 2);
  assert.equal(all.items[0].id, bid, 'B 创建较晚，应排最前');

  // 详情
  const d = await inject('GET', `/work/artifacts/${aid}`);
  assert.equal(d.statusCode, 200, d.body);
  assert.equal((d.json() as any).content, '# 计划\n第一周');

  // PATCH：content 变化 → v2；旧内容在版本表
  await new Promise((r) => setTimeout(r, 8));
  const p1 = await inject('PATCH', `/work/artifacts/${aid}`, { content: '# 计划\n第一周\n第二周' });
  assert.equal(p1.statusCode, 200, p1.body);
  let pd = p1.json() as any;
  assert.equal(pd.version, 2);
  assert.equal(pd.content, '# 计划\n第一周\n第二周');
  assert.deepEqual(
    pd.versions.map((v: any) => v.version),
    [2, 1],
    'versions 按 version DESC',
  );
  assert.equal(pd.versions[0].note, '编辑');
  assert.equal(pd.versions[1].note, '初版');
  const allAfterPatch = (await inject('GET', '/work/artifacts')).json() as any;
  assert.equal(allAfterPatch.items[0].id, aid, 'A 刚被更新，应排最前');
  let vers = db.select().from(artifactVersions).all().filter((v) => v.artifactId === aid);
  assert.equal(vers.find((v) => v.version === 1)!.content, '# 计划\n第一周', '旧内容保留在版本表');

  // PATCH：content 相同 → 不升版
  const pSame = await inject('PATCH', `/work/artifacts/${aid}`, { content: '# 计划\n第一周\n第二周' });
  assert.equal(pSame.statusCode, 200, pSame.body);
  assert.equal((pSame.json() as any).version, 2);
  assert.equal((pSame.json() as any).versions.length, 2);

  // PATCH：只改 title/kind/lang → 不升版
  const pMeta = await inject('PATCH', `/work/artifacts/${aid}`, { title: '学习计划（终版）', kind: 'html', lang: 'html' });
  assert.equal(pMeta.statusCode, 200, pMeta.body);
  pd = pMeta.json() as any;
  assert.equal(pd.version, 2);
  assert.equal(pd.title, '学习计划（终版）');
  assert.equal(pd.kind, 'html');
  assert.equal(pd.lang, 'html');
  assert.equal(pd.content, '# 计划\n第一周\n第二周');
  assert.equal(pd.versions.length, 2);

  // PATCH 错误：非法 kind 400；空 title 400；不存在 404
  assert.equal((await inject('PATCH', `/work/artifacts/${aid}`, { kind: 'pdf' })).statusCode, 400);
  assert.equal((await inject('PATCH', `/work/artifacts/${aid}`, { title: '  ' })).statusCode, 400);
  const p404 = await inject('PATCH', '/work/artifacts/nope', { title: 'x' });
  assert.equal(p404.statusCode, 404, p404.body);
  assert.equal((p404.json() as any).error, '产出物不存在');

  // 回滚到 v1：content 回旧值，version=3，写新版本行
  const rb = await inject('POST', `/work/artifacts/${aid}/rollback`, { version: 1 });
  assert.equal(rb.statusCode, 200, rb.body);
  const rbd = rb.json() as any;
  assert.equal(rbd.content, '# 计划\n第一周');
  assert.equal(rbd.version, 3);
  assert.deepEqual(
    rbd.versions.map((v: any) => [v.version, v.note]),
    [
      [3, '回滚到 v1'],
      [2, '编辑'],
      [1, '初版'],
    ],
  );
  vers = db.select().from(artifactVersions).all().filter((v) => v.artifactId === aid);
  assert.equal(vers.length, 3);
  assert.equal(vers.find((v) => v.version === 3)!.content, '# 计划\n第一周');

  // 回滚错误：版本不存在 404；非整数 400
  const rb404 = await inject('POST', `/work/artifacts/${aid}/rollback`, { version: 99 });
  assert.equal(rb404.statusCode, 404, rb404.body);
  assert.equal((rb404.json() as any).error, '版本不存在');
  assert.equal((await inject('POST', `/work/artifacts/${aid}/rollback`, { version: 'x' })).statusCode, 400);
  assert.equal((await inject('POST', '/work/artifacts/nope/rollback', { version: 1 })).statusCode, 404);

  // 收进生活（当前 kind 已改为 html）：notes 表 content = 产出物：<title>\n\n<正文>（html 包 ```lang 代码块），notes 无 title 字段
  const tl = await inject('POST', `/work/artifacts/${aid}/to-life`, {});
  assert.equal(tl.statusCode, 200, tl.body);
  const tlj = tl.json() as any;
  assert.equal(tlj.type, 'note');
  assert.equal(tlj.title, '学习计划（终版）');
  const noteId = tlj.id;
  const note = db.select().from(notes).all().find((n) => n.id === noteId)!;
  assert.equal(note.content, '产出物：学习计划（终版）\n\n```html\n# 计划\n第一周\n```');
  assert.equal(note.letterTheme, 'default');
  assert.ok(note.createdAt > 0 && note.updatedAt > 0);

  // 收进生活：code 包 ```lang 代码块；table 原样；非法 target 400
  const codeC = await inject('POST', '/work/artifacts', { title: '脚本', kind: 'code', lang: 'ts', content: 'const a = 1;' });
  const codeId = (codeC.json() as any).id;
  const codeTl = await inject('POST', `/work/artifacts/${codeId}/to-life`, {});
  assert.equal(codeTl.statusCode, 200, codeTl.body);
  const codeNote = db.select().from(notes).all().find((n) => n.id === (codeTl.json() as any).id)!;
  assert.equal(codeNote.content, '产出物：脚本\n\n```ts\nconst a = 1;\n```');

  const tableC = await inject('POST', '/work/artifacts', { title: '课程表', kind: 'table', content: '周一,数学\n周二,英语' });
  const tableId = (tableC.json() as any).id;
  const tableTl = await inject('POST', `/work/artifacts/${tableId}/to-life`, { target: 'note' });
  assert.equal(tableTl.statusCode, 200, tableTl.body);
  const tableNote = db.select().from(notes).all().find((n) => n.id === (tableTl.json() as any).id)!;
  assert.equal(tableNote.content, '产出物：课程表\n\n周一,数学\n周二,英语');

  // 收进生活（doc）：正文不包代码块
  const docC = await inject('POST', '/work/artifacts', { title: '纯文稿', kind: 'doc', content: '一段纯文本' });
  const docTl = await inject('POST', `/work/artifacts/${(docC.json() as any).id}/to-life`, {});
  const docNote = db.select().from(notes).all().find((n) => n.id === (docTl.json() as any).id)!;
  assert.equal(docNote.content, '产出物：纯文稿\n\n一段纯文本');

  const badTarget = await inject('POST', `/work/artifacts/${aid}/to-life`, { target: 'diary' });
  assert.equal(badTarget.statusCode, 400, badTarget.body);
  assert.equal((await inject('POST', '/work/artifacts/nope/to-life', {})).statusCode, 404);

  // 软删
  const del = await inject('DELETE', `/work/artifacts/${aid}`);
  assert.equal(del.statusCode, 200, del.body);
  assert.deepEqual(del.json(), { ok: true });
  assert.equal((await inject('GET', `/work/artifacts/${aid}`)).statusCode, 404);
  assert.equal((await inject('GET', `/work/artifacts/${aid}`)).json().error, '产出物不存在');
  assert.equal((await inject('GET', '/work/artifacts?conversationId=conv-a')).json().items.length, 0);
  assert.equal((await inject('DELETE', `/work/artifacts/${aid}`)).statusCode, 404);
  const rawArt = db.select().from(artifacts).all().find((a) => a.id === aid)!;
  assert.ok(rawArt.deletedAt != null);
});

/* ============================== 5. 项目空间 + rag instructions ============================== */

test('rag/collections instructions 往返 + work/projects 聚合计数与详情', async () => {
  // POST 带 instructions
  const c1 = await inject('POST', '/rag/collections', { name: '毕设', description: '毕业论文', instructions: '用中文，引用要标注' });
  assert.equal(c1.statusCode, 201, c1.body);
  const pid = (c1.json() as any).id;
  // POST 不带 instructions
  const c2 = await inject('POST', '/rag/collections', { name: '空项目' });
  const pid2 = (c2.json() as any).id;

  const ragList = (await inject('GET', '/rag/collections')).json() as any[];
  assert.equal(ragList.find((c) => c.id === pid).instructions, '用中文，引用要标注');
  assert.equal(ragList.find((c) => c.id === pid2).instructions, '', '未设置时返回空串');
  // PATCH 改 instructions、允许置空
  assert.equal((await inject('PATCH', `/rag/collections/${pid}`, { instructions: '只写结论' })).statusCode, 200);
  assert.equal(((await inject('GET', '/rag/collections')).json() as any[]).find((c) => c.id === pid).instructions, '只写结论');
  assert.equal((await inject('PATCH', `/rag/collections/${pid}`, { instructions: '' })).statusCode, 200);
  assert.equal(((await inject('GET', '/rag/collections')).json() as any[]).find((c) => c.id === pid).instructions, '');
  assert.equal((await inject('PATCH', `/rag/collections/${pid}`, { instructions: '用中文，引用要标注' })).statusCode, 200);

  // 造数据：1 条会话、1 条未删产出物、1 条已删产出物、1 条已删会话、1 条 rag 文档关联
  db.insert(conversations).values({ id: 'pconv-1', title: '毕设讨论', projectId: pid, createdAt: 10, updatedAt: 20 }).run();
  db.insert(conversations).values({ id: 'pconv-del', title: '已删会话', projectId: pid, createdAt: 11, updatedAt: 21, deletedAt: 99 }).run();
  await inject('POST', '/work/artifacts', { title: '开题报告', kind: 'doc', content: '正文', projectId: pid, conversationId: 'pconv-1' });
  await new Promise((r) => setTimeout(r, 8));
  await inject('POST', '/work/artifacts', { title: '临时稿', kind: 'doc', content: 'x', projectId: pid });
  const delArt = (await inject('GET', `/work/artifacts?projectId=${pid}`)).json().items.find((a: any) => a.title === '临时稿');
  await inject('DELETE', `/work/artifacts/${delArt.id}`);
  db.insert(ragDocuments).values({ id: 'pdoc-1', title: '参考文献', content: '内容', createdAt: 1, updatedAt: 1 }).run();
  db.insert(ragDocumentCollections).values({ id: 'plink-1', documentId: 'pdoc-1', collectionId: pid, createdAt: 1 }).run();

  // 列表聚合
  const projects = (await inject('GET', '/work/projects')).json() as any;
  assert.equal(projects.items.length, 2);
  const p = projects.items.find((x: any) => x.id === pid);
  assert.equal(p.name, '毕设');
  assert.equal(p.description, '毕业论文');
  assert.equal(p.instructions, '用中文，引用要标注');
  assert.equal(p.documentCount, 1);
  assert.equal(p.conversationCount, 1, '已删会话不计');
  assert.equal(p.artifactCount, 1, '已删产出物不计');
  assert.equal(typeof p.createdAt, 'number');
  const p2 = projects.items.find((x: any) => x.id === pid2);
  assert.equal(p2.instructions, '');
  assert.equal(p2.conversationCount, 0);
  assert.equal(p2.artifactCount, 0);
  assert.equal(p2.documentCount, 0);

  // 详情：conversations（未删、project_id 匹配、updatedAt DESC、最多 20）+ artifacts（未删、updatedAt DESC、最多 20）
  // 再补 20 条会话，验证最多 20 且最新在前
  for (let i = 0; i < 20; i += 1) {
    db.insert(conversations)
      .values({ id: `pconv-x${i}`, title: `会话${i}`, projectId: pid, createdAt: 10, updatedAt: 100 + i })
      .run();
  }
  const detail = (await inject('GET', `/work/projects/${pid}`)).json() as any;
  assert.equal(detail.id, pid);
  assert.equal(detail.conversationCount, 21, '计数不受详情截断影响');
  assert.equal(detail.conversations.length, 20, '详情最多 20 条会话');
  assert.equal(detail.conversations[0].id, 'pconv-x19', 'updatedAt DESC');
  assert.deepEqual(Object.keys(detail.conversations[0]).sort(), ['id', 'title', 'updatedAt']);
  assert.equal(detail.artifacts.length, 1);
  assert.equal(detail.artifacts[0].title, '开题报告');
  assert.equal('content' in detail.artifacts[0], false);

  // 404：不存在 / 已删 collection
  const nf = await inject('GET', '/work/projects/nope');
  assert.equal(nf.statusCode, 404, nf.body);
  assert.equal((nf.json() as any).error, '项目不存在');
  await inject('DELETE', `/rag/collections/${pid2}`);
  const nf2 = await inject('GET', `/work/projects/${pid2}`);
  assert.equal(nf2.statusCode, 404, nf2.body);
  assert.equal(((await inject('GET', '/work/projects')).json() as any).items.some((x: any) => x.id === pid2), false);
});

/* ============================== 6. chat/stream 联动 ============================== */

test('filterBuiltinTools：普通模式放行四个工作台工具，ticketMode 不放行；WORK_TASK_NOTE 说明要点', () => {
  const all = listBuiltinTools();
  const names = all.map((t) => t.name);
  for (const n of ['task_create', 'task_step', 'task_finish', 'artifact_save']) {
    assert.ok(names.includes(n), `registry 应注册 ${n}`);
  }
  const workNames = ['task_create', 'task_step', 'task_finish', 'artifact_save'];
  const normal = filterBuiltinTools(all, { ticketMode: false, ragOn: false, hasImage: false, web: false }).map((t) => t.name);
  for (const n of workNames) assert.ok(normal.includes(n), `普通模式应放行 ${n}`);
  const ticket = filterBuiltinTools(all, { ticketMode: true, ragOn: false, hasImage: false, web: false }).map((t) => t.name);
  for (const n of workNames) assert.equal(ticket.includes(n), false, `ticketMode 不应放行 ${n}`);

  // FOCUS_NOTE 原文不动（M5 关键句仍在）；WORK_TASK_NOTE 覆盖契约要点
  assert.match(FOCUS_NOTE, /做事优先/);
  assert.match(FOCUS_NOTE, /少寒暄少撒娇/);
  for (const kw of ['task_create', 'task_step', 'artifact_save', 'task_finish', 'doc', 'table', 'code', 'html', 'svg', '2 步']) {
    assert.ok(WORK_TASK_NOTE.includes(kw), `WORK_TASK_NOTE 应提到 ${kw}`);
  }
  assert.ok(WORK_TASK_NOTE.includes('不要建任务卡'), '应提醒简单闲聊不要建任务卡');
});

test('chat/stream：collectionId 作当前项目——写 conversations.project_id、注入【项目指令】、聚焦追加顺序、工具带 projectId', async () => {
  // 项目（collection）+ 会话
  const colRes = await inject('POST', '/rag/collections', { name: '毕设项目', instructions: '本项目只用中文回答，输出要简洁。' });
  const projectId = (colRes.json() as any).id;
  db.insert(conversations).values({ id: 'conv-chat', title: '写开题', createdAt: 1000, updatedAt: 1000 }).run();

  mockToolCall = { name: 'task_create', arguments: { title: '写开题报告', goal: '完成开题', steps: ['查资料', '写初稿'] } };
  mockStreamText = '好的，开始吧。';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '帮我写开题报告' }],
    conversationId: 'conv-chat',
    collectionId: projectId,
    rag: false,
    focus: true,
  });
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.equal(events.some((e) => e.type === 'error'), false, res.body);
  assert.ok(events.some((e) => e.type === 'tool_call'), 'SSE 应有 tool_call 事件');
  const deltas = events.filter((e) => e.type === 'delta').map((e) => e.content).join('');
  assert.equal(deltas, '好的，开始吧。');

  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 2, `应两轮模型调用，实际 ${reqs.length}`);
  const sys = String(reqs[0].body.messages[0]?.content ?? '');
  // 项目指令块
  assert.ok(sys.includes('【项目指令】\n本项目只用中文回答，输出要简洁。'), 'system 应含【项目指令】块');
  // 专注模式 + 任务卡提示，且顺序：FOCUS_NOTE → WORK_TASK_NOTE → 项目指令
  assert.ok(sys.includes('【专注模式'), 'focus 应注入专注模式提示');
  const iFocus = sys.indexOf('【专注模式');
  const iWork = sys.indexOf('【任务卡');
  const iProj = sys.indexOf('【项目指令】');
  assert.ok(iFocus >= 0 && iWork > iFocus, 'WORK_TASK_NOTE 应追加在 FOCUS_NOTE 之后');
  assert.ok(iProj > iWork, '项目指令应排在任务卡提示之后（ragBlock 之前）');
  // 工具暴露：四个工作台工具在 tools 里
  const toolNames: string[] = (reqs[0].body.tools ?? []).map((t: any) => t.function?.name);
  for (const n of ['task_create', 'task_step', 'task_finish', 'artifact_save']) {
    assert.ok(toolNames.includes(n), `tools 应包含 ${n}`);
  }

  // 工具结果回传 + 落库：task 带 conversationId/projectId
  const toolMsg = (reqs[1].body.messages as any[]).find((m) => m.role === 'tool');
  assert.ok(toolMsg, '第二轮应含 tool 消息');
  const toolOut = String(toolMsg.content);
  assert.match(toolOut, /^任务卡已建立（id=[^）]+）。步骤：1\) 查资料；2\) 写初稿；$/);
  const taskId = /id=([^）]+)/.exec(toolOut)![1];
  const task = db.select().from(workTasks).all().find((t) => t.id === taskId)!;
  assert.equal(task.conversationId, 'conv-chat');
  assert.equal(task.projectId, projectId, '工具建任务应带 projectId=collectionId');
  const stepRows = db.select().from(workTaskSteps).all().filter((s) => s.taskId === taskId).sort((a, b) => a.idx - b.idx);
  assert.deepEqual(stepRows.map((s) => s.title), ['查资料', '写初稿']);
  // conversations.project_id 被写入 collectionId
  const conv = db.select().from(conversations).all().find((c) => c.id === 'conv-chat')!;
  assert.equal(conv.projectId, projectId, '应写 conversations.project_id = collectionId');
});

test('chat/stream：未传 collectionId 时 projectId 回退会话已存 project_id；不注入项目指令；artifact_save 带 projectId', async () => {
  const colRes = await inject('POST', '/rag/collections', { name: '项目X', instructions: '不该被注入的指令' });
  const projectId = (colRes.json() as any).id;
  db.insert(conversations).values({ id: 'conv-2', title: '会话2', projectId, createdAt: 1000, updatedAt: 1000 }).run();

  mockToolCall = { name: 'artifact_save', arguments: { title: '开题报告', kind: 'doc', content: '# 开题\n正文内容' } };
  mockStreamText = '已经保存好了。';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '把开题报告存成产出物' }],
    conversationId: 'conv-2',
    rag: false,
  });
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.equal(events.some((e) => e.type === 'error'), false, res.body);
  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 2, `应两轮模型调用，实际 ${reqs.length}`);
  const sys = String(reqs[0].body.messages[0]?.content ?? '');
  assert.equal(sys.includes('【项目指令】'), false, '未传 collectionId 不应注入项目指令');
  assert.equal(sys.includes('【任务卡'), false, '非 focus 不应追加任务卡提示');

  const toolMsg = (reqs[1].body.messages as any[]).find((m) => m.role === 'tool');
  assert.match(String(toolMsg.content), /^产出物已保存：开题报告（id=[^）]+，v1，kind=doc）$/);
  const art = db.select().from(artifacts).all().find((a) => a.title === '开题报告')!;
  assert.equal(art.conversationId, 'conv-2');
  assert.equal(art.projectId, projectId, '未传 collectionId 时 projectId 应取会话已存 project_id');
  const conv = db.select().from(conversations).all().find((c) => c.id === 'conv-2')!;
  assert.equal(conv.projectId, projectId, '会话已有 project_id 不被覆盖');
});

test('chat/stream：collectionId 指向不存在的项目时回退会话已存 project_id，不覆盖、不报错', async () => {
  const colRes = await inject('POST', '/rag/collections', { name: '真实项目', instructions: '真实指令' });
  const projectId = (colRes.json() as any).id;
  db.insert(conversations).values({ id: 'conv-3', title: '会话3', projectId, createdAt: 1000, updatedAt: 1000 }).run();

  mockToolCall = { name: 'task_create', arguments: { title: '回退任务', steps: ['一步'] } };
  mockStreamText = '收到。';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '建个任务' }],
    conversationId: 'conv-3',
    collectionId: 'ghost-project',
    rag: false,
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(parseSse(res.body).some((e) => e.type === 'error'), false, res.body);
  const reqs = chatStreamRequests();
  const sys = String(reqs[0].body.messages[0]?.content ?? '');
  assert.equal(sys.includes('【项目指令】'), false, '不存在的项目不应注入指令');
  const task = db.select().from(workTasks).all().find((t) => t.title === '回退任务')!;
  assert.ok(task, '任务应创建成功');
  assert.equal(task.projectId, projectId, 'projectId 回退到会话已存 project_id');
  const conv = db.select().from(conversations).all().find((c) => c.id === 'conv-3')!;
  assert.equal(conv.projectId, projectId, '不覆盖会话已存 project_id');
});

test('chat/stream 权限 off：强行调用 task_create 被拒、不落库、模型收到「已被关闭」', async () => {
  setSetting('tool.permissions', { 'builtin:task_create': 'off' });
  mockToolCall = { name: 'task_create', arguments: { title: '不该建的任务', steps: ['一步'] } };
  mockStreamText = '任务卡工具现在关着，我先直接说。';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '帮我建个任务卡' }],
    rag: false,
    longChat: true,
    focus: true,
  });
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.equal(events.some((e) => e.type === 'error'), false, res.body);
  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 2, `off 工具被强行调用后仍应把结果回给模型，实际 ${reqs.length}`);
  const firstNames: string[] = (reqs[0].body.tools ?? []).map((t: any) => t.function?.name);
  assert.equal(firstNames.includes('task_create'), false, 'off 工具不应暴露给模型');
  assert.equal(firstNames.includes('task_step'), true, '未 off 的工作台工具应保留');
  const toolMsg = (reqs[1].body.messages as any[]).find((m) => m.role === 'tool');
  assert.ok(toolMsg, '第二轮应含 tool 消息');
  assert.match(String(toolMsg.content), /已被关闭/);
  assert.match(String(toolMsg.content), /task_create/);
  assert.equal(db.select().from(workTasks).all().length, 0, 'off 工具不应落任务');
  assert.equal(db.select().from(workTaskSteps).all().length, 0);
  assert.equal(db.select().from(toolCalls).all().length, 0, 'off 工具不应落调用记录');
  const deltas = events.filter((e) => e.type === 'delta').map((e) => e.content).join('');
  assert.equal(deltas, '任务卡工具现在关着，我先直接说。');
});

test('chat/stream 工具链：task_step → task_finish → artifact_save 落库正确（conversationId/projectId）', async () => {
  const colRes = await inject('POST', '/rag/collections', { name: '链路项目' });
  const projectId = (colRes.json() as any).id;
  db.insert(conversations).values({ id: 'conv-chain', title: '链路会话', createdAt: 1000, updatedAt: 1000 }).run();
  // 先建一个带步骤的任务（等价于前端/上一轮任务卡已持有的 taskId）
  const created = (
    await inject('POST', '/work/tasks', {
      title: '交付上线',
      steps: ['查资料', '写方案'],
      conversationId: 'conv-chain',
      projectId,
    })
  ).json() as any;
  const taskId = created.id as string;
  assert.equal(created.steps.length, 2);

  mockToolQueue = [
    { name: 'task_step', arguments: { taskId, step: 1, status: 'done', detail: '资料齐了' } },
    { name: 'task_finish', arguments: { taskId, summary: '方案已交付', status: 'done' } },
    {
      name: 'artifact_save',
      arguments: {
        title: '上线方案',
        kind: 'table',
        content: '| 项 | 值 |\n| --- | --- |\n| A | 1 |',
        task_id: taskId,
      },
    },
  ];
  mockStreamText = '任务已完成，方案也存成产出物了。';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '把任务收尾并把方案存成产出物' }],
    conversationId: 'conv-chain',
    collectionId: projectId,
    rag: false,
    focus: true,
  });
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.equal(events.some((e) => e.type === 'error'), false, res.body);
  assert.ok(events.filter((e) => e.type === 'tool_call').length >= 3, 'SSE 应有 3 次 tool_call 事件');
  const reqs = chatStreamRequests();
  assert.equal(reqs.length, 4, `3 次工具调用 + 最后收尾，应 4 轮模型调用，实际 ${reqs.length}`);

  // 每轮 tool 消息回传内容
  const toolMsgs = (reqs[3].body.messages as any[]).filter((m) => m.role === 'tool').map((m) => String(m.content));
  assert.equal(toolMsgs.length, 3);
  assert.equal(toolMsgs[0], '步骤 1 已更新为 done');
  assert.equal(toolMsgs[1], '任务已结束（done）');
  assert.match(toolMsgs[2], /^产出物已保存：上线方案（id=[^）]+，v1，kind=table）$/);

  // 落库：步骤 / 任务 / 产出物 / 版本
  const stepRows = db.select().from(workTaskSteps).all().filter((s) => s.taskId === taskId);
  const step0 = stepRows.find((s) => s.idx === 0)!;
  assert.equal(step0.status, 'done');
  assert.equal(step0.detail, '资料齐了');
  assert.ok(step0.finishedAt, 'done 步骤应写 finishedAt');
  const step1 = stepRows.find((s) => s.idx === 1)!;
  assert.equal(step1.status, 'skipped', '收尾时 pending 步骤应 skipped');
  const task = db.select().from(workTasks).all().find((t) => t.id === taskId)!;
  assert.equal(task.status, 'done');
  assert.equal(task.summary, '方案已交付');
  const art = db.select().from(artifacts).all().find((a) => a.title === '上线方案')!;
  assert.equal(art.conversationId, 'conv-chain');
  assert.equal(art.projectId, projectId, 'artifact_save 应带 projectId=collectionId');
  assert.equal(art.taskId, taskId);
  assert.equal(art.kind, 'table');
  assert.equal(art.version, 1);
  const vers = db.select().from(artifactVersions).all().filter((v) => v.artifactId === art.id);
  assert.equal(vers.length, 1);
  assert.equal(vers[0].note, '初版');
  const conv = db.select().from(conversations).all().find((c) => c.id === 'conv-chain')!;
  assert.equal(conv.projectId, projectId, 'conversations.project_id 应同步为 collectionId');

  const deltas = events.filter((e) => e.type === 'delta').map((e) => e.content).join('');
  assert.equal(deltas, '任务已完成，方案也存成产出物了。');
});

/* ------------------------------ 测试内小工具 ------------------------------ */

// 直接按 (taskId, idx) 定位步骤
function eqStep(taskId: string, idx: number) {
  return and(eq(workTaskSteps.taskId, taskId), eq(workTaskSteps.idx, idx));
}
