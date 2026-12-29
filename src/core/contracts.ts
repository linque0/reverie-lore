/**
 * 空想书典 · 设定 —— 服务契约（架构师冻结）。
 *
 * 本文件只放接口（无运行时代码）：
 * - VaultAdapter：对 Obsidian Vault / MetadataCache / Plugin data 的最小抽象，便于 store 在 Node 单测中用内存实现替换；
 * - LoreStore：响应式 store 的公共接口（状态字段 + 动作），view 层通过 `useLoreStore()` 直接读取；
 * - CreateLoreStoreOptions：`createLoreStore` 工厂入参（实现位于 store/lore-store.ts）。
 *
 * 详细行为规则（防抖、备份、冲突、重命名迁移、级联清理等）见 docs/CONTRACTS.md 第 ③、⑦ 节。
 */

import type { LoreSettings } from '../settings'
import type {
  AddNodeInput,
  AddRelationInput,
  CreateLinkedNodeInput,
  ImageImportInput,
  ImageImportResult,
  ImportMarkdownOptions,
  LoreImageUi,
  InsertLinkInput,
  LoreBacklink,
  LoreBacklinkIndex,
  LoreCleanupResult,
  LoreClipboard,
  LoreDocument,
  LoreHeadingLevel,
  LoreKindId,
  LoreLinkTargetCandidate,
  LoreLocation,
  LoreMapViewport,
  LoreMeta,
  LoreNode,
  LoreNodeIndex,
  LoreNodeTarget,
  LoreNodeUid,
  LoreOpenLocationOptions,
  LoreOutgoingLink,
  LoreOverlayKey,
  LoreOverlayState,
  LorePeekContent,
  LoreReloadOptions,
  LoreRelation,
  LoreRelationView,
  LoreScrollPosition,
  LoreSearchResult,
  LoreSelectDocumentOptions,
  LoreSelectNodeOptions,
  LoreTitleMode,
  LoreTreeDirection,
  LoreTreeEdgeStyle,
  LoreUiState,
  LoreViewMode,
  LoreWriteConflict,
  MoveMode,
  MovePlacement,
  OpenLinkPickerInput,
  PastePosition,
  PeekTarget,
  RelationPatch,
  ContextMenuState,
} from './types'

/* ============================================================================
 * 一、VaultAdapter（Obsidian 宿主抽象）
 * ========================================================================== */

export type VaultEventType = 'create' | 'modify' | 'delete' | 'rename'

export interface VaultFileInfo {
  /** 仓库相对 POSIX 路径（如 `设定/浮世地域集.md`）。 */
  path: string
  /** 文件名（不含扩展名）。 */
  basename: string
  /** 修改时间（毫秒时间戳）。 */
  mtime: number
  /** 字节数。 */
  size: number
}

export interface VaultFileStat {
  mtime: number
  size: number
}

export type VaultEventPayload =
  | { type: 'create'; path: string }
  | { type: 'modify'; path: string; stat: VaultFileStat | null }
  | { type: 'delete'; path: string }
  | { type: 'rename'; oldPath: string; path: string }

/** Obsidian `vault.process` 包装结果：回调收到的旧文本 + 实际写入的新文本。 */
export interface ProcessResult {
  before: string
  after: string
}

/**
 * 对宿主的抽象（实现：src/store/obsidian-vault-adapter.ts，由 store 工程师编写；测试用 tests/helpers/memory-vault.ts）。
 * 所有路径均为仓库相对 POSIX 路径（不带前导 `/`）；空串 `''` 表示仓库根。
 */
export interface VaultAdapter {
  /**
   * 列出文件夹下的 Markdown 文件。
   * @param folder 仓库相对文件夹路径；`''` 表示根。
   * @param options.recursive 默认 true。
   * @param options.excludePrefixes 需要排除的路径前缀（如附件目录、隐藏目录）；默认排除以 `.` 开头的路径段。
   */
  listMarkdown(
    folder: string,
    options?: { recursive?: boolean; excludePrefixes?: readonly string[] }
  ): Promise<VaultFileInfo[]>

  /** 读取文本文件（UTF-8）。文件不存在时 reject。 */
  read(path: string): Promise<string>

  /** 新建文本文件（父目录不存在时自动创建）。已存在时 reject。 */
  create(path: string, data: string): Promise<void>

  /** 覆盖写入文本文件（保留换行风格由调用方保证）。 */
  modify(path: string, data: string): Promise<void>

  /** 新建二进制文件（图片附件）；data 为 ArrayBuffer。 */
  createBinary(path: string, data: ArrayBuffer): Promise<void>

  /** 重命名/移动文件（父目录不存在时自动创建）。 */
  rename(oldPath: string, newPath: string): Promise<void>

  /** 删除文件（回收站行为由宿主决定）。 */
  delete(path: string): Promise<void>

  exists(path: string): Promise<boolean>

  mkdir(path: string): Promise<void>

  /**
   * 原子读改写：读取当前文本交给 `mutate`，写回返回值；返回 `{ before, after }`。
   * 实现应使用 `app.vault.process`（Obsidian >= 1.1.0）；若文件不存在则 reject。
   * store/vault-io 在 `mutate` 内比对 baseHash，冲突时抛错中止写入。
   */
  process(path: string, mutate: (current: string) => string): Promise<ProcessResult>

