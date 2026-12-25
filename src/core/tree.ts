/**
 * 设定树索引、路径 / 后代 / 兄弟查询、可见行扁平化、可表达树不变式（I1–I6）与落点辅助。
 *
 * 移植自桌面端 `src/services/lore-core.js`（`indexLoreTree` / `loreDescendants` / `lorePath` /
 * `resolveLoreFocus` / `loreRowAtOffset` / `loreViewportIndices`），并补齐 CONTRACTS 2.3 的树工具与
 * 1.4.6 的可表达树校验、落点辅助。
 *
 * 另外附带 CONTRACTS 2.3 `history.ts` 所列的历史辅助（createLoreHistory / checkpointLore /
 * stepLoreHistory 等）同名实现，便于调用方从同一模块引用（文件所有权限制下本任务未创建 history.ts）。
 *
 * 本模块零 DOM / 零框架依赖；节点身份使用 `LoreNode.uid`。
 */

import { HISTORY_LIMIT, HISTORY_TEXT_GROUP_MS } from './constants'
import { nodeUiKey } from './block-id'
import { parseInlineImage } from './inline-markdown'
import { validateLoreNodeContent } from './markdown-parse'
import type {
  LoreHistorySnapshot,
  LoreHistoryState,
  LoreNode,
  LoreNodeIndex,
  LoreNodeUid,
  LoreTreeInvariantViolation,
  LoreTreeInvariantViolationCode,
} from './types'

// 兼容再导出：持久 UI 键真源位于 block-id.ts；部分调用方 / store 测试从 tree.ts 引用同名函数。
export { nodeUiKey } from './block-id'

/** 扁平可见行（供大纲 / 导航树渲染与行窗口化使用）。 */
export interface LoreFlatRow {
  node: LoreNode
  /** 行序号（0-based，DFS 输出顺序）。 */
  index: number
  /** 节点 `depth`（根为 0）。 */
  depth: number
  hasChildren: boolean
  /** 节点 `parentId`（根为 null；自定义 rootUids 下仍为节点自身父级）。 */
  parentUid: LoreNodeUid | null
  /** 同级索引路径：根层 `[i]`，子层 `[i, j]`…（用于弱键与 nodeUiKey）。 */
  pathIndex: number[]
}

function parentOf(node: Pick<LoreNode, 'parentId'> | null | undefined): string | null {
  return node?.parentId || null
}

/* ============================================================================
 * 一、索引与树查询
 * ========================================================================== */

/**
 * 构建节点索引：
 * - `live` 保持输入 `nodes` 顺序（解析后即 DFS）；
 * - `roots` / `children` 按 `sortOrder` 升序（相等时保持输入顺序）；
 * - `byId` 为 uid → node（重复 uid 时后出现者覆盖，与桌面端一致）。
 *
 * 说明：索引构建本身不递归，环不会导致死循环；环 / 不可达由 `validateLoreTreeInvariants` 报告。
 */
export function indexLoreTree(nodes: readonly LoreNode[]): LoreNodeIndex {
  const list = (Array.isArray(nodes) ? nodes : []).filter((node): node is LoreNode => Boolean(node))
  const live = list.slice()
  const byId = new Map<string, LoreNode>()
  const groups = new Map<string | null, Array<{ node: LoreNode; order: number }>>()
  for (let order = 0; order < live.length; order++) {
    const node = live[order]
    byId.set(node.uid, node)
    const parent = parentOf(node)
    let group = groups.get(parent)
    if (!group) {
      group = []
      groups.set(parent, group)
    }
    group.push({ node, order })
  }
  const children = new Map<string | null, LoreNode[]>()
  for (const [parent, group] of groups) {
    group.sort((a, b) => {
      const diff = (a.node.sortOrder || 0) - (b.node.sortOrder || 0)
      if (diff !== diff) return a.order - b.order
      return diff || a.order - b.order
    })
    children.set(
      parent,
      group.map((item) => item.node)
    )
  }
  const roots = children.get(null) ?? []
  return { byId, children, roots, live }
}

/** 某父节点（null = 根）的已排序子节点；不存在返回空数组。 */
export function loreChildren(index: LoreNodeIndex, uid: LoreNodeUid | null): LoreNode[] {
  return index.children.get(uid) ?? []
}

/** 某节点的全部后代（DFS 顺序，不含自身，防环）。 */
export function loreDescendants(index: LoreNodeIndex, uid: LoreNodeUid): LoreNode[] {
  const result: LoreNode[] = []
  const seen = new Set<string>([uid])
  const pending: LoreNode[] = (index.children.get(uid) ?? []).slice().reverse()
  while (pending.length) {
    const node = pending.pop() as LoreNode
    if (seen.has(node.uid)) continue
    seen.add(node.uid)
    result.push(node)
    const branch = index.children.get(node.uid)
    if (branch) {
      for (let i = branch.length - 1; i >= 0; i--) pending.push(branch[i])
    }
  }
  return result
}

