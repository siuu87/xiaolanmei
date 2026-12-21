/**
 * R10（2026-12-21）体验修复轮 · 时间戳防回显单测（纯函数 / 零 IO / 不打开 DB）。
 *
 * 覆盖：
 *  1. 前端展示层 `前端/src/features/chat/echoTimestamp.ts` 的 `stripEchoedTimestamp`：
 *     - 只剥开头的 `[Mon 2026-12-21 10:15:12 CST]` / 带 ` · +9h 44m` 尾注的标注；
 *     - 多层最多剥 3 层；正文中间不剥；`[注]` / `[图片]` / `[表情:名字]` / `[笑]` 不误伤；
 *     - 与后端 `messageTimestamps.ts` 的 `stripTimestamps` 对同一批输入结果一致（口径同源）；
 *     - 流式 partial 模式：半截时间标注先藏起来，非标注的 `[` 内容照常显示。
 *  2. 后端 `routes/prompts.ts` 的 `TIME_ECHO_NOTE`（静态源码校验，避免 import 时打开真实 DB）：
 *     - 常量存在、措辞覆盖「系统时间标注 / 不要输出复述模仿」；
 *     - 挂在 `buildSystemPrompt` 的 blocks 里，紧随 `[timeSense]` 之后（chat.ts / paivoice.ts 共用）。
 *
 * 跑法（在 `后端/` 下）：
 *   node node_modules/tsx/dist/cli.mjs --test tests/ux-echo-timestamp.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  decorateMessages,
  formatMessagePrefix,
  stripTimestamps,
} from '../src/chat/messageTimestamps.js';
import {
  MAX_ECHO_LAYERS,
  stripEchoedTimestamp,
} from '../../前端/src/features/chat/echoTimestamp.ts';

/** 2026-08-11 09:32:10 UTC = 17:32:10 CST（周二） */
const T0 = Date.UTC(2026, 7, 11, 9, 32, 10);
/** 2026-12-21 10:15:12 CST（周一）—— 评审截图里被模型照抄的那层标注 */
const ECHO = '[Mon 2026-12-21 10:15:12 CST] ';
const ECHO_GAP = '[Mon 2026-12-21 10:15:12 CST · +9h 44m] ';
const ECHO_RAW = '[Mon 2026-12-21 10:15:12 CST]';

test('R10 回显清洗：单层时间标注（截图原文）', () => {
  assert.equal(stripEchoedTimestamp(`${ECHO}抓住亲一口。`), '抓住亲一口。');
  assert.equal(stripEchoedTimestamp(`${ECHO}抓住亲一口。\n刚下课呀？`), '抓住亲一口。\n刚下课呀？');
  // 不带尾随空格也能剥
  assert.equal(stripEchoedTimestamp(`${ECHO_RAW}抓住亲一口。`), '抓住亲一口。');
  // 带间隔尾注（· +9h 44m / · +12m / · +2d 3h）同样剥掉
  assert.equal(stripEchoedTimestamp(`${ECHO_GAP}晚安。`), '晚安。');
  assert.equal(stripEchoedTimestamp('[Tue 2026-08-11 17:32:10 CST · +12m] 在呢。'), '在呢。');
  assert.equal(stripEchoedTimestamp('[Wed 2026-08-12 20:32:10 CST · +2d 3h] 刚看到。'), '刚看到。');
  // 所有星期都认
  for (const wd of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) {
    assert.equal(stripEchoedTimestamp(`[${wd} 2026-12-21 10:15:12 CST] 嗯。`), '嗯。');
  }
  // 时区字母 2-5 位
  assert.equal(stripEchoedTimestamp('[Mon 2026-12-21 10:15:12 UTC] 嗯。'), '嗯。');
  assert.equal(stripEchoedTimestamp('[Mon 2026-12-21 10:15:12 PST] 嗯。'), '嗯。');
});

test('R10 回显清洗：只有标注 / 只剩标注 / 没标注', () => {
  // 整条只有时间标注 → 空串（展示层据此不留空气泡、不显示空文本）
  assert.equal(stripEchoedTimestamp(ECHO), '');
  assert.equal(stripEchoedTimestamp(ECHO_RAW), '');
  assert.equal(stripEchoedTimestamp(ECHO_GAP), '');
  // 普通正文原样返回（含空白、换行、表情、markdown）
  assert.equal(stripEchoedTimestamp('抓住亲一口。'), '抓住亲一口。');
  assert.equal(stripEchoedTimestamp('  **加粗** 开头空格保留'), '  **加粗** 开头空格保留');
  assert.equal(stripEchoedTimestamp('第一行\n\n第二行 🫐'), '第一行\n\n第二行 🫐');
  // 空串 / 假值不炸
  assert.equal(stripEchoedTimestamp(''), '');
  assert.equal(stripEchoedTimestamp(undefined as unknown as string), '');
});

