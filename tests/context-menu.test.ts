import { afterEach, describe, expect, it } from 'vitest'
import { deletionImpact, menuSide, unlinkAt } from '../src/core/context-actions'
import { createLoreStore } from '../src/store/lore-store'
import { MemoryVaultAdapter } from '../src/store/memory-adapter'
import { DEFAULT_SETTINGS } from '../src/settings'
import { insideSelection, menuLinkAt } from '../src/view/common/menu-target'

const dp = '设定/港口.md'
const other = '设定/旧城.md'
const cleanup: Array<() => void> = []
afterEach(() => cleanup.splice(0).forEach(dispose => dispose()))

async function fixture() {
  const adapter = new MemoryVaultAdapter({ files: {
    [dp]: '- 北港 ^port\n  - 引航灯 ^lamp\n    - 灯芯 ^wick\n- 渡口 ^pier\n',
    [other]: '- 南港 ^south\n- 码头 ^dock\n',
  } })
  const store = createLoreStore({ adapter, settings: DEFAULT_SETTINGS })
  await store.load()
  cleanup.push(() => store.dispose())
  store.selectDocument(dp)
  return store
}

describe('情境菜单落点和边界', () => {
  it('按每段文字矩形命中，跨行空白和其他节点不沿用旧选区', () => {
    const range = { collapsed: false, getClientRects: () => [
      { left: 110, right: 200, top: 10, bottom: 30, width: 90 },
      { left: 10, right: 70, top: 30, bottom: 50, width: 60 },
    ] } as unknown as Range
    const field = { contains: () => true } as unknown as HTMLElement
    expect(insideSelection(range, field, 150, 20)).toBe(true)
    expect(insideSelection(range, field, 30, 40)).toBe(true)
    expect(insideSelection(range, field, 80, 40)).toBe(false)
    expect(insideSelection(range, { contains: () => false } as unknown as HTMLElement, 150, 20)).toBe(false)
  })

  it('重复双链只解开右键命中的一次，不改嵌入、转义链接或中文标点', () => {
    const raw = '[[港口#^lamp|引航灯]]'
    const nodes = [raw, '[[旧城]]', raw].map(md => ({ dataset: { md },
      closest: () => ({ querySelectorAll: () => nodes }) }))
    const hit = menuLinkAt({ target: { closest: () => nodes[2] } } as unknown as MouseEvent)
    expect(hit).toEqual({ raw, occurrence: 1 })
    const prefix = '!' + raw + '，\\' + raw + '，' + raw + '和'
    expect(unlinkAt(prefix + raw + '。', raw, 1)).toBe(prefix + '引航灯。')
    expect(unlinkAt(raw, raw, 1)).toBeNull()
  })

  it('侧边有空间时优先向右，靠近右边缘时向左，两边都放不下才在原处切换', () => {
    expect(menuSide(30, 258, 900, 258)).toBe('right')
    expect(menuSide(590, 258, 900, 258)).toBe('left')
    expect(menuSide(8, 258, 340, 258)).toBe('inline')
  })

  it('菜单保留发起标签页、目标文档和具体链接序号，切换菜单后清除旧上下文', async () => {
    const s = await fixture()
    s.openContextMenu({ x: 10, y: 20, target: { anchor: 'map-card', docPath: dp, nodeUid: 'b:port',
      selectedUids: [], viewId: 3, link: { raw: '[[旧城]]', occurrence: 1 } } })
    expect(s.state.overlays.contextMenu?.target.link?.occurrence).toBe(1)
    s.openContextMenu({ x: 20, y: 40, target: { anchor: 'nav', docPath: other, nodeUid: 'b:south',
      selectedUids: ['b:south'], viewId: 4, navFolded: true } })
    expect(s.state.overlays.contextMenu?.target).toMatchObject({ anchor: 'nav', viewId: 4, navFolded: true })
    expect(s.state.overlays.contextMenu?.target.link).toBeUndefined()
    expect(s.state.activeDocPath).toBe(dp)
  })
})

