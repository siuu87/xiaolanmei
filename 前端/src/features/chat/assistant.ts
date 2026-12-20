import { useTodoStore, isTodoDone, type Todo } from '@/features/home/todoStore';
import { usePeriodStore, todayISODate, careMessage } from '@/features/home/periodStore';
import { useDiaryStore } from '@/features/diary/diaryStore';
import { useTimetableStore, WEEKDAY_LABELS, DEFAULT_TOTAL_WEEKS, COURSE_COLORS, type Course, type Parity } from '@/features/schedule/timetableStore';
import { addOpenSource, listOpenSource, refreshOpenSource } from '@/lib/api/openSource';
import { findWatchSource } from '@/lib/api/watchCatalog';
import { isPlayableUrl, normalizeCategory, useWatchListStore } from '@/features/sky/watchListStore';
import {
  detectOpenSourceIntent,
  looksLikeOpenSourceTask,
  OPEN_SOURCE_KIND_LABELS,
  type OpenSourceIntent,
} from './openSourceIntent';
import {
  detectWatchSourceIntent,
  formatWatchSourceReply,
  WATCH_SOURCE_EMPTY_TITLE_REPLY,
  type WatchSourceAdded,
  type WatchSourceIntent,
} from './watchIntent';

/** 按文本模糊匹配一条待办（双向包含即可） */
function findTodo(todos: Todo[], q: string): Todo | undefined {
  if (!q) return undefined;
  return todos.find((x) => x.text.includes(q) || q.includes(x.text));
}

/** 去掉结尾的句号/感叹号等语气词 */
function clean(s: string): string {
  return s.replace(/[。！!？?…]+$/, '').trim();
}

/** 解析「周几 第X-Y节 课程名 [@/教室 地点] [周次]」→ 课程字段；解析不出返回 null */
function parseCourseSpec(s: string): Omit<Course, 'id' | 'color'> | null {
  const dayMap: Record<string, number> = {
    周一: 1, 星期一: 1, 礼拜一: 1,
    周二: 2, 星期二: 2, 礼拜二: 2,
    周三: 3, 星期三: 3, 礼拜三: 3,
    周四: 4, 星期四: 4, 礼拜四: 4,
    周五: 5, 星期五: 5, 礼拜五: 5,
    周六: 6, 星期六: 6, 礼拜六: 6,
    周日: 7, 周天: 7, 星期日: 7, 星期天: 7, 礼拜日: 7, 礼拜天: 7,
  };
  const dayKey = Object.keys(dayMap).find((k) => s.includes(k));
  if (!dayKey) return null;

  // 节次：第X-Y节 / 第X节
  const period = s.match(/第(\d{1,2})(?:[-~—到至](\d{1,2}))?节/);
  if (!period) return null;
  const startPeriod = Number(period[1]);
  const endPeriod = Number(period[2] || period[1]);

  // 周次：X-Y周 / 单周 / 双周
  const weeks = s.match(/(\d{1,2})\s*[-~—到至]\s*(\d{1,2})\s*周/);
  let startWeek = 1;
  let endWeek = DEFAULT_TOTAL_WEEKS;
  let parity: Parity = 'all';
  if (weeks) {
    startWeek = Number(weeks[1]);
    endWeek = Number(weeks[2]);
  } else if (/单周/.test(s)) {
    parity = 'odd';
  } else if (/双周/.test(s)) {
    parity = 'even';
  }

  let rest = s.replace(dayKey, ' ').replace(period[0], ' ');
  if (weeks) rest = rest.replace(weeks[0], ' ');
  let location: string | undefined;
  const loc = rest.match(/[@在](\S+)/) || rest.match(/教室([^\s，,。]+)/);
  if (loc) {
    location = loc[1];
    rest = rest.replace(loc[0], ' ');
  }
  const name = rest.replace(/[^一-龥A-Za-z0-9]+/g, ' ').trim();
  if (!name) return null;
  return { name, location, day: dayMap[dayKey], startPeriod, endPeriod, startWeek, endWeek, parity };
}

