/**
 * 空想书典 · 设定 —— 数据模型与契约类型（架构师冻结）。
 *
 * 设计要点（与 docs/CONTRACTS.md 第一节一致）：
 * 1. Markdown 笔记是真源：节点树、正文、标题级别、缩进、图片行都写在 `设定/**\/*.md` 里；
 *    `data.json` 只存无法由 Markdown 唯一表达的旁路信息（标签/权重/分类覆盖/关系/UI 状态/设置）。
 * 2. 节点运行时有 `uid`（会话内稳定、不持久化），需要元数据或作为关系/链接端点时才有持久 `blockId`
 *    （Obsidian 块 ID，不带 `^`；插件生成格式为 `rl-` + 6 位 base36 小写，即 Markdown 行尾 `^rl-xxxxxx`）。
 *    普通节点保持干净，不追加块 ID。
 * 3. data.json 的节点元数据键统一为 `${docPath}#${blockId}`（如 `设定/浮世地域集.md#lingneng`）。
 * 4. 本文件只包含类型与文档注释，不包含运行时代码（常量见 constants.ts）。
 */

import type { LoreSettings } from '../settings'

/** 设置类型（定义与默认值位于 src/settings.ts；此处再导出，方便统一从 core/types 引用）。 */
export type { LoreSettings } from '../settings'

/* ============================================================================
 * 一、持久化根结构（data.json）
 * ========================================================================== */

/** Obsidian 插件 `data.json` 的完整结构。 */
export interface LorePluginData {
  /** 数据版本，当前为 1（见 constants.LORE_DATA_VERSION）。 */
  version: number
  settings: LoreSettings
  meta: LoreMeta
  ui: LoreUiState
}

/* ============================================================================
 * 二、权重与领域分类
 * ========================================================================== */

/** 五档条目权重（核心 / 关键 / 标准 / 点缀 / 末节）。 */
export type EntryWeight = 'core' | 'key' | 'standard' | 'accent' | 'trivial'

/** 权重展示与排序元数据（移植自桌面端 lore-weights.js）。 */
export interface EntryWeightMeta {
  id: EntryWeight
  label: string
  en: string
  value: number
  tier: number
  scale: number
  radialMin: number
  radialMax: number
  lodZoom: number
  concept: string
  color: string
}

/** 领域分类（来自桌面端 lore-kinds：place/faction/...；entry 为兜底）。 */
export type LoreKindId =
  | 'place'
  | 'faction'
  | 'rule'
  | 'history'
  | 'object'
  | 'belief'
  | 'tech'
  | 'creature'
  | 'power'
  | 'record'
  | 'resource'
  | 'event'
  | 'entry'

/** 设定集兜底类型（仅 setKindOf 使用，不进入 KINDS）。 */
export type LoreSetKindId = 'container'

/** kindOf / setKindOf 的返回形状。 */
export interface LoreKindMeta {
  kind: LoreKindId | LoreSetKindId
  label: string
  icon: string
}

/* ============================================================================
 * 三、节点与文档（Markdown 真源）
 * ========================================================================== */

/** Markdown 行形态（结构类型，不是领域分类；领域分类见 LoreNode.kind）。 */
export type LoreBlockType =
  | 'bullet' // 列表项 `- 内容`
  | 'quote' // 引用块 `> 内容`（同缩进连续行合并为一个节点）
  | 'heading' // 独立标题行 `# 标题`
  | 'image' // 独立图片行 `![alt](url)` 或 `![[file|width]]`
  | 'empty' // 空列表项 `-`
  | 'text' // 无标记的列表族节点：裸文本行，按 indentCols 正常入树（可带块 ID、可有子节点）

/** UI 标题级别：0 = 正文，1-3 = 标题。 */
export type LoreHeadingLevel = 0 | 1 | 2 | 3

/** 节点运行时 ID：文档内唯一、不持久化。 */
export type LoreNodeUid = string

/** 图片引用（独立图片行或行内图片）。 */
export interface LoreImageRef {
  /** alt 文本（外链 Markdown 图片）；无则为空串。 */
  alt: string
  /** 外链 URL，或仓库内附件路径（`![[...]]` 的目标，可能含子路径）。 */
  target: string
  /** true = Obsidian 嵌入 `![[...]]`；false = Markdown 图片 `![alt](url)`。 */
  embed: boolean
  /** 显示宽度（来自 `![[file|300]]`）；未指定为 null。 */
  width: number | null
  /** 原始图片写法（如 `![image-1](https://...)`、`![[a.png|300]]`）。 */
  raw: string
}

/** 节点与源文本行号的对应关系（用于行级增量写回与未修改行原样保留）。 */
export interface LoreNodeSource {
  /** 源文件起始行（0-based，含）；-1 = 本次会话新建、尚未落盘。 */
  lineStart: number
  /** 源文件结束行（0-based，不含）；多行 quote 的 lineEnd > lineStart + 1；-1 = 新建。 */
  lineEnd: number
  /** 原始行文本（不含 EOL）；多行 quote 为多元素；新建节点为 []。 */
  rawLines: string[]
  /** 本节点前紧邻的空行数量（增量写回保留空行用）。 */
  blankBefore: number
  /** true = rawLines 已失效（内容/标题/块 ID/缩进被修改）；序列化时必须由字段重建该行。 */
  dirty: boolean
}

