/**
 * 树索引 / 查询 / 扁平化 / 不变式 / 落点辅助 / 移动计划 / 历史辅助单元测试。
 * 覆盖 CONTRACTS 1.4.6、2.3 的 tree.ts、move.ts 与 history.ts 同名导出。
 */

import { describe, expect, it } from 'vitest'
import {
  canRedo,
  canUndo,
  checkpointLore,
  cloneHistorySnapshot,
  computeDepthMap,
  createLoreHistory,
  findNodeByUiKey,
  flattenAllRows,
  flattenVisibleRows,
  indexLoreTree,
  isRepresentableTree,
  listDepthOf,
  listIndentOf,
  loreChildren,
  loreDescendants,
  lorePath,
  lorePathIds,
  loreRowAtOffset,
  loreSibling,
  loreViewportIndices,
  resolveDocumentAppendParent,
  resolveLastChildTarget,
  resolveLoreFocus,
  stepLoreHistory,
  subtreeNodes,
  uiKeyToUidMap,
  validateLoreTreeInvariants,
} from '../src/core/tree'
import {
  applyLoreMovePlan,
  planIndentMove,
  planLoreMove,
  planMoveDown,
  planMoveUp,
  planOutdentMove,
} from '../src/core/move'
import { parseLoreMarkdown } from '../src/core/markdown-parse'
import { serializeLoreDocument } from '../src/core/markdown-serialize'
import { hashText } from '../src/core/hash'
import type {
  LoreDocument,
  LoreHistorySnapshot,
  LoreImageRef,
  LoreMovePatch,
  LoreNode,
} from '../src/core/types'

function makeNode(
  uid: string,
  parentId: string | null,
  sortOrder: number,
  extra: Partial<LoreNode> = {}
): LoreNode {
  return {
    uid,
    blockId: null,
    docPath: '设定/测试.md',
    parentId,
    sortOrder,
    depth: 0,
    blockType: 'bullet',
    markdown: uid,
    text: uid,
    html: uid,
    heading: 0,
    rawLevel: null,
    images: [],
    tags: [],
    weight: null,
    kind: null,
    source: { lineStart: -1, lineEnd: -1, rawLines: [], blankBefore: 0, dirty: false },
    ...extra,
  }
}

const IMG_REF: LoreImageRef = {
  alt: 'a',
  target: 'https://example.com/x.png',
  embed: false,
  width: null,
  raw: '![a](https://example.com/x.png)',
}

function codesOf(nodes: readonly LoreNode[]): string[] {
  return validateLoreTreeInvariants(nodes).map((v) => v.code)
}

function patchMap(patches: LoreMovePatch[]): Record<string, { parentId: string | null; sortOrder: number }> {
  const out: Record<string, { parentId: string | null; sortOrder: number }> = {}
  for (const patch of patches) out[patch.uid] = { parentId: patch.parentId, sortOrder: patch.sortOrder }
  return out
}

/* ============================================================================
 * 索引 / 路径 / 后代 / 兄弟
 * ========================================================================== */

describe('tree：indexLoreTree 与基础查询', () => {
  const nodes = [
    makeNode('c2', 'b', 1000),
    makeNode('b', null, 1000),
    makeNode('a', null, 0),
    makeNode('c1', 'b', 0),
    makeNode('a1', 'a', 0),
  ]
  const index = indexLoreTree(nodes)

  it('live 保持输入顺序；roots / children 按 sortOrder 排序', () => {
    expect(index.live.map((n) => n.uid)).toEqual(['c2', 'b', 'a', 'c1', 'a1'])
    expect(index.roots.map((n) => n.uid)).toEqual(['a', 'b'])
    expect(index.children.get('b')?.map((n) => n.uid)).toEqual(['c1', 'c2'])
    expect(index.children.get('a')?.map((n) => n.uid)).toEqual(['a1'])
    expect(index.byId.get('c1')).toBe(nodes[3])
    expect(index.live).not.toBe(nodes)
  })

  it('相等 sortOrder 保持输入顺序', () => {
    const tied = [makeNode('x', null, 5), makeNode('y', null, 5), makeNode('z', null, 1)]
    const idx = indexLoreTree(tied)
    expect(idx.roots.map((n) => n.uid)).toEqual(['z', 'x', 'y'])
  })

  it('缺失父节点仍进入 children 分组（交给不变式校验报告）', () => {
    const orphan = [makeNode('r', null, 0), makeNode('o', 'ghost', 0)]
    const idx = indexLoreTree(orphan)
    expect(idx.roots.map((n) => n.uid)).toEqual(['r'])
    expect(idx.children.get('ghost')?.map((n) => n.uid)).toEqual(['o'])
  })

  it('loreChildren / loreDescendants / subtreeNodes / lorePath / loreSibling', () => {
    expect(loreChildren(index, null).map((n) => n.uid)).toEqual(['a', 'b'])
    expect(loreChildren(index, 'b').map((n) => n.uid)).toEqual(['c1', 'c2'])
    expect(loreChildren(index, 'unknown')).toEqual([])

    expect(loreDescendants(index, 'b').map((n) => n.uid)).toEqual(['c1', 'c2'])
    expect(loreDescendants(index, 'a1')).toEqual([])
    expect(subtreeNodes(index, 'b').map((n) => n.uid)).toEqual(['b', 'c1', 'c2'])
    expect(subtreeNodes(index, 'missing')).toEqual([])

    expect(lorePath(index, 'c2').map((n) => n.uid)).toEqual(['b', 'c2'])
    expect(lorePathIds(index, 'a1')).toEqual(['a', 'a1'])
    expect(lorePath(index, 'missing')).toEqual([])

    expect(loreSibling(index, 'c1', 1)?.uid).toBe('c2')
    expect(loreSibling(index, 'c2', -1)?.uid).toBe('c1')
    expect(loreSibling(index, 'c1', -1)).toBeNull()
    expect(loreSibling(index, 'c2', 1)).toBeNull()
    expect(loreSibling(index, 'a', 1)?.uid).toBe('b')
    expect(loreSibling(index, 'a', -1)).toBeNull()
    expect(loreSibling(index, 'b', 1)).toBeNull()
    expect(loreSibling(index, 'missing', 1)).toBeNull()
  })

  it('DFS 后代顺序（先序遍历）', () => {
    const tree = [
      makeNode('a', null, 0),
      makeNode('b', 'a', 0),
      makeNode('c', 'a', 1000),
      makeNode('d', 'b', 0),
      makeNode('e', 'c', 0),
    ]
    const idx = indexLoreTree(tree)
    expect(loreDescendants(idx, 'a').map((n) => n.uid)).toEqual(['b', 'd', 'c', 'e'])
    expect(subtreeNodes(idx, 'a').map((n) => n.uid)).toEqual(['a', 'b', 'd', 'c', 'e'])
  })

  it('防环：loreDescendants / lorePath 遇环安全终止', () => {
    const cyclic = indexLoreTree([
      makeNode('x', 'y', 0),
      makeNode('y', 'x', 0),
    ])
    expect(loreDescendants(cyclic, 'x').map((n) => n.uid)).toEqual(['y'])
    expect(lorePath(cyclic, 'x').map((n) => n.uid)).toEqual(['y', 'x'])
    expect(lorePath(cyclic, 'x')).toHaveLength(2)
  })

  it('resolveLoreFocus：wanted 优先，其次逆序 ancestors，未命中返回 null', () => {
    const list = [makeNode('a', null, 0), makeNode('b', null, 1000), makeNode('c', null, 2000)]
    expect(resolveLoreFocus(list, 'b')).toBe('b')
    expect(resolveLoreFocus(list, 'missing', ['b', 'a'])).toBe('a') // ancestors 逆序：a 先
    expect(resolveLoreFocus(list, 'missing', ['a', 'b'])).toBe('b')
    expect(resolveLoreFocus(list, 'missing', ['x', 'y'])).toBeNull()
    expect(resolveLoreFocus(list, null, ['a'])).toBeNull()
    expect(resolveLoreFocus(list, undefined, ['a'])).toBeNull()
    expect(resolveLoreFocus(list, '', ['a'])).toBeNull()
    expect(resolveLoreFocus([], 'a')).toBeNull()
  })

  it('computeDepthMap：父链深度（根 0；缺失父节点 0；环安全）', () => {
    const list = [
      makeNode('a', null, 0),
      makeNode('b', 'a', 0),
      makeNode('c', 'b', 0),
      makeNode('orphan', 'ghost', 0),
    ]
    const depths = computeDepthMap(list)
    expect(depths.get('a')).toBe(0)
    expect(depths.get('b')).toBe(1)
    expect(depths.get('c')).toBe(2)
    expect(depths.get('orphan')).toBe(0)

    const cyclic = computeDepthMap([makeNode('x', 'y', 0), makeNode('y', 'x', 0)])
    expect(cyclic.get('x')).toBe(1)
    expect(cyclic.get('y')).toBe(1)
  })
})

