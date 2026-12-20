/**
 * 联网找片源（M24，2026-12-20）后端回归：纯解析/清洗/探测流程 + 路由契约。
 * 跑法：node node_modules/tsx/dist/cli.mjs --test tests/watch-find-source.test.ts
 * 全流程用注入的 search/probe/complete（零外网、零模型）；真实联网效果由 `_watch-verify.mjs` 另行实测。
 */
import './_setup.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import { watchCatalogRoutes } from '../src/routes/watchCatalog.js';
import {
  _setFindSourceTestDeps,
  buildTemplateNote,
  cleanHitTitle,
  extractMediaUrls,
  findWatchSource,
  isRelevantHit,
  mediaKindFromUrl,
  normalizeWatchQuery,
  parseBaiduResults,
  parseBingResults,
  playPageSource,
  unwrapBingUrl,
  type FindSourceDeps,
  type ProbeResult,
  type SearchHit,
} from '../src/watch/findSource.js';

/* ------------------------------- 纯函数测试 ------------------------------- */

test('normalizeWatchQuery：书名号 / 无书名号句式都能抽出片名', () => {
  const cases: [string, string][] = [
    ['帮我找《肖申克的救赎》的片源', '肖申克的救赎'],
    ['看《功夫熊猫》给我找个能播的地址', '功夫熊猫'],
    ['给我找《阿甘正传》能播的地址', '阿甘正传'],
    ['《肖申克的救赎》在哪看', '肖申克的救赎'],
    ['有没有《功夫熊猫》能看的', '功夫熊猫'],
    ['帮我找功夫熊猫的片源', '功夫熊猫'],
    ['看肖申克的救赎给我找个能播的地址', '肖申克的救赎'],
    ['找一下阿甘正传片源', '阿甘正传'],
    ['肖申克的救赎 在线观看', '肖申克的救赎'],
    ['Big Buck Bunny', 'Big Buck Bunny'],
    ['Sintel', 'Sintel'],
    ['  帮我找《 功夫熊猫 》的片源 ', '功夫熊猫'],
    // 关键词在前的句式（qa 实测「帮我找片源：肖申克的救赎」曾被整段删掉片名）
    ['帮我找片源：功夫熊猫', '功夫熊猫'],
    ['帮我找片源 功夫熊猫', '功夫熊猫'],
    ['片源：让子弹飞', '让子弹飞'],
    ['找片源：阿甘正传', '阿甘正传'],
    ['帮我找片源：肖申克的救赎的片源', '肖申克的救赎'],
    ['片源是肖申克的救赎', '肖申克的救赎'],
    ['我想在线看功夫熊猫', '功夫熊猫'],
    ['在线看：肖申克的救赎', '肖申克的救赎'],
  ];
  for (const [raw, title] of cases) {
    assert.equal(normalizeWatchQuery(raw).title, title, `raw=${raw}`);
  }
  // 只有请求词、没有片名：兜底返回原句（不抛错，让上层提示用户补片名）
  assert.equal(normalizeWatchQuery('帮我找片源').title, '帮我找片源');
  assert.equal(normalizeWatchQuery('').title, '');
});

test('mediaKindFromUrl：mp4/m4v/webm/m3u8/flv 识别，页面 URL 返回 null', () => {
  assert.equal(mediaKindFromUrl('https://cdn.example.com/a.mp4'), 'mp4');
  assert.equal(mediaKindFromUrl('https://cdn.example.com/a.mp4?token=1&x=2'), 'mp4');
  assert.equal(mediaKindFromUrl('https://cdn.example.com/a.m4v'), 'mp4');
  assert.equal(mediaKindFromUrl('https://cdn.example.com/a.webm#t=1'), 'webm');
  assert.equal(mediaKindFromUrl('https://cdn.example.com/a.m3u8?k=1'), 'm3u8');
  assert.equal(mediaKindFromUrl('https://cdn.example.com/a.flv'), 'flv');
  assert.equal(mediaKindFromUrl('https://v.qq.com/x/cover/abc.html'), null);
  assert.equal(mediaKindFromUrl('not a url'), null);
});

