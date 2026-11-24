import { create } from 'zustand';
import {
  listStations,
  createStation,
  patchStation,
  deleteStation,
  type Station,
  type StationInput,
} from '@/lib/api/stations';

interface StationState {
  stations: Station[];
  loaded: boolean;
  /** 列表请求失败过（后端没起来 / 网络断）：用来区分「真没配」和「读不到」 */
  loadError: boolean;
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
