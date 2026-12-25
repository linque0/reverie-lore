/**
 * 设定树移动计划（移植自桌面端 `src/services/lore-move.js`，节点身份由 `id` 改为 `uid`）。
 *
 * `planLoreMove` 是纯函数：只读节点数组，返回需要更新的 `{ uid, parentId, sortOrder }` 补丁
 * （`sortOrder = 同级 index * 1000`；仅包含真正发生变化的节点）。
 * 支持模式：`before` / `after` / `inside` / `outdent` / `lift` / `sink` / `swap` / `root`。
 *
 * 与桌面端的一处契约差异（CONTRACTS 2.3）：
 * - 输入 `nodes` 可乱序，计算同级顺序前先按 `sortOrder` 升序（相等时保持输入顺序）排序；
 * - `mode:'root'` 在 `placement.allowRoot === true` 时始终落到根级末尾（桌面调用方总是传 `targetUid=null`）。
 */

import { computeDepthMap, indexLoreTree, listIndentOf, loreSibling } from './tree'
import { expandIndentCols } from './markdown-parse'
import type { LoreMovePatch, LoreNode, LoreNodeUid, MoveMode, MovePlacement } from './types'

function parentOf(node: Pick<LoreNode, 'parentId'> | null | undefined): string | null {
  return node?.parentId || null
}

/**
 * 计算移动补丁（纯函数，不修改 `nodes`）。
 * 循环 / 非法 / 无变化均返回 `[]`。
 */
