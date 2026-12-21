/**
 * 世界书导入解析（R9-C，2026-12-21）：JSON 结构化识别 + 普通文档结构切条。
 *
 * 一、JSON 结构化世界书（粘贴或 .json 文件文本）：
 *   1. SillyTavern World Info：`{ entries: { "0": {...}, "1": {...} } }` 或 `{ entries: [...] }`；
 *   2. 小手机世界书导出：`{ type: 'world_book', version, entries: [...] }`（也容忍 entries 为对象）；
 *   3. 通用条目数组：`[{ title | name | comment, content, keys | keywords | key, ... }]`
 *      （以及单个条目对象、`{ entries: [...] }` 这类包装）；
 *   4. SillyTavern 角色卡 JSON（v2 / v3）：`{ spec: 'chara_card_v2' | 'chara_card_v3',
 *      data: { name?, character_book: { entries } } }`，或顶层 `{ character_book: { entries } }`；
 *      `character_book.entries` 可以是对象 map 或数组。**只导入 character_book 里的条目**，
 *      角色本体（description / first_mes / system_prompt 等）不导入；PNG 内嵌角色卡（图片）不支持，
 *      需要先在酒馆里导出 JSON，或把文字复制出来走普通文档切条。
 *
 * 字段映射：
 *   - name            ← comment / title / name（缺省 `第N条`）
 *   - content         ← content / text / body
 *   - keys            ← key / keys / keywords（数组或字符串；逗号/顿号/换行统一成 `, `）
 *   - constant        ← constant / always；小手机 triggerType==='always' → true、'keyword' → false
 *   - enabled         ← enabled（若存在）→ !disable → 缺省按「导入后默认启用」勾选
 *   - sortOrder       ← order / sortOrder / insertion_order（数字；缺省按序号从 1 起 * 10）
 *   - priority        ← priority（缺省 100）
 *   - injectAt        ← injectAt / inject_at（'prompt' | 'depth'）；
 *                       否则看 ST position：数字 4 / 字符串 depth/at_depth/in_chat → 'depth'，其它 → 'prompt'
 *                       （角色卡条目的 extensions.position === 4 也按 @深度 处理）
 *   - position        ← position：数字 0 → before、1 → middle、其余 → after；字符串 before* → before、
 *                       middle* / mid* → middle、after* → after；缺省 after
 *                       （角色卡条目顶层常见 before_char / after_char，缺失时才回退 extensions.position：
 *                        0 → before，其余 → after；4 只表示 @深度）
 *   - depth           ← depth（缺省 4，clamp 0–20）；角色卡可放在 extensions.depth
 *   - depthRole       ← depthRole / depth_role / role：0→system、1→user、2→assistant 或字符串；缺省 system；
 *                       角色卡可放在 extensions.role
 *   - scanDepth       ← scanDepth / scan_depth（缺省 6，clamp 1–30；角色卡可放在 extensions.scan_depth，
 *                       或继承 character_book.scan_depth）
 *   - caseSensitive   ← caseSensitive / case_sensitive（缺省 false；角色卡可放在 extensions.case_sensitive）
 * 模块（module）不来自条目：由调用方按「模块输入框 → 导入 · <来源名>」统一传入。
 *
 * 二、普通文档切条（无 JSON 结构时）：
 *   - 以 Markdown 标题（# ~ ######）、`【标题】`、`第X章/节/条/回/卷/部/篇`、`一、二、`、
 *     `（一）（二）`、`1.`/`1、` 等行作为条目边界；标题做条目名 `${来源} · ${标题}`，
 *     正文 = 标题行 + 该节内容（保留空行分段）；超长小节再按段落拆成 `${标题}（续2）`…；
 *     只有标题没有正文的小节（如 `# 角色设定` 后紧跟 `## 人物`）在有正文小节时跳过；
 *   - 没有任何结构标题时：按段落贪心合并到 ~600–1000 字（上限 1000），命名 `${来源} · 第N段`；
 *   - 标题前的前言单独成条：`${来源} · 开篇`（多段时 `开篇1`、`开篇2`…）。
 *
 * 三、导出（可选）：`exportWorldbookJson` 把当前条目导出为 ST World Info 风格 `{ entries: { "0": {...} } }`，
 *     与上面的导入映射互逆（position：before→0、middle→1、after→2、depth→4）。
 *
 * 本模块是纯函数（不依赖 DOM / 网络），组件只负责取文本与逐条 createStyleRule。
 */
