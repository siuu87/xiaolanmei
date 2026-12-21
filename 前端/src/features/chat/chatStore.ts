import { create } from 'zustand';
import * as api from '@/lib/api/conversations';
import type { CallDirection } from '@/lib/api/calls';
import type { TicketCard } from '@/lib/api/tickets';

export type MessageStatus = 'streaming' | 'done' | 'error';

/** 发图附件（阶段 7）：url 持久化（后端 /api/files），dataUrl 仅内存用于发给模型 */
export interface ChatImage {
  url: string;
  dataUrl?: string;
  name?: string;
  mime?: string;
}

/**
 * 语音消息时长（毫秒）。参考图里语音气泡要显示 mm:ss，
 * 但后端只存 meta JSON，所以和 images/sticker/reasoning 一样走 meta 往返。
 */
export interface ChatQuote {
  /** 引用卡里的那行斜体标题（参考图里是「Inside」） */
  label: string;
}

/** 通话记录卡：接听 / 拒接 / 未接来电（已回拨） */
export type CallRecordState = 'answered' | 'declined' | 'missed';

export interface ChatCall {
  kind: 'voice' | 'video';
  state: CallRecordState;
  /** 已接通时的通话时长（秒） */
  seconds?: number;
  /** outgoing 我打过去 / incoming 他打过来；老数据可能缺失 */
  direction?: CallDirection;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  parentId: string | null; // 树形链（null = 根）
  status?: MessageStatus;
  images?: ChatImage[];
  sticker?: string; // 表情包贴图（emoji key；content 同步存 emoji 供模型理解）
  /**
   * R9 助手回复里的表情包贴图（0–2 个 key：内置=emoji，自定义=贴图 url）。
   * 与 `sticker`（用户发的贴图消息）区分：这里挂在一条文字回复的末尾作为追加贴图气泡。
   */
  stickers?: string[];
  reasoning?: string; // 思考链：模型的推理内容（阶段 12），仅展示不回传模型
  createdAt?: number; // 发送时间戳（气泡上方时间戳）
  /**
   * 发送/生成时所在的对话模式（2026-12-20 需求：私密⇄日常只影响之后的新消息）。
   * 每条消息按自己的模式渲染；旧数据无此字段 → 固定按 daily 处理（不随当前全局模式变）。
   */
  chatMode?: 'daily' | 'intimate';
  /** 可折叠引用卡（参考图的 ❝ + 竖线 + 标题 + 折叠箭头） */
  quote?: ChatQuote;
  /** 内心独白注解：气泡下方那行灰色斜体小字（参考图的「写了内心」） */
  inner?: string;
  /** 语音消息时长（毫秒）；有值就渲染成「▶ 波形 mm:ss ⤓」气泡 */
  voiceMs?: number;
  /** 真实语音文件地址（2026-12-20 双向语音：用户录音 /api/voice/files/v-….wav，或助手 TTS /api/voice/files/<hash>.mp3）；旧数据没有时走估算时钟 */
  voiceUrl?: string;
  /** 通话记录卡；有值就渲染成卡片而不是气泡 */
  call?: ChatCall;
  /** 礼物卡（2026-11-18）：在聊天里送出的礼物；有值渲染成礼物卡而不是气泡 */
  gift?: ChatGift;
  /** 任务卡（2026-11-18 三十五改）：AI 布置的限时小任务；有值渲染成任务卡而不是气泡 */
  task?: ChatTask;
  /** 船票卡（夜航船 v4）：AI 在聊天里递来的小剧场/对戏票；挂在这条回复的 meta.ticket 上 */
  ticket?: TicketCard;
}

/** 聊天礼物卡里的礼物引用：礼物本体落 gifts 表（未拆），这里只存展示用的快照 */
export interface ChatGift {
  giftId: string;
  giftType: 'flower' | 'object' | 'easter' | 'keepsake';
  title: string;
}

/** 聊天任务卡里的任务引用：任务本体落 tasks 表（状态以 tasksStore 为准），这里存落卡时的快照 */
export interface ChatTask {
  taskId: string;
  title: string;
  note: string;
  dueAt: number;
}