/* ============================================================================
 * 列表缩进 / 扁平行 / UI 键 / 行窗口
 * ========================================================================== */

describe('tree：listDepthOf / listIndentOf', () => {
  const nodes = [
    makeNode('h', null, 0, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'H', text: 'H' }),
    makeNode('b1', 'h', 0),
    makeNode('b2', 'b1', 0),
    makeNode('q', 'b2', 0, { blockType: 'quote', markdown: 'q', text: 'q' }),
    makeNode('t', 'q', 0, { blockType: 'text', markdown: 't', text: 't' }),
    makeNode('h2', 'h', 1000, { blockType: 'heading', rawLevel: 2, heading: 2, markdown: 'H2', text: 'H2' }),
    makeNode('b3', 'h2', 0),
  ]
  const index = indexLoreTree(nodes)

  it('祖先中非 heading 节点计入列表缩进；标题不贡献缩进', () => {
    expect(listDepthOf(index, 'h')).toBe(0)
    expect(listDepthOf(index, 'b1')).toBe(0) // 祖先只有 heading
    expect(listDepthOf(index, 'b2')).toBe(1)
    expect(listDepthOf(index, 'q')).toBe(2)
    expect(listDepthOf(index, 't')).toBe(3)
    expect(listDepthOf(index, 'h2')).toBe(0)
    expect(listDepthOf(index, 'b3')).toBe(0) // 祖先 h、h2 都是 heading
    expect(listDepthOf(index, 'missing')).toBe(0)

    expect(listIndentOf(index, 'b1')).toBe(0)
    expect(listIndentOf(index, 'b2')).toBe(2)
    expect(listIndentOf(index, 'q')).toBe(4)
    expect(listIndentOf(index, 't')).toBe(6)
    expect(listIndentOf(index, 'b2', 4)).toBe(4)
    expect(listIndentOf(index, 't', 0)).toBe(0)
  })
})

describe('tree：flattenAllRows / flattenVisibleRows', () => {
  const source = [
    makeNode('b2', 'b', 1000, { depth: 1 }),
    makeNode('a1', 'a', 0, { depth: 1 }),
    makeNode('b', null, 1000, { depth: 0 }),
    makeNode('a', null, 0, { depth: 0 }),
    makeNode('b1', 'b', 0, { depth: 1 }),
    makeNode('a2', 'a', 1000, { depth: 1 }),
  ]
  const index = indexLoreTree(source)

  it('DFS 行序、index、pathIndex、depth、hasChildren、parentUid', () => {
    const rows = flattenAllRows(index)
    expect(rows.map((r) => r.node.uid)).toEqual(['a', 'a1', 'a2', 'b', 'b1', 'b2'])
    expect(
      rows.map((r) => ({
        uid: r.node.uid,
        index: r.index,
        depth: r.depth,
        parentUid: r.parentUid,
        hasChildren: r.hasChildren,
        pathIndex: r.pathIndex,
      }))
    ).toEqual([
      { uid: 'a', index: 0, depth: 0, parentUid: null, hasChildren: true, pathIndex: [0] },
      { uid: 'a1', index: 1, depth: 1, parentUid: 'a', hasChildren: false, pathIndex: [0, 0] },
      { uid: 'a2', index: 2, depth: 1, parentUid: 'a', hasChildren: false, pathIndex: [0, 1] },
      { uid: 'b', index: 3, depth: 0, parentUid: null, hasChildren: true, pathIndex: [1] },
      { uid: 'b1', index: 4, depth: 1, parentUid: 'b', hasChildren: false, pathIndex: [1, 0] },
      { uid: 'b2', index: 5, depth: 1, parentUid: 'b', hasChildren: false, pathIndex: [1, 1] },
    ])
  })

  it('自定义 rootUids 时 pathIndex 从 [0] 开始', () => {
    const rows = flattenAllRows(index, ['b'])
    expect(rows.map((r) => r.node.uid)).toEqual(['b', 'b1', 'b2'])
    expect(rows.map((r) => r.pathIndex)).toEqual([[0], [0, 0], [0, 1]])
    expect(rows.map((r) => r.index)).toEqual([0, 1, 2])
    expect(flattenAllRows(index, [])).toEqual([])
  })

  it('flattenVisibleRows：折叠节点仍输出自身但不展开子节点', () => {
    const foldedA = flattenVisibleRows(index, ['a', 'b'], new Set(['a']))
    expect(foldedA.map((r) => r.node.uid)).toEqual(['a', 'b', 'b1', 'b2'])
    expect(foldedA[0]).toMatchObject({ hasChildren: true, pathIndex: [0] })
    expect(foldedA[1]).toMatchObject({ pathIndex: [1], parentUid: null })

    const foldedB = flattenVisibleRows(index, ['a', 'b'], new Set(['b']))
    expect(foldedB.map((r) => r.node.uid)).toEqual(['a', 'a1', 'a2', 'b'])

    // 折叠叶子无效果
    expect(flattenVisibleRows(index, ['a', 'b'], new Set(['a1'])).map((r) => r.node.uid)).toEqual([
      'a',
      'a1',
      'a2',
      'b',
      'b1',
      'b2',
    ])
    // 空折叠集合等价于全部展开
    expect(flattenVisibleRows(index, ['a', 'b'], new Set()).map((r) => r.node.uid)).toEqual(
      flattenAllRows(index).map((r) => r.node.uid)
    )
  })
})

