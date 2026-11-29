import { GiftBoxCard } from './GiftBoxCard';
import { LetterInboxCard } from '@/features/notes/LetterInboxCard';
import { PetSlot } from './PetSlot';

/**
 * 小组件那一排（2026-11-18 立、当晚按用户要求又调了一版）
 *
 * 首页与抽屉「日常生活」本来是两份**一模一样的** JSX（Token 卡 + 信封卡 + 礼物盒），
 * 抽成一份，免得以后两边各改一半。
 *
 * 排布（2026-11-20 再调）：
 *   左 · Token 卡（整列高）
 *   右 · 上：**信封顶左**（左沿与下方礼物盒左沿对齐），信封右侧挂着**小风铃**
 *            （`WindChime`，挂环 + 三根风铃管，碰一下整串摆起来）
 *        下：两格正方形 —— 礼物盒 ｜ 桌宠位（`PetSlot`，全息 ASCII 鱼缸，点击投喂）
 *
 * 为什么信封不在右列里 `w-full`：半屏 ≈ 179px 宽、只有 70px 高，摊成 2.5:1
 * 像一条纸带，不像信封。收窄到 112 之后是 112×70 ≈ 1.6:1，一眼是封信。
 * 高度仍然靠 Token 卡顶出来：右列被 grid 拉满，上排 `flex-1` 吃掉剩下的。
 */
export function WidgetRow() {
  return (
    <div className="grid grid-cols-2 gap-3">
      {/* 极简：来信 + 礼物盒 + 鱼缸（鱼缸保留，不再加风铃） */}
      <LetterInboxCard className="aspect-[8/5] w-full" />
      <GiftBoxCard />
      <PetSlot />
    </div>
  );
}
