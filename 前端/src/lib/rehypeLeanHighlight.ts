/**
 * 精简版代码高亮（2026-11-24）。
 *
 * 为什么不用 rehype-highlight：它在模块顶层 `import {common} from 'lowlight'`，
 * 即便传了 `languages`，整包 common（约 40 种语言）也照样进 bundle——
 * 聊天首屏白等的那 600 KB 就是它。这里照搬它的实现思路，只注册我们自己
 * 需要的十种语言，未注册的语言原样输出（纯文本代码块，仍可复制）。
 *
 * 输出结构保持和 rehype-highlight 一致：`<code class="hljs language-xxx">`，
 * 配合 index.css 里引的 github-dark.css 就有颜色。
 */
import { createLowlight } from 'lowlight';
import { toText } from 'hast-util-to-text';
import { visit } from 'unist-util-visit';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

const lowlight = createLowlight({
  bash,
  css,
  javascript,
  json,
  markdown,
  python,
  sql,
  typescript,
  xml,
  yaml,
});

/* eslint-disable @typescript-eslint/no-explicit-any */
type HastNode = any;

function hastToDom(node: HastNode, prefix: string): HastNode | string {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element') return '';
  const { tagName, properties, children } = node;
  const className = [prefix + (properties?.className?.[0] ?? '')].filter(Boolean);
  const out: HastNode = {
    type: 'element',
    tagName,
    properties: { ...(properties ?? {}), className },
    children: (children ?? []).map((c: HastNode) => hastToDom(c, prefix)),
  };
  return out;
}

/** rehype 插件：给 `<pre><code class="language-xxx">` 上色 */
export function rehypeLeanHighlight(options?: { prefix?: string }) {
  const prefix = options?.prefix ?? 'hljs-';
  return (tree: HastNode) => {
    visit(tree, 'element', (node: HastNode, _: unknown, parent: HastNode) => {
      if (node.tagName !== 'code' || !parent || parent.tagName !== 'pre') return;
      const className: string[] = node.properties?.className ?? [];
      const raw = className.find((c) => c.startsWith('language-'));
      const lang = raw?.slice('language-'.length);
      if (!lang || !lowlight.registered(lang)) return;
      const text = toText(node, { whitespace: 'pre' });
      const result = lowlight.highlight(lang, text);
      node.children = result.children.map((c: HastNode) => hastToDom(c, prefix));
      node.properties = {
        ...(node.properties ?? {}),
        className: ['hljs', `language-${lang}`],
      };
      return undefined;
    });
  };
}
