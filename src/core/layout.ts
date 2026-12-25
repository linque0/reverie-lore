/**
 * 设定层级视觉导图：纯函数布局与折叠计算（移植自桌面端 `src/services/lore-tree-layout.js`）。
 *
 * 支持单侧（single）与左右双侧（double）分支排布、多级折叠深度探测、肘形（elbow）/贝塞尔（curve）连线、
 * 大图（>120 可见节点）紧凑间距，以及按节点规模自动选择的初始折叠集合。
 *
 * 本模块零 DOM / 零框架依赖；节点身份使用 `LoreNode.uid`。
 */

import { DEFAULT_IMAGE_WIDTH } from './constants'
import type { LoreNode, LoreNodeIndex } from './types'

const MIN_COLUMN_WIDTH = 320
const COLUMN_GAP = 76
const BRANCH_GAP = 24
const ROOT_GAP = 64
const COMPACT_BRANCH_GAP = 14
const COMPACT_ROOT_GAP = 36
const COMPACT_VISIBLE_THRESHOLD = 120
const PADDING = 48

/** 布局条目：键与 `children` 均为节点 uid；`imageWidth` 用于列宽下限估算。 */
export interface LoreTreeLayoutEntry {
  uid: string
  children: string[]
  imageWidth?: number
}

/** DOM 实测卡片尺寸。 */
export interface LoreTreeSize {
  width: number
  height: number
}

export interface LoreTreeLayoutOptions {
  mode?: 'single' | 'double'
  edgeStyle?: 'elbow' | 'curve'
  centerWidth?: number
  centerHeight?: number
}

export interface LoreTreeLayoutNode {
  id: string
  depth: number
  side: 'left' | 'right'
  width: number
  height: number
  x: number
  y: number
  columnWidth: number
  childCount: number
  collapsed: boolean
}

export interface LoreTreeLayoutEdge {
  id: string
  parentId: string | null
  depth: number
  d: string
}

export interface LoreTreeLayoutResult {
  center: { x: number; y: number; width: number; height: number }
  nodes: LoreTreeLayoutNode[]
  edges: LoreTreeLayoutEdge[]
  bounds: { x: number; y: number; w: number; h: number }
}

type EdgeStyle = 'elbow' | 'curve'

function edgePath(
  start: number,
  y1: number,
  end: number,
  y2: number,
  trunk: number,
  direction: number,
  edgeStyle: EdgeStyle
): string {
  const x1 = Math.round(start)
  const sy1 = Math.round(y1)
  const x2 = Math.round(end)
  const sy2 = Math.round(y2)
  const tx = Math.round(trunk)
  if (edgeStyle === 'curve') {
    const span = x2 - x1
    const c1x = Math.round(x1 + span * 0.46)
    const c2x = Math.round(x2 - span * 0.46)
    return `M${x1} ${sy1}C${c1x} ${sy1},${c2x} ${sy2},${x2} ${sy2}`
  }
  const dy = sy2 - sy1
  if (Math.abs(dy) <= 1) return `M${x1} ${sy1}H${x2}`
  const dx1 = tx - x1
  const dx2 = x2 - tx
  const r = Math.max(0, Math.min(10, Math.floor(Math.abs(dy) / 2), Math.abs(dx1), Math.abs(dx2)))
  if (r < 2) return `M${x1} ${sy1}H${tx}V${sy2}H${x2}`
  const sx = Math.sign(dx1) || direction
  const ex = Math.sign(dx2) || direction
  const sy = Math.sign(dy)
  return `M${x1} ${sy1}H${tx - sx * r}Q${tx} ${sy1} ${tx} ${sy1 + sy * r}V${sy2 - sy * r}Q${tx} ${sy2} ${tx + ex * r} ${sy2}H${x2}`
}

/** 计算根节点集合下的最大树深度（根为 1），用于导图工具栏折叠层级选择器。 */
export function loreTreeMaxDepth(
  rootIds: readonly string[],
  childrenOf: (id: string) => readonly string[]
): number {
  const visited = new Set<string>()
  let max = 0
  const walk = (id: string, depth: number): void => {
    if (visited.has(id)) return
    visited.add(id)
    if (depth > max) max = depth
    for (const childId of childrenOf(id) || []) walk(childId, depth + 1)
  }
  for (const id of rootIds || []) walk(id, 1)
  return max
}

