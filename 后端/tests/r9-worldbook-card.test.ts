/**
 * R9-D SillyTavern 角色卡（character_book）导入单测。
 * 运行：cd 后端; npx tsx --test tests/r9-worldbook-card.test.ts
 *
 * 覆盖：chara_card_v2 / chara_card_v3 / 顶层 { character_book } / 无 spec 的 { data: { character_book } }；
 * entries 数组与对象 map；keys/content/constant/enabled/order→sortOrder/priority/
 * extensions.position→injectAt、extensions.depth、extensions.role、extensions.scan_depth；
 * 无 character_book / entries 为空 / 无正文 → null；PNG 文本 → null；ST World Info 旧行为不回归。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseWorldbookJson,
  worldbookEntryToRuleInput,
  WORLDBOOK_FORMAT_LABEL,
  type ParsedWorldbookEntry,
} from '../../前端/src/lib/worldbookJson.ts';

function need(parsed: ReturnType<typeof parseWorldbookJson>) {
  assert.ok(parsed, '应识别为结构化世界书');
  return parsed;
}

function entry(parsed: { entries: ParsedWorldbookEntry[] }, i: number): ParsedWorldbookEntry {
  const e = parsed.entries[i];
  assert.ok(e, `缺少第 ${i} 条`);
  return e;
}

/* ------------------------------------------------------------------ *
 * 1) ST 角色卡 v2：data.character_book.entries 为数组
 * ------------------------------------------------------------------ */

const CARD_V2 = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: '林雾',
    description: '这是人物描述，不应该被当成世界书条目。',
    personality: '安静',
    first_mes: '你好呀，我是林雾。',
    alternate_greetings: ['又见面了。'],
    mes_example: '<START>',
    character_book: {
      name: '林雾的世界书',
      description: '角色卡自带的世界书',
      scan_depth: 3,
      token_budget: 2048,
      recursive_scanning: false,
      extensions: {},
      entries: [
        {
          id: 0,
          keys: ['雾港', '海雾'],
          secondary_keys: [],
          content: '雾港是一座常年被海雾笼罩的小城。',
          comment: '雾港设定',
          name: '雾港',
          constant: true,
          selective: false,
          enabled: true,
          insertion_order: 7,
          priority: 42,
          position: 'before_char',
          case_sensitive: false,
          extensions: {
            position: 0,
            depth: 2,
            role: 0,
            scan_depth: 5,
            case_sensitive: false,
            display_index: 0,
          },
        },
        {
          keys: ['灯塔'],
          content: '灯塔只在退潮时亮起。',
          comment: '',
          name: '灯塔',
          constant: false,
          enabled: false,
          insertion_order: 20,
          priority: 5,
          position: 'after_char',
          extensions: { position: 1 },
        },
      ],
    },
  },
};

test('R9-D 角色卡 v2：数组 entries → format=character_card、label 正确、标题取角色名', () => {
  const parsed = need(parseWorldbookJson(JSON.stringify(CARD_V2)));
  assert.equal(parsed.format, 'character_card');
  assert.equal(parsed.formatLabel, 'SillyTavern 角色卡（character_book）');
  assert.equal(parsed.formatLabel, WORLDBOOK_FORMAT_LABEL.character_card);
  assert.equal(parsed.title, '林雾');
  assert.equal(parsed.rawCount, 2);
  assert.equal(parsed.skipped, 0);
  assert.equal(parsed.entries.length, 2);
});

