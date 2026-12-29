/**
 * LoreStore 行为测试（MemoryVaultAdapter，Node 环境）。
 * 覆盖：加载解析、编辑防抖落盘与自身写入不重载、结构编辑、拆分/合并/移动/删除、
 * 复制/剪切/粘贴/导入、标签/分类、关系 CRUD 与级联、块 ID 与元数据键、链接/反向链接、
 * 图片与 embed、撤销重做、折叠与导航折叠、UI 状态、标题模式、错误处理等。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLoreStore, LoreDataVersionError, normalizePluginData } from '../src/store/lore-store'
import { MemoryVaultAdapter } from '../src/store/memory-adapter'
import { DEFAULT_SETTINGS, type LoreSettings } from '../src/settings'
import { flattenAllRows, nodeUiKey } from '../src/core/tree'
import type { LoreNode, LorePluginData, LoreRelation } from '../src/core/types'

const DOC_A = '设定/甲设定集.md'
const DOC_B = '设定/乙.md'
const DOC_D = '设定/丁篇.md'
const NOTE = '人物/某角色.md'

const DOC_A_TEXT = [
  '# 甲设定集',
  '',
  '- 长明共和国',
  '  - 国家概括',
  '    - 核心区划',
  '  - 东部经济特区',
  '- 临江市',
  '- 【灵能】 ^lingneng',
  '- 引用 [[#^lingneng|灵能]]',
  '- 页链 [[某角色]]',
  '- ### 小节标题',
  '',
].join('\n')

const DOC_B_TEXT = ['# 乙篇', '- B1', '# 丙篇', '- C1', ''].join('\n')

const DOC_D_TEXT = ['# 丁篇', '', '- 带图 ![[pic.png]]', ''].join('\n')

const NOTE_TEXT = '# 某角色\n\n角色正文。\n'

function baseSettings(patch: Partial<LoreSettings> = {}): LoreSettings {
  return { ...DEFAULT_SETTINGS, ...patch }
}

function basePluginData(settingsPatch: Partial<LoreSettings> = {}): LorePluginData {
  return {
    version: 1,
    settings: baseSettings(settingsPatch),
    meta: {
      nodes: {
        [`${DOC_A}#lingneng`]: { tags: ['能力', '体系'], kind: 'power' },
      },
      tagMeta: {
        体系: { createdAt: 1000 },
        能力: 1001,
      },
      relations: [
        {
          id: 'rel_00000001',
          from: { kind: 'node', docPath: DOC_A, blockId: 'lingneng' },
          to: { kind: 'set', docPath: DOC_B },
          label: '控制',
          reverseLabel: '被控制',
          description: '国家层面的实际掌控者',
          createdAt: 2000,
        },
        {
          id: 'rel_00000002',
          from: { kind: 'set', docPath: DOC_A },
          to: { kind: 'note', path: NOTE },
          label: '关联',
          reverseLabel: '',
          description: '',
        },
      ],
      docs: {
        [DOC_A]: { titleMode: 'lone-h1' },
        [DOC_B]: { titleMode: 'none' },
      },
      orphans: { nodes: {}, relations: {}, docs: {} },
    },
    ui: {
      view: 'write',
      activeDocPath: DOC_A,
      activeBlockId: 'lingneng',
      activeWeakKey: null,
      scope: 'set',
      navFold: [DOC_B, `${DOC_A}#b:lingneng`],
      folded: { [DOC_A]: ['b:lingneng'], [DOC_B]: ['b:missing'] },
      widths: { nav: 260, detail: 360 },
      navClosed: true,
      detailClosed: false,
      treeDirection: 'double',
      treeEdgeStyle: 'curve',
      query: '临江',
      linksOpen: true,
      referenceTab: 'toc',
      positions: { [DOC_A]: { scrollTop: 120, anchorBlockId: 'lingneng' } },
      mapViews: { [DOC_A]: { zoom: 1.5, panX: 10, panY: -20 } },
      historyBack: [{ view: 'write', docPath: DOC_B, blockId: null, weakKey: null }],
      historyForward: [],
    },
  }
}

interface FixtureOptions {
  pluginData?: unknown
  settingsPatch?: Partial<LoreSettings>
  includeEmbed?: boolean
  emitEvents?: boolean
  files?: Record<string, string>
  binaryFiles?: Record<string, Uint8Array>
}

function createFixtureAdapter(options: FixtureOptions = {}): MemoryVaultAdapter {
  const files: Record<string, string> = {
    [DOC_A]: DOC_A_TEXT,
    [DOC_B]: DOC_B_TEXT,
    [NOTE]: NOTE_TEXT,
    ...(options.files ?? {}),
  }
  const binaryFiles: Record<string, Uint8Array> = { ...(options.binaryFiles ?? {}) }
  if (options.includeEmbed) {
    files[DOC_D] = DOC_D_TEXT
    binaryFiles['设定/附件/pic.png'] = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  }
  return new MemoryVaultAdapter({
    files,
    binaryFiles,
    pluginData: options.pluginData === undefined ? basePluginData(options.settingsPatch) : options.pluginData,
    emitEvents: options.emitEvents ?? true,
  })
}

function makeStore(
  adapter: MemoryVaultAdapter,
  extra: {
    settings?: LoreSettings
    now?: () => number
    random?: () => number
    embedResolver?: (target: string, docPath: string) => Promise<string | null>
  } = {}
) {
  return createLoreStore({
    adapter,
    settings: extra.settings ?? baseSettings(),
    now: extra.now,
    random: extra.random,
    embedResolver: extra.embedResolver,
  })
}

async function settle(ms = 0): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
  await Promise.resolve()
}

type Store = ReturnType<typeof createLoreStore>

function idxOf(store: Store, docPath: string) {
  return store.state.indexes[docPath]
}

function nodeByText(store: Store, docPath: string, text: string): LoreNode {
  const node = idxOf(store, docPath)?.live.find((item) => item.text === text || item.text.startsWith(text))
  if (!node) throw new Error(`节点未找到：${docPath} / ${text}`)
  return node
}

function childTexts(store: Store, docPath: string, uid: string | null): string[] {
  const index = idxOf(store, docPath)
  return (index?.children.get(uid) ?? []).map((item) => item.text || item.markdown)
}

/** 节点的持久折叠 UI 键（有块 ID 用 b:，否则弱键 w:）。 */
function uiKeyOf(store: Store, docPath: string, uid: string): string {
  const index = idxOf(store, docPath)
  for (const row of flattenAllRows(index)) {
    if (row.node.uid === uid) return nodeUiKey(row.node, row.pathIndex)
  }
  return ''
}

afterEach(() => {
  vi.useRealTimers()
})

/* ============================================================================
 * 加载与解析
 * ========================================================================== */

describe('LoreStore 加载与解析', () => {
  it('读取全部设定笔记并解析为文档 → 节点树，恢复 meta / UI / 搜索 / 反向链接 / 关系', async () => {
    const adapter = createFixtureAdapter({ includeEmbed: true })
    const store = makeStore(adapter)
    await store.load()

    expect(store.state.status).toBe('ready')
    expect(store.state.error).toBeNull()
    expect(store.state.warnings).toEqual([])
    expect(store.state.docs.map((doc) => doc.docPath).sort()).toEqual([DOC_A, DOC_D, DOC_B].sort())
    expect(store.state.docsByPath[DOC_A]).toBeTruthy()

    // 标题模式：甲 = lone-h1（首 H1 不入树）；乙 = none（两个 H1 均为根）
    const docA = store.state.docsByPath[DOC_A]
    expect(docA.title).toBe('甲设定集')
    expect(docA.titleSource).toBe('h1')
    expect(docA.titleLine).toBe('# 甲设定集')
    expect(docA.nodes.some((node) => node.blockType === 'heading' && node.rawLevel === 1)).toBe(false)
    const docB = store.state.docsByPath[DOC_B]
    expect(docB.title).toBe('乙')
    expect(docB.titleSource).toBe('filename')
    expect(docB.titleLine).toBeNull()
    expect(docB.stats.roots).toBe(2)
    expect(docB.stats.h1Count).toBe(2)
    expect(childTexts(store, DOC_B, idxOf(store, DOC_B).roots[0].uid)).toEqual(['B1'])
    expect(childTexts(store, DOC_B, idxOf(store, DOC_B).roots[1].uid)).toEqual(['C1'])

    // 甲：树结构、缩进、块 ID、列表内标题
    const changming = nodeByText(store, DOC_A, '长明共和国')
    expect(changming.blockType).toBe('bullet')
    expect(childTexts(store, DOC_A, changming.uid)).toEqual(['国家概括', '东部经济特区'])
    const gaikuo = nodeByText(store, DOC_A, '国家概括')
    expect(childTexts(store, DOC_A, gaikuo.uid)).toEqual(['核心区划'])
    const lingneng = nodeByText(store, DOC_A, '【灵能】')
    expect(lingneng.blockId).toBe('lingneng')
    expect(lingneng.uid).toBe('b:lingneng')
    expect(lingneng.markdown).toBe('【灵能】')
    expect(lingneng.tags).toEqual(['能力', '体系'])
    expect(lingneng).not.toHaveProperty('weight')
    expect(lingneng.kind).toBe('power')
    const sub = nodeByText(store, DOC_A, '小节标题')
    expect(sub.blockType).toBe('bullet')
    expect(sub.heading).toBe(3)

    // meta.docs 持久化；未知 titleMode 首次探测写入
    expect(store.state.meta.docs?.[DOC_A]?.titleMode).toBe('lone-h1')
    expect(store.state.meta.docs?.[DOC_B]?.titleMode).toBe('none')
    expect(store.state.meta.docs?.[DOC_D]?.titleMode).toBe('lone-h1')

    // 旧格式 tagMeta 数字条目升级
    expect(store.state.meta.tagMeta['能力']).toEqual({ createdAt: 1001 })
    expect(store.state.meta.tagMeta['体系']).toEqual({ createdAt: 1000 })

    // UI 恢复
    expect(store.state.activeDocPath).toBe(DOC_A)
    expect(store.state.activeUid).toBe('b:lingneng')
    expect(store.state.activeNode?.blockId).toBe('lingneng')
    expect(store.state.activeDoc?.docPath).toBe(DOC_A)
    expect(store.state.activePath.map((node) => node.uid)).toEqual(['b:lingneng'])
    expect(store.state.view).toBe('write')
    expect(store.state.scope).toBe('set')
    expect(store.state.foldedUids.has('b:lingneng')).toBe(true)
    expect(store.state.foldedByDoc[DOC_A].has('b:lingneng')).toBe(true)
    expect(store.state.ui.folded[DOC_B]).toBeUndefined() // 未命中的弱键被剔除
    expect(store.state.navFoldKeys.has(DOC_B)).toBe(true)
    expect(store.state.navFoldKeys.has(`${DOC_A}#b:lingneng`)).toBe(true)
    expect(store.state.ui.widths).toEqual({ nav: 260, detail: 360 })
    expect(store.state.ui.navClosed).toBe(true)
    expect(store.state.ui.treeDirection).toBe('double')
    expect(store.state.ui.treeEdgeStyle).toBe('curve')
    expect(store.state.ui.positions[DOC_A]?.scrollTop).toBe(120)
    expect(store.state.ui.mapViews[DOC_A]?.zoom).toBe(1.5)
    expect(store.state.ui.linksOpen).toBe(true)
    expect(store.state.ui.referenceTab).toBe('toc')
    expect(store.state.ui.historyBack).toHaveLength(1)

    // 搜索词恢复（来自 ui.query）
    expect(store.state.searchQuery).toBe('临江')
    expect(store.state.searchResult.hits.some((hit) => hit.node.text === '临江市')).toBe(true)

    // 反向链接：块引用 + 外部笔记页链
    const nodeBacklinks = store.state.backlinks.byNodeKey[`${DOC_A}#lingneng`] ?? []
    expect(nodeBacklinks).toHaveLength(1)
    expect(nodeBacklinks[0].kind).toBe('block')
    expect(nodeBacklinks[0].sourceText).toContain('引用')
    const noteBacklinks = store.state.backlinks.byNotePath[NOTE] ?? []
    expect(noteBacklinks).toHaveLength(1)
    expect(store.state.activeBacklinks).toHaveLength(1)
    expect(store.state.activeOutgoingLinks).toHaveLength(0)

    // 关系视图（出向在前；对端标题）
    expect(store.state.activeRelations).toHaveLength(1)
    expect(store.state.activeRelations[0].direction).toBe('out')
    expect(store.state.activeRelations[0].label).toBe('控制')
    expect(store.state.activeRelations[0].otherTitle).toBe('乙')
    expect(store.state.activeRelations[0].resolved).toBe(true)



    // 嵌入解析：node.html 已带 src
    const daiTu = nodeByText(store, DOC_D, '带图')
    expect(daiTu.html).toContain('src="app://local/')
    expect(store.resolveEmbed('pic.png', DOC_D)).toBe(adapter.getResourcePath('设定/附件/pic.png'))
    expect(store.resolveEmbed('unknown.png', DOC_D)).toBeNull()

    expect(adapter.saveCount).toBe(0) // load 不写 data.json（只有防抖保存）
    store.dispose()
  })

  it('支持注入 embedResolver 生成自定义资源 URL', async () => {
    const adapter = createFixtureAdapter({ includeEmbed: true })
    const store = makeStore(adapter, {
      embedResolver: async (target, docPath) =>
        target === 'pic.png' && docPath === DOC_D ? 'app://custom/pic.png' : null,
    })
    await store.load()
    const node = nodeByText(store, DOC_D, '带图')
    expect(node.html).toContain('src="app://custom/pic.png"')
    expect(store.resolveEmbed('pic.png', DOC_D)).toBe('app://custom/pic.png')
    store.dispose()
  })

  it('data.json version > 1：进入只读 error，不覆盖写入', async () => {
    const data = basePluginData() as unknown as Record<string, unknown>
    data.version = 2
    const adapter = createFixtureAdapter({ pluginData: data })
    const store = makeStore(adapter)
    await store.load()
    expect(store.state.status).toBe('error')
    expect(store.state.error).toContain('数据版本')
    expect(store.state.docs).toHaveLength(0)
    await store.save()
    expect(adapter.saveCount).toBe(0)
    expect(store.state.status).toBe('error')
    store.dispose()
  })

  it('未知 titleMode 首次以 auto 探测并写入 meta.docs；lone-h1 丢失 H1 时回退 none', async () => {
    const plugin = basePluginData()
    delete plugin.meta.docs?.[DOC_A]
    delete plugin.meta.docs?.[DOC_B]
    plugin.meta.docs!['设定/丙.md'] = { titleMode: 'lone-h1' }
    const adapter = createFixtureAdapter({
      pluginData: plugin,
      files: { '设定/丙.md': '- 没有标题行的列表\n- 第二项\n' },
    })
    const store = makeStore(adapter)
    await store.load()
    expect(store.state.meta.docs?.[DOC_A]?.titleMode).toBe('lone-h1')
    expect(store.state.meta.docs?.[DOC_B]?.titleMode).toBe('none')
    expect(store.state.meta.docs?.['设定/丙.md']?.titleMode).toBe('none')
    store.dispose()
  })

  it('normalizePluginData：非法条目丢弃并记录 warning；tagMeta 旧数字升级；空数据回落默认', () => {
    const raw = {
      version: 1,
      meta: {
        nodes: {
          'bad-key': { tags: ['x'] },
          [`${DOC_A}#abc`]: { tags: [' 标签 ', '标签', '  '], weight: 'core', kind: 'nope' },
          [`${DOC_A}#def`]: 'not-object',
        },
        tagMeta: { 旧标签: 123, 新标签: { weight: 'core', createdAt: 456 } },
        relations: [
          { id: 'rel_ok', from: { kind: 'set', docPath: DOC_A }, to: { kind: 'note', path: NOTE }, label: ' 关联 ' },
          { from: { kind: 'set', docPath: DOC_A }, to: { kind: 'set', docPath: DOC_B }, label: '缺 id' },
          { id: 'rel_bad_ep', from: { kind: 'note', path: '没有扩展名' }, to: { kind: 'set', docPath: DOC_B }, label: 'x' },
          { id: 'rel_dup', from: { kind: 'set', docPath: DOC_A }, to: { kind: 'set', docPath: DOC_B }, label: 'A' },
          { id: 'rel_dup', from: { kind: 'set', docPath: DOC_A }, to: { kind: 'set', docPath: DOC_B }, label: 'B' },
        ],
        docs: { [DOC_A]: { titleMode: 'none' }, [DOC_B]: { titleMode: 'bogus' } },
      },
      ui: {
        view: 'nope',
        navFold: ['ok.md', 'ok.md#b:abc', 'ok.md#x:bad', 123],
        folded: { [DOC_A]: ['b:abc', 'bad'], [DOC_B]: [], empty: [] },
        widths: { nav: 9999, list: 10, detail: 300 },
        historyBack: Array.from({ length: 60 }, (_, i) => ({
          view: 'write',
          docPath: `d${i}.md`,
          blockId: null,
          weakKey: null,
        })),
      },
    }
    const { data, warnings } = normalizePluginData(raw, baseSettings())
    expect(warnings.length).toBeGreaterThan(0)
    expect(data.version).toBe(1)
    expect(data.meta.nodes[`${DOC_A}#abc`]).toEqual({ tags: ['标签'], kind: null })
    expect(data.meta.nodes['bad-key']).toBeUndefined()
    expect(data.meta.nodes[`${DOC_A}#def`]).toBeUndefined()
    expect(data.meta.tagMeta['旧标签']).toEqual({ createdAt: 123 })
    expect(data.meta.tagMeta['新标签']).toEqual({ createdAt: 456 })
    expect(data.meta.relations).toHaveLength(3)
    expect(data.meta.relations[0].label).toBe('关联')
    const dupIds = data.meta.relations.map((relation) => relation.id)
    expect(new Set(dupIds).size).toBe(3)
    expect(data.meta.docs).toEqual({ [DOC_A]: { titleMode: 'none' } })
    expect(data.ui.view).toBe('write')
    expect(data.ui.navFold).toEqual(['ok.md', 'ok.md#b:abc'])
    expect(data.ui.folded).toEqual({ [DOC_A]: ['b:abc'], [DOC_B]: [] })
    expect(data.ui.widths).toEqual({ nav: 360, detail: 300 })
    expect(data.ui.historyBack).toHaveLength(50)
    expect(data.ui.historyBack[0].docPath).toBe('d10.md')

    // 旧版数据兼容：view='detail' 回退到默认视图，遗留 list 宽度 / listClosed 被忽略
    const legacy = normalizePluginData(
      {
        version: 1,
        settings: { defaultView: 'detail' },
        ui: {
          view: 'detail',
          widths: { nav: 240, list: 300, detail: 360 },
          listClosed: true,
        },
      },
      baseSettings()
    ).data
    expect(legacy.settings.defaultView).toBe('write')
    expect(legacy.ui.view).toBe('write')
    expect(legacy.ui.widths).toEqual({ nav: 240, detail: 360 })
    expect('listClosed' in legacy.ui).toBe(false)

    const fresh = normalizePluginData(null, baseSettings({ settingsFolder: '设定' }))
    expect(fresh.data.version).toBe(1)
    expect(fresh.data.settings.settingsFolder).toBe('设定')
    expect(fresh.data.ui.view).toBe('write')
    expect(() => normalizePluginData({ version: 5 }, baseSettings())).toThrow(LoreDataVersionError)
  })
})