/** 生成展开至第 level 级时需要折叠的父节点 ID 集合（`Infinity` 表示全展开）。 */
export function loreFoldedIdsForLevel(
  rootIds: readonly string[],
  childrenOf: (id: string) => readonly string[],
  level: number
): Set<string> {
  const next = new Set<string>()
  if (level === Infinity) return next
  const visited = new Set<string>()
  const cutoff = Math.max(0, Number(level) || 0) - 1
  const walk = (id: string, depth: number): void => {
    if (visited.has(id)) return
    visited.add(id)
    const kids = childrenOf(id) || []
    if (!kids.length) return
    if (depth >= cutoff) next.add(id)
    for (const childId of kids) walk(childId, depth + 1)
  }
  for (const id of rootIds || []) walk(id, 0)
  return next
}

/** 反推当前折叠状态对应的统一展开层级；若各分支展开深度不一致则返回 null。 */
export function loreActiveFoldLevel(
  rootIds: readonly string[],
  childrenOf: (id: string) => readonly string[],
  folded: ReadonlySet<string>
): number | null {
  const visited = new Set<string>()
  let hasFoldable = false
  let minCollapsedDepth = Infinity
  let maxExpandedDepth = -1
  const walk = (id: string, depth: number): void => {
    if (visited.has(id)) return
    visited.add(id)
    const kids = childrenOf(id) || []
    if (!kids.length) return
    hasFoldable = true
    if (folded?.has(id)) {
      if (depth < minCollapsedDepth) minCollapsedDepth = depth
      return
    }
    if (depth > maxExpandedDepth) maxExpandedDepth = depth
    for (const childId of kids) walk(childId, depth + 1)
  }
  for (const id of rootIds || []) walk(id, 0)
  if (!hasFoldable || minCollapsedDepth === Infinity) return Infinity
  if (maxExpandedDepth >= minCollapsedDepth) return null
  return minCollapsedDepth + 1
}

/**
 * 按当前作用域节点规模计算初始折叠集合：
 * - ≤40 节点：全展开（保持小树原有观感）；
 * - 41–150 节点：自动收敛至可见节点 ≤ maxVisible 的最深层级（保底至少 2 级）；
 * - >150 节点：默认展开至 2 级骨架；
 * - 若传入作用域内的 activeId，自动展开其祖先链确保目标可见。
 */
export function loreInitialFoldedIds(
  rootIds: readonly string[],
  childrenOf: (id: string) => readonly string[],
  options: { maxVisible?: number; activeId?: string | null } = {}
): Set<string> {
  const { maxVisible = 48, activeId = null } = options || {}
  const roots = rootIds || []
  const visited = new Set<string>()
  const parentOf = new Map<string, string>()
  let maxDepth = 0

  const scan = (id: string, depth: number, parent: string | null): void => {
    if (visited.has(id)) return
    visited.add(id)
    if (parent != null) parentOf.set(id, parent)
    if (depth > maxDepth) maxDepth = depth
    for (const childId of childrenOf(id) || []) scan(childId, depth + 1, id)
  }
  for (const id of roots) scan(id, 1, null)

  const total = visited.size
  if (total <= 40) return new Set()

  const countVisible = (folded: Set<string>): number => {
    const seen = new Set<string>()
    const walk = (id: string): void => {
      if (seen.has(id)) return
      seen.add(id)
      if (folded.has(id)) return
      for (const childId of childrenOf(id) || []) walk(childId)
    }
    for (const id of roots) walk(id)
    return seen.size
  }

  let level = 2
  if (total <= 150) {
    for (let candidate = Math.max(2, maxDepth); candidate >= 2; candidate--) {
      if (countVisible(loreFoldedIdsForLevel(roots, childrenOf, candidate)) <= maxVisible) {
        level = candidate
        break
      }
    }
  }

  const folded = loreFoldedIdsForLevel(roots, childrenOf, level)
  if (activeId && visited.has(activeId)) {
    let cur = parentOf.get(activeId)
    const guard = new Set<string>()
    while (cur != null && !guard.has(cur)) {
      guard.add(cur)
      folded.delete(cur)
      cur = parentOf.get(cur)
    }
  }
  return folded
}

