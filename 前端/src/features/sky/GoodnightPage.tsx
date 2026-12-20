import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBack } from '@/lib/navigateBack';
import {
  ArrowLeft,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Repeat,
  Shuffle,
  Volume2,
  Plus,
  ChevronRight,
  Radio,
} from 'lucide-react';
import { useWakeLock } from '@/lib/useWakeLock';
import { cn } from '@/lib/utils';
import { listSleepAudio, uploadSleepAudio, deleteSleepAudio, type SleepAudioDTO } from '@/lib/api/sleepAudio';
import {
  fetchRadioTurn,
  fetchRadioTts,
  saveRadioEpisodeTurn,
  type RadioChannel,
  type RadioSegment,
} from '@/lib/api/radio';
import { useGoodnightStore } from '@/stores/goodnightStore';
import { useStationStore } from '@/stores/stationStore';

/**
 * goodnight · 电台改版 · Apple Music 现在播放式（2026-11-11）
 *
 * 设计稿：goodnight `8:1`「电台改版设计」（截图核对：goodnight · 电台改版 · Apple Music 式）。
 * 双主题：深色纯黑 #0E0F11 / 浅色纯白，颜色走主题 token 随 App 切换。
 *
 * 关键改动（对照旧 MIDNIGHT FM 收音机 UI）：
 *  - 封面不放图，是「他的话」——电台播他的声音，封面用一句他的话（默认「今晚也，慢慢睡吧」）
 *  - 台名在他播出时写好：用户先在输入框告诉「今天想听什么」，点播放(他开始播出)时台名自动定为该请求；不再有手动「AI 起名」
 *  - 「今天想听什么」是共享状态(goodnightStore)：在 chat 长按自己的消息「设为今晚电台想听的」也会写入，点进 goodnight 即是其内容
 *  - 直播期间改话题：循环每轮读最新 request，变了就清空历史、重设台名并重新调频（topic 透传后端，将来按话题生成）
 *  - 环境声·可叠加：雨 / 炉火 / 风 三条横推子，展开即纯净播放器
 *  - 回放可拖动·直播锁进度：往期录音是真实音频，进度可拖；直播(他的话)锁进度
 *  - 往期录音·可反复听：列出过往录制，点开即回放
 *
 * 音频引擎（环境声 Web Audio + Web Speech TTS）原样移植旧实现，功能不丢。
 */

/* ── 环境声类型 ───────────────────────────────────────── */
type LayerKind = 'rain' | 'fire' | 'wind';
/** 心跳只给枕话台垫底，不进混音台（本期未启用，保留引擎兼容） */
type BedKind = 'heart';
type AmbientKind = LayerKind | BedKind;

const GN_ACCENT = 'var(--cal-accent)'; // 跟随北欧中性主题：浅色墨黑 / 深色近白

/**
 * 1 帧静音 WAV：startLive 的用户手势里先播它一下，把隐藏 audio 的自动播放「解锁」，
 * 后面异步拿到的服务端 TTS 才不会被浏览器的自动播放策略拦。
 */
const SILENT_WAV = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';

/**
 * 取主聊当前用的站子 / 模型（与 ChatPage 同一套 localStorage 偏好：bb-station-id / bb-model）。
 * 站子被删时和主聊一致回退到第一个启用站；拿不到（没配过站子 / 列表还没加载）就返回空对象，
 * 调用方只传 topic，让后端用默认配置。
 */
function resolveRadioStationModel(): { stationId?: string; model?: string } {
  const list = useStationStore.getState().stations;
  if (!list.length) return {};
  let sid: string | null = null;
  let mdl: string | null = null;
  try {
    sid = localStorage.getItem('bb-station-id');
    mdl = localStorage.getItem('bb-model');
  } catch {
    /* ignore */
  }
  let st = sid ? list.find((s) => s.id === sid) ?? null : null;
  if (sid && !st) {
    st = list.find((s) => s.enabled) ?? null;
    mdl = st?.models[0] ?? null;
  }
  if (!st) return {};
  if (!mdl || !st.models.includes(mdl)) mdl = st.models[0] ?? null;
  return { stationId: st.id, ...(mdl ? { model: mdl } : {}) };
}

function formatTime(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return '--:--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** 生成一段可无缝循环的环境声（2~4 秒）。只有雨 / 壁炉 / 风 / 心跳。 */
function makeAmbientBuffer(ctx: AudioContext, kind: AmbientKind): AudioBuffer {
  const seconds = kind === 'heart' ? 4 : 3;
  const len = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buffer.getChannelData(0);

  if (kind === 'rain' || kind === 'fire' || kind === 'wind') {
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      let v = last * 3.2;
      if (kind === 'rain') {
        v = v * 0.5 + white * 0.1;
        if (Math.random() < 0.0022) v += (Math.random() * 2 - 1) * 0.7;
      } else if (kind === 'fire') {
        v *= 0.42;
        const density = 0.0035 + 0.002 * Math.sin((i / len) * Math.PI * 2);
        if (Math.random() < density) v += (Math.random() * 2 - 1) * (0.55 + Math.random() * 0.5);
      } else {
        const gust =
          0.34 + 0.2 * Math.sin((i / len) * Math.PI * 2) + 0.1 * Math.sin((i / len) * Math.PI * 6.5);
        v *= Math.max(0.12, gust);
      }
      data[i] = v;
    }
    return loopSmooth(buffer);
  }

  let bed = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    bed = (bed + 0.02 * white) / 1.02;
    data[i] = bed * 0.35;
  }
  const thump = (start: number, gain: number) => {
    const s = Math.floor(start * ctx.sampleRate);
    const dur = Math.floor(0.16 * ctx.sampleRate);
    for (let i = 0; i < dur && s + i < len; i++) {
      const t = i / ctx.sampleRate;
      data[s + i] += Math.sin(2 * Math.PI * 52 * t) * Math.exp(-t * 26) * gain;
    }
  };
  for (let t = 0; t < seconds; t += 1.1) {
    thump(t, 0.55);
    thump(t + 0.28, 0.35);
  }
  return buffer;
}

