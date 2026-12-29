/**
 * 导图布局 / 折叠（layout.ts）、导航缩进与两段折叠（nav-tree.ts）、三栏宽度（lore-layout.ts）单元测试。
 * 期望值对齐桌面端 `lore-tree-layout.js` / `lore-nav-tree.js` / `lore-layout.js` 与 CONTRACTS 2.3。
 */

import { describe, expect, it } from 'vitest'
import {
  layoutLoreTree,
  loreActiveFoldLevel,
  loreFoldedIdsForLevel,
  loreInitialFoldedIds,
  loreTreeEntriesFromIndex,
  loreTreeMaxDepth,
} from '../src/core/layout'
import type { LoreTreeLayoutEntry, LoreTreeSize } from '../src/core/layout'
import {
  LORE_NAV_COMPACT_CAP,
  LORE_NAV_WIDE_CAP,
  LORE_NAV_WIDE_THRESHOLD,
  loreNavCollapseIds,
  loreNavDepthCap,
  loreNavGuideX,
  loreNavIndentPx,
} from '../src/core/nav-tree'
import {
  LORE_PANE,
  MAIN_MIN,
  RAIL_W,
  clampWidth,
  keyboardDelta,
  loreWidths,
  resetWidth,
} from '../src/core/lore-layout'
import { indexLoreTree, flattenAllRows } from '../src/core/tree'
import { OutlineMetrics } from '../src/core/outline-window'
import type { LoreImageRef, LoreNode } from '../src/core/types'

function makeNode(
  uid: string,
  parentId: string | null,
  sortOrder: number,
  extra: Partial<LoreNode> = {}
): LoreNode {
  return {
    uid,
    blockId: null,
    docPath: '设定/布局测试.md',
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
    kind: null,
    source: { lineStart: -1, lineEnd: -1, rawLines: [], blankBefore: 0, dirty: false },
    ...extra,
  }
}

function makeEntries(list: LoreTreeLayoutEntry[]): Map<string, LoreTreeLayoutEntry> {
  return new Map(list.map((item) => [item.uid, item]))
}

