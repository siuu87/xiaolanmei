/**
 * R10（2026-12-21）时间戳防回显 · 前端展示层清洗（纯函数，无 React / DOM 依赖，后端测试可直接 import）。
 *
 * 背景：后端 `src/chat/messageTimestamps.ts` 在送模型前给每条消息开头临时拼上
 * `[Mon 2026-12-21 10:15:12 CST] `（可能带 ` · +9h 44m` 间隔尾注）——不落库，只给模型看当前时间。
 * 模型偶尔会把这层标注当成正文照样输出（如 `[Mon 2026-12-21 10:15:12 CST] 抓住亲一口。`）。
 *
 * 口径：
 *  - 只剥**消息开头**的、符合时间标注格式的方括号前缀（允许前面有空白/换行）；正文中间的方括号不动；
 *  - 连续叠了多层时最多剥 3 层（与后端 `stripTimestamps` 的 MAX_LAYERS 对齐），避免死循环；
 *  - `[注]`、`[图片]`、`[表情:名字]`、`[笑]` 等以 `[` 开头的正常内容**不匹配**，原样保留；
 *  - 只影响展示（不写回 store / 不落库）；后端 decorateMessages 的 stripTimestamps 仍负责防重复叠加。
 *  - 流式期间传 `{ partial: true }`：模型刚吐出半截时间戳（还没出现 `]`）时也先藏起来，避免闪烁。
 */

/** 开头时间标注：与后端 `messageTimestamps.ts` 的 PREFIX_RE 同源，额外容忍开头空白。 */
export const ECHO_TIMESTAMP_PREFIX_RE =
  /^\s*\[(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s+[A-Z]{2,5}(?:\s+·\s+\+[^\]]+)?\]\s*/;

/** 最多连续剥几层（与后端 stripTimestamps 一致）。 */
export const MAX_ECHO_LAYERS = 3;

/**
 * 流式期间的「半截时间标注」：`[`、`[Mon`、`[Mon 2026-12-21`、`[Mon 2026-12-21 10:15:12 CS`、
 * `[Mon 2026-12-21 10:15:12 CST · +9h` 等尚未闭合 `]` 的整段文本。只在 partial 模式、且整段都还是
 * 半个标注时隐藏；一旦出现非标注字符（如 `[注`、`[Mon` 后面接了别的字）就不再隐藏，照常显示。
 */
export const PARTIAL_ECHO_TIMESTAMP_RE =
  /^\s*\[(?:(?:S(?:u(?:n)?|a(?:t)?)?|M(?:o(?:n)?)?|T(?:h(?:u)?|u(?:e)?)?|W(?:e(?:d)?)?|F(?:r(?:i)?)?)(?:\s+\d{0,4}(?:-\d{0,2}(?:-\d{0,2})?)?(?:\s+\d{0,2}(?::\d{0,2}(?::\d{0,2})?)?)?(?:\s+[A-Z]{0,5}(?:\s+·(?:\s+\+[^\]]*)?)?)?)?)?\s*$/;

export interface StripEchoedTimestampOptions {
  /** 流式输出中：整段仍只是半截时间标注时返回空串（等 `]` 与正文出现后按完整规则剥）。 */
  partial?: boolean;
}

/**
 * 剥掉消息开头的方括号时间标注（最多 {@link MAX_ECHO_LAYERS} 层），其余内容原样返回。
 * 例：`"[Mon 2026-12-21 10:15:12 CST] 抓住亲一口。"` → `"抓住亲一口。"`；
 *     `"[注] 多喝热水"` → 原样；`"[Mon 2026-12-21 10:15:12 CST]"` → `""`。
 */
export function stripEchoedTimestamp(text: string, options?: StripEchoedTimestampOptions): string {
  if (!text) return text ?? '';
  let out = text;
  for (let i = 0; i < MAX_ECHO_LAYERS; i += 1) {
    const next = out.replace(ECHO_TIMESTAMP_PREFIX_RE, '');
    if (next === out) break;
    out = next;
  }
  if (options?.partial && out && PARTIAL_ECHO_TIMESTAMP_RE.test(out)) return '';
  return out;
}