test('playPageSource：只认正规视频平台播放页，百科/豆瓣/资讯/聚合站一律跳过', () => {
  assert.equal(playPageSource('https://v.qq.com/x/cover/1o29ui77e85grdr/h0022ah1yrf.html'), '腾讯视频');
  assert.equal(playPageSource('https://v.qq.com/x/page/s3548075rma.html'), '腾讯视频');
  assert.equal(playPageSource('https://www.iqiyi.com/v_19rra0h3wg.html'), '爱奇艺');
  assert.equal(playPageSource('https://www.bilibili.com/video/BV1xx411c7mD'), '哔哩哔哩');
  assert.equal(playPageSource('https://www.bilibili.com/bangumi/play/ep828167'), '哔哩哔哩');
  assert.equal(playPageSource('https://v.youku.com/v_show/id_XMTY3.html'), '优酷');
  assert.equal(playPageSource('https://www.mgtv.com/h/860883.html'), '芒果TV');
  assert.equal(playPageSource('https://v.163.com/v/video/VXC2JG2QO.html'), '网易视频');
  assert.equal(playPageSource('https://haokan.baidu.com/v?vid=123'), '百度好看');
  assert.equal(playPageSource('https://tv.sohu.com/v/abc.html'), '搜狐视频');
  // 非播放页
  assert.equal(playPageSource('https://baike.baidu.com/item/肖申克的救赎'), null);
  assert.equal(playPageSource('https://movie.douban.com/subject/1292052/'), null);
  assert.equal(playPageSource('https://www.imdb.com/title/tt0111161/'), null);
  assert.equal(playPageSource('https://www.bilibili.com/read/cv123456'), null);
  assert.equal(playPageSource('https://www.bilibili.com/bangumi/media/md28221956'), null);
  assert.equal(playPageSource('https://www.sohu.com/a/123456_789'), null);
  assert.equal(playPageSource('https://www.jumeibang.com/play/123.html'), null);
  assert.equal(playPageSource('chrome://extensions'), null);
});

test('unwrapBingUrl + parseBingResults：解 /ck/a 跳转、抽标题/摘要、跳过无 h2 块', () => {
  const target = 'https://v.qq.com/x/cover/1o29ui77e85grdr/h0022ah1yrf.html';
  const b64 = Buffer.from(target, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ck = `https://www.bing.com/ck/a?!&&p=abc&u=a1${b64}&ntb=1`;
  assert.equal(unwrapBingUrl(ck), target);
  assert.equal(unwrapBingUrl('https://v.qq.com/x/cover/abc.html'), 'https://v.qq.com/x/cover/abc.html');

  const html = `
    <ol id="b_results">
      <li class="b_algo"><h2><a href="${ck}">肖申克的救赎_在线观看 - 腾讯视频</a></h2><p>肖申克的救赎高清完整版，腾讯视频在线播放。</p></li>
      <li class="b_algo"><h2><a href="https://movie.douban.com/subject/1292052/">肖申克的救赎 (豆瓣)</a></h2><p>豆瓣评分 9.7</p></li>
      <li class="b_algo"><div>没有 h2 的广告块</div></li>
    </ol>`;
  const hits = parseBingResults(html);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].url, target);
  assert.equal(hits[0].title, '肖申克的救赎_在线观看 - 腾讯视频');
  assert.match(hits[0].snippet ?? '', /腾讯视频在线播放/);
  assert.equal(hits[1].url, 'https://movie.douban.com/subject/1292052/');
});