/** 把缓冲首尾做交叉淡化，循环接缝不「咔」。 */
function loopSmooth(buffer: AudioBuffer): AudioBuffer {
  const data = buffer.getChannelData(0);
  const n = data.length;
  const fade = Math.min(Math.floor(n * 0.08), 4096);
  const tail = data.slice(n - fade);
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    data[i] = data[i] * t + tail[i] * (1 - t);
  }
  return buffer;
}

export function GoodnightPage() {
  const goBack = useBack();

  /* ── 模式：直播(他的话) / 回放(往期录音) ──────────────── */
  const [mode, setMode] = useState<'live' | 'replay'>('live');

  /* ── 直播(他的话) ───────────────────────────────────── */
  const [playing, setPlaying] = useState(false);
  const [line, setLine] = useState('');
  const [status, setStatus] = useState('');
  const [showName, setShowName] = useState('深夜电台');
  /** 模型失败原因（仅 `source==='local'` 且带 error 时）：显示在状态行下方 + 「重试」 */
  const [modelError, setModelError] = useState<string | null>(null);
  /** 服务端 TTS 与浏览器语音都不可用时的「一次性提示」 */
  const [voiceHint, setVoiceHint] = useState('');
  /** 服务端 TTS 失败但还能退回浏览器朗读 / 只能看文字时的明确提示（M24：不再静默吞掉 503） */
  const [ttsNotice, setTtsNotice] = useState('');
  /** 今晚想听什么：与 chat 共用同一份状态（goodnightStore），单一数据源 */
  const request = useGoodnightStore((s) => s.request);
  const setRequest = useGoodnightStore((s) => s.setRequest);

  /* ── 环境声 ─────────────────────────────────────────── */
  const [levels, setLevels] = useState<Record<LayerKind, number>>({ rain: 0, fire: 0, wind: 0 });
  const [ambientVolume, setAmbientVolume] = useState(0.18);
  const [voiceVolume] = useState(0.9);
  const [sleepTimerEnd, setSleepTimerEnd] = useState<number | null>(null);
  const [sleepLeft, setSleepLeft] = useState(0);

  /* ── 往期录音（保留原上传音频功能） ──────────────────── */
  const [items, setItems] = useState<SleepAudioDTO[]>([]);
  const [uploading, setUploading] = useState(false);
  const [replayId, setReplayId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [repeat, setRepeat] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  /* ── 加载 ───────────────────────────────────────────── */
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /* ── 音频引擎 refs ──────────────────────────────────── */
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const layersRef = useRef<Partial<Record<LayerKind, { src: AudioBufferSourceNode; gain: GainNode }>>>({});
  const bedRef = useRef<{ src: AudioBufferSourceNode; gain: GainNode } | null>(null);
  const buffersRef = useRef<Partial<Record<AmbientKind, AudioBuffer>>>({});
  const levelsRef = useRef(levels);
  const tokenRef = useRef(0);
  const lastLineRef = useRef('');
  /** 隐藏 audio：播服务端 TTS 的人声（与回放用的 audioRef 分开，互不影响） */
  const liveAudioRef = useRef<HTMLAudioElement | null>(null);
  /** 当前这句 live TTS 的结束回调（停止/切台/重试时用来立刻结束等待，避免干等 30s 兜底） */
  const liveAudioFinishRef = useRef<((ok: boolean) => void) | null>(null);
  /** 直播每轮的「回合号」：重试时 +1，让正在念的存稿 / 等 TTS 的这轮提前收尾、立刻进下一轮 */
  const abortTurnRef = useRef(0);
  /** 循环在 2.2s 间隔里等待时的唤醒函数：重试 / 停止 / 切台时立刻打断 sleep */
  const retryRef = useRef<(() => void) | null>(null);
  /** 本场直播的往期 episodeId（'re' + 开播时间）；切话题 / 重新开播换新的 */
  const episodeIdRef = useRef('');
  /** 语音回退提示只弹一次 */
  const voiceHintRef = useRef(false);

  const playingRef = useRef(false);
  const modeRef = useRef(mode);
  const ambientVolumeRef = useRef(ambientVolume);
  const voiceVolumeRef = useRef(voiceVolume);
  const channelRef = useRef<RadioChannel | null>(null);
  playingRef.current = playing;
  modeRef.current = mode;
  ambientVolumeRef.current = ambientVolume;
  voiceVolumeRef.current = voiceVolume;
  levelsRef.current = levels;

  const hasAmbient = levels.rain > 0 || levels.fire > 0 || levels.wind > 0;
  useWakeLock(playing || hasAmbient);

  /* ── 加载往期录音 ───────────────────────────────────── */
  const load = useCallback(async () => {
    setLoading(true);
    const [audioRes] = await Promise.allSettled([listSleepAudio()]);
    if (audioRes.status === 'fulfilled') setItems(audioRes.value);
    setLoading(false);
  }, []);

  /** 静默刷新往期列表（自动存成功后用：不闪「加载中」、不清空现有列表） */
  const refreshItems = useCallback(async () => {
    try {
      setItems(await listSleepAudio());
    } catch {
      /* 刷新失败不打扰：下一轮/下次进入会再拉 */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 站子列表：App 启动时一般已经拉过（App.tsx）；没拉过（直接深链进电台）就补一次；
  // 拿不到站子时 resolveRadioStationModel 返回空对象，只传 topic 给后端。
  useEffect(() => {
    if (!useStationStore.getState().loaded) void useStationStore.getState().load();
  }, []);

  /* ── Web Audio：环境声 ──────────────────────────────── */
  function getCtx(): AudioContext {
    if (!audioCtxRef.current) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctor();
      const gain = ctx.createGain();
      gain.gain.value = ambientVolumeRef.current * 0.8;
      gain.connect(ctx.destination);
      gainRef.current = gain;
      audioCtxRef.current = ctx;
    }
    return audioCtxRef.current;
  }

  const bufferFor = useCallback((ctx: AudioContext, kind: AmbientKind): AudioBuffer => {
    let buf = buffersRef.current[kind];
    if (!buf) {
      buf = makeAmbientBuffer(ctx, kind);
      buffersRef.current[kind] = buf;
    }
    return buf;
  }, []);

  const applyLevel = useCallback(
    (kind: LayerKind, v: number) => {
      const ctx = getCtx();
      if (ctx.state === 'suspended') void ctx.resume();
      const cur = layersRef.current[kind];
      if (v <= 0.005) {
        if (cur) {
          try {
            cur.src.stop();
          } catch {
            /* already stopped */
          }
          cur.src.disconnect();
          cur.gain.disconnect();
          delete layersRef.current[kind];
        }
        return;
      }
      if (!cur) {
        const src = ctx.createBufferSource();
        src.buffer = bufferFor(ctx, kind);
        src.loop = true;
        const g = ctx.createGain();
        g.gain.value = 0;
        src.connect(g);
        g.connect(gainRef.current!);
        src.start();
        g.gain.setTargetAtTime(v, ctx.currentTime, 0.12);
        layersRef.current[kind] = { src, gain: g };
      } else {
        cur.gain.gain.setTargetAtTime(v, ctx.currentTime, 0.06);
      }
    },
    [bufferFor],
  );

  const setLevel = useCallback(
    (kind: LayerKind, v: number) => {
      setLevels((prev) => (prev[kind] === v ? prev : { ...prev, [kind]: v }));
      applyLevel(kind, v);
    },
    [applyLevel],
  );

  /** 只留一条轨（切台默认垫底）：其余推到 0 */
  const soloLayer = useCallback(
    (kind: LayerKind, v = 0.55) => {
      (['rain', 'fire', 'wind'] as LayerKind[]).forEach((k) => {
        const next = k === kind ? v : 0;
        if (levelsRef.current[k] !== next) applyLevel(k, next);
      });
      setLevels({ rain: 0, fire: 0, wind: 0, [kind]: v } as Record<LayerKind, number>);
    },
    [applyLevel],
  );

  // 音量实时调节：环境声走总线 gain（再乘 0.8 压低底噪），回放音频跟随
  useEffect(() => {
    if (gainRef.current) gainRef.current.gain.value = ambientVolume * 0.8;
    if (audioRef.current) audioRef.current.volume = ambientVolume;
    // 音量滑杆同时作用于直播的人声（服务端 TTS 隐藏 audio）
    if (liveAudioRef.current) liveAudioRef.current.volume = Math.min(1, Math.max(0, ambientVolume));
  }, [ambientVolume]);

  /* ── TTS：Web Speech ───────────────────────────────── */
  function pickVoice(): SpeechSynthesisVoice | undefined {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return undefined;
    const voices = window.speechSynthesis.getVoices();
    return (
      voices.find((v) => /zh[-_]?CN/i.test(v.lang) && /Yunxi|Xiaoxiao|Ting|Huihui|Female/i.test(v.name)) ??
      voices.find((v) => /zh/i.test(v.lang)) ??
      undefined
    );
  }

  function speakText(
    text: string,
    opts: { rate?: number; pitch?: number; volume?: number } = {},
  ): Promise<void> {
    const clean = text.trim();
    if (!clean) return Promise.resolve();
    lastLineRef.current = clean;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return new Promise<void>((r) => window.setTimeout(() => r(), Math.min(6000, Math.max(1200, clean.length * 160))));
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const u = new SpeechSynthesisUtterance(clean);
      const voice = pickVoice();
      if (voice) u.voice = voice;
      u.lang = 'zh-CN';
      u.rate = opts.rate ?? 0.9;
      u.pitch = opts.pitch ?? 0.92;
      u.volume = Math.min(1, Math.max(0, opts.volume ?? voiceVolumeRef.current));
      const fallback = window.setTimeout(done, Math.min(20_000, Math.max(2500, clean.length * 230)));
      u.onend = () => {
        window.clearTimeout(fallback);
        done();
      };
      u.onerror = () => {
        window.clearTimeout(fallback);
        done();
      };
      window.speechSynthesis.speak(u);
    });
  }

  /**
   * 停掉隐藏 audio 的 live TTS：pause + 清 src，并立刻结束「等 ended」的等待。
   * 所有停止 / 切台 / 重试 / 卸载路径都要过这里（与 token 校验一起防串音）。
   */
  function stopLiveAudio() {
    liveAudioFinishRef.current?.(false);
    const a = liveAudioRef.current;
    if (!a) return;
    try {
      a.pause();
      a.onended = null;
      a.onerror = null;
      a.onloadedmetadata = null;
      a.removeAttribute('src');
      a.load();
    } catch {
      /* noop */
    }
  }

  /**
   * 播服务端 TTS 的音频（隐藏 audio；wav 或 mp3 都行，M24 起 Linux VPS 走 Edge TTS 的 mp3）：
   * - volume 跟随「音量」滑杆（ambientVolumeRef；滑杆拖动时由 effect 实时同步）；
   * - 等 ended；拿到 metadata 后按真实时长 +5s 重设兜底（无 metadata 时 30s），避免长 mp3 被 30s 定时器截断；
   * - 返回 true=播完（或被兜底结束），false=播放失败 / 被 stopLiveAudio 打断（调用方据此退回浏览器语音或收手）。
   */
  function playLiveAudio(url: string): Promise<boolean> {
    const a = liveAudioRef.current;
    if (!a) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer = 0;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (liveAudioFinishRef.current === finish) liveAudioFinishRef.current = null;
        a.onloadedmetadata = null;
        resolve(ok);
      };
      liveAudioFinishRef.current = finish;
      a.onended = () => {
        a.onended = null;
        a.onerror = null;
        finish(true);
      };
      a.onerror = () => {
        a.onended = null;
        a.onerror = null;
        finish(false);
      };
      // 兜底：音频异常 / ended 不触发时别让直播卡死在这一句上；长音频按 metadata 时长放宽
      const armTimer = (ms: number) => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          try {
            a.pause();
          } catch {
            /* noop */
          }
          finish(true);
        }, ms);
      };
      armTimer(30_000);
      a.onloadedmetadata = () => {
        const dur = a.duration;
        if (Number.isFinite(dur) && dur > 0) armTimer(Math.max(30_000, dur * 1000 + 5_000));
      };
      a.muted = false;
      a.volume = Math.min(1, Math.max(0, ambientVolumeRef.current));
      a.src = url;
      try {
        a.currentTime = 0;
      } catch {
        /* 还没 metadata 时可能抛错，忽略 */
      }
      const p = a.play();
      if (p && typeof p.catch === 'function') {
        // 自动播放被拦 / 源不可达 / 解码失败 → 交给调用方退回 speechSynthesis
        p.catch(() => finish(false));
      }
    });
  }

  const stopVoice = useCallback(() => {
    tokenRef.current += 1;
    abortTurnRef.current += 1;
    retryRef.current?.();
    retryRef.current = null;
    stopLiveAudio();
    // 回放 audio 也停掉：回放→直播 切换 / 点开另一条往期时避免两路声音叠在一起
    try {
      audioRef.current?.pause();
    } catch {
      /* noop */
    }
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* noop */
    }
    setLine('');
    setStatus('');
    setModelError(null);
    setVoiceHint('');
    setTtsNotice('');
    voiceHintRef.current = false;
  }, []);

  // 卸载时清场
  useEffect(() => {
    return () => {
      tokenRef.current += 1;
      abortTurnRef.current += 1;
      retryRef.current?.();
      retryRef.current = null;
      stopLiveAudio();
      try {
        window.speechSynthesis?.cancel();
      } catch {
        /* noop */
      }
      (Object.keys(layersRef.current) as LayerKind[]).forEach((k) => {
        const cur = layersRef.current[k];
        if (!cur) return;
        try {
          cur.src.stop();
        } catch {
          /* noop */
        }
      });
      layersRef.current = {};
      const hb = bedRef.current;
      if (hb) {
        try {
          hb.src.stop();
        } catch {
          /* noop */
        }
        bedRef.current = null;
      }
    };
  }, []);

  /* ── 直播循环（他的话） ─────────────────────────────── */
  /**
   * 念一句：服务端 TTS 优先 → 浏览器 speechSynthesis → 都没有就显示文字 + 一次性提示。
   * `turnMark` 是这一轮的回合号：重试/停止后它变了就尽快收手，别继续念。
   */
  async function speakOne(text: string, tone: string | undefined, token: number, turnMark: number): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    setLine(text);
    lastLineRef.current = clean;
    const alive = () =>
      token === tokenRef.current && abortTurnRef.current === turnMark && playingRef.current && modeRef.current === 'live';

    // 1) 服务端 TTS（Windows OneCore / Edge / HTTP）：隐藏 audio 播音频，声音更稳、不依赖浏览器语音包
    let ttsFail = '';
    try {
      const tts = await fetchRadioTts({ text: clean });
      if (!alive()) return;
      const ok = await playLiveAudio(tts.url);
      if (ok) {
        if (ttsNotice) setTtsNotice('');
        return;
      }
      ttsFail = '音频播放失败';
    } catch (err) {
      // 服务端语音暂不可用（503）/ 合成失败 / 超时 → 记下原因，退回浏览器语音并明确提示
      ttsFail = err instanceof Error && err.message ? err.message : '语音合成暂不可用';
    }
    if (!alive()) return;

    // 2) 浏览器 speechSynthesis
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      if (ttsFail) setTtsNotice(`服务端语音暂时不可用（${ttsFail}），已改用浏览器朗读`);
      await speakText(text, {
        rate: tone === '耳语' ? 0.78 : tone === '低声' ? 0.84 : 0.9,
        pitch: tone === '耳语' ? 1.04 : 0.92,
        volume: tone === '耳语' ? voiceVolumeRef.current * 0.75 : voiceVolumeRef.current,
      });
      return;
    }

    // 3) 两样都没有：文字已经显示在封面（setLine）上，给一次性提示，按字数留阅读时间
    if (ttsFail) setTtsNotice(`语音合成暂不可用（${ttsFail}），文字已显示`);
    if (!voiceHintRef.current) {
      voiceHintRef.current = true;
      setVoiceHint('这个浏览器没有语音，文字已显示');
    }
    await new Promise<void>((r) => window.setTimeout(() => r(), Math.min(6000, Math.max(1200, clean.length * 160))));
  }

  async function speakSegments(segments: RadioSegment[], token: number, turnMark: number): Promise<void> {
    for (const seg of segments) {
      if (token !== tokenRef.current || abortTurnRef.current !== turnMark || !playingRef.current || modeRef.current !== 'live') return;
      if (seg.type === 'speak') {
        await speakOne(seg.text, seg.tone, token, turnMark);
      } else if (seg.type === 'pause') {
        await new Promise<void>((r) => window.setTimeout(() => r(), seg.ms));
      } else if (seg.type === 'se') {
        setStatus(`音效 · ${seg.name}`);
      } else if (seg.type === 'song') {
        setStatus(`♪ ${seg.name}${seg.artist ? ` · ${seg.artist}` : ''}`);
      }
    }
  }

  /** 轮间等待 2.2s：可被「重试」/ 停止 / 切台立刻打断（retryRef 存唤醒函数） */
  function waitForNextTurn(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      let timer = 0;
      const wake = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (retryRef.current === wake) retryRef.current = null;
        resolve();
      };
      timer = window.setTimeout(wake, ms);
      retryRef.current = wake;
    });
  }

  async function runTalkLoop(token: number) {
    let history = '';
    let activeTopic = useGoodnightStore.getState().request.trim();
    while (token === tokenRef.current && channelRef.current === 'talk' && playingRef.current && modeRef.current === 'live') {
      setStatus('正在写下一段…');
      // 直播期间用户改了话题（在 goodnight 输入框或 chat 里改）→ 重新调频
      const cur = useGoodnightStore.getState().request.trim();
      if (cur !== activeTopic) {
        activeTopic = cur;
        history = '';
        // 切话题 = 新的一场：往期另起一条 episode，别把两个话题拼进同一个录音
        episodeIdRef.current = 're' + Date.now();
        setShowName(cur ? (cur.length > 40 ? `${cur.slice(0, 40)}…` : cur) : '深夜电台');
        setStatus('换了个话题，重新调频…');
      }
      const turnMark = abortTurnRef.current;
      try {
        // 站子/模型跟主聊同一套偏好；拿不到就只传 topic，后端用默认配置
        const res = await fetchRadioTurn({
          channel: 'talk',
          history,
          topic: activeTopic || undefined,
          ...resolveRadioStationModel(),
        });
        // 模型失败要看得见原因：source==='local' 且带 error → 状态行 + 小字原因 + 「重试」
        if (res.source === 'llm') {
          setStatus('');
          setModelError(null);
        } else {
          setStatus('模型不在，先念一段存稿');
          setModelError(res.error ?? null);
        }
        await speakSegments(res.segments, token, turnMark);
        // 被「重试」打断的这一轮：不记历史、不存往期，立刻进下一轮
        if (abortTurnRef.current === turnMark) {
          history = `${history}\n${res.script}`.slice(-1600);
          // 往期自动存：fire-and-forget，不挡下一轮；成功后静默刷新往期列表，失败只 console.warn 不打扰
          const hasSpeak = res.segments.some((s) => s.type === 'speak' && s.text.trim());
          if (hasSpeak) {
            const episodeId = episodeIdRef.current;
            const saveTopic = activeTopic || '深夜电台';
            void saveRadioEpisodeTurn({ episodeId, channel: 'talk', topic: saveTopic, segments: res.segments })
              .then(() => {
                if (token === tokenRef.current) void refreshItems();
              })
              .catch((err) => console.warn('[radio] 往期自动存失败：', (err as Error).message));
          }
        }
      } catch {
        // 网络 / 接口异常（含 5xx）：提示并继续循环；仍在播放就下一轮再试
        setStatus('信号有点弱，再试一次…');
      }
      if (token !== tokenRef.current || !playingRef.current || modeRef.current !== 'live') return;
      // 重试打断：跳过 2.2s 间隔，马上再请求一轮
      if (abortTurnRef.current !== turnMark) continue;
      await waitForNextTurn(2200);
    }
  }

  const startLive = useCallback(() => {
    tokenRef.current += 1;
    abortTurnRef.current += 1;
    retryRef.current?.();
    retryRef.current = null;
    stopLiveAudio();
    try {
      audioRef.current?.pause();
    } catch {
      /* noop */
    }
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* noop */
    }
    if (modeRef.current !== 'live') setMode('live');
    channelRef.current = 'talk';
    setPlaying(true);
    playingRef.current = true;
    setLine('');
    setModelError(null);
    setVoiceHint('');
    setTtsNotice('');
    voiceHintRef.current = false;
    // 每场直播一条往期：'re' + 开播时间；切话题 / 重开播换新的 episode
    episodeIdRef.current = 're' + Date.now();
    setStatus('正在调频…');
    // 台名在他播出时写好：用你「今天想听什么」的请求作为台名
    const want = request.trim();
    setShowName(want ? (want.length > 40 ? `${want.slice(0, 40)}…` : want) : '深夜电台');
    soloLayer('wind', 0.5);
    // 用户点「播放」是手势：先对隐藏 audio 播一下 1 帧静音 WAV 解锁自动播放（若可），
    // 后面异步拿到 TTS 再播才不被浏览器的自动播放策略拦；解锁失败也不影响（真正播放时失败会退回浏览器语音）。
    const liveAudio = liveAudioRef.current;
    if (liveAudio) {
      liveAudio.muted = true;
      liveAudio.src = SILENT_WAV;
      void liveAudio
        .play()
        .then(() => {
          // 如果真正的 TTS 已经开始播（playLiveAudio 会把 muted 置回 false 并换 src），别动它
          if (!liveAudio.muted) return;
          try {
            liveAudio.pause();
            liveAudio.removeAttribute('src');
            liveAudio.load();
          } catch {
            /* noop */
          }
        })
        .catch(() => {
          liveAudio.muted = false;
        });
    }
    const token = tokenRef.current;
    void runTalkLoop(token);
  }, [soloLayer, request]);

  const stopLive = useCallback(() => {
    stopVoice();
    setPlaying(false);
    setStatus('');
  }, [stopVoice]);

  const toggleLive = useCallback(() => {
    if (playing && mode === 'live') stopLive();
    else startLive();
  }, [playing, mode, startLive, stopLive]);

  /**
   * 「重试」：尽快再请求一轮 —— 打断当前这句（存稿可能正在念 / 正在等 TTS）和 2.2s 间隔，
   * 让直播循环立刻调下一轮；成功（llm）会播新稿并清掉提示，仍失败就更新提示。
   */
  const onRetryModel = useCallback(() => {
    if (modeRef.current !== 'live' || !playingRef.current) return;
    setModelError(null);
    setTtsNotice('');
    setStatus('正在重试…');
    stopLiveAudio();
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* noop */
    }
    abortTurnRef.current += 1;
    retryRef.current?.();
  }, []);

  // 睡眠定时：到点停掉直播/回放 + 环境声，避免整夜播
  useEffect(() => {
    if (!sleepTimerEnd) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((sleepTimerEnd - Date.now()) / 1000));
      setSleepLeft(left);
      if (left <= 0) {
        setSleepTimerEnd(null);
        stopLive();
        audioRef.current?.pause();
        setLevels({ rain: 0, fire: 0, wind: 0 });
        setStatus('定时到了，晚安');
      }
    };
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [sleepTimerEnd, stopLive]);

  /* ── 往期录音 / 回放 ────────────────────────────────── */
  const playingItem = useMemo(() => items.find((i) => i.id === replayId) ?? null, [items, replayId]);

  const enterReplay = useCallback((item: SleepAudioDTO) => {
    stopVoice();
    setMode('replay');
    modeRef.current = 'replay';
    const audio = audioRef.current;
    if (!audio) return;
    audio.src = item.url;
    audio.volume = ambientVolumeRef.current;
    setReplayId(item.id);
    setCurrentTime(0);
    setDuration(item.duration ?? 0);
    void audio.play().catch(() => setError('这个录音播放不了'));
    setPlaying(true);
    playingRef.current = true;
  }, [stopVoice]);

  const toggleReplay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !replayId) return;
    if (playing && mode === 'replay') {
      audio.pause();
      setPlaying(false);
    } else {
      if (mode !== 'replay') {
        setMode('replay');
        modeRef.current = 'replay';
      }
      void audio.play().catch(() => setError('这个录音播放不了'));
      setPlaying(true);
      playingRef.current = true;
    }
  }, [playing, mode, replayId]);

  /* ── 中央播放键：按当前模式分发 ─────────────────────── */
  const onPlayToggle = useCallback(() => {
    if (mode === 'live') toggleLive();
    else toggleReplay();
  }, [mode, toggleLive, toggleReplay]);

  /* ── 进度条拖动（仅回放可拖） ───────────────────────── */
  const onSeek = (v: number) => {
    const audio = audioRef.current;
    if (!audio || mode !== 'replay') return;
    audio.currentTime = v;
    setCurrentTime(v);
  };

  /* ── 「回放」胶囊：直播↔回放 切换 ───────────────────── */
  const onToggleReplayMode = useCallback(() => {
    if (mode === 'replay') {
      stopVoice();
      setMode('live');
      modeRef.current = 'live';
    } else {
      const first = items[0];
      if (first) enterReplay(first);
      // 与往期列表空态同一句话：现在开播也会自动存往期，空态不只引导「添加」
      else setStatus('还没有往期，先开播或添加一段');
    }
  }, [mode, items, enterReplay, stopVoice]);

  /* ── 台名在播出时写好 ──
     用户先在下方输入框告诉「今天想听什么」，点击播放(他开始播出)时，
     startLive 会把台名定为该请求（见 startLive）。不再有手动「AI 起名」。 */

  /* ── 上传录音（保留原功能） ─────────────────────────── */
  const onPickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setUploading(true);
      setError(null);
      const dto = await uploadSleepAudio(file);
      setItems((prev) => [dto, ...prev]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const onDelete = async (id: string) => {
    try {
      await deleteSleepAudio(id);
      setItems((prev) => prev.filter((i) => i.id !== id));
      if (replayId === id) {
        audioRef.current?.pause();
        setReplayId(null);
        setPlaying(false);
      }
    } catch {
      /* noop */
    }
  };

  /* ── 回放音频事件 ───────────────────────────────────── */
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTime = () => setCurrentTime(audio.currentTime);
    const onMeta = () => setDuration(audio.duration || 0);
    const onEnd = () => {
      if (repeat) {
        audio.currentTime = 0;
        void audio.play();
      } else if (shuffle && items.length > 1) {
        const others = items.filter((i) => i.id !== replayId);
        const next = others[Math.floor(Math.random() * others.length)];
        if (next) enterReplay(next);
      } else {
        setPlaying(false);
      }
    };
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('loadedmetadata', onMeta);
    audio.addEventListener('ended', onEnd);
    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('loadedmetadata', onMeta);
      audio.removeEventListener('ended', onEnd);
    };
  }, [repeat, shuffle, items, replayId, enterReplay]);

  /* ── 文案 ───────────────────────────────────────────── */
  const coverText = mode === 'replay' ? playingItem?.title ?? '往期录音' : line || '今晚也，慢慢睡吧';
  const remaining = mode === 'replay' && duration > 0 ? duration - currentTime : 0;
  const ENV_LAYERS: { id: LayerKind; label: string }[] = [
    { id: 'rain', label: '雨' },
    { id: 'fire', label: '炉火' },
    { id: 'wind', label: '风' },
  ];

  return (
    <div className="goodnight-page relative min-h-full text-foreground">
      <audio ref={audioRef} preload="metadata" data-testid="gn-audio-replay" />
      {/* 服务端 TTS 人声：隐藏 audio，由 liveAudioRef 控制；与回放用的 audioRef 分开，互不影响 */}
      <audio ref={liveAudioRef} preload="auto" className="hidden" aria-hidden="true" data-testid="gn-audio-live" />

      {/* ── 顶栏 ── */}
      <div className="rail-inset rail-inset-full flex items-center justify-between px-5 pt-4">
        <button
          onClick={goBack}
          aria-label="返回"
          className="icon-btn h-9 w-9"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="flex items-center gap-2 text-sm font-semibold tracking-wide">
          <Radio className="h-4 w-4" style={{ color: GN_ACCENT }} />
          MIDNIGHT FM
        </div>
        <button
          onClick={onToggleReplayMode}
          data-testid="gn-replay-mode"
          className={cn(
            'rounded-full px-3 py-1.5 text-[12px] font-medium transition active:scale-95',
            mode === 'replay'
              ? 'text-[var(--jp-paper)]'
              : 'chip text-muted-foreground',
          )}
          style={mode === 'replay' ? { background: GN_ACCENT } : undefined}
        >
          回放
        </button>
      </div>

      <div className="mx-auto flex w-full max-w-xl flex-col gap-5 px-5 pb-10 pt-3">
        {/* ── 封面：他的话 ── */}
        <div className="relative">
          <div
            className="absolute inset-x-8 -top-4 bottom-8 -z-10 blur-3xl"
            style={{ background: GN_ACCENT, opacity: 0.35 }}
            aria-hidden
          />
          <div
            className="relative grid aspect-square w-full place-items-center overflow-hidden rounded-[26px] bg-gradient-to-br from-[#f4f4f5] via-[#e8e8eb] to-[#d2d2d7] p-7 text-center shadow-[0_26px_70px_-40px_rgba(20,20,24,0.35)] dark:from-[#26262a] dark:via-[#1c1c20] dark:to-[#303036]"
          >
            <span className="absolute left-5 top-5 rounded-full bg-white/45 px-3 py-1 text-[11px] font-medium text-foreground backdrop-blur dark:bg-white/[0.06]">
              他的话
            </span>
            <p data-testid="gn-cover-text" className="display px-4 text-2xl font-medium leading-relaxed text-foreground">
              {coverText}
            </p>
          </div>
        </div>

        {/* ── 先告诉他今天想听什么 ── */}
        <input
          value={request}
          onChange={(e) => setRequest(e.target.value)}
          placeholder="今天想听点什么？告诉他就好"
          className="paper-inset w-full rounded-xl px-4 py-3 text-[14px] text-foreground outline-none transition placeholder:text-muted-foreground focus:ring-1 focus:ring-[var(--cal-accent)]"
        />

        {/* ── 标题区（台名在他播出时自动写好） ── */}
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <h1 className="display truncate text-[22px] font-medium tracking-tight">{showName}</h1>
            {mode === 'replay' && (
              <span className="h-2 w-2 shrink-0 rounded-full bg-red-500" aria-label="回放中" />
            )}
          </div>
          <p className="text-[13px] text-black/55 dark:text-white/55">只放给一个人听 · 晚安频道</p>
        </div>

        {/* ── 进度条 ── */}
        {mode === 'replay' ? (
          <div className="flex flex-col gap-1.5">
            <input
              type="range"
              min={0}
              max={duration || 0}
              step={0.1}
              value={Math.min(currentTime, duration || 0)}
              onChange={(e) => onSeek(parseFloat(e.target.value))}
              className="h-1 w-full cursor-pointer appearance-none rounded-full"
              style={{ accentColor: GN_ACCENT }}
              aria-label="进度"
            />
            <div className="flex justify-between text-[11px] tabular-nums text-black/50 dark:text-white/50">
              <span>{formatTime(currentTime)}</span>
              <span>-{formatTime(remaining)}</span>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div className="h-1 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
              <div className="h-full w-1/3 animate-pulse rounded-full" style={{ background: GN_ACCENT }} />
            </div>
            <div className="flex justify-between text-[11px] tabular-nums text-black/50 dark:text-white/50">
              <span className="font-semibold text-black/70 dark:text-white/70">直播中</span>
              <span data-testid="gn-live-status">{status || '他的声音，正在说'}</span>
            </div>
            {/* 模型失败：状态行已有「模型不在，先念一段存稿」，这里再给小字原因 + 重试 */}
            {modelError && (
              <div
                data-testid="gn-model-error"
                className="flex items-start justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] leading-snug text-amber-700 dark:text-amber-300"
              >
                <span className="min-w-0 flex-1 break-words">{modelError}</span>
                <button
                  type="button"
                  data-testid="gn-model-retry"
                  onClick={onRetryModel}
                  className="shrink-0 rounded-full border border-amber-500/35 px-2.5 py-0.5 text-[11px] font-medium transition active:scale-95"
                >
                  重试
                </button>
              </div>
            )}
            {voiceHint && (
              <p data-testid="gn-voice-hint" className="text-[11px] text-black/45 dark:text-white/45">
                {voiceHint}
              </p>
            )}
            {ttsNotice && (
              <p
                data-testid="gn-tts-error"
                role="status"
                className="text-[11px] leading-snug text-amber-600 dark:text-amber-300"
              >
                {ttsNotice}
              </p>
            )}
          </div>
        )}

        {/* ── 播放控制行 ── */}
        <div className="flex items-center justify-between px-2">
          <button
            onClick={() => setShuffle((s) => !s)}
            aria-label="随机"
            className={cn(
              'grid h-10 w-10 place-items-center rounded-full transition active:scale-90',
              shuffle ? 'text-white' : 'text-black/55 dark:text-white/55',
            )}
            style={shuffle ? { background: GN_ACCENT } : undefined}
          >
            <Shuffle className="h-5 w-5" />
          </button>
          <button
            onClick={() => {
              const a = audioRef.current;
              if (mode === 'replay' && a) onSeek(Math.max(0, a.currentTime - 15));
              else if (lastLineRef.current) void speakText(lastLineRef.current);
            }}
            aria-label="后退 15 秒"
            className="grid h-11 w-11 place-items-center rounded-full text-black/70 transition active:scale-90 dark:text-white/70"
          >
            <SkipBack className="h-6 w-6" />
          </button>
          <button
            onClick={onPlayToggle}
            data-testid="gn-play-toggle"
            data-playing={playing ? '1' : '0'}
            data-mode={mode}
            aria-label={playing ? '暂停' : '播放'}
            className="grid h-16 w-16 place-items-center rounded-full text-white shadow-lg transition active:scale-95"
            style={{ background: GN_ACCENT }}
          >
            {playing ? <Pause className="h-7 w-7" /> : <Play className="h-7 w-7 translate-x-0.5" />}
          </button>
          <button
            onClick={() => {
              const a = audioRef.current;
              if (mode === 'replay' && a) onSeek(Math.min(duration || 0, a.currentTime + 15));
              else {
                // 直播：跳过当前句，循环会自动取下一轮
                try {
                  window.speechSynthesis?.cancel();
                } catch {
                  /* noop */
                }
              }
            }}
            aria-label="前进 15 秒"
            className="grid h-11 w-11 place-items-center rounded-full text-black/70 transition active:scale-90 dark:text-white/70"
          >
            <SkipForward className="h-6 w-6" />
          </button>
          <button
            onClick={() => setRepeat((r) => !r)}
            aria-label="循环"
            className={cn(
              'grid h-10 w-10 place-items-center rounded-full transition active:scale-90',
              repeat ? 'text-white' : 'text-black/55 dark:text-white/55',
            )}
            style={repeat ? { background: GN_ACCENT } : undefined}
          >
            <Repeat className="h-5 w-5" />
          </button>
        </div>

        {/* ── 音量 + 环境声·可叠加 ── */}
        <div className="paper-card flex flex-col gap-4 p-5">
          <div className="flex items-center gap-3">
            <Volume2 className="h-4 w-4 shrink-0 text-black/55 dark:text-white/55" />
            <span className="w-10 text-[13px] text-black/70 dark:text-white/70">音量</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={ambientVolume}
              onChange={(e) => setAmbientVolume(parseFloat(e.target.value))}
              className="h-1 flex-1 cursor-pointer appearance-none rounded-full"
              style={{ accentColor: GN_ACCENT }}
              aria-label="音量"
            />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[13px] font-medium" style={{ color: GN_ACCENT }}>
                环境音 · 可叠加
              </span>
              <span className="text-[11px] text-black/40 dark:text-white/40">
                {hasAmbient ? '几条一起推会叠在一起' : '往上推就出声'}
              </span>
            </div>
            <div className="flex flex-col gap-3">
              {ENV_LAYERS.map((l) => (
                <div key={l.id} className="flex items-center gap-3">
                  <span className="w-10 text-[13px] text-black/70 dark:text-white/70">{l.label}</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={levels[l.id]}
                    onChange={(e) => setLevel(l.id, parseFloat(e.target.value))}
                    className="h-1 flex-1 cursor-pointer appearance-none rounded-full"
                    style={{ accentColor: GN_ACCENT }}
                    aria-label={`${l.label}音量`}
                  />
                  <span className="w-10 text-right text-[12px] tabular-nums text-black/50 dark:text-white/50">
                    {Math.round(levels[l.id] * 100)}%
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ── 往期录音 ── */}
        {/* 睡眠定时：到点停直播/回放和环境声 */}
        <div className="paper-card p-5">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-[13px] font-medium" style={{ color: GN_ACCENT }}>睡眠定时</span>
            <span className="text-[12px] tabular-nums text-black/45 dark:text-white/45">
              {sleepTimerEnd ? formatTime(sleepLeft) : '未开启'}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {[15, 30, 45, 60].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => { setSleepTimerEnd(Date.now() + m * 60_000); setSleepLeft(m * 60); }}
                className="rounded-full border border-black/10 px-3 py-1.5 text-[12px] text-black/65 transition active:scale-95 dark:border-white/15 dark:text-white/65"
              >
                {m} 分钟
              </button>
            ))}
            {sleepTimerEnd && (
              <button
                type="button"
                onClick={() => { setSleepTimerEnd(null); setSleepLeft(0); }}
                className="rounded-full px-3 py-1.5 text-[12px] text-black/40 dark:text-white/40"
              >
                取消
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-semibold">往期录音</h2>
            <div className="flex items-center gap-3">
              <label className="flex cursor-pointer items-center gap-1 text-[12px] text-black/55 transition hover:text-black/80 dark:text-white/55 dark:hover:text-white/80">
                <Plus className="h-3.5 w-3.5" />
                {uploading ? '上传中' : '添加'}
                <input type="file" accept="audio/*" hidden onChange={onPickFile} />
              </label>
              <button className="flex items-center gap-0.5 text-[12px] text-black/45 dark:text-white/45">
                查看全部 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {loading ? (
            <p className="py-6 text-center text-[13px] text-black/40 dark:text-white/40">加载中…</p>
          ) : items.length === 0 ? (
            <p
              data-testid="gn-episodes-empty"
              className="py-6 text-center text-[13px] text-black/40 dark:text-white/40"
            >
              还没有往期，先开播或添加一段
            </p>
          ) : (
            <ul data-testid="gn-episodes" className="flex flex-col gap-2">
              {items.map((it) => (
                <li key={it.id} data-testid="gn-episode-item" data-episode-id={it.id} data-episode-url={it.url}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => enterReplay(it)}
                    onKeyDown={(e) => e.key === 'Enter' && enterReplay(it)}
                    data-testid={`gn-episode-play-${it.id}`}
                    className={cn(
                      'flex items-center gap-3 rounded-2xl border p-2.5 transition active:scale-[0.99]',
                      replayId === it.id && playing
                        ? 'border-transparent'
                        : 'border-black/10 dark:border-white/10',
                    )}
                    style={
                      replayId === it.id && playing
                        ? { background: 'var(--cal-accent-soft)', borderColor: GN_ACCENT }
                        : undefined
                    }
                  >
                    <div
                      className="grid h-12 w-12 shrink-0 place-items-center rounded-xl text-white shadow-inner"
                      style={{ background: 'linear-gradient(135deg,#a994f2,#6b4dff)' }}
                    >
                      <Play className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p data-testid="gn-episode-title" className="truncate text-[14px] font-medium">
                        {it.title}
                      </p>
                      <p className="truncate text-[12px] text-black/45 dark:text-white/45">
                        {new Date(it.createdAt).toLocaleDateString('zh-CN', {
                          month: 'long',
                          day: 'numeric',
                        })}
                        {' · '}
                        {it.duration ? `${Math.round(it.duration / 60)} 分钟` : '录音'}
                      </p>
                    </div>
                    <button
                      data-testid="gn-episode-delete"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onDelete(it.id);
                      }}
                      className="shrink-0 rounded-full px-2 py-1 text-[11px] text-black/40 transition hover:text-red-500 dark:text-white/40"
                    >
                      删除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {error && (
          <p
            data-testid="gn-error"
            role="alert"
            className="rounded-2xl bg-red-500/10 px-4 py-2 text-center text-[12px] text-red-500"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
