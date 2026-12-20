import { useCallback, useEffect, useRef, useState } from 'react';

export type STTStatus = 'idle' | 'listening' | 'unsupported' | 'error';

interface UseSTTOptions {
  lang?: string;
  /** 实时（未定稿）识别结果，用来给用户即时反馈 */
  onInterim?: (text: string) => void;
  /** 定稿结果 —— 拿到就直接交给调用方（这里是「转文字直接发出去」） */
  onFinal: (text: string) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
}

type RecCtor = new () => any;

function getRecognitionCtor(): RecCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getRecognitionCtor() !== null;
}

/** 内置浏览器名称（微信/QQ/微博/支付宝/钉钉）：这些 WebView 的 Web Speech 基本不可用，要明确引导换系统浏览器 */
function inAppBrowserName(): string | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  if (/MicroMessenger|wxwork|WeChat/i.test(ua)) return '微信';
  if (/QQ\/|MQQBrowser/i.test(ua)) return 'QQ';
  if (/Weibo/i.test(ua)) return '微博';
  if (/Alipay/i.test(ua)) return '支付宝';
  if (/DingTalk/i.test(ua)) return '钉钉';
  return null;
}

/**
 * 不支持 / 启动失败时给用户的可执行提示（M24：VPS 无服务端 STT key，保持纯浏览器方案，但把「为什么不行、怎么办」说清楚）。
 * 依次判断：内置浏览器 → 非安全上下文（非 HTTPS/localhost）→ 没有麦克风能力 → 其他。
 */
export function speechRecognitionHint(): string {
  const app = inAppBrowserName();
  if (app) return `当前是${app}内置浏览器，不支持语音识别；请点右上角「在浏览器打开」，用系统 Chrome / Edge 再试`;
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return '语音识别需要在 HTTPS 或 localhost 下使用，请换用安全连接后再试';
  }
  if (typeof navigator !== 'undefined' && !navigator.mediaDevices?.getUserMedia) {
    return '当前环境没有麦克风能力，请用带麦克风的电脑 Chrome / Edge 打开';
  }
  return '当前浏览器不支持语音识别，请用系统 Chrome / Edge 打开';
}

/** Web Speech 的 error 事件 → 中文可执行文案；`null` 表示用户主动中断（abort），不必打扰 */
function mapRecognitionError(err: unknown): string | null {
  switch (err) {
    case 'aborted':
      return null;
    case 'not-allowed':
    case 'service-not-allowed':
      return '麦克风权限被拒绝：请点地址栏左侧的锁/麦克风图标允许麦克风，再点「语音」重试';
    case 'audio-capture':
      return '没有检测到可用的麦克风，请检查麦克风是否接好/被其他程序占用后重试';
    case 'no-speech':
      return '没听清，请靠近麦克风再说一次';
    case 'network':
      return '语音识别需要联网，请检查网络后再试';
    case 'language-not-supported':
      return '当前浏览器不支持中文语音识别，请用系统 Chrome / Edge 打开';
    case 'bad-grammar':
      return '语音识别配置异常，请再点一次「语音」重试';
    default:
      return '语音识别出错，请再点一次「语音」重试';
  }
}

/**
 * 浏览器原生 Web Speech API 封装（语音识别 / STT）。M24 复核：VPS 没有可用的服务端 STT key，
 * 因此保持「浏览器识别 + 清晰失败提示/权限/重试」方案；对外接口（status/listening/isSupported/start/stop）不变。
 *
 * - 不支持时（某些内置浏览器 / 无头环境 / 旧浏览器）`status='unsupported'`，`onError` 给出换浏览器/HTTPS/麦克风提示。
 * - `continuous=false` + `interimResults=true`：说一句、停一下就出定稿，拿到定稿立刻 `onFinal`。
 * - 只在定稿时回调一次（`doneRef` 防重），避免同一次说话被发两条。
 * - 再说一次 = 再调 `start()`：自动 abort 上一次识别，不会因 InvalidStateError 卡死。
 * - 失败后可直接再点「语音」重试；权限被拒 / 无麦克风 / 网络 / 没听清 各有中文文案（由调用方展示，如 ChatPage 的 tool-status）。
 */
export function useSpeechRecognition(opts: UseSTTOptions) {
  const [status, setStatus] = useState<STTStatus>('idle');
  const recRef = useRef<any>(null);
  const doneRef = useRef(false);
  /** 本次识别是否已报错（onerror 之后 onend 还会来，别重复提示） */
  const erroredRef = useRef(false);
  /** 是否是用户主动 stop() 结束的（主动停止后 onend 不报「没听清」） */
  const stoppedRef = useRef(false);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const stop = useCallback(() => {
    stoppedRef.current = true;
    try {
      recRef.current?.stop();
    } catch {
      /* noop */
    }
  }, []);

  const start = useCallback(() => {
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      setStatus('unsupported');
      optsRef.current.onError?.(speechRecognitionHint());
      return;
    }
    // 重试 / 连点：先结束上一次识别，避免 InvalidStateError 或两路结果交错
    try {
      recRef.current?.abort?.();
    } catch {
      /* noop */
    }
    recRef.current = null;
    doneRef.current = false;
    erroredRef.current = false;
    stoppedRef.current = false;

    let rec: any;
    try {
      rec = new Ctor();
    } catch {
      setStatus('error');
      optsRef.current.onError?.(speechRecognitionHint());
      return;
    }
    rec.lang = optsRef.current.lang ?? 'zh-CN';
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (e: any) => {
      let interim = '';
      let finalText = '';
      const results = e?.results;
      const n = typeof results?.length === 'number' ? results.length : 0;
      for (let i = 0; i < n; i++) {
        const r = results[i];
        const alt = r?.[0];
        const text = typeof alt?.transcript === 'string' ? alt.transcript : '';
        if (!text) continue;
        if (r.isFinal) finalText += text;
        else interim += text;
      }
      if (interim && !doneRef.current) optsRef.current.onInterim?.(interim);
      if (finalText && !doneRef.current) {
        const clean = finalText.trim();
        if (!clean) return;
        doneRef.current = true;
        setStatus('idle');
        optsRef.current.onFinal(clean);
      }
    };
    rec.onerror = (e: any) => {
      const msg = mapRecognitionError(e?.error);
      if (msg === null) {
        // 'aborted'：用户主动停止 / 我们自己 abort 旧识别，不打扰
        setStatus('idle');
        return;
      }
      erroredRef.current = true;
      setStatus('error');
      optsRef.current.onError?.(msg);
    };
    rec.onend = () => {
      if (recRef.current === rec) recRef.current = null;
      setStatus('idle');
      // 浏览器正常结束但既没定稿也没报错（如说完立刻静音被系统收掉）→ 提示重说一次
      if (!doneRef.current && !erroredRef.current && !stoppedRef.current) {
        optsRef.current.onError?.('没听清，请靠近麦克风再说一次');
      }
      optsRef.current.onEnd?.();
    };
    recRef.current = rec;
    try {
      rec.start();
      setStatus('listening');
    } catch {
      recRef.current = null;
      setStatus('error');
      optsRef.current.onError?.('无法启动语音识别，请再点一次「语音」重试');
    }
  }, []);

  // 卸载时清场：中断识别，别让回调打到已卸载的组件
  useEffect(() => {
    return () => {
      stoppedRef.current = true;
      try {
        recRef.current?.abort?.();
      } catch {
        /* noop */
      }
      recRef.current = null;
    };
  }, []);

  return {
    status,
    listening: status === 'listening',
    isSupported: status !== 'unsupported',
    start,
    stop,
  };
}
