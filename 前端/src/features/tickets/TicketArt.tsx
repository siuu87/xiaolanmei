import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import type { TicketDTO } from '@/lib/api/tickets';

/**
 * 单张夜航船票（黑白原版，v4 沿用）。
 *
 * 左边黑票身 + 右边白票根，交界处两枚凹口、票根三边打孔齿；
 * 全部用一张 SVG 画出来，缩放不糊，也不依赖任何图片资源。
 *
 * 票面内容与参考图的差别是需求定死的：
 * 1. 中间那行最大的衬线大字不再是 FLIGHT TICKEN，而是**票名**；
 * 2. PARTY A / PARTY B 的「姓名 / NAME」位置写 **AI 的名字 / 我的名字**（两位参演人）；
 * 3. 白票根上写**世界观与分类**，点它能回夜航船按世界观筛选查看。
 * v4 新增：标题下、参演人上方多一行「一句话」（hook，可空、裁到 22 字）；
 * 票面恒黑白，不随深浅主题变色。
 */
export type TicketFace = Pick<
  TicketDTO,
  'title' | 'no' | 'charName' | 'userName' | 'worldview' | 'category'
> & {
  /** 印在票面标题下面的一句话（可空，空就不占行） */
  hook?: string;
};

interface TicketArtProps {
  ticket: TicketFace;
  /** 票根用的 id（生成条码用；列表里传票的 id） */
  seed?: string;
  className?: string;
  /** 点白票根：回夜航船按世界观筛选 */
  onStubClick?: () => void;
}

const W = 980;
const H = 312;
const SPLIT = 780;

/** 长白边上的打孔齿：一排小圆，压在票根轮廓上就成了齿状纸边 */
function scallops() {
  const nodes: { cx: number; cy: number }[] = [];
  for (let x = SPLIT + 10; x <= 958; x += 15) {
    nodes.push({ cx: x, cy: 7 });
    nodes.push({ cx: x, cy: H - 7 });
  }
  for (let y = 18; y <= H - 18; y += 15) nodes.push({ cx: 960, cy: y });
  return nodes;
}

/** 中文字算 1 格、西文算 0.55 格，把票面文字裁到不越界 */
function units(s: string): number {
  return [...s].reduce((n, c) => n + (/[\u4e00-\u9fa5]/.test(c) ? 1 : 0.55), 0);
}
function clip(s: string, max: number): string {
  if (units(s) <= max) return s;
  let out = '';
  for (const c of s) {
    if (units(out + c) > max - 1) break;
    out += c;
  }
  return `${out}…`;
}

/** 条码：由票号 / id 派生的稳定竖条，不调库、不随机闪 */
function barcode(seed: string) {
  let h = 2166136261;
  for (const ch of seed) h = (h ^ ch.charCodeAt(0)) * 16777619;
  const bars: { x: number; w: number }[] = [];
  let x = 0;
  while (x < 108) {
    h = (h * 1103515245 + 12345) & 0x7fffffff;
    const w = 1 + (h % 4);
    h = (h * 1103515245 + 12345) & 0x7fffffff;
    if (h % 5 !== 0) bars.push({ x, w });
    x += w + 1 + ((h >> 3) % 3);
  }
  return bars;
}

