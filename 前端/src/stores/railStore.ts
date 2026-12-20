import { create } from 'zustand';

/**
 * 左竖栏（2026-12-19，参考图改版；2026-12-20 侧栏分区改版）：
 *
 * 原「底部导航」5 个标签 + 主聊顶栏的 9 个控件，全部收进全局左竖栏。
 * 竖栏是全局组件、ChatPage 常驻挂载（除 /tavern 整页替换），两者通过这个
 * 小 store 通信：
 *  - 竖栏工具点击 → `request('search' | 'toggle-mode' | 'focus' | ...)`；ChatPage 的 effect 消费后 `clearIntent()`。
 *  - ChatPage 把对话模式 / 专注 / 线程小点 / 产出物数量 `sync()` 过来，竖栏显示激活态。
 * 工具入口的「真实状态」仍由 ChatPage 持有（localStorage / 接口），这里只做镜像。
 *
 * 2026-12-20 侧栏分区改版约定：侧栏只再发 search / toggle-mode / focus 三种意图
 * （工作台、设置直接跳转）；通话、清单归聊天「+」面板，线程、产出物归工作台。
 * 但 `RailIntent` 仍保留 call / todo / threads / artifacts，`sync()` 仍接收
 * mode / focus / threadsDot / artifactsCount 四个字段——ChatPage 侧仍按原签名调用
 * （switch 保留兜底分支、railSync 传 4 个字段），不要删字段或改签名，避免编译失败。
 */
export type RailIntent =
  | 'search'
  | 'call'
  | 'todo'
  | 'threads'
  | 'artifacts'
  | 'toggle-mode'
  | 'focus';

interface RailState {
  /** 最近一次从竖栏发出的工具意图；ChatPage 消费后清空 */
  intent: RailIntent | null;
  /** 意图序号：同一个意图连点两次也能触发（intent 相同但 seq 不同） */
  seq: number;
  /** 对话模式：日常 / 私密深聊（镜像 ChatPage.chatMode） */
  mode: 'daily' | 'intimate';
  /** 专注模式（镜像 ChatPage.focusMode） */
  focus: boolean;
  /** 工作线程有运行中或待查看（点亮「线程」小圆点） */
  threadsDot: boolean;
  /** 当前会话产出物数量（「产出物」角标） */
  artifactsCount: number;
  request: (intent: RailIntent) => void;
  clearIntent: () => void;
  sync: (patch: Partial<Pick<RailState, 'mode' | 'focus' | 'threadsDot' | 'artifactsCount'>>) => void;
}

export const useRailStore = create<RailState>((set) => ({
  intent: null,
  seq: 0,
  mode: 'daily',
  focus: false,
  threadsDot: false,
  artifactsCount: 0,
  request: (intent) => set((s) => ({ intent, seq: s.seq + 1 })),
  clearIntent: () => set({ intent: null }),
  sync: (patch) => set(patch),
}));
