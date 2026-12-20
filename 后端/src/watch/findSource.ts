/**
 * 联网找片源（M24，2026-12-20）：「片源可以让 char 上网去找」的后端实现。
 *
 * 用户对 char 说「帮我找《XXX》的片源 / 看 XX 给我找个能播的地址」时：
 *   1) 先查内置片库（catalog.ts，合法免费直链）；
 *   2) 再真实联网搜索（实测本机/VPS 可达的引擎：cn.bing.com 为主，baidu 兜底；
 *      google / ddg / sogou / archive.org 不可达或验证码，不依赖）；
 *   3) 从搜索结果里挑「可播放页面」（腾讯视频 / 爱奇艺 / 哔哩哔哩 / 优酷 / 芒果TV / 网易视频…），
 *      抓页面 HTML 抽 mp4/webm 直链；对每条直链做 Range GET 实测（200/206 + video/*）、
 *      对播放页做 GET 实测（200 + text/html），测不通的直接丢弃；
 *   4) 调一次非流式补全（默认站子/环境变量的模型，DeepSeek）写中文说明 note；模型不可用时模板兜底。
 *
 * 原则：
 * - 不代理、不下载、不落库；只返回候选 {title,url,kind,source,verified,inline}。
 * - `inline:true` 仅限实测可达的 mp4/webm → 前端可直接塞进 <video> 播；其余（播放页）点开外链。
 * - 搜索/探测失败必须降级返回中文说明，绝不挂起：网络阶段总预算约 11s，LLM 约 4.5s（总 ≤ ~15s）。
 * - 测试/排障：`_setFindSourceTestDeps()` 可注入 search / probe / complete；环境变量
 *   `WATCH_FIND_SEARCH=off` 可强制关闭联网搜索（验证降级路径，degraded=true / engine='none'）。
 */
import { searchCatalog, type WatchCatalogItem } from './catalog.js';
import { openaiCompatibleAdapter } from '../adapters/openaiCompatible.js';
import { getAdapterConfig, getModelConfig } from '../routes/stations.js';

/* ---------------------------------- 类型 ---------------------------------- */

export type FoundKind = 'mp4' | 'webm' | 'm3u8' | 'flv' | 'page';
export type FindEngine = 'bing' | 'baidu' | 'none';

export interface FoundCandidate {
  title: string;
  url: string;
  kind: FoundKind;
  /** 来源：内置片库 / 平台名（腾讯视频、哔哩哔哩…）/ 必应搜索（直链兜底） */
  source: string;
  /** 后端实测可达：直链 Range GET 200/206 + 视频类型；播放页 GET 200 + text/html。失败的不返回。 */
  verified: boolean;
  /** 前端能直接 <video> 播（仅实测可达的 mp4/webm） */
  inline: boolean;
}

export interface WatchFindSourceResult {
  query: string;
  title: string;
  candidates: FoundCandidate[];
  /** 中文说明：模型生成（noteSource='model'）或模板兜底（'template'） */
  note: string;
  noteSource: 'model' | 'template';
  model: string | null;
  /** 实际响应成功的搜索引擎；'none' = 公网搜索不可用（此时 degraded=true） */
  engine: FindEngine;
  /** true = 联网搜索不可用，候选只可能来自内置片库（或为空） */
  degraded: boolean;
  elapsedMs: number;
}

export interface SearchHit {
  title: string;
  url: string;
  snippet?: string;
}

export interface ProbeResult {
  ok: boolean;
  status?: number;
  contentType?: string;
  /** kind='page' 且响应为 HTML 时带回页面源码（用于抽直链） */
  html?: string;
}

export interface FindSourceDeps {
  fetchImpl?: typeof fetch;
  search?: (title: string, fetchImpl: typeof fetch, timeoutMs: number) => Promise<{ engine: FindEngine; hits: SearchHit[] }>;
  probe?: (url: string, kind: FoundKind, timeoutMs: number) => Promise<ProbeResult>;
  complete?: (input: { system: string; user: string }, timeoutMs: number) => Promise<{ content: string; model: string } | null>;
  searchEnabled?: boolean;
}

/* --------------------------------- 常量 ---------------------------------- */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const BASE_HEADERS: Record<string, string> = {
  'User-Agent': UA,
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
};

const MAX_QUERY_LEN = 120;
const MAX_TITLE_LEN = 40;
const MAX_CANDIDATES = 8;

const SEARCH_TIMEOUT_MS = 4500;
const PAGE_TIMEOUT_MS = 4000;
const PROBE_TIMEOUT_MS = 3500;
/** 单次模型调用预算；首调可能是冷连接，实测 4.5s 偶尔不够（2026-12-20 首跑肖申克即超时回落模板） */
const LLM_TIMEOUT_MS = 6500;
/** 网络阶段预算（搜索 + 抓页 + 探测）；到点后一律按失败处理，不再等待 */
const NETWORK_BUDGET_MS = 11000;
/** 整个接口的软上限：LLM 最多用到这个点 */
const TOTAL_BUDGET_MS = 15000;

/* --------------------------- 纯函数：片名清洗 ---------------------------- */

const NO_BRACKET_STOPS = [
  '给我',
  '帮我',
  '帮忙',
  '替我',
  '能播',
  '片源',
  '在线观看',
  '在线看',
  '播放地址',
  '播放链接',
  '能看',
  '哪里看',
  '在哪看',
  '资源',
  '地址',
  '链接',
  '谢谢',
  '可以吗',
  '好不好',
];

