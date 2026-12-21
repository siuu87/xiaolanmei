import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { PageShell } from '@/components/PageShell';
import { AvatarContent } from '@/components/AvatarContent';
import { ProfileCoverSheet, ProfileStats } from '@/components/ProfileCoverSheet';
import { useCroppedUploader } from '@/components/ImageCrop';
import { useProfileStore } from '@/stores/profileStore';
import { useChatStore } from '@/features/chat/chatStore';
import { callStats } from '@/lib/api/calls';
import { listMemories, type MemoryDTO } from '@/lib/api/memories';
import { listNotes } from '@/lib/api/home';
import {
  EditableCard,
  EditableSubline,
  ExpandCard,
  savePartnerRemark,
} from '@/features/shell/ProfileInlineEdit';
import { StyleRulesPanel } from '@/features/prompts/StyleRulesPanel';
import { MemoSection } from '@/features/memo/MemoSection';
import { listPrompts, createPrompt, patchPrompt } from '@/lib/api/prompts';
import { loveDays } from '@/features/shell/loveDays';

/**
 * 他的资料页（/partner，对齐 2026-11-04 设计稿 97:4：封面 + 上叠白卡版式；
 * 口径与「我的资料」页 MePage 完全一致 —— 同样套 PageShell，2026-11-10 用户定）。
 *
 * **2026-11-10 改造**：编辑从「整页大编辑浮层」改成**区块就地编辑**——
 * 每个区块右上角一支小笔，点一下就在框里改；语音 / 世界书 / 模块 / 备忘录
 * 等复杂设置收进可展开的卡片，点 ▾ 才展开。旧「点头像进 ProfileEditor」的
 * 编辑页被这套取代（入口统一改到首页 / 抽屉点头像）。
 *
 * 结构：顶栏（返回 / 他的资料）→ 浅蓝小封面 + 白卡上叠
 * → 头像骑线 → 头部居中（本名大字 / 备注小字·可就地改 / 在一起天数 / 最近活跃小药丸）
 * → 4 格统计（消息 / 通话 / 记忆 / 信件）→ 各就地编辑区块 → 最近印象。
 */