/** 子树节点（含自身，DFS 顺序）；uid 不存在返回空数组。 */
export function subtreeNodes(index: LoreNodeIndex, uid: LoreNodeUid): LoreNode[] {
  const self = index.byId.get(uid)
  if (!self) return []
  return [self, ...loreDescendants(index, uid)]
}

/** 根 → 自身的节点路径（防环；uid 不存在返回空数组）。 */
export function lorePath(index: LoreNodeIndex, uid: LoreNodeUid): LoreNode[] {
  const seen = new Set<string>()
  const result: LoreNode[] = []
  let cur: LoreNode | undefined = index.byId.get(uid)
  while (cur && !seen.has(cur.uid)) {
    seen.add(cur.uid)
    result.unshift(cur)
    cur = cur.parentId ? index.byId.get(cur.parentId) : undefined
  }
  return result
}

/** 根 → 自身的 uid 路径。 */
export function lorePathIds(index: LoreNodeIndex, uid: LoreNodeUid): LoreNodeUid[] {
  return lorePath(index, uid).map((node) => node.uid)
}

/** 同级前 / 后一个兄弟（delta = -1 / 1）；不存在返回 null。 */
export function loreSibling(index: LoreNodeIndex, uid: LoreNodeUid, delta: -1 | 1): LoreNode | null {
  const node = index.byId.get(uid)
  if (!node) return null
  const siblings = index.children.get(parentOf(node)) ?? []
  const at = siblings.findIndex((item) => item.uid === uid)
  if (at < 0) return null
  return siblings[at + delta] ?? null
}

/**
 * 解析聚焦 / 恢复目标：在 `wantedUid` 与 `ancestors`（逆序）中找第一个存在于 `nodes` 的 uid；
 * 没有返回 null。
 */
export function resolveLoreFocus(
  nodes: readonly LoreNode[],
  wantedUid: LoreNodeUid | null | undefined,
  ancestors: readonly LoreNodeUid[] = []
): LoreNodeUid | null {
  if (!wantedUid) return null
  const live = new Set<string>()
  for (const node of nodes || []) {
    // `deletedAt` 为桌面端软删字段；插件节点没有该字段，宽容兼容旧形状数据。
    if (node && typeof node.uid === 'string' && node.uid && !(node as { deletedAt?: unknown }).deletedAt) {
      live.add(node.uid)
    }
  }
  const candidates = [wantedUid, ...Array.from(ancestors || []).reverse()]
  for (const candidate of candidates) {
    if (live.has(candidate)) return candidate
  }
  return null
}

