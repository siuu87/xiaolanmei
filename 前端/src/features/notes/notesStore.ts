import { create } from 'zustand';
import { listNotes, createNote, deleteNote, patchNoteLook } from '@/lib/api/home';
import { updateSettings } from '@/lib/api/settings';
import { newId } from '@/lib/id';
import { encodeLook, normalizeLetterTheme, parseLook } from './notesData';
import type { InspirationNote, LetterTheme } from './notesData';

interface NotesState {
  notes: InspirationNote[]; // 全部来信，新→旧
  loaded: boolean;
  readIds: string[]; // 已拆开读过的（全部页里显示成展开的信纸）
  /** 当前弹出的信：点信封卡 / 点首页收信匣都置这里，由 AppLayout 统一挂弹窗 */
  openLetterId: string | null;
  load: () => Promise<void>;
  /** 手动补一封（导入/兜底用）；`letterTheme` 不传即为 default */
  addNote: (content: string, letterTheme?: LetterTheme) => Promise<void>;
  removeNote: (id: string) => void;
  markRead: (id: string) => void;
  /** 启动时合并后端已读（与本地取并集）；之后只回写本地 */
  syncReadIds: (ids: string[]) => void;
  /** 给某一封信换信封颜色：本地先换，再推后端；失败就退回原色 */
  setLetterTheme: (id: string, theme: LetterTheme) => Promise<void>;
  openLetter: (id: string) => void;
  dismissLetter: () => void;
}

/** 本地缓存一份；同时回写 settings.notesRead，换设备也能保持已读 */
const READ_KEY = 'blueberry.notes.read';

function loadReadIds(): string[] {
  try {
    const raw = localStorage.getItem(READ_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveReadIds(ids: string[]) {
  try {
    localStorage.setItem(READ_KEY, JSON.stringify(ids));
  } catch {
    /* 隐私模式下写不了就算了，不影响读信 */
  }
}

/**
 * 深夜来信 store：前端**只负责取信，不再负责写信**。
 *
 * 信是后端 `mailScheduler` 不定时抓的（20~50 分钟摇一次号，一天最多 6 封），
 * 落到 notes 表；前端这边定时把新到的信拉回来 —— 所以开着页面不动，
 * 也可能忽然多出一封新的，这才是「不定时收到信」该有的样子。
 */
export const useNotesStore = create<NotesState>((set, get) => ({
  notes: [],
  loaded: false,
  readIds: loadReadIds(),
  openLetterId: null,

  load: async () => {
    try {
      set({ notes: await listNotes(), loaded: true });
    } catch {
      set({ loaded: true });
    }
  },

  addNote: async (content, letterTheme = 'default') => {
    const text = content.trim();
    if (!text) return;
    const note: InspirationNote = {
      id: newId(),
      content: text,
      createdAt: Date.now(),
      letterTheme,
    };
    set((s) => ({ notes: [note, ...s.notes] }));
    try {
      await createNote(note);
    } catch {
      /* 写不进后端就先留在本地，下次 load 以服务端为准 */
    }
  },

  removeNote: (id) => {
    set((s) => ({ notes: s.notes.filter((n) => n.id !== id) }));
    void deleteNote(id).catch(() => {});
  },

  markRead: (id) => {
    const cur = get().readIds;
    if (cur.includes(id)) return;
    const next = [id, ...cur];
    set({ readIds: next });
    saveReadIds(next);
    void updateSettings({ notesRead: next }).catch(() => {});
  },

  syncReadIds: (ids) => {
    const cur = get().readIds;
    const merged = Array.from(new Set([...ids, ...cur]));
    if (merged.length === cur.length && merged.every((x, i) => x === cur[i])) return;
    set({ readIds: merged });
    saveReadIds(merged);
    // 本机多出来的（离线读过）也补回云端；失败就下次再说
    if (merged.length > ids.length) void updateSettings({ notesRead: merged }).catch(() => {});
  },

  setLetterTheme: async (id, theme) => {
    const cur = get().notes.find((n) => n.id === id);
    if (!cur) return;
    /* 只换纸色，**封口件和压纹留着** —— 换的是「换个信封」，不是「换一封信」。
       look 的第一段才是纸色的权威，所以这里直接重建整串再落库。 */
    const prevLook = parseLook(cur.letterLook, normalizeLetterTheme(cur.letterTheme), cur.id);
    if (prevLook.theme === theme) return;
    const nextRaw = encodeLook({ ...prevLook, theme });
    set((s) => ({
      notes: s.notes.map((n) =>
        n.id === id ? { ...n, letterLook: nextRaw, letterTheme: theme } : n,
      ),
    }));
    try {
      await patchNoteLook(id, nextRaw);
    } catch {
      // 推不上去就退回原样，别让界面说谎
      set((s) => ({
        notes: s.notes.map((n) =>
          n.id === id ? { ...n, letterLook: cur.letterLook, letterTheme: cur.letterTheme } : n,
        ),
      }));
    }
  },

  openLetter: (id) => set({ openLetterId: id }),
  dismissLetter: () => set({ openLetterId: null }),
}));

/**
 * 后台收信：挂载时立刻取一次，之后每 60 秒 + 窗口重新聚焦时再取。
 * AI 什么时候写信由后端决定，前端只保证信一落地就能看见。
 */
export function startMailRefresh(intervalMs = 60_000): () => void {
  const tick = () => {
    void useNotesStore.getState().load();
  };
  tick();
  const timer = window.setInterval(tick, intervalMs);
  window.addEventListener('focus', tick);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener('focus', tick);
  };
}