describe('tree：uiKeyToUidMap / findNodeByUiKey', () => {
  const nodes = [
    makeNode('r1', null, 0, { blockId: 'dup', text: '甲' }),
    makeNode('r2', null, 1000, { text: '长明' }),
    makeNode('c1', 'r2', 0, { text: '长明' }),
    makeNode('c2', 'r2', 1000, { blockId: 'dup', text: '乙' }),
  ]
  const index = indexLoreTree(nodes)
  const map = uiKeyToUidMap(index)

  it('有块 ID 用 b:<blockId>，否则弱键 w:<hashText(pathIndex.join(".") + "|" + text)>', () => {
    expect(map.get('b:dup')).toBe('r1') // 重复键保留第一个
    expect(map.get('b:dup')).not.toBe('c2')
    expect(map.get('w:' + hashText('1|长明'))).toBe('r2')
    expect(map.get('w:' + hashText('1.0|长明'))).toBe('c1')
    expect(map.size).toBe(3)
  })

  it('findNodeByUiKey 命中 / 未命中', () => {
    expect(findNodeByUiKey(index, 'b:dup')?.uid).toBe('r1')
    expect(findNodeByUiKey(index, 'w:' + hashText('1.0|长明'))?.uid).toBe('c1')
    // r1 有 blockId，不生成弱键
    expect(findNodeByUiKey(index, 'w:' + hashText('0|甲'))).toBeNull()
    expect(findNodeByUiKey(index, 'b:missing')).toBeNull()
    expect(findNodeByUiKey(index, 'w:deadbeef')).toBeNull()
  })
})

describe('tree：loreRowAtOffset / loreViewportIndices', () => {
  const offsets = [0, 50, 100, 150, 200]

  it('loreRowAtOffset 二分定位（含边界与空数组）', () => {
    expect(loreRowAtOffset(offsets, -10)).toBe(0)
    expect(loreRowAtOffset(offsets, 0)).toBe(0)
    expect(loreRowAtOffset(offsets, 49)).toBe(0)
    expect(loreRowAtOffset(offsets, 50)).toBe(1)
    expect(loreRowAtOffset(offsets, 99)).toBe(1)
    expect(loreRowAtOffset(offsets, 100)).toBe(2)
    expect(loreRowAtOffset(offsets, 199)).toBe(3)
    expect(loreRowAtOffset(offsets, 200)).toBe(4)
    expect(loreRowAtOffset(offsets, 999)).toBe(4)
    expect(loreRowAtOffset([], 0)).toBe(0)
  })

  it('loreViewportIndices：overscan、pinned 去重与边界', () => {
    const rowOffsets = [0, 50, 100, 150, 200, 250] // 5 行
    expect(loreViewportIndices(rowOffsets, 60, 100, 20, [])).toEqual([0, 1, 2, 3])
    expect(loreViewportIndices(rowOffsets, 60, 100, 20, [0, 4, 4, 99, -1])).toEqual([0, 1, 2, 3, 4])
    expect(loreViewportIndices(rowOffsets, 200, 40, 0, [2])).toEqual([2, 4])
    expect(loreViewportIndices(rowOffsets, 1000, 10, 0, [])).toEqual([])
    expect(loreViewportIndices([], 0, 100, 0, [0, 1])).toEqual([])
  })
})

/* ============================================================================
 * 可表达树不变式
 * ========================================================================== */