test('R9-D 角色卡 v2：条目字段（keys/content/constant/enabled/order/priority/深度/角色/扫描深度）不丢', () => {
  const parsed = need(parseWorldbookJson(JSON.stringify(CARD_V2)));
  const e0 = entry(parsed, 0);
  assert.equal(e0.name, '雾港设定');
  assert.equal(e0.content, '雾港是一座常年被海雾笼罩的小城。');
  assert.equal(e0.keys, '雾港, 海雾');
  assert.equal(e0.constant, true);
  assert.equal(e0.enabled, true);
  assert.equal(e0.sortOrder, 7); // insertion_order → sortOrder
  assert.equal(e0.priority, 42); // 显式 priority 优先
  assert.equal(e0.injectAt, 'prompt'); // extensions.position=0 → 系统提示词
  assert.equal(e0.position, 'before'); // before_char → before
  assert.equal(e0.depth, 2); // extensions.depth
  assert.equal(e0.depthRole, 'system'); // extensions.role=0
  assert.equal(e0.scanDepth, 5); // extensions.scan_depth 优先于 book.scan_depth=3
  assert.equal(e0.caseSensitive, false);

  const e1 = entry(parsed, 1);
  assert.equal(e1.name, '灯塔'); // comment 为空 → 回退 name
  assert.equal(e1.content, '灯塔只在退潮时亮起。');
  assert.equal(e1.keys, '灯塔');
  assert.equal(e1.constant, false);
  assert.equal(e1.enabled, false);
  assert.equal(e1.sortOrder, 20);
  assert.equal(e1.priority, 5);
  assert.equal(e1.injectAt, 'prompt');
  assert.equal(e1.position, 'after'); // after_char → after
  assert.equal(e1.depth, 4); // 缺省深度
  assert.equal(e1.depthRole, 'system');
  assert.equal(e1.scanDepth, 3); // 继承 book.scan_depth
  assert.equal(e1.caseSensitive, false);
});

test('R9-D 角色卡 v2：worldbookEntryToRuleInput 透传全部字段', () => {
  const parsed = need(parseWorldbookJson(JSON.stringify(CARD_V2)));
  const input = worldbookEntryToRuleInput(entry(parsed, 0), '导入 · 角色卡');
  assert.equal(input.name, '雾港设定');
  assert.equal(input.module, '导入 · 角色卡');
  assert.equal(input.content, '雾港是一座常年被海雾笼罩的小城。');
  assert.equal(input.keys, '雾港, 海雾');
  assert.equal(input.constant, true);
  assert.equal(input.enabled, true);
  assert.equal(input.sortOrder, 7);
  assert.equal(input.priority, 42);
  assert.equal(input.injectAt, 'prompt');
  assert.equal(input.position, 'before');
  assert.equal(input.depth, 2);
  assert.equal(input.depthRole, 'system');
  assert.equal(input.scanDepth, 5);
  assert.equal(input.caseSensitive, false);
});

/* ------------------------------------------------------------------ *
 * 2) ST 角色卡 v3：entries 为对象 map；extensions.position=4 → @深度
 * ------------------------------------------------------------------ */

const CARD_V3 = {
  spec: 'chara_card_v3',
  spec_version: '3.0',
  data: {
    name: '夜航',
    description: '人物描述',
    first_mes: '上船吧。',
    character_book: {
      name: '夜航设定集',
      extensions: {},
      entries: {
        // JS 对整数键按升序枚举：'2' 在 '10' 前面；这里同时验证对象 map 的取值
        '10': {
          keys: ['夜航', '甲板'],
          content: '夜航是一艘只在午夜启航的渡船。',
          comment: '夜航',
          constant: false,
          enabled: true,
          insertion_order: 3,
          priority: 99,
          extensions: { position: 4, depth: 4, role: 1 },
        },
        '2': {
          keys: ['旧港'],
          content: '旧港的钟楼停在了十一点五十九分。',
          comment: '旧港钟楼',
          enabled: true,
          extensions: { position: 0 },
        },
      },
    },
  },
};

