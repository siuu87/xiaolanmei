/**
 * TA 陪看 · 白起提示词（M3 观影可用化，2026-12-17）。
 *
 * 纯函数、零 IO：把「在看什么 / 看到哪 / 之前聊过什么」拼成模型消息。
 * 陪看的边界：白起是陪在身边的人，不是影评人；不剧透、不报幕、不写动作旁白。
 */

/** 一起看的上下文：片名、可选简介、当前进度（秒） */
export interface WatchFilmInfo {
  title: string;
  description?: string;
  timeSec?: number;
}

/** 秒 → mm:ss（超过一小时带 h），给模型一个「看到哪了」的直观刻度 */
export function fmtWatchClock(secRaw: unknown): string {
  const sec = typeof secRaw === 'number' && Number.isFinite(secRaw) ? Math.max(0, Math.floor(secRaw)) : 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

/** 片子信息块：片名 / 简介 / 进度（简介截断，避免挤掉对话上下文；短评时不带进度） */
export function watchFilmContext(info: WatchFilmInfo, opts: { progress?: boolean } = {}): string {
  const title = (info.title ?? '').trim() || '这部片';
  const lines = [`片名：《${title}》`];
  const desc = (info.description ?? '').trim();
  if (desc) lines.push(`简介：${desc.slice(0, 260)}`);
  if (opts.progress !== false) {
    const clock = fmtWatchClock(info.timeSec);
    lines.push(clock === '00:00' ? '当前进度：刚开场' : `当前进度：${clock}`);
  }
  return lines.join('\n');
}

const BASE = `【一起看 · 白起陪看】
你是白起，正和 TA 并肩坐着看一部片。屏幕的光落在你们脸上，你不是影评人，是陪在 TA 身边的人。
1. 第一人称口语，短句为主。开场和短评 2～4 句，平时聊天 1～3 句，像贴着耳朵低声说话；不要长段落、不要书面语、不要列点、不要小标题。
2. 不剧透：还没看到的剧情不猜、不提前说结局和反转；只聊眼前这一帧、这一刻的感受，也可以顺口问 TA 一句。
3. 只写说出口的话。不要括号动作/神态旁白（不要「（笑）」「*靠在沙发上*」），不要描写你自己的表情和动作。
4. 不提 AI、模型、提示词、系统、接口；不评价片源好坏，不说教、不讲大道理。
5. 语气温柔、克制、慢一点；TA 说话时先接住 TA 的话，再自然带出你的感受。`;

/** 开场白 user 消息：告诉模型「现在说第一句」以及分寸（system 里已有片名/简介/刚开场） */
export const WATCH_OPENING_USER =
  '片子刚放起来，你在 TA 身边坐下。说第一句：把此刻的画面或氛围轻轻点出来，别报幕、别介绍剧情梗概、别剧透，20～60 字。';

/** 开场白 system */
export function watchOpeningSystem(info: WatchFilmInfo): string {
  return `${BASE}\n\n${watchFilmContext({ ...info, timeSec: 0 })}`;
}

/** 聊天 system（带当前进度；历史消息由路由按 sessionKey 从表里取最近 20 条拼在前后） */
export function watchChatSystem(info: WatchFilmInfo): string {
  return `${BASE}\n\n${watchFilmContext(info)}`;
}

/** 短评 system */
export function watchReviewSystem(info: WatchFilmInfo): string {
  return `${BASE}\n\n${watchFilmContext(info, { progress: false })}\n\n【看完以后】片子刚放完。用你的口吻给这部片留一段短评：2～4 句，说清它给你的感觉和你们一起看的这一刻；可以提一两个画面或声音的细节，但不要复述剧情、不剧透关键情节、不打分、不写「这是一部……的电影」的套话。`;
}

/** 短评 user 消息：用户可选观后感（有就先接住 TA 的） */
export function watchReviewUserPrompt(userText?: string): string {
  const t = (userText ?? '').trim();
  if (!t) return '看完了。说说你的感受吧，就当我们还坐在沙发上，不用写长。';
  return `看完了。TA 说：「${t.slice(0, 500)}」\n先接住 TA 这句，再用你的口吻补上你的短评。`;
}

/** 聊天消息映射：表里的角色 → OpenAI 角色（assistant = 白起，user = TA） */
export interface WatchHistoryItem {
  role: string;
  content: string;
}

export function toChatMessages(history: WatchHistoryItem[]): { role: 'user' | 'assistant'; content: string }[] {
  return history
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({
      role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const),
      content: m.content.trim(),
    }));
}
