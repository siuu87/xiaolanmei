/**
 * M5（E2）聊天工具架静态清单。
 *
 * 这里只放「点一下就能填进输入框」的意图模板：
 * - 每个工具项带 `template`（直接进输入框，用户补充后发送，永远不自动发送）；
 * - `toolName` 与后端真实工具名一一对应（builtin 见 `后端/src/tools/registry.ts`，
 *   code 见 `后端/src/agent/codeTools.ts`）；后端没有的工具不放进来。
 * - `icon` 用 lucide 组件；`label` 同时作为工具调用进度卡 / 工作台 / 调用记录里的中文名。
 */
import {
  BookMarked,
  CalendarRange,
  FileText,
  FolderOpen,
  Gift,
  Github,
  Globe,
  Heart,
  ListTodo,
  Pencil,
  Phone,
  Search,
  SlidersHorizontal,
  StickyNote,
  Terminal,
  Ticket,
  ClipboardList,
  type LucideIcon,
} from 'lucide-react';

export type RackToolKind = 'builtin' | 'code';

export interface RackItem {
  /** 稳定短 key：`data-testid="rack-<key>"`，与 toolName 保持一致便于对照 */
  key: string;
  label: string;
  hint: string;
  icon?: LucideIcon;
  /** 点击后填进输入框的意图模板（不自动发送） */
  template: string;
  toolName: string;
  kind: RackToolKind;
}

export interface RackGroup {
  key: string;
  title: string;
  icon: LucideIcon;
  items: RackItem[];
}

export const TOOL_RACK_GROUPS: RackGroup[] = [
  {
    key: 'research',
    title: '查资料',
    icon: Search,
    items: [
      {
        key: 'web_search',
        label: '联网搜索',
        hint: '查最新消息、资料',
        icon: Search,
        template: '帮我查一下：',
        toolName: 'web_search',
        kind: 'builtin',
      },
      {
        key: 'web_fetch',
        label: '读网页',
        hint: '把链接里的正文读出来',
        icon: Globe,
        template: '帮我读一下这个网页：',
        toolName: 'web_fetch',
        kind: 'builtin',
      },
    ],
  },
  {
    key: 'record',
    title: '记下来',
    icon: StickyNote,
    items: [
      {
        key: 'todo_add',
        label: '记待办',
        hint: '加进待办清单',
        icon: ListTodo,
        template: '帮我记一条待办：',
        toolName: 'todo_add',
        kind: 'builtin',
      },
      {
        key: 'memo_add',
        label: '记笔记',
        hint: '写进备忘录',
        icon: StickyNote,
        template: '记一条笔记：',
        toolName: 'memo_add',
        kind: 'builtin',
      },
      {
        key: 'wishlist_add',
        label: '愿望清单',
        hint: '收进愿望清单',
        icon: Heart,
        template: '记一个愿望：',
        toolName: 'wishlist_add',
        kind: 'builtin',
      },
      {
        key: 'open_source_add',
        label: '开源汇总',
        hint: '加到工作台「开源」汇总',
        icon: Github,
        template: '把这个加到开源汇总：',
        toolName: 'open_source_add',
        kind: 'builtin',
      },
      {
        key: 'save_courses',
        label: '识别课表',
        hint: '把课表存进日程',
        icon: CalendarRange,
        template: '识别一下我的课表：',
        toolName: 'save_courses',
        kind: 'builtin',
      },
    ],
  },
  {
    key: 'life',
    title: '生活',
    icon: Heart,
    items: [
      {
        key: 'send_gift',
        label: '送礼物',
        hint: '挑件礼物送给 TA',
        icon: Gift,
        template: '帮我送一份礼物：',
        toolName: 'send_gift',
        kind: 'builtin',
      },
      {
        key: 'incoming_call',
        label: '给我打电话',
        hint: '让 TA 打给你',
        icon: Phone,
        template: '给我打个电话吧，想说：',
        toolName: 'incoming_call',
        kind: 'builtin',
      },
      {
        key: 'invite_ticket',
        label: '递船票',
        hint: '递一张小剧场船票',
        icon: Ticket,
        template: '递一张船票给我：',
        toolName: 'invite_ticket',
        kind: 'builtin',
      },
      {
        key: 'assign_task',
        label: '布置任务',
        hint: '给 TA 布置一个小任务',
        icon: ClipboardList,
        template: '给我布置一个小任务：',
        toolName: 'assign_task',
        kind: 'builtin',
      },
      {
        key: 'adjust_ui',
        label: '调界面',
        hint: '换主题 / 字体 / 布局',
        icon: SlidersHorizontal,
        template: '帮我调一下界面：',
        toolName: 'adjust_ui',
        kind: 'builtin',
      },
    ],
  },
  {
    key: 'workspace',
    title: '写东西 · 工作区',
    icon: Terminal,
    items: [
      {
        key: 'write_file',
        label: '写文件',
        hint: '在工作区新建 / 覆盖文件',
        icon: FileText,
        template: '在工作区写个文件：',
        toolName: 'write_file',
        kind: 'code',
      },
      {
        key: 'read_file',
        label: '读文件',
        hint: '读取工作区文件内容',
        icon: BookMarked,
        template: '帮我读一下工作区的文件：',
        toolName: 'read_file',
        kind: 'code',
      },
      {
        key: 'edit_file',
        label: '改文件',
        hint: '定位并替换一处内容',
        icon: Pencil,
        template: '帮我改一下工作区的文件：',
        toolName: 'edit_file',
        kind: 'code',
      },
      {
        key: 'list_dir',
        label: '列文件',
        hint: '看看工作区里有什么',
        icon: FolderOpen,
        template: '看看工作区里有什么：',
        toolName: 'list_dir',
        kind: 'code',
      },
      {
        key: 'run_command',
        label: '跑命令',
        hint: '在工作区执行一条命令',
        icon: Terminal,
        template: '跑一下这条命令：',
        toolName: 'run_command',
        kind: 'code',
      },
    ],
  },
];