/** 设定节点（运行时视图）。 */
export interface LoreNode {
  /**
   * 运行时唯一 ID（文档内唯一）。约定：
   * - 解析时：有 blockId 的节点 uid = `b:${blockId}`；无 blockId 的节点按 DFS 顺序分配 `n1`、`n2`…；
   * - 会话内节点获得 blockId 后 **uid 保持不变**，store 维护 `uid <-> blockId` 索引；
   * - 完整重新解析后 uid 按上述规则重算，因此组件不得持久化 uid（持久身份用 blockId 或弱键）。
   */
  uid: LoreNodeUid
  /** 持久块 ID（不含 `^`）；无则为 null。可能是已有 ID（如 `lingneng`）或插件生成的 `rl-xxxxxx`。 */
  blockId: string | null
  /** 所属文档的仓库相对路径（POSIX，如 `设定/浮世地域集.md`）。 */
  docPath: string
  /** 父节点 uid；根节点为 null。 */
  parentId: LoreNodeUid | null
  /** 同级排序（升序；解析时为 index * 1000；值越小越靠前）。 */
  sortOrder: number
  /** 树深度（根节点 0；独立标题的子节点深度 +1，且列表缩进从 0 重新开始）。 */
  depth: number
  /** Markdown 行形态。 */
  blockType: LoreBlockType
  /** 行内 Markdown 正文：不含缩进、列表标记、`### ` 标题前缀与块 ID；quote 多行以 `\n` 连接；image 为图片写法。 */
  markdown: string
  /** 由 markdown 派生的纯文本（检索/摘要/标题用；双链取别名或目标名，图片取 alt 或文件名）。 */
  text: string
  /** 由 markdown 派生的清洗后 HTML（展示用；空节点为 ''）。 */
  html: string
  /** UI 标题级别 0-3：bullet 来自正文 `###` 前缀；heading 为 `min(3, rawLevel)`。 */
  heading: LoreHeadingLevel
  /** 独立标题行的原始 `#` 数量（1-6）；非 heading 节点为 null。 */
  rawLevel: number | null
  /** 本节点涉及的图片引用（独立图片节点为 `[该图片]`；bullet/quote 中的行内图片也收录）。 */
  images: LoreImageRef[]
  /** 绑定标签（从 data.json meta 水合；只读，写入走 store.setNodeTags）。 */
  tags: string[]
  /** 显式权重覆盖（从 meta 水合）；null = 跟随标签推导。 */
  weight: EntryWeight | null
  /** 领域分类覆盖（从 meta 的 `kind` 水合）；null = 由 tags / 名称启发式推导（见 kinds.ts）。 */
  kind: LoreKindId | null
  /** 源行信息（增量写回）。 */
  source: LoreNodeSource
}

/** 文档解析统计（回归测试基线用）。 */
export interface LoreDocumentStats {
  /** 节点总数（含 heading / quote / image / empty / text）。 */
  total: number
  /** 根节点数。 */
  roots: number
  /** 最大深度（根为 0）。 */
  maxDepth: number
  bullets: number
  empties: number
  quotes: number
  headings: number
  images: number
  texts: number
  /** 独立 H1 行数量（含被识别为标题的孤立 H1）。 */
  h1Count: number
  /** 内容行数（按实际行切分；末尾无换行时不含虚构空行）。 */
  lineCount: number
}

/** 源文本元信息（冲突检测 / 自身写入标记 / 增量写回基线）。 */
export interface LoreSourceMeta {
  /** 最近一次读取或自身写入的完整文本。 */
  text: string
  eol: '\n' | '\r\n'
  endsWithNewline: boolean
  /** 文件末尾（最后一个节点之后）的空行数量。 */
  trailingBlankLines: number
  /** hashText(text)（见 hash.ts）。 */
  hash: string
  tabSize: number
  keepEmptyItems: boolean
  loadedAt: number
  /** 读取时的文件 mtime（毫秒）；未知为 null。 */
  mtime: number | null
  /** 读取时的文件字节数；未知为 null。 */
  size: number | null
}

/** 一篇设定笔记（= 一个文档容器；可含 0/1/多个 H1 分区）。 */
export interface LoreDocument {
  /** 仓库相对 POSIX 路径（如 `设定/浮世地域集.md`）。 */
  docPath: string
  /** 文件名（不含 `.md`）。 */
  basename: string
  /** 展示标题：孤立 H1 的纯文本；没有时取 basename。 */
  title: string
  titleSource: 'h1' | 'filename'
  /** 被识别为标题的孤立 H1 原始行；没有则为 null。 */
  titleLine: string | null
  /** 扁平节点列表，按 DFS 前序（与文档行序一致）。 */
  nodes: LoreNode[]
  stats: LoreDocumentStats
  source: LoreSourceMeta
  /** 解析期非致命告警（如重复块 ID 被降级为无块 ID 节点）；加载时汇总到 state.warnings。 */
  warnings: string[]
}