import type {
  StyleDepthRole,
  StyleInjectAt,
  StylePosition,
  StyleRuleDTO,
  StyleRuleInput,
} from './api/styleRules';
import {
  DEFAULT_DEPTH,
  DEFAULT_DEPTH_ROLE,
  DEFAULT_INJECT_AT,
  DEFAULT_PRIORITY,
  DEPTH_MAX,
  DEPTH_MIN,
} from './api/styleRules';

/* ------------------------------------------------------------------ *
 * 类型
 * ------------------------------------------------------------------ */

export type WorldbookFormat = 'sillytavern' | 'world_book' | 'character_card' | 'array';

export const WORLDBOOK_FORMAT_LABEL: Record<WorldbookFormat, string> = {
  sillytavern: 'SillyTavern World Info',
  world_book: '小手机世界书（world_book）',
  character_card: 'SillyTavern 角色卡（character_book）',
  array: '通用条目数组',
};

/** 映射后的结构化条目（字段与 createStyleRule 对齐，module 由调用方补） */
export interface ParsedWorldbookEntry {
  name: string;
  content: string;
  keys: string;
  constant: boolean;
  enabled: boolean;
  sortOrder: number;
  priority: number;
  injectAt: StyleInjectAt;
  depth: number;
  depthRole: StyleDepthRole;
  position: StylePosition;
  scanDepth: number;
  caseSensitive: boolean;
}

export interface ParsedWorldbook {
  format: WorldbookFormat;
  formatLabel: string;
  entries: ParsedWorldbookEntry[];
  /** 原始条目数（含被跳过） */
  rawCount: number;
  /** 无正文 / 非对象而被跳过的条数 */
  skipped: number;
  /** 顶层名称（若有；可作为缺省来源名） */
  title: string;
}

export interface ParseWorldbookOptions {
  /** 条目未显式给出 enabled/disable 时的缺省启用状态（默认 true） */
  defaultEnabled?: boolean;
}

/** 文档切出来的单条（name 已带 `${来源} · ` 前缀，content 含标题行） */
export interface WorldbookDocPart {
  /** 条目标题（不带来源前缀） */
  title: string;
  /** 写入世界书的条目名：`${来源} · ${标题}` */
  name: string;
  /** 条目正文（标题行 + 该节内容；纯段落模式下就是合并后的段落） */
  content: string;
  kind: 'heading' | 'preamble' | 'paragraph';
}

export interface WorldbookDocResult {
  /** headings = 识别到结构标题并逐节切；paragraphs = 无结构，按段落合并 */
  strategy: 'headings' | 'paragraphs';
  /** 识别到的结构标题数 */
  headingCount: number;
  parts: WorldbookDocPart[];
}

/* ------------------------------------------------------------------ *
 * 通用小工具
 * ------------------------------------------------------------------ */

type UnknownRecord = Record<string, unknown>;

function isRecord(v: unknown): v is UnknownRecord {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function asTrimmed(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}

/** 依次取第一个非空文本字段 */
function pickText(raw: UnknownRecord, fields: string[]): string {
  for (const f of fields) {
    const s = asTrimmed(raw[f]);
    if (s) return s;
  }
  return '';
}

function toNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function toBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') {
    if (v === 0) return false;
    if (v === 1) return true;
    return undefined;
  }
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
    if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
  }
  return undefined;
}

function clampInt(v: number, min: number, max: number): number {
  const n = Math.round(v);
  return Math.min(max, Math.max(min, n));
}

/* ------------------------------------------------------------------ *
 * JSON 结构化世界书：字段映射
 * ------------------------------------------------------------------ */

