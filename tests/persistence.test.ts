/**
 * 持久化安全测试：VaultIO（防抖 / 首次备份 / 自身写入回声抑制 / CAS 冲突 / 事件过滤）+
 * LoreStore 外部事件处理（外部修改冲突与两种解决、外部新建/删除/重命名迁移、data.json 防抖与 save()）。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ObsidianVaultAdapter, VaultIO, WriteConflictError, type VaultIOHooks } from '../src/store/vault-io'
import { MemoryVaultAdapter } from '../src/store/memory-adapter'
import { createLoreStore } from '../src/store/lore-store'
import { DEFAULT_SETTINGS, type LoreSettings } from '../src/settings'
import { hashText } from '../src/core/hash'
import type { LorePluginData, LoreWriteConflict } from '../src/core/types'

const DOC_A = '设定/甲.md'
const DOC_B = '设定/乙.md'
const NOTE = '人物/某角色.md'

const A_TEXT = ['# 甲', '', '- 甲一 ^lingneng', '- 甲二', ''].join('\n')
const B_TEXT = ['# 乙篇', '- B1', '# 丙篇', '- C1', ''].join('\n')
const NOTE_TEXT = '# 某角色\n\n正文。\n'

function settings(patch: Partial<LoreSettings> = {}): LoreSettings {
  return { ...DEFAULT_SETTINGS, ...patch }
}

function baseData(): LorePluginData {
  return {
    version: 1,
    settings: settings(),
    meta: {
      nodes: {
        [`${DOC_A}#lingneng`]: { tags: ['能力'] },
        [`${DOC_B}#rl-bbbbbb`]: { tags: ['乙标签'] },
      },
      tagMeta: { 能力: { weight: 'key', createdAt: 100 } },
      relations: [
        {
          id: 'rel_00000001',
          from: { kind: 'node', docPath: DOC_A, blockId: 'lingneng' },
          to: { kind: 'set', docPath: DOC_B },
          label: '控制',
        },
        {
          id: 'rel_00000002',
          from: { kind: 'set', docPath: DOC_A },
          to: { kind: 'note', path: NOTE },
          label: '关联',
        },
        {
          id: 'rel_00000003',
          from: { kind: 'set', docPath: DOC_B },
          to: { kind: 'note', path: NOTE },
          label: '提及',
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
      scope: 'all',
      navFold: [DOC_B, `${DOC_A}#b:lingneng`],
      folded: { [DOC_A]: ['b:lingneng'] },
      widths: { nav: 220, list: 300, detail: 348 },
      navClosed: false,
      listClosed: false,
      detailClosed: false,
      treeDirection: 'single',
      treeEdgeStyle: 'elbow',
      query: '',
      linksOpen: false,
      referenceTab: 'backlinks',
      positions: { [DOC_A]: { scrollTop: 10, anchorBlockId: 'lingneng' } },
      mapViews: { [DOC_A]: { zoom: 1, panX: 0, panY: 0 } },
      historyBack: [{ view: 'write', docPath: DOC_A, blockId: null, weakKey: null }],
      historyForward: [],
    },
  }
}

function createAdapter(extra: { pluginData?: unknown; files?: Record<string, string>; emitEvents?: boolean } = {}): MemoryVaultAdapter {
  return new MemoryVaultAdapter({
    files: { [DOC_A]: A_TEXT, [DOC_B]: B_TEXT, [NOTE]: NOTE_TEXT, ...(extra.files ?? {}) },
    pluginData: extra.pluginData === undefined ? baseData() : extra.pluginData,
    emitEvents: extra.emitEvents ?? true,
  })
}

function makeStore(adapter: MemoryVaultAdapter, extra: { settings?: LoreSettings } = {}) {
  return createLoreStore({ adapter, settings: extra.settings ?? settings() })
}

async function settle(ms = 25): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
  await Promise.resolve()
}

function nodeByText(store: ReturnType<typeof createLoreStore>, docPath: string, text: string) {
  return store.state.indexes[docPath]?.live.find((node) => node.text === text || node.text.startsWith(text)) ?? null
}

afterEach(() => {
  vi.useRealTimers()
})

/* ============================================================================
 * VaultIO 单元测试
 * ========================================================================== */