/** 由父链计算所有节点深度（根 0；父缺失 / 成环时安全终止）。 */
export function computeDepthMap(nodes: readonly LoreNode[]): Map<LoreNodeUid, number> {
  const list = Array.isArray(nodes) ? nodes : []
  const byId = new Map<string, LoreNode>()
  for (const node of list) {
    if (node) byId.set(node.uid, node)
  }
  const depths = new Map<LoreNodeUid, number>()
  for (const node of list) {
    if (!node) continue
    const seen = new Set<string>([node.uid])
    let depth = 0
    let cur = node.parentId ? byId.get(node.parentId) : undefined
    while (cur && !seen.has(cur.uid)) {
      seen.add(cur.uid)
      depth++
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
    depths.set(node.uid, depth)
  }
  return depths
}

/**
 * 列表族深度：从根到该节点的**祖先**中 `blockType !== 'heading'` 的数量（不含自身）。
 * 这是规范缩进列的唯一真源（解析 / 序列化 / 移动共用）。
 */
export function listDepthOf(index: LoreNodeIndex, uid: LoreNodeUid): number {
  const path = lorePath(index, uid)
  let count = 0
  for (let i = 0; i < path.length - 1; i++) {
    if (path[i].blockType !== 'heading') count++
  }
  return count
}

/** 列表族缩进列 = listDepthOf × indentStep（默认 2）。 */
export function listIndentOf(index: LoreNodeIndex, uid: LoreNodeUid, indentStep = 2): number {
  return listDepthOf(index, uid) * indentStep
}

/* ============================================================================
 * 二、扁平行与窗口化
 * ========================================================================== */

function flattenRows(
  index: LoreNodeIndex,
  rootUids: readonly LoreNodeUid[],
  folded: ReadonlySet<LoreNodeUid> | null
): LoreFlatRow[] {
  const rows: LoreFlatRow[] = []
  const visited = new Set<string>()
  const walk = (uid: string, pathIndex: number[]): void => {
    const node = index.byId.get(uid)
    if (!node || visited.has(uid)) return
    visited.add(uid)
    const children = index.children.get(uid) ?? []
    rows.push({
      node,
      index: rows.length,
      depth: typeof node.depth === 'number' ? node.depth : 0,
      hasChildren: children.length > 0,
      parentUid: parentOf(node),
      pathIndex: pathIndex.slice(),
    })
    if (folded && folded.has(uid)) return
    for (let i = 0; i < children.length; i++) {
      walk(children[i].uid, [...pathIndex, i])
    }
  }
  for (let i = 0; i < rootUids.length; i++) walk(rootUids[i], [i])
  return rows
}

/** 从 `rootUids` 做 DFS 展开全部节点（`folded` 中的节点只输出自身，不展开其子节点）。 */
export function flattenVisibleRows(
  index: LoreNodeIndex,
  rootUids: readonly LoreNodeUid[],
  folded: ReadonlySet<LoreNodeUid>
): LoreFlatRow[] {
  const roots = rootUids ?? index.roots.map((root) => root.uid)
  return flattenRows(index, roots, folded ?? new Set())
}

/** 从 `rootUids ?? index.roots` 做 DFS 展开全部节点（忽略折叠）。 */
export function flattenAllRows(
  index: LoreNodeIndex,
  rootUids?: readonly LoreNodeUid[]
): LoreFlatRow[] {
  const roots = rootUids ?? index.roots.map((root) => root.uid)
  return flattenRows(index, roots, null)
}

/**
 * uiKey → uid 映射：遍历 `flattenAllRows`，对每个节点用 `nodeUiKey`（有块 ID → `b:<blockId>`；
 * 否则 `w:<hashText(pathIndex.join('.') + '|' + text)>`）建映射；重复键保留第一个。
 */
export function uiKeyToUidMap(index: LoreNodeIndex): Map<string, LoreNodeUid> {
  const map = new Map<string, LoreNodeUid>()
  for (const row of flattenAllRows(index)) {
    const key = nodeUiKey(row.node, row.pathIndex)
    if (!map.has(key)) map.set(key, row.node.uid)
  }
  return map
}

/** 按持久 UI 键查找节点（b:<blockId> / w:<弱键>）；未命中返回 null。 */
export function findNodeByUiKey(index: LoreNodeIndex, key: string): LoreNode | null {
  const uid = uiKeyToUidMap(index).get(key)
  return uid !== undefined ? index.byId.get(uid) ?? null : null
}

/** 行偏移二分查找（`offsets` 为递增的行顶部数组，含末尾哨兵；原样移植 lore-core.js）。 */
export function loreRowAtOffset(offsets: readonly number[], offset: number): number {
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const mid = (low + high) >>> 1
    if (offsets[mid + 1] <= offset) low = mid + 1
    else high = mid
  }
  return low
}

/** 视口可见行索引（overscan + 固定 pinned 行；原样移植 lore-core.js）。 */
export function loreViewportIndices(
  offsets: readonly number[],
  top: number,
  height: number,
  overscan: number,
  pinned: readonly number[]
): number[] {
  const count = offsets.length - 1
  const start = loreRowAtOffset(offsets, top - overscan)
  const bottom = top + height + overscan
  const indices = new Set<number>(pinned.filter((index) => index >= 0 && index < count))
  for (let index = start; index < count && offsets[index] < bottom; index++) indices.add(index)
  return [...indices].sort((a, b) => a - b)
}

/* ============================================================================
 * 三、可表达树不变式（CONTRACTS 1.4.6：I1–I5 + I6）
 * ========================================================================== */

/**
 * 校验可表达树不变式（I1–I5 + I6），返回全部违规（不短路）；合法返回 `[]`。
 *
 * 顺序：duplicate-uid → missing-parent → cycle/不可达 → heading 父级/层级（I1）→
 * heading 后缀（I2）→ 同级 heading 层级不增（I3）→ image 叶子（I4）→ 内容级（I6）。
 */