/** 关键词：数组或字符串（逗号/顿号/换行分隔）→ 统一 `, ` 连接、去重 */
function joinKeys(v: unknown): string {
  const items: string[] = [];
  if (Array.isArray(v)) {
    for (const x of v) {
      const s = asTrimmed(x);
      if (s) items.push(s);
    }
  } else if (typeof v === 'string') {
    for (const part of v.split(/[,，、\n\r]+/)) {
      const s = part.trim();
      if (s) items.push(s);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of items) {
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out.join(', ');
}

function splitKeyList(raw: string): string[] {
  return String(raw ?? '')
    .split(/[,，、\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveConstant(raw: UnknownRecord): boolean {
  const c = toBool(raw.constant);
  if (c !== undefined) return c;
  const a = toBool(raw.always);
  if (a !== undefined) return a;
  // 小手机：triggerType = 'always'（始终触发）| 'keyword'（关键词触发）
  const tt = raw.triggerType ?? raw.trigger_type;
  if (typeof tt === 'string') {
    const s = tt.trim().toLowerCase();
    if (s === 'always' || s === 'constant' || s === '常驻') return true;
    if (s === 'keyword' || s === 'keywords' || s === '关键词') return false;
  }
  return false;
}

function resolveEnabled(raw: UnknownRecord, defaultEnabled: boolean): boolean {
  const en = toBool(raw.enabled);
  if (en !== undefined) return en;
  const dis = toBool(raw.disable);
  if (dis !== undefined) return !dis;
  return defaultEnabled;
}

function isDepthToken(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const s = v.trim().toLowerCase();
  return s === 'depth' || s === 'at_depth' || s === 'at-depth' || s === 'atdepth' || s === 'in_chat' || s === 'in-chat';
}

/**
 * injectAt：显式 injectAt/inject_at 优先；否则按 ST position 语义：
 * 数字 4 / 字符串 depth、at_depth、in_chat → 'depth'；其它 → 'prompt'。
 */
function resolveInjectAt(injectRaw: unknown, positionRaw: unknown): StyleInjectAt {
  if (typeof injectRaw === 'string') {
    const s = injectRaw.trim().toLowerCase();
    if (isDepthToken(s)) return 'depth';
    if (s === 'prompt' || s === 'system' || s === 'before' || s === 'middle' || s === 'after') return 'prompt';
  }
  if (typeof positionRaw === 'number') {
    return positionRaw === 4 ? 'depth' : DEFAULT_INJECT_AT;
  }
  if (typeof positionRaw === 'string') {
    const s = positionRaw.trim().toLowerCase();
    if (isDepthToken(s)) return 'depth';
    if (/^\d+$/.test(s)) return Number(s) === 4 ? 'depth' : DEFAULT_INJECT_AT;
  }
  return DEFAULT_INJECT_AT;
}

/**
 * position（prompt 注入时插在角色设定的前/中/后）：
 * 数字 0 → before、1 → middle、其它 → after；字符串 before* → before、middle* / mid* → middle、
 * after* → after（小手机 before_user / after_system / before_assistant 按首段归类）；缺省 after。
 */
function resolvePosition(v: unknown): StylePosition {
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v === 0) return 'before';
    if (v === 1) return 'middle';
    return 'after';
  }
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      if (n === 0) return 'before';
      if (n === 1) return 'middle';
      return 'after';
    }
    if (s === '前') return 'before';
    if (s === '中') return 'middle';
    if (s === '后') return 'after';
    if (s.startsWith('before')) return 'before';
    if (s === 'middle' || s === 'mid' || s.startsWith('middle') || s.startsWith('mid')) return 'middle';
    if (s.startsWith('after')) return 'after';
  }
  return 'after';
}

/** depthRole：depthRole/depth_role/role；数字 0→system、1→user、2→assistant 或字符串 */
function resolveDepthRole(raw: UnknownRecord): StyleDepthRole {
  const v = raw.depthRole ?? raw.depth_role ?? raw.role;
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v === 1) return 'user';
    if (v === 2) return 'assistant';
    return 'system';
  }
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === '1' || s === 'user') return 'user';
    if (s === '2' || s === 'assistant' || s === 'char' || s === 'character' || s === 'ai') return 'assistant';
    if (s === '0' || s === 'system' || s === 'sys') return 'system';
  }
  return DEFAULT_DEPTH_ROLE;
}

/** 角色卡条目把 position / depth / role 等放在 extensions 里（也容忍 ext 简写） */
function entryExtensions(raw: UnknownRecord): UnknownRecord {
  if (isRecord(raw.extensions)) return raw.extensions;
  if (isRecord(raw.ext)) return raw.ext;
  return {};
}

/**
 * 单条原始条目 → ParsedWorldbookEntry（content 已保证非空）。
 * `bookScanDepth` 是角色卡 character_book.scan_depth（条目自己没写 scanDepth 时才继承）。
 */