/** 由节点列表派生的索引（每次解析/结构编辑后重建）。 */
export interface LoreNodeIndex {
  /** uid -> node。 */
  byId: Map<LoreNodeUid, LoreNode>
  /** parentUid（null = 根）-> 已按 sortOrder 升序排序的子节点。 */
  children: Map<LoreNodeUid | null, LoreNode[]>
  roots: LoreNode[]
  /** 所有节点（同 document.nodes，供检索/布局使用）。 */
  live: LoreNode[]
}

/** 文档标题模式：'lone-h1' = 首个独立 H1 作为标题行（不入节点树）；'none' = 所有 H1 都是节点。 */
export type LoreTitleMode = 'lone-h1' | 'none'

/** 行内 Markdown 渲染选项（定义于 types.ts，inline-markdown.ts 原样再导出）。 */
export interface InlineRenderOptions {
  /** 默认 true：\n -> <br>。 */
  breaks?: boolean
  /** 把 `![[target]]` 解析为可显示 URL（由 store 的 embed 缓存提供）；返回 null 时 `<img>` 不带 src。 */
  resolveEmbed?: (target: string) => string | null
  /** 双链无别名时的显示文本；默认 linkpath || (subpath 去掉 ^ 后的目标名)。 */
  wikilinkTitle?: (linkpath: string, subpath: string | null) => string | null
}

/** 解析选项。 */
export interface ParseLoreMarkdownOptions {
  /** 写入各节点 docPath 的路径；默认 ''。 */
  docPath?: string
  /** Tab 停靠列宽；默认 4（constants.DEFAULT_TAB_SIZE）。 */
  tabSize?: number
  /** 是否保留空列表项（`kind: 'empty'`）；默认 true。 */
  keepEmptyItems?: boolean
  /**
   * 可选：按 `${docPath}#${blockId}` 水合 tags / weight / kind 到节点。
   * 不传时 tags=[]、weight=null、kind=null。
   */
  meta?: LoreMeta | null
  /**
   * 标题判定模式：
   * - 'auto'（默认）：按启发式自动判定（有列表 && 恰好 1 个独立 H1 && 首个非空行为 H1）；
   * - 'lone-h1'：首个独立 H1 行作为文档标题（不再看 H1 数量/列表数）；找不到 H1 时回退为 'none'；
   * - 'none'：任何 H1 都作为节点，文档标题取文件名。
   * store 必须把首次自动判定结果持久化到 `meta.docs[docPath].titleMode`，之后始终显式传入，避免编辑导致标题翻转。
   */
  titleMode?: LoreTitleMode | 'auto'
  /** 行内渲染选项（store 传入 `resolveEmbed` / `wikilinkTitle`，使 node.html 中的 `![[...]]` 带可用 src）。 */
  inlineOptions?: InlineRenderOptions
}

/** `parseLoreMarkdown` 的返回。 */
export interface ParsedLoreMarkdown {
  /** 标题行（独立 H1）的纯文本；没有则为 null（由 store 回退为文件名）。 */
  title: string | null
  titleLine: string | null
  /** 解析后实际生效的标题模式：'lone-h1' 但未找到 H1 时为 'none'。 */
  titleMode: LoreTitleMode
  titleSource: 'h1' | 'filename'
  nodes: LoreNode[]
  stats: LoreDocumentStats
  eol: '\n' | '\r\n'
  endsWithNewline: boolean
  trailingBlankLines: number
  hash: string
  /** 解析期非致命告警（重复块 ID 降级、非法行等）。 */
  warnings: string[]
}

/**
 * 「可表达树」不变式违规码（见 tree.ts validateLoreTreeInvariants 与 CONTRACTS.md 1.4.6）。
 * 前 8 项为结构级（I1–I5 + 重复 uid），后 8 项为内容级（I6：行分类往返）。
 */
export type LoreTreeInvariantViolationCode =
  | 'cycle' // 父链成环 / 节点不可达
  | 'missing-parent' // parentId 指向不存在的节点
  | 'duplicate-uid' // 同一 uid 在 nodes 中出现多次（解析器已避免重复 b:<blockId>，此为防线）
  | 'heading-parent' // heading 的父节点既不是 null 也不是 heading
  | 'heading-level' // heading 的 rawLevel 非法，或不大于父 heading 的 rawLevel
  | 'heading-sibling-order' // 同级相邻 heading 的 rawLevel 递增（后一个 > 前一个）
  | 'heading-suffix' // 同一父节点（含根）在 heading 子节点之后又出现非 heading 子节点
  | 'image-leaf' // image 节点拥有子节点
  | 'empty-content' // empty 节点 markdown 非空，或 bullet 节点 markdown 为空
  | 'bullet-heading' // bullet 且 heading=0 时 markdown 以 `#{1,6}\s` 开头（会被误解析为标题前缀）
  | 'text-line' // text 节点 markdown 为空/未 trim，或以 heading/list/quote/image 行首语法开头
  | 'quote-empty' // quote 节点 markdown 为空，或包含空行/未 trim 的行
  | 'image-syntax' // image 节点 markdown 不是完整合法的图片写法
  | 'heading-content' // heading 节点 markdown 为空/未 trim
  | 'block-id-suffix' // markdown 末尾含可被 extractBlockId 识别的 ` ^id`（块 ID 只能经 node.blockId 表达）
  | 'empty-heading' // empty 节点 heading 不为 0

