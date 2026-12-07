import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, GraduationCap, Heart, Sparkles } from 'lucide-react';
import { fetchClips } from '@/features/wishlist/clips';
import { fetchWishes } from '@/features/wishlist/inspiration';
import { useMomentsStore } from '@/features/moments/momentsStore';
import { courseInWeek, todayDay, useTimetableStore } from '@/features/schedule/timetableStore';

/**
 * 小屋里的三个小组件：灵感 / 心动 / 课程表。
 * 原先它们占着拾光滚轮的三格，现在滚轮只留「去处」，这三样回到小屋当摘要。
 */
export function HomeWidgets() {
  const [wishCount, setWishCount] = useState<number | null>(null);
  const moments = useMomentsStore((s) => s.items);
  const loadMoments = useMomentsStore((s) => s.load);
  const courses = useTimetableStore((s) => s.courses);
  const currentWeek = useTimetableStore((s) => s.currentWeek);
  const loadCourses = useTimetableStore((s) => s.load);

  useEffect(() => {
    let alive = true;
    void Promise.all([fetchClips(), fetchWishes()])
      .then(([clips, wishes]) => {
        if (alive) setWishCount(clips.length + wishes.length);
      })
      .catch(() => {
        if (alive) setWishCount(0);
      });
    void loadMoments();
    void loadCourses();
    return () => {
      alive = false;
    };
    // 只在首次进入小屋时拉一次；后面由各自页面维护
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const day = todayDay();
  const todayCourses = courses
    .filter((c) => c.day === day && courseInWeek(c, currentWeek))
    .sort((a, b) => a.startPeriod - b.startPeriod);
  const firstCourse = todayCourses[0]?.name;

  return (
    <section className="px-4" data-testid="home-widgets">
      <div className="grid grid-cols-3 gap-2.5">
        <WidgetLink
          to="/wishlist"
          testid="home-widget-inspiration"
          icon={<Sparkles className="h-[15px] w-[15px]" strokeWidth={1.6} />}
          label="灵感"
          hint={wishCount === null ? '正在整理' : `${wishCount} 条收藏`}
        />
        <WidgetLink
          to="/moments"
          testid="home-widget-moments"
          icon={<Heart className="h-[15px] w-[15px]" strokeWidth={1.6} />}
          label="心动"
          hint={moments.length ? `${moments.length} 条心动` : '还没有收藏'}
        />
        <WidgetLink
          to="/schedule"
          testid="home-widget-schedule"
          icon={<GraduationCap className="h-[15px] w-[15px]" strokeWidth={1.6} />}
          label="课程表"
          hint={
            todayCourses.length
              ? `${todayCourses.length} 节${firstCourse ? ` · ${firstCourse}` : ''}`
              : '今天没课'
          }
        />
      </div>
    </section>
  );
}

function WidgetLink({
  to,
  testid,
  icon,
  label,
  hint,
}: {
  to: string;
  testid: string;
  icon: ReactNode;
  label: string;
  hint: string;
}) {
  return (
    <Link
      to={to}
      data-testid={testid}
      className="paper-card group flex min-h-[92px] flex-col justify-between p-3 transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_28px_60px_-44px_rgba(20,20,24,0.5)] active:scale-[0.985]"
    >
      <span className="flex items-start justify-between">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.055] text-foreground/75 dark:bg-white/[0.07] dark:text-foreground/80">
          {icon}
        </span>
        <ArrowUpRight className="h-3 w-3 text-muted-foreground/45 transition group-hover:text-foreground/70" />
      </span>
      <span className="mt-2 block">
        <span className="block text-[13px] font-medium tracking-tight text-foreground">{label}</span>
        <span className="mt-0.5 block truncate text-[9.5px] leading-tight text-muted-foreground">{hint}</span>
      </span>
    </Link>
  );
}