function mapRawEntry(
  raw: UnknownRecord,
  index: number,
  defaultEnabled: boolean,
  bookScanDepth?: number,
): ParsedWorldbookEntry {
  const ext = entryExtensions(raw);
  const nameRaw = pickText(raw, ['comment', 'title', 'name']);
  const name = nameRaw ? nameRaw.slice(0, 80) : `第${index + 1}条`;
  const content = pickText(raw, ['content', 'text', 'body']);
  const keys = joinKeys(raw.key) || joinKeys(raw.keys) || joinKeys(raw.keywords);

  const order = toNumber(raw.order) ?? toNumber(raw.sortOrder) ?? toNumber(raw.insertion_order);
  const sortOrder = order !== undefined ? Math.round(order) : (index + 1) * 10;

  const priorityRaw = toNumber(raw.priority);
  const priority = priorityRaw !== undefined ? clampInt(priorityRaw, -1_000_000, 1_000_000) : DEFAULT_PRIORITY;

  const depthRaw = toNumber(raw.depth) ?? toNumber(ext.depth);
  const depth = depthRaw !== undefined ? clampInt(depthRaw, DEPTH_MIN, DEPTH_MAX) : DEFAULT_DEPTH;

  const scanRaw =
    toNumber(raw.scanDepth) ??
    toNumber(raw.scan_depth) ??
    toNumber(ext.scanDepth) ??
    toNumber(ext.scan_depth) ??
    bookScanDepth;
  const scanDepth = scanRaw !== undefined ? clampInt(scanRaw, 1, 30) : 6;

  // 是否进 @深度：显式 injectAt 最优先；否则顶层 position（数字 4 / depth 字样），
  // 再看角色卡条目 extensions.position（数字 4，或 depth 字样）。顶层 before_char 不会盖掉它。
  const injectRaw = raw.injectAt ?? raw.inject_at;
  const extInjectRaw = ext.injectAt ?? ext.inject_at;
  let injectAt: StyleInjectAt;
  if (injectRaw !== undefined || extInjectRaw !== undefined) {
    injectAt = resolveInjectAt(injectRaw ?? extInjectRaw, undefined);
  } else {
    injectAt =
      resolveInjectAt(undefined, raw.position) === 'depth' || resolveInjectAt(undefined, ext.position) === 'depth'
        ? 'depth'
        : DEFAULT_INJECT_AT;
  }

  // prompt 注入时的前/中/后：顶层 position/stylePosition 优先；缺失时回退 extensions.position
  // （ST 语义 0=before_char，1=after_char，2=top，3=bottom，4=at_depth；这里只分前 / 后）。
  const extPosition = toNumber(ext.position);
  const positionRaw =
    raw.position ?? raw.stylePosition ?? (extPosition !== undefined ? (extPosition === 0 ? 0 : 2) : undefined);

  const roleRaw = raw.depthRole ?? raw.depth_role ?? raw.role ?? ext.depthRole ?? ext.depth_role ?? ext.role;
  const caseRaw =
    toBool(raw.caseSensitive) ??
    toBool(raw.case_sensitive) ??
    toBool(ext.caseSensitive) ??
    toBool(ext.case_sensitive) ??
    false;

  return {
    name,
    content,
    keys,
    constant: resolveConstant(raw),
    enabled: resolveEnabled(raw, defaultEnabled),
    sortOrder,
    priority,
    injectAt,
    depth,
    depthRole: resolveDepthRole({ role: roleRaw }),
    position: resolvePosition(positionRaw),
    scanDepth,
    caseSensitive: caseRaw,
  };
}

/** 角色卡 v2 / v3 的 spec 标记（大小写、首尾空格容忍） */
function isCharacterCardSpec(spec: string): boolean {
  return spec === 'chara_card_v2' || spec === 'chara_card_v3';
}

/**
 * 从角色卡外壳里取出带 entries 的 character_book：
 *   - spec = chara_card_v2 / chara_card_v3：只认 data.character_book（也容忍顶层）；
 *   - 无 spec：认顶层 character_book，以及 data.character_book；
 *   - 其它 spec：只认顶层 character_book（不把无关结构误判成角色卡）。
 */
function pickCharacterBook(data: UnknownRecord, spec: string): UnknownRecord | null {
  const cardData = isRecord(data.data) ? data.data : null;
  const inner = cardData && isRecord(cardData.character_book) ? cardData.character_book : null;
  const top = isRecord(data.character_book) ? data.character_book : null;
  const hasEntries = (b: UnknownRecord | null): b is UnknownRecord =>
    !!b && (Array.isArray(b.entries) || isRecord(b.entries));
  if (isCharacterCardSpec(spec)) {
    if (hasEntries(inner)) return inner;
    if (hasEntries(top)) return top;
    return null;
  }
  if (hasEntries(top)) return top;
  if (spec === '' && hasEntries(inner)) return inner;
  return null;
}

/* ------------------------------------------------------------------ *
 * JSON 解析入口
 * ------------------------------------------------------------------ */

/**
 * 尝试把文本识别为结构化世界书 JSON。
 * 不是 JSON / 不是可识别的世界书结构 / 没有任何带正文的条目 → 返回 null（调用方回退到文档切条）。
 */
