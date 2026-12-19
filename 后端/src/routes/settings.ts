import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { settings } from '../db/schema.js';
import { newId, now } from '../utils/id.js';
import { CHAT_STYLE_MODES, normalizeChatStyle, type ChatStyleMode } from '../persona/chatStyle.js';
/**
 * 设置（阶段 8）：现在只保留全局模型参数（temperature）。
 * 单套 API 配置（apiBaseUrl/apiKey/defaultModel）已迁到 stations.ts 的多站子体系；
 * 这里保留 getSettingValue/setSetting 供各路由复用（stations.ts 的 legacy 回退也会读这里）。
 */
const KEYS = {
  temperature: 'model.temperature',
  visionStationId: 'vision.stationId',
  visionModel: 'vision.model',
  visionBaseUrl: 'vision.baseUrl',
  visionApiKey: 'vision.apiKey',
  viaPhone: 'model.viaPhone',
  chatStyleMode: 'chat.styleMode',
  /**
   * 伴侣备注（2026-10-19）：用户在「资料」里填的备注，会作为聊天顶栏显示的名字。
   * 存在后端是因为 **AI 也要能改它**（`set_partner_remark` 工具）——localStorage 后端碰不到。
   * 未设置时返回 `null`（有意区别于空串：空串 = 用户主动清空，null = 从没设过）。
   */
  partnerRemark: 'profile.partnerRemark',
  /** 我的资料（名字/签名/简介/头像/封面）：跨设备同步，不能只放 localStorage */
  userProfile: 'profile.user',
  /** 来信已读 id：换设备后已拆过的信仍保持已读 */
  notesRead: 'notes.read',
  /**
   * 自动写入记忆总开关（M7，2026-12-19）：默认 true。
   * 只在 `POST /memories/extract` 开头读取 —— false 时直接返回 `{created:[],disabled:true}`，
   * 不调模型、不写记忆、不落 token_usage。手动新增/导入/开船/小剧场写记忆不受它影响。
   */
  autoMemory: 'memory.autoWrite',
} as const;

function getSetting(key: string): string | null {
  const row = db
    .select()
    .from(settings)
    .all()
    .find((s) => s.deletedAt == null && s.key === key);
  return row?.value ?? null;
}