  stat(path: string): Promise<VaultFileStat | null>

  /**
   * 首次写入前的原文快照备份。
   * 写入插件备份目录（`<pluginDir>/<backupFolder>/<timestamp>/<path>.md`，见 settings.backupFolder）。
   * @param options.originalText 已知原文；传入时避免再次读取。
   * @returns 备份文件的仓库相对路径（或插件数据目录相对路径）；失败返回 null。
   */
  backup(
    path: string,
    options?: { label?: string; originalText?: string }
  ): Promise<string | null>

  /** 把仓库文件转为自定义视图可用的资源 URL（`app.vault.adapter.getResourcePath` / `getResourcePath`）。 */
  getResourcePath(path: string): string

  /**
   * 用 Obsidian 的链接解析能力把 linkpath 解析为仓库相对路径。
   * 实现：`app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)?.path ?? null`。
   * linkpath 为空串时返回 sourcePath。
   */
  resolveLink(linkpath: string, sourcePath: string): Promise<string | null>

  /** 在 Obsidian 中打开一篇笔记（非设定笔记跳转用；可定位到 subpath，如 `#^rl-xxx`）。 */
  openNote(
    path: string,
    options?: { newLeaf?: boolean; subpath?: string; mode?: 'tab' | 'peek' }
  ): Promise<void>

  /** 读取库级附件目录配置（`app.vault.getConfig('attachmentFolderPath')`）；未配置返回 null。 */
  getAttachmentFolder(): string | null

  /** 库名（仅用于提示/调试）。 */
  getVaultName(): string

  /** 读取插件 data.json（`plugin.loadData()`）。 */
  loadPluginData<T = unknown>(): Promise<T | null>

  /** 写入插件 data.json（`plugin.saveData()`）。 */
  savePluginData(data: unknown): Promise<void>

  /** 订阅仓库文件事件；返回取消订阅函数。 */
  on(event: VaultEventType, listener: (payload: VaultEventPayload) => void): () => void
}

/* ============================================================================
 * 二、LoreStore 状态
 * ========================================================================== */

export interface LoreStoreState {
  /* ---- 生命周期 ---- */
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** 载入/致命错误信息；null = 无。 */
  error: string | null
  /** 最近一次写回/保存错误；null = 无。 */
  saveError: string | null
  /** 非致命告警（如解析期重复块 ID 降级、非法关系被丢弃）；load/reload 时重置。 */
  warnings: string[]
  saving: boolean
  /** 尚在防抖队列中/写入中的 Markdown 文档数。 */
  pendingWriteCount: number
  lastSavedAt: number | null

  /* ---- 设置与数据 ---- */
  settings: LoreSettings
  /** 所有设定笔记（按 docPath 升序）。 */
  docs: LoreDocument[]
  docsByPath: Record<string, LoreDocument>
  indexes: Record<string, LoreNodeIndex>
  /** data.json 的 meta 段（响应式；组件只读，写入走动作）。 */
  meta: LoreMeta
  /** data.json 的 ui 段（响应式；组件只读，写入走动作）。 */
  ui: LoreUiState

  /* ---- 当前文档 / 节点（派生便利字段） ---- */
  activeDocPath: string | null
  activeUid: LoreNodeUid | null
  activeDoc: LoreDocument | null
  activeIndex: LoreNodeIndex | null
  activeNode: LoreNode | null
  /** 根 -> 当前节点的祖先链（含自身）；无激活节点为 []。 */
  activePath: LoreNode[]

  /* ---- 视图与检索 ---- */
  /** 镜像 ui.view。 */
  view: LoreViewMode
  /** 镜像 ui.scope。 */
  scope: 'all' | 'set'
  /** 当前活动文档中已折叠的节点 uid 集合（= foldedByDoc[activeDocPath] ?? ∅；由 ui.folded 解析）。 */
  foldedUids: ReadonlySet<LoreNodeUid>
  /** 所有设定文档的大纲折叠集合：docPath -> 折叠节点 uid 集合（由 ui.folded 解析）。 */
  foldedByDoc: Record<string, ReadonlySet<LoreNodeUid>>
  /** 导航树折叠键集合（镜像 ui.navFold；元素为 `docPath` 或 `${docPath}#${uiKey}`）。 */
  navFoldKeys: ReadonlySet<string>
  /** 每次请求「定位/滚动到活动节点」时递增，供 WriteView / TreeMap 监听后滚动到 activeUid。 */
  revealTick: number
  /** 导航树下钻/聚焦分支：`{ docPath, uid }`；null = 完整目录。 */
  navFocus: { docPath: string; uid: LoreNodeUid } | null
  searchQuery: string
  searchResult: LoreSearchResult

  /* ---- 链接 / 反向链接 / 关系 ---- */
  backlinks: LoreBacklinkIndex
  /** 当前节点的块级反向链接；无块 ID 时回退为当前文档的页链反向链接。 */
  activeBacklinks: LoreBacklink[]
  /** 当前节点正文里的出链。 */
  activeOutgoingLinks: LoreOutgoingLink[]
  /** 当前节点的关联关系视图（出向在前、入向在后）。 */
  activeRelations: LoreRelationView[]

