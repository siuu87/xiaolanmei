/**
 * 回复氛围纯函数（R9）：
 *  - 表情指令解析：`stripStickerDirectives`（落库/定稿）、`maskStickerDirectives`（流式展示时隐藏标记）；
 *  - 名称解析/收集：`resolveStickerKey`、`collectStickerNames`；
 *  - 气泡分段：`splitReplySegments`、`isLongReplyText`；
 *  - 回复节奏：`createReplyPacer`（首条延迟 800–2200ms、条间 600–1200ms、贴图再晚 1 个 gap）。
 *
 * 本文件不依赖 React / DOM / store，主聊（ChatPage）与票聊（TicketChatPage）共用。
 */

/** 表情指令：`[表情:名字]`、`【表情：名字】`（半角/全角冒号、名字两侧可空白）。 */
const DIRECTIVE_RE = /[\[【]\s*表情\s*[:：]\s*([^\]】\n]{1,24}?)\s*[\]】]/g;

/** 流式期间末尾「还没收全」的表情标记（如 `[表情:`、`[表情:😊`、`[表`、`【表情：`）。 */
const PARTIAL_DIRECTIVE_TAIL = /[\[【](?:\s*(?:表(?:情(?:\s*[:：]\s*[^\]】\n\[]*)?)?)?\s*)$/;

/** 内置表情包一项（与 stickers.ts 的 STICKERS 结构兼容）。 */
export interface BuiltInStickerLike {
  emoji: string;
}

/** 自定义表情包一项（与 stickerStore 的 Sticker 结构兼容）。 */
export interface CustomStickerLike {
  name: string;
  url: string;
}

export interface StrippedReply {
  /** 去掉所有表情指令、整理过空白后的纯文本（用于落库 / TTS / 自动消化） */
  text: string;
  /** 最多 1 个贴图 key：内置表情 = emoji；自定义表情 = 贴图 url */
  stickers: string[];
}

export interface ReplyPacingSnapshot {
  /** 当前应显示的文字气泡（逐条出现；最后一条在流式期间仍可继续增长） */
  bubbles: string[];
  /** 贴图气泡是否该出现了（文字全部出现后再晚 1 个 gap） */
  stickers: boolean;
  /** 本轮节奏是否全部展示完毕（true 时调用方可以回退到 store 里的完整正文） */
  done: boolean;
}

export interface ReplyPacerInput {
  /** 当前已按模式拆好的完整文字段（可能还在增长；不含表情指令） */
  segments: string[];
  /** 流是否已结束（结束时最后一段才算完整） */
  done: boolean;
  /** 这条回复是否带贴图（贴图在文字后出现） */
  hasStickers: boolean;
}

export interface ReplyPacer {
  /** 每次 store 内容 / 流状态变化时调用；幂等 */
  update(input: ReplyPacerInput): void;
  /** 清理定时器（卸载 / 切换会话 / 消息被删） */
  dispose(): void;
}

export interface ReplyPacerOptions {
  /** 节奏快照变化回调（含首条出现、逐条出现、贴图出现、done） */
  onChange: (snap: ReplyPacingSnapshot) => void;
  random?: () => number;
  /** 计时起点，默认 Date.now()（首条延迟 = 800 + random*1400ms） */
  startedAt?: number;
}

/** localStorage 开关：`blueberry.pacing === 'off'` → 完全关闭节奏（旧行为直出流）。 */
export const PACE_STORAGE_KEY = 'blueberry.pacing';
/** 首条气泡延迟下限（ms） */
export const PACE_FIRST_MIN = 800;
/** 首条气泡延迟随机范围（ms） */
export const PACE_FIRST_JITTER = 1400;
/** 条间间隔下限（ms） */
export const PACE_GAP_MIN = 600;
/** 条间间隔随机范围（ms） */
export const PACE_GAP_JITTER = 600;

/** 节奏是否开启：默认开启；localStorage 不可用 / 读取异常时也按开启处理。 */
export function isPacingEnabled(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    return s?.getItem(PACE_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** 首条气泡延迟：800–2200ms（含 800，不含 2200）。 */
export function nextFirstDelay(random: () => number = Math.random): number {
  return PACE_FIRST_MIN + Math.floor(random() * PACE_FIRST_JITTER);
}

/** 条间间隔 / 贴图延迟：600–1200ms。 */
export function nextBubbleGap(random: () => number = Math.random): number {
  return PACE_GAP_MIN + Math.floor(random() * PACE_GAP_JITTER);
}

/**
 * 请求里的可用表情名字列表：内置 12 个 emoji 在前，自定义表情包的 name 去重追加。
 * 自定义名字 trim 后去重（与内置同名的不重复）；空名忽略。
 */
export function collectStickerNames(
  builtIn: readonly BuiltInStickerLike[],
  custom: readonly { name?: string }[] = [],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of builtIn) {
    const k = (s?.emoji ?? '').trim();
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  for (const s of custom) {
    const k = (s?.name ?? '').trim();
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

/**
 * 把指令里的名字解析成贴图 key：
 *  - 内置：emoji 精确匹配 → 返回该 emoji；
 *  - 自定义：name trim 后忽略大小写匹配 → 返回贴图 url（与用户自定义贴图消息的 sticker 字段同款 key）；
 *  - 未知 / 空名 → null（调用方丢弃，不显示贴图）。
 */
export function resolveStickerKey(
  name: string,
  builtIn: readonly BuiltInStickerLike[],
  custom: readonly CustomStickerLike[] = [],
): string | null {
  const key = String(name ?? '').trim();
  if (!key) return null;
  const hit = builtIn.find((s) => s.emoji === key);
  if (hit) return hit.emoji;
  const lower = key.toLowerCase();
  const c = custom.find((s) => (s?.name ?? '').trim().toLowerCase() === lower);
  return c?.url || null;
}

/**
 * 落库 / 定稿版：删除所有表情指令并整理空白，返回纯文本 + 最多 1 个贴图 key。
 *  - 整行只剩标记 → 去掉该行；行内标记 → 只删标记并把两侧多余空格收拢；
 *  - 多余空行压到最多一行；首尾 trim。
 *  - 未知名字 → 只删标记、不产生贴图；同一轮多个可解析标记只取第 1 个。
 */
export function stripStickerDirectives(
  raw: string | null | undefined,
  resolve: (name: string) => string | null | undefined,
): StrippedReply {
  const src = String(raw ?? '');
  const stickers: string[] = [];
  const outLines: string[] = [];
  for (const line of src.split('\n')) {
    let hadDirective = false;
    const stripped = line.replace(DIRECTIVE_RE, (_whole, name: string) => {
      hadDirective = true;
      if (stickers.length < 1) {
        let key: string | null | undefined = null;
        try {
          key = typeof resolve === 'function' ? resolve(String(name).trim()) : null;
        } catch {
          key = null;
        }
        if (key) stickers.push(String(key));
      }
      return '';
    });
    if (!hadDirective) {
      outLines.push(line);
      continue;
    }
    if (!stripped.trim()) continue;
    outLines.push(stripped.replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+|[ \t]+$/g, ''));
  }
  let text = outLines.join('\n').replace(/\n{3,}/g, '\n\n');
  text = text.replace(/^\s+|\s+$/g, '');
  return { text, stickers };
}

/**
 * 流式展示版：把完整的表情指令删掉，并隐藏末尾还没收全的标记；
 * 不改换行/空行结构，避免流式期间文字来回跳。仅用于展示，落库仍以 stripStickerDirectives 为准。
 */
export function maskStickerDirectives(raw: string | null | undefined): string {
  const src = String(raw ?? '');
  const withoutComplete = src.replace(DIRECTIVE_RE, '');
  return withoutComplete.replace(PARTIAL_DIRECTIVE_TAIL, '');
}

/**
 * 按对话模式把一段纯文本拆成气泡段：
 *  - daily（碎片流）：按换行拆（`\n+`），每行一条；
 *  - intimate（沉浸）：按空行拆（`\n{2,}`），每段一条。
 * 每段 trim、去空段；只有一段时调用方不应拆（见 isLongReplyText）。
 */
export function splitReplySegments(text: string | null | undefined, mode: string = 'daily'): string[] {
  const raw = String(text ?? '');
  const parts = mode === 'intimate' ? raw.split(/\n{2,}/) : raw.split(/\n+/);
  return parts.map((s) => s.trim()).filter(Boolean);
}

/** 长回复 / 代码 / 列表：不拆成多条气泡（单气泡流式增长）。 */
export function isLongReplyText(text: string | null | undefined): boolean {
  const t = String(text ?? '');
  return (
    t.length > 140 ||
    /(^|\n)\s*(?:#{1,3}\s|[-*•]\s|\d+[.、]\s)/.test(t) ||
    /```/.test(t)
  );
}

/**
 * 回复节奏控制器（框架无关，主聊 / 票聊共用）：
 *  - 首条：从 startedAt 起延迟 800–2200ms 后出现；出现时若已有文字就显示第一段（可继续增长）；
 *  - 后续每条：上一条出现后 + 600–1200ms，且该段文字需已完整到达（daily 以 `\n` 分条、intimate 以空行分段；
 *    最后一段以流结束 `done` 为准）；
 *  - 流结束后还没显示的段：继续按 gap 顺序逐条显示完；
 *  - 贴图：文字全部出现后再等 1 个 gap；纯贴图（无文字）则在首条延迟后出现；
 *  - 全部展示完毕 → `done: true`（调用方此时可回退到 store 全文，视觉效果一致）。
 *
 * 用法：runStream 开始时 `createReplyPacer({ onChange })`；每次 store 更新/流结束调用
 * `pacer.update({ segments, done, hasStickers })`；卸载/切换会话时 `dispose()`。
 */
export function createReplyPacer(opts: ReplyPacerOptions): ReplyPacer {
  const random = opts.random ?? Math.random;
  const startedAt = opts.startedAt ?? Date.now();
  const firstDelay = nextFirstDelay(random);
  let input: ReplyPacerInput = { segments: [], done: false, hasStickers: false };
  let shown = 0;
  let stickersShown = false;
  let lastRevealAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let finished = false;
  let emittedKey = '';

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const snapshot = (): ReplyPacingSnapshot => ({
    bubbles: input.segments.slice(0, shown),
    stickers: stickersShown && input.hasStickers,
    done: finished,
  });
  const emit = () => {
    if (disposed) return;
    const snap = snapshot();
    const key = `${snap.stickers ? 1 : 0}|${snap.done ? 1 : 0}|${JSON.stringify(snap.bubbles)}`;
    if (key === emittedKey) return;
    emittedKey = key;
    try {
      opts.onChange(snap);
    } catch {
      /* 回调异常不应打断定时器 */
    }
  };
  const scheduleAt = (at: number) => {
    clearTimer();
    const delay = Math.max(0, at - Date.now());
    timer = setTimeout(() => {
      timer = null;
      tick();
    }, delay);
  };

  const tick = () => {
    if (disposed || finished) return;
    try {
      const now = Date.now();
      const { segments, done, hasStickers } = input;

      // 1) 首条气泡（或纯贴图）
      if (shown === 0) {
        const firstAt = startedAt + firstDelay;
        if (now < firstAt) {
          scheduleAt(firstAt);
          emit();
          return;
        }
        if (segments.length > 0) {
          shown = 1;
          lastRevealAt = now;
        } else if (!done) {
          // 首条延迟到了但第一个字还没来：等 raw 更新或流结束再来
          clearTimer();
          emit();
          return;
        } else if (hasStickers) {
          stickersShown = true;
          lastRevealAt = now;
        }
      }

      // 2) 后续文字段：上一段出现后 + gap，且该段必须已完整到达（不是仍在增长的末段）
      while (shown > 0 && shown < segments.length && (shown < segments.length - 1 || done)) {
        const waitUntil = lastRevealAt + nextBubbleGap(random);
        if (now < waitUntil) {
          scheduleAt(waitUntil);
          emit();
          return;
        }
        shown += 1;
        lastRevealAt = now;
      }

      // 3) 贴图：文字全部出现后再晚 1 个 gap
      if (hasStickers && !stickersShown && segments.length > 0 && shown >= segments.length) {
        const waitUntil = lastRevealAt + nextBubbleGap(random);
        if (now < waitUntil) {
          scheduleAt(waitUntil);
          emit();
          return;
        }
        stickersShown = true;
        lastRevealAt = now;
      }

      // 4) 全部展示完毕
      if (done && (segments.length === 0 || shown >= segments.length) && (!hasStickers || stickersShown)) {
        finished = true;
        clearTimer();
        emit();
        return;
      }
      emit();
    } catch {
      /* 单次 tick 异常不让定时链断掉；下一次 update 会重试 */
    }
  };

  return {
    update(next: ReplyPacerInput) {
      if (disposed || finished) return;
      input = {
        segments: Array.isArray(next.segments) ? next.segments.slice() : [],
        done: !!next.done,
        hasStickers: !!next.hasStickers,
      };
      tick();
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}
