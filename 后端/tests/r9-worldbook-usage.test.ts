/**
 * R9-D 世界书用量统计（前端纯函数）单测。
 * 运行：cd 后端; npx tsx --test tests/r9-worldbook-usage.test.ts
 *
 * 口径对齐后端 routes/styleRules.ts：
 *   - 只算 enabled === true；
 *   - 「常驻」= constant === true 或关键词拆开后为空（只有逗号/顿号/换行也算空）；
 *   - injectAt === 'depth' 才算 @深度，其余（'prompt' / 'system' / 缺省 / null）都是系统提示词；
 *   - 深度预算：每轮最多 8 条、合计 6000 字；单条 content.length > 6000 → 超长条目；
 *   - 系统提示词提醒线：20000 字（严格大于才提醒）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WORLDBOOK_SYSTEM_WARN_CHARS,
  WORLDBOOK_DEPTH_MAX_ENTRIES,
  WORLDBOOK_DEPTH_MAX_CHARS,
  summarizeWorldbookUsage,
  worldbookUsageWarnings,
  formatWorldbookChars,
  formatWorldbookCharsWithUnit,
  type WorldbookUsageRule,
} from '../../前端/src/lib/worldbookUsage.ts';

function rule(partial: Partial<WorldbookUsageRule> = {}): WorldbookUsageRule {
  return { enabled: true, injectAt: 'prompt', keys: '', constant: false, content: '', ...partial };
}

test('R9-D 用量常量与后端预算一致（20000 / 8 / 6000）', () => {
  assert.equal(WORLDBOOK_SYSTEM_WARN_CHARS, 20000);
  assert.equal(WORLDBOOK_DEPTH_MAX_ENTRIES, 8);
  assert.equal(WORLDBOOK_DEPTH_MAX_CHARS, 6000);
});

test('R9-D 空数组：全零、无警告、tokenEstimate 0', () => {
  const u = summarizeWorldbookUsage([]);
  assert.deepEqual(u, {
    total: 0,
    enabled: 0,
    systemCount: 0,
    systemChars: 0,
    alwaysChars: 0,
    keywordChars: 0,
    depthCount: 0,
    depthChars: 0,
    depthOverBudgetCount: 0,
    depthOverflowCount: 0,
    systemOverWarn: false,
    tokenEstimate: 0,
  });
  assert.deepEqual(worldbookUsageWarnings(u), []);
});

test('R9-D 全停用：不计入任何数字，也不出警告', () => {
  const rules: WorldbookUsageRule[] = [
    rule({ enabled: false, constant: true, content: 'x'.repeat(25000) }),
    rule({ enabled: false, injectAt: 'depth', content: 'y'.repeat(7000), priority: 999 }),
    rule({ enabled: false, injectAt: 'depth', content: 'z'.repeat(10) }),
  ];
  const u = summarizeWorldbookUsage(rules);
  assert.equal(u.total, 3);
  assert.equal(u.enabled, 0);
  assert.equal(u.systemCount, 0);
  assert.equal(u.systemChars, 0);
  assert.equal(u.alwaysChars, 0);
  assert.equal(u.keywordChars, 0);
  assert.equal(u.depthCount, 0);
  assert.equal(u.depthChars, 0);
  assert.equal(u.depthOverBudgetCount, 0);
  assert.equal(u.depthOverflowCount, 0);
  assert.equal(u.systemOverWarn, false);
  assert.equal(u.tokenEstimate, 0);
  assert.deepEqual(worldbookUsageWarnings(u), []);
});

test('R9-D 只算启用；常驻 / 关键词分流；深度不计入系统提示词', () => {
  const rules: WorldbookUsageRule[] = [
    // 常驻：constant === true（带不带关键词都算常驻）
    rule({ constant: true, keys: '', content: 'a'.repeat(300) }),
    rule({ constant: true, keys: '雾港, 灯塔', content: 'b'.repeat(10) }),
    // 常驻：constant false 但关键词只填了分隔符 / 空白 → 拆完为空，与后端一致
    rule({ constant: false, keys: ' , ， 、\n ', content: 'c'.repeat(100) }),
    // 关键词触发
    rule({ constant: false, keys: '雾港, 灯塔', content: 'd'.repeat(50) }),
    // injectAt 缺省（undefined）也算系统提示词，不是深度
    rule({ injectAt: undefined, constant: false, keys: '夜航', content: 'e'.repeat(20) }),
    // 旧口径 'system' 同样算系统提示词
    rule({ injectAt: 'system', constant: true, content: 'f'.repeat(10) }),
    // 已停用：即使常驻、超长也不算
    rule({ enabled: false, constant: true, keys: '', content: 'g'.repeat(999) }),
    // @深度：即使 constant === true、关键词为空，也不算系统提示词
    rule({ injectAt: 'depth', constant: true, keys: '', content: 'h'.repeat(500) }),
    // @深度缺省关键词触发；深度不参与 alwaysChars / keywordChars
    rule({ injectAt: 'depth', constant: false, keys: '旧港', content: 'i'.repeat(23) }),
  ];
  const u = summarizeWorldbookUsage(rules);
  assert.equal(u.total, 9);
  assert.equal(u.enabled, 8);
  assert.equal(u.systemCount, 6);
  assert.equal(u.systemChars, 300 + 10 + 100 + 50 + 20 + 10);
  assert.equal(u.alwaysChars, 300 + 10 + 100 + 10);
  assert.equal(u.keywordChars, 50 + 20);
  assert.equal(u.alwaysChars + u.keywordChars, u.systemChars);
  assert.equal(u.depthCount, 2);
  assert.equal(u.depthChars, 500 + 23);
  assert.equal(u.depthOverBudgetCount, 0);
  assert.equal(u.depthOverflowCount, 0);
  assert.equal(u.systemOverWarn, false);
  // 粗估：系统 490 + 深度 523；仅估算，不改变事实统计
  assert.equal(u.tokenEstimate, 490 + 523);
  assert.deepEqual(worldbookUsageWarnings(u), []);
});

test('R9-D 关键词判定与后端 splitKeys 一致：仅分隔符 / 空白算常驻，单个关键词算关键词', () => {
  const always = summarizeWorldbookUsage([
    rule({ keys: '' }),
    rule({ keys: '   ' }),
    rule({ keys: ',,，、\n\r\t' }),
    rule({ constant: true, keys: '有词也算常驻' }),
  ]);
  assert.equal(always.systemCount, 4);
  assert.equal(always.alwaysChars, 0);
  assert.equal(always.keywordChars, 0);

  const keyword = summarizeWorldbookUsage([
    rule({ keys: '雾港' }),
    rule({ keys: ',雾港,' }),
    rule({ keys: 'a,b' }),
  ]);
  assert.equal(keyword.systemCount, 3);
  assert.equal(keyword.keywordChars, 0);
  assert.equal(keyword.alwaysChars, 0);
});

test('R9-D content 缺失 / null 按 0 字计，不抛错', () => {
  const rules: WorldbookUsageRule[] = [
    rule({ content: null, constant: true }),
    rule({ content: undefined, keys: 'x' }),
    rule({ injectAt: 'depth', content: null }),
  ];
  const u = summarizeWorldbookUsage(rules);
  assert.equal(u.enabled, 3);
  assert.equal(u.systemChars, 0);
  assert.equal(u.depthChars, 0);
  assert.equal(u.tokenEstimate, 0);
  assert.deepEqual(worldbookUsageWarnings(u), []);
});

test('R9-D 深度条数：8 条不超限，9 条起 depthOverflowCount = 多出的条数', () => {
  const make = (n: number) =>
    Array.from({ length: n }, (_, i) => rule({ injectAt: 'depth', keys: `k${i}`, content: 'x'.repeat(10) }));

  const eight = summarizeWorldbookUsage(make(8));
  assert.equal(eight.depthCount, 8);
  assert.equal(eight.depthChars, 80);
  assert.equal(eight.depthOverflowCount, 0);
  assert.equal(eight.depthOverBudgetCount, 0);
  assert.deepEqual(worldbookUsageWarnings(eight), []);

  const nine = summarizeWorldbookUsage(make(9));
  assert.equal(nine.depthCount, 9);
  assert.equal(nine.depthChars, 90);
  assert.equal(nine.depthOverflowCount, 1);
  assert.equal(nine.depthOverBudgetCount, 0);
  assert.equal(nine.tokenEstimate, 90);
  const warnings = worldbookUsageWarnings(nine);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'depth-overflow');
  assert.match(warnings[0].text, /已启用 9 条深度条目/);
  assert.match(warnings[0].text, /每轮最多注入 8 条/);
  assert.match(warnings[0].text, /按优先级从高到低取/);

  const twelve = summarizeWorldbookUsage([...make(12), rule({ enabled: false, injectAt: 'depth' })]);
  assert.equal(twelve.depthCount, 12);
  assert.equal(twelve.depthOverflowCount, 4);
  assert.equal(twelve.enabled, 12);
  assert.equal(twelve.total, 13);
});

test('R9-D 深度单条超 6000 字：6000 整不报警，6001 才计；停用 / 系统提示词条目不计', () => {
  const rules: WorldbookUsageRule[] = [
    rule({ injectAt: 'depth', content: 'a'.repeat(6000), priority: 100 }), // 恰好 6000：不超
    rule({ injectAt: 'depth', content: 'b'.repeat(6001), priority: 90 }), // 超 1 字
    rule({ injectAt: 'depth', content: 'c'.repeat(12000), priority: 80 }),
    rule({ enabled: false, injectAt: 'depth', content: 'd'.repeat(7000), priority: 70 }), // 停用不算
    rule({ injectAt: 'prompt', constant: true, content: 'e'.repeat(7000) }), // 系统提示词不受 6000 限制
  ];
  const u = summarizeWorldbookUsage(rules);
  assert.equal(u.enabled, 4);
  assert.equal(u.depthCount, 3);
  assert.equal(u.depthChars, 6000 + 6001 + 12000);
  assert.equal(u.depthOverBudgetCount, 2);
  assert.equal(u.depthOverflowCount, 0);
  assert.equal(u.systemChars, 7000);
  assert.equal(u.systemOverWarn, false);

  const warnings = worldbookUsageWarnings(u);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'depth-over-budget');
  assert.match(warnings[0].text, /有 2 条已启用的深度条目单条超过 6000 字/);
  assert.match(warnings[0].text, /@深度 每轮最多选 6000 字/);
  assert.match(warnings[0].text, /超长条目可能不会被选中/);
  assert.match(warnings[0].text, /『系统提示词』\+ 关键词触发/);
  assert.match(warnings[0].text, /拆成几条/);
});

test('R9-D 系统提示词提醒线：恰 20000 字不提醒，20001 字提醒；深度不计入系统字数', () => {
  const atLine = summarizeWorldbookUsage([
    rule({ constant: true, content: 'a'.repeat(12000) }),
    rule({ keys: '雾港', content: 'b'.repeat(8000) }),
  ]);
  assert.equal(atLine.systemChars, 20000);
  assert.equal(atLine.alwaysChars, 12000);
  assert.equal(atLine.keywordChars, 8000);
  assert.equal(atLine.systemOverWarn, false);
  assert.deepEqual(worldbookUsageWarnings(atLine), []);

  const over = summarizeWorldbookUsage([
    rule({ constant: true, content: 'a'.repeat(12000) }),
    rule({ keys: '雾港', content: 'b'.repeat(8001) }),
    rule({ injectAt: 'depth', content: 'c'.repeat(30000) }), // 深度再长也不推高 systemChars
  ]);
  assert.equal(over.systemChars, 20001);
  assert.equal(over.alwaysChars, 12000);
  assert.equal(over.keywordChars, 8001);
  assert.equal(over.systemOverWarn, true);
  assert.equal(over.depthChars, 30000);

  const kinds = worldbookUsageWarnings(over).map((w) => w.kind);
  assert.deepEqual(kinds, ['system-over-warn', 'depth-over-budget']);
  const sys = worldbookUsageWarnings(over)[0];
  assert.match(sys.text, /已启用的系统提示词条目约 2 万字/);
  assert.match(sys.text, /常驻 1\.2 万字 \+ 关键词 8,001 字/);
  assert.match(sys.text, /常驻每轮必带，关键词命中就带/);
  assert.match(sys.text, /开太多\/太长会占上下文、拖慢回复/);
  assert.match(sys.text, /建议只常驻最核心的，其余改成关键词触发或先停用/);
});

test('R9-D 多条警告合并：顺序为 系统超量 → 深度单条超长 → 深度条数超限', () => {
  const rules: WorldbookUsageRule[] = [
    rule({ constant: true, content: 's'.repeat(21000) }),
    rule({ injectAt: 'depth', content: 'd'.repeat(7000) }),
    ...Array.from({ length: 8 }, (_, i) => rule({ injectAt: 'depth', keys: `k${i}`, content: 'x'.repeat(10) })),
  ];
  const u = summarizeWorldbookUsage(rules);
  assert.equal(u.systemChars, 21000);
  assert.equal(u.depthCount, 9);
  assert.equal(u.depthChars, 7000 + 80);
  assert.equal(u.depthOverBudgetCount, 1);
  assert.equal(u.depthOverflowCount, 1);
  assert.equal(u.tokenEstimate, 21000 + 7080);

  const warnings = worldbookUsageWarnings(u);
  assert.equal(warnings.length, 3);
  assert.deepEqual(
    warnings.map((w) => w.kind),
    ['system-over-warn', 'depth-over-budget', 'depth-overflow'],
  );
  assert.match(warnings[0].text, /约 2\.1 万字/);
  assert.match(warnings[1].text, /有 1 条已启用的深度条目单条超过 6000 字/);
  assert.match(warnings[2].text, /已启用 9 条深度条目：每轮最多注入 8 条/);
  for (const w of warnings) assert.ok(w.text.length > 10);
});

test('R9-D 字数展示：1 万以下千分位，1 万及以上用「万」；负数 / 非数字归零', () => {
  assert.equal(formatWorldbookChars(0), '0');
  assert.equal(formatWorldbookChars(999), '999');
  assert.equal(formatWorldbookChars(1000), '1,000');
  assert.equal(formatWorldbookChars(8000), '8,000');
  assert.equal(formatWorldbookChars(9999), '9,999');
  assert.equal(formatWorldbookChars(10000), '1 万');
  assert.equal(formatWorldbookChars(12000), '1.2 万');
  assert.equal(formatWorldbookChars(12345), '1.2 万');
  assert.equal(formatWorldbookChars(20000), '2 万');
  assert.equal(formatWorldbookChars(20001), '2 万');
  assert.equal(formatWorldbookChars(105000), '10.5 万');
  assert.equal(formatWorldbookChars(1000000), '100 万');
  assert.equal(formatWorldbookChars(-5), '0');
  assert.equal(formatWorldbookChars(Number.NaN), '0');

  // 带「字」单位：万后不加空格，千分位与「字」之间留空格
  assert.equal(formatWorldbookCharsWithUnit(0), '0 字');
  assert.equal(formatWorldbookCharsWithUnit(8000), '8,000 字');
  assert.equal(formatWorldbookCharsWithUnit(10000), '1 万字');
  assert.equal(formatWorldbookCharsWithUnit(12000), '1.2 万字');
  assert.equal(formatWorldbookCharsWithUnit(20001), '2 万字');
});

test('R9-D 纯函数：不改动传入的 rules，额外字段不影响结果', () => {
  const rules = Object.freeze([
    Object.freeze({
      ...rule({ constant: true, content: 'x'.repeat(30) }),
      id: 'r1',
      name: '条目',
      module: '导入 · 测试',
      enabled: true as const,
      injectAt: 'prompt' as const,
      depth: 4,
      depthRole: 'system' as const,
      priority: 100,
      createdAt: 1,
    }),
  ]);
  const before = JSON.stringify(rules);
  const u = summarizeWorldbookUsage(rules);
  assert.equal(u.systemChars, 30);
  assert.equal(JSON.stringify(rules), before);
});