export function parseWorldbookJson(raw: string, opts: ParseWorldbookOptions = {}): ParsedWorldbook | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const head = text[0];
  if (head !== '{' && head !== '[') return null;

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }

  const defaultEnabled = opts.defaultEnabled !== false;
  let format: WorldbookFormat = 'array';
  let rawEntries: unknown[] = [];
  let title = '';
  let cardBookScanDepth: number | undefined;

  if (Array.isArray(data)) {
    format = 'array';
    rawEntries = data;
  } else if (isRecord(data)) {
    const type = typeof data.type === 'string' ? data.type.trim().toLowerCase() : '';
    const entriesField = data.entries;
    const hasEntries = Array.isArray(entriesField) || isRecord(entriesField);
    title = pickText(data, ['name', 'title']).slice(0, 60);
    const spec = typeof data.spec === 'string' ? data.spec.trim().toLowerCase() : '';
    const isCardSpec = isCharacterCardSpec(spec);
    // 角色卡：{ spec: 'chara_card_v2' | 'chara_card_v3', data: { name?, character_book } }，
    // 或顶层 { character_book: { entries } }（以及无 spec 的 { data: { character_book } }）。
    const cardBook = pickCharacterBook(data, spec);
    if (isCardSpec && !cardBook) {
      // 是角色卡但没有可用的 character_book（没有世界书 / entries 为空）：
      // 返回 null 走文本兜底或原有「未识别」提示，不把人物描述误当世界书导入。
      return null;
    }
    if (cardBook) {
      const cardEntries = cardBook.entries;
      const cardData = isRecord(data.data) ? data.data : null;
      format = 'character_card';
      rawEntries = Array.isArray(cardEntries) ? cardEntries : Object.values(cardEntries as UnknownRecord);
      // 来源名优先用角色名（data.name），其次世界书名（character_book.name），再次顶层 name/title
      title = (
        (cardData ? pickText(cardData, ['name']) : '') ||
        pickText(cardBook, ['name']) ||
        pickText(data, ['name', 'title'])
      ).slice(0, 60);
      // character_book.scan_depth 作为条目未写 scanDepth 时的缺省值（clamp 1–30）
      const bookScanRaw = toNumber(cardBook.scan_depth) ?? toNumber(cardBook.scanDepth);
      cardBookScanDepth = bookScanRaw !== undefined ? clampInt(bookScanRaw, 1, 30) : undefined;
    } else if (type === 'world_book' || type === 'worldbook' || type === 'world-book' || type === 'world book') {
      // 小手机世界书导出（也容忍 entries 为对象）
      if (!hasEntries) return null;
      format = 'world_book';
      rawEntries = Array.isArray(entriesField) ? entriesField : Object.values(entriesField as UnknownRecord);
    } else if (hasEntries) {
      if (isRecord(entriesField)) {
        // ST World Info 标准导出：{ entries: { "0": {...}, "1": {...} } }
        format = 'sillytavern';
        rawEntries = Object.values(entriesField);
      } else {
        // { entries: [...] }：ST 数组形态，或未带 type 的小手机导出
        const list = entriesField as unknown[];
        const records = list.filter(isRecord);
        const looksXsj = records.some(
          (e) => ('triggerType' in e || 'trigger_type' in e || 'keywords' in e) && !('key' in e) && !('comment' in e),
        );
        const looksSt = records.some((e) => 'key' in e || 'comment' in e || 'uid' in e);
        format = looksXsj && !looksSt ? 'world_book' : 'sillytavern';
        rawEntries = list;
      }
    } else if (pickText(data, ['content', 'text', 'body'])) {
      // 单个条目对象
      format = 'array';
      rawEntries = [data];
    } else {
      return null;
    }
  } else {
    return null;
  }

  const entries: ParsedWorldbookEntry[] = [];
  let skipped = 0;
  rawEntries.forEach((item, index) => {
    if (!isRecord(item)) {
      skipped++;
      return;
    }
    const content = pickText(item, ['content', 'text', 'body']);
    if (!content) {
      skipped++;
      return;
    }
    entries.push(mapRawEntry(item, index, defaultEnabled, format === 'character_card' ? cardBookScanDepth : undefined));
  });
  if (!entries.length) return null;

  return {
    format,
    formatLabel: WORLDBOOK_FORMAT_LABEL[format],
    entries,
    rawCount: rawEntries.length,
    skipped,
    title,
  };
}

/** 结构化条目 → createStyleRule 入参（保留关键词/常驻/深度/角色/优先级/排序） */
export function worldbookEntryToRuleInput(entry: ParsedWorldbookEntry, module: string): StyleRuleInput {
  return {
    name: entry.name,
    content: entry.content,
    position: entry.position,
    enabled: entry.enabled,
    sortOrder: entry.sortOrder,
    module,
    keys: entry.keys,
    constant: entry.constant,
    caseSensitive: entry.caseSensitive,
    scanDepth: entry.scanDepth,
    injectAt: entry.injectAt,
    depth: entry.depth,
    depthRole: entry.depthRole,
    priority: entry.priority,
  };
}

