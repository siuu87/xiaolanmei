/**
 * 观影「联网找片源」本地意图（2026-12-20 · 用户需求：片源可以让 char 上网去找）
 *
 * 用户对 char 说「帮我找《XXX》的片源 / 看 XX 给我找个能播的地址 / 《XXX》在哪看」时：
 * 这里只做**纯函数**的意图识别 + 文案拼装；真正联网搜索由 assistant.ts 的
 * handleWatchSourceIntent 调 `POST /api/watch/find-source`（后端 Bing/百度搜索 + 可达性探测 + 模型写 note），
 * 并把最佳候选加入片单（`useWatchListStore` 在浏览器端）。
 *
 * 拆出来是为了单测：不 import store / DOM / fetch，node:test 直接跑。
 * 触发保持克制：必须带「片源 / 能播 / 播放地址 / 在哪看 / 找…能看的」等强信号，
 * 「推荐几部能看的电影」「这个视频能播吗」「帮我找《三体》这本书」都不抢，照常交给模型。
 */

export interface WatchSourceIntent {
  action: 'find';
  /** 用户原话（交给后端 normalize，书名号/句式都能吃） */
  query: string;
  /** 从前端抽出的片名（仅用于本地去重/提示；抽不到 = 用户没说片名，回引导语不发请求） */
  title: string;
  raw: string;
}

export interface WatchSourceCandidate {
  title: string;
  url: string;
  kind: 'mp4' | 'webm' | 'm3u8' | 'flv' | 'page';
  source: string;
  verified: boolean;
  inline: boolean;
}

export interface WatchSourceResult {
  query: string;
  title: string;
  candidates: WatchSourceCandidate[];
  note: string;
  noteSource: 'model' | 'template';
  model: string | null;
  engine: 'bing' | 'baidu' | 'none';
  degraded: boolean;
  elapsedMs: number;
}

export interface WatchSourceAdded {
  title: string;
  /** true = 片单里本来就有，没有重复加 */
  already: boolean;
}

/** 用户只说「帮我找片源」没说片名时的引导语（不调接口） */
export const WATCH_SOURCE_EMPTY_TITLE_REPLY =
  '想找哪部片？把片名放《》里告诉我，比如「帮我找《肖申克的救赎》的片源」，我联网找能播的地址。';

const BOOK_RE = /《\s*([^》]{1,40}?)\s*》/;

/** 「找片源」的强信号：片源 / 播放地址 / 能播的地址 / 找…能播(能看) / 有没有…能看 / 在哪看 */
const STRONG_RE =
  /片源|播放地址|播放链接|在线观看|(?:在|到)?哪(?:里|儿)?(?:可以|能)?看|在线看|(?:找|搜|查|给|帮|求|要)[^。！？!?\n]{0,24}能(?:播|看)|(?:有没有|有能|有可)[^。！？!?\n]{0,24}能(?:播|看)|能(?:播|看)的?(?:地址|链接|片源|源)/;
/** 弱信号：单说「能看的」，必须同时带书名号 + 找/有没有之类，避免「推荐几部能看的电影」被抢 */
const WEAK_RE = /能看的?|能播/;
const WEAK_VERB_RE = /找|搜|查|给|帮|有没有|求|要|看/;
/** 推荐/求片单类说法：没有书名号也没有「片源/能播的地址」时不当找片源 */
const RECOMMEND_RE = /推荐|安利|有哪些|有什么|几部|片单/;