  /* ---- 交互态 ---- */
  overlays: LoreOverlayState
  clipboard: LoreClipboard | null
  canUndo: boolean
  canRedo: boolean
  historyDepth: { undo: number; redo: number }
  /** 只在恢复历史快照时更新，供工作台同步输入焦点。 */
  historyTick: number
  conflict: LoreWriteConflict | null
}

/* ============================================================================
 * 三、LoreStore 动作
 * ========================================================================== */

/**
 * 响应式 store 公共接口。
 *
 * 约定：
 * - `state` 由 Vue `reactive` 包裹；组件只读，所有修改必须经动作方法。
 * - **所有节点级动作都显式携带 `docPath`**（结构编辑、折叠、元数据、撤销/重做均如此），因为 uid 仅在文档内唯一，
 *   且目录树是跨笔记的多文档森林。`docPath` 不存在或 uid 不属于该文档时返回 null/false/空数组且不抛错；
 *   不会隐式回退到当前活动文档（`undo/redo` 的 `docPath` 省略时除外，默认作用于 activeDocPath）。
 * - 所有结构动作（新建/拆分/移动/缩进/升级/删除/合并/复制粘贴/改标题级别）必须满足「可表达树不变式」
 *   （见 CONTRACTS.md 1.4.6 与 tree.ts validateLoreTreeInvariants）：先对候选树校验，不满足则不修改并返回 null/false。
 * - 同步动作只修改内存并排队防抖写回；需要持久块 ID / 文件 IO 的动作（ensureBlockId/setNodeTags/
 *   setNodeKind/setNodeImageUi/addRelation/insertLink/createLinkedNode/importImage/createDocument/reload/save/
 *   resolveConflict/refreshEmbeds/undo/redo/openNote/openLink）为 async，解析时已完成必要落盘或读取。
 * - 导航类动作（selectDocument/selectNode/openLocation/goBack/goForward）为同步：全部文档已在内存，
 *   跨文档选择必须在同一调用栈内完成，避免「先 await 切文档、再选节点」的竞态。
 * - 所有失败均可恢复：不得让响应式状态停留在半更新状态。
 */
export interface LoreStore {
  /** 切换视图、文档前同步提交尚在编辑的卡片。返回 false 取消切换。 */
  beforeNavigate(guard: () => boolean): () => void
  readonly state: LoreStoreState

  /* -------------------- 生命周期与持久化 -------------------- */

  /** 载入 data.json、扫描设定文件夹、解析全部笔记、构建索引/反向链接、恢复 UI 状态。 */
  load(): Promise<void>
  /** 重新载入（全部或单篇）；先冲刷待写内容，再重读磁盘并重解析。遇外部修改冲突见 resolveConflict。 */
  reload(options?: LoreReloadOptions): Promise<void>
  /** 立即冲刷防抖中的 Markdown 写回与 data.json 保存（插件 onunload / 视图关闭时调用）。 */
  save(): Promise<void>
  /** 更新设置（规范化后写回 state.settings 并保存 data.json；必要时重扫设定文件夹）。 */
  updateSettings(patch: Partial<LoreSettings>): Promise<void>
  /** 处理当前写回冲突：'reload' = 放弃本地修改重载磁盘内容；'overwrite' = 以本地修改覆盖（先备份磁盘内容）。 */
  resolveConflict(choice: 'reload' | 'overwrite'): Promise<void>
  /** 清除 state.error。 */
  dismissError(): void
  /** 清除 state.saveError。 */
  dismissSaveError(): void
  /** 释放订阅/定时器（onunload 调用）。 */
  dispose(): void

  /* -------------------- 文档、节点与导航 -------------------- */

