/**
 * 空想书典 · 设定 —— 全局常量（架构师冻结；与 docs/CONTRACTS.md 保持一致）。
 * 本文件零依赖、零 DOM，供 core / store / view 共同引用。
 */

/** 插件 data.json 的数据版本。结构变更时必须递增并在 store/data-normalize.ts 写迁移。 */
export const LORE_DATA_VERSION = 1

/** 插件生成的节点块 ID 前缀：`^rl-xxxxxx`（不含 ^）。 */
export const RL_BLOCK_ID_PREFIX = 'rl-'
/** 插件生成的节点块 ID 随机部分长度（base36 小写）。 */
export const RL_BLOCK_ID_LENGTH = 6
/** data.json 中节点元数据键的分隔符：`${docPath}#${blockId}`。 */
export const META_KEY_SEP = '#'

/** 解析列表缩进时 Tab 停靠的列宽（与 Obsidian 默认 Tab 宽度一致；真实笔记 `浮世地域集.md` 以 4 列为准）。 */
export const DEFAULT_TAB_SIZE = 4
/** Markdown 写回防抖（毫秒）。 */
export const AUTOSAVE_DEBOUNCE_MS = 350
/** data.json（meta / ui / settings）保存防抖（毫秒）。 */
export const DATA_SAVE_DEBOUNCE_MS = 200

/** 每篇笔记的撤销历史上限（步）。 */
export const HISTORY_LIMIT = 60
/** 文本输入合并窗口（毫秒）：同一 group 在此窗口内只记一次快照。 */
export const HISTORY_TEXT_GROUP_MS = 1200

/** 节点标签数量与单个标签长度上限（对齐桌面端 mubuSetTags）。 */
export const MAX_TAGS_PER_NODE = 12
export const MAX_TAG_LENGTH = 20
/** 关系标签 / 描述长度上限。 */
export const MAX_RELATION_LABEL_LENGTH = 24
export const MAX_RELATION_DESCRIPTION_LENGTH = 240
/** 关系行里对端节点标题 / 反向链接摘录的截断长度。 */
export const RELATION_TITLE_MAX_LENGTH = 40
export const BACKLINK_EXCERPT_MAX_LENGTH = 160
/** 摘要列 / 阅读视图叶子摘要的截断长度。 */
export const SUMMARY_TEXT_MAX_LENGTH = 90
/** 反向链接来源节点文本截断长度。 */
export const BACKLINK_SOURCE_MAX_LENGTH = 120
/** 后退/前进历史栈上限。 */
export const NAV_HISTORY_LIMIT = 50

/** 大纲工具栏文字颜色（8 色，移植自桌面端 MubuView.vue）。 */
export const EDITOR_TEXT_COLORS = [
  '#3c3427',
  '#8c6f4e',
  '#c0392b',
  '#d35400',
  '#27ae60',
  '#2980b9',
  '#8e44ad',
  '#7f8c8d',
] as const
/** 大纲工具栏底色（6 色，移植自桌面端 MubuView.vue）。 */
export const EDITOR_HIGHLIGHT_COLORS = [
  '#fff3a3',
  '#ffd6a5',
  '#ffa8a8',
  '#b8f2c9',
  '#a8d8ff',
  '#e0c3fc',
] as const

/** 单张图片导入大小上限（字节）。 */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
/** 支持导入/渲染的图片扩展名（小写，不含点）。 */
export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] as const
/** 行内图片未指定宽度时的布局估算宽度（px）。 */
export const DEFAULT_IMAGE_WIDTH = 240

/** 设置默认值。 */
export const DEFAULT_SETTINGS_FOLDER = '设定'
export const DEFAULT_ATTACHMENT_FOLDER = ''
export const DEFAULT_ATTACHMENT_SUBFOLDER = '附件'
export const DEFAULT_BACKUP_FOLDER = 'backups'
export const DEFAULT_VIEW_MODE = 'write' as const
export const DEFAULT_TREE_DIRECTION = 'single' as const
export const DEFAULT_TREE_EDGE_STYLE = 'elbow' as const

/** 设置值合法范围。 */
export const MIN_TAB_SIZE = 1
export const MAX_TAB_SIZE = 8
export const MIN_AUTOSAVE_DELAY = 100
export const MAX_AUTOSAVE_DELAY = 5000
export const MIN_HISTORY_LIMIT = 10
export const MAX_HISTORY_LIMIT = 200

/** 插件数据在 `.obsidian/plugins/reverie-lore/` 下的备份子目录（相对插件目录）。 */
export const PLUGIN_BACKUP_ROOT = 'backups'