interface MeasuredBand {
  child: MeasuredTree
  offset: number
}

interface MeasuredTree {
  id: string
  depth: number
  width: number
  height: number
  bands: MeasuredBand[]
  shift: number
  mid: number
  collapsed: boolean
  childCount: number
  extent: number
}

interface LayoutColumn {
  limit: number
  width: number
  edge: number
}

interface LayoutSide {
  columns: LayoutColumn[]
  trees: MeasuredTree[]
}

interface PlaceableParent {
  id?: string | null
  x: number
  y: number
  width: number
  height: number
}

/** 执行两遍树布局（先自底向上度量子树纵向跨度与列宽，再自顶向下落定节点坐标与连线路径）。 */
export function layoutLoreTree(
  rootIds: readonly string[],
  entries: ReadonlyMap<string, LoreTreeLayoutEntry>,
  folded: ReadonlySet<string>,
  sizes: ReadonlyMap<string, LoreTreeSize>,
  options: LoreTreeLayoutOptions = {}
): LoreTreeLayoutResult {
  const { mode = 'single', edgeStyle = 'elbow', centerWidth = 132, centerHeight = 42 } = options || {}
  const style: EdgeStyle = edgeStyle === 'curve' ? 'curve' : 'elbow'

  const visibleSeen = new Set<string>()
  const countVisible = (id: string): void => {
    const entry = entries.get(id)
    if (!entry || visibleSeen.has(id)) return
    visibleSeen.add(id)
    if (folded.has(id)) return
    for (const child of entry.children) countVisible(child)
  }
  for (const id of rootIds) countVisible(id)
  const compact = visibleSeen.size > COMPACT_VISIBLE_THRESHOLD
  const branchGap = compact ? COMPACT_BRANCH_GAP : BRANCH_GAP
  const rootGap = compact ? COMPACT_ROOT_GAP : ROOT_GAP

  const seen = new Set<string>()
  const sides: Record<'left' | 'right', LayoutSide> = {
    left: { columns: [], trees: [] },
    right: { columns: [], trees: [] },
  }
  const center = {
    x: Math.round(-centerWidth / 2),
    y: Math.round(-centerHeight / 2),
    width: centerWidth,
    height: centerHeight,
  }

  function measure(id: string, side: LayoutSide, depth: number): MeasuredTree | null {
    const entry = entries.get(id)
    if (!entry || seen.has(id)) return null
    seen.add(id)
    let column = side.columns[depth]
    if (!column) {
      column = { limit: MIN_COLUMN_WIDTH, width: 0, edge: 0 }
      side.columns[depth] = column
    }
    column.limit = Math.max(column.limit, entry.imageWidth || 0)
    const size = sizes.get(id)
    const width = size?.width || Math.max(80, entry.imageWidth || 0)
    const height = size?.height || 30
    column.width = Math.max(column.width, width)
    const collapsed = folded.has(id)
    const children: MeasuredTree[] = []
    if (!collapsed) {
      for (const child of entry.children) {
        const measured = measure(child, side, depth + 1)
        if (measured) children.push(measured)
      }
    }
    let bottom = 0
    const bands: MeasuredBand[] = children.map((child) => {
      const band: MeasuredBand = { child, offset: bottom }
      bottom += child.extent + branchGap
      return band
    })
    const first = bands[0]
    const last = bands[bands.length - 1]
    const mid = first && last ? (first.child.mid + last.offset + last.child.mid) / 2 : height / 2
    const shift = Math.max(0, height / 2 - mid)
    return {
      id,
      depth,
      width,
      height,
      bands,
      shift,
      mid: mid + shift,
      collapsed,
      childCount: entry.children.length,
      extent: shift + Math.max(mid + height / 2, bottom - branchGap),
    }
  }

  for (const [index, id] of rootIds.entries()) {
    const side = mode === 'double' && index % 2 ? sides.left : sides.right
    const tree = measure(id, side, 0)
    if (tree) side.trees.push(tree)
  }

  const nodes: LoreTreeLayoutNode[] = []
  const edges: LoreTreeLayoutEdge[] = []
  let minX = center.x
  let minY = center.y
  let maxX = center.x + center.width
  let maxY = center.y + center.height

  function place(
    tree: MeasuredTree,
    top: number,
    parent: PlaceableParent,
    side: LayoutSide,
    name: 'left' | 'right'
  ): void {
    const direction = name === 'right' ? 1 : -1
    const column = side.columns[tree.depth]
    const node: LoreTreeLayoutNode = {
      id: tree.id,
      depth: tree.depth,
      side: name,
      width: tree.width,
      height: tree.height,
      x: Math.round(direction > 0 ? column.edge : column.edge - tree.width),
      y: Math.round(top + tree.mid - tree.height / 2),
      columnWidth: column.limit,
      childCount: tree.childCount,
      collapsed: tree.collapsed,
    }
    nodes.push(node)
    minX = Math.min(minX, node.x)
    minY = Math.min(minY, node.y)
    maxX = Math.max(maxX, node.x + node.width)
    maxY = Math.max(maxY, node.y + node.height)
    const start = direction > 0 ? parent.x + parent.width : parent.x
    const end = direction > 0 ? node.x : node.x + node.width
    const trunk = column.edge - (direction * COLUMN_GAP) / 2
    const y1 = parent.y + parent.height / 2
    const y2 = node.y + node.height / 2
    edges.push({
      id: node.id,
      parentId: parent.id ?? null,
      depth: tree.depth,
      d: edgePath(start, y1, end, y2, trunk, direction, style),
    })
    for (const band of tree.bands) {
      place(band.child, top + tree.shift + band.offset, node, side, name)
    }
  }

  for (const name of ['left', 'right'] as const) {
    const side = sides[name]
    const direction = name === 'right' ? 1 : -1
    let x = direction * (centerWidth / 2 + COLUMN_GAP)
    for (const column of side.columns) {
      column.edge = x
      x += direction * (column.width + COLUMN_GAP)
    }
    const height = side.trees.reduce((sum, tree) => sum + tree.extent + rootGap, -rootGap)
    let y = -height / 2
    for (const tree of side.trees) {
      place(tree, y, center, side, name)
      y += tree.extent + rootGap
    }
  }

  return {
    center,
    nodes,
    edges,
    bounds: {
      x: minX - PADDING,
      y: minY - PADDING,
      w: maxX - minX + 2 * PADDING,
      h: maxY - minY + 2 * PADDING,
    },
  }
}

