import { useProfileStore } from '@/stores/profileStore';

/**
 * 票面 PARTY A / PARTY B 的两位参演人。
 * AI 那边按顶栏同一套优先级取（备注 > 本名 > 兜底），我这边取资料页的名字。
 */
export function defaultCast() {
  const { partnerRemark, partnerName, name } = useProfileStore.getState();
  return {
    charName: (partnerRemark || partnerName || '小蓝莓').slice(0, 24),
    userName: (name || '我').slice(0, 24),
  };
}