describe('layout：layoutLoreTree 基础排布', () => {
  const entries = makeEntries([
    { uid: 'a', children: ['b', 'c'], imageWidth: 0 },
    { uid: 'b', children: ['d'], imageWidth: 640 },
    { uid: 'c', children: ['e'], imageWidth: 0 },
    { uid: 'd', children: [], imageWidth: 0 },
    { uid: 'e', children: [], imageWidth: 0 },
    { uid: 'other', children: [], imageWidth: 0 },
  ])
  const sizes = new Map<string, LoreTreeSize>([
    ['a', { width: 300, height: 420 }],
    ['b', { width: 640, height: 390 }],
    ['c', { width: 90, height: 28 }],
    ['d', { width: 265, height: 300 }],
    ['e', { width: 224, height: 340 }],
    ['other', { width: 210, height: 45 }],
  ])

  it('单侧布局：列对齐、列宽、纵向避让、多根、边界与连线数量', () => {
    const layout = layoutLoreTree(['a', 'other'], entries, new Set(), sizes)
    const positions = new Map(layout.nodes.map((node) => [node.id, node]))
    expect(positions.get('c')?.x).toBe(positions.get('b')?.x)
    expect(positions.get('b')?.columnWidth).toBe(640)
    expect(positions.get('d')!.x).toBeGreaterThan(positions.get('b')!.x + positions.get('b')!.width)
    expect(positions.get('e')!.y).toBeGreaterThan(positions.get('d')!.y + positions.get('d')!.height)
    expect(positions.get('other')!.y).toBeGreaterThan(positions.get('a')!.y + positions.get('a')!.height)
    expect(layout.edges).toHaveLength(6)
    expect(layout.bounds.x + layout.bounds.w).toBeGreaterThanOrEqual(
      positions.get('d')!.x + positions.get('d')!.width
    )
    expect(layout.bounds.y + layout.bounds.h).toBeGreaterThanOrEqual(
      positions.get('other')!.y + positions.get('other')!.height
    )
    // 单侧：全部在右侧
    expect(layout.nodes.every((node) => node.side === 'right')).toBe(true)
    // 根节点连线：parentId=null、depth=0
    expect(layout.edges.find((edge) => edge.id === 'a')).toMatchObject({ parentId: null, depth: 0 })
    expect(layout.edges.find((edge) => edge.id === 'b')).toMatchObject({ parentId: 'a', depth: 1 })
  })

  it('折叠节点：隐藏后代、保留 childCount 与 collapsed 标记', () => {
    const folded = layoutLoreTree(['a'], entries, new Set(['b']), sizes)
    expect(folded.nodes.some((node) => node.id === 'd')).toBe(false)
    expect(folded.edges).toHaveLength(4)
    expect(folded.nodes.find((node) => node.id === 'b')).toMatchObject({
      childCount: 1,
      collapsed: true,
    })
  })

  it('循环 / 缺失条目 / 重复根不导致死循环且只输出有效节点', () => {
    const cycle = makeEntries([{ uid: 'a', children: ['a', 'missing'], imageWidth: 0 }])
    const layout = layoutLoreTree(['missing', 'a', 'a'], cycle, new Set(), new Map())
    expect(layout.nodes).toHaveLength(1)
    expect(layout.edges).toHaveLength(1)
  })

  it('默认尺寸与 imageWidth 下限', () => {
    const plain = makeEntries([{ uid: 'x', children: [], imageWidth: 0 }])
    const node = layoutLoreTree(['x'], plain, new Set(), new Map()).nodes[0]
    expect(node.width).toBe(80)
    expect(node.height).toBe(30)
    expect(node.x).toBe(142) // centerWidth/2 + COLUMN_GAP = 66 + 76
    expect(node.columnWidth).toBe(320)
    const withImage = makeEntries([{ uid: 'x', children: [], imageWidth: 200 }])
    expect(layoutLoreTree(['x'], withImage, new Set(), new Map()).nodes[0].width).toBe(200)
  })

  it('肘形连线（elbow）与贝塞尔连线（curve）+ 双侧布局', () => {
    const elbow = layoutLoreTree(['a', 'other'], entries, new Set(), sizes, { edgeStyle: 'elbow' })
    expect(
      elbow.edges.every(
        (edge) => /^M-?\d+ -?\d+(?:H|Q|V|\s|-?\d)+$/.test(edge.d) && !edge.d.includes('C')
      )
    ).toBe(true)
    expect(elbow.edges.some((edge) => edge.d.includes('Q'))).toBe(true)

    const curve = layoutLoreTree(['a', 'other'], entries, new Set(), sizes, {
      mode: 'double',
      edgeStyle: 'curve',
    })
    expect(
      curve.edges.every((edge) =>
        /^M-?\d+ -?\d+C-?\d+ -?\d+,-?\d+ -?\d+,-?\d+ -?\d+$/.test(edge.d)
      )
    ).toBe(true)
    expect(curve.nodes.every((node) => Number.isInteger(node.x) && Number.isInteger(node.y))).toBe(true)
    // double：第 0 根在右，第 1 根在左
    expect(curve.nodes.find((node) => node.id === 'a')?.side).toBe('right')
    expect(curve.nodes.find((node) => node.id === 'other')?.side).toBe('left')
    expect(curve.nodes.find((node) => node.id === 'b')?.side).toBe('right')
  })

  it('大图紧凑间距（>120 可见节点收紧 BRANCH_GAP）', () => {
    const makeFlatStar = (count: number): Map<string, LoreTreeLayoutEntry> => {
      const map = new Map<string, LoreTreeLayoutEntry>()
      const kids: string[] = []
      for (let i = 0; i < count; i++) {
        const id = `k${i}`
        kids.push(id)
        map.set(id, { uid: id, children: [], imageWidth: 0 })
      }
      map.set('r0', { uid: 'r0', children: kids, imageWidth: 0 })
      return map
    }
    const small = layoutLoreTree(['r0'], makeFlatStar(100), new Set(), new Map())
    const big = layoutLoreTree(['r0'], makeFlatStar(150), new Set(), new Map())
    const gapOf = (layout: ReturnType<typeof layoutLoreTree>): number => {
      const k0 = layout.nodes.find((n) => n.id === 'k0')!
      const k1 = layout.nodes.find((n) => n.id === 'k1')!
      return k1.y - (k0.y + k0.height)
    }
    expect(gapOf(small)).toBe(24)
    expect(gapOf(big)).toBe(14)
  })
})