test('parseBaiduResults：h3 跳转链接 + mu 媒体直链', () => {
  const html = `
    <div class="result c-container"><h3 class="t"><a href="http://www.baidu.com/link?url=abc">肖申克的救赎 在线观看 - 百度</a></h3><div class="c-abstract">在线观看</div></div>
    <div class="result c-container"><h3 class="t"><a href="https://www.iqiyi.com/v_19rra0h3wg.html">肖申克的救赎-爱奇艺</a></h3></div>
    <div data-tools='{"mu":"https://cdn.example.com/baidu.mp4"}'></div>`;
  const hits = parseBaiduResults(html);
  assert.ok(hits.some((h) => h.url === 'http://www.baidu.com/link?url=abc' && h.title.includes('肖申克的救赎')));
  assert.ok(hits.some((h) => h.url === 'https://www.iqiyi.com/v_19rra0h3wg.html'));
});

test('isRelevantHit：挡掉 Bing 拆词/无关结果，保留真命中', () => {
  assert.equal(isRelevantHit('肖申克的救赎', { title: '肖申克的救赎_百度百科', url: 'https://baike.baidu.com/item/x' }), true);
  assert.equal(isRelevantHit('肖申克的救赎', { title: '肖申克的救赎在线观看', url: 'https://x.example' }), true);
  assert.equal(isRelevantHit('Big Buck Bunny', { title: 'Big.dk - 丹麦建筑设计', url: 'https://big.dk' }), false);
  assert.equal(isRelevantHit('Big Buck Bunny', { title: 'Big Buck Bunny - Blender', url: 'https://x.example' }), true);
  assert.equal(isRelevantHit('Sintel', { title: 'Sintel - 百度百科', url: 'https://baike.baidu.com/item/Sintel' }), true);
});

test('cleanHitTitle：去站点后缀/推广词，压到 44 字以内', () => {
  assert.equal(cleanHitTitle('肖申克的救赎_在线观看 - 腾讯视频', '肖申克的救赎'), '肖申克的救赎');
  assert.equal(cleanHitTitle('功夫熊猫 在线观看 - 爱奇艺', '功夫熊猫'), '功夫熊猫');
  assert.equal(cleanHitTitle('【高清】肖申克的救赎 完整版', '肖申克的救赎'), '肖申克的救赎 完整版');
  // 真实 Bing 标题是拼接体：站点名 / 推广词交替出现，要循环剥干净（2026-12-20 实测样本）
  assert.equal(cleanHitTitle('肖申克的救赎 _电影_高清完整版视频 在线观看 _腾讯视频', '肖申克的救赎'), '肖申克的救赎');
  assert.equal(cleanHitTitle('《 肖申克的救赎 》电影完整版-高清正版 在线观看 -爱奇艺', '肖申克的救赎'), '肖申克的救赎');
  assert.equal(cleanHitTitle('肖申克的救赎 -电影-高清完整正版视频 在线观看 -优酷', '肖申克的救赎'), '肖申克的救赎');
  assert.equal(cleanHitTitle('肖申克的救赎 _ 电影 _ bilibili _ 哔哩哔哩弹幕视频网', '肖申克的救赎'), '肖申克的救赎');
  assert.equal(cleanHitTitle('肖申克的救赎 _高清 在线观看 -PP视频-原PPTV聚力视频', '肖申克的救赎'), '肖申克的救赎');
  assert.equal(cleanHitTitle('功夫熊猫（2008）_高清1080P 在线观看 ...', '功夫熊猫'), '功夫熊猫（2008）');
  assert.equal(cleanHitTitle('功夫熊猫(普通话版)_电影', '功夫熊猫'), '功夫熊猫(普通话版)');
  // 画质/字幕说明是有效信息，保留
  assert.equal(cleanHitTitle('肖申克的救赎 BD中英双字_网易视频', '肖申克的救赎'), '肖申克的救赎 BD中英双字');
  const long = cleanHitTitle('很长的标题'.repeat(20), 'fallback');
  assert.ok(long.length <= 44);
  assert.equal(cleanHitTitle('', '肖申克的救赎'), '肖申克的救赎');
});

