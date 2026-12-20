#!/usr/bin/env node
/**
 * 小蓝莓 · 一条命令备份真数据（稳定轮 2026-12-21 新增）
 *
 * 用法（在仓库根 D:\小蓝莓 下）：
 *   npm run backup                         # 备份一份：备份/backup-YYYYMMDD-HHmmss/
 *   npm run backup -- --label=stable-r7    # 带标签，方便认：备份/backup-...-stable-r7/
 *   npm run backup -- --list               # 只看已有备份
 *   npm run backup -- --keep=5             # 只保留最近 5 份（默认 8）
 *   npm run backup -- --dry-run            # 只预演，不写盘
 *
 * 备份内容（全部是「本机」数据，不碰线上 VPS）：
 *   1) blueberry.db        —— 用 SQLite 在线备份 API 做一致性快照（不是裸拷文件，WAL 里没落盘的数据也在）
 *   2) data/               —— 运行数据：uploads 上传图 / voice-notes 语音 / radio-audio / sleep-audio /
 *                             user-profile / phone-shots / games
 *   3) sidecars/           —— xinchao/state、remember-me/.data（小，有就备）
 *   4) env/                —— 后端/.env、xinchao/.env（⚠ 含密钥；备份目录已 gitignore，别外发）
 *   5) META.json           —— 时间、git 版本、数据库 sha256、文件数/字节数、本机目录清单
 *
 * 恢复（把备份放回去；恢复前先停后端）：
 *   1) 把 blueberry.db 复制回 后端/data/blueberry.db
 *   2) 把 data/* 复制回 后端/data/ 对应目录
 *   3) 把 env/backend.env 复制回 后端/.env（需要的话 xinchao.env → xinchao/.env）
 *   4) 启动后端
 *
 * 为什么需要它：以前每次「备份」都是手工在 后端/data/ 里留一个 backup-before-xxx.db（已攒了 30+ 个、没人清理、
 * 也没人知道哪份是全的）；一份完整可恢复的快照应该是「数据库 + 上传文件 + 密钥」一起、带时间戳、有 META 可查。
 * 注意：线上 VPS 的数据库在服务器上，和本机是两份数据；本脚本只备份本机。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, '后端', 'data');
const DB_FILE = path.join(DATA_DIR, 'blueberry.db');
const OUT_ROOT = path.join(ROOT, '备份');
const DEFAULT_KEEP = 8;

/** 运行数据子目录（相对 后端/data/）；不存在就跳过。不含旧 .db 备份与 backups/。 */
const DATA_SUBDIRS = ['uploads', 'voice-notes', 'radio-audio', 'sleep-audio', 'user-profile', 'phone-shots', 'games'];
/** 侧车状态（相对仓库根）。小、有就备。 */
const SIDECAR_DIRS = ['xinchao/state', 'remember-me/.data'];
/** 本机密钥（相对仓库根）。⚠ 含密钥，只随本机备份存放。 */
const ENV_FILES = [
  ['后端/.env', 'backend.env'],
  ['xinchao/.env', 'xinchao.env'],
];

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const opt = (name, def = null) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  if (hit === `--${name}`) return true;
  return hit.slice(name.length + 3);
};
const has = (name) => argv.includes(`--${name}`);
const label = opt('label', '');
const keep = Math.max(1, Number(opt('keep', DEFAULT_KEEP)) || DEFAULT_KEEP);
const dryRun = has('dry-run');
const wantList = has('list');