export function getSettingValue<T>(key: string, fallback: T): T {
  const raw = getSetting(key);
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(key: string, value: unknown): void {
  const ts = now();
  const raw = JSON.stringify(value);
  const existing = db
    .select()
    .from(settings)
    .all()
    .find((s) => s.deletedAt == null && s.key === key);
  if (existing) {
    db.update(settings).set({ value: raw, updatedAt: ts }).where(eq(settings.id, existing.id)).run();
  } else {
    db.insert(settings).values({ id: newId(), key, value: raw, createdAt: ts, updatedAt: ts }).run();
  }
}

/**
 * 当前说话风格（`chat.styleMode`）。
 * 由 `buildSystemPrompt()` 每次拼提示词时现读 —— 用户在顶栏切完，**下一条消息立刻生效**，
 * 不需要重启后端，也不需要重开会话。
 */
export function getChatStyleMode(): ChatStyleMode {
  return normalizeChatStyle(getSettingValue<string | null>(KEYS.chatStyleMode, null));
}

/**
 * 自动提炼记忆开关（`memory.autoWrite`，缺省 / null 均视为 true）。
 * 供 `routes/memories.ts` 的 `POST /memories/extract` 在开头判断；PUT /settings 写入布尔值。
 */
export function getAutoMemoryEnabled(): boolean {
  return getSettingValue<boolean>(KEYS.autoMemory, true) !== false;
}

export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/settings', async () => ({
    temperature: getSettingValue<number>(KEYS.temperature, 0.7),
    visionStationId: getSettingValue<string | null>(KEYS.visionStationId, null),
    visionModel: getSettingValue<string | null>(KEYS.visionModel, null),
    visionBaseUrl: getSettingValue<string | null>(KEYS.visionBaseUrl, null),
    // Key 只回「有没有配」，原文不下发
    visionApiKeySet: !!getSettingValue<string | null>(KEYS.visionApiKey, null),
    viaPhone: getSettingValue<boolean>(KEYS.viaPhone, false),
    chatStyleMode: getChatStyleMode(),
    partnerRemark: getSettingValue<string | null>(KEYS.partnerRemark, null),
    userProfile: getSettingValue<Record<string, string> | null>(KEYS.userProfile, null),
    notesRead: getSettingValue<string[]>(KEYS.notesRead, []),
    autoMemory: getAutoMemoryEnabled(),
  }));

  app.put('/settings', async (req, reply) => {
    const body = (req.body ?? {}) as {
      temperature?: number;
      visionStationId?: string | null;
      visionModel?: string | null;
      visionBaseUrl?: string | null;
      visionApiKey?: string | null;
      viaPhone?: boolean;
      chatStyleMode?: string;
      partnerRemark?: string;
      userProfile?: { name?: string; signature?: string; description?: string; avatar?: string; cover?: string } | null;
      notesRead?: string[];
      autoMemory?: boolean;
    };
    // 显式校验：只认白名单里的值（兼容旧值 improv），避免前端传错把提示词切成空档
    if (
      body.chatStyleMode !== undefined &&
      !CHAT_STYLE_MODES.includes(body.chatStyleMode as ChatStyleMode) &&
      body.chatStyleMode !== 'improv'
    ) {
      reply.code(400).send({ message: `chatStyleMode 只能是 ${CHAT_STYLE_MODES.join(' / ')}` });
      return;
    }
    if (body.temperature !== undefined) setSetting(KEYS.temperature, body.temperature);
    if (body.visionStationId !== undefined) setSetting(KEYS.visionStationId, body.visionStationId ?? null);
    if (body.visionModel !== undefined) setSetting(KEYS.visionModel, body.visionModel?.trim() || null);
    if (body.visionBaseUrl !== undefined) setSetting(KEYS.visionBaseUrl, body.visionBaseUrl?.trim() || null);
    // Key 只在传了非空值时覆盖；空串视为「不改」，避免前端没填把已存的 key 清掉
    if (typeof body.visionApiKey === 'string' && body.visionApiKey.trim()) {
      setSetting(KEYS.visionApiKey, body.visionApiKey.trim());
    }
    if (body.visionApiKey === null) setSetting(KEYS.visionApiKey, null);
    if (body.viaPhone !== undefined) setSetting(KEYS.viaPhone, !!body.viaPhone);
    if (body.chatStyleMode !== undefined) setSetting(KEYS.chatStyleMode, normalizeChatStyle(body.chatStyleMode));
    // 备注：去首尾空格、限 12 字（顶栏放得下），允许用空串清空
    if (body.partnerRemark !== undefined) {
      setSetting(KEYS.partnerRemark, String(body.partnerRemark).trim().slice(0, 12));
    }
    if (body.userProfile !== undefined) {
      // null = 清空云端档案（测试/重置用）；正常保存传对象
      if (body.userProfile === null) {
        setSetting(KEYS.userProfile, null);
      } else {
      const p = body.userProfile ?? {};
      const clean = {
        name: String(p.name ?? '').trim().slice(0, 20),
        signature: String(p.signature ?? '').trim().slice(0, 60),
        description: String(p.description ?? '').trim().slice(0, 800),
        avatar: String(p.avatar ?? '').trim().slice(0, 500),
        cover: String(p.cover ?? '').trim().slice(0, 500),
      };
      setSetting(KEYS.userProfile, clean);
      }
    }
    if (body.notesRead !== undefined) {
      const ids = Array.isArray(body.notesRead)
        ? body.notesRead.filter((x): x is string => typeof x === 'string').slice(0, 1000)
        : [];
      setSetting(KEYS.notesRead, ids);
    }
    if (body.autoMemory !== undefined) setSetting(KEYS.autoMemory, !!body.autoMemory);
    return { ok: true };
  });
}
