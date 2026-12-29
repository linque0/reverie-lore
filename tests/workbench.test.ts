import { afterEach, describe, expect, it, vi } from 'vitest'
import { TFile, type App, type Editor, type MetadataCache } from 'obsidian'
import { MemoryVaultAdapter } from '../src/store/memory-adapter'
import { createLoreStore } from '../src/store/lore-store'
import { DEFAULT_SETTINGS } from '../src/settings'
import { revealOutlineRow } from '../src/view/common/reveal-row'
import { footerLayout, referenceColumnLimit, statusBarInset } from '../src/core/lore-layout'
import { nodeAtLine, vaultCitations } from '../src/view/common/vault-links'
import { Workbench, LoreSwitcher, captureInsertion, insertSettingLink, jumpToSetting } from '../src/view/workbench'
import { mapImageWidth } from '../src/view/common/image-display'
import { handleLoreHtmlClick } from '../src/view/common/link-click'

vi.mock('../src/view/InlineRichText.vue', () => ({ flushAllLoreEditors: () => true }))

const path = '设定/北境.md'
const source = '# 北境\n- 雾津港 ^port\n  - 渡口\n\n> 第一行\n> 第二行\n'
const cleanup: Array<() => void> = []

async function fixture() {
  const adapter = new MemoryVaultAdapter({ files: { [path]: source } })
  const store = createLoreStore({ adapter, settings: DEFAULT_SETTINGS })
  await store.load()
  cleanup.push(() => store.dispose())
  store.selectNode(path, 'b:port')
  const file = new TFile()
  const openFile = vi.fn()
  const getLeaf = vi.fn(() => ({ openFile }))
  const generateMarkdownLink = vi.fn(() => '链接')
  const app = {
    vault: { getAbstractFileByPath: () => file },
    workspace: { getLeaf },
    fileManager: { generateMarkdownLink },
  } as unknown as App
  const host = new Workbench(app, store, vi.fn(), vi.fn())
  return { store, host, adapter, app, file, getLeaf, openFile, generateMarkdownLink }
}

afterEach(() => {
  cleanup.splice(0).forEach(dispose => dispose())
  vi.unstubAllGlobals()
})