/* ============================================================================
 * 编辑保存 / 防抖 / 自身写入 / 历史
 * ========================================================================== */

describe('LoreStore 编辑、防抖写回与历史', () => {
  it('350ms 防抖合并写回；首次写入前备份原文；自身写入 modify 回声不触发重载', async () => {
    vi.useFakeTimers()
    const adapter = createFixtureAdapter()
    const store = makeStore(adapter)
    await store.load()
    const target = nodeByText(store, DOC_A, '临江市')
    const writesBefore = adapter.writes.length

    expect(store.updateNodeMarkdown(DOC_A, target.uid, '临江市（改）')).toBe(true)
    expect(store.updateNodeMarkdown(DOC_A, target.uid, '临江市（再改）')).toBe(true)
    expect(store.state.pendingWriteCount).toBeGreaterThan(0)
    expect(adapter.getFile(DOC_A)).toBe(DOC_A_TEXT) // 尚未落盘

    await vi.advanceTimersByTimeAsync(100)
    expect(adapter.getFile(DOC_A)).toBe(DOC_A_TEXT)
    await vi.advanceTimersByTimeAsync(300)
    // 防抖窗口内两次输入合并为一次写入
    const processWrites = adapter.writes.slice(writesBefore).filter((entry) => entry.op === 'process')
    expect(processWrites).toHaveLength(1)
    expect(adapter.getFile(DOC_A)).toContain('临江市（再改）')
    expect(adapter.getFile(DOC_A)).not.toContain('临江市（改）')
    // 首次写入前备份原文
    expect(adapter.backups).toHaveLength(1)
    expect(adapter.backups[0].text).toBe(DOC_A_TEXT)
    expect(adapter.backups[0].sourcePath).toBe(DOC_A)
    expect(adapter.backups[0].label).toBe('first-write')

    // 自身写入回声（process 内部触发 modify）已被忽略：文档对象未重载，历史保留
    expect(store.state.conflict).toBeNull()
    expect(store.state.canUndo).toBe(true)
    expect(nodeByText(store, DOC_A, '临江市（再改）').uid).toBe(target.uid)
    expect(store.state.saveError).toBeNull()
    // 文档 source 已更新
    const doc = store.state.docsByPath[DOC_A]
    expect(doc.source.text).toBe(adapter.getFile(DOC_A))
    expect(doc.source.hash).toBeTruthy()

    // 第二次写入不再备份
    expect(store.updateNodeMarkdown(DOC_A, target.uid, '临江市（三改）')).toBe(true)
    await vi.advanceTimersByTimeAsync(360)
    expect(adapter.backups).toHaveLength(1)
    expect(adapter.getFile(DOC_A)).toContain('临江市（三改）')
    store.dispose()
  })

  it('文本输入 1.2 秒内合并为一步；结构操作单独成步；undo/redo 恢复；历史上限生效', async () => {
    let clock = 10_000
    const adapter = createFixtureAdapter({ settingsPatch: { historyLimit: 10 } })
    const store = makeStore(adapter, { now: () => clock })
    await store.load()
    const target = nodeByText(store, DOC_A, '临江市')

    store.updateNodeMarkdown(DOC_A, target.uid, '临江市 1')
    clock += 200
    store.updateNodeMarkdown(DOC_A, target.uid, '临江市 2')
    clock += 200
    store.updateNodeMarkdown(DOC_A, target.uid, '临江市 3')
    expect(store.state.historyDepth.undo).toBe(1)

    clock += 2000
    store.updateNodeMarkdown(DOC_A, target.uid, '临江市 4')
    expect(store.state.historyDepth.undo).toBe(2)

    // 显式 group:null 独立成步
    store.updateNodeMarkdown(DOC_A, target.uid, '临江市 5', { group: null })
    expect(store.state.historyDepth.undo).toBe(3)

    // 结构操作单独成步
    const newUid = store.addSibling(DOC_A, target.uid, 'after', '新增行')
    expect(newUid).toBeTruthy()
    expect(store.state.historyDepth.undo).toBe(4)
    expect(nodeByText(store, DOC_A, '新增行')).toBeTruthy()

    await store.undo(DOC_A)
    expect(idxOf(store, DOC_A).live.some((node) => node.text === '新增行')).toBe(false)
    expect(nodeByText(store, DOC_A, '临江市').markdown).toBe('临江市 5')

    await store.undo(DOC_A)
    expect(nodeByText(store, DOC_A, '临江市').markdown).toBe('临江市 4')
    // 1、2、3 在同一合并组内（1.2s 窗口）：快照为原始文本；S3 为输入 3 后的状态
    await store.undo(DOC_A)
    expect(nodeByText(store, DOC_A, '临江市').markdown).toBe('临江市 3')
    await store.undo(DOC_A)
    expect(nodeByText(store, DOC_A, '临江市').markdown).toBe('临江市')
    expect(await store.undo(DOC_A)).toBe(false)

    await store.redo(DOC_A)
    expect(nodeByText(store, DOC_A, '临江市').markdown).toBe('临江市 3')
    await store.redo(DOC_A)
    expect(nodeByText(store, DOC_A, '临江市').markdown).toBe('临江市 4')
    await store.redo(DOC_A)
    expect(nodeByText(store, DOC_A, '临江市').markdown).toBe('临江市 5')
    await store.redo(DOC_A)
    expect(nodeByText(store, DOC_A, '临江市').markdown).toBe('临江市 5')
    expect(nodeByText(store, DOC_A, '新增行')).toBeTruthy()
    expect(store.state.canRedo).toBe(false)
    await store.redo(DOC_A)
    expect(store.state.canRedo).toBe(false)

    // 历史上限（historyLimit=10）
    for (let i = 0; i < 14; i += 1) {
      store.addSibling(DOC_A, target.uid, 'after', `批量 ${i}`)
    }
    expect(store.state.historyDepth.undo).toBeLessThanOrEqual(10)
    await store.save()
    expect(adapter.getFile(DOC_A)).toContain('批量 13')
    store.dispose()
  })

  it('undo 保留块 ID：元数据动作先 ensureBlockId 落盘再压快照；tagMeta 不随文档 undo 回滚', async () => {
    const adapter = createFixtureAdapter()
    const store = makeStore(adapter)
    await store.load()
    const target = nodeByText(store, DOC_A, '长明共和国')
    expect(target.blockId).toBeNull()

    // 已有块 ID 的节点直接复用，不追加第二个 ID
    const lingneng = nodeByText(store, DOC_A, '【灵能】')
    expect(await store.setNodeTags(DOC_A, lingneng.uid, ['灵能', '体系'])).toBe(true)
    expect(adapter.getFile(DOC_A)).toContain('【灵能】 ^lingneng')
    expect(adapter.getFile(DOC_A)).not.toContain('lingneng ^')
    expect(store.state.meta.nodes[`${DOC_A}#lingneng`]?.tags).toEqual(['灵能', '体系'])

    // 无块 ID 节点：生成 rl-xxxxxx 并追加到行尾，其它行不变
    expect(await store.setNodeTags(DOC_A, target.uid, ['国家', ' 国家 ', '  核心势力  '])).toBe(true)
    const id = store.getNode(DOC_A, target.uid)?.blockId
    expect(id).toMatch(/^rl-[0-9a-z]{6}$/)
    const diskAfter = adapter.getFile(DOC_A) as string
    expect(diskAfter).toContain(`- 长明共和国 ^${id}`)
    const originalLines = DOC_A_TEXT.split('\n')
    const changedLines = diskAfter.split('\n')
    expect(changedLines.filter((line, index) => line !== originalLines[index])).toEqual([
      `- 长明共和国 ^${id}`,
    ])
    expect(store.state.meta.nodes[`${DOC_A}#${id}`]).toEqual({ tags: ['国家', '核心势力'] })
    expect(store.getNode(DOC_A, target.uid)?.tags).toEqual(['国家', '核心势力'])
    expect(store.state.meta.tagMeta['国家']).toEqual({ createdAt: expect.any(Number) })
    const createdAt = store.state.meta.tagMeta['核心势力']
    expect(await store.createTag('#核心势力')).toBe(false)
    expect(store.state.meta.tagMeta['核心势力']).toEqual(createdAt)
    expect(await store.createTag('地区')).toBe(true)

    // undo：标签回退，但块 ID 保留（节点与磁盘）
    expect(await store.undo(DOC_A)).toBe(true)
    const afterUndo = store.getNode(DOC_A, target.uid)
    expect(afterUndo?.blockId).toBe(id)
    expect(afterUndo?.tags).toEqual([])
    expect(store.state.meta.nodes[`${DOC_A}#${id}`]).toBeUndefined()
    expect(store.state.meta.tagMeta['核心势力']).toEqual({ createdAt: expect.any(Number) }) // tagMeta 不回滚
    expect(store.state.meta.tagMeta['国家']).toEqual({ createdAt: expect.any(Number) })
    await store.save()
    expect(adapter.getFile(DOC_A)).toContain(`- 长明共和国 ^${id}`)

    // redo 恢复标签
    expect(await store.redo(DOC_A)).toBe(true)
    expect(store.getNode(DOC_A, target.uid)?.tags).toEqual(['国家', '核心势力'])

    // 移除全部标签：不删除块 ID
    expect(await store.setNodeTags(DOC_A, target.uid, [])).toBe(true)
    expect(store.getNode(DOC_A, target.uid)?.blockId).toBe(id)
    expect(store.state.meta.nodes[`${DOC_A}#${id}`]).toBeUndefined()
    expect(store.getNode(DOC_A, target.uid)?.tags).toEqual([])
    store.dispose()
  })

  it('更新标签后立即刷新筛选，移除最后一个绑定后仍可复用，重载后保留', async () => {
    const adapter = createFixtureAdapter()
    const store = makeStore(adapter)
    await store.load()
    const target = nodeByText(store, DOC_A, '【灵能】')
    store.setSearchQuery('#术法')
    expect(store.state.searchResult.hits).toHaveLength(0)
    expect(await store.setNodeTags(DOC_A, target.uid, ['#术法', '术法', '__proto__'])).toBe(true)
    expect(store.state.searchResult.hits.map(hit => hit.node.uid)).toEqual([target.uid])
    expect(await store.setNodeTags(DOC_A, target.uid, [])).toBe(true)
    expect(store.state.searchResult.hits).toHaveLength(0)
    await store.save()
    const next = makeStore(adapter)
    await next.load()
    expect(next.state.meta.tagMeta['术法']).toEqual({ createdAt: expect.any(Number) })
    expect(Object.hasOwn(next.state.meta.tagMeta, '__proto__')).toBe(true)
    expect(next.getNode(DOC_A, target.uid)?.tags).toEqual([])
  })

  it('分类覆盖与图片 UI', async () => {
    const adapter = createFixtureAdapter({ includeEmbed: true })
    const store = makeStore(adapter)
    await store.load()
    const lingneng = nodeByText(store, DOC_A, '【灵能】')

    // 分类覆盖
    expect(await store.setNodeKind(DOC_A, lingneng.uid, 'faction')).toBe(true)
    expect(store.getNode(DOC_A, lingneng.uid)?.kind).toBe('faction')
    expect(await store.setNodeKind(DOC_A, lingneng.uid, 'not-a-kind' as never)).toBe(false)
    expect(await store.setNodeKind(DOC_A, lingneng.uid, null)).toBe(true)
    expect(store.getNode(DOC_A, lingneng.uid)?.kind).toBeNull()

    // 图片 UI 只写 meta，不改 Markdown
    const daiTu = nodeByText(store, DOC_D, '带图')
    const beforeMarkdown = daiTu.markdown
    expect(await store.setNodeImageUi(DOC_D, daiTu.uid, 'pic.png', { hidden: true, width: 300 })).toBe(true)
    const imageId = store.getNode(DOC_D, daiTu.uid)?.blockId
    expect(imageId).toMatch(/^rl-/)
    expect(store.state.meta.nodes[`${DOC_D}#${imageId}`]?.imageUi).toEqual({
      'pic.png': { hidden: true, width: 300 },
    })
    // 仅追加块 ID，不改正文写法
    const afterUi = store.getNode(DOC_D, daiTu.uid)?.markdown
    expect(afterUi).toContain('带图 ![[pic.png]]')
    expect(beforeMarkdown).toContain('带图 ![[pic.png]]')
    expect(await store.setNodeImageUi(DOC_D, daiTu.uid, 'pic.png', null)).toBe(true)
    expect(store.state.meta.nodes[`${DOC_D}#${imageId}`]?.imageUi).toBeUndefined()
    expect(await store.setNodeImageUi(DOC_D, daiTu.uid, 'other.png', { hidden: false })).toBe(false)
    store.dispose()
  })
})