/** 导图卡片未显式传入图片宽度计算器时的默认估算（与 `media.ts::nodeImageWidth` 语义一致）。 */
function defaultNodeImageWidth(node: Pick<LoreNode, 'images'>): number {
  const images = Array.isArray(node?.images) ? node.images : []
  if (!images.length) return 0
  let max = 0
  for (const image of images) {
    const width = image?.width ?? DEFAULT_IMAGE_WIDTH
    if (typeof width === 'number' && Number.isFinite(width)) max = Math.max(max, width)
  }
  return max
}

/**
 * 由节点索引构建导图布局条目（键 = uid）。
 * 默认 `imageWidth` 与 `media.ts::nodeImageWidth` 一致（图片宽度最大值，无图 0）。
 */
export function loreTreeEntriesFromIndex(
  index: LoreNodeIndex,
  computeImageWidth?: (node: LoreNode) => number
): Map<string, LoreTreeLayoutEntry> {
  const widthOf = computeImageWidth ?? defaultNodeImageWidth
  const map = new Map<string, LoreTreeLayoutEntry>()
  const nodes = index?.live ?? []
  for (const node of nodes) {
    const children = index.children.get(node.uid) ?? []
    map.set(node.uid, {
      uid: node.uid,
      children: children.map((child) => child.uid),
      imageWidth: widthOf(node),
    })
  }
  return map
}