describe('VaultIO 写入安全', () => {
  function hooksSpy() {
    const events = {
      success: [] as Array<{ docPath: string; text: string; hash: string; stat: unknown }>,
      conflicts: [] as LoreWriteConflict[],
      errors: [] as Array<{ docPath: string; message: string }>,
      creates: [] as string[],
      modifies: [] as string[],
      deletes: [] as string[],
      renames: [] as Array<[string, string]>,
    }
    const hooks: VaultIOHooks = {
      onWriteSuccess: (docPath, text, hash, stat) => events.success.push({ docPath, text, hash, stat }),
      onWriteConflict: (conflict) => events.conflicts.push(conflict),
      onWriteError: (docPath, message) => events.errors.push({ docPath, message }),
      onExternalCreate: (path) => events.creates.push(path),
      onExternalModify: (path) => events.modifies.push(path),
      onExternalDelete: (path) => events.deletes.push(path),
      onExternalRename: (oldPath, newPath) => events.renames.push([oldPath, newPath]),
    }
    return { hooks, events }
  }

  it('350ms 防抖合并待写；flush / flushAll 立即写入；成功后回调并记录哈希', async () => {
    vi.useFakeTimers()
    const adapter = new MemoryVaultAdapter({ files: { '设定/a.md': 'old' } })
    const { hooks, events } = hooksSpy()
    const io = new VaultIO({ adapter, settings: () => settings(), hooks, now: () => 1000 })

    const base = hashText('old')
    io.scheduleWrite('设定/a.md', 'v1', base)
    io.scheduleWrite('设定/a.md', 'v2', base)
    expect(io.pendingCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(adapter.getFile('设定/a.md')).toBe('old')
    await vi.advanceTimersByTimeAsync(260)
    expect(adapter.getFile('设定/a.md')).toBe('v2')
    expect(io.pendingCount()).toBe(0)
    expect(events.success).toHaveLength(1)
    expect(events.success[0]).toMatchObject({ docPath: '设定/a.md', text: 'v2', hash: hashText('v2') })
    expect(adapter.backups).toHaveLength(1)
    expect(adapter.backups[0].text).toBe('old')
    expect(events.errors).toHaveLength(0)
    expect(events.conflicts).toHaveLength(0)

    // flushAll 立即写入
    io.scheduleWrite('设定/a.md', 'v3', hashText('v2'))
    await io.flushAll()
    expect(adapter.getFile('设定/a.md')).toBe('v3')
    expect(io.pendingCount()).toBe(0)
    expect(events.success).toHaveLength(2)
    io.dispose()
  })

  it('首次写入前备份：失败则中止写入并保留待写；重试成功；backupEnabled=false 跳过备份', async () => {
    const adapter = new MemoryVaultAdapter({ files: { '设定/a.md': 'old' } })
    const { hooks, events } = hooksSpy()
    const io = new VaultIO({ adapter, settings: () => settings(), hooks })
    adapter.failNextBackups = 1
    io.scheduleWrite('设定/a.md', 'v1', hashText('old'))
    await io.flush('设定/a.md')
    expect(events.errors.at(-1)?.message).toContain('备份失败')
    expect(adapter.getFile('设定/a.md')).toBe('old')
    expect(io.pendingCount()).toBe(1)
    expect(adapter.backups).toHaveLength(0)

    await io.flush('设定/a.md')
    expect(adapter.getFile('设定/a.md')).toBe('v1')
    expect(adapter.backups).toHaveLength(1)
    expect(adapter.backups[0].text).toBe('old')
    expect(io.pendingCount()).toBe(0)

    // 第二次写入不再备份
    io.scheduleWrite('设定/a.md', 'v2', hashText('v1'))
    await io.flush('设定/a.md')
    expect(adapter.backups).toHaveLength(1)
    expect(adapter.getFile('设定/a.md')).toBe('v2')
    io.dispose()

    // 关闭备份
    const adapter2 = new MemoryVaultAdapter({ files: { '设定/a.md': 'old' } })
    const spy2 = hooksSpy()
    const io2 = new VaultIO({ adapter: adapter2, settings: () => settings({ backupEnabled: false }), hooks: spy2.hooks })
    io2.scheduleWrite('设定/a.md', 'v1', hashText('old'))
    await io2.flush('设定/a.md')
    expect(adapter2.backups).toHaveLength(0)
    expect(adapter2.getFile('设定/a.md')).toBe('v1')
    expect(spy2.events.errors).toHaveLength(0)
    io2.dispose()
  })

  it('自身写入标记：markSelfWrite / isSelfWrite 哈希比对', () => {
    const adapter = new MemoryVaultAdapter({ files: { '设定/a.md': 'old' } })
    const { hooks } = hooksSpy()
    const io = new VaultIO({ adapter, settings: () => settings(), hooks })
    io.markSelfWrite('设定/a.md', 'written')
    expect(io.isSelfWrite('设定/a.md', 'written')).toBe(true)
    expect(io.isSelfWrite('设定/a.md', 'other')).toBe(false)
    expect(io.isSelfWrite('设定/b.md', 'written')).toBe(false)
    io.dispose()
  })

  it('CAS 冲突：外部修改磁盘后写回中止、触发 conflict（不覆盖），rebase 后可重试写入', async () => {
    const adapter = new MemoryVaultAdapter({ files: { '设定/a.md': 'old' } })
    const { hooks, events } = hooksSpy()
    const io = new VaultIO({ adapter, settings: () => settings(), hooks })
    io.scheduleWrite('设定/a.md', 'mine', hashText('old'))
    adapter.setFile('设定/a.md', 'external')

    await io.flush('设定/a.md')
    expect(adapter.getFile('设定/a.md')).toBe('external') // 未覆盖
    expect(io.pendingCount()).toBe(1) // 待写保留
    expect(events.success).toHaveLength(0)
    expect(events.conflicts).toHaveLength(1)
    expect(events.conflicts[0]).toMatchObject({
      docPath: '设定/a.md',
      expectedHash: hashText('old'),
      diskHash: hashText('external'),
      diskText: 'external',
      reason: 'external-modify',
    })

    // 重新以磁盘当前内容为基线 → 写入成功
    io.rebase('设定/a.md', hashText('external'))
    await io.flush('设定/a.md')
    expect(adapter.getFile('设定/a.md')).toBe('mine')
    expect(events.success).toHaveLength(1)
    expect(io.pendingCount()).toBe(0)

    // WriteConflictError 类型
    const err = new WriteConflictError('设定/a.md', 'x', 'y')
    expect(err).toBeInstanceOf(Error)
    expect(err.name).toBe('WriteConflictError')
    io.dispose()
  })

  it('待写期间文件消失：flush 触发 missing-file 冲突且不重建文件', async () => {
    const adapter = new MemoryVaultAdapter({ files: { '设定/a.md': 'old' } })
    const { hooks, events } = hooksSpy()
    const io = new VaultIO({ adapter, settings: () => settings(), hooks })
    io.scheduleWrite('设定/a.md', 'mine', hashText('old'))
    adapter.files.delete('设定/a.md')
    await io.flush('设定/a.md')
    expect(events.conflicts).toHaveLength(1)
    expect(events.conflicts[0]).toMatchObject({ reason: 'missing-file', diskText: '', diskHash: '' })
    expect(await adapter.exists('设定/a.md')).toBe(false)
    expect(io.pendingCount()).toBe(1)
    // discard 丢弃待写
    io.discard('设定/a.md')
    expect(io.pendingCount()).toBe(0)
    io.dispose()
  })

  it('subscribe 只转发设定文件夹内 .md 的 create/modify/delete/rename（隐藏目录与排除前缀忽略）', () => {
    const adapter = new MemoryVaultAdapter({
      files: { '设定/a.md': 'a', '其他/b.md': 'b', '设定/附件/x.md': 'x', '设定/.hidden/h.md': 'h' },
    })
    const { hooks, events } = hooksSpy()
    const io = new VaultIO({ adapter, settings: () => settings(), hooks })
    const unsub = io.subscribe('设定', ['设定/附件'])

    adapter.externalModify('设定/a.md', 'a2')
    adapter.externalModify('其他/b.md', 'b2')
    adapter.externalCreate('设定/c.md', 'c')
    adapter.externalCreate('设定/.hidden/new.md', 'h')
    adapter.externalCreate('设定/附件/x.md', 'x2')
    adapter.externalCreate('设定/附件/pic.png', 'p')
    adapter.externalModify('设定/图片.png', 'p')
    expect(events.modifies).toEqual(['设定/a.md'])
    expect(events.creates).toEqual(['设定/c.md'])

    adapter.externalDelete('设定/c.md')
    expect(events.deletes).toEqual(['设定/c.md'])

    // rename：设定内 → 设定内；设定内 → 设定外；设定外 → 设定内；无关重命名忽略
    adapter.externalRename('设定/a.md', '设定/a2.md')
    adapter.externalRename('设定/a2.md', '归档/a2.md')
    adapter.externalCreate('归档/z.md', 'z')
    adapter.externalRename('归档/z.md', '设定/z.md')
    adapter.externalRename('其他/b.md', '其他/b2.md')
    expect(events.renames).toEqual([
      ['设定/a.md', '设定/a2.md'],
      ['设定/a2.md', '归档/a2.md'],
    ])
    expect(events.creates).toEqual(['设定/c.md', '设定/z.md'])

    // 取消订阅后不再转发
    unsub()
    adapter.externalModify('设定/z.md', 'z2')
    expect(events.modifies).toEqual(['设定/a.md'])
    io.dispose()
  })

  it('ObsidianVaultAdapter 可在无 obsidian 运行时的 Node 环境导入（仅 type-only import obsidian）', () => {
    expect(typeof ObsidianVaultAdapter).toBe('function')
    expect(typeof VaultIO).toBe('function')
  })
})

/* ============================================================================
 * LoreStore 外部事件与冲突
 * ========================================================================== */

describe('LoreStore 持久化安全与外部事件', () => {
  it('自身写入回声：modify 事件与自身写入同哈希时不重载、不重置历史；外部写回相同内容也忽略', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const node = nodeByText(store, DOC_A, '甲二') as NonNullable<ReturnType<typeof nodeByText>>
    expect(store.updateNodeMarkdown(DOC_A, node.uid, '甲二（本地）')).toBe(true)
    await store.save()
    await settle()
    const diskAfter = adapter.getFile(DOC_A) as string
    expect(diskAfter).toContain('甲二（本地）')
    expect(store.state.canUndo).toBe(true)
    expect(store.state.conflict).toBeNull()
    expect(store.state.docsByPath[DOC_A].source.hash).toBe(hashText(diskAfter))
    expect(nodeByText(store, DOC_A, '甲二（本地）')?.uid).toBe(node.uid)
    expect(adapter.backups).toHaveLength(1)
    expect(adapter.backups[0].text).toBe(A_TEXT)

    // 外部把磁盘改回与内存完全一致的内容 → 忽略（无冲突、无重载）
    const warningsBefore = store.state.warnings
    adapter.externalModify(DOC_A, diskAfter)
    await settle()
    expect(store.state.conflict).toBeNull()
    expect(store.state.warnings).toBe(warningsBefore)
    expect(store.state.canUndo).toBe(true)

    // 第二次保存不再备份
    expect(store.updateNodeMarkdown(DOC_A, node.uid, '甲二（本地2）')).toBe(true)
    await store.save()
    expect(adapter.backups).toHaveLength(1)
    store.dispose()
  })

  it('外部修改（无本地修改）：静默重解析并保留持久标题模式与激活节点；不写回', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const writesBefore = adapter.writes.length
    const externalText = ['# 甲', '', '- 甲一 ^lingneng', '- 甲二外部改', '- 新增行', ''].join('\n')
    adapter.externalModify(DOC_A, externalText)
    await settle(30)

    expect(store.state.conflict).toBeNull()
    expect(nodeByText(store, DOC_A, '甲二外部改')).toBeTruthy()
    expect(nodeByText(store, DOC_A, '新增行')).toBeTruthy()
    expect(store.state.docsByPath[DOC_A].title).toBe('甲')
    expect(store.state.docsByPath[DOC_A].titleSource).toBe('h1')
    expect(store.state.activeUid).toBe('b:lingneng')
    expect(store.state.activeNode?.blockId).toBe('lingneng')
    expect(store.state.activeNode?.tags).toEqual(['能力'])
    expect(store.state.docsByPath[DOC_A].source.text).toBe(externalText)
    // 不写回、不刷 data.json
    expect(adapter.writes.slice(writesBefore).filter((entry) => entry.op !== 'modify' && entry.op !== 'process')).toHaveLength(0)
    expect(adapter.writes.slice(writesBefore).some((entry) => entry.op === 'process')).toBe(false)
    store.dispose()
  })

  it('外部修改（有本地待写）：检测冲突不覆盖；resolveConflict(reload) 放弃本地并重载', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const node = nodeByText(store, DOC_A, '甲二') as NonNullable<ReturnType<typeof nodeByText>>
    store.updateNodeMarkdown(DOC_A, node.uid, '本地修改')
    expect(store.state.pendingWriteCount).toBeGreaterThan(0)

    const externalText = ['# 甲', '', '- 甲一 ^lingneng', '- 甲二外部改', ''].join('\n')
    adapter.externalModify(DOC_A, externalText)
    await settle(10)
    expect(store.state.conflict).not.toBeNull()
    expect(store.state.conflict?.docPath).toBe(DOC_A)
    expect(store.state.conflict?.reason).toBe('external-modify')
    expect(store.state.conflict?.expectedHash).toBe(hashText(A_TEXT))
    expect(store.state.conflict?.diskHash).toBe(hashText(externalText))
    expect(store.state.conflict?.diskText).toBe(externalText)
    // 本地修改仍在，磁盘仍是外部内容
    expect(nodeByText(store, DOC_A, '本地修改')).toBeTruthy()
    expect(adapter.getFile(DOC_A)).toBe(externalText)

    await store.resolveConflict('reload')
    expect(store.state.conflict).toBeNull()
    expect(store.state.pendingWriteCount).toBe(0)
    expect(nodeByText(store, DOC_A, '本地修改')).toBeNull()
    expect(nodeByText(store, DOC_A, '甲二外部改')).toBeTruthy()
    expect(adapter.getFile(DOC_A)).toBe(externalText)
    // 保存后磁盘仍为外部内容（未被本地覆盖）
    await store.save()
    expect(adapter.getFile(DOC_A)).toBe(externalText)
    store.dispose()
  })

  it('外部修改（有本地待写）：resolveConflict(overwrite) 先备份磁盘内容再以本地内容覆盖', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const node = nodeByText(store, DOC_A, '甲二') as NonNullable<ReturnType<typeof nodeByText>>
    store.updateNodeMarkdown(DOC_A, node.uid, '本地修改')
    const externalText = ['# 甲', '', '- 甲一 ^lingneng', '- 甲二外部改', ''].join('\n')
    adapter.externalModify(DOC_A, externalText)
    await settle(10)
    expect(store.state.conflict?.diskText).toBe(externalText)

    await store.resolveConflict('overwrite')
    expect(store.state.conflict).toBeNull()
    expect(store.state.pendingWriteCount).toBe(0)
    const finalText = adapter.getFile(DOC_A) as string
    expect(finalText).toContain('本地修改')
    expect(finalText).not.toContain('甲二外部改')
    const overwriteBackup = adapter.backups.find((item) => item.label === 'conflict-overwrite')
    expect(overwriteBackup).toBeTruthy()
    expect(overwriteBackup?.text).toBe(externalText)
    expect(store.state.docsByPath[DOC_A].source.text).toBe(finalText)
    expect(store.state.saveError).toBeNull()
    await store.save()
    store.dispose()
  })

  it('写回时 CAS 失败进入冲突（不自动重试覆盖）；overwrite 以磁盘当前哈希为基线写入', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const node = nodeByText(store, DOC_A, '甲二') as NonNullable<ReturnType<typeof nodeByText>>
    store.updateNodeMarkdown(DOC_A, node.uid, '本地修改')
    const externalText = ['# 甲', '', '- 甲一 ^lingneng', '- 甲二外部改', ''].join('\n')
    adapter.setFile(DOC_A, externalText) // 不派发 modify 事件，模拟保存瞬间被外部改动

    await store.save()
    expect(store.state.conflict?.reason).toBe('external-modify')
    expect(store.state.conflict?.diskText).toBe(externalText)
    expect(adapter.getFile(DOC_A)).toBe(externalText) // 未覆盖
    expect(store.state.pendingWriteCount).toBeGreaterThan(0)
    expect(nodeByText(store, DOC_A, '本地修改')).toBeTruthy()

    await store.resolveConflict('overwrite')
    expect(store.state.conflict).toBeNull()
    expect(adapter.getFile(DOC_A)).toContain('本地修改')
    expect(adapter.backups.some((item) => item.label === 'conflict-overwrite' && item.text === externalText)).toBe(true)
    store.dispose()
  })

  it('待写期间文件被删除：missing-file 冲突；overwrite 重建文件', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const node = nodeByText(store, DOC_A, '甲二') as NonNullable<ReturnType<typeof nodeByText>>
    store.updateNodeMarkdown(DOC_A, node.uid, '本地修改')
    adapter.files.delete(DOC_A) // 静默删除（不派发事件）

    await store.save()
    expect(store.state.conflict?.reason).toBe('missing-file')
    expect(await adapter.exists(DOC_A)).toBe(false)

    await store.resolveConflict('overwrite')
    expect(store.state.conflict).toBeNull()
    expect(await adapter.exists(DOC_A)).toBe(true)
    expect(adapter.getFile(DOC_A)).toContain('本地修改')
    expect(store.state.saveError).toBeNull()
    await store.save()
    store.dispose()
  })

  it('首次备份失败中止写入；saveError 暴露且保留待写；重试成功后清空', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const node = nodeByText(store, DOC_A, '甲二') as NonNullable<ReturnType<typeof nodeByText>>
    adapter.failNextBackups = 1
    store.updateNodeMarkdown(DOC_A, node.uid, '本地修改')
    await store.save()
    expect(adapter.getFile(DOC_A)).toBe(A_TEXT)
    expect(store.state.saveError).toContain('备份失败')
    expect(store.state.pendingWriteCount).toBeGreaterThan(0)
    expect(adapter.backups).toHaveLength(0)

    await store.save()
    expect(adapter.getFile(DOC_A)).toContain('本地修改')
    expect(adapter.backups).toHaveLength(1)
    expect(adapter.backups[0].text).toBe(A_TEXT)
    expect(store.state.pendingWriteCount).toBe(0)
    expect(store.state.saveError).toBeNull()
    store.dispose()
  })

  it('外部新建设定笔记：解析入内存、登记 titleMode、不自动选中、防抖保存 data.json', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const activeBefore = store.state.activeDocPath
    adapter.externalCreate('设定/新集.md', '# 新集\n\n- 条目一\n- 条目二\n')
    await settle(40)
    expect(store.state.docsByPath['设定/新集.md']).toBeTruthy()
    expect(store.state.meta.docs?.['设定/新集.md']?.titleMode).toBe('lone-h1')
    const doc = store.state.docsByPath['设定/新集.md']
    expect(doc.title).toBe('新集')
    expect(doc.nodes).toHaveLength(2)
    expect(store.state.activeDocPath).toBe(activeBefore) // 已有 activeDoc，不自动切换
    await store.save()
    const saved = adapter.savedSnapshots.at(-1) as LorePluginData
    expect(saved.meta.docs?.['设定/新集.md']?.titleMode).toBe('lone-h1')
    store.dispose()
  })

  it('外部删除设定笔记：元数据/关系/文档信息移入 orphans；UI 清理；active 回退；cleanupOrphanData 清理', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    expect(store.state.meta.relations).toHaveLength(3)
    expect(store.state.meta.nodes[`${DOC_B}#rl-bbbbbb`]).toBeTruthy()

    adapter.externalDelete(DOC_B)
    await settle(40)
    expect(store.state.docsByPath[DOC_B]).toBeUndefined()
    expect(store.state.indexes[DOC_B]).toBeUndefined()
    expect(store.state.meta.nodes[`${DOC_B}#rl-bbbbbb`]).toBeUndefined()
    expect(store.state.meta.docs?.[DOC_B]).toBeUndefined()
    const orphans = store.state.meta.orphans
    expect(orphans?.nodes[`${DOC_B}#rl-bbbbbb`]?.value).toEqual({ tags: ['乙标签'] })
    expect(orphans?.nodes[`${DOC_B}#rl-bbbbbb`]?.deletedAt).toBeTypeOf('number')
    expect(Object.keys(orphans?.relations ?? {}).sort()).toEqual(['rel_00000001', 'rel_00000003'])
    expect(orphans?.docs?.[DOC_B]?.value).toEqual({ titleMode: 'none' })
    // 活跃关系只剩 set甲 → note
    expect(store.state.meta.relations.map((relation) => relation.id)).toEqual(['rel_00000002'])
    // UI 清理
    expect(store.state.ui.navFold.some((key) => key === DOC_B || key.startsWith(`${DOC_B}#`))).toBe(false)
    expect(store.state.navFoldKeys.has(DOC_B)).toBe(false)

    await store.save()
    const saved = adapter.savedSnapshots.at(-1) as LorePluginData
    expect(saved.meta.orphans?.docs?.[DOC_B]).toBeTruthy()
    expect(saved.meta.relations).toHaveLength(1)

    const cleaned = await store.cleanupOrphanData()
    expect(cleaned).toEqual({ removedRelations: 0, removedOrphanNodes: 1, removedOrphanRelations: 2, removedOrphanDocs: 1 })
    expect(store.state.meta.orphans).toEqual({ nodes: {}, relations: {}, docs: {} })
    store.dispose()
  })

  it('外部删除当前活动文档：active 回退到剩余文档', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    expect(store.state.activeDocPath).toBe(DOC_A)
    adapter.externalDelete(DOC_A)
    await settle(40)
    expect(store.state.activeDocPath).toBe(DOC_B)
    expect(store.state.activeUid).toBe(store.state.indexes[DOC_B].roots[0]?.uid ?? null)
    expect(store.state.ui.folded[DOC_A]).toBeUndefined()
    expect(store.state.ui.positions[DOC_A]).toBeUndefined()
    expect(store.state.ui.mapViews[DOC_A]).toBeUndefined()
    expect(store.state.ui.historyBack.every((loc) => loc.docPath !== DOC_A)).toBe(true)
    store.dispose()
  })

  it('外部重命名设定笔记：迁移文档/节点/meta 键/docs/关系端点/UI 状态；active 保持', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const newPath = '设定/甲改名.md'
    adapter.externalRename(DOC_A, newPath)
    await settle(50)

    expect(store.state.docsByPath[DOC_A]).toBeUndefined()
    const doc = store.state.docsByPath[newPath]
    expect(doc).toBeTruthy()
    expect(doc.title).toBe('甲') // titleSource h1 → 标题保留
    expect(doc.basename).toBe('甲改名')
    expect(doc.docPath).toBe(newPath)
    expect(doc.nodes.every((node) => node.docPath === newPath)).toBe(true)

    // meta.docs / meta.nodes 键前缀迁移
    expect(store.state.meta.docs?.[newPath]).toEqual({ titleMode: 'lone-h1' })
    expect(store.state.meta.docs?.[DOC_A]).toBeUndefined()
    expect(store.state.meta.nodes[`${newPath}#lingneng`]).toEqual({ tags: ['能力'] })
    expect(store.state.meta.nodes[`${DOC_A}#lingneng`]).toBeUndefined()

    // 关系端点迁移：node 端点 & set 端点；note 端点不变
    const rel1 = store.state.meta.relations.find((relation) => relation.id === 'rel_00000001')
    const rel2 = store.state.meta.relations.find((relation) => relation.id === 'rel_00000002')
    expect(rel1?.from).toEqual({ kind: 'node', docPath: newPath, blockId: 'lingneng' })
    expect(rel2?.from).toEqual({ kind: 'set', docPath: newPath })
    expect(rel2?.to).toEqual({ kind: 'note', path: NOTE })

    // UI 迁移
    expect(store.state.activeDocPath).toBe(newPath)
    expect(store.state.ui.activeDocPath).toBe(newPath)
    expect(store.state.activeUid).toBe('b:lingneng')
    expect(store.state.ui.folded[newPath]).toEqual(['b:lingneng'])
    expect(store.state.ui.folded[DOC_A]).toBeUndefined()
    expect(store.state.ui.positions[newPath]).toEqual({ scrollTop: 10, anchorBlockId: 'lingneng' })
    expect(store.state.ui.mapViews[newPath]).toBeTruthy()
    expect(store.state.ui.navFold).toContain(`${newPath}#b:lingneng`)
    expect(store.state.ui.navFold).not.toContain(`${DOC_A}#b:lingneng`)
    expect(store.state.ui.historyBack[0]?.docPath).toBe(newPath)
    expect(store.state.foldedByDoc[newPath].has('b:lingneng')).toBe(true)

    await store.save()
    const saved = adapter.savedSnapshots.at(-1) as LorePluginData
    expect(saved.meta.docs?.[newPath]).toBeTruthy()
    expect(saved.meta.nodes[`${newPath}#lingneng`]).toBeTruthy()
    expect((saved.meta.relations.find((relation) => relation.id === 'rel_00000001')?.from as { docPath: string }).docPath).toBe(newPath)
    // 重命名后链接仍可解析
    expect(await store.openLink('[[#^lingneng|灵能]]', newPath)).toBe(true)
    expect(store.state.activeUid).toBe('b:lingneng')
    store.dispose()
  })

  it('外部重命名到设定文件夹外：按删除做孤儿处理（不删除磁盘文件）', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    adapter.externalRename(DOC_B, '归档/乙.md')
    await settle(50)
    expect(store.state.docsByPath[DOC_B]).toBeUndefined()
    expect(adapter.getFile('归档/乙.md')).toBe(B_TEXT) // 磁盘文件保留
    expect(store.state.meta.orphans?.docs?.[DOC_B]?.value.titleMode).toBe('none')
    expect(store.state.meta.orphans?.nodes[`${DOC_B}#rl-bbbbbb`]).toBeTruthy()
    store.dispose()
  })

  it('重命名时待写重绑到新路径：本地修改随文件迁移并最终写入新路径', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const node = nodeByText(store, DOC_A, '甲二') as NonNullable<ReturnType<typeof nodeByText>>
    store.updateNodeMarkdown(DOC_A, node.uid, '本地修改')
    expect(store.state.pendingWriteCount).toBeGreaterThan(0)

    const newPath = '设定/甲移动.md'
    adapter.externalRename(DOC_A, newPath)
    await settle(80)
    expect(store.state.docsByPath[newPath]).toBeTruthy()
    expect(store.state.docsByPath[DOC_A]).toBeUndefined()
    expect(store.state.activeDocPath).toBe(newPath)

    await store.save()
    const finalText = adapter.getFile(newPath) as string
    expect(finalText).toContain('本地修改')
    expect(adapter.getFile(DOC_A)).toBeUndefined()
    expect(store.state.conflict).toBeNull()
    expect(store.state.pendingWriteCount).toBe(0)
    expect(store.state.docsByPath[newPath].source.text).toBe(finalText)
    store.dispose()
  })

  it('data.json 200ms 防抖保存；save() 立即保存且并发调用共享同一 Promise', async () => {
    vi.useFakeTimers()
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    expect(adapter.saveCount).toBe(0)

    store.setPaneWidth('nav', 300)
    expect(store.state.pendingWriteCount).toBe(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(adapter.saveCount).toBe(0)
    await vi.advanceTimersByTimeAsync(120)
    expect(adapter.saveCount).toBe(1)
    expect(store.state.pendingWriteCount).toBe(0)
    const saved = adapter.savedSnapshots.at(-1) as LorePluginData
    expect(saved.ui.widths.nav).toBe(300)
    expect(saved.version).toBe(1)

    store.setLinksOpen(true)
    const first = store.save()
    const second = store.save()
    expect(first).toBe(second)
    await Promise.all([first, second])
    expect(adapter.saveCount).toBe(2)
    expect(store.state.lastSavedAt).not.toBeNull()

    // 落盘的 data.json 包含最新 ui
    expect((adapter.pluginData as LorePluginData).ui.linksOpen).toBe(true)
    store.dispose()
  })

  it('reload(docPath)：冲刷待写后重读磁盘单篇；不存在的文件按外部删除处理', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const newText = ['# 甲', '', '- 甲一 ^lingneng', '- 磁盘外部改', ''].join('\n')
    adapter.setFile(DOC_A, newText)
    await store.reload({ docPath: DOC_A })
    expect(nodeByText(store, DOC_A, '磁盘外部改')).toBeTruthy()
    expect(store.state.docsByPath[DOC_A].source.text).toBe(newText)
    expect(store.state.activeUid).toBe('b:lingneng')

    // 不存在的文件 → 按外部删除处理
    adapter.files.delete(DOC_B)
    await store.reload({ docPath: DOC_B })
    expect(store.state.docsByPath[DOC_B]).toBeUndefined()
    expect(store.state.meta.orphans?.docs?.[DOC_B]).toBeTruthy()
    store.dispose()
  })

  it('updateSettings：规范化写回 data.json；settingsFolder 变化触发重扫；attachmentFolder 变化刷新 embed', async () => {
    const adapter = createAdapter({
      files: {
        '新设定/新集.md': '# 新集\n\n- 新条目\n',
      },
    })
    const store = makeStore(adapter)
    await store.load()
    expect(store.state.docs.map((doc) => doc.docPath).sort()).toEqual([DOC_A, DOC_B].sort())

    await store.updateSettings({ settingsFolder: '新设定', tabSize: 2 })
    expect(store.state.settings.settingsFolder).toBe('新设定')
    expect(store.state.settings.tabSize).toBe(2)
    expect(store.state.docs.map((doc) => doc.docPath)).toEqual(['新设定/新集.md'])
    const saved = adapter.savedSnapshots.at(-1) as LorePluginData
    expect(saved.settings.settingsFolder).toBe('新设定')
    expect(saved.settings.tabSize).toBe(2)

    // 仅 UI 相关设置变化：不重扫，直接持久化
    await store.updateSettings({ defaultView: 'map' })
    expect(store.state.docs).toHaveLength(1)
    expect((adapter.pluginData as LorePluginData).settings.defaultView).toBe('map')
    expect(store.state.ui.view).toBe('write') // 已有 UI 不被默认值覆盖
    store.dispose()
  })

  /* ---------------- 回归：R-1 重命名后历史快照迁移 ---------------- */

  it('外部重命名后历史快照迁移：undo 不丢关系、meta 写回新路径、文本合并组跟着迁移', async () => {
    const adapter = createAdapter()
    let clock = 1_000_000
    const store = createLoreStore({ adapter, settings: settings(), now: () => clock })
    await store.load()
    const newPath = '设定/甲改名.md'
    const lingneng = nodeByText(store, DOC_A, '甲一')
    const node = nodeByText(store, DOC_A, '甲二')
    expect(lingneng).toBeTruthy()
    expect(node).toBeTruthy()

    // 0) 在另一篇文档（乙）也产生历史快照：其快照收录了跨文档关系 rel_00000001（甲节点→乙设定集）
    store.selectDocument(DOC_B)
    const b1 = nodeByText(store, DOC_B, 'B1')!
    expect(store.updateNodeMarkdown(DOC_B, b1.uid, 'B1改', { group: null })).toBe(true)
    store.selectDocument(DOC_A)

    // 1) 元数据 + 关系（进入历史快照）
    expect(await store.setNodeTags(DOC_A, lingneng!.uid, ['能力', '体系'])).toBe(true)
    const added = await store.addRelation({
      from: { kind: 'node', docPath: DOC_A, uid: lingneng!.uid },
      to: { kind: 'note', path: NOTE },
      label: '新关联',
    })
    expect(added).toBeTruthy()
    // 2) 文本编辑建立合并组：同一 group 的连续输入只压一步
    clock += 10
    expect(store.updateNodeMarkdown(DOC_A, node!.uid, '甲二改一')).toBe(true)
    clock += 10
    expect(store.updateNodeMarkdown(DOC_A, node!.uid, '甲二改二')).toBe(true)
    const beforeRename = store.state.historyDepth.undo
    expect(beforeRename).toBeGreaterThanOrEqual(3)
    await store.save()
    expect(store.state.pendingWriteCount).toBe(0)

    // 3) 外部重命名
    adapter.externalRename(DOC_A, newPath)
    await settle(60)
    expect(store.state.docsByPath[newPath]).toBeTruthy()
    expect(store.state.historyDepth.undo).toBe(beforeRename)

    // 4) 重命名后立即继续文本输入（仍在同一合并窗口）：group 已迁移 → 不新增历史步
    clock += 10
    expect(store.updateNodeMarkdown(newPath, node!.uid, '甲二改三')).toBe(true)
    expect(store.state.historyDepth.undo).toBe(beforeRename)

    // 5) undo：恢复的快照 meta / 关系端点必须落在新路径上
    expect(await store.undo(newPath)).toBe(true)
    expect(store.state.meta.nodes[`${newPath}#lingneng`]).toEqual({ tags: ['能力', '体系'] })
    expect(store.state.meta.nodes[`${DOC_A}#lingneng`]).toBeUndefined()
    const relations = store.state.meta.relations
    expect(relations.some((relation) => relation.id === added!.id)).toBe(true)
    const addedAfterUndo = relations.find((relation) => relation.id === added!.id)
    expect(addedAfterUndo?.from).toEqual({ kind: 'node', docPath: newPath, blockId: lingneng!.blockId })
    expect(relations.some((relation) => relation.id === 'rel_00000001')).toBe(true)
    expect(relations.find((relation) => relation.id === 'rel_00000001')?.from).toEqual({
      kind: 'node',
      docPath: newPath,
      blockId: 'lingneng',
    })
    expect(relations.find((relation) => relation.id === 'rel_00000002')?.from).toEqual({
      kind: 'set',
      docPath: newPath,
    })

    // 6) 落盘后 data.json 也必须是新路径键，不含旧路径
    await store.save()
    const saved = adapter.savedSnapshots.at(-1) as LorePluginData
    expect(saved.meta.nodes[`${newPath}#lingneng`]).toEqual({ tags: ['能力', '体系'] })
    expect(saved.meta.nodes[`${DOC_A}#lingneng`]).toBeUndefined()
    expect(saved.meta.relations.some((relation) => relation.id === added!.id)).toBe(true)

    // 7) 另一篇文档的历史快照里跨文档关系端点也已迁移：在乙文档 undo 不得恢复旧路径关系
    expect(await store.undo(DOC_B)).toBe(true)
    const afterBUndo = store.state.meta.relations
    expect(afterBUndo.find((relation) => relation.id === 'rel_00000001')?.from).toEqual({
      kind: 'node',
      docPath: newPath,
      blockId: 'lingneng',
    })
    expect(
      afterBUndo.some((relation) => relation.from.kind === 'node' && relation.from.docPath === DOC_A)
    ).toBe(false)
    store.dispose()
  })

  /* ---------------- 回归：R-2 写回成功后 dirty 清理与 rawLines 同步 ---------------- */

  it('编辑→save 后 dirty 清零且 rawLines 已刷新；随后外部修改静默重载而非冲突；再次编辑仍不丢内容', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const node = nodeByText(store, DOC_A, '甲二') as NonNullable<ReturnType<typeof nodeByText>>
    expect(store.updateNodeMarkdown(DOC_A, node.uid, '甲二改', { group: null })).toBe(true)
    expect(node.source.dirty).toBe(true)
    await store.save()
    expect(store.state.pendingWriteCount).toBe(0)
    expect(node.source.dirty).toBe(false)
    // rawLines 已刷新为写入后的行（不是旧的“甲二”）
    expect(node.source.rawLines).toEqual(['- 甲二改'])
    expect(adapter.getFile(DOC_A)).toContain('甲二改')

    // 再编辑另一节点并保存：之前节点的内容不得因旧 rawLines 被回退
    const first = nodeByText(store, DOC_A, '甲一') as NonNullable<ReturnType<typeof nodeByText>>
    expect(store.updateNodeMarkdown(DOC_A, first.uid, '甲一改', { group: null })).toBe(true)
    await store.save()
    expect(adapter.getFile(DOC_A)).toContain('甲一改')
    expect(adapter.getFile(DOC_A)).toContain('甲二改')

    // 外部修改：无本地修改/待写 → 应静默重载，而不是报 external-modify 冲突
    const externalText = ['# 甲', '', '- 甲一改 ^lingneng', '- 甲二外部改', ''].join('\n')
    adapter.externalModify(DOC_A, externalText)
    await settle(60)
    expect(store.state.conflict).toBeNull()
    expect(nodeByText(store, DOC_A, '甲二外部改')).toBeTruthy()
    expect(store.state.docsByPath[DOC_A].nodes.every((item) => item.source.dirty === false)).toBe(true)

    // 第二次编辑 → 保存 → 外部修改仍应自动重载
    const node2 = nodeByText(store, DOC_A, '甲二外部改') as NonNullable<ReturnType<typeof nodeByText>>
    expect(store.updateNodeMarkdown(DOC_A, node2.uid, '甲二第二次改', { group: null })).toBe(true)
    await store.save()
    const externalText2 = ['# 甲', '', '- 甲一改 ^lingneng', '- 甲二第二次外部改', ''].join('\n')
    adapter.externalModify(DOC_A, externalText2)
    await settle(60)
    expect(store.state.conflict).toBeNull()
    expect(nodeByText(store, DOC_A, '甲二第二次外部改')).toBeTruthy()
    store.dispose()
  })

  it('冲突 overwrite 写回成功后 dirty 清零；下一次外部修改可自动重载', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()
    const node = nodeByText(store, DOC_A, '甲二') as NonNullable<ReturnType<typeof nodeByText>>
    expect(store.updateNodeMarkdown(DOC_A, node.uid, '本地修改', { group: null })).toBe(true)
    const externalText = ['# 甲', '', '- 甲一 ^lingneng', '- 甲二外部改', ''].join('\n')
    adapter.externalModify(DOC_A, externalText)
    await settle(20)
    expect(store.state.conflict?.reason).toBe('external-modify')

    await store.resolveConflict('overwrite')
    expect(store.state.conflict).toBeNull()
    expect(store.state.docsByPath[DOC_A].nodes.every((item) => item.source.dirty === false)).toBe(true)
    expect(adapter.getFile(DOC_A)).toContain('本地修改')

    const externalText2 = ['# 甲', '', '- 甲一 ^lingneng', '- 甲二再次外部改', ''].join('\n')
    adapter.externalModify(DOC_A, externalText2)
    await settle(60)
    expect(store.state.conflict).toBeNull()
    expect(nodeByText(store, DOC_A, '甲二再次外部改')).toBeTruthy()
    store.dispose()
  })

  /* ---------------- 回归：R-3 备份缓存随外部删除/重建/重命名失效 ---------------- */

  it('外部删除或重命名后同名重建：新文件首次写入前重新备份其原文', async () => {
    const adapter = createAdapter()
    const store = makeStore(adapter)
    await store.load()

    // 首个文件首次写入：备份旧原文
    const node = nodeByText(store, DOC_A, '甲二') as NonNullable<ReturnType<typeof nodeByText>>
    expect(store.updateNodeMarkdown(DOC_A, node.uid, '本地一', { group: null })).toBe(true)
    await store.save()
    expect(adapter.backups).toHaveLength(1)
    expect(adapter.backups[0].text).toBe(A_TEXT)

    // 外部删除 + 同名重建 → 新文件首次写入前必须重新备份新原文
    adapter.externalDelete(DOC_A)
    await settle(40)
    const rebuiltText = ['# 甲', '', '- 新内容', ''].join('\n')
    adapter.externalCreate(DOC_A, rebuiltText)
    await settle(40)
    const rebuiltNode = nodeByText(store, DOC_A, '新内容') as NonNullable<ReturnType<typeof nodeByText>>
    expect(rebuiltNode).toBeTruthy()
    expect(store.updateNodeMarkdown(DOC_A, rebuiltNode.uid, '新内容改', { group: null })).toBe(true)
    await store.save()
    expect(adapter.backups).toHaveLength(2)
    expect(adapter.backups[1].text).toBe(rebuiltText)
    expect(adapter.getFile(DOC_A)).toContain('新内容改')

    // 外部重命名后旧路径同名重建 → 同样必须重新备份
    adapter.externalRename(DOC_A, '设定/甲改名.md')
    await settle(60)
    const recreatedText = ['# 甲重建', '', '- 重建条目', ''].join('\n')
    adapter.externalCreate(DOC_A, recreatedText)
    await settle(40)
    const recreatedNode = nodeByText(store, DOC_A, '重建条目') as NonNullable<ReturnType<typeof nodeByText>>
    expect(recreatedNode).toBeTruthy()
    expect(store.updateNodeMarkdown(DOC_A, recreatedNode.uid, '重建条目改', { group: null })).toBe(true)
    await store.save()
    expect(adapter.backups).toHaveLength(3)
    expect(adapter.backups[2].text).toBe(recreatedText)
    store.dispose()
  })

  /* ---------------- 回归：R-6 外部笔记增删改后的链接缓存刷新 ---------------- */

  it('外部笔记 create/delete/rename 使链接缓存失效并重建 html；refreshLinks() 强制重解析', async () => {
    const LINK_DOC = '设定/链接测试.md'
    const NOTE_2 = '人物/新角色.md'
    const adapter = createAdapter({
      files: {
        [LINK_DOC]: ['- 见 [[人物/新角色]]', ''].join('\n'),
      },
    })
    const store = makeStore(adapter)
    await store.load()
    store.selectDocument(LINK_DOC)
    const linkNode = store.state.indexes[LINK_DOC].live.find((node) => node.markdown.includes('[['))
    expect(linkNode).toBeTruthy()
    store.selectNode(LINK_DOC, linkNode!.uid, { reveal: false })
    expect(store.state.activeOutgoingLinks[0]?.resolved).toBe(false)
    expect(linkNode!.html).toContain('is-unresolved')

    // 1) 文件变化但不派发事件：公共 refreshLinks() 必须强制重解析已缓存键（原来缓存 null 永不刷新）
    adapter.setFile(NOTE_2, '# 新角色\n')
    store.refreshLinks()
    await settle(60)
    expect(store.state.activeOutgoingLinks[0]).toMatchObject({
      kind: 'note',
      resolved: true,
      targetDocPath: NOTE_2,
    })
    expect(linkNode!.html).not.toContain('is-unresolved')

    // 2) 外部删除笔记（非设定文档）：自动失效缓存并重新解析 → 回到 unresolved 且 html 同步
    adapter.externalDelete(NOTE_2)
    await settle(80)
    expect(store.state.activeOutgoingLinks[0]?.resolved).toBe(false)
    expect(linkNode!.html).toContain('is-unresolved')

    // 3) 外部新建笔记（非设定文档）：自动失效缓存并重新解析 → 恢复 resolved + html 更新
    adapter.externalCreate(NOTE_2, '# 新角色\n')
    await settle(80)
    expect(store.state.activeOutgoingLinks[0]).toMatchObject({
      kind: 'note',
      resolved: true,
      targetDocPath: NOTE_2,
    })
    expect(linkNode!.html).not.toContain('is-unresolved')

    // 4) 外部重命名笔记：旧路径失效 → unresolved
    adapter.externalRename(NOTE_2, '人物/另一角色.md')
    await settle(80)
    expect(store.state.activeOutgoingLinks[0]?.resolved).toBe(false)
    expect(linkNode!.html).toContain('is-unresolved')

    // 5) note 端点存在性缓存（noteExistsCache）同样随外部笔记增删刷新
    const noteRel = await store.addRelation({
      from: { kind: 'node', docPath: LINK_DOC, uid: linkNode!.uid },
      to: { kind: 'note', path: '人物/某角色.md' },
      label: '提及',
    })
    expect(noteRel).toBeTruthy()
    store.selectNode(LINK_DOC, linkNode!.uid, { reveal: false })
    expect(store.state.activeRelations.find((view) => view.relation.id === noteRel!.id)?.resolved).toBe(true)
    adapter.externalDelete('人物/某角色.md')
    await settle(80)
    expect(store.state.activeRelations.find((view) => view.relation.id === noteRel!.id)?.resolved).toBe(false)
    adapter.externalCreate('人物/某角色.md', '# 某角色\n\n正文。\n')
    await settle(80)
    expect(store.state.activeRelations.find((view) => view.relation.id === noteRel!.id)?.resolved).toBe(true)
    store.dispose()
  })

  it('CRLF / 多行引用 / 末尾空行：写回成功后 rawLines 对齐且 dirty 清零', async () => {
    const CRLF_DOC = '设定/复杂.md'
    const original = [
      '# 复杂',
      '',
      '- 条目一',
      '  > 引用第一行',
      '  > 引用第二行',
      '',
      '- 条目二',
      '',
      '',
    ].join('\r\n')
    const adapter = createAdapter({ files: { [CRLF_DOC]: original } })
    const store = makeStore(adapter)
    await store.load()
    const doc = store.state.docsByPath[CRLF_DOC]
    expect(doc).toBeTruthy()
    const quote = doc.nodes.find((node) => node.blockType === 'quote')!
    expect(quote).toBeTruthy()
    expect(quote.source.rawLines.length).toBe(2)
    expect(doc.source.trailingBlankLines).toBe(1)

    expect(store.updateNodeMarkdown(CRLF_DOC, quote.uid, '引用第一行改\n引用第二行', { group: null })).toBe(true)
    await store.save()
    expect(doc.nodes.every((node) => node.source.dirty === false)).toBe(true)
    expect(quote.source.rawLines).toEqual(['  > 引用第一行改', '  > 引用第二行'])
    const disk = adapter.getFile(CRLF_DOC) as string
    expect(disk).toContain('引用第一行改')
    expect(disk).toContain('\r\n')

    // 再编辑另一节点保存：多行引用的已写回内容不得回退
    const second = doc.nodes.find((node) => node.text === '条目二')!
    expect(store.updateNodeMarkdown(CRLF_DOC, second.uid, '条目二改', { group: null })).toBe(true)
    await store.save()
    expect(doc.nodes.every((node) => node.source.dirty === false)).toBe(true)
    const disk2 = adapter.getFile(CRLF_DOC) as string
    expect(disk2).toContain('引用第一行改')
    expect(disk2).toContain('条目二改')
    store.dispose()
  })
})
