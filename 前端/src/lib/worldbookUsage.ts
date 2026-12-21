/**
 * 世界书用量统计（R9-D，2026-12-21）：纯函数，不依赖 DOM / 网络 / 后端代码，
 * 给「世界书条目」面板顶部的用量条与提醒提供数字，也供单测直接验证。
 *
 * 口径与后端保持一致（数值改动时两边要一起改）：
 *   - 后端 `routes/styleRules.ts`：`DEPTH_MAX_ENTRIES = 8`、`DEPTH_MAX_CHARS = 6000`；
 *   - 「常驻」= `constant === true` 或关键词拆开后为空（只填了逗号/顿号/换行也算空），
 *     对应 `ruleHits()`：`if (r.constant || keys.length === 0) return true;`；
 *   - 系统提示词 = `injectAt !== 'depth'` 的已启用条目（DTO 里是 'prompt'，旧数据可能为空），
 *     常驻与关键词条目都在其中；关键词条目命中才带；
 *   - 深度 = `injectAt === 'depth'` 的已启用条目：每轮最多 8 条、合计最多 6000 字
 *     （按 priority 从高到低取，选满即止；超长条目会被跳过，系统提示词不受这个预算限制）；
 *   - 字数按 `content.length`（与后端预算用的 `.length` 一致；1 个 emoji 算 2）。
 *
 * `tokenEstimate` 只是粗略估算：按中文约 1 字 ≈ 1 token 计，且假设系统提示词全部启用、
 * 关键词全部命中、全部深度条目都能进预算 —— 实际每轮只会更少。不是精确 tokenizer。
 */

/** 已启用的系统提示词（常驻 + 关键词）合计超过该字数时提醒（约 2 万字） */
export const WORLDBOOK_SYSTEM_WARN_CHARS = 20000;
/** @深度 每轮最多注入的条数（与后端 DEPTH_MAX_ENTRIES 一致） */
export const WORLDBOOK_DEPTH_MAX_ENTRIES = 8;
/** @深度 每轮最多注入的合计字数（与后端 DEPTH_MAX_CHARS 一致） */
export const WORLDBOOK_DEPTH_MAX_CHARS = 6000;

/**
 * 统计所需的最小条目结构：StyleRuleDTO 等带额外字段的对象可直接传入
 * （结构化类型，只读这里用到的字段；不锁定额外字段）。
 */
export interface WorldbookUsageRule {
  enabled: boolean;
  injectAt?: string | null;
  keys?: string | null;
  constant?: boolean | null;
  content?: string | null;
  depth?: number | null;
  depthRole?: string | null;
  priority?: number | null;
}

export interface WorldbookUsage {
  /** 全部条目数（含已停用） */
  total: number;
  /** 已启用条数 */
  enabled: number;
  /** 已启用的系统提示词条目数（injectAt !== 'depth'） */
  systemCount: number;
  /** 已启用系统提示词条目的正文总字数 */
  systemChars: number;
  /** 其中「常驻」条目（constant 或关键词为空）的正文总字数 */
  alwaysChars: number;
  /** 其中「关键词触发」条目的正文总字数 */
  keywordChars: number;
  /** 已启用的 @深度 条目数 */
  depthCount: number;
  /** 已启用 @深度 条目的正文总字数（未套用每轮 6000 字预算，是存量） */
  depthChars: number;
  /** 已启用且单条正文超过 6000 字的深度条目数（这类条目基本选不中） */
  depthOverBudgetCount: number;
  /** 已启用深度条目超出每轮 8 条上限的数量（Math.max(0, depthCount - 8)） */
  depthOverflowCount: number;
  /** 系统提示词合计是否超过 20000 字提醒线 */
  systemOverWarn: boolean;
  /** 粗估「满命中」时每轮要带的字数（≈ token 数；见文件头说明） */
  tokenEstimate: number;
}

export type WorldbookUsageWarningKind = 'system-over-warn' | 'depth-over-budget' | 'depth-overflow';

export interface WorldbookUsageWarning {
  kind: WorldbookUsageWarningKind;
  text: string;
}

export type WorldbookUsageWarningInput = Pick<
  WorldbookUsage,
  'systemChars' | 'alwaysChars' | 'keywordChars' | 'depthCount' | 'depthOverBudgetCount' | 'depthOverflowCount'
>;

