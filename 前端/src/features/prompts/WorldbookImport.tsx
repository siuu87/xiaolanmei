import { useMemo, useRef, useState } from 'react';
import { Download, FileUp, Loader2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import {
  createStyleRule,
  listStyleRules,
  parseWorldbookDocument,
  DEFAULT_DEPTH,
  DEFAULT_DEPTH_ROLE,
  DEFAULT_PRIORITY,
} from '@/lib/api/styleRules';
import {
  exportWorldbookJson,
  parseWorldbookJson,
  splitWorldbookDocument,
  worldbookEntryToRuleInput,
} from '@/lib/worldbookJson';

/**
 * 世界书导入（2026-11-25；2026-12-21 R9-C 升级）。
 *
 * 三种来源：
 * 1. 文档：PDF / DOCX / TXT / MD / JSON / HTML → 服务端抽文字（pdf-parse / mammoth）；
 * 2. 直接粘贴：把网上的世界书、设定、文档内容整段贴进来；
 * 3. 结构化 JSON 世界书（粘贴或 .json 文件）：SillyTavern World Info `{entries:{...}}`、
 *    SillyTavern 角色卡 v2/v3 JSON 里的 `character_book`（`{spec:'chara_card_v2'|'chara_card_v3',
 *    data:{name?,character_book:{entries}}}` 或顶层 `{character_book:{entries}}`）、
 *    小手机 `{type:'world_book',entries:[...]}`、通用条目数组，逐条保留关键词/常驻/深度/
 *    角色/优先级/排序等字段导入（解析见 `lib/worldbookJson.ts`）。
 *    注意：只支持 JSON 文本；PNG / 图片角色卡（内嵌角色数据的图片）不支持，请先在酒馆里导出 JSON，
 *    或把角色卡里的文字复制出来；角色卡只导入 character_book，人物描述/开场白等不会导入。
 *
 * 普通文档不再死板每 ~1200 字一刀：
 * - 有结构（Markdown 标题、`第X章/节/条`、`【标题】`、`一、二、` 等）→ 一个标题一条，
 *   条目名 `${来源} · ${标题}`；
 * - 无结构 → 按段落合并到约 600–1000 字，条目名 `${来源} · 第N段`。
 * 文档批次默认 constant:false、enabled 沿用勾选、keys 沿用输入；keys 留空时后端会按「常驻」
 * 处理（每轮注入），所以界面明确提示，并给出「导入后默认启用」开关与整批模块（`导入 · <来源名>`）。
 */
export function WorldbookImport({ onDone }: { onDone: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [module, setModule] = useState('');
  const [keys, setKeys] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  // 结构化 JSON 世界书识别（粘贴/文件文本）；识别失败为 null → 走文档切条
  const parsed = useMemo(() => parseWorldbookJson(text, { defaultEnabled: enabled }), [text, enabled]);
  const looksLikeJson = /^\s*[[{]/.test(text);

  const rawBase = (sourceName || '').trim().slice(0, 20);
  const base = rawBase || '粘贴内容';
  // 结构化条目名不带来源前缀；来源名缺省时可用 JSON 顶层 name/title 给模块命名
  const structuredBase = ((sourceName || '').trim() || parsed?.title || '').trim().slice(0, 20) || '粘贴内容';
  const mod = module.trim() || `导入 · ${base}`;
  const structuredMod = module.trim() || `导入 · ${structuredBase}`;
  // 非结构化时的切条预览（结构化时不算，省一次扫描）
  const docPlan = useMemo(() => (parsed ? null : splitWorldbookDocument(text, base)), [parsed, text, base]);

  const previewText = useMemo(() => {
    if (!text.trim()) return '';
    const chars = text.replace(/\s+/g, '').length.toLocaleString();
    if (parsed) {
      return `${chars} 字 · 识别到 ${parsed.entries.length} 条结构化条目（${parsed.formatLabel}）· 归入模块「${structuredMod}」`;
    }
    if (!docPlan || !docPlan.parts.length) return `${chars} 字`;
    const splitDesc =
      docPlan.strategy === 'headings'
        ? `按标题/章节切成 ${docPlan.parts.length} 条（识别 ${docPlan.headingCount} 个标题）`
        : `无结构标题，按段落合并成 ${docPlan.parts.length} 段（每段约 600–1000 字）`;
    return `${chars} 字 · ${splitDesc} · 归入模块「${mod}」`;
  }, [text, parsed, docPlan, structuredMod, mod]);

  const resetInputs = () => {
    setText('');
    setKeys('');
    if (fileRef.current) fileRef.current.value = '';
  };

  const onFile = async (f: File | null) => {
    if (!f) return;
    setErr('');
    setMsg('');
    setBusy(true);
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取文件失败'));
        reader.readAsDataURL(f);
      });
      const r = await parseWorldbookDocument({ name: f.name, data });
      const fileBaseRaw = f.name.replace(/\.[^.]+$/, '');
      const fileBase = fileBaseRaw.trim().slice(0, 20) || '粘贴内容';
      const fileParsed = parseWorldbookJson(r.text, { defaultEnabled: enabled });
      setText(r.text);
      setSourceName(fileBaseRaw);
      if (!module) setModule(`导入 · ${fileBaseRaw.trim().slice(0, 20) || '粘贴内容'}`);
      if (fileParsed) {
        setMsg(`已解析 ${f.name}：${r.chars.toLocaleString()} 字，识别到 ${fileParsed.entries.length} 条结构化条目待导入`);
      } else {
        const plan = splitWorldbookDocument(r.text, fileBase);
        const how =
          plan.strategy === 'headings'
            ? `按标题/章节切成 ${plan.parts.length} 条`
            : `按段落合并成 ${plan.parts.length} 段`;
        setMsg(`已解析 ${f.name}：${r.chars.toLocaleString()} 字，${how}待导入`);
      }
    } catch (e) {
      setErr((e as Error).message || '解析失败');
    } finally {
      setBusy(false);
    }
  };

  const doImport = async () => {
    if (busy) return;
    setErr('');
    setMsg('');
    if (!text.trim()) {
      setErr('还没有内容：先选文档或粘贴文本');
      return;
    }
    setBusy(true);
    // 失败时告诉用户已经成功导入了几条（部分成功也能理解是哪里断了）
    let imported = 0;
    let total = 0;
    try {
      // 1) 结构化 JSON 世界书：逐条保留字段导入（module 统一补上）
      if (parsed) {
        const targetMod = structuredMod;
        total = parsed.entries.length;
        for (const entry of parsed.entries) {
          await createStyleRule(worldbookEntryToRuleInput(entry, targetMod));
          imported++;
        }
        setMsg(`已导入 ${parsed.entries.length} 条结构化条目（关键词/深度等已保留，模块「${targetMod}」）`);
        resetInputs();
        onDone();
        return;
      }

      // 2) 普通文档：按结构标题切条 / 段落合并；constant:false，enabled 沿用勾选，keys 沿用输入
      const plan = splitWorldbookDocument(text, base);
      if (!plan.parts.length) {
        setErr('还没有内容：先选文档或粘贴文本');
        return;
      }
      const existing = await listStyleRules();
      const max = existing.reduce((m, r) => Math.max(m, r.sortOrder), 0);
      const targetMod = mod;
      total = plan.parts.length;
      for (let i = 0; i < plan.parts.length; i++) {
        const part = plan.parts[i];
        await createStyleRule({
          name: part.name,
          content: part.content,
          module: targetMod,
          position: 'after',
          enabled,
          keys: keys.trim(),
          constant: false,
          caseSensitive: false,
          scanDepth: 6,
          sortOrder: max + (i + 1) * 10,
          injectAt: 'prompt',
          depth: DEFAULT_DEPTH,
          depthRole: DEFAULT_DEPTH_ROLE,
          priority: DEFAULT_PRIORITY,
        });
        imported++;
      }
      setMsg(
        `已导入 ${plan.parts.length} 条世界书条目${enabled ? '（已启用）' : '（先关着，你挑着开）'}，模块「${targetMod}」`,
      );
      resetInputs();
      onDone();
    } catch (e) {
      const detail = (e as Error).message || '导入失败';
      if (imported > 0) {
        setErr(`已导入 ${imported}/${total} 条后失败：${detail}（已导入的条目已保留，不会回滚）`);
        onDone();
      } else {
        setErr(detail);
      }
    } finally {
      setBusy(false);
    }
  };

  const doExport = async () => {
    if (exporting) return;
    setErr('');
    setMsg('');
    setExporting(true);
    try {
      const rules = await listStyleRules();
      if (!rules.length) {
        setErr('还没有可导出的世界书条目：先导入或新建成一条');
        return;
      }
      const json = exportWorldbookJson(rules);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
        now.getDate(),
      ).padStart(2, '0')}`;
      const a = document.createElement('a');
      a.href = url;
      a.download = `worldbook-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMsg(`已导出当前 ${rules.length} 条世界书条目为 ST 风格 JSON（${a.download}）`);
    } catch (e) {
      setErr((e as Error).message || '导出失败');
    } finally {
      setExporting(false);
    }
  };

  return (
    <Card data-testid="worldbook-import">
      <CardHeader>
        <CardTitle>从文档导入</CardTitle>
        <CardDescription>
          PDF / DOCX / TXT / MD 直接抽文字，也可以把网上的世界书整段粘贴进来。JSON 世界书（SillyTavern World
          Info、SillyTavern 角色卡 v2/v3 的 character_book、小手机 world_book、条目数组）自动识别关键词 / 常驻 /
          深度 / 优先级；普通文档按 Markdown 标题、章节、【标题】、一、二、 等切成条目，无结构时按段落合并到约
          600–1000 字。只支持 JSON 文本；PNG / 图片角色卡不支持，请先在酒馆里导出 JSON 或复制文字。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <input
          ref={fileRef}
          type="file"
          accept=".pdf,.docx,.txt,.md,.markdown,.json,.html,.htm,.csv"
          hidden
          onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={busy}>
            <FileUp className="h-4 w-4" /> 选择文档
          </Button>
          <span className="text-[11px] text-muted-foreground">或直接把世界书 / JSON / 文档粘贴到下面</span>
        </div>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={6}
          placeholder="把世界书 / JSON / 设定 / 文档内容粘到这里…"
          data-testid="worldbook-import-text"
          className="w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary"
        />

        {parsed ? (
          <div
            data-testid="worldbook-json-hint"
            className="min-w-0 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-[11.5px] leading-relaxed text-emerald-800 dark:text-emerald-200"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium">
                识别到 {parsed.entries.length} 条结构化条目（关键词/深度等将保留）
              </span>
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10.5px]">
                {parsed.formatLabel}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 break-words">
                格式：{parsed.formatLabel}；
                {parsed.format === 'character_card' ? '已读取角色卡里的 character_book（人物描述、开场白等不会导入）；' : ''}
                {parsed.skipped > 0 ? `跳过 ${parsed.skipped} 条无正文/非对象条目；` : ''}
                导入时归入模块「{structuredMod}」，条目名采用各自 name/comment/title。
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-[11px]"
                onClick={() => void doImport()}
                disabled={busy}
                data-testid="worldbook-import-structured"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                一键导入 {parsed.entries.length} 条
              </Button>
            </div>
          </div>
        ) : null}
        {!parsed && looksLikeJson ? (
          <div
            data-testid="worldbook-json-fallback"
            className="min-w-0 break-words rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11.5px] leading-relaxed text-amber-800 dark:text-amber-200"
          >
            这段内容像 JSON，但没识别成世界书结构（支持 ST World Info
            {' {entries:{...}} '}、ST 角色卡 v2/v3 的{' '}
            {'character_book '}（要带 entries 且有正文）、小手机{' '}
            {'{type:"world_book",entries:[...]} '}、通用条目数组）。仍会按普通文档规则切条导入；若格式特殊，可先转成
            ST 风格 JSON（`{'{'}entries:{'{'}...{'}'}{'}'}`）。注意：PNG / 图片角色卡不是 JSON，不支持读取，请先在酒馆里导出
            JSON 或复制文字。
          </div>
        ) : null}

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block min-w-0">
            <span className="mb-1 block text-[12px] text-muted-foreground">来源名称</span>
            <input
              value={sourceName}
              onChange={(e) => setSourceName(e.target.value)}
              placeholder="如 白起世界书 / 世界观"
              data-testid="worldbook-import-source"
              className="w-full min-w-0 rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
            />
          </label>
          <label className="block min-w-0">
            <span className="mb-1 block text-[12px] text-muted-foreground">模块（分组）</span>
            <input
              value={module}
              onChange={(e) => setModule(e.target.value)}
              placeholder="留空自动：导入 · 来源名"
              data-testid="worldbook-import-module"
              className="w-full min-w-0 rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
            />
          </label>
        </div>

        <label className="block min-w-0">
          <span className="mb-1 block text-[12px] text-muted-foreground">
            {parsed
              ? '触发关键词（结构化 JSON 以条目自带 key/keywords 为准，此处不生效）'
              : '触发关键词（逗号分隔，整批共用；留空 = 全部常驻，每轮都会注入）'}
          </span>
          <input
            value={keys}
            onChange={(e) => setKeys(e.target.value)}
            placeholder="如 特遣署, 白起, 恋与"
            data-testid="worldbook-import-keys"
            className="w-full min-w-0 rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
          />
        </label>

        {!parsed && text.trim() && !keys.trim() ? (
          <div
            data-testid="worldbook-keys-hint"
            className="min-w-0 break-words rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11.5px] leading-relaxed text-amber-800 dark:text-amber-200"
          >
            留空 = 全部常驻：整批条目每轮都会注入，文档很长时会挤占上下文。建议先不勾「导入后默认启用」，导入后在列表里挑着开；或填触发词（如
            白起, 恋与），只有命中关键词的条目才注入。
          </div>
        ) : null}

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            data-testid="worldbook-import-enabled"
            className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
          />
          <span className="min-w-0">
            导入后默认启用（不勾就先关着，等你在列表里挑
            {parsed ? '；JSON 条目自带 enabled 时以条目为准' : ''}）
          </span>
        </label>

        {previewText ? (
          <p
            data-testid="worldbook-import-preview"
            className="min-w-0 break-words text-[11px] leading-relaxed text-muted-foreground"
          >
            {previewText}
          </p>
        ) : null}
        {msg ? (
          <p className="min-w-0 break-words text-[11.5px] leading-relaxed text-emerald-600 dark:text-emerald-400">
            {msg}
          </p>
        ) : null}
        {err ? (
          <p className="min-w-0 break-words text-[11.5px] leading-relaxed text-destructive">{err}</p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void doExport()}
            disabled={exporting || busy}
            data-testid="worldbook-export"
            title="把当前世界书条目导出为 ST World Info 风格 JSON 下载"
          >
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            导出为 JSON
          </Button>
          <Button
            onClick={() => void doImport()}
            disabled={busy || !text.trim()}
            data-testid="worldbook-import-go"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {parsed ? `导入 ${parsed.entries.length} 条结构化条目` : '拆分为条目并导入'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