describe('tree：validateLoreTreeInvariants（I1–I6）', () => {
  const validTree: LoreNode[] = [
    makeNode('h1', null, 0, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: '现实模版', text: '现实模版' }),
    makeNode('b1', 'h1', 0, { depth: 1 }),
    makeNode('b1c', 'b1', 0, { depth: 2, markdown: '子项', text: '子项' }),
    makeNode('q', 'b1c', 0, { depth: 3, blockType: 'quote', markdown: '第一行\n第二行', text: '第一行\n第二行' }),
    makeNode('h2', null, 1000, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: '设定', text: '设定' }),
    makeNode('t', 'h2', 0, { depth: 1, blockType: 'text', markdown: '裸文本', text: '裸文本' }),
    makeNode('e', 'h2', 1000, { depth: 1, blockType: 'empty', markdown: '', text: '', html: '' }),
    makeNode('h2c', 'h2', 2000, { depth: 1, blockType: 'heading', rawLevel: 2, heading: 2, markdown: '小节', text: '小节' }),
    makeNode('img', 'h2c', 0, {
      depth: 2,
      blockType: 'image',
      markdown: IMG_REF.raw,
      text: 'a',
      html: '',
      images: [IMG_REF],
    }),
  ]

  it('合法树（多 H1、标题子链、空项、引用、图片、裸文本）返回空数组', () => {
    expect(validateLoreTreeInvariants(validTree)).toEqual([])
    expect(isRepresentableTree(validTree)).toBe(true)
  })

  it('I5：duplicate-uid / missing-parent / cycle', () => {
    const dup = validateLoreTreeInvariants([makeNode('a', null, 0), makeNode('a', null, 1000)])
    expect(dup.map((v) => v.code)).toEqual(['duplicate-uid'])
    expect(isRepresentableTree([makeNode('a', null, 0)])).toBe(true)

    const missing = validateLoreTreeInvariants([makeNode('root', null, 0), makeNode('orphan', 'ghost', 0)])
    expect(missing.find((v) => v.code === 'missing-parent')).toMatchObject({
      uid: 'orphan',
      parentUid: 'ghost',
    })
    // 不可达节点同时报告 cycle
    expect(missing.some((v) => v.code === 'cycle' && v.uid === 'orphan')).toBe(true)

    const cyclic = validateLoreTreeInvariants([
      makeNode('root', null, 0),
      makeNode('x', 'y', 0),
      makeNode('y', 'x', 0),
    ])
    expect(cyclic.filter((v) => v.code === 'cycle').map((v) => v.uid).sort()).toEqual(['x', 'y'])
    expect(cyclic.some((v) => v.code === 'missing-parent')).toBe(false)
  })

  it('I1：heading 父级必须是 null 或 heading；子 heading 层级必须大于父 heading', () => {
    const wrongParent = validateLoreTreeInvariants([
      makeNode('r', null, 0),
      makeNode('h', 'r', 0, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'H', text: 'H' }),
    ])
    expect(wrongParent.map((v) => v.code)).toEqual(['heading-parent'])
    expect(wrongParent[0]).toMatchObject({ uid: 'h', parentUid: 'r' })

    const equalLevel = validateLoreTreeInvariants([
      makeNode('h1', null, 0, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'A', text: 'A' }),
      makeNode('h2', 'h1', 0, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'B', text: 'B' }),
    ])
    expect(equalLevel.map((v) => v.code)).toEqual(['heading-level'])

    const badRaw = codesOf([
      makeNode('h', null, 0, { blockType: 'heading', rawLevel: null, heading: 1, markdown: 'H', text: 'H' }),
    ])
    expect(badRaw.filter((c) => c === 'heading-level').length).toBeGreaterThanOrEqual(1)
  })

  it('I2：同一父节点（含根）heading 子节点必须构成后缀', () => {
    const rootAfterHeading = validateLoreTreeInvariants([
      makeNode('a', null, 0),
      makeNode('h', null, 1000, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'H', text: 'H' }),
      makeNode('b', null, 2000),
    ])
    expect(rootAfterHeading.map((v) => v.code)).toEqual(['heading-suffix'])
    expect(rootAfterHeading[0]).toMatchObject({ uid: 'b', parentUid: null })

    const childAfterHeading = validateLoreTreeInvariants([
      makeNode('h', null, 0, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'H', text: 'H' }),
      makeNode('h2', 'h', 0, { blockType: 'heading', rawLevel: 2, heading: 2, markdown: 'H2', text: 'H2' }),
      makeNode('b', 'h', 1000),
    ])
    expect(childAfterHeading.map((v) => v.code)).toEqual(['heading-suffix'])
    expect(childAfterHeading[0]).toMatchObject({ uid: 'b', parentUid: 'h' })
  })

  it('I3：同级相邻 heading 兄弟层级不增', () => {
    const increasing = validateLoreTreeInvariants([
      makeNode('h1', null, 0, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'H1', text: 'H1' }),
      makeNode('h2', null, 1000, { blockType: 'heading', rawLevel: 2, heading: 2, markdown: 'H2', text: 'H2' }),
    ])
    expect(increasing.map((v) => v.code)).toEqual(['heading-sibling-order'])
    expect(increasing[0]).toMatchObject({ uid: 'h2', parentUid: null })

    // 后者层级 <= 前者合法
    const decreasing = validateLoreTreeInvariants([
      makeNode('h2', null, 0, { blockType: 'heading', rawLevel: 2, heading: 2, markdown: 'H2', text: 'H2' }),
      makeNode('h1', null, 1000, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'H1', text: 'H1' }),
    ])
    expect(decreasing).toEqual([])
  })

  it('I4：image 节点不能有子节点', () => {
    const violations = validateLoreTreeInvariants([
      makeNode('img', null, 0, { blockType: 'image', markdown: IMG_REF.raw, text: 'a', html: '', images: [IMG_REF] }),
      makeNode('b', 'img', 0),
    ])
    expect(violations.map((v) => v.code)).toEqual(['image-leaf'])
    expect(violations[0]).toMatchObject({ uid: 'img', parentUid: null })
  })

  it('I6：empty / bullet / text / quote / heading / image / block-id 后缀', () => {
    const single = (extra: Partial<LoreNode>): string[] =>
      codesOf([makeNode('n', null, 0, extra)])

    expect(single({ blockType: 'empty', markdown: '内容', text: '内容' })).toEqual(['empty-content'])
    expect(single({ blockType: 'empty', markdown: '', text: '', heading: 1 })).toEqual(['empty-heading'])
    expect(single({ blockType: 'bullet', markdown: '', text: '' })).toEqual(['empty-content'])
    expect(single({ blockType: 'bullet', markdown: ' x', text: 'x' })).toEqual(['empty-content'])
    expect(single({ blockType: 'bullet', markdown: '# x', text: 'x' })).toEqual(['bullet-heading'])
    // bullet 且 heading > 0 时 markdown 可以以 # 开头（前缀由序列化添加）
    expect(single({ blockType: 'bullet', heading: 1, markdown: '# x', text: 'x' })).toEqual([])

    expect(single({ blockType: 'text', markdown: '- x', text: '- x' })).toEqual(['text-line'])
    expect(single({ blockType: 'text', markdown: '# x', text: '# x' })).toEqual(['text-line'])
    expect(single({ blockType: 'text', markdown: '> x', text: '> x' })).toEqual(['text-line'])
    expect(single({ blockType: 'text', markdown: '![a](u)', text: 'a' })).toEqual(['text-line'])
    expect(single({ blockType: 'text', markdown: '![[a.png]]', text: 'a' })).toEqual(['text-line'])
    expect(single({ blockType: 'text', markdown: '', text: '' })).toEqual(['text-line'])
    expect(single({ blockType: 'text', markdown: ' x', text: 'x' })).toEqual(['text-line'])
    expect(single({ blockType: 'text', markdown: 'x', text: 'x', heading: 1 })).toEqual(['text-line'])
    expect(single({ blockType: 'text', markdown: 'x', text: 'x', rawLevel: 1 })).toEqual(['text-line'])
    expect(single({ blockType: 'text', markdown: '裸文本', text: '裸文本' })).toEqual([])

    expect(single({ blockType: 'quote', markdown: 'a\n\nb', text: 'a\n\nb' })).toEqual(['quote-empty'])
    expect(single({ blockType: 'quote', markdown: ' a', text: 'a' })).toEqual(['quote-empty'])
    expect(single({ blockType: 'quote', markdown: '', text: '' })).toEqual(['quote-empty'])
    expect(single({ blockType: 'quote', markdown: 'a\nb', text: 'a\nb' })).toEqual([])

    expect(
      single({ blockType: 'heading', rawLevel: 1, heading: 1, markdown: ' H', text: 'H' })
    ).toEqual(['heading-content'])
    expect(
      single({ blockType: 'heading', rawLevel: 4, heading: 2, markdown: 'H', text: 'H' })
    ).toEqual(['heading-level'])
    expect(
      single({ blockType: 'heading', rawLevel: 4, heading: 3, markdown: 'H', text: 'H' })
    ).toEqual([])

    expect(single({ blockType: 'image', markdown: 'not-image', text: 'x' })).toEqual(['image-syntax'])
    expect(
      single({
        blockType: 'image',
        markdown: IMG_REF.raw,
        text: 'a',
        images: [IMG_REF],
        heading: 1,
      })
    ).toEqual(['image-syntax'])
    expect(
      single({
        blockType: 'image',
        markdown: IMG_REF.raw,
        text: 'a',
        images: [{ ...IMG_REF, target: 'other.png' }],
      })
    ).toEqual(['image-syntax'])
    expect(
      single({ blockType: 'image', markdown: IMG_REF.raw, text: 'a', images: [IMG_REF] })
    ).toEqual([])
    // ![[target|width]] 写法
    const embedRaw = '![[a.png|300]]'
    const embedRef: LoreImageRef = { alt: '', target: 'a.png', embed: true, width: 300, raw: embedRaw }
    expect(
      single({ blockType: 'image', markdown: embedRaw, text: 'a', images: [embedRef] })
    ).toEqual([])

    // I6g：任何节点结尾可被识别的块 ID
    expect(single({ markdown: 'foo ^abc', text: 'foo ^abc' })).toEqual(['block-id-suffix'])
    expect(single({ markdown: '^abc', text: 'abc' })).toEqual(['block-id-suffix'])
    expect(single({ markdown: 'foo^abc', text: 'foo^abc' })).toEqual([])
    expect(single({ markdown: 'a ^b-c', text: 'a ^b-c' })).toEqual(['block-id-suffix'])
    expect(single({ markdown: 'a ^b_c', text: 'a ^b_c' })).toEqual([])
  })
})