/* ============================================================================
 * 结构编辑
 * ========================================================================== */

describe('LoreStore 结构编辑', () => {
  async function loaded() {
    const adapter = createFixtureAdapter({
      files: { '设定/图.md': '![a](https://example.com/a.png)\n' },
    })
    const store = makeStore(adapter)
    await store.load()
    return { adapter, store }
  }

  it('新建同级 / 子级 / 根节点遵循可表达树落点（含根 heading 的文档追加到末尾子树）', async () => {
    const { adapter, store } = await loaded()
    const docB = DOC_B
    const [rootYi, rootBing] = idxOf(store, docB).roots
    expect(rootYi.text).toBe('乙篇')
    expect(rootBing.text).toBe('丙篇')

    // addRoot：末尾是根 heading → 落入最后一个根 heading 的末尾子树
    const added = store.addRoot(docB, '新根条目')
    expect(added).toBeTruthy()
    expect(store.getNode(docB, added as string)?.parentId).toBe(rootBing.uid)
    expect(childTexts(store, docB, rootBing.uid)).toEqual(['C1', '新根条目'])

    // addChild 沿最后 heading 子链下钻
    const child = store.addChild(docB, rootBing.uid, '子条目')
    expect(child).toBeTruthy()
    expect(store.getNode(docB, child as string)?.parentId).toBe(rootBing.uid)

    // addSibling before / after
    const before = store.addSibling(docB, rootYi.uid, 'before', '前一条目')
    expect(before).toBeTruthy()
    expect(store.getNode(docB, before as string)?.parentId).toBeNull()
    expect(idxOf(store, docB).roots.map((node) => node.text)).toEqual(['前一条目', '乙篇', '丙篇'])

    const after = store.addSibling(docB, rootYi.uid, 'after', '乙后')
    expect(after).toBeTruthy()
    // 目标是 heading → after 改为首个子节点（新节点为 bullet）
    expect(store.getNode(docB, after as string)?.parentId).toBe(rootYi.uid)
    expect(childTexts(store, docB, rootYi.uid)).toEqual(['乙后', 'B1'])

    // 在根 heading 之后新建同级 heading 2 会破坏 I3（后一个 level 更大）→ 拒绝
    const h2 = store.addNode(docB, {
      targetUid: rootBing.uid,
      placement: 'after',
      blockType: 'heading',
      heading: 2,
      markdown: '二级标题',
    })
    expect(h2).toBeNull()

    // 在 乙篇（level 1）下新建 heading 2 合法
    const h2Inside = store.addNode(docB, { parentUid: rootYi.uid, blockType: 'heading', heading: 2, markdown: '二级标题' })
    expect(h2Inside).toBeTruthy()
    expect(store.getNode(docB, h2Inside as string)?.rawLevel).toBe(2)

    // addNode 空正文 → empty
    const emptyId = store.addRoot(DOC_A, '')
    expect(store.getNode(DOC_A, emptyId as string)?.blockType).toBe('empty')

    // 落盘后重解析与原树等价
    await store.save()
    const diskB = adapter.getFile(docB) as string
    expect(diskB).toContain('新根条目')
    const reloaded = makeStore(adapter)
    await reloaded.load()
    const shapeOf = (target: Store) =>
      flattenAllRows(idxOf(target, docB)).map((row) => {
        const parent = row.node.parentId ? target.getNode(docB, row.node.parentId) : null
        return `${parent ? parent.text : 'ROOT'}>${row.node.text}`
      })
    expect(shapeOf(reloaded)).toEqual(shapeOf(store))
    store.dispose()
    reloaded.dispose()
  })

  it('splitNode：bullet 拆为同级兄弟；heading 拆为首个子节点；image 拒绝；空串转 empty', async () => {
    const { store } = await loaded()
    const linjiang = nodeByText(store, DOC_A, '临江市')
    const newUid = store.splitNode(DOC_A, linjiang.uid, '临江', '市拆分')
    expect(newUid).toBeTruthy()
    expect(nodeByText(store, DOC_A, '临江').markdown).toBe('临江')
    const split = store.getNode(DOC_A, newUid as string)
    expect(split?.markdown).toBe('市拆分')
    expect(split?.parentId).toBe(linjiang.parentId)
    expect(split?.blockId).toBeNull()
    expect(split?.heading).toBe(0)

    // 原节点保留块 ID；afterMarkdown 为空 → 新节点 empty
    const lingneng = nodeByText(store, DOC_A, '【灵能】')
    const afterLingneng = store.splitNode(DOC_A, lingneng.uid, '【灵能】', '')
    expect(afterLingneng).toBeTruthy()
    expect(store.getNode(DOC_A, lingneng.uid)?.blockId).toBe('lingneng')
    expect(store.getNode(DOC_A, afterLingneng as string)?.blockType).toBe('empty')

    // heading 拆分：新节点成为首个子节点
    store.selectDocument(DOC_B)
    const yi = idxOf(store, DOC_B).roots[0]
    const childUid = store.splitNode(DOC_B, yi.uid, '乙篇', '内容')
    expect(childUid).toBeTruthy()
    expect(store.getNode(DOC_B, childUid as string)?.parentId).toBe(yi.uid)
    expect(childTexts(store, DOC_B, yi.uid)).toEqual(['内容', 'B1'])

    // image 不可拆分（独立图片行解析为 image 根节点）
    const imgNode = idxOf(store, '设定/图.md').roots[0]
    expect(imgNode.blockType).toBe('image')
    expect(store.splitNode('设定/图.md', imgNode.uid, 'a', 'b')).toBeNull()

    // afterMarkdown 以 `# ` 开头（会被重解析为标题前缀）→ 拒绝且不修改
    const sub = nodeByText(store, DOC_A, '小节标题')
    const beforeMarkdown = sub.markdown
    expect(store.splitNode(DOC_A, sub.uid, beforeMarkdown, '# 会被当成标题')).toBeNull()
    expect(store.getNode(DOC_A, sub.uid)?.markdown).toBe(beforeMarkdown)
    store.dispose()
  })

  it('updateNodeMarkdown 按 I6 归一/拒绝（empty↔bullet、quote）', async () => {
    const { store } = await loaded()
    const linjiang = nodeByText(store, DOC_A, '临江市')
    // 清空 bullet → empty
    expect(store.updateNodeMarkdown(DOC_A, linjiang.uid, '   ')).toBe(true)
    expect(store.getNode(DOC_A, linjiang.uid)?.blockType).toBe('empty')
    // empty 写回文本 → bullet
    expect(store.updateNodeMarkdown(DOC_A, linjiang.uid, '重新有内容')).toBe(true)
    expect(store.getNode(DOC_A, linjiang.uid)?.blockType).toBe('bullet')
    // bullet 且 heading=0 禁止 `# ` 开头
    expect(store.updateNodeMarkdown(DOC_A, linjiang.uid, '# 不行')).toBe(false)
    expect(store.getNode(DOC_A, linjiang.uid)?.markdown).toBe('重新有内容')
    // 末尾块 ID 语法禁止写入正文
    expect(store.updateNodeMarkdown(DOC_A, linjiang.uid, '正文 ^fakeid')).toBe(false)
    expect(store.getNode(DOC_A, linjiang.uid)?.markdown).toBe('重新有内容')
    // 无变化返回 true 且不压历史
    const depthBefore = store.state.historyDepth.undo
    expect(store.updateNodeMarkdown(DOC_A, linjiang.uid, '重新有内容')).toBe(true)
    expect(store.state.historyDepth.undo).toBe(depthBefore)

    // quote：行 trim/去空行；清空后保留引用类型
    const quoteAdapter = createFixtureAdapter({
      files: { '设定/含引用.md': '# 含引用\n\n> 第一行\n> 第二行\n\n- 列表项\n' },
    })
    const store2 = makeStore(quoteAdapter)
    await store2.load()
    const quote = idxOf(store2, '设定/含引用.md').roots[0]
    expect(quote.blockType).toBe('quote')
    expect(quote.markdown).toBe('第一行\n第二行')
    expect(store2.updateNodeMarkdown('设定/含引用.md', quote.uid, '  第一行  \n\n  第二行 ')).toBe(true)
    expect(store2.getNode('设定/含引用.md', quote.uid)?.markdown).toBe('第一行\n第二行')
    expect(store2.updateNodeMarkdown('设定/含引用.md', quote.uid, '   ')).toBe(true)
    expect(store2.getNode('设定/含引用.md', quote.uid)).toMatchObject({ blockType: 'quote', markdown: '' })
    store.dispose()
    store2.dispose()
  })

  it('删到最后一个字可停留为空，保存重开后标题层级、引用、文本和 ID 都能恢复并续写', async () => {
    const adapter = createFixtureAdapter({ files: {
      [DOC_B]: '# 以 ^head\r\n- 子项\r\n## 次 ^sub\r\n> 以 ^q\r\n以 ^t\r\n- 以 ^b\r\n',
    } })
    const s = makeStore(adapter)
    await s.load()
    const ids = ['head', 'sub', 'q', 't', 'b']
    for (const id of ids) expect(s.updateNodeMarkdown(DOC_B, 'b:' + id, '')).toBe(true)
    await s.save()
    s.dispose()
    const reopened = makeStore(adapter)
    await reopened.load()
    const nodes = idxOf(reopened, DOC_B).live
    expect(nodes.map(n => [n.blockType, n.markdown, n.parentId])).toEqual([
      ['heading', '', null], ['bullet', '子项', 'b:head'], ['heading', '', 'b:head'],
      ['quote', '', 'b:sub'], ['text', '', 'b:sub'], ['empty', '', 'b:sub'],
    ])
    for (const id of ids) expect(reopened.updateNodeMarkdown(DOC_B, 'b:' + id, '改')).toBe(true)
    expect(reopened.updateNodeMarkdown(DOC_B, 'b:t', '- 不可改为列表')).toBe(false)
    await reopened.save()
    expect(adapter.getFile(DOC_B)).toBe('# 改 ^head\r\n- 子项\r\n## 改 ^sub\r\n> 改 ^q\r\n改 ^t\r\n- 改 ^b\r\n')
    expect(reopened.deleteNode(DOC_B, 'b:head')).toBe(true)
    expect(idxOf(reopened, DOC_B).live).toHaveLength(0)
    expect(await reopened.undo(DOC_B)).toBe(true)
    expect(idxOf(reopened, DOC_B).live).toHaveLength(6)
    reopened.dispose()
  })

  it('批注单独保存、撤销并重开，保留正文、块 ID 和子级，不把软换行当作批注', async () => {
    const adapter = createFixtureAdapter({ files: {
      [DOC_B]: '# 角色 ^role\n- 原文<br>续行 ^body\n  - 子项\n> 引文 ^q\n文本 ^t\n- ^blank',
    } })
    const s = makeStore(adapter)
    await s.load()
    const note = '以所需势力划分\n- <标签> & </small> ^abc'
    const ids = ['role', 'body', 'q', 't', 'blank']
    for (const id of ids) expect(s.updateNodeAnnotation(DOC_B, 'b:' + id, note)).toBe(true)
    expect(await s.undo(DOC_B)).toBe(true)
    expect(s.getNode(DOC_B, 'b:blank')?.annotation).toBeUndefined()
    expect(await s.redo(DOC_B)).toBe(true)
    await s.save()
    expect(adapter.getFile(DOC_B)?.split('\n')).toHaveLength(6)
    s.dispose()
    const reopened = makeStore(adapter)
    await reopened.load()
    expect(idxOf(reopened, DOC_B).live).toHaveLength(6)
    for (const id of ids) expect(reopened.getNode(DOC_B, 'b:' + id)?.annotation).toBe(note)
    expect(reopened.getNode(DOC_B, 'b:body')?.markdown).toBe('原文<br>续行')
    expect(nodeByText(reopened, DOC_B, '子项').parentId).toBe('b:body')
    expect(reopened.getNode(DOC_B, 'b:blank')?.blockType).toBe('empty')
    for (const id of ids) expect(reopened.updateNodeAnnotation(DOC_B, 'b:' + id, '')).toBe(true)
    await reopened.save()
    expect(adapter.getFile(DOC_B)).toBe('# 角色 ^role\n- 原文<br>续行 ^body\n  - 子项\n> 引文 ^q\n文本 ^t\n- ^blank')
    reopened.dispose()
  })

  it('批注可搜索、可复制，拆分保留在原节点，合并保留双方批注', async () => {
    const { store } = await loaded()
    const uid = nodeByText(store, DOC_A, '临江市').uid
    store.updateNodeAnnotation(DOC_A, uid, '角色分组')
    store.setSearchQuery('临江 角色分组')
    expect(store.state.searchResult.hitIds[DOC_A]?.has(uid)).toBe(true)
    store.clearSearch()
    store.copySubtree(DOC_A, uid)
    const [copy] = store.pasteClipboard(DOC_A, uid, 'after')
    expect(store.getNode(DOC_A, copy)?.annotation).toBe('角色分组')
    const next = store.splitNode(DOC_A, copy, '临江', '市')!
    expect(store.getNode(DOC_A, next)?.annotation).toBeUndefined()
    store.updateNodeAnnotation(DOC_A, next, '按势力划分')
    expect(store.mergeNodeWithPrevious(DOC_A, next)).toBe(true)
    expect(store.getNode(DOC_A, copy)).toMatchObject({ markdown: '临江市', annotation: '角色分组\n按势力划分' })
    store.dispose()
  })

  it('视图和跨笔记导航遇到未提交输入时保持当前位置，解除守卫后可切换', async () => {
    const { store } = await loaded()
    store.setView('map')
    const guard = vi.fn(() => false)
    const remove = store.beforeNavigate(guard)
    store.setView('write')
    store.selectDocument(DOC_B)
    store.selectNode(DOC_B, null)
    store.goBack()
    expect(guard).toHaveBeenCalledTimes(4)
    expect(store.state.view).toBe('map')
    expect(store.state.activeDocPath).toBe(DOC_A)
    remove()
    store.setView('write')
    expect(store.state.view).toBe('write')
    store.dispose()
  })

  it('相邻引用在保存、重开、再次编辑时保持独立的块 ID、批注和行号', async () => {
    const before = '> 北岸<br><small data-rl-note>水路</small> ^head\r\n- 隔 ^mid\r\n> 南岸<br><small data-rl-note>陆路</small> ^end\r\n'
    const adapter = createFixtureAdapter({ files: { [DOC_A]: before } })
    const store = makeStore(adapter)
    await store.load()
    expect(store.deleteNode(DOC_A, 'b:mid')).toBe(true)
    await store.save()
    expect(adapter.getFile(DOC_A)).toBe(before.replace('- 隔 ^mid', ''))
    expect(store.getNode(DOC_A, 'b:end')?.source).toMatchObject({ lineStart: 2, blankBefore: 1, dirty: false })
    store.dispose()
    const reopened = makeStore(adapter)
    await reopened.load()
    expect(reopened.getNode(DOC_A, 'b:head')).toMatchObject({ markdown: '北岸', annotation: '水路' })
    expect(reopened.getNode(DOC_A, 'b:end')).toMatchObject({ markdown: '南岸', annotation: '陆路' })
    reopened.updateNodeMarkdown(DOC_A, 'b:head', '新北岸')
    await reopened.save()
    expect(adapter.getFile(DOC_A)).toBe(before.replace('- 隔 ^mid', '').replace('北岸', '新北岸'))
    reopened.dispose()
  })

  it('合并保留子树层级，确认前不改块引用，迁移、恢复与重做各为一步', async () => {
    const before = '- 甲 ^left\n  - 灯塔 ^lamp\n- 乙 ^right\n  - 集市 ^market\n- [[#^right|原名]] [[#^right]] ![[#^right]] \\[[#^right]] ^ref'
    const adapter = createFixtureAdapter({ files: { [DOC_A]: before } })
    const store = makeStore(adapter)
    await store.load()
    expect(store.blockReferences(DOC_A, new Set(['right']))).toHaveLength(3)
    expect(store.mergeNodes(DOC_A, 'b:right', 'b:left', '甲乙')).toBe(false)
    expect(store.state.historyDepth.undo).toBe(0)
    expect(store.mergeNodes(DOC_A, 'b:right', 'b:left', '甲乙', true)).toBe(true)
    expect(childTexts(store, DOC_A, 'b:left')).toEqual(['灯塔', '集市'])
    expect(store.getNode(DOC_A, 'b:ref')?.markdown).toBe('[[#^left|原名]] [[#^left]] ![[#^left]] \\[[#^right]]')
    await store.save()
    expect(await store.undo(DOC_A)).toBe(true)
    await store.save()
    expect(adapter.getFile(DOC_A)).toBe(before)
    expect(await store.redo(DOC_A)).toBe(true)
    expect(store.getNode(DOC_A, 'b:market')?.parentId).toBe('b:left')
    store.dispose()
  })

  it('其他文档仍在引用待合并的块时，不允许丢弃其 ID，也不改写其他文档', async () => {
    const link = '- [[甲设定集#^right|乙]]'
    const adapter = createFixtureAdapter({ files: { [DOC_A]: '- 甲 ^left\n- 乙 ^right', [DOC_B]: link } })
    const store = makeStore(adapter)
    await store.load()
    expect(store.mergeNodes(DOC_A, 'b:right', 'b:left', '甲乙', true)).toBe(false)
    expect(store.getNode(DOC_A, 'b:right')?.markdown).toBe('乙')
    await store.save()
    expect(adapter.getFile(DOC_B)).toBe(link)
    store.dispose()
  })

  it('上一行无块 ID 时原样接收被合并节点的块 ID、标签与引用', async () => {
    const adapter = createFixtureAdapter({ files: { [DOC_A]: '- 甲\n- 乙 ^right\n- [[#^right]] ^ref' } })
    const store = makeStore(adapter)
    await store.load()
    const uid = nodeByText(store, DOC_A, '甲').uid
    await store.setNodeTags(DOC_A, 'b:right', ['城市'])
    expect(store.mergeNodeWithPrevious(DOC_A, 'b:right')).toBe(true)
    expect(store.getNode(DOC_A, uid)).toMatchObject({ blockId: 'right', tags: ['城市'] })
    await store.save()
    expect(adapter.getFile(DOC_A)).toBe('- 甲乙 ^right\n- [[#^right]] ^ref')
    store.dispose()
  })

  it('空行粘贴复用首行身份，保留层级与批注，撤销可完整复原', async () => {
    const adapter = createFixtureAdapter({ files: { [DOC_A]: '- ^row\n- 末' } })
    const store = makeStore(adapter)
    await store.load()
    store.updateNodeAnnotation(DOC_A, 'b:row', '注释')
    const ids = store.pastePlainText(DOC_A, 'b:row', 'after', '- 市集\n  - 灯火\n- 码头')
    expect(ids[0]).toBe('b:row')
    expect(store.getNode(DOC_A, ids[0])).toMatchObject({ blockId: 'row', markdown: '市集', annotation: '注释' })
    expect(childTexts(store, DOC_A, ids[0])).toEqual(['灯火'])
    expect(childTexts(store, DOC_A, null)).toEqual(['市集', '码头', '末'])
    expect(await store.undo(DOC_A)).toBe(true)
    expect(store.getNode(DOC_A, 'b:row')).toMatchObject({ blockType: 'empty', annotation: '注释' })
    expect(idxOf(store, DOC_A).live).toHaveLength(2)
    store.dispose()
  })

  it('indent / outdent / moveNode / moveNodeUp / moveNodeDown 及非法移动拒绝', async () => {
    const { store } = await loaded()
    // 初始根：长明共和国, 临江市, 【灵能】, 引用, 页链, 小节标题
    const linjiang = nodeByText(store, DOC_A, '临江市')
    expect(store.moveNodeUp(DOC_A, linjiang.uid)).toBe(true)
    expect(idxOf(store, DOC_A).roots.map((node) => node.text).slice(0, 2)).toEqual(['临江市', '长明共和国'])
    expect(store.moveNodeDown(DOC_A, linjiang.uid)).toBe(true)
    expect(idxOf(store, DOC_A).roots.map((node) => node.text).slice(0, 2)).toEqual(['长明共和国', '临江市'])
    const rootsNow = idxOf(store, DOC_A).roots
    expect(store.moveNodeUp(DOC_A, rootsNow[0].uid)).toBe(false)
    expect(store.moveNodeDown(DOC_A, rootsNow[rootsNow.length - 1].uid)).toBe(false)

    // Tab 降级：成为前一兄弟的最后一个子节点
    expect(store.indentNode(DOC_A, linjiang.uid)).toBe(true)
    expect(store.getNode(DOC_A, linjiang.uid)?.parentId).toBe(nodeByText(store, DOC_A, '长明共和国').uid)
    // Shift+Tab 升级：成为原父的下一个兄弟
    expect(store.outdentNode(DOC_A, linjiang.uid)).toBe(true)
    expect(store.getNode(DOC_A, linjiang.uid)?.parentId).toBeNull()

    // 嵌套节点 outdent：父为 bullet 时允许（父不是 heading）
    const guojia = nodeByText(store, DOC_A, '国家概括')
    expect(store.outdentNode(DOC_A, guojia.uid)).toBe(true)
    expect(store.getNode(DOC_A, guojia.uid)?.parentId).toBeNull()

    // heading 不可 indent / outdent
    store.selectDocument(DOC_B)
    const yi = idxOf(store, DOC_B).roots[0]
    expect(store.indentNode(DOC_B, yi.uid)).toBe(false)
    expect(store.outdentNode(DOC_B, yi.uid)).toBe(false)
    // heading 的子节点不可 outdent（否则成为 heading 的兄弟破坏 I2）
    const b1 = nodeByText(store, DOC_B, 'B1')
    expect(store.outdentNode(DOC_B, b1.uid)).toBe(false)

    // moveNode inside：成为目标（非 heading）的最后一个子节点
    store.selectDocument(DOC_A)
    const targetLinjiang = nodeByText(store, DOC_A, '临江市')
    const rootZero = idxOf(store, DOC_A).roots[0]
    expect(store.moveNode(DOC_A, targetLinjiang.uid, rootZero.uid, 'inside', { allowRoot: true })).toBe(true)
    expect(store.getNode(DOC_A, targetLinjiang.uid)?.parentId).toBe(rootZero.uid)

    // moveNode：target 为 heading 且 mode after → 成为其首个子节点
    store.selectDocument(DOC_B)
    const c1 = nodeByText(store, DOC_B, 'C1')
    expect(store.moveNode(DOC_B, c1.uid, yi.uid, 'after', { allowRoot: true })).toBe(true)
    expect(store.getNode(DOC_B, c1.uid)?.parentId).toBe(yi.uid)
    expect(childTexts(store, DOC_B, yi.uid)[0]).toBe('C1')

    // moveNode mode root（需 allowRoot）→ 末尾是根 heading 丙篇 → 落入其末尾子树
    expect(store.moveNode(DOC_B, c1.uid, null, 'root')).toBe(false)
    expect(store.moveNode(DOC_B, c1.uid, null, 'root', { allowRoot: true })).toBe(true)
    const bing = idxOf(store, DOC_B).roots[1]
    expect(store.getNode(DOC_B, c1.uid)?.parentId).toBe(bing.uid)

    // 把 heading 移入 bullet → 拒绝（I1）
    expect(store.moveNode(DOC_B, yi.uid, bing.uid, 'inside', { allowRoot: true })).toBe(false)
    store.dispose()
  })

  it('deleteNode 级联清理 meta / 关系 / 折叠；undo 完整恢复', async () => {
    const { adapter, store } = await loaded()
    const lingneng = nodeByText(store, DOC_A, '【灵能】')
    expect(store.state.meta.nodes[`${DOC_A}#lingneng`]).toBeTruthy()
    expect(store.state.meta.relations).toHaveLength(2)

    expect(store.deleteNode(DOC_A, lingneng.uid)).toBe(true)
    expect(idxOf(store, DOC_A).byId.has('b:lingneng')).toBe(false)
    expect(store.state.meta.nodes[`${DOC_A}#lingneng`]).toBeUndefined()
    expect(store.state.meta.relations.map((relation) => relation.id)).toEqual(['rel_00000002'])
    expect(store.state.ui.folded[DOC_A] ?? []).not.toContain('b:lingneng')
    await store.save()
    expect(adapter.getFile(DOC_A)).not.toContain('【灵能】')

    // undo：节点行 + 块 ID + meta + 关系全部恢复
    expect(await store.undo(DOC_A)).toBe(true)
    const restored = nodeByText(store, DOC_A, '【灵能】')
    expect(restored.blockId).toBe('lingneng')
    expect(restored.tags).toEqual(['能力', '体系'])
    expect(restored).not.toHaveProperty('weight')
    expect(store.state.meta.nodes[`${DOC_A}#lingneng`]).toEqual({ tags: ['能力', '体系'], kind: 'power' })
    expect(store.state.meta.relations.map((relation) => relation.id).sort()).toEqual(['rel_00000001', 'rel_00000002'])
    await store.save()
    expect(adapter.getFile(DOC_A)).toContain('【灵能】 ^lingneng')

    // 删除不存在的节点
    expect(store.deleteNode(DOC_A, 'nope')).toBe(false)
    expect(store.deleteNode('不存在.md', 'n1')).toBe(false)
    store.dispose()
  })

  it('mergeNodes：合并内容、元数据、块 ID 与关系；保留子级；empty 目标不丢字；拒绝 heading/image', async () => {
    const adapter = createFixtureAdapter()
    const store = makeStore(adapter)
    await store.load()

    const changming = nodeByText(store, DOC_A, '长明共和国')
    const linjiang = nodeByText(store, DOC_A, '临江市')
    expect(await store.setNodeTags(DOC_A, changming.uid, ['国家'])).toBe(true)
    expect(await store.setNodeTags(DOC_A, linjiang.uid, ['城市', '体系'])).toBe(true)
    const cmId = store.getNode(DOC_A, changming.uid)?.blockId as string
    const ljId = store.getNode(DOC_A, linjiang.uid)?.blockId as string
    expect(cmId).toMatch(/^rl-/)
    expect(ljId).toMatch(/^rl-/)

    // 关系：临江市 -> 乙篇（合并后改指 长明共和国）
    const rel = await store.addRelation({
      from: { kind: 'node', docPath: DOC_A, uid: linjiang.uid },
      to: { kind: 'set', docPath: DOC_B },
      label: '影响',
    })
    expect(rel).toBeTruthy()

    expect(store.mergeNodes(DOC_A, linjiang.uid, changming.uid, '长明共和国与临江市')).toBe(true)
    expect(idxOf(store, DOC_A).byId.has(linjiang.uid)).toBe(false)
    const merged = store.getNode(DOC_A, changming.uid)
    expect(merged?.markdown).toBe('长明共和国与临江市')
    expect(merged?.blockId).toBe(cmId)
    expect(merged?.tags).toEqual(['国家', '城市', '体系'])
    expect(store.state.meta.nodes[`${DOC_A}#${cmId}`]).toEqual({ tags: ['国家', '城市', '体系'] })
    expect(store.state.meta.nodes[`${DOC_A}#${ljId}`]).toBeUndefined()
    const remapped = store.state.meta.relations.find((item) => item.label === '影响')
    expect(remapped?.from).toEqual({ kind: 'node', docPath: DOC_A, blockId: cmId })
    expect(childTexts(store, DOC_A, changming.uid)).toEqual(['国家概括', '东部经济特区'])

    // 合并进 empty 目标：目标变 bullet 且保留文字（不丢字）
    const emptyId = store.addNode(DOC_A, { targetUid: changming.uid, placement: 'after', markdown: '' }) as string
    expect(emptyId).toBeTruthy()
    expect(store.getNode(DOC_A, emptyId)?.blockType).toBe('empty')
    const textId = store.addNode(DOC_A, { targetUid: emptyId, placement: 'after', markdown: '并入文本' }) as string
    expect(textId).toBeTruthy()
    expect(store.mergeNodes(DOC_A, textId, emptyId, '并入文本')).toBe(true)
    const mergedEmpty = store.getNode(DOC_A, emptyId)
    expect(mergedEmpty?.blockType).toBe('bullet')
    expect(mergedEmpty?.markdown).toBe('并入文本')

    // 非紧邻兄弟不可合并
    const roots = idxOf(store, DOC_A).roots
    const first = roots[0]
    const third = roots[2]
    if (third) expect(store.mergeNodes(DOC_A, third.uid, first.uid, '不紧邻')).toBe(false)

    // heading / image 不可合并
    store.selectDocument(DOC_B)
    const [yi, bing] = idxOf(store, DOC_B).roots
    expect(store.mergeNodes(DOC_B, bing.uid, yi.uid, '合并标题')).toBe(false)
    expect(store.mergeNodeWithPrevious(DOC_B, bing.uid)).toBe(false)

    // 保留子节点，target 无 ID 时沿用 source 的块 ID
    store.selectDocument(DOC_A)
    const hostRoot = idxOf(store, DOC_A).roots[0].uid
    const hostId = store.addNode(DOC_A, { parentUid: hostRoot, markdown: '宿主', blockType: 'bullet' }) as string
    const childA = store.addNode(DOC_A, { parentUid: hostId, markdown: '子A' }) as string
    const sibId = store.addNode(DOC_A, { targetUid: hostId, placement: 'after', markdown: '被合并者' }) as string
    expect(hostId && childA && sibId).toBeTruthy()
    await store.ensureBlockId(DOC_A, sibId)
    expect(store.mergeNodes(DOC_A, sibId, hostId, '宿主被合并者')).toBe(true)
    const host = store.getNode(DOC_A, hostId)
    expect(host?.blockId).toMatch(/^rl-/)
    expect(childTexts(store, DOC_A, hostId)).toContain('子A')
    expect(store.getNode(DOC_A, childA)?.parentId).toBe(hostId)

    await store.save()
    expect(adapter.getFile(DOC_A)).toContain('长明共和国与临江市')
    store.dispose()
  })

  it('mergeNodeWithPrevious：无前兄弟但有父节点 → 等价 outdent', async () => {
    const { store } = await loaded()
    const guojia = nodeByText(store, DOC_A, '国家概括')
    expect(store.mergeNodeWithPrevious(DOC_A, guojia.uid)).toBe(true)
    expect(store.getNode(DOC_A, guojia.uid)?.parentId).toBeNull()
    // 根首节点无前兄弟无父节点 → false
    const firstRoot = idxOf(store, DOC_A).roots[0]
    expect(store.mergeNodeWithPrevious(DOC_A, firstRoot.uid)).toBe(false)
    // image 不可合并
    const imgNode = idxOf(store, '设定/图.md').roots[0]
    expect(imgNode.blockType).toBe('image')
    expect(store.mergeNodeWithPrevious('设定/图.md', imgNode.uid)).toBe(false)
    store.dispose()
  })

  it('copy / cut / paste 子树：copy 剥离块 ID 与元数据；cut 同文档原样恢复；跨文档降级为 copy', async () => {
    const adapter = createFixtureAdapter()
    const store = makeStore(adapter)
    await store.load()
    const changming = nodeByText(store, DOC_A, '长明共和国')
    await store.setNodeTags(DOC_A, changming.uid, ['国家'])
    const cmId = store.getNode(DOC_A, changming.uid)?.blockId as string
    expect(cmId).toMatch(/^rl-/)
    await store.save()

    // copy：纯 Markdown，不含块 ID / 元数据
    store.copySubtree(DOC_A, changming.uid)
    expect(store.state.clipboard?.mode).toBe('copy')
    const copyMarkdown = (store.state.clipboard as { markdown: string }).markdown
    expect(copyMarkdown).toContain('长明共和国')
    expect(copyMarkdown).toContain('国家概括')
    expect(copyMarkdown).not.toContain(`^${cmId}`)
    // 粘贴（文档级追加 root）→ 新节点、无块 ID、无标签
    const pasted = store.pasteClipboard(DOC_A, null, 'after')
    expect(pasted.length).toBe(1)
    const pastedNode = store.getNode(DOC_A, pasted[0])
    expect(pastedNode?.text).toBe('长明共和国')
    expect(pastedNode?.blockId).toBeNull()
    expect(pastedNode?.tags).toEqual([])
    expect(childTexts(store, DOC_A, pasted[0])).toEqual(['国家概括', '东部经济特区'])
    expect(store.state.clipboard?.mode).toBe('copy') // copy 可重复粘贴
    const pasted2 = store.pasteClipboard(DOC_A, null, 'after')
    expect(pasted2.length).toBe(1)
    expect(pasted2[0]).not.toBe(pasted[0])

    // cut：保留块 ID / 元数据到剪贴板；删除原节点；同文档粘贴原样恢复
    const lingneng = nodeByText(store, DOC_A, '【灵能】')
    const relationCountBefore = store.state.meta.relations.length
    expect(store.cutSubtree(DOC_A, lingneng.uid)).toBe(true)
    expect(idxOf(store, DOC_A).byId.has('b:lingneng')).toBe(false)
    expect(store.state.meta.nodes[`${DOC_A}#lingneng`]).toBeUndefined()
    expect(store.state.meta.relations.length).toBe(relationCountBefore - 1)
    expect(store.state.clipboard?.mode).toBe('cut')
    const cutMarkdown = (store.state.clipboard as { markdown: string }).markdown
    expect(cutMarkdown).not.toContain('^lingneng')

    const restored = store.pasteClipboard(DOC_A, nodeByText(store, DOC_A, '临江市').uid, 'after')
    expect(restored).toEqual(['b:lingneng'])
    expect(store.state.clipboard).toBeNull()
    const restoredNode = store.getNode(DOC_A, 'b:lingneng')
    expect(restoredNode?.blockId).toBe('lingneng')
    expect(restoredNode?.tags).toEqual(['能力', '体系'])
    expect(store.state.meta.nodes[`${DOC_A}#lingneng`]).toEqual({ tags: ['能力', '体系'], kind: 'power' })
    expect(store.state.meta.relations.some((item) => item.id === 'rel_00000001')).toBe(true)

    // cut 跨文档粘贴 → 降级为 copy（剥离块 ID / 元数据）；落到 丙篇 末尾子树
    expect(store.cutSubtree(DOC_A, 'b:lingneng')).toBe(true)
    const bing = idxOf(store, DOC_B).roots[1]
    const cross = store.pasteClipboard(DOC_B, bing.uid, 'last-child')
    expect(cross.length).toBe(1)
    expect(store.getNode(DOC_B, cross[0])?.blockId).toBeNull()
    expect(store.getNode(DOC_B, cross[0])?.tags).toEqual([])
    expect(store.state.clipboard).toBeNull()
    await store.save()
    expect(adapter.getFile(DOC_B)).toContain('【灵能】')
    expect(adapter.getFile(DOC_B)).not.toContain('^lingneng')

    // undo 可恢复最近一次 cut（节点 + 元数据 + 关系）
    expect(await store.undo(DOC_A)).toBe(true)
    expect(store.getNode(DOC_A, 'b:lingneng')?.tags).toEqual(['能力', '体系'])
    expect(store.state.meta.relations.some((item) => item.id === 'rel_00000001')).toBe(true)
    store.dispose()
  })

  it('pastePlainText / importMarkdown / duplicateNode 的 heading 保留与降级策略', async () => {
    const adapter = createFixtureAdapter()
    const store = makeStore(adapter)
    await store.load()

    // createDocument 新文档（titleMode none）导入 `## 小节\n- a` → 落入根 heading 子树
    expect(await store.createDocument('测试新集')).toBe('设定/测试新集.md')
    const created = '设定/测试新集.md'
    const imported = store.importMarkdown(created, null, '## 小节\n- a\n', { format: 'md' })
    expect(imported.length).toBe(1)
    const headingRoot = idxOf(store, created).roots[0]
    expect(headingRoot.blockType).toBe('heading')
    expect(headingRoot.text).toBe('测试新集')
    expect(childTexts(store, created, headingRoot.uid)).toContain('小节')

    // 导入 `# H\n- a` → 根级追加第 2 个 H1 分区（两节并存）
    const imported2 = store.importMarkdown(created, null, '# H\n- a\n', { format: 'md' })
    expect(imported2.length).toBe(1)
    expect(idxOf(store, created).roots.map((node) => node.markdown)).toEqual(['测试新集', 'H'])
    expect(childTexts(store, created, imported2[0])).toEqual(['a'])

    // 把 `# 标题\n- a` 粘贴到 bullet 目标下 → heading 降级为 bullet（heading=1），文本不丢
    store.selectDocument(DOC_A)
    const linjiang = nodeByText(store, DOC_A, '临江市')
    const plain = store.pastePlainText(DOC_A, linjiang.uid, 'last-child', '# 标题\n- a')
    expect(plain.length).toBe(1)
    const degraded = store.getNode(DOC_A, plain[0])
    expect(degraded?.blockType).toBe('bullet')
    expect(degraded?.heading).toBe(1)
    expect(degraded?.markdown).toBe('标题')
    expect(childTexts(store, DOC_A, plain[0])).toEqual(['a'])
    expect(store.getNode(DOC_A, plain[0])?.parentId).toBe(linjiang.uid)

    // pastePlainText 纯文本 → 每行一个 bullet
    const plainLines = store.pastePlainText(DOC_A, linjiang.uid, 'after', '第一行\n第二行')
    expect(plainLines.length).toBe(2)
    expect(store.getNode(DOC_A, plainLines[0])?.markdown).toBe('第一行')
    expect(store.getNode(DOC_A, plainLines[1])?.parentId).toBe(linjiang.parentId)

    // duplicateNode：保留 heading 与子节点（根 heading 副本）
    store.selectDocument(DOC_B)
    const yi = idxOf(store, DOC_B).roots[0]
    const dup = store.duplicateNode(DOC_B, yi.uid)
    expect(dup).toBeTruthy()
    const dupNode = store.getNode(DOC_B, dup as string)
    expect(dupNode?.blockType).toBe('heading')
    expect(dupNode?.rawLevel).toBe(1)
    expect(dupNode?.blockId).toBeNull()
    expect(childTexts(store, DOC_B, dup as string)).toEqual(['B1'])
    // bullet 节点副本：保留父级
    const c1 = nodeByText(store, DOC_B, 'C1')
    const dupC1 = store.duplicateNode(DOC_B, c1.uid)
    expect(dupC1).toBeTruthy()
    expect(store.getNode(DOC_B, dupC1 as string)?.parentId).toBe(c1.parentId)
    store.dispose()
  })

  it('setHeading：bullet 映射 ### 前缀；heading 层级校验；empty/其它类型拒绝', async () => {
    const { adapter, store } = await loaded()
    const linjiang = nodeByText(store, DOC_A, '临江市')
    expect(store.setHeading(DOC_A, linjiang.uid, 2)).toBe(true)
    expect(store.getNode(DOC_A, linjiang.uid)?.heading).toBe(2)
    await store.save()
    expect(adapter.getFile(DOC_A)).toContain('- ## 临江市')

    expect(store.setHeading(DOC_A, linjiang.uid, 0)).toBe(true)
    // 空 bullet 保持 empty（heading 0）
    const emptyId = store.addRoot(DOC_A, '') as string
    expect(store.setHeading(DOC_A, emptyId, 0)).toBe(true)
    expect(store.setHeading(DOC_A, emptyId, 1)).toBe(false)

    // heading 层级限制：乙篇 下加 heading 2 后，把 乙篇 降为 2 会与子 heading 同级 → 拒绝
    store.selectDocument(DOC_B)
    const yi = idxOf(store, DOC_B).roots[0]
    const h2 = store.addNode(DOC_B, { parentUid: yi.uid, blockType: 'heading', heading: 2, markdown: '二级' })
    expect(h2).toBeTruthy()
    expect(store.setHeading(DOC_B, yi.uid, 2)).toBe(false)
    expect(store.getNode(DOC_B, yi.uid)?.rawLevel).toBe(1)
    expect(store.setHeading(DOC_B, yi.uid, 0)).toBe(true) // 0 视作 1 → 无变化

    expect(store.setHeading(DOC_A, 'missing', 1)).toBe(false)
    store.dispose()
  })

  it('setDocumentTitleMode：lone-h1 ↔ none 转换（含失败不修改）', async () => {
    const adapter = createFixtureAdapter({
      files: { '设定/只有标题.md': '- 条目一\n- 条目二\n' },
      pluginData: basePluginData(),
    })
    const store = makeStore(adapter)
    await store.load()

    // 只有标题.md 无 H1 → auto 探测为 none
    expect(store.state.meta.docs?.['设定/只有标题.md']?.titleMode).toBe('none')
    // 无 titleLine 时转 lone-h1 失败
    expect(await store.setDocumentTitleMode('设定/只有标题.md', 'lone-h1')).toBe(false)

    // 甲设定集（lone-h1）→ none：titleLine 转为首个根 heading，原根成为其子节点
    const rootsBefore = idxOf(store, DOC_A).roots.map((node) => node.uid)
    expect(await store.setDocumentTitleMode(DOC_A, 'none')).toBe(true)
    const doc = store.state.docsByPath[DOC_A]
    expect(doc.titleLine).toBeNull()
    expect(doc.title).toBe('甲设定集')
    expect(doc.titleSource).toBe('filename')
    expect(store.state.meta.docs?.[DOC_A]?.titleMode).toBe('none')
    const newRoot = idxOf(store, DOC_A).roots[0]
    expect(newRoot.blockType).toBe('heading')
    expect(newRoot.rawLevel).toBe(1)
    expect(newRoot.markdown).toBe('甲设定集')
    expect(idxOf(store, DOC_A).roots).toHaveLength(1)
    for (const uid of rootsBefore) {
      expect(store.getNode(DOC_A, uid)?.parentId).toBe(newRoot.uid)
    }
    await store.save()
    expect(adapter.getFile(DOC_A)).toContain('# 甲设定集')

    // 再转回 lone-h1：首个根 heading (rawLevel 1, 无 ID) → titleLine，子节点上提
    expect(await store.setDocumentTitleMode(DOC_A, 'lone-h1')).toBe(true)
    expect(store.state.docsByPath[DOC_A].titleLine).toBe('# 甲设定集')
    expect(store.state.docsByPath[DOC_A].title).toBe('甲设定集')
    expect(idxOf(store, DOC_A).roots.map((node) => node.uid)).toEqual(rootsBefore)

    // 乙（none，首根 heading 乙篇 rawLevel=1 无 ID）→ lone-h1 可成功，子节点 B1 上提为根
    expect(await store.setDocumentTitleMode(DOC_B, 'lone-h1')).toBe(true)
    expect(store.state.docsByPath[DOC_B].titleLine).toBe('# 乙篇')
    expect(store.state.docsByPath[DOC_B].title).toBe('乙篇')
    expect(idxOf(store, DOC_B).roots.some((node) => node.markdown === '丙篇')).toBe(true)

    // 不存在的文档 → false
    expect(await store.setDocumentTitleMode('不存在.md', 'none')).toBe(false)
    store.dispose()
  })
})

