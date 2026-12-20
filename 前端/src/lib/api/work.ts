import { request } from './conversations';

/**
 * M6 任务与产出 / 项目空间 API（契约见 .workbuddy/m-audit/m6-workbench-contract.md 第三、四节）。
 * 路由统一挂 `/api/work/*`；项目聚合接口复用 rag collections。
 */

export type WorkTaskStatus = 'running' | 'paused' | 'done' | 'cancelled' | 'failed';
export type WorkStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
export type ArtifactKind = 'doc' | 'table' | 'code' | 'html' | 'svg';

export interface WorkTaskStepDTO {
  id: string;
  idx: number;
  title: string;
  status: WorkStepStatus;
  detail: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface WorkTaskDTO {
  id: string;
  title: string;
  goal: string | null;
  status: WorkTaskStatus;
  summary: string | null;
  conversationId: string | null;
  projectId: string | null;
  createdAt: number;
  updatedAt: number;
  steps: WorkTaskStepDTO[];
  /** M10：任务类型，默认 task（旧任务/普通任务）；thread=后台工作线程，research=深度研究 */
  taskType?: WorkTaskType;
  /** M10：研究/线程任务整理出的来源（旧任务可能缺省，前端按空数组处理） */
  sources?: WorkTaskSource[];
}

// —— M10：E7 并行工作线程 / E10 研究多步任务 ——

export type WorkTaskType = 'task' | 'thread' | 'research';
export type WorkThreadMode = 'thread' | 'research';
export type WorkThreadStatus = 'running' | 'done' | 'error' | 'stopped';

export interface WorkTaskSource {
  url: string;
  title?: string;
}

export interface WorkThreadDTO {
  id: string;
  title: string;
  prompt: string;
  mode: WorkThreadMode;
  status: WorkThreadStatus;
  taskId: string;
  artifactId: string | null;
  summary: string | null;
  sources: WorkTaskSource[];
  conversationId: string | null;
  error: string | null;
  unread: boolean;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

/** 读取线程详情：线程 + 关联任务（步骤/状态）+ 关联产出物元信息 */
export interface WorkThreadDetail {
  thread: WorkThreadDTO;
  task: WorkTaskDTO | null;
  artifact: ArtifactMeta | null;
}

export interface CreateWorkThreadInput {
  prompt: string;
  title?: string;
  mode?: WorkThreadMode;
  conversationId?: string;
}

/** 产出物元信息（列表/抽屉列表用，不含正文） */
export interface ArtifactMeta {
  id: string;
  title: string;
  kind: ArtifactKind;
  lang: string | null;
  version: number;
  conversationId: string | null;
  taskId: string | null;
  projectId: string | null;
  source: 'ai' | 'manual';
  createdAt: number;
  updatedAt: number;
  contentLength: number;
}

export interface ArtifactVersionMeta {
  version: number;
  note: string | null;
  createdAt: number;
  contentLength: number;
}

export interface ArtifactDetail extends ArtifactMeta {
  content: string;
  versions: ArtifactVersionMeta[];
}

export interface ProjectDTO {
  id: string;
  name: string;
  description: string | null;
  instructions: string;
  color: string | null;
  embeddingModel: string | null;
  documentCount: number;
  conversationCount: number;
  artifactCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectConversationDTO {
  id: string;
  title: string;
  updatedAt: number;
}

export interface ProjectDetailDTO extends ProjectDTO {
  conversations: ProjectConversationDTO[];
  artifacts: ArtifactMeta[];
}

/** kind 中文标签（列表/产出物卡片共用） */
export const ARTIFACT_KIND_LABEL: Record<ArtifactKind, string> = {
  doc: '文稿',
  table: '表格',
  code: '代码',
  html: '网页',
  svg: '图',
};

export const artifactKindLabel = (kind: string | null | undefined): string =>
  ARTIFACT_KIND_LABEL[(kind ?? 'doc') as ArtifactKind] ?? '文稿';

const CODE_EXT: Record<string, string> = {
  js: 'js',
  javascript: 'js',
  mjs: 'mjs',
  cjs: 'cjs',
  jsx: 'jsx',
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  py: 'py',
  python: 'py',
  json: 'json',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  sql: 'sql',
  sh: 'sh',
  bash: 'sh',
  shell: 'sh',
  zsh: 'sh',
  ps1: 'ps1',
  yaml: 'yaml',
  yml: 'yaml',
  xml: 'xml',
  md: 'md',
  markdown: 'md',
  java: 'java',
  kt: 'kt',
  kotlin: 'kt',
  go: 'go',
  rust: 'rs',
  rs: 'rs',
  c: 'c',
  h: 'h',
  cpp: 'cpp',
  'c++': 'cpp',
  cs: 'cs',
  php: 'php',
  rb: 'rb',
  ruby: 'rb',
  swift: 'swift',
  dart: 'dart',
  vue: 'vue',
  svelte: 'svelte',
  toml: 'toml',
};

/** 导出扩展名：doc→md、table→csv、code→按 lang（默认 txt）、html→html、svg→svg */
export const artifactExportExt = (kind: ArtifactKind | string, lang?: string | null): string => {
  switch (kind) {
    case 'doc':
      return 'md';
    case 'table':
      return 'csv';
    case 'html':
      return 'html';
    case 'svg':
      return 'svg';
    case 'code':
      return CODE_EXT[(lang ?? '').trim().toLowerCase()] ?? 'txt';
    default:
      return 'txt';
  }
};

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 统一时间格式：MM-DD HH:mm（任务/版本/对话列表共用；无效值显示 —） */
export const formatWorkTime = (ts: number | null | undefined): string => {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

const qs = (params: Record<string, string | number | undefined | null>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
};

// —— 任务 ——

export const getWorkTasks = (params?: {
  conversationId?: string;
  projectId?: string;
  status?: WorkTaskStatus;
  limit?: number;
}) =>
  request<{ items: WorkTaskDTO[] }>(
    `/api/work/tasks${qs({
      conversationId: params?.conversationId,
      projectId: params?.projectId,
      status: params?.status,
      limit: params?.limit,
    })}`,
  );

export const createWorkTask = (input: {
  title: string;
  goal?: string;
  steps?: string[];
  conversationId?: string;
  projectId?: string;
}) =>
  request<WorkTaskDTO>('/api/work/tasks', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const patchWorkTask = (
  id: string,
  patch: {
    title?: string;
    goal?: string;
    summary?: string;
    status?: 'running' | 'paused' | 'done' | 'cancelled';
  },
) =>
  request<WorkTaskDTO>(`/api/work/tasks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const retryWorkTask = (id: string) =>
  request<WorkTaskDTO>(`/api/work/tasks/${id}/retry`, { method: 'POST' });

/**
 * M10：改计划。只替换 pending 步骤（保留 running/done/failed/skipped 历史），
 * 后端返回 `{ task }`，这里解包成 WorkTaskDTO 供 TaskCard/WorkbenchPage 使用。
 */
export const replanWorkTask = async (id: string, steps: string[]): Promise<WorkTaskDTO> => {
  const res = await request<{ task?: WorkTaskDTO } & Partial<WorkTaskDTO>>(
    `/api/work/tasks/${id}/plan`,
    { method: 'PUT', body: JSON.stringify({ steps }) },
  );
  // 契约：200 { task }；兼容后端直接返回 task 的情况
  return (res && 'task' in res && res.task ? res.task : (res as WorkTaskDTO)) as WorkTaskDTO;
};

export const deleteWorkTask = (id: string) =>
  request<{ ok: true }>(`/api/work/tasks/${id}`, { method: 'DELETE' });

// —— M10：工作线程 / 深度研究 ——

/** 工作线程列表（按 createdAt 降序；`limit` 默认 30，后端夹 1..100；不含软删） */
export const getWorkThreads = (limit = 30) =>
  request<{ threads: WorkThreadDTO[] }>(`/api/work/threads${qs({ limit })}`);

/** 线程详情：线程 + 关联任务（步骤/状态）+ 产出物元信息（工作台「线程」面板展开详情用） */
export const getWorkThreadDetail = (id: string) =>
  request<WorkThreadDetail>(`/api/work/threads/${id}`);

export const createWorkThread = (input: CreateWorkThreadInput) =>
  request<{ thread: WorkThreadDTO; task: WorkTaskDTO }>('/api/work/threads', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const stopWorkThread = (id: string) =>
  request<{ thread: WorkThreadDTO }>(`/api/work/threads/${id}/stop`, { method: 'POST' });

export const readWorkThread = (id: string) =>
  request<{ thread: WorkThreadDTO }>(`/api/work/threads/${id}/read`, { method: 'POST' });

export const deleteWorkThread = (id: string) =>
  request<{ ok: true }>(`/api/work/threads/${id}`, { method: 'DELETE' });

// —— 产出物 ——

export const getWorkArtifacts = (params?: {
  conversationId?: string;
  projectId?: string;
  taskId?: string;
  limit?: number;
}) =>
  request<{ items: ArtifactMeta[] }>(
    `/api/work/artifacts${qs({
      conversationId: params?.conversationId,
      projectId: params?.projectId,
      taskId: params?.taskId,
      limit: params?.limit,
    })}`,
  );

export const getWorkArtifact = (id: string) => request<ArtifactDetail>(`/api/work/artifacts/${id}`);

export const createWorkArtifact = (input: {
  title: string;
  kind?: ArtifactKind;
  lang?: string;
  content: string;
  taskId?: string;
  projectId?: string;
  conversationId?: string;
  source?: 'ai' | 'manual';
}) =>
  request<ArtifactDetail>('/api/work/artifacts', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const patchWorkArtifact = (
  id: string,
  patch: { title?: string; content?: string; kind?: ArtifactKind; lang?: string },
) =>
  request<ArtifactDetail>(`/api/work/artifacts/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const rollbackWorkArtifact = (id: string, version: number) =>
  request<ArtifactDetail>(`/api/work/artifacts/${id}/rollback`, {
    method: 'POST',
    body: JSON.stringify({ version }),
  });

/** M8：收进生活 = 笔记（默认）/ 待办 / 灵感库（wish），目标缺省 note 保持旧行为 */
export type ArtifactLifeTarget = 'note' | 'todo' | 'wish';

export const artifactToLife = (id: string, target: ArtifactLifeTarget = 'note') =>
  request<{ type: ArtifactLifeTarget; id: string; title: string }>(`/api/work/artifacts/${id}/to-life`, {
    method: 'POST',
    body: JSON.stringify({ target }),
  });

export const deleteWorkArtifact = (id: string) =>
  request<{ ok: true }>(`/api/work/artifacts/${id}`, { method: 'DELETE' });

// —— 项目空间 ——

export const getWorkProjects = () => request<{ items: ProjectDTO[] }>('/api/work/projects');

export const getWorkProject = (id: string) => request<ProjectDetailDTO>(`/api/work/projects/${id}`);