export function validateLoreTreeInvariants(nodes: readonly LoreNode[]): LoreTreeInvariantViolation[] {
  const list = (Array.isArray(nodes) ? nodes : []).filter((node): node is LoreNode => Boolean(node))
  const violations: LoreTreeInvariantViolation[] = []
  const add = (
    code: LoreTreeInvariantViolationCode,
    uid: LoreNodeUid,
    parentUid: LoreNodeUid | null,
    message: string
  ): void => {
    violations.push({ code, uid, parentUid: parentUid ?? null, message })
  }

  /* ---- I5：uid 唯一 / 父节点存在 / 连通无环 ---- */
  const seenUid = new Set<string>()
  for (const node of list) {
    if (seenUid.has(node.uid)) {
      add('duplicate-uid', node.uid, parentOf(node), `节点 uid 重复：${node.uid}`)
    } else {
      seenUid.add(node.uid)
    }
  }
  for (const node of list) {
    const parentId = parentOf(node)
    if (parentId !== null && !seenUid.has(parentId)) {
      add('missing-parent', node.uid, parentId, `父节点不存在：${parentId}`)
    }
  }

  const index = indexLoreTree(list)
  const byId = index.byId
  const visited = new Set<LoreNode>()
  const stack: LoreNode[] = (index.children.get(null) ?? []).slice().reverse()
  while (stack.length) {
    const current = stack.pop() as LoreNode
    if (visited.has(current)) {
      add('cycle', current.uid, parentOf(current), `节点被重复访问（存在环）：${current.uid}`)
      continue
    }
    visited.add(current)
    const kids = index.children.get(current.uid) ?? []
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
  }
  for (const node of list) {
    if (!visited.has(node)) {
      add('cycle', node.uid, parentOf(node), `节点无法从根到达（成环或父链断裂）：${node.uid}`)
    }
  }

  /* ---- I1：heading 父级与层级 ---- */
  for (const node of list) {
    if (node.blockType !== 'heading') continue
    const parentId = parentOf(node)
    const rawLevel = node.rawLevel
    const levelOk =
      typeof rawLevel === 'number' && Number.isInteger(rawLevel) && rawLevel >= 1 && rawLevel <= 6
    if (!levelOk) {
      add('heading-level', node.uid, parentId, 'heading 的 rawLevel 必须在 1..6')
    }
    if (parentId !== null) {
      const parent = byId.get(parentId)
      if (parent && parent.blockType !== 'heading') {
        add('heading-parent', node.uid, parentId, 'heading 的父节点必须是 null 或另一个 heading')
      } else if (parent && parent.blockType === 'heading' && levelOk) {
        const parentLevel = parent.rawLevel
        const parentOk =
          typeof parentLevel === 'number' &&
          Number.isInteger(parentLevel) &&
          parentLevel >= 1 &&
          parentLevel <= 6
        if (parentOk && parentLevel >= rawLevel) {
          add(
            'heading-level',
            node.uid,
            parentId,
            `heading 层级 ${rawLevel} 必须大于父 heading 层级 ${parentLevel}`
          )
        }
      }
    }
  }

  /* ---- I2：标题后缀（每个父节点含根） ---- */
  const parentEntries = Array.from(index.children.entries()).filter(
    ([parentId]) => parentId === null || byId.has(parentId)
  )
  for (const [parentId, children] of parentEntries) {
    let seenHeading = false
    for (const child of children) {
      if (child.blockType === 'heading') seenHeading = true
      else if (seenHeading) {
        add('heading-suffix', child.uid, parentId, '标题子节点之后不能再出现非标题子节点')
      }
    }
  }

  /* ---- I3：同级 heading 兄弟层级不增 ---- */
  for (const [parentId, children] of parentEntries) {
    let prevHeadingLevel: number | null = null
    for (const child of children) {
      if (child.blockType !== 'heading') continue
      const level =
        typeof child.rawLevel === 'number' && Number.isInteger(child.rawLevel) ? child.rawLevel : null
      if (prevHeadingLevel !== null && level !== null && level > prevHeadingLevel) {
        add('heading-sibling-order', child.uid, parentId, '同级 heading 兄弟的后一个层级不能高于前一个')
      }
      prevHeadingLevel = level
    }
  }

  /* ---- I4：image 是叶子 ---- */
  for (const node of list) {
    if (node.blockType === 'image' && (index.children.get(node.uid)?.length ?? 0) > 0) {
      add('image-leaf', node.uid, parentOf(node), 'image 节点不能有子节点')
    }
  }

  /* ---- I6：内容级行分类往返（复用 markdown-parse.ts 的唯一真源实现） ---- */
  for (const node of list) {
    const contentViolations = validateLoreNodeContent(node)
    for (const violation of contentViolations) {
      add(violation.code, violation.uid ?? node.uid, violation.parentUid ?? parentOf(node), violation.message)
    }
    // I6f 补充：image 节点与 images[0] 一致（markdown-parse 的 Pick 入参不含 images，这里按完整节点校验）。
    if (
      node.blockType === 'image' &&
      !contentViolations.some((v) => v.code === 'image-syntax') &&
      Array.isArray(node.images) &&
      node.images.length > 0
    ) {
      const parsed = parseInlineImage(node.markdown)
      const first = node.images[0]
      const matches =
        parsed !== null &&
        first !== undefined &&
        parsed.raw === first.raw &&
        parsed.target === first.target &&
        parsed.alt === first.alt &&
        parsed.embed === first.embed &&
        parsed.width === first.width
      if (!matches) {
        add('image-syntax', node.uid, parentOf(node), 'image 节点 images[0] 与 markdown 解析结果不一致')
      }
    }
  }

  return violations
}