/* ============================================================================
 * 关系 / 链接 / 文档 / 图片
 * ========================================================================== */

describe('LoreStore 关系、链接、文档与图片', () => {
  async function loaded(extra: FixtureOptions = {}) {
    const adapter = createFixtureAdapter(extra)
    const store = makeStore(adapter)
    await store.load()
    return { adapter, store }
  }

  it('关系 CRUD：预设/自定义正反名、描述、去重、禁自连、ensureBlockId、归属撤销', async () => {
    const { adapter, store } = await loaded()
    const linjiang = nodeByText(store, DOC_A, '临江市')
    expect(linjiang.blockId).toBeNull()

    const created = await store.addRelation({
      from: { kind: 'node', docPath: DOC_A, uid: linjiang.uid },
      to: { kind: 'set', docPath: DOC_B },
      label: '  位于  ',
      reverseLabel: ' 包含 ',
      description: '  描述文字  ',
    })
    expect(created).toBeTruthy()
    expect(created?.label).toBe('位于')
    expect(created?.reverseLabel).toBe('包含')
    expect(created?.description).toBe('描述文字')
    expect(created?.id).toMatch(/^rel_[0-9a-z]{8}$/)
    expect(created?.createdAt).toBeTypeOf('number')
    const endpointId = store.getNode(DOC_A, linjiang.uid)?.blockId
    expect(endpointId).toMatch(/^rl-/)
    expect(created?.from).toEqual({ kind: 'node', docPath: DOC_A, blockId: endpointId })

    // 去重（同向同标签同端点）
    expect(
      await store.addRelation({
        from: { kind: 'node', docPath: DOC_A, uid: linjiang.uid },
        to: { kind: 'set', docPath: DOC_B },
        label: '位于',
      })
    ).toBeNull()
    // 反向同标签不算重复
    const reverse = await store.addRelation({
      from: { kind: 'set', docPath: DOC_B },
      to: { kind: 'node', docPath: DOC_A, uid: linjiang.uid },
      label: '位于',
    })
    expect(reverse).toBeTruthy()
    // 禁止自连
    expect(await store.addRelation({ from: { kind: 'set', docPath: DOC_B }, to: { kind: 'set', docPath: DOC_B }, label: '自连' })).toBeNull()
    // 空标签 / 超长标签
    expect(await store.addRelation({ from: { kind: 'set', docPath: DOC_B }, to: { kind: 'note', path: NOTE }, label: '   ' })).toBeNull()
    expect(await store.addRelation({ from: { kind: 'set', docPath: DOC_B }, to: { kind: 'note', path: NOTE }, label: 'x'.repeat(30) })).toBeNull()
    // note 端点必须存在且为 .md
    expect(await store.addRelation({ from: { kind: 'set', docPath: DOC_B }, to: { kind: 'note', path: '人物/不存在.md' }, label: '关联' })).toBeNull()
    expect(await store.addRelation({ from: { kind: 'set', docPath: DOC_B }, to: { kind: 'note', path: '人物/某角色' }, label: '关联' })).toBeNull()
    // 无效端点
    expect(await store.addRelation({ from: { kind: 'set', docPath: '不存在.md' }, to: { kind: 'set', docPath: DOC_B }, label: '关联' })).toBeNull()
    expect(await store.addRelation({ from: { kind: 'node', docPath: DOC_A, uid: 'missing' }, to: { kind: 'set', docPath: DOC_B }, label: '关联' })).toBeNull()

    // 归属文档历史：每次 addRelation 单步可撤销（反向关系归属 to node = 甲）
    expect(await store.undo(DOC_A)).toBe(true)
    expect(store.state.meta.relations.map((relation) => relation.id)).not.toContain(reverse?.id)
    expect(store.state.meta.relations.map((relation) => relation.id)).toContain(created?.id)
    expect(await store.undo(DOC_A)).toBe(true)
    expect(store.state.meta.relations.map((relation) => relation.id)).not.toContain(created?.id)
    expect(store.getNode(DOC_A, linjiang.uid)?.blockId).toBe(endpointId)
    await store.save()
    expect(adapter.getFile(DOC_A)).toContain(`^${endpointId}`)
    expect(await store.redo(DOC_A)).toBe(true)
    expect(store.state.meta.relations.map((relation) => relation.id)).toContain(created?.id)
    expect(await store.redo(DOC_A)).toBe(true)
    expect(store.state.meta.relations.map((relation) => relation.id)).toContain(reverse?.id)

    // updateRelation
    expect(await store.updateRelation(created?.id as string, { label: '控制', reverseLabel: '被控制', description: '新描述' })).toBe(true)
    const updated = store.state.meta.relations.find((relation) => relation.id === created?.id)
    expect(updated).toMatchObject({ label: '控制', reverseLabel: '被控制', description: '新描述' })
    expect(await store.updateRelation(created?.id as string, { label: '' })).toBe(false)
    expect(await store.updateRelation('missing', { label: 'x' })).toBe(false)
    expect(await store.updateRelation(created?.id as string, { description: 'x'.repeat(300) })).toBe(false)
    expect(await store.undo(DOC_A)).toBe(true)
    expect(store.state.meta.relations.find((relation) => relation.id === created?.id)?.label).toBe('位于')
    expect(await store.redo(DOC_A)).toBe(true)

    // removeRelation → undo 恢复（归属文档由 to node 决定 = 甲）
    const removedId = reverse?.id as string
    expect(await store.removeRelation(removedId)).toBe(true)
    expect(store.state.meta.relations.some((relation) => relation.id === removedId)).toBe(false)
    expect(await store.removeRelation('missing')).toBe(false)
    expect(await store.undo(DOC_A)).toBe(true)
    expect(store.state.meta.relations.some((relation) => relation.id === removedId)).toBe(true)

    // 关系视图：出向在前、入向取 reverseLabel || label
    store.selectNode(DOC_A, linjiang.uid)
    const views = store.state.activeRelations
    const outView = views.find((view) => view.direction === 'out' && view.relation.id === created?.id)
    const inView = views.find((view) => view.direction === 'in' && view.relation.id === removedId)
    expect(outView?.label).toBe('控制')
    expect(inView?.label).toBe('位于')
    const lastOut = views.map((view) => view.direction).lastIndexOf('out')
    const firstIn = views.map((view) => view.direction).indexOf('in')
    if (lastOut >= 0 && firstIn >= 0) expect(lastOut).toBeLessThan(firstIn)
    store.dispose()
  })

  it('deleteNode 级联清理关系；外部删除移入 orphans；cleanupOrphanData 清理失效关系与孤儿', async () => {
    const { adapter, store } = await loaded()
    const lingneng = nodeByText(store, DOC_A, '【灵能】')
    store.deleteNode(DOC_A, lingneng.uid)
    expect(store.state.meta.relations.some((relation) => relation.id === 'rel_00000001')).toBe(false)
    await store.undo(DOC_A)
    expect(store.state.meta.relations.some((relation) => relation.id === 'rel_00000001')).toBe(true)

    // 外部删除 乙.md → 元数据 / 关系 / docs 进入 orphans
    adapter.externalDelete(DOC_B)
    await settle(10)
    expect(store.state.docsByPath[DOC_B]).toBeUndefined()
    expect(store.state.meta.docs?.[DOC_B]).toBeUndefined()
    const orphans = store.state.meta.orphans
    expect(orphans?.relations['rel_00000001']?.value.label).toBe('控制')
    expect(Object.keys(orphans?.relations ?? {})).toHaveLength(1)
    expect(orphans?.docs?.[DOC_B]?.value.titleMode).toBe('none')
    expect(store.state.ui.folded[DOC_B]).toBeUndefined()
    expect(store.state.ui.navFold.some((key) => key === DOC_B || key.startsWith(`${DOC_B}#`))).toBe(false)
    expect(store.state.meta.relations.some((relation) => relation.id === 'rel_00000001')).toBe(false)
    expect(store.state.meta.relations.some((relation) => relation.id === 'rel_00000002')).toBe(true)

    // 增加失效关系（不存在的笔记、已不存在的节点）
    const stale: LoreRelation = {
      id: 'rel_stale001',
      from: { kind: 'node', docPath: DOC_A, blockId: 'lingneng' },
      to: { kind: 'note', path: '人物/已删除.md' },
      label: '失效',
    }
    const staleNode: LoreRelation = {
      id: 'rel_stale002',
      from: { kind: 'node', docPath: DOC_A, blockId: 'rl-gone' },
      to: { kind: 'set', docPath: DOC_A },
      label: '失效节点',
    }
    store.state.meta.relations = [...store.state.meta.relations, stale, staleNode]

    const result = await store.cleanupOrphanData()
    expect(result.removedRelations).toBe(2)
    expect(result.removedOrphanRelations).toBe(1)
    expect(result.removedOrphanDocs).toBe(1)
    expect(store.state.meta.relations.some((relation) => relation.id === 'rel_stale001')).toBe(false)
    expect(store.state.meta.relations.some((relation) => relation.id === 'rel_stale002')).toBe(false)
    expect(store.state.meta.orphans?.nodes).toEqual({})
    expect(store.state.meta.orphans?.relations).toEqual({})
    expect(store.state.meta.orphans?.docs).toEqual({})
    store.dispose()
  })

  it('insertLink / createLinkedNode / openLink / openNote / 反向链接 / Peek / 搜索目标', async () => {
    const adapter = createFixtureAdapter({
      files: {
        '其他/某角色.md': '# 另一个某角色\n',
        '人物/同名.md': '# 人物同名\n',
        '其他/同名.md': '# 其他同名\n',
      },
    })
    const store = makeStore(adapter)
    await store.load()

    // insertLink：同文档块引用（自动 ensureBlockId）
    const source = nodeByText(store, DOC_A, '临江市')
    const target = nodeByText(store, DOC_A, '长明共和国')
    expect(
      await store.insertLink({
        sourceDocPath: DOC_A,
        sourceUid: source.uid,
        target: { kind: 'node', docPath: DOC_A, uid: target.uid },
      })
    ).toBe(true)
    const targetBlockId = store.getNode(DOC_A, target.uid)?.blockId as string
    expect(targetBlockId).toMatch(/^rl-/)
    expect(store.getNode(DOC_A, source.uid)?.markdown).toBe(`临江市 [[#^${targetBlockId}|长明共和国]]`)
    expect(store.state.backlinks.byNodeKey[`${DOC_A}#${targetBlockId}`]?.length).toBe(1)

    // insertLink：跨文档块引用（完整路径 + 别名）
    const b1 = nodeByText(store, DOC_B, 'B1')
    const crossTarget = nodeByText(store, DOC_B, 'C1')
    expect(
      await store.insertLink({
        sourceDocPath: DOC_B,
        sourceUid: b1.uid,
        target: { kind: 'node', docPath: DOC_B, uid: crossTarget.uid },
        alias: 'C1 别名',
      })
    ).toBe(true)
    // 同文档 → `[[#^id|alias]]`
    expect(store.getNode(DOC_B, b1.uid)?.markdown).toContain(`[[#^${store.getNode(DOC_B, crossTarget.uid)?.blockId}|C1 别名]]`)
    // 跨文档块引用（从甲指向乙的节点）
    expect(
      await store.insertLink({
        sourceDocPath: DOC_A,
        sourceUid: source.uid,
        target: { kind: 'node', docPath: DOC_B, uid: crossTarget.uid },
        alias: 'C1',
      })
    ).toBe(true)
    const c1Id = store.getNode(DOC_B, crossTarget.uid)?.blockId as string
    expect(store.getNode(DOC_A, source.uid)?.markdown).toContain(`[[设定/乙#^${c1Id}|C1]]`)

    // insertLink：set 与 note（完整路径 + 别名）
    expect(
      await store.insertLink({ sourceDocPath: DOC_A, sourceUid: source.uid, target: { kind: 'set', docPath: DOC_B } })
    ).toBe(true)
    expect(store.getNode(DOC_A, source.uid)?.markdown).toContain('[[设定/乙|乙]]')
    expect(
      await store.insertLink({ sourceDocPath: DOC_A, sourceUid: source.uid, target: { kind: 'note', path: '其他/同名.md' } })
    ).toBe(true)
    expect(store.getNode(DOC_A, source.uid)?.markdown).toContain('[[其他/同名|同名]]')
    expect(
      await store.insertLink({ sourceDocPath: DOC_A, sourceUid: source.uid, target: { kind: 'note', path: '人物/不存在.md' } })
    ).toBe(false)
    expect(
      await store.insertLink({ sourceDocPath: DOC_A, sourceUid: source.uid, target: { kind: 'set', docPath: '不存在.md' } })
    ).toBe(false)
    // replaceRange 替换
    const srcBefore = store.getNode(DOC_A, source.uid)?.markdown as string
    const start = srcBefore.indexOf('临江市')
    expect(
      await store.insertLink({
        sourceDocPath: DOC_A,
        sourceUid: source.uid,
        target: { kind: 'set', docPath: DOC_A },
        alias: '本书',
        replaceRange: { start, end: start + 3 },
      })
    ).toBe(true)
    expect(store.getNode(DOC_A, source.uid)?.markdown.startsWith('[[设定/甲设定集|本书]]')).toBe(true)

    // openLink：块引用 → 工作台内定位
    store.selectDocument(DOC_B)
    store.selectNode(DOC_B, b1.uid)
    expect(await store.openLink(`[[#^${c1Id}|C1]]`, DOC_B)).toBe(true)
    expect(store.state.activeDocPath).toBe(DOC_B)
    expect(store.state.activeNode?.uid).toBe(crossTarget.uid)
    // openLink：页链到外部笔记 → adapter.openNote（完整路径）
    expect(await store.openLink('[[其他/同名|同名]]', DOC_A)).toBe(true)
    expect(adapter.openedNotes.at(-1)?.path).toBe('其他/同名.md')
    // openLink：设定文档页链 → 切换活动文档
    expect(await store.openLink('[[设定/乙|乙]]', DOC_A)).toBe(true)
    expect(store.state.activeDocPath).toBe(DOC_B)
    // 未解析 / 无效 → false
    expect(await store.openLink('[[人物/不存在]]', DOC_A)).toBe(false)
    expect(await store.openLink('不是链接', DOC_A)).toBe(false)
    expect(await store.openLink('[[#^nope]]', DOC_A)).toBe(false)

    // openNote：同名笔记按完整路径打开
    expect(await store.openNote('其他/同名.md')).toBe(true)
    expect(adapter.openedNotes.at(-1)?.path).toBe('其他/同名.md')
    expect(await store.openNote('人物/同名.md', { newLeaf: true })).toBe(true)
    expect(adapter.openedNotes.at(-1)).toEqual({ path: '人物/同名.md', options: { newLeaf: true } })
    expect(await store.openNote('人物/不存在.md')).toBe(false)
    expect(await store.openNote('不是md')).toBe(false)

    // createLinkedNode：新建节点 + 块 ID + 链接
    const pageLinkNode = nodeByText(store, DOC_A, '页链')
    const linked = await store.createLinkedNode({ sourceDocPath: DOC_A, sourceUid: pageLinkNode.uid, newText: '新节点' })
    expect(linked).toBeTruthy()
    expect(linked?.blockId).toMatch(/^rl-/)
    expect(linked?.linkMarkdown).toBe(`[[#^${linked?.blockId}|新节点]]`)
    expect(store.getNode(DOC_A, linked?.uid as string)?.markdown).toBe('新节点')
    // 含根 heading 的文档（乙）→ 新节点落入末尾子树
    const b1Now = nodeByText(store, DOC_B, 'B1')
    const linkedB = await store.createLinkedNode({ sourceDocPath: DOC_B, sourceUid: b1Now.uid, newText: '乙新节点' })
    expect(linkedB).toBeTruthy()
    const bingRoot = idxOf(store, DOC_B).roots[1]
    expect(store.getNode(DOC_B, linkedB?.uid as string)?.parentId).toBe(bingRoot.uid)
    expect(store.getNode(DOC_B, b1Now.uid)?.markdown).toContain(`[[#^${linkedB?.blockId}|乙新节点]]`)

    // resolvePeek
    const peekNode = await store.resolvePeek({ kind: 'node', docPath: DOC_A, blockId: 'lingneng' })
    expect(peekNode?.resolved).toBe(true)
    expect(peekNode?.title).toBe('【灵能】')
    expect(peekNode?.backlinkCount).toBe(1)
    const peekSet = await store.resolvePeek({ kind: 'set', docPath: DOC_A })
    expect(peekSet?.resolved).toBe(true)
    expect(peekSet?.title).toBe('甲设定集')
    expect(peekSet?.children.length).toBeGreaterThan(0)
    const peekNote = await store.resolvePeek({ kind: 'note', path: NOTE })
    expect(peekNote?.resolved).toBe(true)
    expect(peekNote?.bodyLines?.some((line) => line.includes('角色正文'))).toBe(true)
    const missingPeek = await store.resolvePeek({ kind: 'node', docPath: DOC_A, blockId: 'missing' })
    expect(missingPeek?.resolved).toBe(false)

    // searchLinkTargets：节点 + 设定集 + 仓库笔记（临江市 节点已被 replaceRange 改写为含「本书」）
    const targets = await store.searchLinkTargets('本书')
    expect(targets.some((item) => item.kind === 'node' && item.title.includes('本书'))).toBe(true)
    const setTargets = await store.searchLinkTargets('乙')
    expect(setTargets.some((item) => item.kind === 'set' && item.docPath === DOC_B)).toBe(true)
    const noteTargets = await store.searchLinkTargets('同名')
    expect(noteTargets.some((item) => item.kind === 'note' && item.path === '其他/同名.md')).toBe(true)
    expect(noteTargets.some((item) => item.kind === 'note' && item.path === DOC_A)).toBe(false)
    expect((await store.searchLinkTargets('', { limit: 3 })).length).toBeLessThanOrEqual(3)

    await store.save()
    store.dispose()
  })

  it('createDocument：标题清洗、folder 校验、重名递增、titleMode:none 不翻转', async () => {
    const adapter = createFixtureAdapter()
    const store = makeStore(adapter)
    await store.load()

    // 绝对路径 / 越权 folder 拒绝
    expect(await store.createDocument('正常标题', { folder: '../evil' })).toBeNull()
    expect(await store.createDocument('正常标题', { folder: '/abs' })).toBeNull()
    expect(await store.createDocument('正常标题', { folder: 'C:/abs' })).toBeNull()
    expect(await store.createDocument('正常标题', { folder: 'a#b' })).toBeNull()

    // 标题清洗：`../` 取 basename、非法字符替换、`# ^ [ ] { }` 清洗
    const docPath = await store.createDocument('../危险/标题 #1 ^x [a] {b}')
    expect(docPath).toBeTruthy()
    expect(docPath?.startsWith('设定/')).toBe(true)
    expect(docPath?.includes('..')).toBe(false)
    const base = docPath?.slice('设定/'.length, -'.md'.length) as string
    expect(base).not.toMatch(/[\\/:*?"<>|#^[\]{}]/)
    expect(adapter.getFile(docPath as string)).toBe(`# ${base}\n`)
    expect(store.state.meta.docs?.[docPath as string]).toEqual({ titleMode: 'none' })
    const doc = store.state.docsByPath[docPath as string]
    expect(doc.title).toBe(base)
    expect(doc.titleSource).toBe('filename')
    expect(doc.nodes).toHaveLength(1)
    expect(doc.nodes[0].blockType).toBe('heading')
    expect(doc.nodes[0].rawLevel).toBe(1)
    expect(store.state.activeDocPath).toBe(docPath)

    // 重名自动追加 ` 2`
    const dupPath = await store.createDocument('../危险/标题 #1 ^x [a] {b}')
    expect(dupPath).toBe(`${docPath?.slice(0, -3)} 2.md`)
    // 子目录
    const folderPath = await store.createDocument('子目录集', { folder: '分卷/一' })
    expect(folderPath).toBe('设定/分卷/一/子目录集.md')
    // 新文档后续加列表不会翻转 titleMode
    store.addRoot(docPath as string, '第一条')
    store.addRoot(docPath as string, '第二条')
    expect(store.state.meta.docs?.[docPath as string]?.titleMode).toBe('none')
    expect(idxOf(store, docPath as string).roots[0].blockType).toBe('heading')
    expect(idxOf(store, docPath as string).roots[0].text).toBe(base)

    await store.save()
    store.dispose()
  })

  it('importImage：写入附件目录、重名递增、大小/mime/扩展名校验、embed 渲染', async () => {
    vi.useFakeTimers()
    const adapter = createFixtureAdapter({
      files: { '设定/图.md': '![a](https://example.com/a.png)\n' },
    })
    const store = makeStore(adapter)
    await store.load()
    const target = nodeByText(store, DOC_A, '临江市')
    const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])

    const result = await store.importImage(DOC_A, target.uid, { data: bytes, fileName: '图片.png', width: 320 })
    expect(result).toBeTruthy()
    expect(result?.fileName).toBe('图片.png')
    expect(result?.path).toBe('设定/附件/图片.png')
    expect(result?.embed).toBe('![[图片.png|320]]')
    expect(adapter.getBinary('设定/附件/图片.png')).toEqual(bytes)
    const node = store.getNode(DOC_A, target.uid)
    expect(node?.markdown).toBe('临江市 ![[图片.png|320]]')
    expect(node?.html).toContain('src="app://local/')
    expect(store.resolveEmbed('图片.png', DOC_A)).toBe(adapter.getResourcePath('设定/附件/图片.png'))

    // 重名递增
    const second = await store.importImage(DOC_A, target.uid, { data: bytes, fileName: '图片.png' })
    expect(second?.fileName).toBe('图片-1.png')
    expect(second?.path).toBe('设定/附件/图片-1.png')
    expect(second?.embed).toBe('![[图片-1.png]]')

    // 校验失败
    expect(await store.importImage(DOC_A, target.uid, { data: bytes, fileName: 'evil.exe' })).toBeNull()
    expect(await store.importImage(DOC_A, target.uid, { data: bytes, fileName: 'a.png', mime: 'text/html' })).toBeNull()
    expect(await store.importImage(DOC_A, target.uid, { data: new Uint8Array(0), fileName: 'a.png' })).toBeNull()

    // 自定义 maxImageBytes（最小合法值 64KB）→ 超出拒绝
    const smallAdapter = createFixtureAdapter({
      pluginData: { ...basePluginData(), settings: baseSettings({ maxImageBytes: 1024 * 64 }) },
    })
    const smallStore = makeStore(smallAdapter)
    await smallStore.load()
    expect(await smallStore.importImage(DOC_A, target.uid, { data: new Uint8Array(70_000), fileName: 'big.png' })).toBeNull()
    smallStore.dispose()

    // image 节点不可再插入图片文本（防止破坏 image 语法）
    const imgRoot = idxOf(store, '设定/图.md').roots[0]
    expect(imgRoot.blockType).toBe('image')
    expect(await store.importImage('设定/图.md', imgRoot.uid, { data: bytes, fileName: 'x.png' })).toBeNull()

    await store.save()
    store.dispose()
  })

  it('refreshEmbeds：附件新增后重新解析并只改 html；importImage 使用自定义附件目录 / Obsidian 配置', async () => {
    const adapter = createFixtureAdapter({
      binaryFiles: { '设定/附件/late.png': new Uint8Array([1, 2, 3]) },
    })
    const store = makeStore(adapter)
    await store.load()
    const target = nodeByText(store, DOC_A, '临江市')
    expect(store.resolveEmbed('late.png', DOC_A)).toBeNull()
    expect(store.updateNodeMarkdown(DOC_A, target.uid, '临江市 ![[late.png]]')).toBe(true)
    expect(store.getNode(DOC_A, target.uid)?.html).not.toContain('src="app://local/')
    expect(store.getNode(DOC_A, target.uid)?.html).toContain('data-target="late.png"')
    const markdownBefore = store.getNode(DOC_A, target.uid)?.markdown
    await store.refreshEmbeds()
    expect(store.resolveEmbed('late.png', DOC_A)).toBe(adapter.getResourcePath('设定/附件/late.png'))
    expect(store.getNode(DOC_A, target.uid)?.html).toContain('src="app://local/')
    expect(store.getNode(DOC_A, target.uid)?.markdown).toBe(markdownBefore)

    // Obsidian 配置 `./` → 当前笔记目录
    const attachmentAdapter = createFixtureAdapter({ binaryFiles: {} })
    attachmentAdapter.attachmentFolder = './'
    const store2 = makeStore(attachmentAdapter)
    await store2.load()
    const target2 = nodeByText(store2, DOC_A, '临江市')
    const result = await store2.importImage(DOC_A, target2.uid, { data: new Uint8Array([9, 8, 7]), fileName: 'current.png' })
    expect(result?.path).toBe('设定/current.png')
    store2.dispose()

    // settings.attachmentFolder 优先
    const customAdapter = createFixtureAdapter({ binaryFiles: {}, settingsPatch: { attachmentFolder: '素材/图' } })
    const store3 = makeStore(customAdapter)
    await store3.load()
    const target3 = nodeByText(store3, DOC_A, '临江市')
    const result3 = await store3.importImage(DOC_A, target3.uid, { data: new Uint8Array([9, 8]), fileName: 'custom.png' })
    expect(result3?.path).toBe('素材/图/custom.png')
    store.dispose()
    store3.dispose()
  })

  it('外部附件新增事件触发 300ms 防抖 refreshEmbeds（非设定文档变化）', async () => {
    vi.useFakeTimers()
    const adapter = createFixtureAdapter({ includeEmbed: true, emitEvents: true })
    const store = makeStore(adapter)
    await store.load()
    const target = nodeByText(store, DOC_D, '带图')
    expect(store.updateNodeMarkdown(DOC_D, target.uid, '带图 ![[newpic.png]]')).toBe(true)
    await vi.advanceTimersByTimeAsync(400) // 落盘
    expect(store.getNode(DOC_D, target.uid)?.html).toContain('data-target="newpic.png"')
    expect(store.getNode(DOC_D, target.uid)?.html).not.toContain('src="app://local/')

    // 外部新建附件（非设定 .md 路径）→ 300ms 后刷新 embed 缓存
    adapter.setFile('设定/附件/newpic.png', 'fake')
    adapter.emitEvent({ type: 'create', path: '设定/附件/newpic.png' })
    await vi.advanceTimersByTimeAsync(200)
    expect(store.resolveEmbed('newpic.png', DOC_D)).toBeNull()
    await vi.advanceTimersByTimeAsync(150)
    expect(store.resolveEmbed('newpic.png', DOC_D)).toBe(adapter.getResourcePath('设定/附件/newpic.png'))
    expect(store.getNode(DOC_D, target.uid)?.html).toContain('src="app://local/')
    store.dispose()
  })
})

