import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildOrbitGraph, type OrbitGraph } from '../src/core/orbit'
import { ancestors, layerEdges, projectNetwork, shortest, smartDepth } from '../src/core/orbit-network'
import {
  ALL_LEVELS,
  nextDepth,
  normalizeOrbitViews,
  restoreOrbit,
  sanitizeOrbitState,
  saveOrbit,
} from '../src/core/orbit-state'
import { createLoreStore } from '../src/store/lore-store'
import { MemoryVaultAdapter } from '../src/store/memory-adapter'
import { DEFAULT_SETTINGS } from '../src/settings'

const file = '设定/群岛.md',
  other = '设定/远海.md'
const markdown = [
  '# 群岛',
  '- 帝国 ^land',
  '  - 银港 ^port',
  '    - 灯塔 ^tower',
  '    - 驿站',
  '- 联盟 ^north',
  '  - 使者 [[#^tower]] ^envoy',
  '- 岛外 [[航线]] ^sea',
  '- 南岛与银港和驿站',
  '- 驿站',
  '- 南岛',
  '- 抄录 `灯塔` 与 [[#^land|银港]]',
  '',
].join('\n')
const layers = { formal: true, links: true, mentions: false }
const globalScope = { branch: null }
const cam = { x: 0, y: 4, yaw: 0.33, pitch: 0.4, k: 1.32 }
const stores: ReturnType<typeof createLoreStore>[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.dispose()
})
async function fixture(
  adapter = new MemoryVaultAdapter({
    files: {
      [file]: markdown,
      [other]: '# 远海\n- 来信 [[群岛#^port]] ^mail\n- 不相关 [[航线]]\n',
      '航线.md': '# 航线\n',
    },
  }),
) {
  const store = createLoreStore({ adapter, settings: DEFAULT_SETTINGS })
  stores.push(store)
  await store.load()
  store.selectDocument(file)
  return { store, adapter }
}
function project(
  graph: OrbitGraph,
  scope: Parameters<typeof projectNetwork>[3],
  limit = graph.maxDepth,
  flags = layers,
) {
  return projectNetwork(
    graph.nodes,
    graph.nodes.map((n) => ancestors(graph.nodes, n.id)),
    layerEdges(graph, flags),
    scope,
    limit,
  )
}
const endpoint = (id: string) => ({ kind: 'node' as const, docPath: file, uid: 'b:' + id })

