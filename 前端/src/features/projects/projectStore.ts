import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * 当前「项目 / 知识库」上下文。
 * 有 activeCollectionId 时，聊天只在这个 collection 里做 RAG 检索；
 * 退出项目后恢复全局记忆检索。
 */
interface ProjectState {
  activeCollectionId: string | null;
  activeCollectionName: string;
  setActive: (id: string | null, name?: string) => void;
  clear: () => void;
}

export const useProjectStore = create<ProjectState>()(
  persist(
    (set) => ({
      activeCollectionId: null,
      activeCollectionName: '',
      setActive: (id, name = '') => set({ activeCollectionId: id, activeCollectionName: name }),
      clear: () => set({ activeCollectionId: null, activeCollectionName: '' }),
    }),
    { name: 'blueberry.project' },
  ),
);