describe('Obsidian 工作台联动', () => {
  it('回到源笔记时定位保存后的行号，不会自动加块 ID', async () => {
    const { host, store, adapter, file, openFile, getLeaf } = await fixture()
    const uid = store.state.activeIndex!.live.find(n => n.text === '渡口')!.uid
    store.selectNode(path, uid)
    await host.source('split')
    expect(getLeaf).toHaveBeenCalledWith('split', 'vertical')
    expect(openFile).toHaveBeenCalledWith(file, { active: true, eState: { line: 2 } })
    expect(await adapter.read(path)).toBe(source)
    const nodes = store.state.activeIndex!.live
    expect(nodeAtLine(nodes, 3)).toBeUndefined()
    expect(nodeAtLine(nodes, 4)?.uid).toBe(nodeAtLine(nodes, 5)?.uid)
    expect(nodeAtLine(nodes, 5)?.blockType).toBe('quote')
    expect(nodeAtLine(nodes, 6)).toBeUndefined()
  })

  it('分栏引用面板给编辑器保留 480px，再窄时移至下方', () => {
    expect(referenceColumnLimit(778, 0)).toBe(297)
    expect(referenceColumnLimit(761, 0)).toBe(280)
    expect(referenceColumnLimit(760, 0)).toBe(0)
    expect(referenceColumnLimit(1100, 220)).toBe(398)
    expect(referenceColumnLimit(982, 220)).toBe(280)
    expect(referenceColumnLimit(981, 220)).toBe(0)
    expect(referenceColumnLimit(1540, 220)).toBe(460)
  })

  it('只在宿主状态栏覆盖本分屏底部时留白', () => {
    const view = { left: 244, top: 78, right: 1796, bottom: 1010 }
    const bar = { left: 1270, top: 981.5, right: 1796, bottom: 1010 }
    expect(statusBarInset(view, bar)).toBe(29)
    expect(statusBarInset({ ...view, right: 1020 }, bar)).toBe(0)
    expect(statusBarInset({ ...view, bottom: 500 }, bar)).toBe(0)
    expect(statusBarInset(view)).toBe(0)
  })

  it('状态栏只覆盖右下角时，底栏贴底并对齐库名栏的实际高度', () => {
    const view = { left: 244, right: 1802.4, top: 78, bottom: 1019.2 }
    const main = { left: 480, right: view.right }
    const bar = { left: 1558.99, right: view.right, top: 986.8, bottom: view.bottom }
    const profile = { left: 44, right: 244, top: 977.5, bottom: view.bottom }
    const layout = footerLayout(view, main, bar, profile)
    expect(layout).toMatchObject({ below: 0, end: 244, detailBottom: 0, compact: false })
    expect(layout.height).toBeCloseTo(41.7)
    expect(footerLayout(view, main, bar).height).toBe(33)
    expect(footerLayout(view, main, undefined, profile).height).toBeCloseTo(41.7)
    expect(footerLayout(view, main, bar, profile, true).below).toBe(33)
  })

  it('引用列和主栏分别避让，状态栏变宽时只让出重叠部分', () => {
    const view = { left: 0, right: 1440, top: 60, bottom: 900 }
    const main = { left: 220, right: 1100 }
    const bar = { left: 1200, right: 1440, top: 872, bottom: 900 }
    expect(footerLayout(view, main, bar)).toMatchObject({ end: 0, below: 0, detailBottom: 28 })
    expect(footerLayout(view, main, { ...bar, left: 910 })).toMatchObject({ end: 190, below: 0, detailBottom: 28 })
    expect(footerLayout({ ...view, bottom: 510 }, main, bar)).toMatchObject({ end: 0, below: 0, detailBottom: 0 })
  })

  it('小分屏优先显示计数和保存状态，放不下时才让出整行', () => {
    const view = { left: 1000, right: 1440, top: 60, bottom: 900 }
    const bar = { left: 1230, right: 1440, top: 872, bottom: 900 }
    expect(footerLayout(view, view, bar)).toMatchObject({ end: 210, below: 0, compact: true })
    expect(footerLayout(view, view, { ...bar, left: 970 })).toMatchObject({ end: 0, below: 28 })
    expect(footerLayout(view, view, { ...bar, left: 1440 })).toMatchObject({ end: 0, below: 0 })
  })

  it('长距离跳转在占位行变高后重新定位，并允许用户中断', () => {
    let top = 18000
    let pending: (() => void) | null = null
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { pending = callback; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => { pending = null })
    const container = {
      clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      scrollBy: (opts: ScrollToOptions) => { top -= opts.top ?? 0 },
    } as HTMLElement
    const row = {
      isConnected: true,
      getBoundingClientRect: () => ({ top, bottom: top + 40, height: 40 }),
    } as HTMLElement
    const tick = () => pending?.()
    const cancel = revealOutlineRow(container, row, () => false)
    expect(top).toBe(280)
    tick()
    tick()
    top += 710
    tick()
    expect(top).toBe(280)
    cancel()
    top += 900
    tick()
    expect(top).toBe(1180)
  })

  it('写入失败时不会复制失效的链接或打开过期的源笔记', async () => {
    const { store, host, generateMarkdownLink, getLeaf } = await fixture()
    vi.spyOn(store, 'save').mockRejectedValue(new Error('保存失败'))
    await host.source('copy')
    await host.source('tab')
    expect(generateMarkdownLink).not.toHaveBeenCalled()
    expect(getLeaf).not.toHaveBeenCalled()
  })

  it('普通双链预览向宿主传递目标块和来源，不将别名放入路径', async () => {
    const { app, host } = await fixture()
    const trigger = vi.fn()
    app.workspace.trigger = trigger
    const targetEl = { dataset: { md: '[[人物/沈砚#^note|别名]]' }, closest: () => null }
    host.preview({ target: { closest: () => targetEl }, relatedTarget: null } as unknown as MouseEvent)
    expect(trigger).toHaveBeenCalledWith('hover-link', expect.objectContaining({
      source: 'reverie-lore', linktext: '人物/沈砚#^note', sourcePath: path, targetEl,
    }))
  })

  it('复制时复用块 ID，使用原生链接生成器，笔记级不带子路径', async () => {
    const { host, file, generateMarkdownLink, adapter } = await fixture()
    const writeText = vi.fn()
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await host.source('copy')
    expect(generateMarkdownLink).toHaveBeenCalledWith(file, '', '#^port', '雾津港')
    expect(writeText).toHaveBeenCalledWith('链接')
    await host.source('copy', path, null)
    expect(generateMarkdownLink).toHaveBeenLastCalledWith(file, '', '', undefined)
    expect(await adapter.read(path)).toBe(source)
  })

  it('右键复制非当前节点时只给目标补一次块 ID，保留当前选择', async () => {
    const { host, store, adapter, file, generateMarkdownLink } = await fixture()
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } })
    const target = nodeAtLine(store.state.activeIndex!.live, 2)!
    await host.source('copy', path, target.uid)
    await host.source('copy', path, target.uid)
    const id = store.getNode(path, target.uid)?.blockId
    expect(id).toBeTruthy()
    expect(generateMarkdownLink).toHaveBeenCalledWith(file, '', '#^' + id, '渡口')
    expect((await adapter.read(path)).split('^' + id)).toHaveLength(2)
    expect(store.state.activeUid).toBe('b:port')
  })

  it('快速跳转按标签列出条目，清除旧筛选，专注状态只在当前叶子生效', async () => {
    const { store, app, host } = await fixture()
    await store.setNodeTags(path, 'b:port', ['夜航'])
    const modal = new LoreSwitcher(app, store, item => jumpToSetting(store, item))
    const item = modal.getItems().find(i => modal.getItemText(i).includes('#夜航'))!
    store.selectNode(path, null)
    store.setSearchQuery('无结果')
    modal.onChooseItem(item)
    expect(store.state.activeUid).toBe('b:port')
    expect(store.state.searchQuery).toBe('')
    host.toggleFocus()
    expect(host.focused.value).toBe(true)
    expect(new Workbench(app, store, vi.fn(), vi.fn()).focused.value).toBe(false)
  })

  it('只对 Ctrl 或 Cmd 点击的双链要求新标签页', async () => {
    const { store } = await fixture()
    const open = vi.spyOn(store, 'openLink').mockResolvedValue(true)
    const raw = '[[#^port|雾津港]]'
    for (const modifier of [{}, { ctrlKey: true }, { metaKey: true }]) {
      const event = { ...modifier, preventDefault() {}, stopPropagation() {},
        target: { closest: (selector: string) => selector.startsWith('span') ? { getAttribute: () => raw } : null },
      } as unknown as MouseEvent
      expect(handleLoreHtmlClick(event, path, store)).toBe(true)
      expect(open).toHaveBeenLastCalledWith(raw, path, Object.keys(modifier).length ? { newLeaf: true } : undefined)
    }
  })

  it('库内来源按文件和块精确匹配，排除设定集、同名异文件与无关笔记', () => {
    const src = '人物/沈砚.md'
    const link = (link: string, line: number) => ({ link, original: '[[' + link + ']]', position: { start: { line } } })
    const getCache = vi.fn(() => ({
      links: [link('北境#^port', 3), link('北境#港口', 4), link('旧/北境#^port', 5)],
      embeds: [link('北境#^other', 6)],
    }))
    const cache = {
      resolvedLinks: { [src]: { [path]: 3 }, '设定/其他.md': { [path]: 1 }, '正文.md': {} },
      getCache,
      getFirstLinkpathDest: (s: string) => ({ path: s === '北境' ? path : '旧/北境.md' }),
    } as unknown as MetadataCache
    const groups = vaultCitations(cache, path, new Set(['设定/其他.md']))
    expect(getCache).toHaveBeenCalledTimes(1)
    expect(groups.get('port')).toEqual([{ path: src, line: 3, text: '[[北境#^port]]' }])
    expect(groups.get('')?.map(v => v.line)).toEqual([4])
    expect(groups.get('other')?.map(v => v.line)).toEqual([6])
  })
})