describe('layout：折叠层级探测', () => {
  const entries = makeEntries([
    { uid: 'a', children: ['b', 'c'], imageWidth: 0 },
    { uid: 'b', children: ['d'], imageWidth: 0 },
    { uid: 'c', children: ['e'], imageWidth: 0 },
    { uid: 'd', children: [], imageWidth: 0 },
    { uid: 'e', children: [], imageWidth: 0 },
    { uid: 'other', children: [], imageWidth: 0 },
  ])
  const childrenOf = (id: string): readonly string[] => entries.get(id)?.children ?? []

  it('loreTreeMaxDepth', () => {
    expect(loreTreeMaxDepth(['a', 'other'], childrenOf)).toBe(3)
    expect(loreTreeMaxDepth(['other'], childrenOf)).toBe(1)
    expect(loreTreeMaxDepth([], childrenOf)).toBe(0)
    // 环：visited 防死循环
    expect(loreTreeMaxDepth(['a', 'a'], (id) => (id === 'a' ? ['a'] : []))).toBe(1)
  })

  it('loreFoldedIdsForLevel / loreActiveFoldLevel 互逆', () => {
    const fold0 = loreFoldedIdsForLevel(['a', 'other'], childrenOf, 0)
    expect([...fold0].sort()).toEqual(['a', 'b', 'c'])
    expect(loreActiveFoldLevel(['a', 'other'], childrenOf, fold0)).toBe(1)

    // level 1 与 level 0 一样折叠全部父节点（cutoff = 0），可见层级为 1
    const fold1 = loreFoldedIdsForLevel(['a', 'other'], childrenOf, 1)
    expect([...fold1].sort()).toEqual(['a', 'b', 'c'])
    expect(loreActiveFoldLevel(['a', 'other'], childrenOf, fold1)).toBe(1)

    const fold2 = loreFoldedIdsForLevel(['a', 'other'], childrenOf, 2)
    expect([...fold2].sort()).toEqual(['b', 'c'])
    expect(loreActiveFoldLevel(['a', 'other'], childrenOf, fold2)).toBe(2)

    const foldAllOpen = loreFoldedIdsForLevel(['a', 'other'], childrenOf, Infinity)
    expect(foldAllOpen.size).toBe(0)
    expect(loreActiveFoldLevel(['a', 'other'], childrenOf, foldAllOpen)).toBe(Infinity)
    // 各分支展开深度不一致
    expect(loreActiveFoldLevel(['a', 'other'], childrenOf, new Set(['b']))).toBeNull()
    // 无可折叠节点
    expect(loreActiveFoldLevel(['other'], childrenOf, new Set())).toBe(Infinity)
  })

  it('loreInitialFoldedIds：≤40 全展开', () => {
    expect(loreInitialFoldedIds(['a', 'other'], childrenOf).size).toBe(0)
  })

  it('loreInitialFoldedIds：41–150 自动收敛（保底 2 级），可自动展开 activeId 祖先链', () => {
    // 49 节点：root -> 8 个 c -> 每个 5 个叶子
    const kids = new Map<string, string[]>()
    const cids: string[] = []
    for (let i = 0; i < 8; i++) {
      const cid = `c${i}`
      cids.push(cid)
      const leaves: string[] = []
      for (let j = 0; j < 5; j++) {
        const lid = `${cid}-l${j}`
        leaves.push(lid)
        kids.set(lid, [])
      }
      kids.set(cid, leaves)
    }
    kids.set('r', cids)
    const childOf = (id: string): readonly string[] => kids.get(id) ?? []
    const fold = loreInitialFoldedIds(['r'], childOf, { maxVisible: 48 })
    expect(loreActiveFoldLevel(['r'], childOf, fold)).toBe(2)
    expect(fold.size).toBe(8)

    const withActive = loreInitialFoldedIds(['r'], childOf, { maxVisible: 48, activeId: 'c0-l0' })
    expect(withActive.has('r')).toBe(false)
    expect(withActive.has('c0')).toBe(false)
    expect(withActive.has('c1')).toBe(true)
  })

  it('loreInitialFoldedIds：41–150 可收敛到第 3 级', () => {
    // 85 节点：root -> 4 c -> 每个 4 g -> 每个 4 叶
    const kids = new Map<string, string[]>()
    const cids: string[] = []
    for (let i = 0; i < 4; i++) {
      const cid = `c${i}`
      cids.push(cid)
      const gids: string[] = []
      for (let j = 0; j < 4; j++) {
        const gid = `${cid}-g${j}`
        gids.push(gid)
        const leaves: string[] = []
        for (let k = 0; k < 4; k++) leaves.push(`${gid}-l${k}`)
        kids.set(gid, leaves)
      }
      kids.set(cid, gids)
    }
    kids.set('r', cids)
    const childOf = (id: string): readonly string[] => kids.get(id) ?? []
    const fold = loreInitialFoldedIds(['r'], childOf, { maxVisible: 48 })
    expect(loreActiveFoldLevel(['r'], childOf, fold)).toBe(3)
    expect(fold.size).toBe(16)
    // 折叠至 3 级后可见节点 = 1 + 4 + 16 = 21
    const deep = loreInitialFoldedIds(['r'], childOf, { maxVisible: 48, activeId: 'c0-g0-l0' })
    expect(deep.has('r')).toBe(false)
    expect(deep.has('c0')).toBe(false)
    expect(deep.has('c0-g0')).toBe(false)
    expect(deep.has('c1-g0')).toBe(true)
  })

  it('loreInitialFoldedIds：>150 默认展开 2 级骨架', () => {
    // 161 节点：root -> 10 c -> 每个 15 叶
    const kids = new Map<string, string[]>()
    const cids: string[] = []
    for (let i = 0; i < 10; i++) {
      const cid = `c${i}`
      cids.push(cid)
      const leaves: string[] = []
      for (let j = 0; j < 15; j++) leaves.push(`${cid}-l${j}`)
      kids.set(cid, leaves)
    }
    kids.set('r', cids)
    const childOf = (id: string): readonly string[] => kids.get(id) ?? []
    const fold = loreInitialFoldedIds(['r'], childOf)
    expect(fold.size).toBe(10)
    expect(loreActiveFoldLevel(['r'], childOf, fold)).toBe(2)
  })
})

