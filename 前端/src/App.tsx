import { useEffect } from 'react';
import { RouterProvider } from 'react-router-dom';
import { router } from './app/router';
import { useChatStore } from './features/chat/chatStore';
import { useDiaryStore } from './features/diary/diaryStore';
import { useTodoStore } from './features/home/todoStore';
import { useMemorialStore } from './features/home/memorialStore';
import { usePeriodStore } from './features/home/periodStore';
import { startMailRefresh } from './features/notes/notesStore';
import { useStationStore } from './stores/stationStore';
import { useStickerStore } from './stores/stickerStore';
import { useTimetableStore } from './features/schedule/timetableStore';
import { startAutoScanScheduler } from './features/sky/watchAutoScan';
import { startAiMoodScheduler } from './features/home/aiMood';
import { applyTheme, loadTheme } from './features/tavern/phone/datacore/themeCore';
import { registerSw } from './lib/notifications';

/* -------------------------------------------------------------------------- */
/* R10：首屏按需加载                                                            */
/*                                                                            */
/* 以前 App 一挂载就无条件并发 load 8 个 store，慢网下一起挤占首屏会话的带宽。     */
/* 现在拆成三层：                                                               */
/*  1) 首屏必需（常驻导航/聊天输入条/聊天发送直接读取）：station、sticker，立即加载  */
/*  2) 聊天本地指令用到的数据（待办/经期/日记/课表）：等首屏会话加载结束（或 8s 兜底） */
/*     后再在空闲时加载；/chat 首次绘制不再等它们                                    */
/*  3) 纯页面级数据：由各页面自己 load（/home 的日历/纪念日/瞬间/课表、/timeline、   */
/*     /ledger 等）；目前 /memorial 与 /schedule 页面自身没有 load，由下面的路由感知  */
/*     补上，保证直接深链进入时数据照常加载                                          */
/* -------------------------------------------------------------------------- */

type LoadableStore = {
  getState: () => { loaded: boolean; load: () => Promise<void> };
};

/** 同一次页面生命周期内避免重复发起（loaded 要等请求结束才置 true，并发触发时靠它去重） */
const inFlight = new Set<string>();

function ensureLoaded(key: string, store: LoadableStore): void {
  const state = store.getState();
  if (state.loaded || inFlight.has(key)) return;
  inFlight.add(key);
  Promise.resolve()
    .then(() => state.load())
    .catch(() => undefined)
    .finally(() => inFlight.delete(key));
}

/** 页面自身没有 load 的深链缺口：进入这些路由时立即补加载 */
function loadRouteStores(pathname: string): void {
  if (pathname.startsWith('/memorial')) ensureLoaded('memorial', useMemorialStore);
  if (pathname.startsWith('/schedule')) ensureLoaded('timetable', useTimetableStore);
}

/** 聊天本地指令（记待办/经期/课表/日记）直读的 store：会话就绪后空闲加载 */
function loadAssistantStores(): void {
  ensureLoaded('todo', useTodoStore);
  ensureLoaded('period', usePeriodStore);
  ensureLoaded('diary', useDiaryStore);
  ensureLoaded('timetable', useTimetableStore);
}

/** 等首屏会话加载结束的兜底：/tavern 不挂聊天底座，或会话加载异常时也不能永不加载 */
const ASSISTANT_FALLBACK_MS = 8_000;
/** 空闲回调最长等待：不让本地指令的数据拖太久 */
const IDLE_TIMEOUT_MS = 800;

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

export default function App() {
  // 外观：开屏即套用上次选的配色，不必等进「我 → 外观」才生效
  useEffect(() => applyTheme(loadTheme()), []);

  // 注册 Service Worker：手机系统通知（来电 / 礼物 / 任务）与离线外壳的前提
  useEffect(() => {
    void registerSw();
  }, []);

  // 片单自动检索：后台定期扫聊天记录，提到新片就自动加进片单（与当前在哪个页面无关）
  useEffect(() => startAutoScanScheduler(), []);
  // AI 的心情：一天之内挑个不固定的时刻自动抓一次（与当前在哪个页面无关）
  useEffect(() => startAiMoodScheduler(), []);
  // 深夜来信：信由后端不定时抓取，前端定时把新到的取回来（与当前在哪个页面无关）
  useEffect(() => startMailRefresh(), []);
  // 主动来电改由模型在对话里自己决定（chat/stream 的 incoming_call 事件 → 前端弹窗），
  // 不再挂前端定时器，刷新页面也不会「按公式」打一通。顺手清掉旧版排程 key。
  useEffect(() => {
    try { localStorage.removeItem('blueberry.incoming-call.v1'); } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    // 1) 首屏必需：侧栏/模型选择器读 station；聊天输入条与发送读 sticker
    ensureLoaded('station', useStationStore);
    ensureLoaded('sticker', useStickerStore);

    // 2) 路由直达缺口：/memorial、/schedule 自己不会 load，进入时立即补上；之后切路由也要生效
    loadRouteStores(router.state.location.pathname);
    const unsubscribeRoute = router.subscribe((state) => {
      loadRouteStores(state.location.pathname);
    });

    // 3) 其余 store：等首屏会话加载结束（loaded 变 true；失败时也会置 true）后空闲加载
    let idleCancel: (() => void) | undefined;
    let fallbackTimer: number | undefined;
    let chatUnsub: (() => void) | undefined;
    let scheduled = false;

    const scheduleAssistantLoads = () => {
      if (scheduled) return;
      scheduled = true;
      const run = () => {
        fallbackTimer = undefined;
        loadAssistantStores();
      };
      const w = window as IdleWindow;
      if (typeof w.requestIdleCallback === 'function') {
        const handle = w.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
        idleCancel = () => w.cancelIdleCallback?.(handle);
      } else {
        const handle = window.setTimeout(run, 200);
        idleCancel = () => window.clearTimeout(handle);
      }
    };

    fallbackTimer = window.setTimeout(scheduleAssistantLoads, ASSISTANT_FALLBACK_MS);
    if (useChatStore.getState().loaded) {
      scheduleAssistantLoads();
    } else {
      chatUnsub = useChatStore.subscribe((state) => {
        if (!state.loaded) return;
        chatUnsub?.();
        chatUnsub = undefined;
        scheduleAssistantLoads();
      });
    }

    return () => {
      unsubscribeRoute();
      chatUnsub?.();
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      idleCancel?.();
    };
  }, []);

  return <RouterProvider router={router} />;
}