describe('图谱从当前设定集派生', () => {
  it('从真实大纲构造层级，识别入链和笔记，只展开一跳', async () => {
    const { store, adapter } = await fixture()
    const g = buildOrbitGraph(store.state)!
    expect(g.localCount).toBe(11)
    expect(g.maxDepth).toBe(3)
    expect(g.nodes[0]).toMatchObject({ name: '帝国', level: 1, total: 3 })
    expect(ancestors(g.nodes, 2)).toEqual([0, 1, 2])
    const local = project(g, { branch: 1 })
    expect(local.shown.map((i) => g.nodes[i].name)).toEqual(
      expect.arrayContaining(['银港', '灯塔', '驿站', '来信 群岛', '使者 tower']),
    )
    expect(local.shown).toHaveLength(5)
    expect(g.nodes.filter((n) => n.external)).toHaveLength(2)
    expect(project(g, globalScope, 3, { ...layers, links: false }).shown).toHaveLength(11)
    expect(shortest(0, 5, layerEdges(g, layers))).toEqual([0, 1, 2, 5])
    expect(shortest(0, 5, layerEdges(g, { ...layers, links: false }))).toBeNull()
    await store.save()
    expect(adapter.getFile(file)).toBe(markdown)
  })
  it('折叠时合并设定关系和双链，保留源条目、可编辑的 ID 和撤销', async () => {
    const { store, adapter } = await fixture()
    const r = await store.addRelation({ from: endpoint('tower'), to: endpoint('envoy'), label: '守卫' })
    expect(r).toBeTruthy()
    const g = buildOrbitGraph(store.state)!
    const overview = project(g, globalScope, 1)
    expect(overview.collapsed.get(0)).toBe(3)
    const pair = overview.edges.find((e) => e.a === 0 && e.b === 4)!
    expect(pair).toMatchObject({ aggregate: true, ref: true, name: '汇总 · 2' })
    expect(pair.group[0]).toMatchObject({ a: 2, b: 5, relationId: r!.id })
    expect(await store.updateRelation(r!.id, { label: '联络' })).toBe(true)
    expect(await store.removeRelation(r!.id)).toBe(true)
    expect(buildOrbitGraph(store.state)!.links.some((e) => e.ref === '[[#^tower]]')).toBe(true)
    expect(await store.undo(file)).toBe(true)
    expect(buildOrbitGraph(store.state)!.links.find((e) => e.relationId === r!.id)?.name).toBe('联络')
    await store.save()
    expect(adapter.getFile(file)).toBe(markdown)
  })
  it('从当前位置向下展开，隐藏条目聚合到边界，原始层级不变', async () => {
    const { store } = await fixture()
    const rel = await store.addRelation({ from: endpoint('tower'), to: endpoint('envoy'), label: '守卫' })
    const g = buildOrbitGraph(store.state)!
    const first = project(g, { branch: 0 }, 1)
    expect(first.shown.filter((i) => !first.outside.has(i))).toEqual([0, 1])
    expect(first.collapsed.get(1)).toBe(2)
    const pair = first.edges.find((e) => e.a === 1 && e.b === 5)!
    expect(pair).toMatchObject({ aggregate: true, ref: true, name: '汇总 · 2' })
    expect(pair.group[0]).toMatchObject({ a: 2, b: 5, relationId: rel!.id })
    expect(first.visible.has(4)).toBe(false)
    const second = project(g, { branch: 0 }, 2)
    expect(second.shown.filter((i) => !second.outside.has(i))).toEqual([0, 1, 2, 3])
    expect(second.collapsed.size).toBe(0)
    expect(g.nodes[1].level).toBe(2)
    expect(g.nodes[2].level).toBe(3)
    expect(project(g, { branch: 1 }, 1).shown).toContain(2)
  })
  it('下级比指定层数少时只显示现有条目，关闭全部引用后不残留外部端点', async () => {
    const { store } = await fixture()
    const g = buildOrbitGraph(store.state)!
    expect(project(g, { branch: 1 }, 8, { ...layers, links: false }).shown).toEqual([1, 2, 3])
    expect(project(g, { branch: 3 }, 8).shown).toEqual([3])
  })
  it('聚焦分支保留直接关联端点，排除上级与外部节点的其他邻居', async () => {
    const { store } = await fixture()
    const g = buildOrbitGraph(store.state)!
    const focus = project(g, { branch: 1 }, 1)
    expect(focus.shown.slice(0, 3)).toEqual([1, 2, 3])
    expect(focus.outside.has(5)).toBe(true)
    expect(focus.outside.size).toBe(2)
    expect(focus.visible.has(0)).toBe(false)
    expect(focus.visible.has(4)).toBe(false)
    expect(focus.collapsed.size).toBe(0)
  })
  it('提及按需推断，跳过歧义名称、双链和行内代码', async () => {
    const { store } = await fixture()
    const g = buildOrbitGraph(store.state)!
    const lazy = vi.spyOn(g, 'mentions')
    layerEdges(g, layers)
    expect(lazy).not.toHaveBeenCalled()
    expect(
      layerEdges(g, { ...layers, mentions: true })
        .filter((e) => e.quote)
        .map((e) => [e.a, e.b]),
    ).toEqual([
      [7, 9],
      [7, 1],
    ])
    expect(g.mentions()).toBe(g.mentions())
  })
  it('智能层级可被覆盖，超过八级仍保留完整大纲结构', async () => {
    const chain = Array.from({ length: 10 }, (_, i) => '  '.repeat(i) + '- 节点' + i).join('\n')
    for (const [n, limit] of [
      [1, 10],
      [6, 8],
      [103, 2],
    ]) {
      const adapter = new MemoryVaultAdapter({ files: { [file]: '# 样本\n' + (chain + '\n').repeat(n) } })
      const { store } = await fixture(adapter)
      const g = buildOrbitGraph(store.state)!
      expect(smartDepth(g)).toBe(limit)
      expect(project(g, globalScope, limit).shown.length).toBe(n * limit)
      expect(project(g, globalScope, 10).shown.length).toBe(n * 10)
    }
  })
})

