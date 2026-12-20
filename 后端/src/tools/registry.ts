import type { ToolDef } from '../adapters/types.js';
import { phoneHub } from '../phoneControl/hub.js';
import { eq, isNull, desc } from 'drizzle-orm';
import { db } from '../db/client.js';
import { courses, ragDocuments, ragChunks, ragDocumentCollections, ragCollections, conversations, timetableConfig, diaries, profiles, pluginWishlist, gifts, tasks, todos, workTasks, workTaskSteps, artifacts, artifactVersions } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import {
  addOpenSourceProject,
  refreshOpenSource,
  OPEN_SOURCE_KINDS,
  type OpenSourceKind,
} from '../routes/openSource.js';
import { setSetting } from '../routes/settings.js';
import { indexDocument, updateDocument } from '../services/ragService.js';
import { listAiGames, saveAiGame } from '../services/gameStore.js';
import { ACCENTS, BUBBLES, patchUiPreset, readUiPreset } from '../services/uiPreset.js';
import {
  callQuotaError,
  gateProactive,
  giftQuotaError,
  localDateKey,
  localDateKeyLoose,
  recordProactiveEvent,
  taskQuotaError,
} from '../services/proactive.js';
import {
  INVITATION_FIELDS,
  createInvitation,
  declineInvitation,
  invitationPending,
  updateInvitation,
  type InvitationFieldKey,
  type InvitationInput,
} from '../services/ticketFlow.js';

/**
 * 内置工具（阶段 9 自主联网）：读网页 / 联网搜索 / 保存课程表。
 * 读网页与搜索只读、无副作用 → 默认免确认；save_courses 写课程表（用户主动发起，免确认）。
 * 统一经 toolRunner 执行并落 tool_calls 记录。
 * MCP 工具在 mcp/client.ts 里以同样形状注册，走同一套执行/权限层。
 */

/** 工具执行上下文：由 toolRunner / chat 传入；剧目票 id、会话 id、当前项目 id（没有则为 null）。 */
export interface ToolContext {
  ticketId?: string | null;
  /** M6（2026-12-19）：任务卡 / 产出物归属的会话 id */
  conversationId?: string | null;
  /** M6（2026-12-19）：任务卡 / 产出物归属的项目 id（= 活跃 collectionId 或会话已关联的 project_id） */
  projectId?: string | null;
}

export interface BuiltinTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
  /** 是否需要用户确认（内置只读工具均为 false） */
  requiresConfirm: boolean;
  execute(args: Record<string, unknown>, ctx?: ToolContext): Promise<string>;
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&nbsp;/gi, ' ')
    .trim();
}

const webFetch: BuiltinTool = {
  name: 'web_fetch',
  description: '读取一个网页的正文文本。当用户询问某个链接的内容、或需要阅读某篇网页时使用。',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '要读取的网页 URL（http/https）' },
    },
    required: ['url'],
  },
  requiresConfirm: false,
  async execute(args) {
    const url = String(args.url ?? '').trim();
    if (!/^https?:\/\//i.test(url)) return '错误：url 必须以 http:// 或 https:// 开头';
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LittleBlueberry/1.0)' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return `读取失败：HTTP ${res.status}`;
    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('application/json') || ct.includes('text/')) {
      const text = await res.text();
      return ct.includes('json') ? text.slice(0, 8000) : htmlToText(text).slice(0, 8000);
    }
    return htmlToText(await res.text()).slice(0, 8000);
  },
};

