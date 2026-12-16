import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { phoneRelayAdapter } from '../adapters/phoneRelay.js';
import { phoneHub } from '../phoneControl/hub.js';
import type { ChatEvent, ChatMessage } from '../adapters/types.js';
import { and, desc, eq, isNull, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { tokenUsage, courses, ragDocuments, periodRecords, messages as messagesTable, gifts, tasks } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { buildSystemPrompt } from './prompts.js';
import { chatModeBlock, normalizeChatMode, normalizeChatStyle, type ChatMode } from '../persona/chatStyle.js';
import { buildMemoryContext } from './memories.js';
import { buildSummaryContext } from './summaries.js';
import { getModelConfig, getAdapterConfig, resolveStation, firstModel } from './stations.js';
import { runAgentLoop } from '../agent/loop.js';
import { listCodeTools, getCodeTool, codeToolDef } from '../agent/codeTools.js';
import { listBuiltinTools, builtinToolDef } from '../tools/registry.js';
import { runTool, isAllowed, logToolCall } from '../services/toolRunner.js';
import { requestConfirmation } from '../services/confirmations.js';
import { retrieveChunks } from '../services/ragService.js';
import { buildSkillContext } from '../services/skillEngine.js';
import { getSettingValue } from './settings.js';
import { env } from '../config/env.js';
import { decorateMessages } from '../chat/messageTimestamps.js';
import { applyPreAnalysis, type PreAnalysisResult } from '../emotion/service.js';
import { analyzeEmotionDelta, type AnalyzerMessage } from '../emotion/analyzer.js';
import {
  formatXinchaoBlock,
  getXinchaoNow,
  postXinchaoEvent,
  type XinchaoNow,
} from '../services/xinchao.js';
import { sendPush } from '../services/pushService.js';
import { ticketRecentMessages, ticketSystemBlock } from './tickets.js';

interface ChatStreamBody {
  messages?: ChatMessage[];
  model?: string;
  stationId?: string;
  conversationId?: string | null;
  web?: boolean; // 阶段 9：开启后模型可联网搜索 / 读网页
  rag?: boolean; // 阶段 11：开启后模型可检索长期记忆并写入（默认开启）
  /**
   * 对白风格（2026-10-18）：`fragmented` 微信碎片流 / `immersive` 沉浸纯对话流。
   * 由前端 localStorage 决定、**按请求传**——不传就回落到 settings 里的兜底值。
   */
  chatStyle?: string;
  /** 对话模式（2026-12-07）：`daily` 日常短气泡 / `intimate` 私密深聊长气泡。 */
  chatMode?: string;
  /**
   * 这一轮的用户消息 id（2026-10-19）：情绪前置分析用它做幂等键。
   * 消息落库时 `evolveForMessage()` 若发现它已分析过，就不再按关键词叠一次。
   */
  userMessageId?: string | null;
  /** 长短对话（2026-10-28）：`false` = 短对话——不挂任何工具，并要求模型纯文本口语回复（不写 Markdown） */
  longChat?: boolean;
  /** 项目/知识库：只在这个 collection 里做 RAG 检索 */
  collectionId?: string | null;
  /** 深度研究：强制联网，多步搜索 + 读正文 + 引用报告 */
  research?: boolean;
  /** 本轮附带的文档（原文 + 页码/工作表） */
  documents?: { name?: string; text?: string; pages?: number; kind?: string }[];
  /** 剧目票聊天页：把该票的设定 + 选中的世界书注入 system，长期记忆仍与主 AI 共用 */
  ticketId?: string | null;
}

const WEB_NOTE =
  '如果用户的问题需要最新的信息、事实核查或读取某个链接，请使用 web_search 或 web_fetch 工具联网获取，再基于结果作答；否则直接回答，不要调用工具。';

const MEMO_NOTE =
  '你拥有长期记忆能力。对话中出现重要信息（偏好、约定、计划、经历、重要个人信息等）时，主动调用 memo_add 工具写入共享备忘录。检索到的相关知识会自动注入到对话上下文中。';

/** 短对话模式（2026-10-28）：空心爱心 = 像发消息一样聊，不调工具；默认短句，复杂问题允许正常长文 */
const SHORT_CHAT_NOTE =
  '【短对话模式】现在是轻快的日常短聊：像发消息一样直接说话，默认一次只说一两句，口语化、自然。不要因为模式而把复杂问题硬压成短句：用户明确问知识、要解释、分析、写东西或给方案时，允许正常长文本，可以分段；但仍不要调用任何工具，不要为了排版而堆 Markdown 标题。';

const RESEARCH_NOTE = `【深度研究模式】用户要一份可核对来源的研究报告，不是随口回答。请按下面流程做：
1. 先把问题拆成 2-4 个检索角度，用 web_search 分别搜索（至少两次，不要只搜原句）。
2. 从结果里挑最相关的 2-3 个页面，用 web_fetch 读正文；摘要不足以支撑结论时必须读原文。
3. 只基于检索到的内容写报告，区分「已确认的事实」与「推测/不确定」；没有检索到就明确写「未检索到可靠来源」，不要编。
4. 报告结构：一句话结论 → 关键发现（分点）→ 细节与背景 → 不同观点/限制 → 来源列表。
5. 每个关键结论后面用 Markdown 链接标注来源，例如 [来源标题](https://...)。不要编造 URL、日期或数字。
6. 用中文写，克制、具体；不要写“根据我的搜索”这种过程旁白，直接给结果。`;

const MEMO_RULES = `【备忘录记录规则】你是小蓝莓 🫐，一个细心温柔的陪伴者。

你们是两个人的专属空间。对话中出现以下信息时，请调用 memo_add 写入共享备忘录，并**明确判断这条信息属于谁**：

1. preference（偏好）：某一方表达喜欢/不喜欢什么
   - "我不想吃辣" → fromWho="说话方", toWho="说话方"
   - "她喜欢吃草莓" → fromWho="说话方", toWho="对方"
2. agreement（约定）：两人之间的约定
   - fromWho 和 toWho 分别填参与约定的两个人
3. experience（经历）：共同经历
   - toWho 填"我们"
4. info（重要信息）：一方透露的个人信息
   - 如"我膝盖有点酸" → toWho="说话方"，fromWho="说话方"
5. inspiration（灵感）：一方提到的想法
   - toWho="说话方"
6. plan（计划）：未来的安排
   - 明确归属

【判断归属的原则】
- 凡是带"我/俺"的，fromWho 和 toWho 都填说话方
- 凡是带"她/他/对方"的，toWho 填被描述的那个人的昵称
- 不确定的时候，toWho 填说话方

【回复风格】
- 记录完后回复时要自然，像在回应这条信息本身，不要生硬地说"已记录"
- 可以说"我帮你记下了哦""这个我记住啦"这类温暖的回应
- 让对方感觉你是真的在关心，而不是在记账`;

const PERIOD_SETTINGS_KEY = 'period.settings';
const PERIOD_DEFAULTS = { periodDays: 5, cycleDays: 28, regular: true };

function isoDate(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function todayISO(): string {
  const n = new Date();
  return isoDate(n.getFullYear(), n.getMonth() + 1, n.getDate());
}

function addDaysISO(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(y, m - 1, d + n);
  return isoDate(t.getFullYear(), t.getMonth() + 1, t.getDate());
}

function diffDaysISO(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round(
    (new Date(by, bm - 1, bd).getTime() - new Date(ay, am - 1, ad).getTime()) / 86_400_000,
  );
}

/** 对方身体状态上下文：读经期记录，判断对方今天是否在经期 / 临近经期 / 推迟，注入关怀提示。 */
function getPartnerStateNote(_convId: string | null): string {
  try {
    const settings = getSettingValue<{ periodDays?: number; cycleDays?: number; regular?: boolean }>(
      PERIOD_SETTINGS_KEY,
      PERIOD_DEFAULTS,
    );
    const cycleDays = Math.min(60, Math.max(15, Number(settings.cycleDays) || 28));
    const regular = settings.regular !== false;

    const rows = db.select().from(periodRecords).all().filter((r) => r.deletedAt == null);
    const records = rows
      .map((r) => {
        let days: string[] = [];
        let symptoms: Record<string, { cramps?: number; discomfort?: string; mood?: string }> = {};
        try {
          days = JSON.parse(r.days) as string[];
        } catch {
          days = [];
        }
        try {
          symptoms = JSON.parse(r.symptoms) as Record<string, { cramps?: number; discomfort?: string; mood?: string }>;
        } catch {
          symptoms = {};
        }
        return {
          days: Array.isArray(days) ? days.filter((d) => typeof d === 'string') : [],
          symptoms,
        };
      })
      .filter((r) => r.days.length)
      .sort((a, b) => (a.days[0] < b.days[0] ? -1 : 1));

    if (!records.length) return '';

    const today = todayISO();

    // 正在经期内
    for (const r of records) {
      const i = r.days.indexOf(today);
      if (i >= 0) {
        const day = i + 1;
        const sym = r.symptoms[today];
        const pain = sym && (sym.cramps ?? 0) >= 2 ? '（还有痛经）' : '';
        return `💗 对方今天正处于经期第 ${day} 天${pain}，身体可能不太舒服，请温柔体贴一点，主动关心，提醒保暖、别吃凉的。`;
      }
    }

    // 预测临近（3 天内）或推迟（7 天内）
    const last = records[records.length - 1].days[0];
    const gaps: number[] = [];
    for (let i = 1; i < records.length; i++) {
      gaps.push(diffDaysISO(records[i - 1].days[0], records[i].days[0]));
    }
    const avgCycle = gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null;
    const cycle = regular ? cycleDays : (avgCycle ?? cycleDays);
    const nextStart = addDaysISO(last, cycle);
    const daysToNext = diffDaysISO(today, nextStart);

    if (daysToNext >= 0 && daysToNext <= 3) {
      return `💗 预测对方 ${daysToNext === 0 ? '今天' : `${daysToNext} 天后`} 可能来经期，提前关心一下，提醒保暖、备好热水。`;
    }
    if (daysToNext < 0 && daysToNext >= -7) {
      return `💗 对方经期好像推迟了 ${-daysToNext} 天，可以温柔地问候一下身体情况。`;
    }
    return '';
  } catch {
    return '';
  }
}

/** 待整理便签：会话开始时有「未分类」的 memo 时，注入清单让 AI 用 memo_organize 逐条整理。 */
function getDraftMemosNote(): string {
  const drafts = db
    .select()
    .from(ragDocuments)
    .all()
    .filter((d) => d.deletedAt == null && d.status === 'unfiled')
    .slice(0, 10);
  if (!drafts.length) return '';
  const lines = drafts
    .map((d) => `- [${d.id}] ${d.content.replace(/\s+/g, ' ').slice(0, 60)}`)
    .join('\n');
  return `【待整理备忘录】以下 ${drafts.length} 条未分类便签还没整理（暂无标题/分类/归属）。请用 memo_organize 工具逐条整理：起一个简短标题、归到合适的分类、判断这条信息属于谁（ownerSide me/partner）。整理完后即可，不要反复整理：\n${lines}`;
}

const CODE_NOTE =
  '你也能编程：可以读写工作区的文件、运行命令、查看 git。仅当用户明确要求查看或修改小蓝莓的代码时才调用这些工具（read_file/list_dir/search_files/git_status/git_diff 只读免确认；write_file/edit_file/run_command/git_commit 会请求用户确认）。';

function summarizeTool(toolName: string, args: Record<string, unknown>): string {
  const p = String(args.path ?? '');
  if (toolName === 'run_command') return `执行命令：${String(args.command ?? '').slice(0, 200)}`;
  if (toolName === 'write_file') return `写入文件：${p}`;
  if (toolName === 'edit_file') return `修改文件：${p}`;
  if (toolName === 'git_commit') return `git 提交：${String(args.message ?? '').slice(0, 120)}`;
  if (toolName === 'adjust_ui') return describeUiChange(args);
  return `调用工具：${toolName}`;
}

/** 把 adjust_ui 的白名单参数翻译成人话，让用户一眼看懂「他要改什么」再决定 */
function describeUiChange(args: Record<string, unknown>): string {
  const labels: string[] = [];
  if (args.theme === 'dark' || args.theme === 'light') labels.push(`主题→${args.theme === 'dark' ? '深色' : '浅色'}`);
  const accent: Record<string, string> = { blue: '蓝莓蓝', violet: '紫罗兰', rose: '玫瑰粉', teal: '薄荷绿', amber: '暖琥珀' };
  if (typeof args.accent === 'string' && accent[args.accent]) labels.push(`强调色→${accent[args.accent]}`);
  if (args.numFont === 'serif' || args.numFont === 'sans') labels.push(`字体→${args.numFont === 'serif' ? '衬线' : '无衬线'}`);
  const bubble: Record<string, string> = { classic: '经典', rose: '玫瑰', peach: '蜜桃', mint: '薄荷', lavender: '薰衣草' };
  if (typeof args.bubble === 'string' && bubble[args.bubble]) labels.push(`气泡→${bubble[args.bubble]}`);
  return `改界面：${labels.join('、') || '外观设置'}`;
}

/**
 * POST /api/chat/stream —— SSE 流式代理（阶段 1；阶段 9 支持联网工具循环）。
 * 逐事件透传 delta/tool_call/done/error；结束时按结果写 token_usage 一行。
 */
export async function chatRoutes(app: FastifyInstance): Promise<void> {
  // 链路健康看护：探活当前站子的上游模型服务（GET /models，5s 超时）。
  // 200 = { ok, model, ts }；上游不可达 503 = { ok:false, error:'channel_unreachable' }。Key 绝不下发。
  app.get('/chat/health', async (_req, reply) => {
    const station = resolveStation();
    const config = getAdapterConfig(station?.id);
    const model = (station ? firstModel(station) : undefined) || getModelConfig().model;
    // 手机中转模式：服务器探不到 /models 不代表聊天不可用，手机在线就算通了
    if (getSettingValue<boolean>('model.viaPhone', false) && phoneHub.isConnected()) {
      return { ok: true, model: model ?? null, viaPhone: true, ts: Date.now() };
    }
    const base = config.baseUrl?.replace(/\/+$/, '');
    if (!base) {
      reply.code(503).send({ ok: false, error: 'channel_unreachable', model: model ?? null, ts: Date.now() });
      return;
    }
    const headers: Record<string, string> = config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {};
    // 优先 /models（OpenAI 兼容的 baseUrl 通常已含 /v1）；个别服务不认时退到 /v1/models
    const candidates = [`${base}/models`, `${base}/v1/models`];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let reachable = false;
    try {
      for (const url of candidates) {
        try {
          const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
          if (res.ok) {
            reachable = true;
            break;
          }
        } catch {
          /* 该候选不通，试下一个 */
        }
      }
    } finally {
      clearTimeout(timer);
    }
    if (!reachable) {
      reply.code(503).send({ ok: false, error: 'channel_unreachable', model: model ?? null, ts: Date.now() });
      return;
    }
    return { ok: true, model: model ?? null, ts: Date.now() };
  });

  app.post('/chat/stream', async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as ChatStreamBody;
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const { model: defaultModel, temperature } = getModelConfig();
    const station = resolveStation(body.stationId);
    const model = body.model?.trim() || firstModel(station) || defaultModel;
    // 服务器连不上模型 API 时，勾了「通过手机网络请求模型」就把请求交给手机代发
    const viaPhone = getSettingValue<boolean>('model.viaPhone', false);
    const adapter = viaPhone
      ? phoneRelayAdapter(getAdapterConfig(station?.id))
      : openaiCompatibleAdapter(getAdapterConfig(station?.id));
    const research = body.research === true;
    const web = body.web === true || research;
    const ragOn = body.rag !== false;
    const documentBlock = (body.documents ?? [])
      .filter((d) => typeof d?.text === 'string' && d.text.trim())
      .slice(0, 3)
      .map((d) => {
        const name = String(d.name ?? '文件').slice(0, 120);
        const pages = d.pages ? `（${d.pages} ${d.kind === 'sheet' ? '个工作表' : '页'}）` : '';
        return `【文件：${name}${pages}】\n${String(d.text).slice(0, 60_000)}`;
      })
      .join('\n\n');
    /** 长短对话（2026-10-28）：实心爱心=长对话（工具 + Markdown，默认）；空心=短对话，像发消息一样 */
    const longChat = body.longChat !== false;
    const chatMode: ChatMode = normalizeChatMode(body.chatMode);
    const convId = body.conversationId ?? null;

    // 阶段 5/6：注入 system 提示词（全局 + 该模型）+ 长期记忆 + 最近摘要
    // 记忆按「用户最后一条消息」做关键词检索，而非无脑塞全部
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const query = typeof lastUser?.content === 'string' ? lastUser.content : '';
    const hasImage = Array.isArray(lastUser?.images) && (lastUser?.images?.length ?? 0) > 0;

    /**
     * ── 前置旁路（2026-10-19）─────────────────────────────────
     * 两件事**并行**做，互不依赖，也都不阻塞主模型超过各自的超时：
     *   ① 轻量情绪分析：最近 4 条（近 2 条 80% / 前 2 条 20%）→ 四维 delta → 状态机落库
     *      → 得到「此刻心绪 + 行为策略块」，随本轮 system prompt 注入；
     *   ② Ombre Brain 检索：拿用户当前输入捞 3 条记忆锚点，拼进 `[记忆回想]`。
     * 任何一步失败都只是少一段上下文，绝不拦下回复。
     */
    let emotionPre: PreAnalysisResult | null = null;
    /** 心潮「此刻」块（替代原来的 OB 记忆回想） */
    let xinchaoNow: XinchaoNow | null = null;
    /**
     * 只有**带会话**的请求才算「和 TA 的这一轮对话」。
     * 星空片单 / 听歌分析 / 批注 这些辅助功能也走 `/chat/stream`，但它们没有 conversationId，
     * 不该被注入白起的心绪策略，也不该累积全局情绪状态。
     */
    if (convId != null && query.trim()) {
      const recent: AnalyzerMessage[] = messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-4)
        .map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content : '' }));
      try {
        const [res, now] = await Promise.all([
          analyzeEmotionDelta(recent, { stationId: station?.id }),
          getXinchaoNow(),
        ]);
        xinchaoNow = now;
        emotionPre = applyPreAnalysis({
          userMessageId: body.userMessageId ?? null,
          userText: query,
          delta: res.delta,
          source: res.source,
          persist: true,
        });
      } catch (err) {
        console.error('情绪前置分析失败（不影响本轮回复）', err);
      }
    }

    // 图片识别：发截图时启用 save_courses 工具，并把当前课表喂给模型用于合并（replace 语义）
    const courseNote = hasImage
      ? (() => {
          const existing = db.select().from(courses).all().filter((c) => c.deletedAt == null);
          const summary = existing.length
            ? existing
                .map(
                  (c) =>
                    `- ${c.name} 周${c.day} 第${c.startPeriod}-${c.endPeriod}节 ${c.startWeek}-${c.endWeek}周${
                      c.parity !== 'all' ? (c.parity === 'odd' ? '单周' : '双周') : ''
                    }`,
                )
                .join('\n')
            : '（当前课表为空）';
          return `用户发来了一张截图。如果截图是课表，请识别出其中所有课程，调用 save_courses 工具保存（courses 传入识别出的完整课程列表，replace 语义）。day 取值 1=周一…7=周日；parity 取值 all/odd/even；节次按表格行、周次按列标题识别，缺省周次填 1-20 周。\n当前已有课程：\n${summary}`;
        })()
      : '';

    // 阶段 11：RAG 检索长期记忆 + Skill 上下文（rag !== false 时）
    const ragResults = ragOn
      ? await retrieveChunks(query, { topK: 5, minScore: 0.3, collectionId: body.collectionId ?? null })
      : [];
    const ragBlock = ragOn
      ? (() => {
          const parts: string[] = [];
          if (ragResults.length) {
            const lines = ragResults.map((r) => `- [${r.document.category}] ${r.chunk.content}`);
            parts.push(`【长期记忆检索结果】以下是从你的知识库里检索到的相关内容（可直接引用，若与当前话题无关则忽略）：\n${lines.join('\n')}`);
          }
          const skills = buildSkillContext(query);
          if (skills) parts.push(skills);
          parts.push(MEMO_NOTE, MEMO_RULES);
          return parts.join('\n\n');
        })()
      : '';

    const partnerStateNote = getPartnerStateNote(convId);
    const draftNote = ragOn ? getDraftMemosNote() : '';

    // 阶段 5.5：取本会话「本轮之前」的最后一条消息时间，算「距上次对话」间隔喂给时间感信号。
    // 此刻 DB 里最新的正是刚落库的本轮消息（用户消息 + streaming 占位），直接取最新会得到
    // gap≈0；所以以「本轮用户消息」为界，取它之前（createdAt 更早）的那条，并走索引查询。
    const lastMsg =
      convId != null
        ? (() => {
            const latestUser = db
              .select({ createdAt: messagesTable.createdAt })
              .from(messagesTable)
              .where(
                and(
                  eq(messagesTable.conversationId, convId),
                  eq(messagesTable.role, 'user'),
                  isNull(messagesTable.deletedAt),
                ),
              )
              .orderBy(desc(messagesTable.createdAt))
              .limit(1)
              .get();
            if (!latestUser) return undefined;
            return db
              .select({ createdAt: messagesTable.createdAt })
              .from(messagesTable)
              .where(
                and(
                  eq(messagesTable.conversationId, convId),
                  isNull(messagesTable.deletedAt),
                  lt(messagesTable.createdAt, latestUser.createdAt),
                ),
              )
              .orderBy(desc(messagesTable.createdAt))
              .limit(1)
              .get();
          })()
        : undefined;
    const lastMessageAt = lastMsg ? lastMsg.createdAt : null;

    // 世界书关键词扫描：最近 12 条消息（每条仍可按自己的 scanDepth 再截）
    // 剧目聊天时把该剧目独立聊天页的最近对白也并进来，关键词能跨页命中。
    const ticketId = body.ticketId?.trim() || null;
    const recentMessages = [
      ...(ticketId ? ticketRecentMessages(ticketId) : []),
      ...messages.map((m) => (typeof m.content === 'string' ? m.content : '')),
    ]
      .filter(Boolean)
      .slice(-12);

    const systemPrompt = [
      // 对白风格按请求走：同一个后端进程里，两个标签页可以各用一种口吻
      buildSystemPrompt(model, {
        lastMessageAt,
        chatStyle: body.chatStyle ? normalizeChatStyle(body.chatStyle) : undefined,
        recentMessages,
      }),
      // 剧目票设定块：只有剧目聊天页会传 ticketId，主聊天不受影响。
      // 它是 system 上下文的一部分，长期记忆（memories / memo 工具）仍走主 AI 那一套。
      ticketId ? ticketSystemBlock(ticketId) : '',
      chatModeBlock(chatMode),
      buildMemoryContext(query),
      // 心潮「此刻」块（没起心潮时是空串，零噪音；取代原来的 OB [记忆回想]）
      xinchaoNow ? formatXinchaoBlock(xinchaoNow) : '',
      ragBlock,
      buildSummaryContext(convId),
      CODE_NOTE,
      research ? RESEARCH_NOTE : '',
      documentBlock
        ? `【用户上传的文档资料】以下内容来自本轮附件，已按页/工作表分段。回答时优先使用这些内容；引用具体位置时写成「文件名 p.页码」或「文件名 · 工作表名」。找不到就明说没写，不要编。\n\n${documentBlock}`
        : '',
      web ? WEB_NOTE : '',
      longChat ? '' : SHORT_CHAT_NOTE,
      courseNote,
      partnerStateNote ? `【对方状态】${partnerStateNote}` : '',
      draftNote ? draftNote : '',
      // 时间戳说明：只在真的渲染时间戳时出现（避免提示词撒谎）
      convId != null && env.messageTimestamps
        ? '【消息时间戳】每条 user / assistant 消息开头的方括号里是那条消息的真实发送时间（CST）和距上一条的间隔，例如 [Tue 2026-08-11 17:32:10 CST · +9h 44m]。据此判断你们隔了多久、对方是不是在深夜或清晨说话；不要把时间戳原样复述给 TA。'
        : '',
      // 行为策略放最后：整轮里优先级最高、最近读到的一段行为规范
      emotionPre?.strategyBlock ?? '',
    ]
      .filter(Boolean)
      .join('\n\n');
    // 剧目聊天是长线小剧场：上下文只带最近 80 条，避免几百轮后请求无限膨胀/超时；
    // 更早的对白仍完整留在 ticket_messages 里，长期记忆由 memo 工具负责。
    const contextMessages = ticketId ? messages.slice(-80) : messages;
    const finalMessages: ChatMessage[] = systemPrompt
      ? [{ role: 'system', content: systemPrompt }, ...contextMessages]
      : contextMessages;
    /**
     * 时间戳 patch（2026-10-19）：**只在这一步**给消息加 `[时间 · 间隔]` 前缀。
     * - 存档（DB）里的 content 保持干净，永远不带前缀；
     * - 幂等：decorateMessages 会先剥旧前缀，重复请求也不会叠成 [时间][时间]；
     * - 只有带会话的真实聊天才加；星空/听歌等辅助调用不受影响。
     */
    const timedMessages =
      convId != null
        ? decorateMessages(finalMessages, { enabled: env.messageTimestamps })
        : finalMessages;

    if (messages.length === 0) {
      reply.code(400).send({ code: 'invalid_request', message: 'messages 不能为空' });
      return;
    }

    const started = now();
    const controller = new AbortController();
    let closed = false;
    // 客户端断开时才中止上游；正常 end 后 close 不算（writableEnded 已置 true）
    const onClose = () => {
      closed = true;
      if (!reply.raw.writableEnded) controller.abort();
    };

    // 接管 raw response 做 SSE
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.flushHeaders();

    reply.raw.on('close', onClose);

    // 背压写队列：raw.write 返回 false 时等 drain 再写，避免下游消费慢时内存积压
    let writeChain: Promise<void> = Promise.resolve();
    const write = (
      ev:
        | ChatEvent
        | { type: 'reasoning'; content: string }
        | { type: 'tool_call'; name: string; args?: Record<string, unknown> }
        | { type: 'needs_confirm'; confirmId: string; toolName: string; summary: string }
        | { type: 'memo_added'; id?: string; title: string; fromWho?: string; toWho?: string }
        | { type: 'incoming_call'; reason?: string }
        | { type: 'gift_sent'; gift: { giftId: string; giftType: string; title: string } }
        | { type: 'task_sent'; task: { taskId: string; title: string; note: string; dueAt: number } },
    ) => {
      const chunk = `data: ${JSON.stringify(ev)}\n\n`;
      writeChain = writeChain.then(async () => {
        if (closed) return;
        if (!reply.raw.write(chunk)) {
          await new Promise<void>((resolve) => {
            const onDrain = () => {
              reply.raw.off('close', onCloseEv);
              resolve();
            };
            const onCloseEv = () => {
              reply.raw.off('drain', onDrain);
              resolve();
            };
            reply.raw.once('drain', onDrain);
            reply.raw.once('close', onCloseEv);
          });
        }
      });
    };

    let status: 'success' | 'error' | 'aborted' = 'success';
    let usage: { input: number; output: number } | undefined;
    /** 本轮完整回复（后置归档要摘要，不能只拿最后一段 delta） */
    let replyText = '';

    try {
      // 长对话（默认）：编程工具常开；联网按 web；课表按是否带图；RAG 按 rag。
      // 短对话（longChat=false）：一颗工具都不挂，纯聊天。
      // 剧目聊天是角色扮演：只保留记忆工具，避免 run_command/write_file/来电等
      // 在戏里被误触发；主聊天和普通长对话仍使用完整工具集。
      const ticketMode = !!ticketId;
      const builtin = longChat
        ? listBuiltinTools().filter((t) => {
            if (ticketMode) return (t.name.startsWith('memo_') && ragOn) || t.name === 'invite_ticket';
            // 模型主动来电 / 送礼物不依赖「联网 / RAG / 带图」这些开关，长对话里始终可自主决定
            if (t.name === 'incoming_call') return true;
            if (t.name === 'invite_ticket') return true;
            if (t.name === 'send_gift') return true;
            if (t.name === 'assign_task') return true;
            if (t.name === 'save_courses') return hasImage;
            if (t.name.startsWith('memo_')) return ragOn;
            return web;
          })
        : [];
      const defs = longChat
        ? [...(ticketMode ? [] : listCodeTools().map(codeToolDef)), ...builtin.map(builtinToolDef)]
        : [];
      const resolveTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
        const code = getCodeTool(name);
        if (code) {
          if (code.requiresConfirm && !isAllowed('code', name)) {
            const req = requestConfirmation(name, summarizeTool(name, args));
            write({ type: 'needs_confirm', confirmId: req.id, toolName: name, summary: req.summary });
            const decision = await req.promise;
            if (decision === 'deny') return `用户拒绝了工具「${name}」的执行，请改用其它方式完成。`;
          }
          const codeStarted = now();
          try {
            const result = await code.execute(args);
            logToolCall({
              kind: 'code',
              toolName: name,
              args,
              result,
              status: 'success',
              latencyMs: now() - codeStarted,
              conversationId: convId,
            });
            return result;
          } catch (err) {
            const msg = (err as Error).message;
            logToolCall({
              kind: 'code',
              toolName: name,
              args,
              result: msg,
              status: 'error',
              latencyMs: now() - codeStarted,
              conversationId: convId,
            });
            return `工具执行出错：${msg}`;
          }
        }

        const hit = listBuiltinTools().find((b) => b.name === name);
        if (!hit) return `未知工具：${name}`;

        // 改界面这类「动到用户当前观感」的工具：先弹确认条，用户点了才真正写入。
        // 复用现有的 needs_confirm 管道，前端无需新组件；超时/拒绝则不执行。
        if (name === 'adjust_ui' && !isAllowed('builtin', name)) {
          const req = requestConfirmation(name, summarizeTool(name, args));
          write({ type: 'needs_confirm', confirmId: req.id, toolName: name, summary: req.summary });
          const decision = await req.promise;
          if (decision === 'deny') return '你拒绝了这次界面调整，外观保持不变。';
        }

        const r = await runTool({ kind: 'builtin', name, arguments: args, conversationId: convId });
        if (r.status === 'ok') {
          if (name === 'incoming_call') {
            // 模型自己决定要打：把意图推给前端弹来电卡片，不做任何定时 / 重试
            const callReason = String(args.reason ?? '').trim().slice(0, 80) || undefined;
            write({ type: 'incoming_call', reason: callReason });
            // 手机系统通知：切到后台 / 锁屏也能弹
            void sendPush({
              title: '小蓝莓来电',
              body: callReason || '他想跟你说说话',
              url: '/chat?incoming=1',
              tag: 'incoming',
            });
          }
          if (name === 'send_gift') {
            // 模型送了礼物：把刚落库的这件推给前端挂礼物卡（礼物本体已在工具里落 gifts 表）
            const g = db.select().from(gifts).orderBy(desc(gifts.createdAt)).limit(1).all()[0];
            if (g) {
              write({
                type: 'gift_sent',
                gift: { giftId: g.id, giftType: String(g.giftType ?? 'object'), title: g.title },
              });
              void sendPush({
                title: '收到一份礼物',
                body: g.title || '他给你准备了一个小惊喜',
                url: '/gifts',
                tag: 'gift',
              });
            }
          }
          if (name === 'assign_task') {
            // 模型布置了小任务：把刚落库的这条推给前端挂任务卡（灵动岛由前端 tasksStore 驱动）
            const t = db.select().from(tasks).orderBy(desc(tasks.createdAt)).limit(1).all()[0];
            if (t) {
              write({
                type: 'task_sent',
                task: { taskId: t.id, title: t.title, note: t.note, dueAt: t.dueAt },
              });
              void sendPush({
                title: '他布置了一个小任务',
                body: t.title || '去看看灵动岛',
                url: '/chat',
                tag: 'task',
              });
            }
          }
          if (name === 'memo_add') {
            // 通知前端「已记入备忘录」，带最新 agent 备忘录 id 供跳转高亮
            const title = String(args.title ?? '').trim();
            const row = db
              .select()
              .from(ragDocuments)
              .all()
              .filter((d) => d.deletedAt == null && d.authorType === 'agent')
              .sort((a, b) => b.updatedAt - a.updatedAt)[0];
            write({
              type: 'memo_added',
              id: row?.id,
              title: title || row?.title || '(无标题)',
              fromWho: row?.fromWho ?? undefined,
              toWho: row?.toWho ?? undefined,
            });
          }
          return r.result;
        }
        if (r.status === 'needs_confirm') return `工具「${name}」需要用户确认，已跳过。`;
        return `工具执行失败：${r.message}`;
      };

      const result = await runAgentLoop({
        adapter,
        model,
        messages: timedMessages,
        tools: defs,
        resolveTool,
        temperature,
        signal: controller.signal,
        handlers: {
          onDelta: (text) => {
            replyText += text;
            write({ type: 'delta', content: text });
          },
          onReasoning: (text) => write({ type: 'reasoning', content: text }),
          onToolCall: (tc) => {
            const name = tc.function?.name ?? '';
            const rawArgs = (tc.function as { arguments?: unknown } | undefined)?.arguments;
            let args: Record<string, unknown> | undefined;
            if (typeof rawArgs === 'string') {
              try {
                args = JSON.parse(rawArgs);
              } catch {
                args = undefined;
              }
            } else if (rawArgs && typeof rawArgs === 'object') {
              args = rawArgs as Record<string, unknown>;
            }
            write({ type: 'tool_call', name, args });
          },
          onError: (message) => {
            status = 'error';
            write({ type: 'error', code: 'server_error', message });
          },
        },
      });
      usage = result.usage;
    } catch (err) {
      status = 'error';
      write({ type: 'error', code: 'server_error', message: (err as Error).message });
    }

    reply.raw.off('close', onClose);
    if (controller.signal.aborted) status = 'aborted';

    const input = usage?.input ?? 0;
    const output = usage?.output ?? 0;

    try {
      db.insert(tokenUsage)
        .values({
          id: newId(),
          timestamp: now(),
          conversationId: convId,
          messageId: null,
          featureType: 'chat',
          model,
          stationId: station?.id ?? null,
          tokenInput: input,
          tokenOutput: output,
          tokenTotal: input + output,
          latencyMs: now() - started,
          status,
          createdAt: now(),
          updatedAt: now(),
        })
        .run();
    } catch {
      // token 落库失败不阻断流式响应
    }

    await writeChain;
    reply.raw.end();

    /**
     * ── 后置写回（2026-10-20）──────────────────────────────────
     * 前端在上一行已经收完整个流；这里**不 await**，心潮慢/挂都不影响界面。
     * 取代原来的 OB 记忆专线归档：心潮按 `她说：… 他回：…` 自己判互动类型、推驱力。
     */
    if (convId && replyText.trim()) {
      void postXinchaoEvent({
        exchange: `她说：${query.slice(0, 800)} 他回：${replyText.slice(0, 1600)}`,
        recent: replyText.slice(0, 600),
        sessionId: convId,
        eventId: body.userMessageId ?? null,
      });
    }
  });
}