/** 扁平清单（按分组顺序） */
export const TOOL_RACK_ITEMS: RackItem[] = TOOL_RACK_GROUPS.flatMap((g) => g.items);

const RACK_BY_TOOL: Record<string, RackItem> = Object.fromEntries(
  TOOL_RACK_ITEMS.map((item) => [item.toolName, item]),
);

export function rackItem(toolName: string): RackItem | undefined {
  return RACK_BY_TOOL[toolName];
}

/**
 * 工具中文名：先看工具架映射，再看补充表（内置工具里不在工具架上的），
 * 都没有（例如未知 MCP 工具）就退回原名。
 * 进度卡、工作台权限行、调用记录共用这一份。
 */
export const TOOL_LABELS: Record<string, string> = {
  // —— 工具架上的 ——
  web_search: '联网搜索',
  web_fetch: '读网页',
  todo_add: '记待办',
  memo_add: '记笔记',
  wishlist_add: '愿望清单',
  open_source_add: '加入开源汇总',
  save_courses: '识别课表',
  send_gift: '送礼物',
  incoming_call: '给我打电话',
  invite_ticket: '递船票',
  assign_task: '布置任务',
  adjust_ui: '调界面',
  write_file: '写文件',
  read_file: '读文件',
  edit_file: '改文件',
  list_dir: '列文件',
  run_command: '跑命令',
  // —— 其余内置工具（registry.ts） ——
  memo_update: '改笔记',
  memo_delete: '删笔记',
  memo_organize: '整理笔记',
  set_partner_remark: '改备注',
  open_source_refresh: '检查开源更新',
  revise_invitation: '改邀请',
  withdraw_invitation: '撤回邀请',
  create_game: '开一局游戏',
  list_games: '游戏列表',
  // —— 其余编程工具（codeTools.ts） ——
  search_files: '搜文件',
  git_status: 'Git 状态',
  git_diff: 'Git 差异',
  git_commit: 'Git 提交',
};

/** 中文标签；未知工具用原名 */
export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? RACK_BY_TOOL[name]?.label ?? name;
}