export interface LoreTreeInvariantViolation {
  code: LoreTreeInvariantViolationCode
  uid: LoreNodeUid
  parentUid: LoreNodeUid | null
  message: string
}

/* ============================================================================
 * 四、元数据（data.json meta）
 * ========================================================================== */

/** 单个节点的旁路元数据（键为 `${docPath}#${blockId}`）。 */
export interface LoreNodeMeta {
  /** 绑定标签（去重、≤12 个、每个 ≤20 字）。 */
  tags?: string[]
  /** 显式权重覆盖；缺省/null = 跟随标签推导。 */
  weight?: EntryWeight | null
  /**
   * 兼容字段：标题级别的 Markdown 真源是列表行的 `### ` 前缀或独立 `#` 行。
   * 读取时忽略此字段；写入 meta 时可同步当前 heading 作为缓存，不得反向覆盖 Markdown。
   */
  heading?: LoreHeadingLevel
  /** 领域分类覆盖。 */
  kind?: LoreKindId | null
  /** 图片 UI 状态（纯展示，不写回 Markdown）；键 = 图片 raw 或 target。 */
  imageUi?: Record<string, LoreImageUi>
}

/** 图片展示状态（隐藏 / 自定义宽度；不影响 Markdown 真源）。 */
export interface LoreImageUi {
  hidden?: boolean
  /** 展示宽度覆盖（px）；null/缺省 = 跟随 Markdown 中的宽度。 */
  width?: number | null
}

/** 标签池条目：权重 + 创建时间（标签面板排序依据）。 */
export interface LoreTagMetaEntry {
  weight: EntryWeight
  /** 创建时间（毫秒时间戳）。 */
  createdAt: number
}

/** 兼容旧格式 `{ [name]: createdAt }`（数字）与新格式 `{ [name]: { weight, createdAt } }`。 */
export type LoreTagMetaRaw = Record<string, LoreTagMetaEntry | number>

/** 关联关系端点：设定节点 / 设定集（整篇设定笔记）/ 仓库任意 Markdown 笔记。 */
export type LoreRelationEndpoint =
  | {
      kind: 'node'
      /** 节点所在设定笔记路径。 */
      docPath: string
      /** 节点持久块 ID（不含 `^`）；关系端点必须带块 ID。 */
      blockId: string
    }
  | {
      kind: 'set'
      /** 整篇设定笔记（设定集）路径。 */
      docPath: string
    }
  | {
      kind: 'note'
      /** 仓库任意 Markdown 笔记路径（人物等跨模块对象）。 */
      path: string
    }

export type LoreRelationEndpointKind = LoreRelationEndpoint['kind']

/**
 * 关联关系（单向存储、双向展示）。
 * - `from -> to` 的展示名为 `label`，反向展示名为 `reverseLabel || label`；
 * - 同向同标签同端点视为重复；禁止自连；
 * - 颜色默认 `relColor(label)`，可用 `color` 覆盖。
 */
export interface LoreRelation {
  id: string
  from: LoreRelationEndpoint
  to: LoreRelationEndpoint
  label: string
  reverseLabel?: string
  description?: string
  color?: string
  createdAt?: number
}

/** 关系视图模型（出向在前、入向在后；入向展示反向名）。 */
export interface LoreRelationView {
  relation: LoreRelation
  direction: 'out' | 'in'
  other: LoreRelationEndpoint
  /** 对端标题：设定节点取节点文本截断 40 字；笔记/设定集取标题或 basename。 */
  otherTitle: string
  /** 对端副标题（如所在路径），用于重名消歧。 */
  otherSubtitle?: string
  /** 展示用标签：出向取 `label`；入向取 `reverseLabel || label`。 */
  label: string
  description?: string
  color: string
  icon: string
  /** 对端目标当前是否存在（false = 失效目标，可清理）。 */
  resolved: boolean
  /** 对端为设定节点且可定位时的目标（用于点击跳转 / Peek）。 */
  target?: LoreNodeTarget
}

/** 废弃/失效元数据暂存（文件被删除或外部移除节点时保留，供恢复或清理）。 */
export interface LoreOrphanEntry<T> {
  value: T
  deletedAt: number
}

