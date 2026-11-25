// 生成 public/version.json：版本号 + 构建 id + 本次更新要点
// 构建时自动跑（npm run build / dev），前端用它做「有新版本，点我刷新」提示。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const notes = JSON.parse(readFileSync(join(root, 'release-notes.json'), 'utf8'));
const current = notes.find((n) => n.version === pkg.version) ?? { version: pkg.version, highlights: [] };

const builtAt = Date.now();
const info = {
  version: pkg.version,
  buildId: `${pkg.version}-${builtAt}`,
  builtAt,
  notes: current.highlights ?? [],
  history: notes.slice(0, 8),
};

writeFileSync(join(root, 'public', 'version.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');
console.log(`version.json → v${info.version} (${info.buildId})`);