  /** 同步切换活动文档（null = 清空）；默认沿用当前视图并保留搜索词（`keepSearch:false` 时清空）。 */
  selectDocument(docPath: string | null, options?: LoreSelectDocumentOptions): void
  /**
   * 同步选择活动节点（uid=null 清空节点选择）；默认记录导航历史并请求滚动定位。
   * 若 `docPath` 不是当前活动文档，先在同一调用栈内同步切换活动文档，再选中节点。
   */
  selectNode(docPath: string, uid: LoreNodeUid | null, options?: LoreSelectNodeOptions): void
  /** 同步按持久位置导航（blockId / weakKey / 文档），用于后退前进、反向链接、关系跳转、恢复 UI。 */
  openLocation(location: LoreLocation, options?: LoreOpenLocationOptions): void
  goBack(): void
  goForward(): void
  /** 切换视图（保留当前条目与滚动位置）。 */
  setView(view: LoreViewMode): void
  /** 切换目录范围：'all' 全部设定集 / 'set' 当前设定集。 */
  setScope(scope: 'all' | 'set'): void
  /** 聚焦分支（uid=null 取消下钻）。 */
  setNavFocus(docPath: string, uid: LoreNodeUid | null): void
  /**
   * 两段式「收起无关分支」（见 nav-tree.ts loreNavCollapseIds）；读写的是 **导航树折叠状态 `ui.navFold`**
   * （不是大纲折叠 `ui.folded`）。`docPath` 省略时作用于活动文档；`activePathIds` 取该文档当前活动节点的祖先链。
   */
  collapseNavUnrelated(docPath?: string): void
  /** 设置目录检索词并重算 searchResult。 */
  setSearchQuery(query: string): void
  clearSearch(): void
  /**
   * 打开节点正文中的双链：
   * - 块引用/设定集 → 在工作台内定位；
   * - 普通笔记 → 按解析到的完整路径调用 `adapter.openNote`（newLeaf 可选）。
   * 返回是否成功解析并打开。
   */
  openLink(raw: string, sourceDocPath: string, options?: { newLeaf?: boolean }): Promise<boolean>
  /** 直接打开仓库内某篇笔记（不经 basename 解析，同名笔记不歧义；Peek/外部跳转用）；文件不存在返回 false。 */
  openNote(path: string, options?: { newLeaf?: boolean; subpath?: string }): Promise<boolean>
  /**
   * 在设定文件夹内新建一篇设定笔记，返回 docPath；失败返回 null。
   * 路径由 `doc-path.ts::resolveDocumentCreatePath` 清洗与校验（标题取 basename/替换非法字符/限长；
   * folder 为相对设定文件夹的子目录，绝对路径、`..`、非法字符 → 返回 null）；重名自动追加 ` 2`、` 3`…；
   * 内容为 `# <清洗后标题>\n`，并在 `meta.docs[docPath]` 写入 `{ titleMode: 'none' }`（H1 是节点，不因后续加列表翻转）。
   */
  createDocument(title: string, options?: { folder?: string }): Promise<string | null>
  /**
   * 显式转换文档标题模式（唯一允许翻转 `lone-h1` / `none` 的入口）：
   * - → 'none'：把 `titleLine` 转为第一个根 heading 节点，原根节点全部成为其子节点（仅当结果满足不变式）；
   * - → 'lone-h1'：把首个根 heading（rawLevel=1、无块 ID/meta/关系）转为 titleLine，其子节点上提为根（仅当结果满足不变式）。
   * 不满足条件或不变式返回 false；成功后更新 meta.docs、清空该文档撤销历史并排队写回。
   */
  setDocumentTitleMode(docPath: string, mode: LoreTitleMode): Promise<boolean>
  /** 读取文档内节点（不存在返回 null）。 */
  getNode(docPath: string, uid: LoreNodeUid): LoreNode | null
  blockReferences(docPath: string, blockIds: ReadonlySet<string>): Array<{
    path: string; uid: string; line: number; raw: string
  }>
  /** 解析 Peek 目标内容（节点/设定集/任意笔记/任意文档局部节点）。 */
  resolvePeek(target: PeekTarget): Promise<LorePeekContent | null>
  /** 链接选择器 / 关系目标搜索：返回设定节点 + 设定集 + 仓库任意 Markdown 笔记候选。 */
  searchLinkTargets(query: string, options?: { limit?: number }): Promise<LoreLinkTargetCandidate[]>

  /* -------------------- 折叠（大纲/导图，按文档） -------------------- */

  toggleFold(docPath: string, uid: LoreNodeUid): void
  setFold(docPath: string, uid: LoreNodeUid, folded: boolean): void
  /** 折叠指定文档所有有子节点的节点。 */
  foldAll(docPath: string): void
  /** 展开指定文档全部节点。 */
  unfoldAll(docPath: string): void
  /** 按层级折叠指定文档：1..maxDepth；Infinity = 全部展开（见 layout.ts loreFoldedIdsForLevel）。 */
  foldToLevel(docPath: string, level: number): void

  /* -------------------- 导航树折叠（ui.navFold，与大纲折叠独立） -------------------- */

  /** 切换整篇文档在导航树中的收起状态（对应 ui.navFold 中的 `docPath` 项）。 */
  toggleNavDocFold(docPath: string): void
  setNavDocFold(docPath: string, folded: boolean): void
  /** 切换某文档内某节点在导航树中的收起状态（对应 `${docPath}#${nodeUiKey}` 项）。 */
  toggleNavNodeFold(docPath: string, uid: LoreNodeUid): void
  setNavNodeFold(docPath: string, uid: LoreNodeUid, folded: boolean): void
  /** 清空导航树折叠项（省略 docPath = 全部展开；提供 docPath = 仅展开该文档在导航树中的折叠项）。 */
  clearNavFold(docPath?: string): void

  /* -------------------- 节点结构编辑（显式 docPath） -------------------- */