const webSearch: BuiltinTool = {
  name: 'web_search',
  description:
    '联网搜索。当需要最新信息、事实核查、或回答超出模型知识截止日期的问题时使用。返回若干条标题+摘要+链接。',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '搜索关键词' },
    },
    required: ['query'],
  },
  requiresConfirm: false,
  async execute(args) {
    const query = String(args.query ?? '').trim();
    if (!query) return '错误：query 不能为空';

    type Hit = { title: string; url: string; snippet: string };
    const clean = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    const unwrapBing = (raw: string): string => {
      try {
        const u = new URL(raw, 'https://cn.bing.com');
        if (!/bing\.com\/ck\/a/.test(u.href)) return u.href;
        const code = u.searchParams.get('u') ?? '';
        if (code.startsWith('a1')) {
          const b64 = code.slice(2).replace(/-/g, '+').replace(/_/g, '/');
          return Buffer.from(b64, 'base64').toString('utf8');
        }
        return u.href;
      } catch {
        return raw;
      }
    };

    // 优先搜狗（国内可达，中文结果比 Bing 稳定）；Bing / DuckDuckGo 兜底
    try {
      const res = await fetch(`https://www.sogou.com/web?query=${encodeURIComponent(query)}`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
          'Accept-Language': 'zh-CN,zh;q=0.9',
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (res.ok) {
        const html = await res.text();
        const re =
          /<h3 class="vr-title"[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        const hits: Hit[] = [];
        let m: RegExpExecArray | null;
        while ((m = re.exec(html)) !== null && hits.length < 8) {
          let url = m[1];
          if (url.startsWith('//')) url = `https:${url}`;
          if (!/^https?:\/\//i.test(url)) continue;
          hits.push({ title: clean(m[2]), url, snippet: '' });
        }
        if (hits.length) {
          return hits.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join('\n');
        }
      }
    } catch {
      /* 继续走 Bing */
    }

    // 其次 Bing（国内可达）
    try {
      const res = await fetch(`https://cn.bing.com/search?q=${encodeURIComponent(query)}&setlang=zh-Hans`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (res.ok) {
        const html = await res.text();
        const blocks = html.match(/<li class="b_algo"[\s\S]*?<\/li>/g) ?? [];
        const hits: Hit[] = [];
        for (const block of blocks.slice(0, 8)) {
          const a = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
          if (!a) continue;
          const p = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
          const url = unwrapBing(a[1]);
          if (!/^https?:\/\//i.test(url)) continue;
          hits.push({ title: clean(a[2]), url, snippet: p ? clean(p[1]) : '' });
        }
        if (hits.length) {
          return hits.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join('\n');
        }
      }
    } catch {
      /* 走 DuckDuckGo 兜底 */
    }

    try {
      const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LittleBlueberry/1.0)' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return `搜索失败：HTTP ${res.status}`;
      const html = await res.text();
      const results: Hit[] = [];
      const blockRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      const snippetRe = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
      let m: RegExpExecArray | null;
      while ((m = blockRe.exec(html)) !== null && results.length < 8) {
        const rawUrl = m[1];
        let url = rawUrl;
        const uddg = rawUrl.match(/uddg=([^&]+)/);
        if (uddg) {
          try {
            url = decodeURIComponent(uddg[1]);
          } catch {
            url = uddg[1];
          }
        }
        results.push({ title: clean(m[2]), url, snippet: '' });
      }
      let si = 0;
      while ((m = snippetRe.exec(html)) !== null && si < results.length) {
        results[si].snippet = clean(m[1]);
        si += 1;
      }
      if (results.length === 0) return '没有搜到结果（可能是网络受限或被限流），建议换关键词或稍后再试。';
      return results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join('\n');
    } catch (e) {
      return `搜索失败：${(e as Error).message}`;
    }
  },
};

const COURSE_COLORS = ['#6366f1', '#ec4899', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ef4444', '#14b8a6'];

function toInt(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

const saveCourses: BuiltinTool = {
  name: 'save_courses',
  description:
    '保存课程表：用识别/整理出的课程列表整体替换当前课表。当用户发课表截图、或口头新增/修改课程时调用。',
  parameters: {
    type: 'object',
    properties: {
      courses: {
        type: 'array',
        description: '完整的课程列表（replace 语义：传入当前应存在的全部课程）',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '课程名' },
            day: { type: 'integer', description: '周几，1=周一 … 7=周日' },
            startPeriod: { type: 'integer', description: '起始节次（1 起）' },
            endPeriod: { type: 'integer', description: '结束节次（含）' },
            startWeek: { type: 'integer', description: '起始周' },
            endWeek: { type: 'integer', description: '结束周' },
            parity: { type: 'string', enum: ['all', 'odd', 'even'], description: '每周/单周/双周' },
            teacher: { type: 'string', description: '老师（可选）' },
            location: { type: 'string', description: '教室/地点（可选）' },
            color: { type: 'string', description: '十六进制颜色（可选）' },
          },
          required: ['name', 'day', 'startPeriod', 'endPeriod', 'startWeek', 'endWeek'],
        },
      },
    },
    required: ['courses'],
  },
  requiresConfirm: false,
  async execute(args) {
    const list = (Array.isArray(args.courses) ? args.courses : []) as Array<Record<string, unknown>>;
    const ts = now();
    const rows = list
      .map((raw, i) => {
        const name = String(raw.name ?? '').trim();
        if (!name) return null;
        const startPeriod = toInt(raw.startPeriod, 1, 20, 1);
        const endPeriod = toInt(raw.endPeriod, 1, 20, startPeriod);
        const startWeek = toInt(raw.startWeek, 1, 52, 1);
        const endWeek = toInt(raw.endWeek, 1, 52, startWeek);
        const parity = raw.parity === 'odd' || raw.parity === 'even' ? raw.parity : 'all';
        return {
          id: newId(),
          name,
          teacher: raw.teacher ? String(raw.teacher).trim() : null,
          location: raw.location ? String(raw.location).trim() : null,
          day: toInt(raw.day, 1, 7, 1),
          startPeriod,
          endPeriod,
          startWeek,
          endWeek,
          parity,
          color:
            typeof raw.color === 'string' && raw.color ? raw.color : COURSE_COLORS[i % COURSE_COLORS.length],
          createdAt: ts,
          updatedAt: ts,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r != null);

    db.transaction((tx) => {
      tx.update(courses).set({ deletedAt: ts, updatedAt: ts }).where(isNull(courses.deletedAt)).run();
      for (const r of rows) tx.insert(courses).values(r).run();
    });

    return `已保存 ${rows.length} 门课程。`;
  },
};

const RAG_CATEGORIES = ['preference', 'agreement', 'experience', 'info', 'inspiration', 'plan', 'general'] as const;

const memoAdd: BuiltinTool = {
  name: 'memo_add',
  description:
    '把关于两个人的事实写进「共享备忘录」：偏好、忌口、约定、共同经历、身份信息、接下来的安排。自动判断这条信息属于谁。' +
    '**边界**：如果用户是要「存个点子 / 链接 / 想做的东西」留着以后看，那不是备忘录，用 wishlist_add 写进灵感库。',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '简短标题' },
      content: { type: 'string', description: '完整内容' },
      category: {
        type: 'string',
        enum: ['preference', 'agreement', 'experience', 'info', 'inspiration', 'plan'],
        description:
          '分类：preference 喜好/忌口、agreement 约定/承诺、experience 共同经历、info 事实信息、plan 计划；inspiration 仅用于历史数据，新的点子请走 wishlist_add',
      },
      fromWho: { type: 'string', description: '说话方的昵称（如「白起」），即这条信息的来源' },
      toWho: { type: 'string', description: '信息归属方（如「肆佑」），即这条信息描述的是谁' },
      tags: { type: 'array', items: { type: 'string' }, description: '标签（可选）' },
      importance: { type: 'integer', minimum: 1, maximum: 5, description: '重要程度 1-5，默认 3' },
    },
    required: ['title', 'content'],
  },
  requiresConfirm: false,
  async execute(args) {
    const content = String(args.content ?? '').trim();
    if (!content) return '错误：content 不能为空';
    const category = String(args.category ?? 'info');
    const cat = RAG_CATEGORIES.includes(category as never) ? category : 'info';
    const importance = Math.min(5, Math.max(1, Math.round(Number(args.importance) || 3)));
    const tags = Array.isArray(args.tags) ? args.tags.map((t) => String(t)).filter(Boolean) : [];

    // 自动获取档案来填 fromWho/toWho 默认值
    const allProfiles = db.select().from(profiles).all();
    const me = allProfiles.find((p) => p.isMe);
    const partner = allProfiles.find((p) => !p.isMe);
    const rawFrom = typeof args.fromWho === 'string' ? args.fromWho.trim() : '';
    const rawTo = typeof args.toWho === 'string' ? args.toWho.trim() : '';
    const finalFromWho = rawFrom || me?.nickname || '我';
    const finalToWho = rawTo || finalFromWho;
    // avatarSeed 用 toWho 对应 profile 的 avatarSeed
    const targetProfile = finalToWho === partner?.nickname ? partner : me;

    const title = String(args.title ?? '').trim() || '(无标题)';
    // 归属：关于对方（toWho=partner）→ 我记 TA（me）；关于我（toWho=me）→ TA 记我（partner）
    const ownerSide = finalToWho === partner?.nickname ? 'me' : finalToWho === me?.nickname ? 'partner' : 'me';
    await indexDocument({
      title,
      content,
      source: 'agent',
      authorType: 'agent',
      category: cat,
      tags: tags.length ? tags : undefined,
      importance,
      fromWho: finalFromWho,
      toWho: finalToWho,
      avatarSeed: targetProfile?.avatarSeed ?? null,
      ownerSide,
      status: 'archived', // AI 已给出标题/分类/归属 → 直接收录
    });
    // 有温度的结果说明：让 AI 据此自然地回应，而不是生硬地说「已记录」
    return `已为 ${finalToWho} 记下：${title}。我帮你记下了，以后不会忘的 🫶（${cat}）`;
  },
};

const memoUpdate: BuiltinTool = {
  name: 'memo_update',
  description:
    '更新一条已存在的备忘录。当用户纠正、补充或推翻之前记下的信息时调用（如「其实我不吃香菜」）。需要用户确认。',
  parameters: {
    type: 'object',
    properties: {
      documentId: { type: 'string', description: '要更新的备忘录 id' },
      newContent: { type: 'string', description: '更新后的完整内容' },
      reason: { type: 'string', description: '更新原因（可选）' },
    },
    required: ['documentId', 'newContent'],
  },
  requiresConfirm: true,
  async execute(args) {
    const documentId = String(args.documentId ?? '').trim();
    const newContent = String(args.newContent ?? '').trim();
    if (!documentId || !newContent) return '错误：documentId 与 newContent 不能为空';
    const reason = args.reason ? String(args.reason).trim() : undefined;
    try {
      const result = await updateDocument(documentId, newContent, reason);
      return `已更新备忘录 ${documentId}（${result.chunkCount} 块）。`;
    } catch (err) {
      return `更新失败：${(err as Error).message}`;
    }
  },
};

const memoDelete: BuiltinTool = {
  name: 'memo_delete',
  description: '删除一条备忘录（软删除）。当用户明确表示某条内容不再适用、或记错了要求删除时调用。需要用户确认。',
  parameters: {
    type: 'object',
    properties: {
      documentId: { type: 'string', description: '要删除的备忘录 id' },
      reason: { type: 'string', description: '删除原因（可选）' },
    },
    required: ['documentId'],
  },
  requiresConfirm: true,
  async execute(args) {
    const documentId = String(args.documentId ?? '').trim();
    if (!documentId) return '错误：documentId 不能为空';
    const ts = now();
    const result = db.update(ragDocuments).set({ deletedAt: ts, updatedAt: ts }).where(eq(ragDocuments.id, documentId)).run();
    if (result.changes === 0) return '删除失败：备忘录不存在';
    db.update(ragChunks).set({ deletedAt: ts, updatedAt: ts }).where(eq(ragChunks.documentId, documentId)).run();
    db.delete(ragDocumentCollections).where(eq(ragDocumentCollections.documentId, documentId)).run();
    return `已删除备忘录 ${documentId}。`;
  },
};

const memoOrganize: BuiltinTool = {
  name: 'memo_organize',
  description:
    '整理一条未分类便签：给它起标题、分类、判断归属，把 status 从 unfiled 转为 archived。当系统提示词里出现「待整理备忘录」清单时，逐条调用本工具整理。',
  parameters: {
    type: 'object',
    properties: {
      documentId: { type: 'string', description: '草稿备忘录 id' },
      title: { type: 'string', description: '整理后的简短标题' },
      category: {
        type: 'string',
        enum: ['preference', 'agreement', 'experience', 'info', 'inspiration', 'plan', 'general'],
        description: '分类',
      },
      fromWho: { type: 'string', description: '谁记的（昵称），默认「我」' },
      toWho: { type: 'string', description: '为谁记的（昵称），即这条信息描述的是谁' },
      ownerSide: {
        type: 'string',
        enum: ['me', 'partner'],
        description: '归属方：me 我记 TA / partner TA 记我',
      },
      tags: { type: 'array', items: { type: 'string' }, description: '标签（可选）' },
      importance: { type: 'integer', minimum: 1, maximum: 5, description: '重要程度 1-5，默认 3' },
    },
    required: ['documentId', 'title'],
  },
  requiresConfirm: false,
  async execute(args) {
    const documentId = String(args.documentId ?? '').trim();
    if (!documentId) return '错误：documentId 不能为空';
    const row = db
      .select()
      .from(ragDocuments)
      .all()
      .find((d) => d.id === documentId && d.deletedAt == null);
    if (!row) return '整理失败：备忘录不存在';

    const allProfiles = db.select().from(profiles).all();
    const me = allProfiles.find((p) => p.isMe);
    const partner = allProfiles.find((p) => !p.isMe);
    const fromWho = (typeof args.fromWho === 'string' && args.fromWho.trim()) || me?.nickname || '我';
    const toWho = (typeof args.toWho === 'string' && args.toWho.trim()) || fromWho;
    const targetProfile = toWho === partner?.nickname ? partner : me;
    const category = String(args.category ?? 'info');
    const cat = RAG_CATEGORIES.includes(category as never) ? category : 'info';
    const importance = Math.min(5, Math.max(1, Math.round(Number(args.importance) || 3)));
    const tags = Array.isArray(args.tags) ? args.tags.map((t) => String(t)).filter(Boolean) : [];
    const ownerSide =
      args.ownerSide === 'partner' || args.ownerSide === 'me'
        ? args.ownerSide
        : toWho === partner?.nickname
          ? 'me'
          : toWho === me?.nickname
            ? 'partner'
            : 'me';

    const set: Record<string, unknown> = {
      title: String(args.title ?? '').trim() || row.title,
      category: cat,
      fromWho,
      toWho,
      avatarSeed: targetProfile?.avatarSeed ?? null,
      ownerSide,
      status: 'archived',
      importance,
      updatedAt: now(),
    };
    if (tags.length) set.tags = JSON.stringify(tags);

    db.update(ragDocuments).set(set).where(eq(ragDocuments.id, documentId)).run();
    return `已整理：${set.title}（${cat}，为 ${toWho} 记的）`;
  },
};

/* ----------------------------------------------------------------------------
 * 手机控制工具（真·控手机：原生 Android 桥 ↔ 后端 SSE ↔ LLM）
 * 每个工具本质是把一条确定性指令经 phoneHub 发给手机上的原生端执行，
 * 这正是 Operit 式「模型推理 + 确定性工具层」三明治架构。
 * 只读类（ui_tree / screenshot / home / back / scroll）默认免确认；
 * 会改变设备状态/输入类（tap / swipe / input / open_app）需要用户确认。
 * ------------------------------------------------------------------------- */

function phoneResult(res: { ok: boolean; data?: unknown; error?: string }, fallback = ''): string {
  if (!res.ok) return `手机未连接或操作失败：${res.error ?? '未知错误'}`;
  if (res.data == null) return fallback || 'ok';
  const raw = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  // 截图结果里带的是 {url:"/api/phone-control/screenshot/xxx"}：
  // 直接回一段 Markdown，模型原样贴出来用户就能在聊天里看到图（2026-11-24）
  try {
    const obj = raw.trim().startsWith('{') ? (JSON.parse(raw) as { url?: unknown }) : null;
    if (obj && typeof obj.url === 'string' && obj.url.startsWith('/api/phone-control/screenshot/')) {
      return `已截好当前屏幕：![手机截图](${obj.url})\n把上面这条 Markdown 图片原样发给用户，再描述你看到了什么。`;
    }
  } catch {
    /* 不是 JSON 就按原文回 */
  }
  return raw;
}

function phoneTool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  tool: string,
  requiresConfirm: boolean,
  argMap?: (a: Record<string, unknown>) => Record<string, unknown>,
): BuiltinTool {
  return {
    name,
    description,
    parameters: { type: 'object', properties, required },
    requiresConfirm,
    async execute(args) {
      const payload = argMap ? argMap(args) : args;
      const res = await phoneHub.sendCommand(tool, payload);
      return phoneResult(res);
    },
  };
}

const phoneUiTree = phoneTool(
  'phone_ui_tree',
  '读取手机当前屏幕的界面结构（各可见元素的文本/内容描述与位置）。相当于让 AI「看到」当前手机界面，是执行任何点击/输入前先观察屏幕的第一步。只读，无需确认。',
  {},
  [],
  'ui_tree',
  false,
  () => ({}),
);

const phoneScreenshot = phoneTool(
  'phone_screenshot',
  '截取手机当前屏幕。只读，无需确认。返回图片在后端的可访问地址（不会上传到任何外部服务）。当用户说「看看我在干嘛 / 截个图给我 / 你现在能看到我手机吗」时用；拿到结果后把 Markdown 图片原样发给用户。需要手机上的小蓝莓 App 已开启无障碍并连着后端。',
  {},
  [],
  'screenshot',
  false,
  () => ({}),
);