test('R9-D 角色卡 v3：对象 map entries 全部导入；extensions.position=4 → injectAt=depth + depth/role', () => {
  const parsed = need(parseWorldbookJson(JSON.stringify(CARD_V3)));
  assert.equal(parsed.format, 'character_card');
  assert.equal(parsed.formatLabel, 'SillyTavern 角色卡（character_book）');
  assert.equal(parsed.title, '夜航'); // data.name 优先于 character_book.name
  assert.equal(parsed.rawCount, 2);
  assert.equal(parsed.skipped, 0);
  assert.equal(parsed.entries.length, 2);

  const legacy = entry(parsed, 0); // '2' 旧港钟楼
  assert.equal(legacy.name, '旧港钟楼');
  assert.equal(legacy.keys, '旧港');
  assert.equal(legacy.constant, false);
  assert.equal(legacy.enabled, true);
  assert.equal(legacy.injectAt, 'prompt');
  assert.equal(legacy.position, 'before'); // extensions.position=0 → before
  assert.equal(legacy.sortOrder, 10); // 无 order：按位置 (0+1)*10
  assert.equal(legacy.priority, 100); // 缺省优先级
  assert.equal(legacy.depth, 4);
  assert.equal(legacy.depthRole, 'system');
  assert.equal(legacy.scanDepth, 6); // 无 book.scan_depth → 缺省 1–30 内的 6

  const deep = entry(parsed, 1); // '10' 夜航
  assert.equal(deep.name, '夜航');
  assert.equal(deep.content, '夜航是一艘只在午夜启航的渡船。');
  assert.equal(deep.keys, '夜航, 甲板');
  assert.equal(deep.constant, false);
  assert.equal(deep.enabled, true);
  assert.equal(deep.injectAt, 'depth'); // extensions.position=4 → @深度
  assert.equal(deep.position, 'after');
  assert.equal(deep.depth, 4); // extensions.depth
  assert.equal(deep.depthRole, 'user'); // extensions.role=1
  assert.equal(deep.sortOrder, 3); // insertion_order
  assert.equal(deep.priority, 99);
  assert.equal(deep.scanDepth, 6);
});

/* ------------------------------------------------------------------ *
 * 3) 顶层 { character_book: { entries } } 与无 spec 的 { data: { character_book } }
 * ------------------------------------------------------------------ */

test('R9-D 顶层 { character_book: { entries: [...] } }：也能识别为角色卡；keys 支持逗号字符串', () => {
  const top = {
    character_book: {
      name: '旅行手账',
      entries: [
        {
          keys: '旧书店, 猫',
          content: '街角的旧书店住着一只橘猫。',
          constant: true,
          position: 'after_char',
        },
      ],
    },
  };
  const parsed = need(parseWorldbookJson(JSON.stringify(top)));
  assert.equal(parsed.format, 'character_card');
  assert.equal(parsed.formatLabel, 'SillyTavern 角色卡（character_book）');
  assert.equal(parsed.title, '旅行手账');
  assert.equal(parsed.entries.length, 1);
  const e = entry(parsed, 0);
  assert.equal(e.name, '第1条'); // 无 comment/title/name → 回退序号名
  assert.equal(e.keys, '旧书店, 猫');
  assert.equal(e.content, '街角的旧书店住着一只橘猫。');
  assert.equal(e.constant, true);
  assert.equal(e.enabled, true); // 未写 enabled/disable → 缺省启用
  assert.equal(e.injectAt, 'prompt');
  assert.equal(e.position, 'after');
  assert.equal(e.sortOrder, 10);
  assert.equal(e.priority, 100);
});

test('R9-D 无 spec 的 { data: { name, character_book: { entries } } } 按角色卡导入', () => {
  const noSpec = {
    data: {
      name: '无壳卡',
      character_book: {
        entries: [{ keys: ['风铃'], content: '风铃响的时候会起风。', enabled: true }],
      },
    },
  };
  const parsed = need(parseWorldbookJson(JSON.stringify(noSpec)));
  assert.equal(parsed.format, 'character_card');
  assert.equal(parsed.title, '无壳卡');
  const e = entry(parsed, 0);
  assert.equal(e.keys, '风铃');
  assert.equal(e.injectAt, 'prompt');
  assert.equal(e.position, 'after');
});

test('R9-D 角色卡顶层 name 回退 & 标题截断 60 字', () => {
  const parsed = need(
    parseWorldbookJson(
      JSON.stringify({
        spec: 'chara_card_v2',
        name: '顶层工坊名',
        data: { character_book: { entries: [{ keys: ['x'], content: '正文' }] } },
      }),
    ),
  );
  assert.equal(parsed.title, '顶层工坊名');

  const longName = '长'.repeat(80);
  const truncated = need(
    parseWorldbookJson(
      JSON.stringify({
        spec: 'chara_card_v2',
        data: { name: longName, character_book: { entries: [{ keys: ['x'], content: '正文' }] } },
      }),
    ),
  );
  assert.equal(truncated.title.length, 60);
});

