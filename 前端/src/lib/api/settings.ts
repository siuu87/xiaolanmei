import { request } from './conversations';

/**
 * 说话风格档位（后端 `chat.styleMode`）。
 * - `improv`    即兴聊天：一行一句、多条气泡、口语化
 * - `immersive` 沉浸陪伴：整段连贯、只写台词、禁止括号旁白
 */
export type ChatStyleMode = 'improv' | 'immersive';

export interface AppSettingsDTO {
  temperature: number;
  /** 识图模型：主模型不会看图时，用它把图片转成文字（空 = 未配置） */
  visionStationId?: string | null;
  visionModel?: string | null;
  /** 识图模型可以单独填一套 Base URL / Key，不和聊天站子绑定 */
  visionBaseUrl?: string | null;
  /** 只告诉前端「有没有存 key」，原文不下发 */
  visionApiKeySet?: boolean;
  /** 模型请求走手机网络（服务器连不上 API 时用） */
  viaPhone?: boolean;
  /** 说话风格，缺省视作 `immersive` */
  chatStyleMode?: ChatStyleMode;
  /** 自动写入记忆：开 = 聊天/对戏里自动提炼并写入；缺省视作 true */
  autoMemory: boolean;
  /**
   * 伴侣备注（聊天顶栏显示的名字）。
   * `null` = 从没设过（前端保留本地值）；`''` = 用户主动清空。
   */
  partnerRemark?: string | null;
  /** 我的资料：名字/签名/简介/头像/封面，跨设备同步 */
  userProfile?: UserProfileCloud | null;
  /** 已拆过的来信 id */
  notesRead?: string[];
}

export interface UserProfileCloud {
  name?: string;
  signature?: string;
  description?: string;
  avatar?: string;
  cover?: string;
}

export interface AppSettingsInput {
  temperature?: number;
  visionStationId?: string | null;
  visionModel?: string | null;
  visionBaseUrl?: string | null;
  visionApiKey?: string | null;
  viaPhone?: boolean;
  chatStyleMode?: ChatStyleMode;
  autoMemory?: boolean;
  partnerRemark?: string;
  userProfile?: UserProfileCloud;
  notesRead?: string[];
}

export const getSettings = () => request<AppSettingsDTO>('/api/settings');

export const updateSettings = (input: AppSettingsInput) =>
  request<{ ok: true }>('/api/settings', { method: 'PUT', body: JSON.stringify(input) });