/** 孤儿元数据仓库：仅在文件删除时写入；节点级删除由历史快照负责恢复。 */
export interface LoreOrphans {
  /** 键 `${docPath}#${blockId}`。 */
  nodes: Record<string, LoreOrphanEntry<LoreNodeMeta>>
  /** 键 = 关系 id。 */
  relations: Record<string, LoreOrphanEntry<LoreRelation>>
  /** 键 = 被删除文档的 docPath（保留其 titleMode）。 */
  docs?: Record<string, LoreOrphanEntry<LoreDocMeta>>
}

/** 单篇文档的旁路元数据（键 = docPath）。 */
export interface LoreDocMeta {
  /**
   * 标题判定模式（文档级持久状态）：
   * - 'lone-h1'：首个独立 H1 作为文档标题（如 `恋爱请在世界毁灭后.md`）；
   * - 'none'：所有 H1 都是节点，标题取文件名（如 `浮世地域集.md`、`createDocument` 新建的文档）。
   * 首次载入自动判定后写入；此后编辑不再翻转（除非显式 setDocumentTitleMode）。
   */
  titleMode?: LoreTitleMode
}

/** data.json 的 `meta` 段。 */
export interface LoreMeta {
  /** 节点元数据，键 `${docPath}#${blockId}`。 */
  nodes: Record<string, LoreNodeMeta>
  /** 标签池：标签名 -> 权重/创建时间。 */
  tagMeta: LoreTagMetaRaw
  /** 关联关系列表。 */
  relations: LoreRelation[]
  /** 文档级元数据（标题模式等），键 = docPath。 */
  docs?: Record<string, LoreDocMeta>
  /** 孤儿元数据（可选；文件删除时保留）。 */
  orphans?: LoreOrphans
}

/* ============================================================================
 * 五、UI 状态（data.json ui）与导航位置
 * ========================================================================== */

export type LoreViewMode = 'write' | 'detail' | 'map'
export type LoreReferenceTab = 'backlinks' | 'toc' | 'relations'
export type LoreTreeDirection = 'single' | 'double'
export type LoreTreeEdgeStyle = 'elbow' | 'curve'
export type LorePaneKey = 'nav' | 'list' | 'detail'

export interface LoreUiWidths {
  nav: number
  list: number
  detail: number
}

export interface LoreScrollPosition {
  scrollTop: number
  scrollLeft?: number
  /** 视口顶部/激活节点块 ID（可选，用于重开定位）。 */
  anchorBlockId?: string | null
}

export interface LoreMapViewport {
  zoom: number
  panX: number
  panY: number
}

/** 可持久化的导航位置（不含运行时 uid）。 */
export interface LoreNavigationLocation {
  view: LoreViewMode
  docPath: string | null
  blockId: string | null
  weakKey: string | null
}

/** 运行时导航位置（可带 uid，供 store 内部/组件使用）。 */
export interface LoreLocation extends LoreNavigationLocation {
  uid?: string | null
}

/** data.json 的 `ui` 段（按仓库持久化；全部为可序列化纯数据）。 */
export interface LoreUiState {
  view: LoreViewMode
  activeDocPath: string | null
  /** 激活节点的持久块 ID（有则优先）。 */
  activeBlockId: string | null
  /** 激活节点的弱键（无块 ID 时回退，格式见 block-id.ts）。 */
  activeWeakKey: string | null
  scope: 'all' | 'set'
  /**
   * 左侧导航树折叠项（与大纲折叠 `folded` 独立）：
   * - `docPath` 表示整篇文档在导航树中收起；
   * - `${docPath}#${uiKey}` 表示某文档内某节点在导航树中收起（uiKey 见 block-id.ts：`b:<blockId>` / `w:<弱键>`）。
   * 由 store 的 navFold 动作读写；`state.navFoldKeys` 为其镜像 Set。
   */
  navFold: string[]
  /** 每篇文档折叠的节点 UI 键：docPath -> string[]。 */
  folded: Record<string, string[]>
  widths: LoreUiWidths
  navClosed: boolean
  listClosed: boolean
  detailClosed: boolean
  treeDirection: LoreTreeDirection
  treeEdgeStyle: LoreTreeEdgeStyle
  /** 目录检索词（重开后恢复；空串 = 无筛选）。 */
  query: string
  /** 链接与引用面板是否展开。 */
  linksOpen: boolean
  referenceTab: LoreReferenceTab
  positions: Record<string, LoreScrollPosition>
  mapViews: Record<string, LoreMapViewport>
  /** 后退栈（最多 50 条）。 */
  historyBack: LoreNavigationLocation[]
  /** 前进栈（最多 50 条）。 */
  historyForward: LoreNavigationLocation[]
}

/* ============================================================================
 * 六、浮层与交互状态（运行时不持久化）
 * ========================================================================== */

/** 指向某个文档内节点的运行时目标。 */
export interface LoreNodeTarget {
  docPath: string
  uid: LoreNodeUid
}

/** 视口坐标（clientX / clientY；浮层使用 position: fixed）。 */
export interface LorePoint {
  x: number
  y: number
}

/** 标签面板（全局单例；可拖动）。 */
export interface TagPanelState extends LorePoint {
  target: LoreNodeTarget
}