/** 与后端 splitKeys 相同的拆分口径：逗号 / 中文逗号 / 顿号 / 换行 */
function splitKeys(raw: string | null | undefined): string[] {
  return String(raw ?? '')
    .split(/[,，、\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 常驻判定：constant 为 true，或关键词拆开后为空（与后端 ruleHits 一致） */
function isAlways(rule: WorldbookUsageRule): boolean {
  return rule.constant === true || splitKeys(rule.keys).length === 0;
}

/**
 * 字数展示：1 万以下用千分位（8,000），1 万及以上用「x.x 万」（1.2 万、2 万）。
 * 只是展示口径；统计/警告判断始终用原始数字。
 */
export function formatWorldbookChars(n: number): string {
  const v = Math.max(0, Math.round(Number.isFinite(n) ? n : 0));
  if (v >= 10000) {
    const wan = v / 10000;
    const s = wan >= 100 ? String(Math.round(wan)) : wan.toFixed(1).replace(/\.0$/, '');
    return `${s} 万`;
  }
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 带「字」单位的展示：2 万字、1.2 万字、8,001 字（「万」后不留空格，读起来更顺） */
export function formatWorldbookCharsWithUnit(n: number): string {
  const s = formatWorldbookChars(n);
  return s.endsWith('万') ? `${s}字` : `${s} 字`;
}

/**
 * 汇总世界书用量：只统计 enabled === true 的条目；已停用的不计入任何数字。
 * 只做一次线性遍历；纯函数，可在 useMemo 里按 rules 引用缓存。
 */
export function summarizeWorldbookUsage(rules: readonly WorldbookUsageRule[]): WorldbookUsage {
  let enabled = 0;
  let systemCount = 0;
  let systemChars = 0;
  let alwaysChars = 0;
  let keywordChars = 0;
  let depthCount = 0;
  let depthChars = 0;
  let depthOverBudgetCount = 0;

  for (const rule of rules) {
    if (rule.enabled !== true) continue;
    enabled++;
    const chars = typeof rule.content === 'string' ? rule.content.length : 0;
    if (rule.injectAt === 'depth') {
      depthCount++;
      depthChars += chars;
      if (chars > WORLDBOOK_DEPTH_MAX_CHARS) depthOverBudgetCount++;
    } else {
      systemCount++;
      systemChars += chars;
      if (isAlways(rule)) alwaysChars += chars;
      else keywordChars += chars;
    }
  }

  return {
    total: rules.length,
    enabled,
    systemCount,
    systemChars,
    alwaysChars,
    keywordChars,
    depthCount,
    depthChars,
    depthOverBudgetCount,
    depthOverflowCount: Math.max(0, depthCount - WORLDBOOK_DEPTH_MAX_ENTRIES),
    systemOverWarn: systemChars > WORLDBOOK_SYSTEM_WARN_CHARS,
    tokenEstimate: systemChars + depthChars,
  };
}

/**
 * 生成警告文案（顺序固定：系统提示词超量 → 深度单条超长 → 深度条数超限）。
 * 没有警告时返回空数组。文案里的预算数字取自上面的常量，和提示条保持一致。
 */
export function worldbookUsageWarnings(u: WorldbookUsageWarningInput): WorldbookUsageWarning[] {
  const out: WorldbookUsageWarning[] = [];
  if (u.systemChars > WORLDBOOK_SYSTEM_WARN_CHARS) {
    out.push({
      kind: 'system-over-warn',
      text:
        `已启用的系统提示词条目约 ${formatWorldbookCharsWithUnit(u.systemChars)}` +
        `（常驻 ${formatWorldbookCharsWithUnit(u.alwaysChars)} + 关键词 ${formatWorldbookCharsWithUnit(u.keywordChars)}）：` +
        '常驻每轮必带，关键词命中就带；开太多/太长会占上下文、拖慢回复，建议只常驻最核心的，其余改成关键词触发或先停用。',
    });
  }
  if (u.depthOverBudgetCount > 0) {
    out.push({
      kind: 'depth-over-budget',
      text:
        `有 ${u.depthOverBudgetCount} 条已启用的深度条目单条超过 ${WORLDBOOK_DEPTH_MAX_CHARS} 字：` +
        `@深度 每轮最多选 ${WORLDBOOK_DEPTH_MAX_CHARS} 字，超长条目可能不会被选中。` +
        '长条目建议改为『系统提示词』+ 关键词触发，或拆成几条。',
    });
  }
  if (u.depthOverflowCount > 0) {
    out.push({
      kind: 'depth-overflow',
      text:
        `已启用 ${u.depthCount} 条深度条目：每轮最多注入 ${WORLDBOOK_DEPTH_MAX_ENTRIES} 条` +
        '（按优先级从高到低取）。',
    });
  }
  return out;
}