/** 开源汇总本地意图落地（调后端接口，确定性执行；文案里带上结果，不影响聊天流） */
async function handleOpenSourceIntent(osi: OpenSourceIntent, raw: string): Promise<string> {
  if (osi.action === 'add') {
    const label = OPEN_SOURCE_KIND_LABELS[osi.kind];
    try {
      await addOpenSource(osi.repoUrl, osi.note, osi.kind);
      return `已加进「工作台 → 开源」汇总（${label}）：${osi.owner}/${osi.repo} ✅ 以后在那边点「检查更新」就能查新版。`;
    } catch (err) {
      const msg = (err as Error).message || '添加失败';
      if (msg.includes('已经在清单里')) {
        return `这个已经在「工作台 → 开源」汇总里了（${osi.owner}/${osi.repo}）✅ 不用重复加，去那边就能看到。`;
      }
      return `没加上：${msg}。稍后再试一次，或打开 工作台 → 开源 手动贴地址添加。`;
    }
  }

  if (osi.action === 'refresh') {
    try {
      const before = await listOpenSource();
      const target =
        osi.owner && osi.repo
          ? before.items.find(
              (x) =>
                x.owner.toLowerCase() === osi.owner!.toLowerCase() &&
                x.repo.toLowerCase() === osi.repo!.toLowerCase(),
            )
          : undefined;
      if (osi.owner && osi.repo && !target) {
        return `「${osi.owner}/${osi.repo}」还没进「工作台 → 开源」汇总，先发我一句「把这个加到汇总：https://github.com/${osi.owner}/${osi.repo}」我把它加进去。`;
      }
      await refreshOpenSource(target?.id);
      const after = await listOpenSource();
      if (target) {
        const fresh = after.items.find((x) => x.id === target.id);
        if (!fresh) return `检查「${target.name}」时它已经不在汇总里了。`;
        if (fresh.checkError) return `检查「${fresh.name}」没成功：${fresh.checkError}。稍后再试。`;
        if (fresh.hasUpdate) {
          return `检查好了：「${fresh.name}」有新版本 ${fresh.latestVersion}（之前记的是 ${fresh.seenVersion ?? '无'}）✅ 去 工作台 → 开源 就能看到。`;
        }
        return `检查好了：「${fresh.name}」已经是最新${fresh.latestVersion ? `（${fresh.latestVersion}）` : '（还没发过 release，只记录了仓库）'} ✅`;
      }
      const upd = after.items.filter((x) => x.hasUpdate);
      const failed = after.items.filter((x) => x.checkError).length;
      return `已检查「工作台 → 开源」汇总：共 ${after.items.length} 个${upd.length ? `，${upd.length} 个有更新（${upd.slice(0, 4).map((x) => x.name).join('、')}${upd.length > 4 ? '…' : ''}）` : '，目前都是最新'}${failed ? `；${failed} 个没查到（GitHub 可能限流，稍后再试）` : ''}。`;
    } catch (err) {
      return `检查更新没成功：${(err as Error).message}。稍后再试。`;
    }
  }

  // need-repo：没给具体仓库地址。先看是不是在说清单里已有的项目，否则请用户补链接。
  try {
    const low = raw.toLowerCase();
    const list = await listOpenSource();
    const hit = list.items.find((x) => {
      const fullLow = x.name.toLowerCase();
      return low.includes(x.repo.toLowerCase()) || low.includes(fullLow) || low.includes(fullLow.split('/')[1] ?? '');
    });
    if (hit) {
      return `「${hit.name}」已经在「工作台 → 开源」汇总里了 ✅ 不用重复加；想改分组/备注/移除，去那边点一下就行。`;
    }
  } catch {
    /* 查不到清单就让用户发地址，不挡事 */
  }
  return '发我 GitHub 仓库地址（如 https://github.com/owner/repo 或 owner/repo），我这就加进「工作台 → 开源」汇总 ✅';
}