export function CharacterPage() {
  const navigate = useNavigate();
  const partnerName = useProfileStore((s) => s.partnerName);
  const partnerRemark = useProfileStore((s) => s.partnerRemark);
  const partnerAvatar = useProfileStore((s) => s.partnerAvatar);
  const partnerCover = useProfileStore((s) => s.partnerCover);
  const setPartnerAvatar = useProfileStore((s) => s.setPartnerAvatar);
  const setPartnerCover = useProfileStore((s) => s.setPartnerCover);
  const persona = useProfileStore((s) => s.persona);
  const setPersona = useProfileStore((s) => s.setPersona);
  const conversation = useChatStore((s) => s.conversation);
  const [personaId, setPersonaId] = useState<string | null>(null);
  const [personaSaving, setPersonaSaving] = useState(false);

  const avatarUploader = useCroppedUploader({
    aspect: 1,
    outputWidth: 512,
    outputHeight: 512,
    title: '裁剪头像',
    onUploaded: setPartnerAvatar,
  });
  const coverUploader = useCroppedUploader({
    aspect: 3,
    outputWidth: 1200,
    outputHeight: 400,
    title: '裁剪封面',
    onUploaded: setPartnerCover,
  });
  const [calls, setCalls] = useState<number | null>(null);
  const [memories, setMemories] = useState<MemoryDTO[] | null>(null);
  const [letters, setLetters] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      callStats().catch(() => null),
      listMemories({ sort: 'time' }).catch(() => [] as MemoryDTO[]),
      listNotes().catch(() => []),
    ]).then(([c, mems, notes]) => {
      if (!alive) return;
      setCalls(c?.total ?? 0);
      setMemories(mems);
      setLetters(Array.isArray(notes) ? notes.length : 0);
    });
    return () => {
      alive = false;
    };
  }, []);

  /**
   * 「他是谁」不再只存 localStorage（2026-11-25）。
   *
   * 之前这个输入框写的内容只有本机浏览器知道，后端 system prompt 根本读不到——
   * 所以「写了设定他才知道他是谁」一直不成立。现在把它绑定到 prompts 表里
   * 名为「他是谁」的全局提示词（sortOrder -1000，永远排最前），
   * 保存即写入 `/api/prompts`，下一句话立刻按这份人设演。
   */
  useEffect(() => {
    let alive = true;
    listPrompts()
      .then((ps) => {
        if (!alive) return;
        const p =
          ps.find((x) => x.name === '他是谁') ??
          ps.find((x) => x.name.includes('核心人设'));
        if (!p) return;
        setPersonaId(p.id);
        setPersona(p.content);
        if (p.name !== '他是谁' || p.sortOrder !== -1000) {
          void patchPrompt(p.id, { name: '他是谁', sortOrder: -1000 }).catch(() => {});
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [setPersona]);

  const savePersona = async (v: string) => {
    setPersona(v);
    setPersonaSaving(true);
    try {
      if (personaId) {
        await patchPrompt(personaId, { content: v, enabled: true, name: '他是谁' });
      } else {
        const r = await createPrompt({
          name: '他是谁',
          content: v,
          type: 'global',
          enabled: true,
          sortOrder: -1000,
        });
        setPersonaId(r.id);
      }
    } catch (e) {
      console.error('保存人设失败', e);
    } finally {
      setPersonaSaving(false);
    }
  };

  const messages = conversation?.messages ?? [];
  const remark = partnerRemark.trim();
  // 大字 = 本名（没填就退回备注 / 会话标题）；备注只做头像下那行小字
  const displayName = partnerName.trim() || remark || conversation?.title || '白起';

  /**
   * 「在一起 N 天」（2026-12-21 体验修复轮）：与首页小屋「已经在一起 N 天」同一份数据源
   * （`loveDays()` + `LOVE_START`，纯本地日期差、无请求）；不再用「认识 N 天」（会话最早一条消息）
   * 那个与小屋对不上的口径——同一块屏上「认识 2 天」和「在一起 2991 天」会让人以为数据算错了。
   */
  const togetherDays = loveDays();

  // 最近活跃：取最后一条有时间的消息（不分谁说的），只陈述「最近一次有动静是什么时候」；
  // 不再写「在线」——没有实时在线状态，9 小时前说过话不该声称在线（2026-12-21 体验修复轮）。
  const lastChatAt = messages.reduce<number | null>(
    (max, m) => (m.createdAt && (max === null || m.createdAt > max) ? m.createdAt : max),
    null,
  );
  const statusText = lastChatAt ? `最近活跃 · ${relative(lastChatAt)}` : '还没聊过天';

  const msgCount = messages.length;
  const memCount = memories?.length ?? 0;
  const recent = (memories ?? []).slice(0, 3);

  const goCalls = () => navigate('/calls');

  return (
    <PageShell
      title="他的资料"
      eyebrow="PARTNER"
      testId="character-page"
      bodyClassName="px-0 pb-6 pt-0"
      right={
        <button
          type="button"
          onClick={() => navigate('/xinchao')}
          data-testid="partner-prev-xinchao"
          aria-label="上一页：心潮"
          className="rounded-full border border-[var(--cal-line)] px-2.5 py-1 text-[11px] font-medium text-foreground transition active:scale-95"
        >
          心潮
        </button>
      }
    >
      <ProfileCoverSheet
        avatar={<AvatarContent value={partnerAvatar} className="h-full w-full text-[44px]" />}
        onAvatarClick={avatarUploader.trigger}
        avatarLabel="换头像"
        cover={partnerCover}
        coverPill="更换封面"
        onCoverPillClick={coverUploader.trigger}
      >
        {/* 头部居中：本名大字 / 备注小字（可编辑）/ 在一起天数 / 最近活跃药丸。
            2026-11-18 用户定（参考 Nid douillet）：名字和备注都在头像下面，
            备注不再占一行大字；改完备注后下面那行在一起天数一直在；
            真正的身份靠下面的世界书和人设知道。 */}
        <div className="flex flex-col items-center px-4">
          <h2
            data-testid="character-name"
            className="max-w-[80%] truncate text-[24px] font-semibold leading-tight"
          >
            {displayName}
          </h2>
          <EditableSubline
            testId="character-remark"
            ariaLabel="编辑备注"
            value={partnerRemark}
            displayText={remark ? `备注 · ${remark}` : '还没写备注'}
            placeholder="写个备注，比如「哥哥」"
            maxLength={12}
            onSave={(v) => savePartnerRemark(v)}
          />
          <span data-testid="character-together-days" className="mt-1 text-[12px] leading-none text-chat-meta">
            在一起 {togetherDays} 天
          </span>
          <span
            data-testid="character-status"
            className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-chat-pill px-3 py-1.5 text-[11px] text-chat-pill-fg"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/45" aria-hidden />
            {statusText}
          </span>
        </div>

        {/* 4 格统计：消息 / 通话 / 记忆 / 信件（通话 → 通话记录列表） */}
        <div className="mt-5">
          <ProfileStats
            msg={msgCount}
            calls={calls ?? 0}
            memories={memCount}
            letters={letters ?? 0}
            onCalls={goCalls}
          />
        </div>

        {/* 区块就地编辑：备注/姓名已收进头像下那行小字（只备注可改），
            身份资料只留「他是谁」+ 世界书（2026-11-23 用户定：内置人设和语言风格各并一处）。
            每块标题下都写一句「这块是干什么的」，免得看不懂填什么（2026-11-18 晚） */}
        <div className="mt-5 space-y-3">
          <ExpandCard
            title="他是谁"
            hint="TA 的身份、性格、背景故事——这份就是 TA 的人设"
            defaultOpen={false}
          >
            <EditableCard
              title="他是谁"
              value={persona}
              placeholder="写一下 ta 是谁、性格、背景故事…"
              onSave={(v) => void savePersona(v)}
            />
            <p className="mt-2 text-[11px] leading-4 text-chat-meta">
              {personaSaving ? '正在写入人设…' : '保存后会进入系统提示，TA 下一句就按这份设定来。'}
            </p>
          </ExpandCard>
          <ExpandCard
            title="世界书"
            hint="TA 的世界设定与说话方式，决定每句台词怎么讲；可按模块分组"
            defaultOpen
          >
            <StyleRulesPanel />
          </ExpandCard>
          <ExpandCard title="语音与语言" hint="TA 的语音音色、语速与说话语言，通话和读白按这个来">
            <VoiceCard />
          </ExpandCard>
          <ExpandCard title="备忘录" hint="平时随手记的备忘，AI 会读、也能往里写">
            <MemoSection />
          </ExpandCard>
        </div>

        {/* 最近印象（只读） */}
        <SectionLabel left="最近印象" right={`全部 ${memCount} 条`} />
        <div className="mx-4 rounded-2xl bg-chat-ai px-4 py-1 shadow-[0_1px_2px_hsl(var(--shadow-color)/0.05)]">
          {recent.length === 0 ? (
            <p className="py-4 text-[12px] leading-5 text-chat-meta">还没有留下印象。</p>
          ) : (
            recent.map((m, i) => (
              <div
                key={m.id}
                data-testid="character-recent"
                className={cn('flex gap-3 py-3', i > 0 && 'border-t border-chat-line')}
              >
                <span className="w-9 shrink-0 text-[11px] tabular-nums text-chat-meta">
                  {md(m.createdAt || m.updatedAt)}
                </span>
                <p className="min-w-0 text-[12.5px] leading-5 text-foreground">{m.content}</p>
              </div>
            ))
          )}
        </div>
      </ProfileCoverSheet>

      {(avatarUploader.busy || coverUploader.busy) && (
        <p className="mx-4 mt-2 rounded-xl bg-surface-2 px-3 py-2 text-[12px] text-muted-foreground">
          正在上传图片…
        </p>
      )}
      {(avatarUploader.err || coverUploader.err) && (
        <p className="mx-4 mt-2 rounded-xl bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
          图片上传失败：{avatarUploader.err || coverUploader.err}
        </p>
      )}
      {avatarUploader.input}
      {coverUploader.input}
      {avatarUploader.dialog}
      {coverUploader.dialog}
    </PageShell>
  );
}

/** 语音与语言：内嵌在展开卡片里，三个字段都在这里就地调 */
function VoiceCard() {
  const voiceId = useProfileStore((s) => s.voiceId);
  const speed = useProfileStore((s) => s.voiceSpeed);
  const lang = useProfileStore((s) => s.voiceLanguage);
  const setVoiceId = useProfileStore((s) => s.setVoiceId);
  const setVoiceSpeed = useProfileStore((s) => s.setVoiceSpeed);
  const setVoiceLanguage = useProfileStore((s) => s.setVoiceLanguage);

  return (
    <div className="space-y-3">
      <label className="block">
        <span className="text-[12px] text-chat-meta">MiniMax 语音 ID（可选）</span>
        <input
          value={voiceId}
          onChange={(e) => setVoiceId(e.target.value)}
          placeholder="例如：male-qn-qingse"
          className="mt-1 w-full rounded-xl border border-chat-line bg-page-bg px-3 py-2 text-[13px] text-foreground outline-none focus:border-chat-accent/60"
        />
      </label>
      <label className="block">
        <span className="text-[12px] text-chat-meta">语音语速</span>
        <div className="mt-1 flex items-center gap-3">
          <input
            type="range"
            min={0.5}
            max={2}
            step={0.1}
            value={speed}
            onChange={(e) => setVoiceSpeed(Number(e.target.value))}
            className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-surface-3 accent-primary"
          />
          <span className="w-11 shrink-0 text-right text-[12px] tabular-nums text-foreground">
            {speed.toFixed(1)}x
          </span>
        </div>
      </label>
      <label className="block">
        <span className="text-[12px] text-chat-meta">语言设置（可选）</span>
        <select
          value={lang}
          onChange={(e) => setVoiceLanguage(e.target.value)}
          className="mt-1 w-full appearance-none rounded-xl border border-chat-line bg-page-bg px-3 py-2 text-[13px] text-foreground outline-none focus:border-chat-accent/60"
        >
          {LANGUAGES.map((l) => (
            <option key={l.value} value={l.value} className="bg-surface text-foreground">
              {l.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

const LANGUAGES: { value: string; label: string }[] = [
  { value: '', label: '不设置（默认中文普通话）' },
  { value: 'zh', label: '中文（普通话）' },
  { value: 'yue', label: '中文（粤语）' },
  { value: 'en', label: 'English 英语' },
  { value: 'ja', label: '日本語 日语' },
  { value: 'ko', label: '한국어 韩语' },
  { value: 'es', label: 'Español 西班牙语' },
  { value: 'fr', label: 'Français 法语' },
  { value: 'de', label: 'Deutsch 德语' },
  { value: 'ru', label: 'Русский 俄语' },
];

/** 小标题行：左边灰字，右边更淡的补充信息 */
function SectionLabel({ left, right }: { left: string; right: string }) {
  return (
    <div className="mb-2 mt-5 flex items-baseline justify-between px-5">
      <span className="text-[12px] text-chat-meta">{left}</span>
      <span className="text-[11px] text-chat-meta/80">{right}</span>
    </div>
  );
}

/** 「刚刚 / N 分钟前 / N 小时前 / N 天前」（配合「最近活跃 · …」使用，不带「说过话」） */
function relative(ts: number): string {
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/** 记忆行左边那格：10.28 */
function md(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}.${String(d.getDate()).padStart(2, '0')}`;
}
