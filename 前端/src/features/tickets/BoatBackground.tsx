import { useMemo } from 'react';

/**
 * 夜航船页底背景：点阵水墨乌篷船（v4 草图）
 * 船头在左、长低船身、单篷斜纹编织、右端拱形篷口、船头红灯笼、船尾橹、淡墨水面与倒影。
 * 整船 opacity 20%（浅/深由 CSS 给墨色：#3f3d3a/#c0392b 与 #f0ece5/#ff6a4a）。
 * 纯装饰：aria-hidden + pointer-events:none，不参与点击。
 */

type Dot = { x: number; y: number; r: number; o: number; kind?: 'ink' | 'red' };

/** 把草图脚本里的 boatSVG 点阵生成逻辑原样搬成数据；返回 360×230 坐标系里的点。 */
function buildBoatDots(): Dot[] {
  const out: Dot[] = [];
  // 点阵本身以 20% 透明度出现在页面上；内部低透明度细节做一次压缩，保证 20% 下仍看得清层次
  const dot = (x: number, y: number, r: number, op = 1, kind?: 'ink' | 'red') => {
    out.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, r, o: op >= 1 ? 1 : 0.55 + 0.45 * op, kind });
  };

  // 星子（稀疏，避开船身）
  const stars: [number, number, number, number][] = [
    [13, 18, 1.15, 0.5], [34, 44, 0.95, 0.42], [58, 22, 1.05, 0.46], [84, 12, 1.25, 0.52],
    [128, 16, 0.95, 0.42], [176, 9, 1.15, 0.48], [202, 23, 0.85, 0.36], [230, 8, 1.0, 0.44],
    [288, 12, 1.05, 0.42], [348, 42, 0.85, 0.34], [338, 78, 0.8, 0.3], [10, 52, 0.85, 0.32],
    [136, 46, 0.75, 0.3], [312, 62, 0.75, 0.28],
  ];
  for (const [x, y, r, op] of stars) dot(x, y, r, op);
  for (const [x, y] of [[140, 24], [264, 30]]) {
    dot(x, y, 1.35, 0.68);
    dot(x - 3.4, y, 0.9, 0.48);
    dot(x + 3.4, y, 0.9, 0.48);
    dot(x, y - 3.4, 0.9, 0.48);
    dot(x, y + 3.4, 0.9, 0.48);
  }

  // 月牙（点阵，散一点）
  for (let gx = 300; gx <= 336; gx += 3.0) {
    for (let gy = 12; gy <= 48; gy += 3.0) {
      const d1 = Math.hypot(gx - 318, gy - 30);
      const d2 = Math.hypot(gx - 324.6, gy - 27.6);
      if (d1 <= 12.3 && d2 > 11.5) dot(gx, gy, 1.2, 0.8);
    }
  }

  // ---- 船体（船头在左、船尾在右；长而低、两端微翘） ----
  const HX0 = 16, HX1 = 354;
  const hu = (x: number) => Math.min(1, Math.max(0, (x - HX0) / (HX1 - HX0)));
  const deckY = (x: number) => 114 - 8.5 * Math.pow(Math.abs(2 * hu(x) - 1), 2.2);
  const bottomY = (x: number) => deckY(x) + 33 * Math.pow(Math.sin(Math.PI * hu(x)), 0.8);

  // 船身：墨点；船头/船尾甲板处留一条浅带
  for (let x = HX0 + 2; x <= HX1 - 2; x += 5.6) {
    const ty = deckY(x), by = bottomY(x);
    const top = ty + ((x < 150 || x > 318) ? 9.4 : 5.4);
    let row = 0;
    for (let y = top; y < by - 2.6; y += 5.2, row++) {
      const xx = x + (row % 2 ? 2.8 : 0);
      if (xx > HX1 - 1) continue;
      dot(xx, y, 1.7, 1, 'ink');
    }
  }
  // 甲板木纹（船头、船尾）
  for (let x = 48; x <= 146; x += 7.4) {
    if (bottomY(x) - deckY(x) < 13) continue;
    dot(x, deckY(x) + 4.0, 1.0, 0.62, 'ink');
    dot(x, deckY(x) + 6.8, 0.9, 0.46, 'ink');
  }
  for (let x = 322; x <= 350; x += 6.8) {
    if (bottomY(x) - deckY(x) < 13) continue;
    dot(x, deckY(x) + 4.0, 1.0, 0.58, 'ink');
    dot(x, deckY(x) + 6.8, 0.9, 0.42, 'ink');
  }
  // 舷缘线与船底线
  for (let x = HX0; x <= HX1; x += 4.8) {
    dot(x, deckY(x), 1.9, 1, 'ink');
    dot(x, bottomY(x), 1.85, 1, 'ink');
  }

  // 船头小桩、船尾小桩
  for (let y = 94; y <= deckY(46); y += 3.4) dot(46, y, 1.15, 1, 'ink');
  dot(46, 92.2, 1.5, 1, 'ink');
  for (let y = 94; y <= deckY(336); y += 3.4) dot(336, y, 1.2, 1, 'ink');
  dot(336, 92.4, 1.55, 1, 'ink');

  // 船尾橹（斜切入水）
  for (let i = 0; i <= 9; i++) {
    const u = i / 9;
    dot(334 + 15 * u, 106 + 24 * u, 1.2, 1, 'ink');
  }
  for (const [x, y, r, op] of [[350, 133, 1.35, 0.92], [352, 136.6, 1.45, 0.92], [353, 140.4, 1.45, 0.9], [352, 144, 1.35, 0.85], [348.4, 145.4, 0.95, 0.6]] as [number, number, number, number][]) {
    dot(x, y, r, op, 'ink');
  }

  // ---- 乌篷：单个编织拱篷，右端是深色拱形篷口 ----
  const CX = 228, CHW = 78, CH = 74, CB = 113;
  const arcY = (x: number) => CB - CH * Math.sqrt(Math.max(0, 1 - ((x - CX) / CHW) ** 2));
  const OX = 282, OA = 20, OB = 50;
  const inOpen = (x: number, y: number, m = 1) => ((x - OX) / (OA * m)) ** 2 + ((y - CB) / (OB * m)) ** 2 <= 1;

  // 编织纹理：斜向短划（“/”）
  for (let r = 0; r < 22; r++) {
    const y0 = 110.6 - r * 5.6;
    for (let i = 0; i < 30; i++) {
      const x0 = 152 + i * 7.4 + (r % 2 ? 3.7 : 0);
      for (let k = 0; k < 3; k++) {
        const x = x0 + k * 2.7, y = y0 - k * 2.3;
        if (x < 152 || x > 304) continue;
        if (y < arcY(x) + 4.2) continue;
        if (inOpen(x, y, 1.14)) continue;
        dot(x, y, 1.05, [0.66, 0.58, 0.5][k]);
      }
    }
  }
  // 篷脚一圈织带
  for (let x = 153; x <= 261; x += 5.8) dot(x, 107.4, 1.2, 0.72);
  // 篷顶拱线 + 篷脚线
  for (let x = CX - CHW; x <= CX + CHW; x += 4.9) dot(x, arcY(x), 1.9, 1, 'ink');
  for (let x = CX - CHW; x <= CX + CHW; x += 5.2) dot(x, CB, 1.65, 0.95, 'ink');
  // 篷口：深墨密点（拱洞要压得住）
  for (let y = 63; y <= 111; y += 3.2) {
    const rowShift = Math.round((y - 63) / 3.2) % 2 ? 1.6 : 0;
    for (let x = 263 + rowShift; x <= 302; x += 3.2) {
      if (!inOpen(x, y, 0.9)) continue;
      dot(x, y, 1.35, 1, 'ink');
    }
  }
  // 篷口拱缘
  for (let a = 0; a <= 180; a += 6.5) {
    const rad = (a * Math.PI) / 180;
    dot(OX + OA * Math.cos(rad), CB - OB * Math.sin(rad), 1.85, 1, 'ink');
  }

  // ---- 红灯笼：船头左侧立灯杆、横臂，挂一只红灯笼 ----
  // 灯杆（微向左上倾）
  for (let i = 0; i <= 19; i++) {
    const u = i / 19;
    dot(117 - 5 * u, 110 - 83 * u, 1.35, 1, 'ink');
  }
  dot(115.6, 109.4, 1.6, 1, 'ink');
  dot(118.6, 108.8, 1.45, 1, 'ink');
  // 横臂 + 斜撑
  for (let i = 0; i <= 6; i++) {
    const u = i / 6;
    dot(112 - 19 * u, 30 + 6 * u, 1.3, 1, 'ink');
  }
  for (let i = 0; i <= 3; i++) {
    const u = i / 3;
    dot(112 - 8 * u, 45 - 8 * u, 1.0, 0.85, 'ink');
  }
  // 吊绳
  dot(94.2, 38.8, 0.9, 0.85, 'ink');
  dot(94.8, 40.8, 0.9, 0.85, 'ink');
  dot(95.4, 42.8, 0.9, 0.85, 'ink');

  // 灯笼（红点椭圆 + 上下墨帽 + 红流苏）
  const LX = 97, LY = 59;
  for (let dy = -11.8; dy <= 11.81; dy += 2.5) {
    const hw = 11.2 * Math.sqrt(Math.max(0, 1 - (dy / 13.4) ** 2));
    for (let dx = -hw; dx <= hw + 0.01; dx += 2.8) dot(LX + dx, LY + dy, 1.55, 0.96, 'red');
  }
  for (const [x, y, r] of [[94.0, 45.0, 1.2], [97, 44.5, 1.35], [100.0, 45.0, 1.2], [94.6, 73.2, 1.15], [97, 73.6, 1.3], [99.4, 73.2, 1.15]] as [number, number, number][]) {
    dot(x, y, r, 1, 'ink');
  }
  for (const [x, y, r, op] of [[97, 76.6, 1.25, 0.95], [97, 79.4, 1.15, 0.9], [97, 82.2, 1.05, 0.86], [97, 84.8, 0.95, 0.8], [97, 87.0, 0.85, 0.72], [95.6, 81.6, 0.75, 0.75], [98.4, 81.6, 0.75, 0.75]] as [number, number, number, number][]) {
    dot(x, y, r, op, 'red');
  }

  // ---- 水面：淡墨晕 + 波纹 + 倒影 ----
  // 淡墨晕（船底下的水影）
  for (let i = 0; i < 32; i++) {
    const x = 26 + i * 10.2;
    const y = 151.5 + 2.2 * Math.sin(x / 19 + 0.4) + (i % 3) * 1.45;
    dot(x, y, 1.0, 0.14 + (i % 4 === 0 ? 0.06 : 0));
  }
  for (let i = 0; i < 28; i++) {
    const x = 40 + i * 11.0;
    dot(x, 157.4 + 2.0 * Math.sin(x / 22 + 1.8), 0.95, 0.1);
  }
  // 波纹
  for (let i = 0; i < 30; i++) {
    const x = 8 + i * 12.0;
    dot(x, 152.4 + 2.2 * Math.sin(x / 21 + 0.5) + (i % 4 === 1 ? 1.1 : 0), 1.15 + (i % 5 === 0 ? 0.4 : 0), 0.42);
  }
  for (let i = 0; i < 26; i++) {
    const x = 12 + i * 13.8;
    dot(x, 163 + 2.4 * Math.sin(x / 25 + 2.1), 1.05, 0.3);
  }
  for (let i = 0; i < 22; i++) {
    const x = 8 + i * 16.6;
    dot(x, 176 + 2.7 * Math.sin(x / 29 + 4.2), 0.95, 0.22);
  }
  for (let i = 0; i < 17; i++) {
    const x = 22 + i * 20.4;
    dot(x, 190 + 2.9 * Math.sin(x / 23 + 1.2), 0.85, 0.16);
  }
  for (const [x, y, op] of [[52, 158, 0.38], [110, 170, 0.3], [170, 159, 0.34], [232, 168, 0.3], [290, 171, 0.28], [344, 178, 0.24], [160, 184, 0.22]] as [number, number, number][]) {
    dot(x, y, 0.95, op);
  }
  // 船身倒影
  for (let x = 42; x <= 330; x += 7.0) {
    const y = 150 + (150 - bottomY(x)) * 0.55 + 2.4 * Math.sin(x / 9.5 + 0.8);
    dot(x, y, 1.1, 0.16);
  }
  // 红灯笼倒影
  for (const [x, y, r, op] of [[97, 156, 1.4, 0.4], [96.4, 162, 1.2, 0.32], [97.4, 169, 1.05, 0.25], [96.6, 176, 0.9, 0.18], [98, 182, 0.8, 0.12]] as [number, number, number, number][]) {
    dot(x, y, r, op, 'red');
  }

  return out;
}

export function BoatBackground({ className = '' }: { className?: string }) {
  const dots = useMemo(buildBoatDots, []);
  return (
    <svg
      className={`boat-bg ${className}`.trim()}
      viewBox="0 0 360 230"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      {dots.map((d, i) => (
        <circle
          key={i}
          cx={d.x}
          cy={d.y}
          r={d.r}
          className={d.kind}
          opacity={d.o < 1 ? Math.round(d.o * 100) / 100 : undefined}
        />
      ))}
    </svg>
  );
}

export default BoatBackground;
