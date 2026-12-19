// 夜航船 v4（2026-12-17）：开船/小剧场/邀请 v4/记忆/DTO 回归测试。
// 独立临时库（tests/_setup.ts 把 DATABASE_PATH 指到系统临时目录）；模型用本地 mock HTTP 服务。
import './_setup.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, initDatabase } from '../src/db/client.js';
import {
  memories,
  messages,
  settings,
  stations,
  ticketInvitations,
  ticketMessages,
  tickets,
} from '../src/db/schema.js';
import { ticketRoutes } from '../src/routes/tickets.js';
import { chatRoutes } from '../src/routes/chat.js';
import { setSetting } from '../src/routes/settings.js';
import {
  acceptInvitation,
  createInvitation,
  invitationById,
  invitationPending,
  pendingInvitationBlock,
  swapInvitation,
} from '../src/services/ticketFlow.js';
import { buildTicketCard, isTheaterCommand, parseTheaterCommand } from '../src/services/theaterFlow.js';
import { buildMemoryContext, retrieveMemories } from '../src/routes/memories.js';
import { runTool } from '../src/services/toolRunner.js';
import { newId, now } from '../src/utils/id.js';

/* ------------------------------ mock 模型服务 ------------------------------ */

let mockMode: 'ok' | 'fail' = 'fail';
let mockContent = '';
let mockRequests: Record<string, any>[] = [];

const mockServer: Server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    try {
      mockRequests.push(JSON.parse(raw || '{}'));
    } catch {
      mockRequests.push({ raw });
    }
    if (mockMode === 'fail') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'mock model down' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock-completion',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: mockContent }, finish_reason: 'stop' }],
      }),
    );
  });
});

/* ------------------------------ 脚手架 ------------------------------ */

let app: FastifyInstance;