/** 关系设置面板（全局单例；可拖动）。 */
export interface RelationPanelState extends LorePoint {
  target: LoreNodeTarget
  /** 预聚焦的已有关系 id（可选）。 */
  focusRelationId?: string | null
}

/**
 * 链接选择器（`[[` 触发或工具栏链接按钮触发）。
 * 说明：关系面板的目标搜索直接调用 `store.searchLinkTargets()` 内联完成，不复用本浮层，
 * 因此本浮层只负责「在节点正文中插入/替换 wikilink」这一用途。
 */
export interface LinkPickerState extends LorePoint {
  /** 源节点所在文档。 */
  docPath: string
  /** 插入链接的源节点 uid。 */
  nodeUid: LoreNodeUid
  query: string
  /** 源节点 markdown 中需被替换的字符区间 [start, end)；null/缺省 = 追加到末尾。 */
  replaceRange?: LoreTextRange | null
}

export interface LoreTextRange {
  start: number
  end: number
}

/** 右键菜单的上下文目标。 */
export interface ContextMenuTarget {
  anchor: 'row' | 'editor' | 'nav' | 'map-card'
  docPath: string
  /** 主目标节点；文档级菜单为 null。 */
  nodeUid: LoreNodeUid | null
  /** 多选（若启用）；默认 `[nodeUid]`。 */
  selectedUids: LoreNodeUid[]
}

export interface ContextMenuState extends LorePoint {
  target: ContextMenuTarget
}

/** Peek 侧边预览目标。 */
export type PeekTarget =
  | { kind: 'node'; docPath: string; blockId: string }
  | { kind: 'set'; docPath: string }
  | { kind: 'note'; path: string }
  | { kind: 'local-node'; docPath: string; uid: LoreNodeUid }

export interface PeekState extends LorePoint {
  target: PeekTarget
  pinned: boolean
}

/** 全局浮层单例集合（同一时刻仅一个互斥浮层：tagPanel / relationPanel / linkPicker / contextMenu；peek 独立）。 */
export interface LoreOverlayState {
  tagPanel: TagPanelState | null
  relationPanel: RelationPanelState | null
  linkPicker: LinkPickerState | null
  contextMenu: ContextMenuState | null
  peek: PeekState | null
}

/** 浮层键。 */
export type LoreOverlayKey = keyof LoreOverlayState

/* ============================================================================
 * 七、结构编辑与移动（纯函数入参）
 * ========================================================================== */

/** 节点移动模式（语义移植自桌面端 lore-move.js `planLoreMove`）。 */
export type MoveMode = 'before' | 'after' | 'inside' | 'outdent' | 'lift' | 'sink' | 'swap' | 'root'

export interface MovePlacement {
  /** 是否允许移动到根级（mode = 'root' 时必须为 true）。 */
  allowRoot?: boolean
  /** lift / sink 的参照兄弟节点（其父级必须等于目标父级）。 */
  referenceId?: string
  /** lift / sink 时参照节点的前/后。 */
  side?: 'before' | 'after'
}

/** `planLoreMove` 返回的落库补丁（只包含需要变化的节点）。 */
export interface LoreMovePatch {
  uid: LoreNodeUid
  parentId: LoreNodeUid | null
  sortOrder: number
}

/** 新建节点的位置。 */
export type NodeInsertPosition = 'before' | 'after' | 'inside' | 'first-child' | 'last-child'

/** 粘贴位置。 */
export type PastePosition = 'before' | 'after' | 'inside' | 'first-child' | 'last-child'

/** `addNode` 入参。 */
export interface AddNodeInput {
  /**
   * 直接指定父节点；省略时使用 targetUid + placement。
   * `null` 等价于「文档级追加位」（`resolveDocumentAppendParent`）：文档末尾是根 heading 时追加到该 heading 的末尾子树，
   * 否则追加到根级末尾（不会产生根 heading 之后的根级非 heading 节点，见 CONTRACTS.md 1.4.6）。
   */
  parentUid?: LoreNodeUid | null
  /** 相对锚点节点；`placement` 缺省为 'after'。 */
  targetUid?: LoreNodeUid | null
  placement?: NodeInsertPosition
  /** 新节点行内 Markdown；默认 ''（bullet/empty 按 trim 后是否为空决定 blockType；heading 必须非空）。 */
  markdown?: string
  /** 新节点标题级别；默认 0。 */
  heading?: LoreHeadingLevel
  /** 新节点行形态；默认 'bullet'（'heading' 用于新建独立标题行，要求 markdown.trim() 非空）。 */
  blockType?: 'bullet' | 'heading'
}

/** 关系端点输入：node 端点可用运行时 uid 或已有 blockId 指定（store 负责 ensureBlockId）。 */
export type LoreEndpointInput =
  | { kind: 'node'; docPath: string; uid?: LoreNodeUid; blockId?: string }
  | { kind: 'set'; docPath: string }
  | { kind: 'note'; path: string }