/* ============================================================================
 * 落点辅助
 * ========================================================================== */

describe('tree：resolveLastChildTarget / resolveDocumentAppendParent', () => {
  const nodes = [
    makeNode('H1', null, 0, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'H1', text: 'H1' }),
    makeNode('B1', 'H1', 0),
    makeNode('H2', null, 1000, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'H2', text: 'H2' }),
    makeNode('B2', 'H2', 0),
    makeNode('H3', 'H2', 1000, { blockType: 'heading', rawLevel: 2, heading: 2, markdown: 'H3', text: 'H3' }),
    makeNode('H4', 'H3', 0, { blockType: 'heading', rawLevel: 3, heading: 3, markdown: 'H4', text: 'H4' }),
  ]
  const index = indexLoreTree(nodes)

  it('沿最后 heading 子链下钻；末子非 heading 或无子节点时停在自身', () => {
    expect(resolveLastChildTarget(index, 'H2')).toBe('H4')
    expect(resolveLastChildTarget(index, 'H3')).toBe('H4')
    expect(resolveLastChildTarget(index, 'H4')).toBe('H4')
    expect(resolveLastChildTarget(index, 'H1')).toBe('H1') // 最后子节点 B1 是 bullet
    expect(resolveLastChildTarget(index, 'B1')).toBe('B1')
    expect(resolveLastChildTarget(index, 'missing')).toBe('missing')
  })

  it('resolveDocumentAppendParent：最后根为 heading 时落入其末尾子树，否则 null', () => {
    expect(resolveDocumentAppendParent(index)).toBe('H4')
    const headingLeaf = indexLoreTree([
      makeNode('H', null, 0, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'H', text: 'H' }),
    ])
    expect(resolveDocumentAppendParent(headingLeaf)).toBe('H')
    const bulletLast = indexLoreTree([
      makeNode('H', null, 0, { blockType: 'heading', rawLevel: 1, heading: 1, markdown: 'H', text: 'H' }),
      makeNode('B', null, 1000),
    ])
    expect(resolveDocumentAppendParent(bulletLast)).toBeNull()
    expect(resolveDocumentAppendParent(indexLoreTree([makeNode('B', null, 0)]))).toBeNull()
    expect(resolveDocumentAppendParent(indexLoreTree([]))).toBeNull()
  })
})

/* ============================================================================
 * 移动计划（planLoreMove / 便捷计划 / applyLoreMovePlan）
 * ========================================================================== */

function moveTree(shuffle = false): LoreNode[] {
  const nodes = [
    makeNode('A', null, 0),
    makeNode('B', null, 1000),
    makeNode('C', 'B', 0),
    makeNode('D', 'B', 1000),
    makeNode('E', 'C', 0),
    makeNode('F', 'C', 1000),
  ]
  return shuffle ? [nodes[3], nodes[2], nodes[1], nodes[0], nodes[5], nodes[4]] : nodes
}