/* ------------------------------------------------------------------ *
 * 4) 深度与字段优先级
 * ------------------------------------------------------------------ */

test('R9-D 显式 injectAt 最优先；extensions.position 数字 4 / 字符串 "4" 也识别为 @深度', () => {
  const rules = [
    // 显式 injectAt='depth' 压过 position=before / extensions.position=0
    { keys: ['a'], content: '一', injectAt: 'depth', position: 'before_char', extensions: { position: 0, depth: 3 } },
    // 显式 injectAt='prompt' 压过 extensions.position=4
    { keys: ['b'], content: '二', injectAt: 'prompt', position: 'after_char', extensions: { position: 4, depth: 2 } },
    // 只有 extensions.position='4'（字符串）→ 深度
    { keys: ['c'], content: '三', extensions: { position: '4', depth: '5', role: 'user' } },
    // extensions.position=4 + 顶层 before_char → 仍是深度，位置 before 不被盖掉
    { keys: ['d'], content: '四', position: 'before_char', extensions: { position: 4, depth: 1 } },
    // 顶层 position=4（ST 旧式）→ 深度
    { keys: ['e'], content: '五', position: 4, depth: 7, role: 2 },
  ];
  const parsed = need(parseWorldbookJson(JSON.stringify({ spec: 'chara_card_v2', data: { character_book: { entries: rules } } })));
  assert.equal(parsed.entries.length, 5);

  const [a, b, c, d, e] = parsed.entries;
  assert.equal(a.injectAt, 'depth');
  assert.equal(a.position, 'before');
  assert.equal(a.depth, 3);

  assert.equal(b.injectAt, 'prompt');
  assert.equal(b.position, 'after');
  assert.equal(b.depth, 2);

  assert.equal(c.injectAt, 'depth');
  assert.equal(c.depth, 5);
  assert.equal(c.depthRole, 'user');

  assert.equal(d.injectAt, 'depth');
  assert.equal(d.position, 'before');
  assert.equal(d.depth, 1);

  assert.equal(e.injectAt, 'depth');
  assert.equal(e.position, 'after');
  assert.equal(e.depth, 7);
  assert.equal(e.depthRole, 'assistant');
});

test('R9-D 角色卡无 extensions：extensions.position 之外的顶层 position 0/1/2 只是前/中/后，不算深度', () => {
  const parsed = need(
    parseWorldbookJson(
      JSON.stringify({
        spec: 'chara_card_v3',
        data: {
          name: '卡',
          character_book: {
            entries: [
              { keys: ['a'], content: '一', position: 0 },
              { keys: ['b'], content: '二', position: 1 },
              { keys: ['c'], content: '三', position: 2 },
            ],
          },
        },
      }),
    ),
  );
  assert.deepEqual(
    parsed.entries.map((x) => [x.injectAt, x.position]),
    [
      ['prompt', 'before'],
      ['prompt', 'middle'],
      ['prompt', 'after'],
    ],
  );
});

test('R9-D 角色卡条目 enabled:false / disable:true 保留停用状态（defaultEnabled 可覆盖未写明的条目）', () => {
  const payload = {
    spec: 'chara_card_v2',
    data: {
      character_book: {
        entries: [
          { keys: ['a'], content: '一', enabled: false },
          { keys: ['b'], content: '二', disable: true },
          { keys: ['c'], content: '三', disable: false, enabled: false }, // enabled 优先
          { keys: ['d'], content: '四' }, // 未写明 → defaultEnabled
        ],
      },
    },
  };
  const parsed = need(parseWorldbookJson(JSON.stringify(payload)));
  assert.deepEqual(
    parsed.entries.map((x) => x.enabled),
    [false, false, false, true],
  );
  const closed = need(parseWorldbookJson(JSON.stringify(payload), { defaultEnabled: false }));
  assert.deepEqual(
    closed.entries.map((x) => x.enabled),
    [false, false, false, false],
  );
});