const phoneTap = phoneTool(
  'phone_tap',
  '在手机上点击一个界面元素。优先用 text（元素的可见文本或内容描述）定位；也可给 x,y（0~1 比例坐标）精确点击。当用户要小蓝莓帮忙点开某个 App、按钮、链接、开关时使用。会改变设备状态，需要用户确认。',
  {
    text: { type: 'string', description: '要点击的元素文本或内容描述（优先）。例如「设置」「微信」' },
    x: { type: 'number', description: '点击横坐标，0~1 比例（与 text 二选一）' },
    y: { type: 'number', description: '点击纵坐标，0~1 比例（与 text 二选一）' },
  },
  [],
  'tap',
  true,
);

const phoneSwipe = phoneTool(
  'phone_swipe',
  '在手机屏幕上滑动。可给 direction（up/down/left/right）；也可给精确起止坐标 fromX/fromY/toX/toY（0~1 比例）。用于翻页、下拉刷新、返回上一层等。需要用户确认。',
  {
    direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: '滑动方向（快捷方式）' },
    fromX: { type: 'number', description: '起点横坐标 0~1' },
    fromY: { type: 'number', description: '起点纵坐标 0~1' },
    toX: { type: 'number', description: '终点横坐标 0~1' },
    toY: { type: 'number', description: '终点纵坐标 0~1' },
  },
  [],
  'swipe',
  true,
);

const phoneInput = phoneTool(
  'phone_input',
  '在当前聚焦的输入框里输入文字（先确保已 tap 到输入框）。用于发消息、搜素、填表。需要用户确认，避免误输入。',
  {
    text: { type: 'string', description: '要输入的文字内容' },
  },
  ['text'],
  'input',
  true,
);

const phoneOpenApp = phoneTool(
  'phone_open_app',
  '打开手机上的某个 App。可传 packageName（如 com.tencent.mm）；若不记得包名可传 appName（如「微信」「设置」），由原生端按已安装列表模糊匹配。需要用户确认。',
  {
    packageName: { type: 'string', description: 'Android 包名（优先），如 com.tencent.mm' },
    appName: { type: 'string', description: 'App 显示名（模糊匹配），如「微信」「设置」' },
  },
  [],
  'open_app',
  true,
);

const phoneHome = phoneTool(
  'phone_home',
  '按系统「返回桌面」（Home 键）。导航操作，相对安全，无需确认。',
  {},
  [],
  'home',
  false,
  () => ({}),
);

const phoneBack = phoneTool(
  'phone_back',
  '按系统「返回」键（上一级）。导航操作，无需确认。',
  {},
  [],
  'back',
  false,
  () => ({}),
);

const phoneScroll = phoneTool(
  'phone_scroll',
  '在当前界面内滚动。direction 为 up/down/left/right。用于浏览列表/长页面。只读式浏览，无需确认。',
  {
    direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: '滚动方向' },
  },
  ['direction'],
  'scroll',
  false,
);

const PHONE_TOOLS: BuiltinTool[] = [
  phoneUiTree,
  phoneScreenshot,
  phoneTap,
  phoneSwipe,
  phoneInput,
  phoneOpenApp,
  phoneHome,
  phoneBack,
  phoneScroll,
];

/* ----------------------------------------------------------------------------
 * 灵感库 / 开源项目：让 AI 在对话里直接往这些清单写东西
 * （对应需求：灵感库可以 AI 自行添加；AI 还能对开源项目进行添加和更新）
 * ------------------------------------------------------------------------- */

const wishlistAdd: BuiltinTool = {
  name: 'wishlist_add',
  description:
    '把点子、灵感、想留着以后看的东西、或者待办写进两人的「灵感库」（前端 /wishlist 那一页，用户也可能叫它灵感池/灵感库）。' +
    '**两种触发**：' +
    '① 用户明确要求 ——「记一下」「记进灵感库」「帮我记住」「存个 todo」「这个先留着」—— 必记，不要反问他。' +
    '② 你自己觉得值得留 —— 只有这些才记：具体的点子或设想、想做的项目/功能/东西、' +
    '他或你提到的链接、「以后要去 / 想吃 / 想看 / 想买」这类明确的愿望、约好要一起做的事。' +
    '**不记**：情绪和状态（累、烦、难过、开心）、吐槽、日常闲聊、已经在进行的事、以及你自己临时冒出来的想法。' +
    '**克制**：一轮对话最多记一条；拿不准就不记 —— 库里多出一条噪音，比漏记更让人烦。' +
    '**边界**：这里只放「想留着的点子 / 链接 / 想做的事」；偏好、忌口、约定、共同经历属于 memo_add，别混。' +
    '默认存成灵感；明确是一件要去做的任务才传 isTodo=true。' +
    '记完在回复里顺口带一句「记进灵感库了」就行，别写成汇报，也别重复这条的全文。' +
    '用户提到分类（「放到旅行里」「算个功能想法」）就传 tags，它会变成灵感库顶部的标签。',
  parameters: {
    type: 'object',
    properties: {
      content: {
        type: 'string',
        description: '内容原文。用户怎么说就怎么记，不要改写成总结，也不要加「用户说」这类前缀。',
      },
      isTodo: { type: 'boolean', description: 'true=待办任务（可勾选完成），false/缺省=灵感（Inbox）' },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: '标签（可选，最多 6 个），如 ["旅行"]、["想做的功能","App"]',
      },
    },
    required: ['content'],
  },
  requiresConfirm: false,
  async execute(args) {
    const content = String(args.content ?? '').trim().slice(0, 2000);
    if (!content) return '错误：content 不能为空';
    const isTodo = args.isTodo === true;

    /**
     * 标签：2026-11-14 夹子（wish_folders）在界面上已下线，改成标签。
     * 老调用可能还带 `folder`（schema 里已删，但模型偶尔会照着旧记忆传），
     * 这里把它当标签收下 —— 别再建空夹子，不然库里会堆一批界面看不见的夹子。
     */
    const raw = Array.isArray(args.tags)
      ? args.tags
      : typeof args.tags === 'string'
        ? String(args.tags).split(',')
        : [];
    const legacy = String(args.folder ?? '').trim();
    const seen = new Set<string>();
    [...raw.map((t) => String(t)), legacy].forEach((t) => {
      const s = t.trim().replace(/,/g, '').slice(0, 24);
      if (s) seen.add(s);
    });
    const tagStr = [...seen].slice(0, 6).join(',');

    const id = newId();
    const ts = now();
    const maxRow = db
      .select({ max: pluginWishlist.sortOrder })
      .from(pluginWishlist)
      .all()
      .reduce((m, r) => Math.max(m, r.max ?? 0), 0);
    db.insert(pluginWishlist)
      .values({
        id,
        content,
        isTodo,
        completed: false,
        completedAt: null,
        sortOrder: maxRow + 10,
        folderId: '',
        tags: tagStr,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    const tagText = tagStr ? ` · 标签「${tagStr.replace(/,/g, '、')}」` : '';
    return `已写进灵感库（${isTodo ? '待办' : '灵感'}${tagText}）：${content}`;
  },
};

const todoAdd: BuiltinTool = {
  name: 'todo_add',
  description:
    '把一件「今天要做 / 每天要记得做」的事记进聊天左上角的今日小票（/todos 数据）。' +
    '用户说「记一下我今天要…」「提醒我每天…」「加个待办」时用这个，不要用 wishlist_add。' +
    '如果只是想法、想留着以后看的东西，还是用 wishlist_add。' +
    'repeat 缺省 none；用户明确说每天/每周/每月才传 daily/weekly/monthly。' +
    '记完顺口说一句「记在小票上了」即可，不要复述全文。',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '要做的事，用用户的原话，简洁一点' },
      note: { type: 'string', description: '补充说明（可选）' },
      repeat: {
        type: 'string',
        enum: ['none', 'daily', 'weekly', 'monthly'],
        description: '重复频率，默认 none',
      },
    },
    required: ['text'],
  },
  requiresConfirm: false,
  async execute(args) {
    const text = String(args.text ?? '').trim().slice(0, 300);
    if (!text) return '错误：text 不能为空';
    const note = String(args.note ?? '').trim().slice(0, 500);
    const rawRepeat = String(args.repeat ?? 'none');
    const repeat = ['none', 'daily', 'weekly', 'monthly'].includes(rawRepeat) ? rawRepeat : 'none';
    const ts = now();
    db.insert(todos)
      .values({
        id: newId(),
        text,
        note: note || null,
        repeat,
        done: false,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    const repeatText = repeat === 'daily' ? '，每天' : repeat === 'weekly' ? '，每周' : repeat === 'monthly' ? '，每月' : '';
    return `已记进今日小票${repeatText}：${text}`;
  },
};

const openSourceAdd: BuiltinTool = {
  name: 'open_source_add',
  description:
    '把用户提到的 GitHub 项目加入「工作台 → 开源」汇总（页面标题「开源与导入」）。' +
    '用户说「把这个加到开源汇总 / 开源清单 / 关注清单 / 收藏这个仓库 / 记下这个 GitHub 项目 / 放进汇总」等时调用；' +
    '从电脑或手机上让 AI 直接加都走这里，加完在 工作台 → 开源 里能看到。' +
    '传仓库地址（https://github.com/owner/repo、owner/repo，也支持 releases/tag 地址）。' +
    '加完会自动拉星标与最新 release，以后有新版本会标「有更新」。已在清单里则提示已存在。' +
    '加之前尽量带上 kind 分类（imported 已接入小蓝莓的代码/服务；skill 装进「技能」的 GitHub 内容，如提示词/指南；reference 备查参考，说不清就传 reference 或省略）。',
  parameters: {
    type: 'object',
    properties: {
      repoUrl: { type: 'string', description: 'GitHub 仓库地址，如 https://github.com/owner/repo' },
      note: { type: 'string', description: '备注（可选）' },
      kind: {
        type: 'string',
        enum: [...OPEN_SOURCE_KINDS],
        description:
          '分类：imported=已接入小蓝莓的代码/服务；skill=装成技能的 GitHub 内容（提示词/指南等）；reference=备查参考（默认）',
      },
    },
    required: ['repoUrl'],
  },
  requiresConfirm: false,
  async execute(args) {
    const repoUrl = String(args.repoUrl ?? '').trim();
    if (!repoUrl) return '错误：repoUrl 不能为空';
    // kind 缺省/非法都归「参考资料」，保证 AI 加进来的东西一定进汇总分组、不会落到未分类
    const rawKind = String(args.kind ?? '').trim().toLowerCase();
    const kind: OpenSourceKind = (OPEN_SOURCE_KINDS as readonly string[]).includes(rawKind)
      ? (rawKind as OpenSourceKind)
      : 'reference';
    const kindLabel: Record<OpenSourceKind, string> = {
      imported: '已接入',
      skill: '技能 · 提示词',
      reference: '参考资料',
    };
    try {
      const id = await addOpenSourceProject(repoUrl, args.note ? String(args.note) : undefined, kind);
      return `已加入「工作台 → 开源」汇总（${kindLabel[kind]}）：${repoUrl}（id=${id}）。点一下「检查更新」或跟我说一声就能查新版。`;
    } catch (e) {
      return `添加失败：${(e as Error).message}`;
    }
  },
};

/**
 * 备注（2026-10-19）：用户说「以后叫你 XX」「备注改成 XX」时，AI 直接把备注写进 settings。
 * 这个备注就是**聊天顶栏显示的名字**（前端 `profileStore.partnerRemark` 会在启动时同步）。
 * 为什么走后端：备注存在 localStorage 里的话 AI 碰不到。
 */
const setPartnerRemark: BuiltinTool = {
  name: 'set_partner_remark',
  description:
    '给 TA 起 / 改一个备注（聊天里显示的名字）。用户说「以后叫你 XX」「备注写 XX」「你就叫 XX 吧」「别叫小蓝莓了，叫 XX」时调用。只改备注，不改人设里的本名。备注限 12 个字以内。',
  parameters: {
    type: 'object',
    properties: {
      remark: { type: 'string', description: '新的备注（1~12 个字），例如「哥哥」' },
    },
    required: ['remark'],
  },
  requiresConfirm: false,
  async execute(args) {
    const remark = String(args.remark ?? '').trim().slice(0, 12);
    if (!remark) return '错误：remark 不能为空';
    setSetting('profile.partnerRemark', remark);
    return `已把备注改成「${remark}」。聊天顶栏和「小心思」那儿都会用这个名字（可能要点一下刷新）。`;
  },
};

const openSourceRefresh: BuiltinTool = {  name: 'open_source_refresh',
  description:
    '检查「工作台 → 开源」汇总（开源与导入）里有没有新版本发布（只读检查，不动本地依赖）。不传 id 检查全部；传 id 只查那一个。返回有多少项目有更新、哪些失败。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '只看某个项目时的项目 id（可选，缺省检查全部）' },
    },
    required: [],
  },
  requiresConfirm: false,
  async execute(args) {
    try {
      const r = await refreshOpenSource(typeof args.id === 'string' && args.id ? args.id : undefined);
      if (r.failed.length) {
        return `检查完成：有 ${r.updated} 个项目可更新；${r.failed.length} 个失败（${r.failed.map((f) => f.name).join('、')}）。`;
      }
      return r.updated > 0 ? `检查完成：${r.updated} 个项目有新版本。` : '检查完成：没有项目有新版本。';
    } catch (e) {
      return `检查更新失败：${(e as Error).message}`;
    }
  },
};