describe('layout：loreTreeEntriesFromIndex', () => {
  const img = (width: number | null): LoreImageRef => ({
    alt: '',
    target: '附件/a.png',
    embed: true,
    width,
    raw: width == null ? '![[a.png]]' : `![[a.png|${width}]]`,
  })
  const nodes = [
    makeNode('r', null, 0),
    makeNode('c1', 'r', 0, { images: [img(320), img(null)] }),
    makeNode('c2', 'r', 1000, { images: [img(null)] }),
  ]

  it('由索引生成条目，默认图片宽度 = max(width ?? 240)，无图 0', () => {
    const index = indexLoreTree(nodes)
    const entries = loreTreeEntriesFromIndex(index)
    expect([...entries.keys()]).toEqual(['r', 'c1', 'c2'])
    expect(entries.get('r')).toEqual({ uid: 'r', children: ['c1', 'c2'], imageWidth: 0 })
    expect(entries.get('c1')?.imageWidth).toBe(320)
    expect(entries.get('c2')?.imageWidth).toBe(240)
  })

  it('支持自定义 computeImageWidth', () => {
    const index = indexLoreTree(nodes)
    const entries = loreTreeEntriesFromIndex(index, (node) => node.uid.length * 10)
    expect(entries.get('r')?.imageWidth).toBe(10)
    expect(entries.get('c1')?.imageWidth).toBe(20)
    expect(entries.get('c1')?.children).toEqual([])
  })
})

