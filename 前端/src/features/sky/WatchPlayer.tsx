/**
 * WATCH · 一起看播放器（设计稿 6:8 精确还原）
 *
 * 固定深色沉浸页，不随主题换档。结构：顶栏 / 银幕 / 正在放映 / 幕标题三行画面 /
 * 进度条 / 播放控制 / 四胶囊 / 和 TA 一起看社交条。
 *
 * 方案 C：片源位先接占位画面，同步框架先跑通。
 *  - 片源：右上角「连接片源」填入合法视频直链，写入 <video src>；未填则用占位时钟。
 *  - 同步：房间状态走 watchRoomSync 的 transport（现为 BroadcastChannel，SSE 可平替）。
 *  - 房主控场，成员跟随；成员 ±15s 只做本地微调，不广播。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Globe, Link2, Loader2, Maximize2, Minimize2, Play, Plus, RefreshCw, Search, X } from 'lucide-react';
import { createTransport, makeRoomCode, type WatchTransport } from './watchRoomSync';
import { WatchListStrip } from './WatchListStrip';
import { WatchCompanionPanel } from './WatchCompanionPanel';
import { isPlayableUrl, normalizeCategory, useWatchListStore, type WatchItem } from './watchListStore';
import {
  fetchWatchCatalog,
  findWatchSource,
  type WatchCatalogItem,
  type WatchSourceCandidate,
} from '@/lib/api/watchCatalog';
import { watchSessionKey } from '@/lib/api/watchCompanion';
import { cn } from '@/lib/utils';

const SOURCE_KEY = 'blueberry.watch.source.v1';
const RATES = [1, 1.25, 1.5, 2, 0.75];
const QUALITIES = ['1080P', '720P', '自动'];

function fmt(sec: number): string {
  const t = Math.max(0, Math.floor(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

interface Source {
  url: string;
  title: string;
  /** sessionKey 里的 itemId（片单条目 id / 找片目录 id）；旧数据没有 */
  itemId?: string | null;
  /** 找片条目的简介（opening 的上下文）；旧数据没有 */
  description?: string;
}