describe('move：planLoreMove 基本模式', () => {
  it('before / after：同父级重排并传播 sortOrder 变化', () => {
    const nodes = moveTree()
    expect(planLoreMove(nodes, 'D', 'C', 'before')).toEqual([
      { uid: 'D', parentId: 'B', sortOrder: 0 },
      { uid: 'C', parentId: 'B', sortOrder: 1000 },
    ])
    expect(planLoreMove(nodes, 'C', 'D', 'after')).toEqual([
      { uid: 'D', parentId: 'B', sortOrder: 0 },
      { uid: 'C', parentId: 'B', sortOrder: 1000 },
    ])
    // 已是该位置 → 无变化
    expect(planLoreMove(nodes, 'C', 'D', 'before')).toEqual([])
  })

  it('inside：成为目标最后一个子节点；根级源需 allowRoot', () => {
    const nodes = moveTree()
    expect(planLoreMove(nodes, 'A', 'D', 'inside')).toEqual([])
    expect(planLoreMove(nodes, 'A', 'D', 'inside', { allowRoot: true })).toEqual([
      { uid: 'B', parentId: null, sortOrder: 0 },
      { uid: 'A', parentId: 'D', sortOrder: 0 },
    ])
    // 非根节点 inside：原父级列表（C 仍为 0）不变，仅 D 改挂到 E
    expect(planLoreMove(nodes, 'D', 'E', 'inside')).toEqual([
      { uid: 'D', parentId: 'E', sortOrder: 0 },
    ])
  })

  it('root：仅 allowRoot 时移到根级末尾', () => {
    const nodes = moveTree()
    expect(planLoreMove(nodes, 'E', null, 'root')).toEqual([])
    expect(planLoreMove(nodes, 'E', null, 'root', { allowRoot: true })).toEqual([
      { uid: 'F', parentId: 'C', sortOrder: 0 },
      { uid: 'E', parentId: null, sortOrder: 2000 },
    ])
    // 已是最后一个根：无变化
    expect(planLoreMove(nodes, 'B', null, 'root', { allowRoot: true })).toEqual([])
    // 根节点移到根级末尾
    expect(planLoreMove(nodes, 'A', null, 'root', { allowRoot: true })).toEqual([
      { uid: 'B', parentId: null, sortOrder: 0 },
      { uid: 'A', parentId: null, sortOrder: 1000 },
    ])
    // root 模式忽略 targetUid：即使目标是源的后代也应落到根级末尾
    expect(planLoreMove(nodes, 'C', 'E', 'root', { allowRoot: true })).toEqual([
      { uid: 'D', parentId: 'B', sortOrder: 0 },
      { uid: 'C', parentId: null, sortOrder: 2000 },
    ])
  })

  it('outdent：成为原父节点的下一个兄弟（allowRoot 允许升到根级）', () => {
    const nodes = moveTree()
    // E 的父节点是 C，祖父 B 存在 → 无需 allowRoot 即可升到 B
    expect(planLoreMove(nodes, 'E', 'C', 'outdent')).toEqual([
      { uid: 'F', parentId: 'C', sortOrder: 0 },
      { uid: 'E', parentId: 'B', sortOrder: 1000 },
      { uid: 'D', parentId: 'B', sortOrder: 2000 },
    ])
    // C 的父节点 B 是根：升到根级需要 allowRoot
    expect(planLoreMove(nodes, 'C', 'B', 'outdent')).toEqual([])
    expect(planLoreMove(nodes, 'C', 'B', 'outdent', { allowRoot: true })).toEqual([
      { uid: 'D', parentId: 'B', sortOrder: 0 },
      { uid: 'C', parentId: null, sortOrder: 2000 },
    ])
    // 根节点 outdent 无效果
    expect(planLoreMove(nodes, 'A', null, 'outdent', { allowRoot: true })).toEqual([])
  })

  it('乱序输入与有序输入得到同一计划', () => {
    expect(planLoreMove(moveTree(true), 'D', 'C', 'before')).toEqual(
      planLoreMove(moveTree(false), 'D', 'C', 'before')
    )
    expect(planLoreMove(moveTree(true), 'A', 'D', 'inside', { allowRoot: true })).toEqual(
      planLoreMove(moveTree(false), 'A', 'D', 'inside', { allowRoot: true })
    )
  })

  it('非法输入 / 缺失 source/target / 父缺失返回 []', () => {
    const nodes = moveTree()
    expect(planLoreMove(nodes, 'missing', 'C', 'before')).toEqual([])
    expect(planLoreMove(nodes, 'C', 'missing', 'before')).toEqual([])
    expect(planLoreMove(nodes, 'C', 'C', 'before')).toEqual([])
    expect(planLoreMove(nodes, 'C', 'D', 'bogus' as never)).toEqual([])
    // 父节点缺失
    const broken = [makeNode('S', 'ghost', 0), makeNode('B', null, 0)]
    expect(planLoreMove(broken, 'S', 'B', 'after', { allowRoot: true })).toEqual([])
  })
})

describe('move：swap 与循环保护', () => {
  it('swap 直接子节点：目标占据源位置，源成为目标最后一个子节点', () => {
    const nodes = moveTree()
    expect(planLoreMove(nodes, 'C', 'E', 'swap')).toEqual([
      { uid: 'E', parentId: 'B', sortOrder: 0 },
      { uid: 'F', parentId: 'C', sortOrder: 0 },
      { uid: 'C', parentId: 'E', sortOrder: 0 },
    ])
  })

  it('swap 更深后代：路径上的子分支随目标下移', () => {
    const nodes = [...moveTree(), makeNode('G', 'E', 0)]
    expect(planLoreMove(nodes, 'C', 'G', 'swap')).toEqual([
      { uid: 'G', parentId: 'B', sortOrder: 0 },
      { uid: 'C', parentId: 'E', sortOrder: 0 },
      { uid: 'F', parentId: 'C', sortOrder: 0 },
      { uid: 'E', parentId: 'G', sortOrder: 0 },
    ])
    // 计算结果树结构：B->[G,D]；G->[E]；E->[C]；C->[F]
    const patches = planLoreMove(nodes, 'C', 'G', 'swap')
    const clone = nodes.map((n) => ({ ...n }))
    applyLoreMovePlan(clone, patches)
    const idx = indexLoreTree(clone)
    expect(idx.children.get('B')?.map((n) => n.uid)).toEqual(['G', 'D'])
    expect(idx.children.get('G')?.map((n) => n.uid)).toEqual(['E'])
    expect(idx.children.get('E')?.map((n) => n.uid)).toEqual(['C'])
    expect(idx.children.get('C')?.map((n) => n.uid)).toEqual(['F'])
  })

  it('swap 仅允许目标为源的后代；非后代 / 源无父返回 []', () => {
    const nodes = moveTree()
    expect(planLoreMove(nodes, 'C', 'D', 'swap')).toEqual([])
    expect(planLoreMove(nodes, 'E', 'F', 'swap')).toEqual([]) // F 是兄弟不是后代
    expect(planLoreMove(nodes, 'A', 'B', 'swap')).toEqual([]) // 根无父
    expect(planLoreMove(nodes, 'C', 'A', 'swap')).toEqual([])
  })

  it('循环保护：移入自身后代 / 目标父链成环均返回 []', () => {
    const nodes = moveTree()
    // 根 B 移入其后代 C（inside）
    expect(planLoreMove(nodes, 'B', 'C', 'inside', { allowRoot: true })).toEqual([])
    // 非根 C 移入后代 E（非 swap）
    expect(planLoreMove(nodes, 'C', 'E', 'inside')).toEqual([])
    expect(planLoreMove(nodes, 'C', 'E', 'before')).toEqual([])
    expect(planLoreMove(nodes, 'C', 'E', 'after')).toEqual([])

    // 目标父链自身成环（T <-> X）
    const malformed = [
      makeNode('S', null, 0),
      makeNode('T', 'X', 0),
      makeNode('X', 'T', 0),
    ]
    expect(planLoreMove(malformed, 'S', 'T', 'before', { allowRoot: true })).toEqual([])
    expect(planLoreMove(malformed, 'S', 'T', 'inside', { allowRoot: true })).toEqual([])
  })
})

describe('move：lift / sink（按桌面语义）', () => {
  const liftTree = () => [
    makeNode('R', null, 0),
    makeNode('P', 'R', 0),
    makeNode('Q', 'R', 1000),
    makeNode('S', 'P', 0),
    makeNode('T', 'Q', 0),
  ]

  it('lift：移到祖先下（默认追加末尾；referenceId + side 指定位置）', () => {
    const nodes = liftTree()
    expect(planLoreMove(nodes, 'S', 'R', 'lift', { allowRoot: true })).toEqual([
      { uid: 'S', parentId: 'R', sortOrder: 2000 },
    ])
    expect(
      planLoreMove(nodes, 'S', 'R', 'lift', { allowRoot: true, referenceId: 'Q', side: 'before' })
    ).toEqual([
      { uid: 'S', parentId: 'R', sortOrder: 1000 },
      { uid: 'Q', parentId: 'R', sortOrder: 2000 },
    ])
    // 目标不是 oldParent 的祖先
    expect(planLoreMove(nodes, 'S', 'P', 'lift')).toEqual([])
    // referenceId 父级必须等于目标父级
    expect(
      planLoreMove(nodes, 'S', 'R', 'lift', { allowRoot: true, referenceId: 'T', side: 'before' })
    ).toEqual([])
  })

  it('sink：移到同根链兄弟目标下', () => {
    const nodes = liftTree()
    expect(planLoreMove(nodes, 'S', 'T', 'sink', { allowRoot: true })).toEqual([
      { uid: 'S', parentId: 'T', sortOrder: 0 },
    ])
    // 目标与源父级同级（不在更低层）→ 拒绝
    expect(planLoreMove(nodes, 'S', 'Q', 'sink', { allowRoot: true })).toEqual([])
  })
})

