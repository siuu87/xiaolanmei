import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';
import * as schema from './schema.js';

// 确保数据库文件所在目录存在
const dataDir = path.dirname(env.databasePath);
fs.mkdirSync(dataDir, { recursive: true });

const sqlite = new Database(env.databasePath);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('foreign_keys = ON');

/** Drizzle 实例（类型安全查询入口，阶段 1 起使用） */
export const db = drizzle(sqlite, { schema });

/**
 * 阶段 0 建表 SQL：与 schema.ts 保持一致。
 * 后续用 drizzle-kit 迁移替代这段手写 SQL。
 */
const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  model TEXT,
  system_prompt_override TEXT,
  active_message_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  parent_id TEXT,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'done',
  token_input INTEGER,
  token_output INTEGER,
  meta TEXT,
  client_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  type TEXT NOT NULL,
  name TEXT,
  mime TEXT,
  path TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);

CREATE TABLE IF NOT EXISTS prompts (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  model TEXT,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  variables TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 世界书条目：「他的资料 → 世界书」里的可增删列表。
-- position 决定它插进角色设定正文的位置（before 前 / middle 中 / after 后）。
-- module 是展示分组（把条目归到不同模块），只影响资料页归组，不影响注入顺序。
CREATE TABLE IF NOT EXISTS style_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  position TEXT NOT NULL DEFAULT 'after',
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  module TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 通话记录：每次挂断写一行。前端同时会往聊天流推一条内联卡片消息；
-- 消息卡负责「在对话里看得见」，这张表负责「可统计」（时长合计 / 最近一次 / 按类型分组）。
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  conversation_id TEXT,
  kind TEXT NOT NULL DEFAULT 'voice',
  state TEXT NOT NULL DEFAULT 'answered',
  direction TEXT,
  seconds INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER,
  ended_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 相册（together → gallery）：本地优先的图片墙。
-- url 指向 POST /api/upload 落盘的文件，**不重复存图片本体**；tags 存 JSON 数组。
CREATE TABLE IF NOT EXISTS gallery_items (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  name TEXT,
  mime TEXT,
  note TEXT,
  his_note TEXT,
  tags TEXT,
  taken_at INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  related_entity TEXT,
  importance INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS summaries (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  from_message_id TEXT,
  to_message_id TEXT,
  content TEXT NOT NULL,
  model TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS token_usage (
  id TEXT PRIMARY KEY,
  timestamp INTEGER NOT NULL,
  conversation_id TEXT,
  message_id TEXT,
  feature_type TEXT NOT NULL,
  model TEXT,
  station_id TEXT,
  token_input INTEGER NOT NULL DEFAULT 0,
  token_output INTEGER NOT NULL DEFAULT 0,
  token_total INTEGER NOT NULL DEFAULT 0,
  estimated_cost REAL,
  latency_ms INTEGER,
  status TEXT NOT NULL DEFAULT 'success',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_token_usage_timestamp ON token_usage(timestamp);

CREATE TABLE IF NOT EXISTS sync_state (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL UNIQUE,
  last_pull_cursor INTEGER,
  last_push_cursor INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  value TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS stations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key TEXT,
  models TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  config TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  permissions TEXT,
  status TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  server_id TEXT,
  tool_name TEXT NOT NULL,
  arguments TEXT,
  result TEXT,
  status TEXT NOT NULL DEFAULT 'success',
  latency_ms INTEGER,
  conversation_id TEXT,
  agent_task_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tool_calls_created ON tool_calls(created_at);

CREATE TABLE IF NOT EXISTS agent_tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  prompt TEXT NOT NULL,
  workspace_path TEXT,
  plan TEXT,
  conversation_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS diaries (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  author TEXT NOT NULL,
  content TEXT NOT NULL,
  book_id TEXT NOT NULL DEFAULT '',
  images TEXT NOT NULL DEFAULT '[]',
  time TEXT NOT NULL DEFAULT '',
  mood TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_diaries_date ON diaries(date);

CREATE TABLE IF NOT EXISTS diary_slips (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  content TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#f6efd9',
  author TEXT NOT NULL DEFAULT 'me',
  x REAL,
  y REAL,
  reveal_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_diary_slips_book ON diary_slips(book_id, date);

CREATE TABLE IF NOT EXISTS diary_stickers (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  src TEXT NOT NULL,
  x REAL NOT NULL DEFAULT 0.5,
  y REAL NOT NULL DEFAULT 0.5,
  scale REAL NOT NULL DEFAULT 1,
  rot REAL NOT NULL DEFAULT 0,
  z INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_diary_stickers_book ON diary_stickers(book_id, date);

CREATE TABLE IF NOT EXISTS diary_page_locks (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  code TEXT NOT NULL,
  knocks INTEGER NOT NULL DEFAULT 0,
  last_knock_at INTEGER,
  sneaked_at INTEGER,
  discovered_at INTEGER,
  opened_by TEXT,
  opened_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_diary_page_locks_page ON diary_page_locks(book_id, date);


CREATE TABLE IF NOT EXISTS diary_books (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'me',
  cover TEXT NOT NULL DEFAULT '#7c5cff',
  cover_image TEXT NOT NULL DEFAULT '',
  locked INTEGER NOT NULL DEFAULT 0,
  lock_code TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS todos (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  note TEXT,
  date TEXT,
  repeat TEXT NOT NULL DEFAULT 'none',
  done INTEGER NOT NULL DEFAULT 0,
  done_on TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 生活记录（Kitory 式记录层）：此刻 / 账本 / 习惯 / 目标 / 专注 / 健康共用一张表。
CREATE TABLE IF NOT EXISTS life_records (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  time TEXT NOT NULL DEFAULT '',
  amount REAL,
  category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_life_records_kind_date ON life_records(kind, date);


CREATE TABLE IF NOT EXISTS gifts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  gift_type TEXT NOT NULL DEFAULT 'flower',
  meta TEXT,
  is_opened INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS plugin_wishlist (
  id TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  is_todo INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  folder_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  -- ↓ 遗留列：仅旧数据回填用（三态 kind + done），新代码读写 is_todo / completed
  kind TEXT,
  done INTEGER,
  -- 2026-11-14：标签（逗号分隔）。灵感库改成 flomoplus 那种「标签 + 时间线」，
  -- 夹子不再是层级，旧夹子名迁移时写进这一列
  tags TEXT NOT NULL DEFAULT ''
);

-- 灵感夹子（2026-11-13）：条目堆多了就按夹子分堆，再配搜索框。
CREATE TABLE IF NOT EXISTS wish_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS wish_clips (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'web',
  cover TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  folder_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS memorials (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  repeat TEXT NOT NULL DEFAULT 'none',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 心动收藏（三十四改）：聊天长按收进来的句子
CREATE TABLE IF NOT EXISTS moments (
  id TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  tag TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 小任务（三十五改）：TA 在聊天里下达的限时任务（灵动岛）
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  completed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  letter_theme TEXT NOT NULL DEFAULT 'default',
  letter_look TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS period_records (
  id TEXT PRIMARY KEY,
  days TEXT NOT NULL,
  symptoms TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

/** 每日心情（阶段 P2 数据单源化）：id 即日期 key（非补零 YYYY-M-D，与前端 moodStore 一致），me/ai 为两人当天心情 */
CREATE TABLE IF NOT EXISTS moods (
  id TEXT PRIMARY KEY,
  me TEXT,
  ai TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

/** 追剧片单（阶段 P2 数据单源化）：一级分类 movie/anime/show × 二级状态 planned/watched；url 为 M3 加的可播放直链 */
CREATE TABLE IF NOT EXISTS watch_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned',
  poster TEXT,
  note TEXT,
  url TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

/** TA 陪看（M3 观影可用化）：一场一起看 = 一个 session_key；开场/聊天/短评都落这里（role: user|assistant，kind: open|chat|review） */
CREATE TABLE IF NOT EXISTS watch_companion_messages (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  item_id TEXT,
  time_sec REAL NOT NULL DEFAULT 0,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'chat',
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_watch_companion_session ON watch_companion_messages(session_key, created_at);

/** 酒馆小手机 · 联系人（阶段 P2 数据单源化）：基本由角色卡派生，仍整体持久化防规则变化丢数据 */
CREATE TABLE IF NOT EXISTS phone_contacts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  avatar TEXT,
  character_id TEXT NOT NULL DEFAULT '',
  signature TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

/** 酒馆小手机 · 会话（单聊/群聊统一模型；messages 存 JSON 数组） */
CREATE TABLE IF NOT EXISTS phone_sessions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'single',
  target_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  avatar TEXT,
  member_ids TEXT NOT NULL DEFAULT '[]',
  mode TEXT NOT NULL DEFAULT 'online',
  pinned INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0,
  last_active_at INTEGER NOT NULL DEFAULT 0,
  messages TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

/** 酒馆小手机 · 朋友圈动态（images/likes/comments 存 JSON） */
CREATE TABLE IF NOT EXISTS phone_moments (
  id TEXT PRIMARY KEY,
  author_name TEXT NOT NULL DEFAULT '',
  author_avatar TEXT,
  content TEXT NOT NULL DEFAULT '',
  images TEXT NOT NULL DEFAULT '[]',
  likes TEXT NOT NULL DEFAULT '[]',
  comments TEXT NOT NULL DEFAULT '[]',
  mine INTEGER NOT NULL DEFAULT 0,
  location TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  teacher TEXT,
  location TEXT,
  day INTEGER NOT NULL,
  start_period INTEGER NOT NULL,
  end_period INTEGER NOT NULL,
  start_week INTEGER NOT NULL,
  end_week INTEGER NOT NULL,
  parity TEXT NOT NULL DEFAULT 'all',
  color TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS timetable_config (
  id TEXT PRIMARY KEY,
  total_weeks INTEGER NOT NULL DEFAULT 20,
  period_times TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS stickers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  category_id TEXT NOT NULL DEFAULT 'default',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS sticker_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS rag_collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  color TEXT,
  embedding_model TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS rag_documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  file_type TEXT,
  tags TEXT,
  category TEXT NOT NULL DEFAULT 'general',
  importance INTEGER NOT NULL DEFAULT 3,
  pinned INTEGER NOT NULL DEFAULT 0,
  "order" INTEGER NOT NULL DEFAULT 0,
  author_type TEXT NOT NULL DEFAULT 'user',
  from_who TEXT,
  to_who TEXT,
  avatar_seed TEXT,
  need_notify INTEGER NOT NULL DEFAULT 0,
  owner_side TEXT NOT NULL DEFAULT 'me',
  status TEXT NOT NULL DEFAULT 'unfiled',
  embedding_model TEXT,
  meta TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_rag_documents_updated ON rag_documents(updated_at);

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  nickname TEXT NOT NULL,
  avatar_seed TEXT NOT NULL,
  avatar_color TEXT NOT NULL DEFAULT '#8b5cf6',
  emoji TEXT,
  is_me INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rag_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  token_count INTEGER NOT NULL DEFAULT 0,
  embedding TEXT,
  embedding_dim INTEGER,
  hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_rag_chunks_document ON rag_chunks(document_id);

CREATE TABLE IF NOT EXISTS rag_document_collections (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  collection_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rag_doc_coll_collection ON rag_document_collections(collection_id);
CREATE INDEX IF NOT EXISTS idx_rag_doc_coll_document ON rag_document_collections(document_id);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT NOT NULL,
  instruction TEXT NOT NULL,
  trigger_keywords TEXT,
  trigger_mode TEXT NOT NULL DEFAULT 'keyword',
  icon TEXT,
  color TEXT,
  category TEXT NOT NULL DEFAULT 'custom',
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_skills_slug ON skills(slug);

CREATE TABLE IF NOT EXISTS skill_executions (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  conversation_id TEXT,
  trigger_type TEXT NOT NULL,
  input TEXT,
  output TEXT,
  status TEXT NOT NULL DEFAULT 'success',
  latency_ms INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_skill_executions_created ON skill_executions(created_at);

CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT,
  cover_url TEXT,
  total_chapters INTEGER NOT NULL DEFAULT 1,
  content TEXT,
  desc TEXT,
  toc TEXT,
  color TEXT,
  band TEXT,
  height INTEGER,
  source TEXT NOT NULL DEFAULT 'local',
  source_id TEXT,
  source_meta TEXT,
  last_synced_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS reading_progress (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  reader TEXT NOT NULL,
  current_chapter INTEGER NOT NULL DEFAULT 1,
  current_position INTEGER NOT NULL DEFAULT 0,
  percent INTEGER NOT NULL DEFAULT 0,
  sync_status TEXT NOT NULL DEFAULT 'local',
  last_synced_at INTEGER,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_reading_progress_book ON reading_progress(book_id);

CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  chapter INTEGER NOT NULL,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  selected_text TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'yellow',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_annotations_book ON annotations(book_id);

CREATE TABLE IF NOT EXISTS annotation_notes (
  id TEXT PRIMARY KEY,
  annotation_id TEXT NOT NULL,
  author TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_annotation_notes_annotation ON annotation_notes(annotation_id);

CREATE TABLE IF NOT EXISTS reading_logs (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  reader TEXT NOT NULL,
  day TEXT NOT NULL,
  minutes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_reading_logs_reader_day ON reading_logs(reader, day);

-- 深夜电台素材（2026-10-19）：开场 / BGM / 音效 / 隐藏台 drama 切片
CREATE TABLE IF NOT EXISTS radio_assets (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT,
  meta TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_radio_assets_channel ON radio_assets(channel, kind);

CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  cover_url TEXT,
  description TEXT,
  ingredients TEXT,
  steps TEXT,
  tags TEXT,
  difficulty INTEGER NOT NULL DEFAULT 1,
  healing_index INTEGER NOT NULL DEFAULT 3,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_dishes_type ON dishes(type);

-- 开源项目关注清单：只放用户自己加的项目（后端不再自动扫描依赖）
CREATE TABLE IF NOT EXISTS open_source_projects (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  repo_url TEXT NOT NULL,
  name TEXT NOT NULL,
  note TEXT,
  kind TEXT,
  description TEXT,
  stars INTEGER,
  language TEXT,
  homepage TEXT,
  latest_version TEXT,
  latest_published_at INTEGER,
  seen_version TEXT,
  last_checked_at INTEGER,
  has_update INTEGER NOT NULL DEFAULT 0,
  check_error TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 晚安页音频（together → goodnight）：用户导入的哄睡/陪睡音频。本体落盘 data/sleep-audio/，这里只存 URL + 元数据。
CREATE TABLE IF NOT EXISTS sleep_audio (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  mime TEXT,
  duration INTEGER,
  size INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS tavern_characters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT,
  description TEXT,
  personality TEXT,
  scenario TEXT,
  first_message TEXT,
  system_prompt TEXT,
  tags TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS tavern_worldbook (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  keywords TEXT,
  content TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  position TEXT NOT NULL DEFAULT 'before',
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS tavern_personas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 「白起的内心」情绪状态：**单例行**，id 恒为 'default'（同 timetable_config 的约定）。
-- 数值都是 0-100 的整数，每聊完一轮由后端按规则微调（每条 delta 都写进 last_reason 供面板解释）。
-- last_message_id 是幂等键：同一条消息触发的重复演进要跳过。
CREATE TABLE IF NOT EXISTS character_state (
  id TEXT PRIMARY KEY,
  affection INTEGER NOT NULL DEFAULT 100,
  possessiveness INTEGER NOT NULL DEFAULT 50,
  restraint INTEGER NOT NULL DEFAULT 80,
  longing INTEGER NOT NULL DEFAULT 30,
  tension INTEGER NOT NULL DEFAULT 25,
  vulnerability INTEGER NOT NULL DEFAULT 20,
  current_mood TEXT NOT NULL DEFAULT '温柔',
  last_reason TEXT,
  last_message_id TEXT,
  last_user_message_id TEXT,
  turn_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 渡口念头（Thought Notes）：角色内心一闪而过的独白，与 memories（记忆锚点）在同一个卡片流里展示。
-- context 记「什么情况下冒出来的」，is_resolved 供用户点掉（表示这条念头已经被看见/消化）。
CREATE TABLE IF NOT EXISTS thought_notes (
  id TEXT PRIMARY KEY,
  thought TEXT NOT NULL,
  context TEXT,
  is_resolved INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 剧目票（票夹）：一张票 = 一个剧目；票根写世界观/分类，票背存导入的整段提示词。
-- worldbook_ids 是 JSON 数组，指向 style_rules.id，只在本剧目聊天时注入。
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  no TEXT NOT NULL DEFAULT '',
  char_name TEXT NOT NULL DEFAULT '',
  user_name TEXT NOT NULL DEFAULT '',
  char_identity TEXT NOT NULL DEFAULT '',
  user_identity TEXT NOT NULL DEFAULT '',
  worldview TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'roleplay',
  hook TEXT NOT NULL DEFAULT '',
  world TEXT NOT NULL DEFAULT '',
  recap TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  story TEXT NOT NULL DEFAULT '',
  world_auto INTEGER NOT NULL DEFAULT 0,
  opened_at INTEGER,
  generated_at INTEGER,
  memory_id TEXT,
  raw_prompt TEXT NOT NULL DEFAULT '',
  worldbook_ids TEXT NOT NULL DEFAULT '[]',
  finalized_at INTEGER,
  finalized_summary TEXT NOT NULL DEFAULT '',
  finalize_version INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- 剧目独立聊天记录：与主聊天 messages 分表，记忆仍走主 AI 那套（不分家）。
CREATE TABLE IF NOT EXISTS ticket_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  meta TEXT,
  client_id TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages(ticket_id);

-- 剧目定稿历史：每次用户确认写回票根存一版，撤销时恢复 before 并回到上一版。
CREATE TABLE IF NOT EXISTS ticket_finalizations (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  fields TEXT NOT NULL DEFAULT '{}',
  before TEXT NOT NULL DEFAULT '{}',
  source_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  undone_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ticket_finalizations_ticket ON ticket_finalizations(ticket_id);

-- 戏外邀请：AI / 开拍页生成预留票根；不进 ticket_messages，不占 80 条。
CREATE TABLE IF NOT EXISTS ticket_invitations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  worldview TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  char_name TEXT NOT NULL DEFAULT '',
  user_name TEXT NOT NULL DEFAULT '',
  char_identity TEXT NOT NULL DEFAULT '',
  user_identity TEXT NOT NULL DEFAULT '',
  opening TEXT NOT NULL DEFAULT '',
  hook TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'roleplay',
  content TEXT NOT NULL DEFAULT '',
  world TEXT NOT NULL DEFAULT '',
  recap TEXT NOT NULL DEFAULT '',
  world_auto INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  source TEXT NOT NULL DEFAULT 'ai',
  swap_count INTEGER NOT NULL DEFAULT 0,
  ticket_id TEXT,
  source_ticket_id TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ticket_invitations_status ON ticket_invitations(status);
`;

/**
 * 幂等迁移：M4（2026-12-18）票聊线幂等 —— ticket_messages 补 client_id（前端乐观消息幂等键），
 * 并在 (ticket_id, client_id) 上建部分唯一索引（client_id 为空的旧消息/普通消息不参与）。
 * 独立成函数：initDatabase() 调用它；测试可对旧库副本重复执行验证幂等。
 */
export function migrateTicketMessageClientId(conn: Database.Database = sqlite): void {
  const cols = conn.prepare(`PRAGMA table_info(ticket_messages)`).all() as { name: string }[];
  if (!cols.some((c) => c.name === 'client_id')) {
    try {
      conn.exec(`ALTER TABLE ticket_messages ADD COLUMN client_id TEXT`);
    } catch {
      /* 列已存在/并发迁移失败都不阻断启动；新库 CREATE TABLE 里已含该列 */
    }
  }
  try {
    conn.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ticket_messages_client_id ON ticket_messages(ticket_id, client_id) WHERE client_id IS NOT NULL`,
    );
  } catch {
    /* 极端情况下老库已有重复 client_id：跳过索引，插入侧仍有应用层查重兜底 */
  }
}

/**
 * 初始化数据库：启动时建表（幂等，CREATE TABLE IF NOT EXISTS）。
 */
export function initDatabase(): void {
  sqlite.exec(SCHEMA_SQL);

  // 幂等迁移：老库 tickets 补定稿三列
  const ticketCols = sqlite.prepare(`PRAGMA table_info(tickets)`).all() as { name: string }[];
  if (!ticketCols.some((c) => c.name === 'finalized_at')) {
    sqlite.exec(`ALTER TABLE tickets ADD COLUMN finalized_at INTEGER`);
  }
  if (!ticketCols.some((c) => c.name === 'finalized_summary')) {
    sqlite.exec(`ALTER TABLE tickets ADD COLUMN finalized_summary TEXT NOT NULL DEFAULT ''`);
  }
  if (!ticketCols.some((c) => c.name === 'finalize_version')) {
    sqlite.exec(`ALTER TABLE tickets ADD COLUMN finalize_version INTEGER NOT NULL DEFAULT 0`);
  }

  // 幂等迁移：老库 ticket_invitations 补 source_ticket_id（夜航船：从哪张票根点回来反馈船票）
  const inviteCols = sqlite.prepare(`PRAGMA table_info(ticket_invitations)`).all() as { name: string }[];
  if (!inviteCols.some((c) => c.name === 'source_ticket_id')) {
    sqlite.exec(`ALTER TABLE ticket_invitations ADD COLUMN source_ticket_id TEXT`);
  }

  // 幂等迁移：夜航船 v4（2026-12-17）——两种票（对戏 / 小剧场）、世界观·背景、前情提要、开船状态、记忆关联
  const v4TicketCols = sqlite.prepare(`PRAGMA table_info(tickets)`).all() as { name: string }[];
  const v4TicketAdds: [string, string][] = [
    ['mode', `TEXT NOT NULL DEFAULT 'roleplay'`],
    ['hook', `TEXT NOT NULL DEFAULT ''`],
    ['world', `TEXT NOT NULL DEFAULT ''`],
    ['recap', `TEXT NOT NULL DEFAULT ''`],
    ['content', `TEXT NOT NULL DEFAULT ''`],
    ['story', `TEXT NOT NULL DEFAULT ''`],
    ['world_auto', `INTEGER NOT NULL DEFAULT 0`],
    ['opened_at', `INTEGER`],
    ['generated_at', `INTEGER`],
    ['memory_id', `TEXT`],
  ];
  for (const [name, def] of v4TicketAdds) {
    if (!v4TicketCols.some((c) => c.name === name)) {
      sqlite.exec(`ALTER TABLE tickets ADD COLUMN ${name} ${def}`);
    }
  }
  const v4InviteCols = sqlite.prepare(`PRAGMA table_info(ticket_invitations)`).all() as { name: string }[];
  const v4InviteAdds: [string, string][] = [
    ['mode', `TEXT NOT NULL DEFAULT 'roleplay'`],
    ['content', `TEXT NOT NULL DEFAULT ''`],
    ['world', `TEXT NOT NULL DEFAULT ''`],
    ['recap', `TEXT NOT NULL DEFAULT ''`],
    ['world_auto', `INTEGER NOT NULL DEFAULT 0`],
  ];
  for (const [name, def] of v4InviteAdds) {
    if (!v4InviteCols.some((c) => c.name === name)) {
      sqlite.exec(`ALTER TABLE ticket_invitations ADD COLUMN ${name} ${def}`);
    }
  }
  const v4MsgCols = sqlite.prepare(`PRAGMA table_info(ticket_messages)`).all() as { name: string }[];
  if (!v4MsgCols.some((c) => c.name === 'meta')) {
    sqlite.exec(`ALTER TABLE ticket_messages ADD COLUMN meta TEXT`);
  }

  // 幂等迁移：M1（2026-12-17）聊天手感 —— messages 补 client_id（前端乐观消息幂等键），
  // 并在 (conversation_id, client_id) 上建部分唯一索引（client_id 为空的旧消息/普通消息不参与）。
  const m1MsgCols = sqlite.prepare(`PRAGMA table_info(messages)`).all() as { name: string }[];
  if (!m1MsgCols.some((c) => c.name === 'client_id')) {
    try {
      sqlite.exec(`ALTER TABLE messages ADD COLUMN client_id TEXT`);
    } catch {
      /* 列已存在/并发迁移失败都不阻断启动；新库 CREATE TABLE 里已含该列 */
    }
  }
  try {
    sqlite.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_id ON messages(conversation_id, client_id) WHERE client_id IS NOT NULL`,
    );
  } catch {
    /* 极端情况下老库已有重复 client_id：跳过索引，插入侧仍有应用层查重兜底 */
  }

  // 幂等迁移：M3（2026-12-17）观影可用化 —— watch_items 补 url（可播放直链，旧数据为 NULL）。
  // 新库的 CREATE TABLE 里已含该列；老库靠这里 ALTER 补上，重复执行无副作用。
  // watch_companion_messages 表与索引由上面的 SCHEMA_SQL（CREATE ... IF NOT EXISTS）在新老库统一建好。
  const m3WatchCols = sqlite.prepare(`PRAGMA table_info(watch_items)`).all() as { name: string }[];
  if (!m3WatchCols.some((c) => c.name === 'url')) {
    try {
      sqlite.exec(`ALTER TABLE watch_items ADD COLUMN url TEXT`);
    } catch {
      /* 列已存在/并发迁移失败都不阻断启动；新库 CREATE TABLE 里已含该列 */
    }
  }

  // 幂等迁移：M12（2026-12-20）开源清单加 kind（imported / skill / reference），老库补列。
  const osKindCols = sqlite.prepare(`PRAGMA table_info(open_source_projects)`).all() as { name: string }[];
  if (!osKindCols.some((c) => c.name === 'kind')) {
    try {
      sqlite.exec(`ALTER TABLE open_source_projects ADD COLUMN kind TEXT`);
    } catch {
      /* 列已存在/并发迁移失败都不阻断启动；新库 CREATE TABLE 里已含该列 */
    }
  }

  // 幂等迁移：M4（2026-12-18）票聊线 —— ticket_messages 补 client_id + (ticket_id, client_id) 部分唯一索引。
  // 新库 CREATE TABLE 里已含该列；老库靠 ALTER 补上，重复执行无副作用。索引只在这里建、不放进
  // SCHEMA_SQL：否则老库还没有 client_id 列时，建表 SQL 里的 CREATE INDEX 会先报 no such column。
  migrateTicketMessageClientId(sqlite);

  // 旧票迁移（幂等）：曾经聊过的旧票视为已开船；从老 raw_prompt 里把【邀约】/【开场】拆回
  // hook（一句话）/ recap（前情提要），只补空值，不覆盖 v4 里已经填好的内容。
  sqlite.exec(`
    UPDATE tickets SET opened_at = created_at
    WHERE opened_at IS NULL
      AND EXISTS (SELECT 1 FROM ticket_messages tm WHERE tm.ticket_id = tickets.id AND tm.deleted_at IS NULL)
  `);
  // 旧邀请：没填 recap 时把「开场」当「前情提要」，让 v4 的统一内页有内容可看（只补空值）。
  sqlite.exec(`
    UPDATE ticket_invitations SET recap = opening
    WHERE (recap IS NULL OR recap = '') AND opening IS NOT NULL AND opening <> ''
  `);
  const legacyTickets = sqlite
    .prepare(`SELECT id, raw_prompt, hook, recap FROM tickets WHERE raw_prompt LIKE '%【邀约】%' OR raw_prompt LIKE '%【开场】%'`)
    .all() as { id: string; raw_prompt: string; hook: string; recap: string }[];
  for (const t of legacyTickets) {
    const raw = t.raw_prompt ?? '';
    const pick = (label: string): string => {
      const start = raw.indexOf(`【${label}】`);
      if (start < 0) return '';
      const from = start + `【${label}】`.length;
      const next = raw.indexOf('【', from);
      return raw.slice(from, next < 0 ? undefined : next).trim();
    };
    const hook = pick('邀约');
    const opening = pick('开场');
    if (!t.hook && hook) {
      sqlite.prepare(`UPDATE tickets SET hook = ? WHERE id = ?`).run(hook.slice(0, 240), t.id);
    }
    if (!t.recap && opening) {
      sqlite.prepare(`UPDATE tickets SET recap = ? WHERE id = ?`).run(opening.slice(0, 8000), t.id);
    }
  }

  // 幂等迁移：老库的 token_usage 缺 station_id 列时补上（新库已含该列）
  const cols = sqlite.prepare(`PRAGMA table_info(token_usage)`).all() as { name: string }[];
  if (!cols.some((c) => c.name === 'station_id')) {
    sqlite.exec(`ALTER TABLE token_usage ADD COLUMN station_id TEXT`);
  }

  // 幂等迁移：老库的 rag_documents 补 memo 三列（pinned / order / author_type），并回填 AI 归档作者
  const ragCols = sqlite.prepare(`PRAGMA table_info(rag_documents)`).all() as { name: string }[];
  if (!ragCols.some((c) => c.name === 'pinned')) {
    sqlite.exec(`ALTER TABLE rag_documents ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`);
  }
  if (!ragCols.some((c) => c.name === 'order')) {
    sqlite.exec(`ALTER TABLE rag_documents ADD COLUMN "order" INTEGER NOT NULL DEFAULT 0`);
  }
  if (!ragCols.some((c) => c.name === 'author_type')) {
    sqlite.exec(`ALTER TABLE rag_documents ADD COLUMN author_type TEXT NOT NULL DEFAULT 'user'`);
    sqlite.exec(`UPDATE rag_documents SET author_type = 'agent' WHERE source = 'agent'`);
  }
  // 幂等迁移：老库的 rag_documents 补归属四列（from_who / to_who / avatar_seed / need_notify）
  if (!ragCols.some((c) => c.name === 'from_who')) {
    sqlite.exec(`ALTER TABLE rag_documents ADD COLUMN from_who TEXT`);
  }
  if (!ragCols.some((c) => c.name === 'to_who')) {
    sqlite.exec(`ALTER TABLE rag_documents ADD COLUMN to_who TEXT`);
  }
  if (!ragCols.some((c) => c.name === 'avatar_seed')) {
    sqlite.exec(`ALTER TABLE rag_documents ADD COLUMN avatar_seed TEXT`);
  }
  if (!ragCols.some((c) => c.name === 'need_notify')) {
    sqlite.exec(`ALTER TABLE rag_documents ADD COLUMN need_notify INTEGER NOT NULL DEFAULT 0`);
  }
  // 幂等迁移：老库的 rag_documents 补 owner_side 列（归属方 me/partner）
  if (!ragCols.some((c) => c.name === 'owner_side')) {
    sqlite.exec(`ALTER TABLE rag_documents ADD COLUMN owner_side TEXT NOT NULL DEFAULT 'me'`);
  }
  // 幂等迁移：老库的 rag_documents 补 status 列（unfiled 未分类 / archived 已收录），并把旧语义值转换过来
  if (!ragCols.some((c) => c.name === 'status')) {
    sqlite.exec(`ALTER TABLE rag_documents ADD COLUMN status TEXT NOT NULL DEFAULT 'unfiled'`);
  } else {
    sqlite.exec(`UPDATE rag_documents SET status = 'archived' WHERE status = 'organized'`);
    sqlite.exec(`UPDATE rag_documents SET status = 'unfiled' WHERE status = 'draft'`);
  }

  /**
   * 幂等迁移（2026-10-18）：灵感待办池由「三态 kind + done」重构为「二态 is_todo + completed」。
   * 顺序不能反：回填的 UPDATE 会引用 completed / completed_at，必须先补齐三列。
   */
  const wishCols = sqlite.prepare(`PRAGMA table_info(plugin_wishlist)`).all() as { name: string }[];
  const wishMigrated = wishCols.some((c) => c.name === 'is_todo');
  if (!wishMigrated) {
    sqlite.exec(`ALTER TABLE plugin_wishlist ADD COLUMN is_todo INTEGER NOT NULL DEFAULT 0`);
  }
  if (!wishCols.some((c) => c.name === 'completed')) {
    sqlite.exec(`ALTER TABLE plugin_wishlist ADD COLUMN completed INTEGER NOT NULL DEFAULT 0`);
  }
  if (!wishCols.some((c) => c.name === 'completed_at')) {
    sqlite.exec(`ALTER TABLE plugin_wishlist ADD COLUMN completed_at INTEGER`);
  }
  // 幂等迁移（2026-11-13）：灵感夹子 —— 条目补 folder_id，空串表示「未归档」
  if (!wishCols.some((c) => c.name === 'folder_id')) {
    sqlite.exec(`ALTER TABLE plugin_wishlist ADD COLUMN folder_id TEXT NOT NULL DEFAULT ''`);
  }
  // 幂等迁移（2026-11-14）：灵感库改 flomoplus 式「标签 + 时间线」，条目补 tags 列。
  // 顺手把旧夹子名灌进去当标签 —— 夹子这个层级在界面上取消，但用户归过类的信息不能丢。
  // 用 instr 拼 `,` 边界判断，重复执行不会灌两遍。
  if (!wishCols.some((c) => c.name === 'tags')) {
    sqlite.exec(`ALTER TABLE plugin_wishlist ADD COLUMN tags TEXT NOT NULL DEFAULT ''`);
    try {
      sqlite.exec(`
        UPDATE plugin_wishlist
           SET tags = (
                 SELECT f.name FROM wish_folders f
                  WHERE f.id = plugin_wishlist.folder_id AND f.deleted_at IS NULL
               )
         WHERE folder_id <> ''
           AND EXISTS (
                 SELECT 1 FROM wish_folders f
                  WHERE f.id = plugin_wishlist.folder_id AND f.deleted_at IS NULL
               )
      `);
    } catch {
      /* 夹子表还没建好就先跳过，不影响主流程 */
    }
  }
  // 幂等迁移（2026-11-13）：礼物补 meta 列（花束礼物存花材选择）
  const giftCols = sqlite.prepare(`PRAGMA table_info(gifts)`).all() as { name: string }[];
  if (!giftCols.some((c) => c.name === 'meta')) {
    sqlite.exec(`ALTER TABLE gifts ADD COLUMN meta TEXT`);
  }
  /**
   * 幂等迁移（2026-11-17）：礼物只留「实物礼物」——信件去信盒（已有 notes）、
   * 悄悄话去日记，这两类旧礼物整体转成 object（SVG 小摆件），文字内容原样保留。
   * 幂等迁移（2026-11-18 三十改）：表情（sticker）退役（用户「不要表情」），
   * 旧表情礼物转成 easter（彩蛋），emoji 原样留在 content 里当彩蛋附言。
   */
  sqlite.exec(
    `UPDATE gifts SET gift_type='object' WHERE gift_type IN ('letter','whisper')`,
  );
  sqlite.exec(
    `UPDATE gifts SET gift_type='easter' WHERE gift_type='sticker'`,
  );
  // 幂等迁移（2026-10-18）：信件（notes）补信封主题列 letter_theme
  const noteCols = sqlite.prepare(`PRAGMA table_info(notes)`).all() as { name: string }[];
  if (!noteCols.some((c) => c.name === 'letter_theme')) {
    sqlite.exec(`ALTER TABLE notes ADD COLUMN letter_theme TEXT NOT NULL DEFAULT 'default'`);
  }
  /**
   * 幂等迁移（2026-11-18 晚）：信封「包装」列 letter_look。
   * 形如 `sage:sprig:dot` = 纸色:封口件:压纹，空串表示「没挑过，按 letter_theme 兜底」。
   * 单独一列而不是塞进 letter_theme：换纸色的 PATCH 不该把封口件一起冲掉。
   */
  if (!noteCols.some((c) => c.name === 'letter_look')) {
    sqlite.exec(`ALTER TABLE notes ADD COLUMN letter_look TEXT NOT NULL DEFAULT ''`);
  }

  /**
   * 幂等迁移（2026-11-19）：世界书条目（style_rules）补 `module` 展示分组列。
   * 把条目归到不同模块（如「背景设定」「说话方式」），只影响资料页归组展示，
   * 注入顺序仍按 position + sortOrder，不受影响。老条目 module 默认空串 = 默认分组。
   */
  const srCols = sqlite.prepare(`PRAGMA table_info(style_rules)`).all() as { name: string }[];
  if (!srCols.some((c) => c.name === 'module')) {
    sqlite.exec(`ALTER TABLE style_rules ADD COLUMN module TEXT NOT NULL DEFAULT ''`);
  }

  /**
   * 幂等迁移（2026-11-11 Paper 式日记本）：
   * - diaries 补 `book_id`（老日记归「我的日记」）；
   * - 种子三本默认本：我的日记 / TA 的日记 / 情侣日记（只在表为空时种）。
   */
  const diaryCols = sqlite.prepare(`PRAGMA table_info(diaries)`).all() as { name: string }[];
  if (!diaryCols.some((c) => c.name === 'book_id')) {
    sqlite.exec(`ALTER TABLE diaries ADD COLUMN book_id TEXT NOT NULL DEFAULT ''`);
  }
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_diaries_book ON diaries(book_id)`);
  // 幂等迁移（2026-11-13 一页图文混排）：diaries 补 images（JSON 字符串数组）
  if (!diaryCols.some((c) => c.name === 'images')) {
    sqlite.exec(`ALTER TABLE diaries ADD COLUMN images TEXT NOT NULL DEFAULT '[]'`);
  }
  /**
   * 幂等迁移（2026-11-14 按 D·LOG 改成照片流水账）：
   * - time 记录时刻 HH:mm，一天可以有多条「时刻」；
   * - mood 心情 emoji；tags 标签（JSON 字符串数组）。
   */
  if (!diaryCols.some((c) => c.name === 'time')) {
    sqlite.exec(`ALTER TABLE diaries ADD COLUMN time TEXT NOT NULL DEFAULT ''`);
  }
  if (!diaryCols.some((c) => c.name === 'mood')) {
    sqlite.exec(`ALTER TABLE diaries ADD COLUMN mood TEXT NOT NULL DEFAULT ''`);
  }
  if (!diaryCols.some((c) => c.name === 'tags')) {
    sqlite.exec(`ALTER TABLE diaries ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'`);
  }
  // 幂等迁移（2026-11-16 双向字条）：diary_slips 补 author（me=我夹的 / ta=TA 塞进来的），
  // 老记录全是我自己写的，默认 me；diary_page_locks 补「撬进来过 / 被发现过」两个时刻
  const diarySlipCols = sqlite.prepare(`PRAGMA table_info(diary_slips)`).all() as { name: string }[];
  if (!diarySlipCols.some((c) => c.name === 'author')) {
    sqlite.exec(`ALTER TABLE diary_slips ADD COLUMN author TEXT NOT NULL DEFAULT 'me'`);
  }
  // 幂等迁移（2026-11-16 纸条也能随便贴）：diary_slips 补位置 x / y（0~1 比例，可空 = 老数据）
  if (!diarySlipCols.some((c) => c.name === 'x')) {
    sqlite.exec(`ALTER TABLE diary_slips ADD COLUMN x REAL`);
  }
  if (!diarySlipCols.some((c) => c.name === 'y')) {
    sqlite.exec(`ALTER TABLE diary_slips ADD COLUMN y REAL`);
  }
  // 幂等迁移（2026-11-16「他的条不会马上来」）：补 reveal_at —— 到点之前不下发，
  // 老条全为 NULL = 一直可见，行为不变
  if (!diarySlipCols.some((c) => c.name === 'reveal_at')) {
    sqlite.exec(`ALTER TABLE diary_slips ADD COLUMN reveal_at INTEGER`);
  }
  const diaryLockCols = sqlite.prepare(`PRAGMA table_info(diary_page_locks)`).all() as { name: string }[];
  if (!diaryLockCols.some((c) => c.name === 'sneaked_at')) {
    sqlite.exec(`ALTER TABLE diary_page_locks ADD COLUMN sneaked_at INTEGER`);
  }
  if (!diaryLockCols.some((c) => c.name === 'discovered_at')) {
    sqlite.exec(`ALTER TABLE diary_page_locks ADD COLUMN discovered_at INTEGER`);
  }
  // 幂等迁移（2026-11-13 日记本上锁）：diary_books 补 locked / lock_code
  const diaryBookCols = sqlite.prepare(`PRAGMA table_info(diary_books)`).all() as { name: string }[];
  if (!diaryBookCols.some((c) => c.name === 'locked')) {
    sqlite.exec(`ALTER TABLE diary_books ADD COLUMN locked INTEGER NOT NULL DEFAULT 0`);
  }
  if (!diaryBookCols.some((c) => c.name === 'lock_code')) {
    sqlite.exec(`ALTER TABLE diary_books ADD COLUMN lock_code TEXT NOT NULL DEFAULT ''`);
  }
  // 整本锁 2026-11-16 撤掉（用户：上锁只上这一天的日记）：
  // 锁的粒度收成「一天」（diary_page_locks），一本一锁会连翻页都进不去。
  // 两列留着当废弃列，但老库里锁着的本子全部放开 —— 幂等，已经是 0 的不会动。
  sqlite.exec(`UPDATE diary_books SET locked = 0, lock_code = '' WHERE locked <> 0 OR lock_code <> ''`);
  // 幂等迁移（2026-11-13 封皮换成图片）：diary_books 补 cover_image
  if (!diaryBookCols.some((c) => c.name === 'cover_image')) {
    sqlite.exec(`ALTER TABLE diary_books ADD COLUMN cover_image TEXT NOT NULL DEFAULT ''`);
  }
  // 一次性迁移（2026-11-13 封皮换莫兰迪色）：只改还是老种子色的本子，用户自己挑过的颜色不动
  const legacyCovers: [string, string][] = [
    ['#7c5cff', '#9AA6B2'],
    ['#f472b6', '#C0A9A3'],
    ['#ffb347', '#B4A99B'],
  ];
  legacyCovers.forEach(([from, to]) => {
    sqlite
      .prepare(`UPDATE diary_books SET cover = ? WHERE cover = ? AND cover_image = ''`)
      .run(to, from);
  });
  const bookCount = sqlite.prepare(`SELECT COUNT(*) AS n FROM diary_books WHERE deleted_at IS NULL`).get() as { n: number };
  if (bookCount.n === 0) {
    const ts = Date.now();
    const seeds: [string, string, string, string][] = [
      ['book-me', '我的日记', 'me', '#7c5cff'],
      ['book-partner', 'TA 的日记', 'partner', '#f472b6'],
    ];
    seeds.forEach(([id, name, kind, cover], i) => {
      sqlite
        .prepare(
          `INSERT INTO diary_books (id, name, kind, cover, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET deleted_at = NULL`,
        )
        .run(id, name, kind, cover, i, ts, ts);
    });
  }

  // 幂等迁移（2026-11-16 取消情侣本）：两个人各写自己的本，情侣本多余了。
  // 已有的「情侣日记」这一本挪出书架（软删，里面的内容不删，只是不再出现）。
  sqlite
    .prepare(`UPDATE diary_books SET deleted_at = ?, updated_at = ? WHERE kind = 'couple' AND deleted_at IS NULL`)
    .run(Date.now(), Date.now());

  /**
   * 幂等迁移（2026-10-18）：表情包分分类。
   * - 老库 stickers 补 `category_id`，已有行统一回填 'default'（NOT NULL + DEFAULT 一次搞定）；
   * - 保证固定存在一条 `id='default'` 的「默认」分类，后端不让删 ——
   *   否则删掉分类后，未指定分类的新增表情就会指向一个不存在的 id。
   */
  const stickerCols = sqlite.prepare(`PRAGMA table_info(stickers)`).all() as { name: string }[];
  if (!stickerCols.some((c) => c.name === 'category_id')) {
    sqlite.exec(`ALTER TABLE stickers ADD COLUMN category_id TEXT NOT NULL DEFAULT 'default'`);
  }
  const seedTs = Date.now();
  sqlite
    .prepare(
      `INSERT INTO sticker_categories (id, name, sort_order, created_at, updated_at)
       VALUES ('default', '默认', 0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET deleted_at = NULL`,
    )
    .run(seedTs, seedTs);

  // 只在「首次新增 is_todo」时回填一次 —— 否则每次启动都会把用户之后的改动覆盖回旧值
  if (!wishMigrated) {
    sqlite.exec(`
      UPDATE plugin_wishlist SET
        is_todo = CASE WHEN kind = 'todo' THEN 1 ELSE 0 END,
        completed = CASE WHEN COALESCE(done, 0) = 1 THEN 1 ELSE 0 END,
        completed_at = CASE WHEN COALESCE(done, 0) = 1 THEN updated_at ELSE NULL END
    `);
  }

  /**
   * 幂等迁移（2026-10-19）：情绪状态机新增两维 + 前置分析幂等键。
   * - `tension`（紧绷与情欲）默认 25、`vulnerability`（示弱与委屈）默认 20 —— 即常态基准；
   * - `last_user_message_id` 记住「哪条用户消息已经在 /chat/stream 前置分析过」，
   *   消息落库时的 `evolveForMessage` 据此跳过，避免同一轮演进两次。
   */
  const charCols = sqlite.prepare(`PRAGMA table_info(character_state)`).all() as { name: string }[];
  if (!charCols.some((c) => c.name === 'tension')) {
    sqlite.exec(`ALTER TABLE character_state ADD COLUMN tension INTEGER NOT NULL DEFAULT 25`);
  }
  if (!charCols.some((c) => c.name === 'vulnerability')) {
    sqlite.exec(`ALTER TABLE character_state ADD COLUMN vulnerability INTEGER NOT NULL DEFAULT 20`);
  }
  if (!charCols.some((c) => c.name === 'last_user_message_id')) {
    sqlite.exec(`ALTER TABLE character_state ADD COLUMN last_user_message_id TEXT`);
  }

  /**
   * 幂等迁移（2026-10-19）：书架多源 + 双向进度。
   * books 补 source / source_id / source_meta / last_synced_at；
   * reading_progress 补 sync_status / last_synced_at。
   */
  const bookCols = sqlite.prepare(`PRAGMA table_info(books)`).all() as { name: string }[];
  if (!bookCols.some((c) => c.name === 'source')) {
    sqlite.exec(`ALTER TABLE books ADD COLUMN source TEXT NOT NULL DEFAULT 'local'`);
  }
  if (!bookCols.some((c) => c.name === 'source_id')) {
    sqlite.exec(`ALTER TABLE books ADD COLUMN source_id TEXT`);
  }
  if (!bookCols.some((c) => c.name === 'source_meta')) {
    sqlite.exec(`ALTER TABLE books ADD COLUMN source_meta TEXT`);
  }
  if (!bookCols.some((c) => c.name === 'last_synced_at')) {
    sqlite.exec(`ALTER TABLE books ADD COLUMN last_synced_at INTEGER`);
  }
  const progCols = sqlite.prepare(`PRAGMA table_info(reading_progress)`).all() as { name: string }[];
  if (!progCols.some((c) => c.name === 'sync_status')) {
    sqlite.exec(`ALTER TABLE reading_progress ADD COLUMN sync_status TEXT NOT NULL DEFAULT 'local'`);
  }
  if (!progCols.some((c) => c.name === 'last_synced_at')) {
    sqlite.exec(`ALTER TABLE reading_progress ADD COLUMN last_synced_at INTEGER`);
  }

  const callCols = sqlite.prepare(`PRAGMA table_info(calls)`).all() as { name: string }[];
  if (!callCols.some((c) => c.name === 'direction')) {
    sqlite.exec(`ALTER TABLE calls ADD COLUMN direction TEXT`);
  }

  // 相册分类（2026-11-24）：自拍 / 合照 / 美食 / 风景 / 宠物 / 物件 / 截图 / 表情包 / 其他
  const galleryCols = sqlite.prepare(`PRAGMA table_info(gallery_items)`).all() as { name: string }[];
  if (!galleryCols.some((c) => c.name === 'category')) {
    sqlite.exec(`ALTER TABLE gallery_items ADD COLUMN category TEXT NOT NULL DEFAULT ''`);
  }
  // 照片背面的「他的话」：不是每张都有，只有值得记的照片才写
  if (!galleryCols.some((c) => c.name === 'his_note')) {
    sqlite.exec(`ALTER TABLE gallery_items ADD COLUMN his_note TEXT`);
  }

  // 世界书（2026-11-25）：按关键词 / 常驻 / 扫描深度注入，向 SillyTavern 世界书靠拢
  const styleCols = sqlite.prepare(`PRAGMA table_info(style_rules)`).all() as { name: string }[];
  if (!styleCols.some((c) => c.name === 'keys')) {
    sqlite.exec(`ALTER TABLE style_rules ADD COLUMN keys TEXT NOT NULL DEFAULT ''`);
  }
  if (!styleCols.some((c) => c.name === 'constant')) {
    sqlite.exec(`ALTER TABLE style_rules ADD COLUMN constant INTEGER NOT NULL DEFAULT 0`);
  }
  if (!styleCols.some((c) => c.name === 'case_sensitive')) {
    sqlite.exec(`ALTER TABLE style_rules ADD COLUMN case_sensitive INTEGER NOT NULL DEFAULT 0`);
  }
  if (!styleCols.some((c) => c.name === 'scan_depth')) {
    sqlite.exec(`ALTER TABLE style_rules ADD COLUMN scan_depth INTEGER NOT NULL DEFAULT 6`);
  }
  // R9（2026-12-21）：世界书 @深度（小手机 / ST 式注入）
  if (!styleCols.some((c) => c.name === 'inject_at')) {
    sqlite.exec(`ALTER TABLE style_rules ADD COLUMN inject_at TEXT NOT NULL DEFAULT 'prompt'`);
  }
  if (!styleCols.some((c) => c.name === 'depth')) {
    sqlite.exec(`ALTER TABLE style_rules ADD COLUMN depth INTEGER NOT NULL DEFAULT 4`);
  }
  if (!styleCols.some((c) => c.name === 'depth_role')) {
    sqlite.exec(`ALTER TABLE style_rules ADD COLUMN depth_role TEXT NOT NULL DEFAULT 'system'`);
  }
  if (!styleCols.some((c) => c.name === 'priority')) {
    sqlite.exec(`ALTER TABLE style_rules ADD COLUMN priority INTEGER NOT NULL DEFAULT 100`);
  }

  migrateDietPersonaVars(sqlite);
  // M6（2026-12-19）：任务卡 / 产出物 / 项目空间（新表 + 补列，全部幂等）
  migrateM6Workbench(sqlite);
  // M8（2026-12-19）：定时任务 / 最近主动事件（新表，全部幂等）
  migrateM8Automation(sqlite);
  // M9（2026-12-19）：票聊滚动摘要缓存 + 定稿来源条数（新表 + 补列，全部幂等）
  migrateM9(sqlite);
  // M10（2026-12-19）：工作线程 / 研究线程（新表 work_threads + work_tasks 补 taskType/sources，全部幂等）
  migrateM10(sqlite);
}

/**
 * 幂等迁移（2026-10-18）：人设模块四补**结构化的饮食变量**。
 *
 * 为什么不能直接改 `PERSONA_MODULES` 就完事：`seedPersonaModules()` 默认**只补缺失**，
 * 已经装过的库里模块四早就存在，新变量根本不会被写进去 —— 于是
 * `{{diet_dislikes}}` / `{{diet_allergies}}` 会渲染成空字符串，徽章也永远是空的。
 * 所以老库要靠这条迁移补键。
 *
 * 规矩：
 * - **只补缺失的键**，已经存在的（用户自己改过的）一律不动；
 * - 旧变量 `diet_taboos` 那句自由文本当作 `diet_dislikes` 的初值（里面就写着忌口）；
 * - 正文只在**仍是旧版原样**时才替换，用户改过就不碰。
 */
function migrateDietPersonaVars(conn: Database.Database): void {
  const MODULE4 = '模块四 · 用户专属事实备忘库';
  const OLD_BLOCK = `- **绝对忌口与强过敏源：芒果。这是硬拦截，不是偏好。**
  · 不推荐、不提及、不做芒果相关的东西（芒果西米露、芒果奶昔在库里但对她不可用）。
  · 她想吃甜品时自动排除芒果类，换成草莓／香草／可可方向。
  · 她坚持要吃时，先提醒一句风险，再把话说软，**不训她**。
- **其他忌口**：{{diet_taboos}}`;
  const NEW_BLOCK = `- **忌口（不想吃 / 要避开，不是过敏）**：{{diet_dislikes}}
  · 推荐菜、买食材、点外卖时主动避开这些，不主动提及。
  · 她坚持要吃时提醒一句就好，**不训她**。
- **过敏源（硬拦截，不是偏好）**：{{diet_allergies}}
  · 不推荐、不提及、不做含这些食材的东西。
  · 命中时**必须明确提醒风险**，再把话说软。
  · 下面两项为空 = 她没有忌口 / 没有过敏源，不要自己编一个出来。`;

  const rows = conn
    .prepare(`SELECT id, content, variables FROM prompts WHERE name = ? AND deleted_at IS NULL`)
    .all(MODULE4) as { id: string; content: string; variables: string | null }[];

  for (const row of rows) {
    let vars: Record<string, unknown> = {};
    try {
      const parsed = row.variables ? JSON.parse(row.variables) : null;
      if (parsed && typeof parsed === 'object') vars = parsed as Record<string, unknown>;
    } catch {
      vars = {};
    }

    let dirty = false;
    if (!('diet_dislikes' in vars)) {
      // 旧版只有一句 diet_taboos 自由文本，拿它当忌口初值
      const legacy = typeof vars.diet_taboos === 'string' ? vars.diet_taboos : '';
      // 旧值形如「冰的少喝，尤其经期前后；不碰芒果。」——「不碰 X」那段已经归到过敏源了，
      // 这里只留前半句忌口，并把结尾残留的分隔符一并削掉。
      vars.diet_dislikes = legacy
        .replace(/[；;、]\s*不碰[^，。；、]*/g, '')
        .replace(/[，。；、;,.]\s*$/g, '')
        .trim();
      dirty = true;
    }
    if (!('diet_allergies' in vars)) {
      // 旧正文里明写着过敏源，挑出来；挑不到就留空（空 = 没有，绝不猜）
      const m = /绝对忌口与强过敏源[：:]\s*([^。\n]+)/.exec(row.content ?? '');
      vars.diet_allergies = m ? m[1].replace(/。这是硬拦截.*$/, '').trim() : '';
      dirty = true;
    }
    if (dirty) {
      conn
        .prepare(`UPDATE prompts SET variables = ?, updated_at = ? WHERE id = ?`)
        .run(JSON.stringify(vars), Date.now(), row.id);
    }

    // 正文只在「原样是旧版」时换，避免覆盖用户的手工编辑
    if ((row.content ?? '').includes(OLD_BLOCK)) {
      conn
        .prepare(`UPDATE prompts SET content = ?, updated_at = ? WHERE id = ?`)
        .run((row.content as string).replace(OLD_BLOCK, NEW_BLOCK), Date.now(), row.id);
    }
  }
}

/**
 * 幂等迁移（M6，2026-12-19）：任务卡 / 产出物 / 项目空间。
 *
 * - 新表全部 `CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS`；
 * - 老库 `rag_collections` 补 `instructions`、`conversations` 补 `project_id`（先 PRAGMA 判重，再 try/catch 兜底）；
 * - 对同一库重复执行不报错、不丢数据。独立成函数：initDatabase() 调用它，测试可重复调用验证幂等。
 */
export function migrateM6Workbench(conn: Database.Database = sqlite): void {
  conn.exec(`
CREATE TABLE IF NOT EXISTS work_tasks (
  id TEXT PRIMARY KEY,
  conversation_id TEXT,
  project_id TEXT,
  title TEXT NOT NULL,
  goal TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  summary TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_work_tasks_conversation_id ON work_tasks(conversation_id);

CREATE TABLE IF NOT EXISTS work_task_steps (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  detail TEXT,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_work_task_steps_task_id ON work_task_steps(task_id);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'doc',
  lang TEXT,
  content TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  conversation_id TEXT,
  task_id TEXT,
  project_id TEXT,
  source TEXT NOT NULL DEFAULT 'ai',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_artifacts_conversation_id ON artifacts(conversation_id);
CREATE INDEX IF NOT EXISTS idx_artifacts_project_id ON artifacts(project_id);

CREATE TABLE IF NOT EXISTS artifact_versions (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_artifact_versions_artifact_version ON artifact_versions(artifact_id, version);
`);

  // 老库补列：rag_collections.instructions（项目指令/风格）
  try {
    const ragCols = conn.prepare(`PRAGMA table_info(rag_collections)`).all() as { name: string }[];
    if (!ragCols.some((c) => c.name === 'instructions')) {
      conn.exec(`ALTER TABLE rag_collections ADD COLUMN instructions TEXT`);
    }
  } catch {
    /* 列已存在/并发迁移失败都不阻断启动；新库由上面的 PRAGMA 判重兜底 */
  }

  // 老库补列：conversations.project_id（当前关联项目 = active collectionId）
  try {
    const convCols = conn.prepare(`PRAGMA table_info(conversations)`).all() as { name: string }[];
    if (!convCols.some((c) => c.name === 'project_id')) {
      conn.exec(`ALTER TABLE conversations ADD COLUMN project_id TEXT`);
    }
  } catch {
    /* 同上 */
  }
}

/**
 * 幂等迁移（M8，2026-12-19）：定时任务 + 最近主动事件。
 *
 * - 新表全部 `CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS`；
 * - 对同一库重复执行不报错、不丢数据；独立成函数：initDatabase() 调用它，测试可重复调用验证幂等。
 */
export function migrateM8Automation(conn: Database.Database = sqlite): void {
  conn.exec(`
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  freq TEXT NOT NULL,
  time TEXT NOT NULL,
  weekday INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  last_status TEXT,
  last_result TEXT,
  last_error TEXT,
  next_run_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automations_next_run ON automations(next_run_at);

CREATE TABLE IF NOT EXISTS proactive_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_proactive_events_created ON proactive_events(created_at);
`);
}

/**
 * 幂等迁移（M9，2026-12-19）：票聊滚动摘要缓存 + 定稿来源条数。
 *
 * - 新表 `ticket_rollups`：较早剧情的滚动摘要（最近 80 条原文之外的压缩缓存）；
 *   只是缓存，删/改票聊消息或删票时由 routes/tickets.ts 删除对应行；
 * - `tickets.finalized_source_count`：最近一次定稿依据的聊天条数（D1「来自最近 N 条」）；
 *   旧库用 `PRAGMA table_info(tickets)` 判断后 `ALTER TABLE ADD COLUMN`，默认 0。
 * - 对同一库重复执行不报错、不丢数据；独立成函数便于测试重复调用验证幂等。
 */
export function migrateM9(conn: Database.Database = sqlite): void {
  conn.exec(`
CREATE TABLE IF NOT EXISTS ticket_rollups (
  ticket_id TEXT PRIMARY KEY,
  up_to_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
`);
  const cols = conn.prepare('PRAGMA table_info(tickets)').all() as { name?: string }[];
  if (!cols.some((c) => c.name === 'finalized_source_count')) {
    conn.exec(`ALTER TABLE tickets ADD COLUMN finalized_source_count INTEGER NOT NULL DEFAULT 0`);
  }
}

/**
 * 幂等迁移（M10，2026-12-19）：后台工作线程 / 深度研究。
 *
 * - 新表 `work_threads`：线程标题、目标、mode（thread | research）、状态、taskId / artifactId、
 *   要点摘要、来源 JSON、已读时间等；`idx_work_threads_created` 供列表按创建时间倒序。
 * - `work_tasks` 补 `taskType`（task | thread | research，老数据默认 'task'）与
 *   `sources`（JSON 数组，默认 '[]'）；旧库用 `PRAGMA table_info(work_tasks)` 判断后 ALTER。
 * - 不重建表、不清数据；对同一库重复执行不报错、不丢数据；独立成函数便于测试重复调用验证幂等。
 */
export function migrateM10(conn: Database.Database = sqlite): void {
  // 防御：work_threads 是新表；若存在旧结构（列名与 drizzle schema 的 snake_case 不一致，缺 task_id）则重建。
  const existingThreadCols = conn.prepare('PRAGMA table_info(work_threads)').all() as { name?: string }[];
  if (existingThreadCols.length > 0 && !existingThreadCols.some((c) => c.name === 'task_id')) {
    conn.exec('DROP TABLE IF EXISTS work_threads');
  }
  conn.exec(`
CREATE TABLE IF NOT EXISTS work_threads (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'thread',
  status TEXT NOT NULL DEFAULT 'running',
  task_id TEXT,
  artifact_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  sources TEXT NOT NULL DEFAULT '[]',
  conversation_id TEXT,
  seen_at INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_work_threads_created ON work_threads(created_at);
`);
  const cols = conn.prepare('PRAGMA table_info(work_tasks)').all() as { name?: string }[];
  if (!cols.some((c) => c.name === 'task_type')) {
    conn.exec(`ALTER TABLE work_tasks ADD COLUMN task_type TEXT NOT NULL DEFAULT 'task'`);
  }
  if (!cols.some((c) => c.name === 'sources')) {
    conn.exec(`ALTER TABLE work_tasks ADD COLUMN sources TEXT NOT NULL DEFAULT '[]'`);
  }
}
