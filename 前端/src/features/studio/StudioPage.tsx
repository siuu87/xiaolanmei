import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Copy, Grid3X3, MousePointer2, RotateCcw, Save, Sparkles, Undo2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAppStore } from '@/stores/appStore';
import { cn } from '@/lib/utils';

type StyleKey =
  | 'padding'
  | 'margin'
  | 'gap'
  | 'borderRadius'
  | 'fontSize'
  | 'lineHeight'
  | 'opacity'
  | 'maxWidth'
  | 'textAlign'
  | 'display';

type Rule = Partial<Record<StyleKey, string>>;
type RulesByPage = Record<string, Record<string, Rule>>;

interface StudioSaved {
  rules?: RulesByPage;
  rootSizes?: Record<string, number>;
  widths?: Record<string, number>;
}

const SAVE_KEY = 'bb.studio.pages.v1';
const GLOBAL_KEY = 'bb.studio.global.v1';

const PAGES: Array<{ path: string; label: string }> = [
  { path: '/home', label: '首页' },
  { path: '/chat', label: '聊天' },
  { path: '/together', label: '拾光' },
  { path: '/goodnight', label: '晚安' },
  { path: '/watch', label: '一起看' },
  { path: '/food', label: '今天吃什么' },
  { path: '/read', label: '阅读' },
  { path: '/library', label: '书架' },
  { path: '/xinchao', label: '心潮' },
  { path: '/tavern', label: '酒馆' },
  { path: '/settings', label: '设置' },
  { path: '/mcp', label: 'MCP' },
  { path: '/diary', label: '日记' },
  { path: '/gallery', label: '相册' },
  { path: '/memorial', label: '纪念日' },
  { path: '/wishlist', label: '灵感' },
  { path: '/moments', label: '心动' },
  { path: '/notes', label: '深夜来信' },
  { path: '/schedule', label: '课程表' },
  { path: '/memo', label: '便签' },
  { path: '/gifts', label: '礼物盒' },
  { path: '/me', label: '我的' },
  { path: '/games', label: '游戏屋' },
  { path: '/projects', label: '项目' },
  { path: '/profile', label: '观察手记' },
  { path: '/partner', label: '他的资料' },
  { path: '/calls', label: '通话' },
  { path: '/token', label: 'Token 统计' },
  { path: '/projects/-vuKd6WJjNEFUJDRsDD4P', label: '项目详情' },
  { path: '/read/M7LZEamNxO3eDSCwJxbNP', label: '阅读器' },
  { path: '/games/gomoku', label: '五子棋' },
  { path: '/games/tictactoe', label: '井字棋' },
  { path: '/games/memory', label: '记忆翻牌' },
];

const EMPTY_BASE: Record<StyleKey, string> = {
  padding: '',
  margin: '',
  gap: '',
  borderRadius: '',
  fontSize: '',
  lineHeight: '',
  opacity: '',
  maxWidth: '',
  textAlign: '',
  display: '',
};

function loadSaved(): StudioSaved {
  try {
    return JSON.parse(localStorage.getItem(SAVE_KEY) || '{}') as StudioSaved;
  } catch {
    return {};
  }
}

function num(v: string | undefined, fallback: number): number {
  const n = Number.parseFloat(v || '');
  return Number.isFinite(n) ? n : fallback;
}

function px(v: string | undefined, fallback = 0): number {
  if (!v || v === 'auto' || v === 'none' || v === 'normal') return fallback;
  return num(v, fallback);
}