test('extractMediaUrls：<video>、meta、裸链、JSON 转义都能抽；bilivideo 防盗链被过滤', () => {
  const html = `
    <meta property="og:video" content="https://cdn.example.com/og.mp4?x=1&amp;y=2" />
    <meta name="twitter:player:stream" content="https://cdn.example.com/tw.webm">
    <video controls src="https://cdn.example.com/v.mp4"></video>
    <source src="https://cdn.example.com/s.mp4?token=abc">
    <script>var d={"url":"https:\\/\\/cdn.example.com\\/esc.mp4?q=1","m3u8":"https:\\/\\/cdn.example.com\\/live.m3u8"};</script>
    <script>var x='https://upos-sz-mirror.bilivideo.com/upgcxcode/1.mp4';</script>
    <script>var y='https://cdn.example.com/plain.flv';</script>`;
  const urls = extractMediaUrls(html);
  assert.ok(urls.includes('https://cdn.example.com/og.mp4?x=1&y=2'));
  assert.ok(urls.includes('https://cdn.example.com/tw.webm'));
  assert.ok(urls.includes('https://cdn.example.com/v.mp4'));
  assert.ok(urls.includes('https://cdn.example.com/s.mp4?token=abc'));
  assert.ok(urls.includes('https://cdn.example.com/esc.mp4?q=1'));
  assert.ok(urls.includes('https://cdn.example.com/live.m3u8'));
  assert.ok(urls.includes('https://cdn.example.com/plain.flv'));
  assert.ok(!urls.some((u) => u.includes('bilivideo')), 'bilivideo 直链应被过滤');
  assert.equal(new Set(urls).size, urls.length, '结果应去重');
});

test('buildTemplateNote：有直链/只有播放页/没找到/降级四种中文说明', () => {
  const c = (inline: boolean, source = '腾讯视频') => ({
    title: 'T',
    url: 'https://x.example/a',
    kind: (inline ? 'mp4' : 'page') as 'mp4' | 'page',
    source,
    verified: true,
    inline,
  });
  assert.match(buildTemplateNote('肖申克的救赎', [c(true), c(false), c(false)], false), /网上还找到了 1 个能直接播的直链，另外找到了 2 个能看的播放页/);
  assert.match(buildTemplateNote('肖申克的救赎', [c(false)], false), /1 个能看的播放页，没找到能直接在这里播的直链/);
  assert.match(buildTemplateNote('肖申克的救赎', [], false), /没找到能播的片源/);
  assert.match(buildTemplateNote('肖申克的救赎', [], true), /联网搜索暂时不可用/);
  assert.match(buildTemplateNote('Sintel', [c(true, '内置片库')], false), /片库里正好有/);
});

/* ------------------------------ 注入式主流程测试 ----------------------------- */