export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[]; // 所有分支的全部消息
  activeMessageId: string | null; // 当前分支的叶子
}

export function uid(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** meta JSON 里能往返的所有可选字段（除 images 外都是标量） */
interface MessageMeta {
  images?: { url: string; name?: string; mime?: string }[];
  sticker?: string;
  stickers?: string[];
  reasoning?: string;
  quote?: ChatQuote;
  inner?: string;
  voiceMs?: number;
  voiceUrl?: string;
  chatMode?: 'daily' | 'intimate';
  call?: ChatCall;
  gift?: ChatGift;
  task?: ChatTask;
  ticket?: TicketCard;
}

/** 从消息 meta JSON 解析图片引用 + 贴图 + 思考链 + 参考图里的新形态 */
function parseMeta(meta?: string | null): Omit<ChatMessage, 'id' | 'role' | 'content' | 'parentId' | 'status' | 'createdAt'> {
  const empty = { images: [] as ChatImage[] };
  if (!meta) return empty;
  try {
    const obj = JSON.parse(meta) as MessageMeta;
    const images = Array.isArray(obj.images)
      ? obj.images
          .filter((i) => i && typeof i.url === 'string')
          .map((i) => ({ url: i.url, name: i.name, mime: i.mime }))
      : [];
    const call =
      obj.call && typeof obj.call === 'object' && obj.call.kind
        ? obj.call
        : undefined;
    const gift =
      obj.gift && typeof obj.gift === 'object' && typeof obj.gift.giftId === 'string'
        ? obj.gift
        : undefined;
    const task =
      obj.task && typeof obj.task === 'object' && typeof obj.task.taskId === 'string'
        ? { taskId: obj.task.taskId, title: String(obj.task.title ?? ''), note: String(obj.task.note ?? ''), dueAt: Number(obj.task.dueAt) || 0 }
        : undefined;
    const ticket =
      obj.ticket && typeof obj.ticket === 'object' && typeof obj.ticket.ticketId === 'string'
        ? {
            ticketId: obj.ticket.ticketId,
            title: String(obj.ticket.title ?? ''),
            no: String(obj.ticket.no ?? ''),
            mode: obj.ticket.mode === 'side' ? ('side' as const) : ('roleplay' as const),
            charName: String(obj.ticket.charName ?? ''),
            userName: String(obj.ticket.userName ?? ''),
            worldview: String(obj.ticket.worldview ?? ''),
            category: String(obj.ticket.category ?? ''),
            hook: String(obj.ticket.hook ?? ''),
            ...(typeof obj.ticket.storyChars === 'number' ? { storyChars: obj.ticket.storyChars } : {}),
            ...(typeof obj.ticket.generatedAt === 'number' || obj.ticket.generatedAt === null
              ? { generatedAt: obj.ticket.generatedAt }
              : {}),
          }
        : undefined;
    const stickers = Array.isArray(obj.stickers)
      ? obj.stickers.filter((s): s is string => typeof s === 'string' && !!s.trim()).map((s) => s.trim()).slice(0, 2)
      : undefined;
    return {
      images,
      sticker: typeof obj.sticker === 'string' ? obj.sticker : undefined,
      stickers: stickers && stickers.length ? stickers : undefined,
      reasoning: typeof obj.reasoning === 'string' ? obj.reasoning : undefined,
      // 2026-12-20：每条消息自己的对话模式；旧 meta 无字段 → undefined（渲染固定回退 daily）
      chatMode: obj.chatMode === 'intimate' ? 'intimate' : obj.chatMode === 'daily' ? 'daily' : undefined,
      quote: obj.quote && typeof obj.quote.label === 'string' ? obj.quote : undefined,
      inner: typeof obj.inner === 'string' && obj.inner.trim() ? obj.inner : undefined,
      voiceMs: typeof obj.voiceMs === 'number' && obj.voiceMs > 0 ? obj.voiceMs : undefined,
      voiceUrl: typeof obj.voiceUrl === 'string' && obj.voiceUrl.trim() ? obj.voiceUrl : undefined,
      call,
      gift,
      task,
      ticket,
    };
  } catch {
    return empty;
  }
}

/** 把图片引用 / 贴图 / 思考链 / 新形态序列化进消息 meta（丢弃 base64，只留后端 URL） */
export function serializeMeta(msg: Partial<ChatMessage>): string | null {
  const images =
    msg.images && msg.images.length
      ? msg.images.map((i) => ({ url: i.url, name: i.name, mime: i.mime }))
      : undefined;
  const reasoning = msg.reasoning && msg.reasoning.trim() ? msg.reasoning : undefined;
  const inner = msg.inner && msg.inner.trim() ? msg.inner : undefined;
  // R9：助手回复追加的贴图气泡（去空、最多 2 个；无值不写，旧数据完全不受影响）
  const stickers = Array.isArray(msg.stickers)
    ? msg.stickers.filter((s): s is string => typeof s === 'string' && !!s.trim()).map((s) => s.trim()).slice(0, 2)
    : undefined;
  const stickersOut = stickers && stickers.length ? stickers : undefined;
  // 2026-12-20：对话模式随消息 meta 落库（只认合法值，旧消息/未知值不写）
  const chatMode = msg.chatMode === 'intimate' ? 'intimate' : msg.chatMode === 'daily' ? 'daily' : undefined;
  const hasAny =
    !!images || !!msg.sticker || !!stickersOut || !!reasoning || !!msg.quote || !!inner || !!msg.voiceMs || !!msg.voiceUrl || !!chatMode || !!msg.call || !!msg.gift || !!msg.task || !!msg.ticket;
  if (!hasAny) return null;
  return JSON.stringify({
    ...(images ? { images } : {}),
    ...(msg.sticker ? { sticker: msg.sticker } : {}),
    ...(stickersOut ? { stickers: stickersOut } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(chatMode ? { chatMode } : {}),
    ...(msg.quote ? { quote: msg.quote } : {}),
    ...(inner ? { inner } : {}),
    ...(msg.voiceMs ? { voiceMs: msg.voiceMs } : {}),
    ...(msg.voiceUrl ? { voiceUrl: msg.voiceUrl } : {}),
    ...(msg.call ? { call: msg.call } : {}),
    ...(msg.gift ? { gift: msg.gift } : {}),
    ...(msg.task ? { task: msg.task } : {}),
    ...(msg.ticket ? { ticket: msg.ticket } : {}),
  } satisfies MessageMeta);
}

// ---- 纯函数：树形派生 ----

function byId(conv: Conversation): Map<string, ChatMessage> {
  return new Map(conv.messages.map((m) => [m.id, m]));
}

/** 从 msgId 沿 parentId 回溯到根，返回根 → msgId 的线性路径（含 msgId）。 */
export function pathTo(conv: Conversation, msgId: string): ChatMessage[] {
  const map = byId(conv);
  const path: ChatMessage[] = [];
  let cur: ChatMessage | undefined = map.get(msgId);
  while (cur) {
    path.unshift(cur);
    cur = cur.parentId ? map.get(cur.parentId) : undefined;
  }
  return path;
}

/** 当前活跃分支：从 activeMessageId 回溯（根 → 叶）。 */
export function activePath(conv: Conversation): ChatMessage[] {
  return conv.activeMessageId ? pathTo(conv, conv.activeMessageId) : [];
}

/** 某消息的所有直接子节点（保持插入顺序）。 */
export function childrenOf(conv: Conversation, msgId: string): ChatMessage[] {
  return conv.messages.filter((m) => m.parentId === msgId);
}

/** 从 msgId 沿「最后创建的子节点」一路走到叶子，返回叶子 id。 */
export function leafOf(conv: Conversation, msgId: string): string {
  let cur = msgId;
  for (;;) {
    const kids = childrenOf(conv, cur);
    if (kids.length === 0) return cur;
    cur = kids[kids.length - 1].id;
  }
}

/** 以 msgId 为根的整棵子树 id 集合（含根），用于批量删除。 */
export function subtreeIds(conv: Conversation, msgId: string): string[] {
  const byParent = new Map<string, string[]>();
  for (const m of conv.messages) {
    if (m.parentId) {
      const arr = byParent.get(m.parentId) ?? [];
      arr.push(m.id);
      byParent.set(m.parentId, arr);
    }
  }
  const out: string[] = [];
  const stack = [msgId];
  while (stack.length) {
    const id = stack.pop()!;
    out.push(id);
    for (const c of byParent.get(id) ?? []) stack.push(c);
  }
  return out;
}

// ---- store ----

interface ChatState {
  conversation: Conversation | null; // 唯一会话（单窗口）
  loaded: boolean;
  /**
   * R10：最近一次 load() 是否失败（超时/断网/接口报错）。初始 false。
   * load 开始与成功时置 false，catch 时置 true（同时 loaded 仍置 true，表示「加载流程已结束」）。
   * 页面据此展示错误态 + 重试；再次调用 load() 即可重试，成功后会清掉 loadError 并填充 conversation。
   */
  loadError: boolean;
  load: () => Promise<void>;
  appendMessage: (msg: ChatMessage) => Promise<void>;
  updateMessage: (
    msgId: string,
    patch: Partial<ChatMessage> | ((prev: ChatMessage) => Partial<ChatMessage>),
  ) => void;
  finalizeMessage: (msgId: string, patch: Partial<ChatMessage>) => Promise<void>;
  setActiveMessage: (msgId: string) => Promise<void>;
  removeSubtree: (msgId: string) => Promise<void>;
  /** 只删这一条，不连带它的回复 */
  removeOne: (msgId: string) => Promise<void>;
}

const DEFAULT_TITLE = '木星';

/**
 * 单窗口聊天 store（阶段 3 精简）：取消多会话，只保留一个会话，
 * 仍保留树形分支（重新生成 / 编辑 / 删除 / 回滚可回溯）。
 * 前端是树的唯一事实来源，后端做哑存储。
 */
export const useChatStore = create<ChatState>((set, get) => ({
  conversation: null,
  loaded: false,
  loadError: false,

  load: async () => {
    // 重试/首次加载开始时先清掉上一次的错误标记（正常情况下它本来就是 false，不会闪现错误态）
    if (get().loadError) set({ loadError: false });
    try {
      /**
       * 「换窗」已彻底移除：整个 App 只有这一条会话，永不断裂。
       *
       * 永远认**最早**的那一条，而不是列表的第一条——
       * 后端排序一变（pinned、updatedAt 之类），取 [0] 就会跳到另一条会话上，
       * 那跟换窗没区别：等于换了一个人。按 createdAt 取最早，才真的是同一条。
       */
      const all = await api.listConversations();
      const conv = all.length
        ? [...all].sort((a, b) => a.createdAt - b.createdAt)[0]
        : await api.createConversation(uid(), DEFAULT_TITLE);
      const msgs = await api.listMessages(conv.id);
      const mapped = msgs.map<ChatMessage>((m) => {
        const meta = parseMeta(m.meta);
        return {
          id: m.id,
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content,
          parentId: m.parentId,
          status: (m.status ?? 'done') as MessageStatus,
          ...meta,
          createdAt: m.createdAt,
        };
      });
      /**
       * `active_message_id` 可能**悬空** —— 它指向的那条消息被删了/被清理掉了，指针却没跟着改。
       * 照搬过来会让「从 active 往回走分支」walk 不出任何东西 → **聊天页一片空白**，
       * 看起来像整个会话的数据都丢了（2026-10-16 实测：清掉验收残留后就变成这样）。
       * 所以先校验它是否还在本次加载的消息里，不在就退回最后一条存活消息。
       */
      const activeMessageId =
        conv.activeMessageId && mapped.some((m) => m.id === conv.activeMessageId)
          ? conv.activeMessageId
          : (mapped[mapped.length - 1]?.id ?? null);
      set({
        conversation: {
          id: conv.id,
          title: conv.title,
          activeMessageId,
          messages: mapped,
        },
        loaded: true,
        loadError: false,
      });
    } catch (err) {
      console.error('加载会话失败', err);
      // loaded 仍置 true（加载流程结束、不再转圈），loadError 供页面区分「加载失败」与「空会话」并给出重试
      set({ loaded: true, loadError: true });
    }
  },

  appendMessage: async (msg) => {
    const conv = get().conversation;
    if (!conv) return;
    set({
      conversation: { ...conv, messages: [...conv.messages, msg], activeMessageId: msg.id },
    });
    try {
      await api.createMessage(conv.id, {
        id: msg.id,
        role: msg.role,
        content: msg.content,
        parentId: msg.parentId,
        status: msg.status ?? 'done',
        meta: serializeMeta(msg),
        // M1（A3）：本地消息 id 同时当幂等键，断网重试补建时不会重复插入
        clientId: msg.id,
      });
      await api.patchConversation(conv.id, { activeMessageId: msg.id });
    } catch (err) {
      console.error('保存消息失败', err);
    }
  },

  updateMessage: (msgId, patch) => {
    set((s) => {
      const conv = s.conversation;
      if (!conv) return s;
      return {
        conversation: {
          ...conv,
          messages: conv.messages.map((m) => {
            if (m.id !== msgId) return m;
            const p = typeof patch === 'function' ? patch(m) : patch;
            return { ...m, ...p };
          }),
        },
      };
    });
  },

  finalizeMessage: async (msgId, patch) => {
    const conv = get().conversation;
    if (!conv) return;
    const existing = conv.messages.find((m) => m.id === msgId);
    const content = patch.content !== undefined ? patch.content : (existing?.content ?? '');
    const merged = { ...existing, ...patch, content } as ChatMessage;

    set({
      conversation: {
        ...conv,
        messages: conv.messages.map((m) => (m.id === msgId ? merged : m)),
      },
    });

    try {
      await api.patchMessage(msgId, {
        content,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        // 终稿把思考链一并写进 meta（含图片/贴图），保证刷新后仍可展开
        meta: serializeMeta(merged),
      });
    } catch (err) {
      console.error('保存消息终稿失败', err);
    }
  },

  setActiveMessage: async (msgId) => {
    const conv = get().conversation;
    if (!conv) return;
    set({ conversation: { ...conv, activeMessageId: msgId } });
    try {
      await api.patchConversation(conv.id, { activeMessageId: msgId });
    } catch (err) {
      console.error('切换分支失败', err);
    }
  },

  removeSubtree: async (msgId) => {
    const conv = get().conversation;
    if (!conv) return;
    const ids = subtreeIds(conv, msgId);
    const target = conv.messages.find((m) => m.id === msgId);
    const activeChanged = conv.activeMessageId != null && ids.includes(conv.activeMessageId);
    /**
     * M1（A5）：active 回落统一以「锚点」优先 —— 同 parent 下紧挨被删子树的前一个兄弟，
     * 没有就后一个兄弟，再没有才回父节点；都没有就回到根（null）。
     * 旧逻辑直接回落到 target.parentId：删掉的是一整段分支时，active 会落在被删祖先的父节点上，
     * 那不是叶子，底部会显示错位；而且中间那几条只剩「孤零零的父节点」，观感像没删干净。
     */
    const sameParent = conv.messages.filter((m) => m.parentId === (target?.parentId ?? null));
    const idx = sameParent.findIndex((m) => m.id === msgId);
    const prevSibling = idx > 0 ? sameParent[idx - 1] : null;
    const nextSibling = idx >= 0 && idx < sameParent.length - 1 ? sameParent[idx + 1] : null;
    const anchorMsg = prevSibling ?? nextSibling ?? null;
    const anchorId = anchorMsg ? anchorMsg.id : (target?.parentId ?? null);
    /**
     * 删除后的树：leafOf 必须在**删完的树**上走。
     * 没有兄弟锚点时 anchorId = parentId；若拿旧树 conv 去 leafOf(conv, parentId)，
     * 会顺着「最后一个孩子」走进被删子树，nextActive 指向被删叶子 →
     * 本地 activePath 为空（消息区空白），DB 的 activeMessageId 也悬空（2026-12-17 QA 复查发现）。
     * 删完后 parent 没有别的孩子就自然是叶子 → 回落到父消息；有兄弟时 anchor 就是兄弟 → 正常。
     */
    const remaining: Conversation = {
      ...conv,
      messages: conv.messages.filter((m) => !ids.includes(m.id)),
    };
    const anchorInTree = anchorId != null && remaining.messages.some((m) => m.id === anchorId);
    // 旧 active 在子树里：落到 anchor 的叶子；没有 anchor 就 null（不再落到被删的中间父节点）
    const nextActive = activeChanged ? (anchorInTree ? leafOf(remaining, anchorId) : null) : conv.activeMessageId;

    set({
      conversation: {
        ...conv,
        messages: remaining.messages,
        activeMessageId: nextActive,
      },
    });

    try {
      await api.batchDeleteMessages(ids);
      if (activeChanged) await api.patchConversation(conv.id, { activeMessageId: nextActive });
    } catch (err) {
      console.error('删除消息失败', err);
    }
  },

  /**
   * M1（A5）：删除单次消息 = 只删本次生成（删 M 本身），不连带它下面的回复。
   * - M 的直接子回复重挂到 `anchor ?? parent`：有兄弟就挂到同层兄弟上，没兄弟就挂回父节点（M 是根则变根）；
   * - active 规则：active===M 且有子回复 → 落到最后一个子回复的叶子（重挂后路径仍连通）；
   *   active===M 且无子回复 → 有 anchor 落 anchor 的叶子，否则回父节点（可能为 null）；
   *   active 是 M 的后代 → 保持不动；active 不在 M 子树里 → 不动。
   * 先重挂子回复、再删 M、最后同步 active；任一步失败都以服务端为准 reload 回滚。
   */
  removeOne: async (msgId) => {
    const conv = get().conversation;
    if (!conv) return;
    const target = conv.messages.find((m) => m.id === msgId);
    if (!target) return;

    const children = childrenOf(conv, msgId);
    const subtree = new Set(subtreeIds(conv, msgId));
    // 同 parent 下找锚点兄弟（前一个优先，其次后一个）
    const sameParent = conv.messages.filter((m) => m.parentId === target.parentId);
    const idx = sameParent.findIndex((m) => m.id === msgId);
    const prevSibling = idx > 0 ? sameParent[idx - 1] : null;
    const nextSibling = idx >= 0 && idx < sameParent.length - 1 ? sameParent[idx + 1] : null;
    const anchor = prevSibling ?? nextSibling ?? null;
    // 子回复的新父节点：有兄弟挂兄弟（留在同一层），否则挂回 M 的父节点
    const fallback = anchor ? anchor.id : target.parentId;

    // 先只改指针、不删消息：重挂后的树用来算 active 的叶子
    const reattached: Conversation = {
      ...conv,
      messages: conv.messages.map((m) => (m.parentId === msgId ? { ...m, parentId: fallback } : m)),
    };
    const oldActive = conv.activeMessageId;
    let nextActive = oldActive;
    if (oldActive && subtree.has(oldActive)) {
      if (oldActive !== msgId) {
        // active 是 M 的后代：重挂后路径仍连通，保持不动
        nextActive = oldActive;
      } else if (children.length > 0) {
        // active 就是 M：落到最后一个子回复的叶子
        nextActive = leafOf(reattached, children[children.length - 1].id);
      } else {
        // active 就是 M 且没有子回复：有锚点落锚点叶子，否则回父节点
        nextActive = anchor ? leafOf(reattached, anchor.id) : target.parentId;
      }
    }
    const activeChanged = nextActive !== oldActive;

    set({
      conversation: {
        ...conv,
        messages: reattached.messages.filter((m) => m.id !== msgId),
        activeMessageId: nextActive,
      },
    });

    try {
      // 顺序：先重挂子回复 → 再删 M → 最后同步 active（反了会有一瞬间子回复指向不存在的父节点）
      for (const child of children) {
        await api.patchMessage(child.id, { parentId: fallback });
      }
      await api.batchDeleteMessages([msgId]);
      if (activeChanged) await api.patchConversation(conv.id, { activeMessageId: nextActive });
    } catch (err) {
      console.error('删除单条消息失败', err);
      // 回滚：以服务端为准重新加载，别留脏状态
      await get().load();
    }
  },
}));