export function TicketArt({ ticket, seed, className, onStubClick }: TicketArtProps) {
  const bars = useMemo(() => barcode(seed || ticket.no || ticket.title || 'ticket'), [seed, ticket.no, ticket.title]);
  const teeth = useMemo(scallops, []);
  const titleUnits = units(ticket.title || '未命名剧目');
  const titleSize = Math.max(24, Math.min(62, 440 / Math.max(1, titleUnits)));
  const wv = ticket.worldview || '未归类';
  const wvMid = Math.ceil(wv.length / 2);
  const wvLines = wv.length > 8 ? [wv.slice(0, wvMid), wv.slice(wvMid)] : [wv];
  const hook = (ticket.hook || '').trim();

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className={cn('block w-full', className)}
      role="img"
      aria-label={`夜航船票 ${ticket.title || '未命名剧目'}`}
      data-testid="ticket-art"
    >
      <defs>
        {/* 票身的细格纹：参考图里那层暗格子 */}
        <pattern id="tk-grid" width="26" height="26" patternUnits="userSpaceOnUse">
          <path d="M26 0H0V26" fill="none" stroke="#ffffff" strokeOpacity="0.045" strokeWidth="1" />
        </pattern>
        <clipPath id="tk-body-clip">
          <path d="M14 0H780V312H14a14 14 0 0 1-14-14V14A14 14 0 0 1 14 0Z" />
        </clipPath>
        {/* 交界处咬掉两枚小圆：撕票的凹口，不能靠填页面底色（深浅主题会穿帮） */}
        <mask id="tk-body-mask">
          <rect x="0" y="0" width={SPLIT} height={H} fill="white" />
          <circle cx={SPLIT} cy="0" r="13" fill="black" />
          <circle cx={SPLIT} cy={H} r="13" fill="black" />
        </mask>
      </defs>

      {/* ── 白票根：先画齿再画底，齿边露在外面 ── */}
      <g>
        {teeth.map((c, i) => (
          <circle key={`t-${i}`} cx={c.cx} cy={c.cy} r="7" fill="#fdfdfb" />
        ))}
        <rect x={SPLIT} y="7" width="180" height="298" rx="9" fill="#fdfdfb" />
        {/* 左沿一道极淡的撕线 */}
        <path d="M782 14V298" stroke="#d7d7d3" strokeWidth="1" strokeDasharray="3 4" />
      </g>

      {/* ── 黑票身 ── */}
      <g clipPath="url(#tk-body-clip)" mask="url(#tk-body-mask)">
        <rect x="0" y="0" width={SPLIT} height={H} fill="#141516" />
        <rect x="0" y="0" width={SPLIT} height={H} fill="url(#tk-grid)" />
        {/* 大字背后那道点线弧 */}
        <path
          d="M40 172 Q390 82 740 172"
          fill="none"
          stroke="#ffffff"
          strokeOpacity="0.32"
          strokeWidth="1"
          strokeDasharray="2 3"
        />
        <path d="M146 168H634" stroke="#ffffff" strokeOpacity="0.5" strokeWidth="1" />
      </g>
      {/* 票身文字 */}
      <g fill="#f3f3f0" fontFamily="Georgia, 'Times New Roman', 'Songti SC', serif">
        <text x="146" y="52" fontSize="17" letterSpacing="2.6" fillOpacity="0.9">
          TICKET · ADMIT ONE
        </text>
        <text x="634" y="52" fontSize="16" letterSpacing="1.6" fillOpacity="0.85">
          NO.
        </text>
        <path d="M676 48H738" stroke="#f3f3f0" strokeOpacity="0.5" strokeWidth="1" />
        <text x="680" y="44" fontSize="14" letterSpacing="1" fillOpacity="0.9">
          {(ticket.no || '').slice(0, 8)}
        </text>

        <text
          x="390"
          y="152"
          textAnchor="middle"
          fontSize={titleSize}
          letterSpacing={titleSize * 0.1}
        >
          {clip(ticket.title || '未命名剧目', 14)}
        </text>

        {/* v4：一句话（标题下、参演人上方；空就不占行） */}
        {hook ? (
          <text
            x="390"
            y="182"
            textAnchor="middle"
            fontSize="15"
            letterSpacing="0.5"
            fillOpacity="0.72"
            data-testid="ticket-hook-text"
          >
            {clip(hook, 22)}
          </text>
        ) : null}

        <text x="146" y="198" fontSize="14" letterSpacing="2" fillOpacity="0.82">
          参演人 / CAST
        </text>
        <text x="146" y="226" fontSize="13" letterSpacing="2.2" fillOpacity="0.78">
          PARTY A
        </text>
        <text x="317" y="226" fontSize="13" letterSpacing="2.2" fillOpacity="0.78">
          PARTY B
        </text>
        <path d="M146 234H282M317 234H453" stroke="#f3f3f0" strokeOpacity="0.6" strokeWidth="1" />
        <text x="146" y="258" fontSize="16" letterSpacing="1">
          {clip(ticket.charName || '—', 8)}
        </text>
        <text x="317" y="258" fontSize="16" letterSpacing="1">
          {clip(ticket.userName || '—', 8)}
        </text>

        {/* 右下角的小飞机线稿 + 手写签名 */}
        <g stroke="#f3f3f0" strokeOpacity="0.55" strokeWidth="1.4" fill="none" strokeLinejoin="round">
          <path d="M612 262c8-3 15-4 22-4l7-9 5 1-3 10 14 1 5-5 4 2-3 6 12 4-2 4-17-2-16 3-8 8-3-1 2-10-19-3-1-4Z" />
        </g>
        <path
          d="M668 288c8-9 12-2 16-8s7-4 9 2 8-1 12-7 6 3 3 9-10 8-16 7-7 3-12 5-13-3-12-8Z"
          fill="none"
          stroke="#f3f3f0"
          strokeOpacity="0.45"
          strokeWidth="1.3"
        />
      </g>

      {/* ── 白票根上的世界观归类 ── */}
      <g
        fill="#202124"
        fontFamily="Georgia, 'Times New Roman', 'Songti SC', serif"
        onClick={onStubClick ? () => onStubClick() : undefined}
        style={onStubClick ? { cursor: 'pointer' } : undefined}
        data-testid="ticket-stub"
      >
        <rect x={SPLIT} y="0" width="200" height={H} fill="transparent" />
        <text x="870" y="52" textAnchor="middle" fontSize="24" letterSpacing="3">
          世界观
        </text>
        <text x="870" y="72" textAnchor="middle" fontSize="13" letterSpacing="2.4" fillOpacity="0.72">
          WORLDVIEW
        </text>
        <path d="M800 84H940" stroke="#202124" strokeOpacity="0.55" strokeWidth="1" />
        {wvLines.map((line, i) => (
          <text key={i} x="800" y={104 + i * 19} fontSize="15" fontFamily="'Songti SC', Georgia, serif">
            {line}
          </text>
        ))}
        <path d="M800 134H940" stroke="#202124" strokeOpacity="0.55" strokeWidth="1" />
        <text x="800" y="153" fontSize="12" letterSpacing="1.4" fillOpacity="0.72">
          分类 / CATEGORY
        </text>
        <text x="800" y="172" fontSize="14" fontFamily="'Songti SC', Georgia, serif">
          {clip(ticket.category || '待分', 9)}
        </text>

        {/* 条码 */}
        <g>
          {bars.map((b, i) => (
            <rect key={`b-${i}`} x={800 + b.x} y="188" width={b.w} height="34" fill="#202124" />
          ))}
        </g>
        <text x="870" y="240" textAnchor="middle" fontSize="13" letterSpacing="2.2">
          ADMIT ONE
        </text>
        <circle
          cx="870"
          cy="276"
          r="21"
          fill="none"
          stroke="#202124"
          strokeOpacity="0.6"
          strokeWidth="1.2"
          strokeDasharray="4 4"
        />
        {/* P2-9：票根上的「点此归类」原本 11px/0.6 透明度几乎看不见，加粗放大提对比 */}
        {onStubClick && (
          <text x="870" y="280" textAnchor="middle" fontSize="12" fontWeight="600" letterSpacing="1" fillOpacity="0.95">
            点此归类
          </text>
        )}
      </g>
    </svg>
  );
}

export default TicketArt;