export interface AddRelationInput {
  from: LoreEndpointInput
  to: LoreEndpointInput
  label: string
  reverseLabel?: string
  description?: string
}

export interface RelationPatch {
  label?: string
  reverseLabel?: string
  description?: string
}

/** 链接目标（插入链接用）。 */
export type InsertLinkTarget =
  | { kind: 'node'; docPath: string; uid: LoreNodeUid }
  | { kind: 'set'; docPath: string }
  | { kind: 'note'; path: string }

export interface InsertLinkInput {
  sourceDocPath: string
  sourceUid: LoreNodeUid
  target: InsertLinkTarget
  /** 链接显示别名；缺省用目标标题/节点文本。 */
  alias?: string | null
  /** 源节点 markdown 中替换区间；null/缺省 = 追加到末尾。 */
  replaceRange?: LoreTextRange | null
}

export interface CreateLinkedNodeInput {
  sourceDocPath: string
  sourceUid: LoreNodeUid
  /** 新节点文本（纯文本，会作为行内 Markdown 写入）。 */
  newText: string
  /** 新节点父级；null/缺省 = 当前文档根级。 */
  parentUid?: LoreNodeUid | null
  replaceRange?: LoreTextRange | null
  alias?: string | null
}

export interface OpenLinkPickerInput {
  docPath: string
  nodeUid: LoreNodeUid
  x: number
  y: number
  replaceRange?: LoreTextRange | null
  query?: string
}

/** 链接选择器候选（设定节点 / 设定集 / 仓库笔记）。 */
export interface LoreLinkTargetCandidate {
  kind: 'node' | 'set' | 'note'
  title: string
  subtitle: string
  docPath: string
  uid?: LoreNodeUid
  blockId?: string | null
  path?: string
  icon?: string
  score?: number
}

/** 剪贴板：复制 = 纯 Markdown（已剥离块 ID 与元数据）；剪切 = 携带子树与元数据的结构载荷。 */
export interface LoreCutPayload {
  sourceDocPath: string
  rootUids: LoreNodeUid[]
  /** 被剪切子树节点（含后代）的深拷贝。 */
  nodes: LoreNode[]
  /** 涉及的节点元数据（键 `${sourceDocPath}#${blockId}`）。 */
  meta: Record<string, LoreNodeMeta>
  /** 以被剪切节点为端点的关系。 */
  relations: LoreRelation[]
}

export interface LoreClipboardCopy {
  mode: 'copy'
  markdown: string
  at: number
}

export interface LoreClipboardCut {
  mode: 'cut'
  payload: LoreCutPayload
  markdown: string
  at: number
}

export type LoreClipboard = LoreClipboardCopy | LoreClipboardCut

/* ============================================================================
 * 八、链接、反向链接与搜索
 * ========================================================================== */

export type LoreOutgoingLinkKind = 'note' | 'block' | 'heading' | 'unresolved'

/** 节点正文里的一个出链（`[[...]]`）。 */
export interface LoreOutgoingLink {
  /** 原始双链文本（含括号）。 */
  raw: string
  /** `#` 前路径；同笔记块引用为空串。 */
  linkpath: string
  /** `#` 后内容（不含 #），如 `^lingneng` 或标题。 */
  subpath: string | null
  /** subpath 为 `^id` 时的 id（不含 ^）；否则 null。 */
  blockId: string | null
  /** `|` 后别名；无则 null。 */
  alias: string | null
  kind: LoreOutgoingLinkKind
  /** 解析到的仓库相对路径；未解析为 null。 */
  targetDocPath: string | null
  /** 解析到的节点 uid；仅块引用且解析成功时有值。 */
  targetUid: LoreNodeUid | null
  resolved: boolean
}

/** 指向某节点（块引用）或某笔记（页链）的反向链接。 */
export interface LoreBacklink {
  sourceDocPath: string
  sourceUid: LoreNodeUid
  sourceBlockId: string | null
  /** 来源节点首行行号（0-based）；未知为 null。 */
  sourceLine: number | null
  /** 来源节点纯文本（截断 120 字）。 */
  sourceText: string
  /** 链接所在行摘录（截断 160 字）。 */
  excerpt: string
  raw: string
  kind: 'block' | 'note'
  targetDocPath: string
  /** 块引用目标块 ID；页链为 null。 */
  targetBlockId: string | null
  /** 页链目标路径；块引用为 null（targetDocPath 即目标笔记）。 */
  targetPath: string | null
}

/** 全库反向链接索引。 */
export interface LoreBacklinkIndex {
  /** `${docPath}#${blockId}` -> 指向该块的引用。 */
  byNodeKey: Record<string, LoreBacklink[]>
  /** note path -> 指向该笔记的页链/标题链接。 */
  byNotePath: Record<string, LoreBacklink[]>
}

export interface HighlightSegment {
  text: string
  mark: boolean
}

export interface LoreSearchHit {
  docPath: string
  node: LoreNode
  /** 祖先路径文本（`A › B › C`，不含自身）。 */
  path: string
  tags: string[]
  matchedTags: string[]
  matchedTagSet: Set<string>
  textHit: boolean
  score: number
  /** 在输入 live 列表中的原始顺序（稳定排序用）。 */
  order: number
}