test('findWatchSource：目录 + 搜索直链 + 播放页抽直链，逐条探测、内嵌优先排序、模型写 note', async () => {
  const calls = { probe: [] as string[], search: 0, complete: 0 };
  const hits: SearchHit[] = [
    { title: '肖申克的救赎_在线观看 - 腾讯视频', url: 'https://v.qq.com/x/cover/abc/h001.html', snippet: '肖申克的救赎高清完整版' },
    { title: '肖申克的救赎 在线观看_哔哩哔哩_bilibili', url: 'https://www.bilibili.com/video/BV1xx411c7mD', snippet: '肖申克的救赎' },
    { title: '肖申克的救赎 完整版', url: 'https://cdn.example.com/movie.mp4', snippet: '肖申克的救赎' },
    { title: '肖申克的救赎 (豆瓣)', url: 'https://movie.douban.com/subject/1292052/', snippet: '肖申克的救赎' },
    { title: '肖申克的救赎影评', url: 'https://www.bilibili.com/read/cv123', snippet: '肖申克的救赎' },
    { title: '无关结果', url: 'https://v.qq.com/x/cover/zzz.html', snippet: '别的片' },
    { title: '盗版聚合站', url: 'https://www.jumeibang.com/play/1.html', snippet: '肖申克的救赎' },
  ];
  const pageHtml: Record<string, string> = {
    'https://v.qq.com/x/cover/abc/h001.html': '<html><video src="https://cdn.example.com/qq.mp4"></video></html>',
    'https://www.bilibili.com/video/BV1xx411c7mD':
      '<html><script>var p="https:\\/\\/upos-sz-mirror.bilivideo.com\\/x.mp4";</script><video src="https://cdn.example.com/bili.mp4"></video></html>',
  };
  const probe = async (url: string, kind: string): Promise<ProbeResult> => {
    calls.probe.push(`${kind}:${url}`);
    if (kind === 'page') {
      const html = pageHtml[url];
      return html ? { ok: true, status: 200, contentType: 'text/html', html } : { ok: false, status: 404 };
    }
    if (url === 'https://cdn.example.com/dead.mp4') return { ok: false, status: 403, contentType: 'text/html' };
    if (/\.(mp4|webm)$/.test(url)) return { ok: true, status: 206, contentType: 'video/mp4' };
    return { ok: false, status: 403, contentType: 'text/html' };
  };
  const deps: Partial<FindSourceDeps> = {
    search: async () => {
      calls.search += 1;
      return { engine: 'bing', hits };
    },
    probe,
    complete: async () => {
      calls.complete += 1;
      return { content: '我帮你翻到了《肖申克的救赎》的片源，优先看第一个能直接播的。', model: '[按次]deepseek-v4.1-flash' };
    },
  };
  const res = await findWatchSource('看《肖申克的救赎》给我找个能播的地址', deps);
  assert.equal(res.title, '肖申克的救赎');
  assert.equal(res.query, '看《肖申克的救赎》给我找个能播的地址');
  assert.equal(res.engine, 'bing');
  assert.equal(res.degraded, false);
  assert.equal(res.noteSource, 'model');
  assert.equal(res.model, '[按次]deepseek-v4.1-flash');
  assert.match(res.note, /优先看第一个/);
  assert.ok(res.elapsedMs >= 0);

  const urls = res.candidates.map((c) => c.url);
  // 内嵌直链在前：搜索直链 → 播放页抽出的直链；然后才是播放页
  assert.deepEqual(urls, [
    'https://cdn.example.com/movie.mp4',
    'https://cdn.example.com/qq.mp4',
    'https://cdn.example.com/bili.mp4',
    'https://v.qq.com/x/cover/abc/h001.html',
    'https://www.bilibili.com/video/BV1xx411c7mD',
  ]);
  for (const c of res.candidates) {
    assert.equal(c.verified, true, '返回的候选必须都是实测可达的');
    assert.equal(c.inline, c.kind === 'mp4' || c.kind === 'webm');
  }
  assert.deepEqual(
    res.candidates.map((c) => [c.kind, c.source]),
    [
      ['mp4', '必应搜索'],
      ['mp4', '腾讯视频'],
      ['mp4', '哔哩哔哩'],
      ['page', '腾讯视频'],
      ['page', '哔哩哔哩'],
    ],
  );
  // 只探测了正规播放页（≤3）+ 目录直链 + 搜索直链 + 页内直链；豆瓣/影评/聚合站/无关结果不探测
  assert.ok(!calls.probe.some((p) => p.includes('douban') || p.includes('/read/') || p.includes('jumeibang') || p.includes('zzz')));
  assert.ok(!calls.probe.some((p) => p.includes('bilivideo')), '防盗链域名不应被探测');
  assert.equal(calls.search, 1);
  assert.equal(calls.complete, 1);
});

