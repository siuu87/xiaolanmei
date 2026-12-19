/**
 * 找片目录（M3 观影可用化，2026-12-17）。
 *
 * 纯静态数据：每一条都是「合法免费 + 直链可达」的短片 / 片段，前端拿到 `url` 直接
 * 塞进 <video> 播放，后端不代理、不下载、不落库。许可与署名写进 license / credit，
 * 展示在找片卡片上（来源与版权信息不藏）。
 *
 * 收录原则：
 * - 只用明确开放许可的源：Blender Foundation（CC BY 3.0）、Pexels（Pexels License）。
 * - 每条都实测 HEAD 200 + `Content-Type: video/mp4`，并抽帧看过画面确认内容对得上标题。
 *   本机实测（2026-12-17）：archive.org / wikimedia / pixabay 不可达，未收录；
 *   ogg / mov 兼容性一般，也未收录。
 * - mp4 直链，前端不挑解码器。
 *
 * 实测清单（HEAD 200，大小 / 分辨率 / 时长）：
 * - Blender：sintel_trailer-720p.mp4 7.6MB 1280x720 52.2s；sintel_trailer-1080p.mp4 14.6MB 1920x1080 52.2s；
 * - W3C 镜像：2010/05/sintel/trailer.mp4 4.4MB 854x480 52.2s；w3schools mov_bbb.mp4 0.8MB 320x176 10.0s；
 * - Pexels：见各条 durationSec；最大 33.4MB（15462514 uhd），最小 0.9MB（854132 sd）。
 */
export interface WatchCatalogItem {
  id: string;
  title: string;
  /** 英文原名（便于按原名搜索 / 展示） */
  titleEn?: string;
  description: string;
  /** 中文短标签（前端原样显示、原样回传筛选）：动画 / 自然 / 城市 / 治愈 / 剧情 */
  category: string;
  tags: string[];
  /** 许可（卡片上的小标签，如 CC BY 3.0、Pexels License） */
  license: string;
  /** 署名 / 来源（卡片底部「来源：」） */
  credit: string;
  /** 可直链播放的 mp4 地址（http/https） */
  url: string;
  /** 时长（秒），卡片上显示 mm:ss */
  durationSec?: number;
  /** 卡片占位小图（emoji，纯展示，不联网） */
  posterEmoji?: string;
}

/** 找片目录分类（顺序即前端 chips 的展示顺序；中文短标签） */
export const WATCH_CATEGORY_LABELS = ['动画', '自然', '城市', '治愈', '剧情'] as const;