/** 从一句话里抽片名：《》优先；没有书名号就剥掉动词/句式/后缀 */
export function extractWatchTitle(raw: string): string {
  const s = String(raw ?? '').trim();
  const book = s.match(BOOK_RE);
  let t: string;
  if (book) {
    t = book[1];
  } else {
    t = s
      // 开头语气/请求词（可叠：你 + 知道）
      .replace(/^(?:(?:请|请问|麻烦|你|我|我们|想|想看|要|想知道|知道|问一下|能不能|可不可以|可以|帮我|帮忙|给我|替我|联网|上网|在线)\s*)+/g, '')
      // 找/搜/查/看（带「一下/一找/一搜」）
      .replace(/^(?:找|搜|查|搜索|寻找|找找|搜搜|查查|看看|看)(?:一下|一找|一搜)?\s*/g, '')
      .replace(/^(?:有没有|有哪些|有)\s*/g, '')
      // 疑问句式：在哪里看 / 哪里能看 / 哪能看
      .replace(/^(?:在)?(?:哪(?:里|儿)?|哪里|哪儿)(?:可以|能)?(?:看|找|播)\s*/g, '')
      .replace(/^(?:的|个|部|一下|一找|一搜)\s*/g, '')
      // 关键词在前、片名在后：「片源：肖申克的救赎」「找片源 肖申克的救赎」「能播的地址：…」（qa 实测句式）
      .replace(
        /^(?:片源|播放源|播放地址|播放链接|能播的?(?:地址|链接|片源|源)|能看的?(?:地址|链接|片源|源)|在线观看|在线看|哪里看|哪儿看|在哪看|哪能看|资源)\s*(?:[:：]|是|叫|为|——|—|,|，|\s+)\s*/,
        '',
      )
      // 尾巴：的片源 / 能播的地址 / 在线观看 / 给我找个能播的地址…
      .replace(
        /(?:还有|有没有|有木有|有)?\s*(?:的)?(?:片源|能播的?(?:地址|链接|片源|源)?|能看的?(?:地址|链接|片源|源)?|播放地址|播放链接|在线观看|在线看|资源|地址|链接).*$/g,
        '',
      )
      .replace(
        /(?:给我|帮我|帮忙|替我|找|搜|查|能播|能看|在线看|在线观看|片源|哪里看|在哪看|哪里能看|有没有).*$/g,
        '',
      )
      .trim();
    t = t.replace(/^[：:，。！？!?,.、~～\s]+|[：:，。！？!?,.、~～\s]+$/g, '');
    t = t.replace(/^(?:的|个|部|一下)\s*/g, '');
    t = t.replace(/[吗呢啊吧呀嘛哦]+$/g, '').trim();
  }
  return t.replace(/[《》【】\[\]「」『』"'“”‘’]/g, '').trim().slice(0, 40);
}

/**
 * 识别「让 char 联网找片源」意图；不是就返回 null（照常走模型 / 别的本地意图）。
 * 注意：matchLocalIntent 里排在 openSource 之后、period 之前——「把这个开源项目…」不会被这里截胡。
 */
export function detectWatchSourceIntent(raw: string): WatchSourceIntent | null {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 200) return null;
  if (s.startsWith('$')) return null;
  const hasBook = BOOK_RE.test(s);
  const strong = STRONG_RE.test(s);
  const weakHit = hasBook && WEAK_RE.test(s) && WEAK_VERB_RE.test(s);
  if (!strong && !weakHit) return null;
  // 「推荐几部能看的 / 有什么能看的」这类求推荐：除非带书名号或明说片源/能播的地址，否则不抢
  if (!hasBook && RECOMMEND_RE.test(s) && !/片源|能播的?(?:地址|链接)/.test(s)) return null;
  const title = extractWatchTitle(s);
  return { action: 'find', query: s, title, raw: s };
}

const BADGE: Record<string, string> = {
  mp4: '直链',
  webm: '直链',
  page: '播放页',
  m3u8: '播放链接',
  flv: '播放链接',
};

/**
 * 拼聊天回复（markdown）：note + 编号候选（标题 · 来源 · 类型）+ 独立成行的可见 URL + 片单提示。
 * URL 单独一行、前后不贴标点，聊天页 Markdown 的 GFM autolink 才能把它变成可点链接。
 */
export function formatWatchSourceReply(
  result: WatchSourceResult,
  added?: WatchSourceAdded | null,
  fallbackNote = '',
): string {
  const lines: string[] = [];
  const note = (result.note || '').trim() || fallbackNote || `我联网找了找《${result.title || '这部片'}》。`;
  lines.push(note);

  const cands = Array.isArray(result.candidates) ? result.candidates : [];
  if (cands.length > 0) {
    lines.push('');
    cands.forEach((c, i) => {
      const badge = BADGE[c.kind] ?? '播放链接';
      lines.push(`${i + 1}. ${c.title}（来源：${c.source} · ${badge}）`);
      lines.push(`   ${c.url}`);
    });
  }

  lines.push('');
  if (added && added.already) {
    lines.push(`片单里已经有《${added.title}》了，去「一起看」就能看到。`);
  } else if (added) {
    lines.push(`已经先把最佳候选《${added.title}》放进片单了，去「一起看」就能看到。`);
  } else if (cands.length > 0) {
    lines.push('想收进片单的话，去「一起看 → 找片」里点「加入片单」就行。');
  } else if (result.degraded) {
    lines.push('联网搜索恢复后再说一句「帮我找《片名》的片源」，我再试一次。');
  }
  return lines.join('\n');
}
