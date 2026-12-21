import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Trash2,
  Pencil,
  RefreshCw,
  Undo2,
  Reply,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  CornerDownLeft,
  Check,
  X,
  Copy,
  Globe,
  Phone,
  Plus,
  Image,
  Camera,
  FileText,
  Smile,
  Mic,
  Quote,
  BookmarkPlus,
  Heart,
  Radio,
  Telescope,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Gift,
  Timer,
  Volume2,
  VolumeX,
  Clapperboard,
  GitBranch,
  Wrench,
  Target,
  ListChecks,
  CheckCircle2,
  XCircle,
  Loader2,
} from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { useGoodnightStore } from '@/stores/goodnightStore';
import { matchLocalIntent } from './assistant';
import { PhotoStack } from '@/components/PhotoStack';
import { streamChat, type ChatPayloadMessage, type ChatDocument } from '@/lib/api/chatStream';
import { createMessage as createMessageApi } from '@/lib/api/conversations';
import { buildSupportContext } from '@/features/tavern/phone/datacore/contextBridge';
import { uploadImage, urlToDataUrl, isImageFile } from '@/lib/api/attachments';
import { getSettings } from '@/lib/api/settings';
import { describeImage } from '@/lib/api/vision';
import { parseWorldbookDocument } from '@/lib/api/styleRules';
import { extractMemories, generateSummary } from '@/lib/api/memories';
import { confirmAgent } from '@/lib/api/agent';
import { getToolsCenter, toolKeyOf, type ToolMode } from '@/lib/api/tools';
import { TOOL_RACK_GROUPS, toolLabel, type RackItem } from './toolRack';
import {
  useChatStore,
  activePath,
  childrenOf,
  leafOf,
  pathTo,
  uid,
  serializeMeta,
  type ChatMessage,
  type ChatImage,
} from './chatStore';
import { Markdown } from '@/components/Markdown';
import { ArtifactChips } from '@/features/artifacts/ArtifactChips';
import { ArtifactSidebar } from '@/features/artifacts/ArtifactSidebar';
import type { Artifact } from '@/features/artifacts/artifactParse';
import { TaskCard } from '@/features/workbench/TaskCard';
import {
  getWorkArtifacts,
  getWorkTasks,
  getWorkThreads,
  type ArtifactMeta,
  type WorkTaskDTO,
  type WorkThreadDTO,
} from '@/lib/api/work';
import { AvatarContent } from '@/components/AvatarContent';
import { VoiceBubble } from './VoiceBubble';
import { useMomentsStore } from '@/features/moments/momentsStore';
import { useSpeechRecognition } from '@/lib/useSpeechRecognition';
import { transcribeVoice, synthesizeVoice } from '@/lib/api/voice';
import { VoiceRecorder, blobToWav16k, canRecordVoice, VOICE_MAX_MS, type VoiceRecording } from '@/lib/audio/voiceRecorder';
import { HEALTH_TEXT, useModelHealth } from './modelHealth';
import { ChatSheet } from './ChatSheet';
import { MessageMenu, MenuAction } from './MessageMenu';
import { QuoteCard } from './QuoteCard';
import { ThoughtInline } from './ThoughtInline';
import { InlineStamp } from './InlineStamp';
import type { CallResult } from './CallOverlay';
import { useCallSession, triggerIncomingCall } from './callSession';
import { callStatusWord, type CallKind } from '@/lib/api/calls';
import { STICKERS, resolveSticker } from './stickers';
import { useStickerStore } from '@/stores/stickerStore';
import {
  collectStickerNames,
  createReplyPacer,
  isLongReplyText,
  isPacingEnabled,
  maskStickerDirectives,
  resolveStickerKey,
  splitReplySegments,
  stripStickerDirectives,
  type ReplyPacer,
  type ReplyPacingSnapshot,
} from './replyFx';
import { stripEchoedTimestamp } from './echoTimestamp';
import { BottomSheet } from '@/components/BottomSheet';
import { useGiftStore, type NewGift } from '@/features/gifts/giftStore';
import { BOUQUET_PRESETS } from '@/features/gifts/bouquetPresets';
import { CHARM_PRESETS, CharmView } from '@/features/gifts/CharmView';
import { composeKeepsakeCode, KEEPSAKE_PRESETS, type KeepsakeRecipe } from '@/features/gifts/keepsakeCode';
import { ClassicBoxArt, TINT } from '@/features/gifts/GiftBoxArt';
import { Flower2, Orbit } from 'lucide-react';
import { useTimetableStore } from '@/features/schedule/timetableStore';
import { useProfileStore } from '@/stores/profileStore';
import { useProjectStore } from '@/features/projects/projectStore';
import { useStationStore } from '@/stores/stationStore';
import { useRailStore } from '@/stores/railStore';
import { useChatStyle, CHAT_STYLE_STORAGE_KEY } from '@/stores/chatStyleStore';
import { useDietStore } from '@/features/diet/dietStore';
import { useTasksStore } from './tasksStore';
import { matchDietHits } from '@/features/diet/dietHits';
import { DietHitBar } from '@/features/diet/DietBadge';
import { usePlayerStore } from '@/stores/playerStore';
import { CodeBubble } from './CodeBubble';
import { TodoReceiptSheet } from './TodoReceiptSheet';
import { ChatTicketCard } from '@/features/tickets/ChatTicketCard';
import './chatTicket.css';
import './chat-polish.css';

/**
 * 聊天里的「低频大组件」全部按需加载：礼物面板、通话、搜索、应用内浏览器、
 * Artifacts 预览和表情面板都不该压进首屏。聊天本体仍常驻，但 initial JS 只付
 * 对话 + Markdown 的钱。
 */
const ArtifactPanel = lazy(() => import('@/features/artifacts/ArtifactPanel').then((m) => ({ default: m.ArtifactPanel })));
const SearchOverlay = lazy(() => import('./SearchOverlay').then((m) => ({ default: m.SearchOverlay })));
const StickerPanel = lazy(() => import('./StickerPanel').then((m) => ({ default: m.StickerPanel })));
const CallOverlay = lazy(() => import('./CallOverlay').then((m) => ({ default: m.CallOverlay })));
const CallDetailSheet = lazy(() => import('./CallDetailSheet').then((m) => ({ default: m.CallDetailSheet })));
const PaiVoiceOverlay = lazy(() => import('./PaiVoiceOverlay').then((m) => ({ default: m.PaiVoiceOverlay })));
const InAppBrowser = lazy(() => import('./InAppBrowser').then((m) => ({ default: m.InAppBrowser })));

/**
 * 头像旁的「线路呼吸灯」（2026-12-20 改版）：
 * 只做状态指示、**不可点击**（旧的心情浮层入口已移除；看内心改走「点头像 → 心潮」）。
 * 灯色：绿=线路顺畅；黄=线路缓慢（或检测中）；红=线路不畅（不可达）。
 * 状态仍由 `modelHealth` 单例托管，30 秒轮询 `/api/chat/health`（后端真探上游 /models）。
 */
function ConnDot() {
  const state = useModelHealth();
  const color =
    state === 'ok'
      ? 'bg-emerald-400'
      : state === 'slow'
        ? 'bg-amber-400'
        : state === 'probing'
          ? 'bg-amber-400 animate-pulse'
          : 'bg-rose-500';
  const label = HEALTH_TEXT[state];

  /**
   * 2026-12-20：用户要求「心情呼吸灯就只有灯在，显示线路是顺畅还是缓慢，不要可以点击」。
   * 外层 36×36 只是占位对齐（视觉红点仍是 12×12），pointer-events-none 不拦截点击。
   */
  return (
    <span
      data-testid="chat-conn"
      data-state={state}
      role="img"
      aria-label={label}
      title={label}
      className="pointer-events-none absolute -bottom-3 -right-3 inline-flex h-9 w-9 items-center justify-center rounded-full"
    >
      <span className="flex h-3 w-3 items-center justify-center rounded-full border-2 border-chat-bar bg-chat-bar transition">
        <span data-testid="conn-dot" className={cn('h-1.5 w-1.5 rounded-full', color)} />
      </span>
    </span>
  );
}

/**
 * 「还没配模型」提示（2026-11-24）。
 *
 * 线上常见情况：站子列表是空的，聊天页只显示一个红点和一句「通道不可达」，
 * 用户不知道去哪修。这里在输入条上方给一条可点的提示，直接送到
 * 设置 → API 站子，配好一个 Base URL + Key 就能聊。
 * 只在探测结果确实是 bad 时出现，检测中 / 正常都不打扰。
 */
function toPayload(m: ChatMessage): ChatPayloadMessage {
  // 只把内存里的 base64 data URL 发给模型（重载后的消息没有 dataUrl，退化纯文本）
  const images = m.images?.map((i) => i.dataUrl).filter((x): x is string => !!x);
  return {
    role: m.role,
    content: m.content,
    // 后端用它在送模型前渲染 [时间 · 间隔]；messageTimestamps 会剥离旧前缀，幂等
    createdAt: m.createdAt,
    ...(images && images.length ? { images } : {}),
  };
}

/** 记忆提取节流：每 3 次模型回复才触发一次，避免每轮都调一次小模型。 */
let extractCounter = 0;

/**
 * 回复完成后的后台消化：模型提取记忆 + 到阈值时滚动摘要（fire-and-forget，失败静默）。
 * 2026-12-21：聊天记录里不再显示「已记住 N 条」回执（用户要求记住类提示不要出现在聊天记录里），
 * 这里只负责后台写入；写入的记忆仍可在记忆中心查看/管理。
 */
function autoDigest(): void {
  const conv = useChatStore.getState().conversation;
  if (!conv) return;
  const path = activePath(conv);

  extractCounter += 1;
  if (extractCounter % 3 === 0) {
    const recent = path.slice(-4);
    if (recent.length) {
      const text = recent
        .map((m) => `${m.role === 'user' ? '用户' : '木星'}：${m.content}`)
        .join('\n');
      void extractMemories(text).catch(() => {});
    }
  }

  if (path.length >= 16 && path.length % 8 === 0) {
    const endIdx = path.length - 9; // 保留最近 8 条不摘要
    if (endIdx > 0) void generateSummary(conv.id, path[0].id, path[endIdx].id).catch(() => {});
  }
}

/**
 * 用户消息以 `$` 开头（小剧场指令，如 `$暂停当前剧情，写一篇…`）：只把开头这个 `$`
 * 染成金色（草图里 `.cm-bubble .dollar`），其余字符原样。非 `$` 开头的消息直接返回字符串，
 * 不改变气泡的渲染/长按/复制（复制仍走 store 里的原文）。
 */
function renderDollarContent(content: string) {
  if (!content.startsWith('$')) return content;
  return (
    <>
      <span className="chat-dollar">$</span>
      {content.slice(1)}
    </>
  );
}

/**
 * A2 草稿不丢（主聊）：localStorage key = `blueberry.chatDraft.${convId}`；
 * 会话还没加载出来时先用 `.new` 兜一下，加载完再把已打的字搬到正式会话的 key 上。
 */
const DRAFT_KEY_PREFIX = 'blueberry.chatDraft.';
function draftStorageKey(convId?: string | null): string {
  return `${DRAFT_KEY_PREFIX}${convId ?? 'new'}`;
}
/** 写 / 删一条草稿：空串 = 删 key。隐私模式 / 配额满时静默失败，别影响聊天。 */
function saveDraft(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/**
 * R10（2026-12-21）两条「一次性提示」的 localStorage 标记：
 *  - `blueberry.enterHintSeen`：Enter 只换行不发送的提示，发送过一条 / 手动关掉后置 '1'，之后不再出现；
 *  - `blueberry.attachHintSeen`：+ 面板底部「表情包可继续导入 · 长按可管理 · 工具架在最后一格」，首次打开 + 面板见到后置 '1'。
 * 隐私模式 / 配额满时静默失败（读不到 → 当没看过，最多再提示一次）。
 */
const ENTER_HINT_SEEN_KEY = 'blueberry.enterHintSeen';
const ATTACH_HINT_SEEN_KEY = 'blueberry.attachHintSeen';
function readSeenFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
function markSeenFlag(key: string): void {
  try {
    localStorage.setItem(key, '1');
  } catch {
    /* ignore */
  }
}

/**
 * R10：同一发送者 5 分钟内的连发只打一次时间戳（以「已显示的那枚」为准），换人 / 跨天 / 超 5 分钟重新打点。
 * 与下方 `groupStart` 的 5 分钟分组窗口同值；也是「连发收紧气泡间距」的判定窗口。
 */
const STAMP_DEDUPE_MS = 5 * 60_000;

/** 贴图气泡：显示贴图，未知贴图回退为 emoji 字符。R10：展示尺寸 96px → 84px（评审「贴纸偏大」） */
const STICKER_BUBBLE_SIZE = 'h-[84px] w-[84px]';
function StickerBubble({ emoji }: { emoji: string }) {
  const img = resolveSticker(emoji);
  return img ? (
    <img src={img} alt="表情" draggable={false} className={`${STICKER_BUBBLE_SIZE} select-none object-contain`} />
  ) : (
    <span className={`${STICKER_BUBBLE_SIZE} flex select-none items-center justify-center text-[64px] leading-none`}>
      {emoji}
    </span>
  );
}

/**
 * 对方气泡上方那行小字：「〉哥哥想说」。
 *
 * 原稿里每条 AI 消息组的第一条上方都有这行（不是头像），
 * 流式期间换成「哥哥在想」+ 三个跳点；有思考链时整行可点开下弹窗。
 */
function SenderLabel({
  name,
  thinking,
  onClick,
  testid,
}: {
  name: string;
  thinking?: boolean;
  onClick?: () => void;
  testid?: string;
}) {
  const inner = (
    <>
      <span aria-hidden className="text-chat-meta/80">
        〉
      </span>
      <span>{`${name}${thinking ? '在想' : '想说'}`}</span>
      {thinking ? (
        <span className="ml-0.5 flex items-center gap-[3px]">
          <span className="think-dot h-1 w-1 rounded-full bg-current" style={{ animationDelay: '0ms' }} />
          <span className="think-dot h-1 w-1 rounded-full bg-current" style={{ animationDelay: '150ms' }} />
          <span className="think-dot h-1 w-1 rounded-full bg-current" style={{ animationDelay: '300ms' }} />
        </span>
      ) : null}
    </>
  );

  const cls = 'flex items-center gap-1 pb-1.5 pl-1 pr-1 text-[11px] leading-none text-chat-meta';

  if (!onClick) {
    return (
      <span data-testid={testid} className={cls}>
        {inner}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testid}
      title={thinking ? `${name}正在想，点开看已经想到哪了` : `点开看${name}的小心思`}
      aria-label={`${name}的小心思`}
      className={cn(cls, 'transition hover:text-chat-pill-fg active:opacity-70')}
    >
      {inner}
    </button>
  );
}

/**
 * 一条消息的行容器（对齐设计稿）：
 *
 *     [思考链小字（默认展开，可收起）]
 *     〉哥哥想说
 *     [气泡]
 *     8:06            ← 组末时间戳：贴着最后一条气泡的右侧/左侧边缘
 *
 * 原稿没有头像，代之以「发送者那行小字」；2026-12-20 起时间戳改到**该组最后一条**
 * 气泡正下方，随气泡同侧对齐（自己的靠右贴气泡右边、对方的靠左贴气泡左边）。
 * 思考链则直接显示在消息最上面（`thought` 槽位，在标签与气泡之上）。
 */
function MsgRow({
  mine,
  thought,
  label,
  stamp,
  above,
  below,
  wide,
  children,
}: {
  mine: boolean;
  /** 气泡上方的思考链内联块（助手消息；在 senderLabel 之上） */
  thought?: React.ReactNode;
  label?: React.ReactNode;
  stamp?: React.ReactNode;
  /** 气泡**上方**的整宽内容（被引用原消息的小标记；代码卡等非气泡消息的引用卡） */
  above?: React.ReactNode;
  /** 气泡**下方**的内容（内心独白） */
  below?: React.ReactNode;
  /** 代码卡等需要更多横向空间时放宽 */
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('flex flex-col', mine ? 'items-end' : 'items-start')}>
      {thought}
      {label}
      <div className={cn('flex min-w-0 flex-col', wide ? 'max-w-[92%]' : 'max-w-[78%]', mine ? 'items-end' : 'items-start')}>
        {above}
        <div className="flex min-w-0 items-end gap-2">
          {children}
        </div>
        {stamp ? (
          <div className={cn('mt-1 flex w-full items-center', mine ? 'justify-end' : 'justify-start')}>{stamp}</div>
        ) : null}
        {below}
      </div>
    </div>
  );
}

/**
 * 只把「整条消息基本就是一段代码」识别成代码气泡。
 * 代码前后允许几十字说明，说明会变成卡片顶部的 caption；正文很长时继续走 Markdown。
 */