  /**
   * 通用新建：支持 parentUid 直接挂载或 targetUid + placement 相对插入；返回新节点 uid（失败 null）。
   * 落点规则（保证可表达，详见 CONTRACTS.md 1.4.6 / 3.3）：
   * - `parentUid: null` 或 `targetUid: null` → 文档级追加位 `resolveDocumentAppendParent(index)`；
   * - `parentUid` 非空 / `inside` / `last-child` → 经 `resolveLastChildTarget` 沿最后的 heading 子链下钻后追加为末尾子节点；
   * - `first-child` → 插入为目标的首个子节点；
   * - `before` / `after`：新节点为 bullet 且目标是 heading 时，`after` 改为插入为该 heading 的首个子节点；其余按字面位置。
   * 内容规则：bullet/empty 按 `markdown.trim()` 是否为空自动确定 blockType（空→empty、非空→bullet）；
   * `blockType:'heading'` 要求 `markdown.trim()` 非空；候选树（结构 + 内容不变式）校验失败返回 null。
   */
  addNode(docPath: string, input: AddNodeInput): string | null
  /** 在 uid 前/后新建 bullet/empty 同级节点（默认 markdown=''）；落点规则同 addNode；返回新 uid。 */
  addSibling(
    docPath: string,
    uid: LoreNodeUid,
    placement: 'before' | 'after',
    markdown?: string
  ): string | null
  /**
   * 在 uid 的末尾子树新建 bullet/empty 子节点（沿最后 heading 子链下钻；image 作为父节点被不变式拒绝；
   * text 作为父节点允许）。返回新 uid。
   */
  addChild(docPath: string, uid: LoreNodeUid, markdown?: string): string | null
  /**
   * 文档级追加一个 bullet/empty 节点（`resolveDocumentAppendParent`）：文档末尾是根 heading 时落到该 heading 的末尾子树，
   * 否则落到根级末尾。返回新 uid。
   */
  addRoot(
    docPath: string,
    markdown?: string,
    options?: { heading?: LoreHeadingLevel }
  ): string | null
  /**
   * Enter 拆分：原节点 markdown 改为 beforeMarkdown，新节点（无块 ID/meta/子节点）取 afterMarkdown。
   * 落点：
   * - 原节点是 heading → 新节点插入为该 heading 的**首个子节点**（`# 标题` 后紧跟 `- 内容`）；
   * - 其他非 image 节点 → 紧随其后插入同级兄弟（children 仍归原节点；text 若为根则新节点仍为根级）。
   * 内容归一：bullet/empty 按 trim 后是否为空互转（原节点为空→empty 且 heading=0；新节点 afterMarkdown 为空→empty）；
   * quote 按行 trim/去空行；text/bullet 命中禁用行首语法、或原节点为 image → 返回 null（不修改）。
   * 原节点保留批注 / blockId / 标签 / heading（转 empty 时 heading 归 0）/ 子节点；新节点 heading=0。候选树校验失败返回 null。
   */
  splitNode(
    docPath: string,
    uid: LoreNodeUid,
    beforeMarkdown: string,
    afterMarkdown: string
  ): string | null
  /**
   * 更新节点行内 Markdown（富文本编辑器 / 地图内联编辑提交时调用）；返回是否成功/有效（无变化返回 true，不记历史）。
   * 内容归一与校验（内容不变式 I6，见 CONTRACTS.md 1.4.6）：
   * - 所有节点：markdown 不得以可被 `extractBlockId` 识别的 ` ^id` 结尾（块 ID 只经 node.blockId 表达）→ 拒绝；
   * - bullet/empty：trim；trim 为空 → 转为 `empty`（heading 归 0）；非空 → `bullet`；bullet 且 heading=0 时不得以 `#{1,6}\s` 开头；
   * - quote：按行 trim、丢弃空行后 join('\n')；
   * - text：trim；以 heading/list/quote/image 行首语法开头 → 拒绝（保持原值）；
   * - heading：trim。heading、text、quote 清空时保留类型与层级；
   * - image：trim 后必须仍是完整合法的图片写法 → 否则拒绝。
   * 成功时默认 group=`text:${docPath}:${uid}`（1.2 秒合并），更新 blockType/heading/markdown/text/html/images、dirty=true；
   * 不改变 blockId/父子关系；失败不改任何状态。`options.group: null` 表示独立成步。
   */
  updateNodeMarkdown(
    docPath: string,
    uid: LoreNodeUid,
    markdown: string,
    options?: { group?: string | null }
  ): boolean
  /** 更新节点的纯文本批注。传空串删除批注，独立于正文分组撤销。 */
  updateNodeAnnotation(docPath: string, uid: LoreNodeUid, annotation: string): boolean
  /**
   * 设置标题级别（返回 boolean，失败不改）：
   * - bullet：0-3 映射 `### ` 前缀；若设为 0 且 markdown 以 `#{1,6}\s` 开头（会被误解析为标题前缀）→ 返回 false；
   *   bullet 内容为空时保持 empty（heading=0）；
   * - heading：1-3 映射 rawLevel（0 视作 1），必须仍满足标题不变式（父 heading 层级 < 新层级、子 heading 层级 > 新层级、
   *   同级 heading 层级不增），否则返回 false；
   * - 其他 blockType 返回 false。
   */
  setHeading(docPath: string, uid: LoreNodeUid, heading: LoreHeadingLevel): boolean
  /**
   * Tab 降级：成为前一兄弟的最后一个子节点。
   * heading（不可作为非标题子节点）或前一兄弟是 image（叶子）时返回 false；其余候选树校验通过才提交。
   */
  indentNode(docPath: string, uid: LoreNodeUid): boolean
  /**
   * Shift+Tab 升级：成为原父节点的下一个兄弟。
   * 以下情况返回 false：无父节点；节点是 heading；父节点是 heading（非标题节点不能出现在 heading 之后）。
   * 其余候选树校验通过才提交。
   */
  outdentNode(docPath: string, uid: LoreNodeUid): boolean
  /**
   * 通用移动（planLoreMove 语义；移动根节点时调用方需传 `placement.allowRoot: true`）。
   * 落点修正 + 不变式校验：
   * - `mode='inside'` 且源节点非 heading → 目标先经 `resolveLastChildTarget` 下钻，再追加为末尾子节点；
   * - `mode='after'` 且目标为 heading 且源节点为 bullet/quote/empty/text/image → 改为目标的首个子节点；
   * - `mode='root'`（需 `placement.allowRoot: true`）且源节点非 heading → 改为文档级追加位 `resolveDocumentAppendParent`
   *   （含根 heading 时落入最后一个根 heading 的末尾子树；否则根级末尾）；
   * - 其余按 planLoreMove；候选树不满足不变式（如把 heading 移入 bullet、把非 heading 移入 heading 子序列中间、
   *   破坏同级 heading 层级不增）则返回 false 且不修改。
   */
  moveNode(
    docPath: string,
    sourceUid: LoreNodeUid,
    targetUid: LoreNodeUid | null,
    mode: MoveMode,
    placement?: MovePlacement
  ): boolean
  /** Alt+↑：与前一兄弟交换位置（根级节点自动 allowRoot）；候选树不满足不变式返回 false。 */
  moveNodeUp(docPath: string, uid: LoreNodeUid): boolean
  /** Alt+↓：与后一兄弟交换位置；候选树不满足不变式返回 false。 */
  moveNodeDown(docPath: string, uid: LoreNodeUid): boolean
  /**
   * 删除节点及其整棵子树；级联移除以被删节点为端点的关系与其 meta；
   * 删除前写入历史快照（可撤销恢复节点行 + 块 ID + meta + 关系）。
   */
  deleteNode(docPath: string, uid: LoreNodeUid): boolean
  /**
   * 行首 Backspace：有前一兄弟则合并进前一兄弟（无 mergedMarkdown 时用 `prev.markdown + uid.markdown`）；
   * 无前一兄弟但有父节点则等价 outdentNode。节点或其前一兄弟为 heading/image 时返回 false（见 mergeNodes）。
   */
  mergeNodeWithPrevious(
    docPath: string,
    uid: LoreNodeUid,
    mergedMarkdown?: string
  ): boolean
  /**
   * 合并 source 到 target（target 必须紧邻在 source 之前且同级）；source/target 为 heading 或 image 时返回 false。
   * 内容归一：target 按 updateNodeMarkdown 同规则归一 blockType（empty↔bullet、quote 行 trim、text 校验、拒绝非法内容）；
   * 子节点保留层级，追加到目标的子节点末尾。可在同一历史步骤内迁移已确认的同篇块引用。
   */
  mergeNodes(
    docPath: string,
    sourceUid: LoreNodeUid,
    targetUid: LoreNodeUid,
    mergedMarkdown: string,
    migrateReferences?: boolean
  ): boolean
  /** 复制子树到内部剪贴板（纯 Markdown，剥离块 ID 与元数据，不删除原节点）。 */
  copySubtree(docPath: string, uid: LoreNodeUid): void
  /** 剪切子树（保留块 ID 与元数据到剪贴板载荷，删除原节点；粘贴回同文档时原样恢复）。 */
  cutSubtree(docPath: string, uid: LoreNodeUid): boolean
  /**
   * 粘贴内部剪贴板到 targetUid 的 before/after/inside/first-child/last-child（targetUid=null 时文档级追加）。
   * copy：parseLoreImport(format:'md', titleMode:'none') 新建节点（无块 ID/元数据），不丢任何 H1；
   * cut 且同文档：恢复原 uid/blockId/meta/relations；cut 且跨文档：降级为 copy 语义。
   * 含 heading 的导入子树落点策略（见 CONTRACTS.md 3.3「导入/粘贴落点」）：
   * 1) 先按保留 heading 的落点候选校验（root 追加先试根级末尾、再试文档级追加父节点；`inside/last-child` 沿最后 heading 链下钻；
   *    heading 目标 `after` → 首个子节点）；
   * 2) 若保留 heading 不满足不变式（如目标在非 heading 下、层级冲突）→ 把导入子树中的所有 heading 递归降级为
   *    `bullet` + `heading=min(3,rawLevel)` 后再按同样落点校验；
   * 3) 仍不合法 → 返回 [] 且不修改（调用方提示，不得静默丢行）。
   */
  pasteClipboard(
    docPath: string,
    targetUid: LoreNodeUid | null,
    position: PastePosition
  ): LoreNodeUid[]
  /** 粘贴外部纯文本/Markdown 为节点子树（每行/嵌套列表经 parseLoreImport 解析，titleMode:'none'），不携带元数据；落点/降级/校验同 pasteClipboard。 */
  pastePlainText(
    docPath: string,
    targetUid: LoreNodeUid | null,
    position: PastePosition,
    text: string
  ): LoreNodeUid[]
  /** 复制子树并插入到 uid 之后（剥离块 ID 与元数据，heading 副本保留为同层级 heading）；候选树校验通过返回新根 uid，否则 null。 */
  duplicateNode(docPath: string, uid: LoreNodeUid): string | null

