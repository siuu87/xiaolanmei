#!/usr/bin/env node
/**
 * 小蓝莓 · qa:all — 一键全量回归运行器
 * ============================================================================
 * 位置：D:\小蓝莓\scripts\qa-all.mjs（从任意 cwd 运行都可以，仓库根由脚本位置推导）
 * 入口：npm run qa:all   （等价于 node scripts/qa-all.mjs；package.json 里还有 qa:list / test:backend）
 *
 * 用法
 * ----
 *   node scripts/qa-all.mjs                 默认全量：17 套浏览器 QA + 后端单测（约 31–37 分钟）
 *   node scripts/qa-all.mjs --list          列出套件、预计耗时与说明
 *   node scripts/qa-all.mjs --only=qa-m5,qa-m26,backend   只跑指定套件（按给出顺序）
 *   node scripts/qa-all.mjs --skip=qa-m7    全量但跳过指定套件
 *   node scripts/qa-all.mjs --no-backend    不跑后端单测
 *   node scripts/qa-all.mjs --extended      追加真实外网模型 E2E（_deepseek-e2e*，约 +6 分钟）
 *   node scripts/qa-all.mjs --out=qa-out    输出目录（默认 仓库根/qa-out）
 *   node scripts/qa-all.mjs --timeout=25    单套超时分钟数（默认 25）
 *   node scripts/qa-all.mjs --help
 *
 * 行为
 * ----
 *   · 浏览器套件在 .workbuddy/m-audit 下以 `node <脚本>` 顺序执行；每套开始前等待
 *     127.0.0.1:3013 / 3014 空闲（上一套的临时后端 / MockLLM 退出、端口释放；最多等 5 分钟），
 *     套件之间间隔 1.5s；单套失败/超时不会阻断后续套件。
 *   · 后端单测：在 后端/ 下执行 `npm test`（node:test，约 400+ 项，30–50s）。
 *   · 每套输出实时写入 qa-out/<时间戳>/<套件>.log（stdio 直接落盘，不走内存管道）。
 *   · 判定：进程 exit≠0、或解析出 failed>0、或日志出现 FATAL / GROUP … ERROR → 失败；
 *     单套超时（默认 25min）会 kill 进程树（Windows: taskkill /T /F）并记为超时；
 *     启动前端口仍被占用 → 该套记为「异常」并继续。
 *     ⚠ qa-m26 即使有失败也以 exit 0 退出 → 这里按它 [totals] 的 fail 计数/日志判失败。
 *   · 通过率 = 各套件「通过数之和 ÷ 项数之和」；qa-m26 的软提示（NOTE-*）不计失败，
 *     只在报告里列出（未达的软提示单独提示）。
 *   · 不修改任何源码 / 数据库 / dist；不清理别人的进程（只 kill 自己超时启动的套件）。
 *   · 退出码：全部通过 → 0；任一失败/超时/异常 → 1；参数错误 → 2。
 *
 * 输出（默认 qa-out/<YYYYMMDD-HHmmss>/）
 * ----------------------------------------
 *   report.md      中文汇总报告：结论一句话、总通过率、逐套表格
 *                  （套件｜项数｜通过｜失败｜耗时｜状态）、失败明细（每套最多 15 条
 *                  FAIL 行 + 日志路径）、软提示、后端单测、环境与「被测构建」、
 *                  未纳入项、复跑方式。
 *   summary.json   机器可读汇总（env / suites[] / overall / notIncluded / softNotes）。
 *   run.log        运行器控制台输出（与终端一致）。
 *   <套件>.log     每套完整 stdout+stderr（首尾带 `=== [qa:all] … ===` 时间戳行）。
 *
 * 控制台样例
 * ----------
 *   $ node scripts/qa-all.mjs
 *   小蓝莓 qa:all 全量回归 ｜ 开始 2026-12-21 01:05:00 ｜ 超时 25min/套
 *   仓库：D:\小蓝莓 ｜ node v24.19.0 ｜ git b1b2c3d（dirty 12）
 *   被测构建：前端/dist/index.html mtime 2026-12-21 00:52:45 ｜ assets: index-XXXX.js, index-YYYY.js, index-ZZZZ.css
 *   输出目录：D:\小蓝莓\qa-out\20261221-010500
 *   端口 3013/3014：free / free
 *   计划：18 个套件 [qa-m1, qa-m5, …, qa-m26, qa-m27, qa-m28, backend]
 *
 *   ▶ [ 1/18] qa-m1 — M1 基础回归…
 *   ✔ [ 1/18] qa-m1           ✅ PASS  182/182   114s
 *   ...
 *   ▶ [18/18] backend — 后端单测（cd 后端 && npm test）…
 *   ✔ [18/18] backend         ✅ PASS  409/409   41s
 *
 *   ══════════════════════════════════════════════════════════════
 *     qa:all 汇总 ｜ 2026-12-21 01:32:10 ｜ 总耗时 27分10秒
 *   ──────────────────────────────────────────────────────────────
 *     ✅ qa-m1          182/182    114s
 *     ...
 *     ✅ backend        409/409    41s
 *   ──────────────────────────────────────────────────────────────
 *     总通过率：1944/1944 = 100.0%
 *     套件：18 个 ｜ 通过 18 ｜ 失败 0 ｜ 超时 0 ｜ 异常 0
 *     失败套件：无
 *     报告：D:\小蓝莓\qa-out\20261221-010500\report.md
 *     汇总：D:\小蓝莓\qa-out\20261221-010500\summary.json
 *     日志：D:\小蓝莓\qa-out\20261221-010500\<套件>.log
 *   ══════════════════════════════════════════════════════════════
 *
 * report.md 样例（节选）
 * ----------------------
 *   # 小蓝莓 · qa:all 全量回归报告
 *   ## 1. 结论
 *   **✅ 全绿通过** — 18 个套件（17 套浏览器 QA + 后端单测）全部通过；无失败、无超时。
 *   ## 3. 逐套结果
 *   | 套件 | 项数 | 通过 | 失败 | 耗时 | 状态 |
 *   | --- | ---: | ---: | ---: | ---: | --- |
 *   | `qa-m1` | 182 | 182 | 0 | 1分54秒 | ✅ PASS |
 *   ...
 *   | **合计** | **1944** | **1944** | **0** | **27分10秒** | **✅ 全部通过** |
 *   ## 4. 失败明细
 *   （全绿时为「无」；失败时逐套列 FAIL 行 + 日志绝对路径）
 *
 * 新增 / 调整套件：改下面 BROWSER_SUITES / EXTENDED_SUITES / MANUAL_SUITES 目录即可；
 * 新套件若日志汇总行格式不同，在 parseSuiteOutput() 里加一条解析分支（解析不到会
 * 标 `?` 并回退为按退出码判定，不会让运行器崩掉）。
 * 第六轮旧断言适配记录见 .workbuddy/m-audit/qa-all-adapt-notes.md。
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ============================================================================
// 常量与套件目录
// ============================================================================
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const AUDIT_DIR = path.join(REPO_ROOT, '.workbuddy', 'm-audit');
const BACKEND_DIR = path.join(REPO_ROOT, '后端');
const DIST_INDEX = path.join(REPO_ROOT, '前端', 'dist', 'index.html');
const SRC_DIR = path.join(REPO_ROOT, '前端', 'src');
const QA_PORTS = [3013, 3014];
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
const SCHEMA = 'qa-all/1';
const PORT_WAIT_MAX_MS = 5 * 60 * 1000;
const SUITE_GAP_MS = 1500;

/** 默认全量：17 套浏览器 QA（顺序即执行顺序）。seconds 为估算耗时，仅用于 --list 与报告说明。 */
const BROWSER_SUITES = [
  { name: 'qa-m1', file: 'qa-m1.mjs', seconds: 115, desc: 'M1 基础回归：重写/续写/草稿/重试/删除与分支回落 + $ 小剧场→票卡→阅读页 + 深色布局（含 dist 新鲜度校验）' },
  { name: 'qa-m5', file: 'qa-m5.mjs', seconds: 70, desc: '双用底座：工作台 / 权限三档 / 调用记录 / 专注 / 工具架 / 确认流' },
  { name: 'qa-m6', file: 'qa-m6.mjs', seconds: 75, desc: '工作台闭环：任务卡 / 产出物 / 工作台 / 项目空间' },
  { name: 'qa-m7', file: 'qa-m7.mjs', seconds: 80, desc: '记忆中心 / 聊天记录无回执无续接卡（票内页与阅读页回执保留） / 自动记忆开关 / BUG-M5-1 复验 / 回归' },
  { name: 'qa-m8', file: 'qa-m8.mjs', seconds: 120, desc: '定时自动化 / 主动消息控制 / 配额 / 婉拒静音 / 安静时段与调度' },
  { name: 'qa-m9', file: 'qa-m9.mjs', seconds: 100, desc: '票聊滚动摘要 / 定稿二次确认 / 票根记忆入口 / 模式预设' },
  { name: 'qa-m10', file: 'qa-m10.mjs', seconds: 150, desc: 'E7 并行工作线程 + E10 研究/多步任务' },
  { name: 'qa-polish', file: 'qa-polish.mjs', seconds: 160, desc: 'M11 打磨：草稿 / 邀请 / 栈 / 收尾 / 备忘 / 习惯 / 工作台 / 顶栏 / 聊天 / 深色' },
  { name: 'qa-m4', file: 'qa-m4.mjs', seconds: 80, desc: '票聊单手补齐 + 默认贴底/草稿/无回执/无续接卡（API + 浏览器）' },
  { name: 'qa-m2', file: 'qa-m2.mjs', seconds: 85, desc: '电台可用化（真实 OneCore TTS）' },
  { name: 'qa-m3', file: 'qa-m3.mjs', seconds: 115, desc: '观影可用化：找片 / 票根 / 放映厅（API + 浏览器）' },
  { name: '_os-e2e-verify', file: '_os-e2e-verify.mjs', seconds: 45, desc: '工作台开源面板 / 自动检查 / 工具 open_source_add E2E' },
  { name: 'qa-newui', file: 'qa-newui.mjs', seconds: 140, desc: '新 UI 交互：输入条 / 顶栏 / 侧栏 / + 面板 / 工具调用 / 工作台 tab' },
  { name: 'qa-m24', file: 'qa-m24.mjs', seconds: 120, desc: 'M24：图片/文件上传、电台 /goodnight、找片源（含真实 TTS）' },
  { name: 'qa-m26', file: 'qa-m26.mjs', seconds: 130, desc: '第六轮新需求 8 项：模式切换 / 语音条 / placeholder / 菜单 / 引用 / 表情包 / 思考链 / 时间戳（含真实 MiniMax TTS）' },
  { name: 'qa-m27', file: 'qa-m27.mjs', seconds: 150, desc: 'R9：表情包指令（最多一张/轮）/ 气泡节奏（0.8–2.2s 首条 + 0.6–1.2s 间隔 + off 回退）/ 世界书 @深度注入 + JSON 导入 + 用量警告' },
  { name: 'qa-m28', file: 'qa-m28-ux-fixes.mjs', seconds: 210, desc: 'R10 体验收口：缓存头/SW v5/离线回退 · 回显时间戳清洗 · Enter 与 + 面板一次性提示 · 加载失败兜底(route-error/chat-load-error) · 抽屉 64px/11px/50px · 时间戳 5 分钟去重 · 贴纸 84px · 角色页/夜航船/拾光/小屋文案 · 64px 页头避让' },
];

