/**
 * 「让 char 联网找片源」本地意图纯函数单测（2026-12-20）。
 * 跑法（前端没装 tsx，借后端的）：
 *   cd 前端 && node ../后端/node_modules/tsx/dist/cli.mjs --test tests/watchIntent.test.ts
 *
 * 覆盖：用户几种典型说法（《》/无书名号/「看 XX 给我找个能播的地址」/「在哪看」）、
 * 不抢别的意图（推荐片单、视频能不能播、找书、开源项目）、只说「找片源」没片名、
 * 回复文案（候选编号 + 独立成行 URL + 片单提示）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectWatchSourceIntent,
  extractWatchTitle,
  formatWatchSourceReply,
  WATCH_SOURCE_EMPTY_TITLE_REPLY,
  type WatchSourceResult,
} from '@/features/chat/watchIntent';

const T = (raw: string) => detectWatchSourceIntent(raw);

test('detect：需求原话「帮我找《XXX》的片源 / 看 XX 给我找个能播的地址」都能命中并抽出片名', () => {
  const cases: [string, string][] = [
    ['帮我找《肖申克的救赎》的片源', '肖申克的救赎'],
    ['看《肖申克的救赎》给我找个能播的地址', '肖申克的救赎'],
    ['看 肖申克的救赎 给我找个能播的地址', '肖申克的救赎'],
    ['给我找《功夫熊猫》能播的地址', '功夫熊猫'],
    ['《肖申克的救赎》在哪看', '肖申克的救赎'],
    ['有没有《功夫熊猫》能看的', '功夫熊猫'],
    ['搜一下《阿甘正传》的片源', '阿甘正传'],
    ['《让子弹飞》有片源吗', '让子弹飞'],
    ['哪里能看《让子弹飞》', '让子弹飞'],
    ['帮我找功夫熊猫的片源', '功夫熊猫'],
    ['找一下阿甘正传片源', '阿甘正传'],
    ['有没有功夫熊猫能看的', '功夫熊猫'],
    ['帮我看《让子弹飞》找个能播的地址', '让子弹飞'],
    ['你知道在哪里看让子弹飞吗', '让子弹飞'],
    // qa 实测：关键词在前、片名在后的冒号/空格句式（「帮我找片源：XXX」）
    ['帮我找片源：肖申克的救赎', '肖申克的救赎'],
    ['帮我找片源: 功夫熊猫', '功夫熊猫'],
    ['帮我找片源 肖申克的救赎', '肖申克的救赎'],
    ['找片源：阿甘正传', '阿甘正传'],
    ['片源：让子弹飞', '让子弹飞'],
    ['片源是肖申克的救赎', '肖申克的救赎'],
    ['给我找能播的地址：功夫熊猫', '功夫熊猫'],
    ['在线看：肖申克的救赎', '肖申克的救赎'],
    ['哪里看：功夫熊猫', '功夫熊猫'],
    ['让子弹飞有片源吗', '让子弹飞'],
  ];
  for (const [raw, title] of cases) {
    const r = T(raw);
    assert.ok(r, `应命中：${raw}`);
    assert.equal(r!.action, 'find');
    assert.equal(r!.title, title, `片名抽取：${raw}`);
    assert.equal(r!.query, raw.trim(), 'query 保留原话交给后端 normalize');
  }
});

test('detect：只说「找片源 / 联网找片源 / 给我找个能播的」→ 命中但片名为空（回引导语、不调接口）', () => {
  for (const raw of ['帮我找片源', '联网找片源', '找片源', '给我找个能播的', '帮我找部能看的电影', '有没有能播的视频']) {
    const r = T(raw);
    assert.ok(r, `应命中：${raw}`);
    assert.equal(r!.title, '', `不该硬抽片名：${raw} → ${r!.title}`);
  }
  assert.match(WATCH_SOURCE_EMPTY_TITLE_REPLY, /哪部片/);
});

test('detect：不抢已有意图 —— 求推荐 / 视频能不能播 / 找书 / 开源 / 普通聊天', () => {
  for (const raw of [
    '推荐几部能看的电影',
    '有什么能看的电影推荐',
    '有哪些能看的电影',
    '给我推荐几部能看的',
    '这个视频能播吗',
    '这个电影能播吗',
    '帮我找一下《三体》这本书',
    '帮我找《三体》的电子书',
    '帮我把 https://github.com/acme/widget 加到开源汇总',
    '帮我看一下开源项目',
    '今天天气怎么样',
    '一起看《让子弹飞》吧',
    '我想看《让子弹飞》',
    '帮我找一下简历模板',
    '待办',
    '记日记：今天好累',
  ]) {
    assert.equal(T(raw), null, `不该命中：${raw}`);
  }
});

test('detect：$ 开头（ChatPage 的强制走模型/专注前缀）不抢', () => {
  assert.equal(T('$帮我找《肖申克的救赎》的片源'), null);
});

test('extractWatchTitle：书名号内优先；无书名号剥动词/句式/后缀，不残留「给我/能播的/的」', () => {
  assert.equal(extractWatchTitle('看《肖申克的救赎》给我找个能播的地址'), '肖申克的救赎');
  assert.equal(extractWatchTitle('看肖申克的救赎给我找个能播的地址'), '肖申克的救赎');
  assert.equal(extractWatchTitle('帮我找功夫熊猫的片源'), '功夫熊猫');
  assert.equal(extractWatchTitle('哪里能看让子弹飞'), '让子弹飞');
  assert.equal(extractWatchTitle('有没有功夫熊猫能看的'), '功夫熊猫');
  assert.equal(extractWatchTitle('帮我找片源'), '');
  assert.equal(extractWatchTitle('帮我找片源：肖申克的救赎'), '肖申克的救赎');
  assert.equal(extractWatchTitle('帮我找片源 肖申克的救赎'), '肖申克的救赎');
  assert.equal(extractWatchTitle('片源：'), '');
  assert.equal(extractWatchTitle('片源吗'), '');
});

test('formatWatchSourceReply：note + 编号候选（来源/类型）+ URL 独立成行 + 已加入片单提示', () => {
  const result: WatchSourceResult = {
    query: '帮我找《肖申克的救赎》的片源',
    title: '肖申克的救赎',
    candidates: [
      {
        title: '肖申克的救赎（1994）',
        url: 'https://v.qq.com/x/cover/abc.html',
        kind: 'page',
        source: '腾讯视频',
        verified: true,
        inline: false,
      },
      {
        title: '辛特尔 · 预告片（720p）',
        url: 'https://download.blender.org/durian/trailer/sintel_trailer-720p.mp4',
        kind: 'mp4',
        source: '内置片库',
        verified: true,
        inline: true,
      },
    ],
    note: '网上找到了能看的播放页，先从第一个看起吧。',
    noteSource: 'model',
    model: '[按次]deepseek-v4.1-flash',
    engine: 'bing',
    degraded: false,
    elapsedMs: 900,
  };
  const reply = formatWatchSourceReply(result, { title: '肖申克的救赎（1994）', already: false });
  assert.match(reply, /^网上找到了能看的播放页/);
  assert.match(reply, /1\. 肖申克的救赎（1994）（来源：腾讯视频 · 播放页）/);
  assert.match(reply, /2\. 辛特尔 · 预告片（720p）（来源：内置片库 · 直链）/);
  // URL 必须独立成行（前后不贴标点），聊天页 GFM autolink 才能点
  assert.ok(reply.split('\n').some((l) => l.trim() === 'https://v.qq.com/x/cover/abc.html'), 'URL 应独立成行');
  assert.ok(
    reply.split('\n').some((l) => l.trim() === 'https://download.blender.org/durian/trailer/sintel_trailer-720p.mp4'),
    '直链 URL 应独立成行',
  );
  assert.match(reply, /已经先把最佳候选《肖申克的救赎（1994）》放进片单了，去「一起看」就能看到。/);

  const already = formatWatchSourceReply(result, { title: '肖申克的救赎', already: true });
  assert.match(already, /片单里已经有《肖申克的救赎》了/);
  assert.doesNotMatch(already, /已经先把最佳候选/);

  // 失败/空候选：note 兜底不空，不出现候选段
  const empty: WatchSourceResult = {
    ...result,
    title: '不存在的电影',
    candidates: [],
    note: '',
    noteSource: 'template',
    engine: 'none',
    degraded: true,
  };
  const emptyReply = formatWatchSourceReply(empty, null, '《不存在的电影》这次没找到能播的片源：联网搜索暂时不可用。');
  assert.match(emptyReply, /没找到能播的片源/);
  assert.doesNotMatch(emptyReply, /\n1\. /);
  assert.equal(formatWatchSourceReply({ ...empty, note: '兜底' }, null).startsWith('兜底'), true);
});
