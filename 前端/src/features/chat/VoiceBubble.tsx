import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { ChevronDown, Download, FileText, Pause, Play } from 'lucide-react';
import { CaptionView } from '@/components/VoiceCaption';
import { useVoiceCaption } from '@/lib/caption/useVoiceCaption';
import { cn } from '@/lib/utils';
import './voiceBubble.css';

/**
 * 把毫秒格式化成微信式语音时长（长语音友好）：
 *  - 不到 1 分钟：`5"`、`12"`、`59"`
 *  - 1 分钟以上：`1'05"`、`12'30"`（秒始终两位）
 * 不足 1 秒按 1" 计，避免出现 `0"`；时长用 `Math.round` 取整秒。
 */
export function formatVoiceDuration(ms: number): string {
  const total = Math.max(1, Math.round((Number.isFinite(ms) && ms > 0 ? ms : 0) / 1000));
  if (total < 60) return `${total}"`;
  return `${Math.floor(total / 60)}'${String(total % 60).padStart(2, '0')}"`;
}

/**
 * 微信式语音条（用户语音 + 助手语音共用）：
 *  - 主呈现只有：▶/暂停 · 声波进度条 · 时长（`5"` / `1'05"`）· 下载。**不再把整段正文铺在气泡里**。
 *  - 助手语音：下方一个「转文字」按钮；点了才展开逐字字幕（`CaptionView` + `useVoiceCaption`），
 *    可再点「收起」；不展开时正文根本不在 DOM 里（`textContent` 只有时长/转文字），气泡就是一条语音条。
 *  - 用户语音：和之前一样，语音条 + 直接显示转写文字（`data-testid="voice-transcript"` 包裹原 `CaptionView`），
 *    没有「转文字」按钮。
 *  - 播放：有真实 `url` 时 `<audio data-testid="voice-audio">` 与 `useVoiceCaption` 共用一个真实时钟，
 *    `autoPlay`（助手新语音）逻辑与旧实现完全一致；没有 `url` 的旧数据退回估算时钟。
 *  - 声波：固定的伪波形（同一段文案形状稳定）；已播过的部分实心，未播的半透明；播放时已播部分轻微跳动。
 *    真音频就绪后，点/拖声波可按位置跳播（`_clock.seek`），也支持 ←/→ 快退/快进 5 秒。
 *  - 时长：优先用 `<audio>` 元数据里的真实 duration，元数据没到时用 `ms`，所以 `voiceMs` 只是兜底。
 */
