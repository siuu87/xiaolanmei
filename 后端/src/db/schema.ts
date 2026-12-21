import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core';

/**
 * 数据表定义（Drizzle 类型安全层）。
 *
 * 同步就绪约定（所有表通用）：
 *   - id: nanoid 文本主键（全局唯一，跨端不冲突）
 *   - created_at / updated_at: 毫秒时间戳（整数）
 *   - deleted_at: 软删除墓碑（可空，删除时打标，便于同步传播删除）
 *   冲突裁决：按 updated_at last-write-wins。
 *
 * 注意：阶段 0 用 client.ts 里的 SQL 直接建表（见 initDatabase），
 * 此 schema 是类型安全查询的「单一事实来源」，后续用 drizzle-kit 迁移替代手写 SQL。
 */

export const conversations = sqliteTable('conversations', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  model: text('model'),
  systemPromptOverride: text('system_prompt_override'),
  /** M6（2026-12-19）：当前关联项目 = 活跃的 rag collection id（可空） */
  projectId: text('project_id'),
  activeMessageId: text('active_message_id'),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id').notNull(),
  role: text('role').notNull(), // user | assistant | system | tool
  content: text('content').notNull(),
  parentId: text('parent_id'), // 树形分支：指向上一跳
  model: text('model'),
  status: text('status').notNull().default('done'), // pending | streaming | done | error | aborted
  tokenInput: integer('token_input'),
  tokenOutput: integer('token_output'),
  meta: text('meta'), // JSON：附件引用、tool calls 等
  clientId: text('client_id'), // M1：前端乐观消息幂等键（同会话内唯一，可空）
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

export const attachments = sqliteTable('attachments', {
  id: text('id').primaryKey(),
  messageId: text('message_id').notNull(),
  type: text('type').notNull(), // image | file
  name: text('name'),
  mime: text('mime'),
  path: text('path'), // 相对后端 data/uploads 的路径
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

export const prompts = sqliteTable('prompts', {
  id: text('id').primaryKey(),
  type: text('type').notNull(), // global | model
  model: text('model'), // 仅 type=model 时用
  name: text('name').notNull(),
  content: text('content').notNull(),
  variables: text('variables'), // JSON
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 世界书条目（「他的资料 → 世界书」里的可增删列表）。
 *
 * 原全局「世界书」就在这里：世界设定与说话方式都写成条目，
 * 由 `buildSystemPrompt()` 按 `position` 插进五模块拼成的角色设定正文里（前 / 中 / 后）。
 *
 * `module` 是**展示分组**：把条目归到不同模块（如「背景设定」「说话方式」），
 * 只影响资料页里怎么归组展示，不影响注入顺序（注入仍按 position + sortOrder）。
 */
export const styleRules = sqliteTable('style_rules', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  content: text('content').notNull(),
  position: text('position').notNull().default('after'), // before | middle | after
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  module: text('module').notNull().default(''), // 展示分组，空 = 默认分组
  /** 触发关键词（逗号/换行分隔）；空 = 每次都注入（兼容旧条目） */
  keys: text('keys').notNull().default(''),
  /** 常驻：不看关键词，每次都注入 */
  constant: integer('constant', { mode: 'boolean' }).notNull().default(false),
  /** 关键词区分大小写 */
  caseSensitive: integer('case_sensitive', { mode: 'boolean' }).notNull().default(false),
  /** 关键词扫描最近 N 条消息，默认 6 */
  scanDepth: integer('scan_depth').notNull().default(6),
  /**
   * 注入位置（R9，2026-12-21，小手机/ST 式 @深度）：
   * - `prompt`：拼进 system prompt（沿用 position 的 before/middle/after）
   * - `depth`：不拼 system，按 depth 插入会话消息（聊天记录中 @深度）
   */
  injectAt: text('inject_at').notNull().default('prompt'), // prompt | depth
  /** 深度：0 = 最后一条之后；1 = 最后一条之前；N = 倒数第 N 条之前（0–20） */
  depth: integer('depth').notNull().default(4),
  /** 深度注入消息的角色：system | user | assistant */
  depthRole: text('depth_role').notNull().default('system'),
  /** 优先级（越大越先；用于 depth 条目的排序与预算挑选） */
  priority: integer('priority').notNull().default(100),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

export const memories = sqliteTable('memories', {
  id: text('id').primaryKey(),
  category: text('category').notNull(), // fact | event | relation
  content: text('content').notNull(),
  source: text('source').notNull().default('manual'), // manual | model
  relatedEntity: text('related_entity'),
  importance: integer('importance').notNull().default(0),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

export const summaries = sqliteTable('summaries', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id').notNull(),
  fromMessageId: text('from_message_id'),
  toMessageId: text('to_message_id'),
  content: text('content').notNull(),
  model: text('model'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

export const tokenUsage = sqliteTable('token_usage', {
  id: text('id').primaryKey(),
  timestamp: integer('timestamp').notNull(),
  conversationId: text('conversation_id'),
  messageId: text('message_id'),
  featureType: text('feature_type').notNull(), // chat | summary | memory | mcp | agent
  model: text('model'),
  stationId: text('station_id'),
  tokenInput: integer('token_input').notNull().default(0),
  tokenOutput: integer('token_output').notNull().default(0),
  tokenTotal: integer('token_total').notNull().default(0),
  estimatedCost: real('estimated_cost'),
  latencyMs: integer('latency_ms'),
  status: text('status').notNull().default('success'), // success | error | aborted
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

export const syncState = sqliteTable('sync_state', {
  id: text('id').primaryKey(),
  nodeId: text('node_id').notNull().unique(), // local | vps
  lastPullCursor: integer('last_pull_cursor'),
  lastPushCursor: integer('last_push_cursor'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

export const settings = sqliteTable('settings', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  value: text('value'), // JSON
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** API 站子（供应商）：每个站子 = 名称 + Base URL + Key + 自己的模型列表。Key 仅存本端，不同步。 */
export const stations = sqliteTable('stations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  baseUrl: text('base_url').notNull(),
  apiKey: text('api_key'), // 仅存后端，绝不下发
  models: text('models').notNull(), // JSON：模型名数组
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** MCP 服务器（阶段 9）：统一插件机制，第三方能力都通过 MCP 接入 */
export const mcpServers = sqliteTable('mcp_servers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type').notNull(), // stdio | sse | http
  config: text('config'), // JSON：command/args/env（stdio）或 url/headers（sse/http）
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  permissions: text('permissions'), // JSON：该服务器工具的允许/拒绝规则
  status: text('status'), // unknown | ok | error
  lastError: text('last_error'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 统一工具调用记录（阶段 9，MCP 与内置工具共用） */
export const toolCalls = sqliteTable('tool_calls', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(), // builtin | mcp
  serverId: text('server_id'),
  toolName: text('tool_name').notNull(),
  arguments: text('arguments'), // JSON
  result: text('result'), // 文本 / JSON
  status: text('status').notNull().default('success'), // success | error | denied
  latencyMs: integer('latency_ms'),
  conversationId: text('conversation_id'),
  agentTaskId: text('agent_task_id'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 智能编程任务（阶段 10）：Agent 循环的一次任务 */
export const agentTasks = sqliteTable('agent_tasks', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  status: text('status').notNull().default('running'), // running | done | error | stopped
  prompt: text('prompt').notNull(),
  workspacePath: text('workspace_path'), // 默认 d:\小蓝莓
  plan: text('plan'), // JSON：模型输出的规划步骤
  conversationId: text('conversation_id'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 日记本（2026-11-11 Paper 式改版）：一本 = 一个封面，可建多本。kind = me 我的日记 | partner TA的日记（情侣本 2026-11-16 取消） */
export const diaryBooks = sqliteTable('diary_books', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('me'), // me | partner（历史数据里可能还有 couple，已在 client.ts 里软删）
  cover: text('cover').notNull().default('#7c5cff'), // 封面主色
  /** 封皮换成图片时的图 URL（/api/files/xxx）；空串 = 纯色封皮 */
  coverImage: text('cover_image').notNull().default(''),
  /** 0/1：是否上锁（只是本机仪式感，不做加密；密码用于前端校验） */
  locked: integer('locked').notNull().default(0),
  /** 4 位数字密码；空串 = 还没设过密码 */
  lockCode: text('lock_code').notNull().default(''),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 日记（阶段 7 收尾）：情侣双方各自的日记，date 为 YYYY-MM-DD；bookId 归属日记本（空则归「我的日记」） */
export const diaries = sqliteTable('diaries', {
  id: text('id').primaryKey(),
  date: text('date').notNull(),
  author: text('author').notNull(), // me | partner
  content: text('content').notNull(),
  bookId: text('book_id').notNull().default(''),
  /** 这一页的图片（JSON 字符串数组，元素是 /api/files/xxx）；2026-11-13 起一页可图文混排 */
  images: text('images').notNull().default('[]'),
  /** 记录时刻 HH:mm（2026-11-14 D·LOG 式流水账：一天可以有多条「时刻」） */
  time: text('time').notNull().default(''),
  /** 当天心情 emoji（😊 😌 😔 …）；空 = 没选 */
  mood: text('mood').notNull().default(''),
  /** 标签（JSON 字符串数组，如 ["咖啡","散步"]） */
  tags: text('tags').notNull().default('[]'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 小纸条（2026-11-13）：夹在「TA 的日记」某一页上的便条。
 * 我写不了 TA 的日记，只能留一张纸条 —— date 对应夹在哪一页，color 是纸条底色。
 */
export const diarySlips = sqliteTable('diary_slips', {
  id: text('id').primaryKey(),
  bookId: text('book_id').notNull().default(''),
  date: text('date').notNull(), // 夹在哪一页（YYYY-MM-DD）
  content: text('content').notNull(),
  color: text('color').notNull().default('#f6efd9'),
  /** me = 我夹的 / ta = TA 自己塞进来的（2026-11-16 双向字条） */
  author: text('author').notNull().default('me'),
  /**
   * 贴在纸上的位置（2026-11-16 纸条也能随便摆）：
   * 相对纸页的 0~1 比例，跟贴纸同一套坐标（换屏幕尺寸不跑位）。
   * 可空 —— 老数据没摆过，前端按「这一页第几张」给个错开的默认落点。
   */
  x: real('x'),
  y: real('y'),
  /**
   * 什么时候才让这张条出现（2026-11-16「他的条不会马上来」）：
   * TA 塞的条写库时把时间定在未来，到点之前读接口一律不下发 ——
   * 所以他可能是半天后才回你、两天后才翻到这一页，不是秒回。
   * 空 = 立刻可见（我自己夹的条都是空）。
   */
  revealAt: integer('reveal_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 日记贴纸（2026-11-15）：贴在某一页上的表情包 / 小图标，像手账贴纸。
 *
 * - `src` 存的是**表情包 key**（内置贴图的 emoji 字符，或自定义表情包的 /api/files/xxx 地址），
 *   渲染时走 `resolveSticker()`，跟聊天里那套表情包完全共用一份素材；
 * - `x` / `y` 是相对纸页的 0~1 比例（换屏幕尺寸也不会跑位），`scale` / `rot` 是缩放和角度；
 * - 只属于「这一本 · 这一天」，跟具体某条时刻无关 —— 贴纸是贴在纸上的，不是记在某一句话里的。
 */
export const diaryStickers = sqliteTable('diary_stickers', {
  id: text('id').primaryKey(),
  bookId: text('book_id').notNull().default(''),
  date: text('date').notNull(), // 贴在哪一页（YYYY-MM-DD）
  src: text('src').notNull(),
  x: real('x').notNull().default(0.5),
  y: real('y').notNull().default(0.5),
  scale: real('scale').notNull().default(1),
  rot: real('rot').notNull().default(0),
  z: integer('z').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 单页锁（2026-11-15）：只锁「某一本 · 某一天」这一页，不影响整本。
 *
 * - `code` 是 4 位数字密码，**只在校验时用，GET 不下发**；
 * - `knocks` 是「敲门」次数：每敲一下 TA 那边收到一条提醒，敲够了（3 下）TA 会来替她打开
 *   （软删这一行 + `opened_by = 'ta'`），打开后这页就露出来了；
 * - 同一本同一天只留一行，重新上锁会覆盖密码并把 `knocks` 归零。
 */
export const diaryPageLocks = sqliteTable('diary_page_locks', {
  id: text('id').primaryKey(),
  bookId: text('book_id').notNull().default(''),
  date: text('date').notNull(),
  code: text('code').notNull(),
  knocks: integer('knocks').notNull().default(0),
  lastKnockAt: integer('last_knock_at'),
  /** 猜不出密码就硬撬进来的时刻（有值 = 这一页被闯过，TA 会发现） */
  sneakedAt: integer('sneaked_at'),
  /** TA 发现我潜入留字条的时刻 */
  discoveredAt: integer('discovered_at'),
  /** ta = TA 来开的 / me = 自己输密码开的 */
  openedBy: text('opened_by'),
  openedAt: integer('opened_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 待办（阶段 7 收尾）：repeat 为 none/daily/weekly/monthly；重复待办用 done_on 记最近完成日 */
export const todos = sqliteTable('todos', {
  id: text('id').primaryKey(),
  text: text('text').notNull(),
  note: text('note'),
  date: text('date'),
  repeat: text('repeat').notNull().default('none'),
  done: integer('done', { mode: 'boolean' }).notNull().default(false),
  doneOn: text('done_on'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 生活记录（Kitory 式记录层）：一张表装下「此刻 / 账本 / 习惯 / 目标 / 专注 / 健康」。
 *
 * 这些记录字段重合度高（标题、备注、日期、金额、分类、状态、附加信息），
 * 拆成五张表会让时间线和统计到处 union；用 `kind` 区分，meta 放各自的扩展字段。
 * 之后如果某一类复杂到需要独立索引，再拆表也不迟。
 */
export const lifeRecords = sqliteTable('life_records', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(), // quick | ledger | habit | habit_log | goal | focus | health | todo
  title: text('title').notNull().default(''),
  note: text('note').notNull().default(''),
  date: text('date').notNull(), // YYYY-MM-DD
  time: text('time').notNull().default(''), // HH:mm
  amount: real('amount'), // 金额 / 分钟 / 公里
  category: text('category').notNull().default(''),
  status: text('status').notNull().default(''), // active/done/income/expense
  meta: text('meta').notNull().default('{}'), // JSON：images / unit / repeat / progress ...
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 礼物盒（2026-10-22 新增）：哥哥送来的礼物，拆开前是封着的盒子，拆开后变成纪念架上的摆件。
 * - giftType：flower（花束）/ object（SVG 小摆件）/ easter（彩蛋）/ keepsake（纪念品工坊）
 *   （2026-11-17：letter/whisper 退役——信去信盒、悄悄话去日记，旧数据迁移成 object；
 *    2026-11-18：sticker 退役——用户「不要表情」，旧数据迁移成 easter）
 * - isOpened：是否已拆
 */
export const gifts = sqliteTable('gifts', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  content: text('content').notNull().default(''),
  giftType: text('gift_type').notNull().default('flower'),
  /** 附加数据（JSON 字符串）：花束礼物存花材/包装/丝带/卡片选择 */
  meta: text('meta'),
  isOpened: integer('is_opened', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 灵感与待办池（Inbox & Todo 统一模块 / plugin_wishlist）。
 *
 * 2026-10-18 重构：原三态 `kind`（idea/wish/todo）+ `done` 收敛为二态统一模型：
 * - `isTodo`  false = 灵感（Inbox）｜true = 待办任务（Todo）
 * - `completed` 完成状态，`completedAt` 记完成时刻（未完成为 null）
 * - `sortOrder` 手动排序，越小越靠前
 *
 * `kind` / `done` 降级为**遗留列**：只用于旧库一次性回填，业务代码不再读写。
 */
export const pluginWishlist = sqliteTable('plugin_wishlist', {
  id: text('id').primaryKey(),
  content: text('content').notNull(),
  isTodo: integer('is_todo', { mode: 'boolean' }).notNull().default(false),
  completed: integer('completed', { mode: 'boolean' }).notNull().default(false),
  completedAt: integer('completed_at'),
  sortOrder: integer('sort_order').notNull().default(0),
  /**
   * 2026-11-13「灵感夹子」：条目归属的夹子 id，空串 = 未归档。
   * 夹子本身在 `wish_folders` 表；刻意存 id 而不是名字，改夹子名时不用扫条目。
   */
  folderId: text('folder_id').notNull().default(''),
  /**
   * 2026-11-14 flomoplus 式改版：标签用逗号分隔存在一条里（和 `wish_clips.tags` 同一种存法）。
   * 灵感库不再有「夹子」这个层级，原来的夹子名在迁移时写进这里（见 client.ts）。
   */
  tags: text('tags').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 灵感夹子（wish_folders）：给「灵感待办池」做文件夹。
 *
 * 一场对话里冒出来的灵感会越堆越多，一条条平铺就找不着了 —— 所以按夹子分堆，
 * 再配一个搜索框。夹子可以空着（新建了还没往里扔东西），所以必须单独成表，
 * 不能像标签那样从条目里 distinct 出来。
 */
export const wishFolders = sqliteTable('wish_folders', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 剪藏（wish_clips）：从外面捡回来的东西 —— 小红书笔记、GitHub 仓库、B 站视频、网页文章。
 *
 * 和 `plugin_wishlist` 分开成表，因为两者的字段差太多：
 * 灵感是「一句话」，剪藏是「一个网页」—— 要存来源、作者、封面、正文、原文链接。
 * 硬塞进一张表会让两边都长出一堆永远为空的列。
 *
 * `content` 存正文（GitHub README / 书签抓下来的笔记正文 / 网页抽出来的段落），
 * 可能很长，所以是 TEXT 不设上限。
 */
export const wishClips = sqliteTable('wish_clips', {
  id: text('id').primaryKey(),
  /** 原文链接（已经去掉分享文案里的追踪参数） */
  url: text('url').notNull(),
  title: text('title').notNull().default(''),
  author: text('author').notNull().default(''),
  /** xiaohongshu | github | bilibili | wechat | zhihu | web */
  platform: text('platform').notNull().default('web'),
  /** 封面图地址；抓不到就是空串，前端画平台色块兜底 */
  cover: text('cover').notNull().default(''),
  /** 摘要：列表上显示那一两行 */
  excerpt: text('excerpt').notNull().default(''),
  /** 正文 */
  content: text('content').notNull().default(''),
  /** 我自己的批注 —— 跟原文分开存，改的时候不会动到原文 */
  note: text('note').notNull().default(''),
  /** 标签，逗号分隔（剪藏量还没大到要建表） */
  tags: text('tags').notNull().default(''),
  /** 归到哪个夹子，空串 = 未归档。跟灵感共用一套夹子 */
  folderId: text('folder_id').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * ⚠️ 库里还有 `kind` / `done` 两列（旧三态模型的遗留列），但**故意不声明在 drizzle schema 里**。
 *
 * 原因：drizzle 生成 INSERT 时会为「已声明但未提供」的列显式写 NULL；真库的
 * `kind` 是 `NOT NULL DEFAULT 'idea'`，一旦声明就会被写成 NULL → NOT NULL 约束报错。
 * 不声明 → drizzle 完全不碰这两列，插入时由 SQLite 套用自己的 DEFAULT，相安无事。
 * 它们只由 client.ts 里的一次性回填 SQL 读取，业务代码一律不读写。
 */

/** 纪念日（阶段 7 收尾）：repeat 为 none/year/month/day */
export const memorials = sqliteTable('memorials', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  date: text('date').notNull(),
  repeat: text('repeat').notNull().default('none'),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 心动收藏（2026-11-18 三十四改，参考小红书「Nid douillet」的 Feel 页）：
 * 聊天里长按消息「收进心动」存下来的句子，/moments 页按日期分组翻。
 * tag 预留情绪标签位（sweet / warm 那类），暂不透出 UI，先留空。
 */
export const moments = sqliteTable('moments', {
  id: text('id').primaryKey(),
  content: text('content').notNull(),
  tag: text('tag').notNull().default(''),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 小任务（2026-11-18 三十五改，参考小红书「Nid douillet」的灵动岛指令卡）：
 * TA 在聊天里下达的限时任务——「十分钟内回来哦」这种。AI 走 assign_task 工具落库，
 * 前端聊天页顶部灵动岛浮条 + 消息流里的任务卡两处展示。status：
 * pending 待完成 / done 已完成 / cancelled 已取消；过期不做状态机，前端按 dueAt 自己判「迟到了」。
 */
export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  note: text('note').notNull().default(''),
  dueAt: integer('due_at').notNull(),
  status: text('status').notNull().default('pending'),
  completedAt: integer('completed_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 灵感便签 / 深夜来信（阶段 7 收尾）：AI 每日一签，created_at 即生成时间戳(ms)。
 *
 * `letterTheme` = 信封主题（`default` 极简素雅 | `memorial` 纪念日 | `night` 深色磨砂星空），
 * 前端信箱按它渲染不同样式的信封与拆信视觉。
 * ⚠️ 必须带 `.default('default')`：drizzle 对「已声明但未提供」的列会显式写 NULL，
 * 没有默认值就会撞 NOT NULL（见 MEMORY.md 硬规则 §10）。
 */
export const notes = sqliteTable('notes', {
  id: text('id').primaryKey(),
  content: text('content').notNull(),
  letterTheme: text('letter_theme').notNull().default('default'),
  /**
   * 信封包装：`纸色:封口件:压纹`，如 `sage:sprig:dot`（见 mailScheduler `pickLetterLook`）。
   * 空串 = 这道信没挑过包装，前端按 `letterTheme` 兜底成「火漆 + 光纸」。
   * 必须带 `.default('')`，理由同 `letterTheme`（drizzle 会显式写 NULL）。
   */
  letterLook: text('letter_look').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 经期记录（阶段 7 收尾）：days/symptoms 存 JSON，整体替换式同步 */
export const periodRecords = sqliteTable('period_records', {
  id: text('id').primaryKey(),
  days: text('days').notNull(), // JSON：升序 ISO 日期数组
  symptoms: text('symptoms').notNull(), // JSON：{ [ISO]: { cramps, discomfort, mood? } }
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 每日心情（阶段 P2 数据单源化）：id 即日期 key（非补零 YYYY-M-D，与前端 moodStore 的 dateKeyOf 一致）；me/ai 为两人当天心情，可空 */
export const moods = sqliteTable('moods', {
  id: text('id').primaryKey(),
  me: text('me'),
  ai: text('ai'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 追剧片单（阶段 P2 数据单源化）：一级分类 × 二级状态；poster 可能是 data URL。
 *  M3（2026-12-17）：url = 可播放直链（http/https，找片/片单点播用；旧数据为 NULL）。 */
export const watchItems = sqliteTable('watch_items', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  category: text('category').notNull(), // movie 影视 | anime 动漫 | show 演出
  status: text('status').notNull().default('planned'), // planned 准备看的 | watched 看完的
  poster: text('poster'),
  note: text('note'),
  url: text('url'), // M3：可播放直链（http(s)），旧数据/无片源为 NULL
  source: text('source').notNull().default('manual'), // manual | ai
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * TA 陪看（M3 观影可用化，2026-12-17）：一场一起看 = 一个 session_key
 * （`watch-${itemId || title}-${YYYY-MM-DD}`），开场白 / 聊天 / 短评都落这里。
 * kind: open 开场白 | chat 聊天 | review 看完短评；role: user（TA）| assistant（白起）。
 * time_sec 记录说这句话时视频进度（秒），短评固定 0。
 */
export const watchCompanionMessages = sqliteTable('watch_companion_messages', {
  id: text('id').primaryKey(),
  sessionKey: text('session_key').notNull(),
  title: text('title').notNull().default(''),
  itemId: text('item_id'),
  timeSec: real('time_sec').notNull().default(0),
  role: text('role').notNull(), // user | assistant
  content: text('content').notNull(),
  kind: text('kind').notNull().default('chat'), // open | chat | review
  createdAt: integer('created_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 酒馆小手机 · 联系人（阶段 P2 数据单源化）：character_id 指向角色卡 */
export const phoneContacts = sqliteTable('phone_contacts', {
  id: text('id').primaryKey(),
  name: text('name').notNull().default(''),
  avatar: text('avatar'),
  characterId: text('character_id').notNull().default(''),
  signature: text('signature').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 酒馆小手机 · 会话（单聊/群聊统一模型；member_ids/messages 存 JSON） */
export const phoneSessions = sqliteTable('phone_sessions', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull().default('single'), // single | group
  targetId: text('target_id').notNull().default(''),
  title: text('title').notNull().default(''),
  avatar: text('avatar'),
  memberIds: text('member_ids').notNull().default('[]'), // JSON: string[]
  mode: text('mode').notNull().default('online'), // online | offline
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  unread: integer('unread').notNull().default(0),
  lastActiveAt: integer('last_active_at').notNull().default(0),
  messages: text('messages').notNull().default('[]'), // JSON: ChatMessage[]
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 酒馆小手机 · 朋友圈动态（images/likes/comments 存 JSON） */
export const phoneMoments = sqliteTable('phone_moments', {
  id: text('id').primaryKey(),
  authorName: text('author_name').notNull().default(''),
  authorAvatar: text('author_avatar'),
  content: text('content').notNull().default(''),
  images: text('images').notNull().default('[]'), // JSON
  likes: text('likes').notNull().default('[]'), // JSON: string[]
  comments: text('comments').notNull().default('[]'), // JSON
  mine: integer('mine', { mode: 'boolean' }).notNull().default(false),
  location: text('location'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 课程表（阶段 7 收尾）：单人课表，WakeUp 风格。day 1=周一…7=周日；节次+周次（时间不固定）；parity all/odd/even */
export const courses = sqliteTable('courses', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  teacher: text('teacher'),
  location: text('location'),
  day: integer('day').notNull(), // 1=周一 ... 7=周日
  startPeriod: integer('start_period').notNull(), // 起始节次（1 起）
  endPeriod: integer('end_period').notNull(), // 结束节次（含）
  startWeek: integer('start_week').notNull(), // 起始周
  endWeek: integer('end_week').notNull(), // 结束周
  parity: text('parity').notNull().default('all'), // all | odd | even
  color: text('color').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 课程表配置（单行 id='default'）：总周数 + 每节课上下课时间（period_times 存 JSON） */
export const timetableConfig = sqliteTable('timetable_config', {
  id: text('id').primaryKey(),
  totalWeeks: integer('total_weeks').notNull().default(20),
  periodTimes: text('period_times').notNull(), // JSON: [{ start, end } x 12]
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 表情包分类（2026-10-18）：设置页里可以建多个分类，把表情包分门别类归拢。
 * 固定有一条 `id='default'` 的「默认」分类（client.ts 里幂等插入），
 * 不允许删除 —— 老数据与「没选分类」的新增都落在它上面。
 */
export const stickerCategories = sqliteTable('sticker_categories', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 自定义表情包（阶段 7 收尾）：用户上传的贴图，url 指向 /api/files/xxx，聊天表情包面板里可用 */
export const stickers = sqliteTable('stickers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  /** 所属分类 id；老数据由 client.ts 的 ALTER 回填成 'default' */
  categoryId: text('category_id').notNull().default('default'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** RAG 知识库（阶段 11）：文档分组，向量存本地 SQLite（JSON 数组） */
export const ragCollections = sqliteTable('rag_collections', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  /** M6（2026-12-19）：项目指令 / 风格；默认空串或 null，读时 ?? '' */
  instructions: text('instructions'),
  color: text('color'),
  embeddingModel: text('embedding_model'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** RAG 文档（阶段 11）：一条长期记忆 / 知识，正文 content，按 chunk 向量化 */
export const ragDocuments = sqliteTable('rag_documents', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  content: text('content').notNull(),
  chunkCount: integer('chunk_count').notNull().default(0),
  source: text('source').notNull().default('manual'), // manual | agent | import | file
  fileType: text('file_type'),
  tags: text('tags'),
  category: text('category').notNull().default('general'),
  importance: integer('importance').notNull().default(3),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false), // 置顶
  order: integer('order').notNull().default(0), // 手动排序权重
  authorType: text('author_type').notNull().default('user'), // user | agent（备忘录作者）
  fromWho: text('from_who'), // 谁记的（昵称，如「白起」）
  toWho: text('to_who'), // 为谁记的（昵称，如「肆佑」）
  avatarSeed: text('avatar_seed'), // 头像标识（用于生成专属徽章，取自 toWho 的档案）
  needNotify: integer('need_notify', { mode: 'boolean' }).notNull().default(false), // 是否提醒对方
  ownerSide: text('owner_side').notNull().default('me'), // 归属方：me 我记 TA / partner TA 记我
  status: text('status').notNull().default('unfiled'), // 备忘录状态：unfiled 未分类（小卡片便签）/ archived 已收录
  embeddingModel: text('embedding_model'),
  meta: text('meta'), // JSON
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 双人档案（阶段 11）：两个人的昵称与头像配置，用于备忘录归属徽章。id 固定 'me' | 'partner'。 */
export const profiles = sqliteTable('profiles', {
  id: text('id').primaryKey(), // 'me' | 'partner'
  nickname: text('nickname').notNull(), // 昵称
  avatarSeed: text('avatar_seed').notNull(), // 头像种子（确定性徽章用）
  avatarColor: text('avatar_color').notNull().default('#8b5cf6'),
  emoji: text('emoji'), // 头像 emoji，如 "🐱"
  isMe: integer('is_me', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** RAG 分块（阶段 11）：文档切分后的片段，embedding 存 JSON 数组字符串 */
export const ragChunks = sqliteTable('rag_chunks', {
  id: text('id').primaryKey(),
  documentId: text('document_id').notNull(),
  chunkIndex: integer('chunk_index').notNull(),
  content: text('content').notNull(),
  tokenCount: integer('token_count').notNull().default(0),
  embedding: text('embedding'), // JSON 数组字符串
  embeddingDim: integer('embedding_dim'),
  hash: text('hash'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** RAG 文档↔知识库关联（阶段 11）：多对多，物理删除（随文档/知识库软删时清理） */
export const ragDocumentCollections = sqliteTable('rag_document_collections', {
  id: text('id').primaryKey(),
  documentId: text('document_id').notNull(),
  collectionId: text('collection_id').notNull(),
  createdAt: integer('created_at').notNull(),
});

/** Skill 技能（阶段 11）：条件触发的系统提示词片段 */
export const skills = sqliteTable('skills', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  description: text('description').notNull(),
  instruction: text('instruction').notNull(),
  triggerKeywords: text('trigger_keywords'),
  triggerMode: text('trigger_mode').notNull().default('keyword'), // keyword | always | manual
  icon: text('icon'),
  color: text('color'),
  category: text('category').notNull().default('custom'), // builtin | custom
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  priority: integer('priority').notNull().default(0),
  version: integer('version').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** Skill 触发记录（阶段 11）：审计/调试用，记录每次自动/手动触发的技能 */
export const skillExecutions = sqliteTable('skill_executions', {
  id: text('id').primaryKey(),
  skillId: text('skill_id').notNull(),
  skillName: text('skill_name').notNull(),
  conversationId: text('conversation_id'),
  triggerType: text('trigger_type').notNull(), // auto | manual
  input: text('input'),
  output: text('output'),
  status: text('status').notNull().default('success'),
  latencyMs: integer('latency_ms'),
  createdAt: integer('created_at').notNull(),
});

/** 阅读书目（一起读 / 书房）：content 全文按 \\n\\n 分段，toc 存 JSON 目录，进度与标画分表 */
export const books = sqliteTable('books', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author'),
  coverUrl: text('cover_url'), // 封面（URL 或 dataURL）
  totalChapters: integer('total_chapters').notNull().default(1),
  content: text('content'),
  desc: text('desc'), // 一句话详情
  toc: text('toc'), // JSON：目录章节标题数组
  color: text('color'), // 书脊底色
  band: text('band'), // 书头/书脚带颜色
  height: integer('height'), // 书脊高度 px
  /** 来源渠道（2026-10-19）：local | weread | fanqie */
  source: text('source').notNull().default('local'),
  /** 来源侧的书 id（番茄 bookId / 微信读书 bookId） */
  sourceId: text('source_id'),
  /** 来源元信息（JSON：原始 URL、章节总数等） */
  sourceMeta: text('source_meta'),
  lastSyncedAt: integer('last_synced_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 阅读进度（双人各有进度）：reader = me | partner */
export const readingProgress = sqliteTable('reading_progress', {
  id: text('id').primaryKey(),
  bookId: text('book_id').notNull(),
  reader: text('reader').notNull(), // me | partner
  currentChapter: integer('current_chapter').notNull().default(1),
  currentPosition: integer('current_position').notNull().default(0), // 段落/字符偏移
  percent: integer('percent').notNull().default(0), // 0-100
  /** 同步状态（2026-10-19）：local 只在本机 / pending 待回传 / synced 已同步 / error */
  syncStatus: text('sync_status').notNull().default('local'),
  lastSyncedAt: integer('last_synced_at'),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 划线 + 批注：chapter 为段落索引（0 起），offset 为段内字符偏移 */
export const annotations = sqliteTable('annotations', {
  id: text('id').primaryKey(),
  bookId: text('book_id').notNull(),
  chapter: integer('chapter').notNull(),
  startOffset: integer('start_offset').notNull(),
  endOffset: integer('end_offset').notNull(),
  selectedText: text('selected_text').notNull(),
  color: text('color').notNull().default('yellow'), // yellow | green | blue | pink
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 批注留言（关联划线，双人气泡）：author = me | partner */
export const annotationNotes = sqliteTable('annotation_notes', {
  id: text('id').primaryKey(),
  annotationId: text('annotation_id').notNull(),
  author: text('author').notNull(), // me | partner
  content: text('content').notNull(),
  createdAt: integer('created_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 阅读时长（分钟，按天累计）：day = YYYY-MM-DD，reader = me | partner */
export const readingLogs = sqliteTable('reading_logs', {
  id: text('id').primaryKey(),
  bookId: text('book_id').notNull(),
  reader: text('reader').notNull(), // me | partner
  day: text('day').notNull(), // YYYY-MM-DD
  minutes: integer('minutes').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 深夜电台素材（2026-10-19）：开场音乐 / 环境声 / 音效 / 隐藏台的 drama 切片。
 * - channel：story | talk | music | pillow
 * - kind：opener（开场垫底）| bgm | se | drama | voice
 * 音频本体走 `POST /api/upload` 拿 URL，这里只存引用与排序。
 */
export const radioAssets = sqliteTable('radio_assets', {
  id: text('id').primaryKey(),
  channel: text('channel').notNull(),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  url: text('url'),
  meta: text('meta'), // JSON：时长 / 频率 / 左右耳等
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 食材项（今天吃什么）：name 必填，amount / unit 可选 */
export interface Ingredient {
  name: string;
  amount?: string;
  unit?: string;
}

/** 菜谱（今天吃什么，合并食谱 + 甜品）：type = meal | dessert；ingredients/steps/tags 存 JSON */
export const dishes = sqliteTable('dishes', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type').notNull(), // meal 日常正餐 | dessert 治愈甜品
  coverUrl: text('cover_url'),
  description: text('description'),
  ingredients: text('ingredients'), // JSON: Ingredient[]
  steps: text('steps'), // JSON: string[]
  tags: text('tags'), // JSON: string[]，如 多囊友好 / 治愈指数 / 姨妈期推荐
  difficulty: integer('difficulty').notNull().default(1), // 1-3
  healingIndex: integer('healing_index').notNull().default(3), // 治愈指数 1-5
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 开源项目关注清单（工具箱 → 开源项目）。
 *
 * **只放用户自己加的项目** —— 后端不再自动扫描 package.json 依赖，
 * 列表里出现什么完全由用户在面板里添加/删除决定。
 *
 * 「有没有更新」的判定：`seen_version` 是用户**已知**的版本（添加时写入、
 * 点过「知道了」再更新），刷新拉到的 `latest_version` 比它新 → `has_update = 1`。
 */
export const openSourceProjects = sqliteTable('open_source_projects', {
  id: text('id').primaryKey(),
  owner: text('owner').notNull(), // GitHub owner
  repo: text('repo').notNull(), // GitHub repo
  repoUrl: text('repo_url').notNull(),
    name: text('name').notNull(), // 展示名，默认 full_name，可改
    note: text('note'), // 用户备注
    /** 分类（2026-12-20 加）：imported=已接入（代码/服务来自该仓库）、skill=技能/提示词、reference=参考资料；null=未分类 */
    kind: text('kind'),
    description: text('description'), // GitHub 仓库描述（刷新时同步）
  stars: integer('stars'),
  language: text('language'),
  homepage: text('homepage'),
  latestVersion: text('latest_version'), // 最新 release tag（没有 release 则为 null）
  latestPublishedAt: integer('latest_published_at'), // release 发布时间（ms）
  /** 用户已经知道的版本：比它新才算「有更新」 */
  seenVersion: text('seen_version'),
  lastCheckedAt: integer('last_checked_at'),
  hasUpdate: integer('has_update', { mode: 'boolean' }).notNull().default(false),
  checkError: text('check_error'), // 上一次刷新失败的原因（成功则清空）
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 晚安页音频（together → goodnight）：用户导入的哄睡/陪睡音频。
 *
 * 音频本体落盘 `data/sleep-audio/`，这里只存 URL + 元数据（标题 / 时长 / 大小）。
 * 白噪音不入库（前端 Web Audio 实时生成，无需存储）。
 * `sort_order` 越小越靠前。
 */
export const sleepAudio = sqliteTable('sleep_audio', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  url: text('url').notNull(),
  mime: text('mime'),
  duration: integer('duration'), // 秒（可选，前端上传时尽量带上）
  size: integer('size'), // 字节
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 酒馆角色卡（SillyTavern 风格 AI 角色扮演）：tags 存 JSON */
export const tavernCharacters = sqliteTable('tavern_characters', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  avatar: text('avatar'), // emoji 头像
  description: text('description'), // 一句话人设
  personality: text('personality'), // 详细性格 / 设定
  scenario: text('scenario'), // 当前场景
  firstMessage: text('first_message'), // 开场白
  systemPrompt: text('system_prompt'), // 自定义系统提示（可选，覆盖默认模板）
  tags: text('tags'), // JSON: string[]
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 酒馆世界书条目：关键词命中时按优先级注入上下文；keywords 存 JSON */
export const tavernWorldbook = sqliteTable('tavern_worldbook', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  keywords: text('keywords'), // JSON: string[]，逗号/换行分隔后存入
  content: text('content').notNull(),
  priority: integer('priority').notNull().default(0), // 数值越大越靠前
  position: text('position').notNull().default('before'), // before 角色前 | after 角色后
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 酒馆人设卡（用户扮演的角色） */
export const tavernPersonas = sqliteTable('tavern_personas', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  avatar: text('avatar'), // emoji 头像
  description: text('description'), // 用户自己的人设
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 通话记录：每次挂断写一行，同时前端会往聊天流推一条内联卡片消息。
 *
 * 两个地方都留痕是有意的：消息卡负责「在对话里看得见、能跟上下文并排」，
 * 这张表负责「可统计」（时长合计、最近一次通话、按类型分组）。
 * 数据单源仍是 SQLite。
 */
export const calls = sqliteTable('calls', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id'), // 归属会话（单会话模型下可空）
  kind: text('kind').notNull().default('voice'), // voice | video
  state: text('state').notNull().default('answered'), // answered | declined | missed
  direction: text('direction'), // outgoing 我打过去 | incoming 他打过来；老数据可能为空（按 incoming 显示）
  seconds: integer('seconds').notNull().default(0), // 接通时长（秒）
  startedAt: integer('started_at'), // 呼出时刻
  endedAt: integer('ended_at'), // 挂断时刻
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 相册条目（together → gallery）：本地优先的图片墙。
 *
 * `url` 指向 `POST /api/upload` 落盘的文件（`/api/files/<name>`），
 * **不重复存图片本体**——上传通道只有一条。
 * 标签存 JSON 字符串数组，跟其它表的 JSON 列一样。
 */
export const galleryItems = sqliteTable('gallery_items', {
  id: text('id').primaryKey(),
  url: text('url').notNull(),
  name: text('name'),
  mime: text('mime'),
  note: text('note'), // 一句话说明（用户可以写，AI 以后也能写）
  /** 白起留在照片背面的那句话：只有值得记的照片才写，空 = 没留 */
  hisNote: text('his_note'),
  tags: text('tags'), // JSON: string[]
  /** 分类（2026-11-24）：自拍 / 合照 / 美食 / 风景 / 宠物 / 物件 / 截图 / 表情包 / 其他；空 = 待分类 */
  category: text('category').notNull().default(''),
  takenAt: integer('taken_at'), // 拍摄/记录时间，缺省用 createdAt
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 「白起的内心」情绪状态：**单例行**（id 恒为 `'default'`，同 `timetable_config` 的约定）。
 *
 * 四个数值都是 0-100 的整数，默认值就是「刚在一起时的稳态」。
 * 每聊完一轮（助手消息落库 / 流式收尾）由 `emotion/rules.ts` 按关键词规则微调一档，
 * **每次调整都把可读的理由写进 `lastReason`** —— 面板要回答「为什么涨了」。
 *
 * `lastMessageId` 是幂等键：同一条消息触发的重复演进直接跳过
 * （`POST /conversations/:id/messages` 与 `PATCH /messages/:id` 都可能是「一轮结束」信号）。
 */
export const characterState = sqliteTable('character_state', {
  id: text('id').primaryKey(), // 恒为 'default'
  affection: integer('affection').notNull().default(100), // 爱意
  possessiveness: integer('possessiveness').notNull().default(50), // 占有欲与醋意（状态机里的 jealousy）
  restraint: integer('restraint').notNull().default(80), // 克制与自控
  longing: integer('longing').notNull().default(30), // 思念
  tension: integer('tension').notNull().default(25), // 紧绷与情欲（2026-10-19）
  vulnerability: integer('vulnerability').notNull().default(20), // 示弱与委屈（2026-10-19）
  currentMood: text('current_mood').notNull().default('温柔'),
  lastReason: text('last_reason'), // 上一次调整的可读理由（JSON 数组或短句）
  lastMessageId: text('last_message_id'), // 幂等：同一轮不重复演进
  /** 预分析幂等键：这一条用户消息已经在 /chat/stream 前置分析过，消息落库时不要再演进一次 */
  lastUserMessageId: text('last_user_message_id'),
  turnCount: integer('turn_count').notNull().default(0), // 累计演进轮次
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 渡口念头（Thought Notes）：角色内心一闪而过的独白。
 *
 * 与 `memories`（记忆锚点）**同流不同表** —— 念头是「当下的碎碎念」，会过期、可点掉；
 * 记忆是「沉淀下来的事实」，长期有效。面板里合成一条卡片流按时间倒序混排。
 * `context` 记「在什么情况下冒出来的」，`isResolved` 供用户点掉（表示已经看见/消化）。
 */
export const thoughtNotes = sqliteTable('thought_notes', {
  id: text('id').primaryKey(),
  thought: text('thought').notNull(),
  context: text('context'),
  isResolved: integer('is_resolved', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 剧目票（票夹 / 纪念票根，2026-12-15）。
 *
 * 一张票 = 一个剧目：票面大字是剧目名，PARTY A/B 是 AI 与「我」两位参演人，
 * 右侧白色票根写世界观与分类。票背后是导入的一整段提示词，以及从这段提示词里
 * 拆出来的结构化字段（char 身份 / user 身份 / 世界观 / 分类 / 要用的世界书）。
 *
 * `worldbookIds` 存 JSON 数组，指向 `style_rules.id`：剧目聊天时只把这些世界书
 * 条目喂进提示词，不动全局世界书的启用状态（用户可「启用有的」或「单独导入」）。
 */
export const tickets = sqliteTable('tickets', {
  id: text('id').primaryKey(),
  title: text('title').notNull().default(''), // 剧目名（票面大字）
  no: text('no').notNull().default(''), // 票号 NO. ___
  charName: text('char_name').notNull().default(''), // PARTY A · AI 的名字
  userName: text('user_name').notNull().default(''), // PARTY B · 我的名字
  charIdentity: text('char_identity').notNull().default(''), // char 身份
  userIdentity: text('user_identity').notNull().default(''), // user 身份
  worldview: text('worldview').notNull().default(''), // 世界观
  category: text('category').notNull().default(''), // 分类
  /**
   * 夜航船 v4（2026-12-17）：两种票共用一套票面。
   * roleplay = 对戏（默认）；side = 小剧场（聊天里发 $ 指令生成，人物可空）。
   */
  mode: text('mode').notNull().default('roleplay'), // roleplay | side
  hook: text('hook').notNull().default(''), // 一句话（印在票上）
  world: text('world').notNull().default(''), // 世界观 / 背景
  recap: text('recap').notNull().default(''), // 前情提要
  content: text('content').notNull().default(''), // 小剧场：指令原文
  story: text('story').notNull().default(''), // 小剧场：生成的正文
  worldAuto: integer('world_auto').notNull().default(0), // 世界观/背景是否 AI 补全
  openedAt: integer('opened_at'), // 开船时间；null = 待开船（旧票迁移时回填 created_at）
  generatedAt: integer('generated_at'), // 小剧场生成时间
  memoryId: text('memory_id'), // 关联的长期记忆（memories.id）；重新生成/改票时同步更新
  rawPrompt: text('raw_prompt').notNull().default(''), // 导入的一大段提示词
  worldbookIds: text('worldbook_ids').notNull().default('[]'), // JSON: string[]
  finalizedAt: integer('finalized_at'), // 最近一次定稿时间；null = 未定稿
  finalizedSummary: text('finalized_summary').notNull().default(''), // 定稿摘要（作为最高优先级 canon 注入）
  finalizeVersion: integer('finalize_version').notNull().default(0), // 定稿版本（只增不减，用于撤销/回退）
  finalizedSourceCount: integer('finalized_source_count').notNull().default(0), // M9：最近一次定稿依据的聊天条数（来自最近 N 条）
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 剧目票的独立聊天记录。
 *
 * 与主聊天 `messages` 分表，避免剧目对白混进 /chat 的消息流；但**记忆不分家**：
 * 剧目聊天仍走 /api/chat/stream，长期记忆（memories / memo 工具）与主 AI 共用一套，
 * 所以这里聊出来的事会进主 AI 的记忆里。
 */
export const ticketMessages = sqliteTable('ticket_messages', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  role: text('role').notNull(), // user | assistant
  content: text('content').notNull().default(''),
  meta: text('meta'), // JSON：挂在这条消息上的票卡等（{ ticket: TicketCard }）
  clientId: text('client_id'), // 前端乐观消息幂等键；同票同 clientId 只落一条（M4，2026-12-18）
  createdAt: integer('created_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/**
 * 剧目定稿历史（2026-12-16）。
 *
 * 每次用户确认「写回票根」都会存一版：fields 是写回后的票面字段，before 是写回前的字段，
 * 撤销时恢复 before 并回到上一版；只增不删，便于以后做“查看历史版本”。
 */
export const ticketFinalizations = sqliteTable('ticket_finalizations', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  version: integer('version').notNull(),
  summary: text('summary').notNull().default(''),
  fields: text('fields').notNull().default('{}'),
  before: text('before').notNull().default('{}'),
  sourceCount: integer('source_count').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  undoneAt: integer('undone_at'),
});

/**
 * 票聊滚动摘要缓存（M9，2026-12-19）。
 *
 * 票聊只带最近 80 条原文进上下文；更早的剧情由这里存一份滚动摘要（`up_to_count` =
 * 摘要覆盖到的较早消息条数，即 `总条数 - 80`）。**只是缓存**，不写 `tickets.recap` /
 * `tickets.updatedAt` 等任何票面字段；删/改消息或删票时由 `routes/tickets.ts` 清掉。
 */
export const ticketRollups = sqliteTable('ticket_rollups', {
  ticketId: text('ticket_id').primaryKey(),
  upToCount: integer('up_to_count').notNull().default(0),
  summary: text('summary').notNull().default(''),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * 戏外邀请（2026-12-16）：AI / 开拍页生成一张“预留票根”。
 *
 * 邀请不写进 ticket_messages、不占 80 条；用户点「开拍」才真正建票，
 * 点「先不了」会记 declined，供 72 小时冷却与去重使用。
 */
export const ticketInvitations = sqliteTable('ticket_invitations', {
  id: text('id').primaryKey(),
  title: text('title').notNull().default(''),
  worldview: text('worldview').notNull().default(''),
  category: text('category').notNull().default(''),
  charName: text('char_name').notNull().default(''),
  userName: text('user_name').notNull().default(''),
  charIdentity: text('char_identity').notNull().default(''),
  userIdentity: text('user_identity').notNull().default(''),
  opening: text('opening').notNull().default(''),
  hook: text('hook').notNull().default(''),
  reason: text('reason').notNull().default(''),
  mode: text('mode').notNull().default('roleplay'), // roleplay | side
  content: text('content').notNull().default(''), // 小剧场：指令
  world: text('world').notNull().default(''), // 世界观 / 背景
  recap: text('recap').notNull().default(''), // 前情提要
  worldAuto: integer('world_auto').notNull().default(0),
  status: text('status').notNull().default('pending'), // pending | accepted | declined | swapped
  source: text('source').notNull().default('ai'), // ai | page
  swapCount: integer('swap_count').notNull().default(0),
  ticketId: text('ticket_id'),
  /** 用户从哪张剧目票根回来反馈这张船票（「回去跟 TA 说」跳回 /tickets/chat/:id）；可空 */
  sourceTicketId: text('source_ticket_id'),
  createdAt: integer('created_at').notNull(),
  resolvedAt: integer('resolved_at'),
});

/* ───────────────────────── M6（2026-12-19）：任务卡 / 产出物 ───────────────────────── */

/** 任务卡（专注模式多步任务）：status = running | paused | done | cancelled | failed */
export const workTasks = sqliteTable('work_tasks', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id'),
  projectId: text('project_id'),
  title: text('title').notNull(),
  goal: text('goal'),
  status: text('status').notNull().default('running'),
  summary: text('summary'),
  /** M10（2026-12-19）：任务来源：task=聊天/M6 普通任务 | thread=工作线程 | research=深度研究 */
  taskType: text('task_type').notNull().default('task'),
  /** M10（2026-12-19）：来源链接 JSON 数组 [{url,title}]（研究线程收尾回填） */
  sources: text('sources').notNull().default('[]'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 任务卡步骤：idx 从 0 起（工具参数 step 为 1-based）；status = pending | running | done | failed | skipped */
export const workTaskSteps = sqliteTable('work_task_steps', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull(),
  idx: integer('idx').notNull(),
  title: text('title').notNull(),
  status: text('status').notNull().default('pending'),
  detail: text('detail'),
  startedAt: integer('started_at'),
  finishedAt: integer('finished_at'),
});

/** 产出物：kind = doc 文稿/markdown | table 表格 | code 代码 | html 可预览网页 | svg 可预览图；source = ai | manual */
export const artifacts = sqliteTable('artifacts', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  kind: text('kind').notNull().default('doc'),
  lang: text('lang'),
  content: text('content').notNull().default(''),
  version: integer('version').notNull().default(1),
  conversationId: text('conversation_id'),
  taskId: text('task_id'),
  projectId: text('project_id'),
  source: text('source').notNull().default('ai'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** 产出物历史版本：(artifact_id, version) 唯一 */
export const artifactVersions = sqliteTable('artifact_versions', {
  id: text('id').primaryKey(),
  artifactId: text('artifact_id').notNull(),
  version: integer('version').notNull(),
  content: text('content').notNull(),
  note: text('note'),
  createdAt: integer('created_at').notNull(),
});

/* ───────────────────────── M10（2026-12-19）：后台工作线程 / 深度研究 ───────────────────────── */

/** 后台工作线程（E7 并行线程 / E10 深度研究）：mode = thread | research；status = running | done | error | stopped */
export const workThreads = sqliteTable('work_threads', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  prompt: text('prompt').notNull(),
  mode: text('mode').notNull().default('thread'),
  status: text('status').notNull().default('running'),
  taskId: text('task_id'),
  artifactId: text('artifact_id'),
  summary: text('summary').notNull().default(''),
  sources: text('sources').notNull().default('[]'),
  conversationId: text('conversation_id'),
  /** 已读时间：unread = seenAt == null && status !== 'running' */
  seenAt: integer('seen_at'),
  error: text('error'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  finishedAt: integer('finished_at'),
  deletedAt: integer('deleted_at'),
});

/* ───────────────────────── M8（2026-12-19）：定时任务 / 最近主动 ───────────────────────── */

/** 定时任务：kind = todo_summary | weekly_report | weather | custom；freq = daily | weekly；time 为本地 'HH:MM'；weekday 0=周日…6=周六（daily 为 null） */
export const automations = sqliteTable('automations', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  kind: text('kind').notNull(),
  prompt: text('prompt').notNull().default(''),
  freq: text('freq').notNull(),
  time: text('time').notNull(),
  weekday: integer('weekday'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  lastRunAt: integer('last_run_at'),
  lastStatus: text('last_status'),
  lastResult: text('last_result'),
  lastError: text('last_error'),
  nextRunAt: integer('next_run_at').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 「最近主动」事件（C4）：type = call | gift | task | ticket | timer；title/detail 给列表展示；readAt 为 null 即未读 */
export const proactiveEvents = sqliteTable('proactive_events', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  title: text('title').notNull().default(''),
  detail: text('detail').notNull().default(''),
  readAt: integer('read_at'),
  createdAt: integer('created_at').notNull(),
});
