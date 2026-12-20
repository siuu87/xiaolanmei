/**
 * 「开源汇总」本地意图（2026-12-20）
 *
 * 为什么要有它：
 *  - 用户从电脑或手机上直接对 AI 说「把这个加到汇总：<GitHub 地址>」时，日常模式（默认）不挂任何工具，
 *    而且这句话还会被 assistant.ts 里「加/记…」的待办正则截胡成一条待办 —— 东西永远进不了
 *    「工作台 → 开源」汇总；
 *  - 深聊 / 专注 / 工具架走 /api/chat/stream 的 AI 工具（open_source_add / open_source_refresh）。
 * 本模块只做**纯文本判定**（不碰网络/UI）：由 assistant.ts 的 matchLocalIntent 调用后直接调后端接口，
 * 保证「让 AI 直接加」的东西不管在哪个模式、哪台设备上都确定性进汇总。
 */

/** 与 后端/src/routes/openSource.ts 的 OPEN_SOURCE_KINDS 保持一致 */
export type OpenSourceKind = 'imported' | 'skill' | 'reference';

export const OPEN_SOURCE_KIND_LABELS: Record<OpenSourceKind, string> = {
  imported: '已接入',
  skill: '技能 · 提示词',
  reference: '参考资料',
};

export type OpenSourceIntent =
  | {
      action: 'add';
      repoUrl: string;
      owner: string;
      repo: string;
      kind: OpenSourceKind;
      note?: string;
    }
  | { action: 'refresh'; owner?: string; repo?: string }
  | { action: 'need-repo' };