describe('move：applyLoreMovePlan 与便捷计划', () => {
  it('before/after 应用：更新 parentId/sortOrder/depth，无缩进变化不置 dirty', () => {
    const nodes = moveTree()
    const patches = planLoreMove(nodes, 'D', 'C', 'before')
    const result = applyLoreMovePlan(nodes, patches)
    expect(result.changed).toBe(true)
    expect(result.movedUids).toEqual(['C', 'D'])
    const idx = indexLoreTree(nodes)
    expect(idx.children.get('B')?.map((n) => n.uid)).toEqual(['D', 'C'])
    expect(nodes.find((n) => n.uid === 'D')).toMatchObject({ parentId: 'B', sortOrder: 0, depth: 1 })
    expect(nodes.find((n) => n.uid === 'C')).toMatchObject({ parentId: 'B', sortOrder: 1000, depth: 1 })
    expect(nodes.find((n) => n.uid === 'E')?.depth).toBe(2)
    expect(nodes.every((n) => n.source.dirty === false)).toBe(true)
  })

  it('缩进变化时置 source.dirty（保留 markdown 原文）；markDirty:false 可关闭', () => {
    const nodes = moveTree()
    const patches = planIndentMove(nodes, 'D')
    expect(patches).toEqual([{ uid: 'D', parentId: 'C', sortOrder: 2000 }])
    const result = applyLoreMovePlan(nodes, patches)
    expect(result.changed).toBe(true)
    expect(result.movedUids).toEqual(['D'])
    const moved = nodes.find((n) => n.uid === 'D')!
    expect(moved).toMatchObject({ parentId: 'C', sortOrder: 2000, depth: 2 })
    expect(moved.markdown).toBe('D')
    expect(moved.source.dirty).toBe(true)
    expect(nodes.find((n) => n.uid === 'E')?.source.dirty).toBe(false)
    expect(nodes.find((n) => n.uid === 'F')?.source.dirty).toBe(false)

    const nodes2 = moveTree()
    const result2 = applyLoreMovePlan(nodes2, planIndentMove(nodes2, 'D'), { markDirty: false })
    expect(result2.changed).toBe(true)
    expect(nodes2.find((n) => n.uid === 'D')?.source.dirty).toBe(false)
    expect(nodes2.find((n) => n.uid === 'D')?.depth).toBe(2)
  })

  it('outdent 应用：子节点上提为兄弟，缩进变化的节点置 dirty', () => {
    const nodes = moveTree()
    const patches = planOutdentMove(nodes, 'E')
    expect(patches).toEqual([
      { uid: 'F', parentId: 'C', sortOrder: 0 },
      { uid: 'E', parentId: 'B', sortOrder: 1000 },
      { uid: 'D', parentId: 'B', sortOrder: 2000 },
    ])
    const result = applyLoreMovePlan(nodes, patches)
    expect(result.changed).toBe(true)
    expect(result.movedUids).toEqual(['D', 'E', 'F'])
    expect(nodes.find((n) => n.uid === 'E')).toMatchObject({ parentId: 'B', sortOrder: 1000, depth: 1 })
    expect(nodes.find((n) => n.uid === 'E')?.source.dirty).toBe(true)
    expect(nodes.find((n) => n.uid === 'F')?.source.dirty).toBe(false) // 缩进未变
    expect(nodes.find((n) => n.uid === 'D')?.source.dirty).toBe(false)
  })

  it('空补丁：changed=false、movedUids=[]，但仍重算 depth', () => {
    const nodes = moveTree().map((n) => ({ ...n, depth: 99 }))
    const result = applyLoreMovePlan(nodes, [])
    expect(result).toEqual({ changed: false, movedUids: [] })
    expect(nodes.find((n) => n.uid === 'E')?.depth).toBe(2)
    expect(nodes.find((n) => n.uid === 'A')?.depth).toBe(0)
  })

  it('R-4 标题下非规范缩进的子节点移到根级：规范缩进未变也须标 dirty，往返重解析父级不变', () => {
    const sourceText = ['- 根', '# 标题', '  - 标题子', ''].join('\n')
    const parsed = parseLoreMarkdown(sourceText, { docPath: '设定/测试.md', titleMode: 'none' })
    const nodes = parsed.nodes
    const root = nodes.find((node) => node.text === '根')
    const heading = nodes.find((node) => node.text === '标题')
    const child = nodes.find((node) => node.text === '标题子')
    expect(root && heading && child).toBeTruthy()
    expect(child!.parentId).toBe(heading!.uid) // 标题的子节点（rawLines 保留 2 空格）
    expect(child!.source.dirty).toBe(false)
    expect(listIndentOf(indexLoreTree(nodes), child!.uid)).toBe(0) // 规范缩进本来就是 0

    const patches = planLoreMove(nodes, child!.uid, heading!.uid, 'before', { allowRoot: true })
    expect(patches.length).toBeGreaterThan(0)
    const applied = applyLoreMovePlan(nodes, patches, { markDirty: true })
    expect(applied.changed).toBe(true)
    expect(child!.parentId).toBeNull()
    // 关键断言：父级变化且 raw 行缩进（2 空格）与移动后规范缩进（0）不一致 → 必须置 dirty
    expect(child!.source.dirty).toBe(true)

    const doc: LoreDocument = {
      docPath: '设定/测试.md',
      basename: '测试',
      title: '测试',
      titleSource: 'filename',
      titleLine: null,
      nodes,
      stats: parsed.stats,
      source: {
        text: sourceText,
        eol: parsed.eol,
        endsWithNewline: parsed.endsWithNewline,
        trailingBlankLines: parsed.trailingBlankLines,
        hash: parsed.hash,
        tabSize: 4,
        keepEmptyItems: true,
        loadedAt: 0,
        mtime: null,
        size: null,
      },
      warnings: parsed.warnings,
    }
    const serialized = serializeLoreDocument(doc)
    expect(serialized).toContain('\n- 标题子\n')

    const reparsed = parseLoreMarkdown(serialized, { docPath: '设定/测试.md', titleMode: 'none' })
    const childAfter = reparsed.nodes.find((node) => node.text === '标题子')
    expect(childAfter?.parentId).toBeNull()
  })

  it('planIndentMove / planOutdentMove / planMoveUp / planMoveDown（根级支持）', () => {
    const nodes = moveTree()
    // 首个兄弟无法 indent
    expect(planIndentMove(nodes, 'C')).toEqual([])
    // 根节点 B 可 indent 到前一兄弟 A 下
    expect(planIndentMove(nodes, 'B')).toEqual([{ uid: 'B', parentId: 'A', sortOrder: 0 }])
    // 根节点不能 outdent
    expect(planOutdentMove(nodes, 'A')).toEqual([])
    // 子节点 outdent
    expect(planOutdentMove(nodes, 'E')).toEqual([
      { uid: 'F', parentId: 'C', sortOrder: 0 },
      { uid: 'E', parentId: 'B', sortOrder: 1000 },
      { uid: 'D', parentId: 'B', sortOrder: 2000 },
    ])
    // 上移 / 下移（含根级）
    expect(planMoveUp(nodes, 'C')).toEqual([])
    expect(planMoveUp(nodes, 'D')).toEqual([
      { uid: 'D', parentId: 'B', sortOrder: 0 },
      { uid: 'C', parentId: 'B', sortOrder: 1000 },
    ])
    expect(planMoveDown(nodes, 'C')).toEqual([
      { uid: 'D', parentId: 'B', sortOrder: 0 },
      { uid: 'C', parentId: 'B', sortOrder: 1000 },
    ])
    expect(planMoveDown(nodes, 'D')).toEqual([])
    // 根级移动
    expect(planMoveUp(nodes, 'B')).toEqual([
      { uid: 'B', parentId: null, sortOrder: 0 },
      { uid: 'A', parentId: null, sortOrder: 1000 },
    ])
    expect(planMoveDown(nodes, 'A')).toEqual([
      { uid: 'B', parentId: null, sortOrder: 0 },
      { uid: 'A', parentId: null, sortOrder: 1000 },
    ])
    expect(planIndentMove(nodes, 'missing')).toEqual([])
  })
})

