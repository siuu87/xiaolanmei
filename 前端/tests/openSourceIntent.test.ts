/**
 * 「开源汇总」本地意图纯函数单测（2026-12-20）。
 * 跑法（前端没装 tsx，借后端的）：
 *   cd 前端 && node ../后端/node_modules/tsx/dist/cli.mjs --test tests/openSourceIntent.test.ts
 *
 * 覆盖：GitHub 地址/简写解析、加到汇总（分组猜测）、检查更新、没给地址时的补链接提示、
 * 以及待办正则的防截胡守卫（「记一条笔记 / 加待办」不能被当成开源项目）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectOpenSourceIntent,
  looksLikeOpenSourceTask,
  parseGithubRepo,
} from '@/features/chat/openSourceIntent';

test('parseGithubRepo：完整链接 / releases 链接 / owner/repo 简写', () => {
  assert.deepEqual(parseGithubRepo('https://github.com/K1ssmytear/LoveNest'), {
    owner: 'K1ssmytear',
    repo: 'LoveNest',
  });
  assert.deepEqual(
    parseGithubRepo('https://github.com/K1ssmytear/LoveNest/releases/tag/lianai-jinxiu-v1.0.0'),
    { owner: 'K1ssmytear', repo: 'LoveNest' },
  );
  assert.deepEqual(parseGithubRepo('github.com/acme/widget.git'), { owner: 'acme', repo: 'widget' });
  assert.deepEqual(parseGithubRepo('把 siuu87/xiaolanmei 加到汇总'), { owner: 'siuu87', repo: 'xiaolanmei' });
  // 日期 / 文件路径 / 普通句子不当仓库
  assert.equal(parseGithubRepo('12/20 加到汇总'), null);
  assert.equal(parseGithubRepo('把 src/index 记一下'), null);
  assert.equal(parseGithubRepo('今天天气怎么样'), null);
});

test('detect：把这个加到开源汇总：<链接> → add，默认参考资料', () => {
  const r = detectOpenSourceIntent(
    '把这个加到开源汇总：https://github.com/K1ssmytear/LoveNest/releases/tag/lianai-jinxiu-v1.0.0',
  );
  assert.ok(r && r.action === 'add');
  assert.equal(r.repoUrl, 'https://github.com/K1ssmytear/LoveNest');
  assert.equal(r.owner, 'K1ssmytear');
  assert.equal(r.repo, 'LoveNest');
  assert.equal(r.kind, 'reference');
  assert.equal(r.note, undefined);
});

test('detect：提到「技能 / 提示词」→ skill，并带备注；提到接入/在用 → imported', () => {
  const skill = detectOpenSourceIntent('把 LoveNest 这个恋爱提示词技能加到汇总：https://github.com/K1ssmytear/LoveNest');
  assert.ok(skill && skill.action === 'add');
  assert.equal(skill.kind, 'skill');
  assert.equal(skill.note, '恋爱提示词技能');

  const imported = detectOpenSourceIntent('这个是我已经接入在用的服务，加到开源汇总：https://github.com/wave2234/recipe-nook');
  assert.ok(imported && imported.action === 'add');
  assert.equal(imported.kind, 'imported');
});

test('detect：owner/repo 简写 + 放你那边开源清单里 等松散说法也能加', () => {
  const r = detectOpenSourceIntent('把 siuu87/xiaolanmei 加到汇总');
  assert.ok(r && r.action === 'add');
  assert.equal(r.repoUrl, 'https://github.com/siuu87/xiaolanmei');

  const loose = detectOpenSourceIntent('github.com/P0luz/Ombre-Brain 放进你那边开源清单里');
  assert.ok(loose && loose.action === 'add');
  assert.equal(loose.kind, 'reference');

  const looseImported = detectOpenSourceIntent('这个已经接入在用的服务，放你那边开源清单里：github.com/wave2234/recipe-nook');
  assert.ok(looseImported && looseImported.action === 'add');
  assert.equal(looseImported.kind, 'imported');
});

test('detect：没给地址但在说「把 X 加到汇总」→ need-repo；普通聊天 → null', () => {
  const r = detectOpenSourceIntent('把 LoveNest 加到汇总');
  assert.ok(r && r.action === 'need-repo');
  assert.equal(detectOpenSourceIntent('今天天气怎么样'), null);
  assert.equal(detectOpenSourceIntent('记一条笔记：下午去图书馆'), null);
  assert.equal(detectOpenSourceIntent('帮我把这个加到待办：买牛奶'), null);
  assert.equal(detectOpenSourceIntent('把 github 上那个项目记到待办里'), null);
  assert.equal(detectOpenSourceIntent('今天在 github 上看到个有趣的开源项目'), null);
});

test('detect：检查更新（指定仓库 / 全部）', () => {
  const one = detectOpenSourceIntent('检查一下 K1ssmytear/LoveNest 有没有新版本');
  assert.deepEqual(one, { action: 'refresh', owner: 'K1ssmytear', repo: 'LoveNest' });

  const oneUrl = detectOpenSourceIntent('帮我看看 https://github.com/K1ssmytear/LoveNest 更新了没');
  assert.deepEqual(oneUrl, { action: 'refresh', owner: 'K1ssmytear', repo: 'LoveNest' });

  const all = detectOpenSourceIntent('看看开源汇总有没有更新');
  assert.deepEqual(all, { action: 'refresh' });

  // 「检查一下这个项目」没有更新字样 → 不抢（交给模型）
  assert.equal(detectOpenSourceIntent('帮我检查一下 https://github.com/K1ssmytear/LoveNest 这个项目'), null);
});

test('looksLikeOpenSourceTask：开源/汇总句不被待办正则截胡，但带「待办」的照旧放行', () => {
  assert.equal(looksLikeOpenSourceTask('把这个加到汇总：https://github.com/K1ssmytear/LoveNest'), true);
  assert.equal(looksLikeOpenSourceTask('把 xxx 从汇总里删掉'), true);
  assert.equal(looksLikeOpenSourceTask('把 LoveNest 加到汇总'), true);
  // 普通待办 / 待办相关保持不变
  assert.equal(looksLikeOpenSourceTask('记一条笔记：下午去图书馆'), false);
  assert.equal(looksLikeOpenSourceTask('帮我把这个 github 项目记到待办里'), false);
  assert.equal(looksLikeOpenSourceTask('记一条待办：去 github 看开源项目'), false);
  assert.equal(looksLikeOpenSourceTask('今天天气怎么样'), false);
});
