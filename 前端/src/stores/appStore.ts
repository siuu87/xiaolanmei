import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Theme = 'light' | 'dark';
/** 皮肤主题：blueberry = 经典小蓝莓（默认），jupiter = 木星/房间 */
export type Skin = 'blueberry' | 'jupiter';
/** 数字字体预设：serif = 飘逸衬线（Playfair），sans = 现代无衬线（Inter） */
export type NumFont = 'serif' | 'sans';
export type Accent = 'blue' | 'violet' | 'rose' | 'teal' | 'amber';

/** 强调色预设：key → HSL（同时写入 --primary 与 --ring；ins 风已调柔） */
export const ACCENT_HSL: Record<Accent, string> = {
  blue: '214 70% 55%',
  violet: '260 60% 62%',
  rose: '350 65% 68%',
  teal: '170 45% 44%',
  amber: '36 70% 54%',
};

export const ACCENT_PRESETS: { key: Accent; name: string }[] = [
  { key: 'blue', name: '蓝莓蓝' },
  { key: 'violet', name: '紫罗兰' },
  { key: 'rose', name: '玫瑰粉' },
  { key: 'teal', name: '薄荷绿' },
  { key: 'amber', name: '暖琥珀' },
];

interface AppState {
  theme: Theme;
  skin: Skin;
  numFont: NumFont;
  accent: Accent;
  setTheme: (theme: Theme) => void;
  setSkin: (skin: Skin) => void;
  setNumFont: (numFont: NumFont) => void;
  setAccent: (accent: Accent) => void;
}

/** 全局应用状态（主题、强调色、字体），localStorage 持久化 */
export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      theme: 'dark',
      skin: 'blueberry',
      numFont: 'sans',
      accent: 'blue',
      setTheme: (theme) => set({ theme }),
      setSkin: (skin) => set({ skin }),
      setNumFont: (numFont) => set({ numFont }),
      setAccent: (accent) => set({ accent }),
    }),
    {
      name: 'blueberry.app',
      version: 6,
      migrate: (persisted, from) => {
        // 清理旧版手动填的 tokenBudget / accountBalance（余额已改为后端自动查询，不再本地存）
        const s = (persisted ?? {}) as Record<string, unknown>;
        const next: Record<string, unknown> = { ...s };
        delete next.tokenBudget;
        delete next.accountBalance;
        /**
         * v3：全局默认主题由深色改为浅色（chat 页按参考图做了暖白改造）。
         * 只改默认值没用——老用户 localStorage 里存着 theme:'dark'，会被持久化覆盖回去，
         * 所以在这里显式改一次；之后用户自己切回深色仍然会被尊重（不会再动）。
         */
        if ((from ?? 0) < 3) next.theme = 'light';
        /**
         * v4：全站改成浅灰韩系，标题与数字统一走无衬线（Inter / 系统黑体）。
         * 老用户存着的 'serif' 会让日期、计数继续用 Playfair 衬线，和这套风格打架，
         * 所以迁移时改一次；之后用户在设置里手动选回衬线仍然有效。
         */
        if ((from ?? 0) < 4) next.numFont = 'sans';
        /**
         * v5：全局默认主题改回**深色**（2026-11-04 用户定：默认深色主题）。
         * 老用户 localStorage 里存着 theme:'light' 会被持久化覆盖回去，迁移时显式翻一次；
         * 之后用户在设置里手动切回浅色仍然会被尊重（不会再动）。
         */
        if ((from ?? 0) < 5) next.theme = 'dark';
        return next as unknown as AppState;
      },
    },
  ),
);