describe('独立视口与导航历史', () => {
  it('位置用条目键恢复，适应排序变化、首次写入块 ID 和删除', () => {
    const snapshot = saveOrbit([{ key: 'w:abc' }, { key: 'b:old' }], {
      branch: 0,
      depth: 10,
      form: 11,
      views: {
        b0: { cam, depth: 10, offsets: { 0: [5, 1, 2], 1: [0, 2, 5] } },
        b1: { cam, offsets: {} },
      },
    })
    expect(snapshot.scope).toBe('bw:abc')
    const restored = restoreOrbit([{ key: 'b:different' }, { key: 'b:new', alias: 'w:abc' }], snapshot, 0, 3)
    expect(restored).toMatchObject({ center: 1, branch: 1, depth: 10, form: 11 })
    expect(restored.views).toEqual({ b1: { cam, depth: 10, offsets: { 1: [5, 1, 2] } } })
  })
  it('首次进入继承实际层数，已访问的分支和整篇各自恢复，包括全部展开', () => {
    expect(nextDepth(1, undefined, 0, 2)).toBe(2)
    expect(nextDepth(2, undefined, 3, 2)).toBe(3)
    expect(nextDepth(3, undefined, ALL_LEVELS, 2)).toBe(ALL_LEVELS)
    const nodes = [
      { key: 'b:land', parent: -1 },
      { key: 'b:port', parent: 0 },
      { key: 'b:north', parent: -1 },
    ]
    const views = {
      g: { cam, depth: 0, offsets: {} },
      b0: { cam, depth: 2, offsets: { 1: [1, 2, 3] as [number, number, number] } },
      b1: { cam: { ...cam, k: 3 }, depth: 1, offsets: {} },
      b2: { cam, depth: ALL_LEVELS, offsets: {} },
    }
    const stored = saveOrbit(nodes, { branch: 1, depth: 1, views })
    const state = restoreOrbit(nodes, sanitizeOrbitState(JSON.parse(JSON.stringify(stored)))!, 2, 3)
    expect(state).toMatchObject({ branch: 1, depth: 1, views })
    expect(nextDepth(0, state.views.b0, 1, 2)).toBe(2)
    expect(nextDepth(null, state.views.g, 2, 2)).toBe(0)
    expect(nextDepth(2, state.views.b2, 1, 2)).toBe(ALL_LEVELS)
    expect(nextDepth(1, state.views.b1, 2, 2)).toBe(1)
    const removed = restoreOrbit([nodes[0], nodes[2]], stored, 1, 3)
    expect(removed).toMatchObject({ branch: 0, depth: 2 })
    expect(removed.views.b0.offsets).toEqual({})
    expect(removed.views.b1.depth).toBe(ALL_LEVELS)
  })
  it.each([0, 1, 2, 3, 4])(
    '旧配色 %i 统一使用琉璃，保留 1.4.0 的局部相机、材质和正确的整篇视角',
    (palette) => {
      const saved = sanitizeOrbitState({
        scope: 'lb:port',
        depth: 2,
        palette,
        cross: false,
        form: 13,
        theme: 'dark',
        transparency: 36,
        poses: {
          g2: { cam, offsets: {} },
          g3: { cam: { ...cam, k: 5 }, offsets: {} },
          'lb:port': { cam, offsets: { 'b:port': [1, 2, 3] } },
        },
      })!
      const nodes = [{ key: 'b:port' }]
      const state = restoreOrbit(nodes, saved, 0, 5)
      expect(state).toMatchObject({ branch: 0, depth: 1, form: 13, theme: 'dark', transparency: 36 })
      expect(state.views.g.cam).toEqual(cam)
      expect(state.views.b0.offsets).toEqual({ 0: [1, 2, 3] })
      const snapshot = saveOrbit(nodes, state)
      expect(snapshot).not.toHaveProperty('palette')
      expect(snapshot).not.toHaveProperty('cross')
      expect(snapshot.scope).toBe('bb:port')
    },
  )
  it('没有旧偏好时从智能整篇开始，有活动条目也不切换范围', () => {
    expect(restoreOrbit([{ key: 'b:land' }], undefined, 0, 5)).toMatchObject({ branch: null, depth: 0 })
  })
  it('无效视口和过期字段不会传给画布', () => {
    const input = {
      scope: 'g2',
      depth: NaN,
      form: 9,
      theme: 'bad',
      mentions: 'true',
      poses: {
        g2: { cam, offsets: { 'w:ok': [4, 3, 0], 'w:bad': [4, Infinity, 0], 123: [1, 2, 3] } },
        g3: { cam: { ...cam, k: 0 }, offsets: {} },
      },
    }
    expect(sanitizeOrbitState(input)).toEqual({
      scope: 'g2',
      depth: 0,
      poses: { g2: { cam, offsets: { 'w:ok': [4, 3, 0] } } },
    })
    expect(normalizeOrbitViews({ [file]: null, bad: input })).toEqual({})
  })
  it('三视图前进后退和重新加载保存设置，不产生块 ID 或正文改动', async () => {
    const { store, adapter } = await fixture()
    store.setView('orbit')
    store.setOrbitView(file, {
      scope: 'g2',
      depth: 2,
      theme: 'dark',
      form: 11,
      poses: { g2: { cam, offsets: {} } },
    })
    store.setView('map')
    store.goBack()
    expect(store.state.view).toBe('orbit')
    store.goForward()
    expect(store.state.view).toBe('map')
    store.goBack()
    await store.save()
    store.dispose()
    const { store: next } = await fixture(adapter)
    expect(next.state.view).toBe('orbit')
    expect(next.state.ui.orbitViews?.[file]).toMatchObject({
      scope: 'g2',
      theme: 'dark',
      form: 11,
      poses: { g2: { cam } },
    })
    expect(next.state.ui.orbitViews?.[other]).toBeUndefined()
    expect(adapter.getFile(file)).toBe(markdown)
  })
})