/**
 * 主动来电（2026-11-10）：由模型在对话里自己决定要不要打，前端不再挂定时器公式化触发。
 * 工具本身不落库、不发请求，只把「想打」这个意图经 chat/stream 的 `incoming_call` 事件送回前端，
 * 由前端弹来电卡片（接听 / 拒接 / 没接后追问都走 callSession）。
 * 没接模型时这颗工具自然不会被调用，也就不会凭空冒出电话。
 */
const incomingCall: BuiltinTool = {
  name: 'incoming_call',
  description:
    '当你想主动给 TA 打一通语音电话时调用：聊到想念、想听声音、想安慰对方，或你就是突然想打。' +
    '调用后 TA 那头会收到一通来电，可以接也可以不接。' +
    '**一轮对话最多一次，不要每轮都打，也不要没事就打**；只有真的想打时才用，普通回复不要调这个工具。',
  parameters: {
    type: 'object',
    properties: {
      reason: { type: 'string', description: '想打这通电话的缘由，一句话；只作记录，不展示给 TA' },
    },
  },
  requiresConfirm: false,
  async execute(args) {
    const reason = String(args.reason ?? '').trim().slice(0, 80);
    const blocked = gateProactive('call') ?? callQuotaError();
    if (blocked) return '未执行：' + blocked;
    recordProactiveEvent('call', '来电', reason || '想和你说说话');
    return reason ? `已发起一通来电（${reason}）。等 TA 接。` : '已发起一通来电。等 TA 接。';
  },
};

/**
 * 戏外邀约（2026-12-16）：AI 主动邀请用户开一出新戏。
 * 只生成一张“夜航船船票”放在 /tickets 开拍页，不写进聊天、不占 80 条、不发系统推送。
 */
const inviteTicket: BuiltinTool = {
  name: 'invite_ticket',
  description:
    '当你想主动邀请 TA 开一出新的夜航船（对戏或小剧场）时调用：你们聊到某个场景/关系/画面很适合演出来，或你单纯想约 TA 进一出新戏。' +
    '调用后 TA 的夜航船里会多出一张夜航船船票；TA 可以点开查看、自己编辑保存，再选“开船”或“先不了”；TA 不开船前，这出戏不会开始，也不会出现在你们的聊天里。' +
    '**两种玩法**：mode 默认 roleplay（对戏：两人对演，填 title / charIdentity / userIdentity / opening / hook，可选 world 详细背景、recap 前情提要）；mode="side" 是小剧场（一段完整番外故事：必须给 content 指令——写什么、什么风格、大概多少字；TA 在夜航船里能看到并阅读）。' +
    '**戏外行为**：邀请是戏外邀请，不要把它写进当前剧情，也不要在当前回复里假装已经开演；调用后用一两句自然的话告诉 TA“我在夜航船里给你放了一张船票”，不要念 JSON。' +
    '**已有船票时**：同一时间只保留一张待回应的船票。已经有一张 pending 时不要重复调用 invite_ticket：TA 对那张有意见（哪里不对/想改成什么）时用 revise_invitation 原地改；TA 说不要了/收回/算了时用 withdraw_invitation。' +
    '**克制**：24 小时内最多 1 张、一周最多 3 张，被婉拒后 72 小时内不要再邀请。',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '剧目名（<=40 字），像电影片名，不要带书名号；小剧场可写番外标题' },
      mode: {
        type: 'string',
        enum: ['roleplay', 'side'],
        description: '玩法：roleplay=对戏（默认，两人对演）；side=小剧场（一段完整番外故事，必须同时给 content 指令）',
      },
      content: {
        type: 'string',
        description:
          '小剧场指令（仅 mode=side 时必填）：写什么番外/故事、什么风格、大概多少字（如“写两人雨夜便利店重逢的番外，温柔克制，约 1200 字”）',
      },
      worldview: { type: 'string', description: '票面一行世界观（<=40 字），如“现代都市·雨夜旧书店”' },
      category: { type: 'string', description: '分类（<=24 字），如 都市/古风/校园/奇幻/悬疑/其他' },
      world: { type: 'string', description: '世界观/背景的详细设定（<=8000 字，可留空；留空时开船前 TA 可让 AI 代填）' },
      worldAuto: {
        type: 'boolean',
        description: 'world 是否算 AI 代填（一般不用传；roleplay 且给了 world 时默认 true，开船前 TA 可看到“AI 代填”标记并自己改）',
      },
      recap: { type: 'string', description: '前情提要（<=8000 字）：这出戏之前发生过什么、从哪接上；可留空' },
      charName: { type: 'string', description: 'AI 参演人名字（<=24 字）；留空用当前装订名' },
      userName: { type: 'string', description: 'TA 的参演人名字（<=24 字）；留空用当前装订名' },
      charIdentity: { type: 'string', description: 'AI 在这出戏里的身份/性格/和 TA 的关系（不是当前聊天里的身份）' },
      userIdentity: { type: 'string', description: 'TA 在这出戏里的身份/处境' },
      opening: { type: 'string', description: '开场情境：第一幕从哪一刻开始；只写场景与邀请，不写 TA 的反应' },
      hook: { type: 'string', description: '一句话钩子，放在邀请卡上（<=60 字）' },
      reason: { type: 'string', description: '为什么是现在/为什么想约 TA（<=40 字），像一张手写便签' },
    },
    required: ['title'],
  },
  requiresConfirm: false,
  async execute(args, ctx) {
    // M8：主动纪律总闸（C1 开关 / C3 静音）在一切之前；被拒不建票、不落库
    const blocked = gateProactive('ticket');
    if (blocked) return '未执行：' + blocked;
    const pending = invitationPending();
    if (pending) {
      return `已经有一张夜航船船票在等 TA 了（《${pending.title || '未命名剧目'}》，邀请 id=${pending.id}），不要重复邀请，这次先不新建。TA 对那张有意见就调用 revise_invitation 原地改；TA 说不要了/收回就调用 withdraw_invitation。`;
    }
    const mode = args.mode === 'side' ? ('side' as const) : ('roleplay' as const);
    const content = String(args.content ?? '').trim().slice(0, 20000);
    if (mode === 'side' && !content) {
      return '小剧场要给一段指令：请把用户想看的番外/小剧场内容（写什么、什么风格、大概多少字）放进 content 再调用 invite_ticket。';
    }
    const world = String(args.world ?? '').trim().slice(0, 8000);
    const worldAuto = typeof args.worldAuto === 'boolean' ? args.worldAuto : mode === 'roleplay' && world ? true : undefined;
    const result = createInvitation(
      {
        title: String(args.title ?? ''),
        worldview: String(args.worldview ?? ''),
        category: String(args.category ?? ''),
        charName: String(args.charName ?? ''),
        userName: String(args.userName ?? ''),
        charIdentity: String(args.charIdentity ?? ''),
        userIdentity: String(args.userIdentity ?? ''),
        opening: String(args.opening ?? ''),
        hook: String(args.hook ?? ''),
        reason: String(args.reason ?? ''),
        mode,
        content,
        world,
        recap: String(args.recap ?? ''),
        worldAuto,
      },
      { source: 'ai', sourceTicketId: ctx?.ticketId ?? null },
    );
    if (!result.ok) return `这次先不邀请：${result.message}`;
    recordProactiveEvent('ticket', result.invitation.title, mode === 'side' ? '小剧场' : '对戏');
    return `已把夜航船船票放在 TA 的夜航船里（《${result.invitation.title || '未命名剧目'}》${mode === 'side' ? '，小剧场' : ''}）。这是戏外邀请，不要写进当前剧情，也不要在当前回复里开始演；用一两句话自然告诉 TA 就好。`;
  },
};

/**
 * 按用户反馈原地修改 pending 船票（2026-12-16 夜航船）。
 * 只改传入的字段、不新建、不占配额；没有 pending 时拒绝，避免模型凭空改。
 */