function draft() {
  let value = '途经渡口'
  const from = { line: 0, ch: 2 }
  const to = { line: 0, ch: 4 }
  const replaceRange = vi.fn()
  const editor = {
    getCursor: (which: string) => which === 'from' ? from : to,
    getSelection: () => '渡口', getValue: () => value, replaceRange,
    setCursor: vi.fn(), focus: vi.fn(), posToOffset: () => 2, offsetToPos: (ch: number) => ({ line: 0, ch }),
  } as unknown as Editor
  const target = captureInsertion(editor, '正文/第一章.md', () => '正文/第一章.md')
  return { target, from, to, replaceRange, change() { value = '改过正文' } }
}

describe('分支、检查器和编辑器联动', () => {
  it('正文选区用作别名，原生生成器接收真实来源路径', async () => {
    const { app, store, file, adapter, generateMarkdownLink } = await fixture()
    const { target, from, to, replaceRange } = draft()
    await insertSettingLink(app, store, { path, uid: 'b:port', text: '港' }, target)
    expect(generateMarkdownLink).toHaveBeenCalledWith(file, '正文/第一章.md', '#^port', '渡口')
    expect(replaceRange).toHaveBeenCalledWith('链接', from, to)
    expect(await adapter.read(path)).toBe(source)
  })
  it('插入缺少块 ID 的条目后该链接已可从磁盘解析', async () => {
    const { app, store, adapter, generateMarkdownLink } = await fixture()
    const entry = nodeAtLine(store.state.activeIndex!.live, 2)!
    const { target } = draft()
    await insertSettingLink(app, store, { path, uid: entry.uid, text: '渡口' }, target)
    const block = store.getNode(path, entry.uid)?.blockId
    expect(block).toBeTruthy()
    expect(await adapter.read(path)).toContain('渡口 ^' + block)
    expect(generateMarkdownLink).toHaveBeenCalledWith(expect.anything(), '正文/第一章.md', '#^' + block, '渡口')
  })
  it('挑选条目期间修改正文或目标失效，不替换旧选区', async () => {
    const { app, store, adapter } = await fixture()
    const input = draft()
    const dest = { path, uid: 'b:port', text: '港', identity: {} }
    await expect(insertSettingLink(app, store, dest, input.target)).rejects.toThrow('设定已变更')
    input.change()
    await expect(insertSettingLink(app, store, dest, input.target)).rejects.toThrow('正文已改变')
    expect(input.replaceRange).not.toHaveBeenCalled()
    expect(await adapter.read(path)).toBe(source)
  })
  it('嵌套分支返回原文位置，中央聚焦不改左侧下钻', async () => {
    const { store, host, adapter } = await fixture()
    const child = nodeAtLine(store.state.activeIndex!.live, 2)!
    store.setNavFocus(path, child.uid)
    host.scrollTop = 256
    host.carets.set(host.caretKey(path, 'b:port'), 2)
    host.enterBranch(path, 'b:port')
    host.enterBranch(path, child.uid)
    expect(store.state.navFocus?.uid).toBe(child.uid)
    host.leaveBranch()
    expect(host.branch.value?.uid).toBe('b:port')
    host.leaveBranch()
    expect(host.branch.value).toBeNull()
    expect(host.resume.value).toMatchObject({ top: 256, caret: 2 })
    expect(await adapter.read(path)).toBe(source)
  })
  it('导图沿用大纲的显示宽度，隐藏后不占图片宽度，恢复时保留原链接', async () => {
    const md = '- ![[a.png|200]] ^img1\n'
    const adapter = new MemoryVaultAdapter({ files: { [path]: md } })
    const store = createLoreStore({ adapter, settings: DEFAULT_SETTINGS })
    await store.load()
    cleanup.push(() => store.dispose())
    const node = store.getNode(path, 'b:img1')!
    expect(mapImageWidth(store, node)).toBe(200)
    for (const [ui, expected] of [[{ width: 320 }, 320], [{ hidden: true }, 0], [null, 200]] as const) {
      expect(await store.setNodeImageUi(path, node.uid, 'a.png', ui)).toBe(true)
      expect(mapImageWidth(store, node)).toBe(expected)
    }
    await store.save()
    expect(await adapter.read(path)).toBe(md)
  })
  it('大纲默认居中，靠左偏好在当前库恢复，切换不改动笔记与工作台数据', async () => {
    const { app, store, host, adapter } = await fixture()
    const before = JSON.stringify(store.state.ui)
    const prefs = new Map<string, unknown>()
    app.loadLocalStorage = k => prefs.get(k)
    app.saveLocalStorage = vi.fn((k, v) => { prefs.set(k, v) })
    const reopen = () => new Workbench(app, store, vi.fn(), vi.fn())
    expect(host.outlineLayout.value).toBe('center')
    host.setOutlineLayout('left')
    host.setOutlineLayout('left')
    expect(app.saveLocalStorage).toHaveBeenCalledTimes(1)
    const restored = reopen()
    expect(restored.outlineLayout.value).toBe('left')
    expect((await fixture()).host.outlineLayout.value).toBe('center')
    restored.toggleOutlineLayout()
    expect(reopen().outlineLayout.value).toBe('center')
    restored.toggleOutlineLayout()
    expect(reopen().outlineLayout.value).toBe('left')
    prefs.set('reverie-lore:outline-layout', 'unknown')
    expect(reopen().outlineLayout.value).toBe('center')
    expect(JSON.stringify(store.state.ui)).toBe(before)
    expect(await adapter.read(path)).toBe(source)
  })
  it('完整工具栏偏好随本库恢复，不需要修改设定或插件数据', async () => {
    const { app, store, host } = await fixture()
    const prefs = new Map<string, unknown>()
    app.loadLocalStorage = k => prefs.get(k)
    app.saveLocalStorage = (k, v) => { prefs.set(k, v) }
    expect(host.compact.value).toBe(true)
    host.toggleToolbar()
    const reopened = new Workbench(app, store, vi.fn(), vi.fn())
    expect(reopened.compact.value).toBe(false)
    reopened.toggleToolbar()
    expect(new Workbench(app, store, vi.fn(), vi.fn()).compact.value).toBe(true)
  })
  it('在折叠分支内临时展开和收起，不改原文折叠记录', async () => {
    const { store, host } = await fixture()
    store.setFold(path, 'b:port', true)
    const before = JSON.stringify(store.state.ui.folded)
    host.enterBranch(path, 'b:port')
    expect(host.outlineFolds(path).has('b:port')).toBe(false)
    host.toggleOutlineFold(path, 'b:port')
    expect(host.outlineFolds(path).has('b:port')).toBe(true)
    host.toggleOutlineFold(path, 'b:port')
    host.leaveBranch()
    expect(host.outlineFolds(path).has('b:port')).toBe(true)
    expect(JSON.stringify(store.state.ui.folded)).toBe(before)
  })
  it('页头在当前分支下追加，选择外部条目会解除范围限制', async () => {
    const { store, host } = await fixture()
    host.enterBranch(path, 'b:port')
    const id = host.append(path)
    expect(id).toBeTruthy()
    expect(store.getNode(path, id!)?.parentId).toBe('b:port')
    const outside = store.state.activeIndex!.live.find(n => n.blockType === 'quote')!
    store.selectNode(path, outside.uid)
    host.reconcileBranch()
    expect(host.branch.value).toBeNull()
  })
  it('固定条目的引用独立查询，不切换当前编辑节点', async () => {
    const { store } = await fixture()
    const other = store.state.activeIndex!.live.find(n => n.blockType === 'quote')!
    store.selectNode(path, other.uid)
    expect(store.inspectLinks(path, 'b:port').relations).toEqual([])
    expect(store.state.activeUid).toBe(other.uid)
  })
})