  /* -------------------- 块 ID、标签、分类 -------------------- */

  /**
   * 确保节点拥有持久块 ID：已有则直接返回；否则生成唯一 `rl-xxxxxx`，追加到行尾并 **等待该文档落盘完成**。
   * 落盘失败返回 null 并回滚（节点恢复无块 ID 状态）。已有 ID（如 `lingneng`）必须复用，不追加第二个。
   */
  ensureBlockId(docPath: string, uid: LoreNodeUid): Promise<string | null>
  /** 设置节点标签（trim、去重、≤12 个、每个 ≤20 字）；非空时先 ensureBlockId；空数组不删除块 ID。单步可撤销（先 ensureBlockId 落盘，再压快照，undo 保留块 ID 只回退标签）。 */
  setNodeTags(docPath: string, uid: LoreNodeUid, tags: readonly string[]): Promise<boolean>
  /** 设置领域分类覆盖；null = 清除覆盖（回退启发式）。设置值时先 ensureBlockId；单步可撤销。 */
  setNodeKind(docPath: string, uid: LoreNodeUid, kind: LoreKindId | null): Promise<boolean>
  /**
   * 设置某张图片的展示状态（hidden / width 覆盖）；`ui=null` 清除该图片覆盖；`imageKey` = 图片 raw 或 target。
   * 非空时 ensureBlockId；只写 data.json 的 `imageUi`，不修改 Markdown 真源；单步可撤销（先 ensureBlockId 再压快照）。
   */
  setNodeImageUi(
    docPath: string,
    uid: LoreNodeUid,
    imageKey: string,
    ui: LoreImageUi | null
  ): Promise<boolean>
  /** 在标签池创建标签（有同名标签时保留原记录）；返回是否新增。标签池操作**不可经文档 undo 撤销**（不进历史栈）。 */
  createTag(name: string): Promise<boolean>