export const WATCH_CATALOG: WatchCatalogItem[] = [
  /* ------------------------------- 动画（4） ------------------------------- */
  {
    id: 'sintel-trailer-720p',
    title: '辛特尔 · 预告片（720p）',
    titleEn: 'Sintel — Trailer (720p)',
    description:
      '少女辛特尔踏上寻找小龙的旅途，雪原、群山与古城之间，一段关于守护与失去的奇幻冒险。Blender 开源动画电影《Sintel》官方预告片，画面和配乐都值得戴耳机看。',
    category: '动画',
    tags: ['动画', '奇幻', '冒险', '龙', '预告', 'Blender', 'Sintel', 'sintel', 'animation', 'fantasy', 'trailer'],
    license: 'CC BY 3.0',
    credit: 'CC BY 3.0 · Blender Foundation',
    url: 'https://download.blender.org/durian/trailer/sintel_trailer-720p.mp4',
    durationSec: 52,
    posterEmoji: '🐉',
  },
  {
    id: 'sintel-trailer-1080p',
    title: '辛特尔 · 预告片（1080p 高清）',
    titleEn: 'Sintel — Trailer (1080p)',
    description:
      '同一支预告片的高清版本，雪粒、发丝和龙鳞都更清楚，适合大屏或投屏一起看。下载约 14.6MB，网速稳的话优先这一版。',
    category: '动画',
    tags: ['动画', '奇幻', '冒险', '龙', '预告', 'Blender', 'Sintel', 'sintel', '1080p', '高清', 'animation', 'fantasy', 'trailer'],
    license: 'CC BY 3.0',
    credit: 'CC BY 3.0 · Blender Foundation',
    url: 'https://download.blender.org/durian/trailer/sintel_trailer-1080p.mp4',
    durationSec: 52,
    posterEmoji: '🐉',
  },
  {
    id: 'sintel-trailer-480p',
    title: '辛特尔 · 预告片（480p 轻量版）',
    titleEn: 'Sintel — Trailer (480p)',
    description:
      '体积最小的版本，4MB 出头，网慢也能很快转起来；故事一样完整，适合先探个片，或者只是想听那段配乐。',
    category: '动画',
    tags: ['动画', '奇幻', '冒险', '龙', '预告', 'Blender', 'Sintel', 'sintel', '480p', '轻量', 'animation', 'fantasy', 'trailer'],
    license: 'CC BY 3.0',
    credit: 'CC BY 3.0 · Blender Foundation（W3C 镜像）',
    url: 'https://media.w3.org/2010/05/sintel/trailer.mp4',
    durationSec: 52,
    posterEmoji: '🐉',
  },
  {
    id: 'big-buck-bunny-clip',
    title: '大雄兔 · 草地晨光（片段）',
    titleEn: 'Big Buck Bunny — Clip',
    description:
      '胖兔子大雄在草地上伸懒腰，阳光、蝴蝶和一只小瓢虫，轻松又治愈的 Blender 开源动画片段。十几秒，刚好当个开场。',
    category: '动画',
    tags: ['动画', '喜剧', '兔子', '治愈', '轻松', 'Blender', 'Big Buck Bunny', 'big buck bunny', 'bbb', 'animation', 'comedy', 'short'],
    license: 'CC BY 3.0',
    credit: 'CC BY 3.0 · Blender Foundation',
    url: 'https://www.w3schools.com/html/mov_bbb.mp4',
    durationSec: 10,
    posterEmoji: '🐰',
  },

  /* ------------------------------- 自然（3） ------------------------------- */
  {
    id: 'autumn-forest-aerial',
    title: '秋日林海 · 航拍',
    titleEn: 'Autumn Forest — Aerial',
    description:
      '镜头从高空缓缓掠过一整片秋林，红、橙、金黄在风里层层铺开，像一块被阳光晒暖的绒毯。没有台词，只有风声和颜色。',
    category: '自然',
    tags: ['自然', '秋天', '森林', '航拍', '风景', '治愈', 'nature', 'autumn', 'forest', 'aerial', 'fall'],
    license: 'Pexels License',
    credit: 'Pexels License · Pexels 创作者',
    url: 'https://videos.pexels.com/video-files/10286772/10286772-hd_1920_1080_24fps.mp4',
    durationSec: 29,
    posterEmoji: '🍂',
  },
  {
    id: 'forest-waterfall',
    title: '林间小瀑布',
    titleEn: 'Forest Waterfall',
    description:
      '小瀑布从岩石间跌进溪流，水声哗哗，四周是茂密的树和湿润的石头。适合放空听一会儿，或者当聊天时的背景声。',
    category: '自然',
    tags: ['自然', '瀑布', '溪流', '森林', '水声', '白噪音', '放松', 'nature', 'waterfall', 'river', 'forest'],
    license: 'Pexels License',
    credit: 'Pexels License · Pexels 创作者',
    url: 'https://videos.pexels.com/video-files/9530069/9530069-hd_1920_1080_30fps.mp4',
    durationSec: 20,
    posterEmoji: '💧',
  },
  {
    id: 'misty-coast',
    title: '海岸与浪',
    titleEn: 'Misty Coast',
    description:
      '金色的光落在海面上，浪一遍遍拍打礁石与沙滩，远处的山影被薄雾轻轻罩住。傍晚的海风，隔着屏幕也能吹过来。',
    category: '自然',
    tags: ['自然', '海', '海岸', '浪', '航拍', '黄昏', '海风', 'nature', 'ocean', 'coast', 'waves', 'sunset', 'sea'],
    license: 'Pexels License',
    credit: 'Pexels License · Pexels 创作者',
    url: 'https://videos.pexels.com/video-files/15462514/15462514-uhd_2560_1440_30fps.mp4',
    durationSec: 19,
    posterEmoji: '🌊',
  },

  /* ------------------------------- 城市（2） ------------------------------- */
  {
    id: 'metro-platform',
    title: '地铁站台的人潮',
    titleEn: 'Metro Platform',
    description:
      '黄色的列车停靠在站台边，赶路的人拖着影子来来往往，城市的一天在脚下流动。通勤路上熟悉的那种声响和节奏。',
    category: '城市',
    tags: ['城市', '地铁', '通勤', '人潮', '生活', '站台', 'city', 'metro', 'subway', 'commute', 'everyday'],
    license: 'Pexels License',
    credit: 'Pexels License · Pexels 创作者',
    url: 'https://videos.pexels.com/video-files/18552655/18552655-hd_1280_720_30fps.mp4',
    durationSec: 23,
    posterEmoji: '🚇',
  },
  {
    id: 'street-corner-bakery',
    title: '街角面包店',
    titleEn: 'Street Corner Bakery',
    description:
      '街边的面包店亮着暖黄的灯，一辆灰色轿车慢慢驶过，树影落在斑驳的墙面上。像某个不用赶时间的午后。',
    category: '城市',
    tags: ['城市', '街道', '面包店', '日常', '午后', '街景', 'city', 'street', 'bakery', 'everyday', 'afternoon'],
    license: 'Pexels License',
    credit: 'Pexels License · Pexels 创作者',
    url: 'https://videos.pexels.com/video-files/1192116/1192116-sd_640_360_30fps.mp4',
    durationSec: 66,
    posterEmoji: '🥐',
  },

  /* ------------------------------- 治愈（3） ------------------------------- */
  {
    id: 'bus-window',
    title: '公交窗边',
    titleEn: 'Bus Window',
    description:
      '公交车上，她把头轻轻靠在对方肩上，窗外的街景一格一格往后退。不需要说话的那种陪伴，全在画面里。',
    category: '治愈',
    tags: ['治愈', '公交', '陪伴', '城市', '日常', '窗边', 'cozy', 'bus', 'window', 'together', 'warm'],
    license: 'Pexels License',
    credit: 'Pexels License · Pexels 创作者',
    url: 'https://videos.pexels.com/video-files/5711489/5711489-hd_1920_1080_25fps.mp4',
    durationSec: 48,
    posterEmoji: '🚌',
  },
  {
    id: 'lakeside-hug',
    title: '湖边拥抱',
    titleEn: 'Lakeside Hug',
    description:
      '傍晚的水边，两个人靠在一起，湖水在身后轻轻晃，风把衣角吹起。安静、贴近，适合看到一半时握住身边人的手。',
    category: '治愈',
    tags: ['治愈', '湖边', '拥抱', '傍晚', '陪伴', '水边', 'cozy', 'lake', 'hug', 'evening', 'warm'],
    license: 'Pexels License',
    credit: 'Pexels License · Pexels 创作者',
    url: 'https://videos.pexels.com/video-files/5712185/5712185-hd_1920_1080_25fps.mp4',
    durationSec: 41,
    posterEmoji: '🌅',
  },
  {
    id: 'puppy-grass',
    title: '草地上的小狗',
    titleEn: 'Puppy on the Grass',
    description:
      '一只奶白色的小狗趴在草地上，低头嗅着草叶，尾巴晃了晃，让人忍不住跟着笑。十几秒的坏心情橡皮擦。',
    category: '治愈',
    tags: ['治愈', '小狗', '草地', '萌宠', '日常', 'cozy', 'puppy', 'dog', 'grass', 'cute', 'pet'],
    license: 'Pexels License',
    credit: 'Pexels License · Coverr',
    url: 'https://videos.pexels.com/video-files/854132/854132-sd_640_360_25fps.mp4',
    durationSec: 14,
    posterEmoji: '🐶',
  },

  /* ------------------------------- 剧情（2） ------------------------------- */
  {
    id: 'masked-hacker',
    title: '面具与屏幕',
    titleEn: 'Masked Hacker',
    description:
      '戴着面具的人坐在一排屏幕前，键盘轻响，代码与光在暗处流动，像一部悬疑片的开场。适合喜欢紧张氛围的夜晚。',
    category: '剧情',
    tags: ['剧情', '悬疑', '科技', '电脑', '暗夜', '黑客', '面具', 'story', 'thriller', 'tech', 'hacker', 'night'],
    license: 'Pexels License',
    credit: 'Pexels License · Pexels 创作者',
    url: 'https://videos.pexels.com/video-files/5377684/5377684-uhd_2560_1440_25fps.mp4',
    durationSec: 27,
    posterEmoji: '🎭',
  },
  {
    id: 'vr-kids',
    title: '戴上眼镜看世界',
    titleEn: 'VR Kids',
    description:
      '孩子们戴上 VR 眼镜，仰起头望向看不见的远方，脸上是被新世界点亮的神情。科技感里带一点童趣和好奇。',
    category: '剧情',
    tags: ['剧情', '科技', '童趣', '未来', '好奇', 'VR', 'story', 'tech', 'vr', 'kids', 'future'],
    license: 'Pexels License',
    credit: 'Pexels License · Pexels 创作者',
    url: 'https://videos.pexels.com/video-files/3209828/3209828-hd_1280_720_25fps.mp4',
    durationSec: 14,
    posterEmoji: '🥽',
  },
];

/** 按 id 取一条（找不到返回 null，路由据此回 404「找不到这部片」） */
export function findCatalogItem(id: string): WatchCatalogItem | null {
  return WATCH_CATALOG.find((it) => it.id === id) ?? null;
}

/**
 * 目录检索：`q` 对 title / titleEn / description / tags / category（外加 license、credit）
 * 做小写分词匹配（多个词时要求全部命中，词序无关）；`category` 精确匹配中文短标签。
 * 空 q / 空 category 不参与过滤；两个都为空 → 返回全量目录（保持声明顺序）。
 */
export function searchCatalog(qRaw: unknown, categoryRaw: unknown): WatchCatalogItem[] {
  const q = typeof qRaw === 'string' ? qRaw.trim().toLowerCase() : '';
  const category = typeof categoryRaw === 'string' ? categoryRaw.trim() : '';
  const words = q ? q.split(/\s+/).filter(Boolean) : [];
  return WATCH_CATALOG.filter((it) => {
    if (category && it.category !== category) return false;
    if (words.length === 0) return true;
    const hay = [it.title, it.titleEn ?? '', it.description, it.category, it.license, it.credit, ...it.tags]
      .join('\n')
      .toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