/** 可选：真实外网模型 E2E（--extended 或 --only 显式点名）。 */
const EXTENDED_SUITES = [
  { name: '_deepseek-e2e-m24', file: '_deepseek-e2e-m24.mjs', seconds: 100, group: 'extended', desc: '真实 DeepSeek 端到端（M24 场景；外网模型，自用 3023–3025 端口）' },
  { name: '_deepseek-e2e', file: '_deepseek-e2e.mjs', seconds: 240, group: 'extended', desc: '真实 DeepSeek 端到端（基础能力；外网模型，自用端口 3021–3025）' },
];

/** 手动：真实麦克风端到端，需真麦 + ASR + TTS，默认不跑，仅 --only=_voice-e2e。 */
const MANUAL_SUITES = [
  { name: '_voice-e2e', file: '_voice-e2e.mjs', seconds: 180, group: 'manual', desc: '双向语音真实麦克风端到端（需真麦 + ASR + TTS；默认不跑，仅 --only=_voice-e2e）' },
];

const BACKEND = { name: 'backend', kind: 'backend', seconds: 45, desc: '后端单测（cd 后端 && npm test；node:test，约 400+ 项）' };

const STATUS_BADGE = { pass: '✅ PASS', fail: '❌ FAIL', timeout: '⏱ 超时', error: '⚠ 异常' };

// ============================================================================
// 小工具
// ============================================================================
class UsageError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad2 = (n) => String(n).padStart(2, '0');

function fmtLocal(d) {
  if (!(d instanceof Date)) d = new Date(d);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function tsStamp(d) {
  if (!(d instanceof Date)) d = new Date(d);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

function fmtDur(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m}分${pad2(s)}秒`;
  return `${Math.floor(m / 60)}小时${pad2(m % 60)}分`;
}

function fmtBytes(n) {
  if (!Number.isFinite(n)) return '?';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(2)} MB`;
}

function stripAnsi(s) {
  return String(s == null ? '' : s)
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n?/g, '\n');
}

/** 终端显示宽度（CJK 宽字符按 2 计），用于 --list / 汇总行的对齐。 */
function dispWidth(s) {
  let w = 0;
  for (const ch of String(s)) {
    w += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
  }
  return w;
}

function padEndW(s, width) {
  s = String(s == null ? '' : s);
  const gap = width - dispWidth(s);
  return gap > 0 ? s + ' '.repeat(gap) : s;
}

function readTail(p, bytes) {
  try {
    const st = fs.statSync(p);
    const start = Math.max(0, st.size - bytes);
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.alloc(st.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      return buf.toString('utf8');
    } finally {
      try { fs.closeSync(fd); } catch {}
    }
  } catch {
    return '';
  }
}