/* ------------------------------------------------------------------ *
 * 5) 兜底：没有可用 character_book 的角色卡 / 空 entries / 垃圾输入 → null
 * ------------------------------------------------------------------ */

test('R9-D 角色卡没有 character_book → null（不把人物描述误当世界书）', () => {
  const v2 = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: '只有人物',
      description: '很长的角色描述，不是世界书条目。',
      personality: '温柔',
      scenario: '咖啡馆',
      first_mes: '欢迎光临。',
      mes_example: '<START>',
      creator_notes: '作者注',
      system_prompt: '系统提示',
      post_history_instructions: '后置指令',
      alternate_greetings: [],
      tags: ['日常'],
      creator: 'someone',
      character_version: '1.0',
      extensions: {},
    },
  };
  assert.equal(parseWorldbookJson(JSON.stringify(v2)), null);
  assert.equal(parseWorldbookJson(JSON.stringify({ spec: 'chara_card_v3', data: { name: 'v3 无书' } })), null);
});

test('R9-D 角色卡 character_book.entries 为空 / 全无正文 / entries 非数组非对象 → null', () => {
  const withEntries = (entries: unknown) =>
    JSON.stringify({ spec: 'chara_card_v2', data: { name: '空书', character_book: { entries } } });
  assert.equal(parseWorldbookJson(withEntries([])), null);
  assert.equal(parseWorldbookJson(withEntries({})), null);
  assert.equal(parseWorldbookJson(withEntries([{ keys: ['x'], content: '   ' }])), null);
  assert.equal(parseWorldbookJson(withEntries([{}, { keys: ['y'] }])), null);
  assert.equal(parseWorldbookJson(withEntries([{ keys: ['x'], content: null }])), null);
  assert.equal(parseWorldbookJson(withEntries('not-an-array')), null);
  assert.equal(parseWorldbookJson(withEntries(null)), null);
  assert.equal(parseWorldbookJson(JSON.stringify({ character_book: { entries: [] } })), null);
  assert.equal(parseWorldbookJson(JSON.stringify({ character_book: { name: '没有 entries' } })), null);
});

test('R9-D 角色卡条目部分无正文：跳过并正确计数 skipped / rawCount', () => {
  const parsed = need(
    parseWorldbookJson(
      JSON.stringify({
        spec: 'chara_card_v2',
        data: {
          name: '混合卡',
          character_book: {
            entries: [
              { keys: ['a'], content: '有效条目一' },
              { keys: ['b'], content: '' }, // 跳过
              null, // 跳过
              'oops', // 跳过
              { keys: ['c'], content: '有效条目二' },
            ],
          },
        },
      }),
    ),
  );
  assert.equal(parsed.rawCount, 5);
  assert.equal(parsed.skipped, 3);
  assert.equal(parsed.entries.length, 2);
  assert.deepEqual(
    parsed.entries.map((x) => x.content),
    ['有效条目一', '有效条目二'],
  );
  // 名字回退用原始下标 +1（第 1 条、第 5 条）
  assert.deepEqual(
    parsed.entries.map((x) => x.name),
    ['第1条', '第5条'],
  );
});