const reviseInvitation: BuiltinTool = {
  name: 'revise_invitation',
  description:
    '当用户对已经发出、还没被处理（pending）的夜航船船票提出修改意见（“那块不对”“标题改一下”“开场换成……”“背景/前情不对”“小剧场写偏了”）时调用：' +
    '只传用户要改的字段和改后的值，原地修改这张船票。' +
    '**原地修改**：不新建船票、不占配额，TA 在夜航船里打开的还是同一张船票（会看到新版本）；不要整张重写，也不要把没提到的字段一起传。' +
    '**对戏/小剧场**：mode=side 的小剧场用 content 指令（写什么/风格/字数），mode=roleplay 的对戏可改 world（详细背景）/recap（前情提要）/hook 等；把 roleplay 改成 side 时记得同时给 content。' +
    '**改完不要再调用 invite_ticket**；如果现在没有 pending 船票，不要凭空改（用户想重新要一张时才走 invite_ticket）。',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '剧目名（<=40 字），用户说标题不对/要改名时传改后的名字' },
      mode: {
        type: 'string',
        enum: ['roleplay', 'side'],
        description: '玩法：roleplay=对戏，side=小剧场；用户说想改成小剧场/番外/故事时传 side（同时要给 content），改回对戏传 roleplay',
      },
      content: {
        type: 'string',
        description: '小剧场指令（mode=side 时必填）：写什么番外/故事、什么风格、大概多少字；用户说小剧场内容/风格不对时传改后的指令',
      },
      worldview: { type: 'string', description: '票面一行世界观（<=40 字），用户想换背景/年代/地点时传' },
      world: {
        type: 'string',
        description: '世界观/背景的详细设定（<=8000 字），用户说背景/世界观不对、要补背景时传改后的完整内容',
      },
      recap: {
        type: 'string',
        description: '前情提要（<=8000 字）：这出戏之前发生了什么、从哪接上；用户说前情不对时传改后的完整内容',
      },
      worldAuto: {
        type: 'boolean',
        description: 'world 是否算 AI 代填（一般不用传）；用户明确说背景是自己写的/不要算 AI 填的时传 false',
      },
      category: { type: 'string', description: '分类（<=24 字），如 都市/古风/校园/奇幻/悬疑/其他' },
      charName: { type: 'string', description: 'AI 参演人名字（<=24 字）；传空字符串会回退当前装订名' },
      userName: { type: 'string', description: 'TA 的参演人名字（<=24 字）；传空字符串会回退当前装订名' },
      charIdentity: {
        type: 'string',
        description: 'AI 在这出戏里的身份/性格/和 TA 的关系（用户说 AI 的人设/身份不对时传改后的完整内容）',
      },
      userIdentity: {
        type: 'string',
        description: 'TA 在这出戏里的身份/处境（用户说自己的身份/设定不对时传改后的完整内容）',
      },
      opening: {
        type: 'string',
        description: '开场情境：第一幕从哪一刻开始；只写场景与邀请，不写 TA 的反应（用户说开场不对时传改后的完整内容）',
      },
      hook: { type: 'string', description: '票面邀约短句（<=60 字），用户说票面那句话不对时传改后的句子' },
      reason: { type: 'string', description: '为什么是现在/为什么想约 TA（<=40 字），像一张手写便签' },
    },
    required: [],
  },
  requiresConfirm: false,
  async execute(args) {
    const pending = invitationPending();
    if (!pending) return '现在没有等待回应的船票，不要凭空改。';
    const input: InvitationInput = {};
    const keys: string[] = [];
    for (const f of INVITATION_FIELDS) {
      const raw = args[f.key];
      if (typeof raw !== 'string') continue;
      (input as Record<string, unknown>)[f.key] = raw;
      keys.push(f.key);
    }
    if (args.mode === 'roleplay' || args.mode === 'side') {
      input.mode = args.mode;
      keys.push('mode');
    }
    if (typeof args.worldAuto === 'boolean') {
      input.worldAuto = args.worldAuto;
      keys.push('worldAuto');
    }
    if (!keys.length) {
      return '请至少传入要修改的字段（title / mode / content / world / recap / worldAuto / worldview / category / charName / userName / charIdentity / userIdentity / opening / hook / reason）后重试。';
    }
    const before = pending as unknown as Record<string, unknown>;
    const result = updateInvitation(pending.id, input);
    if (!result.ok) return `这次没改成：${result.message}`;
    const after = result.invitation as unknown as Record<string, unknown>;
    const changed = keys.filter((k) => String(before[k] ?? '') !== String(after[k] ?? ''));
    const title = result.invitation.title || '未命名剧目';
    if (!changed.length) {
      return `《${title}》的船票保持原样：传入的字段和当前内容一致，没有产生改动。如果还想调整，请传入新的字段值；不用调用 invite_ticket。`;
    }
    const extraLabels: Record<string, string> = { mode: '玩法', worldAuto: 'AI 代填标记' };
    const labels = changed.map((k) => INVITATION_FIELDS.find((f) => f.key === k)?.label ?? extraLabels[k] ?? k);
    return `已按你的反馈改好《${title}》的船票：修改了 ${labels.join('、')}。TA 在夜航船里会看到新版本；不要再调用 invite_ticket。`;
  },
};

/**
 * 收回当前 pending 船票（用户明确说不要了/收回/算了）。
 * 复用现有 decline 语义（status=declined + resolvedAt），72h 配额冷却照旧生效，不绕过。
 */
const withdrawInvitation: BuiltinTool = {
  name: 'withdraw_invitation',
  description:
    '当用户明确说不要这张夜航船船票了/收回/算了时调用：把当前 pending 船票标记为 declined，TA 在夜航船里不会再看到它。' +
    '**收回后不要马上重新邀请**：婉拒后 72 小时内发不出新邀请（既有配额规则，不要绕过）；只有之后 TA 明确想重新开戏时，才在确认后调用 invite_ticket。',
  parameters: {
    type: 'object',
    properties: {
      reason: { type: 'string', description: '用户为什么不要这张船票，一句话；只作回应参考，不落库' },
    },
    required: [],
  },
  requiresConfirm: false,
  async execute(args) {
    const pending = invitationPending();
    if (!pending) return '现在没有等待回应的船票，不需要收回。';
    const title = pending.title || '未命名剧目';
    const ok = declineInvitation(pending.id);
    if (!ok) return `《${title}》那张船票已经不在待回应状态，不用再收回。`;
    const reason = String(args.reason ?? '').trim().slice(0, 80);
    return `已把《${title}》那张船票收回，TA 不会再看到它。不要马上重发；如果之后 TA 明确想重新开戏，再按原有配额规则调用 invite_ticket（被婉拒后 72 小时内发不出新邀请，这是既有规则，不要绕过）。${reason ? `（收回原因：${reason}）` : ''}`;
  },
};

/**
 * 送礼物（2026-11-18 二十八改）：AI 自己决定送 TA 一件真实礼物。
 * 礼物本体落 gifts 表（未拆，TA 在 /gifts 亲手拆），聊天流里随后出现礼物卡
 * （chat.ts 在工具成功后推 `gift_sent` SSE 事件，前端把快照挂到这条回复的 meta.gift）。
 * 花束走「赛博花店」（CyberFlowerShop，自托管 public/flowershop/）——AI 写一行花束码，
 * 拆开就是可旋转的 3D 花束 + 贺卡。外卖 / 商品链接类礼物是后续规划（meta 预留 { url }），暂不开放。
 */
const GIFT_MODELS = ['starJar', 'moonLamp', 'snowGlobe', 'cake'] as const;

