import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * User Profile / 活手记（2026-11-29）
 *
 * 一份人类可直接读改的 Markdown，固定 6 节：
 * 1-5 节 = 每轮常驻注入；第 6 节 = 观察池，永不注入。
 * 每次保存都写 rev_xxx.md 快照；支持校验、回滚、清空。
 *
 * 按 PDF 的约束：1-5 节目标 800-1200 字，硬上限 1500；单条 ≤200 字；
 * 新版有效字符不得低于旧版 55%（除非 force）；拒绝带时间戳的对话原文。
 */

const DIR = join(process.cwd(), 'data', 'user-profile');
const CURRENT = join(DIR, 'current.md');
const REV_DIR = join(DIR, 'revisions');

const DEFAULT_MARKDOWN = `# About 肆佑

> 记在手边的长期观察活手记。只记长期性格、做事习惯、相处边界与稳定的生活习惯，不写流水账、不记短期过期的临时近况，也不替对方下死结论；如有偏差或过时，用户可随时直接删改。

## 1. 性格与情绪节奏

## 2. 做事与协作风格

## 3. 相处方式与边界

## 4. 交互偏好与雷区

## 5. 长期生活节律（不含短期行程）

## 6. 先记着看（尚未定型，代码隔离绝不注入对话）
`;

function ensure() {
  if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true });
  if (!existsSync(REV_DIR)) mkdirSync(REV_DIR, { recursive: true });
  if (!existsSync(CURRENT)) writeFileSync(CURRENT, DEFAULT_MARKDOWN, 'utf8');
}

export interface ProfileSection {
  no: number;
  title: string;
  body: string;
}

export interface ParsedProfile {
  markdown: string;
  sections: ProfileSection[];
  /** 1-5 节有效字符（去空白） */
  activeChars: number;
  updatedAt: number;
}

export interface ProfileError {
  message: string;
  code?: string;
}

const HEADING = /^##\s*([1-6])\.\s*(.+?)\s*$/gm;

export function parseProfile(markdown: string): ProfileSection[] {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const matches = [...normalized.matchAll(HEADING)];
  const out: ProfileSection[] = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index ?? normalized.length : normalized.length;
    out.push({ no: Number(m[1]), title: m[2], body: normalized.slice(start, end).trim() });
  }
  return out;
}

function activeChars(sections: ProfileSection[]): number {
  return sections
    .filter((s) => s.no <= 5)
    .map((s) => s.body)
    .join('')
    .replace(/\s+/g, '').length;
}

function validateStructure(sections: ProfileSection[]): ProfileError | null {
  if (sections.length !== 6) return { message: '必须且只能有 ## 1. 到 ## 6. 六节', code: 'STRUCTURE' };
  for (let i = 0; i < 6; i++) {
    if (sections[i].no !== i + 1) return { message: '六节必须按 1-6 连续排列，不能缺节/乱序', code: 'STRUCTURE' };
  }
  return null;
}

function validateContent(markdown: string, old?: string, force = false): ProfileError | null {
  const sections = parseProfile(markdown);
  const struct = validateStructure(sections);
  if (struct) return struct;
  if (sections.some((s) => s.no <= 5 && !s.body.trim())) {
    return { message: '第 1-5 节不能整节为空；没有内容就先留一条占位观察', code: 'EMPTY' };
  }
  const active = activeChars(sections);
  if (active > 1500) return { message: `1-5 节共 ${active} 字，硬上限 1500 字`, code: 'TOO_LONG' };

  for (const s of sections) {
    for (const line of s.body.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      if (t.length > 200) return { message: `「${t.slice(0, 18)}…」超过单条 200 字`, code: 'ITEM_TOO_LONG' };
      if (/^\[\d{1,2}:\d{2}\]/.test(t) || /^(?:用户|user|assistant|AI|白起)[：:]/.test(t)) {
        return { message: '检测到对话原文/时间戳，请改写成一句观察，不要粘聊天记录', code: 'TRANSCRIPT' };
      }
    }
  }

  if (old && !force) {
    const oldActive = activeChars(parseProfile(old));
    if (oldActive >= 200 && active < oldActive * 0.55) {
      return {
        message: `新版有效字数 ${active}，低于旧版 ${oldActive} 的 55%；确认要大幅删减请点「强制保存」`,
        code: 'SHRINK',
      };
    }
  }
  return null;
}

export function getProfile(): ParsedProfile {
  ensure();
  const markdown = readFileSync(CURRENT, 'utf8');
  const sections = parseProfile(markdown);
  return {
    markdown,
    sections,
    activeChars: activeChars(sections),
    updatedAt: statSync(CURRENT).mtimeMs,
  };
}

export function getProfileInjection(): string {
  ensure();
  const markdown = readFileSync(CURRENT, 'utf8');
  const sections = parseProfile(markdown).filter((s) => s.no <= 5);
  if (sections.length !== 5) return '';
  const body = sections
    .map((s) => `## ${s.no}. ${s.title}\n${s.body.trim()}`)
    .join('\n\n')
    .trim();
  if (!body.replace(/##\s*\d\..*/g, '').trim()) return '';
  return [
    '【关于对方：手边观察手记】',
    '本手记是日常沉淀的长期观察备忘，不是固定指令；遇到冲突时，优先参考对方对当前情境更具体、更新的表达。',
    body,
  ].join('\n\n');
}

export function listRevisions(): { id: string; savedAt: number; chars: number }[] {
  ensure();
  return readdirSync(REV_DIR)
    .filter((f) => /^rev_\d+\.md$/.test(f))
    .map((f) => {
      const p = join(REV_DIR, f);
      return { id: f, savedAt: statSync(p).mtimeMs, chars: readFileSync(p, 'utf8').length };
    })
    .sort((a, b) => b.savedAt - a.savedAt)
    .slice(0, 30);
}

function snapshot(markdown: string): string {
  ensure();
  const id = `rev_${Date.now()}.md`;
  writeFileSync(join(REV_DIR, id), markdown, 'utf8');
  return id;
}

export function saveProfile(markdown: string, force = false): { ok: true; chars: number } | ProfileError {
  ensure();
  const old = existsSync(CURRENT) ? readFileSync(CURRENT, 'utf8') : '';
  const err = validateContent(markdown, old, force);
  if (err) return err;
  if (old) snapshot(old);
  writeFileSync(CURRENT, markdown.replace(/\r\n/g, '\n'), 'utf8');
  return { ok: true, chars: activeChars(parseProfile(markdown)) };
}

export function rollback(id: string): { ok: true } | ProfileError {
  ensure();
  if (!/^rev_\d+\.md$/.test(id)) return { message: '快照 id 不合法', code: 'BAD_ID' };
  const p = join(REV_DIR, id);
  if (!existsSync(p)) return { message: '快照不存在', code: 'NOT_FOUND' };
  const markdown = readFileSync(p, 'utf8');
  const err = validateContent(markdown);
  if (err) return err;
  const old = readFileSync(CURRENT, 'utf8');
  snapshot(old);
  writeFileSync(CURRENT, markdown, 'utf8');
  return { ok: true };
}

export function clearProfile(): { ok: true } {
  ensure();
  const old = existsSync(CURRENT) ? readFileSync(CURRENT, 'utf8') : '';
  if (old) snapshot(old);
  writeFileSync(CURRENT, DEFAULT_MARKDOWN, 'utf8');
  return { ok: true };
}
