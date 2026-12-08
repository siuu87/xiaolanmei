import { create } from 'zustand';
import {
  listLife,
  createLife,
  patchLife,
  deleteLife,
  type LifeRecord,
  type LifeRecordInput,
} from '@/lib/api/life';
import { newId } from '@/lib/id';

/** 本地日期 key（YYYY-MM-DD，和 life 后端一致） */
export function todayKey(offset = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function nowTime(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function money(n: number | null | undefined): string {
  return `¥${Number(n ?? 0).toFixed(2)}`;
}

interface LifeState {
  records: LifeRecord[];
  loaded: boolean;
  load: () => Promise<void>;
  add: (input: LifeRecordInput) => Promise<LifeRecord>;
  patch: (id: string, patch: Partial<LifeRecordInput>) => void;
  remove: (id: string) => void;
}

export const useLifeStore = create<LifeState>((set) => ({
  records: [],
  loaded: false,

  load: async () => {
    try {
      set({ records: await listLife({ limit: 500 }), loaded: true });
    } catch {
      set({ loaded: true });
    }
  },

  add: async (input) => {
    const record: LifeRecord = {
      id: input.id ?? newId(),
      kind: input.kind,
      title: input.title,
      note: input.note ?? '',
      date: input.date ?? todayKey(),
      time: input.time ?? nowTime(),
      amount: input.amount ?? null,
      category: input.category ?? '',
      status: input.status ?? '',
      meta: input.meta ?? {},
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    set((s) => ({ records: [record, ...s.records] }));
    try {
      await createLife(record);
    } catch {
      // 离线时先留在本地，下次 load 以后端为准
    }
    return record;
  },

  patch: (id, patch) => {
    set((s) => ({
      records: s.records.map((r) => (r.id === id ? { ...r, ...patch, updatedAt: Date.now() } : r)),
    }));
    void patchLife(id, patch).catch(() => {});
  },

  remove: (id) => {
    set((s) => ({ records: s.records.filter((r) => r.id !== id) }));
    void deleteLife(id).catch(() => {});
  },
}));