function chooseRunDir(outDir) {
  const base = path.join(outDir, tsStamp(new Date()));
  let dir = base;
  for (let i = 2; fs.existsSync(dir); i++) dir = `${base}-${i}`;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ============================================================================
// 参数解析 / 帮助 / 清单
// ============================================================================
const USAGE = [
  '用法：node scripts/qa-all.mjs [选项]',
  '  或：npm run qa:all -- [选项]',
  '',
  '选项：',
  '  --list                 列出套件、预计耗时与说明（不运行）',
  '  --only=<a,b,...>       只运行指定套件；名字见 --list（如 qa-m5、qa-m26、backend、_deepseek-e2e）',
  '  --skip=<a,b,...>       默认全量中跳过指定套件',
  '  --no-backend           不运行后端单测',
  '  --extended             默认全量追加真实外网模型 E2E（_deepseek-e2e-m24、_deepseek-e2e）',
  '  --out=<dir>            输出根目录（默认：仓库根/qa-out）；实际写入 <dir>/<YYYYMMDD-HHmmss>/',
  '  --timeout=<分钟>       单个套件超时（默认 25；qa-m10 / qa-polish 等长的约 2.5–3 分钟）',
  '  --help, -h             显示本帮助',
  '',
  '示例：',
    '  node scripts/qa-all.mjs                              # 默认全量：17 套浏览器 QA + 后端单测（约 31–37 分钟）',
  '  node scripts/qa-all.mjs --list                       # 看清单',
  '  node scripts/qa-all.mjs --only=qa-m5,qa-m26,backend  # 只跑指定套件（顺序按给出顺序）',
  '  node scripts/qa-all.mjs --only=qa-m5                 # 冒烟验证（约 70s）',
  '  node scripts/qa-all.mjs --skip=qa-m7 --no-backend    # 全量但跳过某套 / 后端单测',
  '  node scripts/qa-all.mjs --extended                   # 追加真实外网模型 E2E',
  '  node scripts/qa-all.mjs --out=qa-out/round6          # 输出到自定义目录',
  '',
  '输出：<out>/<时间戳>/ 下 report.md（中文报告）、summary.json、run.log、<套件>.log',
  '退出码：0 全部通过；1 有失败/超时/异常；2 参数错误',
  '',
  '提示：浏览器套件自起临时后端 3013 + MockLLM 3014；运行器会在每套开始前等待端口空闲。',
  '      详细说明与输出样例见本文件顶部注释。',
].join('\n');

function splitList(s) {
  return String(s || '')
    .replace(/，/g, ',')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const opt = { list: false, help: false, only: [], skip: [], noBackend: false, extended: false, out: null, timeoutMin: 25 };
  for (const a of argv) {
    if (a === '--list') opt.list = true;
    else if (a === '--help' || a === '-h') opt.help = true;
    else if (a === '--no-backend') opt.noBackend = true;
    else if (a === '--extended') opt.extended = true;
    else if (a.startsWith('--only=')) opt.only.push(...splitList(a.slice('--only='.length)));
    else if (a.startsWith('--skip=')) opt.skip.push(...splitList(a.slice('--skip='.length)));
    else if (a.startsWith('--out=')) {
      const v = a.slice('--out='.length).trim();
      if (!v) throw new UsageError('--out 需要目录参数，例如 --out=qa-out');
      opt.out = v;
    } else if (a.startsWith('--timeout=')) {
      const v = Number(a.slice('--timeout='.length));
      if (!Number.isFinite(v) || v <= 0) throw new UsageError('--timeout 需要正数（分钟），例如 --timeout=25');
      opt.timeoutMin = v;
    } else {
      throw new UsageError(`未知参数：${a}（可用 --help 查看用法）`);
    }
  }
  // 去重保序
  opt.only = [...new Set(opt.only)];
  opt.skip = [...new Set(opt.skip)];
  return opt;
}

function buildPlan(opt) {
  const catalog = new Map();
  for (const d of [...BROWSER_SUITES, ...EXTENDED_SUITES, ...MANUAL_SUITES, BACKEND]) catalog.set(d.name, d);
  const skip = new Set(opt.skip);
  const items = [];
  const skippedNames = [];
  if (opt.only.length) {
    const unknown = opt.only.filter((n) => !catalog.has(n));
    if (unknown.length) throw new UsageError(`--only 含未知套件：${unknown.join(', ')}（可用 --list 查看名称）`);
    for (const n of opt.only) {
      if (skip.has(n)) { skippedNames.push(n); continue; }
      if (opt.noBackend && n === 'backend') { skippedNames.push(n); continue; }
      items.push(catalog.get(n));
    }
  } else {
    const names = [
      ...BROWSER_SUITES.map((d) => d.name),
      ...(opt.extended ? EXTENDED_SUITES.map((d) => d.name) : []),
      ...(opt.noBackend ? [] : [BACKEND.name]),
    ];
    for (const n of names) {
      if (skip.has(n)) { skippedNames.push(n); continue; }
      items.push(catalog.get(n));
    }
    if (opt.noBackend) skippedNames.push(BACKEND.name);
  }
  const uniqSkipped = [...new Set(skippedNames)];
  if (!items.length) throw new UsageError('筛选后没有可运行的套件（检查 --only / --skip / --no-backend）');
  const unknownSkip = opt.skip.filter((n) => !catalog.has(n));
  return { items, skippedNames: uniqSkipped, unknownSkip };
}

function printList() {
  const lines = [];
  lines.push('小蓝莓 qa:all 套件清单');
  lines.push('═'.repeat(64));
  const totalSec = BROWSER_SUITES.reduce((a, d) => a + d.seconds, 0) + BACKEND.seconds;
  lines.push(`默认运行：${BROWSER_SUITES.length} 套浏览器 QA + 后端单测（预计 ≈ ${Math.round(totalSec / 60)} 分钟；顺序即执行顺序）`);
  lines.push('');
  lines.push(`  ${padEndW('#', 4)}${padEndW('套件', 20)}${padEndW('预计', 9)}说明`);
  let i = 0;
  for (const d of BROWSER_SUITES) {
    i += 1;
    lines.push(`  ${padEndW(i, 4)}${padEndW(d.name, 20)}${padEndW('~' + d.seconds + 's', 9)}${d.desc}`);
  }
  i += 1;
  lines.push(`  ${padEndW(i, 4)}${padEndW(BACKEND.name, 20)}${padEndW('~' + BACKEND.seconds + 's', 9)}${BACKEND.desc}`);
  lines.push('');
  lines.push('可选（默认不跑）：');
  for (const d of EXTENDED_SUITES) lines.push(`  -   ${padEndW(d.name, 20)}${padEndW('~' + d.seconds + 's', 9)}${d.desc}（--extended）`);
  for (const d of MANUAL_SUITES) lines.push(`  -   ${padEndW(d.name, 20)}${padEndW('~' + d.seconds + 's', 9)}${d.desc}`);
  lines.push('');
  lines.push('提示：');
  lines.push('  · 浏览器套件会自起临时后端 3013 + MockLLM 3014；每套开始前运行器会等待端口空闲（最多 5 分钟）。');
  lines.push('  · 默认输出到 仓库根/qa-out/<时间戳>/：report.md、summary.json、run.log、<套件>.log。');
  lines.push('  · 只跑部分：--only=qa-m5,qa-m26,backend ｜ 跳过：--skip=qa-m7 ｜ 不含后端：--no-backend ｜ 外网模型：--extended');
  lines.push('  · 完整参数：node scripts/qa-all.mjs --help');
  process.stdout.write(lines.join('\n') + '\n');
}

// ============================================================================
// 环境信息：git / dist / 端口
// ============================================================================
/** 定位 git 可执行文件：PATH → QA_GIT_EXE → GitHubDesktop 自带 git → 常见安装目录（本机 git 不在 PATH）。 */
function resolveGitExe() {
  if (process.env.QA_GIT_EXE && fs.existsSync(process.env.QA_GIT_EXE)) return process.env.QA_GIT_EXE;
  const candidates = [];
  try {
    const gh = path.join(process.env.LOCALAPPDATA || '', 'GitHubDesktop');
    if (fs.existsSync(gh)) {
      for (const d of fs.readdirSync(gh).filter((x) => /^app-/i.test(x)).sort().reverse()) {
        candidates.push(path.join(gh, d, 'resources', 'app', 'git', 'cmd', 'git.exe'));
      }
    }
  } catch { /* 忽略 */ }
  candidates.push(
    'C:\\Program Files\\Git\\cmd\\git.exe',
    'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'cmd', 'git.exe'),
  );
  for (const c of candidates) {
    try { if (c && fs.existsSync(c)) return c; } catch { /* 忽略 */ }
  }
  return 'git';
}

function gitInfo() {
  const out = { rev: null, branch: null, dirty: null, dirtyCount: null, statusSample: [], exe: null, error: null };
  try {
    const exe = resolveGitExe();
    out.exe = exe;
    const run = (args) => spawnSync(exe, args, { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10000, windowsHide: true });
    const r = run(['rev-parse', '--short', 'HEAD']);
    if (r.error) {
      out.error = `${r.error.code || r.error.message || 'spawn error'}：未安装或不在 PATH`;
      return out;
    }
    if (r.status === 0) out.rev = (r.stdout || '').trim();
    const b = run(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (b.status === 0) out.branch = (b.stdout || '').trim();
    const s = run(['status', '--porcelain']);
    if (s.status === 0) {
      const lines = (s.stdout || '').split(/\r?\n/).filter(Boolean);
      out.dirtyCount = lines.length;
      out.dirty = lines.length > 0;
      out.statusSample = lines.slice(0, 15);
    }
  } catch (e) {
    out.error = String((e && e.message) || e);
  }
  return out;
}

function readDistInfo() {
  const info = {
    ok: false,
    indexHtml: '前端/dist/index.html',
    indexMtimeMs: null,
    indexMtimeIso: null,
    indexMtimeLocal: null,
    assets: [],
    assetsPaths: [],
    entryJs: null,
    entryCss: null,
    newestSrc: null,
    newestSrcLocal: null,
    newestSrcMs: null,
    error: null,
  };
  try {
    const st = fs.statSync(DIST_INDEX);
    info.indexMtimeMs = st.mtimeMs;
    info.indexMtimeIso = new Date(st.mtimeMs).toISOString();
    info.indexMtimeLocal = fmtLocal(new Date(st.mtimeMs));
    const html = fs.readFileSync(DIST_INDEX, 'utf8');
    const paths = [];
    const addPath = (rel) => {
      if (!paths.includes(rel)) paths.push(rel);
    };
    let m;
    const re = /(?:src|href)\s*=\s*["']([^"']+)["']/g;
    while ((m = re.exec(html))) {
      const u = String(m[1] || '');
      if (/^(?:https?:|data:|#)/i.test(u)) continue;
      const idx = u.indexOf('assets/');
      if (idx < 0) continue;
      addPath(u.slice(idx));
    }
    if (!paths.length) {
      const re2 = /assets\/(index-[A-Za-z0-9_-]+\.(?:js|css))/g;
      while ((m = re2.exec(html))) addPath('assets/' + m[1]);
    }
    info.assetsPaths = paths;
    info.assets = paths.map((p) => p.replace(/^assets\//, ''));
    info.entryJs = info.assets.find((a) => a.endsWith('.js')) || null;
    info.entryCss = info.assets.find((a) => a.endsWith('.css')) || null;
    info.ok = true;
  } catch (e) {
    info.error = String((e && e.message) || e);
  }
  // 最新前端源码 mtime：用于提示 dist 是否落后于源码
  try {
    let newest = 0;
    let newestFile = '';
    const walk = (dir, depth) => {
      if (depth > 8) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full, depth + 1);
        else if (/\.(?:tsx?|jsx?|css|html)$/.test(ent.name)) {
          try {
            const st = fs.statSync(full);
            if (st.mtimeMs > newest) {
              newest = st.mtimeMs;
              newestFile = path.relative(REPO_ROOT, full).replace(/\\/g, '/');
            }
          } catch {}
        }
      }
    };
    walk(SRC_DIR, 0);
    if (newest > 0) {
      info.newestSrc = newestFile;
      info.newestSrcMs = newest;
      info.newestSrcLocal = fmtLocal(new Date(newest));
    }
  } catch {}
  return info;
}

function distFreshness(dist) {
  if (!dist || !dist.ok || dist.newestSrcMs == null || dist.indexMtimeMs == null) return null;
  // 允许 1.5s 的文件时间误差（dist 构建写盘与源码最后保存可能同秒）
  return {
    ok: dist.indexMtimeMs >= dist.newestSrcMs - 1500,
    indexMtimeLocal: dist.indexMtimeLocal,
    newestSrc: dist.newestSrc,
    newestSrcLocal: dist.newestSrcLocal,
  };
}

function portBusy(port) {
  return new Promise((resolve) => {
    let done = false;
    const sock = net.createConnection({ host: '127.0.0.1', port });
    const finish = (v) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve(v);
    };
    sock.setTimeout(700, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

async function portsState() {
  const res = {};
  for (const p of QA_PORTS) res[String(p)] = (await portBusy(p)) ? 'busy' : 'free';
  res.free = QA_PORTS.every((p) => res[String(p)] === 'free');
  return res;
}

async function waitPortsFree({ maxMs = PORT_WAIT_MAX_MS, label = '', log = null } = {}) {
  const t0 = Date.now();
  let lastLog = 0;
  for (;;) {
    const st = await portsState();
    if (st.free) return { ok: true, waitedSec: Math.round((Date.now() - t0) / 1000), state: st };
    if (Date.now() - t0 >= maxMs) return { ok: false, waitedSec: Math.round((Date.now() - t0) / 1000), state: st };
    if (Date.now() - lastLog >= 10000) {
      lastLog = Date.now();
      const msg = `  [ports] 等待 3013/3014 空闲…（3013=${st['3013']}，3014=${st['3014']}，已等 ${Math.round((Date.now() - t0) / 1000)}s${label ? `；下一套 ${label}` : ''}）`;
      if (log) log(msg); else console.log(msg);
    }
    await sleep(1500);
  }
}

// ============================================================================
// 日志解析：汇总行 / FAIL 行 / NOTE 软提示 / 判定
// ============================================================================
function lastMatch(text, source, flags = '') {
  const re = new RegExp(source, flags.includes('g') ? flags : flags + 'g');
  let m;
  let last = null;
  while ((m = re.exec(text))) {
    last = m;
    if (m.index === re.lastIndex) re.lastIndex += 1;
  }
  return last;
}

const FAIL_LINE_RE = /^(?:FAIL(?=[\s:]|$)|\[FAIL\](?=[\s:]|$)|[❌✗✘])/;

/** 抽取失败行（含 `↳` 续行、FATAL/GROUP ERROR 行），按 id 去重，保留首次出现。 */
function extractFailItems(text) {
  const lines = stripAnsi(text).split('\n');
  const items = [];
  const seen = new Set();
  const add = (raw) => {
    const item = raw.replace(/\s+/g, ' ').trim().slice(0, 700);
    if (!item) return;
    const idm = /^(?:FAIL|\[FAIL\]|[❌✗✘])\s*([A-Za-z0-9_.\-]+)/.exec(item);
    const key = idm ? `id:${idm[1]}` : `t:${item}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (FAIL_LINE_RE.test(line)) {
      let j = i + 1;
      const cont = [];
      while (j < lines.length && cont.length < 3) {
        const nxt = lines[j].trim();
        if (/^[↳>]\s*/.test(nxt)) {
          cont.push(nxt.replace(/^[↳>]\s*/, ''));
          j += 1;
        } else break;
      }
      add(line + (cont.length ? ' | ' + cont.join(' | ') : ''));
      i = j - 1;
      continue;
    }
    if (/^(?:GROUP\s+\S+\s+ERROR\b|FATAL\b|MAIN-ERR\b|TimeoutError:|Uncaught\b|Error:)/.test(line)) add(line);
  }
  return items;
}

/** qa-m26 的软提示行：`NOTE-OK   <id> — <title>` / `NOTE-MISS <id> — <title>`。 */
function extractNotes(text) {
  const out = [];
  const seen = new Set();
  for (const raw of stripAnsi(text).split('\n')) {
    const line = raw.trim();
    const m = /^NOTE-(OK|MISS)\s+(\S+)\s*[—\-–]\s*(.*)$/.exec(line);
    if (!m) continue;
    const id = m[2];
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ok: m[1] === 'OK', id, text: (m[3] || '').slice(0, 300) });
  }
  return out;
}

/** qa-m26 结果 JSON 兜底（仅当 stdout 里没有 [totals] 行且文件是本次运行写入的）。 */
function readM26Results(startedAtMs) {
  try {
    const p = path.join(AUDIT_DIR, 'm26-qa-results.json');
    const st = fs.statSync(p);
    if (startedAtMs && st.mtimeMs < startedAtMs - 5000) return null; // 旧文件，不可信
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const checks = Array.isArray(j.checks) ? j.checks : [];
    const soft = Array.isArray(j.soft) ? j.soft : [];
    if (!checks.length) return null;
    const hardPass = checks.filter((c) => c && c.ok).length;
    const hardFail = checks.length - hardPass;
    const softOk = soft.filter((s) => s && s.ok).length;
    return {
      total: checks.length + softOk,
      passed: hardPass + softOk,
      failed: hardFail,
      softMiss: soft.length - softOk,
      summaryLine: `(fallback: m26-qa-results.json) checks=${checks.length} pass=${hardPass} softOk=${softOk} softMiss=${soft.length - softOk}`,
      fallback: true,
    };
  } catch {
    return null;
  }
}

/**
 * 从一套日志里解析「项数 / 通过 / 失败」。
 * 返回 null 表示解析不到（调用方按退出码判定，界面显示 ?）。
 */
function parseSuiteOutput(name, text, startedAtMs) {
  const t = stripAnsi(text);
  const lineAt = (idx) => {
    const a = t.lastIndexOf('\n', idx) + 1;
    let b = t.indexOf('\n', idx);
    if (b < 0) b = t.length;
    return t.slice(a, b).trim().slice(0, 320);
  };
  let m;

  if (name === 'qa-m1') {
    m = lastMatch(t, '===\\s*RESULT:\\s*total=(\\d+)\\s+passed=(\\d+)\\s+failed=(\\d+)(?:[^\\n]*?fatals=(\\d+))?');
    if (m) return { total: +m[1], passed: +m[2], failed: +m[3], fatals: m[4] != null ? +m[4] : null, summaryLine: lineAt(m.index) };
  }

  // R10 qa-m28：`[totals] {"checks":N,"pass":P,"fail":F,"soft":S,"fatal":false}`；checks 为硬检查数（soft 为观察项/软提示，不计入通过率）。
  if (name === 'qa-m28') {
    m = lastMatch(t, '\\[totals\\]\\s*(\\{[^\\n]*\\})');
    if (m) {
      try {
        const j = JSON.parse(m[1]);
        if (Number.isFinite(j.checks) && Number.isFinite(j.pass) && Number.isFinite(j.fail)) {
          const soft = Number.isFinite(j.soft) ? j.soft : 0;
          return { total: j.checks, passed: j.pass, failed: j.fail, softMiss: 0, softNotes: soft, summaryLine: lineAt(m.index) };
        }
      } catch {}
    }
    return null;
  }

  if (name === 'qa-m26' || name === 'qa-m27') {
    m = lastMatch(t, '\\[totals\\]\\s*(\\{[^\\n]*\\})');
    if (m) {
      try {
        const j = JSON.parse(m[1]);
        if (Number.isFinite(j.checks) && Number.isFinite(j.pass) && Number.isFinite(j.fail)) {
          const soft = Number.isFinite(j.soft) ? j.soft : 0;
          const softOk = Number.isFinite(j.softOk) ? j.softOk : 0;
          const noteMiss = extractNotes(t).filter((n) => !n.ok).length;
          return {
            total: j.checks + soft, // 硬检查 + 已通过的软提示（与 m26 报告口径一致）
            passed: j.pass + softOk,
            failed: j.fail,
            softMiss: Math.max(0, noteMiss || soft - softOk),
            summaryLine: lineAt(m.index),
          };
        }
      } catch {}
    }
    const fb = readM26Results(startedAtMs);
    if (fb) return fb;
    return null;
  }

  if (name === 'qa-m3') {
    m = lastMatch(t, '===\\s*M3\\s+\\w+\\s*===\\s+total=(\\d+)\\s+passed=(\\d+)\\s+failed=(\\d+)');
    if (m) return { total: +m[1], passed: +m[2], failed: +m[3], summaryLine: lineAt(m.index) };
  }

  // 通用：`=== M6 QA: total=29 passed=29 failed=0 exit=0 ===`、
  //       `=== M4 QA all: … ===`、`=== M2 QA summary: … ===`、`=== M11-polish QA: … ===`、
  //       `=== NEWUI QA: … ===`、`=== M24 QA: … ===`
  m = lastMatch(t, '===\\s*[^\\n=]*QA[^\\n:=]*:\\s*total=(\\d+)\\s+passed=(\\d+)\\s+failed=(\\d+)(?:[^\\n]*?exit=(\\d+))?[^\\n]*?===');
  if (m) return { total: +m[1], passed: +m[2], failed: +m[3], exitLine: m[4] != null ? +m[4] : null, summaryLine: lineAt(m.index) };

  if (name === '_os-e2e-verify') {
    m = lastMatch(t, 'RESULT:\\s*(\\d+)\\/(\\d+)\\s+pass,\\s*(\\d+)\\s+fail');
    if (m) return { total: +m[2], passed: +m[1], failed: +m[3], summaryLine: lineAt(m.index) };
  }

  if (name === '_deepseek-e2e-m24') {
    m = lastMatch(t, 'DEEPSEEK-M24 E2E:\\s*total=(\\d+)\\s+passed=(\\d+)\\s+failed=(\\d+)');
    if (m) return { total: +m[1], passed: +m[2], failed: +m[3], summaryLine: lineAt(m.index) };
  }

  if (name === '_deepseek-e2e') {
    m = lastMatch(t, 'DEEPSEEK E2E:\\s*(\\d+)\\/(\\d+)\\s+PASS');
    if (m) return { total: +m[2], passed: +m[1], failed: Math.max(0, +m[2] - +m[1]), summaryLine: lineAt(m.index) };
    m = lastMatch(t, 'DEEPSEEK E2E:\\s*(\\d+)\\s+PASS[，,]\\s*(\\d+)\\s+FAIL');
    if (m) return { total: +m[1] + +m[2], passed: +m[1], failed: +m[2], summaryLine: lineAt(m.index) };
  }

  if (name === '_voice-e2e') {
    m = lastMatch(t, '\\[voice-e2e\\]\\s*(\\d+)\\/(\\d+)\\s+PASS[，,]\\s*(\\d+)\\s+FAIL');
    if (m) return { total: +m[2], passed: +m[1], failed: +m[3], summaryLine: lineAt(m.index) };
  }

  // 兜底：任何形如 `total=… passed=… failed=…` 的行
  m = lastMatch(t, 'total=(\\d+)\\s+passed=(\\d+)\\s+failed=(\\d+)');
  if (m) return { total: +m[1], passed: +m[2], failed: +m[3], summaryLine: lineAt(m.index) };
  return null;
}

function parseBackendOutput(text) {
  const t = stripAnsi(text);
  const pick = (label) => {
    const m = lastMatch(t, `(?:ℹ|#)\\s+${label}\\s+(\\d+)`);
    return m ? +m[1] : null;
  };
  const total = pick('tests');
  const passed = pick('pass');
  const failed = pick('fail');
  const dm = lastMatch(t, '(?:ℹ|#)\\s+duration_ms\\s+([\\d.]+)');
  if (total == null && passed == null && failed == null) return null;
  return {
    total,
    passed,
    failed: failed == null ? (total != null && passed != null ? Math.max(0, total - passed) : null) : failed,
    durationMs: dm ? Math.round(+dm[1]) : null,
  };
}

function judgeStatus(e) {
  if (e.spawnError) return 'error';
  if (e.timedOut) return 'timeout';
  if (e.exit !== 0) return 'fail';
  if (typeof e.failed === 'number' && e.failed > 0) return 'fail';
  if (e.fatal) return 'fail';
  // 解析不到计数但日志里有 FAIL 行（例如 qa-m26 以 exit 0 结束却失败）→ 也判失败
  if (e.failed == null && Array.isArray(e.failItems) && e.failItems.some((it) => FAIL_LINE_RE.test(it))) return 'fail';
  return 'pass';
}

// ============================================================================
// 进程执行：浏览器套件 / 后端单测
// ============================================================================
let activeChild = null;

function killTree(child) {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 15000, windowsHide: true });
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
    }
  } catch {}
}

function tailForLog(text, n = 14) {
  const lines = stripAnsi(text)
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim().length > 0);
  return lines.slice(-n).map((l) => (l.length > 240 ? l.slice(0, 240) + ' …' : l));
}

/**
 * 执行一个套件（浏览器 QA 或后端单测），实时落盘日志，结束后解析。
 * 返回 entry 对象（不 throw：失败/超时/启动错误都体现在 entry.status 里）。
 */
function runSuiteProcess(def, ctx) {
  return new Promise((resolve) => {
    const isBackend = def.kind === 'backend';
    const logName = `${def.name}.log`;
    const logPath = path.join(ctx.runDir, logName);
    const startedMs = Date.now();
    const startedAt = new Date(startedMs);
    const startedIso = startedAt.toISOString();
    const fd = fs.openSync(logPath, 'w');
    const writeFd = (s) => { try { fs.writeSync(fd, s); } catch {} };
    if (!isBackend) {
      writeFd(`=== [qa:all] suite=${def.name} start=${startedIso} (${fmtLocal(startedAt)}) cmd="node ${def.file}" cwd=".workbuddy/m-audit" ===\n`);
    } else {
      writeFd(`=== [qa:all] suite=${def.name} start=${startedIso} (${fmtLocal(startedAt)}) cmd="npm test" cwd="后端" ===\n`);
    }
    let child = null;
    let settled = false;
    let timedOut = false;
    let spawnError = null;
    let timer = null;
    let killTimer = null;

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (activeChild === child) activeChild = null;
      const durSec = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
      try { fs.closeSync(fd); } catch {}
      try {
        fs.appendFileSync(logPath, `\n=== [qa:all] suite=${def.name} exit=${code} signal=${signal || ''} duration=${durSec}s timedOut=${timedOut} end=${new Date().toISOString()} ===\n`, 'utf8');
      } catch {}
      let text = '';
      let logBytes = 0;
      try {
        const st = fs.statSync(logPath);
        logBytes = st.size;
        text = st.size > 12 * 1024 * 1024 ? readTail(logPath, 8 * 1024 * 1024) : fs.readFileSync(logPath, 'utf8');
      } catch {}
      const clean = stripAnsi(text);
      let parsed = null;
      try {
        parsed = isBackend ? parseBackendOutput(clean) : parseSuiteOutput(def.name, text, startedMs);
      } catch {}
      const failItems = extractFailItems(text).slice(0, 100);
      const notes = extractNotes(text);
      const fatal = /(?:^|\n)(?:\[[^\]\n]{1,24}\]\s*)?(?:FATAL\b|MAIN-ERR\b|GROUP\s+\S+\s+ERROR\b|UnhandledPromiseRejection|Uncaught\s+\w*Error)/.test(clean);
      const entry = {
        name: def.name,
        kind: isBackend ? 'backend' : 'browser',
        script: isBackend ? null : def.file,
        command: isBackend ? 'cd 后端 && npm test' : `node ${def.file}`,
        cwd: isBackend ? '后端' : '.workbuddy/m-audit',
        exit: code == null ? null : code,
        signal: signal || null,
        timedOut,
        spawnError,
        durationSec: durSec,
        startedAt: startedIso,
        finishedAt: new Date().toISOString(),
        total: parsed && typeof parsed.total === 'number' ? parsed.total : null,
        passed: parsed && typeof parsed.passed === 'number' ? parsed.passed : null,
        failed: parsed && typeof parsed.failed === 'number' ? parsed.failed : null,
        softMiss: (parsed && Number.isFinite(parsed.softMiss) && parsed.softMiss) || 0,
        parsed: !!parsed,
        summaryLine: parsed ? parsed.summaryLine || null : null,
        failItems: failItems.slice(0, 15),
        failItemsTotal: failItems.length,
        notes,
        fatal,
        log: logName,
        logBytes,
        logPath,
      };
      entry.status = judgeStatus(entry);
      if (entry.status !== 'pass') entry.logTail = tailForLog(text, 14);
      resolve(entry);
    };

    try {
      let cmd;
      let args;
      let opts;
      if (isBackend) {
        const isWin = process.platform === 'win32';
        // Windows 下 npm 是 npm.cmd：走 ComSpec /d /s /c，避免 spawn npm.cmd 的 EINVAL
        cmd = isWin ? process.env.ComSpec || 'cmd.exe' : 'npm';
        args = isWin ? ['/d', '/s', '/c', 'npm test'] : ['test'];
        opts = { cwd: BACKEND_DIR, stdio: ['ignore', fd, fd], env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' }, windowsHide: true, detached: !isWin };
      } else {
        cmd = process.execPath;
        args = [path.join(AUDIT_DIR, def.file)];
        opts = { cwd: AUDIT_DIR, stdio: ['ignore', fd, fd], env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' }, windowsHide: true, detached: process.platform !== 'win32' };
      }
      child = spawn(cmd, args, opts);
      activeChild = child;
    } catch (e) {
      spawnError = String((e && e.message) || e);
      try { fs.closeSync(fd); } catch {}
      settled = true;
      resolve({
        name: def.name, kind: isBackend ? 'backend' : 'browser', script: isBackend ? null : def.file,
        command: isBackend ? 'cd 后端 && npm test' : `node ${def.file}`, cwd: isBackend ? '后端' : '.workbuddy/m-audit',
        exit: -1, signal: null, timedOut: false, spawnError, durationSec: 1,
        startedAt: startedIso, finishedAt: new Date().toISOString(),
        total: null, passed: null, failed: null, softMiss: 0, parsed: false, summaryLine: null,
        failItems: [], failItemsTotal: 0, notes: [], fatal: false, log: logName, logBytes: 0, logPath,
        logTail: [`spawn failed: ${spawnError}`], status: 'error',
      });
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      const msg = `  [timeout] ${def.name} 超过 ${Math.round(ctx.timeoutMs / 60000)} 分钟，终止进程树…`;
      if (ctx.log) ctx.log(msg); else console.log(msg);
      killTree(child);
      killTimer = setTimeout(() => {
        if (!settled) finish(null, 'SIGKILL');
      }, 15000);
    }, ctx.timeoutMs);

    child.once('error', (e) => {
      spawnError = String((e && e.message) || e);
      finish(-1, null);
    });
    child.once('close', (code, signal) => finish(code, signal));
  });
}

// ============================================================================
// 汇总 / 报告渲染
// ============================================================================
function buildOverall(entries) {
  const numeric = entries.filter((e) => typeof e.total === 'number' && typeof e.passed === 'number');
  const total = numeric.reduce((a, e) => a + e.total, 0);
  const passed = numeric.reduce((a, e) => a + e.passed, 0);
  const failed = entries.reduce((a, e) => a + (typeof e.failed === 'number' ? e.failed : 0), 0);
  const passRate = total > 0 ? passed / total : null;
  const failedSuites = entries.filter((e) => e.status !== 'pass').map((e) => e.name);
  const unparsedSuites = entries.filter((e) => typeof e.total !== 'number').map((e) => e.name);
  return {
    total,
    passed,
    failed,
    passRate,
    allPassed: failedSuites.length === 0,
    failedSuites,
    unparsedSuites,
    suiteCount: entries.length,
    passCount: entries.filter((e) => e.status === 'pass').length,
    failCount: entries.filter((e) => e.status === 'fail').length,
    timeoutCount: entries.filter((e) => e.status === 'timeout').length,
    errorCount: entries.filter((e) => e.status === 'error').length,
  };
}

function renderReport(s) {
  const L = [];
  const env = s.env;
  const ov = s.overall;
  const rateStr = ov.passRate == null ? 'n/a' : `${(ov.passRate * 100).toFixed(1)}%`;
  const browserCount = s.suites.filter((e) => e.kind === 'browser').length;
  const hasBackend = s.suites.some((e) => e.kind === 'backend');
  const dAfter = env.distAfter || env.distBefore;

  L.push('# 小蓝莓 · qa:all 全量回归报告');
  L.push('');
  L.push(`- 生成时间：${s.finishedAtLocal}（${env.timeZone}）`);
  L.push(`- 运行目录：\`${s.runDir}\``);
  L.push(`- 命令：\`${s.commandLine}\``);
  L.push(`- 总耗时：${fmtDur(s.durationSec)}`);
  L.push('');

  // ---- 1. 结论 ----
  L.push('## 1. 结论');
  L.push('');
  const softMiss = (s.softNotes || []).filter((n) => !n.ok).length;
  if (ov.allPassed) {
    const softTxt = softMiss ? `另有 ${softMiss} 条软提示（NOTE）未达，不计失败，见 §3 注。` : '';
    L.push(`**✅ 全绿通过** — ${ov.suiteCount} 个套件（${browserCount} 套浏览器 QA${hasBackend ? ' + 后端单测' : ''}）全部通过；合计 **${ov.passed}/${ov.total}** 项，通过率 **${rateStr}**；无失败、无超时、无异常。${softTxt}`);
  } else {
    const parts = [];
    parts.push(`**❌ 未全绿** — 共 ${ov.suiteCount} 个套件：通过 ${ov.passCount}，失败 ${ov.failCount}，超时 ${ov.timeoutCount}，异常 ${ov.errorCount}`);
    parts.push(`合计 **${ov.passed}/${ov.total}** 项，通过率 **${rateStr}**`);
    parts.push(`未通过套件：${ov.failedSuites.map((n) => '`' + n + '`').join('、')}`);
    let line = parts.join('；') + '。';
    if (ov.unparsedSuites.length) line += ` 未解析到计数（按退出码/超时判定）：${ov.unparsedSuites.map((n) => '`' + n + '`').join('、')}。`;
    line += ' 详见 §4 失败明细。';
    L.push(line);
  }
  L.push('');

  // ---- 2. 概览 ----
  L.push('## 2. 概览');
  L.push('');
  L.push(`- **总通过率**：**${ov.passed}/${ov.total} = ${rateStr}**（各套件「通过数之和 ÷ 项数之和」；qa-m26 的软提示 NOTE 不计入，仅计其硬检查）`);
  L.push(`- **套件**：${ov.suiteCount} 个（通过 ${ov.passCount} ｜ 失败 ${ov.failCount} ｜ 超时 ${ov.timeoutCount} ｜ 异常 ${ov.errorCount}）`);
  L.push(`- **总耗时**：${fmtDur(s.durationSec)}（${s.startedAtLocal} → ${s.finishedAtLocal}）`);
  if (dAfter && dAfter.ok) {
    L.push(`- **被测构建**：${dAfter.assets.map((a) => '`' + a + '`').join('、')}；\`前端/dist/index.html\` mtime ${dAfter.indexMtimeLocal}`);
  } else {
    L.push(`- **被测构建**：⚠ 无法读取 \`前端/dist/index.html\`（${dAfter ? dAfter.error : 'unknown'}）`);
  }
  if (env.distChanged) L.push(`- ⚠ **运行期间前端被重新构建**：运行前 assets [${env.distBefore.assets.join(', ')}] @ ${env.distBefore.indexMtimeLocal} → 运行后 assets [${env.distAfter.assets.join(', ')}] @ ${env.distAfter.indexMtimeLocal}；本报告数字对应混合构建，仅供参考，建议重新全量。`);
  if (env.distFresh) {
    if (env.distFresh.ok) L.push(`- 构建新鲜度：✅ index.html（${env.distFresh.indexMtimeLocal}）不早于最新前端源码 \`${env.distFresh.newestSrc}\`（${env.distFresh.newestSrcLocal}）`);
    else L.push(`- 构建新鲜度：⚠ index.html（${env.distFresh.indexMtimeLocal}）早于最新前端源码 \`${env.distFresh.newestSrc}\`（${env.distFresh.newestSrcLocal}）— 构建可能不是最新，qa-m1 的 dist 校验可能失败`);
  } else {
    L.push('- 构建新鲜度：未知（缺少 dist 或源码 mtime）');
  }
  if (env.git.rev) {
    L.push(`- **git**：\`${env.git.rev}\`（分支 ${env.git.branch || '?'}，${env.git.dirty ? `工作区有 ${env.git.dirtyCount} 个未提交改动` : '工作区干净'}）`);
  } else {
    L.push(`- **git**：不可用（${env.git.error || '未安装或不在 PATH'}）`);
  }
  L.push(`- **环境**：node ${env.nodeVersion} ｜ ${env.platform} ｜ ${env.timeZone} ｜ 仓库 \`${env.repoRoot}\``);
  L.push(`- **端口**：运行前 3013=${env.portsBefore['3013']}、3014=${env.portsBefore['3014']} → 运行后 3013=${env.portsAfter['3013']}、3014=${env.portsAfter['3014']}${env.portsAfter.free ? ' ✅ 已释放' : ' ⚠ 仍被占用'}`);
  L.push(`- **输出目录**：\`${s.runDir}\``);
  L.push('');

  // ---- 3. 逐套结果 ----
  L.push('## 3. 逐套结果');
  L.push('');
  L.push('| 套件 | 项数 | 通过 | 失败 | 耗时 | 状态 |');
  L.push('| --- | ---: | ---: | ---: | ---: | --- |');
  for (const e of s.suites) {
    const hasCounts = typeof e.total === 'number';
    const nameCell = e.kind === 'backend' ? 'backend（后端单测）' : '`' + e.name + '`';
    let st = STATUS_BADGE[e.status] || e.status;
    if (!hasCounts) st += '（未解析计数）';
    if (e.timedOut) st += '（超时终止）';
    else if (e.softMiss) st += `（软提示未达 ${e.softMiss}）`;
    L.push(`| ${nameCell} | ${hasCounts ? e.total : '?'} | ${hasCounts ? e.passed : '?'} | ${typeof e.failed === 'number' ? e.failed : '?'} | ${fmtDur(e.durationSec)} | ${st} |`);
  }
  L.push(`| **合计** | **${ov.total}** | **${ov.passed}** | **${ov.failed}** | **${fmtDur(s.durationSec)}** | **${ov.allPassed ? '✅ 全部通过' : `❌ ${ov.failedSuites.length} 个套件未通过`}** |`);
  L.push('');
  L.push('注：');
  L.push('- 「项数 / 通过 / 失败」取自各套日志末尾的汇总行（qa-m26 取 `[totals]`：项数 = checks + soft、通过 = pass + softOk、失败 = fail；软提示未达不计失败）。');
  L.push('- `?` 表示未从日志解析出计数，按进程退出码 / 超时判定；对应日志见运行目录下 `<套件>.log`。');
  L.push('- 后端单测在 `后端/` 下执行 `npm test`（node:test），项数 = 测试用例数。');
  L.push('');
  // 软提示细则（NOTE-*）
  const softSuites = s.suites.filter((e) => e.notes && e.notes.length);
  if (softSuites.length) {
    L.push('**软提示（NOTE，不计入失败）**：');
    L.push('');
    for (const e of softSuites) {
      const miss = e.notes.filter((n) => !n.ok);
      L.push(`- \`${e.name}\`：共 ${e.notes.length} 条，通过 ${e.notes.length - miss.length}，未达 ${miss.length}${miss.length ? '（' + miss.map((n) => '`' + n.id + '`').join('、') + '）' : ''}`);
      for (const n of e.notes) L.push(`  - ${n.ok ? 'NOTE-OK' : 'NOTE-MISS'} \`${n.id}\` — ${n.text}`);
    }
    L.push('');
  }

  // ---- 4. 失败明细 ----
  L.push('## 4. 失败明细');
  L.push('');
  const bad = s.suites.filter((e) => e.status !== 'pass');
  if (!bad.length) {
    L.push('无 — 所有套件通过。');
    L.push('');
  } else {
    for (const e of bad) {
      L.push(`### ${e.name} — ${STATUS_BADGE[e.status] || e.status}（exit=${e.exit == null ? 'null' : e.exit}${e.signal ? '，signal=' + e.signal : ''}${e.timedOut ? '，超时终止' : ''}，耗时 ${fmtDur(e.durationSec)}）`);
      L.push('');
      L.push(`- 日志：\`${e.logPath || path.join(s.runDir, e.log)}\``);
      if (e.spawnError) L.push(`- 启动错误：\`${e.spawnError}\``);
      if (e.parsed) L.push(`- 计数：通过 ${e.passed}/${e.total}，失败 ${e.failed}${e.softMiss ? `，软提示未达 ${e.softMiss}` : ''}`);
      else L.push('- 计数：日志未解析到汇总行（按退出码 / 超时判定失败）');
      if (e.failItems && e.failItems.length) {
        L.push(`- 失败项（抽取 ${e.failItems.length} 条${e.failItemsTotal > e.failItems.length ? `，共 ${e.failItemsTotal} 条` : ''}）：`);
        L.push('');
        L.push('```text');
        for (const it of e.failItems) L.push(it);
        L.push('```');
      } else {
        L.push('- 未抽取到 FAIL 行，日志末尾：');
        L.push('');
        L.push('```text');
        for (const ln of e.logTail || []) L.push(ln);
        L.push('```');
      }
      L.push('');
    }
  }

  // ---- 5. 后端单测 ----
  L.push('## 5. 后端单测');
  L.push('');
  const be = s.suites.find((e) => e.kind === 'backend');
  if (be) {
    L.push(`- 命令：\`cd 后端 && npm test\`（node:test，日志 \`${path.join(s.runDir, be.log)}\`）`);
    L.push(`- 结果：**${STATUS_BADGE[be.status] || be.status}** ｜ exit=${be.exit == null ? 'null' : be.exit} ｜ 耗时 ${fmtDur(be.durationSec)} ｜ ${typeof be.total === 'number' ? `tests=${be.total}，pass=${be.passed}，fail=${be.failed}` : '未解析到 `ℹ tests / pass / fail` 汇总（按退出码判定）'}`);
    if (be.status !== 'pass' && be.failItems && be.failItems.length) {
      L.push('- 失败项：');
      L.push('');
      L.push('```text');
      for (const it of be.failItems.slice(0, 15)) L.push(it);
      L.push('```');
    }
  } else if (s.options.noBackend) {
    L.push('- 本次 `--no-backend` 跳过。');
  } else if (s.options.only && s.options.only.length) {
    L.push('- 本次 `--only` 未包含 `backend`，未运行。');
  } else {
    L.push('- 未运行。');
  }
  L.push('');

  // ---- 6. 未纳入项 ----
  L.push('## 6. 未纳入项');
  L.push('');
  if (s.notIncluded && s.notIncluded.length) for (const n of s.notIncluded) L.push(`- ${n}`);
  L.push('- 默认输出目录 `qa-out/` 需加入 `.gitignore`（由 lead 统一维护；本运行器不改 `.gitignore`）。');
  L.push('');

  // ---- 7. 环境信息 ----
  L.push('## 7. 环境信息');
  L.push('');
  L.push(`- 仓库根：\`${env.repoRoot}\`（cwd：\`${env.cwd}\`）`);
  L.push(`- 命令：\`${s.commandLine}\``);
  L.push(`- 运行器：\`scripts/qa-all.mjs\`（schema ${SCHEMA}）`);
  L.push(`- node：${env.nodeVersion} ｜ 平台：${env.platform} ｜ 时区：${env.timeZone}`);
  if (env.git.rev) {
    L.push(`- git：\`${env.git.rev}\` @ ${env.git.branch || '?'}${env.git.dirty ? `（dirty ${env.git.dirtyCount}：${(env.git.statusSample || []).slice(0, 6).map((x) => '`' + x.trim() + '`').join(' ')}${env.git.dirtyCount > 6 ? ' …' : ''}）` : '（clean）'}`);
  } else {
    L.push(`- git：不可用（${env.git.error || '未安装或不在 PATH'}）— 不影响测试结果`);
  }
  if (env.distBefore && env.distBefore.ok) {
    L.push(`- dist（运行前）：assets [${env.distBefore.assets.join(', ')}] ｜ index.html mtime ${env.distBefore.indexMtimeLocal}（${env.distBefore.indexMtimeIso}）`);
  }
  if (env.distAfter && env.distAfter.ok) {
    L.push(`- dist（运行后）：assets [${env.distAfter.assets.join(', ')}] ｜ index.html mtime ${env.distAfter.indexMtimeLocal} ｜ 运行期间变化：${env.distChanged ? '是 ⚠' : '否'}`);
  }
  if (env.distFresh) {
    L.push(`- 最新前端源码：\`${env.distFresh.newestSrc}\`（mtime ${env.distFresh.newestSrcLocal}）｜ dist 新鲜：${env.distFresh.ok ? '是' : '否 ⚠'}`);
  }
  L.push(`- 端口 3013/3014：运行前 ${env.portsBefore['3013']}/${env.portsBefore['3014']} → 运行后 ${env.portsAfter['3013']}/${env.portsAfter['3014']}`);
  L.push(`- 超时设置：${s.options.timeoutMin} 分钟/套 ｜ extended=${!!s.options.extended} ｜ noBackend=${!!s.options.noBackend} ｜ only=${(s.options.only || []).join(',') || '—'} ｜ skip=${(s.options.skip || []).join(',') || '—'}`);
  L.push(`- 运行目录：\`${s.runDir}\``);
  L.push('');

  // ---- 8. 复跑与分诊 ----
  L.push('## 8. 复跑与分诊');
  L.push('');
  L.push('```powershell');
  L.push('cd D:\\小蓝莓');
  L.push('node scripts/qa-all.mjs --list                 # 查看套件清单 / 预计耗时');
    L.push('node scripts/qa-all.mjs                        # 默认全量：17 套浏览器 QA + 后端单测');
  L.push('node scripts/qa-all.mjs --only=qa-m5           # 冒烟 / 单个套件');
  if (bad.length) {
    const onlyArg = bad.map((e) => e.name).join(',');
    L.push(`node scripts/qa-all.mjs --only=${onlyArg}   # 只复跑本次未通过的套件`);
  }
  L.push('node scripts/qa-all.mjs --skip=qa-m7 --no-backend');
  L.push('node scripts/qa-all.mjs --extended             # 追加真实外网模型 E2E（_deepseek-e2e*）');
  L.push('```');
  L.push('');
  L.push('分诊口径：');
  L.push('- 第六轮（2026-12-20 深夜）已验收的预期变更——placeholder「今天想说点什么...」、助手语音条默认折叠（正文不直接铺开，点「转文字」展开）、内置表情包必须触发回复、长按菜单 168px 宽 / 13px 字号、时间戳贴在最后一条气泡下方、思考链内联在消息顶部、`chat-draft` 已移除等——若在较早的套件里报失败，先按 `.workbuddy/m-audit/qa-all-adapt-notes.md` 适配 QA 脚本（改前备份 `.bak-stable`，不弱化断言），再复跑该套。');
  L.push('- 真实产品缺陷：不改业务源码；记录「套件 + 检查项 id + 预期/实际 + 截图/日志行」，报 lead 与对应实现 agent，修复后复跑受影响套件。');
  L.push('- 运行器/环境问题（端口被占、dist 未重建、超时、外部网络波动）：看 §4 失败明细的 `[ports]` / `info` 行与对应日志。');
  L.push('- qa-m26 语音用例走真实 MiniMax TTS（约 +2s/条）；`env.requestfailed` 为软提示，不计失败。');
  L.push('');

  // ---- 9. 产物 ----
  L.push('## 9. 产物');
  L.push('');
  L.push(`- 报告：\`${path.join(s.runDir, 'report.md')}\``);
  L.push(`- 机器可读汇总：\`${path.join(s.runDir, 'summary.json')}\``);
  L.push(`- 运行器控制台日志：\`${path.join(s.runDir, 'run.log')}\``);
  L.push(`- 各套完整日志：\`${path.join(s.runDir, '<套件>.log')}\`（共 ${s.suites.length} 个）`);
  L.push('- 第六轮截图：`.workbuddy/m-audit/m26-shots/`（qa-m26 产出，浅色 + 深色，390px 宽）');
  L.push('- 第六轮原始结果：`.workbuddy/m-audit/m26-qa-results.json`、`m26-qa-full.log`、`m26-qa-report.md`');
  L.push('- R10 截图：`.workbuddy/m-audit/m28-shots/`（qa-m28 产出；同步一份到 `qa-out/r10/`）');
  L.push('- R10 原始结果：`.workbuddy/m-audit/m28-qa-results.json`、`m28-qa.log`（另有 `qa-r10-diag*.mjs` 诊断脚本）');
  L.push('');
  return L.join('\n');
}

function printSummary(s) {
  const ov = s.overall;
  const rateStr = ov.passRate == null ? 'n/a' : `${(ov.passRate * 100).toFixed(1)}%`;
  const lines = [];
  lines.push('');
  lines.push('═'.repeat(62));
  lines.push(`  qa:all 汇总 ｜ ${s.finishedAtLocal} ｜ 总耗时 ${fmtDur(s.durationSec)}`);
  lines.push('─'.repeat(62));
  for (const e of s.suites) {
    const glyph = e.status === 'pass' ? '✅' : e.status === 'fail' ? '❌' : e.status === 'timeout' ? '⏱ ' : '⚠ ';
    const counts = typeof e.total === 'number' ? `${e.passed}/${e.total}` : '?/?';
    let extra = '';
    if (e.timedOut) extra = '（超时终止）';
    else if (e.status === 'error') extra = '（启动异常）';
    else if (e.softMiss) extra = `（软提示未达 ${e.softMiss}）`;
    lines.push(`  ${glyph} ${padEndW(e.name, 17)} ${padEndW(counts, 10)} ${fmtDur(e.durationSec)}${extra}`);
  }
  lines.push('─'.repeat(62));
  lines.push(`  总通过率：${ov.passed}/${ov.total} = ${rateStr}`);
  lines.push(`  套件：${ov.suiteCount} 个 ｜ 通过 ${ov.passCount} ｜ 失败 ${ov.failCount} ｜ 超时 ${ov.timeoutCount} ｜ 异常 ${ov.errorCount}`);
  lines.push(`  失败套件：${ov.failedSuites.length ? ov.failedSuites.join('、') : '无'}`);
  if (ov.unparsedSuites.length) lines.push(`  未解析计数（按退出码判定）：${ov.unparsedSuites.join('、')}`);
  const softMiss = (s.softNotes || []).filter((n) => !n.ok).length;
  if (softMiss) lines.push(`  软提示未达（不计失败）：${softMiss} 条（${(s.softNotes || []).filter((n) => !n.ok).map((n) => n.id).join('、')}）`);
  lines.push(`  报告：${s.reportPath}`);
  lines.push(`  汇总：${s.summaryPath}`);
  lines.push(`  日志：${path.join(s.runDir, '<套件>.log')}（${s.suites.length} 个）`);
  lines.push('═'.repeat(62));
  for (const ln of lines) console.log(ln);
}

// ============================================================================
// 主流程
// ============================================================================
let consoleMirror = null;

function out(line = '') {
  console.log(line);
  if (consoleMirror) {
    try { fs.appendFileSync(consoleMirror, (line == null ? '' : String(line)) + '\n', 'utf8'); } catch {}
  }
}

async function main() {
  const opt = parseArgs(process.argv.slice(2));
  if (opt.help) { process.stdout.write(USAGE + '\n'); return; }
  if (opt.list) { printList(); return; }

  const plan = buildPlan(opt);
  const outRoot = opt.out ? path.resolve(process.cwd(), opt.out) : path.join(REPO_ROOT, 'qa-out');
  const runDir = chooseRunDir(outRoot);
  consoleMirror = path.join(runDir, 'run.log');
  const summaryPath = path.join(runDir, 'summary.json');
  const reportPath = path.join(runDir, 'report.md');

  const startedMs = Date.now();
  const startedAt = new Date(startedMs);
  const startedIso = startedAt.toISOString();
  const rawArgs = process.argv.slice(2);
  const commandLine = `node scripts/qa-all.mjs${rawArgs.length ? ' ' + rawArgs.join(' ') : ''}`;

  const git = gitInfo();
  const distBefore = readDistInfo();
  const portsBefore = await portsState();

  out(`小蓝莓 qa:all 全量回归 ｜ 开始 ${fmtLocal(startedAt)} ｜ 超时 ${opt.timeoutMin}min/套`);
  out(`仓库：${REPO_ROOT} ｜ node ${process.version} ｜ git ${git.rev ? git.rev + (git.dirty ? `（dirty ${git.dirtyCount}）` : '') : '不可用'}`);
  if (distBefore.ok) out(`被测构建：前端/dist/index.html mtime ${distBefore.indexMtimeLocal} ｜ assets: ${distBefore.assets.join(', ') || '?'}`);
  else out(`被测构建：⚠ 无法读取 前端/dist/index.html（${distBefore.error}）`);
  const freshBefore = distFreshness(distBefore);
  if (freshBefore && !freshBefore.ok) out(`⚠ 构建新鲜度：index.html（${freshBefore.indexMtimeLocal}）早于最新源码 ${freshBefore.newestSrc}（${freshBefore.newestSrcLocal}）`);
  out(`输出目录：${runDir}`);
  out(`端口 3013/3014：${portsBefore['3013']} / ${portsBefore['3014']}`);
  if (!portsBefore.free) out(`⚠ 3013/3014 当前被占用，等每套开始前会自动等待空闲（最多 5 分钟）`);
  out(`计划：${plan.items.length} 个套件 [${plan.items.map((d) => d.name).join(', ')}]${plan.skippedNames.length ? `，跳过 [${plan.skippedNames.join(', ')}]` : ''}`);
  if (plan.unknownSkip.length) out(`⚠ --skip 含未知套件（已忽略）：${plan.unknownSkip.join(', ')}`);
  out('');

  const ctx = { runDir, timeoutMs: Math.round(opt.timeoutMin * 60 * 1000), log: (m) => out(m) };
  const entries = [];

  const buildNotIncluded = (selectedNames) => {
    const selected = new Set(selectedNames);
    const notIncluded = [];
    if (!selected.has('_voice-e2e')) {
      notIncluded.push('`_voice-e2e.mjs`：双向语音真实麦克风端到端（需真麦 + ASR + TTS，约 180s），默认不纳入；需要时 `node scripts/qa-all.mjs --only=_voice-e2e`。');
    }
    const extNotRun = EXTENDED_SUITES.filter((d) => !selected.has(d.name) && !plan.skippedNames.includes(d.name)).map((d) => d.name);
    if (extNotRun.length) {
      notIncluded.push(`真实外网模型 E2E（\`${extNotRun.join('`、`')}\`）：默认不纳入（外部网络 / 模型，耗时与费用不定）；\`--extended\` 或 \`--only=<name>\` 启用。`);
    }
    if (opt.only.length) {
      const notSelected = [...BROWSER_SUITES.map((d) => d.name), BACKEND.name].filter((n) => !selected.has(n) && !plan.skippedNames.includes(n));
      if (notSelected.length) notIncluded.push(`本次 \`--only\` 未选择：\`${notSelected.join('`、`')}\`。`);
    }
    if (plan.skippedNames.length) notIncluded.push(`本次跳过（\`--skip\` / \`--no-backend\`）：\`${plan.skippedNames.join('`、`')}\`。`);
    return notIncluded;
  };

  const buildSummary = (entriesNow, finishedDate) => {
    const finished = finishedDate || new Date();
    const allSelected = plan.items.map((d) => d.name);
    const distAfter = readDistInfo();
    const distChanged = !!(distBefore.ok && distAfter.ok && (distBefore.indexMtimeMs !== distAfter.indexMtimeMs || distBefore.assets.join(',') !== distAfter.assets.join(',')));
    const distFresh = distFreshness(distAfter.ok ? distAfter : distBefore);
    const overall = buildOverall(entriesNow);
    const softNotes = [];
    for (const e of entriesNow) for (const n of e.notes || []) softNotes.push({ suite: e.name, id: n.id, ok: n.ok, text: n.text });
    return {
      schema: SCHEMA,
      startedAt: startedIso,
      finishedAt: finished.toISOString(),
      startedAtLocal: fmtLocal(startedAt),
      finishedAtLocal: fmtLocal(finished),
      durationSec: Math.max(1, Math.round((finished.getTime() - startedMs) / 1000)),
      runDir,
      reportPath,
      summaryPath,
      commandLine,
      options: {
        only: opt.only,
        skip: opt.skip,
        noBackend: opt.noBackend,
        extended: opt.extended,
        out: opt.out,
        timeoutMin: opt.timeoutMin,
      },
      env: {
        repoRoot: REPO_ROOT,
        cwd: process.cwd(),
        nodeVersion: process.version,
        platform: `${process.platform} ${os.release()}`,
        timeZone: TZ,
        git,
        distBefore,
        distAfter,
        distChanged,
        distFresh,
        portsBefore,
        portsAfter: { '3013': 'unknown', '3014': 'unknown', free: null },
      },
      suites: entriesNow,
      overall,
      notIncluded: buildNotIncluded(allSelected),
      softNotes,
      inProgress: !finishedDate,
      planned: allSelected,
      skipped: plan.skippedNames,
    };
  };

  let lastSummary = null;
  const flushSummary = (finishedDate) => {
    try {
      lastSummary = buildSummary(entries, finishedDate);
      fs.writeFileSync(summaryPath, JSON.stringify(lastSummary, null, 2), 'utf8');
    } catch (e) {
      out(`⚠ 写 summary.json 失败：${(e && e.message) || e}`);
    }
  };

  const totalCount = plan.items.length;
  for (let i = 0; i < plan.items.length; i++) {
    const def = plan.items[i];
    const seq = i + 1;
    const tag = `[${String(seq).padStart(2, ' ')}/${String(totalCount).padStart(2, ' ')}]`;
    out(`▶ ${tag} ${def.name} — ${def.desc}`);

    // 每套开始前等待 3013/3014 空闲（上一套的临时后端 / MockLLM 退出）；后端单测不占这两个端口
    if (def.kind !== 'backend') {
      const st = await waitPortsFree({ maxMs: PORT_WAIT_MAX_MS, label: def.name, log: (m) => out(m) });
      if (!st.ok) {
        const nowIso = new Date().toISOString();
        const blocked = {
          name: def.name,
          kind: 'browser',
          script: def.file,
          command: `node ${def.file}`,
          cwd: '.workbuddy/m-audit',
          exit: null,
          signal: null,
          timedOut: false,
          spawnError: `端口 3013/3014 被占用（3013=${st.state['3013']}，3014=${st.state['3014']}），等待 ${st.waitedSec}s 后仍不空闲，未启动`,
          durationSec: st.waitedSec,
          startedAt: nowIso,
          finishedAt: nowIso,
          total: null,
          passed: null,
          failed: null,
          softMiss: 0,
          parsed: false,
          summaryLine: null,
          failItems: [],
          failItemsTotal: 0,
          notes: [],
          fatal: false,
          log: null,
          logBytes: 0,
          logPath: null,
          logTail: [`3013=${st.state['3013']} 3014=${st.state['3014']}`],
          status: 'error',
        };
        entries.push(blocked);
        out(`✘ ${tag} ${padEndW(def.name, 17)} ⚠ 异常  端口 3013/3014 被占用且等待 ${st.waitedSec}s 未释放，未启动`);
        flushSummary(null);
        if (seq < totalCount) await sleep(SUITE_GAP_MS);
        continue;
      }
    }

    const entry = await runSuiteProcess(def, ctx);
    entry.order = seq;
    entries.push(entry);

    const badge = STATUS_BADGE[entry.status] || entry.status;
    const counts = typeof entry.total === 'number' ? `${entry.passed}/${entry.total}` : '?/?';
    const extra = entry.softMiss ? `（软提示未达 ${entry.softMiss}）` : '';
    out(`${entry.status === 'pass' ? '✔' : '✘'} ${tag} ${padEndW(entry.name, 17)} ${badge}  ${padEndW(counts, 9)} ${fmtDur(entry.durationSec)}${extra}${entry.status !== 'pass' ? `  → ${entry.log}` : ''}`);
    if (entry.status !== 'pass') {
      if (entry.timedOut) out(`      超时：超过 ${opt.timeoutMin} 分钟，已终止进程树`);
      if (entry.spawnError) out(`      启动错误：${entry.spawnError}`);
      for (const it of (entry.failItems || []).slice(0, 4)) out(`      ${it.slice(0, 200)}`);
      if ((entry.failItemsTotal || 0) > 4) out(`      … 其余 ${entry.failItemsTotal - 4} 条见 ${path.join(runDir, entry.log)}`);
      if (!(entry.failItems || []).length && entry.logTail) {
        for (const ln of entry.logTail.slice(-3)) out(`      ${ln.slice(0, 200)}`);
      }
    }
    flushSummary(null);
    if (seq < totalCount) await sleep(SUITE_GAP_MS);
  }

  // ---- 收尾：最终 summary + report ----
  const finishedAt = new Date();
  const portsAfter = await portsState();
  const summary = buildSummary(entries, finishedAt);
  summary.env.portsAfter = portsAfter;
  summary.inProgress = false;
  summary.durationSec = Math.max(1, Math.round((finishedAt.getTime() - startedMs) / 1000));
  summary.overall = buildOverall(entries);
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2), 'utf8');
  const report = renderReport(summary);
  fs.writeFileSync(reportPath, report, 'utf8');
  out(`[saved] ${summaryPath}`);
  out(`[saved] ${reportPath}`);
  out(`[report] ${reportPath}`);
  printSummary(summary);
  if (consoleMirror) {
    try { fs.appendFileSync(consoleMirror, `[saved] ${summaryPath}\n[saved] ${reportPath}\n`, 'utf8'); } catch {}
  }
  process.exitCode = summary.overall.allPassed ? 0 : 1;
}

process.on('SIGINT', () => {
  try { console.log('\n[qa:all] 收到 SIGINT，正在终止当前套件…'); } catch {}
  try { if (activeChild) killTree(activeChild); } catch {}
  setTimeout(() => process.exit(130), 1000);
});

main().catch((e) => {
  if (e instanceof UsageError) {
    console.error(`[qa:all] 参数错误：${e.message}`);
    console.error('用法见：node scripts/qa-all.mjs --help');
    process.exitCode = 2;
  } else {
    console.error('[qa:all] 运行器异常：', (e && e.stack) || e);
    process.exitCode = 1;
  }
});