export function planLoreMove(
  nodes: readonly LoreNode[],
  sourceUid: LoreNodeUid,
  targetUid: LoreNodeUid | null,
  mode: MoveMode,
  placement?: MovePlacement
): LoreMovePatch[] {
  const list = (Array.isArray(nodes) ? nodes : []).filter((node): node is LoreNode => Boolean(node))
  const byId = new Map<string, LoreNode>()
  for (const node of list) byId.set(node.uid, node)
  const nodeOf = (uid: string | null | undefined): LoreNode | undefined => (uid ? byId.get(uid) : undefined)

  const source = nodeOf(sourceUid)
  const allowRoot = placement?.allowRoot === true
  const toRoot = allowRoot && mode === 'root'
  // `root` 模式语义是「移到根级末尾」，忽略 targetUid（桌面调用方总是传 null；契约要求落到根级末尾）。
  const target = toRoot ? undefined : nodeOf(targetUid)
  if (!source || (!allowRoot && !source.parentId) || sourceUid === targetUid || (!target && !toRoot)) return []

  /** 按 sortOrder 升序（相等时保持输入顺序）取某父级的兄弟 uid 列表。 */
  const sortedSiblings = (parentId: string | null): string[] => {
    const items: Array<{ node: LoreNode; order: number }> = []
    let order = 0
    for (const node of list) {
      if (parentOf(node) !== parentId) continue
      items.push({ node, order: order++ })
    }
    items.sort((a, b) => {
      const diff = (a.node.sortOrder || 0) - (b.node.sortOrder || 0)
      if (diff !== diff) return a.order - b.order
      return diff || a.order - b.order
    })
    return items.map((item) => item.node.uid)
  }

  const oldParent = parentOf(source)
  if (oldParent && !byId.has(oldParent)) return []

  const lists = new Map<string | null, string[]>()
  const listOf = (parentId: string | null): string[] => {
    let ids = lists.get(parentId)
    if (!ids) {
      ids = sortedSiblings(parentId)
      lists.set(parentId, ids)
    }
    return ids
  }
  const remove = (ids: string[], uid: string): void => {
    const at = ids.indexOf(uid)
    if (at >= 0) ids.splice(at, 1)
  }
  const replace = (ids: string[], uid: string, next: string): void => {
    const at = ids.indexOf(uid)
    if (at >= 0) ids.splice(at, 1, next)
  }

  const newParents = new Map<string, string | null>()
  const path = new Set<string>()
  let pathChild: string | undefined
  let targetRoot: LoreNode | undefined = target
  while (targetRoot?.parentId) {
    if (path.has(targetRoot.uid)) return []
    path.add(targetRoot.uid)
    if (targetRoot.parentId === sourceUid) pathChild = targetRoot.uid
    targetRoot = byId.get(targetRoot.parentId)
  }
  const descendant = path.has(sourceUid)

  if (mode === 'swap') {
    if (!descendant || !oldParent || !target) return []
    const targetId = target.uid
    const targetParent = parentOf(target)
    replace(listOf(oldParent), sourceUid, targetId)
    if (targetParent === sourceUid) {
      remove(listOf(sourceUid), targetId)
      listOf(targetId).push(sourceUid)
      newParents.set(sourceUid, targetId)
    } else {
      if (pathChild === undefined) return []
      replace(listOf(targetParent), targetId, sourceUid)
      remove(listOf(sourceUid), pathChild)
      listOf(targetId).push(pathChild)
      newParents.set(pathChild, targetId)
      newParents.set(sourceUid, targetParent)
    }
    newParents.set(targetId, oldParent)
  } else {
    if (descendant || (!toRoot && !['before', 'after', 'inside', 'outdent', 'lift', 'sink'].includes(mode))) {
      return []
    }
    const reference = mode === 'outdent' ? nodeOf(oldParent) : target
    if (!reference && !toRoot) return []
    const byLevel = mode === 'lift' || mode === 'sink'
    let parent: string | null
    if (mode === 'inside' || byLevel) parent = (reference as LoreNode).uid
    else if (toRoot) parent = null // 契约：root 始终落到根级末尾
    else parent = parentOf(reference)
    if (!parent && !allowRoot) return []

    if (mode === 'lift') {
      const ancestors = new Set<string>()
      let cursor = parentOf(nodeOf(oldParent))
      while (cursor) {
        if (ancestors.has(cursor) || !byId.has(cursor)) return []
        ancestors.add(cursor)
        cursor = parentOf(nodeOf(cursor))
      }
      if (parent === null || !ancestors.has(parent)) return []
    }
    if (mode === 'sink') {
      const ancestors = new Set<string>()
      let root: string | null = oldParent
      while (true) {
        const next = parentOf(nodeOf(root))
        if (!next) break
        if (root !== null && ancestors.has(root)) return []
        if (root !== null) ancestors.add(root)
        root = next
        if (!byId.has(root)) return []
      }
      if (path.size <= ancestors.size || (targetRoot ? targetRoot.uid !== root : root !== null)) return []
    }
    if (byLevel && placement?.referenceId && parentOf(nodeOf(placement.referenceId)) !== parent) return []

    const origin = listOf(oldParent)
    const destination = listOf(parent)
    const before = origin.slice()
    remove(origin, sourceUid)
    let index: number
    if (byLevel) {
      const refId = placement?.referenceId
      index = refId ? destination.indexOf(refId) + (placement?.side === 'after' ? 1 : 0) : destination.length
    } else if (mode === 'inside' || toRoot) {
      index = destination.length
    } else {
      index = destination.indexOf((reference as LoreNode).uid) + (mode === 'before' ? 0 : 1)
    }
    destination.splice(index, 0, sourceUid)
    if (parent === oldParent && before.every((id, i) => id === origin[i])) return []
    newParents.set(sourceUid, parent)
  }

  // 防环二次校验（新父链均须终止于有效根）。
  for (const id of newParents.keys()) {
    const seen = new Set<string>()
    let cursor: string | null = id
    while (cursor) {
      if (seen.has(cursor) || !byId.has(cursor)) return []
      seen.add(cursor)
      cursor = newParents.has(cursor) ? newParents.get(cursor) ?? null : parentOf(byId.get(cursor))
    }
  }

  const patches: LoreMovePatch[] = []
  for (const [parentId, ids] of lists) {
    for (let index = 0; index < ids.length; index++) {
      const uid = ids[index]
      const node = byId.get(uid)
      if (!node) continue
      const sortOrder = index * 1000
      if (parentOf(node) === parentId && node.sortOrder === sortOrder) continue
      patches.push({ uid, parentId, sortOrder })
    }
  }
  return patches
}

/** 读取 rawLines 首行的前导缩进列数（无 rawLines 返回 null）。 */
function rawLineIndentCols(node: LoreNode, tabSize?: number): number | null {
  const rawLines = node.source?.rawLines
  if (!Array.isArray(rawLines) || rawLines.length === 0) return null
  const match = String(rawLines[0] ?? '').match(/^[ \t]*/)
  return expandIndentCols(match ? match[0] : '', tabSize)
}

/**
 * 就地应用移动补丁：
 * - 记录旧 `listIndentOf`；应用 `parentId` / `sortOrder`；重建索引并重算所有 `depth`；
 * - 收集 `parentId` / `sortOrder` / 列表缩进发生变化的节点到 `movedUids`；
 * - `markDirty !== false` 时置 `source.dirty = true`（保留 `markdown` 原文）：
 *   - 规范缩进变化：必置 dirty；
 *   - 规范缩进未变但父级变化，且 rawLines 实际缩进与移动后的规范缩进不一致：
 *     也必须置 dirty。否则 raw 行原样写回（例如标题下带前导空格的子节点移到根级），
 *     重开后会被解析到不同的父节点，结构静默改变。
 */