function attr(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function cssForStyles(styles: Rule): string {
  const map: Record<StyleKey, string> = {
    padding: 'padding',
    margin: 'margin',
    gap: 'gap',
    borderRadius: 'border-radius',
    fontSize: 'font-size',
    lineHeight: 'line-height',
    opacity: 'opacity',
    maxWidth: 'max-width',
    textAlign: 'text-align',
    display: 'display',
  };
  return Object.entries(styles)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${map[k as StyleKey]}: ${v} !important;`)
    .join(' ');
}

function cssForPage(
  path: string,
  rules: Record<string, Rule> | undefined,
  rootSize: number,
  width: number,
): string {
  const out: string[] = [];
  const scope = `html[data-path="${attr(path)}"]`;
  if (rootSize !== 16) out.push(`${scope} { font-size: ${rootSize}px !important; }`);
  if (width !== 448) {
    out.push(`${scope} main > div { max-width: ${width}px !important; margin-left: auto !important; margin-right: auto !important; }`);
  }
  for (const [selector, styles] of Object.entries(rules || {})) {
    const body = cssForStyles(styles);
    if (body) out.push(`${scope} ${selector} { ${body} }`);
  }
  return out.join('\n');
}

function buildGlobalCss(
  rules: RulesByPage,
  rootSizes: Record<string, number>,
  widths: Record<string, number>,
): string {
  return PAGES.map((p) => cssForPage(p.path, rules[p.path], rootSizes[p.path] ?? 16, widths[p.path] ?? 448))
    .filter(Boolean)
    .join('\n\n');
}

function selectorFor(doc: Document, el: Element): string | null {
  if (el === doc.body || el === doc.documentElement) return null;
  const testId = el.getAttribute('data-testid');
  if (testId) return `[data-testid="${testId.replace(/"/g, '\\"')}"]`;
  if (el.id) return `#${window.CSS.escape(el.id)}`;
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node !== doc.body && node.tagName !== 'MAIN') {
    const siblings = node.parentElement
      ? [...node.parentElement.children].filter((x) => x.tagName === node!.tagName)
      : [];
    const index = siblings.indexOf(node) + 1;
    parts.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${index})`);
    node = node.parentElement;
  }
  if (!parts.length) return null;
  return `main > ${parts.join(' > ')}`;
}

function labelFor(el: Element): string {
  const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  return `${el.tagName.toLowerCase()}${text ? ` · ${text.slice(0, 30)}` : ''}`;
}

function RangeRow({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
  onReset,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  onChange: (n: number) => void;
  onReset: () => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px]">
        <button type="button" onClick={onReset} className="text-muted-foreground hover:text-foreground" title="恢复默认">
          {label}
        </button>
        <span className="tabular-nums text-foreground/70">{Number.isInteger(value) ? value : value.toFixed(2)}{unit}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-muted accent-foreground"
      />
    </div>
  );
}

export function StudioPage() {
  const navigate = useNavigate();
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const saved = useRef<StudioSaved>(loadSaved());
  const [page, setPage] = useState(PAGES[0].path);
  const [rules, setRules] = useState<RulesByPage>(saved.current.rules || {});
  const [rootSizes, setRootSizes] = useState<Record<string, number>>(saved.current.rootSizes || {});
  const [widths, setWidths] = useState<Record<string, number>>(saved.current.widths || {});
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedLabel, setSelectedLabel] = useState('');
  const [base, setBase] = useState<Record<StyleKey, string>>(EMPTY_BASE);
  const [inspect, setInspect] = useState(true);
  const [outline, setOutline] = useState(true);
  const [grid, setGrid] = useState(false);
  const [toast, setToast] = useState('');
  const frameRef = useRef<HTMLIFrameElement>(null);
  const boundRef = useRef<null | (() => void)>(null);
  const inspectRef = useRef(inspect);

  const pageRules = rules[page] || {};
  const current = selected ? pageRules[selected] || {} : {};
  const rootSize = rootSizes[page] ?? 16;
  const pageWidth = widths[page] ?? 448;

  useEffect(() => {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ rules, rootSizes, widths }));
  }, [rules, rootSizes, widths]);

  useEffect(() => {
    inspectRef.current = inspect;
  }, [inspect]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 1800);
    return () => window.clearTimeout(t);
  }, [toast]);

  function patch(key: StyleKey, value: string) {
    if (!selected) return;
    setRules((prev) => {
      const nextPage = { ...(prev[page] || {}) };
      const nextRule = { ...(nextPage[selected] || {}) };
      if (!value) delete nextRule[key];
      else nextRule[key] = value;
      if (Object.keys(nextRule).length) nextPage[selected] = nextRule;
      else delete nextPage[selected];
      return { ...prev, [page]: nextPage };
    });
  }

  function valueFor(key: StyleKey): string {
    return current[key] ?? base[key] ?? '';
  }

  function applyFrameCss(doc: Document) {
    const css = [
      cssForPage(page, pageRules, rootSize, pageWidth),
      `html[data-studio-outline] main *:hover { outline: 1px dashed rgba(120,120,128,.7) !important; outline-offset: -1px !important; }`,
      `html[data-studio-outline] [data-studio-selected] { outline: 2px solid ${theme === 'dark' ? '#f2f2f3' : '#111114'} !important; outline-offset: -2px !important; }`,
      `html[data-studio-grid] main::before { content:""; position:fixed; inset:0; z-index:9999; pointer-events:none; background-image:linear-gradient(rgba(120,120,128,.22) 1px,transparent 1px),linear-gradient(90deg,rgba(120,120,128,.22) 1px,transparent 1px); background-size:8px 8px; }`,
    ].join('\n');
    let style = doc.getElementById('bb-studio-live') as HTMLStyleElement | null;
    if (!style) {
      style = doc.createElement('style');
      style.id = 'bb-studio-live';
      doc.head.appendChild(style);
    }
    style.textContent = css;
    doc.documentElement.toggleAttribute('data-studio-outline', outline);
    doc.documentElement.toggleAttribute('data-studio-grid', grid);
  }

  function bindFrame() {
    const doc = frameRef.current?.contentDocument;
    if (!doc || !doc.body) return;
    boundRef.current?.();
    applyFrameCss(doc);

    const onClick = (e: MouseEvent) => {
      if (!inspectRef.current) return;
      const target = (e.target as Element | null)?.closest('main *');
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const selector = selectorFor(doc, target);
      if (!selector) return;
      doc.querySelectorAll('[data-studio-selected]').forEach((n) => n.removeAttribute('data-studio-selected'));
      target.setAttribute('data-studio-selected', '');
      const cs = doc.defaultView!.getComputedStyle(target);
      setBase({
        padding: cs.padding,
        margin: cs.margin,
        gap: cs.gap,
        borderRadius: cs.borderRadius,
        fontSize: cs.fontSize,
        lineHeight: cs.lineHeight,
        opacity: cs.opacity,
        maxWidth: cs.maxWidth === 'none' ? '' : cs.maxWidth,
        textAlign: cs.textAlign,
        display: cs.display,
      });
      setSelected(selector);
      setSelectedLabel(labelFor(target));
    };

    const onNav = (e: MouseEvent) => {
      if (!inspectRef.current) return;
      if (!(e.target as Element | null)?.closest('main')) return;
      e.preventDefault();
      e.stopPropagation();
    };

    doc.addEventListener('click', onClick, true);
    doc.addEventListener('auxclick', onNav, true);
    boundRef.current = () => {
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('auxclick', onNav, true);
    };
  }

  useEffect(() => {
    setSelected(null);
    setSelectedLabel('');
    setBase(EMPTY_BASE);
    // iframe 由 key 重新挂载，load 后重新绑定
  }, [page]);

  useEffect(() => {
    const doc = frameRef.current?.contentDocument;
    if (doc) applyFrameCss(doc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageRules, rootSize, pageWidth, outline, grid, theme]);

  useEffect(() => {
    const frame = frameRef.current;
    return () => {
      boundRef.current?.();
      if (frame) frame.src = 'about:blank';
    };
  }, []);

  function saveLocal() {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ rules, rootSizes, widths }));
    setToast('已保存到本机');
  }

  function applyGlobal() {
    const css = buildGlobalCss(rules, rootSizes, widths);
    localStorage.setItem(GLOBAL_KEY, css);
    window.dispatchEvent(new Event('bb-studio-apply'));
    setToast('已应用到全站');
  }

  function undoGlobal() {
    localStorage.removeItem(GLOBAL_KEY);
    window.dispatchEvent(new Event('bb-studio-apply'));
    setToast('已撤销全站调整');
  }

  function resetPage() {
    setRules((prev) => ({ ...prev, [page]: {} }));
    setRootSizes((prev) => ({ ...prev, [page]: 16 }));
    setWidths((prev) => ({ ...prev, [page]: 448 }));
    setSelected(null);
    setSelectedLabel('');
    setBase(EMPTY_BASE);
    setToast('已重置本页');
  }

  async function copyCss() {
    const css = buildGlobalCss(rules, rootSizes, widths);
    try {
      await navigator.clipboard.writeText(css);
      setToast('CSS 已复制');
    } catch {
      setToast('复制失败，请手动选择');
    }
  }

  const sliderDefaults: Array<{ key: StyleKey; min: number; max: number; step?: number; unit: string }> = [
    { key: 'padding', min: 0, max: 48, unit: 'px' },
    { key: 'margin', min: 0, max: 48, unit: 'px' },
    { key: 'gap', min: 0, max: 40, unit: 'px' },
    { key: 'borderRadius', min: 0, max: 40, unit: 'px' },
    { key: 'fontSize', min: 10, max: 34, unit: 'px' },
    { key: 'lineHeight', min: 12, max: 56, unit: 'px' },
    { key: 'opacity', min: 0, max: 1, step: 0.05, unit: '' },
    { key: 'maxWidth', min: 0, max: 520, step: 4, unit: 'px' },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="shrink-0 border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => navigate(-1)} className="icon-btn h-8 w-8" aria-label="返回">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="eyebrow text-[9px]">LAYOUT STUDIO</div>
            <h1 className="truncate text-[17px] font-semibold tracking-tight">排版工作台</h1>
          </div>
          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="chip h-8 shrink-0 px-2.5 text-[11px]"
          >
            {theme === 'dark' ? '深色' : '浅色'}
          </button>
          <button type="button" onClick={saveLocal} className="chip h-8 shrink-0 gap-1 px-2.5 text-[11px]">
            <Save className="h-3.5 w-3.5" />保存
          </button>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <select
            value={page}
            onChange={(e) => setPage(e.target.value)}
            className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-card px-2 text-[12px] outline-none"
          >
            {PAGES.map((p) => <option key={p.path} value={p.path}>{p.label}</option>)}
          </select>
          <button type="button" onClick={applyGlobal} className="flex h-8 shrink-0 items-center gap-1 rounded-full bg-foreground px-3 text-[11px] font-medium text-background">
            <Check className="h-3.5 w-3.5" />应用到全站
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-3 lg:grid lg:grid-cols-[minmax(0,1fr)_370px] lg:gap-3 lg:overflow-auto">
        <section className="flex min-h-0 flex-col items-center gap-2 lg:min-h-[480px]">
          <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 text-[11px] text-muted-foreground">
            <button
              type="button"
              onClick={() => setInspect((v) => !v)}
              className={cn('chip h-7 gap-1 px-2.5', inspect && 'border-foreground/60 text-foreground')}
            >
              <MousePointer2 className="h-3 w-3" />{inspect ? '点选元素中' : '浏览模式'}
            </button>
            <button
              type="button"
              onClick={() => setOutline((v) => !v)}
              className={cn('chip h-7 gap-1 px-2.5', outline && 'border-foreground/60 text-foreground')}
            >
              描边
            </button>
            <button
              type="button"
              onClick={() => setGrid((v) => !v)}
              className={cn('chip h-7 gap-1 px-2.5', grid && 'border-foreground/60 text-foreground')}
            >
              <Grid3X3 className="h-3 w-3" />8px 网格
            </button>
            <span className="opacity-60">在预览里点任意文字/卡片，右侧调参数</span>
          </div>
          <div className="w-full max-w-[440px] shrink-0 overflow-hidden rounded-[24px] border border-border bg-card shadow-[0_30px_80px_-50px_rgba(0,0,0,.5)] lg:rounded-[30px]">
            <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[10px] text-muted-foreground">
              <span>393 × 873</span>
              <span>{PAGES.find((p) => p.path === page)?.label}</span>
            </div>
            <iframe
              key={`${page}-${theme}`}
              ref={frameRef}
              title="页面预览"
              src={`${page}?studio=1`}
              onLoad={bindFrame}
              className="block h-[40vh] w-full bg-transparent lg:h-[min(720px,70vh)]"
            />
          </div>
        </section>

        <aside className="min-h-0 flex-1 space-y-4 overflow-auto rounded-2xl border border-border bg-card/60 p-3 lg:flex-none">
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[12px] font-semibold">全局</h2>
              <span className="text-[10px] text-muted-foreground">只作用于当前页</span>
            </div>
            <RangeRow
              label="字号基准"
              value={rootSize}
              min={12}
              max={20}
              unit="px"
              onChange={(n) => setRootSizes((prev) => ({ ...prev, [page]: n }))}
              onReset={() => setRootSizes((prev) => ({ ...prev, [page]: 16 }))}
            />
            <RangeRow
              label="内容宽度"
              value={pageWidth}
              min={320}
              max={520}
              step={4}
              unit="px"
              onChange={(n) => setWidths((prev) => ({ ...prev, [page]: n }))}
              onReset={() => setWidths((prev) => ({ ...prev, [page]: 448 }))}
            />
          </section>

          <section className="space-y-3 border-t border-border pt-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[12px] font-semibold">选中元素</h2>
              {selected ? (
                <button type="button" onClick={() => { setSelected(null); setSelectedLabel(''); }} className="text-[10px] text-muted-foreground hover:text-foreground">
                  取消选择
                </button>
              ) : null}
            </div>
            {selected ? (
              <>
                <div className="rounded-lg bg-muted/60 px-2.5 py-2 text-[10px] leading-relaxed text-muted-foreground">
                  <div className="mb-0.5 font-medium text-foreground/80">{selectedLabel}</div>
                  <div className="break-all opacity-60">{selected}</div>
                </div>
                {sliderDefaults.map((cfg) => (
                  <RangeRow
                    key={cfg.key}
                    label={cfg.key === 'borderRadius' ? '圆角' : cfg.key === 'fontSize' ? '字号' : cfg.key === 'lineHeight' ? '行高' : cfg.key === 'maxWidth' ? '最大宽度' : cfg.key === 'padding' ? '内边距' : cfg.key === 'margin' ? '外边距' : cfg.key === 'gap' ? '间距' : '透明度'}
                    value={px(valueFor(cfg.key), cfg.key === 'opacity' ? 1 : cfg.key === 'fontSize' ? 16 : 0)}
                    min={cfg.min}
                    max={cfg.max}
                    step={cfg.step}
                    unit={cfg.unit}
                    onChange={(n) => {
                      if (cfg.key === 'opacity') patch('opacity', String(n));
                      else if (cfg.key === 'maxWidth') patch('maxWidth', n <= 0 ? 'none' : `${n}px`);
                      else patch(cfg.key, `${n}px`);
                    }}
                    onReset={() => patch(cfg.key, '')}
                  />
                ))}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">对齐</span>
                  <div className="flex gap-1">
                    {(['left', 'center', 'right'] as const).map((align) => (
                      <button
                        key={align}
                        type="button"
                        onClick={() => patch('textAlign', align)}
                        className={cn('chip h-7 px-2 text-[10px]', valueFor('textAlign') === align && 'border-foreground/60 text-foreground')}
                      >
                        {align === 'left' ? '左' : align === 'center' ? '中' : '右'}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => patch('display', current.display === 'none' ? '' : 'none')}
                  className="h-8 w-full rounded-lg border border-border text-[11px] text-muted-foreground hover:bg-muted"
                >
                  {current.display === 'none' ? '恢复显示' : '隐藏这个元素'}
                </button>
              </>
            ) : (
              <div className="rounded-lg border border-dashed border-border px-3 py-5 text-center text-[11px] leading-relaxed text-muted-foreground">
                在左侧预览中点选任意元素<br />可以改内边距、字号、圆角、宽度
              </div>
            )}
          </section>

          <section className="space-y-2 border-t border-border pt-3">
            <div className="flex flex-wrap gap-1.5">
              <button type="button" onClick={copyCss} className="chip h-8 gap-1 px-2.5 text-[11px]">
                <Copy className="h-3.5 w-3.5" />复制 CSS
              </button>
              <button type="button" onClick={resetPage} className="chip h-8 gap-1 px-2.5 text-[11px]">
                <RotateCcw className="h-3.5 w-3.5" />重置本页
              </button>
              <button type="button" onClick={undoGlobal} className="chip h-8 gap-1 px-2.5 text-[11px] text-muted-foreground">
                <Undo2 className="h-3.5 w-3.5" />撤销全站
              </button>
            </div>
            <p className="text-[10px] leading-relaxed text-muted-foreground">
              保存会记在本机；应用到全站后返回实际页面即可看到。选择器按页面隔离，不会串页。
            </p>
          </section>
        </aside>
      </div>

      {toast ? (
        <div className="pointer-events-none fixed bottom-5 left-1/2 z-[1200] -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-[11px] text-background shadow-lg">
          {toast}
        </div>
      ) : null}
      <span className="hidden"><Sparkles /></span>
    </div>
  );
}