function human(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}
function dirStats(p) {
  let files = 0;
  let bytes = 0;
  if (!fs.existsSync(p)) return { files, bytes };
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    const q = path.join(p, e.name);
    if (e.isDirectory()) {
      const s = dirStats(q);
      files += s.files;
      bytes += s.bytes;
    } else {
      files += 1;
      bytes += fs.statSync(q).size;
    }
  }
  return { files, bytes };
}
function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function gitRev() {
  const candidates = ['git', 'C:\\Users\\25815\\AppData\\Local\\GitHubDesktop\\app-3.6.6\\resources\\app\\git\\cmd\\git.exe'];
  for (const exe of candidates) {
    try {
      const rev = execFileSync(exe, ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', timeout: 8000 }).trim();
      let dirty = 0;
      try {
        dirty = execFileSync(exe, ['-C', ROOT, 'status', '--porcelain'], { encoding: 'utf8', timeout: 8000 }).split('\n').filter(Boolean).length;
      } catch {}
      return { rev, dirty };
    } catch {}
  }
  return { rev: '(未知)', dirty: null };
}
function listBackups() {
  if (!fs.existsSync(OUT_ROOT)) return [];
  return fs
    .readdirSync(OUT_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith('backup-'))
    .map((e) => {
      const p = path.join(OUT_ROOT, e.name);
      const s = dirStats(p);
      let meta = null;
      try {
        meta = JSON.parse(fs.readFileSync(path.join(p, 'META.json'), 'utf8'));
      } catch {}
      return { name: e.name, path: p, bytes: s.bytes, files: s.files, meta };
    })
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

function printList() {
  const all = listBackups();
  if (!all.length) {
    console.log(`还没有备份（${OUT_ROOT} 不存在或为空）。`);
    return;
  }
  console.log(`已有 ${all.length} 份备份（${OUT_ROOT}）：`);
  for (const b of all) {
    const m = b.meta;
    console.log(
      `  ${b.name}  ${human(b.bytes)}  ${b.files} 文件  ${m ? `git ${m.git?.rev ?? '?'}  db ${String(m.db?.sha256After ?? '').slice(0, 12)}…` : '(无 META)'}`
    );
  }
}

// ---------- 主流程 ----------
if (wantList) {
  printList();
  process.exit(0);
}

if (!fs.existsSync(DB_FILE)) {
  console.error(`找不到数据库：${DB_FILE}\n（是不是在别的机器上跑？本脚本只备份运行本仓库的这台机器。）`);
  process.exit(1);
}

const name = `backup-${stamp()}${label ? `-${String(label).replace(/[^\w.-]+/g, '_')}` : ''}`;
const dest = path.join(OUT_ROOT, name);
const git = gitRev();

if (dryRun) {
  console.log(`[预演] 将创建：${dest}`);
  console.log(`[预演] 数据库：${DB_FILE}（${human(fs.statSync(DB_FILE).size)}）→ 在线快照 blueberry.db`);
  for (const d of DATA_SUBDIRS) {
    const p = path.join(DATA_DIR, d);
    if (fs.existsSync(p)) {
      const s = dirStats(p);
      console.log(`[预演] data/${d}  ${s.files} 文件  ${human(s.bytes)}`);
    }
  }
  for (const d of SIDECAR_DIRS) {
    const p = path.join(ROOT, d);
    if (fs.existsSync(p)) {
      const s = dirStats(p);
      console.log(`[预演] ${d}  ${s.files} 文件  ${human(s.bytes)}`);
    }
  }
  for (const [rel, to] of ENV_FILES) {
    if (fs.existsSync(path.join(ROOT, rel))) console.log(`[预演] ${rel} → env/${to}（⚠ 含密钥）`);
  }
  console.log(`[预演] 结束后只保留最近 ${keep} 份。未写盘。`);
  process.exit(0);
}

fs.mkdirSync(OUT_ROOT, { recursive: true });
fs.mkdirSync(dest, { recursive: true });

const t0 = Date.now();
const meta = {
  name,
  createdAt: new Date().toISOString(),
  label: label || null,
  git,
  db: { source: DB_FILE, sizeBefore: fs.statSync(DB_FILE).size, sha256Before: await sha256File(DB_FILE) },
  data: {},
  sidecars: {},
  env: [],
  excluded: ['后端/data/backups（旧手工 db）', '后端/data/*.db 旧备份', 'pai-voice/ 源码与 venv', 'remember-me/.venv', 'xinchao/node_modules'],
  restore: '停后端 → blueberry.db 复制回 后端/data/ → data/* 复制回 后端/data/ → env/backend.env 复制回 后端/.env → 启动后端',
};

// 1) SQLite 在线备份（一致性快照；WAL 内容会一起进快照）
try {
  const requireBackend = createRequire(path.join(ROOT, '后端', 'package.json'));
  const Database = requireBackend('better-sqlite3');
  const db = new Database(DB_FILE, { readonly: true, fileMustExist: true });
  await db.backup(path.join(dest, 'blueberry.db'));
  db.close();
  meta.db.snapshot = path.join(dest, 'blueberry.db');
  meta.db.sizeAfter = fs.statSync(meta.db.snapshot).size;
  meta.db.sha256After = await sha256File(meta.db.snapshot);
  meta.db.walBytesBefore = ['-wal', '-shm'].reduce((n, suf) => n + (fs.existsSync(DB_FILE + suf) ? fs.statSync(DB_FILE + suf).size : 0), 0);
  meta.db.sameAsRawFile = meta.db.sha256Before === meta.db.sha256After;
  meta.db.consistent = true; // 走 SQLite 在线备份 API，快照本身是一致的；与裸 .db 字节不同只因 WAL 里未 checkpoint 的内容也进了快照
  // 自检：把快照当只读库打开 → integrity_check + 几张核心表行数（证明备份真的可读、不是坏文件）
  try {
    const sdb = new Database(meta.db.snapshot, { readonly: true, fileMustExist: true });
    const ic = sdb.pragma('integrity_check', { simple: true });
    const counts = {};
    for (const t of ['conversations', 'messages', 'memories', 'tickets', 'diaries']) {
      try {
        counts[t] = sdb.prepare(`select count(*) c from ${t}`).get().c;
      } catch {}
    }
    const tableCount = sdb.prepare("select count(*) c from sqlite_master where type='table'").get().c;
    sdb.close();
    meta.verify = { integrity: String(ic), tables: tableCount, counts };
    console.log(`数据库自检：integrity_check=${ic}，${tableCount} 张表，${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' / ')}`);
  } catch (err) {
    meta.verify = { error: String(err?.message || err) };
    console.warn(`⚠ 快照自检失败：${err?.message || err}`);
  }
  console.log(
    `数据库快照 OK  ${human(meta.db.sizeAfter)}  sha256 ${meta.db.sha256After.slice(0, 16)}…` +
      (meta.db.sameAsRawFile ? '（与源 .db 一致）' : `（与裸 .db 不同：WAL 未落盘内容已一并进快照，wal/shm ${human(meta.db.walBytesBefore)}）`)
  );
} catch (err) {
  console.error(`数据库快照失败：${err?.message || err}`);
  try {
    fs.rmSync(dest, { recursive: true, force: true });
  } catch {}
  process.exit(1);
}

// 2) 运行数据目录
for (const d of DATA_SUBDIRS) {
  const src = path.join(DATA_DIR, d);
  if (!fs.existsSync(src)) continue;
  fs.cpSync(src, path.join(dest, 'data', d), { recursive: true });
  const s = dirStats(src);
  meta.data[d] = s;
  console.log(`data/${d}  ${s.files} 文件  ${human(s.bytes)}`);
}

// 3) 侧车状态
for (const d of SIDECAR_DIRS) {
  const src = path.join(ROOT, d);
  if (!fs.existsSync(src)) continue;
  fs.cpSync(src, path.join(dest, 'sidecars', d), { recursive: true });
  const s = dirStats(src);
  meta.sidecars[d] = s;
  console.log(`${d}  ${s.files} 文件  ${human(s.bytes)}`);
}

// 4) 密钥（可选 --no-env 跳过）
if (!has('no-env')) {
  for (const [rel, to] of ENV_FILES) {
    const src = path.join(ROOT, rel);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(path.join(dest, 'env'), { recursive: true });
    fs.copyFileSync(src, path.join(dest, 'env', to));
    meta.env.push({ from: rel, to: `env/${to}`, bytes: fs.statSync(src).size });
    console.log(`env/${to}  ← ${rel}  （⚠ 含密钥）`);
  }
}

// 5) META + 收尾统计
meta.durationMs = Date.now() - t0;
const total = dirStats(dest);
meta.total = total;
fs.writeFileSync(path.join(dest, 'META.json'), JSON.stringify(meta, null, 2), 'utf8');

// 6) 清理旧备份
const all = listBackups();
const stale = all.slice(keep);
for (const b of stale) {
  try {
    fs.rmSync(b.path, { recursive: true, force: true });
  } catch (e) {
    console.warn(`清理旧备份失败：${b.name}（${e.message}）`);
  }
}

console.log('');
console.log(`✅ 备份完成：${dest}`);
console.log(`   合计 ${total.files} 文件 / ${human(total.bytes)}，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s，git ${git.rev}${git.dirty ? `(+${git.dirty} 未提交)` : ''}`);
console.log(`   已有 ${Math.min(all.length, keep)} 份备份（保留最近 ${keep} 份${stale.length ? `，已清理 ${stale.length} 份旧备份` : ''}）`);
console.log('   恢复：停后端 → blueberry.db 复制回 后端/data/ → data/* 复制回 后端/data/ → env/backend.env 复制回 后端/.env → 启动后端（详见 META.json 的 restore）');
console.log('   ⚠ 备份里含 .env 密钥：只留在本机，不要提交/外发（备份/ 已加入 .gitignore）。');