test('R9-D 非 JSON / PNG 图片文本 / 纯人物卡普通字段 → null（PNG 角色卡不支持，走兜底）', () => {
  assert.equal(parseWorldbookJson(''), null);
  assert.equal(parseWorldbookJson('   '), null);
  assert.equal(parseWorldbookJson('这不是 JSON'), null);
  assert.equal(parseWorldbookJson('{ broken json'), null);
  assert.equal(parseWorldbookJson('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), null);
  assert.equal(parseWorldbookJson('\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR'), null);
  assert.equal(
    parseWorldbookJson(JSON.stringify({ name: '路人', description: '一段人物描述', first_mes: '嗨', mes_example: '示例对话' })),
    null,
  );
  // 顶层没有可识别结构、只有无关字段
  assert.equal(parseWorldbookJson(JSON.stringify({ foo: 'bar', hello: ['world'] })), null);
  // spec 为其它值且没有顶层 character_book：不误判
  assert.equal(
    parseWorldbookJson(JSON.stringify({ spec: 'chara_card_v1', data: { name: '旧卡', character_book: { entries: [{ content: 'x' }] } } })),
    null,
  );
  // spec 为其它值但有顶层 character_book：按角色卡导入（只认顶层）
  const otherSpecTop = need(
    parseWorldbookJson(
      JSON.stringify({ spec: 'some_other_spec', character_book: { entries: [{ keys: ['x'], content: '顶层书' }] } }),
    ),
  );
  assert.equal(otherSpecTop.format, 'character_card');
  assert.equal(otherSpecTop.entries[0].content, '顶层书');
});

/* ------------------------------------------------------------------ *
 * 6) 现有格式不回归：ST World Info / 小手机 world_book / 通用数组 / 单条目
 * ------------------------------------------------------------------ */

test('R9-D 现有 ST World Info { entries: { "0": {...} } } 行为不变（数字 position 4 → 深度）', () => {
  const st = {
    entries: {
      '0': {
        uid: 0,
        key: ['雾港'],
        keysecondary: [],
        comment: '旧条目',
        content: 'ST 旧世界书条目正文',
        constant: false,
        order: 3,
        position: 4,
        depth: 2,
        role: 2,
        disable: false,
        priority: 77,
      },
    },
  };
  const parsed = need(parseWorldbookJson(JSON.stringify(st)));
  assert.equal(parsed.format, 'sillytavern');
  assert.equal(parsed.formatLabel, 'SillyTavern World Info');
  assert.equal(parsed.rawCount, 1);
  const e = entry(parsed, 0);
  assert.equal(e.name, '旧条目');
  assert.equal(e.content, 'ST 旧世界书条目正文');
  assert.equal(e.keys, '雾港');
  assert.equal(e.constant, false);
  assert.equal(e.enabled, true);
  assert.equal(e.sortOrder, 3);
  assert.equal(e.priority, 77);
  assert.equal(e.injectAt, 'depth');
  assert.equal(e.depth, 2);
  assert.equal(e.depthRole, 'assistant');
  assert.equal(e.position, 'after');
  assert.equal(e.scanDepth, 6);
});

test('R9-D 现有 ST 顶层数组 { entries: [...] } / 通用数组 / 单条目 / 小手机 world_book 行为不变', () => {
  const stArray = need(
    parseWorldbookJson(JSON.stringify({ entries: [{ key: ['a'], comment: '数组条目', content: '正文一' }] })),
  );
  assert.equal(stArray.format, 'sillytavern');
  assert.equal(stArray.formatLabel, 'SillyTavern World Info');

  const genericArray = need(parseWorldbookJson(JSON.stringify([{ keys: ['b'], content: '正文二' }])));
  assert.equal(genericArray.format, 'array');
  assert.equal(genericArray.formatLabel, '通用条目数组');
  assert.equal(genericArray.entries[0].keys, 'b');

  const single = need(parseWorldbookJson(JSON.stringify({ name: '单条', content: '单条目正文' })));
  assert.equal(single.format, 'array');
  assert.equal(single.title, '单条');
  assert.equal(single.entries[0].content, '单条目正文');

  const xsj = need(
    parseWorldbookJson(
      JSON.stringify({
        type: 'world_book',
        name: '小手机世界书',
        entries: [{ name: '小手机条目', content: '小手机正文', keywords: ['甲', '乙'], triggerType: 'always' }],
      }),
    ),
  );
  assert.equal(xsj.format, 'world_book');
  assert.equal(xsj.formatLabel, '小手机世界书（world_book）');
  const e = xsj.entries[0];
  assert.equal(e.name, '小手机条目');
  assert.equal(e.keys, '甲, 乙');
  assert.equal(e.constant, true);
});

test('R9-D 格式标签完整：sillytavern / world_book / character_card / array', () => {
  assert.deepEqual(WORLDBOOK_FORMAT_LABEL, {
    sillytavern: 'SillyTavern World Info',
    world_book: '小手机世界书（world_book）',
    character_card: 'SillyTavern 角色卡（character_book）',
    array: '通用条目数组',
  });
});
