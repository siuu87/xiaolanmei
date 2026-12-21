import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { phoneRelayAdapter } from '../adapters/phoneRelay.js';
import { phoneHub } from '../phoneControl/hub.js';
import type { ChatEvent, ChatMessage } from '../adapters/types.js';
import { and, desc, eq, isNull, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { tokenUsage, courses, ragDocuments, periodRecords, messages as messagesTable, gifts, tasks, conversations, ragCollections } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { buildSystemPrompt, injectDepthWorldbook } from './prompts.js';
import { chatModeBlock, normalizeChatMode, normalizeChatStyle, type ChatMode } from '../persona/chatStyle.js';
import { FOCUS_NOTE, WORK_TASK_NOTE } from '../persona/focusMode.js';
import { buildMemoryContext } from './memories.js';
import { buildSummaryContext } from './summaries.js';
import { getModelConfig, getAdapterConfig, resolveStation, firstModel } from './stations.js';
import { runAgentLoop } from '../agent/loop.js';
import { listCodeTools, getCodeTool, codeToolDef } from '../agent/codeTools.js';
import { listBuiltinTools, builtinToolDef } from '../tools/registry.js';
import { runTool, getToolMode, logToolCall } from '../services/toolRunner.js';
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
import { buildWorkThreadContext } from '../services/workRunner.js';
import { ticketRecentMessages, ticketSystemBlock } from './tickets.js';
import { ensureTicketRollup, formatTicketRollupBlock } from '../services/ticketRollup.js';
import { liveTicket, pendingInvitationBlock } from '../services/ticketFlow.js';
import {
  generateTheaterFromCommand,
  isTheaterCommand,
  recentMainChat,
  recentTicketChat,
  type TheaterHistoryItem,
} from '../services/theaterFlow.js';
import type { BuiltinTool } from '../tools/registry.js';

export interface BuiltinToolFilterOpts {
  /** 剧目聊天（传了 ticketId）：角色扮演场景，只放行记忆工具与船票三件套 */
  ticketMode: boolean;
  ragOn: boolean;
  hasImage: boolean;
  web: boolean;
}

/**
 * 长对话里模型能看到哪些内置工具（2026-12-16 抽出成纯函数，便于单测实际可见性）。
 * - ticketMode：只保留 memo_*（按 ragOn）与船票三件套 invite_ticket / revise_invitation / withdraw_invitation；
 * - 普通长对话：来电/送礼物/派任务/三件套/读工具（read_todos / read_schedule / read_diaries / read_projects）
 *   以及开源汇总的 open_source_add / open_source_refresh 常开；
 *   save_courses 看是否带图；memo_* 看 ragOn；其余看 web。
 */
export function filterBuiltinTools(tools: BuiltinTool[], opts: BuiltinToolFilterOpts): BuiltinTool[] {
  const { ticketMode, ragOn, hasImage, web } = opts;
  const invitationTools = new Set(['invite_ticket', 'revise_invitation', 'withdraw_invitation']);
  // M8（2026-12-19）：只读工具（待办 / 课表 / 日记 / 项目）在普通长对话里常开；剧目聊天不放行
  const readTools = new Set(['read_todos', 'read_schedule', 'read_diaries', 'read_projects']);
  return tools.filter((t) => {
    if (ticketMode) {
      return (t.name.startsWith('memo_') && ragOn) || invitationTools.has(t.name);
    }
    // 模型主动来电 / 送礼物不依赖「联网 / RAG / 带图」这些开关，长对话里始终可自主决定
    if (t.name === 'incoming_call') return true;
    // 2026-12-20：开源汇总（工作台 → 开源）的添加/检查工具常开，不依赖「联网」开关——
    // 用户从电脑或手机上让 AI 直接加 GitHub 项目，都要能进汇总。
    if (t.name === 'open_source_add' || t.name === 'open_source_refresh') return true;
    if (invitationTools.has(t.name)) return true;
    if (t.name === 'send_gift') return true;
    if (t.name === 'assign_task') return true;
    if (readTools.has(t.name)) return true;
    // M6（2026-12-19）：任务卡 / 产出物工具在普通长对话里常开（不依赖 web/rag/hasImage）
    if (t.name === 'task_create' || t.name === 'task_step' || t.name === 'task_finish' || t.name === 'artifact_save') {
      return true;
    }
    if (t.name === 'save_courses') return hasImage;
    if (t.name.startsWith('memo_')) return ragOn;
    return web;
  });
}

/**
 * 夜航船 v4（2026-12-17）：`$暂停…` 小剧场指令的历史对话。
 * - 剧目聊天（ticketId）：ticket_messages 最近 16 条 + 请求体里的新消息（去重）；
 * - 普通聊天：messages 表里当前会话最近 18 条 + 请求体里的新消息（去重）。
 * 当前这条 `$` 指令本身不放进历史（后续会作为指令单独拼在末尾）。
 */
function buildTheaterHistory(
  ticketId: string | null,
  convId: string | null,
  messages: ChatMessage[],
  query: string,
): TheaterHistoryItem[] {
  const base = ticketId ? recentTicketChat(ticketId, 16) : recentMainChat(convId, 18);
  const out: TheaterHistoryItem[] = [...base];
  const seen = new Set(out.map((m) => `${m.role}\u0000${m.content}`));
  const q = query.trim();
  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const content = typeof m.content === 'string' ? m.content : '';
    if (!content.trim()) continue;
    if (m.role === 'user' && content.trim() === q) continue;
    const key = `${m.role}\u0000${content}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ role: m.role, content });
  }
  return out.slice(-16);
}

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
  /**
   * M5（2026-12-18）：专注模式。`true` 时 systemPrompt 在 chatModeBlock 之后追加 FOCUS_NOTE；
   * 是否挂工具仍由 longChat 决定（前端进入专注时会把 longChat 一起置 true）。
   */
  focus?: boolean;
  /** 项目/知识库：只在这个 collection 里做 RAG 检索 */
  collectionId?: string | null;
  /** 深度研究：强制联网，多步搜索 + 读正文 + 引用报告 */
  research?: boolean;
  /** 本轮附带的文档（原文 + 页码/工作表） */
  documents?: { name?: string; text?: string; pages?: number; kind?: string }[];
  /** 剧目票聊天页：把该票的设定 + 选中的世界书注入 system，长期记忆仍与主 AI 共用 */
  ticketId?: string | null;
  /**
   * M1（2026-12-17）：`'continue'` = 「继续写」——允许 messages 末条是 assistant，
   * 并在 systemPrompt 末尾追加「紧接上一条助手回复往下写」硬指令；其它值/不传 = 普通请求，行为不变。
   */
  intent?: 'continue';
  /**
   * R9（2026-12-21）：当前可用的表情包名字（内置 emoji + 自定义贴图 name）。
   * 前端只在主聊/票聊都传；未传或为空时 system 里不出现【表情包】块（零噪音）。
   */
  stickerNames?: string[];
}

/** M1（2026-12-17）：POST /chat/draft（「帮我写一句」代笔）请求体 */
interface ChatDraftBody {
  messages?: ChatMessage[];
  model?: string;
  stationId?: string;
  chatMode?: string;
  chatStyle?: string;
  /** M4（2026-12-18）：票聊页代笔 —— 传了就把该票的设定/人格块注入 system，与 /chat/stream 票聊一致 */
  ticketId?: string;
}

const WEB_NOTE =
  '如果用户的问题需要最新的信息、事实核查或读取某个链接，请使用 web_search 或 web_fetch 工具联网获取，再基于结果作答；否则直接回答，不要调用工具。';

const MEMO_NOTE =
  '你拥有长期记忆能力。对话中出现重要信息（偏好、约定、计划、经历、重要个人信息等）时，主动调用 memo_add 工具写入共享备忘录。检索到的相关知识会自动注入到对话上下文中。';

/**
 * M1（2026-12-17）：「继续写」硬指令。只在这轮请求带 `intent: 'continue'` 时追加到 systemPrompt 末尾；
 * 普通请求绝不会出现。
 */
const CONTINUE_NOTE =
  '【继续写】用户点了继续。请紧接上一条助手回复最后一句往下写：保持同一人称、语气、场景与节奏，不要重复已写内容，不要重新开头，不要复述前文，不要加“好的/继续”之类的过渡。直接续写。';

/** M1（2026-12-17）：「帮我写一句」代笔系统提示（非流式；不写库、不调工具、不触发情绪/记忆） */
const DRAFT_SYSTEM_PROMPT =
  '用户在聊天输入框里准备打字，请你替用户写下一句要发给对方的话。要求：1–2 句、口语、贴合最近对话和对方语气；只输出要发的话本身，不要引号、不要解释、不要旁白、不要 Markdown。';

/** 代笔输出清洗：去代码围栏 / 首尾引号 / 「我：」这类前缀，限长 500 字 */
function cleanDraftText(raw: string): string {
  let s = raw
    .replace(/```[a-zA-Z]*\n?/g, '')
    .replace(/```/g, '')
    .trim();
  s = s.replace(/^(?:我|回复|回答|建议回复|代笔|可以这样回)[：:]\s*/, '').trim();
  s = s
    .replace(/^["“”'‘’「」『』]+/, '')
    .replace(/["“”'‘’「」『』]+$/, '')
    .trim();
  if (s.length > 500) s = s.slice(0, 500).trim();
  return s;
}

/**
 * R9（2026-12-21）：表情包提示词块。只有前端真的传了可用表情名才出现；
 * 名字顺序保持前端传入顺序（内置 emoji 在前、自定义贴图在后），去掉空/重复/换行。
 */
export function buildStickerPromptBlock(names: string[]): string {
  const list: string[] = [];
  for (const raw of Array.isArray(names) ? names : []) {
    const n = String(raw ?? '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/[\[\]]/g, '')
      .trim();
    if (n && !list.includes(n)) list.push(n);
    if (list.length >= 60) break;
  }
  if (!list.length) return '';
  return `【表情包】除了文字，你也可以在合适的时候发一张表情包（像微信里单独弹出的贴图）。
可用名字：${list.join('、')}。
规则：1) 只在气氛合适时发（撒娇/开心/无语/害羞/晚安/想逗对方…），不是每轮都发；2) 一次回复最多一张；3) 用 \`[表情:名字]\` 写出来，名字必须原样照抄上面的可用名字；4) 不要用表情标记代替文字，文字照常写；5) 不要解释这个标记。`;
}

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

  /**
   * M1（2026-12-17）：POST /api/chat/draft —— 「帮我写一句」非流式代笔。
   * body：{ messages, model?, stationId?, chatMode?, chatStyle? } → 200 { text }；失败 4xx/5xx { error, message }。
   * 只用最近上下文调一次模型：**不写库**（不写消息 / token_usage / 记忆）、不调工具、不触发情绪/摘要。
   */
  app.post('/chat/draft', async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as ChatDraftBody;
    // M4（2026-12-18）：票聊页代笔 —— ticketId 必须是仍存在的票，否则 404「票不存在」；不传则完全走 M1 行为。
    const ticketId = typeof body.ticketId === 'string' && body.ticketId.trim() ? body.ticketId.trim() : null;
    if (ticketId && !liveTicket(ticketId)) {
      const msg = '票不存在';
      reply.code(404).send({ error: msg, message: msg });
      return;
    }
    const items = Array.isArray(body.messages) ? body.messages : [];
    const transcript = items
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
      .map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: typeof m.content === 'string' ? m.content.trim() : '',
      }))
      .filter((m) => m.content)
      .slice(-10);
    if (!transcript.length) {
      const msg = 'messages 不能为空';
      reply.code(400).send({ error: msg, message: msg });
      return;
    }

    const { model: defaultModel } = getModelConfig();
    const station = resolveStation(body.stationId);
    const model = body.model?.trim() || firstModel(station) || defaultModel;
    const viaPhone = getSettingValue<boolean>('model.viaPhone', false);
    const adapter = viaPhone
      ? phoneRelayAdapter(getAdapterConfig(station?.id))
      : openaiCompatibleAdapter(getAdapterConfig(station?.id));

    // 角色映射：user = 「我」（要发言的一方），assistant = 对方。只喂最近 10 条，单条截 1500 字。
    const context = transcript
      .map((m) => `${m.role === 'user' ? '我' : '对方'}：${m.content.slice(0, 1500)}`)
      .join('\n');
    // chatMode / chatStyle 只做轻量语气提示（不改变「只输出一句话本身」的要求）
    const draftHint =
      body.chatMode === 'intimate'
        ? '这条可以稍长一点（2–3 句），亲密细腻一些。'
        : body.chatMode === 'daily'
          ? '日常轻快，1–2 句就好。'
          : '';
    const styleHint = body.chatStyle === 'fragmented' ? '可以像发微信一样拆成短句或两行。' : '';
    // 票聊上下文：与 /chat/stream 的票聊人格块一致（【当前剧目】/ 参演人 / 角色身份 / 回复格式）；
    // 放在 DRAFT_SYSTEM_PROMPT 之后，保证「替用户写下一句」仍是 system 首段（M1 测试按此识别代笔请求）。
    const ticketBlock = ticketId ? ticketSystemBlock(ticketId) : '';
    const system = [DRAFT_SYSTEM_PROMPT, ticketBlock, draftHint, styleHint].filter(Boolean).join('\n');

    try {
      const res = await adapter.complete(
        {
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: `【最近对话】\n${context}\n\n请替「我」写下一句要发给对方的话。` },
          ],
          temperature: 0.7,
          maxTokens: 300,
        },
        { signal: AbortSignal.timeout(30_000) },
      );
      const text = cleanDraftText(res.content ?? '');
      if (!text) {
        const msg = '模型没回上来，再点一次试试';
        reply.code(502).send({ error: msg, message: msg });
        return;
      }
      reply.send({ text });
    } catch (err) {
      console.warn('代笔生成失败：', (err as Error).message);
      const msg = '模型没回上来，再点一次试试';
      reply.code(502).send({ error: msg, message: msg });
    }
  });

  // 路由级 bodyLimit：发图（dataUrl base64）与文件正文（【文件】注入）都会让请求体远超 Fastify 默认 1MB。
  // 8MB 图片 base64≈10.7MB + 多张图 + 文档正文，40MB 足够；超限会回 413，由前端提示"图片/文件太大"。
  app.post('/chat/stream', { bodyLimit: 40 * 1024 * 1024 }, async (req: FastifyRequest, reply: FastifyReply) => {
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
    const focusMode = body.focus === true;
    const chatMode: ChatMode = normalizeChatMode(body.chatMode);
    const convId = body.conversationId ?? null;

    // 阶段 5/6：注入 system 提示词（全局 + 该模型）+ 长期记忆 + 最近摘要
    // 记忆按「用户最后一条消息」做关键词检索，而非无脑塞全部
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const query = typeof lastUser?.content === 'string' ? lastUser.content : '';
    const hasImage = Array.isArray(lastUser?.images) && (lastUser?.images?.length ?? 0) > 0;
    // 剧目票聊天页：把该票的设定 + 选中的世界书注入 system，长期记忆仍与主 AI 共用。
    // （2026-12-17 提前到这里：下面的 `$暂停…` 小剧场旁路也要用它。）
    const ticketId = body.ticketId?.trim() || null;
    // M1（2026-12-17）：「继续写」——只对这个 intent 生效；其它值一律按普通请求处理。
    const intent = body.intent === 'continue' ? 'continue' : null;
    // R9（2026-12-21）：可用表情包名字（内置 emoji + 自定义贴图）。没传就整块不出现。
    const stickerNames = Array.isArray(body.stickerNames)
      ? [...new Set(body.stickerNames.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean))].slice(0, 60)
      : [];
    const stickerBlock = buildStickerPromptBlock(stickerNames);

    // M6（2026-12-19）：把 collectionId 当作「当前项目」。
    // - 传了 collectionId：projectId = collectionId；读该 collection 的 instructions（未删才生效）；
    //   若会话存在且其 project_id 为空/不同 → 更新 conversations.project_id = collectionId；
    // - 没传：projectId = 该会话已存的 project_id（不覆盖、不报错）。
    const collectionId =
      typeof body.collectionId === 'string' && body.collectionId.trim() ? body.collectionId.trim() : null;
    const existingConv =
      convId != null
        ? db
            .select({ id: conversations.id, projectId: conversations.projectId })
            .from(conversations)
            .where(eq(conversations.id, convId))
            .get()
        : undefined;
    let projectId: string | null = existingConv?.projectId ?? null;
    let projectInstructions = '';
    if (collectionId) {
      const col = db
        .select({ instructions: ragCollections.instructions, deletedAt: ragCollections.deletedAt })
        .from(ragCollections)
        .where(eq(ragCollections.id, collectionId))
        .get();
      // 只有 collection 真实存在（未删）才把它当当前项目；不存在则回退到会话已存的 project_id（不覆盖、不报错）
      if (col && col.deletedAt == null) {
        projectId = collectionId;
        projectInstructions = (col.instructions ?? '').trim();
        if (existingConv && existingConv.projectId !== collectionId) {
          db.update(conversations).set({ projectId: collectionId }).where(eq(conversations.id, existingConv.id)).run();
        }
      }
    }

    /**
     * ── 夜航船 v4（2026-12-17）：`$暂停…` 小剧场指令旁路 ─────────────────
     * 非流式生成一段完整小剧场 → 落一张 side 票 + 一条 source='theater' 的长期记忆
     * → 再用 SSE 推一句短话 + 票卡（正文只存票里，不进聊天气泡/消息表）。
     * 不调聊天模型、不跑工具、不写情绪/心潮，也不写 token_usage。
     * 失败只回一句失败文案，不建票、不写记忆；客户端断开时中止上游生成。
     * 注：「继续写」不走旁路（哪怕上一条 user 恰好是 `$` 指令，也要续写助手回复）。
     */
    if (intent !== 'continue' && isTheaterCommand(query)) {
      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      reply.raw.flushHeaders();
      let theaterClosed = false;
      const theaterController = new AbortController();
      reply.raw.on('close', () => {
        theaterClosed = true;
        if (!reply.raw.writableEnded) theaterController.abort();
      });
      const sse = (ev: Record<string, unknown>) => {
        if (theaterClosed || reply.raw.writableEnded) return;
        reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
      };
      try {
        const history = buildTheaterHistory(ticketId, convId, messages, query);
        const result = await generateTheaterFromCommand({
          command: query,
          history,
          ticketId,
          chatId: convId,
          sourceTicket: ticketId ? liveTicket(ticketId) : null,
          signal: theaterController.signal,
        });
        // 契约（v4）：正文只存在船票里，不进聊天气泡；SSE 只发一句短话 + 票卡事件。
        sse({ type: 'delta', content: '写完了。不用回我，点开看就行。' });
        sse({ type: 'ticket_sent', ticket: result.card });
      } catch (err) {
        console.warn('小剧场生成失败（不建票）：', (err as Error).message);
        if (!theaterClosed) sse({ type: 'delta', content: '这段没写成（模型没回上来），再发一次试试。' });
      } finally {
        if (!theaterClosed && !reply.raw.writableEnded) reply.raw.end();
      }
      return;
    }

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
      ? await retrieveChunks(query, { topK: 5, minScore: 0.3, collectionId })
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
    const recentMessages = [
      ...(ticketId ? ticketRecentMessages(ticketId) : []),
      ...messages.map((m) => (typeof m.content === 'string' ? m.content : '')),
    ]
      .filter(Boolean)
      .slice(-12);

    // M9（2026-12-19，B4）：票聊滚动前情提要。
    // 最近 80 条原文之外、更早的剧情压缩成一段摘要（缓存于 ticket_rollups）；这里补全/重建缓存，
    // 失败只 warn 不挡聊天（ensureTicketRollup 内部兜底返回 null，绝不写票面任何字段）。
    const rollup = ticketId ? await ensureTicketRollup(ticketId).catch(() => null) : null;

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
      // M9（2026-12-19，B4）：较早剧情的滚动摘要（最近 80 条原文之外的前情）；无摘要时为空串，零噪音。
      rollup?.summary ? formatTicketRollupBlock(rollup.summary) : '',
      // 夜航船船票块（2026-12-16）：不管在剧目聊天还是普通聊天，只要有一张待回应的
      // 船票就告诉模型它的内容与处理方式（revise_invitation / withdraw_invitation）。
      // 没有 pending 时是空串，零噪音。
      pendingInvitationBlock(),
      chatModeBlock(chatMode),
      // M5（2026-12-18）：专注模式提示词（只在 body.focus===true 时出现，按请求级生效）
      focusMode ? FOCUS_NOTE : '',
      // M6（2026-12-19）：专注模式下追加任务卡提示（在 FOCUS_NOTE 之后）
      focusMode ? WORK_TASK_NOTE : '',
      buildMemoryContext(query),
      // M10（2026-12-19）：后台工作线程要点回流（最近 3 条 done 线程；无则空串，零噪音）
      buildWorkThreadContext(),
      // 心潮「此刻」块（没起心潮时是空串，零噪音；取代原来的 OB [记忆回想]）
      xinchaoNow ? formatXinchaoBlock(xinchaoNow) : '',
      // M6（2026-12-19）：当前项目指令（collection.instructions 非空时），放在 ragBlock 之前
      projectInstructions ? `【项目指令】\n${projectInstructions}` : '',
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
      // R9（2026-12-21）：表情包提示（只有前端传了可用名字才出现；放行为策略之前）
      stickerBlock,
      // 行为策略放最后：整轮里优先级最高、最近读到的一段行为规范
      emotionPre?.strategyBlock ?? '',
      // M1（2026-12-17）：「继续写」硬指令只在本轮追加，放在 systemPrompt 最末尾；普通请求为空串。
      intent === 'continue' ? CONTINUE_NOTE : '',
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
    /**
     * R9（2026-12-21）：世界书 @深度 注入。
     * 在时间戳 patch 之后、真正发给模型之前，把 injectAt='depth' 且命中的条目按 depth
     * 插进上下文消息里（不改库、不改 system、不给注入消息加时间戳）。
     * depth 相对「上下文消息条数」：主聊=全部；票聊=最近 80 条（system 前缀不算）。
     */
    const modelMessages = injectDepthWorldbook(timedMessages, model, recentMessages, contextMessages.length);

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
        ? filterBuiltinTools(listBuiltinTools(), { ticketMode, ragOn, hasImage, web }).filter(
            // M5：off 的工具不暴露给模型（权限判断按当前 tool.permissions / 旧 allowList / 默认档）
            (t) => getToolMode('builtin', t.name, undefined, !!t.requiresConfirm) !== 'off',
          )
        : [];
      const defs = longChat
        ? [
            ...(ticketMode
              ? []
              : listCodeTools()
                  .filter(
                    (t) => getToolMode('code', t.name, undefined, !!t.requiresConfirm) !== 'off',
                  )
                  .map(codeToolDef)),
            ...builtin.map(builtinToolDef),
          ]
        : [];
      const resolveTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
        const code = getCodeTool(name);
        if (code) {
          // M5：code 工具按权限三档执行（off 拒绝 / ask 走确认流 / auto 直接执行）
          const mode = getToolMode('code', name, undefined, !!code.requiresConfirm);
          if (mode === 'off') return `工具「${name}」已被关闭，请改用其它方式完成。`;
          if (mode === 'ask') {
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

        // M5：内置工具按权限三档执行（含 adjust_ui —— 默认 requiresConfirm → ask，设 auto 则直接执行）。
        // ask：先弹确认条（复用 needs_confirm 管道），用户点了才真正执行；超时/拒绝则不执行。
        const mode = getToolMode('builtin', name, undefined, !!hit.requiresConfirm);
        if (mode === 'off') return `工具「${name}」已被关闭，请改用其它方式完成。`;
        if (mode === 'ask') {
          const req = requestConfirmation(name, summarizeTool(name, args));
          write({ type: 'needs_confirm', confirmId: req.id, toolName: name, summary: req.summary });
          const decision = await req.promise;
          if (decision === 'deny') {
            return name === 'adjust_ui'
              ? '你拒绝了这次界面调整，外观保持不变。'
              : `用户拒绝了工具「${name}」的执行，请改用其它方式完成。`;
          }
        }

        const r = await runTool({
          kind: 'builtin',
          name,
          arguments: args,
          conversationId: convId,
          ticketId,
          projectId,
          // 确认已在上面按 getToolMode 处理过；这里显式告知 runTool 不再重复拦 ask
          confirm: true,
        });
        if (r.status === 'ok') {
          // M8（2026-12-19）：主动纪律被拒时工具返回「未执行：<原因>」——此时不写 SSE、不推送、
          // 也不去查 gifts/tasks 最新一行（被拒的尝试没有落库）。只有真正执行才发事件。
          const executed = !r.result.startsWith('未执行：');
          if (executed && name === 'incoming_call') {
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
          if (executed && name === 'send_gift') {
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
          if (executed && name === 'assign_task') {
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
        if (r.status === 'disabled') return `工具「${name}」已被关闭，请改用其它方式完成。`;
        if (r.status === 'needs_confirm') return `工具「${name}」需要用户确认，已跳过。`;
        return `工具执行失败：${r.message}`;
      };

      const result = await runAgentLoop({
        adapter,
        model,
        messages: modelMessages,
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