/* ============================================================================
 * 折叠 / 导航 / UI / 浮层
 * ========================================================================== */

describe('LoreStore 折叠、导航与 UI 状态', () => {
  async function loaded() {
    const adapter = createFixtureAdapter()
    const store = makeStore(adapter)
    await store.load()
    return { adapter, store }
  }

  const largePath = '设定/航线.md'
  const largeText = '- 港口 ^harbor\n' + Array.from({ length: 90 }, (_, i) =>
    `  - 航线${i} ^route${i}\n    - 终点${i} ^end${i}\n`).join('')

  it('首次直接进入大导图才按规模折叠，全部展开后跨文档和重载都保留', async () => {
    const adapter = createFixtureAdapter({ files: { [largePath]: largeText } })
    const store = makeStore(adapter)
    await store.load()
    store.selectDocument(largePath, { view: 'map' })
    expect(store.state.foldedUids.size).toBe(90)
    store.foldToLevel(largePath, Infinity)
    store.selectDocument(DOC_A)
    expect(store.state.foldedUids.has('b:lingneng')).toBe(true)
    store.selectDocument(largePath)
    expect(store.state.foldedUids.size).toBe(0)
    await store.save()
    store.dispose()
    const reopened = makeStore(adapter)
    await reopened.load()
    expect(reopened.state.view).toBe('map')
    expect(reopened.state.ui.folded[largePath]).toEqual([])
    expect(reopened.state.foldedUids.size).toBe(0)
    expect(await adapter.read(largePath)).toBe(largeText)
    reopened.dispose()
  })

  it('大纲转导图沿用折叠状态，即使选中项在已收起的分支中', async () => {
    const adapter = createFixtureAdapter({ files: { [largePath]: largeText } })
    const store = makeStore(adapter)
    await store.load()
    store.selectNode(largePath, 'b:end3', { reveal: false })
    store.setView('map')
    expect(store.state.foldedUids.size).toBe(0)
    store.setFold(largePath, 'b:route3', true)
    store.setFold(largePath, 'b:route6', true)
    store.setView('write')
    store.setView('map')
    await store.save()
    store.dispose()
    const reopened = makeStore(adapter)
    await reopened.load()
    expect(reopened.state.activeUid).toBe('b:end3')
    expect([...reopened.state.foldedUids]).toEqual(['b:route3', 'b:route6'])
    reopened.toggleFold(largePath, 'b:route3')
    reopened.toggleFold(largePath, 'b:route6')
    await reopened.save()
    await reopened.reload()
    expect(reopened.state.ui.folded[largePath]).toEqual([])
    reopened.dispose()
  })

  it('兼容旧版没有折叠键的全展开笔记，保留已保存的视口和阅读位置', async () => {
    const data = basePluginData()
    data.ui.view = 'map'
    data.ui.positions[largePath] = { scrollTop: 340 }
    const adapter = createFixtureAdapter({ pluginData: data, files: { [largePath]: largeText } })
    const store = makeStore(adapter)
    await store.load()
    store.selectDocument(largePath)
    expect(store.state.foldedUids.size).toBe(0)
    expect(store.state.ui.positions[largePath].scrollTop).toBe(340)
    store.dispose()
  })

  it('恢复旧版导图时只要有视口或上次活动文档记录，也不重置全展开状态', async () => {
    for (const active of [true, false]) {
      const data = basePluginData()
      data.ui.view = 'map'
      if (active) data.ui.activeDocPath = largePath
      else data.ui.mapViews[largePath] = { panX: 170, panY: -250, zoom: 0.8 }
      const adapter = createFixtureAdapter({ pluginData: data, files: { [largePath]: largeText } })
      const store = makeStore(adapter)
      await store.load()
      if (!active) store.selectDocument(largePath)
      expect(store.state.activeIndex?.live.length).toBe(181)
      expect(store.state.foldedUids.size).toBe(0)
      store.dispose()
    }
  })

  it('尚未打开的文档也能明确记住全部展开，不依赖滚动位置', async () => {
    const adapter = createFixtureAdapter({ files: { [largePath]: largeText } })
    const store = makeStore(adapter)
    await store.load()
    store.unfoldAll(largePath)
    await store.save()
    store.dispose()
    const reopened = makeStore(adapter)
    await reopened.load()
    expect(reopened.state.ui.positions[largePath]).toBeUndefined()
    reopened.selectDocument(largePath, { view: 'map' })
    expect(reopened.state.foldedUids.size).toBe(0)
    reopened.dispose()
  })

  it('大纲折叠：toggleFold / setFold / foldAll / unfoldAll / foldToLevel 与 foldedByDoc / foldedUids 同步', async () => {
    const { store } = await loaded()
    const changming = nodeByText(store, DOC_A, '长明共和国')
    const guojia = nodeByText(store, DOC_A, '国家概括')
    const cmKey = uiKeyOf(store, DOC_A, changming.uid)
    expect(cmKey.startsWith('w:')).toBe(true)

    // 默认折叠来自 ui.folded（甲：#lingneng）
    expect(store.state.foldedUids.has('b:lingneng')).toBe(true)
    expect(store.state.foldedUids.has(changming.uid)).toBe(false)

    store.toggleFold(DOC_A, changming.uid)
    expect(store.state.foldedUids.has(changming.uid)).toBe(true)
    expect(store.state.ui.folded[DOC_A]).toContain(cmKey)
    expect(store.state.foldedByDoc[DOC_A].has(changming.uid)).toBe(true)

    store.setFold(DOC_A, changming.uid, false)
    expect(store.state.foldedUids.has(changming.uid)).toBe(false)
    expect(store.state.ui.folded[DOC_A] ?? []).not.toContain(cmKey)

    // foldAll = loreFoldedIdsForLevel(..., 1)：折叠所有有子节点的节点
    store.foldAll(DOC_A)
    expect(store.state.foldedByDoc[DOC_A].has(changming.uid)).toBe(true)
    expect(store.state.foldedByDoc[DOC_A].has(guojia.uid)).toBe(true)

    // foldToLevel(2)：展开到第 2 级 → 根层展开，折叠深度 1 的 国家概括
    store.foldToLevel(DOC_A, 2)
    expect(store.state.foldedByDoc[DOC_A].has(changming.uid)).toBe(false)
    expect(store.state.foldedByDoc[DOC_A].has(guojia.uid)).toBe(true)

    store.unfoldAll(DOC_A)
    expect(store.state.foldedUids.size).toBe(0)
    expect(store.state.ui.folded[DOC_A]).toEqual([])

    store.foldToLevel(DOC_A, 1)
    expect(store.state.foldedByDoc[DOC_A].has(changming.uid)).toBe(true)
    store.foldToLevel(DOC_A, Infinity)
    expect(store.state.foldedUids.size).toBe(0)

    // 非活动文档折叠互不影响 active foldedUids
    const yi = idxOf(store, DOC_B).roots[0]
    store.setFold(DOC_B, yi.uid, true)
    expect(store.state.foldedByDoc[DOC_B].has(yi.uid)).toBe(true)
    expect(store.state.foldedUids.has(yi.uid)).toBe(false)
    expect(store.state.ui.folded[DOC_B]).toEqual([uiKeyOf(store, DOC_B, yi.uid)])
    store.dispose()
  })

  it('导航树折叠与大纲折叠互不干扰；collapseNavUnrelated 只写 ui.navFold', async () => {
    const { store } = await loaded()
    const foldedBefore = JSON.stringify(store.state.ui.folded)
    expect(store.state.navFoldKeys.has(DOC_B)).toBe(true)

    store.setNavDocFold(DOC_B, false)
    expect(store.state.navFoldKeys.has(DOC_B)).toBe(false)
    store.toggleNavDocFold(DOC_B)
    expect(store.state.navFoldKeys.has(DOC_B)).toBe(true)

    const changming = nodeByText(store, DOC_A, '长明共和国')
    const cmKey = uiKeyOf(store, DOC_A, changming.uid)
    store.toggleNavNodeFold(DOC_A, changming.uid)
    expect(store.state.navFoldKeys.has(`${DOC_A}#${cmKey}`)).toBe(true)
    expect(JSON.stringify(store.state.ui.folded)).toBe(foldedBefore)

    store.setNavNodeFold(DOC_A, changming.uid, false)
    expect(store.state.navFoldKeys.has(`${DOC_A}#${cmKey}`)).toBe(false)
    // 初始数据中仍有甲#b:lingneng，清空该文档的导航折叠项后一并移除
    store.clearNavFold(DOC_A)
    expect(store.state.navFoldKeys.has(DOC_B)).toBe(true)
    expect([...store.state.navFoldKeys].some((key) => key.startsWith(`${DOC_A}#`))).toBe(false)

    // collapseNavUnrelated：有活动路径 → 折叠无关分支
    store.selectNode(DOC_A, changming.uid)
    store.collapseNavUnrelated(DOC_A)
    const navKeys = [...store.state.navFoldKeys].filter((key) => key.startsWith(`${DOC_A}#`))
    expect(navKeys.length).toBeGreaterThan(0)
    expect(JSON.stringify(store.state.ui.folded)).toBe(foldedBefore) // 大纲折叠不受影响

    store.clearNavFold()
    expect(store.state.navFoldKeys.size).toBe(0)
    store.dispose()
  })

  it('同步导航：selectDocument / selectNode / setView / openLocation / goBack / goForward', async () => {
    const { store } = await loaded()
    const linjiang = nodeByText(store, DOC_A, '临江市')
    const b1 = nodeByText(store, DOC_B, 'B1')

    // 初始 historyBack 有一条旧位置
    expect(store.state.ui.historyBack).toHaveLength(1)

    // selectNode 跨文档：同一调用栈内切文档并选中，记录旧位置
    store.selectNode(DOC_B, b1.uid)
    expect(store.state.activeDocPath).toBe(DOC_B)
    expect(store.state.activeUid).toBe(b1.uid)
    expect(store.state.ui.activeDocPath).toBe(DOC_B)
    expect(store.state.ui.activeBlockId).toBeNull()
    expect(store.state.ui.activeWeakKey).toMatch(/^w:/)
    expect(store.state.ui.historyBack.at(-1)?.docPath).toBe(DOC_A)
    expect(store.state.ui.historyBack.at(-1)?.blockId).toBe('lingneng')
    expect(store.state.ui.historyBack).toHaveLength(2)
    expect(store.state.revealTick).toBeGreaterThan(0)

    // goBack / goForward
    store.goBack()
    expect(store.state.activeDocPath).toBe(DOC_A)
    expect(store.state.activeUid).toBe('b:lingneng')
    expect(store.state.ui.historyForward.length).toBe(1)
    store.goForward()
    expect(store.state.activeDocPath).toBe(DOC_B)
    expect(store.state.activeUid).toBe(b1.uid)

    // recordHistory:false 不压栈；reveal:false 不递增 revealTick
    const backLen = store.state.ui.historyBack.length
    const tick = store.state.revealTick
    store.selectNode(DOC_A, linjiang.uid, { recordHistory: false, reveal: false })
    expect(store.state.ui.historyBack).toHaveLength(backLen)
    expect(store.state.revealTick).toBe(tick)
    expect(store.state.activeUid).toBe(linjiang.uid)
    expect(store.state.ui.activeWeakKey).toBe(uiKeyOf(store, DOC_A, linjiang.uid))

    // setView 记录旧位置并清空前进栈
    store.selectNode(DOC_A, linjiang.uid)
    store.setView('map')
    expect(store.state.view).toBe('map')
    expect(store.state.ui.view).toBe('map')
    expect(store.state.ui.historyForward).toHaveLength(0)
    const back = store.state.ui.historyBack.pop() as { view: string; docPath: string }
    expect(back.view).toBe('write')
    expect(back.docPath).toBe(DOC_A)

    // openLocation：按 blockId / weakKey 定位
    store.openLocation({ view: 'write', docPath: DOC_A, blockId: 'lingneng', weakKey: null })
    expect(store.state.view).toBe('write')
    expect(store.state.activeUid).toBe('b:lingneng')
    const weakKey = uiKeyOf(store, DOC_A, linjiang.uid)
    store.openLocation({ view: 'map', docPath: DOC_A, blockId: null, weakKey }, { recordHistory: false })
    expect(store.state.activeUid).toBe(linjiang.uid)
    expect(store.state.view).toBe('map')

    // selectDocument(null) 清空；keepSearch:false 清空搜索词
    store.setSearchQuery('临江')
    store.selectDocument(null, { keepSearch: false })
    expect(store.state.activeDocPath).toBeNull()
    expect(store.state.activeUid).toBeNull()
    expect(store.state.searchQuery).toBe('')

    // setScope / setNavFocus / setSearchQuery / clearSearch
    store.setScope('all')
    expect(store.state.scope).toBe('all')
    store.selectDocument(DOC_A)
    store.setNavFocus(DOC_A, 'b:lingneng')
    expect(store.state.navFocus).toEqual({ docPath: DOC_A, uid: 'b:lingneng' })
    // 切换到其他设定集后，旧目录的聚焦/下钻分支必须清理，否则新文档目录被遮挡。
    store.selectDocument(DOC_B)
    expect(store.state.navFocus).toBeNull()
    store.selectDocument(DOC_A)
    store.setNavFocus(DOC_A, 'b:lingneng')
    expect(store.state.navFocus).toEqual({ docPath: DOC_A, uid: 'b:lingneng' })
    store.setNavFocus(DOC_A, null)
    expect(store.state.navFocus).toBeNull()
    store.setSearchQuery('国家')
    expect(store.state.searchResult.hits.length).toBeGreaterThan(0)
    expect(store.state.ui.query).toBe('国家')
    store.clearSearch()
    expect(store.state.searchQuery).toBe('')
    expect(store.state.searchResult.hits).toHaveLength(0)
    store.dispose()
  })

  it('UI 状态（列宽夹紧/复位、收起、导图设置、滚动、缩放、引用面板）保存并在新 store 恢复', async () => {
    const adapter = createFixtureAdapter()
    const store = makeStore(adapter)
    await store.load()

    store.setPaneWidth('nav', 9999)
    expect(store.state.ui.widths.nav).toBeLessThanOrEqual(360)
    store.setPaneWidth('detail', 350)
    expect(store.state.ui.widths.detail).toBe(350)
    store.resetPaneWidth('detail')
    expect(store.state.ui.widths.detail).toBe(348)
    store.resetPaneWidth('nav')
    store.setPaneClosed('detail', true)
    store.setTreeDirection('single')
    store.setTreeEdgeStyle('elbow')
    store.setScrollPosition(DOC_B, { scrollTop: 88, scrollLeft: 12, anchorBlockId: 'B1' })
    store.setMapViewport(DOC_B, { zoom: 2, panX: 5 })
    store.setLinksOpen(true)
    store.setReferenceTab('relations')
    store.toggleFold(DOC_A, nodeByText(store, DOC_A, '长明共和国').uid)
    store.setNavDocFold(DOC_B, true)
    store.setSearchQuery('页链')

    await store.save()
    expect(adapter.saveCount).toBeGreaterThanOrEqual(1)
    store.dispose()

    const reloaded = makeStore(adapter)
    await reloaded.load()
    expect(reloaded.state.ui.widths).toEqual({ nav: 220, detail: 348 })
    expect(reloaded.state.ui.detailClosed).toBe(true)
    expect(reloaded.state.ui.treeDirection).toBe('single')
    expect(reloaded.state.ui.treeEdgeStyle).toBe('elbow')
    expect(reloaded.state.ui.positions[DOC_B]).toEqual({ scrollTop: 88, scrollLeft: 12, anchorBlockId: 'B1' })
    expect(reloaded.state.ui.mapViews[DOC_B]).toEqual({ zoom: 2, panX: 5, panY: 0 })
    expect(reloaded.state.ui.linksOpen).toBe(true)
    expect(reloaded.state.ui.referenceTab).toBe('relations')
    expect(reloaded.state.foldedByDoc[DOC_A].has(nodeByText(reloaded, DOC_A, '长明共和国').uid)).toBe(true)
    expect(reloaded.state.navFoldKeys.has(DOC_B)).toBe(true)
    expect(reloaded.state.searchQuery).toBe('页链')
    expect(reloaded.state.searchResult.hits.some((hit) => hit.node.text.includes('页链'))).toBe(true)
    reloaded.dispose()
  })

  it('浮层：互斥组单例、peek 独立、拖动与关闭', async () => {
    const { store } = await loaded()
    const target = { docPath: DOC_A, uid: 'b:lingneng' }

    store.openTagPanel(target, 10, 20)
    expect(store.state.overlays.tagPanel).toMatchObject({ x: 10, y: 20, target })
    store.openRelationPanel(target, 30, 40, 'rel_00000001')
    expect(store.state.overlays.tagPanel).toBeNull()
    expect(store.state.overlays.relationPanel?.focusRelationId).toBe('rel_00000001')

    store.openLinkPicker({ docPath: DOC_A, nodeUid: 'b:lingneng', x: 5, y: 6, replaceRange: { start: 0, end: 2 } })
    expect(store.state.overlays.relationPanel).toBeNull()
    store.setLinkPickerQuery('角色')
    expect(store.state.overlays.linkPicker?.query).toBe('角色')

    store.openContextMenu({
      x: 50,
      y: 60,
      target: { anchor: 'row', docPath: DOC_A, nodeUid: 'b:lingneng', selectedUids: ['b:lingneng'] },
    })
    expect(store.state.overlays.linkPicker).toBeNull()
    expect(store.state.overlays.contextMenu?.target.anchor).toBe('row')

    // peek 独立：打开 peek 不关闭 contextMenu
    store.openPeek({ kind: 'note', path: NOTE }, 70, 80, { pinned: true })
    expect(store.state.overlays.contextMenu).toBeTruthy()
    expect(store.state.overlays.peek).toMatchObject({ x: 70, y: 80, pinned: true })

    // 拖动
    store.moveOverlay('peek', 100, 110)
    expect(store.state.overlays.peek).toMatchObject({ x: 100, y: 110 })
    store.moveOverlay('tagPanel', 1, 2) // 未打开 → 无操作

    store.closeOverlay('contextMenu')
    expect(store.state.overlays.contextMenu).toBeNull()
    store.closePeek()
    expect(store.state.overlays.peek).toBeNull()

    store.openTagPanel(target, 0, 0)
    store.openPeek({ kind: 'set', docPath: DOC_B }, 0, 0)
    store.closeAllOverlays()
    expect(store.state.overlays).toEqual({
      tagPanel: null,
      relationPanel: null,
      linkPicker: null,
      contextMenu: null,
      peek: null,
    })
    store.dispose()
  })
})