function parseCodeMessage(content: string): { language: string; code: string; caption?: string } | null {
  const text = content.trim();
  const match = text.match(/(?:^|\n)```([^\n`]*)\n([\s\S]*?)\n```(?:\s*$)/);
  if (!match) return null;
  const before = text.slice(0, match.index ?? 0).trim();
  const after = text.slice((match.index ?? 0) + match[0].length).trim();
  const outside = [before, after].filter(Boolean).join('\n\n');
  if (outside.length > 80) return null;
  const language = (match[1].trim().split(/\s+/)[0] || 'text').toLowerCase();
  const code = match[2].replace(/\n$/, '');
  if (!code.trim()) return null;
  return { language, code, caption: outside || undefined };
}

/** 居中日期分隔（极简：两侧细线 + 灰色小字） */
function DateDivider({ label }: { label: string }) {
  return (
    <div data-testid="date-divider" className="flex items-center gap-3 px-2 py-4">
      <span className="h-px flex-1 bg-gradient-to-r from-transparent to-chat-line" aria-hidden />
      <span className="shrink-0 text-[10px] tracking-wide text-chat-meta">
        {label}
      </span>
      <span className="h-px flex-1 bg-gradient-to-l from-transparent to-chat-line" aria-hidden />
    </div>
  );
}

/** 内心独白注解：气泡下方那行灰色斜体小字 */
function InnerNote({ text }: { text: string }) {
  return (
    <span data-testid="inner-note" className="px-1 pt-1 text-[11px] italic leading-snug text-chat-meta">
      {text}
    </span>
  );
}

/** 通话记录卡：通话 02:17 / 已拒接 / 未接来电 已回拨 */
/**
 * 通话记录卡（对齐设计稿第 8 页）：
 * 白卡片 + 左侧圆形电话图标 + 两行文字（「通话 · 12 分 04 秒」/「之后那几个字 · 23:41」）。
 * 它不是气泡，所以在消息行里独占一张卡，宽度跟着内容走。
 */
function CallRecordCard({
  call,
  ts,
  onClick,
}: {
  call: NonNullable<ChatMessage['call']>;
  ts?: number;
  onClick?: () => void;
}) {
  const secs = call.seconds ?? 0;
  const missed = call.state === 'missed';
  const dir = call.direction ?? 'incoming';
  const dur = secs > 0 ? (secs >= 60 ? `${Math.floor(secs / 60)} 分 ${String(secs % 60).padStart(2, '0')} 秒` : `${secs} 秒`) : '';
  const title = call.state === 'answered' ? (dur ? `通话 · ${dur}` : '通话') : callStatusWord(call);
  const sub = `${callStatusWord(call)}${ts ? ` · ${fmtTime(ts)}` : ''}`;
  const Icon =
    call.state === 'answered' ? PhoneIncoming : dir === 'outgoing' ? PhoneOutgoing : PhoneMissed;

  return (
    <button
      type="button"
      onClick={(e) => {
        // 别让长按菜单 / 列表的点击处理跟着响
        e.stopPropagation();
        onClick?.();
      }}
      data-testid="call-record"
      data-state={call.state}
      className="inline-flex min-w-[232px] items-center gap-3 rounded-[20px] bg-chat-ai px-3.5 py-3 text-left shadow-[0_1px_2px_hsl(var(--shadow-color)/0.05)] transition active:scale-[0.99]"
    >
      <span
        className={cn(
          'flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-chat-pill',
          missed ? 'text-destructive' : 'text-chat-ai-fg',
        )}
      >
        <Icon className="h-[18px] w-[18px]" />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-[14px] font-medium text-chat-ai-fg">{title}</span>
        <span className="truncate text-[12px] text-chat-meta">{sub}</span>
      </span>
    </button>
  );
}

/**
 * 礼物卡（2026-11-18 晚二版，参考抖音私信收礼物的样子）：
 * 对方（AI）送给「我」时，聊天里出现一张**收到礼物卡** ——
 * 整张卡按礼物类型上色（玫瑰粉/暖米/草绿/淡紫的渐变底 + 同色描边），
 * 左边大礼物盒，右边礼物名大字 + 「TA 送给你 · 拆开看看 · 时间」，
 * 点一下进 /gifts 拆。礼物本体在送出时就落进礼物盒（未拆），这里只展示快照。
 */
function GiftMessageCard({
  gift,
  ts,
  mine,
  onClick,
}: {
  gift: NonNullable<ChatMessage['gift']>;
  ts?: number;
  /** true = 我方送出（文案改「送给 TA」），false = 对方送来（「TA 送给你」） */
  mine?: boolean;
  onClick?: () => void;
}) {
  const tint = TINT[gift.giftType] ?? TINT.flower;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      data-testid="gift-message"
      className="inline-flex min-w-[260px] items-center gap-3 rounded-[22px] border px-4 py-3.5 text-left transition active:scale-[0.99]"
      style={{
        borderColor: `${tint.ribbon}3D`,
        backgroundColor: `${tint.boxLid}55`,
        backgroundImage: `linear-gradient(135deg, ${tint.boxLid} 0%, ${tint.boxBody} 100%)`,
        backgroundBlendMode: 'multiply',
      }}
    >
      <span
        className="flex h-14 w-14 shrink-0 items-center justify-center rounded-[16px] shadow-sm"
        style={{ backgroundColor: `${tint.boxBody}E6` }}
      >
        <ClassicBoxArt colors={tint} className="h-10 w-13" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-[15px] font-semibold text-foreground">{gift.title}</span>
        <span className="truncate text-[12px] text-chat-meta">
          {mine ? '送给 TA · 已送出' : 'TA 送给你 · 拆开看看'}{ts ? ` · ${fmtTime(ts)}` : ''}
        </span>
      </span>
    </button>
  );
}

/**
 * 任务卡（2026-11-18 三十五改，参考小红书「Nid douillet」的灵动岛指令卡）：
 * AI 布置的限时小任务。状态以 tasksStore 为准（卡片只拿 taskId 对表），
 * 待完成显示倒计时 + 完成/取消；迟到了显示「迟到了」；完成/取消后定格。
 */
function TaskMessageCard({ task }: { task: NonNullable<ChatMessage['task']> }) {
  const item = useTasksStore((s) => s.items.find((t) => t.id === task.taskId));
  const setStatus = useTasksStore((s) => s.setStatus);
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    const t = window.setInterval(force, 30_000);
    return () => window.clearInterval(t);
  }, []);

  const status = item?.status ?? 'pending';
  const dueAt = item?.dueAt ?? task.dueAt;
  const late = status === 'pending' && Date.now() > dueAt;
  const left = Math.max(0, dueAt - Date.now());
  const hh = Math.floor(left / 3_600_000);
  const mm = Math.floor((left % 3_600_000) / 60_000);
  const countdown = hh > 0 ? `${hh} 小时 ${mm} 分` : `${mm} 分钟`;

  const sub =
    status === 'done'
      ? '已完成 · 干得漂亮'
      : status === 'cancelled'
        ? '已取消'
        : late
          ? '迟到了，找 TA 说说吧'
          : `还剩 ${countdown}`;

  return (
    <div
      data-testid="task-message"
      data-status={status}
      className="inline-flex min-w-[220px] flex-col gap-2 rounded-[20px] bg-chat-ai px-3.5 py-3 text-left shadow-[0_1px_2px_hsl(var(--shadow-color)/0.05)]"
    >
      <div className="flex items-center gap-2.5">
        <span
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-chat-pill',
            status === 'done' ? 'text-emerald-600' : status === 'cancelled' ? 'text-chat-meta' : 'text-chat-accent',
          )}
        >
          {status === 'done' ? (
            <Check className="h-4 w-4" />
          ) : status === 'cancelled' ? (
            <X className="h-4 w-4" />
          ) : (
            <Timer className="h-4 w-4" />
          )}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-[14px] font-medium text-chat-ai-fg">{task.title}</span>
          <span className="truncate text-[12px] text-chat-meta">{sub}</span>
        </span>
      </div>
      {task.note ? (
        <p className="whitespace-pre-wrap border-t border-chat-line pt-2 text-[12.5px] leading-5 text-chat-meta">
          {task.note}
        </p>
      ) : null}
      {status === 'pending' ? (
        <div className="flex gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setStatus(task.taskId, 'done');
            }}
            data-testid="task-done"
            className="flex-1 rounded-full bg-chat-me py-1.5 text-[12.5px] text-chat-me-fg transition active:scale-[0.97]"
          >
            完成
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setStatus(task.taskId, 'cancelled');
            }}
            data-testid="task-cancel"
            className="flex-1 rounded-full border border-chat-line py-1.5 text-[12.5px] text-chat-meta transition active:scale-[0.97]"
          >
            取消
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 灵动岛（2026-11-18 三十五改，参考小红书「Nid douillet」）：聊天页顶栏正下方的一枚黑色浮条。
 * 有未完成的小任务时亮起——收拢时只有「图标 + 倒计时」，点一下展开成完整任务条（标题/备注/完成/取消）。
 * 展开收拢用 CSS 过渡（页面不引 framer）。多个待办取最近布置的一个，完成即收起。
 */
function TaskIsland({ top }: { top?: string } = {}) {
  const items = useTasksStore((s) => s.items);
  const setStatus = useTasksStore((s) => s.setStatus);
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const t = window.setInterval(force, 15_000);
    return () => window.clearInterval(t);
  }, []);

  const pending = items.filter((t) => t.status === 'pending');
  const task = pending[0];
  if (!task) return null;

  const left = Math.max(0, task.dueAt - Date.now());
  const late = Date.now() > task.dueAt;
  const hh = Math.floor(left / 3_600_000);
  const mm = Math.floor((left % 3_600_000) / 60_000);
  const ss = Math.floor((left % 60_000) / 1000);
  const countdown = hh > 0 ? `${hh}:${String(mm).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;

  return (
    <div
      className="pointer-events-none absolute inset-x-0 top-[96px] z-40 flex justify-center px-6"
      style={top ? { top } : undefined}
    >
      <div
        data-testid="task-island"
        data-open={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`pointer-events-auto flex items-center gap-2 overflow-hidden bg-foreground text-background shadow-[0_10px_28px_-12px_hsl(var(--shadow-color)/0.65)] transition-all duration-300 ${
          open
            ? 'w-[300px] max-w-[calc(100vw-48px)] flex-col items-stretch rounded-[20px] px-4 py-3'
            : 'rounded-full px-3.5 py-2'
        }`}
      >
        <span className="flex items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${late ? 'bg-red-400' : 'animate-pulse bg-emerald-400'}`}
            aria-hidden
          />
          <span className="whitespace-nowrap text-[12.5px] font-medium">
            {open ? task.title : late ? '迟到了' : task.title}
          </span>
          {!open ? (
            <span className="whitespace-nowrap text-[12.5px] tabular-nums opacity-80">
              {late ? '已超时' : countdown}
            </span>
          ) : null}
        </span>
        {open ? (
          <span className="flex flex-col gap-2.5 pt-0.5">
            {task.note ? <span className="text-[12px] leading-5 opacity-70">{task.note}</span> : null}
            <span className="text-[11.5px] tabular-nums opacity-60">
              {late ? '已超时' : `剩余 ${countdown}`}
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                data-testid="island-done"
                onClick={(e) => {
                  e.stopPropagation();
                  setStatus(task.id, 'done');
                  setOpen(false);
                }}
                className="flex-1 rounded-full bg-background py-1.5 text-[12.5px] font-medium text-foreground transition active:scale-[0.97]"
              >
                完成
              </button>
              <button
                type="button"
                data-testid="island-cancel"
                onClick={(e) => {
                  e.stopPropagation();
                  setStatus(task.id, 'cancelled');
                  setOpen(false);
                }}
                className="flex-1 rounded-full border border-background/30 py-1.5 text-[12.5px] opacity-80 transition active:scale-[0.97]"
              >
                取消
              </button>
            </span>
            {pending.length > 1 ? (
              <span className="text-center text-[11px] opacity-50">还有 {pending.length - 1} 个任务</span>
            ) : null}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 这条消息里「值得存进灵感库」的那段文字，空串 = 不该出现「记进灵感库」这一项。
 *
 * 踩过的坑：通话记录卡的 content 是「（通话 00:00）」这种壳子文案，贴图的 content 是 emoji，
 * 纯图消息的 content 常是空的 —— 这些存进灵感库只会变成一条没意义的噪音，
 * 所以在菜单层就挡掉，而不是让用户点了再报「这条是空的」。
 */
function libraryTextOf(m: ChatMessage): string {
  if (m.call || m.sticker || m.gift || m.task) return '';
  const t = m.content.trim();
  if (!t) return '';
  if (/^（(通话|语音|图片|表情|文件|转账)[^）]*）$/.test(t)) return '';
  return t.slice(0, 2000);
}

/** 气泡下方的时间戳：HH:MM */
function fmtTime(ts?: number): string {  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
}

/** 居中日期分隔文案：今天 / 昨天 / M月D日 / YYYY年M月D日 */
function fmtDateLabel(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDay = Math.round((dayStart(now) - dayStart(d)) / 86_400_000);
  if (diffDay === 0) return '今天';
  if (diffDay === 1) return '昨天';
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 两条消息是否同一天（决定是否插入日期分隔） */
function isSameDay(a?: number, b?: number): boolean {
  if (!a || !b) return false;
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

/**
 * 思考链入口 —— 就是气泡上方那行「〉哥哥想说」。
 *
 * 设计稿里没有额外的思考药丸：这行小字本身可点，点开就是「思考链」下弹窗。
 * 流式期间自动变成「哥哥在想」+ 三个跳点，收完后回到「哥哥想说」。
 */
function ThoughtEntry({ owner, active, onClick }: { owner: string; active: boolean; onClick: () => void }) {
  return <SenderLabel name={owner} thinking={active} onClick={onClick} testid="thought-entry" />;
}

/**
 * AI 正文。
 *
 * 思考链已经搬到气泡上方（见 `ThoughtEntry`），这里只管正文与「{称呼}在想…」占位。
 * 还没出正文且没有思考链时给一句占位，否则气泡会是空的。
 */
function AssistantBody({ content, streaming, owner, plain }: { content: string; streaming: boolean; owner: string; plain?: boolean }) {
  if (!content) {
    return streaming ? <span className="text-chat-meta">{owner}在想…</span> : null;
  }
  // 短对话模式（空心爱心）：像发消息一样 —— 纯文本，不走 Markdown
  if (plain) return <span className="whitespace-pre-wrap">{content}</span>;
  return <Markdown>{content}</Markdown>;
}

/**
 * 思考链**下弹窗**（对齐设计稿：白纸弹层、左标题 + 右上 ✕、正文是一块浅灰预览块）。
 */
function ThoughtSheet({ reasoning, owner, onClose }: { reasoning: string; owner: string; onClose: () => void }) {
  const hasReasoning = reasoning.trim().length > 0;
  return (
    <ChatSheet open onOpenChange={(v) => !v && onClose()} title="思考链" testid="thought-sheet" maxHeight="max-h-[72vh]">
      {hasReasoning ? (
        <>
          <p className="mb-2 text-[13px] text-chat-meta">{owner}开口前想到的：</p>
          <div
            data-testid="thought-sheet-text"
            className="rounded-2xl bg-chat-pill px-4 py-3 text-[14px] leading-relaxed text-chat-pill-fg"
          >
            <p className="whitespace-pre-wrap">{reasoning}</p>
          </div>
        </>
      ) : (
        <div data-testid="thought-empty" className="flex flex-col items-center gap-2 py-10 text-center">
          <p className="text-[14px] font-medium text-foreground">这条消息没有留下思考过程</p>
          <p className="text-[12px] leading-5 text-chat-meta">
            有的回复是脱口而出的，没有经过思考链；<br />
            生成时想过什么，这里就会留下什么。
          </p>
        </div>
      )}
    </ChatSheet>
  );
}

/**
 * 对白风格切换（💕 碎片流 / 🩷 沉浸流）。
 *
 * 设计稿的输入条没有额外药丸，所以入口收进「+」面板（同为一张功能卡，`data-testid`
 * 保留 `chat-style-pill`，行为不变：点一下翻面，状态照旧存 localStorage）。
 */

/**
 * 底部面板里的单个入口（设计稿：浅灰圆角方块 + 方块下方一行小字，无描边无投影）。
 *
 * 统一规格：单元格内**居中**、图标方块 h-14 w-14 定尺、圆角 20px、标签 11px。
 * 卡片宽度由父级等宽网格给（`w-full`），所以每格一样宽 —— 不要再在按钮上写死宽度。
 * 触控反馈走整卡 `active:scale-95`（比只缩图标方块更跟手）。
 * `[&_svg]` 是为了不用挨个改调用点的图标尺寸。
 */
function AttachButton({
  icon,
  label,
  onClick,
  testid,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  testid?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      data-testid={testid}
      className="group flex w-full flex-col items-center gap-2 rounded-xl py-1 transition duration-150 active:scale-95"
    >
      <span className="flex h-14 w-14 items-center justify-center rounded-[20px] bg-chat-pill text-chat-pill-fg transition group-hover:bg-chat-line [&_svg]:h-6 [&_svg]:w-6">
        {icon}
      </span>
      <span className="text-[11px] leading-none text-chat-meta">{label}</span>
    </button>
  );
}

type ChatMode = 'daily' | 'intimate';

/**
 * 单条消息自己的对话模式（2026-12-20 需求：私密⇄日常切换只影响之后的新消息，旧消息不切换）。
 * 用户消息记发送时的模式，助手回复跟它所回应的用户消息一致；旧消息无字段 → 固定 daily，
 * **绝不回退当前全局 chatMode**，这样切换后旧消息的渲染永远不变。
 */
function msgChatMode(m?: { chatMode?: ChatMode } | null): ChatMode {
  return m?.chatMode === 'intimate' ? 'intimate' : 'daily';
}

/** M5 工具调用进度：一轮回复里按发生顺序记录的 tool_call 事件（进度卡 `tool-progress-card` 用） */
interface ToolCallEvent {
  id: string;
  name: string;
  args?: Record<string, unknown>;
  status: 'running' | 'done' | 'error';
}

/** 工具参数摘要：一行、截断（进度卡展示用，不作数据用途） */
function toolArgsBrief(args?: Record<string, unknown>): string {
  if (!args) return '';
  return Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' · ');
}

export function ChatPage() {
  const location = useLocation();
  const navigate = useNavigate();
  // 顶栏 / 输入栏 / 回到底部等悬浮元素只在聊天主视图（/chat）置顶显示；
  // 打开 together / 首页等整页覆盖层路由时自动隐藏，避免这些「置顶按钮」浮到其他页面上。
  const isChatView = location.pathname === '/chat' || location.pathname.startsWith('/chat/');
  const conversation = useChatStore((s) => s.conversation);
  const loaded = useChatStore((s) => s.loaded);
  // R10：历史加载失败态（超时/断网/接口报错）。初始 false；load 开始/成功清 false，catch 时 loaded:true + loadError:true。
  const loadError = useChatStore((s) => s.loadError);
  const load = useChatStore((s) => s.load);
  const setActiveMessage = useChatStore((s) => s.setActiveMessage);
  const appendMessage = useChatStore((s) => s.appendMessage);
  const updateMessage = useChatStore((s) => s.updateMessage);
  const finalizeMessage = useChatStore((s) => s.finalizeMessage);
  const removeSubtree = useChatStore((s) => s.removeSubtree);
  const removeOne = useChatStore((s) => s.removeOne);

  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  /**
   * R10：Enter 一次性提示。用户定调「Enter 只换行、不发送、不做开关」，但第一次用的人不知道要点右侧 ↑。
   * `enterHintVisible` 初始 = 从没看过（localStorage `blueberry.enterHintSeen` 不为 '1'）；
   * 在输入条上方独立一行显示「Enter 换行 · 点右侧 ↑ 发送」；点发送（文字 / 贴图）或点 × 关闭后落盘，之后不再出现。
   * 纯提示：不拦截 Enter、不覆盖输入框/按钮（文档流内，非 absolute）。
   */
  const [enterHintVisible, setEnterHintVisible] = useState(() => !readSeenFlag(ENTER_HINT_SEEN_KEY));
  const dismissEnterHint = () => {
    markSeenFlag(ENTER_HINT_SEEN_KEY);
    setEnterHintVisible(false);
  };
  /**
   * R10：历史加载错误态的重试中标记（本地 state，不依赖 loaded 变 false）。
   * 点击重试 → `useChatStore.getState().load()`；load 开始时 store 会先清 loadError，这里靠 loadRetrying
   * 让错误卡留在原地显示「重试中…」+ 禁用按钮，直到成功（loadError=false 且 conversation 回来）或再次失败。
   */
  const [loadRetrying, setLoadRetrying] = useState(false);
  const retryLoad = () => {
    if (loadRetrying) return;
    setLoadRetrying(true);
    void useChatStore
      .getState()
      .load()
      .catch(() => {})
      .finally(() => setLoadRetrying(false));
  };
  /**
   * A2 草稿不丢：localStorage `blueberry.chatDraft.${convId}`（会话还没加载出来时用 `.new`）。
   * key 先留空，等下面 effect 按会话 id 对齐后再写，避免把字写进错的 key。
   */
  const draftKeyRef = useRef<string>('');
  const inputLatestRef = useRef('');
  inputLatestRef.current = input;
  /** 把输入立刻写进当前会话的草稿 key（不做防抖：刷新/切页/卸载都不丢，localStorage 很小） */
  const persistDraft = (value: string) => {
    inputLatestRef.current = value;
    saveDraft(draftKeyRef.current || draftStorageKey(useChatStore.getState().conversation?.id), value);
  };
  /** 发送后清掉当前会话草稿（配合 setInput('')） */
  const clearDraft = () => {
    inputLatestRef.current = '';
    saveDraft(draftKeyRef.current || draftStorageKey(useChatStore.getState().conversation?.id), '');
  };
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [menuForId, setMenuForId] = useState<string | null>(null);
  /** 打开菜单时这条消息在视口里的位置（浮层要贴着它弹出，微信长按那种） */
  const [menuRect, setMenuRect] = useState<{ top: number; bottom: number; left: number; width: number } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  /** 左上角菜单：今日待办小票（AI 记下的 + 手动待办） */
  const [todoOpen, setTodoOpen] = useState(false);
  // 点名字直接进「心潮念」完整页（2026-10-20 起不再开旧的内心中枢抽屉）
  /** 多图堆叠卡片点开的大图查看器（整页、纯色不透明，遵守「点开=新页面」） */
  const [photoView, setPhotoView] = useState<{ urls: string[]; index: number } | null>(null);
  const [artifactOpen, setArtifactOpen] = useState<Artifact | null>(null);
  /** M6：当前会话的任务与产出物（会话切换 / 流结束后刷新；limit 20） */
  const [workTasks, setWorkTasks] = useState<WorkTaskDTO[]>([]);
  const [workArtifacts, setWorkArtifacts] = useState<ArtifactMeta[]>([]);
  /** M10：工作线程 / 深度研究列表（顶栏入口 + 横幅 + 面板共用；有 running 或面板打开时 4s 轮询） */
  const [workThreads, setWorkThreads] = useState<WorkThreadDTO[]>([]);
  /** M6 产出物抽屉：null=关闭；openId=null 表示打开并默认选中第一个 */
  const [artifactDrawer, setArtifactDrawer] = useState<{ openId: string | null } | null>(null);
  /** 长按菜单里「记进灵感库」的轻提示（1.8s 自己消失，不做全局 toast 系统） */
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);
  const activeProjectId = useProjectStore((s) => s.activeCollectionId);
  const activeProjectName = useProjectStore((s) => s.activeCollectionName);
  const clearProject = useProjectStore((s) => s.clear);
  const partnerAvatar = useProfileStore((s) => s.partnerAvatar);
  const partnerName = useProfileStore((s) => s.partnerName);
  const partnerRemark = useProfileStore((s) => s.partnerRemark);
  const chatBackground = useProfileStore((s) => s.chatBackground);
  /**
   * 聊天里显示的名字：**备注优先**（2026-10-19 需求：「资料里填的备注就是聊天名字」）。
   * 备注存在后端 settings（`profile.partnerRemark`），AI 也能改；本名兜底，再兜会话标题。
   */
  const displayName = partnerRemark || partnerName;
  /** 「小心思 / 在想…」里的人称：跟聊天名字走；预设称呼已清空（2026-10-29），没设就中性叫「对方」 */
  const ownerName = displayName || '白起';
  /**
   * 2026-12-20：旧交互「双击头像拍一拍 / 点名字进心潮 / 点心情灯开浮层」全部移除——
   * 头像单击直接进「心潮」，线路灯只读，备注（名字）只展示。
   */
  // 耳机头像框：仅在「正在播放」时出现（播放态当前由 playerStore 驱动，后续接网易云 MCP 覆盖）
  const playing = usePlayerStore((s) => s.playing);
  /** 说话风格（💕 碎片流 / 🩷 沉浸流），存 localStorage，刷新保持 */
  const syncChatStyle = useChatStyle((s) => s.syncFromStorage);
  // 另一个标签页切了风格 → storage 事件只发给「别的」标签页，正好用来同步
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === CHAT_STYLE_STORAGE_KEY) syncChatStyle();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [syncChatStyle]);
  const [confirming, setConfirming] = useState<{ confirmId: string; toolName: string; summary: string } | null>(
    null,
  );
  const [web] = useState(true);

  /** 对话模式：日常短气泡 / 私密深聊长气泡。存 localStorage；深聊时自动切 immersive 并允许长文 */
  const [chatMode, setChatMode] = useState<ChatMode>(() => {
    try {
      return localStorage.getItem('bb-chat-mode') === 'intimate' ? 'intimate' : 'daily';
    } catch {
      return 'daily';
    }
  });
  const longChat = chatMode === 'intimate';
  /** 深度研究：多步搜索 + 读正文 + 引用报告 */
  const [researchMode, setResearchMode] = useState(false);
  /**
   * M5 专注模式：进入后本轮对话强制走工具（后端额外注入专注提示词），并显示专注条。
   * 持久化在 localStorage `blueberry.focusMode`（'focus' | 'daily'，默认 daily）。
   */
  const [focusMode, setFocusMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('blueberry.focusMode') === 'focus';
    } catch {
      return false;
    }
  });
  const toggleChatMode = () => {
    const next: ChatMode = chatMode === 'intimate' ? 'daily' : 'intimate';
    setChatMode(next);
    try {
      localStorage.setItem('bb-chat-mode', next);
    } catch {
      /* ignore */
    }
    useChatStyle.getState().setMode(next === 'intimate' ? 'immersive' : 'fragmented');
  };
  // 首次加载把历史偏好对齐：日常 = 碎片流，深聊 = 沉浸流
  useEffect(() => {
    useChatStyle.getState().setMode(chatMode === 'intimate' ? 'immersive' : 'fragmented');
  }, [chatMode]);
  // 2026-12-19：站子/模型选择提到 stationStore —— 聊天页与左竖栏的模型入口共用同一份（仍存 localStorage）
  const stationId = useStationStore((s) => s.selectedStationId);
  const model = useStationStore((s) => s.selectedModel);
  const chooseModel = useStationStore((s) => s.setSelected);
  const stations = useStationStore((s) => s.stations);
  // 站子被删/模型被下架时，回退到该站第一个可用模型，避免发消息才报错
  useEffect(() => {
    if (!stations.length) return;
    const st = stationId ? stations.find((s) => s.id === stationId) : null;
    if (stationId && !st) {
      const first = stations.find((s) => s.enabled);
      chooseModel(first?.id ?? null, first?.models[0] ?? null);
      return;
    }
    if (st && model && !st.models.includes(model)) {
      chooseModel(st.id, st.models[0] ?? null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stations, stationId, model]);
  const [vision, setVision] = useState<{ model: string | null } | null>(null);
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  /** M5 工具架面板（+ 面板里的「工具架」）与工具调用进度 */
  const [toolsOpen, setToolsOpen] = useState(false);
  const [toolEvents, setToolEvents] = useState<ToolCallEvent[]>([]);
  /** 2026-12-20：工具调用卡默认折叠成一行（输入框上方），点开才看逐条事件 */
  const [toolEventsOpen, setToolEventsOpen] = useState(false);
  /** 点工具架「填模板」后置 true：下一条发送强制带工具，只消费一次 */
  const forceToolsRef = useRef(false);
  /** /api/tools/center 的三档权限（toolKey → mode）；失败保持 null，工具架照常显示全部项 */
  const [rackModes, setRackModes] = useState<Record<string, ToolMode> | null>(null);
  const [pendingImages, setPendingImages] = useState<ChatImage[]>([]);
  const [pendingDocs, setPendingDocs] = useState<(ChatDocument & { chars?: number })[]>([]);
  const [stickerOpen, setStickerOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  /**
   * R10：+ 面板底部说明「表情包可继续导入 · 长按可管理 · 工具架在最后一格」由常驻改为「首次打开 + 面板时显示一次」。
   * 初始 = 从没看过（localStorage `blueberry.attachHintSeen` 不为 '1'）；首次打开 + 面板时显示，
   * 该次关闭面板时写标记并隐藏，之后每次打开都不再出现。
   */
  const [attachHintVisible, setAttachHintVisible] = useState(() => !readSeenFlag(ATTACH_HINT_SEEN_KEY));
  const attachHintShownRef = useRef(false);
  useEffect(() => {
    if (attachOpen) {
      if (attachHintVisible) attachHintShownRef.current = true;
      return;
    }
    if (attachHintShownRef.current) {
      attachHintShownRef.current = false;
      markSeenFlag(ATTACH_HINT_SEEN_KEY);
      setAttachHintVisible(false);
    }
  }, [attachOpen, attachHintVisible]);
  /** 送礼物面板（2026-11-18：聊天里直接赠送，礼物本体落礼物盒、消息流落礼物卡） */
  const [giftSheetOpen, setGiftSheetOpen] = useState(false);
  /** 礼物面板 tab（2026-11-18 晚参考抖音聊天礼物面板：顶部分类 tab + 4 列格子） */
  const [giftTab, setGiftTab] = useState<'flower' | 'object' | 'keepsake'>('flower');

  /** 打开工具架时拉一次 /api/tools/center 取三档权限；失败则全部按「自动」照常显示 */
  useEffect(() => {
    if (!toolsOpen || rackModes) return;
    let cancelled = false;
    void getToolsCenter()
      .then((data) => {
        if (cancelled) return;
        const map: Record<string, ToolMode> = {};
        for (const t of data.tools) map[toolKeyOf(t)] = t.mode;
        setRackModes(map);
      })
      .catch(() => {
        /* 接口失败：工具架照常显示全部工具项；rackModes 保持 null，下次打开再试 */
      });
    return () => {
      cancelled = true;
    };
  }, [toolsOpen, rackModes]);

  /** 语音识别（STT）：点麦克风说话，定稿直接发出去。不支持的浏览器点一下走降级提示。 */
  const stt = useSpeechRecognition({
    lang: 'zh-CN',
    onInterim: (t) => {
      setInput(t);
      persistDraft(t);
    },
    onFinal: (t) => {
      void send(t);
    },
    onError: (msg) => {
      setToolStatus(msg);
      window.setTimeout(() => setToolStatus(null), 2600);
    },
  });
  /* ===== 2026-12-20 双向语音：我发语音给他听 / 他发语音给我听 ===== */
  /** 正在录音（胶囊里显示红点 + 计时，再点一下结束并发送） */
  const [recording, setRecording] = useState(false);
  /** 录音已录秒数（UI 计时） */
  const [recordSec, setRecordSec] = useState(0);
  /** 语音接口进行中：transcribing=正在识别我的录音；speaking=正在生成他的语音回复 */
  const [voiceBusy, setVoiceBusy] = useState<'transcribing' | 'speaking' | null>(null);
  /** 「语音回复」开关：开 → 每条助手回复都念出来；关 → 只在用户发语音时自动念 */
  const [voiceReplyAll, setVoiceReplyAll] = useState<boolean>(() => {
    try {
      return localStorage.getItem('blueberry.voiceReplyAll') === '1';
    } catch {
      return false;
    }
  });
  /** 刚合成好的那条助手语音：VoiceBubble 收到后自动播一次（只对新语音；刷新页面不会自动播历史语音） */
  const [autoPlayVoiceId, setAutoPlayVoiceId] = useState<string | null>(null);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const recordStartRef = useRef(0);
  /** 让录音计时 effect 总能调到最新的「结束录音」（函数声明在下面，用 ref 转发） */
  const finishRecordingRef = useRef<(cancel?: boolean) => void>(() => {});

  /** 录音计时 + 到 60s 自动结束（和微信一样，说到上限就发出去） */
  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => {
      const ms = recorderRef.current?.elapsedMs() ?? Date.now() - recordStartRef.current;
      setRecordSec(Math.floor(ms / 1000));
      if (ms >= VOICE_MAX_MS) finishRecordingRef.current(false);
    }, 200);
    return () => window.clearInterval(t);
  }, [recording]);

  /** 离开聊天页时别让麦克风一直开着 */
  useEffect(
    () => () => {
      recorderRef.current?.cancel();
      recorderRef.current = null;
    },
    [],
  );
  /** 通话会话：只有「已接通」才渲染整屏浮层；呼叫中 / 来电由 AppLayout 的弹窗接管 */
  const callPhase = useCallSession((s) => s.phase);
  const sessionKind = useCallSession((s) => s.kind);
  /** 通话记录详情（设计稿 9 页）：点聊天里那张通话卡打开 */
  const [callDetail, setCallDetail] = useState<{
    call: NonNullable<ChatMessage['call']>;
    ts?: number;
  } | null>(null);
  /** PaiVoice 实时语音层状态：起来了就让语音通话走它，否则回退旧通话浮层 */
  const [paiVoice, setPaiVoice] = useState<{ up: boolean; wsUrl: string } | null>(null);
  /** 呼出时刻、方向与结算统一由 callSession 管，这里不再另存一份 */
  /** 应用内浏览器要打开的地址（null = 关闭） */
  const [browserUrl, setBrowserUrl] = useState<string | null>(null);
  /** 「新消息形态」预览开关：**只在本组件内存里**，不写库、不进模型上下文 */
  /** 正在引用的消息（引用后新消息上方会出现引用卡） */
  const [quoteMsg, setQuoteMsg] = useState<{ label: string } | null>(null);
  /** 是否已贴底：决定右下角浮出的「回到底部」圆钮显示不显示 */
  const [atBottom, setAtBottom] = useState(true);
  const [thoughtReasoning, setThoughtReasoning] = useState<string | null>(null);
  /** 忌口 / 过敏档案（人设 + 备忘录动态解析，空 = 没配） */
  const dietProfile = useDietStore((s) => s.profile);
  const abortRef = useRef<AbortController | null>(null);
  const streamMsgRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileDocRef = useRef<HTMLInputElement>(null);
  const pressTimerRef = useRef<number | null>(null);
  const pressStartRef = useRef<{ x: number; y: number } | null>(null);
  /**
   * R9 回复节奏（pacing）：当前正在按节奏展示的助手消息 + 应显示的气泡/贴图快照。
   * 只在 `blueberry.pacing !== 'off'` 且该条回复处于展示节奏中时非空；`done` 后清空，回退到 store 全文。
   */
  const [pacing, setPacing] = useState<(ReplyPacingSnapshot & { id: string }) | null>(null);
  const pacerRef = useRef<{ id: string; pacer: ReplyPacer } | null>(null);
  /** 停掉当前节奏控制器并清空快照（卸载 / 切会话 / 删消息 / 错误态 / 新回复开始时调用） */
  const stopPacer = useCallback(() => {
    const cur = pacerRef.current;
    if (cur) {
      cur.pacer.dispose();
      pacerRef.current = null;
    }
    setPacing(null);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 2026-12-20：对话框改多行后，随内容自动长高（最小 36px、最多 128px，超过内部滚动）；单行时保持胶囊高度 */
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 36), 128)}px`;
  }, [input]);

  /** 2026-12-20：+ 面板改成微信式「把输入条顶上去」（面板在输入条下方、同处文档流）后，消息区会变矮；
   *  打开/收起面板时如果原本贴着底，就继续贴住底部，别让最后一条被顶出视野。 */
  useEffect(() => {
    if (!atBottom) return;
    const t = window.setTimeout(() => bottomRef.current?.scrollIntoView({ block: 'end' }), 30);
    return () => window.clearTimeout(t);
  }, [attachOpen, stickerOpen, toolsOpen, atBottom]);

  /**
   * A2 草稿：会话 id 对齐。首次加载完 / 切会话时先存旧会话草稿，再载入新会话草稿。
   * - 还没加载到会话时先挂在 `.new` 上，加载完成后把已打的字搬进正式会话 key；
   * - 真正的切会话：新会话没草稿就清空输入框（旧内容已存回旧 key）。
   */
  const draftConvId = conversation?.id ?? null;
  /** 切会话时把上一轮的工具进度清掉（进度卡不跨会话） */
  const toolConvIdRef = useRef<string | null>(draftConvId);
  useEffect(() => {
    if (toolConvIdRef.current === draftConvId) return;
    toolConvIdRef.current = draftConvId;
    setToolEvents([]);
    setAutoPlayVoiceId(null);
  }, [draftConvId]);
  /**
   * M6：拉当前会话的任务与产出物（limit 20）。
   * 只接受「最后一次请求」且「仍属于当前会话」的结果，避免慢请求把旧会话的数据盖回来。
   * 失败静默：任务/产出物是非关键数据，不能打断聊天。
   */
  const workSeqRef = useRef(0);
  const refreshWork = async (convId?: string | null) => {
    const cid = convId === undefined ? useChatStore.getState().conversation?.id ?? null : convId;
    if (!cid) {
      setWorkTasks([]);
      setWorkArtifacts([]);
      return;
    }
    const seq = ++workSeqRef.current;
    try {
      const [tasksRes, artifactsRes] = await Promise.all([
        getWorkTasks({ conversationId: cid, limit: 20 }),
        getWorkArtifacts({ conversationId: cid, limit: 20 }),
      ]);
      if (seq !== workSeqRef.current) return;
      if ((useChatStore.getState().conversation?.id ?? null) !== cid) return;
      setWorkTasks(tasksRes.items ?? []);
      setWorkArtifacts(artifactsRes.items ?? []);
    } catch {
      /* ignore */
    }
  };
  // 进入 / 切换会话：刷新当前会话的任务与产出物（关闭上一个会话的产出物抽屉）
  useEffect(() => {
    setArtifactDrawer(null);
    if (!draftConvId) {
      setWorkTasks([]);
      setWorkArtifacts([]);
      return;
    }
    void refreshWork(draftConvId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftConvId]);

  /**
   * M10：工作线程列表（全局，不限会话；创建时带 conversationId 关联当前会话）。
   * 只接受最后一次请求的结果，避免慢请求盖掉新数据；失败静默（非关键数据，不打断聊天）。
   */
  const threadsSeqRef = useRef(0);
  const refreshThreads = useCallback(async () => {
    const seq = ++threadsSeqRef.current;
    try {
      const res = await getWorkThreads(50);
      if (seq !== threadsSeqRef.current) return;
      setWorkThreads(Array.isArray(res.threads) ? res.threads : []);
    } catch {
      /* ignore */
    }
  }, []);
  /** 有运行中的线程时每 4s 轮询（单一 interval：依赖变化 / 卸载即清理，不会叠多个定时器）。
   *  2026-12-20：线程列表入口已并入「工作台 → 线程」，这里只保留横幅计数的轮询。 */
  const threadRunningCount = workThreads.filter((t) => t.status === 'running').length;
  const threadUnreadCount = workThreads.filter((t) => t.unread).length;
  const threadBannerVisible = isChatView && (threadRunningCount > 0 || threadUnreadCount > 0);
  useEffect(() => {
    void refreshThreads();
  }, [refreshThreads]);
  useEffect(() => {
    if (threadRunningCount === 0) return;
    const timer = window.setInterval(() => {
      void refreshThreads();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [threadRunningCount, refreshThreads]);
  /** 2026-12-20：工作线程列表入口并入「工作台 → 线程」（不再弹底部抽屉） */
  const openThreads = () => {
    navigate('/workbench?tab=threads');
  };
  useEffect(() => {
    const nextKey = draftStorageKey(draftConvId);
    const prevKey = draftKeyRef.current;
    if (prevKey === nextKey) return;
    draftKeyRef.current = nextKey;
    const fromNew = prevKey === '' || prevKey === draftStorageKey(null);
    // 先保存旧会话当前的输入（还没写进旧 key 的那份也不丢）
    if (prevKey !== '') saveDraft(prevKey, inputLatestRef.current);
    let saved = '';
    try {
      saved = localStorage.getItem(nextKey) ?? '';
    } catch {
      /* ignore */
    }
    if (saved) {
      setInput(saved);
    } else if (fromNew) {
      // 会话还没加载完（或还挂在 `.new` 上）就开打了：把已打的字搬进正式会话的草稿
      if (inputLatestRef.current) saveDraft(nextKey, inputLatestRef.current);
    } else {
      // 真正的切会话：新会话没草稿就清空输入框（旧内容已存回旧 key）
      setInput('');
    }
    // `.new` 只是过渡 key：内容已经搬到正式会话（或已加载正式会话草稿）后清掉，别让下次进来闪旧字
    if (fromNew && nextKey !== draftStorageKey(null)) saveDraft(draftStorageKey(null), '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftConvId]);

  // 忌口 / 过敏档案：进聊天就取一次（人设或备忘录改了，重新进页面即生效）
  useEffect(() => {
    void useDietStore.getState().load();
    // 小任务（三十五改）：灵动岛要有最新任务状态，进页面取一次
    void useTasksStore.getState().load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 组件卸载（如切换到其它 Tab）时中止进行中的流，避免卸载后继续 setState
  useEffect(
    () => () => {
      abortRef.current?.abort();
      pacerRef.current?.pacer.dispose();
      pacerRef.current = null;
    },
    [],
  );

  useEffect(() => {
    getSettings()
      .then((s) => setVision({ model: s.visionModel ?? null }))
      .catch(() => {});
  }, []);

  // 对白风格存在 localStorage，store 初始化时就已读好，这里不需要再拉一次

  const path = useMemo(() => (conversation ? activePath(conversation) : []), [conversation]);

  /**
   * R10（2026-12-21）时间戳去重（5 分钟窗口，以「已显示的戳」为准）+ 保留 task-48「组末」位置规则：
   *  - 候选：只有组末消息才可能打点（下一条不存在 / 换人 / 跨天 / 间隔 > 5 分钟）；
   *  - 去重：若距上一枚**实际显示**的戳同一天且 ≤ 5 分钟，就不再重复打（同一分钟 / 连续几组只留第一枚，
   *    例如 23:09 那组打了之后，23:10、23:12 的组末都跟着不再各打一次 23:09/23:10）；
   *  - 重新打点：跨天，或距离上一枚已显示的戳 > 5 分钟，照常打；
   *  - 时间戳仍落在该组最后一条消息气泡正下方（`InlineStamp` 位置、对齐规则不变）。
   * 在 path.map 之前用 useMemo 预计算成 id 集合：不在 render 里改外部变量（StrictMode 双调用也稳定）。
   * 只影响展示，不动 store / createdAt。
   */
  const stampIds = useMemo(() => {
    const ids = new Set<string>();
    let lastShownAt: number | null = null;
    for (let i = 0; i < path.length; i += 1) {
      const m = path[i];
      const next = i + 1 < path.length ? path[i + 1] : null;
      const groupEnd =
        !next ||
        next.role !== m.role ||
        !isSameDay(m.createdAt, next.createdAt) ||
        (next.createdAt ?? 0) - (m.createdAt ?? 0) > STAMP_DEDUPE_MS;
      if (!groupEnd) continue;
      const at = m.createdAt ?? 0;
      const withinDedupe =
        lastShownAt != null && isSameDay(lastShownAt, at) && at - lastShownAt <= STAMP_DEDUPE_MS;
      if (withinDedupe) continue;
      ids.add(m.id);
      lastShownAt = at;
    }
    return ids;
  }, [path]);

  /**
   * R9 回复节奏：store 每次更新（content / status / stickers 变化）→ 重算这条回复的分段喂给 pacer。
   *  - 分段：intimate 按空行；daily 非长回复按换行；长回复/代码/列表不拆（单气泡，首条延迟后照常流式增长）；
   *  - 消息被删 / 切走 / 报错 / 挂上语音 → 立刻停掉节奏并清空快照；
   *  - pacer 报告 done → 清空快照，渲染回退到 store 里的完整正文（视觉一致）。
   */
  useEffect(() => {
    const cur = pacerRef.current;
    if (!cur) return;
    const pmsg = path.find((x) => x.id === cur.id);
    if (!pmsg || pmsg.status === 'error' || pmsg.voiceMs) {
      stopPacer();
      return;
    }
    // R10：pacing 气泡也要先剥掉开头回显的时间标注（流式期间含半截标注），否则第一枚气泡会带 `[Mon ... CST]`
    const masked = stripEchoedTimestamp(maskStickerDirectives(pmsg.content ?? ''), {
      partial: pmsg.status === 'streaming',
    });
    const mode = msgChatMode(pmsg);
    const segments =
      mode === 'intimate'
        ? splitReplySegments(masked, 'intimate')
        : isLongReplyText(masked)
          ? masked.trim()
            ? [masked]
            : []
          : splitReplySegments(masked, 'daily');
    cur.pacer.update({
      segments,
      done: pmsg.status !== 'streaming',
      hasStickers: !!pmsg.stickers?.length,
    });
  }, [path, stopPacer]);

  /* ---------------- 微信式引用：把「引用卡 ↔ 原消息」接起来（2026-12-20，task-48） ----------------
   * 发送时只把 `{ label: '谁：原文摘要' }` 存进消息里，并没有原消息 id。这里按 label 在当前
   * 活动路径里反向找最近的候选：先精确比对「谁：摘要」（引用的一般都是刚发过的那条，同一个
   * label 有多条时取最近的一条），称呼后来被改过的旧数据回退到只比对「：」后面的正文摘要。
   * 找不到（原消息在别的分支/已删除）就不给引用卡挂跳转，原消息自然也不会出现「被引用」标记。 */
  const quoteLinks = useMemo(() => {
    const targets = new Map<string, string>(); // 引用消息 id → 被引用原消息 id
    const quotedBy = new Map<string, string[]>(); // 原消息 id → 引用它的消息 id[]
    const snippetOf = (content: string) => (content ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const labelOf = (c: (typeof path)[number]) => `${c.role === 'user' ? '我' : ownerName}：${snippetOf(c.content)}`;
    const bodyOf = (label: string) => {
      const cut = label.indexOf('：');
      return cut > 0 ? label.slice(cut + 1) : label;
    };
    for (let qi = 0; qi < path.length; qi++) {
      const q = path[qi];
      if (!q.quote?.label) continue;
      const label = q.quote.label;
      const wantBody = bodyOf(label);
      let found: (typeof path)[number] | null = null;
      // ① 精确比对 label：只往前找（引用的是已经出现过的消息）
      for (let ci = qi - 1; ci >= 0; ci--) {
        const c = path[ci];
        if (c.id === q.id) continue;
        if (labelOf(c) === label) {
          found = c;
          break;
        }
      }
      // ② 称呼改过 / 旧数据对不上：只比对正文摘要，仍优先引用之前的
      if (!found && wantBody) {
        for (let ci = qi - 1; ci >= 0; ci--) {
          const c = path[ci];
          if (c.id === q.id) continue;
          if (bodyOf(labelOf(c)) === wantBody) {
            found = c;
            break;
          }
        }
      }
      // ③ 跨分支引用（原消息排到了引用消息后面）：整条路径再找一遍精确 label
      if (!found) {
        for (let ci = 0; ci < path.length; ci++) {
          const c = path[ci];
          if (c.id === q.id) continue;
          if (labelOf(c) === label) {
            found = c;
            break;
          }
        }
      }
      if (!found) continue;
      targets.set(q.id, found.id);
      const list = quotedBy.get(found.id);
      if (list) list.push(q.id);
      else quotedBy.set(found.id, [q.id]);
    }
    return { targets, quotedBy };
  }, [path, ownerName]);

  /** 点引用卡 / 「被引用」标记后正在闪的那条原消息 id（约 1.4s 后自动清掉） */
  const [quoteHitId, setQuoteHitId] = useState<string | null>(null);
  const quoteHitTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (quoteHitTimer.current) window.clearTimeout(quoteHitTimer.current);
    },
    [],
  );
  /** 滚到某条消息并让它闪一下（引用卡 → 原消息，或「被引用」标记 → 引用它的消息） */
  const jumpToMessage = useCallback((targetId: string) => {
    const rows = document.querySelectorAll<HTMLElement>('[data-msg-row]');
    let row: HTMLElement | null = null;
    rows.forEach((r) => {
      if (r.getAttribute('data-msg-row') === targetId) row = r;
    });
    if (!row) return;
    const reduce =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    (row as HTMLElement).scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    setQuoteHitId(targetId);
    if (quoteHitTimer.current) window.clearTimeout(quoteHitTimer.current);
    quoteHitTimer.current = window.setTimeout(() => setQuoteHitId(null), 1400);
  }, []);

  /* ---------------- 进入聊天页：直接停在最后一条（2026-12-21） ----------------
   * 用户要求：「默认界面显示在最后聊天的那一句，不要接着聊那个提示」。
   * 原「上次停在这里 / 接着聊」续接卡整套删除；每次进入 /chat（含首次加载完成、从别的页面返回）
   * 都用 useLayoutEffect 在浏览器绘制前直接贴到最后一条，避免先闪一下顶部再跳到底。
   * 注意：ChatPage 在 AppLayout 里是常驻挂载的（非 /chat 时 display:none），所以不能只在
   * loaded 变化时做一次——必须等 isChatView 为真、布局可见时再贴底。
   * 之后的新消息/流式增长仍走下面的「平滑贴底（仅当原本就近底部时）」逻辑，不抢上翻阅读。 */
  const conversationId = conversation?.id ?? null;
  useLayoutEffect(() => {
    if (!loaded || !conversationId || !isChatView) return;
    const el = scrollRef.current;
    if (!el) return;
    /* 2026-12-21 二修（qa-m7 C.4 实测：48 行长会话刷新后差 539px）：
     * [data-msg-row] 用了 content-visibility:auto + contain-intrinsic-size:auto 96px，
     * 屏幕外的行先按 96px 估算参与布局。第一次 scrollTop=scrollHeight 之后，视口附近的行
     * 才按真实高度重排（长气泡/语音条 119~121px+），scrollHeight 变大而 scrollTop 留在旧值，
     * 于是「贴底」变成差几百像素；旧的 180ms 一次、且只在 gap<240 时补的写法兜不住。
     * 现在：进入后的头 ~1.8s 内逐帧钉在底部，直到连续几帧 gap≈0 布局稳定为止；
     * 用户一旦自己滚轮/触摸/按键/点按，立即让出控制权（不再钉住）。 */
    let raf = 0;
    let cancelled = false;
    let stableFrames = 0;
    let lastPinnedTop = -1;
    const startedAt = performance.now();
    const pin = () => {
      if (cancelled) return;
      const cur = scrollRef.current;
      if (!cur) return;
      const maxTop = Math.max(0, cur.scrollHeight - cur.clientHeight);
      cur.scrollTop = maxTop;
      setAtBottom(true);
      // 连续 4 帧 scrollHeight 不再变化且已贴底 → 认为布局稳定，停止逐帧钉底
      if (maxTop === lastPinnedTop) stableFrames += 1;
      else stableFrames = 0;
      lastPinnedTop = maxTop;
      const gap = cur.scrollHeight - cur.scrollTop - cur.clientHeight;
      if (gap <= 2 && stableFrames >= 4) return;
      if (performance.now() - startedAt > 1800) return;
      raf = window.requestAnimationFrame(pin);
    };
    const release = () => {
      cancelled = true;
      if (raf) window.cancelAnimationFrame(raf);
      raf = 0;
    };
    el.scrollTop = el.scrollHeight;
    setAtBottom(true);
    raf = window.requestAnimationFrame(pin);
    el.addEventListener('wheel', release, { passive: true });
    el.addEventListener('touchstart', release, { passive: true });
    el.addEventListener('pointerdown', release, { passive: true });
    el.addEventListener('keydown', release);
    return () => {
      release();
      el.removeEventListener('wheel', release);
      el.removeEventListener('touchstart', release);
      el.removeEventListener('pointerdown', release);
      el.removeEventListener('keydown', release);
    };
  }, [loaded, conversationId, isChatView]);

  /** 通话整屏中间那颗引用气泡：对方最后说的一句话（跳过通话卡那条占位文案） */
  const lastAssistantLine = useMemo(() => {
    const line =
      [...path]
        .reverse()
        .find(
          (m) =>
            m.role === 'assistant' &&
            m.content.trim() &&
            !m.call &&
            !/^（通话/.test(m.content.trim()) &&
            !/^⚠/.test(m.content.trim()),
        )?.content ?? '';
    const one = line.replace(/\s+/g, ' ').trim();
    return one.length > 46 ? `${one.slice(0, 46)}…` : one;
  }, [path]);

  // 平滑贴底：新消息 / 流式内容增长时都跟到底部（仅当用户已在底部附近，避免打断上翻阅读）
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 200;
    if (nearBottom) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [path, path[path.length - 1]?.content]);

  // 软键盘弹起/收起：可视视口高度变了就重新贴底一次。
  // 键盘弹起时布局视口往往不动，滚动高度却要重算，不补这一下最后一条消息就被挡住。
  // 只在「原本就在底部附近」时才跟，避免把正在上翻历史的人拽回来。
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let raf = 0;
    const onResize = () => {
      if (raf) window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => {
        const el = scrollRef.current;
        if (!el) return;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 240) {
          bottomRef.current?.scrollIntoView({ block: 'end' });
        }
      });
    };
    vv.addEventListener('resize', onResize);
    return () => {
      vv.removeEventListener('resize', onResize);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, []);

  /** 滚动位置 → 「回到底部」圆钮的显隐（贴底 80px 内就不显示） */
  const onListScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  };

  const scrollToBottom = () => {
    setAtBottom(true);
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  };

  /**
   * 点消息区：链接交给应用内浏览器；顺手把底部面板收起来（微信点空白也是收面板）。
   * 用容器级代理而不是改 Markdown 组件：改一处就能覆盖所有 <a>。
   */
  const onListClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest?.('a');
    if (a) {
      const href = a.getAttribute('href');
      if (href) {
        e.preventDefault();
        setBrowserUrl(href);
      }
      return;
    }
    if (attachOpen || stickerOpen || toolsOpen) {
      setAttachOpen(false);
      setStickerOpen(false);
      setToolsOpen(false);
    }
  };

  // PaiVoice 探活：只探一次，决定语音通话走独立页面还是旧浮层
  useEffect(() => {
    let alive = true;
    fetch('/api/paivoice/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => {
        if (!alive) return;
        setPaiVoice(s ? { up: !!s.up, wsUrl: String(s.wsUrl ?? '') } : { up: false, wsUrl: '' });
      })
      .catch(() => {
        if (alive) setPaiVoice({ up: false, wsUrl: '' });
      });
    return () => {
      alive = false;
    };
  }, []);

  // 大图查看器的 Esc：capture 阶段拦下，避免连抽屉一起关
  useEffect(() => {
    if (!photoView) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setPhotoView(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [photoView]);

  // 菜单现在是一块**锚定在消息旁边**的浮层（微信长按那种），
  // 关闭靠自己的全屏透明背板 + Esc，不再需要「点外部」的 document 监听。
  useEffect(() => {
    if (!menuForId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      closeMenu();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuForId]);

  // 菜单锚点：微信长按是「贴着这条消息弹出」，所以打开时要记住消息在屏幕上的位置
  const startPress = (id: string, el: HTMLElement | null, x: number, y: number) => {
    pressStartRef.current = { x, y };
    pressTimerRef.current = window.setTimeout(() => openMenu(id, el), 450);
  };
  const cancelPress = () => {
    pressStartRef.current = null;
    if (pressTimerRef.current != null) {
      clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };
  /** 手指轻微抖动不算滑动；超过 10px 才取消长按 */
  const movePress = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pressStartRef.current;
    if (!start) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancelPress();
  };
  const openMenu = (id: string, el: HTMLElement | null) => {
    // 锚点优先取**气泡本身**（而不是整行）：整行是满宽的，按它的中心算会把菜单
    // 摆到屏幕正中，而微信那种观感是贴着气泡边缘出来的
    const bubble = el?.querySelector('[data-bubble]') as HTMLElement | null;
    const target = bubble ?? el;
    if (target) {
      const r = target.getBoundingClientRect();
      setMenuRect({ top: r.top, bottom: r.bottom, left: r.left, width: r.width });
    } else {
      setMenuRect(null);
    }
    setMenuForId(id);
  };
  const closeMenu = () => {
    setMenuForId(null);
    setMenuRect(null);
  };

  const copyText = async (m: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(m.content);
    } catch {
      /* ignore */
    }
  };

  /** 朗读这条消息（系统 TTS；手机 WebView 一般自带中文语音） */
  const speakMessage = (m: ChatMessage) => {
    const text = m.content.replace(/<[^>]+>/g, ' ').trim();
    if (!text) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      u.rate = 1;
      window.speechSynthesis.speak(u);
    } catch {
      showFlash('这台设备不支持朗读');
    }
  };

  /** 轻提示：1.8 秒自己消失；连点两次重置计时，不会叠出两条 */
  const showFlash = (text: string) => {
    setFlash(text);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 1800);
  };

  /** M5 专注模式开关：写 localStorage（'focus' | 'daily'），轻提示对齐契约 */
  const toggleFocusMode = () => {
    const next = !focusMode;
    setFocusMode(next);
    try {
      localStorage.setItem('blueberry.focusMode', next ? 'focus' : 'daily');
    } catch {
      /* ignore */
    }
    showFlash(next ? '已进入专注 · 用工具做事' : '回到日常');
  };

  /**
   * M5 工具架「填模板」：只把模板填进输入框、不发送；
   * 置一次性「强制开工具」开关（下一条发送消费一次），聚焦并把光标放到末尾。
   */
  const fillFromRack = (item: RackItem) => {
    const template = item.template;
    setInput(template);
    persistDraft(template);
    forceToolsRef.current = true;
    setToolsOpen(false);
    setAttachOpen(false);
    setStickerOpen(false);
    showFlash('已填入，补充后发送');
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      try {
        el.setSelectionRange(template.length, template.length);
      } catch {
        /* ignore */
      }
    });
  };

  /** 「收进心动」用（三十四改）：写穿 momentsStore（本地乐观 + POST /api/moments） */
  const addMoment = useMomentsStore((s) => s.addMoment);

  /**
   * 长按消息 →「记进灵感库」：把这条消息原样存成一条灵感（标签「聊天」）。
   *
   * 落点和 AI 在对话里自己调 `wishlist_add` 是同一个（`plugin_wishlist`），
   * 所以进 /wishlist 就能看到、能改、能打标签。区别只是这一条是用户亲手挑的，
   * 不依赖模型有没有理解「记一下」。
   */
  const saveToLibrary = async (text: string) => {
    const content = text.trim().slice(0, 2000);
    if (!content) {
      showFlash('这条是空的，没什么可记');
      return;
    }
    try {
      const r = await fetch('/api/plugin-wishlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, tags: ['聊天'] }),
      });
      if (!r.ok) throw new Error('bad status');
      showFlash('已记进灵感库');
    } catch {
      showFlash('没存上，稍后再试');
    }
  };

  /**
   * 长按消息 →「收进心动」（三十四改）：把这句话收进 /moments 心动收藏。
   * 与「记进灵感库」并列——灵感库是收纳想法的，心动是专门存「TA 说的好话」的。
   */
  const saveToMoments = (text: string) => {
    const content = text.trim().slice(0, 2000);
    if (!content) {
      showFlash('这条是空的，没什么可收');
      return;
    }
    addMoment(content);
    showFlash('已收进心动');
  };

  /* ===================== 2026-12-20 双向语音：录音 → 转写 → 发送；助手回复 → 朗读 ===================== */

  /**
   * 把一条已经定稿的助手回复合成语音（MiniMax TTS，音色 baiqi_8787），成功后写进该消息的 meta
   * （voiceUrl / voiceMs）并落库。失败只打日志：文字照常显示，不显示语音气泡（不打扰聊天）。
   */
  const attachVoiceReply = async (assistantId: string) => {
    const cur = useChatStore.getState().conversation?.messages.find((m) => m.id === assistantId);
    const text = (cur?.content ?? '').trim();
    if (!text || cur?.status === 'error') return;
    setVoiceBusy('speaking');
    try {
      const res = await synthesizeVoice(text);
      if (!res?.url) return;
      await finalizeMessage(assistantId, { voiceUrl: res.url, voiceMs: res.ms });
      setAutoPlayVoiceId(assistantId);
    } catch (err) {
      console.warn('助手语音回复生成失败（文字回复不受影响）', err);
      setToolStatus('语音回复合成失败（文字回复不受影响）');
      window.setTimeout(() => setToolStatus(null), 3600);
    } finally {
      setVoiceBusy((v) => (v === 'speaking' ? null : v));
    }
  };

  /**
   * R9 收尾：把助手消息当前正文清洗成纯文本 + 最多 1 个贴图 key 后落定（done / error 共用）。
   *  - 落库 content 不再含 `[表情:…]` 指令；未知名字只删标记、不出贴图；
   *  - stickers 随 meta 落库（空数组会覆盖旧值，重写/重试后不会残留上一版贴图）；
   *  - TTS（attachVoiceReply）与自动消化读到的都是清洗后的正文。
   */
  const finalizeAssistantReply = async (
    assistantId: string,
    status: 'done' | 'error',
    errorText?: string,
  ) => {
    const curMsg = useChatStore.getState().conversation?.messages.find((m) => m.id === assistantId);
    if (!curMsg) return;
    const custom = useStickerStore.getState().stickers;
    const { text, stickers } = stripStickerDirectives(curMsg.content ?? '', (name) =>
      resolveStickerKey(name, STICKERS, custom),
    );
    const content = errorText ? `${text ? `${text}\n\n` : ''}${errorText}` : text;
    await finalizeMessage(
      assistantId,
      status === 'done' ? { content, stickers, status } : { content, status },
    );
  };

  /** 把一段录音转成文字并作为用户语音消息发出去，然后让助手用语音回复。 */
  const sendVoiceRecording = async (rec: VoiceRecording) => {
    if (busy || voiceBusy) return;
    setVoiceBusy('transcribing');
    try {
      const wav = await blobToWav16k(rec.blob);
      if (wav.ms < 300) {
        showFlash('录音太短了，多说一会儿再发');
        return;
      }
      const res = await transcribeVoice(wav.base64, { mime: 'audio/wav', ms: wav.ms });
      const text = (res.text ?? '').trim();
      if (!text) {
        showFlash('没听清，再说一遍？');
        return;
      }
      const conv = useChatStore.getState().conversation;
      if (!conv) return;
      const parentId =
        replyToId && conv.messages.some((m) => m.id === replyToId) ? replyToId : conv.activeMessageId;
      const q = quoteMsg;
      const userMsg: ChatMessage = {
        id: uid(),
        role: 'user',
        content: text,
        parentId,
        status: 'done',
        createdAt: Date.now(),
        quote: q ?? undefined,
        voiceMs: res.ms > 0 ? res.ms : wav.ms,
        voiceUrl: res.url,
        // 记下发送时的模式：这条语音及其回复以后都按它渲染
        chatMode,
      };
      setReplyToId(null);
      setQuoteMsg(null);
      await appendMessage(userMsg);
      setVoiceBusy(null);
      const base = parentId ? pathTo(conv, parentId).map(toPayload) : [];
      // 引用同时告诉模型「这条在接哪句话」
      const payloadUser = q ? { ...toPayload(userMsg), content: `（引用 ${q.label}）\n${text}` } : toPayload(userMsg);
      // 用户发的是语音 → 助手也用语音回（文字正文照样在字幕里逐字显示）
      await produceReply(text, userMsg.id, [...base, payloadUser], undefined, false, true);
    } catch (err) {
      setVoiceBusy(null);
      const msg = (err as Error)?.message || '未知错误';
      setToolStatus(`语音发送失败：${msg}`);
      window.setTimeout(() => setToolStatus(null), 3600);
    }
  };

  /** 结束录音：cancel=false → 转写并发送；true → 直接丢弃并关麦 */
  const finishRecording = (cancel = false) => {
    const rec = recorderRef.current;
    if (!rec) {
      setRecording(false);
      return;
    }
    recorderRef.current = null;
    setRecording(false);
    setRecordSec(0);
    if (cancel) {
      rec.cancel();
      return;
    }
    void rec
      .stop()
      .then((out) => {
        if (!out || out.blob.size === 0) {
          showFlash('没有录到声音，再试一次');
          return;
        }
        void sendVoiceRecording(out);
      })
      .catch((err) => {
        setToolStatus(`录音失败：${(err as Error)?.message || '未知错误'}`);
        window.setTimeout(() => setToolStatus(null), 3200);
      });
  };
  finishRecordingRef.current = finishRecording;

  /** 点胶囊里的麦克风：没在录 → 开录；正在录 → 结束并发送。已开着面板先收起。 */
  const toggleRecording = async () => {
    if (busy || voiceBusy) return;
    if (recording) {
      finishRecording(false);
      return;
    }
    if (!canRecordVoice()) {
      setToolStatus('当前浏览器不支持录音（需要麦克风权限与 MediaRecorder）');
      window.setTimeout(() => setToolStatus(null), 3000);
      return;
    }
    setAttachOpen(false);
    setStickerOpen(false);
    setToolsOpen(false);
    try {
      const rec = new VoiceRecorder();
      recorderRef.current = rec;
      await rec.start();
      recordStartRef.current = Date.now();
      setRecordSec(0);
      setRecording(true);
    } catch (err) {
      recorderRef.current = null;
      setRecording(false);
      setToolStatus(`无法开始录音：${(err as Error)?.message || '未知错误'}`);
      window.setTimeout(() => setToolStatus(null), 3200);
    }
  };

  /** 「语音回复」开关：每条回复都念 / 只在用户发语音时念 */
  const toggleVoiceReplyAll = () => {
    setVoiceReplyAll((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('blueberry.voiceReplyAll', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      showFlash(next ? '语音回复：每条都会念给你听' : '语音回复：发语音时才念');
      return next;
    });
  };

  /**
   * 发流式请求 + 接事件（M1：普通回复 /「继续写」/「重试」共用同一套接线）。
   * 只负责：发请求、把 delta/推理/工具/票卡/礼物/任务事件接到 assistantId 上、收尾落库、复位 busy；
   * 不负责建消息（调用方先 appendMessage 或复用已有消息）。
   */
  const runStream = async ({
    assistantId,
    context,
    userMessageId,
    intent,
    documents,
    forceTools,
    voiceReply,
  }: {
    assistantId: string;
    context: ChatPayloadMessage[];
    /** 情绪前置分析的幂等键（普通回复=用户消息 id；继续写=被续写回复所回应的那条 user id） */
    userMessageId?: string;
    /** 继续写：让后端允许 messages 末条是 assistant 并追加续写指令 */
    intent?: 'continue';
    documents?: ChatDocument[];
    /** M5 工具架：这条消息强制开工具（只由 send 传一次；继续写/重试不强制） */
    forceTools?: boolean;
    /** 双向语音：这条回复落定后合成语音挂到该消息上（用户发语音 / 开了「每条都念」时） */
    voiceReply?: boolean;
  }) => {
    setBusy(true);

    const controller = new AbortController();
    abortRef.current = controller;
    streamMsgRef.current = assistantId;
    // R9 回复节奏：本轮从进入 runStream 即开始计时（首条 800–2200ms）；pacing='off' 时不启用，保持旧行为直出流
    stopPacer();
    if (isPacingEnabled()) {
      const pacer = createReplyPacer({
        onChange: (snap) => {
          if (pacerRef.current?.id !== assistantId) return;
          if (snap.done) {
            pacerRef.current?.pacer.dispose();
            pacerRef.current = null;
            setPacing(null);
          } else {
            setPacing({ ...snap, id: assistantId });
          }
        },
      });
      pacerRef.current = { id: assistantId, pacer };
    }
    setToolStatus(null);
    // 新的一轮：清掉上一轮的工具进度（进度卡随本轮实时重建）
    setToolEvents([]);
    const forceToolsNow = forceTools === true;
    /**
     * 2026-12-20（真实 DeepSeek 测试发现）：上游模型偶发「卡住」——整个流 90 秒没有任何事件，
     * 前端会一直停在「正想…」忙碌态。客户端空闲看门狗：任一事件都会重置计时；超时自动断开
     * （后端 onClose 会 abort 上游），并把这条回复落成带「重试」的错误态。
     */
    const STREAM_IDLE_MS = 90_000;
    let idleTimer: number | null = null;
    let idleTimedOut = false;
    const touchStream = () => {
      if (idleTimer != null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        idleTimer = null;
        idleTimedOut = true;
        controller.abort();
      }, STREAM_IDLE_MS);
    };
    touchStream();

    const convId = useChatStore.getState().conversation?.id;
    // M6：流结束（done / abort / error）后刷新任务与产出物；onDone 与收尾共用一次，避免重复请求
    let workRefreshed = false;
    const refreshWorkAfterStream = () => {
      if (workRefreshed) return;
      workRefreshed = true;
      void refreshWork(convId);
    };
    const trimmed = context.length > 16 ? context.slice(-16) : context;
    /**
     * 把他记得的日常带进对话：把「数据中枢 / 上下文注入」那段上下文作为 system 消息拼在最前面。
     * 哪些来源参与、每个来源取几条、总字符预算，都沿用中枢里那份配置（我页的数据中枢是同一份），
     * 所以开关在那一处改，这里立刻生效。构建失败也不影响正常聊天。
     */
    let payload: ChatPayloadMessage[] = trimmed;
    try {
      const support = buildSupportContext();
      if (support.text) payload = [{ role: 'system', content: support.text }, ...trimmed];
    } catch {
      /* 读不到就照常聊 */
    }
    let didSaveCourses = false;
    /**
     * 流式增量按帧合并：模型可能每几十毫秒吐一次，逐条 setState 会把整页消息树
     * 重渲染几十次；这里先攒进 buffer，一帧最多刷一次。
     */
    let deltaBuf = '';
    let reasonBuf = '';
    let raf = 0;
    const flushStream = () => {
      raf = 0;
      if (deltaBuf) {
        const d = deltaBuf;
        deltaBuf = '';
        updateMessage(assistantId, (prev) => ({ content: prev.content + d }));
      }
      if (reasonBuf) {
        const r = reasonBuf;
        reasonBuf = '';
        updateMessage(assistantId, (prev) => ({ reasoning: (prev.reasoning ?? '') + r }));
      }
    };
    const scheduleFlush = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(flushStream);
    };
    /** 收尾时把还没出结果的工具调用落定：正常→done，出错→error（进度卡停住，不转圈） */
    const settleToolEvents = (failed = false) => {
      setToolEvents((prev) => {
        if (!prev.some((ev) => ev.status === 'running')) return prev;
        return prev.map((ev) =>
          ev.status === 'running' ? { ...ev, status: failed ? ('error' as const) : ('done' as const) } : ev,
        );
      });
    };
    // R9 表情包：本轮可用的表情名字（内置 12 个 emoji + 自定义表情包 name）随请求带给后端
    const stickerNames = collectStickerNames(STICKERS, useStickerStore.getState().stickers);
    await streamChat(payload, {
      signal: controller.signal,
      conversationId: convId,
      // 后端情绪前置分析拿它做幂等键：普通回复=用户消息 id；继续写=被续写回复的 user 父消息；重试沿用父消息
      userMessageId,
      ...(intent ? { intent } : {}),
      model: model ?? undefined,
      stationId: stationId ?? undefined,
      web,
      // 对白风格按请求带：存 localStorage，后端据此拼提示词（不依赖服务端设置）
      chatStyle: chatMode === 'intimate' ? 'immersive' : 'fragmented',
      chatMode,
      // 深聊 = 长对话；日常 = 短对话（不挂工具、纯文本口语回复）
      // M5：专注模式 / 工具架强制下也走长对话（后端才挂工具、才注入专注提示词）
      longChat: researchMode ? true : longChat || focusMode || forceToolsNow,
      // M5 专注模式：后端额外注入专注提示词（日常模式不传）
      focus: focusMode || undefined,
      // 项目知识库：只在当前项目里检索
      collectionId: activeProjectId ?? undefined,
      // 深度研究：强制联网 + 多步检索提示词
      research: researchMode || undefined,
      // 本轮附件：后端注入系统上下文，带页码/工作表引用
      documents: documents?.length ? documents : undefined,
      stickerNames,
      onDelta: (delta) => {
        touchStream();
        deltaBuf += delta;
        scheduleFlush();
      },
      onReasoning: (delta) => {
        touchStream();
        reasonBuf += delta;
        scheduleFlush();
      },
      onToolCall: (name, args) => {
        touchStream();
        if (name === 'save_courses') didSaveCourses = true;
        // 进度卡：之前的 running 标 done，再追加新的 running（toolStatus 只留给非工具类提示）
        setToolEvents((prev) => {
          const settled = prev.map((ev) =>
            ev.status === 'running' ? { ...ev, status: 'done' as const } : ev,
          );
          return [...settled, { id: uid(), name, args, status: 'running' as const }];
        });
      },
      onIncomingCall: () => {
        touchStream();
        // 只有模型自己决定要打才走到这里；begin() 自带「已在响铃/通话就不重复」的幂等
        triggerIncomingCall();
      },
      onGiftSent: ({ giftId, giftType, title }) => {
        touchStream();
        // 模型送了礼物：礼物卡挂到这条回复上（meta.gift 随消息一起存档），礼物盒列表静默刷新
        const known = ['flower', 'object', 'easter', 'keepsake'] as const;
        const t = (known as readonly string[]).includes(giftType) ? giftType : 'easter';
        updateMessage(assistantId, (prev) => ({
          gift: { giftId, giftType: t as (typeof known)[number], title },
          content: prev.content,
        }));
        void useGiftStore.getState().load();
      },
      onTaskSent: ({ taskId, title, note, dueAt }) => {
        touchStream();
        // 模型布置了小任务：任务卡挂到这条回复上（meta.task 随消息存档），灵动岛亮起
        updateMessage(assistantId, (prev) => ({
          task: { taskId, title, note, dueAt },
          content: prev.content,
        }));
        useTasksStore.getState().upsert({ id: taskId, title, note, dueAt });
      },
      onTicketSent: (ticket) => {
        touchStream();
        // 小剧场（夜航船 v4）：后端写完正文后推来票卡快照。挂到这条回复上即时渲染；
        // 收尾 finalizeMessage 会把 store 里的 ticket 一起序列化进 meta（meta.ticket），刷新后仍在。
        updateMessage(assistantId, (prev) => ({ ticket, content: prev.content }));
        setToolStatus(null);
      },
      onNeedsConfirm: (confirmId, toolName, summary) => {
        touchStream();
        setToolStatus(null);
        setConfirming({ confirmId, toolName, summary });
      },
      onDone: () => {
        touchStream();
        flushStream();
        setToolStatus(null);
        settleToolEvents(false);
        // R9：收尾前把 `[表情:名字]` 指令清洗掉，贴图 key 随 meta 落库
        void finalizeAssistantReply(assistantId, 'done');
        refreshWorkAfterStream();
      },
      onError: (msg) => {
        touchStream();
        flushStream();
        setToolStatus(null);
        settleToolEvents(true);
        void finalizeAssistantReply(assistantId, 'error', `⚠️ ${msg}`);
      },
    });

    // 图片识别已写入课程 → 同步课表
    if (didSaveCourses) void useTimetableStore.getState().reload();

    if (idleTimer != null) {
      window.clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (raf) window.cancelAnimationFrame(raf);
    flushStream();

    // 看门狗超时：后端已随客户端断开而中止上游；把这条回复落成错误态（可点下方「重试」）
    if (idleTimedOut) {
      settleToolEvents(true);
      await finalizeAssistantReply(assistantId, 'error', '⚠️ 等了很久没有回应，已自动停止（可点「重试」）');
    }
    const cur = useChatStore.getState().conversation?.messages.find((m) => m.id === assistantId);
    if (cur?.status === 'streaming') {
      await finalizeAssistantReply(assistantId, 'done');
    }
    // 收尾兜底：流结束还没落定的工具调用统一标 done（错误路径已在 onError 里标 error）
    settleToolEvents(false);
    // M6：abort / error / 正常收尾都在这里兜一次刷新（onDone 已刷过则跳过）
    refreshWorkAfterStream();

    abortRef.current = null;
    streamMsgRef.current = null;
    setBusy(false);

    // 双向语音：回复已定稿 → 合成语音并写进该消息的 meta（voiceUrl / voiceMs）。失败不影响文字回复。
    if (voiceReply && !idleTimedOut && !controller.signal.aborted) {
      const settled = useChatStore.getState().conversation?.messages.find((m) => m.id === assistantId);
      if (settled && settled.status !== 'error' && (settled.content ?? '').trim()) {
        void attachVoiceReply(assistantId);
      }
    }

    // 阶段 6：回复完成后后台消化（提取记忆 + 到阈值滚动摘要）；M7：真写入时挂回执
    autoDigest();
  };

  // 生成回复：本地意图优先 → 模型流式。context 为模型所见线性历史（以 user 结尾）。
  const produceReply = async (
    userText: string,
    parentId: string,
    context: ChatPayloadMessage[],
    documents?: ChatDocument[],
    forceTools?: boolean,
    voiceReply?: boolean,
  ) => {
    // 夜航船 v4：以 `$` 开头的是小剧场指令（如 `$暂停当前剧情，写一篇…`），必须交给服务端旁路；
    // 本地意图里的「写一篇…→添加待办」等正则会把它截胡（2026-12-17 QA 发现主聊 `$` 被拦）。
    // M5 BUG-M5-1（M7 顺带修）：专注模式下不拦截本地意图——工具架「记笔记/记待办/愿望清单」等
    // 以「记…/帮我记…」开头的模板会被 matchLocalIntent 当成待办截胡（只 POST /api/todos、不调工具）；
    // 专注模式全部交给 /api/chat/stream + 工具循环。日常模式（focusMode=false）M1 本地意图行为不变。
    // 2026-12-20：开源汇总的「加到汇总 / 检查更新」已进本地意图（assistant.ts，await），
    // 所以「把这个加到开源汇总：<GitHub 地址>」在任何模式下都会确定性进「工作台 → 开源」，
    // 不再依赖模式和工具；专注 / 工具架（forceTools）照旧走 /api/chat/stream。
    // 2026-12-20：助手回复记录「它所回应的那条用户消息」的对话模式（新消息=发送时的当前模式；
    // 重写/回滚/编辑/继续等对旧消息的衍生也沿用旧消息的模式，保证同组消息渲染一致）。请求侧仍按当前模式，见 runStream。
    const parentForMode = useChatStore.getState().conversation?.messages.find((x) => x.id === parentId);
    const replyMode: ChatMode = parentForMode ? msgChatMode(parentForMode) : chatMode;
    const local = focusMode || userText.trim().startsWith('$') ? null : await matchLocalIntent(userText);
    if (local !== null) {
      const localId = uid();
      await appendMessage({
        id: localId,
        role: 'assistant',
        content: local,
        parentId,
        status: 'done',
        createdAt: Date.now(),
        chatMode: replyMode,
      });
      // 本地意图的确定性回复也支持朗读（用户发语音 / 开了「每条都念」时）
      if (voiceReply) void attachVoiceReply(localId);
      return;
    }

    const assistantId = uid();
    await appendMessage({
      id: assistantId,
      role: 'assistant',
      content: '',
      parentId,
      status: 'streaming',
      createdAt: Date.now(),
      chatMode: replyMode,
    });
    await runStream({ assistantId, context, userMessageId: parentId, documents, forceTools, voiceReply });
  };

  /**
   * A1-2「继续写」：紧接某条 assistant 回复往下写。
   * 新助手消息挂在 m 下面（parentId = m.id），上下文 = 从根到 m 的线性路径（末条是 assistant），
   * 带 intent:'continue' 让后端允许 assistant 结尾；不触发本地意图、不新增 user 消息、不重头。
   */
  const continueReply = async (assistantMsg: ChatMessage) => {
    if (busy || assistantMsg.role !== 'assistant') return;
    const conv = useChatStore.getState().conversation;
    if (!conv) return;
    const assistantId = uid();
    await appendMessage({
      id: assistantId,
      role: 'assistant',
      content: '',
      parentId: assistantMsg.id,
      status: 'streaming',
      createdAt: Date.now(),
      // 续写沿用被续写那条回复的模式（旧消息无字段 → daily）
      chatMode: msgChatMode(assistantMsg),
    });
    await runStream({
      assistantId,
      context: pathTo(conv, assistantMsg.id).map(toPayload),
      // 情绪前置的幂等键沿用被续写回复所回应的那条 user 消息（没有就留空）
      userMessageId: assistantMsg.parentId ?? undefined,
      intent: 'continue',
    });
  };

  /**
   * A3「重试」：复用同一条错误 assistant 消息重新请求，不新建节点、不重发用户消息。
   * 断网时 appendMessage 的 POST 也可能失败（本地有、库里没行）：流式前顺手按 id 幂等补建
   * （后端按 id/clientId 去重，已存在就返回已有行），父 user 消息与本回复都补。
   */
  const retryFailed = async (m: ChatMessage) => {
    if (busy || m.role !== 'assistant' || m.status !== 'error') return;
    const conv = useChatStore.getState().conversation;
    if (!conv) return;
    const parentId = m.parentId;
    const parentMsg = parentId ? conv.messages.find((x) => x.id === parentId) : undefined;
    // 父消息在本地找不到（极端的加载不完整/悬空）：拿不到用户原话，只能退化为空上下文重试；
    // 这时若后端拒绝空 messages，会再次落到错误气泡，不会破坏树结构。
    const parentIsAssistant = parentMsg?.role === 'assistant';

    // 复用 m：清掉旧错误文案与旧推理，回到 streaming（不新增节点）
    // 2026-12-20：重试沿用这条回复原本的模式（旧消息/无字段沿用父消息 → 都没有按 daily），不随当前全局模式变
    const replyMode: ChatMode = m.chatMode ?? (parentMsg ? msgChatMode(parentMsg) : 'daily');
    // R9：重试清掉上一轮的贴图（否则新回复流式期间会先闪出旧贴图）
    await finalizeMessage(m.id, { content: '', reasoning: '', status: 'streaming', chatMode: replyMode, stickers: [] });

    try {
      // 幂等补建父 user 消息（父是 assistant 时，即「继续写」失败的重试，父消息本就在库里，不用补）
      if (parentMsg && parentMsg.role === 'user') {
        await createMessageApi(conv.id, {
          id: parentMsg.id,
          role: 'user',
          content: parentMsg.content,
          parentId: parentMsg.parentId ?? null,
          status: 'done',
          meta: serializeMeta(parentMsg),
          clientId: parentMsg.id,
        });
      }
      // 幂等补建本 assistant 行（已存在时后端返回已有 id，不会重复插入）
      await createMessageApi(conv.id, {
        id: m.id,
        role: 'assistant',
        content: '',
        parentId: parentId ?? null,
        status: 'streaming',
        clientId: m.id,
      });
    } catch (err) {
      // 补建失败不挡重试：流式请求还会再试一次；终稿由 finalizeMessage 兜底写回
      console.error('重试前补建消息失败', err);
    }

    // 上下文 = 父消息那条路径；父是 assistant（继续写失败）时要带 intent:'continue'，否则后端会拒绝 assistant 结尾
    const context = parentId ? pathTo(conv, parentId).map(toPayload) : [];
    await runStream({
      assistantId: m.id,
      context,
      userMessageId: parentIsAssistant ? (parentMsg?.parentId ?? undefined) : (parentId ?? undefined),
      intent: parentIsAssistant ? 'continue' : undefined,
    });
  };

  // 选择图片 → 上传（读 base64 供模型/展示 + 落盘后端拿 URL）
  const pickImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    for (const f of Array.from(files).slice(0, 4)) {
      try {
        const img = await uploadImage(f);
        setPendingImages((prev) => [...prev, img]);
        if (img.warning) {
          setToolStatus(img.warning);
          setTimeout(() => setToolStatus(null), 5000);
        }
      } catch (e) {
        setToolStatus(`图片上传失败：${(e as Error).message}`);
        setTimeout(() => setToolStatus(null), 3000);
      }
    }
  };

  // 选择文件：图片走图片上传，其他类型暂不支持
  const pickFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    for (const f of Array.from(files).slice(0, 4)) {
      if (isImageFile(f.name, f.type)) {
        try {
          const img = await uploadImage(f);
          setPendingImages((prev) => [...prev, img]);
          if (img.warning) {
            setToolStatus(img.warning);
            setTimeout(() => setToolStatus(null), 5000);
          }
        } catch (e) {
          setToolStatus(`图片上传失败：${(e as Error).message}`);
          setTimeout(() => setToolStatus(null), 3000);
        }
      } else {
        try {
          const data = await new Promise<string>((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result || ''));
            r.onerror = () => reject(new Error('读取文件失败'));
            r.readAsDataURL(f);
          });
          const { text, pages, kind, chars } = await parseWorldbookDocument({ name: f.name, data });
          setPendingDocs((prev) => [
            ...prev.slice(0, 2),
            { name: f.name, text, pages, kind, chars },
          ]);
          setToolStatus(
            `已加入「${f.name}」${pages ? `（${pages} ${kind === 'sheet' ? '个工作表' : '页'}）` : ''}，发送时会带页码引用`,
          );
          setTimeout(() => setToolStatus(null), 3000);
        } catch (e) {
          setToolStatus(`文件解析失败：${(e as Error).message}`);
          setTimeout(() => setToolStatus(null), 3000);
        }
      }
    }
  };

  // 发图分流（仿 Operit）：配置了识图模型且当前模型不是它时，先用视觉模型把图转文字；否则直发图
  const describeIfNeeded = async (
    dataUrls: string[],
  ): Promise<{ text: string; direct: boolean }> => {
    const useVision = !!vision?.model && vision.model !== model;
    if (!useVision) return { text: '', direct: true };
    const parts = await Promise.all(
      dataUrls.map(async (d) => {
        try {
          return (await describeImage(d)).text.trim();
        } catch (e) {
          return `识图失败：${(e as Error).message}`;
        }
      }),
    );
    const valid = parts.filter(Boolean);
    return { text: valid.length ? `\n\n[图片内容]：${valid.join('；')}` : '', direct: false };
  };

  /** 发起通话：先进「呼叫中」等他接，他也可能不方便不接。
   *  ?call=answered / ?call=missed 可强制本次结果，方便验收两种分支。 */
  const startCall = (kind: CallKind) => {
    // 通话浮层是整屏的，把「+」/表情面板收掉，挂断后回到干净的聊天页
    setAttachOpen(false);
    setStickerOpen(false);
    setToolsOpen(false);
    const forced = new URLSearchParams(window.location.search).get('call');
    useCallSession.getState().begin({
      direction: 'outgoing',
      kind,
      forcedOutcome: forced === 'missed' ? 'missed' : forced === 'answered' ? 'answered' : null,
    });
  };

  /** 挂断 / 拒接 / 未接统一交给 callSession：落库 + 推通话卡片 + 没接成时让他追问一句 */
  const endCall = (result: CallResult) => {
    useCallSession.getState().finish(result.state, result.seconds);
  };

  const send = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if ((!text && pendingImages.length === 0 && pendingDocs.length === 0) || busy) return;
    // R10：真的发出去了 → Enter 一次性提示完成使命，落盘不再出现
    dismissEnterHint();
    const contentText = text || (pendingDocs.length ? '请阅读并分析我上传的文件。' : '');
    const docs = pendingDocs;
    setInput('');
    clearDraft();

    const conv = useChatStore.getState().conversation;
    if (!conv) return;

    // 若正在「回复某条」，就从那条分支；否则接在当前叶子后
    const parentId =
      replyToId && conv.messages.some((m) => m.id === replyToId)
        ? replyToId
        : conv.activeMessageId;
    // 识图分流：direct=true 直发图；否则图转文字、消息里只留 url 展示（不把 base64 给主模型）
    const dataUrls = pendingImages
      .map((i) => i.dataUrl ?? i.url)
      .filter((x): x is string => !!x);
    const { text: imgText, direct } = dataUrls.length
      ? await describeIfNeeded(dataUrls)
      : { text: '', direct: true };

    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      content: contentText + imgText,
      parentId,
      status: 'done',
      createdAt: Date.now(),
      // 引用：贴在气泡上方那张灰底小卡片（微信同款），会随 meta 一起落库
      quote: quoteMsg ?? undefined,
      // 记下发送时的模式：这条消息及其回复以后都按它渲染（切换按钮只影响之后的新消息）
      chatMode,
      images: pendingImages.length
        ? pendingImages.map((i) => (direct ? i : { ...i, dataUrl: undefined }))
        : undefined,
    };
    setPendingImages([]);
    setPendingDocs([]);
    await appendMessage(userMsg);
    setReplyToId(null);

    const base = parentId ? pathTo(conv, parentId).map(toPayload) : [];
    // 引用同时告诉模型「这条在接哪句话」，否则「这句什么意思」它没法对上下文
    const payloadUser = quoteMsg
      ? { ...toPayload(userMsg), content: `（引用 ${quoteMsg.label}）\n${userMsg.content}` }
      : toPayload(userMsg);
    setQuoteMsg(null);
    // 工具架「填模板」置的一次性开关：只随这条消息强制开工具，发完即清
    const forceTools = forceToolsRef.current;
    forceToolsRef.current = false;
    // 开了「语音回复：每条都念」→ 这条文字回复也让助手念出来
    await produceReply(contentText, userMsg.id, [...base, payloadUser], docs, forceTools, voiceReplyAll);
  };

  /**
   * 会话里「最新的一条」正文（AI 回复也算）——用来检测忌口 / 过敏命中。
   * 取 createdAt 最大的那条而不是数组末位：消息是棵树，末位未必是最新的。
   */
  const latestMsgText = useChatStore((s) => {
    const ms = s.conversation?.messages;
    if (!ms || ms.length === 0) return '';
    let last = ms[0];
    for (const m of ms) if ((m.createdAt ?? 0) >= (last.createdAt ?? 0)) last = m;
    return last.content ?? '';
  });

  /**
   * 命中检测（需求 §3）：**输入框草稿 + 最新一条消息**都扫。
   * 自己打字会即时提示，AI 回复里提到也会拦下来。
   * 前端本地匹配只为即时反馈，档案本身以 `GET /api/diet/profile` 为准。
   */
  const dietHits = useMemo(
    () => matchDietHits(`${input}\n${latestMsgText}`, dietProfile),
    [input, latestMsgText, dietProfile],
  );

  // 发送表情包：内置 emoji 贴图与自定义图片贴图都要触发角色回复（2026-12-20：只发表情包也要回复！）
  const sendSticker = async (key: string) => {
    if (busy) return;
    // R10：发表情贴图也算「用输入条发过消息」→ 收起 Enter 提示并记已见
    dismissEnterHint();
    const conv = useChatStore.getState().conversation;
    if (!conv) return;
    const isImageUrl = key.startsWith('/') || key.startsWith('http');

    // 内置 emoji：content 存 emoji，模型按文字理解；2026-12-20 起和自定义图片贴图一样让角色接话（只回复一次）
    if (!isImageUrl) {
      const userMsg: ChatMessage = {
        id: uid(),
        role: 'user',
        content: key,
        parentId: conv.activeMessageId,
        status: 'done',
        sticker: key,
        createdAt: Date.now(),
        chatMode,
      };
      await appendMessage(userMsg);
      // 与自定义图片贴图同一套上下文构造：当前活跃分支 + 这条贴图消息；parentId = 贴图消息 id
      const base = conv.activeMessageId ? pathTo(conv, conv.activeMessageId).map(toPayload) : [];
      await produceReply('[表情包]', userMsg.id, [...base, toPayload(userMsg)]);
      return;
    }

    // 自定义图片贴图：拉回 base64，再按识图分流（直发图 or 转文字）
    let dataUrl: string | undefined;
    try {
      dataUrl = await urlToDataUrl(key);
    } catch (e) {
      setToolStatus(`表情包读取失败：${(e as Error).message}`);
      setTimeout(() => setToolStatus(null), 3000);
    }

    const { text: imgText, direct } = dataUrl
      ? await describeIfNeeded([dataUrl])
      : { text: '', direct: true };

    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      content: '[表情包]' + imgText,
      parentId: conv.activeMessageId,
      status: 'done',
      sticker: key,
      createdAt: Date.now(),
      chatMode,
      images: dataUrl ? [{ url: key, ...(direct ? { dataUrl } : {}) }] : undefined,
    };
    await appendMessage(userMsg);

    const base = conv.activeMessageId ? pathTo(conv, conv.activeMessageId).map(toPayload) : [];
    await produceReply('[表情包]', userMsg.id, [...base, toPayload(userMsg)]);
  };

  // 在聊天里送礼物（2026-11-18）：礼物本体落礼物盒（未拆等拆），消息流落礼物卡，然后让对方接话
  const sendGift = async (input: NewGift) => {
    if (busy) return;
    const conv = useChatStore.getState().conversation;
    if (!conv) return;
    const g = useGiftStore.getState().addGift(input);
    const text = `[礼物] 送出一份「${input.title}」`;
    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      content: text,
      parentId: conv.activeMessageId,
      status: 'done',
      gift: { giftId: g.id, giftType: g.giftType, title: g.title },
      createdAt: Date.now(),
      chatMode,
    };
    await appendMessage(userMsg);
    const base = conv.activeMessageId ? pathTo(conv, conv.activeMessageId).map(toPayload) : [];
    await produceReply(text, userMsg.id, [...base, toPayload(userMsg)]);
  };

  // 重新生成：为该 assistant 建 sibling（同 parentId），旧回复保留。
  // M1 边界（2026-12-17 复查）：父节点是 assistant 的消息 = 「继续写」出来的续写节点。
  // 重写它 = 在父助手下面再生成一个续写兄弟（带 intent:'continue'，旧续写节点保留可切换），
  // 不能走 produceReply：否则上下文末条是 assistant 却没带 intent（后端拒绝），
  // 而且会拿助手正文去跑 matchLocalIntent / `$` 判断，命中时被截胡成一条假回复、重写直接坏掉。
  const regenerate = async (assistantMsg: ChatMessage) => {
    if (busy || !conversation) return;
    const parentId = assistantMsg.parentId;
    if (!parentId) return;
    const parentMsg = conversation.messages.find((m) => m.id === parentId);
    if (!parentMsg) return;
    if (parentMsg.role === 'assistant') {
      await continueReply(parentMsg);
      return;
    }
    await produceReply(
      parentMsg.content,
      parentId,
      pathTo(conversation, parentId).map(toPayload),
    );
  };

  // 回滚到此处：从这条 user 消息重新生成回复（新分支，旧分支保留）。
  const rollback = async (userMsg: ChatMessage) => {
    if (busy || !conversation) return;
    await produceReply(
      userMsg.content,
      userMsg.id,
      pathTo(conversation, userMsg.id).map(toPayload),
    );
  };

  // 回复：从这条 assistant 消息往下开新分支，聚焦输入框。
  const startReply = (assistantMsg: ChatMessage) => {
    setReplyToId(assistantMsg.id);
    inputRef.current?.focus();
  };

  const cancelReply = () => setReplyToId(null);

  /**
   * 引用（2026-10-18 新增，替代被删掉的「形态预览」）。
   *
   * 和「回复」不是一回事：回复是从那条往下**开分支**继续聊；
   * 引用是把原话贴在**下一条消息上方**（微信那种灰底引用条），方便「你刚说的这句什么意思」。
   * 摘要带说话人前缀，既给人看，也会在发给模型时作为上下文前缀。
   */
  const startQuote = (msg: ChatMessage) => {
    const who = msg.role === 'user' ? '我' : ownerName;
    // R10：引用助手消息时摘要也先剥回显时间戳（用户消息原样），引用条/引用卡不再把 `[Mon ... CST]` 带回对话
    const source = msg.role === 'assistant' ? stripEchoedTimestamp(msg.content) : msg.content;
    const snippet = source.replace(/\s+/g, ' ').trim().slice(0, 60);
    setQuoteMsg({ label: `${who}：${snippet}` });
    inputRef.current?.focus();
  };
  const cancelQuote = () => setQuoteMsg(null);

  const startEdit = (msg: ChatMessage) => {
    setEditingId(msg.id);
    setEditText(msg.content);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditText('');
  };

  // 编辑：user 消息 = 就地改写 + 重新生成（编辑并重发）；assistant 消息 = 只改内容。
  const saveEdit = async (msg: ChatMessage) => {
    const text = editText.trim();
    if (!text || !conversation) return;
    setEditingId(null);
    setEditText('');

    await finalizeMessage(msg.id, { content: text });

    if (msg.role === 'assistant') return;

    const base = msg.parentId ? pathTo(conversation, msg.parentId).map(toPayload) : [];
    await produceReply(text, msg.id, [...base, { role: 'user', content: text }]);
  };

  // 分支切换：把 activeMessageId 指到相邻兄弟分支的叶子。
  const switchBranch = (msg: ChatMessage, direction: 1 | -1) => {
    if (!conversation) return;
    const siblings = msg.parentId
      ? childrenOf(conversation, msg.parentId)
      : conversation.messages.filter((x) => x.parentId === null);
    if (siblings.length <= 1) return;
    const curIdx = siblings.findIndex((s) => s.id === msg.id);
    if (curIdx < 0) return;
    const nextIdx = (curIdx + direction + siblings.length) % siblings.length;
    void setActiveMessage(leafOf(conversation, siblings[nextIdx].id));
  };

  const stop = () => {
    abortRef.current?.abort();
    if (streamMsgRef.current) {
      // R9：手动停止也走统一收尾（清洗表情指令 + 贴图落库）
      void finalizeAssistantReply(streamMsgRef.current, 'done');
    }
    setToolStatus(null);
    setBusy(false);
  };

  const answerConfirm = async (decision: 'allow' | 'deny') => {
    if (!confirming) return;
    const id = confirming.confirmId;
    setConfirming(null);
    try {
      await confirmAgent(id, decision);
    } catch (e) {
      console.error(e);
    }
  };

  /** M6：当前会话最新任务（按 createdAt 最大；done/cancelled 也显示，直到有更新的任务） */
  const latestTask = useMemo(() => {
    let best: WorkTaskDTO | null = null;
    for (const t of workTasks) if (!best || t.createdAt > best.createdAt) best = t;
    return best;
  }, [workTasks]);
  /** 挂在最新任务下的产出物：优先按 taskId 匹配；模型没带 taskId 时用「任务创建之后」的产出物兜底 */
  const taskArtifacts = useMemo(() => {
    if (!latestTask) return [] as ArtifactMeta[];
    const linked = workArtifacts.filter((a) => a.taskId === latestTask.id);
    if (linked.length) return linked;
    return workArtifacts.filter((a) => !a.taskId && a.createdAt >= latestTask.createdAt);
  }, [latestTask, workArtifacts]);
  /** M10：横幅文案（为 0 的段省略；如「工作线程：1 个在跑 · 2 个待查看」） */
  const threadBannerText = `工作线程：${[
    threadRunningCount > 0 ? `${threadRunningCount} 个在跑` : null,
    threadUnreadCount > 0 ? `${threadUnreadCount} 个待查看` : null,
  ]
    .filter(Boolean)
    .join(' · ')}`;

  // 2026-12-19 左竖栏（LeftRail）：顶栏控件搬进竖栏后，由竖栏发意图、这里消费；
  // 同时把对话模式/专注/线程小点/产出物数量镜像给竖栏显示激活态。
  const railIntent = useRailStore((s) => s.intent);
  const railSeq = useRailStore((s) => s.seq);
  const railSync = useRailStore((s) => s.sync);
  const railHandledSeq = useRef(0);
  useEffect(() => {
    railSync({
      mode: chatMode,
      focus: focusMode,
      threadsDot: threadRunningCount > 0 || threadUnreadCount > 0,
      artifactsCount: workArtifacts.length,
    });
  }, [railSync, chatMode, focusMode, threadRunningCount, threadUnreadCount, workArtifacts.length]);
  useEffect(() => {
    if (!railIntent || railSeq === railHandledSeq.current) return;
    railHandledSeq.current = railSeq;
    switch (railIntent) {
      case 'search':
        setSearchOpen(true);
        break;
      case 'call':
        startCall('voice');
        break;
      case 'todo':
        setTodoOpen(true);
        break;
      case 'threads':
        navigate('/workbench?tab=threads');
        break;
      case 'artifacts':
        navigate('/workbench?tab=artifacts');
        break;
      case 'toggle-mode':
        toggleChatMode();
        break;
      case 'focus':
        toggleFocusMode();
        break;
    }
    useRailStore.getState().clearIntent();
    // 只在竖栏发来新意图时触发一次；回调取当次渲染的最新闭包
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [railIntent, railSeq]);

  return (
    <div
      className="relative flex h-full flex-col bg-chat-bg text-foreground"
      style={
        chatBackground
          ? {
              backgroundImage: `url(${chatBackground})`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
            }
          : undefined
      }
    >
      {chatBackground && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0 bg-background/55 backdrop-blur-[1.5px]"
        />
      )}
      {/* 「已记进灵感库」的轻提示：portal 到 body、z 高于抽屉，免得被消息层盖住 */}
      {flash &&
        createPortal(
          <div
            data-testid="chat-flash"
            className="pointer-events-none fixed inset-x-0 bottom-[96px] z-[1500] flex justify-center px-6"
          >
            <span className="animate-bb-pop rounded-full bg-foreground/90 px-3.5 py-1.5 text-[12px] font-medium text-background shadow-[0_8px_24px_-10px_hsl(var(--shadow-color)/0.55)]">
              {flash}
            </span>
          </div>,
          document.body,
        )}
      {/* 灵动岛（三十五改）：有未完成小任务时亮在顶栏正下方，点开展开操作。
          M10：工作线程横幅出现时下移，保证「横幅在顶栏下方、任务岛上方」互不遮挡 */}
      {isChatView && (
        <TaskIsland
          top={
            threadBannerVisible
              ? focusMode
                ? 'calc(var(--safe-t, 0px) + 188px)'
                : 'calc(var(--safe-t, 0px) + 146px)'
              : undefined
          }
        />
      )}
      {/* 顶栏（2026-11-09）：**悬浮置顶在聊天消息之上**，自身不带任何底色 / 遮罩，
          消息滚动时会从按钮与头像后面透出来。用 absolute 脱离文档流，消息区靠等高 pt 让开首屏。
          pointer-events-none + 各按钮 pointer-events-auto：空白处的点击照样能落到底下的气泡上。
          2026-11-10：控件统一 `border-chat-line + shadow-md`（对齐「回到底部」圆钮），
          靠描边和投影跟平的消息气泡拉开层次，而不是给整条导航栏铺底色。 */}
      {isChatView && (
      <div
        data-testid="chat-topbar"
        className="pointer-events-none absolute inset-x-0 top-0 z-30 flex min-h-[104px] items-center gap-2.5 bg-transparent px-3 sm:px-4"
        // 刘海 / 挖孔 / 全屏时把按钮往下压，别被状态栏盖住（普通标签页 --safe-t = 0，布局不变）
        style={{ paddingTop: 'var(--safe-t, 0px)' }}
      >
        {/* 2026-12-19：今日小票 / 模型 / 对话模式 / 专注 这几个控件已搬进左竖栏（LeftRail）。 */}
        {/* 会话名字区（2026-12-20 改版）：大头像（单击进心潮）+ 线路呼吸灯（只读）+ 备注药丸（只读）。
            旧的「双击拍一拍 / 点名字进心潮 / 点心情灯开浮层」都移除（看内心统一走点头像）。 */}
        <div
          data-testid="chat-title-slot"
          className="pointer-events-none absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center"
        >
          <span className="pointer-events-auto relative inline-flex">
            <button
              type="button"
              onClick={() => navigate('/xinchao')}
              data-testid="chat-partner-avatar"
              aria-label={`进入${ownerName}的心潮`}
              title={`进入${ownerName}的心潮`}
              className={cn(
                'relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full border border-chat-line bg-chat-pill shadow-md transition',
                'hover:opacity-90 active:scale-[0.94]',
                'focus:outline-none focus-visible:ring-2 focus-visible:ring-chat-accent/60',
              )}
            >
              <AvatarContent value={partnerAvatar} className="h-full w-full text-[32px]" />
            </button>
            {/* 头像旁线路呼吸灯：只有灯在，只显示线路「顺畅 / 缓慢 / 不畅」，不可点击 */}
            <ConnDot />
            {playing && (
              <svg
                data-testid="headphone-overlay"
                viewBox="0 0 84 84"
                fill="none"
                aria-hidden
                className="pointer-events-none absolute -inset-3 h-[calc(100%+24px)] w-[calc(100%+24px)] text-chat-accent"
              >
                <path d="M13 30 a29 29 0 0 1 58 0" stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
                <rect x="6" y="28" width="14" height="32" rx="8" fill="currentColor" />
                <rect x="64" y="28" width="14" height="32" rx="8" fill="currentColor" />
              </svg>
            )}
          </span>
          {/* 备注（名字）只展示、不可点：圆角药丸底图（2026-12-20 用户要求「备注取消点击并且加一个底图」） */}
          <div className="mt-1 flex items-center">
            <span
              data-testid="chat-title"
              className="pointer-events-none inline-flex min-h-7 max-w-[200px] items-center justify-center rounded-full border border-chat-line/80 bg-chat-pill/85 px-3 py-1 shadow-sm backdrop-blur-md md:max-w-[380px]"
            >
              <span className="min-w-0 truncate text-[15px] font-semibold tracking-tight text-foreground">
                {displayName || '白起'}
              </span>
            </span>
          </div>
        </div>
        {/* 右侧按钮组（通话 / 搜索 / 工作线程 / 工作台 / 产出物）已全部搬进左竖栏（LeftRail）；
            通话/清单在「+」面板里，线程/产出物在工作台 tab 里。 */}
      </div>
      )}

      {/* M10 工作线程横幅：顶栏正下方、任务岛上方；有运行中或待查看线程时出现，不遮输入区（消息区 pt 同步让出） */}
      {isChatView && threadBannerVisible && (
        <div
          data-testid="chat-thread-banner"
          className="pointer-events-none absolute inset-x-0 z-30 px-4"
          style={{ top: 'calc(var(--safe-t, 0px) + 104px)' }}
        >
          <div className="pointer-events-auto mx-auto flex h-9 w-full max-w-[430px] items-center gap-2 rounded-full border border-chat-line bg-chat-pill/95 px-3 text-[12px] text-chat-pill-fg shadow-md backdrop-blur-md">
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-chat-accent" aria-hidden />
            <span data-testid="chat-thread-banner-text" className="min-w-0 flex-1 truncate">
              {threadBannerText}
            </span>
            <button
              type="button"
              onClick={openThreads}
              data-testid="chat-thread-open"
              className="shrink-0 rounded-full bg-chat-accent/15 px-2 py-1 text-[11px] font-medium text-chat-accent transition hover:bg-chat-accent/25 active:scale-95"
            >
              查看
            </button>
          </div>
        </div>
      )}

      {/* M5 专注条：专注模式时贴在顶栏正下方（不占顶栏高度、不遮首条消息——消息区 pt 会同步让出这条）；点「回日常」退出 */}
      {isChatView && focusMode && (
        <div
          data-testid="focus-bar"
          className="pointer-events-none absolute inset-x-0 z-30 px-4"
          style={{ top: threadBannerVisible ? 'calc(var(--safe-t, 0px) + 146px)' : 'calc(var(--safe-t, 0px) + 104px)' }}
        >
          <div className="pointer-events-auto mx-auto flex h-9 w-full max-w-[430px] items-center gap-2 rounded-full border border-chat-accent/30 bg-chat-pill/95 px-3 text-[12px] text-chat-pill-fg shadow-md backdrop-blur-md">
            <Target className="h-3.5 w-3.5 shrink-0 text-chat-accent" aria-hidden />
            <span className="shrink-0 font-medium text-chat-accent">专注中</span>
            <span className="min-w-0 flex-1 truncate text-chat-meta">
              {toolStatus ?? '用工具做事 · 任务与产出会出现在消息区'}
            </span>
            <button
              type="button"
              onClick={() => navigate('/workbench')}
              data-testid="chat-focus-workbench"
              className="shrink-0 rounded-full border border-chat-line px-2 py-1 text-[11px] font-medium text-chat-pill-fg transition hover:bg-chat-line active:scale-95"
            >
              工作台
            </button>
            <button
              type="button"
              onClick={toggleFocusMode}
              data-testid="chat-focus-exit"
              className="shrink-0 rounded-full bg-chat-accent/15 px-2 py-1 text-[11px] font-medium text-chat-accent transition hover:bg-chat-accent/25 active:scale-95"
            >
              回日常
            </button>
          </div>
        </div>
      )}

      {/* 消息列表 + 右下角「回到底部」圆钮。
          pt 必须等于上面 topbar 的 min-h（104px）：首屏内容不被压住，
          往上滚时消息又能穿过透明的顶栏、从按钮后面透出来 */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          data-testid="chat-scroller"
          onScroll={onListScroll}
          onClick={onListClick}
          className="scrollbar-thin relative z-[1] h-full overflow-y-auto overscroll-contain bg-transparent px-4"
          // 顶部留 104px 给悬浮顶栏，再叠一层安全区，消息不会被刘海/状态栏切掉；
          // 2026-12-20：输入条与 + 面板改为文档流内（微信式：+ 把输入条顶上去），不再盖在消息上，
          // 这里只留一点呼吸边距；手势条安全区改由输入条/面板自己承担
          style={{
            // M5 专注条打开时多让出 40px；M10 工作线程横幅出现时再让出 42px，首条消息不被压住
            paddingTop: `calc(${104 + (focusMode ? 40 : 0) + (threadBannerVisible ? 42 : 0)}px + var(--safe-t, 0px))`,
            paddingBottom: '12px',
          }}
        >
          <div className="mx-auto w-full max-w-3xl">
        {!loaded ? (
          <div className="flex items-center justify-center py-20 text-sm text-chat-meta">
            加载中…
          </div>
        ) : loadError || loadRetrying ? (
          /**
           * R10（2026-12-21）历史加载三态里的「失败」态：慢网/断网/接口报错时不再永远停在「加载中…」。
           *  - `!loaded` → 上面的加载中；
           *  - `loaded && (loadError || loadRetrying)` → 本错误卡（不会同时出现「加载中…」）；
           *  - `loaded && !loadError` → 正常消息流。
           * 重试：`retryLoad` → `useChatStore.getState().load()`；load 一开始会清掉 store 的 loadError，
           * 所以这里用本地 `loadRetrying` 把错误卡留在原地（文案变「正在重新拉取消息…」、按钮禁用），
           * 直到成功（loadError=false → 消息恢复）或再次失败（loadError=true、loadRetrying=false）。
           * 输入条在下方独立渲染，错误态时仍可见/可用（不阻塞切会话、看草稿）。
           */
          <div
            data-testid="chat-load-error"
            role="alert"
            className="mx-auto mt-8 flex max-w-sm flex-col items-center gap-1.5 rounded-2xl border border-chat-line/70 bg-chat-card/60 px-6 py-6 text-center"
          >
            <XCircle className="mb-1 h-7 w-7 text-chat-meta" aria-hidden />
            <p className="text-sm font-medium text-chat-text">会话加载失败</p>
            <p className="text-xs leading-relaxed text-chat-meta">
              {loadRetrying ? '正在重新拉取消息…' : '网络开了小差，消息都还在。点重试再拉一次。'}
            </p>
            <button
              type="button"
              data-testid="chat-load-retry"
              onClick={retryLoad}
              disabled={loadRetrying || busy}
              className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-chat-line px-4 py-1.5 text-xs text-chat-text transition-colors hover:bg-chat-line/60 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loadRetrying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              )}
              {loadRetrying ? '重试中…' : '重试'}
            </button>
          </div>
        ) : (
          <>
          {/* M6 任务卡：当前会话最新任务（任何状态都显示，直到有更新的任务）；无任务不渲染占位 */}
          {latestTask && (
            <TaskCard
              key={latestTask.id}
              task={latestTask}
              mode="chat"
              artifacts={taskArtifacts}
              onUpdated={(next) => {
                setWorkTasks((prev) =>
                  prev.some((t) => t.id === next.id)
                    ? prev.map((t) => (t.id === next.id ? next : t))
                    : [next, ...prev],
                );
                void refreshWork(next.conversationId ?? draftConvId);
              }}
              onError={(msg) => showFlash(msg)}
              onArtifactOpen={(aid) => setArtifactDrawer({ openId: aid })}
            />
          )}
          {path.map((m, i) => {
            // 跨天时在气泡之间插入居中日期分隔
            const prev = i > 0 ? path[i - 1] : null;
            const needDate = !prev || !isSameDay(prev.createdAt, m.createdAt);
            /**
             * 组末时间戳（2026-12-20，task-48；R10 2026-12-21 加 5 分钟去重）：
             *  - 位置规则不变：仍**落在组末那条消息**上——下一条不存在 / 换人 / 跨天 / 间隔超 5 分钟；
             *  - 去重规则（见上方 `stampIds`）：组末只是「候选」，还要距上一枚**已显示的戳**跨天或 > 5 分钟才真的打点，
             *    同一发送者 5 分钟内连续几组的组末不再各打一次（同分钟 / 相邻分钟只留第一枚）；
             *  - 时间戳用这条组末消息自己的 `createdAt`，渲染在它气泡正下方并随气泡同侧对齐。
             * 判定在 `stampIds` 里用 useMemo 预计算，这里只查集合。
             */
            const next = i + 1 < path.length ? path[i + 1] : null;
            const needStamp = stampIds.has(m.id);
            const siblings = m.parentId
              ? childrenOf(conversation!, m.parentId)
              : conversation!.messages.filter((x) => x.parentId === null);
            const showSwitch = siblings.length > 1;
            const myIdx = siblings.findIndex((s) => s.id === m.id);
            const isEditing = editingId === m.id;
            const menuOpen = menuForId === m.id;
            /**
             * 2026-12-20：每条消息按**它自己的**对话模式渲染（旧消息无字段 → 固定 daily）。
             * 不再读当前全局 chatMode / chatStyleMode，所以点「私密⇄日常」切换后旧消息的气泡结构与
             * 正文呈现方式完全不变，只有之后新发的消息按新模式渲染。
             */
            const msgMode = msgChatMode(m);
            /**
             * 即兴聊天模式下的「碎片流」：后端被要求一行一句，这里把每个非空行
             * 渲染成**一条独立气泡**，模拟微信里一条条往外蹦的节奏。
             * 只有 AI 文本消息才拆（用户消息、表情、语音、通话卡都不动），
             * 而且至少要两段才拆 —— 一段话拆成一个组没意义，还会多包一层 DOM。
             */
            /**
             * R9 表情包 / 回复节奏的展示口径：
             *  - maskedContent：流式期间先隐藏 `[表情:名字]` 指令（含末尾未收全的标记）；
             *  - pacing 命中本条时，正文只显示节奏已放出的气泡（pacing.bubbles）；等待首条时为空；
             *  - 定稿后 store 里的 content 已清洗、pacing 清空 → 直接显示完整正文。
             */
            const pacingActive = !!pacing && pacing.id === m.id;
            /**
             * R10（2026-12-21）回显时间戳清洗（只影响展示，不改 store 原文）：模型偶尔把注入在消息开头的
             * `[Mon 2026-12-21 10:15:12 CST]` 当正文复述出来 → 助手消息一律在进入渲染管线前剥掉开头最多 3 层标注。
             *  - 流式期间（partial）：任何半截的 `[Mon 2026-` / `[Mon 2026-12-21 10:15:12 CS` 也先藏起来，避免闪一下；
             *  - 定稿 / pacing 阶段：剥完整标注；pacing 气泡来自 store 最终 content，同样先剥再拆；
             *  - 多气泡拆分（bubbleSegs）、贴图组纯文本（stickerTextSegs）、代码卡（parseCodeMessage）、引用摘录、
             *    空态判定全部读下面的 `content` → 一处清洗全覆盖；
             *  - 用户消息不剥；编辑态（textarea 用 editText）不经过这里，原文保留可编辑。
             */
            const maskedContent =
              m.role === 'assistant'
                ? stripEchoedTimestamp(
                    m.status === 'streaming' || pacingActive ? maskStickerDirectives(m.content ?? '') : (m.content ?? ''),
                    { partial: m.status === 'streaming' },
                  )
                : (m.content ?? '');
            const content = pacingActive
              ? pacing.bubbles.join(msgMode === 'intimate' ? '\n\n' : '\n')
              : maskedContent;
            /**
             * R10：把这条消息「拿出去」的动作（复制 / 朗读 / 记进灵感库 / 收进心动）对助手消息也用清洗后的正文，
             * 免得界面干净了、复制/朗读/收藏却把 `[Mon ... CST]` 回显带走；用户消息原样（outwardMsg === m）。
             * 仅派生展示副本，store 原文与其他读 m.content 的逻辑（编辑、ArtifactChips、重新生成上下文）不动。
             */
            const outwardMsg: ChatMessage =
              m.role === 'assistant' && maskedContent !== (m.content ?? '') ? { ...m, content: maskedContent } : m;
            const isLongReply = m.role === 'assistant' && isLongReplyText(content);
            const bubbleSegs =
              m.role === 'assistant' && !isEditing && !m.voiceMs && !m.sticker
                ? pacingActive
                  ? pacing.bubbles
                  : msgMode === 'intimate'
                    ? splitReplySegments(content, 'intimate')
                    : !isLongReply
                      ? splitReplySegments(content, 'daily')
                      : []
                : [];
            const multiBubble = bubbleSegs.length > 1;
            const codeMessage =
              !isEditing && !m.gift && !m.task && !m.call && !m.sticker && !m.voiceMs && !(m.images?.length)
                ? parseCodeMessage(content)
                : null;
            /** 刚发出、正文还没到的 AI 消息：只留上方「{称呼}在想…」，不再给一个空气泡 */
            const waitingFirstToken =
              m.role === 'assistant' && m.status === 'streaming' && !m.content && !!m.reasoning;
            /**
             * 2026-12-20（真实 DeepSeek 测试发现）：流结束时模型只产出了思考、没给正文（content 为空）。
             * 之前会留下一个空白的 [data-bubble] 空气泡；现在不留空气泡，改成一条「只想了没答上来」+ 重新生成。
             * 错误态（status=error）仍走下方 chat-retry，不在这里处理。
             */
            /**
             * R9 表情包：助手回复末尾追加的贴图气泡。
             *  - 节奏中：`pacing.stickers` 为 true 才显示（文字全部出现后再晚 1 个 gap）；
             *  - 非节奏：随 meta 一起显示（纯贴图回复没有文字气泡，只有贴图）；
             *  - 用户贴图消息（m.sticker）/ 语音 / 编辑中不参与。
             */
            const stickerKeys =
              m.role === 'assistant' && !m.sticker && !m.voiceMs && !isEditing ? (m.stickers ?? []) : [];
            const pendingStickerKeys = pacingActive ? (pacing.stickers ? stickerKeys : []) : stickerKeys;
            const showStickers = pendingStickerKeys.length > 0;
            /**
             * R10（2026-12-21）连发气泡收紧（评审：连续气泡间距偏散）：
             *  - 同一发送者、同一天、间隔 ≤ 5 分钟的紧邻两条（「连发」）→ 下边距 `mb-2`→`mb-1`，下方工具条 `mt-1`→`mt-0.5`，
             *    气泡之间视觉间距 12px → 6px（4 + 2）；只收紧「这条到同组下一条」的间距，组末到下一组仍是 12px；
             *  - 换人 / 跨天 / 超 5 分钟（`groupStart`）/ 编辑中 / 宽代码卡 / 贴纸行 → 保持原 12px 不收紧；
             *  - 时间戳 `InlineStamp` 仍挂在组末消息下方，组末 `tightGap=false` 所以戳与气泡间距不变。
             */
            const nextSameGroup =
              !!next &&
              next.role === m.role &&
              isSameDay(m.createdAt, next.createdAt) &&
              (next.createdAt ?? 0) - (m.createdAt ?? 0) <= STAMP_DEDUPE_MS;
            const tightGap = nextSameGroup && !isEditing && !codeMessage && !m.sticker && !showStickers;
            /** 带动画的贴图气泡组里同时要显示的文字气泡（代码卡另走 CodeBubble，不按行拆） */
            const stickerTextSegs = showStickers
              ? bubbleSegs.length
                ? bubbleSegs
                : !codeMessage && content.trim()
                  ? [content]
                  : []
              : [];
            /** 节奏等待首条（或纯贴图的延迟）期间：不渲染空气泡 / 空贴图组 */
            const paceWaiting = pacingActive && pacing.bubbles.length === 0 && !showStickers;
            /**
             * 2026-12-20（真实 DeepSeek 测试发现）：流结束时模型只产出了思考、没给正文（content 为空）。
             * 之前会留下一个空白的 [data-bubble] 空气泡；现在不留空气泡，改成一条「只想了没答上来」+ 重新生成。
             * 错误态（status=error）仍走下方 chat-retry，不在这里处理。
             * R9：只回了贴图（content 为空但有 stickers）不算「没答上来」，走贴图气泡而不是空态。
             */
            const emptyFinished =
              m.role === 'assistant' &&
              m.status !== 'streaming' &&
              m.status !== 'error' &&
              !maskedContent.trim() &&
              !(m.stickers?.length) &&
              !!m.reasoning?.trim();
            /**
             * 设计稿：对方每条**消息组的第一条**上方都有「〉{称呼}想说」。
             * 有思考链时这行本身就是入口（可点），流式期间自动变成「在想」+ 跳点。
             */
            /**
             * 设计稿：对方每条**消息组的第一条**上方都有「〉{称呼}想说」。
             * 这行本身就是思考链入口（一律可点，没留下思考过程时弹层里给空态说明）；
             * 流式期间自动变成「在想」+ 跳点。通话记录卡不挂这行（2026-10-29：通话不要思考链）。
             */
            // 组首（「〉{称呼}想说」的位置）与时间戳解耦：组首仍是「首条/换人/跨天/间隔>5分钟」
            const groupStart =
              !prev ||
              prev.role !== m.role ||
              !isSameDay(prev.createdAt, m.createdAt) ||
              (m.createdAt ?? 0) - (prev.createdAt ?? 0) > 5 * 60_000;
            const hasThought = !!m.reasoning?.trim() || m.status === 'streaming';
            const senderLabel =
              m.role === 'assistant' && groupStart && !isEditing && !m.call && hasThought ? (
                <ThoughtEntry
                  owner={ownerName}
                  active={m.status === 'streaming' && !m.content}
                  onClick={() => setThoughtReasoning(m.reasoning ?? '')}
                />
              ) : null;
            /** 思考链内联块：助手消息最上面（默认展开，流式实时增长）；通话卡不挂思考链 */
            const showThought = m.role === 'assistant' && hasThought && !isEditing && !m.call;
            /** 引用关系：这条消息引用谁（quoteTargetId）/ 被谁引用（quotingIds） */
            const quoteTargetId = quoteLinks.targets.get(m.id);
            const quotingIds = quoteLinks.quotedBy.get(m.id) ?? [];
            const quoteHit = quoteHitId === m.id;
            /** 引用卡嵌在气泡内部顶部；礼物/任务/通话/代码卡/空气泡等非气泡形态仍挂 above 槽位 */
            const quoteInBubble =
              !!m.quote &&
              !m.gift &&
              !m.task &&
              !m.call &&
              !waitingFirstToken &&
              !emptyFinished &&
              !codeMessage &&
              !(showStickers && !maskedContent.trim());

            return (
              <div
                key={m.id}
                className="flex flex-col"
                data-msg-row={m.id}
                data-chat-mode={msgMode}
                data-quoted-origin={quotingIds.length > 0 ? '1' : undefined}
                data-quote-hit={quoteHit ? '1' : undefined}
              >
                {/* 跨天：居中日期分隔（R10：只留「今天 / 昨天 / M月D日」，不带时间；时间交给下方气泡的组末时间戳） */}
                {needDate && (
                  <DateDivider label={fmtDateLabel(m.createdAt)} />
                )}
                {/* 消息行：设计稿排版——没有头像，代之以气泡上方的「〉{称呼}想说」，时间贴气泡外侧 */}
                <div
                  className={cn('mb-2', tightGap && 'mb-1')}
                  {...(!isEditing
                    ? {
                        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) =>
                          startPress(m.id, e.currentTarget, e.clientX, e.clientY),
                        onPointerUp: cancelPress,
                        onPointerMove: movePress,
                        onPointerLeave: cancelPress,
                        onPointerCancel: cancelPress,
                        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
                      }
                    : {})}
                >
                  <MsgRow
                    mine={m.role === 'user'}
                    thought={
                      showThought ? (
                        <ThoughtInline
                          text={m.reasoning ?? ''}
                          streaming={m.status === 'streaming'}
                          hasContent={!!m.content}
                        />
                      ) : null
                    }
                    label={senderLabel}
                    stamp={needStamp && !waitingFirstToken && !paceWaiting ? <InlineStamp ts={m.createdAt} /> : null}
                    above={
                      quotingIds.length > 0 || (m.quote && !quoteInBubble) ? (
                        <>
                          {quotingIds.length > 0 && (
                            <button
                              type="button"
                              data-testid="quote-origin-mark"
                              data-quote-origin-for={m.id}
                              title={`这条消息被引用${quotingIds.length > 1 ? ` ${quotingIds.length} 次` : ''}，点击查看引用它的消息`}
                              onClick={(e) => {
                                e.stopPropagation();
                                jumpToMessage(quotingIds[0]);
                              }}
                              className={cn('chat-quote-origin', m.role === 'user' && 'chat-quote-origin--mine')}
                            >
                              <Quote aria-hidden />
                              被引用{quotingIds.length > 1 ? ` ×${quotingIds.length}` : ''}
                            </button>
                          )}
                          {m.quote && !quoteInBubble ? (
                            <QuoteCard label={m.quote.label} targetId={quoteTargetId} onJump={jumpToMessage} />
                          ) : null}
                        </>
                      ) : null
                    }
                    below={m.inner ? <InnerNote text={m.inner} /> : null}
                    wide={!!codeMessage}
                  >
                    {/* 礼物卡（2026-11-18 晚二版，抖音私信收礼物样式）：不是气泡，是一张按礼物配色上色的收到礼物卡，点开去 /gifts 拆 */}
                    {m.gift ? (
                      <GiftMessageCard
                        gift={m.gift}
                        ts={m.createdAt}
                        mine={m.role === 'user'}
                        onClick={() => navigate('/gifts')}
                      />
                    ) : m.task ? (
                      /* 任务卡（三十五改）：AI 布置的限时小任务，带倒计时和完成/取消 */
                      <TaskMessageCard task={m.task} />
                    ) : m.call ? (
                      <CallRecordCard
                        call={m.call}
                        ts={m.createdAt}
                        onClick={() => setCallDetail({ call: m.call!, ts: m.createdAt })}
                      />
                    ) : waitingFirstToken || paceWaiting ? null : emptyFinished ? (
                      <div
                        data-testid="chat-empty-reply"
                        className="flex flex-wrap items-center gap-2 rounded-[18px] border border-dashed border-chat-line bg-chat-pill/60 px-3 py-2 text-[12px] text-chat-meta"
                      >
                        <span>这次只想了没答上来</span>
                        <button
                          type="button"
                          data-testid="chat-empty-retry"
                          disabled={busy}
                          onClick={() => void regenerate(m)}
                          className="inline-flex items-center gap-1 rounded-full border border-chat-line bg-chat-pill px-2.5 py-0.5 text-[11px] text-chat-pill-fg shadow-sm transition hover:bg-chat-line active:scale-95 disabled:opacity-50"
                        >
                          <RefreshCw className="h-3 w-3" />
                          重新生成
                        </button>
                      </div>
                    ) : showStickers ? (
                      /* R9 表情包：助手回复末尾的贴图气泡，与文字气泡同组左对齐、逐条晚一个节奏出现。
                         纯贴图回复（无文字）走这里：只有贴图气泡，不出现空气泡 / chat-empty-reply。 */
                      <div className="flex min-w-0 flex-col items-start gap-1" data-testid="bubble-group" data-bubble>
                        {stickerTextSegs.map((seg, si) => (
                          <div
                            key={si}
                            data-testid="chat-bubble"
                            className="select-none rounded-[22px] bg-chat-ai px-3.5 py-2 text-[15px] leading-6 text-chat-ai-fg shadow-[0_1px_2px_hsl(var(--shadow-color)/0.05)]"
                            style={
                              {
                                '--foreground': 'var(--chat-ai-fg)',
                                '--muted-foreground': 'var(--chat-meta)',
                              } as React.CSSProperties
                            }
                          >
                            {si === 0 && m.quote ? (
                              <QuoteCard label={m.quote.label} targetId={quoteTargetId} onJump={jumpToMessage} />
                            ) : null}
                            {msgMode !== 'intimate' ? <span className="whitespace-pre-wrap">{seg}</span> : <Markdown>{seg}</Markdown>}
                          </div>
                        ))}
                        {codeMessage ? (
                          <CodeBubble
                            code={codeMessage.code}
                            language={codeMessage.language}
                            caption={codeMessage.caption}
                            streaming={m.status === 'streaming'}
                          />
                        ) : null}
                        {pendingStickerKeys.map((key, ki) => (
                          <div
                            key={`st-${ki}`}
                            data-testid="chat-sticker-bubble"
                            data-sticker-key={key}
                            data-role="assistant"
                            aria-label="表情包"
                            className="select-none"
                          >
                            <StickerBubble emoji={key} />
                          </div>
                        ))}
                        <ArtifactChips content={m.content} onOpen={setArtifactOpen} />
                      </div>
                    ) : codeMessage ? (
                      /* 纯代码/短说明+代码：单独一张终端风代码卡，不套普通气泡 */
                      <CodeBubble
                        code={codeMessage.code}
                        language={codeMessage.language}
                        caption={codeMessage.caption}
                        streaming={m.status === 'streaming'}
                      />
                    ) : multiBubble ? (
                      /* 即兴聊天：一条 AI 消息按行拆成多条气泡，一条条往外蹦。
                         间距用 gap-1、内边距 py-2，比整段气泡更紧 —— 碎片流本来就是这种密度 */
                      <div className="flex min-w-0 flex-col items-start gap-1" data-testid="bubble-group" data-bubble>
                        {bubbleSegs.map((seg, si) => (
                          <div
                            key={si}
                            data-testid="chat-bubble"
                            className="select-none rounded-[22px] bg-chat-ai px-3.5 py-2 text-[15px] leading-6 text-chat-ai-fg shadow-[0_1px_2px_hsl(var(--shadow-color)/0.05)]"
                            style={
                              {
                                '--foreground': 'var(--chat-ai-fg)',
                                '--muted-foreground': 'var(--chat-meta)',
                              } as React.CSSProperties
                            }
                          >
                            {si === 0 && m.quote ? (
                              <QuoteCard label={m.quote.label} targetId={quoteTargetId} onJump={jumpToMessage} />
                            ) : null}
                            {msgMode !== 'intimate' ? <span className="whitespace-pre-wrap">{seg}</span> : <Markdown>{seg}</Markdown>}
                          </div>
                        ))}
                        <ArtifactChips content={m.content} onOpen={setArtifactOpen} />
                      </div>
                    ) : (
                    <div
                      data-bubble
                      className={cn(
                        'text-[15px] leading-6',
                        !isEditing && 'select-none',
                        'rounded-[22px] px-4 py-2.5',
                        m.role === 'user'
                          // 己方：纯黑气泡、白字（设计稿极简黑白）
                          ? 'whitespace-pre-wrap bg-chat-me text-chat-me-fg'
                          // 对方：纯白气泡、近黑字 + 一层几乎看不见的投影
                          : 'bg-chat-ai text-chat-ai-fg shadow-[0_1px_2px_hsl(var(--shadow-color)/0.05)]',
                        m.sticker && 'border-transparent bg-transparent p-0 shadow-none',
                        // 错误仍保持气泡形状，只是把字换成警示红
                        m.status === 'error' && m.role === 'assistant' && 'text-destructive',
                      )}
                      // 气泡内局部覆盖主题变量：Markdown 里的 text-foreground / text-muted-foreground
                      // 走的是 CSS 变量，不跟着气泡底色走，正文在蓝/灰底上就会看不清。
                      style={
                        m.sticker
                          ? undefined
                          : m.role === 'user'
                            ? ({ '--foreground': 'var(--chat-me-fg)', '--muted-foreground': 'var(--chat-me-fg)' } as React.CSSProperties)
                            : ({ '--foreground': 'var(--chat-ai-fg)', '--muted-foreground': 'var(--chat-meta)' } as React.CSSProperties)
                      }
                    >
                      {/* 微信式引用：引用块嵌在这条消息气泡内部顶部（灰底小字，最多两行），
                          引用内容直接跟着这条消息一起被看到；点它 → 跳到原消息并闪一下 */}
                      {m.quote ? <QuoteCard label={m.quote.label} targetId={quoteTargetId} onJump={jumpToMessage} /> : null}
                      {isEditing ? (
                        <div className="flex flex-col gap-2">
                          <textarea
                            value={editText}
                            onChange={(e) => setEditText(e.target.value)}
                            autoFocus
                            rows={3}
                            className={cn(
                              'w-full resize-none select-text rounded-lg px-2 py-1 text-[15px] outline-none',
                              m.role === 'user' ? 'bg-white/10 text-chat-me-fg' : 'bg-chat-line/60 text-chat-ai-fg',
                            )}
                          />
                          <div className="flex justify-end gap-1">
                            <button
                              type="button"
                              onClick={cancelEdit}
                              aria-label="取消编辑"
                              className={cn(
                                'flex h-6 w-6 items-center justify-center rounded-md',
                                m.role === 'user' ? 'text-chat-me-fg/70 hover:bg-black/[0.08]' : 'text-chat-ai-fg/60 hover:bg-chat-line/60',
                              )}
                            >
                              <X className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void saveEdit(m)}
                              aria-label="保存编辑"
                              className={cn(
                                'flex h-6 w-6 items-center justify-center rounded-md',
                                m.role === 'user' ? 'text-chat-me-fg/70 hover:bg-black/[0.08]' : 'text-chat-ai-fg/60 hover:bg-chat-line/60',
                              )}
                            >
                              <Check className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      ) : m.voiceMs ? (
                        <VoiceBubble
                          id={m.id}
                          ms={m.voiceMs}
                          // R10：助手语音条展开后的转写正文也走同一份清洗（用户语音原样）
                          text={maskedContent}
                          url={m.voiceUrl}
                          autoPlay={m.role === 'assistant' && m.id === autoPlayVoiceId}
                          role={m.role}
                        />
                      ) : m.role === 'assistant' ? (
                        <>
                          <AssistantBody content={content} streaming={m.status === 'streaming'} owner={ownerName} plain={msgMode !== 'intimate' && !isLongReply} />
                          <ArtifactChips content={m.content} onOpen={setArtifactOpen} />
                        </>
                      ) : m.sticker ? (
                        <StickerBubble emoji={m.sticker} />
                      ) : (
                        <>
                          {m.images && m.images.length > 0 && (
                            m.images.length > 1 ? (
                              /* 多图 → PhotoStack 堆叠卡（微信式探边 / 跟手翻页 / 快甩） */
                              <div className="mb-1.5" data-testid="chat-photo-stack">
                                <PhotoStack
                                  images={m.images.map((img) => img.dataUrl ?? img.url ?? '')}
                                  onTap={(idx) =>
                                    setPhotoView({
                                      urls: (m.images ?? []).map((img) => img.dataUrl ?? img.url ?? ''),
                                      index: idx,
                                    })
                                  }
                                />
                              </div>
                            ) : (
                              <div className="mb-1.5 flex flex-wrap gap-1.5">
                                {m.images.map((img, i) => (
                                  <button
                                    key={i}
                                    type="button"
                                    onClick={() =>
                                      setPhotoView({
                                        urls: [img.dataUrl ?? img.url ?? ''],
                                        index: 0,
                                      })
                                    }
                                    aria-label="查看大图"
                                    className="overflow-hidden rounded-lg active:scale-[0.99]"
                                  >
                                    <img
                                      src={img.dataUrl ?? img.url}
                                      alt={img.name ?? '图片'}
                                      className="max-h-44 max-w-full object-cover"
                                    />
                                  </button>
                                ))}
                              </div>
                            )
                          )}
                          {m.role === 'user' ? renderDollarContent(m.content) : m.content}
                        </>
                      )}
                    </div>
                    )}
                  </MsgRow>
                  {/* 小剧场票卡（夜航船 v4）：AI 递来的船票挂在回复气泡下方，整卡可点去读/回内页 */}
                  {m.role === 'assistant' && m.ticket && (
                    <div className="mt-2 w-full max-w-[336px]">
                      <ChatTicketCard ticket={m.ticket} />
                    </div>
                  )}
                  {/* A3 重试：错误气泡下方一键重来（复用同一条 assistant 消息，不新增节点） */}
                  {m.role === 'assistant' && m.status === 'error' && (
                    <div className="mt-1.5 flex items-center pl-1">
                      <button
                        type="button"
                        data-testid="chat-retry"
                        disabled={busy}
                        onClick={() => void retryFailed(m)}
                        className="inline-flex items-center gap-1 rounded-full border border-chat-line bg-chat-pill px-2.5 py-1 text-[11px] text-chat-pill-fg shadow-sm transition hover:bg-chat-line active:scale-95 disabled:opacity-50"
                      >
                        <RefreshCw className="h-3 w-3" />
                        重试
                      </button>
                    </div>
                  )}
                </div>

                {/* 气泡下方：分支切换 + ⋯ */}
                <div
                  className={cn(
                    /* R10：连发（tightGap）工具条贴紧一点 2px，组间/组末保持 mt-1 4px */
                    tightGap ? 'mt-0.5' : 'mt-1',
                    'flex items-center gap-1.5',
                    m.role === 'user' ? 'justify-end pr-1' : 'pl-1',
                  )}
                >
                  {showSwitch && (
                    <div className="flex items-center gap-1 text-[10px] text-chat-meta">
                      <button
                        type="button"
                        onClick={() => switchBranch(m, -1)}
                        aria-label="上一个分支"
                        className="flex h-5 w-5 items-center justify-center rounded hover:bg-chat-line/70"
                      >
                        <ChevronLeft className="h-3 w-3" />
                      </button>
                      <span className="min-w-7 text-center">
                        {myIdx + 1}/{siblings.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => switchBranch(m, 1)}
                        aria-label="下一个分支"
                        className="flex h-5 w-5 items-center justify-center rounded hover:bg-chat-line/70"
                      >
                        <ChevronRight className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
                {/* 「更多操作」的三个点按钮已删（2026-10-29）：长按消息 = 同一个菜单，入口只留长按 */}

                {/* 长按消息 → **贴着这条消息弹出的深色菜单**（微信长按那种）。
                    portal 到 body，位置由 `menuRect` 算，所以不会被气泡或滚动容器裁掉。 */}
                {menuOpen && (
                  <MessageMenu anchor={menuRect} onClose={closeMenu}>
                    <div data-menu className="flex flex-col">
                    <MenuAction
                      icon={<Copy className="h-3.5 w-3.5" />}
                      label="复制消息"
                      testid="chat-menu-copy"
                      onClick={() => {
                        closeMenu();
                        void copyText(outwardMsg);
                      }}
                    />
                    <MenuAction
                      icon={<Volume2 className="h-3.5 w-3.5" />}
                      label="朗读消息"
                      onClick={() => {
                        closeMenu();
                        speakMessage(outwardMsg);
                      }}
                    />
                    {/* 用户自己挑一条存进灵感库（AI 也能自己记，见后端 wishlist_add）。
                        通话卡 / 贴图 / 空消息不给入口 —— libraryTextOf 返回空串就整项不渲染 */}
                    {libraryTextOf(outwardMsg) ? (
                      <MenuAction
                        icon={<BookmarkPlus className="h-3.5 w-3.5" />}
                        label="记进灵感库"
                        onClick={() => {
                          closeMenu();
                          void saveToLibrary(outwardMsg.content);
                        }}
                      />
                    ) : null}
                    {/* 「收进心动」（三十四改）：同一套过滤（通话卡/贴图/空消息不给入口） */}
                    {libraryTextOf(outwardMsg) ? (
                      <MenuAction
                        icon={<Heart className="h-3.5 w-3.5" />}
                        label="收进心动"
                        onClick={() => {
                          closeMenu();
                          saveToMoments(outwardMsg.content);
                        }}
                      />
                    ) : null}
                    {m.role === 'user' ? (
                      <>
                        <MenuAction
                          icon={<Pencil className="h-3.5 w-3.5" />}
                          label="编辑并重发"
                          onClick={() => {
                            closeMenu();
                            startEdit(m);
                          }}
                        />
                        <MenuAction
                          icon={<Undo2 className="h-3.5 w-3.5" />}
                          label="回滚到此处"
                          onClick={() => {
                            closeMenu();
                            void rollback(m);
                          }}
                        />
                        <MenuAction
                          icon={<Radio className="h-3.5 w-3.5" />}
                          label="设为今晚电台想听的"
                          onClick={() => {
                            closeMenu();
                            useGoodnightStore.getState().setRequest(m.content);
                            navigate('/goodnight');
                          }}
                        />
                      </>
                    ) : m.status !== 'streaming' ? (
                      <>
                        <MenuAction
                          icon={<Reply className="h-3.5 w-3.5" />}
                          label="回复"
                          onClick={() => {
                            closeMenu();
                            startReply(m);
                          }}
                        />
                        <MenuAction
                          icon={<Pencil className="h-3.5 w-3.5" />}
                          label="编辑"
                          onClick={() => {
                            closeMenu();
                            startEdit(m);
                          }}
                        />
                        <MenuAction
                          icon={<ArrowDown className="h-3.5 w-3.5" />}
                          label="继续写"
                          testid="chat-menu-continue"
                          onClick={() => {
                            closeMenu();
                            void continueReply(m);
                          }}
                        />
                        <MenuAction
                          icon={<RefreshCw className="h-3.5 w-3.5" />}
                          label="重写"
                          testid="chat-menu-rewrite"
                          onClick={() => {
                            closeMenu();
                            void regenerate(m);
                          }}
                        />
                      </>
                    ) : null}
                    <MenuAction
                      icon={<Quote className="h-3.5 w-3.5" />}
                      label="引用"
                      testid="chat-menu-quote"
                      onClick={() => {
                        closeMenu();
                        startQuote(m);
                      }}
                    />
                    <MenuAction
                      danger
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      label="删除单次消息"
                      testid="chat-menu-delete-one"
                      onClick={() => {
                        closeMenu();
                        void removeOne(m.id);
                      }}
                    />
                    <MenuAction
                      danger
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      label="删除这条及后续"
                      testid="chat-menu-delete-subtree"
                      onClick={() => {
                        closeMenu();
                        void removeSubtree(m.id);
                      }}
                    />
                    </div>
                  </MessageMenu>
                )}
              </div>
            );
          })}
          </>
        )}
        <div ref={bottomRef} />
        </div>
        </div>

        {/* 右下角：回到最新（已经贴底时自动隐藏） */}
        {isChatView && !atBottom && (
          <button
            type="button"
            onClick={scrollToBottom}
            aria-label="回到底部"
            title="回到底部"
            data-testid="scroll-bottom"
            className="absolute bottom-4 left-1/2 z-10 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-chat-line bg-chat-pill text-chat-pill-fg shadow-md transition active:scale-95"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* 输入区：与画布同底、不加分隔线 / 底色块；控件靠 border-chat-line + shadow 与气泡区分
          （+ 圆钮 / 模型药丸 + 输入 + 表情麦克风 / 发送圆钮） */}
      {isChatView && (
      <div
        data-testid="chat-input-bar"
        // 2026-12-20：从 absolute 悬浮层改成文档流内（scroller 下方）——点 + 时面板出现在输入条下方，
        // 输入条被顶上去（参考微信）；面板收起后输入条落回底部。
        className="relative z-30 shrink-0 bg-transparent px-4 pt-3"
        // 底部手势条 / Home 指示条：输入条和发送键再抬一点，别贴到屏幕最边缘；
        // 面板打开时安全区交给面板兜底，输入条与面板之间只留一条小缝
        style={{
          paddingBottom:
            attachOpen || stickerOpen || toolsOpen ? '0.5rem' : 'calc(var(--safe-b, 0px) + 1rem)',
        }}
      >
        {/* 没有可用模型站子时也不弹配置教程，避免挡聊天 */}
        {pendingDocs.length > 0 && (
          <div className="mx-auto mb-2 flex w-full max-w-3xl flex-wrap gap-2">
            {pendingDocs.map((d, i) => (
              <div
                key={`${d.name}-${i}`}
                className="flex max-w-full items-center gap-1.5 rounded-full border border-[var(--cal-line)] bg-[var(--cal-panel)] px-2.5 py-1 text-[10.5px] text-foreground/75 backdrop-blur"
              >
                <FileText className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span className="min-w-0 max-w-[12rem] truncate">{d.name}</span>
                <span className="shrink-0 text-muted-foreground/65">
                  {d.pages ? `${d.pages}${d.kind === 'sheet' ? '表' : '页'}` : `${Math.round((d.chars ?? d.text.length) / 1000)}k`}
                </span>
                <button
                  type="button"
                  onClick={() => setPendingDocs((prev) => prev.filter((_, j) => j !== i))}
                  aria-label={`移除 ${d.name}`}
                  className="ml-0.5 shrink-0 text-muted-foreground/65 hover:text-foreground"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        {researchMode && (
          <div className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-full border border-[var(--cal-line)] bg-[var(--cal-panel)] px-3 py-1 text-[11px] text-foreground/80 backdrop-blur">
            <Telescope className="h-3 w-3 shrink-0" />
            <span className="min-w-0 flex-1 truncate">深度研究：会多步搜索、读正文并给出引用</span>
            <button
              type="button"
              onClick={() => setResearchMode(false)}
              aria-label="退出深度研究"
              className="shrink-0 text-muted-foreground/70 hover:text-foreground"
            >
              ×
            </button>
          </div>
        )}
        {activeProjectId && (
          <div className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-full border border-[var(--cal-line)] bg-[var(--cal-panel)] px-3 py-1 text-[11px] text-foreground/80 backdrop-blur">
            <span className="truncate">项目知识库 · {activeProjectName || '未命名项目'}</span>
            <button
              type="button"
              onClick={() => navigate(`/projects/${activeProjectId}`)}
              className="shrink-0 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              管理
            </button>
            <button
              type="button"
              onClick={clearProject}
              aria-label="退出项目"
              className="shrink-0 text-muted-foreground/60 hover:text-foreground"
            >
              ×
            </button>
          </div>
        )}
        {/* 双向语音进行中：识别我的录音 / 生成他的语音回复 */}
        {voiceBusy && (
          <div
            data-testid="voice-status"
            data-voice-busy={voiceBusy}
            role="status"
            className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-full bg-chat-pill px-3 py-1.5 text-xs text-chat-pill-fg shadow-sm"
          >
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span className="truncate">
              {voiceBusy === 'transcribing' ? '正在听写你的语音…' : '正在合成语音回复…'}
            </span>
          </div>
        )}
        {toolStatus && (
          <div
            data-testid="tool-status"
            role="status"
            className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-full bg-chat-pill px-3 py-1.5 text-xs text-chat-pill-fg shadow-sm"
          >
            <Globe className="h-3.5 w-3.5 animate-pulse" />
            <span className="truncate">{toolStatus}</span>
          </div>
        )}
        {/* M5 工具调用进度卡（2026-12-20 改版：默认折叠成**一行**，点开才看逐条事件；参考 Operit 的单行任务条）：
            有 tool_call 时在输入区上方实时显示；本轮结束保留到下一轮发送 / 切会话。
            折叠头一行摘要：执行中=「执行中：工具名 · 参数」；结束=「N 项 · 已完成」或失败数。 */}
        {toolEvents.length > 0 && (() => {
          const runningEv = [...toolEvents].reverse().find((ev) => ev.status === 'running');
          const runningBrief = runningEv ? toolArgsBrief(runningEv.args) : '';
          const doneCount = toolEvents.filter((ev) => ev.status === 'done').length;
          const failCount = toolEvents.filter((ev) => ev.status === 'error').length;
          const summary = runningEv
            ? `执行中：${toolLabel(runningEv.name)}${runningBrief ? ` · ${runningBrief}` : ''}`
            : failCount > 0
              ? `${toolEvents.length} 项 · ${doneCount} 完成 · ${failCount} 失败`
              : `${toolEvents.length} 项 · 已完成`;
          return (
            <div
              data-testid="tool-progress-card"
              className="mx-auto mb-2 w-full max-w-3xl overflow-hidden rounded-2xl border border-chat-line bg-chat-pill/95 text-xs text-chat-pill-fg shadow-sm backdrop-blur-md"
            >
              <button
                type="button"
                data-testid="tool-progress-toggle"
                aria-expanded={toolEventsOpen}
                aria-label={toolEventsOpen ? '收起工具调用详情' : '展开工具调用详情'}
                title={toolEventsOpen ? '收起工具调用详情' : '展开工具调用详情'}
                onClick={() => setToolEventsOpen((v) => !v)}
                className="flex w-full items-center gap-1.5 px-3 py-2 text-left"
              >
                <Wrench className="h-3.5 w-3.5 shrink-0 text-chat-meta" aria-hidden />
                <span className="shrink-0 text-[11px] font-medium text-chat-meta">工具调用</span>
                <span
                  data-testid="tool-progress-summary"
                  className="min-w-0 flex-1 truncate text-[11.5px] text-chat-pill-fg"
                >
                  {summary}
                </span>
                {busy && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-chat-accent" aria-hidden />}
                <ChevronDown
                  className={cn('h-3.5 w-3.5 shrink-0 text-chat-meta transition-transform', toolEventsOpen && 'rotate-180')}
                  aria-hidden
                />
              </button>
              {toolEventsOpen && (
                <ul data-testid="tool-progress-list" className="flex flex-col gap-1 border-t border-chat-line/70 px-3 py-2">
                  {toolEvents.map((ev, i) => {
                    const waiting = ev.status === 'running' && confirming?.toolName === ev.name;
                    const brief = toolArgsBrief(ev.args);
                    return (
                      <li
                        key={ev.id}
                        data-testid={`tool-event-${i}`}
                        data-status={ev.status}
                        data-tool={ev.name}
                        className="flex min-w-0 items-center gap-1.5"
                      >
                        {ev.status === 'running' ? (
                          waiting ? (
                            <Timer className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden />
                          ) : (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-chat-accent" aria-hidden />
                          )
                        ) : ev.status === 'done' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" aria-hidden />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 shrink-0 text-red-500" aria-hidden />
                        )}
                        <span className="shrink-0 font-medium">{toolLabel(ev.name)}</span>
                        {brief && <span className="min-w-0 flex-1 truncate text-[11px] text-chat-meta">{brief}</span>}
                        <span
                          className={cn(
                            'ml-auto shrink-0 text-[11px]',
                            waiting
                              ? 'text-amber-500'
                              : ev.status === 'running'
                                ? 'text-chat-accent'
                                : ev.status === 'done'
                                  ? 'text-emerald-500'
                                  : 'text-red-500',
                          )}
                        >
                          {waiting ? '等待确认…' : ev.status === 'running' ? '执行中…' : ev.status === 'done' ? '已完成' : '失败'}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })()}
        {/* R10 Enter 一次性提示：Enter 只换行、不发送（行为不变、不做开关），但第一次用的人要知道点右侧 ↑。
            文档流内独立一行（不 absolute、不拦截点击/不遮输入框和发送钮）；从没看过时初始显示，
            发送一条（send / sendSticker）或点 × 后写 localStorage `blueberry.enterHintSeen`='1'，之后不再出现。
            故意不随 + 面板开关隐藏：qa-newui D.0 量「打开面板时输入条上移≈面板高」，提示若跟着面板收放会让几何断言飘。 */}
        {enterHintVisible && (
          <div
            data-testid="chat-enter-hint"
            role="note"
            className="mx-auto mb-1.5 flex w-full max-w-3xl items-center justify-center gap-1.5 px-1 text-[11px] leading-none text-chat-meta"
          >
            <CornerDownLeft className="h-3 w-3 shrink-0" aria-hidden />
            <span>Enter 换行 · 点右侧 ↑ 发送</span>
            <button
              type="button"
              onClick={dismissEnterHint}
              aria-label="关闭换行提示"
              data-testid="chat-enter-hint-close"
              className="-my-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full hover:bg-chat-line/70"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
        {replyToId && (
          <div className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-full bg-chat-pill px-3 py-1.5 text-xs text-chat-pill-fg shadow-sm">
            <span className="flex-1 truncate">正在回复这条消息…</span>
            <button
              type="button"
              onClick={cancelReply}
              aria-label="取消回复"
              className="flex h-5 w-5 items-center justify-center rounded-full hover:bg-chat-line/70"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
        {quoteMsg && (
          <div
            data-testid="quote-banner"
            className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-xl border border-chat-quote-line bg-chat-quote px-3 py-1.5 text-xs text-chat-pill-fg shadow-sm"
          >
            <Quote className="h-3.5 w-3.5 shrink-0 text-chat-accent" />
            <span className="min-w-0 flex-1 truncate">{quoteMsg.label}</span>
            <button
              type="button"
              onClick={cancelQuote}
              aria-label="取消引用"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full hover:bg-chat-line/70"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
        {pendingImages.length > 0 && (
          <div className="mx-auto mb-2 flex w-full max-w-3xl flex-wrap gap-2">
            {pendingImages.map((img, i) => (
              <div key={i} className="relative">
                <img src={img.dataUrl} alt={img.name ?? '待发图片'} className="h-16 w-16 rounded-lg object-cover" />
                <button
                  type="button"
                  onClick={() => setPendingImages((prev) => prev.filter((_, j) => j !== i))}
                  aria-label="移除图片"
                  className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-chat-meta text-white shadow"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
        {confirming && (
          <div
            data-testid="confirm-bar"
            className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-chat-pill-fg"
          >
            <span className="min-w-0 flex-1 leading-relaxed break-words">⏸ 需要确认：{confirming.summary}</span>
            <button
              type="button"
              onClick={() => void answerConfirm('allow')}
              data-testid="confirm-allow"
              className="flex shrink-0 items-center gap-1 rounded-full bg-chat-accent px-2 py-1 text-xs text-chat-accent-fg"
            >
              <Check className="h-3 w-3" /> 允许
            </button>
            <button
              type="button"
              onClick={() => void answerConfirm('deny')}
              data-testid="confirm-deny"
              className="flex shrink-0 items-center gap-1 rounded-full bg-chat-pill px-2 py-1 text-xs text-chat-pill-fg shadow-sm"
            >
              <X className="h-3 w-3" /> 拒绝
            </button>
          </div>
        )}
        {/* 忌口 / 过敏命中提示（需求 §3）：条目来自动态档案，这里不写死任何食物名 */}
        {dietHits.length > 0 && (
          <div className="mx-auto mb-2 w-full max-w-3xl">
            <DietHitBar hits={dietHits} />
          </div>
        )}
        <div className="mx-auto w-full max-w-3xl">
          {/* 设计稿：一整条胶囊输入（左「模型 ▾」+ 中间输入 + 右「表情 / 语音」），
              右侧再单拎一颗圆形「+」。对白风格入口搬进 + 面板，输入条不再挂药丸。 */}
          <div className="flex items-end gap-2.5">
            <div className="flex min-h-[52px] min-w-0 flex-1 items-end gap-1 rounded-[26px] border border-chat-line bg-chat-pill py-1.5 pl-3.5 pr-1.5 shadow-sm transition focus-within:ring-1 focus-within:ring-chat-line">
              <input
                ref={fileRef}
                type="file"
                data-testid="chat-image-input"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  void pickImages(e.target.files);
                  e.target.value = '';
                }}
              />
              <input
                ref={cameraRef}
                type="file"
                data-testid="chat-camera-input"
                accept="image/*"
                capture="environment"
                hidden
                onChange={(e) => {
                  void pickImages(e.target.files);
                  e.target.value = '';
                }}
              />
              <input
                ref={fileDocRef}
                type="file"
                data-testid="chat-file-input"
                accept="*/*"
                hidden
                onChange={(e) => {
                  void pickFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              {/* 2026-12-20：用户要求「对话框设字数后自动换行、Enter=换行不发送（要能连着写几条再发）」→
                  改为多行 textarea；发送点右侧「↑」按钮（或 Ctrl/⌘+Enter）。高度随内容自动长（见上方 effect）。 */}
              {recording ? (
                /* 双向语音：录音中 → 胶囊里变成计时条（红点 + 秒数），再点麦克风或右侧红色按钮结束并发送 */
                <div
                  data-testid="voice-recording"
                  className="flex min-h-[36px] min-w-0 flex-1 items-center gap-2 py-1.5 text-[15px] text-foreground"
                >
                  <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-red-500" />
                  <span className="shrink-0 tabular-nums">
                    正在录音 {Math.floor(recordSec / 60)}:{String(recordSec % 60).padStart(2, '0')}
                  </span>
                  <span className="min-w-0 truncate text-xs text-chat-meta">再点麦克风发送 · 最长 60 秒</span>
                </div>
              ) : (
                <textarea
                  ref={inputRef}
                  data-testid="chat-input"
                  value={input}
                  rows={1}
                  onChange={(e) => {
                    const v = e.target.value;
                    setInput(v);
                    persistDraft(v);
                  }}
                  onFocus={() => {
                    // 微信：一聚焦输入框就收面板（那边是弹键盘，这边没有键盘概念）
                    setAttachOpen(false);
                    setStickerOpen(false);
                    setToolsOpen(false);
                    // 移动端：键盘弹起会把可视区压矮，等它动画结束再贴底，
                    // 否则按旧高度算出来的滚动位置会让最后一条消息被挡住。
                    window.setTimeout(() => {
                      bottomRef.current?.scrollIntoView({ block: 'end' });
                    }, 300);
                  }}
                  onKeyDown={(e) => {
                    // 输入法合成中按回车是确认候选词，不应触发发送
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    // 2026-12-20：Enter=换行（不拦截默认行为）；发送=右侧按钮 / Ctrl+Enter
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !busy) {
                      e.preventDefault();
                      void send();
                    }
                  }}
                  placeholder="今天想说点什么..."
                  className="max-h-[128px] min-h-[36px] min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[15px] leading-[1.45] text-foreground outline-none placeholder:text-chat-meta"
                />
              )}
              {/* 双向语音（2026-12-20）：胶囊内右侧两颗小钮 ——
                  ① 语音回复开关：开=每条回复都念（亮起）；关=只在用户发语音时念（默认）；
                  ② 发语音：点一下开始录（MediaRecorder），再点一下结束 → 转写 → 作为我的语音消息发出 → 助手用语音回。 */}
              <button
                type="button"
                onClick={toggleVoiceReplyAll}
                aria-pressed={voiceReplyAll}
                aria-label={
                  voiceReplyAll ? '语音回复：每条都念（点一下改成只在发语音时念）' : '语音回复：只在发语音时念（点一下改成每条都念）'
                }
                title={voiceReplyAll ? '语音回复：每条都念' : '语音回复：只在发语音时念'}
                data-testid="chat-voice-reply-toggle"
                data-on={voiceReplyAll ? '1' : '0'}
                className={cn(
                  'flex h-8 w-8 shrink-0 items-center justify-center self-end rounded-full transition active:scale-95',
                  voiceReplyAll ? 'bg-chat-me text-chat-me-fg shadow-sm' : 'text-chat-meta hover:bg-chat-line/60',
                )}
              >
                {voiceReplyAll ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() => void toggleRecording()}
                disabled={!!voiceBusy}
                aria-label={recording ? '结束录音并发送' : '发语音'}
                title={recording ? '结束录音并发送' : '发语音：点一下开始录音，再点一下发送'}
                data-testid="chat-voice-btn"
                data-recording={recording ? '1' : '0'}
                className={cn(
                  'flex h-8 w-8 shrink-0 items-center justify-center self-end rounded-full transition active:scale-95 disabled:opacity-40',
                  recording ? 'bg-red-500 text-white shadow-sm' : 'text-chat-meta hover:bg-chat-line/60',
                )}
              >
                {voiceBusy === 'transcribing' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : recording ? (
                  <span className="block h-3 w-3 rounded-[2px] bg-current" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </button>
            </div>

            {/* 最右·独立圆钮：空=「+」开面板 / 有字=「↑」发送 / 生成中=「■」停止。
                设计稿里这颗钮在胶囊**外面**，并随输入状态换成黑底白箭头。 */}
            {recording ? (
              <button
                type="button"
                onClick={() => finishRecording(false)}
                aria-label="结束录音并发送"
                title="结束录音并发送"
                data-testid="chat-voice-send"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-chat-line bg-red-500 text-white shadow-md transition active:scale-95"
              >
                <ArrowUp className="h-5 w-5" />
              </button>
            ) : busy ? (
              <button
                type="button"
                onClick={stop}
                aria-label="停止"
                data-testid="chat-stop"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-chat-line bg-chat-me text-chat-me-fg shadow-md transition active:scale-95"
              >
                <span className="block h-[11px] w-[11px] rounded-[2px] bg-current" />
              </button>
            ) : input.trim() || pendingImages.length > 0 || pendingDocs.length > 0 ? (
              <button
                type="button"
                onClick={() => void send()}
                // R10：按钮只画一个 ↑，补上可达名称/悬停说明，呼应 Enter 提示里的「点右侧 ↑ 发送」
                aria-label="发送（↑）"
                title="发送（↑）"
                data-testid="chat-send"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-chat-line bg-chat-me text-chat-me-fg shadow-md transition active:scale-95"
              >
                <ArrowUp className="h-5 w-5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAttachOpen((v) => !v);
                  setStickerOpen(false);
                  setToolsOpen(false);
                }}
                aria-label="更多功能"
                aria-expanded={attachOpen || stickerOpen || toolsOpen}
                title="更多功能"
                data-testid="chat-attach"
                className={cn(
                  'flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-chat-line shadow-md transition active:scale-95',
                  attachOpen || stickerOpen || toolsOpen
                    ? 'bg-chat-me text-chat-me-fg'
                    : 'bg-chat-pill text-chat-pill-fg hover:bg-chat-line',
                )}
              >
                <Plus
                  className={cn(
                    'h-5 w-5 transition-transform',
                    (attachOpen || stickerOpen || toolsOpen) && 'rotate-45',
                  )}
                />
              </button>
            )}
          </div>
        </div>
      </div>
      )}

      {/* ===== 底部面板（设计稿：白色纸面上滑，顶部一撮抓手） =====
          两个面板共用同一块白纸底，来回切不会把消息区顶得一跳一跳。
          内容收进 max-w-[430px]，手机上铺满、桌面端不散。 */}
      {(attachOpen || stickerOpen || toolsOpen) && (
        <div
          data-testid="chat-bottom-panel"
          data-panel={attachOpen ? 'attach' : stickerOpen ? 'sticker' : 'tools'}
          // 2026-12-20：面板移到输入条下方、文档流内（微信式：+ 把输入条顶上去），贴着屏幕底部
          className={cn(
            'relative z-30 flex shrink-0 flex-col rounded-t-[26px] bg-chat-sheet',
            // 表情包要给格子留出高度；「+」面板按内容自适应（设计稿本来就矮一截）
            stickerOpen && 'h-[19rem]',
          )}
          style={{ paddingBottom: 'calc(var(--safe-b, 0px) + 0.5rem)' }}
        >
          <div className="flex justify-center pt-2.5">
            <span className="h-1 w-10 rounded-full bg-chat-line" aria-hidden />
          </div>
          <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col">
            {attachOpen ? (
              <div className="px-4 pb-3 pt-2">
                {/* 5 列：表情包 / 通话 / 清单 / 礼物 / 小剧场 / 图片 / 拍照 / 文件 / 深度研究 / 语音 / 工具架
                    （2026-12-20 起「通话 + 清单」从左侧栏并入这里，侧栏只留导航与常用入口） */}
                <div className="mx-auto grid w-full max-w-[430px] grid-cols-5 gap-x-2 gap-y-3" data-testid="attach-panel">
                  <AttachButton
                    icon={<Smile className="h-6 w-6" />}
                    label="表情包"
                    testid="attach-sticker"
                    onClick={() => {
                      setAttachOpen(false);
                      setStickerOpen(true);
                    }}
                  />
                  <AttachButton
                    icon={<Phone className="h-6 w-6" />}
                    label="通话"
                    testid="attach-call"
                    onClick={() => {
                      setAttachOpen(false);
                      startCall('voice');
                    }}
                  />
                  <AttachButton
                    icon={<ListChecks className="h-6 w-6" />}
                    label="清单"
                    testid="attach-todo"
                    onClick={() => {
                      setAttachOpen(false);
                      setTodoOpen(true);
                    }}
                  />
                  <AttachButton
                    icon={<Gift className="h-6 w-6" />}
                    label="礼物"
                    testid="attach-gift"
                    onClick={() => {
                      setAttachOpen(false);
                      setGiftSheetOpen(true);
                    }}
                  />
                  <AttachButton
                    icon={<Clapperboard className="h-6 w-6" />}
                    label="小剧场"
                    testid="attach-theater"
                    onClick={() => {
                      // 夜航船 v4：小剧场走 `$` 指令——收面板、预填指令、聚焦输入框（已聚焦时也把光标放末尾）
                      setAttachOpen(false);
                      setStickerOpen(false);
                      const prefill = '$暂停当前剧情，写一篇';
                      setInput(prefill);
                      persistDraft(prefill);
                      // 同步 focus（移动端要在手势里聚焦才会弹键盘）；光标位置下一帧再钳到末尾
                      inputRef.current?.focus();
                      window.requestAnimationFrame(() => {
                        const el = inputRef.current;
                        if (!el) return;
                        try {
                          el.setSelectionRange(prefill.length, prefill.length);
                        } catch {
                          /* 某些输入法/浏览器不支持时忽略，聚焦本身已够 */
                        }
                      });
                    }}
                  />
                  <AttachButton
                    icon={<Image className="h-6 w-6" />}
                    label="图片"
                    testid="attach-image"
                    onClick={() => {
                      setAttachOpen(false);
                      fileRef.current?.click();
                    }}
                  />
                  <AttachButton
                    icon={<Camera className="h-6 w-6" />}
                    label="拍照"
                    testid="attach-camera"
                    onClick={() => {
                      setAttachOpen(false);
                      cameraRef.current?.click();
                    }}
                  />
                  <AttachButton
                    icon={<FileText className="h-6 w-6" />}
                    label="文件"
                    testid="attach-file"
                    onClick={() => {
                      setAttachOpen(false);
                      fileDocRef.current?.click();
                    }}
                  />
                  <AttachButton
                    icon={<Telescope className="h-6 w-6" />}
                    label={researchMode ? '研究：开' : '深度研究'}
                    testid="attach-research"
                    onClick={() => {
                      setAttachOpen(false);
                      setResearchMode((v) => !v);
                    }}
                  />
                  <AttachButton
                    icon={<Mic className="h-6 w-6" />}
                    label={stt.listening ? '停止' : '语音'}
                    testid="attach-voice"
                    onClick={() => {
                      setAttachOpen(false);
                      if (stt.listening) stt.stop();
                      else stt.start();
                    }}
                  />
                  {/* M5 工具架：点开底部工具面板（填模板不发送） */}
                  <AttachButton
                    icon={<Wrench className="h-6 w-6" />}
                    label="工具架"
                    testid="attach-tools"
                    onClick={() => {
                      setAttachOpen(false);
                      setStickerOpen(false);
                      setToolsOpen(true);
                    }}
                  />
                  {/* 对白风格入口在顶栏汉堡右边（chat-style-pill），这里不再重复 */}
                </div>
                {/* R10：底部说明由常驻改为「首次打开 + 面板时显示一次」——首次打开看到，该次关闭面板时写
                    localStorage `blueberry.attachHintSeen`='1' 并隐藏，之后不再出现；面板功能/网格/11 个 attach-* 不变。
                    testid 用 chat-attach-hint（刻意不用 attach- 前缀，免得按 `[data-testid^="attach-"]` 数按钮时多算一个）。 */}
                {attachHintVisible && (
                  <p data-testid="chat-attach-hint" className="mt-3 text-center text-[11px] text-chat-meta">
                    表情包可继续导入 · 长按可管理 · 工具架在最后一格
                  </p>
                )}
              </div>
            ) : stickerOpen ? (
              <Suspense fallback={null}>
                <StickerPanel onPick={(emoji) => void sendSticker(emoji)} />
              </Suspense>
            ) : (
              /* M5 工具架：静态清单 + 模板；点一下只填输入框不发送；权限来自 /api/tools/center（失败照常显示全部） */
              <div data-testid="tools-panel" className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-2">
                <div className="mx-auto w-full max-w-[430px]">
                  <div className="mb-1.5 flex items-center gap-2">
                    <Wrench className="h-4 w-4 shrink-0 text-chat-accent" aria-hidden />
                    <span className="shrink-0 text-[13px] font-semibold text-chat-pill-fg">工具架</span>
                    <span className="min-w-0 flex-1 truncate text-[11px] text-chat-meta">
                      点一下填入意图，补充后发送
                    </span>
                    <button
                      type="button"
                      onClick={() => navigate('/workbench?tab=tools')}
                      data-testid="rack-center"
                      className="shrink-0 rounded-full border border-chat-line px-2 py-1 text-[11px] font-medium text-chat-pill-fg transition hover:bg-chat-line active:scale-95"
                    >
                      能力与权限
                    </button>
                  </div>
                  <div className="scrollbar-thin max-h-[44vh] overflow-y-auto pb-1">
                    {TOOL_RACK_GROUPS.map((group) => {
                      const items = group.items.filter((item) => {
                        if (!rackModes) return true;
                        return rackModes[`${item.kind}:${item.toolName}`] !== 'off';
                      });
                      if (items.length === 0) return null;
                      const GroupIcon = group.icon;
                      return (
                        <div key={group.key} className="mb-2.5 last:mb-0">
                          <div className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[11px] font-medium text-chat-meta">
                            <GroupIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                            <span>{group.title}</span>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            {items.map((item) => {
                              const mode = rackModes?.[`${item.kind}:${item.toolName}`];
                              const Icon = item.icon;
                              return (
                                <button
                                  key={item.key}
                                  type="button"
                                  data-testid={`rack-${item.key}`}
                                  data-tool-name={item.toolName}
                                  data-mode={mode ?? 'auto'}
                                  title={`${item.hint} · ${item.toolName}`}
                                  onClick={() => fillFromRack(item)}
                                  className="relative flex min-h-[54px] flex-col items-start justify-center gap-0.5 rounded-2xl border border-chat-line bg-chat-pill px-2.5 py-2 text-left transition hover:bg-chat-line active:scale-[0.97]"
                                >
                                  <span className="flex w-full items-center gap-1.5">
                                    {Icon && <Icon className="h-3.5 w-3.5 shrink-0 text-chat-accent" aria-hidden />}
                                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-chat-pill-fg">
                                      {item.label}
                                    </span>
                                    <ChevronRight className="h-3 w-3 shrink-0 text-chat-meta" aria-hidden />
                                  </span>
                                  <span className="w-full truncate text-[10px] text-chat-meta">{item.hint}</span>
                                  {mode === 'ask' && (
                                    <span className="absolute right-1 top-1 rounded-full bg-amber-500/15 px-1 py-px text-[9px] font-medium leading-none text-amber-600">
                                      先问
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-1.5 text-center text-[10.5px] text-chat-meta">
                    点工具只填入示例，不会直接发送 · 权限在「能力与权限」里改
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <TodoReceiptSheet open={todoOpen} onOpenChange={setTodoOpen} />

      {/* 2026-12-20：M10 工作线程 / 深度研究面板已并入「工作台 → 线程」tab（不再在聊天页弹底部抽屉）。 */}

      {/* 送礼物（2026-11-18 晚二版，参考抖音聊天礼物面板）：
          顶部分类 tab（花束 / 小摆件 / 纪念品）+ 4 列礼物格子，
          点一下直接送出——礼物落礼物盒（未拆）+ 聊天里一张礼物卡 */}
      <BottomSheet open={giftSheetOpen} onOpenChange={setGiftSheetOpen} title="送份礼物" testid="chat-gift-sheet">
        <div className="pb-4 pt-0">
          {/* 分类 tab：下划线随选中走（抖音同款），不用一坨分组标题 */}
          <div className="flex items-center gap-6 border-b border-border/60 px-4" data-testid="chat-gift-tabs">
            {(
              [
                { key: 'flower', label: '花束' },
                { key: 'object', label: '小摆件' },
                { key: 'keepsake', label: '纪念品' },
              ] as const
            ).map((t) => (
              <button
                key={t.key}
                type="button"
                data-testid={`chat-gift-tab-${t.key}`}
                onClick={() => setGiftTab(t.key)}
                aria-pressed={giftTab === t.key}
                className={cn(
                  'relative pb-2 pt-1 text-[13px] transition',
                  giftTab === t.key
                    ? 'font-medium text-foreground'
                    : 'text-muted-foreground hover:text-foreground/80',
                )}
              >
                {t.label}
                {giftTab === t.key && (
                  <span className="absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-primary" aria-hidden />
                )}
              </button>
            ))}
          </div>

          {/* 礼物格子：4 列，缩略图 + 名字，点一下直接送出 */}
          <div className="grid grid-cols-4 gap-x-1 gap-y-3 px-3 pb-1 pt-3">
            {giftTab === 'flower' &&
              BOUQUET_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  data-testid={`chat-gift-${p.id}`}
                  title={p.desc}
                  onClick={() => {
                    setGiftSheetOpen(false);
                    void sendGift({
                      giftType: 'flower',
                      title: p.name,
                      content: '这一束是照着你的样子挑的。',
                      meta: JSON.stringify({ bouquet: p.id }),
                    });
                  }}
                  className="flex flex-col items-center gap-1.5 rounded-2xl px-1 py-1.5 transition hover:bg-muted/40 active:scale-95"
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#B4736E]/12">
                    <Flower2 className="h-5 w-5 text-[#B4736E]" />
                  </span>
                  <span className="w-full truncate text-center text-[11px] text-foreground">{p.name}</span>
                </button>
              ))}
            {giftTab === 'object' &&
              CHARM_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  data-testid={`chat-gift-charm-${p.id}`}
                  title={p.desc}
                  onClick={() => {
                    setGiftSheetOpen(false);
                    void sendGift({
                      giftType: 'object',
                      title: p.name,
                      content: p.desc,
                      meta: JSON.stringify({ model: p.id }),
                    });
                  }}
                  className="flex flex-col items-center gap-1.5 rounded-2xl px-1 py-1.5 transition hover:bg-muted/40 active:scale-95"
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#8A7B66]/12">
                    <CharmView model={p.id} className="h-9 w-9" />
                  </span>
                  <span className="w-full truncate text-center text-[11px] text-foreground">{p.name}</span>
                </button>
              ))}
            {giftTab === 'keepsake' &&
              KEEPSAKE_PRESETS.map((p) => (
                <button
                  key={p.recipe}
                  type="button"
                  data-testid={`chat-gift-keepsake-${p.recipe}`}
                  title={p.desc}
                  onClick={() => {
                    setGiftSheetOpen(false);
                    void sendGift({
                      giftType: 'keepsake',
                      title: p.name,
                      content: '每个部分都交给星星来决定，拆开才知道它长什么样。',
                      meta: JSON.stringify({ code: composeKeepsakeCode(p.recipe as KeepsakeRecipe) }),
                    });
                  }}
                  className="flex flex-col items-center gap-1.5 rounded-2xl px-1 py-1.5 transition hover:bg-muted/40 active:scale-95"
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#7C6BA8]/12">
                    <Orbit className="h-5 w-5 text-[#7C6BA8]" />
                  </span>
                  <span className="w-full truncate text-center text-[11px] text-foreground">{p.name}</span>
                </button>
              ))}
          </div>

          <p className="px-4 text-center text-[11px] text-chat-meta">
            送出去先落在礼物盒「未拆开的」里，聊天里也会有一张礼物卡
          </p>
        </div>
      </BottomSheet>

      {/* 微信式全屏搜索（搜索页里能看通话记录；「再打一通」由这里发起） */}
      {searchOpen && (
        <Suspense fallback={null}>
          <SearchOverlay
            open
            onClose={() => setSearchOpen(false)}
            onCallAgain={() => startCall('voice')}
          />
        </Suspense>
      )}

      {/* 通话记录详情（设计稿 9 页）：点聊天里那张通话卡打开 */}
      {callDetail && (
        <Suspense fallback={null}>
          <CallDetailSheet
            call={callDetail.call}
            ts={callDetail.ts}
            name={displayName || (conversation?.title === '小蓝莓' ? '木星' : conversation?.title) || '木星'}
            avatar={partnerAvatar}
            onClose={() => setCallDetail(null)}
            onCallAgain={() => {
              setCallDetail(null);
              startCall('voice');
            }}
          />
        </Suspense>
      )}

      {/* 通话浮层：只有「接通」后才挂出来。语音优先走 PaiVoice 实时语音层；没起 / 视频回退旧浮层 */}
      {callPhase === 'connected' && (
        <Suspense fallback={null}>
          {paiVoice?.up && sessionKind === 'voice' ? (
            <PaiVoiceOverlay
              wsUrl={paiVoice.wsUrl}
              name={displayName || '木星'}
              onEnd={(seconds) => endCall({ state: 'answered', seconds })}
            />
          ) : (
            <CallOverlay
              kind={sessionKind}
              name={displayName || '木星'}
              avatar={partnerAvatar}
              subtitle={lastAssistantLine}
              startConnected
              onEnd={(r) => endCall(r)}
            />
          )}
        </Suspense>
      )}

      {/* 应用内浏览器：点消息里的链接就走这里，不跳出 App */}
      {browserUrl && (
        <Suspense fallback={null}>
          <InAppBrowser url={browserUrl} onClose={() => setBrowserUrl(null)} />
        </Suspense>
      )}

      {/* 思考链：下弹窗（气泡上方那颗「XX 的小心思」点开） */}
      {thoughtReasoning !== null && (
        <ThoughtSheet
          reasoning={thoughtReasoning}
          owner={ownerName}
          onClose={() => setThoughtReasoning(null)}
        />
      )}

      {/* 多图堆叠卡点开的大图：整页纯色不透明，带前后翻页 */}
      {photoView && (
        <div data-testid="photo-viewer" className="fixed inset-0 z-[1400] flex flex-col bg-page-bg text-foreground">
          <div className="flex h-14 shrink-0 items-center justify-between px-3 text-foreground">
            <button
              type="button"
              onClick={() => setPhotoView(null)}
              aria-label="关闭大图"
              data-testid="photo-viewer-close"
              className="flex h-9 w-9 items-center justify-center rounded-full transition hover:bg-surface-2"
            >
              <X className="h-5 w-5" />
            </button>
            <span className="text-[12px] tabular-nums text-muted-foreground">
              {photoView.urls.length > 1 ? `${photoView.index + 1} / ${photoView.urls.length}` : ''}
            </span>
            <span className="w-9" />
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center px-3 pb-6">
            {photoView.urls.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setPhotoView({
                    ...photoView,
                    index: (photoView.index - 1 + photoView.urls.length) % photoView.urls.length,
                  })
                }
                aria-label="上一张"
                className="absolute left-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-surface text-foreground transition hover:bg-surface-2"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            )}
            <img
              src={photoView.urls[photoView.index]}
              alt="照片"
              className="max-h-full max-w-full rounded-lg object-contain"
            />
            {photoView.urls.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setPhotoView({
                    ...photoView,
                    index: (photoView.index + 1) % photoView.urls.length,
                  })
                }
                aria-label="下一张"
                className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-surface text-foreground transition hover:bg-surface-2"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            )}
          </div>
        </div>
      )}

      {artifactOpen && (
        <Suspense fallback={null}>
          <ArtifactPanel artifact={artifactOpen} onClose={() => setArtifactOpen(null)} />
        </Suspense>
      )}

      {/* M6 产出物抽屉：按当前会话 artifacts 列表；保存/回滚后刷新列表 */}
      {artifactDrawer && (
        <ArtifactSidebar
          artifacts={workArtifacts}
          openId={artifactDrawer.openId}
          onClose={() => setArtifactDrawer(null)}
          onChanged={() => {
            void refreshWork(draftConvId);
          }}
        />
      )}

    </div>
  );
}