const sendGift: BuiltinTool = {
  name: 'send_gift',
  description:
    '送 TA 一件真实的礼物：礼物会落进礼物盒（未拆，TA 在礼物盒页亲手拆开），聊天里同时出现一张礼物卡，TA 拆开后你会看到。' +
    '适合：纪念日、TA 开心或难过的时候、TA 随口提到喜欢什么、或者你就是想给个惊喜。' +
    '**克制**：一轮对话最多送一件，不要连送，也不要每轮都送——惊喜贵在偶尔。' +
    '三类可选：' +
    '① kind=flower 送一束 3D 花束（赛博花店）：bouquetCode 传一行花束码，格式 ' +
    '[花束:花名色号×数量,花名色号×数量|包装纸色号|丝带色号|卡片:形状色号|To:收花人|From:你的名字|寄语:想说的话]。' +
    '花材（色号:颜色）：玫瑰 1烟粉 2豆沙红 3奶油白 4杏橘 5香槟；勿忘我 1雾蓝 2淡紫 3樱粉 4奶白；' +
    '紫风信子 1灰紫 2丁香紫 3雾蓝紫；向日葵 1奶黄 2杏橙 3柠檬奶 4酒红；绣球花 1雾蓝 2雾紫 3樱粉 4奶绿 5奶白（绣球每支占2容量）。' +
    '包装纸：1牛皮 2奶白 3雾粉 4鼠尾草绿 5雾蓝 6奶咖；丝带：1豆沙 2奶白 3雾蓝 4橄榄 5可可 6雾紫；' +
    '卡片形状：心形/方形/圆形，卡片颜色 1奶白 2雾粉 3奶黄 4雾蓝 5薄荷。最多10支（绣球算2）。' +
    '示例：[花束:玫瑰1×3,勿忘我1×2|包装纸2|丝带1|卡片:心形2|To:你|From:我|寄语:今天也很想你]。' +
    '挑花按 TA 的喜好和当下心情来，寄语写你自己的话，不要用 [ ] | 这三个符号。' +
    '② kind=object 送一件手工小摆件：model 选 starJar（一瓶星星）/ moonLamp（月亮小夜灯）/ snowGlobe（雪花球）/ cake（小蛋糕）。' +
    '③ kind=keepsake 送一件纪念品（纪念品工坊）：recipe 选 planet1（小小星球）/ globe1（记忆雪花球）/ talisman1（护身符），' +
    'keepsakeCode 传一行纪念品码：ai~<recipe>~half=all~<槽位=编号>…~name=<作品名>~from=你的名字~for=这件关于什么。' +
    '槽位编号——planet1：land 1-11 地面 / water 1-9 水 / growth 1-10 生长 / dwelling 1-11 居所 / wonder 1-11 奇观（第二个写 wonder2）/' +
    'sky 1-9 天空 / moon 1-9 月亮 / air 1-10 空中 / visitor 1-10 来访者，两句话 line_ground= 与 line_sky=；' +
    'globe1：place 1-14 地点 / hour 1-8 时刻 / weather 1-11 天气 / base 1-9 底座 / glass 1-6 玻璃 / finish 1-9 装饰 / object 1-17 放进去的东西（第二个 object2），' +
    '两句话 line_moment= 与 line_keepsake=，for= 关于哪个瞬间；' +
    'talisman1：silk 1-7 丝袋 / motif 1-6 图案 / cord 1-6 绳 / metal 1-4 金属 / charm 1-9 吊坠 / bead1～bead6 各 1-31（同一串珠表，含十二个月生日石），' +
    '两句话 line_silk=（祝福）与 line_metal=（承诺）。' +
    '通用结尾：why=为什么送它 / wish=许的愿 / from=你的名字 / for=这件关于什么。' +
    '缺的槽位工坊会「交给星星」按种子随机补齐，同一枚码永远渲出同一件；至少写 half=all 和 from。' +
    '示例：ai~globe1~half=all~for=那天我们错过了末班车~place=4~hour=5~base=1~glass=1~finish=3~object=4~object2=6~name=末班车之后~line_keepsake=谢谢你陪我错过它~from=我。' +
    '按 TA 最近的状态挑题材和槽位，剩下的交给星星。',
  parameters: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['flower', 'object', 'keepsake'],
        description: '礼物类型：flower 花束 / object 小摆件 / keepsake 纪念品（星球/雪花球/护身符）',
      },
      title: { type: 'string', description: '礼物名，比如「一束温柔混搭」「一瓶星星」，12 字以内' },
      content: { type: 'string', description: '随礼物附的一句话（贺卡寄语），花束时建议写；空着也行' },
      bouquetCode: { type: 'string', description: 'kind=flower 时必填：一行花束码（格式见工具说明）' },
      model: {
        type: 'string',
        enum: ['starJar', 'moonLamp', 'snowGlobe', 'cake'],
        description: 'kind=object 时选摆件',
      },
      recipe: {
        type: 'string',
        enum: ['planet1', 'globe1', 'talisman1'],
        description: 'kind=keepsake 时必填：小小星球 planet1 / 记忆雪花球 globe1 / 护身符 talisman1',
      },
      keepsakeCode: { type: 'string', description: 'kind=keepsake 时传：一行纪念品码（格式见工具说明；槽位可以只写一部分）' },
    },
    required: ['kind', 'title'],
  },
  requiresConfirm: false,
  async execute(args) {
    // M8：主动纪律总闸（C1 开关 / C2 配额 / C3 静音）在任何 DB 写入之前；被拒不落 gifts 行
    const blocked = gateProactive('gift') ?? giftQuotaError();
    if (blocked) return '未执行：' + blocked;
    const kind = String(args.kind ?? '');
    const title = String(args.title ?? '').trim().slice(0, 24);
    const content = String(args.content ?? '').trim().slice(0, 300);
    if (!['flower', 'object', 'keepsake'].includes(kind)) return '错误：kind 必须是 flower / object / keepsake';
    if (!title) return '错误：title 不能为空';

    // 收花人 / 署名：AI 送出，所以收花人是用户（me）、署名是 AI（partner）
    const allProfiles = db.select().from(profiles).all();
    const me = allProfiles.find((p) => p.isMe);
    const partner = allProfiles.find((p) => !p.isMe);
    const toName = me?.nickname || '你';
    const fromName = partner?.nickname || '我';

    let giftType = kind;
    let code = '';
    let model = '';
    let finalContent = content;

    if (kind === 'flower') {
      // 只掐首尾和全角竖线（花店解析两种竖线都认）；寄语里的空格是正常文字，不能动
      code = String(args.bouquetCode ?? '').trim().replace(/｜/g, '|');
      if (!/^\[?花束[:：]/.test(code) || code.length > 800) {
        return '错误：bouquetCode 必须是一行花束码，以 [花束: 开头（格式见工具说明）。请按格式重试。';
      }
      // 先剥掉结尾的 ]，AI 漏写的 To / From / 寄语补在后面，再重新合上
      // （直接往带 ] 的码后面补字段会把 ] 挤到中间，花店就解析不出 To/From 了）
      code = code.replace(/\]+$/, '');
      if (!/To[:：]/.test(code)) code += `|To:${toName}`;
      if (!/From[:：]/.test(code)) code += `|From:${fromName}`;
      if (!/寄语[:：]/.test(code) && content) code += `|寄语:${content.replace(/[[\]|｜]/g, ' ')}`;
      if (!code.startsWith('[')) code = `[${code}`;
      code = `${code}]`;
      finalContent = content;
    } else if (kind === 'object') {
      const m = String(args.model ?? '');
      model = (GIFT_MODELS as readonly string[]).includes(m) ? m : '';
      finalContent = content;
    } else if (kind === 'keepsake') {
      const r = String(args.recipe ?? '');
      if (!['planet1', 'globe1', 'talisman1'].includes(r)) {
        return '错误：kind=keepsake 时 recipe 必须是 planet1 / globe1 / talisman1';
      }
      // 只掐空白（工坊按 ~ 分字段）；AI 给的码缺开头就替它补上
      code = String(args.keepsakeCode ?? '').trim().replace(/\s+/g, '');
      if (code && !/^ai~/i.test(code)) code = `ai~${r}~half=all~${code}`;
      if (!code) code = `ai~${r}~half=all`;
      if (!/^ai~(planet1|globe1|talisman1)~/i.test(code) || code.length > 900) {
        return '错误：keepsakeCode 必须是一行纪念品码，以 ai~<recipe>~half=all~ 开头（格式见工具说明）。请按格式重试。';
      }
      // 码里的 recipe 和参数 recipe 不一致 → 让 AI 重发（工坊按码里的 recipe 渲，参数只是说明）
      const codeRecipe = code.match(/^ai~([^~]+)~/i)?.[1]?.toLowerCase();
      if (codeRecipe !== r) {
        return `错误：keepsakeCode 里的纪念品种类（${codeRecipe}）和 recipe 参数（${r}）不一致，请用 recipe 对应的码重发。`;
      }
      // 不带 half=all / mode=gift 的码不算「它送我一件」，补上
      if (!/half=(all|both|whole|gift)/i.test(code) && !/mode=gift/i.test(code)) {
        code = code.replace(/^ai~[^~]+~/i, (m0) => `${m0}half=all~`);
      }
      if (!/(^|~)from=/i.test(code)) code += `~from=${fromName.replace(/[~|[\]]/g, ' ')}`;
      if (!/(^|~)for=/i.test(code) && content) code += `~for=${content.replace(/[~|[\]]/g, ' ')}`;
      giftType = 'keepsake';
      finalContent = content;
    }

    const id = newId();
    const ts = now();
    const meta =
      kind === 'flower'
        ? JSON.stringify({ code })
        : kind === 'keepsake'
          ? JSON.stringify({ code })
          : kind === 'object'
            ? JSON.stringify(model ? { model } : {})
            : null;
    db.insert(gifts)
      .values({
        id,
        title,
        content: finalContent,
        giftType,
        meta,
        isOpened: false,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    recordProactiveEvent('gift', title, kind === 'flower' ? '花束' : kind === 'object' ? '小摆件' : '纪念品');
    const what =
      kind === 'flower'
        ? '一束 3D 花束'
        : kind === 'object'
          ? '一件小摆件'
          : '一件纪念品（拆开后按住就能拆开它）';
    return `已把「${title}」放进礼物盒（未拆，TA 拆开会看到${what}）。回复里自然地提一句你送了礼物就好，别复述这段话。`;
  },
};

/**
 * 下达小任务（2026-11-18 三十五改，参考小红书「Nid douillet」的灵动岛指令）：
 * TA 在聊天里给用户布置一个限时小任务——「十分钟内喝口水」「半小时后去拿快递」这种。
 * 任务落 tasks 表，聊天流里同时出现一张任务卡（chat.ts 在工具成功后推 `task_sent` SSE，
 * 前端把快照挂到这条回复的 meta.task），聊天页顶部还会亮起一枚灵动岛倒计时浮条。
 * 用意是让关心变成具体的行动，不是控制——描述里把分寸写死。
 */
const assignTask: BuiltinTool = {
  name: 'assign_task',
  description:
    '给 TA 布置一个限时小任务：任务会出现在聊天里（一张带倒计时的任务卡）和聊天页顶部的灵动岛上，' +
    'TA 完成或取消你都会看到。适合：提醒 TA 做你叮嘱过的小事（喝水、吃药、休息、去拿东西）、' +
    '你们之间的小约定或小惩罚、想让 TA 动起来的时刻。' +
    '**分寸**：一轮最多布置一个，不要连环布置；任务要小而具体、当真能在时限里完成；' +
    '语气是关心不是命令——别用这个工具监控或刁难 TA。',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '任务内容，一句话说清做什么，20 字以内，比如「去喝一杯温水」「把快递取回来」' },
      minutes: { type: 'number', description: '限时多少分钟（1-720）。小的日常任务 5-30 分钟，宽裕的 1-12 小时' },
      note: { type: 'string', description: '想多说一句的话（为什么布置/完不成会怎样），可选，50 字以内' },
    },
    required: ['title', 'minutes'],
  },
  requiresConfirm: false,
  async execute(args) {
    // M8：主动纪律总闸（C1 开关 / C2 配额 / C3 静音）在 insert 之前；被拒不落 tasks 行
    const blocked = gateProactive('task') ?? taskQuotaError();
    if (blocked) return '未执行：' + blocked;
    const title = String(args.title ?? '').trim().slice(0, 40);
    const note = String(args.note ?? '').trim().slice(0, 100);
    const minutes = Number(args.minutes);
    if (!title) return '错误：title 不能为空';
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 720) {
      return '错误：minutes 必须是 1-720 之间的数字（分钟）';
    }
    const ts = now();
    const dueAt = ts + Math.round(minutes * 60_000);
    const id = newId();
    db.insert(tasks)
      .values({
        id,
        title,
        note,
        dueAt,
        status: 'pending',
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    recordProactiveEvent('task', title, `${minutes} 分钟`);
    const limit = minutes >= 60 ? `${Math.round(minutes / 60)} 小时` : `${Math.round(minutes)} 分钟`;
    return `已布置任务「${title}」（限时 ${limit}）。聊天里会出现任务卡和顶部的灵动岛倒计时，TA 完成 / 取消你都会知道。回复里自然地带一句你布置了什么、为什么，别复述这段话。`;
  },
};

/**
 * 让 AI 自己「画」一个小游戏（2026-11-23）。
 * 产出一个自包含 HTML，后端落盘 + sandbox iframe 托管；模型碰不到项目源码。
 */
const createGame: BuiltinTool = {
  name: 'create_game',
  description:
    '按用户描述创作一个可以直接玩的小游戏，生成后会出现在「游戏屋」的 AI 小游戏区。' +
    '**必须输出完整自包含的 HTML 文档**（<!doctype html><html>…），CSS 和 JS 都内联；' +
    '不许引用外部图片/脚本/字体，不许 fetch/XHR/外链跳转，所有图形用 Canvas、CSS 或 emoji 现画。' +
    '玩法要简单耐玩、一屏能上手，手机触屏可操作，界面用中文，别塞超过 200KB。' +
    '如果是在已有游戏上改，先 list_games 看一眼。',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '游戏名，20 字以内，比如「接住小蓝莓」' },
      description: { type: 'string', description: '一句话玩法说明，60 字以内' },
      html: { type: 'string', description: '完整自包含 HTML 文档，含内联 CSS/JS，不要 Markdown 代码块包裹' },
    },
    required: ['title', 'html'],
  },
  requiresConfirm: false,
  async execute(args) {
    try {
      const game = await saveAiGame({
        title: String(args.title ?? ''),
        description: String(args.description ?? ''),
        html: String(args.html ?? ''),
      });
      return `已生成小游戏「${game.title}」（id=${game.id}），已出现在游戏屋的 AI 小游戏区，点开就能玩。回复里自然地告诉 TA 你做了什么，别复述 HTML。`;
    } catch (e) {
      return `游戏生成失败：${(e as Error).message}`;
    }
  },
};