test('findWatchSource：目录命中（Sintel）内嵌直链排在搜索前，source=内置片库', async () => {
  const res = await findWatchSource('Sintel', {
    search: async () => ({ engine: 'bing', hits: [] }),
    probe: async (url, kind) => {
      if (kind !== 'page' && /\.(mp4|webm)$/.test(url)) return { ok: true, status: 206, contentType: 'video/mp4' };
      return { ok: false, status: 403 };
    },
    complete: async () => null,
  });
  assert.equal(res.engine, 'bing');
  assert.equal(res.degraded, false);
  assert.equal(res.noteSource, 'template');
  assert.equal(res.model, null);
  assert.match(res.note, /Sintel|片源/);
  const cat = res.candidates.filter((c) => c.source === '内置片库');
  assert.ok(cat.length >= 1, 'Sintel 应命中内置片库');
  assert.ok(cat.every((c) => c.inline && c.kind === 'mp4'));
  assert.ok(res.candidates.slice(0, cat.length).every((c) => c.source === '内置片库'), '目录候选应排最前');
});

test('findWatchSource：搜索不可用 → degraded=true / engine=none，仅剩目录候选，中文模板说明', async () => {
  let searchCalled = 0;
  const res = await findWatchSource('Sintel', {
    search: async () => {
      searchCalled += 1;
      return { engine: 'none', hits: [] };
    },
    probe: async (url, kind) => {
      if (kind !== 'page' && /\.(mp4|webm)$/.test(url)) return { ok: true, status: 206, contentType: 'video/mp4' };
      return { ok: false };
    },
    complete: async () => null,
  });
  assert.equal(searchCalled, 1);
  assert.equal(res.engine, 'none');
  assert.equal(res.degraded, true);
  assert.equal(res.noteSource, 'template');
  assert.ok(res.candidates.length > 0);
  assert.ok(res.candidates.every((c) => c.source === '内置片库' && c.verified));
  assert.match(res.note, /片库|片源/);
});

test('findWatchSource：全空且非降级 → 空候选 + 没找到的中文说明；模型抛错回落模板', async () => {
  const res = await findWatchSource('不存在的电影名甲', {
    search: async () => ({ engine: 'bing', hits: [] }),
    probe: async () => ({ ok: false }),
    complete: async () => {
      throw new Error('model down');
    },
  });
  assert.equal(res.engine, 'bing');
  assert.equal(res.degraded, false);
  assert.equal(res.candidates.length, 0);
  assert.equal(res.noteSource, 'template');
  assert.equal(res.model, null);
  assert.match(res.note, /没找到能播的片源/);
});

test('findWatchSource：模型返回空/过短 → 模板兜底，不返回空 note', async () => {
  const res = await findWatchSource('不存在的电影名乙', {
    search: async () => ({ engine: 'bing', hits: [] }),
    probe: async () => ({ ok: false }),
    complete: async () => ({ content: '  ', model: 'm' }),
  });
  assert.equal(res.noteSource, 'template');
  assert.equal(res.model, null);
  assert.ok(res.note.length >= 10);
});

test('findWatchSource：模型首调失败（冷连接超时/抛错）→ 总预算内重试一次并采用第二次结果', async () => {
  let calls = 0;
  const res = await findWatchSource('不存在的电影名丙', {
    search: async () => ({ engine: 'bing', hits: [] }),
    probe: async () => ({ ok: false }),
    complete: async () => {
      calls += 1;
      if (calls === 1) throw new Error('cold start timeout');
      return { content: '这次联网翻了一圈，暂时没找到能直接播的片源，换个片名再让我试试。', model: 'mock-model' };
    },
  });
  assert.equal(calls, 2, '首调失败后应重试一次');
  assert.equal(res.noteSource, 'model');
  assert.equal(res.model, 'mock-model');
  assert.match(res.note, /换个片名/);
});

test('WATCH_FIND_SEARCH=off 强制关闭联网搜索（降级断言开关）', async () => {
  const prev = process.env.WATCH_FIND_SEARCH;
  process.env.WATCH_FIND_SEARCH = 'off';
  try {
    let searchCalled = 0;
    const res = await findWatchSource('Sintel', {
      search: async () => {
        searchCalled += 1;
        return { engine: 'bing', hits: [] };
      },
      probe: async () => ({ ok: true, status: 206, contentType: 'video/mp4' }),
      complete: async () => null,
    });
    assert.equal(searchCalled, 0, '关闭搜索时不应调用 search');
    assert.equal(res.engine, 'none');
    assert.equal(res.degraded, true);
    assert.ok(res.candidates.length > 0, '目录候选仍应返回');
    assert.ok(res.candidates.every((c) => c.source === '内置片库'));
  } finally {
    if (prev === undefined) delete process.env.WATCH_FIND_SEARCH;
    else process.env.WATCH_FIND_SEARCH = prev;
  }
});