function inject(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url: `/api${url}`,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

/** 每个用例独立：清空三张票表 + 记忆 + 主聊天消息 + mock 状态 */
function reset(): void {
  db.delete(ticketMessages).run();
  db.delete(ticketInvitations).run();
  db.delete(tickets).run();
  db.delete(memories).run();
  db.delete(messages).run();
  mockMode = 'fail';
  mockContent = '';
  mockRequests = [];
}

before(async () => {
  initDatabase();
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockServer.address() as AddressInfo).port;
  db.delete(stations).run();
  setSetting('api.baseUrl', `http://127.0.0.1:${port}/v1`);
  setSetting('api.apiKey', 'test-key');
  setSetting('model.default', 'mock-model');
  app = Fastify();
  await app.register(ticketRoutes, { prefix: '/api' });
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

/* ------------------------------ 小工具 ------------------------------ */

async function createTicket(fields: Record<string, unknown>): Promise<string> {
  const res = await inject('POST', '/tickets', fields);
  assert.equal(res.statusCode, 201, res.body);
  return res.json().id as string;
}

async function getTicket(id: string): Promise<any> {
  const res = await inject('GET', `/tickets/${id}`);
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

function addMemory(content: string, source = 'chat', category = 'event', importance = 3): string {
  const ts = now();
  const id = newId();
  db.insert(memories)
    .values({
      id,
      category,
      content,
      source,
      relatedEntity: null,
      importance,
      active: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    })
    .run();
  return id;
}

function addMainMessage(conversationId: string, role: 'user' | 'assistant', content: string): void {
  const ts = now();
  db.insert(messages)
    .values({ id: newId(), conversationId, role, content, status: 'done', createdAt: ts, updatedAt: ts })
    .run();
}

function memRows() {
  return db.select().from(memories).all();
}

function parseSse(raw: string): any[] {
  return raw
    .split('\n\n')
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.startsWith('data:'))
    .map((chunk) => JSON.parse(chunk.slice(5).trim()));
}

async function runBuiltin(name: string, args: Record<string, unknown>, ticketId?: string | null) {
  const r = await runTool({ kind: 'builtin', name, arguments: args, conversationId: null, ticketId: ticketId ?? null });
  assert.equal(r.status, 'ok', JSON.stringify(r));
  return (r as { status: 'ok'; result: string }).result;
}

/* ============================== 1. 迁移 ============================== */

test('迁移：v4 新列都已在临时库建好', () => {
  const cols = (table: string): string[] =>
    (db as unknown as { $client: { prepare: (sql: string) => { all: () => { name: string }[] } } }).$client
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((c) => c.name);
  for (const c of ['mode', 'hook', 'world', 'recap', 'content', 'story', 'world_auto', 'opened_at', 'generated_at', 'memory_id']) {
    assert.ok(cols('tickets').includes(c), `tickets 缺列 ${c}`);
  }
  for (const c of ['mode', 'content', 'world', 'recap', 'world_auto']) {
    assert.ok(cols('ticket_invitations').includes(c), `ticket_invitations 缺列 ${c}`);
  }
  assert.ok(cols('ticket_messages').includes('meta'), 'ticket_messages 缺列 meta');
});

/* ============================== 2. $ 指令解析 ============================== */

test('$指令解析：标题/字数/命令判定', () => {
  const cmd = '$暂停当前剧情，写一篇《雨夜重逢》的小剧场，不少于 2000 字';
  assert.equal(isTheaterCommand(cmd), true);
  assert.equal(isTheaterCommand('  $ 暂停一下'), true);
  assert.equal(isTheaterCommand('我想 $暂停当前剧情'), false);
  assert.equal(isTheaterCommand('暂停当前剧情'), false);
  const p = parseTheaterCommand(cmd);
  assert.equal(p.instruction, cmd);
  assert.equal(p.title, '雨夜重逢');
  assert.equal(p.chars, 2000);

  // 没有标题 → 默认按日期；没有字数 → 默认 1500
  const def = parseTheaterCommand('$暂停当前剧情，写一篇小剧场');
  assert.match(def.title, /^小剧场 · \d{1,2}月\d{1,2}日$/);
  assert.equal(def.chars, 1500);

  // 「约 N 字」、上下限
  assert.equal(parseTheaterCommand('$暂停当前剧情，写一篇「灯下」约 1200 字的番外').title, '灯下');
  assert.equal(parseTheaterCommand('$暂停当前剧情，写一篇“雨夜”约 1200 字').title, '雨夜');
  assert.equal(parseTheaterCommand('$暂停当前剧情，写一篇“雨夜”约 1200 字').chars, 1200);
  assert.equal(parseTheaterCommand('$暂停当前剧情，写一篇不少于 9999 字的番外').chars, 8000);
  assert.equal(parseTheaterCommand('$暂停当前剧情，写一篇约 50 字的番外').chars, 300);
  // 多个书名号取最早出现的
  assert.equal(parseTheaterCommand('$暂停当前剧情，写《甲》和《乙》').title, '甲');
});

/* ============================== 3. 记忆注入截断 ============================== */

test('buildMemoryContext：theater 截 900 + 全文见夜航船、ticket 截 500、其它原样', () => {
  addMemory('平'.repeat(2000), 'theater');
  addMemory('对'.repeat(900), 'ticket');
  addMemory('普'.repeat(1200), 'chat');
  addMemory('短'.repeat(100), 'theater');
  const ctx = buildMemoryContext('随便');
  assert.ok(ctx.includes(`- [event] ${'平'.repeat(900)}…（全文见夜航船）`), 'theater 截断格式');
  assert.ok(!ctx.includes('平'.repeat(901)), 'theater 正文不能超过 900');
  assert.ok(ctx.includes(`- [event] ${'对'.repeat(499)}…`), 'ticket 截到 500（499+…）');
  assert.ok(!ctx.includes('对'.repeat(500)), 'ticket 正文不能到 500');
  assert.ok(ctx.includes(`- [event] ${'普'.repeat(1200)}`), '其它来源原样');
  assert.ok(ctx.includes(`- [event] ${'短'.repeat(100)}`), '短 theater 原样');
});

/* ============================== 4. POST/PATCH /tickets v4 ============================== */

test('POST /tickets：v4 字段与 DTO、默认值、worldAuto', async () => {
  const id = await createTicket({
    title: '雨夜小剧场',
    mode: 'side',
    hook: '雨好像没有要停的意思。',
    world: '旧书店二楼',
    recap: '上一段说到：雨夜。',
    content: '写一段雨夜重逢，约 1200 字',
    worldAuto: true,
    // 这些服务端字段 POST 不该接受：
    story: '不该被写入',
    openedAt: 123,
    generatedAt: 456,
    memoryId: 'hack',
  });
  const t = await getTicket(id);
  assert.equal(t.mode, 'side');
  assert.equal(t.title, '雨夜小剧场');
  assert.equal(t.hook, '雨好像没有要停的意思。');
  assert.equal(t.world, '旧书店二楼');
  assert.equal(t.recap, '上一段说到：雨夜。');
  assert.equal(t.content, '写一段雨夜重逢，约 1200 字');
  assert.equal(t.worldAuto, true);
  assert.equal(t.story, '');
  assert.equal(t.openedAt, null);
  assert.equal(t.generatedAt, null);
  assert.equal(t.memoryId, null);
  assert.equal(t.charName, '小蓝莓');
  assert.equal(t.userName, '我');

  // 空标题/非法 mode/缺省玩法
  const a = await createTicket({ mode: 'side' });
  assert.equal((await getTicket(a)).title, '小剧场');
  const b = await createTicket({ mode: 'bogus', worldAuto: false, world: '手填背景' });
  const bd = await getTicket(b);
  assert.equal(bd.mode, 'roleplay');
  assert.equal(bd.title, '未命名剧目');
  assert.equal(bd.world, '手填背景');
  assert.equal(bd.worldAuto, false);

  // 列表也带新字段
  const list = (await inject('GET', '/tickets')).json() as any[];
  assert.equal(list.length, 3);
  assert.ok(list.every((x) => 'mode' in x && 'worldAuto' in x && 'story' in x && 'content' in x));
});

test('PATCH /tickets：新字段 + worldAuto 规则（改动才置 0；显式优先；同值保留）', async () => {
  const id = await createTicket({ title: '雨停之前', hook: '雨好像没有要停', charName: '小蓝莓', userName: '我' });
  let res = await inject('PATCH', `/tickets/${id}`, { title: '雨停之后', world: '用户写的背景', hook: '新钩子' });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { ok: true });
  let t = await getTicket(id);
  assert.equal(t.title, '雨停之后');
  assert.equal(t.hook, '新钩子');
  assert.equal(t.world, '用户写的背景');
  assert.equal(t.worldAuto, false);

  // 显式 worldAuto:true
  await inject('PATCH', `/tickets/${id}`, { world: 'AI 补的背景', worldAuto: true });
  t = await getTicket(id);
  assert.equal(t.world, 'AI 补的背景');
  assert.equal(t.worldAuto, true);

  // 同值 world 且没带 worldAuto → 保留 true
  await inject('PATCH', `/tickets/${id}`, { world: 'AI 补的背景', recap: '前情提要一句话' });
  t = await getTicket(id);
  assert.equal(t.worldAuto, true);
  assert.equal(t.recap, '前情提要一句话');

  // world 真的变了且没带 worldAuto → 置 0
  await inject('PATCH', `/tickets/${id}`, { world: '再改一次' });
  t = await getTicket(id);
  assert.equal(t.world, '再改一次');
  assert.equal(t.worldAuto, false);

  // 切小剧场 + content/mode
  await inject('PATCH', `/tickets/${id}`, { mode: 'side', content: '写一段番外' });
  t = await getTicket(id);
  assert.equal(t.mode, 'side');
  assert.equal(t.content, '写一段番外');
});

/* ============================== 5. assist ============================== */

test('POST /tickets/assist：字段校验 + 无模型本地兜底（world/recap/existing/none）', async () => {
  let res = await inject('POST', '/tickets/assist', { field: 'title' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().message, 'field 只能是 world 或 recap');

  // world 兜底：用标题/钩子/参演人拼（草稿里没有分类字段）
  res = await inject('POST', '/tickets/assist', {
    field: 'world',
    draft: { title: '雨停之前', hook: '雨好像没有要停的意思。', charName: '小蓝莓', userName: '阿青' },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().text, '《雨停之前》是一出小蓝莓与阿青的故事。故事从「雨好像没有要停的意思。」说起。');
  assert.equal(res.json().source, 'fallback');
  assert.match(res.json().note, /票面信息/);

  // 票上有分类时，兜底会带上分类
  const catTicket = await createTicket({ title: '雨停之前', category: '都市' });
  res = await inject('POST', '/tickets/assist', { field: 'world', ticketId: catTicket });
  assert.equal(res.json().text, '《雨停之前》是一出都市题材的小蓝莓与我的故事。');
  assert.equal(res.json().source, 'fallback');

  // existing 有值 → 原样返回并提示保留
  res = await inject('POST', '/tickets/assist', {
    field: 'world',
    existing: '我原来写的背景',
    draft: { title: '雨停之前' },
  });
  assert.equal(res.json().text, '我原来写的背景');
  assert.equal(res.json().source, 'fallback');
  assert.match(res.json().note, /保留/);

  // recap 兜底：从票的 hook 接
  const tid = await createTicket({ title: '雨停之前', hook: '雨好像没有要停' });
  res = await inject('POST', '/tickets/assist', { field: 'recap', ticketId: tid });
  assert.equal(res.json().text, '上一段说到：雨好像没有要停。');
  assert.equal(res.json().source, 'fallback');

  // 没有任何素材 → none
  res = await inject('POST', '/tickets/assist', { field: 'world', draft: {} });
  assert.equal(res.json().text, '');
  assert.equal(res.json().source, 'none');

  // assist 不写库
  assert.equal((await getTicket(tid)).world, '');
  assert.equal(memRows().length, 0);
});

test('POST /tickets/assist：模型可用时返回整理文本（含聊天/记忆上下文），不写库', async () => {
  mockMode = 'ok';
  mockContent = '  「旧书店的二楼亮着一盏灯，雨声把整条街压得很低。」  ';
  const tid = await createTicket({ title: '雨停之前', hook: '雨好像没有要停' });
  addMainMessage('conv-assist', 'user', '我们刚才说到旧书店的灯');
  addMainMessage('conv-assist', 'assistant', '嗯，灯还亮着。');
  addMemory('旧书店的灯是阿青留下的', 'chat');
  const beforeMem = memRows().length;

  const res = await inject('POST', '/tickets/assist', { field: 'world', ticketId: tid, chatId: 'conv-assist' });
  assert.equal(res.statusCode, 200);
  const got = res.json();
  assert.equal(got.source, 'model');
  assert.equal(got.text, '旧书店的二楼亮着一盏灯，雨声把整条街压得很低。');

  assert.equal(mockRequests.length, 1);
  const req = mockRequests[0];
  assert.equal(req.model, 'mock-model');
  assert.equal(req.temperature, 0.4);
  assert.equal(req.max_tokens, 900);
  assert.ok(Array.isArray(req.messages) && req.messages.length >= 2);
  assert.equal(req.messages[0].role, 'system');
  assert.match(String(req.messages[0].content), /世界观|背景/);
  const userPrompt = String(req.messages[req.messages.length - 1].content);
  assert.ok(userPrompt.includes('我们刚才说到旧书店的灯'), '应带上主聊天上下文');
  assert.ok(userPrompt.includes('旧书店的灯是阿青留下的'), '应带上长期记忆');
  assert.ok(userPrompt.includes('雨停之前'), '应带上票面信息');

  // 不写库
  assert.equal((await getTicket(tid)).world, '');
  assert.equal(memRows().length, beforeMem);

  // existing 有值：走「已有草稿基础上整理」
  mockContent = '整理后的世界观。';
  const res2 = await inject('POST', '/tickets/assist', {
    field: 'world',
    existing: '我写了一半：旧书店二楼',
    draft: { title: '雨停之前' },
  });
  assert.equal(res2.json().source, 'model');
  assert.equal(res2.json().text, '整理后的世界观。');
  const userPrompt2 = String(mockRequests[1].messages[mockRequests[1].messages.length - 1].content);
  assert.ok(userPrompt2.includes('已有草稿'), '应提示已有草稿');
  assert.ok(userPrompt2.includes('我写了一半：旧书店二楼'), '应带上已有草稿内容');
});

/* ============================== 6. open：对戏 ============================== */

test('POST /tickets/:id/open 对戏：无模型兜底补 world/recap + 写记忆 + 幂等', async () => {
  const tid = await createTicket({ title: '雨停之前', hook: '雨好像没有要停' });
  const res = await inject('POST', `/tickets/${tid}/open`, { chatId: 'conv-open' });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  assert.deepEqual(body.filled, { world: true, recap: true });
  assert.equal(body.firstOpen, true);
  const world = '《雨停之前》是一出小蓝莓与我的故事。故事从「雨好像没有要停」说起。';
  assert.equal(body.ticket.world, world);
  assert.equal(body.ticket.worldAuto, true);
  assert.equal(body.ticket.recap, '上一段说到：雨好像没有要停。');
  assert.equal(typeof body.ticket.openedAt, 'number');
  assert.equal(typeof body.ticket.memoryId, 'string');
  const memoryId = body.ticket.memoryId as string;

  // 记忆落库内容
  const mem = memRows().find((m) => m.id === memoryId);
  assert.ok(mem, '应写入对戏记忆');
  assert.equal(mem.source, 'ticket');
  assert.equal(mem.category, 'event');
  assert.equal(mem.importance, 3);
  assert.equal(mem.active, true);
  assert.equal(mem.deletedAt, null);
  const expectedContent = `【对戏】《雨停之前》｜参演：小蓝莓 × 我｜一句话：雨好像没有要停｜世界观/背景：${world}｜前情提要：上一段说到：雨好像没有要停。`;
  assert.equal(mem.content, expectedContent);
  assert.equal(memRows().length, 1);

  // 再开一次：幂等（firstOpen=false、不重写字段、不新建/不重复记忆）
  const res2 = await inject('POST', `/tickets/${tid}/open`, {});
  assert.equal(res2.statusCode, 200);
  const body2 = res2.json();
  assert.deepEqual(body2.filled, { world: false, recap: false });
  assert.equal(body2.firstOpen, false);
  assert.equal(body2.ticket.world, world);
  assert.equal(body2.ticket.recap, '上一段说到：雨好像没有要停。');
  assert.equal(body2.ticket.openedAt, body.ticket.openedAt);
  assert.equal(body2.ticket.memoryId, memoryId);
  assert.equal(memRows().length, 1);

  // 不存在的票 → 404
  const nf = await inject('POST', '/tickets/not-a-ticket/open', {});
  assert.equal(nf.statusCode, 404);
  assert.equal(nf.json().message, '票不存在');
});

test('POST /tickets/:id/open：只有标题的旧票也能优雅开船（模型不可用）', async () => {
  const tid = await createTicket({ title: '只有标题' });
  const res = await inject('POST', `/tickets/${tid}/open`, {});
  assert.equal(res.statusCode, 200, res.body);
  const t = res.json().ticket;
  assert.equal(t.world, '《只有标题》是一出小蓝莓与我的故事。');
  assert.equal(t.recap, '上一段说到：只有标题。');
  assert.equal(t.worldAuto, true);
  assert.equal(typeof t.openedAt, 'number');
  const mem = memRows().find((m) => m.id === t.memoryId);
  assert.ok(mem && mem.source === 'ticket');
  assert.match(mem.content, /^【对戏】《只有标题》/);
  assert.match(mem.content, /世界观\/背景：/);
  assert.match(mem.content, /前情提要：/);
});

test('POST /tickets/:id/open 对戏：模型可用时用模型文本补 world/recap', async () => {
  mockMode = 'ok';
  mockContent = '模型写的世界观与前情。';
  const tid = await createTicket({ title: '雨停之前', hook: '雨好像没有要停' });
  const res = await inject('POST', `/tickets/${tid}/open`, {});
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  assert.deepEqual(body.filled, { world: true, recap: true });
  assert.equal(body.ticket.world, '模型写的世界观与前情。');
  assert.equal(body.ticket.recap, '模型写的世界观与前情。');
  assert.equal(body.ticket.worldAuto, true);
  assert.equal(mockRequests.length, 2, 'world/recap 各调一次模型');
  assert.ok(mockRequests.every((r) => r.temperature === 0.4 && r.max_tokens === 900));
  const mem = memRows().find((m) => m.id === body.ticket.memoryId);
  assert.ok(mem);
  assert.ok(mem.content.includes('世界观/背景：模型写的世界观与前情。'));
});

/* ============================== 7. open / generate：小剧场 ============================== */

test('POST /tickets/:id/open 小剧场：模型失败不挡开船，之后 open 会重试生成', async () => {
  const tid = await createTicket({
    title: '雨夜小剧场',
    mode: 'side',
    content: '写一段雨夜重逢，1500字',
    charName: '阿蓝',
    userName: '阿青',
  });
  const res = await inject('POST', `/tickets/${tid}/open`, {});
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  assert.deepEqual(body.filled, { world: false, recap: false });
  assert.equal(body.firstOpen, true);
  assert.equal(body.ticket.story, '');
  assert.equal(body.ticket.generatedAt, null);
  assert.equal(body.ticket.memoryId, null);
  assert.equal(typeof body.ticket.openedAt, 'number');
  assert.equal(memRows().length, 0, '没生成正文就不写记忆');

  // 再 open 一次仍失败：不重复写 openedAt、不写记忆、return 200
  const res2 = await inject('POST', `/tickets/${tid}/open`, {});
  assert.equal(res2.statusCode, 200);
  assert.equal(res2.json().firstOpen, false);
  assert.equal(res2.json().ticket.openedAt, body.ticket.openedAt);
  assert.equal(memRows().length, 0);

  // 模型恢复后再 open：补生成 + 写记忆；openedAt 保持不变
  mockMode = 'ok';
  mockContent = '番外正文第一版。';
  const res3 = await inject('POST', `/tickets/${tid}/open`, {});
  assert.equal(res3.statusCode, 200, res3.body);
  const t3 = res3.json().ticket;
  assert.equal(t3.story, '番外正文第一版。');
  assert.equal(t3.generatedAt !== null, true);
  assert.equal(t3.openedAt, body.ticket.openedAt, 'openedAt 不应被覆盖');
  assert.equal(typeof t3.memoryId, 'string');
  const mem = memRows().find((m) => m.id === t3.memoryId);
  assert.ok(mem && mem.source === 'theater');
  assert.equal(mem.content, '【小剧场】《雨夜小剧场》：番外正文第一版。');
  assert.equal(mem.category, 'event');
  assert.equal(mem.importance, 4);
  assert.equal(memRows().length, 1);
  // 生成参数：temp 0.8，1500 字 → 1500*2+400=3400（失败的请求 adapter 会重试，只校验成功那次）
  const genReqs = mockRequests.filter((r) => r.temperature === 0.8);
  assert.ok(genReqs.length >= 1);
  assert.equal(genReqs[genReqs.length - 1].max_tokens, 3400);
});

test('POST /tickets/:id/generate：小剧场重生成（成功更新记忆、失败 502 保留旧正文、对戏 400、404）', async () => {
  mockMode = 'ok';
  mockContent = '第一版正文。';
  const tid = await createTicket({ title: '雨夜小剧场', mode: 'side', content: '写一段雨夜重逢，1500字' });

  const res = await inject('POST', `/tickets/${tid}/generate`, {});
  assert.equal(res.statusCode, 200, res.body);
  const t1 = res.json().ticket;
  assert.equal(t1.story, '第一版正文。');
  assert.equal(typeof t1.generatedAt, 'number');
  assert.equal(typeof t1.openedAt, 'number');
  assert.equal(typeof t1.memoryId, 'string');
  assert.equal(memRows().length, 1);
  assert.equal(memRows()[0].content, '【小剧场】《雨夜小剧场》：第一版正文。');
  assert.equal(memRows()[0].source, 'theater');

  // 重生成：记忆原地更新（同一 memoryId、不新增）
  mockContent = '第二版正文。';
  const res2 = await inject('POST', `/tickets/${tid}/generate`, {});
  assert.equal(res2.statusCode, 200, res2.body);
  const t2 = res2.json().ticket;
  assert.equal(t2.story, '第二版正文。');
  assert.ok(t2.generatedAt >= t1.generatedAt);
  assert.equal(t2.openedAt, t1.openedAt);
  assert.equal(t2.memoryId, t1.memoryId);
  const mem2 = memRows().find((m) => m.id === t1.memoryId);
  assert.equal(mem2?.content, '【小剧场】《雨夜小剧场》：第二版正文。');
  assert.equal(memRows().length, 1);

  // 模型失败 → 502，旧正文保留
  mockMode = 'fail';
  const res3 = await inject('POST', `/tickets/${tid}/generate`, {});
  assert.equal(res3.statusCode, 502);
  assert.equal(res3.json().message, '小剧场没写出来，稍后再试');
  const after = await getTicket(tid);
  assert.equal(after.story, '第二版正文。');
  assert.equal(after.generatedAt, t2.generatedAt);

  // 对戏票 → 400；不存在 → 404
  const rp = await createTicket({ title: '对戏票' });
  const res4 = await inject('POST', `/tickets/${rp}/generate`, {});
  assert.equal(res4.statusCode, 400);
  assert.equal(res4.json().message, '对戏票没有小剧场正文');
  const res5 = await inject('POST', '/tickets/nope/generate', {});
  assert.equal(res5.statusCode, 404);
});

/* ============================== 8. PATCH 同步记忆 / DELETE 软删 ============================== */

test('PATCH 已开船票会同步记忆；未开船票不建记忆', async () => {
  const tid = await createTicket({ title: '雨停之前', hook: '雨好像没有要停' });
  const opened = (await inject('POST', `/tickets/${tid}/open`, {})).json().ticket;
  const memoryId = opened.memoryId as string;
  assert.equal(memRows().length, 1);

  const res = await inject('PATCH', `/tickets/${tid}`, { title: '新标题', hook: '新的一句话', world: '手改背景' });
  assert.equal(res.statusCode, 200, res.body);
  const mem = memRows().find((m) => m.id === memoryId);
  assert.ok(mem, '记忆应还在（原地更新）');
  assert.ok(mem.content.includes('【对戏】《新标题》'), '标题应同步');
  assert.ok(mem.content.includes('一句话：新的一句话'), 'hook 应同步');
  assert.ok(mem.content.includes('世界观/背景：手改背景'), 'world 应同步');
  assert.equal(memRows().length, 1);

  // 没开过船的票：PATCH 不建记忆
  const other = await createTicket({ title: '没开过船' });
  await inject('PATCH', `/tickets/${other}`, { title: '改个名' });
  assert.equal((await getTicket(other)).memoryId, null);
  assert.equal(memRows().length, 1, '不应为未开船票新建记忆');
});

test('DELETE /tickets/:id：软删记忆与票内消息', async () => {
  const tid = await createTicket({ title: '雨停之前' });
  const opened = (await inject('POST', `/tickets/${tid}/open`, {})).json().ticket;
  const memoryId = opened.memoryId as string;
  assert.equal(memRows().length, 1);
  await inject('POST', `/tickets/${tid}/messages`, { role: 'user', content: '票内一句话' });

  const del = await inject('DELETE', `/tickets/${tid}`);
  assert.equal(del.statusCode, 200);
  assert.deepEqual(del.json(), { ok: true });
  assert.equal((await inject('GET', `/tickets/${tid}`)).statusCode, 404);
  assert.deepEqual((await inject('GET', '/tickets')).json(), []);

  const mem = memRows().find((m) => m.id === memoryId);
  assert.ok(mem);
  assert.equal(mem.active, false);
  assert.equal(typeof mem.deletedAt, 'number');
  assert.equal(retrieveMemories('').length, 0, '软删记忆不再被检索');
  assert.equal(buildMemoryContext(''), '');

  const msgRows = db.select().from(ticketMessages).all().filter((m) => m.ticketId === tid);
  assert.equal(msgRows.length, 1);
  assert.equal(typeof msgRows[0].deletedAt, 'number');
});

/* ============================== 9. ticket_messages.meta ============================== */

test('ticket_messages.meta：往返 / 字符串 / 非法 / 超长 / 空 content', async () => {
  const tid = await createTicket({ title: '雨停之前' });
  const card = {
    ticketId: tid,
    title: '雨夜重逢',
    no: '007',
    mode: 'side',
    charName: '小蓝莓',
    userName: '阿青',
    worldview: '',
    category: '小剧场',
    hook: '',
    storyChars: 3210,
    generatedAt: 1700000000000,
  };

  // 对象 meta → 原样读回
  let res = await inject('POST', `/tickets/${tid}/messages`, {
    role: 'assistant',
    content: '写完了。不用回我，点开看就行。',
    meta: { ticket: card },
  });
  assert.equal(res.statusCode, 201, res.body);
  const firstId = res.json().id as string;

  // JSON 字符串 meta → 解析为对象
  res = await inject('POST', `/tickets/${tid}/messages`, {
    role: 'user',
    content: '好，我去看',
    meta: JSON.stringify({ foo: 'bar' }),
  });
  assert.equal(res.statusCode, 201);

  // 非法 meta：坏字符串 / 数组 / 超 4000 字符 / 非对象 → null，但消息照存
  await inject('POST', `/tickets/${tid}/messages`, { role: 'user', content: '坏字符串', meta: 'not-json' });
  await inject('POST', `/tickets/${tid}/messages`, { role: 'user', content: '数组', meta: [1, 2, 3] });
  await inject('POST', `/tickets/${tid}/messages`, {
    role: 'user',
    content: '超长',
    meta: { big: 'x'.repeat(5000) },
  });

  // 空 content → 400
  res = await inject('POST', `/tickets/${tid}/messages`, { role: 'user', content: '   ' });
  assert.equal(res.statusCode, 400);

  // 老数据（DB 里 meta 为 NULL）→ meta null
  const legacyId = newId();
  db.insert(ticketMessages)
    .values({ id: legacyId, ticketId: tid, role: 'user', content: '老消息', meta: null, createdAt: now() })
    .run();

  const list = (await inject('GET', `/tickets/${tid}/messages`)).json() as any[];
  const byId = new Map(list.map((m) => [m.id, m]));
  assert.equal(list.length, 6);
  // 返回顺序按 createdAt 升序；这里按内容定位更稳
  const byContent = new Map(list.map((m) => [m.content, m]));
  const cardMsg = byContent.get('写完了。不用回我，点开看就行。');
  assert.ok(cardMsg, '应能按内容找到票卡消息');
  assert.deepEqual(cardMsg.meta, { ticket: card });
  assert.equal(cardMsg.role, 'assistant');
  assert.equal(typeof cardMsg.createdAt, 'number');
  assert.deepEqual(byContent.get('好，我去看').meta, { foo: 'bar' });
  assert.equal(byContent.get('坏字符串').meta, null);
  assert.equal(byContent.get('数组').meta, null);
  assert.equal(byContent.get('超长').meta, null);
  assert.equal(byContent.get('老消息').meta, null);
  assert.ok(byId.has(firstId));
  // 四元组字段齐全
  assert.deepEqual(Object.keys(cardMsg).sort(), ['content', 'createdAt', 'id', 'meta', 'role']);

  // 删除票内消息（软删）
  const del = await inject('DELETE', `/tickets/${tid}/messages`);
  assert.equal(del.statusCode, 200);
  assert.deepEqual(del.json(), { ok: true });
  assert.deepEqual((await inject('GET', `/tickets/${tid}/messages`)).json(), []);
});

/* ============================== 10. 邀请 v4（HTTP DTO） ============================== */

test('邀请 v4 HTTP：DTO 新字段 / side 校验 / PATCH worldAuto / 409 / 404 / 忽略越权字段', async () => {
  // 无 pending 时：side 缺 content → 400（放最前，避免受后面的 pending / 冷却影响）
  let res = await inject('POST', '/tickets/invitations', { title: '缺指令', mode: 'side' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().message, '小剧场要给一段指令');

  // POST：page 建小剧场邀请，带齐 v4 字段
  res = await inject('POST', '/tickets/invitations', {
    title: '雨夜小剧场',
    mode: 'side',
    content: '写一段雨夜重逢，约 1200 字',
    hook: '雨好像没有要停的意思。',
    world: '旧书店二楼',
    recap: '上一段说到：雨夜。',
    worldAuto: false,
    charName: '阿蓝',
    userName: '阿青',
    status: 'accepted', // 越权字段应被忽略
    sourceTicketId: 'nope', // page 建邀请不接受 sourceTicketId
  });
  assert.equal(res.statusCode, 200, res.body);
  const inv = res.json().invitation;
  assert.equal(inv.title, '雨夜小剧场');
  assert.equal(inv.mode, 'side');
  assert.equal(inv.content, '写一段雨夜重逢，约 1200 字');
  assert.equal(inv.hook, '雨好像没有要停的意思。');
  assert.equal(inv.world, '旧书店二楼');
  assert.equal(inv.recap, '上一段说到：雨夜。');
  assert.equal(inv.worldAuto, false);
  assert.equal(inv.status, 'pending');
  assert.equal(inv.source, 'page');
  assert.equal(inv.sourceTicketId, null);
  assert.equal(inv.charName, '阿蓝');
  assert.equal(inv.userName, '阿青');

  // GET pending / GET :id DTO
  const pending = (await inject('GET', '/tickets/invitations')).json().pending;
  assert.deepEqual(pending, inv);
  const got = await inject('GET', `/tickets/invitations/${inv.id}`);
  assert.equal(got.statusCode, 200);
  assert.deepEqual(got.json().invitation, inv);

  // PATCH 修改 hook/title/recap/content → 200
  res = await inject('PATCH', `/tickets/invitations/${inv.id}`, {
    title: '雨夜重逢',
    hook: '雨停了再说。',
    recap: '前情改了。',
    content: '写一段雨夜重逢，约 2000 字',
  });
  assert.equal(res.statusCode, 200, res.body);
  const patched = res.json().invitation;
  assert.equal(patched.title, '雨夜重逢');
  assert.equal(patched.hook, '雨停了再说。');
  assert.equal(patched.recap, '前情改了。');
  assert.equal(patched.content, '写一段雨夜重逢，约 2000 字');
  assert.equal(patched.world, '旧书店二楼');

  // PATCH worldAuto 显式 true
  res = await inject('PATCH', `/tickets/invitations/${inv.id}`, { worldAuto: true });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().invitation.worldAuto, true);

  // PATCH world 未带 worldAuto → 0（即使值相同）
  res = await inject('PATCH', `/tickets/invitations/${inv.id}`, { world: '旧书店二楼' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().invitation.worldAuto, false);

  // PATCH content 为空（side）→ 400
  res = await inject('PATCH', `/tickets/invitations/${inv.id}`, { content: '  ' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().message, '小剧场要给一段指令');

  // PATCH 只传越权字段 → 400（无可改字段）
  res = await inject('PATCH', `/tickets/invitations/${inv.id}`, { sourceTicketId: 'hack', status: 'accepted' });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().message, /至少要改一个字段/);

  // 不存在的邀请 → 404
  assert.equal((await inject('GET', '/tickets/invitations/nope')).statusCode, 404);
  assert.equal((await inject('PATCH', '/tickets/invitations/nope', { title: 'x' })).statusCode, 404);

  // decline 后不能再改 → 409
  assert.equal((await inject('POST', `/tickets/invitations/${inv.id}/decline`)).statusCode, 200);
  res = await inject('PATCH', `/tickets/invitations/${inv.id}`, { title: '再改' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().message, '这张船票已经处理过了，不能再改');
  // 任意状态都可读
  assert.equal((await inject('GET', `/tickets/invitations/${inv.id}`)).json().invitation.status, 'declined');

  // 婉拒后 72h 冷却照旧：page 再建也先拦住
  res = await inject('POST', '/tickets/invitations', { title: '冷却期新邀请' });
  assert.equal(res.statusCode, 429);
  assert.match(res.json().message, /三天内/);
});

test('邀请 v4 HTTP：roleplay ↔ side 切换与 content 校验', async () => {
  let res = await inject('POST', '/tickets/invitations', { title: '对戏' });
  assert.equal(res.statusCode, 200);
  const rp = res.json().invitation;
  assert.equal(rp.mode, 'roleplay');
  assert.equal(rp.content, '');
  assert.equal(rp.worldAuto, false);

  // roleplay → side 不传 content → 400；传了 → 200；切回 roleplay 保留 content
  res = await inject('PATCH', `/tickets/invitations/${rp.id}`, { mode: 'side' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().message, '小剧场要给一段指令');
  res = await inject('PATCH', `/tickets/invitations/${rp.id}`, { mode: 'side', content: '番外指令' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().invitation.mode, 'side');
  // side 状态下把 content 清空 → 400
  res = await inject('PATCH', `/tickets/invitations/${rp.id}`, { content: '  ' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().message, '小剧场要给一段指令');
  res = await inject('PATCH', `/tickets/invitations/${rp.id}`, { mode: 'roleplay' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().invitation.mode, 'roleplay');
  assert.equal(res.json().invitation.content, '番外指令');
});

/* ============================== 11. accept / swap v4 ============================== */

test('acceptInvitation：复制 mode/content/hook/world/recap/worldAuto；旧邀请 recap 回退 opening', async () => {
  // 新邀请（side）→ 开船复制 v4 字段
  const created = createInvitation(
    {
      title: '雨夜小剧场',
      mode: 'side',
      content: '写一段雨夜重逢',
      hook: '雨停了',
      world: '旧书店二楼',
      recap: '上一段说到：雨夜',
      worldAuto: true,
      charName: '阿蓝',
      userName: '阿青',
    },
    { source: 'ai', bypassQuota: true },
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const acc = acceptInvitation(created.invitation.id);
  assert.equal(acc.ok, true);
  if (!acc.ok) return;
  const t = await getTicket(acc.ticketId);
  assert.equal(t.title, '雨夜小剧场');
  assert.equal(t.mode, 'side');
  assert.equal(t.content, '写一段雨夜重逢');
  assert.equal(t.hook, '雨停了');
  assert.equal(t.world, '旧书店二楼');
  assert.equal(t.recap, '上一段说到：雨夜');
  assert.equal(t.worldAuto, true);
  assert.equal(t.story, '');
  assert.equal(t.openedAt, null);
  assert.equal(t.generatedAt, null);
  assert.equal(t.memoryId, null);
  assert.equal(t.charName, '阿蓝');
  assert.equal(t.userName, '阿青');
  assert.ok(t.rawPrompt.includes('【邀约】雨停了'));
  assert.equal('sourceTicketId' in t, false);

  // 旧邀请：recap 空、opening 有值 → recap 回退 opening
  const old = createInvitation(
    {
      title: '旧邀请',
      opening: '雨夜旧书店，门铃响了一声。',
      hook: '',
      recap: '',
      world: '',
    },
    { source: 'ai', bypassQuota: true },
  );
  assert.equal(old.ok, true);
  if (!old.ok) return;
  const acc2 = acceptInvitation(old.invitation.id);
  assert.equal(acc2.ok, true);
  if (!acc2.ok) return;
  const t2 = await getTicket(acc2.ticketId);
  assert.equal(t2.mode, 'roleplay');
  assert.equal(t2.recap, '雨夜旧书店，门铃响了一声。');
  assert.equal(t2.hook, '');
  assert.equal(t2.world, '');
  assert.equal(t2.worldAuto, false);
  assert.equal(t2.openedAt, null);
});

test('swapInvitation：继承 sourceTicketId 与 v4 玩法字段', async () => {
  const sourceTicketId = await createTicket({ title: '雨停之前' });
  const created = createInvitation(
    {
      title: '原题',
      mode: 'side',
      content: '写一段番外',
      hook: '原来的短句',
      world: '旧书店二楼',
      recap: '原来的前情',
      worldAuto: true,
    },
    { source: 'ai', bypassQuota: true, sourceTicketId },
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  // 换一个（输入覆盖 title 和 hook，不传 content/world/recap → 沿用旧票）
  const swapped = swapInvitation(created.invitation.id, { title: '换一个', hook: '换过的短句' });
  assert.equal(swapped.ok, true);
  if (!swapped.ok) return;
  const inv = swapped.invitation;
  assert.equal(inv.title, '换一个');
  assert.equal(inv.hook, '换过的短句');
  assert.equal(inv.mode, 'side');
  assert.equal(inv.content, '写一段番外');
  assert.equal(inv.world, '旧书店二楼');
  assert.equal(inv.recap, '原来的前情');
  assert.equal(inv.worldAuto, 1, 'swap 返回的是原始 row，worldAuto 为 1/0');
  assert.equal(inv.sourceTicketId, sourceTicketId);
  assert.equal(inv.status, 'pending');
  assert.equal(inv.swapCount, 1);
  assert.equal(invitationById(created.invitation.id)?.status, 'swapped');

  // 显式改 world 且未带 worldAuto → worldAuto 变 false
  const swapped2 = swapInvitation(inv.id, { world: '新背景' });
  assert.equal(swapped2.ok, true);
  if (!swapped2.ok) return;
  assert.equal(swapped2.invitation.world, '新背景');
  assert.equal(swapped2.invitation.worldAuto, 0);
  assert.equal(swapped2.invitation.sourceTicketId, sourceTicketId);
});

/* ============================== 12. 工具：invite / revise / withdraw ============================== */

test('invite_ticket v4：mode/content/world/recap/charName/userName/worldAuto + ctx.ticketId 来源', async () => {
  const ticketId = await createTicket({ title: '雨停之前', charName: '小蓝莓', userName: '阿青' });

  // 1) side 小剧场邀请：缺 content → 提示补指令，不建邀请
  let out = await runBuiltin(
    'invite_ticket',
    { title: '雨夜小剧场', mode: 'side', charName: '阿蓝', userName: '阿青' },
    ticketId,
  );
  assert.match(out, /小剧场要给一段指令/);
  assert.equal(invitationPending(), null);

  // 2) side 带 content + world → 建邀请；worldAuto 默认 true（AI 给的 world）；charName/userName 透传
  out = await runBuiltin(
    'invite_ticket',
    {
      title: '雨夜小剧场',
      mode: 'side',
      content: '写一段雨夜重逢，约 1200 字',
      world: '旧书店二楼',
      hook: '雨好像没有要停的意思。',
      recap: '上一段说到：雨夜。',
      charName: '阿蓝',
      userName: '阿青',
      opening: '雨夜旧书店，门铃响了一声。',
    },
    ticketId,
  );
  assert.match(out, /夜航船/);
  assert.doesNotMatch(out, /深蓝色票根/);
  const pending = invitationPending();
  assert.ok(pending, '应新建 pending 邀请');
  assert.equal(pending.title, '雨夜小剧场');
  assert.equal(pending.mode, 'side');
  assert.equal(pending.content, '写一段雨夜重逢，约 1200 字');
  assert.equal(pending.world, '旧书店二楼');
  assert.equal(pending.recap, '上一段说到：雨夜。');
  assert.equal(pending.hook, '雨好像没有要停的意思。');
  assert.equal(pending.worldAuto, 1, 'AI 邀请给了 world → worldAuto=true');
  assert.equal(pending.charName, '阿蓝');
  assert.equal(pending.userName, '阿青');
  assert.equal(pending.source, 'ai');
  assert.equal(pending.sourceTicketId, ticketId, 'ctx.ticketId 应记为来源票根');

  // 3) 已有 pending 时再调 invite_ticket → 拒绝并提示 revise/withdraw
  const before = invitationPending();
  out = await runBuiltin('invite_ticket', { title: '又一张' }, ticketId);
  assert.match(out, /已经有一张夜航船船票在等 TA 了/);
  assert.match(out, /revise_invitation/);
  assert.match(out, /withdraw_invitation/);
  assert.equal(invitationPending()?.id, before?.id);
});

test('invite_ticket v4：roleplay 的 worldAuto 显式值优先；未传且给了 world → true', async () => {
  // 显式 worldAuto:false：即使 roleplay 给了 world 也保持 false
  let out = await runBuiltin('invite_ticket', { title: '对戏一', world: '手写背景', worldAuto: false });
  assert.match(out, /夜航船/);
  let p = invitationPending();
  assert.equal(p?.mode, 'roleplay');
  assert.equal(p?.world, '手写背景');
  assert.equal(p?.worldAuto, 0);
  assert.equal(p?.sourceTicketId, null);

  // 重新开始：roleplay 给 world 且不传 worldAuto → 默认 true
  reset();
  out = await runBuiltin('invite_ticket', { title: '对戏二', world: '旧书店二楼' });
  assert.match(out, /夜航船/);
  p = invitationPending();
  assert.equal(p?.mode, 'roleplay');
  assert.equal(p?.world, '旧书店二楼');
  assert.equal(p?.worldAuto, 1);
  assert.equal(p?.sourceTicketId, null);
});

test('revise_invitation：透传全部字段（含 mode/content/world/recap/worldAuto/charName/userName）+ 失败提示', async () => {
  // 没有 pending：拒绝
  let out = await runBuiltin('revise_invitation', { hook: 'x' });
  assert.equal(out, '现在没有等待回应的船票，不要凭空改。');

  // 建一张 roleplay 邀请
  const created = await runBuiltin('invite_ticket', {
    title: '雨停之前',
    hook: '雨好像没有要停的意思。',
    world: '旧书店二楼',
    charIdentity: '旧书店老板',
    userIdentity: '躲雨的人',
    opening: '雨夜旧书店，门铃响了一声。',
    reason: '雨太大了',
  });
  assert.match(created, /夜航船/);
  const invId = invitationPending()!.id;

  // 空参 → 提示至少传一个字段
  out = await runBuiltin('revise_invitation', {});
  assert.match(out, /请至少传入要修改的字段/);

  // 改 hook + charName + userName + worldAuto → 原地更新，不新建
  out = await runBuiltin('revise_invitation', {
    hook: '雨停了再说。',
    charName: '阿蓝',
    userName: '阿青',
    worldAuto: false,
  });
  assert.match(out, /已按你的反馈改好《雨停之前》的船票/);
  assert.match(out, /邀约短句/);
  assert.match(out, /AI 参演人/);
  assert.match(out, /TA 的参演人/);
  assert.match(out, /AI 代填标记/);
  let p = invitationPending()!;
  assert.equal(p.id, invId, '原地修改，不新建邀请');
  assert.equal(p.title, '雨停之前');
  assert.equal(p.hook, '雨停了再说。');
  assert.equal(p.charName, '阿蓝');
  assert.equal(p.userName, '阿青');
  assert.equal(p.worldAuto, 0);
  assert.equal(p.world, '旧书店二楼', '没传的字段不动');
  assert.equal(p.charIdentity, '旧书店老板');

  // 改成小剧场但没给 content → 失败提示
  out = await runBuiltin('revise_invitation', { mode: 'side' });
  assert.match(out, /这次没改成：小剧场要给一段指令/);
  assert.equal(invitationPending()!.mode, 'roleplay');

  // 改成小剧场 + content → 成功
  out = await runBuiltin('revise_invitation', { mode: 'side', content: '写一段雨夜重逢番外', recap: '新前情' });
  assert.match(out, /已按你的反馈改好《雨停之前》的船票/);
  assert.match(out, /玩法/);
  assert.match(out, /小剧场指令/);
  assert.match(out, /前情提要/);
  p = invitationPending()!;
  assert.equal(p.mode, 'side');
  assert.equal(p.content, '写一段雨夜重逢番外');
  assert.equal(p.recap, '新前情');

  // 传了但值没变 → 保持原样提示
  out = await runBuiltin('revise_invitation', { hook: '雨停了再说。' });
  assert.match(out, /保持原样/);

  // 改 world 未带 worldAuto → worldAuto 变 0（已是 0）；再显式 true
  out = await runBuiltin('revise_invitation', { world: '新背景', worldAuto: true });
  assert.match(out, /已按你的反馈改好/);
  p = invitationPending()!;
  assert.equal(p.world, '新背景');
  assert.equal(p.worldAuto, 1);
});

test('withdraw_invitation：收回当前 pending 并返回不诱导立刻重发；配额冷却照旧', async () => {
  // 没有 pending
  let out = await runBuiltin('withdraw_invitation', {});
  assert.equal(out, '现在没有等待回应的船票，不需要收回。');

  await runBuiltin('invite_ticket', { title: '雨停之前', hook: '雨好像没有要停的意思。' });
  const id = invitationPending()!.id;
  out = await runBuiltin('withdraw_invitation', { reason: 'TA 说不要了' });
  assert.match(out, /已把《雨停之前》那张船票收回，TA 不会再看到它/);
  assert.match(out, /不要马上重发/);
  assert.match(out, /72 小时/);
  assert.match(out, /收回原因：TA 说不要了/);
  const inv = invitationById(id);
  assert.equal(inv?.status, 'declined');
  assert.equal(typeof inv?.resolvedAt, 'number');
  assert.equal(invitationPending(), null);

  // 收回后立刻再 invite：不能绕过既有配额（24h 内）
  out = await runBuiltin('invite_ticket', { title: '再开一出' });
  assert.match(out, /这次先不邀请/);
  assert.match(out, /今天已经邀请过你了/);
  assert.equal(invitationPending(), null);
});

test('pendingInvitationBlock：v4 新字段 + 夜航船文案 + 指令', async () => {
  assert.equal(pendingInvitationBlock(), '');

  await runBuiltin('invite_ticket', {
    title: '雨夜小剧场',
    mode: 'side',
    content: '写一段雨夜重逢，约 1200 字',
    world: '旧书店二楼，雨夜只亮着一盏灯。',
    recap: '上一段说到：两人在雨里道别。',
    hook: '雨好像没有要停的意思。',
    reason: '雨太大了',
    charName: '阿蓝',
    userName: '阿青',
  });
  const block = pendingInvitationBlock();
  assert.match(block, /【待回应的夜航船船票】/);
  assert.match(block, /玩法：小剧场/);
  assert.match(block, /【小剧场指令（content）】/);
  assert.match(block, /写一段雨夜重逢，约 1200 字/);
  assert.match(block, /【世界观\/背景（world）】/);
  assert.match(block, /旧书店二楼，雨夜只亮着一盏灯。/);
  assert.match(block, /【前情提要（recap）】/);
  assert.match(block, /上一段说到：两人在雨里道别。/);
  assert.match(block, /【AI 身份】/);
  assert.match(block, /【TA 的身份】/);
  assert.match(block, /【开场】/);
  assert.match(block, /revise_invitation/);
  assert.match(block, /withdraw_invitation/);
  assert.match(block, /夜航船/);
  assert.doesNotMatch(block, /开拍页/);
});

/* ============================== 13. chat $ 旁路 E2E ============================== */

test('POST /chat/stream $ 指令（主聊天）：只发短句 + 票卡；落 side 票 + theater 记忆；正文不进消息表', async () => {
  mockMode = 'ok';
  mockContent = '雨夜重逢的正文。';
  const cmd = '$暂停当前剧情，写一篇《雨夜重逢》的小剧场，约 1200 字';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: cmd }],
    conversationId: 'conv-theater-1',
  });
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.deepEqual(
    events.map((e) => e.type),
    ['delta', 'ticket_sent'],
    '只应有一个短句 delta + ticket_sent，不要流式正文',
  );
  assert.equal(events[0].content, '写完了。不用回我，点开看就行。');
  const card = events[1].ticket;
  assert.equal(card.title, '雨夜重逢');
  assert.equal(card.mode, 'side');
  assert.equal(card.charName, '小蓝莓');
  assert.equal(card.userName, '我');
  assert.equal(card.storyChars, '雨夜重逢的正文。'.length);
  assert.equal(typeof card.generatedAt, 'number');
  assert.equal('story' in card, false, '票卡不应带整篇正文');

  // side 票落库
  const all = (await inject('GET', '/tickets')).json() as any[];
  assert.equal(all.length, 1);
  const side = all[0];
  assert.equal(side.id, card.ticketId);
  assert.equal(side.mode, 'side');
  assert.equal(side.title, '雨夜重逢');
  assert.equal(side.content, cmd, 'content 存指令原文');
  assert.equal(side.story, '雨夜重逢的正文。');
  assert.equal(side.category, '小剧场');
  assert.equal(side.hook, '');
  assert.equal(side.world, '');
  assert.equal(side.recap, '');
  assert.equal(side.rawPrompt, '');
  assert.equal(typeof side.openedAt, 'number');
  assert.equal(typeof side.generatedAt, 'number');
  assert.equal(typeof side.memoryId, 'string');

  // theater 记忆：全文进记忆
  const mem = memRows().find((m) => m.id === side.memoryId);
  assert.ok(mem);
  assert.equal(mem.content, '【小剧场】《雨夜重逢》：雨夜重逢的正文。');
  assert.equal(mem.source, 'theater');
  assert.equal(mem.category, 'event');
  assert.equal(mem.importance, 4);
  assert.equal(mem.active, true);
  assert.equal(memRows().length, 1);

  // 正文不进 messages / ticket_messages
  assert.equal(db.select().from(messages).all().length, 0, '主聊天消息表不应被写入');
  assert.equal(
    db.select().from(ticketMessages).all().filter((m) => m.ticketId === side.id).length,
    0,
    '票内消息不应被写入',
  );

  // 模型调用：temp 0.8，约 1200 字 → 1200*2+400=2800；带小剧场指令与历史
  assert.equal(mockRequests.length, 1);
  const req = mockRequests[0];
  assert.equal(req.temperature, 0.8);
  assert.equal(req.max_tokens, 2800);
  const sys = String(req.messages.find((m: any) => m.role === 'system')?.content ?? '');
  assert.match(sys, /小剧场/);
  const lastUser = [...req.messages].reverse().find((m: any) => m.role === 'user');
  assert.ok(String(lastUser.content).includes('$暂停当前剧情'));
});

test('POST /chat/stream $ 指令失败：只发失败短句，不建票、不写记忆、不写消息', async () => {
  mockMode = 'fail';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: '$暂停当前剧情，写一篇《雨夜重逢》的小剧场' }],
    conversationId: 'conv-theater-fail',
  });
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.deepEqual(
    events.map((e) => e.type),
    ['delta'],
    '失败时不应有 ticket_sent',
  );
  assert.equal(events[0].content, '这段没写成（模型没回上来），再发一次试试。');
  assert.deepEqual((await inject('GET', '/tickets')).json(), []);
  assert.equal(memRows().length, 0);
  assert.equal(db.select().from(messages).all().length, 0);
});

test('POST /chat/stream $ 指令（剧目聊天）：继承票面参演人，带上票内聊天与票面信息', async () => {
  mockMode = 'ok';
  mockContent = '小剧场番外正文。';
  const ticketId = await createTicket({
    title: '雨停之前',
    charName: '小蓝莓',
    userName: '阿青',
    category: '都市',
    hook: '雨好像没有要停的意思。',
  });
  await inject('POST', `/tickets/${ticketId}/messages`, { role: 'user', content: '我们刚才说到旧书店的灯还亮着' });
  await inject('POST', `/tickets/${ticketId}/messages`, { role: 'assistant', content: '嗯，灯还亮着。' });

  const cmd = '$暂停当前剧情，写一篇《雨夜重逢》的小剧场';
  const res = await inject('POST', '/chat/stream', {
    messages: [{ role: 'user', content: cmd }],
    ticketId,
  });
  assert.equal(res.statusCode, 200, res.body);
  const events = parseSse(res.body);
  assert.deepEqual(events.map((e) => e.type), ['delta', 'ticket_sent']);
  assert.equal(events[0].content, '写完了。不用回我，点开看就行。');
  assert.equal(events[1].ticket.title, '雨夜重逢');

  const all = (await inject('GET', '/tickets')).json() as any[];
  const side = all.find((t) => t.mode === 'side');
  assert.ok(side, '应新建一张 side 票');
  assert.equal(side.title, '雨夜重逢');
  assert.equal(side.charName, '小蓝莓', '继承来源票的 AI 参演人');
  assert.equal(side.userName, '阿青', '继承来源票的 TA 参演人');
  assert.equal(side.category, '小剧场');
  assert.equal(side.content, '$暂停当前剧情，写一篇《雨夜重逢》的小剧场');
  assert.equal(side.story, '小剧场番外正文。');

  // 模型请求里应带票面信息与票内聊天
  const req = mockRequests[0];
  const sys = String(req.messages.find((m: any) => m.role === 'system')?.content ?? '');
  const joined = req.messages.map((m: any) => String(m.content)).join('\n');
  assert.ok(sys.includes('雨停之前') || joined.includes('雨停之前'), '应带上票面信息');
  assert.ok(joined.includes('我们刚才说到旧书店的灯还亮着'), '应带上票内聊天');
  assert.ok(joined.includes('$暂停当前剧情'), '应带上本次小剧场指令');
  // 主聊天表不应被写入
  assert.equal(db.select().from(messages).all().length, 0);
});

/* ============================== 14. 卡片 / 纯函数 ============================== */

test('buildTicketCard：角色票不带 storyChars，小剧场带 storyChars', async () => {
  const rp = await createTicket({ title: '对戏票', category: '都市', hook: '一句话' });
  const r = await getTicket(rp);
  const card1 = buildTicketCard(r as any);
  assert.equal(card1.ticketId, rp);
  assert.equal(card1.mode, 'roleplay');
  assert.equal('storyChars' in card1, false);
  assert.equal(card1.generatedAt, null);
  assert.equal(card1.hook, '一句话');
  assert.equal(card1.category, '都市');

  mockMode = 'ok';
  mockContent = '正文五个字。';
  const side = await createTicket({ title: '小剧场', mode: 'side', category: '小剧场', content: '写一篇小剧场' });
  const gen = (await inject('POST', `/tickets/${side}/generate`, {})).json().ticket;
  const card2 = buildTicketCard(gen as any);
  assert.equal(card2.mode, 'side');
  assert.equal(card2.storyChars, '正文五个字。'.length);
  assert.equal(typeof card2.generatedAt, 'number');
  assert.equal(card2.category, '小剧场');
});