function readSource(): Source | null {
  try {
    const raw = localStorage.getItem(SOURCE_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    return d && typeof d.url === 'string' && d.url ? d : null;
  } catch {
    return null;
  }
}

function writeSource(s: Source | null) {
  try {
    if (s) localStorage.setItem(SOURCE_KEY, JSON.stringify(s));
    else localStorage.removeItem(SOURCE_KEY);
  } catch {
    /* 忽略隐私模式 */
  }
}

/** 找片卡片的来源文案：许可 + 署名（去重，避免「CC BY 3.0 · Blender Foundation · Blender Foundation」） */
function catalogSourceText(item: WatchCatalogItem): string {
  const lic = (item.license ?? '').trim();
  const cred = (item.credit ?? '').trim();
  if (lic && cred && !lic.includes(cred) && !cred.includes(lic)) return `${lic} · ${cred}`;
  return cred || lic || '免费片源';
}

/** 时长 mm:ss（找片卡片用） */
function fmtDuration(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '';
  const t = Math.round(sec);
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** 同一个找片条目是否已在片单（title + url 都相同才算同一条） */
function inWatchlist(list: WatchItem[], item: WatchCatalogItem): boolean {
  return list.some((x) => x.title.trim() === item.title.trim() && (x.url ?? '') === item.url);
}

/** 联网找片候选的类型徽标（直链 / 播放页 / 流媒体链接） */
const ONLINE_KIND_LABEL: Record<string, string> = {
  mp4: 'MP4 直链',
  webm: 'WebM 直链',
  m3u8: 'M3U8 流',
  flv: 'FLV 流',
  page: '播放页',
};

/** 是不是能直接喂给 <video> 的直链；片单里可能存着联网找片来的「播放页」，点开要新窗口打开而不是塞进播放器 */
function isInlineMediaUrl(url: string): boolean {
  return /\.(?:mp4|m4v|webm)(?:[?#].*)?$/i.test(url.trim());
}

/** 标题归一（去空白/标点/大小写），给联网找片候选做片单去重 */
function normWatchKey(x: string): string {
  return String(x ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 联网找片候选是否已在片单（同 url，或归一后同名 → 视为同一条；聊天里已自动加过的不会再重复加） */
function onlineInList(list: WatchItem[], c: WatchSourceCandidate): boolean {
  const key = normWatchKey(c.title);
  return list.some(
    (x) => (x.url ?? '').trim() === c.url.trim() || (!!key && normWatchKey(x.title) === key),
  );
}

export function WatchPlayer({
  onBack,
  onOpenList,
  playRequest,
}: {
  /** 一律回 /chat（项目约定：所有页面退出都回聊天） */
  onBack: () => void;
  onOpenList: () => void;
  /** 从片单浮层点「播放」带过来的条目（找片/片单里带 url 的片）；nonce 变化才触发 */
  playRequest?: { item: WatchItem; nonce: number } | null;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  /** 银幕盒子：全屏 / 横屏就是把它塞进 Fullscreen，控件跟着一起浮上去 */
  const screenBoxRef = useRef<HTMLDivElement>(null);
  const transportRef = useRef<WatchTransport | null>(null);

  const [source, setSource] = useState<Source | null>(() => readSource());
  /** 现在挂在银幕上的那一部片单（2026-11-16：片单融进播放页后，片名从这儿来） */
  const [currentItem, setCurrentItem] = useState<WatchItem | null>(null);
  const [playing, setPlaying] = useState(false);
  // 进度只跟着片源走：没有片源时 time/duration 都是 0，进度条不假装在放
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState(1);
  const [quality, setQuality] = useState('1080P');
  /** 银幕全屏（横屏观看） */
  const [fs, setFs] = useState(false);

  const [room, setRoom] = useState<string>('');
  const [isHost, setIsHost] = useState(false);
  const [peerTime, setPeerTime] = useState<number | null>(null);
  const [toast, setToast] = useState('');
  /** 当前 toast 的自动清除定时器：新提示顶掉旧提示时先取消旧的，避免旧定时器把新提示提前清掉 */
  const toastTimerRef = useRef<number | undefined>(undefined);

  const [sourceOpen, setSourceOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');

  /* --------------------------- M3：找片 / TA 陪看 --------------------------- */
  /** 当前正在放的找片目录条目（没走片单时取分类 / 简介） */
  const [catalogItem, setCatalogItem] = useState<WatchCatalogItem | null>(null);
  /** 播放结束信号（onended / 剩余 <1s）→ 陪看自动要短评 */
  const [endTick, setEndTick] = useState(0);
  const endFiredRef = useRef(false);
  /** 换好片源后自动 play 一次（点「看这部」/ 带 url 的片单卡） */
  const pendingPlayRef = useRef(false);

  // 找片面板
  const [findOpen, setFindOpen] = useState(false);
  const [findQ, setFindQ] = useState('');
  const [findCat, setFindCat] = useState('');
  const [findItems, setFindItems] = useState<WatchCatalogItem[]>([]);
  const [findTotal, setFindTotal] = useState(0);
  const [findCats, setFindCats] = useState<string[]>([]);
  const [findLoading, setFindLoading] = useState(false);
  const [findErr, setFindErr] = useState('');
  const findSeqRef = useRef(0);
  /** 找片搜索防抖的定时器句柄：回车立刻查时先取消它，避免 250ms 后再重复查一次 */
  const findTimerRef = useRef<number | undefined>(undefined);
  // 让 TA 联网找片源（Bing/百度搜索 + 可达性探测 + 模型写 note；总 ≤15s）
  const [onlineLoading, setOnlineLoading] = useState(false);
  const [onlineErr, setOnlineErr] = useState('');
  const [onlineNote, setOnlineNote] = useState('');
  const [onlineTitle, setOnlineTitle] = useState('');
  const [onlineEngine, setOnlineEngine] = useState<'bing' | 'baidu' | 'none' | ''>('');
  const [onlineCandidates, setOnlineCandidates] = useState<WatchSourceCandidate[]>([]);
  const onlineSeqRef = useRef(0);

  const showToast = useCallback((msg: string, ms = 3000) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = undefined;
      setToast('');
    }, ms);
  }, []);

  /* ----------------------------- 房间：从链接加入 ----------------------------- */
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('room');
    if (code && /^\d{4}$/.test(code)) {
      setRoom(code);
      setIsHost(false); // 从链接进来的一律是成员；房主是点「邀 TA」创建的那个人
    }
  }, []);

  /** 最新状态快照：transport 订阅是长生命周期闭包，必须读 ref 才拿得到当前值 */
  const stateRef = useRef({ playing, time, rate });
  stateRef.current = { playing, time, rate };

  type StatePatch = Partial<{ playing: boolean; time: number; rate: number }>;
  const broadcast = useCallback(
    (patch: StatePatch = {}) => {
      if (!isHost || !room) return;
      const cur = stateRef.current;
      transportRef.current?.publish({
        kind: 'state',
        room,
        sender: '',
        playing: patch.playing ?? cur.playing,
        time: patch.time ?? cur.time,
        rate: patch.rate ?? cur.rate,
        ts: Date.now(),
      });
    },
    [isHost, room],
  );

  /* --------------------------- 换片源并尝试播放 --------------------------- */
  const playFromUrl = useCallback(
    (url: string, title: string, extra?: { itemId?: string | null; description?: string }) => {
      const next: Source = {
        url,
        title,
        ...(extra?.itemId !== undefined ? { itemId: extra.itemId } : {}),
        ...(extra?.description ? { description: extra.description } : {}),
      };
      pendingPlayRef.current = true;
      endFiredRef.current = false;
      setEndTick(0);
      setTime(0);
      setDuration(0);
      setSource(next);
      writeSource(next);
      // 房间同步：房主换片源时告诉 TA（沿用原来的 source 事件）
      if (isHost && room) {
        transportRef.current?.publish({ kind: 'source', room, sender: '', title });
      }
    },
    [isHost, room],
  );

  /* ------------------------ 同步通道：状态对齐 + 心跳 ------------------------ */
  useEffect(() => {
    if (!room) return;
    const t = createTransport(room);
    transportRef.current = t;
    const off = t.subscribe((e) => {
      if (e.kind === 'hello') {
        // 房主收到新成员问候，立刻回一份当前状态
        if (isHost) broadcast();
        return;
      }
      if (e.kind === 'source') {
        showToast(`TA 换成了《${e.title}》`, 3200);
        return;
      }
      if (e.kind === 'state' && !isHost) {
        setPeerTime(e.time);
        setPlaying(e.playing);
        setRate(e.rate);
        // 容差 1.5s，避免每帧 seek 造成抖动；差距大才追平
        setTime((cur) => (Math.abs(cur - e.time) > 1.5 ? e.time : cur));
        const v = videoRef.current;
        if (v && Math.abs(v.currentTime - e.time) > 1.5) v.currentTime = e.time;
        if (v) {
          if (e.playing) void v.play().catch(() => {});
          else v.pause();
          v.playbackRate = e.rate;
        }
      }
    });
    // 房主建好房间立刻广播一份当前状态，成员加入即对齐，不用等 4s 心跳
    let initTimer: number | undefined;
    if (isHost) initTimer = window.setTimeout(() => broadcast(), 350);
    else t.publish({ kind: 'hello', room, sender: '' });
    return () => {
      if (initTimer) window.clearTimeout(initTimer);
      off();
      t.close();
      transportRef.current = null;
    };
    // broadcast 依赖 playing/time 变化会反复建通道，这里只在房间/角色变化时重建
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, isHost]);

  /** 房主每 4 秒广播一次状态，成员落后时自动追平 */
  useEffect(() => {
    if (!isHost || !room) return;
    const id = window.setInterval(() => broadcast(), 4000);
    return () => window.clearInterval(id);
  }, [isHost, room, broadcast]);

  /* ----------------------------- 真实片源驱动 ----------------------------- */
  // 2026-11-16：删掉「占位时钟」——没有片源就不该有一条在走的假进度。
  // 进度条的时长、播放位置一律由 <video> 的 duration / currentTime 喂。
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !source) return;
    v.playbackRate = rate;
    if (playing) void v.play().catch(() => {});
    else v.pause();
  }, [source, playing, rate]);

  // 换好片源后自动播一次：点「看这部」/ 带 url 的片单卡/浮层里的「播放」都在用户手势链里。
  // 自动播放被拦或片源报错 → 停在播放器并提示，让用户点播放键（不假装在放）。
  useEffect(() => {
    if (!source || !pendingPlayRef.current) return;
    pendingPlayRef.current = false;
    const v = videoRef.current;
    if (!v) return;
    void v
      .play()
      .then(() => {
        setPlaying(true);
        broadcast({ playing: true });
      })
      .catch(() => {
        setPlaying(false);
        showToast('片源已换好，点播放键开始看', 3200);
      });
    // 只在换片源时触发一次；broadcast/showToast 都是稳定的
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  /* --------------------------------- 控制 --------------------------------- */
  const seek = useCallback(
    (next: number, notify = true) => {
      if (!duration) return; // 没片源就没得拖
      const t = Math.max(0, Math.min(duration, next));
      setTime(t);
      const v = videoRef.current;
      if (v && source) v.currentTime = t;
      if (notify) broadcast({ time: t });
    },
    [duration, source, broadcast],
  );

  const togglePlay = () => {
    if (!source) {
      showToast('先连接片源，进度才会跟着片子走', 3200);
      return;
    }
    const next = !playing;
    setPlaying(next);
    broadcast({ playing: next, time });
  };

  /** 片单上/下一部（原来的「上一幕/下一幕」——幕取消了，这两个键改成换片） */
  const listItems = useWatchListStore((s) => s.items);
  /**
   * 片单卡片 / 上下一部：带 url 的条目直接换片源并尝试播放（M3 可播）；
   * 没 url 的旧条目照旧只把片名挂到银幕上，不动片源。
   */
  const pickItem = useCallback(
    (item: WatchItem) => {
      setCatalogItem(null);
      if (isPlayableUrl(item.url)) {
        const url = item.url!.trim();
        // 联网找片加进片单的「播放页」（腾讯视频/爱奇艺等 HTML 页）不是视频直链：新窗口打开，别喂给 <video>
        if (!isInlineMediaUrl(url)) {
          window.open(url, '_blank', 'noopener,noreferrer');
          showToast(`《${item.title}》是播放页，已在新窗口打开`, 2800);
          return;
        }
        setCurrentItem(item);
        playFromUrl(url, item.title, { itemId: item.id });
        return;
      }
      pendingPlayRef.current = false;
      setCurrentItem(item);
      setTime(0);
      setPlaying(false);
      const v = videoRef.current;
      if (v) v.currentTime = 0;
    },
    [playFromUrl],
  );
  const pickSibling = (dir: -1 | 1) => {
    const list = [...listItems].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!list.length) return;
    const i = currentItem ? list.findIndex((x) => x.id === currentItem.id) : -1;
    const next = list[Math.max(0, Math.min(list.length - 1, i + dir))] ?? list[0];
    if (next) pickItem(next);
  };

  // 片单浮层里点「播放」：等同点这张片单卡（同时把浮层关掉）
  useEffect(() => {
    if (!playRequest) return;
    pickItem(playRequest.item);
    // 只在新的点播请求（nonce 变）时触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playRequest]);

  /* ------------------------------ 陪看：当前在看什么 ------------------------------ */
  const companionTitle = currentItem?.title ?? source?.title ?? catalogItem?.title ?? '';
  const companionItemId = currentItem?.id ?? source?.itemId ?? catalogItem?.id ?? null;
  const companionDescription = source?.description ?? catalogItem?.description;
  const companionActive = !!(currentItem || source);
  const companionSessionKey =
    companionActive && companionTitle ? watchSessionKey(companionItemId, companionTitle) : '';
  /** 发送聊天 / 开场白时取当前 video.currentTime（无片源时为 0） */
  const getTimeSec = useCallback(() => videoRef.current?.currentTime ?? 0, []);

  /** 视频结束（onended）或剩余 <1s：给陪看一个信号，自动要短评（每段只一次） */
  const signalEnd = useCallback(() => {
    if (endFiredRef.current) return;
    endFiredRef.current = true;
    setEndTick((n) => n + 1);
  }, []);

  /* --------------------------------- 找片 --------------------------------- */
  const loadCatalog = useCallback(async (q: string, cat: string) => {
    const seq = ++findSeqRef.current;
    setFindLoading(true);
    setFindErr('');
    try {
      const res = await fetchWatchCatalog({ q, category: cat || undefined });
      if (seq !== findSeqRef.current) return;
      const items = Array.isArray(res.items) ? res.items : [];
      setFindItems(items);
      setFindTotal(Number.isFinite(res.total) ? res.total : items.length);
      setFindCats((prev) => {
        const next = [...prev];
        for (const it of items) if (it.category && !next.includes(it.category)) next.push(it.category);
        return next;
      });
    } catch (e) {
      if (seq !== findSeqRef.current) return;
      setFindItems([]);
      setFindTotal(0);
      setFindErr(e instanceof Error ? e.message : '片库暂时翻不开');
    } finally {
      if (seq === findSeqRef.current) setFindLoading(false);
    }
  }, []);

  // 找片：打开 / 搜索词 / 分类变化 → 250ms 防抖查目录（回车会取消防抖、立刻查）
  useEffect(() => {
    if (!findOpen) return;
    setFindLoading(true);
    setFindErr('');
    const id = window.setTimeout(() => {
      findTimerRef.current = undefined;
      void loadCatalog(findQ, findCat);
    }, 250);
    findTimerRef.current = id;
    return () => {
      window.clearTimeout(id);
      if (findTimerRef.current === id) findTimerRef.current = undefined;
    };
  }, [findOpen, findQ, findCat, loadCatalog]);

  useEffect(() => {
    if (!findOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      setFindOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [findOpen]);

  const openFind = () => {
    setFindQ('');
    setFindCat('');
    setFindErr('');
    setFindItems([]);
    setFindTotal(0);
    setFindLoading(true);
    // 每次打开找片都清掉上一轮「联网找片」的结果/错误，避免旧候选挂在面板里
    onlineSeqRef.current += 1;
    setOnlineLoading(false);
    setOnlineErr('');
    setOnlineNote('');
    setOnlineTitle('');
    setOnlineEngine('');
    setOnlineCandidates([]);
    setFindOpen(true);
  };

  /** 「看这部」：换片源 → 关找片面板 → 尝试播放（失败就停在播放器） */
  const playCatalogItem = (item: WatchCatalogItem) => {
    if (!isPlayableUrl(item.url)) {
      showToast('这部片源地址不对，换一部试试');
      return;
    }
    setCurrentItem(null);
    setCatalogItem(item);
    setFindOpen(false);
    playFromUrl(item.url.trim(), item.title, { itemId: item.id, description: item.description });
    showToast(`正在放映《${item.title}》`, 2200);
  };

  /** 「加入片单」：写 planned + 片源 url；同 title+url 已在片单 → 提示已在片单，不重复 */
  const addCatalogToList = (item: WatchCatalogItem) => {
    const store = useWatchListStore.getState();
    if (inWatchlist(store.items, item)) {
      showToast('这部已经在片单里了');
      return;
    }
    store.add({
      title: item.title,
      category: normalizeCategory(item.category),
      status: 'planned',
      note: `来自找片 · ${catalogSourceText(item)}`,
      source: 'manual',
      url: item.url,
    });
    showToast(`已加入片单：《${item.title}》`);
  };

  /* --------------------- 让 TA 联网找片源（M3+ · 2026-12-20） --------------------- */
  /** 点「让 TA 联网找片源」：把搜索框里的片名交给后端 Bing/百度搜索 + 可达性探测，回候选与中文说明 */
  const findOnline = async () => {
    const q = findQ.trim();
    if (!q) {
      setOnlineErr('先输入片名，再让 TA 联网找片源');
      showToast('先输入片名，再让 TA 联网找片源', 2600);
      return;
    }
    const seq = ++onlineSeqRef.current;
    setOnlineLoading(true);
    setOnlineErr('');
    setOnlineNote('');
    setOnlineTitle('');
    setOnlineEngine('');
    setOnlineCandidates([]);
    try {
      const res = await findWatchSource(q);
      if (seq !== onlineSeqRef.current) return;
      setOnlineCandidates(Array.isArray(res.candidates) ? res.candidates : []);
      setOnlineNote(res.note || '');
      setOnlineTitle(res.title || q);
      setOnlineEngine(res.engine || '');
    } catch (e) {
      if (seq !== onlineSeqRef.current) return;
      setOnlineErr(e instanceof Error ? e.message : '联网找片源没成功');
    } finally {
      if (seq === onlineSeqRef.current) setOnlineLoading(false);
    }
  };

  /** 候选里的内嵌直链：换片源 → 关找片面板 → 尝试播放（非直链不给播，让用户走「打开播放页」） */
  const playOnlineCandidate = (c: WatchSourceCandidate) => {
    if (!c.inline || !isInlineMediaUrl(c.url)) {
      showToast('这条不是内嵌直链，点「打开播放页」在新窗口看', 2800);
      return;
    }
    setCurrentItem(null);
    setCatalogItem(null);
    setFindOpen(false);
    playFromUrl(c.url.trim(), c.title, { description: `来自联网找片 · ${c.source}` });
    showToast(`正在放映《${c.title}》`, 2200);
  };

  /** 把联网找片候选加入片单：保留 url（直链/播放页）；同 url 或同名已在片单 → 不重复加 */
  const addOnlineCandidateToList = (c: WatchSourceCandidate) => {
    const store = useWatchListStore.getState();
    if (onlineInList(store.items, c)) {
      showToast('这部已经在片单里了');
      return;
    }
    store.add({
      title: c.title,
      category: normalizeCategory(`${onlineTitle} ${c.title}`),
      status: 'planned',
      note: `来自联网找片 · ${c.source}${c.inline ? '' : ' · 播放页'}`,
      source: 'manual',
      url: c.url,
    });
    showToast(`已加入片单：《${c.title}》`);
  };

  /* --------------------------- 横屏 / 全屏观看 --------------------------- */
  useEffect(() => {
    const onChange = () => setFs(document.fullscreenElement === screenBoxRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = async () => {
    const el = screenBoxRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      await el.requestFullscreen();
      // 横屏锁：桌面 / 部分浏览器不支持，锁不上就只做全屏，不报错
      const o = screen.orientation as (ScreenOrientation & { lock?: (t: string) => Promise<void> }) | undefined;
      try {
        await o?.lock?.('landscape');
      } catch {
        /* iOS Safari 不支持 lock，全屏本身已经够用 */
      }
    } catch {
      // iOS Safari 不让任意 div 进全屏（只有 <video> 有 webkitEnterFullscreen），
      // 那就退回播放器自带的全屏：一样横过来铺满，只是控件换成系统的
      const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
      if (v?.webkitEnterFullscreen && source) {
        try {
          v.webkitEnterFullscreen();
          return;
        } catch {
          /* 还是不行就走下面那句提示 */
        }
      }
      showToast('这台设备不允许全屏，可以手动把手机横过来', 3200);
    }
  };

  const cycleRate = () => {
    const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    setRate(next);
    broadcast({ rate: next });
  };

  const cycleQuality = () => setQuality(QUALITIES[(QUALITIES.indexOf(quality) + 1) % QUALITIES.length]);

  /* -------------------------------- 邀 TA -------------------------------- */
  const invite = async () => {
    const code = room || makeRoomCode();
    if (!room) {
      setRoom(code);
      setIsHost(true);
      const url = new URL(window.location.href);
      url.searchParams.set('room', code);
      window.history.replaceState({}, '', url.toString());
    }
    const link = `${window.location.origin}/watch?room=${code}`;
    // localhost 链接发给别的设备会指向 TA 自己的机器，必须提醒换成可互访的地址
    const isLoopback = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location.hostname);
    const hint = isLoopback ? '（跨设备请把 localhost 换成局域网 IP）' : '';
    try {
      await navigator.clipboard.writeText(link);
      showToast(`房间 ${code} · 链接已复制${hint}`, 4000);
    } catch {
      showToast(`房间 ${code} · 把 ${link} 发给 TA${hint}`, 4000);
    }
  };

  /* ------------------------------ 片源连接 ------------------------------ */
  const applySource = () => {
    const url = urlDraft.trim();
    if (!url) {
      setSource(null);
      writeSource(null);
      setDuration(0);
      setTime(0);
      setPlaying(false);
      setSourceOpen(false);
      showToast('已回到占位画面');
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      showToast('请填 http(s) 开头的视频直链');
      return;
    }
    const next: Source = { url, title: source?.title || '午夜场' };
    setSource(next);
    writeSource(next);
    setSourceOpen(false);
    showToast('片源已连接');
    if (isHost && room) {
      transportRef.current?.publish({ kind: 'source', room, sender: '', title: next.title });
    }
  };

  /* ------------------------ Esc：capture 阶段截住 ------------------------ */
  useEffect(() => {
    if (!sourceOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      setSourceOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [sourceOpen]);

  /* -------------------------------- 派生值 -------------------------------- */
  const pct = duration > 0 ? Math.min(100, (time / duration) * 100) : 0;
  const synced = !!room;
  /** 银幕下面写什么：片单标题优先，其次连进来的片源，都没有才叫「午夜场」 */
  const filmTitle = currentItem?.title ?? source?.title ?? '午夜场';
  const socialText = synced
    ? `和 TA 一起看 · 他看到 ${fmt(peerTime ?? time)} · 同步中`
    : '和 TA 一起看 · 点「邀 TA」创建放映厅';

  return (
    <div className="relative min-h-[var(--app-h)] w-full bg-watch-bg text-watch-fg">
      <div className="relative mx-auto flex min-h-[var(--app-h)] w-full max-w-[420px] flex-col px-[30px] pb-8 pt-[18px] lg:max-w-[900px] lg:flex-row lg:items-start lg:gap-8 lg:px-8 lg:pb-12">
        {/* 左列：播放器（移动端占满一列；桌面固定 400px，右侧是 TA 陪看侧栏） */}
        <div className="flex w-full flex-col lg:w-[400px] lg:shrink-0 lg:px-[30px]">
        {/* 顶栏：返回圆 / 居中标题 / 右上角片源连接 */}
        <header className="relative flex h-[34px] shrink-0 items-center justify-center">
          <button
            type="button"
            onClick={onBack}
            aria-label="返回聊天"
            className="rail-abs-back absolute left-0 top-0 flex h-[30px] w-[30px] items-center justify-center rounded-full bg-watch-return text-[20px] leading-none text-watch-played transition hover:bg-watch-capsule"
          >
            ‹
          </button>
          <h1 className="text-[13px] tracking-[0.12em] text-watch-fg">一起看</h1>
          <button
            type="button"
            onClick={() => {
              setUrlDraft(source?.url ?? '');
              setSourceOpen(true);
            }}
            aria-label="连接片源"
            title="连接片源"
            className="absolute right-0 top-0 flex h-[30px] w-[30px] items-center justify-center rounded-full bg-watch-return text-watch-played transition hover:bg-watch-capsule"
          >
            <Link2 className="h-[14px] w-[14px]" />
          </button>
        </header>

        {/* 银幕：有片源放 <video>，没片源显示占位画面。
            2026-11-16：整块就是全屏容器（`screenBoxRef`），点画面 = 播/暂停，
            右下角那个角标进全屏 + 锁横屏。 */}
        <div
          ref={screenBoxRef}
          data-testid="watch-screen"
          onClick={togglePlay}
          className={cn(
            'relative mt-[26px] flex h-[230px] w-full shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-watch-surface text-left',
            fs && 'mt-0 h-screen w-screen rounded-none bg-black',
          )}
        >
          {source && (
            <video
              ref={videoRef}
              src={source.url}
              className="absolute inset-0 h-full w-full object-contain"
              playsInline
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration;
                if (Number.isFinite(d) && d > 0) setDuration(d);
              }}
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                setTime(v.currentTime);
                const d = v.duration;
                // 剩余 <1s 也算看完：给陪看一个结束信号（每段只触发一次）
                if (Number.isFinite(d) && d > 0 && v.currentTime > 0 && d - v.currentTime < 1) signalEnd();
              }}
              onEnded={() => {
                setPlaying(false);
                signalEnd();
              }}
              onError={() => {
                setDuration(0);
                showToast('片源加载失败，请检查地址是否可直接播放', 4000);
              }}
            />
          )}
          {!source && (
            <>
              <span className="text-[18px] tracking-[0.08em] text-watch-fg">{filmTitle}</span>
              <span className="absolute bottom-[18px] left-0 w-full text-center text-[11px] text-watch-dim">
                还没有片源 · 点右上角那个链子填地址
              </span>
            </>
          )}
          {/* 银幕内时间（设计稿 y256，落在银幕下沿） */}
          <span className="absolute bottom-[8px] left-[14px] text-[11px] tabular-nums text-watch-meta">
            {fmt(time)} / {duration ? fmt(duration) : '--:--'}
          </span>
          {/* 全屏 / 横屏 */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void toggleFullscreen();
            }}
            aria-label={fs ? '退出全屏' : '全屏观看'}
            title={fs ? '退出全屏' : '全屏观看'}
            data-testid="watch-fullscreen"
            className="absolute bottom-[6px] right-[8px] flex h-[26px] w-[26px] items-center justify-center rounded-full bg-black/35 text-watch-played transition hover:bg-black/55"
          >
            {fs ? <Minimize2 className="h-[13px] w-[13px]" /> : <Maximize2 className="h-[13px] w-[13px]" />}
          </button>

          {/* 全屏时浮在画面上的控制条：不然横过来以后就没手可按了 */}
          {fs && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/80 to-transparent px-5 pb-5 pt-10"
            >
              <div className="relative h-[10px]">
                <div className="absolute inset-x-0 top-[3px] h-[4px] rounded-[2px] bg-white/25" />
                <div
                  className="absolute left-0 top-[3px] h-[4px] rounded-[2px] bg-watch-gold"
                  style={{ width: `${pct}%` }}
                />
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, Math.round(duration))}
                  step={1}
                  value={Math.min(time, Math.max(1, Math.round(duration)))}
                  onChange={(e) => seek(Number(e.target.value))}
                  disabled={!duration}
                  aria-label="播放进度"
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
                />
              </div>
              <div className="mt-2 flex items-center justify-between text-[11px] tabular-nums text-white/70">
                <span>{fmt(time)} / {duration ? fmt(duration) : '--:--'}</span>
                <span className="flex items-center gap-4">
                  <button type="button" onClick={() => seek(time - 15, false)} className="text-[12px] text-white/85">
                    -15
                  </button>
                  <button
                    type="button"
                    onClick={togglePlay}
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-watch-gold text-[12px] text-watch-bg"
                  >
                    {playing ? '暂停' : '▶'}
                  </button>
                  <button type="button" onClick={() => seek(time + 15, false)} className="text-[12px] text-white/85">
                    +15
                  </button>
                  <button type="button" onClick={() => void toggleFullscreen()} className="text-[12px] text-white/85">
                    退出全屏
                  </button>
                </span>
              </div>
            </div>
          )}
        </div>

        {/* 正在放映胶囊 + 找片入口 */}
        <div className="mt-[22px] flex shrink-0 items-center justify-between gap-2">
          <div className="flex h-[22px] w-[96px] items-center justify-center rounded-[11px] bg-watch-capsule text-[11px] text-watch-gold">
            正在放映
          </div>
          <button
            type="button"
            data-testid="watch-find"
            onClick={openFind}
            aria-label="找片"
            className="flex h-[28px] shrink-0 items-center gap-1.5 rounded-full bg-watch-gold px-3 text-[11px] font-medium text-[#2b1c0e] shadow-[0_6px_16px_-8px_rgba(0,0,0,0.8)] transition hover:brightness-105 active:scale-[0.97]"
          >
            <Search className="h-[13px] w-[13px]" /> 找片
          </button>
        </div>

        {/* 放映框底下只写名字（2026-11-16 用户定：不要那三行「画面内容」） */}
        <div className="mt-[12px] shrink-0">
          <p
            data-testid="watch-film-title"
            className="truncate text-[17px] leading-tight tracking-[0.02em] text-watch-fg"
          >
            {filmTitle}
          </p>
          <p className="mt-1.5 text-[11px] text-watch-dim">
            {currentItem
              ? `${currentItem.category === 'movie' ? '影视' : currentItem.category === 'anime' ? '动漫' : '演出'} · ${
                  currentItem.status === 'watched' ? '已经看过' : '准备看的'
                }`
              : catalogItem
                ? `找片 · ${catalogItem.category} · ${catalogSourceText(catalogItem)}`
              : source
                ? '已连接片源'
                : '片单里挑一部，或先连接片源'}
          </p>
        </div>

        {/* 进度条：只跟片源走 —— 没片源时不可拖，右边写 --:-- */}
        <div className={cn('relative mt-[22px] h-[10px] shrink-0', !duration && 'opacity-40')}>
          <div className="absolute left-[20px] right-[20px] top-[3px] h-[4px] rounded-[2px] bg-watch-track" />
          <div
            className="absolute left-[20px] top-[3px] h-[4px] rounded-[2px] bg-watch-played"
            style={{ width: `calc((100% - 40px) * ${pct / 100})` }}
          />
          <span
            className="absolute top-[0px] h-[10px] w-[10px] rounded-full bg-watch-dot shadow"
            style={{ left: `calc(20px + (100% - 40px) * ${pct / 100} - 5px)` }}
          />
          <input
            type="range"
            min={0}
            max={Math.max(1, Math.round(duration))}
            step={1}
            value={Math.min(time, Math.max(1, Math.round(duration)))}
            onChange={(e) => seek(Number(e.target.value))}
            disabled={!duration}
            aria-label="播放进度"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
          />
        </div>
        <div className="mt-[10px] flex shrink-0 justify-between text-[11px] tabular-nums text-watch-dim">
          <span>{fmt(time)}</span>
          <span>{duration ? fmt(duration) : '--:--'}</span>
        </div>

        {/* 播放控制：« / -15 / 大圆 / +15 / »（« » 现在切片单上/下一部） */}
        <div className="mt-[24px] flex h-[64px] shrink-0 items-center justify-between">
          <button type="button" onClick={() => pickSibling(-1)} aria-label="上一部" className="w-[40px] text-[18px] text-watch-meta">
            «
          </button>
          <button type="button" onClick={() => seek(time - 15, false)} aria-label="后退15秒" className="w-[44px] text-[13px] text-watch-meta">
            -15
          </button>
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? '暂停' : '播放'}
            className="flex h-[64px] w-[64px] items-center justify-center rounded-full bg-watch-gold text-watch-bg shadow-lg transition hover:brightness-110"
          >
            {playing ? <span className="text-[13px]">暂停</span> : <span className="ml-[3px] text-[15px]">▶</span>}
          </button>
          <button type="button" onClick={() => seek(time + 15, false)} aria-label="前进15秒" className="w-[44px] text-[13px] text-watch-meta">
            +15
          </button>
          <button type="button" onClick={() => pickSibling(1)} aria-label="下一部" className="w-[40px] text-[18px] text-watch-meta">
            »
          </button>
        </div>

        {/* 片单：直接铺在播放界面里（2026-11-16 融合），点一张就挂到银幕上 */}
        <div className="mt-[26px]">
          <WatchListStrip
            currentId={currentItem?.id ?? null}
            onPick={pickItem}
            onManage={onOpenList}
          />
        </div>

        {/* 四胶囊 */}
        <div className="mt-[24px] flex shrink-0 items-center justify-between gap-[6px]">
          <button
            type="button"
            onClick={cycleRate}
            className="h-[30px] flex-1 rounded-[15px] bg-watch-capsule text-[11px] text-watch-played"
          >
            {rate.toFixed(2).replace(/\.00$/, '.0')}× 倍速
          </button>
          <button
            type="button"
            onClick={cycleQuality}
            className="h-[30px] flex-1 rounded-[15px] bg-watch-capsule text-[11px] text-watch-played"
          >
            画质 · {quality}
          </button>
          <button
            type="button"
            onClick={() => (synced ? showToast(`房间 ${room} · ${isHost ? '你是房主' : '跟随 TA 中'}`) : invite())}
            className="h-[30px] flex-1 rounded-[15px] bg-watch-capsule text-[11px] text-watch-played"
          >
            {synced ? '同步中' : '未同步'}
          </button>
          <button
            type="button"
            onClick={invite}
            className="h-[30px] flex-1 rounded-[15px] bg-watch-capsule text-[11px] text-watch-played"
          >
            邀 TA
          </button>
        </div>

        {/* 社交条 */}
        <div className="mb-2 mt-[18px] flex h-[36px] shrink-0 items-center justify-center rounded-[18px] bg-watch-capsule px-3 text-[11px] text-watch-gold">
          <span className="truncate">{socialText}</span>
        </div>
        </div>

        {/* 右列 / 播放器下方：TA 陪看（移动端可折叠；桌面是侧栏） */}
        <aside className="mt-8 w-full lg:sticky lg:top-5 lg:mt-[54px] lg:w-[340px] lg:shrink-0 lg:self-start">
          <WatchCompanionPanel
            sessionKey={companionSessionKey}
            title={companionTitle}
            itemId={companionItemId}
            description={companionDescription}
            active={companionActive}
            playing={playing}
            endTick={endTick}
            getTimeSec={getTimeSec}
            currentItem={currentItem}
            catalogItem={catalogItem}
            sourceUrl={source?.url ?? null}
            onToast={showToast}
          />
        </aside>
      </div>

      {/* toast */}
      {toast && (
        <div className="pointer-events-none fixed left-1/2 top-[76px] z-[1500] -translate-x-1/2 rounded-full bg-watch-capsule px-4 py-2 text-[12px] text-watch-fg shadow-lg">
          {toast}
        </div>
      )}

      {/* 找片：整屏纯色不透明浮层（与片单浮层同一套页面底；不用半透明遮罩） */}
      {findOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[1250] overflow-y-auto bg-page-bg text-foreground"
            role="dialog"
            aria-modal="true"
            aria-label="找片"
          >
            <div className="page-topbar sticky top-0 z-10 flex items-center justify-between border-b px-4 py-3">
              <span className="text-[12px] tracking-[0.2em]">找片</span>
              <button
                type="button"
                onClick={() => setFindOpen(false)}
                className="flex items-center gap-1 rounded-full bg-surface-2 px-3 py-[6px] text-[12px] text-foreground"
              >
                <X className="h-[13px] w-[13px]" /> 退出找片
              </button>
            </div>

            <div className="mx-auto w-full max-w-md px-4 pb-12 pt-4">
              {/* 搜索框：250ms 防抖；回车立刻查 */}
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  data-testid="watch-search"
                  value={findQ}
                  onChange={(e) => setFindQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      // 取消还在等的防抖，避免回车后 250ms 再重复查一次
                      if (findTimerRef.current !== undefined) {
                        window.clearTimeout(findTimerRef.current);
                        findTimerRef.current = undefined;
                      }
                      void loadCatalog(findQ, findCat);
                    }
                  }}
                  placeholder="搜片名、类型、氛围…"
                  aria-label="搜片"
                  autoComplete="off"
                  className="h-[42px] w-full rounded-xl border border-border bg-surface-2 pl-9 pr-9 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-gold/50"
                />
                {findLoading && (
                  <Loader2 className="absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
                )}
              </div>

              {/* 让 TA 联网找片源：片库搜不到时，让 char 上网搜片名、抽直链/播放页并逐个测可达 */}
              <button
                type="button"
                data-testid="watch-find-online"
                onClick={() => void findOnline()}
                disabled={onlineLoading}
                className="mt-2.5 flex h-[38px] w-full items-center justify-center gap-1.5 rounded-xl bg-gold/15 text-[12px] font-medium text-gold ring-1 ring-gold/35 transition hover:bg-gold/20 active:scale-[0.99] disabled:opacity-60"
              >
                {onlineLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Globe className="h-3.5 w-3.5" />}
                {onlineLoading ? 'TA 正在联网找片源…' : '让 TA 联网找片源'}
              </button>

              {/* 分类 chips：按目录里出现过的中文分类动态生成 */}
              <div className="mt-3 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  data-testid="watch-cat"
                  data-cat=""
                  onClick={() => setFindCat('')}
                  aria-pressed={findCat === ''}
                  className={cn(
                    'rounded-full px-3 py-1 text-[11px] transition',
                    findCat === ''
                      ? 'bg-gold/15 font-medium text-gold ring-1 ring-gold/40'
                      : 'bg-surface-2 text-muted-foreground hover:bg-surface-3',
                  )}
                >
                  全部
                </button>
                {findCats.map((c) => (
                  <button
                    key={c}
                    type="button"
                    data-testid="watch-cat"
                    data-cat={c}
                    onClick={() => setFindCat(c)}
                    aria-pressed={findCat === c}
                    className={cn(
                      'rounded-full px-3 py-1 text-[11px] transition',
                      findCat === c
                        ? 'bg-gold/15 font-medium text-gold ring-1 ring-gold/40'
                        : 'bg-surface-2 text-muted-foreground hover:bg-surface-3',
                    )}
                  >
                    {c}
                  </button>
                ))}
              </div>

              {/* 结果：错误 / 加载 / 空 / 列表 */}
              {/* 让 TA 联网找片源：加载 / 错误 / 说明 + 候选卡片（直链可播，播放页新窗口打开，均可加入片单） */}
              {onlineLoading && (
                <div
                  data-testid="watch-find-online-loading"
                  className="mt-3 flex items-center gap-2 rounded-[14px] border border-border bg-card px-3 py-2.5 text-[11.5px] text-muted-foreground"
                >
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                  TA 正在联网找片源、逐个测能不能播…（最多十几秒）
                </div>
              )}
              {!onlineLoading && onlineErr && (
                <div
                  data-testid="watch-find-online-err"
                  role="alert"
                  className="mt-3 rounded-[14px] border border-border bg-card px-3 py-2.5 text-[11.5px] text-foreground"
                >
                  <p>联网找片源没成功：{onlineErr}</p>
                  <p className="mt-1 text-muted-foreground">稍后再点一次，或者直接用上面的片库搜索。</p>
                </div>
              )}
              {!onlineLoading && !onlineErr && onlineNote && (
                <div className="mt-3 rounded-[16px] border border-gold/30 bg-card p-3" data-testid="watch-find-online-results">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                    <p className="text-[11px] tracking-[0.14em] text-gold">
                      TA 联网找片{onlineTitle ? ` · 《${onlineTitle}》` : ''}
                    </p>
                    <span className="text-[10px] text-muted-foreground">
                      {onlineEngine === 'none'
                        ? '联网搜索不可用 · 仅内置片库'
                        : onlineCandidates.length > 0
                          ? `已实测可达 ${onlineCandidates.length} 条`
                          : '没找到能播的片源'}
                    </span>
                  </div>
                  <p
                    data-testid="watch-find-online-note"
                    className="mt-1.5 break-words text-[12px] leading-relaxed text-foreground"
                  >
                    {onlineNote}
                  </p>
                  {onlineCandidates.length > 0 && (
                    <ul className="mt-2.5 space-y-2.5">
                      {onlineCandidates.map((c, i) => {
                        const inList = onlineInList(listItems, c);
                        const playable = c.inline && isInlineMediaUrl(c.url);
                        return (
                          <li
                            key={`${c.url}-${i}`}
                            data-testid="watch-find-candidate"
                            data-kind={c.kind}
                            data-source={c.source}
                            className="rounded-[12px] border border-border bg-surface-2/60 p-2.5"
                          >
                            <p className="break-words text-[12.5px] font-medium leading-snug text-foreground">{c.title}</p>
                            <div className="mt-1 flex flex-wrap items-center gap-1">
                              <span className="rounded-full bg-gold/15 px-2 py-[1px] text-[10px] text-gold">{c.source}</span>
                              <span className="rounded-full bg-surface-2 px-2 py-[1px] text-[10px] text-muted-foreground">
                                {ONLINE_KIND_LABEL[c.kind] ?? '播放链接'} · 已测可达
                              </span>
                              <span className="rounded-full bg-surface-2 px-2 py-[1px] text-[10px] text-muted-foreground">
                                {playable ? '可在这里直接播' : '新窗口打开播放页'}
                              </span>
                            </div>
                            <p className="mt-1.5 truncate text-[10px] text-muted-foreground" title={c.url}>
                              {c.url}
                            </p>
                            <div className="mt-2 flex gap-2">
                              {playable ? (
                                <button
                                  type="button"
                                  data-testid="watch-find-play"
                                  onClick={() => playOnlineCandidate(c)}
                                  className="flex h-[34px] flex-1 items-center justify-center gap-1.5 rounded-[10px] bg-gold text-[12px] font-medium text-gold-on transition hover:brightness-105 active:scale-[0.98]"
                                >
                                  <Play className="h-3.5 w-3.5" /> 播放
                                </button>
                              ) : (
                                <a
                                  data-testid="watch-find-open"
                                  href={c.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="flex h-[34px] flex-1 items-center justify-center gap-1.5 rounded-[10px] bg-surface-2 text-[12px] text-foreground ring-1 ring-border transition hover:bg-surface-3 active:scale-[0.98]"
                                >
                                  <Link2 className="h-3.5 w-3.5" /> {c.kind === 'page' ? '打开播放页' : '打开链接'}
                                </a>
                              )}
                              <button
                                type="button"
                                data-testid="watch-find-add"
                                onClick={() => addOnlineCandidateToList(c)}
                                className={cn(
                                  'flex h-[34px] flex-1 items-center justify-center gap-1.5 rounded-[10px] text-[12px] transition active:scale-[0.98]',
                                  inList
                                    ? 'bg-surface-2 text-muted-foreground ring-1 ring-border'
                                    : 'bg-surface-2 text-foreground ring-1 ring-border hover:bg-surface-3',
                                )}
                              >
                                {inList ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                                {inList ? '已在片单' : '加入片单'}
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}

              {findErr ? (
                <div className="mt-8 rounded-[16px] border border-border bg-card p-5 text-center" role="alert">
                  <p className="text-[12px] text-foreground">片库暂时翻不开</p>
                  <p className="mt-1 break-words text-[11px] text-muted-foreground">{findErr}</p>
                  <button
                    type="button"
                    data-testid="watch-catalog-retry"
                    onClick={() => void loadCatalog(findQ, findCat)}
                    className="mx-auto mt-3 flex items-center gap-1.5 rounded-full bg-surface-2 px-4 py-1.5 text-[12px] text-foreground transition hover:bg-surface-3"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> 再翻一次
                  </button>
                </div>
              ) : findLoading && findItems.length === 0 ? (
                <div className="mt-10 flex flex-col items-center gap-2 text-muted-foreground">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <p className="text-[12px]">正在翻片库…</p>
                </div>
              ) : findItems.length === 0 ? (
                <div className="mt-8 rounded-[16px] border border-dashed border-border p-6 text-center">
                  <p className="text-[13px] text-foreground">内置片库没找到这部</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {onlineCandidates.length > 0 || onlineNote
                      ? '看看上面 TA 联网找的结果；换个词再搜搜片库也行。'
                      : '换个词试试，或者点「全部」看看片库里有什么；也可以点上面的「让 TA 联网找片源」。'}
                  </p>
                </div>
              ) : (
                <>
                  <p className="mt-4 text-[10px] tracking-[0.18em] text-muted-foreground">
                    共 {Math.max(findTotal, findItems.length)} 部 · 都是可直链播放的合法免费片源
                  </p>
                  <ul className="mt-2 space-y-3">
                    {findItems.map((it) => {
                      const inList = inWatchlist(listItems, it);
                      const dur = fmtDuration(it.durationSec);
                      return (
                        <li key={it.id} className="rounded-[16px] border border-border bg-card p-3">
                          <div className="flex gap-3">
                            <div className="flex h-[66px] w-[48px] shrink-0 items-center justify-center rounded-[8px] bg-surface-2 text-[26px] ring-1 ring-border">
                              {it.posterEmoji || '🎬'}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                <p className="break-words text-[14px] font-medium leading-snug text-foreground">{it.title}</p>
                                {it.titleEn && <span className="text-[10px] text-muted-foreground">{it.titleEn}</span>}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1">
                                <span className="rounded-full bg-gold/15 px-2 py-[1px] text-[10px] text-gold">{it.category}</span>
                                {dur && (
                                  <span className="rounded-full bg-surface-2 px-2 py-[1px] text-[10px] text-muted-foreground">
                                    时长 {dur}
                                  </span>
                                )}
                                <span className="rounded-full bg-surface-2 px-2 py-[1px] text-[10px] text-muted-foreground">
                                  {it.license || '免费片源'}
                                </span>
                              </div>
                            </div>
                          </div>
                          <p className="mt-2 break-words text-[11.5px] leading-relaxed text-muted-foreground">{it.description}</p>
                          <p className="mt-1.5 truncate text-[10px] text-muted-foreground" title={catalogSourceText(it)}>
                            来源：{it.credit || it.license || '免费片源'}
                          </p>
                          <div className="mt-2.5 flex gap-2">
                            <button
                              type="button"
                              data-testid="watch-catalog-play"
                              onClick={() => playCatalogItem(it)}
                              className="flex h-[36px] flex-1 items-center justify-center gap-1.5 rounded-[10px] bg-gold text-[12px] font-medium text-gold-on transition hover:brightness-105 active:scale-[0.98]"
                            >
                              <Play className="h-3.5 w-3.5" /> 看这部
                            </button>
                            <button
                              type="button"
                              data-testid="watch-catalog-add"
                              onClick={() => addCatalogToList(it)}
                              className={cn(
                                'flex h-[36px] flex-1 items-center justify-center gap-1.5 rounded-[10px] text-[12px] transition active:scale-[0.98]',
                                inList
                                  ? 'bg-surface-2 text-muted-foreground ring-1 ring-border'
                                  : 'bg-surface-2 text-foreground ring-1 ring-border hover:bg-surface-3',
                              )}
                            >
                              {inList ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                              {inList ? '已在片单' : '加入片单'}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          </div>,
          document.body,
        )}

      {/* 片源连接：整屏纯色不透明浮层 */}
      {sourceOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[1300] flex items-center justify-center bg-watch-bg px-6 py-10 text-watch-fg"
            role="dialog"
            aria-modal="true"
            aria-label="连接片源"
          >
            <div className="w-full max-w-[420px]">
              <div className="flex items-center justify-between">
                <h2 className="text-[16px]">连接片源</h2>
                <button
                  type="button"
                  onClick={() => setSourceOpen(false)}
                  className="flex items-center gap-1 rounded-full bg-watch-capsule px-3 py-[6px] text-[12px] text-watch-fg"
                >
                  <X className="h-[13px] w-[13px]" /> 退出
                </button>
              </div>

              <p className="mt-5 text-[12px] leading-6 text-watch-meta">
                填入<strong className="text-watch-fg">你有权使用</strong>的视频直链：自己服务器 / NAS / 云存储上的
                .mp4、.webm、.m3u8，或平台提供的合法播放地址。填好后两端用同一个地址即可；同步的是进度，不是片源本身。
              </p>

              <div className="mt-6 rounded-[12px] bg-watch-surface p-4">
                <p className="text-[11px] text-watch-dim">当前片源</p>
                <p className="mt-1 truncate text-[12px] text-watch-fg">
                  {source ? source.url : '占位画面（未连接）'}
                </p>
              </div>

              <input
                value={urlDraft}
                onChange={(e) => setUrlDraft(e.target.value)}
                placeholder="https://你的域名/videos/影片.mp4"
                className="mt-4 h-[42px] w-full rounded-[10px] bg-watch-surface px-3 text-[12px] text-watch-fg outline-none placeholder:text-watch-dim"
              />
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={applySource}
                  className="flex h-[38px] flex-1 items-center justify-center gap-1 rounded-[10px] bg-watch-gold text-[12px] text-watch-bg"
                >
                  <Copy className="h-[13px] w-[13px]" />
                  应用片源
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSource(null);
                    writeSource(null);
                    setUrlDraft('');
                    showToast('已回到占位画面');
                  }}
                  className="h-[38px] rounded-[10px] bg-watch-capsule px-4 text-[12px] text-watch-played"
                >
                  清除
                </button>
              </div>

              <p className="mt-6 text-[11px] leading-5 text-watch-dim">
                ⚠️ 请勿填入盗版影视站地址（侵权且防盗链会导致播放不稳定）。DRM 加密流（Widevine / FairPlay）需要专用播放器与密钥服务，
                不能直接填进这里。
              </p>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

export default WatchPlayer;