describe('智能删除确认与单次撤销', () => {
  it('清空正文后仍保护批注，确认期间批注改变需重新确认', async () => {
    const store = await fixture()
    store.updateNodeMarkdown(dp, 'b:pier', '')
    store.updateNodeAnnotation(dp, 'b:pier', '保留')
    const impact = () => deletionImpact(store.state.indexes[dp], 'b:pier', [])
    const before = impact()
    expect(before).toMatchObject({ needsConfirmation: true, annotations: 1, descendants: 0 })
    store.updateNodeAnnotation(dp, 'b:pier', '修改')
    expect(impact()?.signature).not.toBe(before?.signature)
    store.updateNodeAnnotation(dp, 'b:pier', '')
    expect(impact()?.needsConfirmation).toBe(false)
  })

  it('普通单节点无需确认，整支按所有后代计数，失效目标不能执行', async () => {
    const store = await fixture()
    const idx = store.state.indexes[dp]
    expect(deletionImpact(idx, 'b:wick', [])?.needsConfirmation).toBe(false)
    expect(deletionImpact(idx, 'b:port', [])).toMatchObject({ descendants: 2, needsConfirmation: true })
    expect(deletionImpact(idx, 'gone', [])).toBeNull()
  })

  it('关系两端位于同一分支只计一次，跨笔记关系也算入影响范围，撤销可恢复', async () => {
    const store = await fixture()
    const endpoint = (uid: string, docPath = dp) => ({ kind: 'node' as const, docPath, uid })
    const rel = await store.addRelation({ from: endpoint('b:lamp'), to: endpoint('b:wick'), label: '组成' })
    const rel2 = await store.addRelation({ from: endpoint('b:south', other), to: endpoint('b:lamp'), label: '照明' })
    expect(rel && rel2).toBeTruthy()
    const idx = store.state.indexes[dp]
    const impact = deletionImpact(idx, 'b:port', store.state.meta.relations)
    expect(impact).toMatchObject({ descendants: 2, relations: 2 })
    expect(deletionImpact(idx, 'b:wick', store.state.meta.relations)).toMatchObject({ descendants: 0, relations: 1, needsConfirmation: true })
    expect(deletionImpact(idx, 'b:port', [{ ...rel!, id: 'changed' }, rel2!])?.signature).not.toBe(impact?.signature)
    expect(store.deleteNode(dp, 'b:port')).toBe(true)
    expect(store.state.meta.relations.length).toBe(0)
    expect(await store.undo(dp)).toBe(true)
    expect(store.state.meta.relations.length).toBe(2)
    expect(store.getNode(dp, 'b:wick')?.text).toBe('灯芯')
  })

  it('跨文档快捷撤销仅撤销目标文档，普通编辑与撤销重做都使旧版本失效', async () => {
    const store = await fixture()
    expect(store.deleteNode(other, 'b:south')).toBe(true)
    const ticket = store.menuHistory(other)
    expect(ticket.canUndo).toBe(true)
    expect(store.updateNodeMarkdown(dp, 'b:lamp', '新灯')).toBe(true)
    expect(store.menuHistory(other).revision).toBe(ticket.revision)
    expect(await store.undo(other)).toBe(true)
    expect(store.state.activeDocPath).toBe(dp)
    expect(store.getNode(dp, 'b:lamp')?.text).toBe('新灯')
    expect(store.getNode(other, 'b:south')?.text).toBe('南港')
    expect(store.menuHistory(other).revision).not.toBe(ticket.revision)
    await store.redo(other)
    const next = store.menuHistory(other).revision
    expect(next).not.toBe(ticket.revision)
    store.updateNodeMarkdown(other, 'b:dock', '新码头')
    expect(store.menuHistory(other).revision).not.toBe(next)
  })
})