/* --------------------------------- 路由测试 -------------------------------- */

let app: FastifyInstance;

before(async () => {
  app = Fastify({ logger: false });
  await app.register(watchCatalogRoutes);
  await app.ready();
});

after(async () => {
  _setFindSourceTestDeps(null);
  await app.close();
});

test('POST /watch/find-source：空 query / 非字符串 → 400 中文说明', async () => {
  for (const payload of [{}, { query: '   ' }, { query: 123 }, { query: null }]) {
    const res = await app.inject({ method: 'POST', url: '/watch/find-source', payload });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
    const body = res.json() as { error: string; message: string };
    assert.equal(body.error, 'query_required');
    assert.match(body.message, /哪部片/);
  }
});

test('POST /watch/find-source：注入依赖下返回完整契约字段（200）', async () => {
  _setFindSourceTestDeps({
    search: async () => ({
      engine: 'bing',
      hits: [
        { title: '功夫熊猫 在线观看 - 腾讯视频', url: 'https://v.qq.com/x/cover/kfp/h001.html', snippet: '功夫熊猫' },
      ],
    }),
    probe: async (url, kind) => {
      if (kind === 'page') return { ok: true, status: 200, contentType: 'text/html', html: '<html>ok</html>' };
      return { ok: true, status: 206, contentType: 'video/mp4' };
    },
    complete: async () => ({ content: '我帮你在网上翻到了《功夫熊猫》的播放页，点开就能看。', model: 'mock-model' }),
  });
  try {
    const res = await app.inject({ method: 'POST', url: '/watch/find-source', payload: { query: '帮我找《功夫熊猫》的片源' } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Record<string, any>;
    for (const key of ['query', 'title', 'candidates', 'note', 'noteSource', 'model', 'engine', 'degraded', 'elapsedMs']) {
      assert.ok(key in body, `缺字段 ${key}`);
    }
    assert.equal(body.title, '功夫熊猫');
    assert.equal(body.engine, 'bing');
    assert.equal(body.degraded, false);
    assert.equal(body.noteSource, 'model');
    assert.equal(body.model, 'mock-model');
    assert.equal(body.candidates.length, 1);
    const c = body.candidates[0];
    assert.deepEqual(Object.keys(c).sort(), ['inline', 'kind', 'source', 'title', 'url', 'verified']);
    assert.equal(c.kind, 'page');
    assert.equal(c.source, '腾讯视频');
    assert.equal(c.verified, true);
    assert.equal(c.inline, false);
    assert.equal(c.url, 'https://v.qq.com/x/cover/kfp/h001.html');
    assert.match(body.title, /功夫熊猫/);
  } finally {
    _setFindSourceTestDeps(null);
  }
});

test('POST /watch/find-source：降级时仍 200（engine=none / degraded=true + 中文 note）', async () => {
  _setFindSourceTestDeps({
    search: async () => ({ engine: 'none', hits: [] }),
    probe: async () => ({ ok: false }),
    complete: async () => null,
  });
  try {
    const res = await app.inject({ method: 'POST', url: '/watch/find-source', payload: { query: '不存在的电影丙' } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as Record<string, any>;
    assert.equal(body.engine, 'none');
    assert.equal(body.degraded, true);
    assert.deepEqual(body.candidates, []);
    assert.equal(body.noteSource, 'template');
    assert.equal(body.model, null);
    assert.match(body.note, /联网搜索暂时不可用|没找到/);
  } finally {
    _setFindSourceTestDeps(null);
  }
});