test('R10 回显清洗：只剥开头，正文中间/行首非开头的标注不动', () => {
  const mid = '我跟你说 [Mon 2026-12-21 10:15:12 CST] 这个时间不对。';
  assert.equal(stripEchoedTimestamp(mid), mid);
  const line2 = '第一行\n[Mon 2026-12-21 10:15:12 CST] 第二行';
  assert.equal(stripEchoedTimestamp(line2), line2);
  // 引用/代码里的时间标注也不动
  const code = '看这段：\n```\n[Mon 2026-12-21 10:15:12 CST] log\n```';
  assert.equal(stripEchoedTimestamp(code), code);
});

test('R10 回显清洗：不误伤 [注] / [图片] / [表情] / [笑] 等普通方括号开头', () => {
  const keeps = [
    '[注] 多喝热水。',
    '[图片]',
    '[图片] 看这个',
    '[表情:抱抱] 晚安',
    '【表情：抱抱】晚安',
    '[笑] 你怎么这样',
    '[捂脸][捂脸]',
    '[链接](https://example.com)',
    '[Mon]',
    '[Mon 2026-12-21]',
    '[Mon 2026-12-21 10:15]',
    '[Mon 2026-12-21 10:15:12]',
    '[星期一 2026-12-21 10:15:12 CST] 嗯。',
    '[2026-12-21 10:15:12 CST] 嗯。',
    '[Mon 2026-12-21 10:15:12 CST 抓住亲一口。', // 没闭合的方括号不是完整标注
    '[Mon 2026-12-21 10:15:12 CSTXYZ] 嗯。', // 时区超过 5 位
    '[Mon 2026-12-21 10:15:12 GMT+8] 嗯。', // 时区里带非大写字母
    '[Mon 2026-12-21 10:15:12 cst] 嗯。', // 小写不是时间戳格式
    '[Mond 2026-12-21 10:15:12 CST] 嗯。',
  ];
  for (const k of keeps) assert.equal(stripEchoedTimestamp(k), k, `不应误伤：${k}`);
  // 但假如 `[表情:名字]` 紧跟在回显标注后面：标注剥掉，表情指令保留（由 replyFx 的 maskStickerDirectives 处理）
  assert.equal(stripEchoedTimestamp(`${ECHO}[表情:抱抱] 晚安`), '[表情:抱抱] 晚安');
});

test('R10 回显清洗：开头空白 / 换行后的标注也会剥（只影响开头）', () => {
  assert.equal(stripEchoedTimestamp(`  ${ECHO}抓住亲一口。`), '抓住亲一口。');
  assert.equal(stripEchoedTimestamp(`\n${ECHO}抓住亲一口。`), '抓住亲一口。');
  assert.equal(stripEchoedTimestamp(`\n\n${ECHO}抓住亲一口。\n第二行`), '抓住亲一口。\n第二行');
  // 尾部换行保留在正文里（剥完的前缀只吃标注后的空白）
  assert.equal(stripEchoedTimestamp(`${ECHO}\n\n第一段\n\n第二段`), '第一段\n\n第二段');
});

test('R10 回显清洗：多层叠加最多剥 3 层（与后端 stripTimestamps 对齐）', () => {
  assert.equal(MAX_ECHO_LAYERS, 3);
  assert.equal(stripEchoedTimestamp(`${ECHO}${ECHO}${ECHO}抓住亲一口。`), '抓住亲一口。');
  // 第 4 层保留（防御异常脏数据，不无限循环）
  assert.equal(stripEchoedTimestamp(`${ECHO}${ECHO}${ECHO}${ECHO}抓住亲一口。`), `${ECHO}抓住亲一口。`);
  // 混杂不同格式也可连续剥
  assert.equal(stripEchoedTimestamp(`${ECHO_RAW} [Tue 2026-08-11 17:32:10 CST · +12m] 嗯。`), '嗯。');
  // 标注 + 普通方括号开头：只剥标注
  assert.equal(stripEchoedTimestamp(`${ECHO}[注] 多喝热水。`), '[注] 多喝热水。');
});