/** GitHub 仓库链接（可带 releases/tag 后缀） */
const REPO_URL_RE = /(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i;
/** 简写 owner/repo（前后不能粘着字母数字/斜杠，避免把 URL 路径或日期切出来） */
const SHORT_REPO_RE =
  /(?:^|[^A-Za-z0-9_./-])([A-Za-z0-9][A-Za-z0-9_.-]{0,38})\/([A-Za-z0-9][A-Za-z0-9_.-]{0,38})(?=$|[^A-Za-z0-9_./-])/;
/** 「加到 / 加进 / 放进 / 收藏 / 记下 / 添加…」 */
const ADD_STRONG_RE =
  /(加到|加入|加进|加一下|加个|加进去|放进|放到|放进去|收进|收藏|记到|记进|记下|记上|记一下|添加|纳入|归档|收录|归到|汇总进|汇总到|算进|登记)/;
/** 「放你那边开源清单里 / 收进汇总 / 归到关注」这种松散的加 */
const ADD_LOOSE_RE = /(放|收|记|加|归|添|收录|收藏)[^，。！？\n]{0,6}(汇总|清单|开源|关注|收藏)/;
/** 「加到汇总 / 清单 / 开源 / 关注 / 收藏夹」——判断没给地址时是不是在说「加到某处」 */
const ADD_TARGET_RE = /(汇总|清单|开源|关注|收藏夹)/;
const CONTEXT_RE = /(开源|github|git\b|仓库|repo|汇总|清单|release)/i;
const CHECK_VERB_RE = /(检查|刷新|看看|看一下|查一下|查查|有没有|有没|是否)/;
const UPDATE_WORD_RE = /(更新|新版|新版本|版本|升级|release|最新)/i;
const SKILL_RE = /(技能|提示词|skill|prompt)/i;
const IMPORTED_RE = /(接入|已装|装好|装了|集成|部署|自托管|在跑|在用|代码|服务)/;
/** 只有句子里有这些「仓库/清单」语境时，才把 `owner/repo` 简写当仓库（避免把 src/index 这类路径当仓库） */
const SHORTHAND_ALLOW_RE = /(github|开源|仓库|repo|汇总|清单|release|关注|收藏)/i;

/** 从一句话里解析 GitHub 仓库（优先完整链接，其次 owner/repo 简写） */
export function parseGithubRepo(
  raw: string,
  opts: { allowShorthand?: boolean } = {},
): { owner: string; repo: string } | null {
  const t = raw ?? '';
  const m = t.match(REPO_URL_RE);
  if (m) {
    const owner = m[1];
    const repo = m[2].replace(/\.git$/i, '');
    if (owner && repo && owner.toLowerCase() !== 'orgs' && repo.toLowerCase() !== 'repositories') {
      return { owner, repo };
    }
  }
  const allowShort = opts.allowShorthand ?? SHORTHAND_ALLOW_RE.test(t);
  if (!allowShort) return null;
  // 去掉完整链接再找简写，避免把 URL 里的路径段当仓库
  const stripped = t.replace(/https?:\/\/\S+/g, ' ').replace(/github\.com\/\S+/gi, ' ');
  const sm = stripped.match(SHORT_REPO_RE);
  if (sm) {
    const owner = sm[1];
    const repo = sm[2];
    if (/^\d+$/.test(owner) || /^\d+$/.test(repo)) return null; // 日期 / 分数 / 节次
    if (/\.(js|ts|tsx|jsx|json|md|css|html|py|png|jpg|zip|txt|yml|yaml)$/i.test(repo)) return null; // 文件路径
    return { owner, repo };
  }
  return null;
}

/** 按句子猜分组：技能/提示词 → skill；正在用/接入的服务 → imported；其余 → reference */
function guessKind(t: string): OpenSourceKind {
  if (SKILL_RE.test(t)) return 'skill';
  if (IMPORTED_RE.test(t)) return 'imported';
  return 'reference';
}

/** 把「把这个加到汇总：URL」里剩下的那点话当备注；只剩语气词就返回 undefined */
function extractNote(t: string, repo: string): string | undefined {
  let s = t.replace(/https?:\/\/\S+/g, ' ').replace(/github\.com\/\S+/gi, ' ');
  if (repo) s = s.replace(new RegExp(repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ');
  s = s.replace(SHORT_REPO_RE, ' ');
  s = s.replace(
    /(帮我|帮忙|请|麻烦|能不能|可以|给我|把|这个|那个|这是|这个是|就是|是|一个|一下|吧|呀|啊|哦|嘛|了|的|加到|加入|加进|放进|放到|收进|收藏|记到|记进|记下|记上|添加|纳入|归档|收录|归到|汇总里|汇总中|汇总|清单里|清单中|清单|关注|收藏夹|开源|github|git|仓库|项目|repo|里面|里|中)/g,
    ' ',
  );
  s = s.replace(/[，。！!？?：:、,.;；~～\-—「」『』"'（）()\[\]【】]/g, ' ');
  const note = s.replace(/\s+/g, ' ').trim();
  return note.length >= 2 ? note.slice(0, 80) : undefined;
}

/**
 * 判定一句话是不是「开源汇总」的本地意图。
 * 返回 null = 不是这类话（继续走原来的本地意图 / 模型）。
 */
export function detectOpenSourceIntent(raw: string): OpenSourceIntent | null {
  const t = (raw ?? '').trim();
  if (!t) return null;
  const hasContext = CONTEXT_RE.test(t);
  const checkVerb = CHECK_VERB_RE.test(t);
  const updateWord = UPDATE_WORD_RE.test(t);
  // 简写 owner/repo 只在「仓库/清单语境」或「问更新」的句子里认（避免把路径当仓库）
  const repo = parseGithubRepo(t, {
    allowShorthand: SHORTHAND_ALLOW_RE.test(t) || (checkVerb && updateWord),
  });

  if (repo) {
    // ① 给到具体仓库 + 「加到/放进/收藏/记下…」→ 直接加
    if (ADD_STRONG_RE.test(t) || ADD_LOOSE_RE.test(t)) {
      return {
        action: 'add',
        repoUrl: `https://github.com/${repo.owner}/${repo.repo}`,
        owner: repo.owner,
        repo: repo.repo,
        kind: guessKind(t),
        note: extractNote(t, repo.repo),
      };
    }
    // ② 给到具体仓库 + 「检查/看看…更新」→ 只读刷新
    if (checkVerb && updateWord) return { action: 'refresh', owner: repo.owner, repo: repo.repo };
    return null;
  }

  // ③ 没给地址但明显在说「把某个加到汇总 / 清单 / 开源」→ 让用户补链接（或发现已经在汇总里）
  if (ADD_STRONG_RE.test(t) && hasContext && ADD_TARGET_RE.test(t)) return { action: 'need-repo' };
  // ④ 没给地址但明显在说「检查/刷新开源更新」
  if (checkVerb && updateWord && hasContext) return { action: 'refresh' };
  if (/(刷新|检查)/.test(t) && /(开源|汇总|清单|github)/i.test(t)) return { action: 'refresh' };
  return null;
}

/**
 * 给 assistant.ts 的待办正则用：带「开源/汇总/GitHub」上下文 + 加/记/删 话术的句子
 * 不是「记待办」也不是「删待办」，别被待办模板截胡（如「把这个加到汇总：URL」→ 待办「到汇总：URL」）。
 * 明确说「待办 / 任务 / 提醒 / todo」的句子仍然放行给待办逻辑。
 */
export function looksLikeOpenSourceTask(raw: string): boolean {
  const t = (raw ?? '').trim();
  if (!t) return false;
  if (/(待办|todo|任务|提醒)/i.test(t)) return false;
  if (!/(github|开源|汇总|清单|仓库|repo|release)/i.test(t)) return false;
  return /(加到|加入|加进|加一下|放进|放到|收进|收藏|记到|记进|记下|记上|添加|纳入|归档|收录|归到|汇总|删掉|删除|去掉|移除|取消)/.test(
    t,
  );
}