describe('nav-tree：缩进与引导线', () => {
  it('常量与深度封顶', () => {
    expect(LORE_NAV_COMPACT_CAP).toBe(48)
    expect(LORE_NAV_WIDE_CAP).toBe(72)
    expect(LORE_NAV_WIDE_THRESHOLD).toBe(300)
    expect(loreNavDepthCap(false)).toBe(6)
    expect(loreNavDepthCap(true)).toBe(7)
    expect(loreNavDepthCap()).toBe(6)
  })

  it('窄侧栏缩进 0 / +10 (1..3) / +6 (4..6) / 48 封顶', () => {
    const expected = [0, 10, 20, 30, 36, 42, 48, 48, 48, 48, 48]
    for (let d = 0; d < expected.length; d++) {
      expect(loreNavIndentPx(d)).toBe(expected[d])
    }
    expect(loreNavIndentPx(-2)).toBe(0)
    expect(loreNavIndentPx(Number.NaN)).toBe(0)
    expect(loreNavIndentPx(1.9)).toBe(10)
  })

  it('宽侧栏缩进 0 / +12 (1..4) / +8 (5..7) / 72 封顶', () => {
    const expected = [0, 12, 24, 36, 48, 56, 64, 72, 72, 72, 72]
    for (let d = 0; d < expected.length; d++) {
      expect(loreNavIndentPx(d, { wide: true })).toBe(expected[d])
    }
  })

  it('引导线严格位于父子缩进之间且不重复；到封顶返回 null', () => {
    const seen = new Set<number>()
    for (let d = 0; d <= 5; d++) {
      const gx = loreNavGuideX(d)
      expect(typeof gx).toBe('number')
      expect(gx!).toBeGreaterThan(loreNavIndentPx(d))
      expect(gx!).toBeLessThan(loreNavIndentPx(d + 1))
      expect(seen.has(gx!)).toBe(false)
      seen.add(gx!)
    }
    for (let d = 6; d <= 10; d++) expect(loreNavGuideX(d)).toBeNull()

    const wideSeen = new Set<number>()
    for (let d = 0; d <= 6; d++) {
      const gx = loreNavGuideX(d, { wide: true })
      expect(gx!).toBeGreaterThan(loreNavIndentPx(d, { wide: true }))
      expect(gx!).toBeLessThan(loreNavIndentPx(d + 1, { wide: true }))
      expect(wideSeen.has(gx!)).toBe(false)
      wideSeen.add(gx!)
    }
    for (let d = 7; d <= 10; d++) expect(loreNavGuideX(d, { wide: true })).toBeNull()
  })
})

describe('nav-tree：两段式收起（loreNavCollapseIds）', () => {
  const nodes = [
    makeNode('r1', null, 0),
    makeNode('a1', 'r1', 0),
    makeNode('a1_1', 'a1', 0),
    makeNode('a2', 'r1', 1000),
    makeNode('a2_1', 'a2', 0),
    makeNode('r2', null, 1000),
    makeNode('b1', 'r2', 0),
  ]
  const childrenOf = (uid: string): LoreNode[] => nodes.filter((n) => n.parentId === uid)

  it('第一段折叠无关分支、第二段折叠全部父节点', () => {
    const activePath = ['r1', 'a1', 'a1_1']
    const first = loreNavCollapseIds(nodes, childrenOf, activePath, [])
    expect([...first].sort()).toEqual(['a2', 'r2'])
    const second = loreNavCollapseIds(nodes, childrenOf, activePath, first)
    expect([...second].sort()).toEqual(['a1', 'a2', 'r1', 'r2'])
  })

  it('无激活路径时立即折叠所有父节点', () => {
    expect([...loreNavCollapseIds(nodes, childrenOf, [], [])].sort()).toEqual([
      'a1',
      'a2',
      'r1',
      'r2',
    ])
  })

  it('pinOpenIds 中的节点始终保持展开且不进入结果', () => {
    const chain = [
      makeNode('h', null, 0),
      makeNode('c1', 'h', 0),
      makeNode('g1', 'c1', 0),
      makeNode('c2', 'h', 1000),
      makeNode('g2', 'c2', 0),
    ]
    const childOf = (uid: string): LoreNode[] => chain.filter((n) => n.parentId === uid)
    const first = loreNavCollapseIds(chain, childOf, ['h', 'c1', 'g1'], [], { pinOpenIds: ['h'] })
    expect([...first].sort()).toEqual(['c2'])
    const second = loreNavCollapseIds(chain, childOf, ['h', 'c1', 'g1'], first, {
      pinOpenIds: ['h'],
    })
    expect([...second].sort()).toEqual(['c1', 'c2'])
  })
})