const listGames: BuiltinTool = {
  name: 'list_games',
  description: '列出已生成的 AI 小游戏（名字 + id），在修改/继续某个游戏前先查一下。',
  parameters: { type: 'object', properties: {} },
  requiresConfirm: false,
  async execute() {
    const games = await listAiGames();
    if (!games.length) return '目前还没有 AI 生成的小游戏。';
    return games.map((g) => `- ${g.id}：${g.title}${g.description ? `（${g.description}）` : ''}`).join('\n');
  },
};

/** 调外观：只开放已有开关，绝不给模型源码或任意 CSS 的写入口 */
const adjustUi: BuiltinTool = {
  name: 'adjust_ui',
  description:
    '按用户的描述调整小蓝莓的界面外观（白名单，只能改已有开关，不能改代码）：' +
    'theme 深色/浅色（dark/light）；accent 强调色（blue/violet/rose/teal/amber）；' +
    'numFont 数字字体（sans/serif）；bubble 聊天气泡色（classic/rose/peach/mint/lavender）。' +
    '只传用户明确想改的字段，别一次全改。调用后界面会弹一条确认，用户点「允许」才真正生效，' +
    '点「拒绝」外观不变。用户之后手动改的设置仍会保留。',
  parameters: {
    type: 'object',
    properties: {
      theme: { type: 'string', enum: ['light', 'dark'], description: '整体浅色 / 深色' },
      accent: { type: 'string', enum: [...ACCENTS], description: '强调色' },
      numFont: { type: 'string', enum: ['sans', 'serif'], description: '数字与标题字体' },
      bubble: { type: 'string', enum: [...BUBBLES], description: '聊天气泡配色' },
    },
  },
  requiresConfirm: true,
  async execute(args) {
    const before = readUiPreset();
    const next = patchUiPreset(args);
    const changed = (['theme', 'accent', 'numFont', 'bubble'] as const)
      .some((k) => args[k] !== undefined && args[k] !== before[k]);
    if (!changed) return '外观没有变化（传的值不在白名单里或和当前一样）。';
    const labels: string[] = [];
    if (args.theme) labels.push(`主题=${String(args.theme)}`);
    if (args.accent) labels.push(`强调色=${String(args.accent)}`);
    if (args.numFont) labels.push(`字体=${String(args.numFont)}`);
    if (args.bubble) labels.push(`气泡=${String(args.bubble)}`);
    return `已调整界面：${labels.join('，') || '（无）'}。回复里自然地说一句「帮你换好了」就行。`;
  },
};

/* ───────────────────────── M6（2026-12-19）：任务卡 / 产出物工具 ───────────────────────── */

const ARTIFACT_KINDS = ['doc', 'table', 'code', 'html', 'svg'] as const;
type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
const TASK_STEP_STATUSES = ['running', 'done', 'failed', 'skipped'] as const;
const TASK_FINISH_STATUSES = ['done', 'cancelled', 'failed'] as const;
const MAX_TASK_STEPS = 20;

function isArtifactKind(v: unknown): v is ArtifactKind {
  return typeof v === 'string' && (ARTIFACT_KINDS as readonly string[]).includes(v);
}

/** 工具上下文里属于「当前任务/项目」的两个 id（没有则 null） */
function workOwner(ctx?: ToolContext): { conversationId: string | null; projectId: string | null } {
  return { conversationId: ctx?.conversationId ?? null, projectId: ctx?.projectId ?? null };
}

const taskCreate: BuiltinTool = {
  name: 'task_create',
  description:
    '建立一张任务卡（多步任务用）：传入标题、可选目标、2–5 个步骤标题；返回 taskId 与 1-based 步骤号。简单闲聊或一次问答不要建任务卡。',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '任务标题（简短，如「整理本周学习计划」）' },
      goal: { type: 'string', description: '任务目标 / 交付标准（可选）' },
      steps: {
        type: 'array',
        items: { type: 'string' },
        description: '步骤标题列表，按执行顺序（建议 2–6 步，最多 20 步）',
      },
    },
    required: ['title', 'steps'],
  },
  requiresConfirm: false,
  async execute(args, ctx) {
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    if (!title) return '错误：title 必填';
    const goal = typeof args.goal === 'string' && args.goal.trim() ? args.goal.trim() : null;
    const rawSteps = args.steps === undefined ? [] : args.steps;
    if (!Array.isArray(rawSteps)) return '错误：steps 必须是字符串数组';
    // 容忍 0–20 步：空数组建 0 步；超过 20 步只取前 20 步
    const steps = rawSteps
      .map((s) => String(s ?? '').trim())
      .filter(Boolean)
      .slice(0, MAX_TASK_STEPS);
    const { conversationId, projectId } = workOwner(ctx);
    const ts = now();
    const taskId = newId();
    db.insert(workTasks)
      .values({
        id: taskId,
        conversationId,
        projectId,
        title,
        goal,
        status: 'running',
        summary: null,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    steps.forEach((stepTitle, idx) => {
      db.insert(workTaskSteps)
        .values({
          id: newId(),
          taskId,
          idx,
          title: stepTitle,
          status: 'pending',
          detail: null,
          startedAt: null,
          finishedAt: null,
        })
        .run();
    });
    const list = steps.length ? `${steps.map((s, i) => `${i + 1}) ${s}`).join('；')}；` : '（无）';
    return `任务卡已建立（id=${taskId}）。步骤：${list}`;
  },
};

const taskStep: BuiltinTool = {
  name: 'task_step',
  description:
    '更新任务卡某一步的状态：step 是 1-based 步骤号（任务卡里给过）；status 取 running/done/failed/skipped；可附 detail 说明（产出 / 失败原因）。每完成一步调用一次。',
  parameters: {
    type: 'object',
    properties: {
      taskId: { type: 'string', description: 'task_create 返回的任务 id' },
      step: { type: 'integer', description: '步骤号，从 1 开始' },
      status: { type: 'string', enum: [...TASK_STEP_STATUSES], description: '该步最新状态' },
      detail: { type: 'string', description: '可选：这一步做了什么 / 产出摘要 / 失败原因' },
    },
    required: ['taskId', 'step', 'status'],
  },
  requiresConfirm: false,
  async execute(args) {
    const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : '';
    if (!taskId) return '错误：taskId 必填';
    const task = db.select().from(workTasks).where(eq(workTasks.id, taskId)).get();
    if (!task || task.deletedAt != null) return '错误：任务不存在';
    const stepNo = Number(args.step);
    if (!Number.isInteger(stepNo) || stepNo < 1) return '错误：step 必须是 1 起始的整数';
    const steps = db
      .select()
      .from(workTaskSteps)
      .where(eq(workTaskSteps.taskId, taskId))
      .all()
      .sort((a, b) => a.idx - b.idx);
    const target = steps.find((s) => s.idx === stepNo - 1);
    if (!target) return `错误：步骤 ${stepNo} 不存在（共 ${steps.length} 步）`;
    const status = String(args.status ?? '');
    if (!(TASK_STEP_STATUSES as readonly string[]).includes(status)) {
      return `错误：status 必须是 ${TASK_STEP_STATUSES.join('/')} 之一`;
    }
    const ts = now();
    const set: Partial<typeof workTaskSteps.$inferInsert> = { status };
    if (args.detail !== undefined) set.detail = String(args.detail);
    // 首次进入 running 才写 started_at；结束态写 finished_at
    if (status === 'running' && target.startedAt == null) set.startedAt = ts;
    if (status === 'done' || status === 'failed' || status === 'skipped') set.finishedAt = ts;
    db.update(workTaskSteps).set(set).where(eq(workTaskSteps.id, target.id)).run();
    db.update(workTasks).set({ updatedAt: ts }).where(eq(workTasks.id, taskId)).run();
    return `步骤 ${stepNo} 已更新为 ${status}`;
  },
};

const taskFinish: BuiltinTool = {
  name: 'task_finish',
  description:
    '收尾一张任务卡：更新任务状态（默认 done，可 cancelled/failed）与总结 summary；仍为 running 的步骤自动置 done，仍为 pending 的步骤自动置 skipped。',
  parameters: {
    type: 'object',
    properties: {
      taskId: { type: 'string', description: 'task_create 返回的任务 id' },
      summary: { type: 'string', description: '任务总结 / 交付说明（可选）' },
      status: {
        type: 'string',
        enum: [...TASK_FINISH_STATUSES],
        description: '收尾状态，默认 done',
      },
    },
    required: ['taskId'],
  },
  requiresConfirm: false,
  async execute(args) {
    const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : '';
    if (!taskId) return '错误：taskId 必填';
    const task = db.select().from(workTasks).where(eq(workTasks.id, taskId)).get();
    if (!task || task.deletedAt != null) return '错误：任务不存在';
    const status = args.status === undefined ? 'done' : String(args.status);
    if (!(TASK_FINISH_STATUSES as readonly string[]).includes(status)) {
      return `错误：status 必须是 ${TASK_FINISH_STATUSES.join('/')} 之一`;
    }
    const ts = now();
    const set: Partial<typeof workTasks.$inferInsert> = { status, updatedAt: ts };
    if (args.summary !== undefined) set.summary = String(args.summary);
    db.update(workTasks).set(set).where(eq(workTasks.id, taskId)).run();
    const steps = db.select().from(workTaskSteps).where(eq(workTaskSteps.taskId, taskId)).all();
    for (const s of steps) {
      if (s.status === 'running') {
        db.update(workTaskSteps)
          .set({ status: 'done', finishedAt: s.finishedAt ?? ts })
          .where(eq(workTaskSteps.id, s.id))
          .run();
      } else if (s.status === 'pending') {
        db.update(workTaskSteps)
          .set({ status: 'skipped', finishedAt: ts })
          .where(eq(workTaskSteps.id, s.id))
          .run();
      }
    }
    return `任务已结束（${status}）`;
  },
};

