import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Camera, Check, ImagePlus, Sparkles, X } from 'lucide-react';
import { uploadImage } from '@/lib/api/attachments';
import { todayKey, useLifeStore } from './lifeStore';
import { QuickParseSheet } from './QuickParseSheet';
import { EmojiPickerSheet } from './EmojiPickerSheet';

function dayLabel(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${m}.${String(d).padStart(2, '0')}`;
}


/**
 * 首页「此刻」：Kitory 今日片刻的轻量版。
 * 文字 / 表情 / 一张照片，保存后进 /timeline；一句话拆多条从右上角进。
 * 也接受日历选中的日期：可以补记那一天，也可以一键回到今天。
 */
export function MomentCard({
  date,
  onDateReset,
}: {
  date?: string;
  onDateReset?: () => void;
}) {
  const records = useLifeStore((s) => s.records);
  const loaded = useLifeStore((s) => s.loaded);
  const load = useLifeStore((s) => s.load);
  const add = useLifeStore((s) => s.add);

  const [text, setText] = useState('');
  const [mood, setMood] = useState('');
  const [image, setImage] = useState<string | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [parseOpen, setParseOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const today = todayKey();
  const activeDate = date ?? today;
  const isToday = activeDate === today;
  const todays = records.filter((r) => r.kind === 'quick' && r.date === activeDate).slice(0, 2);

  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    setImageBusy(true);
    try {
      const up = await uploadImage(file);
      setImage(up.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : '这张图读不出来，换一张试试');
    } finally {
      setImageBusy(false);
    }
  };

  const save = async () => {
    if (busy) return;
    if (!text.trim() && !image) return;
    setBusy(true);
    setError('');
    try {
      await add({
        kind: 'quick',
        title: text.trim() || '一张照片',
        date: activeDate,
        category: mood,
        meta: image ? { images: [image] } : {},
      });
      setText('');
      setMood('');
      setImage(null);
    } catch {
      setError('没记下来，稍后再试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      id="home-moment"
      data-testid="home-moment"
      className="paper-card relative overflow-hidden px-4 pb-3.5 pt-3.5"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-baseline gap-2">
          <span className="text-[11px] font-semibold tracking-[0.18em] text-foreground/80">此刻</span>
          <span className="text-[10px] tracking-[0.12em] text-muted-foreground">
            {isToday ? 'NOW' : 'THEN'} · {dayLabel(activeDate)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {!isToday && onDateReset && (
            <button
              type="button"
              onClick={onDateReset}
              className="text-[10px] text-muted-foreground transition hover:text-foreground"
            >
              回今天
            </button>
          )}
          <button
            type="button"
            onClick={() => setParseOpen(true)}
            className="flex items-center gap-1 rounded-full bg-foreground/[0.055] px-2.5 py-1 text-[10px] text-foreground/70 transition hover:bg-foreground/[0.09]"
          >
            <Sparkles className="h-3 w-3" /> 一句话记
          </button>
          <Link
            to="/timeline"
            className="flex items-center gap-0.5 text-[10px] text-muted-foreground transition hover:text-foreground"
          >
            时间线 <ArrowUpRight className="h-3 w-3" />
          </Link>
          <Link
            to="/toolbox"
            className="text-[10px] text-muted-foreground transition hover:text-foreground"
          >
            工具
          </Link>
        </div>
      </div>

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        maxLength={500}
        placeholder={isToday ? '这一刻，有什么想留下的？' : '补一句那天想留下的…'}
        className="mt-2.5 w-full resize-none bg-transparent text-[13.5px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/65"
      />

      {image && (
        <div className="relative mt-2 w-fit">
          <img src={image} alt="此刻的照片" className="h-24 w-24 rounded-xl object-cover" />
          <button
            type="button"
            aria-label="移除照片"
            onClick={() => setImage(null)}
            className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-foreground text-background shadow"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {error && <p className="mt-1.5 text-[10px] text-destructive">{error}</p>}

      <div className="mt-2 flex items-center justify-between border-t border-border/55 pt-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={imageBusy}
            aria-label="加一张照片"
            className="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground transition hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
          >
            {imageBusy ? <Camera className="h-4 w-4 animate-pulse" /> : <ImagePlus className="h-4 w-4" />}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(e) => {
              void pickImage(e.target.files?.[0]);
              e.currentTarget.value = '';
            }}
          />
          <span className="mx-1 h-3 w-px bg-border" />
          <button
            type="button"
            onClick={() => setEmojiOpen(true)}
            aria-label="选择表情"
            className="flex h-7 items-center gap-1 rounded-full px-1.5 text-[15px] transition hover:bg-foreground/[0.06]"
          >
            <span>{mood || '🙂'}</span>
            <span className="text-[9px] font-normal tracking-wide text-muted-foreground">表情</span>
          </button>
        </div>
        <button
          type="button"
          data-testid="moment-save"
          onClick={() => void save()}
          disabled={busy || (!text.trim() && !image)}
          className="flex items-center gap-1 rounded-full bg-foreground px-3 py-1.5 text-[10.5px] font-medium text-background transition disabled:opacity-35"
        >
          <Check className="h-3 w-3" /> {busy ? '记着…' : '记下'}
        </button>
      </div>

      {todays.length > 0 && (
        <div className="mt-2 space-y-1 border-t border-border/45 pt-2">
          {todays.map((r) => (
            <Link
              key={r.id}
              to="/timeline"
              className="flex items-center gap-2 rounded-lg px-1 py-0.5 text-[10.5px] text-muted-foreground transition hover:text-foreground"
            >
              <span className="shrink-0 tabular-nums opacity-70">{r.time || '—'}</span>
              <span className="truncate">{r.title}</span>
              {r.category && <span className="shrink-0">{r.category}</span>}
            </Link>
          ))}
        </div>
      )}

      <QuickParseSheet open={parseOpen} onClose={() => setParseOpen(false)} />
      <EmojiPickerSheet open={emojiOpen} onClose={() => setEmojiOpen(false)} onPick={setMood} />
    </section>
  );
}