describe('lore-layout：两视图列宽算法', () => {
  it('常量与默认值', () => {
    expect(LORE_PANE).toEqual({
      nav: { min: 180, max: 360, def: 220 },
      detail: { min: 280, max: 460, def: 348 },
    })
    expect(RAIL_W).toBe(40)
    expect(MAIN_MIN).toBe(480)
    expect(resetWidth('nav')).toBe(220)
    expect(resetWidth('detail')).toBe(348)
  })

  it('clampWidth 夹紧、四舍五入与非法值回退', () => {
    expect(clampWidth('nav', 100)).toBe(180)
    expect(clampWidth('nav', 500)).toBe(360)
    expect(clampWidth('nav', 250)).toBe(250)
    expect(clampWidth('nav', '260')).toBe(260)
    expect(clampWidth('nav', 220.4)).toBe(220)
    expect(clampWidth('nav', 220.6)).toBe(221)
    expect(clampWidth('nav', 'abc')).toBe(220)
    expect(clampWidth('nav', undefined)).toBe(220)
    expect(clampWidth('nav', Number.NaN)).toBe(220)
    expect(clampWidth('nav', Number.POSITIVE_INFINITY)).toBe(220)
    expect(clampWidth('detail', 100)).toBe(280)
    expect(clampWidth('detail', 999)).toBe(460)
  })

  it('keyboardDelta：±10 / Shift ±40，detail 反向，Home 返回 0', () => {
    expect(keyboardDelta('nav', 'ArrowRight')).toBe(10)
    expect(keyboardDelta('nav', 'ArrowLeft')).toBe(-10)
    expect(keyboardDelta('nav', 'ArrowRight', true)).toBe(40)
    expect(keyboardDelta('nav', 'ArrowLeft', true)).toBe(-40)
    expect(keyboardDelta('detail', 'ArrowRight')).toBe(-10)
    expect(keyboardDelta('detail', 'ArrowLeft')).toBe(10)
    expect(keyboardDelta('detail', 'ArrowLeft', true)).toBe(40)
    expect(keyboardDelta('detail', 'ArrowRight', true)).toBe(-40)
    expect(keyboardDelta('nav', 'Home')).toBe(0)
    expect(keyboardDelta('nav', 'ArrowUp')).toBe(0)
  })

  it('窄档（≤1099）返回细轨常驻列', () => {
    expect(loreWidths({ view: 'write', innerWidth: 1099 })).toEqual({
      nav: 40,
      detail: 0,
      narrow: true,
    })
    expect(loreWidths({ view: 'map', innerWidth: 1099 })).toEqual({
      nav: 40,
      detail: 0,
      narrow: true,
    })
  })

  it('宽档两视图默认宽度与收起细轨', () => {
    expect(loreWidths({ view: 'write', innerWidth: 1440 })).toEqual({
      nav: 220,
      detail: 0,
      narrow: false,
    })
    expect(loreWidths({ view: 'map', innerWidth: 1440 })).toEqual({
      nav: 220,
      detail: 348,
      narrow: false,
    })
    expect(loreWidths({ view: 'map', innerWidth: 1440, detailClosed: true })).toEqual({
      nav: 220,
      detail: 40,
      narrow: false,
    })
    expect(loreWidths({ view: 'write', innerWidth: 1440, navClosed: true })).toEqual({
      nav: 40,
      detail: 0,
      narrow: false,
    })
    expect(loreWidths({ view: 'map', innerWidth: 1440, navClosed: true })).toEqual({
      nav: 40,
      detail: 348,
      narrow: false,
    })
  })

  it('预算受限时优先压缩 nav / 侧栏，并夹进范围', () => {
    expect(loreWidths({ view: 'write', innerWidth: 1440, navWidth: 500 })).toEqual({
      nav: 360,
      detail: 0,
      narrow: false,
    })
    // 1100 map：budget = 1100-56-2-480 = 562；other=280；nav=min(220, 282)=220；detail=min(460, 342)=342
    expect(
      loreWidths({ view: 'map', innerWidth: 1100, navWidth: 220, detailWidth: 460 })
    ).toEqual({ nav: 220, detail: 342, narrow: false })
    // 1100 write：budget=563，nav 220
    expect(loreWidths({ view: 'write', innerWidth: 1100 })).toEqual({
      nav: 220,
      detail: 0,
      narrow: false,
    })
    // 1100 map 且目录列很宽：nav 受 budget-280=282 限制，摘要列取剩余预算下限 280
    expect(loreWidths({ view: 'map', innerWidth: 1100, navWidth: 360 })).toEqual({
      nav: 282,
      detail: 280,
      narrow: false,
    })
  })

  it('innerWidth 为 0 / 非数字时回退 1440；未知或旧 detail 视图视作 write', () => {
    expect(loreWidths({ view: 'write', innerWidth: 0 })).toEqual({
      nav: 220,
      detail: 0,
      narrow: false,
    })
    expect(loreWidths({ view: 'write', innerWidth: Number.NaN })).toEqual({
      nav: 220,
      detail: 0,
      narrow: false,
    })
    expect(
      loreWidths({ view: 'unknown' as unknown as 'write', innerWidth: 1440 })
    ).toEqual({ nav: 220, detail: 0, narrow: false })
    expect(
      loreWidths({ view: 'detail' as unknown as 'write', innerWidth: 1440 })
    ).toEqual({ nav: 220, detail: 0, narrow: false })
  })
})