/* ------------------------------------------------------------------ *
 * 文档切条：结构标题 → 条目；无结构 → 段落合并到 600–1000 字
 * ------------------------------------------------------------------ */

/** 无结构文档按段落合并的单条上限（尽量落在 600–1000 字之间） */
const DOC_MAX_CHARS = 1000;
/** 结构化小节正文超过该值时再拆成多条（标题（续2）…） */
const DOC_SECTION_MAX_CHARS = 1000;
/** 标题行最长多少字仍当作标题（超过视为正文） */
const DOC_HEADING_MAX_CHARS = 48;
/** 条目名里标题的最大长度 */
const DOC_TITLE_MAX_CHARS = 36;

interface HeadingMatch {
  /** 条目标题（已去掉 Markdown # / 【】/** 等标记） */
  title: string;
  /** 标题行里紧跟的正文（如 `【人物】白起` 的「白起」） */
  rest: string;
}

function shortTitle(title: string): string {
  const t = title.trim();
  return t.length > DOC_TITLE_MAX_CHARS ? `${t.slice(0, DOC_TITLE_MAX_CHARS)}…` : t;
}

function normalizeDocText(text: string): string {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 判断一行是否是结构标题（条目边界）：
 *  - Markdown 标题：`#` ~ `######`；`**加粗整行**`；
 *  - `【标题】`（可跟正文，如 `【人物】白起`）；
 *  - `第X章 / 第X节 / 第X条 / 第X回 / 第X卷 / 第X部 / 第X篇`；
 *  - 中文枚举：`一、二、`、`（一）（二）`；阿拉伯枚举：`1.` / `1、` / `1)`（行长度受限，避免长正文误判）。
 */
function matchHeading(line: string): HeadingMatch | null {
  const raw = line.trim();
  if (!raw) return null;

  // 1) Markdown 标题
  const md = /^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(raw);
  if (md) {
    const title = md[2].trim();
    if (title) return { title, rest: '' };
  }
  // 2) 整行加粗 **标题**
  const bold = /^\*\*([^*\n]{1,40})\*\*\s*$/.exec(raw);
  if (bold) {
    const title = bold[1].trim();
    if (title) return { title, rest: '' };
  }
  // 3) 【标题】行（可带正文）
  const bracket = /^【([^】\n]{1,40})】\s*[:：]?\s*(.*)$/.exec(raw);
  if (bracket) {
    const title = bracket[1].trim();
    if (title) return { title, rest: bracket[2].trim() };
  }
  if (raw.length <= DOC_HEADING_MAX_CHARS) {
    // 4) 第X章 / 第X节 / 第X条 …
    if (/^第\s*[0-9零〇一二三四五六七八九十百千万两]+\s*[章节条回卷部篇](?:\s|[:：.、·\-—]|$)/.test(raw)) {
      return { title: raw, rest: '' };
    }
    // 5) 一、二、… / （一）（二）…
    if (/^[一二三四五六七八九十百]{1,3}[、.．]\s*\S/.test(raw)) return { title: raw, rest: '' };
    if (/^[（(][一二三四五六七八九十百]{1,3}[）)]\s*\S/.test(raw)) return { title: raw, rest: '' };
    // 6) 1. / 1、 / 1) …（`1.` 后面紧跟数字的如 1.5 不当作标题）
    if (/^\d{1,3}(?:[、)）]|[.．](?!\d))\s*\S/.test(raw)) return { title: raw, rest: '' };
  }
  return null;
}