/** 单文档检索结果（对齐桌面端 searchLoreNodes 返回形状）。 */
export interface LoreSearchDocResult {
  query: string
  tokens: string[]
  hits: LoreSearchHit[]
  hitIds: Set<string>
  keepIds: Set<string>
}

/** 全库检索结果（store.state.searchResult）。 */
export interface LoreSearchResult {
  query: string
  tokens: string[]
  hits: LoreSearchHit[]
  /** docPath -> 直接命中节点 uid。 */
  hitIds: Record<string, Set<string>>
  /** docPath -> 需保留展开的节点 uid（命中 + 祖先）。 */
  keepIds: Record<string, Set<string>>
}

/* ============================================================================
 * 九、历史快照、冲突与 Peek
 * ========================================================================== */

/**
 * 历史快照的元数据部分：仅「文档相关节点 meta」+「涉及该文档端点的关系」。
 * 注意：**不包含 tagMeta**（标签池是全局数据；createTag/setTagWeight 不可经文档 undo 撤销，
 * 避免在一个文档里 undo 时把其它文档期间的标签池修改回滚）。
 */
export interface LoreHistoryMetaSnapshot {
  nodes: Record<string, LoreNodeMeta>
  relations: LoreRelation[]
}

/** 撤销/重做快照（按文档保存）。 */
export interface LoreHistorySnapshot {
  /** 该文档全部节点的深拷贝（含 source.rawLines / dirty）。 */
  nodes: LoreNode[]
  meta: LoreHistoryMetaSnapshot
  activeUid: LoreNodeUid | null
  selectedUids: LoreNodeUid[]
  label?: string
}

export interface LoreHistoryState {
  /** 变更前状态的栈（undo 从这里弹出）。 */
  past: LoreHistorySnapshot[]
  /** redo 栈。 */
  future: LoreHistorySnapshot[]
  /** 最近一次输入合并组（如 `text:<uid>`）；结构操作为 null。 */
  group: string | null
  at: number
}

export type LoreWriteConflictReason = 'external-modify' | 'missing-file'

/** 外部修改冲突：写回被中止时暴露给 UI，由用户选择重新载入或强制覆盖。 */
export interface LoreWriteConflict {
  docPath: string
  /** 本地修改所基于的版本哈希（上次读取/自身写入）。 */
  expectedHash: string
  /** 磁盘当前内容哈希。 */
  diskHash: string
  /** 磁盘当前文本（供预览/覆盖时使用）。 */
  diskText: string
  detectedAt: number
  reason: LoreWriteConflictReason
}

/** Peek 内容（异步解析结果；PeekPanel 负责渲染）。 */
export interface LorePeekContent {
  target: PeekTarget
  title: string
  subtitle: string
  kind: 'node' | 'set' | 'note'
  resolved: boolean
  node?: LoreNode
  doc?: LoreDocument
  /** 普通笔记正文前若干行纯文本。 */
  bodyLines?: string[]
  /** 设定节点的直接子节点摘要（最多 8 条）。 */
  children: Array<{ uid: LoreNodeUid; text: string; hasChildren: boolean }>
  backlinkCount: number
  relationCount: number
}

/* ============================================================================
 * 十、Store 动作的选项与结果类型
 * ========================================================================== */

export interface LoreReloadOptions {
  docPath?: string
}

export interface LoreSelectDocumentOptions {
  /** 切换后要进入的视图；缺省沿用当前视图。 */
  view?: LoreViewMode
  /** 是否保留当前搜索词；默认 true（仅显式 false 时清空）。 */
  keepSearch?: boolean
}

export interface LoreSelectNodeOptions {
  /** 是否把节点滚动到可见区域（默认 true）。 */
  reveal?: boolean
  /** 是否写入后退/前进历史（默认 true）。 */
  recordHistory?: boolean
  /** 切换视图（可选）。 */
  switchView?: LoreViewMode
}

export interface LoreOpenLocationOptions {
  recordHistory?: boolean
}

export interface ImportMarkdownOptions {
  /** 'md' = 幕布风格 Markdown 解析；'txt' = 每行一个顶层节点。默认 'md'。 */
  format?: 'md' | 'txt'
}

export interface ImageImportInput {
  data: Uint8Array
  fileName: string
  mime?: string
  /** 写入 `![[file|width]]` 的显示宽度；缺省不写宽度。 */
  width?: number | null
}

export interface ImageImportResult {
  /** 附件在仓库内的相对路径。 */
  path: string
  /** 实际写入的文件名（重名时已加序号）。 */
  fileName: string
  /** 写入节点正文的嵌入文本，如 `![[file.png]]` 或 `![[file.png|300]]`。 */
  embed: string
}

export interface LoreCleanupResult {
  removedRelations: number
  removedOrphanNodes: number
  removedOrphanRelations: number
  removedOrphanDocs: number
}