/* ============================================================================
 * 历史辅助（CONTRACTS 2.3 history.ts 同名导出）
 * ========================================================================== */

function snapshot(label: string, nodes: LoreNode[] = []): LoreHistorySnapshot {
  return {
    nodes,
    meta: { nodes: {}, relations: [] },
    activeUid: null,
    selectedUids: [],
    label,
  }
}

describe('history：快照 / 合并窗口 / 上限 / 撤销重做', () => {
  it('createLoreHistory 初始状态与 cloneHistorySnapshot 深拷贝', () => {
    const history = createLoreHistory()
    expect(history).toEqual({ past: [], future: [], group: null, at: 0 })
    expect(canUndo(history)).toBe(false)
    expect(canRedo(history)).toBe(false)

    const source = snapshot('s', [makeNode('n', null, 0)])
    const clone = cloneHistorySnapshot(source)
    expect(clone).toEqual(source)
    expect(clone).not.toBe(source)
    expect(clone.nodes).not.toBe(source.nodes)
    expect(clone.nodes[0]).not.toBe(source.nodes[0])
    expect(clone.meta).not.toBe(source.meta)
  })

  it('checkpointLore 压入变更前快照并深拷贝（后续修改不影响快照）', () => {
    const history = createLoreHistory()
    const before = snapshot('before', [makeNode('n', null, 0)])
    checkpointLore(history, before, { at: 1000 })
    before.nodes[0].markdown = 'mutated'
    expect(history.past).toHaveLength(1)
    expect(history.past[0].label).toBe('before')
    expect(history.past[0].nodes[0].markdown).toBe('n')
    expect(history.group).toBeNull()
    expect(history.at).toBe(1000)
    expect(canUndo(history)).toBe(true)
  })

  it('文本 group：相同 group 在 1200ms 内合并，超时 / 换组 / group=null 独立成步', () => {
    const history = createLoreHistory()
    checkpointLore(history, snapshot('t1'), { group: 'text:x', at: 1000 })
    checkpointLore(history, snapshot('t2'), { group: 'text:x', at: 1500 }) // 合并
    expect(history.past.map((s) => s.label)).toEqual(['t1'])
    checkpointLore(history, snapshot('t3'), { group: 'text:x', at: 2800 }) // 1300ms 超时
    expect(history.past.map((s) => s.label)).toEqual(['t1', 't3'])
    checkpointLore(history, snapshot('t4'), { group: 'text:y', at: 2900 }) // 换组
    expect(history.past.map((s) => s.label)).toEqual(['t1', 't3', 't4'])
    checkpointLore(history, snapshot('s1'), { group: null, at: 2900 })
    checkpointLore(history, snapshot('s2'), { group: null, at: 2900 })
    expect(history.past.map((s) => s.label)).toEqual(['t1', 't3', 't4', 's1', 's2'])
  })

  it('超过 limit 时丢弃最旧快照', () => {
    const history = createLoreHistory()
    for (let i = 0; i < 4; i++) checkpointLore(history, snapshot(`s${i}`), { at: i, limit: 2 })
    expect(history.past.map((s) => s.label)).toEqual(['s2', 's3'])
  })

  it('stepLoreHistory：undo 弹出 past 压入 future；redo 对称；空栈返回 null；清空 group', () => {
    const history = createLoreHistory()
    checkpointLore(history, snapshot('before1'), { group: 'text:x', at: 10 })
    const undone = stepLoreHistory(history, snapshot('after1'), 'undo')
    expect(undone?.label).toBe('before1')
    expect(history.group).toBeNull()
    expect(canUndo(history)).toBe(false)
    expect(canRedo(history)).toBe(true)
    expect(history.future.map((s) => s.label)).toEqual(['after1'])

    const redone = stepLoreHistory(history, snapshot('current2'), 'redo')
    expect(redone?.label).toBe('after1')
    expect(history.future).toEqual([])
    expect(history.past.map((s) => s.label)).toEqual(['current2'])
    expect(history.group).toBeNull()

    // 空栈
    expect(stepLoreHistory(createLoreHistory(), snapshot('x'), 'undo')).toBeNull()
    expect(stepLoreHistory(createLoreHistory(), snapshot('x'), 'redo')).toBeNull()
  })

  it('新 checkpoint 清空 redo 栈', () => {
    const history = createLoreHistory()
    checkpointLore(history, snapshot('a'), { at: 1 })
    stepLoreHistory(history, snapshot('b'), 'undo')
    expect(history.future).toHaveLength(1)
    checkpointLore(history, snapshot('c'), { at: 2 })
    expect(history.future).toEqual([])
    expect(canRedo(history)).toBe(false)
  })
})