/** 标题归一：去空白/标点/大小写，用于片单去重（候选标题常带「（2008）」「_电影」等尾巴） */
function normWatchTitle(x: string): string {
  return String(x ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * 联网找片源本地意图落地（M3+ · 用户需求「片源可以让 char 上网去找」）：
 * 调后端 `POST /api/watch/find-source`（Bing/百度搜索 → 抽直链/正规平台播放页 → 逐条探测 → 模型写 note），
 * 把排在最前的最佳候选加进片单（先 load 再 add，避免用 [新条目] 整体覆盖后端已有片单），
 * 回一条带候选标题 + 来源 + 可见 URL 的 markdown。失败也给中文说明，不抛异常。
 */
async function handleWatchSourceIntent(intent: WatchSourceIntent): Promise<string> {
  if (!intent.title.trim()) return WATCH_SOURCE_EMPTY_TITLE_REPLY;

  let result;
  try {
    result = await findWatchSource(intent.query);
  } catch (err) {
    const msg = (err as Error).message || '网络开小差了';
    return `联网找片源没成功：${msg}。稍后再试一次，或者去「一起看」的找片面板手动搜搜看。`;
  }

  // 最佳候选：后端已把「能直接内嵌播的直链」排在前面，这里取第一个带 http(s) 片源的
  const best = result.candidates.find((c) => isPlayableUrl(c.url)) ?? null;
  let added: WatchSourceAdded | null = null;
  if (best) {
    try {
      // 先 load 再 add：add 会把当前列表整体 PUT 回后端，没 load 过会用 [新条目] 覆盖已有片单
      await useWatchListStore.getState().load();
      const items = useWatchListStore.getState().items;
      const wantTitle = normWatchTitle(intent.title);
      const bestTitle = normWatchTitle(best.title);
      const exist = items.find(
        (it) =>
          (it.url && it.url === best.url) ||
          (bestTitle && normWatchTitle(it.title) === bestTitle) ||
          (wantTitle.length >= 2 && normWatchTitle(it.title).includes(wantTitle)),
      );
      if (exist) {
        added = { title: exist.title, already: true };
      } else {
        const title = (best.title || result.title || intent.title).trim().slice(0, 80);
        useWatchListStore.getState().add({
          title,
          category: normalizeCategory(`${intent.title} ${best.title}`),
          status: 'planned',
          note: `来自联网找片 · ${best.source}${best.inline ? '' : ' · 播放页'}`,
          source: 'ai',
          url: best.url,
        });
        added = { title, already: false };
      }
    } catch {
      /* 片单写失败不挡回复：候选清单照常给，用户可在观影页手动加 */
      added = null;
    }
  }
  return formatWatchSourceReply(result, added);
}

/**
 * 本地意图：经期 / 待办 / 开源汇总 / 联网找片源的确定性指令，秒回且直接改数据。
 * 命中返回回复文案；未命中返回 null（聊天页再走模型流式 /api/chat/stream）。
 * 2026-12-20 起改为 async：开源汇总要调后端接口（加汇总 / 检查更新）才能回结果。
 */
export async function matchLocalIntent(raw: string): Promise<string | null> {
  const store = useTodoStore.getState();
  const todos = store.todos;
  const t = raw.trim();

  // 开源汇总：排在所有正则之前——「把这个加到汇总：<GitHub 地址>」不能被下面待办「加…」正则截胡成待办；
  // 日常 / 深聊 / 手机 PWA 都走这里，深聊 + 专注 + 工具架仍可走 AI 工具（open_source_add）。
  const osi = detectOpenSourceIntent(t);
  if (osi) return handleOpenSourceIntent(osi, t);

  // 联网找片源：排在经期/待办之前——「看《XXX》给我找个能播的地址」不能被下面「看/找」类正则截胡；
  // 命中后会调 /api/watch/find-source（Bing/百度搜索 + 可达性探测，总 ≤15s）并自动把最佳候选加入片单。
  const wsi = detectWatchSourceIntent(t);
  if (wsi) return handleWatchSourceIntent(wsi);

  // 经期：口头确认「来了」（记入第 1 天）
  if (/^(来了|今天来了|今天开始|来例假了|大姨妈来了|月经来了)/.test(t)) {
    usePeriodStore.getState().confirmStart(todayISODate());
    return `已记入今天为经期第 1 天。${careMessage(usePeriodStore.getState())}`;
  }

  // 经期：痛经 / 不适（记录症状）
  if (/^(痛经|肚子疼|肚子痛|好痛|很难受|不舒服|难受)/.test(t)) {
    const severe = /严重|好痛|很痛/.test(t);
    usePeriodStore.getState().setSymptom(todayISODate(), { cramps: severe ? 3 : 2 });
    return severe
      ? '听起来很痛，先别硬撑，喝点热的躺一躺，我一直都在 (๑•́ ₃ •̀๑)'
      : '记下了，注意保暖、多喝热水，我陪着你 🫧';
  }

  // 经期：还没来（关怀回应）
  if (/^(今天)?(还没来|没来|推迟|延后)/.test(t)) {
    return careMessage(usePeriodStore.getState());
  }

  // 查看待办
  if (/^(待办|todo|有哪些|还有哪些|列表)/i.test(t) || t === '待办') {
    const lines = todos.length
      ? todos.map((x) => `- ${x.text}${isTodoDone(x) ? '（已完成）' : ''}`).join('\n')
      : '还没有待办。';
    return `当前待办：\n${lines}`;
  }

  // 查看课程表
  if (/^(课表|课程表|我的课|这学期课)/.test(t)) {
    const courses = useTimetableStore.getState().courses;
    const groups = WEEKDAY_LABELS.map((w, i) => ({
      label: w,
      items: courses.filter((c) => c.day === i + 1).sort((a, b) => a.startPeriod - b.startPeriod),
    })).filter((g) => g.items.length > 0);
    if (groups.length === 0) {
      return '课表还是空的。说「记课程：周三 第3-4节 高数 @A102 1-16周」，或直接发张课表截图我帮你识别 📚';
    }
    const fmt = (c: Course) =>
      `- 第${c.startPeriod}${c.endPeriod !== c.startPeriod ? `-${c.endPeriod}` : ''}节 ${c.name}${c.location ? `（${c.location}）` : ''} · ${c.startWeek}-${c.endWeek}周${c.parity !== 'all' ? (c.parity === 'odd' ? '单周' : '双周') : ''}`;
    const lines = groups.map((g) => `${g.label}\n${g.items.map(fmt).join('\n')}`).join('\n');
    return `这学期的课表：\n${lines}`;
  }

  // 记课程（聊天抓取 → 写进课程表）
  const addCourse = t.match(/(?:帮我)?(?:记|加|添加|记录|记一下)(?:一节|一门|一个)?(?:课程|课)[：:，,]?\s*(.+)/);
  if (addCourse) {
    const spec = parseCourseSpec(clean(addCourse[1]));
    if (spec) {
      const store = useTimetableStore.getState();
      const color = COURSE_COLORS[store.courses.length % COURSE_COLORS.length];
      store.addCourse({ ...spec, color });
      const period = spec.endPeriod !== spec.startPeriod ? `${spec.startPeriod}-${spec.endPeriod}` : `${spec.startPeriod}`;
      return `已记入课程：${WEEKDAY_LABELS[spec.day - 1]} 第${period}节 ${spec.name}${spec.location ? `（${spec.location}）` : ''} ${spec.startWeek}-${spec.endWeek}周${spec.parity !== 'all' ? (spec.parity === 'odd' ? '单周' : '双周') : ''} ✅`;
    }
    return '我没太看懂，试试这样：「记课程：周三 第3-4节 高数 @A102 1-16周」';
  }

  // 删课程
  const delCourse = t.match(/(?:删|删除|去掉|移除)(?:掉)?(?:一节|一门)?(?:课程|课)[：:，,]?\s*(.+)/);
  if (delCourse) {
    const q = clean(delCourse[1]);
    const store = useTimetableStore.getState();
    const target = store.courses.find((c) => c.name.includes(q) || q.includes(c.name));
    if (target) {
      store.removeCourse(target.id);
      return `已删除课程「${target.name}」🗑️`;
    }
    return `没找到「${q}」这门课。`;
  }

  // 写日记（AI 代 TA 写，直接存进日记本）
  const diary = t.match(/(?:帮我)?(?:记|写|记录)(?:一下)?(?:篇)?日记[：:，,]?\s*(.+)/);
  if (diary) {
    const content = clean(diary[1]);
    if (content) {
      // AI 代 TA 写 → 归入「TA 的日记」本
      const { books } = useDiaryStore.getState();
      const partnerBook = books.find((b) => b.kind === 'partner');
      useDiaryStore.getState().addEntry({
        date: todayISODate(),
        author: 'partner',
        content,
        bookId: partnerBook?.id ?? 'book-partner',
      });
      return '已记进今天的日记 📔';
    }
    return '想记什么呀？说「记日记：今天……」我就帮你写进去。';
  }

  // 添加待办
  const add = t.match(/(?:帮我)?(?:添加|加|新增|记|写)(?:一个|一条|一下)?(?:待办|任务|提醒)?[：:，,]?\s*(.+)/);
  if (add && !looksLikeOpenSourceTask(t)) {
    const text = clean(add[1]);
    if (text) {
      store.addTodo({ text });
      return `已添加待办「${text}」✅`;
    }
  }

  // 完成待办
  const done = t.match(/(?:完成|做完|搞定|标记完成)(?:了)?(?:待办|任务)?[：:，,]?\s*(.+)/);
  if (done) {
    const q = clean(done[1]);
    const target = findTodo(todos, q);
    if (target) {
      store.setTodoDone(target.id, true);
      return `已把「${target.text}」标记为完成 ✅`;
    }
    return `没找到「${q}」这条待办。`;
  }

  // 删除待办
  const del = t.match(/(?:删除|删掉|去掉|移除|取消)(?:了)?(?:待办|任务)?[：:，,]?\s*(.+)/);
  if (del && !looksLikeOpenSourceTask(t)) {
    const q = clean(del[1]);
    const target = findTodo(todos, q);
    if (target) {
      store.removeTodo(target.id);
      return `已删除待办「${target.text}」🗑️`;
    }
    return `没找到「${q}」这条待办。`;
  }

  // 未命中本地意图 → 交给模型
  return null;
}