describe('大纲定位缓存和滚动进度', () => {
  it('点击同文档内条目时复用折叠集合，更新文本时重新计算弱键', async () => {
    const { store } = await fixture()
    const child = nodeAtLine(store.state.activeIndex!.live, 2)!
    store.setFold(path, 'b:port', true)
    const folded = store.state.foldedUids
    store.selectNode(path, child.uid, { recordHistory: false, reveal: false })
    const before = store.state.ui.activeWeakKey
    expect(before).toMatch(/^w:/)
    expect(store.state.foldedUids).toBe(folded)
    expect(store.updateNodeMarkdown(path, child.uid, '变更后的渡口')).toBe(true)
    expect(store.state.ui.activeWeakKey).not.toBe(before)
    expect(store.state.foldedUids.has('b:port')).toBe(true)
  })
  it('重载保留顶部条目和像素偏移，旧式滚动位置不会沿用过期锚点', async () => {
    const { store } = await fixture()
    store.setScrollPosition(path, { scrollTop: 830, rowKey: 'b:port', rowOffset: 15.5 })
    await store.save()
    await store.reload()
    expect(store.state.ui.positions[path]).toMatchObject({ scrollTop: 830, rowKey: 'b:port', rowOffset: 15.5 })
    store.setScrollPosition(path, { scrollTop: 0 })
    expect(store.state.ui.positions[path].rowKey).toBeUndefined()
    expect(store.state.ui.positions[path].rowOffset).toBeUndefined()
  })
})