  /* -------------------- 关联关系 -------------------- */

  /**
   * 新增关系：端点解析（node 端点先 ensureBlockId）、清洗（trim/长度限制）、禁止自连、去重（同向同标签同端点）。
   * 返回新建的关系；无效/重复返回 null。不自动加反向关系（单向存储、双向展示）。
   * 可撤销：ensureBlockId 完成后，按「关系归属文档」压入该文档历史快照（group null）；归属规则见 CONTRACTS.md 3.3/1.8
   * （from 为 node → from.docPath；否则 to 为 node → to.docPath；否则 from 为 set → from.docPath；否则 to 为 set → to.docPath；
   * note↔note 关系不进文档历史）。
   */
  addRelation(input: AddRelationInput): Promise<LoreRelation | null>
  /** 删除关系并保存 data.json；按与 addRelation 相同的归属文档规则压快照（group null），可 undo 恢复。 */
  removeRelation(id: string): Promise<boolean>
  /** 修改关系的标签/反向名/描述（重新校验，不合法返回 false）；单步可撤销（同上归属文档）。 */
  updateRelation(id: string, patch: RelationPatch): Promise<boolean>
  /** 清理失效数据：移除端点不存在的活跃关系 + 清空 meta.orphans；返回清理计数。 */
  cleanupOrphanData(): Promise<LoreCleanupResult>

  /* -------------------- 链接插入与反向链接 -------------------- */

  /**
   * 在源节点插入指向目标的 wikilink：目标为设定节点时先 ensureBlockId；
   * 在源节点 markdown 的 replaceRange 处替换（缺省追加到末尾）；保存并刷新索引。
   * 链接生成使用**完整仓库相对路径**（`buildBlockLink/buildNoteLink` 传 `{ shortest:false }`）：
   * 同文档块引用 `[[#^id|alias]]`；跨文档 `[[设定/浮世地域集#^id|alias]]`；设定集/笔记 `[[路径/文件|别名]]`。
   * alias 缺省：node → 节点文本截断 40；set → 文档标题；note → basename（无 .md）；始终写入别名以便显示与解析稳定。
   */
  insertLink(input: InsertLinkInput): Promise<boolean>
  /**
   * 新建一个设定节点并立即在源节点插入指向它的块引用；默认 parentUid=null 走文档级追加位
   * （`resolveDocumentAppendParent`，含根 heading 的文档落到末尾分区子树），返回新节点 uid/blockId/链接文本。
   */
  createLinkedNode(
    input: CreateLinkedNodeInput
  ): Promise<{ uid: LoreNodeUid; blockId: string; linkMarkdown: string } | null>
  /** 重新扫描全库双链并刷新 backlinks / activeBacklinks / activeOutgoingLinks。 */
  refreshLinks(): void
  inspectLinks(docPath: string, uid: string | null): {
    backlinks: LoreBacklink[]
    outgoing: LoreOutgoingLink[]
    relations: LoreRelationView[]
  }
  /**
   * 解析 `![[target]]` 嵌入目标为可显示资源 URL（同步、只读缓存；未解析返回 null）。
   * 缓存由 load() 预解析、importImage 写入、以及附件 create/delete/rename 事件触发的 refreshEmbeds() 维护。
   */
  resolveEmbed(target: string, docPath: string): string | null
  /**
   * 重新解析所有文档中的 `![[...]]` 目标（经 VaultAdapter.resolveLink + getResourcePath，或注入的 embedResolver），
   * 并用带 `resolveEmbed` 的 renderInlineMarkdown 重建受影响节点的 `html`（不改 markdown/dirty）。
   */
  refreshEmbeds(): Promise<void>

  /* -------------------- 导入与图片 -------------------- */