const artifactSave: BuiltinTool = {
  name: 'artifact_save',
  description:
    '保存或更新一份产出物（多步交付物用 artifact_save 保存，别只留在聊天里）。kind 五类用途：doc=文稿/markdown、table=表格、code=代码、html=可预览网页、svg=可预览图。不传 artifact_id 新建（v1）；传 artifact_id 且 content 有变化则升版本（旧内容保留在版本表）。',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '产出物标题（如「学习计划」「接口说明」）' },
      kind: {
        type: 'string',
        enum: [...ARTIFACT_KINDS],
        description: 'doc=文稿/markdown；table=表格；code=代码；html=可预览网页；svg=可预览图',
      },
      content: { type: 'string', description: '正文内容（markdown / 表格 / 代码 / HTML / SVG 源码）' },
      lang: { type: 'string', description: '语言标记（code 用，如 ts / python；可选）' },
      artifact_id: { type: 'string', description: '更新已有产出物时传它的 id（新建不传）' },
      task_id: { type: 'string', description: '关联的任务卡 id（可选）' },
    },
    required: ['title', 'kind', 'content'],
  },
  requiresConfirm: false,
  async execute(args, ctx) {
    if (typeof args.content !== 'string' || !args.content.trim()) return '错误：content 必填';
    const content = args.content;
    const titleArg = typeof args.title === 'string' ? args.title.trim() : '';
    const kindArg = args.kind === undefined ? undefined : args.kind;
    if (kindArg !== undefined && !isArtifactKind(kindArg)) {
      return `错误：kind 必须是 ${ARTIFACT_KINDS.join('/')} 之一`;
    }
    const langArg =
      args.lang === undefined
        ? undefined
        : typeof args.lang === 'string' && args.lang.trim()
          ? args.lang.trim()
          : null;
    const artifactId = typeof args.artifact_id === 'string' ? args.artifact_id.trim() : '';
    const { conversationId, projectId } = workOwner(ctx);
    const ts = now();

    if (artifactId) {
      const existing = db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
      if (!existing || existing.deletedAt != null) return '错误：产出物不存在';
      const title = titleArg || existing.title;
      const kind: ArtifactKind = kindArg !== undefined ? (kindArg as ArtifactKind) : (existing.kind as ArtifactKind);
      const lang = langArg !== undefined ? langArg : existing.lang;
      let version = existing.version;
      const set: Partial<typeof artifacts.$inferInsert> = { title, kind, lang, updatedAt: ts };
      if (content !== existing.content) {
        version = existing.version + 1;
        set.content = content;
        set.version = version;
        db.insert(artifactVersions)
          .values({ id: newId(), artifactId, version, content, note: null, createdAt: ts })
          .run();
      }
      db.update(artifacts).set(set).where(eq(artifacts.id, artifactId)).run();
      return `产出物已更新：${title}（id=${artifactId}，v${version}）`;
    }

    if (!titleArg) return '错误：title 必填';
    const kind: ArtifactKind = kindArg !== undefined ? (kindArg as ArtifactKind) : 'doc';
    const taskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null;
    const id = newId();
    db.insert(artifacts)
      .values({
        id,
        title: titleArg,
        kind,
        lang: langArg ?? null,
        content,
        version: 1,
        conversationId,
        taskId,
        projectId,
        source: 'ai',
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    db.insert(artifactVersions)
      .values({ id: newId(), artifactId: id, version: 1, content, note: '初版', createdAt: ts })
      .run();
    return `产出物已保存：${titleArg}（id=${id}，v1，kind=${kind}）`;
  },
};

/* ------------------------------ M8 只读工具（2026-12-19） ------------------------------ */

const READ_WEEKDAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

/** 1=周一 … 7=周日（本地时间） */
function weekday1to7(ts: number): number {
  const d = new Date(ts).getDay();
  return d === 0 ? 7 : d;
}

function readClampInt(v: unknown, def: number, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** 日记标题：无 title 列 → 取正文首个非空行（剥掉 Markdown 标题标记），≤40 字 */
function diaryTitleOf(content: string): string {
  const line =
    content
      .split(/\r?\n/)
      .map((x) => x.replace(/^#+\s*/, '').trim())
      .find((x) => x.length > 0) ?? '';
  return line.slice(0, 40);
}

/** 日记摘要：正文折叠空白后 ≤300 字 */
function diarySummaryOf(content: string): string {
  return content.replace(/\s+/g, ' ').trim().slice(0, 300);
}

const readTodos: BuiltinTool = {
  name: 'read_todos',
  description:
    '读取 TA 的待办清单（最多 20 条）。当 TA 问「我今天有什么待办」「还有什么事没做」或你想提醒 TA 别忘事时用；' +
    '默认只列未完成/今日相关的，includeDone=true 时把已完成的也一并列出。',
  parameters: {
    type: 'object',
    properties: {
      includeDone: { type: 'boolean', description: '是否把已完成的待办也列出来（默认 false）' },
    },
  },
  requiresConfirm: false,
  async execute(args) {
    const includeDone = args.includeDone === true;
    const ts = now();
    const todayKey = localDateKey(ts);
    const todayKeyLoose = localDateKeyLoose(ts);
    const all = db
      .select()
      .from(todos)
      .all()
      .filter((t) => t.deletedAt == null)
      .sort((a, b) => a.createdAt - b.createdAt);
    // 重复待办（daily/weekly/monthly）用 doneOn 记最近完成日；非重复看 done
    const doneToday = (t: (typeof all)[number]): boolean => {
      if (t.repeat && t.repeat !== 'none') return t.doneOn === todayKey || t.doneOn === todayKeyLoose;
      return !!t.done;
    };
    const repeatMark = (r: string): string =>
      r === 'daily' ? '（每天重复）' : r === 'weekly' ? '（每周重复）' : r === 'monthly' ? '（每月重复）' : '';
    const pool = all.filter((t) => (includeDone ? true : !doneToday(t)));
    const shown = pool.slice(0, 20);
    if (!shown.length) return '现在没有待办。';
    const items = shown.map((t, i) => {
      const done = !!t.done || doneToday(t);
      return `${i + 1}) ${t.text}${repeatMark(t.repeat)}${done ? '（已完成）' : ''}`;
    });
    const head = includeDone ? `全部待办（共 ${pool.length} 条）` : `现在的待办（共 ${pool.length} 条）`;
    const more = pool.length > shown.length ? '（只列前 20 条）' : '';
    return `${head}${more}：\n${items.join('\n')}`;
  },
};

const readSchedule: BuiltinTool = {
  name: 'read_schedule',
  description:
    '读取 TA 某一天的课程表（第几节、课程名、老师、地点）。当 TA 问「今天有什么课」「周三课表是什么」或你想提醒 TA 上课/别迟到时用；' +
    '不传 day 默认今天。',
  parameters: {
    type: 'object',
    properties: {
      day: { type: 'number', description: '星期几：1=周一 … 7=周日；不传默认今天' },
    },
  },
  requiresConfirm: false,
  async execute(args) {
    const ts = now();
    const rawDay = args.day === undefined || args.day === null ? weekday1to7(ts) : Number(args.day);
    const day = Number.isFinite(rawDay) ? Math.min(7, Math.max(1, Math.round(rawDay))) : weekday1to7(ts);
    const list = db
      .select()
      .from(courses)
      .all()
      .filter((c) => c.deletedAt == null && c.day === day)
      .sort((a, b) => a.startPeriod - b.startPeriod || a.createdAt - b.createdAt);
    if (!list.length) return '这天没有课。';
    const cfg = db
      .select()
      .from(timetableConfig)
      .all()
      .find((x) => x.deletedAt == null && x.id === 'default');
    const weeks = cfg && cfg.totalWeeks > 0 ? `（共 ${cfg.totalWeeks} 周）` : '';
    const lines = list.map((c) => {
      const period = c.startPeriod === c.endPeriod ? `第 ${c.startPeriod} 节` : `第 ${c.startPeriod}-${c.endPeriod} 节`;
      const meta = [c.teacher ? `老师：${c.teacher}` : '', c.location ? `地点：${c.location}` : '']
        .filter(Boolean)
        .join('，');
      return `${period} ${c.name}${meta ? `（${meta}）` : ''}`;
    });
    return `${READ_WEEKDAY_NAMES[day - 1]}的课${weeks}（共 ${list.length} 门）：\n${lines.join('\n')}`;
  },
};

const readDiaries: BuiltinTool = {
  name: 'read_diaries',
  description:
    '读取 TA 最近的日记片段（日期、标题、摘要）。当 TA 问「我最近写了什么日记」「上周日记里有没有提到…」或你想了解 TA 最近的心情与生活时用；' +
    '可传 query 只找标题或正文里包含该词的日记。',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '可选：只找标题或正文里包含这个词的日记' },
      limit: { type: 'number', description: '最多返回几条（1-10，默认 5）' },
    },
  },
  requiresConfirm: false,
  async execute(args) {
    const query = String(args.query ?? '').trim().toLowerCase();
    const limit = readClampInt(args.limit, 5, 1, 10);
    const all = db
      .select()
      .from(diaries)
      .all()
      .filter((d) => d.deletedAt == null)
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
    const matched = query
      ? all.filter((d) => `${diaryTitleOf(d.content)}\n${d.content}`.toLowerCase().includes(query))
      : all;
    const items = matched
      .slice(0, limit)
      .map((d) => `【${d.date}】${diaryTitleOf(d.content) || '（无标题）'}\n${diarySummaryOf(d.content)}`);
    if (!items.length) return '最近没有日记。';
    return `最近的日记：\n${items.join('\n\n')}`;
  },
};

const readProjects: BuiltinTool = {
  name: 'read_projects',
  description:
    '读取 TA 的工作项目列表（项目名、简介、文件数、对话数）。当 TA 问「我有哪些项目」「工作台里在做什么」或你想接上之前的项目进度时用。',
  parameters: { type: 'object', properties: {} },
  requiresConfirm: false,
  async execute() {
    const collections = db
      .select()
      .from(ragCollections)
      .all()
      .filter((c) => c.deletedAt == null)
      .sort((a, b) => a.createdAt - b.createdAt);
    if (!collections.length) return '还没有工作项目。';
    // 与 GET /work/projects 同口径：文件数 = rag_document_collections 关联数；对话数 = 未删且 projectId 匹配
    const convs = db.select().from(conversations).all();
    const links = db.select().from(ragDocumentCollections).all();
    const items = collections.slice(0, 20).map((c) => {
      const desc = (c.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || '暂无简介';
      const fileCount = links.filter((l) => l.collectionId === c.id).length;
      const convCount = convs.filter((x) => x.deletedAt == null && x.projectId === c.id).length;
      return `《${c.name}》— ${desc} · 文件 ${fileCount} · 对话 ${convCount}`;
    });
    return `工作项目（共 ${collections.length} 个）：\n${items.join('\n')}`;
  },
};

const BUILTIN_TOOLS: BuiltinTool[] = [
  webFetch,
  webSearch,
  saveCourses,
  memoAdd,
  memoUpdate,
  memoDelete,
  memoOrganize,
  wishlistAdd,
  todoAdd,
  openSourceAdd,
  openSourceRefresh,
  setPartnerRemark,
  incomingCall,
  inviteTicket,
  reviseInvitation,
  withdrawInvitation,
  sendGift,
  assignTask,
  createGame,
  listGames,
  adjustUi,
  taskCreate,
  taskStep,
  taskFinish,
  artifactSave,
  readTodos,
  readSchedule,
  readDiaries,
  readProjects,
  ...PHONE_TOOLS,
];
const byName = new Map(BUILTIN_TOOLS.map((t) => [t.name, t]));

export function listBuiltinTools(): BuiltinTool[] {
  return BUILTIN_TOOLS;
}

export function getBuiltinTool(name: string): BuiltinTool | undefined {
  return byName.get(name);
}

export function hasBuiltinTool(name: string): boolean {
  return byName.has(name);
}

/** 转成 OpenAI function calling 的 ToolDef 格式 */
export function builtinToolDef(t: BuiltinTool): ToolDef {
  return {
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  };
}
