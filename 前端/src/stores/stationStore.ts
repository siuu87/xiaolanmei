import { create } from 'zustand';
import {
  listStations,
  createStation,
  patchStation,
  deleteStation,
  type Station,
  type StationInput,
} from '@/lib/api/stations';

/** 从 localStorage 读上次选的站子/模型（SSR/隐私模式下静默回落 null） */
function readLS(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

interface StationState {
  stations: Station[];
  loaded: boolean;
  /** 列表请求失败过（后端没起来 / 网络断）：用来区分「真没配」和「读不到」 */
  loadError: boolean;
  /**
   * 当前选中的站子 / 模型（2026-12-19 从左竖栏模型选择器共用）：
   * 原先是 ChatPage 的局部 state，模型入口搬进左竖栏后提到 store，
   * 聊天页与竖栏读同一份；仍存 localStorage `bb-station-id` / `bb-model`。
   */
  selectedStationId: string | null;
  selectedModel: string | null;
  setSelected: (sid: string | null, m: string | null) => void;
  load: () => Promise<void>;
  addStation: (input: StationInput) => Promise<void>;
  updateStation: (id: string, patch: Partial<StationInput>) => Promise<void>;
  removeStation: (id: string) => Promise<void>;
}

/**
 * API 站子 store：供设置页（增删改）与聊天页模型选择器共用。
 * 增删改后从后端重拉（保证 isDefault 唯一等一致性）。
 */
export const useStationStore = create<StationState>((set, get) => ({
  stations: [],
  loaded: false,
  loadError: false,
  selectedStationId: readLS('bb-station-id'),
  selectedModel: readLS('bb-model'),

  setSelected: (sid, m) => {
    set({ selectedStationId: sid, selectedModel: m });
    try {
      if (sid) localStorage.setItem('bb-station-id', sid);
      else localStorage.removeItem('bb-station-id');
      if (m) localStorage.setItem('bb-model', m);
      else localStorage.removeItem('bb-model');
    } catch {
      /* ignore */
    }
  },

  load: async () => {
    try {
      set({ stations: await listStations(), loaded: true, loadError: false });
    } catch {
      // 拉不到 ≠ 没配置：标记出来，别在聊天页误报「还没配置模型」
      set({ loaded: true, loadError: true });
    }
  },

  addStation: async (input) => {
    await createStation(input);
    await get().load();
  },

  updateStation: async (id, patch) => {
    await patchStation(id, patch);
    await get().load();
  },

  removeStation: async (id) => {
    await deleteStation(id);
    set((s) => ({ stations: s.stations.filter((x) => x.id !== id) }));
  },
}));