describe('可变高度大纲窗口', () => {
  const rows = flattenAllRows(indexLoreTree(Array.from({ length: 1031 }, (_, i) => makeNode('n' + i, null, i))))
  it('直接到达末行，未访问的中间行不需要挂载', () => {
    const m = new OutlineMetrics(rows, new Map(), 40)
    expect(m.at(-1)).toBe(0)
    expect(m.at(40)).toBe(1)
    expect(m.at(m.total)).toBe(1030)
    const { items, tail } = m.slice(1010, 1060, [])
    expect(items.length).toBe(21)
    expect(items[0].gap).toBe(40400)
    expect(items.at(-1)?.row.node.uid).toBe('n1030')
    expect(tail).toBe(0)
  })
  it('滚动时保留编辑、拖拽与跳转行，去重并保持总高度', () => {
    const m = new OutlineMetrics(rows, new Map([['n0', 79.5]]), 40)
    const { items, tail } = m.slice(991, 994, ['n992', 'n0', 'n7', 'n1020', 'n0', 'missing'])
    expect(items.map(item => item.row.node.uid)).toEqual(['n0', 'n7', 'n991', 'n992', 'n993', 'n1020'])
    expect(items.reduce((sum, item) => sum + item.gap + m.heights[item.row.index], tail)).toBe(m.total)
    expect(tail).toBe(400)
  })
  it('图片、换行和标题高度变化后只补偿视口上方的高度差', () => {
    const m = new OutlineMetrics(rows, new Map(), 40)
    const top = 412
    const shift = m.measure(new Map([['n0', 142.5], ['n8', 32], ['n10', 80], ['n80', 155]]), top)
    expect(shift).toBe(94.5)
    expect(m.at(top + shift!)).toBe(10)
    expect(m.offsets[10] + 12).toBe(top + shift!)
    expect(m.measure(new Map([['n0', 142.5], ['n1', 0], ['n2', NaN], ['gone', 90]]), top)).toBeNull()
  })
  it('切换宽度时按长段落内的进度定位，往返不会跳到之后的条目', () => {
    const center = new OutlineMetrics(rows, new Map([['n344', 160]]), 40)
    const left = new OutlineMetrics(rows, new Map(), 40)
    left.measure(new Map([['n340', 64], ['n344', 80]]), 0)
    const top = center.offsets[344] + 136
    const after = left.reflowTop(center, top)
    expect(left.at(after)).toBe(344)
    expect(after).toBe(left.offsets[344] + 68)
    expect(center.reflowTop(left, after)).toBe(top)
    expect(left.at(left.reflowTop(center, center.offsets[345] - 0.1))).toBe(344)
    expect(left.reflowTop(center, 0)).toBe(0)
  })
  it('折叠、筛选和重排后按节点取回高度，不混用原行号', () => {
    const m = new OutlineMetrics([rows[600], rows[2]], new Map([['n2', 77]]), 40)
    expect(m.offsets).toEqual([0, 40, 117])
    expect(m.slice(0, 1, ['n2']).items.map(x => x.row.index)).toEqual([600, 2])
    const empty = new OutlineMetrics([], new Map(), 40)
    expect(empty.at(0)).toBe(-1)
    expect(empty.slice(0, 20, ['n0'])).toEqual({ items: [], tail: 0 })
  })
})