export function VoiceBubble({
  id,
  ms,
  text,
  url,
  autoPlay = false,
  role = 'user',
}: {
  id: string;
  ms: number;
  text: string;
  /** 真实语音地址；旧数据没有 → 估算时钟 */
  url?: string;
  /** 新到的助手语音自动播放一次 */
  autoPlay?: boolean;
  /** 助手语音 = 语音条 + 转文字；用户语音 = 语音条 + 直接显示转写 */
  role?: 'user' | 'assistant';
}) {
  const isAssistant = role === 'assistant';
  const [audioEl, setAudioEl] = useState<HTMLAudioElement | null>(null);
  const [audioError, setAudioError] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const autoTriedRef = useRef(false);
  const cap = useVoiceCaption({
    text,
    durationSec: ms / 1000,
    // 消息 id + 音频地址：正文被编辑或重新合成后，旧时间轴自动作废
    audioIdentity: url ? `voice:${id}:${url}` : `voice:${id}`,
    // 有真实音频就用真实 <audio> 时钟；没有就退回估算
    media: audioEl,
    // 还没有逐字时间戳，去问服务端也只会拿到空结果 —— 先不发起请求
    autoFetch: false,
  });

  // 真实音频就绪后自动播一次；被浏览器拦截就保持暂停，等用户点 ▶
  useEffect(() => {
    if (!url || !audioEl || !autoPlay || autoTriedRef.current) return;
    autoTriedRef.current = true;
    const t = window.setTimeout(() => {
      void cap.toggle();
    }, 120);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, audioEl, autoPlay]);

  // 时长：真实 audio 元数据优先（可能和 m.voiceMs 的取整略有出入），没有就用 voiceMs 兜底
  const declaredMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const realDuration = Number.isFinite(cap.duration) && cap.duration > 0 ? cap.duration : 0;
  const durationSec = realDuration || declaredMs / 1000;
  const label = formatVoiceDuration(realDuration ? realDuration * 1000 : declaredMs);
  // 长语音多画几根声波（18 / 22 / 26 根），让「长对话」在视觉上就是一条更长的语音条
  const barCount = durationSec >= 60 ? 26 : durationSec >= 20 ? 22 : 18;
  const fraction = durationSec > 0 ? Math.min(1, Math.max(0, cap.time / durationSec)) : 0;
  const playedCount = fraction > 0 ? Math.ceil(fraction * barCount) : 0;
  const canSeek = !!url && !!audioEl && durationSec > 0;

  // 稳定的伪波形：同一段文案每次渲染形状一致（不用随机数，避免重渲染抖）
  const bars = useMemo(() => {
    let seed = 0;
    for (const ch of text || 'voice') seed = (seed * 31 + ch.charCodeAt(0)) % 100000;
    return Array.from({ length: barCount }, (_, i) => 5 + ((seed >> i % 12) % 9) + (i % 5 === 0 ? 4 : 0));
  }, [text, barCount]);

  // 点声波按横向位置跳播；键盘触发（Enter/Space 没有指针坐标）当成播放/暂停，不跳到 0
  const handleWaveClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (!canSeek) return;
    if (e.detail === 0) {
      cap.toggle();
      return;
    }
    const clock = cap._clock;
    if (!clock) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) : 0;
    clock.seek(Math.min(durationSec * ratio, durationSec - 0.02));
  };
  const handleWaveKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!canSeek || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const clock = cap._clock;
    if (!clock) return;
    const delta = e.key === 'ArrowRight' ? 5 : -5;
    clock.seek(Math.min(Math.max(0, cap.time + delta), durationSec - 0.02));
  };

  const hasText = text.trim().length > 0;
  const transcriptId = `voice-transcript-${id}`;

  const wave = (
    <>
      {bars.map((h, i) => (
        <span
          key={i}
          data-played={i < playedCount ? '1' : '0'}
          className="voicebar-bar"
          style={{ height: h, animationDelay: `${i * 55}ms` }}
        />
      ))}
    </>
  );

  return (
    <div
      data-testid="voice-bubble"
      data-voice-url={url ?? ''}
      data-voice-role={isAssistant ? 'assistant' : 'user'}
      data-voice-expanded={isAssistant ? (transcriptOpen ? '1' : '0') : '1'}
      className={cn(
        'voicebar',
        isAssistant ? 'voicebar--assistant' : 'voicebar--user',
        cap.playing && 'voicebar--playing',
      )}
    >
      {url ? (
        <audio
          ref={setAudioEl}
          src={url}
          preload="auto"
          data-testid="voice-audio"
          onError={() => setAudioError(true)}
          className="hidden"
        />
      ) : null}

      <div className="voicebar-row">
        <button
          type="button"
          onClick={cap.toggle}
          aria-label={cap.playing ? '暂停' : '播放'}
          title={cap.playing ? '暂停' : '播放'}
          data-testid="voice-play"
          className="voicebar-play"
        >
          {cap.playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="ml-0.5 h-3.5 w-3.5" />}
        </button>
        {canSeek ? (
          <button
            type="button"
            data-testid="voice-waveform"
            aria-label={`语音进度，共 ${label}；点击跳转，左右方向键后退/前进 5 秒`}
            title="点击跳到对应位置"
            onClick={handleWaveClick}
            onKeyDown={handleWaveKeyDown}
            className="voicebar-wave"
          >
            {wave}
          </button>
        ) : (
          <span data-testid="voice-waveform" className="voicebar-wave" aria-hidden="true">
            {wave}
          </span>
        )}
        <span data-testid="voice-duration" className="voicebar-duration" aria-label={`语音时长 ${label}`}>
          {label}
        </span>
        {url ? (
          <a
            href={url}
            download
            aria-label="下载语音"
            title="下载语音"
            data-testid="voice-download"
            className="voicebar-download"
            onClick={(e) => e.stopPropagation()}
          >
            <Download className="h-3.5 w-3.5" />
          </a>
        ) : (
          <button type="button" aria-label="下载语音" title="下载语音" className="voicebar-download">
            <Download className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {audioError ? (
        <span data-testid="voice-error" className="text-[11px] leading-4 opacity-70">
          语音加载失败，点 ▶ 再试或刷新页面
        </span>
      ) : null}

      {isAssistant ? (
        <>
          {hasText ? (
            <div className="voicebar-actions">
              <button
                type="button"
                data-testid="voice-transcript-toggle"
                aria-expanded={transcriptOpen}
                aria-controls={transcriptId}
                onClick={() => setTranscriptOpen((v) => !v)}
                className="voicebar-toggle"
              >
                <FileText className="h-3 w-3" aria-hidden="true" />
                <span>{transcriptOpen ? '收起' : '转文字'}</span>
                <ChevronDown className="voicebar-toggle-chevron h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {transcriptOpen && hasText ? (
            <div id={transcriptId} data-testid="voice-transcript" className="voicebar-transcript voicebar-transcript--assistant">
              <CaptionView state={cap} onToggle={cap.toggle} className="block text-left" />
            </div>
          ) : null}
        </>
      ) : hasText ? (
        /* 用户语音：保持微信式语音条 + 直接展示转写文字（跟随播放逐字变深；估算态不可跳播） */
        <div data-testid="voice-transcript" className="voicebar-transcript voicebar-transcript--user">
          <CaptionView state={cap} onToggle={cap.toggle} className="block text-left" />
        </div>
      ) : null}
    </div>
  );
}