/**
 * 把用户输入清洗成「查询原文 + 片名」：
 * - 有《》优先取书名号里的内容（「看《肖申克的救赎》给我找个能播的地址」→ 肖申克的救赎）；
 * - 没有书名号时，截断到「给我/片源/能播/在线观看…」等请求词之前，再去掉开头动词（帮我找/看/搜一下…）。
 * 清洗不出片名时退回原句（最多 40 字），保证接口总能给出中文说明而不是报错。
 */
export function normalizeWatchQuery(raw: string): { query: string; title: string } {
  const query = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_LEN);
  const book = query.match(/《([^》]{1,60})》/);
  let title = '';
  if (book) {
    title = book[1];
  } else {
    let s = query.replace(/^[「『"“'‘\s]+|[」』"”'’\s]+$/g, '');
    // 关键词在前的句式：「帮我找片源：功夫熊猫 / 片源：让子弹飞 / 找片源 功夫熊猫 / 我想在线看功夫熊猫」。
    // 这类句子如果直接按「请求词截断」，片名会被整段切掉（或只剩请求词），所以先把「关键词 + 分隔符」前的内容去掉，
    // 冒号/空格/是/叫 之后到句末即片名；再清掉片名尾巴上重复的请求词（如「片源：肖申克的救赎的片源」）。
    const KF_SEP =
      /(?:片源|播放源|播放地址|播放链接|视频源|资源|能播的?(?:地址|链接|片源|源)|能看的?(?:地址|链接|片源|源)|在线观看|在线看|哪里看|哪儿看|在哪看|哪能看)\s*(?:[:：]|是|叫|为|——|—|,|，|\s+)\s*(.+)$/;
    const KF_LOOK = /(?:在线观看|在线看|哪里看|哪儿看|在哪看|哪能看)\s*(.+)$/;
    const kf = s.match(KF_SEP) ?? s.match(KF_LOOK);
    if (kf) {
      let t = kf[1].trim();
      for (let n = 0; n < 4; n += 1) {
        const before = t;
        t = t
          .replace(
            /(?:的)?(?:片源|播放源|播放地址|播放链接|视频源|资源|在线观看|在线看|能播的?(?:地址|链接|片源|源)|能看的?(?:地址|链接|片源|源)|谢谢|可以吗|好不好|行吗|给我|帮我|帮忙|一下|呗|吧|吗|呢)\s*[。.!！?？~～]*\s*$/,
            '',
          )
          .replace(/^[「『"“'‘《：:，,\s]+|[」』"”'’》：:，,。\s]+$/g, '')
          .trim();
        if (t === before) break;
      }
      if (t) title = t;
    }
    if (!title) {
      let cut = s.length;
      for (const w of NO_BRACKET_STOPS) {
        const i = s.indexOf(w);
        if (i > 0 && i < cut) cut = i;
      }
      s = s.slice(0, cut);
      for (let n = 0; n < 4; n += 1) {
        const before = s;
        s = s
          .replace(/^(?:请|麻烦|你|那个|我想|想)?(?:帮我|给我|替我|帮忙|帮|给)?(?:联网|上网)?(?:找一下|找找|找|搜一下|搜搜|搜|查一下|查|看看|看|要)?(?:一下|下)?/, '')
          .trim();
        s = s.replace(/^(?:的|个|一部|部|一下)\s*/, '').replace(/[的\s]+$/, '').trim();
        if (s === before) break;
      }
      title = s.replace(/^[「『"“'‘《]+|[」』"”'’》]+$/g, '');
    }
  }
  title = title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LEN).trim();
  if (!title) title = query.replace(/[《》]/g, '').slice(0, MAX_TITLE_LEN).trim() || query.slice(0, MAX_TITLE_LEN);
  return { query, title };
}

/* ------------------------- 纯函数：URL / 标题工具 ------------------------- */

const MEDIA_EXT_RE = /\.(mp4|m4v|webm|m3u8|flv)(?:$|[?#])/i;

/** 从 URL 判断媒体类型（只看扩展名；m4v 归一为 mp4）；不是媒体直链返回 null */
export function mediaKindFromUrl(url: string): FoundKind | null {
  let path = url;
  try {
    const u = new URL(url);
    path = u.pathname;
  } catch {
    /* 非法 URL 直接走正则 */
  }
  const m = path.match(MEDIA_EXT_RE);
  if (!m) return null;
  const ext = m[1].toLowerCase();
  if (ext === 'm4v') return 'mp4';
  return ext as FoundKind;
}

export function isInlineKind(kind: FoundKind): boolean {
  return kind === 'mp4' || kind === 'webm';
}

/** 已知可播放页面（只收正规视频平台的播放页；百科/豆瓣/资讯/聚合站一律跳过） */
const PLAY_PAGES: { re: RegExp; label: string; pathRe?: RegExp }[] = [
  { re: /(^|\.)v\.qq\.com$/i, label: '腾讯视频', pathRe: /\/(x|cover|page)\//i },
  { re: /(^|\.)iqiyi\.com$/i, label: '爱奇艺', pathRe: /\/(v_|v\/|a_)/i },
  { re: /(^|\.)bilibili\.com$/i, label: '哔哩哔哩', pathRe: /\/(bangumi\/play|video\/BV|video\/av|list\/)/i },
  { re: /(^|\.)bilibili\.tv$/i, label: '哔哩哔哩' },
  { re: /(^|\.)youku\.com$/i, label: '优酷', pathRe: /\/(v_show|playlist_show)\//i },
  { re: /(^|\.)mgtv\.com$/i, label: '芒果TV', pathRe: /\/h\//i },
  { re: /(^|\.)163\.com$/i, label: '网易视频', pathRe: /\/v\/video\//i },
  { re: /(^|\.)haokan\.baidu\.com$/i, label: '百度好看', pathRe: /\/v\b/i },
  { re: /(^|\.)pptv\.com$/i, label: 'PPTV', pathRe: /\/(bike|tv|v)\//i },
  { re: /(^|\.)miguvideo\.com$/i, label: '咪咕视频' },
  { re: /(^|\.)le\.com$/i, label: '乐视视频' },
  { re: /(^|\.)acfun\.cn$/i, label: 'AcFun' },
];

/** 命中正规视频平台播放页时返回平台名，否则 null */
export function playPageSource(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  // 搜狐：只收 tv.sohu.com 的播放页；www.sohu.com/a/ 是资讯稿，跳过
  if (/(^|\.)sohu\.com$/i.test(host)) {
    return /^tv\./i.test(host) && /\/(v|tv)\//i.test(path) ? '搜狐视频' : null;
  }
  for (const p of PLAY_PAGES) {
    if (!p.re.test(host)) continue;
    if (p.pathRe && !p.pathRe.test(path + u.search)) return null;
    return p.label;
  }
  return null;
}

/** 防盗链/不可直连的媒体 CDN：即使抽到也不收（实测 bilivideo 直链返回 959） */
const BLOCKED_MEDIA_HOST_RE = /(^|\.)(bilivideo\.com|bilivideo\.cn|hdslb\.com)$/i;

export function isBlockedMediaUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return BLOCKED_MEDIA_HOST_RE.test(u.hostname);
  } catch {
    return true;
  }
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)));
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 搜索结果标题里常见的站点尾巴（腾讯视频/爱奇艺/…，含「原PPTV」这种写法） */
const TITLE_SITE_TAIL_RE =
  /\s*[-_|—–]\s*(?:原)?(?:哔哩哔哩|bilibili|腾讯视频|爱奇艺|优酷|芒果TV|搜狐视频|网易视频|百度好看|PPTV|PP视频|咪咕视频|乐视网|乐视视频|AcFun|西瓜视频|抖音)[^-_|—–]*$/i;

/** 不在白名单里的长尾站名（…_星辰影视 / -XX视频）：带分隔符时按「XX视频/影视/影院」剥掉 */
const TITLE_GENERIC_SITE_TAIL_RE = /\s*[-_|—–]\s*[^-_|—–]{1,12}(?:视频|影视|影院|电影网|视频网)\s*$/i;

/** 推广词串（可连写：电影完整版 / 高清1080P / 在线观看 / 免费在线播放 …） */
const TITLE_PROMO_RUN = '(?:电影|电视剧|剧集|正片|高清|超清|蓝光|完整版|免费|在线观看|在线播放|在线|观看|播放|全集|视频|预告片?|花絮|正版|\\d{3,4}[pP]|4[kK])+';

/** 结尾的推广词串：前面必须是分隔符或空格，避免误伤片名本身 */
const TITLE_PROMO_TAIL_RE = new RegExp(`(?:\\s*[-_|—–]\\s*|\\s+)(${TITLE_PROMO_RUN})\\s*$`, 'i');

/**
 * 去掉搜索结果标题里的站点后缀/推广词，压到 44 字以内。
 *
 * Bing 的标题常是拼接体，例如：
 *   `肖申克的救赎 _电影_高清完整版视频 在线观看 _腾讯视频`
 *   `《 肖申克的救赎 》电影完整版-高清正版 在线观看 -爱奇艺`
 * 所以这里按「站点尾巴 → 通用站名 → 推广词串」循环剥到稳定：
 * - `【高清】肖申克的救赎 完整版` → `肖申克的救赎 完整版`（独立成词的「完整版」保留，说明是完整版而非预告）；
 * - `肖申克的救赎 电影完整版-高清正版 在线观看` → `肖申克的救赎`（连写的「电影完整版」「-高清正版」当推广词剥掉）；
 * - `肖申克的救赎 BD中英双字_网易视频` → `肖申克的救赎 BD中英双字`（画质/字幕说明保留）。
 */
export function cleanHitTitle(title: string, fallback: string): string {
  let s = decodeEntities(String(title ?? '')).replace(/\s+/g, ' ').trim();
  // 搜索摘要截断留下的省略号尾巴
  s = s.replace(/\s*(?:\.{2,}|…+)\s*$/g, '').trim();
  // 开头的【高清】【电影】之类标签、书名号/方括号高亮外壳
  s = s.replace(/^[【\[][^】\]]{1,10}[】\]]\s*/, '').trim();
  s = s
    .replace(/[《》【】]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([（(])/g, '$1')
    .trim();
  // 循环剥尾巴：Bing 标题里站点名和推广词会交替出现
  for (let i = 0; i < 8; i++) {
    const before = s;
    s = s.replace(TITLE_SITE_TAIL_RE, '').replace(TITLE_GENERIC_SITE_TAIL_RE, '').trim();
    const m = s.match(TITLE_PROMO_TAIL_RE);
    if (m) {
      const sep = m[0].slice(0, m[0].length - m[1].length);
      // 「 完整版」独立成词（空格分隔）保留；「_完整版」「电影完整版」等当推广词剥掉
      const keepFull = m[1] === '完整版' && /^\s+$/.test(sep);
      if (keepFull) break;
      s = s.slice(0, m.index).trim();
    }
    if (s === before) break;
  }
  // 剥完尾巴后才露出来的开头标签，再清一次（如「【高清】片名 _电影」）
  s = s.replace(/^[【\[][^】\]]{1,10}[】\]]\s*/, '').trim();
  if (!s) s = fallback;
  return s.length > 44 ? `${s.slice(0, 43)}…` : s;
}

/** 相关性过滤：标题/摘要里要出现片名（中文按 2-gram 命中 ≥2 个；英文按单词命中）——挡掉 Bing 拆词/广告垃圾 */
export function isRelevantHit(title: string, hit: SearchHit): boolean {
  const norm = (x: string): string => x.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const t = norm(title);
  if (!t) return true;
  const text = norm(`${hit.title} ${hit.snippet ?? ''}`);
  if (text.includes(t)) return true;
  const grams: string[] = [];
  if (/[\u4e00-\u9fff]/.test(t)) {
    const cjk = t.replace(/[^\u4e00-\u9fff]/g, '');
    for (let i = 0; i < cjk.length - 1; i += 1) grams.push(cjk.slice(i, i + 2));
  } else {
    grams.push(...t.split(/[^a-z0-9]+/).filter((w) => w.length >= 3));
  }
  if (grams.length === 0) return text.includes(t.slice(0, 2));
  const need = Math.min(2, grams.length);
  return grams.filter((g) => text.includes(g)).length >= need;
}

/* ---------------------------- 搜索：Bing / 百度 ---------------------------- */

/** 解 Bing 的跳转链接（/ck/a?...&u=a1<base64url>） */
export function unwrapBingUrl(href: string): string {
  try {
    const u = new URL(href, 'https://cn.bing.com');
    if (/(^|\.)bing\.com$/i.test(u.hostname) && u.pathname.startsWith('/ck/a')) {
      const enc = u.searchParams.get('u');
      if (enc && enc.startsWith('a1')) {
        const b64 = enc.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
        const dec = Buffer.from(pad, 'base64').toString('utf8');
        if (/^https?:\/\//i.test(dec)) return dec;
      }
    }
    return u.toString();
  } catch {
    return href;
  }
}

/** 解析 Bing 结果页：<li class="b_algo"> 块 → h2 a[href] + <p> 摘要 */
export function parseBingResults(html: string): SearchHit[] {
  const blocks = html.match(/<li[^>]*class="[^"]*b_algo[^"]*"[\s\S]*?<\/li>/gi) ?? [];
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    const m = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!m) continue;
    const url = unwrapBingUrl(decodeEntities(m[1]));
    const title = stripTags(m[2]);
    if (!/^https?:\/\//i.test(url) || !title || seen.has(url)) continue;
    seen.add(url);
    const p = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    hits.push({ title, url, snippet: p ? stripTags(p[1]) : '' });
  }
  return hits;
}

/** 解析百度结果页：h3 标题 + 跳转链接（www.baidu.com/link?url=...），以及 mu="直链"（媒体） */
export function parseBaiduResults(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const add = (title: string, url: string, snippet = ''): void => {
    const t = stripTags(title);
    if (!t || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    hits.push({ title: t, url, snippet: stripTags(snippet) });
  };
  // 1) 媒体直链：mu="https://..."
  const muRe = /mu="(https?:\/\/[^"]+?)"/gi;
  let mm: RegExpExecArray | null;
  while ((mm = muRe.exec(html)) !== null) {
    const url = decodeEntities(mm[1]);
    if (mediaKindFromUrl(url)) add('', url);
  }
  // 2) 自然结果：<h3 ...><a href="...">标题</a></h3>
  const blockRe = /<div[^>]*class="[^"]*result[^"]*"[\s\S]*?<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h3>([\s\S]{0,1200}?)(?=<div[^>]*class="[^"]*result|$)/gi;
  let bm: RegExpExecArray | null;
  while ((bm = blockRe.exec(html)) !== null) {
    add(bm[2], decodeEntities(bm[1]), bm[3].replace(/<[^>]*>/g, ' ').slice(0, 160));
  }
  // 兜底：直接找 h3 a（有些结果块没有 result class）
  if (hits.length === 0) {
    const h3Re = /<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h3>/gi;
    let hm: RegExpExecArray | null;
    while ((hm = h3Re.exec(html)) !== null) add(hm[2], decodeEntities(hm[1]));
  }
  return hits;
}

/* --------------------------------- HTTP 工具 -------------------------------- */

async function fetchUnderTimeout<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  consume: (res: Response) => Promise<T>,
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(300, Math.round(timeoutMs)));
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal, redirect: 'follow' });
    return await consume(res);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchHtml(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; contentType: string; html: string }> {
  return fetchUnderTimeout(
    fetchImpl,
    url,
    { headers: { ...BASE_HEADERS, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', ...extraHeaders } },
    timeoutMs,
    async (res) => {
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      const html = await res.text();
      return { status: res.status, contentType, html };
    },
  );
}

/** 百度跳转链接（www.baidu.com/link?url=...）→ 跟随重定向拿到真实 URL；失败原样返回 */
async function resolveRedirect(fetchImpl: typeof fetch, link: string, timeoutMs: number): Promise<string> {
  try {
    return await fetchUnderTimeout(
      fetchImpl,
      link,
      { headers: { ...BASE_HEADERS, Accept: 'text/html,*/*' } },
      timeoutMs,
      async (res) => {
        try {
          await res.body?.cancel();
        } catch {
          /* 忽略 */
        }
        return res.url || link;
      },
    );
  } catch {
    return link;
  }
}

/** 默认搜索：cn.bing.com → 失败则 baidu 兜底；都不可用返回 engine='none' */
async function defaultSearch(
  title: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ engine: FindEngine; hits: SearchHit[] }> {
  const q = `${title} 在线观看`;
  const budget = Math.max(800, timeoutMs);
  let bingResponded = false;
  try {
    const { status, html } = await fetchHtml(
      fetchImpl,
      `https://cn.bing.com/search?q=${encodeURIComponent(q)}&setlang=zh-Hans&cc=CN`,
      budget,
    );
    if (status === 200) {
      bingResponded = true;
      const hits = parseBingResults(html).filter((h) => isRelevantHit(title, h));
      if (hits.length > 0) return { engine: 'bing', hits: hits.slice(0, 12) };
    }
  } catch {
    /* 走百度兜底 */
  }
  try {
    const { status, html } = await fetchHtml(
      fetchImpl,
      `https://www.baidu.com/s?wd=${encodeURIComponent(q)}&ie=utf-8`,
      Math.max(800, Math.min(budget, 3500)),
    );
    if (status === 200) {
      const raw = parseBaiduResults(html).filter((h) => isRelevantHit(title, h));
      // 百度自然结果是跳转链接：并行解析出真实地址（最多 8 条）
      const resolved = await Promise.all(
        raw.slice(0, 10).map(async (h) => {
          if (/baidu\.com\/link/i.test(h.url)) {
            const real = await resolveRedirect(fetchImpl, h.url, 2600);
            return { ...h, url: real };
          }
          return h;
        }),
      );
      const hits = resolved.filter((h) => !/baidu\.com\/link/i.test(h.url));
      if (hits.length > 0) return { engine: 'baidu', hits: hits.slice(0, 10) };
    }
  } catch {
    /* 都不可用 */
  }
  return { engine: bingResponded ? 'bing' : 'none', hits: [] };
}

/* --------------------------------- 探测实现 -------------------------------- */

function looksLikeVideoContentType(ct: string): boolean {
  return /^video\//.test(ct) || ct.includes('application/octet-stream') || ct.includes('binary/octet-stream');
}

/** 默认探测：直链 Range GET（bytes=0-2047）要求 200/206 + 视频类型；播放页 GET 要求 200 + text/html */
async function defaultProbe(fetchImpl: typeof fetch, url: string, kind: FoundKind, timeoutMs: number): Promise<ProbeResult> {
  const budget = Math.max(500, Math.round(timeoutMs));
  if (kind === 'page') {
    try {
      return await fetchUnderTimeout(
        fetchImpl,
        url,
        { headers: { ...BASE_HEADERS, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } },
        budget,
        async (res) => {
          const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
          if (res.status !== 200 || !contentType.includes('text/html')) {
            try {
              await res.body?.cancel();
            } catch {
              /* 忽略 */
            }
            return { ok: false, status: res.status, contentType };
          }
          const html = await res.text();
          return { ok: html.length > 0, status: res.status, contentType, html };
        },
      );
    } catch {
      return { ok: false };
    }
  }
  try {
    return await fetchUnderTimeout(
      fetchImpl,
      url,
      { headers: { ...BASE_HEADERS, Range: 'bytes=0-2047', Accept: '*/*' } },
      budget,
      async (res) => {
        const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
        const contentRange = res.headers.get('content-range') ?? '';
        try {
          await res.body?.cancel();
        } catch {
          /* 忽略 */
        }
        const total = Number((contentRange.match(/\/(\d+)\s*$/) ?? [])[1] ?? 0);
        const okStatus = res.status === 200 || res.status === 206;
        const ok = okStatus && looksLikeVideoContentType(contentType) && (res.status === 200 || total > 0);
        return { ok, status: res.status, contentType };
      },
    );
  } catch {
    return { ok: false };
  }
}

/* ------------------------------ 页面直链抽取 ------------------------------ */

/**
 * 从播放页 HTML 里抽媒体直链：<video>/<source> 的 src、og:video / twitter:player:stream、
 * 裸链接（含 JSON 里 `\/` / `\u002F` 转义的 mp4/webm/m3u8/flv）。返回去重后的绝对 URL。
 */
export function extractMediaUrls(html: string): string[] {
  const text = String(html ?? '')
    .replace(/\\u002[fF]/g, '/')
    .replace(/\\u0026/g, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&');
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string): void => {
    const u = raw.trim().replace(/[),.;'"]+$/g, '');
    if (!/^https?:\/\//i.test(u) || seen.has(u)) return;
    if (isBlockedMediaUrl(u)) return;
    if (!mediaKindFromUrl(u)) return;
    seen.add(u);
    out.push(u);
  };
  // 1) <meta property="og:video..." content="..."> / twitter:player:stream
  for (const tag of text.match(/<meta\b[^>]*>/gi) ?? []) {
    if (!/(?:og:video|twitter:player:stream)/i.test(tag)) continue;
    const m = tag.match(/content=["']([^"']+)["']/i);
    if (m) add(decodeEntities(m[1]));
  }
  // 2) <video src> / <source src>
  const attrRe = /<(?:video|source)\b[^>]*\bsrc=["']([^"']+)["']/gi;
  let am: RegExpExecArray | null;
  while ((am = attrRe.exec(text)) !== null) add(decodeEntities(am[1]));
  // 3) 裸媒体链接（含查询串）
  const bareRe = /https?:\/\/[^\s"'<>\\]+?\.(?:mp4|m4v|webm|m3u8|flv)(?:\?[^\s"'<>\\]*)?/gi;
  let bm: RegExpExecArray | null;
  while ((bm = bareRe.exec(text)) !== null) add(decodeEntities(bm[0]));
  return out;
}

/* -------------------------------- 候选组装 -------------------------------- */

interface RawCandidate {
  title: string;
  url: string;
  kind: FoundKind;
  source: string;
  /** 越小越靠前：内置片库 0，搜索直链 10+i，播放页 20+i，页内直链 +0.5 */
  score: number;
}

function catalogRawCandidates(title: string): RawCandidate[] {
  let items: WatchCatalogItem[] = [];
  try {
    items = searchCatalog(title, '');
  } catch {
    items = [];
  }
  const out: RawCandidate[] = [];
  for (const it of items) {
    const kind = mediaKindFromUrl(it.url);
    if (!kind || kind === 'page' || !isInlineKind(kind)) continue;
    out.push({ title: it.title, url: it.url, kind, source: '内置片库', score: 0 });
  }
  return out;
}

/* ------------------------------- 模型写 note ------------------------------- */

const NOTE_SYSTEM =
  '你是小蓝莓里的 char，一个陪用户看电影的 AI 伙伴。说话自然、简短、像朋友聊天，用中文，2~3 句、不超过 120 字。' +
  '只根据给你的候选说事实，不要编造片源、不要写网址、不要用 Markdown 列表，也不要提“模型/系统/接口”。';

function buildNoteUser(input: {
  title: string;
  candidates: FoundCandidate[];
  degraded: boolean;
  engine: FindEngine;
}): string {
  const { title, candidates, degraded, engine } = input;
  if (candidates.length === 0) {
    return degraded
      ? `用户想找《${title}》的片源。这次联网搜索不可用（${engine === 'none' ? '必应和百度都没连上' : '搜索没有返回结果'}），内置片库也没有匹配的。请用 2 句话如实告诉用户这次没找到，并让 TA 稍后再试或换个片名。`
      : `用户想找《${title}》的片源。我联网搜了，但没有找到实测能播的片源，内置片库也没有匹配的。请用 2 句话如实告诉用户没找到，建议 TA 换个片名或别名再试。`;
  }
  const lines = candidates
    .slice(0, 6)
    .map((c, i) => `${i + 1}. ${c.title}｜来源：${c.source}｜${c.inline ? '可直接在站内播的直链' : '需要点开的播放页'}｜已实测可达`);
  return (
    `用户想找《${title}》的片源。我实际联网找到并实测了这些候选（按推荐顺序）：\n${lines.join('\n')}\n` +
    '请用 2~3 句话告诉用户：找到了什么、优先推荐哪个、哪些能直接在站内播、哪些要点开播放页。只输出这段话。'
  );
}

/** 中文模板兜底（模型未配置/失败/超时/返回为空时用） */
export function buildTemplateNote(title: string, candidates: FoundCandidate[], degraded: boolean): string {
  const inlineCatalog = candidates.filter((c) => c.inline && c.source === '内置片库').length;
  const inlineOther = candidates.filter((c) => c.inline && c.source !== '内置片库').length;
  const pages = candidates.filter((c) => !c.inline && c.kind === 'page').length;
  const otherLinks = candidates.filter((c) => !c.inline && c.kind !== 'page').length;
  const inlineTotal = inlineCatalog + inlineOther;
  if (candidates.length === 0) {
    return degraded
      ? `《${title}》这次没找到能播的片源：联网搜索暂时不可用，内置片库也没有收录这部。等网络恢复再让我试一次吧。`
      : `我在网上翻了翻《${title}》，没找到能播的片源，内置片库也没有收录这部。换个别名或更短的片名再让我找找？`;
  }
  const parts: string[] = [];
  if (inlineCatalog > 0) parts.push(`片库里正好有 ${inlineCatalog} 个能直接播的《${title}》相关片源`);
  if (inlineOther > 0) parts.push(`网上还找到了 ${inlineOther} 个能直接播的直链`);
  const playable: string[] = [];
  if (pages > 0) playable.push(`${pages} 个能看的播放页`);
  if (otherLinks > 0) playable.push(`${otherLinks} 个播放链接`);
  if (playable.length > 0) {
    const lead = inlineTotal > 0 ? '另外' : '网上';
    const tail = inlineTotal > 0 ? '' : '，没找到能直接在这里播的直链';
    parts.push(`${lead}找到了 ${playable.join(' 和 ')}${tail}`);
  }
  return `${parts.join('，')}。${inlineTotal > 0 ? '已经把能直接点开就看的排在前面了，' : ''}先从第一个看起吧。`;
}

async function defaultComplete(
  input: { system: string; user: string },
  timeoutMs: number,
): Promise<{ content: string; model: string } | null> {
  try {
    const adapter = openaiCompatibleAdapter(getAdapterConfig());
    const model = getModelConfig().model || '';
    const res = await adapter.complete(
      {
        model,
        messages: [
          { role: 'system', content: input.system },
          { role: 'user', content: input.user },
        ],
        temperature: 0.7,
        maxTokens: 220,
      },
      { signal: AbortSignal.timeout(Math.max(800, Math.round(timeoutMs))) },
    );
    const content = (res.content ?? '').trim();
    if (!content) return null;
    return { content, model };
  } catch {
    return null;
  }
}

function cleanModelNote(text: string): string {
  let s = String(text ?? '').trim();
  s = s.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/i, '').trim();
  s = s.replace(/^["“'‘]+|["”'’]+$/g, '').trim();
  s = s.replace(/\s+/g, ' ');
  if (s.length > 320) s = `${s.slice(0, 319)}…`;
  return s;
}

/* --------------------------------- 主流程 --------------------------------- */

let testDeps: Partial<FindSourceDeps> | null = null;

/** 仅测试用：注入 search / probe / complete 等依赖；传 null 恢复默认 */
export function _setFindSourceTestDeps(deps: Partial<FindSourceDeps> | null): void {
  testDeps = deps;
}

interface ResolvedDeps {
  fetchImpl: typeof fetch;
  search: NonNullable<FindSourceDeps['search']>;
  probe: NonNullable<FindSourceDeps['probe']>;
  complete: NonNullable<FindSourceDeps['complete']>;
  searchEnabled: boolean;
}

function resolveDeps(overrides?: Partial<FindSourceDeps>): ResolvedDeps {
  const fromTest = testDeps ?? {};
  const pick = <K extends keyof FindSourceDeps>(key: K): FindSourceDeps[K] =>
    overrides?.[key] ?? fromTest[key];
  const fetchImpl = pick('fetchImpl') ?? fetch;
  return {
    fetchImpl,
    search: pick('search') ?? ((title, f, t) => defaultSearch(title, f, t)),
    probe: pick('probe') ?? ((url, kind, t) => defaultProbe(fetchImpl, url, kind, t)),
    complete: pick('complete') ?? ((input, t) => defaultComplete(input, t)),
    searchEnabled: pick('searchEnabled') ?? process.env.WATCH_FIND_SEARCH !== 'off',
  };
}

function remain(deadline: number, fallback: number): number {
  return Math.max(500, Math.min(fallback, deadline - Date.now()));
}

async function safeProbe(deps: ResolvedDeps, url: string, kind: FoundKind, timeoutMs: number): Promise<ProbeResult> {
  try {
    return await deps.probe(url, kind, timeoutMs);
  } catch {
    return { ok: false };
  }
}

/**
 * 联网找片源主入口。
 * @param rawQuery 用户原句或片名（如 `帮我找《肖申克的救赎》的片源` / `肖申克的救赎`）
 * @param overrides 测试注入（也可用 `_setFindSourceTestDeps`）
 */
export async function findWatchSource(rawQuery: string, overrides?: Partial<FindSourceDeps>): Promise<WatchFindSourceResult> {
  const started = Date.now();
  const deps = resolveDeps(overrides);
  const { query, title } = normalizeWatchQuery(rawQuery);
  const netDeadline = started + NETWORK_BUDGET_MS;

  /* 1) 内置片库 + 联网搜索 并行（搜索在后台，先不阻塞目录） */
  const searchPromise: Promise<{ engine: FindEngine; hits: SearchHit[] }> = deps.searchEnabled
    ? deps
        .search(title, deps.fetchImpl, remain(netDeadline, SEARCH_TIMEOUT_MS))
        .catch(() => ({ engine: 'none' as FindEngine, hits: [] as SearchHit[] }))
    : Promise.resolve({ engine: 'none' as FindEngine, hits: [] as SearchHit[] });
  const catalogRaw = catalogRawCandidates(title);

  let searchResult: { engine: FindEngine; hits: SearchHit[] };
  try {
    searchResult = await searchPromise;
  } catch {
    searchResult = { engine: 'none', hits: [] };
  }
  const engine: FindEngine = searchResult.engine;
  const degraded = engine === 'none';
  const searchSource = engine === 'baidu' ? '百度搜索' : '必应搜索';

  /* 2) 从搜索结果里分类：直链 / 正规平台播放页；其余（百科/豆瓣/资讯/聚合站）跳过 */
  const rawList: RawCandidate[] = [];
  const seen = new Set<string>();
  const pushRaw = (c: RawCandidate): void => {
    const key = c.url.replace(/#.*$/, '');
    if (seen.has(key)) return;
    seen.add(key);
    rawList.push(c);
  };
  catalogRaw.forEach(pushRaw);

  const pageTargets: RawCandidate[] = [];
  const mediaTargets: RawCandidate[] = [];
  for (const [i, hit] of (searchResult.hits ?? []).slice(0, 12).entries()) {
    if (!hit || typeof hit.url !== 'string') continue;
    if (!isRelevantHit(title, hit)) continue;
    const mk = mediaKindFromUrl(hit.url);
    if (mk) {
      const c: RawCandidate = {
        title: cleanHitTitle(hit.title, title),
        url: hit.url,
        kind: mk,
        source: searchSource,
        score: 10 + i,
      };
      pushRaw(c);
      mediaTargets.push(c);
      continue;
    }
    if (isBlockedMediaUrl(hit.url)) continue;
    const platform = playPageSource(hit.url);
    if (!platform) continue;
    const c: RawCandidate = {
      title: cleanHitTitle(hit.title, title),
      url: hit.url,
      kind: 'page',
      source: platform,
      score: 20 + i,
    };
    pushRaw(c);
    pageTargets.push(c);
  }

  /* 3) 探测：目录直链 + 搜索直链 + 播放页（最多 3 个）并行；播放页顺带抽直链 */
  const directTargets = [...catalogRaw.slice(0, 5), ...mediaTargets.slice(0, 4)];
  const pageProbeTargets = pageTargets.slice(0, 3);
  const probeBudget = remain(netDeadline, PROBE_TIMEOUT_MS);
  const pageBudget = remain(netDeadline, PAGE_TIMEOUT_MS);
  const [directProbes, pageProbes] = await Promise.all([
    Promise.all(directTargets.map(async (m) => ({ m, pr: await safeProbe(deps, m.url, m.kind, probeBudget) }))),
    Promise.all(pageProbeTargets.map(async (p) => ({ p, pr: await safeProbe(deps, p.url, 'page', pageBudget) }))),
  ]);

  const found: RawCandidate[] = [];
  for (const { m, pr } of directProbes) {
    if (pr.ok && m.kind !== 'page') found.push(m);
  }

  const extractedTargets: RawCandidate[] = [];
  for (const { p, pr } of pageProbes) {
    if (pr.ok) found.push(p); // 播放页实测 200 + HTML，保留为 page 候选
    if (!pr.html) continue;
    let urls: string[] = [];
    try {
      urls = extractMediaUrls(pr.html);
    } catch {
      urls = [];
    }
    // 页内直链只收能内嵌播的 mp4/webm（m3u8/flv 在浏览器播不了，收进来只会是噪音）
    for (const u of urls) {
      const mk = mediaKindFromUrl(u);
      if (!mk || !isInlineKind(mk) || isBlockedMediaUrl(u)) continue;
      const key = u.replace(/#.*$/, '');
      if (seen.has(key) || extractedTargets.some((x) => x.url === key)) continue;
      extractedTargets.push({
        title: `${p.title}（${p.source}直链）`.slice(0, 44),
        url: u,
        kind: mk,
        source: p.source,
        score: p.score + 0.5,
      });
    }
  }

  /* 4) 探测页内抽出的直链（最多 4 条，剩余预算内；预算耗尽则放弃） */
  const extTargets = extractedTargets.slice(0, 4);
  let extProbes: { m: RawCandidate; pr: ProbeResult }[] = [];
  if (extTargets.length > 0 && Date.now() < netDeadline - 300) {
    const extBudget = remain(netDeadline, PROBE_TIMEOUT_MS);
    extProbes = await Promise.all(extTargets.map(async (m) => ({ m, pr: await safeProbe(deps, m.url, m.kind, extBudget) })));
  }
  for (const { m, pr } of extProbes) {
    if (pr.ok && m.kind !== 'page') found.push(m);
  }

  /* 5) 排序：能内嵌播的在前；同类按 score（目录 → 搜索直链 → 播放页）；截断 + 去重 + 标记 */
  found.sort((a, b) => {
    const ai = isInlineKind(a.kind) ? 0 : 1;
    const bi = isInlineKind(b.kind) ? 0 : 1;
    if (ai !== bi) return ai - bi;
    return a.score - b.score;
  });
  const candidates: FoundCandidate[] = [];
  const used = new Set<string>();
  for (const c of found) {
    const key = c.url.replace(/#.*$/, '');
    if (used.has(key)) continue;
    used.add(key);
    candidates.push({
      title: c.title,
      url: c.url,
      kind: c.kind,
      source: c.source,
      verified: true,
      inline: isInlineKind(c.kind),
    });
    if (candidates.length >= MAX_CANDIDATES) break;
  }

  /* 6) 中文说明：让模型写（DeepSeek，按默认站子/环境变量）；失败/超时/为空 → 模板兜底。
   * 首调可能是冷连接（TLS/首包慢），所以单次给 6.5s；若失败/为空且总预算 15s 内还够，
   * 再重试一次（最多 2 次）——两次都拿不到就回落模板，找片源不因模型慢而挂住。 */
  const templateNote = buildTemplateNote(title, candidates, degraded);
  let note = templateNote;
  let noteSource: 'model' | 'template' = 'template';
  let modelName: string | null = null;
  const totalDeadline = started + TOTAL_BUDGET_MS;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (totalDeadline - Date.now() < 800) break;
    const llmBudget = Math.max(900, Math.min(LLM_TIMEOUT_MS, totalDeadline - Date.now()));
    try {
      const res = await deps.complete(
        { system: NOTE_SYSTEM, user: buildNoteUser({ title, candidates, degraded, engine }) },
        llmBudget,
      );
      const cleaned = res ? cleanModelNote(res.content) : '';
      if (cleaned && cleaned.length >= 6) {
        note = cleaned;
        noteSource = 'model';
        modelName = res?.model || null;
        break;
      }
    } catch {
      /* 本次失败（超时/网络/模型异常），预算够就再试一次；否则保持模板兜底 */
    }
    // 只剩不到 2s 就不重试了，把时间留给「尽快返回中文说明」
    if (totalDeadline - Date.now() < 2000) break;
  }

  return {
    query,
    title,
    candidates,
    note,
    noteSource,
    model: modelName,
    engine,
    degraded,
    elapsedMs: Date.now() - started,
  };
}