  /**
   * 导入 Markdown/TXT 文本为节点子树（parseLoreImport 固定 `titleMode:'none'`，不吞任何 H1）；返回新根 uid 列表。
   * 落点与粘贴共用「保留 heading → 降级为 bullet+heading 前缀 → 仍不合法则返回 []」策略（见 pasteClipboard 与 3.3）：
   * targetUid=null 时先试根级末尾（根 heading 后缀，按 I3 校验）、再试文档级追加父节点（`resolveDocumentAppendParent`）；
   * targetUid 非空时按 inside/last-child 语义经 `resolveLastChildTarget` 追加；含 heading 与目标父级冲突时递归降级 heading 为 bullet。
   */
  importMarkdown(
    docPath: string,
    targetUid: LoreNodeUid | null,
    text: string,
    options?: ImportMarkdownOptions
  ): LoreNodeUid[]
  /** 写入附件目录并在节点 markdown 末尾插入 `![[fileName]]`（或带宽度）；返回路径与嵌入文本；成功后刷新 embed 缓存与 node.html。 */
  importImage(
    docPath: string,
    uid: LoreNodeUid,
    input: ImageImportInput
  ): Promise<ImageImportResult | null>

  /* -------------------- 撤销 / 重做 -------------------- */

  /**
   * 撤销一步（恢复节点树 + 文档相关 meta + 涉及该文档端点的关系；**不恢复 tagMeta**），并排队重写 Markdown / 保存 data.json。
   * 覆盖范围：结构编辑、文本输入（1.2s 合并）、setNodeTags/setNodeKind/setNodeImageUi、
   * 归属本文件的 addRelation/removeRelation/updateRelation、insertLink/createLinkedNode 等（见 1.8）。
   * 块 ID 不会因 undo 被删除：ensureBlockId 在压快照前完成，快照包含已生成的块 ID。
   * `docPath` 省略时作用于活动文档；显式传入时作用于该文档历史（不切换活动文档）。
   */
  undo(docPath?: string): Promise<boolean>
  /** 快捷撤销须同时匹配原文档和该文档最后一次操作。 */
  menuHistory(docPath: string): { canUndo: boolean; canRedo: boolean; revision: number }
  redo(docPath?: string): Promise<boolean>

  /* -------------------- UI 列宽 / 视图记忆 / 浮层 -------------------- */

  /** 设置列宽（经 clampWidth 夹紧后写入 ui.widths）。 */
  setPaneWidth(pane: 'nav' | 'detail', width: number): void
  resetPaneWidth(pane: 'nav' | 'detail'): void
  setPaneClosed(pane: 'nav' | 'detail', closed: boolean): void
  setTreeDirection(direction: LoreTreeDirection): void
  setTreeEdgeStyle(style: LoreTreeEdgeStyle): void
  setScrollPosition(docPath: string, position: LoreScrollPosition): void
  setMapViewport(docPath: string, viewport: Partial<LoreMapViewport>): void
  setOrbitView(docPath: string, view: import('./orbit-state').OrbitState): void
  setLinksOpen(open: boolean): void
  setReferenceTab(tab: LoreUiState['referenceTab']): void

  /** 打开标签面板（互斥：关闭 relationPanel/linkPicker/contextMenu）。 */
  openTagPanel(target: LoreNodeTarget, x: number, y: number): void
  closeTagPanel(): void
  /** 打开关系面板（互斥：关闭 tagPanel/linkPicker/contextMenu）。 */
  openRelationPanel(
    target: LoreNodeTarget,
    x: number,
    y: number,
    focusRelationId?: string | null
  ): void
  closeRelationPanel(): void
  /** 打开链接选择器（互斥：关闭 tagPanel/relationPanel/contextMenu）。 */
  openLinkPicker(input: OpenLinkPickerInput): void
  setLinkPickerQuery(query: string): void
  closeLinkPicker(): void
  /** 打开右键菜单（互斥：关闭 tagPanel/relationPanel/linkPicker）。 */
  openContextMenu(menu: ContextMenuState): void
  closeContextMenu(): void
  /** 打开 Peek（独立浮层，可与其他浮层共存）；已打开时替换目标并更新位置。 */
  openPeek(target: PeekTarget, x: number, y: number, options?: { pinned?: boolean }): void
  closePeek(): void
  /** 拖动可移动浮层（tagPanel / relationPanel / peek）。 */
  moveOverlay(overlay: 'tagPanel' | 'relationPanel' | 'peek', x: number, y: number): void
  /** 关闭单个浮层。 */
  closeOverlay(overlay: LoreOverlayKey): void
  /** 关闭全部浮层（Esc 最外层/切换视图时调用）。 */
  closeAllOverlays(): void
}

/* ============================================================================
 * 四、工厂入参
 * ========================================================================== */

export interface CreateLoreStoreOptions {
  adapter: VaultAdapter
  settings: LoreSettings
  /** 时钟注入（测试用）；默认 `() => Date.now()`。 */
  now?: () => number
  /** 随机数注入（块 ID / 关系 ID 生成，测试用）；默认 `Math.random`。 */
  random?: () => number
  /**
   * `![[target]]` 嵌入 URL 解析器（测试可注入；返回最终可显示 URL，未解析返回 null）。
   * 缺省实现：`adapter.resolveLink(target, docPath)` → 非空则 `adapter.getResourcePath(resolvedPath)`。
   */
  embedResolver?: (target: string, docPath: string) => Promise<string | null>
}