export function applyLoreMovePlan(
  nodes: LoreNode[],
  patches: readonly LoreMovePatch[],
  options: { markDirty?: boolean; tabSize?: number } = {}
): { changed: boolean; movedUids: LoreNodeUid[] } {
  const list = (Array.isArray(nodes) ? nodes : []).filter((node): node is LoreNode => Boolean(node))
  const oldIndex = indexLoreTree(list)
  const oldState = new Map<string, { parentId: string | null; sortOrder: number; indent: number }>()
  for (const node of list) {
    oldState.set(node.uid, {
      parentId: parentOf(node),
      sortOrder: node.sortOrder,
      indent: listIndentOf(oldIndex, node.uid),
    })
  }

  const byUid = new Map<string, LoreNode>()
  for (const node of list) byUid.set(node.uid, node)
  const patchList = patches || []
  for (const patch of patchList) {
    const node = byUid.get(patch.uid)
    if (!node) continue
    node.parentId = patch.parentId
    node.sortOrder = patch.sortOrder
  }

  const nextIndex = indexLoreTree(list)
  const depthMap = computeDepthMap(list)
  for (const node of list) node.depth = depthMap.get(node.uid) ?? 0

  const movedUids: LoreNodeUid[] = []
  const markDirty = options?.markDirty !== false
  for (const node of list) {
    const before = oldState.get(node.uid)
    const indent = listIndentOf(nextIndex, node.uid)
    if (!before) {
      movedUids.push(node.uid)
      continue
    }
    const parentChanged = before.parentId !== parentOf(node)
    const indentChanged = before.indent !== indent
    if (parentChanged || before.sortOrder !== node.sortOrder || indentChanged) {
      movedUids.push(node.uid)
    }
    if (!markDirty || !node.source) continue
    if (indentChanged) {
      node.source.dirty = true
      continue
    }
    if (parentChanged && !node.source.dirty) {
      const rawIndent = rawLineIndentCols(node, options?.tabSize)
      if (rawIndent !== null && rawIndent !== indent) node.source.dirty = true
    }
  }

  return { changed: patchList.length > 0, movedUids }
}

/** Tab 降级：成为前一兄弟的最后一个子节点（`allowRoot: true`）。 */
export function planIndentMove(nodes: readonly LoreNode[], sourceUid: LoreNodeUid): LoreMovePatch[] {
  const index = indexLoreTree(nodes)
  if (!index.byId.has(sourceUid)) return []
  const prev = loreSibling(index, sourceUid, -1)
  if (!prev) return []
  return planLoreMove(nodes, sourceUid, prev.uid, 'inside', { allowRoot: true })
}

/** Shift+Tab 升级：成为原父节点的下一个兄弟（`allowRoot: true`）。 */
export function planOutdentMove(nodes: readonly LoreNode[], sourceUid: LoreNodeUid): LoreMovePatch[] {
  const index = indexLoreTree(nodes)
  const node = index.byId.get(sourceUid)
  if (!node) return []
  const parent = parentOf(node)
  if (!parent) return []
  return planLoreMove(nodes, sourceUid, parent, 'outdent', { allowRoot: true })
}

/** Alt+↑：与前一兄弟交换位置（`allowRoot: true`）。 */
export function planMoveUp(nodes: readonly LoreNode[], sourceUid: LoreNodeUid): LoreMovePatch[] {
  const index = indexLoreTree(nodes)
  if (!index.byId.has(sourceUid)) return []
  const prev = loreSibling(index, sourceUid, -1)
  if (!prev) return []
  return planLoreMove(nodes, sourceUid, prev.uid, 'before', { allowRoot: true })
}

/** Alt+↓：与后一兄弟交换位置（`allowRoot: true`）。 */
export function planMoveDown(nodes: readonly LoreNode[], sourceUid: LoreNodeUid): LoreMovePatch[] {
  const index = indexLoreTree(nodes)
  if (!index.byId.has(sourceUid)) return []
  const next = loreSibling(index, sourceUid, 1)
  if (!next) return []
  return planLoreMove(nodes, sourceUid, next.uid, 'after', { allowRoot: true })
}