/** 树是否可表达（不变式违规为空）。 */
export function isRepresentableTree(nodes: readonly LoreNode[]): boolean {
  return validateLoreTreeInvariants(nodes).length === 0
}

/* ============================================================================
 * 四、结构动作落点辅助（CONTRACTS 1.4.6）
 * ========================================================================== */

/**
 * 沿「最后一个子节点是 heading」链下钻，返回最终可挂载非 heading 末尾子节点的父 uid。
 * `parentUid` 不存在时返回原值（调用方先校验节点存在）。
 */
export function resolveLastChildTarget(index: LoreNodeIndex, parentUid: LoreNodeUid): LoreNodeUid {
  let current = parentUid
  const seen = new Set<string>()
  while (!seen.has(current)) {
    seen.add(current)
    const kids = index.children.get(current) ?? []
    const last = kids[kids.length - 1]
    if (!last || last.blockType !== 'heading') break
    current = last.uid
  }
  return current
}

/**
 * 文档级追加父节点：最后一个根是 heading → 沿最后 heading 子链下钻；否则 null（根级末尾；无根节点也为 null）。
 */
export function resolveDocumentAppendParent(index: LoreNodeIndex): LoreNodeUid | null {
  const roots = index.roots || []
  if (!roots.length) return null
  const last = roots[roots.length - 1]
  return last.blockType === 'heading' ? resolveLastChildTarget(index, last.uid) : null
}

/* ============================================================================
 * 五、历史快照辅助（CONTRACTS 2.3 history.ts 同名导出；见文件头说明）
 * ========================================================================== */

/** 新建文档历史状态。 */
export function createLoreHistory(): LoreHistoryState {
  return { past: [], future: [], group: null, at: 0 }
}

/** 深拷贝历史快照（优先 structuredClone，不可用时回退 JSON）。 */
export function cloneHistorySnapshot(snapshot: LoreHistorySnapshot): LoreHistorySnapshot {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(snapshot)
    } catch {
      // 回退 JSON（快照为纯数据）。
    }
  }
  return JSON.parse(JSON.stringify(snapshot)) as LoreHistorySnapshot
}

/**
 * 在**变更前**压入快照：
 * 若 `group` 为空、或 `group !== history.group`、或 `at - history.at > textGroupMs`、或 `past` 为空
 * → push `cloneHistorySnapshot(snapshotBefore)`，超出 `limit` 时 shift 最旧；
 * 随后更新 group / at 并清空 future。
 */
export function checkpointLore(
  history: LoreHistoryState,
  snapshotBefore: LoreHistorySnapshot,
  options: { group?: string | null; at?: number; limit?: number; textGroupMs?: number } = {}
): void {
  const { group = null, at = Date.now(), limit = HISTORY_LIMIT, textGroupMs = HISTORY_TEXT_GROUP_MS } = options
  const nextGroup = group ?? null
  if (!nextGroup || nextGroup !== history.group || at - history.at > textGroupMs || !history.past.length) {
    history.past.push(cloneHistorySnapshot(snapshotBefore))
    const max = Math.max(0, Math.floor(limit))
    while (history.past.length > max) history.past.shift()
  }
  history.group = nextGroup
  history.at = at
  history.future = []
}

/** 撤销 / 重做一步：弹出目标栈顶，把当前快照压入另一侧，清空 group；空栈返回 null。 */
export function stepLoreHistory(
  history: LoreHistoryState,
  current: LoreHistorySnapshot,
  direction: 'undo' | 'redo'
): LoreHistorySnapshot | null {
  const from = direction === 'redo' ? history.future : history.past
  const to = direction === 'redo' ? history.past : history.future
  const state = from.pop()
  if (!state) return null
  to.push(cloneHistorySnapshot(current))
  history.group = null
  return state
}

/** 是否存在可撤销步骤。 */
export function canUndo(history: LoreHistoryState): boolean {
  return history.past.length > 0
}

/** 是否存在可重做步骤。 */
export function canRedo(history: LoreHistoryState): boolean {
  return history.future.length > 0
}