/* ============================================================================
 * 回归：合并自连关系 / 跨文档 selectDocument 的 uid 冲突
 * ========================================================================== */

describe('回归修复：关系与跨文档选择', () => {
  it('R-5 mergeNodes：把 source 端点关系改指 target 后剔除变成 target→target 的自连关系', async () => {
    const adapter = createFixtureAdapter()
    const store = makeStore(adapter)
    await store.load()
    const changming = nodeByText(store, DOC_A, '长明共和国')
    const linjiang = nodeByText(store, DOC_A, '临江市')
    // 两个节点互相指向：合并后两条关系都会改指为 changming→changming
    const rel1 = await store.addRelation({
      from: { kind: 'node', docPath: DOC_A, uid: changming.uid },
      to: { kind: 'node', docPath: DOC_A, uid: linjiang.uid },
      label: '互指甲',
    })
    const rel2 = await store.addRelation({
      from: { kind: 'node', docPath: DOC_A, uid: linjiang.uid },
      to: { kind: 'node', docPath: DOC_A, uid: changming.uid },
      label: '互指乙',
    })
    expect(rel1).toBeTruthy()
    expect(rel2).toBeTruthy()

    expect(store.mergeNodes(DOC_A, linjiang.uid, changming.uid, '长明共和国与临江市')).toBe(true)
    const selfRelations = store.state.meta.relations.filter(
      (relation) =>
        relation.from.kind === 'node' &&
        relation.to.kind === 'node' &&
        relation.from.docPath === relation.to.docPath &&
        relation.from.blockId === relation.to.blockId
    )
    expect(selfRelations).toEqual([])
    expect(store.state.meta.relations.some((relation) => relation.label === '互指甲')).toBe(false)
    expect(store.state.meta.relations.some((relation) => relation.label === '互指乙')).toBe(false)
    // 无关关系（lingneng→乙篇）不受影响
    expect(store.state.meta.relations.some((relation) => relation.id === 'rel_00000001')).toBe(true)
    store.dispose()
  })

  it('R-8 selectDocument：跨文档不沿用同序号 uid（nX 每篇独立），按 anchorBlockId 回退', async () => {
    const E_DOC = '设定/戊篇.md'
    const E_TEXT = ['- 戊一', '- 戊二', '- 戊三', '- 戊四', '- 戊五', ''].join('\n')
    const adapter = createFixtureAdapter({ files: { [E_DOC]: E_TEXT } })
    const store = makeStore(adapter)
    await store.load()
    const eIndex = idxOf(store, E_DOC)
    expect(eIndex.live.map((node) => node.uid)).toEqual(['n1', 'n2', 'n3', 'n4', 'n5'])
    const eLast = nodeByText(store, E_DOC, '戊五')
    expect(eLast.uid).toBe('n5')
    // 甲设定集的 n5（临江市）与戊篇 n5 是不同节点
    expect(idxOf(store, DOC_A).byId.get('n5')?.text).toBe('临江市')

    store.setScrollPosition(DOC_A, { scrollTop: 50, anchorBlockId: 'lingneng' })
    store.selectDocument(E_DOC)
    store.selectNode(E_DOC, 'n5', { reveal: false })
    expect(store.state.activeUid).toBe('n5')

    // 跨文档切换到甲：不得误选同序号的 n5，应使用 positions 的 anchorBlockId
    store.selectDocument(DOC_A)
    expect(store.state.activeUid).toBe('b:lingneng')
    expect(store.state.activeNode?.text).toBe('【灵能】')
    expect(store.state.ui.positions[DOC_A]?.anchorBlockId).toBe('lingneng')

    // 同一文档内再次 selectDocument：保留 activeUid
    store.selectDocument(DOC_A)
    expect(store.state.activeUid).toBe('b:lingneng')

    // 目标文档无 anchor 且同序号 uid 存在 → 置空，不得误选
    const eSecond = nodeByText(store, E_DOC, '戊二')
    const bHasSameUid = idxOf(store, DOC_B).byId.has(eSecond.uid)
    expect(bHasSameUid).toBe(true)
    store.selectDocument(E_DOC)
    store.selectNode(E_DOC, eSecond.uid, { reveal: false })
    expect(store.state.activeUid).toBe(eSecond.uid)
    store.selectDocument(DOC_B)
    expect(store.state.activeUid).toBeNull()
    store.dispose()
  })
})