test('R10 回显清洗：与后端 stripTimestamps 口径一致（同输入同输出）', () => {
  const body = '抓住亲一口。\n刚下课呀？';
  const cases: string[] = [
    body,
    `${ECHO}${body}`,
    `${ECHO_RAW}${body}`,
    `${ECHO_GAP}${body}`,
    `${ECHO}${ECHO}${body}`,
    `${ECHO}${ECHO}${ECHO}${body}`,
    `${ECHO}${ECHO}${ECHO}${ECHO}${body}`,
    '[注] 多喝热水。',
    '[图片]',
    '[表情:抱抱] 晚安',
    '[笑] 你怎么这样',
    ECHO,
    ECHO_GAP,
    `${ECHO}[表情:抱抱] 晚安`,
    `中间 [Mon 2026-12-21 10:15:12 CST] 不动`,
    formatMessagePrefix(T0) + body,
  ];
  for (const c of cases) {
    assert.equal(stripEchoedTimestamp(c), stripTimestamps(c), `前后端口径不一致：${JSON.stringify(c)}`);
  }
  // 后端 decorateMessages 送模型前会先 strip 再拼：前端剥过的 + 后端再 decorate 只会有 1 层前缀
  const decorated = decorateMessages([{ role: 'assistant', content: `${ECHO}${body}`, createdAt: T0 }], { now: T0 });
  const prefix = formatMessagePrefix(T0);
  assert.equal(decorated[0].content, `${prefix}${body}`);
  assert.equal(stripEchoedTimestamp(decorated[0].content), body);
  assert.equal(stripTimestamps(decorated[0].content), body);
  // 关键案例再写死期望，防止「两边一起错」：
  assert.equal(stripEchoedTimestamp(`${ECHO}${ECHO}${ECHO}${ECHO}${body}`), stripTimestamps(`${ECHO}${ECHO}${ECHO}${ECHO}${body}`));
  assert.ok(stripTimestamps(`${ECHO}${ECHO}${ECHO}${ECHO}${body}`).startsWith(ECHO));
});

test('R10 回显清洗：流式 partial 模式先藏半截时间标注，非标注内容照常显示', () => {
  const partials = [
    '[',
    '[M',
    '[Mo',
    '[Mon',
    '[Mon ',
    '[Mon 2',
    '[Mon 2026',
    '[Mon 2026-12',
    '[Mon 2026-12-21',
    '[Mon 2026-12-21 ',
    '[Mon 2026-12-21 10',
    '[Mon 2026-12-21 10:15',
    '[Mon 2026-12-21 10:15:1',
    '[Mon 2026-12-21 10:15:12',
    '[Mon 2026-12-21 10:15:12 ',
    '[Mon 2026-12-21 10:15:12 C',
    '[Mon 2026-12-21 10:15:12 CST',
    '[Mon 2026-12-21 10:15:12 CST ',
    '[S',
    '[Sa',
    '[Sat',
    '[Sat 2026-12-21 10:15:12 CS',
    '[Mon 2026-12-21 10:15:12 CST ·',
    '[Mon 2026-12-21 10:15:12 CST · ',
    '[Mon 2026-12-21 10:15:12 CST · +',
    '[Mon 2026-12-21 10:15:12 CST · +9h',
    '  [Mon 2026-12-21 10:15:1',
    '\n[Mon 2026-12-21',
  ];
  for (const p of partials) {
    assert.equal(stripEchoedTimestamp(p, { partial: true }), '', `流式半截标注应先隐藏：${JSON.stringify(p)}`);
    // 非流式（partial 不开）不隐藏半截标注：完整格式才剥
    assert.equal(stripEchoedTimestamp(p), p, `非流式不动半截标注：${JSON.stringify(p)}`);
  }
  // 完整标注 + 正文：照常剥出正文
  assert.equal(stripEchoedTimestamp(`${ECHO}抓住亲一口。`, { partial: true }), '抓住亲一口。');
  assert.equal(stripEchoedTimestamp(`${ECHO}抓住`, { partial: true }), '抓住');
  assert.equal(stripEchoedTimestamp(`${ECHO}${ECHO_RAW}`, { partial: true }), '');
  // 半截但显然不是时间标注的 `[` 开头内容：不能藏（否则会闪掉正常内容）
  const notPartials = ['[注', '[注] 多喝热水', '[图片', '[图片]', '[表情:抱抱', '[表情:抱抱] 晚安', '[笑', '[笑] 哈', '[Mon]', '[Mond', '[Mon 2026 年', '[1', '[2', '[笑 2026'];
  for (const p of notPartials) {
    assert.equal(stripEchoedTimestamp(p, { partial: true }), p, `不能误藏：${JSON.stringify(p)}`);
  }
  // partial 模式下普通正文原样
  assert.equal(stripEchoedTimestamp('抓住亲一口。', { partial: true }), '抓住亲一口。');
});