/** 超长文本硬切：均衡切成 n 块（每块 ≤ maxChars，避免出现极小的尾巴块） */
function hardWrap(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const n = Math.ceil(text.length / maxChars);
  const size = Math.ceil(text.length / n);
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

/**
 * 长段落先按句末标点/换行切句，再均衡合并成若干块（每块 ≤ maxChars，尽量落在 600–1000 字，
 * 不会因为末尾只剩一两句就切出一个几十字的碎块）。
 */
function splitLongParagraph(text: string, maxChars: number): string[] {
  const sentences = text.match(/[^。！？!?；;…\n]*(?:[。！？!?；;…]+|\n+|$)/g) ?? [text];
  const pieces: string[] = [];
  for (const rawSentence of sentences) {
    if (!rawSentence) continue;
    for (const piece of hardWrap(rawSentence, maxChars)) if (piece) pieces.push(piece);
  }
  if (!pieces.length) return [];
  const total = pieces.reduce((n, s) => n + s.length, 0);
  if (total <= maxChars) {
    const only = pieces.join('').trim();
    return only ? [only] : [];
  }
  // 目标块数 n：每块尽量 ~85% 上限（约 850 字），再按 total/n 均衡
  const n = Math.max(2, Math.ceil(total / Math.max(1, Math.floor(maxChars * 0.85))));
  const target = Math.ceil(total / n);
  const out: string[] = [];
  let buf = '';
  const flush = () => {
    if (buf.trim()) out.push(buf.trim());
    buf = '';
  };
  for (const piece of pieces) {
    const reachedTarget = buf.length >= target && buf.length >= piece.length;
    if (buf && (buf.length + piece.length > maxChars || reachedTarget)) flush();
    buf += piece;
  }
  flush();
  return out;
}

/**
 * 把一段文本按空行分段落，贪心合并到不超过 maxChars 的块（约 600–1000 字）；
 * 单段超长时按句切/硬切。用于无结构文档与超长小节。
 */
function mergeParagraphs(text: string, maxChars: number = DOC_MAX_CHARS): string[] {
  const clean = normalizeDocText(text);
  if (!clean) return [];
  const paras = clean
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: string[] = [];
  let buf = '';
  const flush = () => {
    if (buf.trim()) out.push(buf.trim());
    buf = '';
  };
  for (const p of paras) {
    if (p.length > maxChars) {
      flush();
      for (const piece of splitLongParagraph(p, maxChars)) out.push(piece);
      continue;
    }
    if (buf && buf.length + p.length + 2 > maxChars) flush();
    buf = buf ? `${buf}\n\n${p}` : p;
  }
  flush();
  return out;
}

/** 生成不重复的条目名：`${来源} · ${标题}`；重名追加 `（2）`、`（3）`… */
function makePartName(base: string, title: string, used: Map<string, number>): string {
  const safeBase = base.trim() || '文档';
  const raw = `${safeBase} · ${title}`;
  const n = (used.get(raw) ?? 0) + 1;
  used.set(raw, n);
  return n === 1 ? raw : `${raw}（${n}）`;
}

interface RawSection {
  title: string;
  lines: string[];
  /** 标题行里紧跟的正文（如 `【人物】白起` 的「白起」） */
  rest: string;
}

/**
 * 普通文档切条（非 JSON 世界书时使用）。
 * @param raw   文档纯文本
 * @param base  来源名（来源名称输入框 / 文件名 / '粘贴内容'），用于条目名 `${base} · ${标题}`
 */
export function splitWorldbookDocument(raw: string, base: string): WorldbookDocResult {
  const clean = normalizeDocText(raw);
  const safeBase = (base || '').trim() || '文档';
  const used = new Map<string, number>();
  const parts: WorldbookDocPart[] = [];
  if (!clean) return { strategy: 'paragraphs', headingCount: 0, parts };

  // 1) 逐行扫描：结构标题开新节；其余行归入当前节（或开篇前言）
  const sections: RawSection[] = [];
  const preamble: string[] = [];
  let current: RawSection | null = null;
  for (const rawLine of clean.split('\n')) {
    const line = rawLine.replace(/[ \t]+$/g, '');
    const h = matchHeading(line);
    if (h) {
      current = { title: h.title, lines: [], rest: h.rest };
      sections.push(current);
      continue;
    }
    if (current) current.lines.push(line);
    else preamble.push(line);
  }

  const pushPart = (title: string, content: string, kind: WorldbookDocPart['kind']) => {
    const t = shortTitle(title);
    parts.push({ title: t, name: makePartName(safeBase, t, used), content: content.trim(), kind });
  };

  // 2) 开篇前言（第一个标题之前的内容）；只有存在结构标题时才算「开篇」，
  //    整篇无标题时下面的第 4 步按段落合并成 `第N段`。
  const preText = sections.length ? preamble.join('\n').trim() : '';
  if (preText) {
    const chunks = mergeParagraphs(preText, DOC_MAX_CHARS);
    chunks.forEach((chunk, i) => {
      const t = chunks.length === 1 ? '开篇' : `开篇${i + 1}`;
      pushPart(t, chunk, 'preamble');
    });
  }

  // 3) 各结构小节：内容 = 标题行 + 正文（保留正文里的空行分段）；超长小节按段落拆成「标题（续N）」。
  //    只有标题、没有任何正文的小节（如 `# 角色设定` 后紧跟 `## 人物`）在有正文小节存在时跳过，
  //    避免生成「只有标题」的空条目；若通篇都是标题则仍逐条保留。
  const bodyOf = (section: RawSection) => normalizeDocText([section.rest, ...section.lines].join('\n'));
  const withBody = sections.filter((s) => bodyOf(s) !== '');
  const effective = withBody.length ? withBody : sections;
  for (const section of effective) {
    const titleLine = section.title;
    const body = bodyOf(section);
    const full = body ? `${titleLine}\n${body}` : titleLine;
    if (full.length <= DOC_SECTION_MAX_CHARS) {
      pushPart(titleLine, full, 'heading');
      continue;
    }
    const chunks = mergeParagraphs(body || titleLine, DOC_MAX_CHARS);
    const list = chunks.length ? chunks : [titleLine];
    list.forEach((chunk, i) => {
      const t = i === 0 ? titleLine : `${titleLine}（续${i + 1}）`;
      pushPart(t, `${titleLine}\n${chunk}`, 'heading');
    });
  }

  // 4) 完全没有结构标题：按段落合并到 ~600–1000 字，命名 `第N段`（与旧版切段命名一致）
  if (!sections.length) {
    const chunks = mergeParagraphs(clean, DOC_MAX_CHARS);
    chunks.forEach((chunk, i) => pushPart(`第${i + 1}段`, chunk, 'paragraph'));
    return { strategy: 'paragraphs', headingCount: 0, parts };
  }

  return { strategy: 'headings', headingCount: sections.length, parts };
}

/* ------------------------------------------------------------------ *
 * 导出：当前条目 → ST World Info 风格 JSON（可选）
 * ------------------------------------------------------------------ */

/** 本项目 position → 导入映射的互逆值：before→0、middle→1、after→2；depth 用 4 */
const ST_POSITION_BY_STYLE: Record<StylePosition, number> = { before: 0, middle: 1, after: 2 };
const ST_ROLE_BY_DEPTH_ROLE: Record<StyleDepthRole, number> = { system: 0, user: 1, assistant: 2 };

/**
 * 把当前全部世界书条目导出为 ST World Info 风格 JSON（`{ entries: { "0": {...} } }`）。
 * 字段与本模块的导入映射互逆：comment/name、key、content、constant、order、position、
 * disable/enabled、depth、role、scanDepth、caseSensitive、priority 均可往返。
 */
export function exportWorldbookJson(rules: StyleRuleDTO[]): string {
  const sorted = [...rules].sort(
    (a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0),
  );
  const entries: Record<string, Record<string, unknown>> = {};
  sorted.forEach((r, i) => {
    const isDepth = r.injectAt === 'depth';
    const stylePos = ST_POSITION_BY_STYLE[r.position as StylePosition] ?? 2;
    entries[String(i)] = {
      uid: i,
      key: splitKeyList(r.keys),
      keysecondary: [],
      comment: r.name || '',
      content: r.content || '',
      constant: !!r.constant,
      vectorized: false,
      selective: true,
      selectiveLogic: 0,
      addMemo: true,
      order: Number.isFinite(Number(r.sortOrder)) ? Number(r.sortOrder) : i * 10,
      position: isDepth ? 4 : stylePos,
      disable: !r.enabled,
      excludeRecursion: false,
      preventRecursion: false,
      delayUntilRecursion: false,
      probability: 100,
      useProbability: true,
      depth: Number.isFinite(Number(r.depth)) ? clampInt(Number(r.depth), DEPTH_MIN, DEPTH_MAX) : DEFAULT_DEPTH,
      group: '',
      groupOverride: false,
      groupWeight: 100,
      scanDepth: Number.isFinite(Number(r.scanDepth)) ? clampInt(Number(r.scanDepth), 1, 30) : 6,
      caseSensitive: !!r.caseSensitive,
      matchWholeWords: null,
      useGroupScoring: null,
      automationId: '',
      role: ST_ROLE_BY_DEPTH_ROLE[r.depthRole as StyleDepthRole] ?? 0,
      sticky: 0,
      cooldown: 0,
      delay: 0,
      displayIndex: i,
      priority: Number.isFinite(Number(r.priority)) ? clampInt(Number(r.priority), -1_000_000, 1_000_000) : DEFAULT_PRIORITY,
      triggers: [],
      extensions: {},
    };
  });
  return JSON.stringify({ entries }, null, 2);
}

/* ------------------------------------------------------------------ *
 * 用量统计 re-export（R9-D）：实现在 ./worldbookUsage（纯函数，无 DOM/网络依赖）
 * ------------------------------------------------------------------ */
export {
  summarizeWorldbookUsage,
  worldbookUsageWarnings,
  formatWorldbookChars,
  WORLDBOOK_SYSTEM_WARN_CHARS,
  WORLDBOOK_DEPTH_MAX_ENTRIES,
  WORLDBOOK_DEPTH_MAX_CHARS,
} from './worldbookUsage';
export type {
  WorldbookUsage,
  WorldbookUsageRule,
  WorldbookUsageWarning,
  WorldbookUsageWarningInput,
  WorldbookUsageWarningKind,
} from './worldbookUsage';
