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
  /** strict=true 时后端失败会回滚并抛错（预算/账本等不能悄悄丢的记录用） */
  add: (input: LifeRecordInput, opts?: { strict?: boolean }) => Promise<LifeRecord>;
  /** 成功返回 true；失败会回滚本地并返回 false，界面可提示 */
  patch: (id: string, patch: Partial<LifeRecordInput>) => Promise<boolean>;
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

  add: async (input, opts) => {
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
    if (opts?.strict) {
      await createLife(record);
      set((s) => ({ records: [record, ...s.records] }));
      return record;
    }
    set((s) => ({ records: [record, ...s.records] }));
    try {
      await createLife(record);
    } catch {
      // 离线时先留在本地，下次 load 以后端为准
    }
    return record;
  },

  patch: async (id, patch) => {
    const prev = useLifeStore.getState().records.find((r) => r.id === id);
    set((s) => ({
      records: s.records.map((r) => (r.id === id ? { ...r, ...patch, updatedAt: Date.now() } : r)),
    }));
    try {
      await patchLife(id, patch);
      return true;
    } catch {
      if (prev) {
        set((s) => ({ records: s.records.map((r) => (r.id === id ? prev : r)) }));
      }
      return false;
    }
  },

  remove: (id) => {
    set((s) => ({ records: s.records.filter((r) => r.id !== id) }));
    void deleteLife(id).catch(() => {});
  },
}));