/* -------------------------------------------------------------------------- */
/* prompts.ts：TIME_ECHO_NOTE（静态源码校验；不 import，避免打开真实 blueberry.db） */
/* -------------------------------------------------------------------------- */

const promptsSource = readFileSync(new URL('../src/routes/prompts.ts', import.meta.url), 'utf8');

function extractTimeEchoNote(src: string): string {
  const m = src.match(/export const TIME_ECHO_NOTE = `([\s\S]*?)`;/);
  assert.ok(m, 'prompts.ts 应导出 `export const TIME_ECHO_NOTE = `...`;` 常量');
  return m![1];
}

test('R10 prompts：TIME_ECHO_NOTE 常量存在、简短、覆盖「系统时间标注 / 不要输出复述模仿」', () => {
  const note = extractTimeEchoNote(promptsSource);
  // 简短（整段约束别变成新的长 prompt 噪音）
  assert.ok(note.length >= 40 && note.length <= 220, `TIME_ECHO_NOTE 长度应简短（40–220 字），实际 ${note.length}`);
  // 点明方括号时间是「系统给的时间标注、不是对方说的话」
  assert.match(note, /系统/);
  assert.match(note, /时间标注/);
  assert.match(note, /不是对方说的话/);
  // 明确的禁止动作：输出 / 复述 / 模仿；并点名方括号时间/星期/日期/CST 这类标记
  assert.match(note, /不要输出/);
  assert.match(note, /复述/);
  assert.match(note, /模仿/);
  assert.match(note, /CST/);
  assert.match(note, /星期/);
  assert.match(note, /日期/);
  // 给模型的示例应是 messageTimestamps 实际格式（星期一 Mon + CST）
  assert.match(note, /\[Mon 2026-12-21 10:15:12 CST\]/);
  // 只允许当时间参考，不是让模型复述
  assert.match(note, /时间参考/);
  // 只声明一次
  assert.equal(promptsSource.match(/export const TIME_ECHO_NOTE\b/g)?.length, 1);
});

test('R10 prompts：TIME_ECHO_NOTE 挂在 buildSystemPrompt 的 blocks 里，紧随 [timeSense] 之后、经期注之前', () => {
  const fnStart = promptsSource.indexOf('export function buildSystemPrompt(');
  assert.ok(fnStart > 0, '应能找到 buildSystemPrompt 函数');
  const fnBody = promptsSource.slice(fnStart);
  const blocksMatch = fnBody.match(/const blocks = \[([\s\S]*?)\n  \];/);
  assert.ok(blocksMatch, 'buildSystemPrompt 内应有 `const blocks = [ ... ];`');
  const blocksSrc = blocksMatch![1];
  const iSense = blocksSrc.indexOf('[timeSense],');
  const iEcho = blocksSrc.indexOf('[TIME_ECHO_NOTE],');
  const iPeriod = blocksSrc.indexOf('[PERIOD_STYLE_NOTE]');
  const iStyle = blocksSrc.indexOf('[styleBlock],');
  assert.ok(iSense >= 0, 'blocks 应保留 [timeSense]');
  assert.ok(iEcho >= 0, 'blocks 应追加 [TIME_ECHO_NOTE]（常量别只声明不挂）');
  assert.ok(iEcho > iSense, '[TIME_ECHO_NOTE] 应在 [timeSense] 之后');
  assert.ok(iStyle >= 0 && iStyle < iSense, '[styleBlock] 仍应在 [timeSense] 之前（不破坏原顺序）');
  if (iPeriod >= 0) assert.ok(iEcho < iPeriod, '[TIME_ECHO_NOTE] 应在经期注之前');
  // 块里只出现一次（避免重复拼接）
  assert.equal(blocksSrc.split('[TIME_ECHO_NOTE]').length - 1, 1);
  // 常量声明须在 buildSystemPrompt 之前（避免 TDZ 运行时报错）
  const constAt = promptsSource.indexOf('export const TIME_ECHO_NOTE');
  assert.ok(constAt > 0 && constAt < fnStart, 'TIME_ECHO_NOTE 常量应声明在 buildSystemPrompt 之前');
  // 防回显约束不应被条件包裹：blocks 里该行是常驻条目，不是 ...(cond ? [[TIME_ECHO_NOTE]] : [])
  assert.ok(!/\.\.\.\([^\n]*TIME_ECHO_NOTE/.test(blocksSrc), 'TIME_ECHO_NOTE 应常驻，不应条件拼接');
});
