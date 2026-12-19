import { useEffect, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { useBack } from '@/lib/navigateBack';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronRight,
  Database,
  Eye,
  Globe,
  HardDrive,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  BarChart3,
  FolderKanban,
  Smile,
  Star,
  Trash2,
  Brain,
  Bot,
  Wrench,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/appStore';
import { getSettings, updateSettings } from '@/lib/api/settings';
import { useStationStore } from '@/stores/stationStore';
import { fetchStationModels, testStation } from '@/lib/api/stations';
import type { Station } from '@/lib/api/stations';
import { MemoryPanel } from '@/features/memory/MemoryPage';
import { SyncPanel } from '@/features/sync/SyncPage';
import { DataCorePage } from '@/features/tavern/phone/datacore/DataCorePage';
import { AppearanceSection } from './AppearanceSection';
import { SkillsPanel } from '@/features/skills/SkillsPanel';
import { StickerSettings } from './StickerSettings';
import { IOSSettingGroup } from '@/components/ios/IOSSettingGroup';
import { IOSSettingItem } from '@/components/ios/IOSSettingItem';
import { OpenClawSection } from './OpenClawSection';
import { NotificationSection } from './NotificationSection';
import { ProactiveSection } from './ProactiveSection';
import { AboutSection } from './AboutSection';

interface ModelFormState {
  temperature: string;
  visionStationId: string;
  visionModel: string;
  visionBaseUrl: string;
  visionApiKey: string;
  visionApiKeySet: boolean;
  viaPhone: boolean;
}

interface StationFormState {
  name: string;
  baseUrl: string;
  apiKey: string;
  models: string;
}

/** localStorage 布尔开关（纯前端偏好）—— 实现抽到 `lib/useLocalSwitch.ts`，多处共用同一份数据 */

/**
 * 数据中枢那套 UI 是给小手机写的，配色走 `--bb-*`（themeCore 里全局接管了
 * `.bg-[#F2F2F7]` / `.bg-white` 这些类）。小手机选的是深色主题时，
 * 在设置页里就会变成一块「深色孤岛」——所以这里按**当前 App 主题**把
 * `--bb-*` 重新钉一遍，让它跟着设置页深浅走。
 */
const BB_LIGHT = {
  '--bb-bg': '#F2F2F7',
  '--bb-card': '#FFFFFF',
  '--bb-text': '#1C1C1E',
  '--bb-muted': '#8E8E93',
  '--bb-border': 'rgba(0,0,0,0.06)',
  '--bb-bar': '#F9F9F9',
  '--bb-bubble-in': '#E9E9EB',
} as CSSProperties;

const BB_DARK = {
  '--bb-bg': '#171A21',
  '--bb-card': '#22252E',
  '--bb-text': '#E8E9EC',
  '--bb-muted': '#8B8F9A',
  '--bb-border': 'rgba(255,255,255,0.08)',
  '--bb-bar': '#1B1E25',
  '--bb-bubble-in': '#2C303A',
} as CSSProperties;

const inputCls =
  'w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary';

/** 行内错误提示：保存失败时必须在界面上说一句，不能只写 console */
function InlineError({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p className="flex items-start gap-1.5 text-[12px] leading-relaxed text-destructive" role="alert">
      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 break-words">{text}</span>
    </p>
  );
}

/**
 * 设置页（iOS 风格）：把原设置页的各区块收进 iOS 分组，点击条目内联展开，业务逻辑不变。
 *
 * 2026-11-10 大改（按用户选择）：
 * - 个人：只留「表情包」；档案/备忘录/待提醒移出设置（档案在「我的页/角色页」改，备忘录与待提醒进角色页）。
 * - AI 伴侣：去掉「对话风格」（进角色页）；「长期记忆」+「技能管理」合并为「记忆与技能」。
 * - 外观：合并为 深色模式 / 强调色 / 字体 / 高级外观 四项（AppearanceSection 内处理）。
 * - 提醒与健康：整段移除（2026-11-18 晚起连首页「生活」卡也删了，睡前提醒彻底下线）。
 * - 数据与同步：保留 数据中枢 / 云同步。
 */
export function SettingsPage({
  embedded = false,
  hideAbout = false,
  hideAdvanced = false,
}: {
  embedded?: boolean;
  hideAbout?: boolean;
  /** 我的页只留个人/外观/通知/数据；模型、Token、API、记忆等收进「工作室」 */
  hideAdvanced?: boolean;
} = {}) {
  const goBack = useBack();
  const navigate = useNavigate();
  const theme = useAppStore((s) => s.theme);

  const stations = useStationStore((s) => s.stations);
  const stationLoad = useStationStore((s) => s.load);
  const addStation = useStationStore((s) => s.addStation);
  const updateStation = useStationStore((s) => s.updateStation);
  const removeStation = useStationStore((s) => s.removeStation);

  /**
   * 展开的分区。初值读 `?open=<key>`：聊天页表情包面板的齿轮跳过来会带上
   * `?open=stickers`，这样落地就是展开好的那一栏，不用再自己找。
   */
  const [expanded, setExpanded] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get('open'),
  );
  const toggle = (key: string) => setExpanded((e) => (e === key ? null : key));

  const [form, setForm] = useState<ModelFormState>({
    temperature: '0.7',
    visionStationId: '',
    visionModel: '',
    visionBaseUrl: '',
    visionApiKey: '',
    visionApiKeySet: false,
    viaPhone: false,
  });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [visionSaved, setVisionSaved] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  const [editing, setEditing] = useState<{ id?: string } | null>(null);
  const [sf, setSf] = useState<StationFormState>({ name: '', baseUrl: '', apiKey: '', models: '' });
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [modelPick, setModelPick] = useState<{
    models: string[];
    selected: Set<string>;
    q: string;
  } | null>(null);
  const [fetchModelsMsg, setFetchModelsMsg] = useState('');
  const [stationErr, setStationErr] = useState<string | null>(null);
  /** 删除站子要二次确认：这里存着 API Key，旁边就是编辑按钮，误触代价太大 */
  const [confirmDel, setConfirmDel] = useState<Station | null>(null);

  useEffect(() => {
    getSettings()
      .then((s) => {
        setForm({
          temperature: String(s.temperature),
          visionStationId: s.visionStationId ?? '',
          visionModel: s.visionModel ?? '',
          visionBaseUrl: s.visionBaseUrl ?? '',
          visionApiKey: '',
          visionApiKeySet: !!s.visionApiKeySet,
          viaPhone: !!s.viaPhone,
        });
      })
      .catch((e) => {
        console.error(e);
        setSaveErr('读取模型参数失败，可以先手动填，保存时会再试一次');
      });
    void stationLoad();
  }, [stationLoad]);

  const set = <K extends keyof ModelFormState>(key: K, value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  const save = async () => {
    setBusy(true);
    setSaved(false);
    setSaveErr(null);
    try {
      await updateSettings({
        temperature: Number(form.temperature),
        viaPhone: form.viaPhone,
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      console.error(e);
      setSaveErr((e as Error).message || '保存失败，请检查网络后重试');
    } finally {
      setBusy(false);
    }
  };

  /** 识图模型单独保存：Base URL / Key / 模型名一套，填了就不依赖聊天站子 */
  const saveVision = async () => {
    setBusy(true);
    setVisionSaved(false);
    setSaveErr(null);
    try {
      await updateSettings({
        visionBaseUrl: form.visionBaseUrl.trim() || null,
        visionModel: form.visionModel.trim() || null,
        // 留空 = 不改已存的 key
        ...(form.visionApiKey.trim() ? { visionApiKey: form.visionApiKey.trim() } : {}),
      });
      setForm((f) => ({ ...f, visionApiKey: '', visionApiKeySet: f.visionApiKeySet || !!form.visionApiKey.trim() }));
      setVisionSaved(true);
      setTimeout(() => setVisionSaved(false), 2000);
    } catch (e) {
      console.error(e);
      setSaveErr((e as Error).message || '保存失败，请检查网络后重试');
    } finally {
      setBusy(false);
    }
  };

  const openAdd = () => {
    setEditing({});
    setSf({ name: '', baseUrl: '', apiKey: '', models: '' });
    setFetchModelsMsg('');
    setStationErr(null);
  };
  const openEdit = (s: Station) => {
    setEditing({ id: s.id });
    setSf({ name: s.name, baseUrl: s.baseUrl, apiKey: '', models: s.models.join(', ') });
    setFetchModelsMsg('');
    setStationErr(null);
  };
  const closeEditor = () => {
    setEditing(null);
    setFetchModelsMsg('');
    setStationErr(null);
  };
  const setS = <K extends keyof StationFormState>(key: K, value: string) =>
    setSf((f) => ({ ...f, [key]: value }));

  /** 自动拉取：打站子自己的 /models，拉到的合并进表单（已有在前，新的去重追加），点保存才落库 */
  const pullModels = async () => {
    const baseUrl = sf.baseUrl.trim();
    if (!baseUrl) {
      setFetchModelsMsg('先填 Base URL');
      return;
    }
    setFetchingModels(true);
    setFetchModelsMsg('');
    try {
      const { models } = await fetchStationModels({
        id: editing?.id,
        baseUrl,
        apiKey: sf.apiKey.trim() || undefined, // 编辑已存站子时留空 → 后端用库里的 Key
      });
      const cur = sf.models
        .split(/[,，\n]/)
        .map((x) => x.trim())
        .filter(Boolean);
      if (!models.length) {
        setFetchModelsMsg('站子没有返回模型；可以直接手填模型名');
        return;
      }
      setModelPick({
        models,
        selected: new Set(cur.filter((m) => models.includes(m))),
        q: '',
      });
      setFetchModelsMsg(`拉到 ${models.length} 个模型，勾选你要用的`);
    } catch (e) {
      setFetchModelsMsg((e as Error).message);
    } finally {
      setFetchingModels(false);
    }
  };

  const testConn = async () => {
    const baseUrl = sf.baseUrl.trim();
    if (!baseUrl) {
      setFetchModelsMsg('先填 Base URL');
      return;
    }
    setTesting(true);
    setFetchModelsMsg('');
    try {
      const model = sf.models.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean)[0];
      const r = await testStation({
        baseUrl,
        apiKey: sf.apiKey.trim() || undefined,
        model,
      });
      setFetchModelsMsg(
        r.ok
          ? `连接正常 · ${r.latencyMs}ms${r.via ? `（${r.via}）` : ''}`
          : `连接失败 · ${r.latencyMs}ms：${r.message || '服务器到该地址不通'}`,
      );
    } catch (e) {
      setFetchModelsMsg((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const saveStation = async () => {
    const sName = sf.name.trim();
    const baseUrl = sf.baseUrl.trim();
    if (!sName || !baseUrl) return;
    const models = sf.models
      .split(/[,，\n]/)
      .map((x) => x.trim())
      .filter(Boolean);
    const payload = {
      name: sName,
      baseUrl,
      models,
      ...(sf.apiKey.trim() ? { apiKey: sf.apiKey.trim() } : {}),
    };
    setStationErr(null);
    try {
      if (editing?.id) await updateStation(editing.id, payload);
      else await addStation(payload);
      closeEditor();
    } catch (e) {
      console.error(e);
      setStationErr((e as Error).message || '保存站子失败，请检查 Base URL 与网络');
    }
  };

  /** 星标/启停/删除都走这里：出错要能看见，不能静默 */
  const runStationAction = async (fn: () => Promise<unknown>, fallback: string) => {
    setStationErr(null);
    try {
      await fn();
    } catch (e) {
      console.error(e);
      setStationErr((e as Error).message || fallback);
    }
  };

  const doRemoveStation = async (s: Station) => {
    setConfirmDel(null);
    await runStationAction(() => removeStation(s.id), `删除「${s.name}」失败，请重试`);
  };

  return (
    <div className={embedded ? 'pb-2 [&_.mx-4]:mx-0' : 'relative min-h-full bg-page-bg pb-12'}>
      {!embedded && (
        <>
          <div aria-hidden className="page-wash pointer-events-none absolute inset-x-0 top-0 h-52" />
          {/* 标题栏 */}
          <div className="page-topbar sticky top-0 z-10 border-b">
            <div className="rail-inset rail-inset-full relative flex items-center gap-2.5 px-4 pb-2.5 pt-3">
              <button
                type="button"
                onClick={goBack}
                aria-label="返回"
                className="icon-btn h-8 w-8 shrink-0"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="eyebrow mb-0.5 leading-none">Settings</span>
                <h1 className="display truncate text-[22px] font-semibold leading-tight tracking-tight text-foreground">
                  设置
                </h1>
              </div>
            </div>
          </div>
          <div className="h-5" />
        </>
      )}

      {/* ============ 1. 个人 ============ */}
      <IOSSettingGroup title="个人">
        <IOSSettingItem
          icon={<Smile className="h-4 w-4" />}
          iconBg="bg-amber-400"
          title="表情包"
          subtitle="聊天里常用的表情"
          showChevron
          onClick={() => toggle('stickers')}
        />
        {expanded === 'stickers' && (
          <div className="bg-muted/60 px-3 py-3">
            <StickerSettings />
          </div>
        )}
      </IOSSettingGroup>

      <div className="h-5" />

      {/* ============ 2. AI 伴侣 ============ */}
      {!hideAdvanced && (
        <>
      <IOSSettingGroup title="AI 伴侣">
        <IOSSettingItem
          icon={<SlidersHorizontal className="h-4 w-4" />}
          iconBg="bg-sky-400"
          title="模型参数"
          subtitle="温度，对所有站子生效"
          showChevron
          onClick={() => toggle('model')}
        />
        {expanded === 'model' && (
          <div className="space-y-3 bg-muted/60 px-4 py-4">
            <div>
              <label className="mb-1 block text-[13px] text-muted-foreground">温度（0–2）</label>
              <input
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={form.temperature}
                onChange={(e) => set('temperature', e.target.value)}
                className={inputCls}
              />
            </div>
            <label className="flex items-start gap-2 rounded-lg bg-surface-2 p-2.5 text-[12px] leading-5">
              <input
                type="checkbox"
                checked={form.viaPhone}
                onChange={(e) => setForm((f) => ({ ...f, viaPhone: e.target.checked }))}
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              <span>
                <span className="font-medium text-foreground">通过手机网络请求模型</span>
                <span className="mt-0.5 block text-muted-foreground">
                  服务器连不上 API（被墙 / 超时）时勾这个，让手机代理代发请求；需要手机代理在线，回复会整段返回、不是逐字。
                </span>
              </span>
            </label>
            <InlineError text={saveErr} />
            <div className="flex items-center justify-end gap-2">
              {saved && (
                <span className="flex items-center gap-1 text-sm text-primary">
                  <Check className="h-4 w-4" /> 已保存
                </span>
              )}
              <Button onClick={() => void save()} disabled={busy}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                保存
              </Button>
            </div>
          </div>
        )}

        <IOSSettingItem
          icon={<FolderKanban className="h-4 w-4" />}
          iconBg="bg-indigo-500"
          title="项目 · 知识库"
          subtitle="按项目上传资料，聊天只检索当前项目"
          showChevron
          onClick={() => navigate('/projects')}
        />

        {/* M5 工作台：工具三档权限（自动 / 先问我 / 关闭）+ 今日调用记录。
            用原生 button 行（与 IOSSettingItem 同款视觉）是为了让 data-testid
            落在可点击元素本身；IOSSettingItem 不透传 testid。 */}
        <button
          type="button"
          data-testid="settings-tools-entry"
          onClick={() => navigate('/workbench?tab=tools')}
          className="flex w-full items-center gap-3 px-4 py-3 text-left transition outline-none active:bg-muted focus-visible:bg-muted"
        >
          <span className="jp-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] bg-teal-500 text-primary-foreground">
            <Wrench className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] leading-tight text-foreground">能力与权限</span>
            <span className="mt-0.5 block text-[13px] text-muted-foreground">
              自动 / 先问我 / 关闭 · 工具清单 · 调用记录
            </span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>

        <IOSSettingItem
          icon={<BarChart3 className="h-4 w-4" />}
          iconBg="bg-emerald-500"
          title="Token 统计"
          subtitle="按站子 / 模型看用量与调用次数"
          showChevron
          onClick={() => navigate('/token')}
        />

        <IOSSettingItem
          icon={<Eye className="h-4 w-4" />}
          iconBg="bg-violet-400"
          title="识图模型"
          subtitle="单独填 Base URL / Key / 模型"
          value={form.visionModel || '未配置'}
          showChevron
          onClick={() => toggle('vision')}
        />
        {expanded === 'vision' && (
          <div className="space-y-3 bg-muted/60 px-4 py-4" data-testid="vision-settings">
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              主模型不会看图时，图片先发给这个视觉模型转成文字，再喂给聊天模型。
              填了 Base URL 就用这一套独立配置；留空则回退到默认站子的 Key。
            </p>
            <label className="block">
              <span className="mb-1 block text-[13px] text-muted-foreground">Base URL</span>
              <input
                value={form.visionBaseUrl}
                onChange={(e) => set('visionBaseUrl', e.target.value)}
                placeholder="https://api.openai.com/v1"
                data-testid="vision-base-url"
                className={inputCls}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] text-muted-foreground">API Key</span>
              <input
                type="password"
                value={form.visionApiKey}
                onChange={(e) => set('visionApiKey', e.target.value)}
                placeholder={form.visionApiKeySet ? '已保存，留空不改' : 'sk-…'}
                autoComplete="new-password"
                data-testid="vision-api-key"
                className={inputCls}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] text-muted-foreground">模型名</span>
              <input
                value={form.visionModel}
                onChange={(e) => set('visionModel', e.target.value)}
                placeholder="gpt-4o / qwen-vl-max / glm-4v"
                data-testid="vision-model"
                className={inputCls}
              />
            </label>
            <InlineError text={saveErr} />
            <div className="flex items-center justify-end gap-2">
              {visionSaved && (
                <span className="flex items-center gap-1 text-sm text-primary">
                  <Check className="h-4 w-4" /> 已保存
                </span>
              )}
              <Button onClick={() => void saveVision()} disabled={busy}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                保存识图设置
              </Button>
            </div>
          </div>
        )}

        <IOSSettingItem
          icon={<Database className="h-4 w-4" />}
          iconBg="bg-sky-400"
          title="API 站子"
          subtitle="可添加多个站子，各自配 Base URL、Key 与模型"
          value={stations.length ? String(stations.length) : undefined}
          showChevron
          onClick={() => toggle('stations')}
        />
        {expanded === 'stations' && (
          <div className="space-y-3 bg-muted/60 px-4 py-4">
            {stations.map((s) => (
              <div key={s.id} className="paper-card rounded-xl p-3">
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{s.name}</span>
                  {s.isDefault && (
                    <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
                      默认
                    </span>
                  )}
                  {!s.enabled && (
                    <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                      已停用
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void runStationAction(() => updateStation(s.id, { isDefault: true }), '设为默认失败')
                    }
                    title={s.isDefault ? '已是默认' : '设为默认'}
                    className={cn(
                      'flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition',
                      s.isDefault ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <Star className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void runStationAction(() => updateStation(s.id, { enabled: !s.enabled }), '切换启停失败')
                    }
                    title={s.enabled ? '停用' : '启用'}
                    className="shrink-0 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground transition hover:text-foreground"
                  >
                    {s.enabled ? '停用' : '启用'}
                  </button>
                  <button
                    type="button"
                    onClick={() => openEdit(s)}
                    title="编辑"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition hover:text-foreground"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDel(s)}
                    title="删除"
                    aria-label={`删除站子 ${s.name}`}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition hover:text-destructive"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                <div className="mt-1 truncate text-xs text-muted-foreground">{s.baseUrl}</div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {s.models.length ? (
                    s.models.map((m) => (
                      <span key={m} className="rounded-full bg-muted/60 px-2 py-0.5 text-[10px] text-foreground/70">
                        {m}
                      </span>
                    ))
                  ) : (
                    <span className="text-[10px] text-muted-foreground/50">未配置模型</span>
                  )}
                </div>
              </div>
            ))}

            {stations.length === 0 && !editing && (
              <div className="text-sm text-muted-foreground/60">还没有站子，先添加一个。</div>
            )}

            <InlineError text={stationErr} />

            {editing ? (
              <div className="paper-card space-y-2 rounded-xl border-primary/40 p-3">
                <div>
                  <label className="mb-1 block text-xs text-muted-foreground">名称</label>
                  <input
                    value={sf.name}
                    onChange={(e) => setS('name', e.target.value)}
                    placeholder="如 DeepSeek 官方"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-muted-foreground">Base URL</label>
                  <input
                    value={sf.baseUrl}
                    onChange={(e) => setS('baseUrl', e.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-muted-foreground">API Key</label>
                  <div className="relative">
                    <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <input
                      type="password"
                      value={sf.apiKey}
                      onChange={(e) => setS('apiKey', e.target.value)}
                      placeholder={editing.id ? '留空则保持不变' : '留空表示无需 Key'}
                      className={cn(inputCls, 'pl-9')}
                    />
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="block text-xs text-muted-foreground">模型列表（逗号或换行分隔）</label>
                    <button
                      type="button"
                      onClick={() => void pullModels()}
                      disabled={fetchingModels}
                      title="从站子接口自动拉取模型列表（GET {Base URL}/models）"
                      className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-primary transition hover:bg-primary/10 disabled:opacity-50"
                    >
                      {fetchingModels ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      拉取并选择
                    </button>
                    <button
                      type="button"
                      onClick={() => void testConn()}
                      disabled={testing}
                      title="测试服务器到这个地址通不通"
                      className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-primary transition hover:bg-primary/10 disabled:opacity-50"
                    >
                      {testing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      测试
                    </button>
                  </div>
                  <textarea
                    value={sf.models}
                    onChange={(e) => setS('models', e.target.value)}
                    placeholder={'deepseek-chat, deepseek-reasoner'}
                    rows={2}
                    className={cn(inputCls, 'resize-none')}
                  />
                  {fetchModelsMsg && (
                    <p className="mt-1 text-[11px] text-muted-foreground">{fetchModelsMsg}</p>
                  )}
                  <p className="mt-1 text-[10.5px] leading-4 text-muted-foreground/70">
                    拉取失败一般是服务器到该地址不通（被墙 / 域名失效），不是模型名的问题；
                    不用管它，直接在框里手填模型名保存，照样能用。
                  </p>
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={closeEditor}>
                    取消
                  </Button>
                  <Button onClick={() => void saveStation()}>保存</Button>
                </div>
              </div>
            ) : (
              <Button variant="outline" onClick={openAdd} className="w-full">
                <Plus className="h-4 w-4" /> 添加站子
              </Button>
            )}
          </div>
        )}

        <IOSSettingItem
          icon={<Brain className="h-4 w-4" />}
          iconBg="bg-sky-400"
          title="记忆与技能"
          subtitle="木星的长期记忆 + 聊天时可触发的技能"
          showChevron
          onClick={() => toggle('memory-skills')}
        />
        {expanded === 'memory-skills' && (
          <div className="space-y-4 bg-muted/60 px-3 py-3">
            <MemoryPanel />
            <div className="border-t border-border pt-3">
              <SkillsPanel />
            </div>
          </div>
        )}

        <IOSSettingItem
          icon={<Bot className="h-4 w-4" />}
          iconBg="bg-sky-400"
          title="OpenClaw 微信接入"
          subtitle="把龙虾接进微信，在微信里跟 AI 智能体聊天"
          showChevron
          onClick={() => toggle('openclaw')}
        />
        {expanded === 'openclaw' && (
          <div className="bg-muted/60 px-3 py-3">
            <OpenClawSection />
          </div>
        )}
      </IOSSettingGroup>
        </>
      )}

      <div className="h-5" />

      {/* ============ 3. 外观 ============ */}
      <AppearanceSection />

      <div className="h-5" />

      {/* ============ 3.5 手机通知 ============ */}
      <NotificationSection />

      <div className="h-5" />

      {/* ============ 3.6 TA 主动找我（M8） ============ */}
      <ProactiveSection />

      <div className="h-5" />

      {/* ============ 4. 数据与同步 ============ */}
      <IOSSettingGroup title="数据与同步">
        {/*
          数据中枢：以前是常驻的 600px 内嵌滚动框（手机整页下滑时手指会被它吃掉）。
          现在跟其他项一样点开才展开，`inline` 模式没有自己的滚动条，跟着整页一起滚。
        */}
        <IOSSettingItem
          icon={<HardDrive className="h-4 w-4" />}
          iconBg="bg-emerald-400"
          title="数据中枢"
          subtitle="存储占用、上下文注入、快照备份"
          showChevron
          onClick={() => toggle('datacore')}
        />
        {expanded === 'datacore' && (
          <div className="bg-muted/60 px-3 py-3" style={theme === 'dark' ? BB_DARK : BB_LIGHT}>
            <DataCorePage inline panels={['storage', 'bridge', 'backup']} />
          </div>
        )}

        <IOSSettingItem
          icon={<Globe className="h-4 w-4" />}
          iconBg="bg-emerald-400"
          title="云同步"
          subtitle="本地 ↔ VPS 双向同步"
          showChevron
          onClick={() => toggle('sync')}
        />
        {expanded === 'sync' && (
          <div className="bg-muted/60 px-3 py-3">
            <SyncPanel />
          </div>
        )}
      </IOSSettingGroup>

      {/* ============ 5. 关于 / 版本与更新 ============ */}
      {!hideAbout && (
        <>
          <div className="h-5" />
          <AboutSection />
        </>
      )}

      {/* 删除站子确认：站子里存着 API Key，一步就删太容易误触 */}
      <Dialog open={!!confirmDel} onOpenChange={(v) => !v && setConfirmDel(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除「{confirmDel?.name}」？</DialogTitle>
            <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
              站子里存的 Base URL 与 API Key 会一起删掉，删了得重新填。其他站子不受影响。
            </p>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDel(null)}>
              取消
            </Button>
            <Button variant="destructive" onClick={() => void (confirmDel && doRemoveStation(confirmDel))}>
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Operit 式：拉取到的模型放在弹窗里勾选，不再往输入框里硬塞一长串 */}
      <Dialog open={!!modelPick} onOpenChange={(v) => !v && setModelPick(null)}>
        <DialogContent className="max-w-md" data-testid="model-pick-dialog">
          <DialogHeader>
            <DialogTitle>选择模型</DialogTitle>
          </DialogHeader>
          {modelPick && (
            <>
              <input
                value={modelPick.q}
                onChange={(e) => setModelPick((p) => (p ? { ...p, q: e.target.value } : p))}
                placeholder="搜索模型…"
                className={inputCls}
              />
              <div className="mt-2 max-h-[46vh] space-y-0.5 overflow-y-auto pr-1">
                {modelPick.models
                  .filter((m) => m.toLowerCase().includes(modelPick.q.trim().toLowerCase()))
                  .map((m) => (
                    <label
                      key={m}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] transition hover:bg-muted"
                    >
                      <input
                        type="checkbox"
                        checked={modelPick.selected.has(m)}
                        onChange={() =>
                          setModelPick((p) => {
                            if (!p) return p;
                            const s = new Set(p.selected);
                            if (s.has(m)) s.delete(m);
                            else s.add(m);
                            return { ...p, selected: s };
                          })
                        }
                        className="h-4 w-4 shrink-0 accent-primary"
                      />
                      <span className="min-w-0 truncate">{m}</span>
                    </label>
                  ))}
              </div>
              <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
                <span>已选 {modelPick.selected.size} 个</span>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      setModelPick((p) => {
                        if (!p) return p;
                        const q = p.q.trim().toLowerCase();
                        const vis = p.models.filter((m) => m.toLowerCase().includes(q));
                        return { ...p, selected: new Set([...p.selected, ...vis]) };
                      })
                    }
                  >
                    全选当前
                  </button>
                  <button
                    type="button"
                    onClick={() => setModelPick((p) => (p ? { ...p, selected: new Set() } : p))}
                  >
                    清空
                  </button>
                </div>
              </div>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setModelPick(null)}>
              取消
            </Button>
            <Button
              onClick={() => {
                if (!modelPick) return;
                setS('models', [...modelPick.selected].join(', '));
                setFetchModelsMsg(`已选择 ${modelPick.selected.size} 个模型`);
                setModelPick(null);
              }}
              disabled={!modelPick?.selected.size}
            >
              确定
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
