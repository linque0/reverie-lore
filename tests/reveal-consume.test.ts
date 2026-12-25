/**
 * 跨视图 reveal 请求消费记录测试（R-7）。
 *
 * 组件在 Node 环境无法直接挂载（vitest 未配置 DOM / Vue 插件），这里用 Vue 自定义渲染器
 * （`createRenderer`，无 DOM）模拟 WriteView / TreeMap 的挂载与 watcher 行为，验证：
 * - `selectNode(..., { switchView, reveal:true })` / `openLocation({ view, ... })` 在同一同步调用栈内
 *   先改 view 再递增 revealTick，新挂载的面板通过 isRevealPending 能发现并消费待处理请求；
 * - 切走视图时旧面板的 watcher 不会抢先消费属于新视图的 reveal；
 * - 面板消费后不再重复触发；普通视图切换（tick 未变）不会产生新的 pending。
 */

import { describe, expect, it } from 'vitest'
import {
  createRenderer,
  defineComponent,
  h,
  nextTick,
  onMounted,
  watch,
  type Component,
} from 'vue'
import { createLoreStore } from '../src/store/lore-store'
import { MemoryVaultAdapter } from '../src/store/memory-adapter'
import { DEFAULT_SETTINGS } from '../src/settings'
import { isRevealPending, markRevealConsumed } from '../src/view/common/reveal-consume'
import type { LoreStore } from '../src/core/contracts'

const DOC = '设定/甲.md'
const TEXT = ['# 甲', '', '- 条一', '- 条二', ''].join('\n')

interface HostNode {
  type: string
  text?: string
  parent: HostNode | null
  children: HostNode[]
}

function makeRenderer() {
  function detach(node: HostNode): void {
    const parent = node.parent
    if (!parent) return
    const index = parent.children.indexOf(node)
    if (index >= 0) parent.children.splice(index, 1)
    node.parent = null
  }
  return createRenderer<HostNode, HostNode>({
    patchProp() {
      /* no attrs needed */
    },
    insert(child, parent, anchor) {
      if (child.parent) detach(child)
      child.parent = parent
      const at = anchor ? parent.children.indexOf(anchor) : -1
      if (at >= 0) parent.children.splice(at, 0, child)
      else parent.children.push(child)
    },
    remove(child) {
      detach(child)
    },
    createElement(type) {
      return { type, parent: null, children: [] }
    },
    createText(text) {
      return { type: '#text', text, parent: null, children: [] }
    },
    createComment(text) {
      return { type: '#comment', text, parent: null, children: [] }
    },
    setText(node, text) {
      node.text = text
    },
    setElementText(el, text) {
      el.children = text ? [{ type: '#text', text, parent: el, children: [] }] : []
    },
    parentNode(node) {
      return node.parent
    },
    nextSibling(node) {
      const parent = node.parent
      if (!parent) return null
      const index = parent.children.indexOf(node)
      return index >= 0 ? parent.children[index + 1] ?? null : null
    },
  })
}

function probeComponent(kind: 'write' | 'map', store: LoreStore, events: string[]): Component {
  return defineComponent({
    name: `RevealProbe-${kind}`,
    setup() {
      const hadPending = store.state.view === kind && isRevealPending(store)
      if (hadPending) markRevealConsumed(store)
      watch(
        () => store.state.revealTick,
        () => {
          if (store.state.view !== kind) return
          markRevealConsumed(store)
          events.push(`${kind}:watch`)
        }
      )
      onMounted(() => {
        if (hadPending) events.push(`${kind}:mount`)
      })
      return () => h('div', kind)
    },
  })
}

async function makeStore(): Promise<{ store: LoreStore; adapter: MemoryVaultAdapter }> {
  const adapter = new MemoryVaultAdapter({
    files: { [DOC]: TEXT },
    pluginData: {
      version: 1,
      settings: { ...DEFAULT_SETTINGS },
      meta: {
        nodes: {},
        tagMeta: {},
        relations: [],
        docs: { [DOC]: { titleMode: 'lone-h1' } },
        orphans: { nodes: {}, relations: {}, docs: {} },
      },
      ui: {
        view: 'detail',
        activeDocPath: DOC,
        activeBlockId: null,
        activeWeakKey: null,
        scope: 'all',
        navFold: [],
        folded: {},
        widths: { nav: 220, list: 300, detail: 348 },
        navClosed: false,
        listClosed: false,
        detailClosed: false,
        treeDirection: 'single',
        treeEdgeStyle: 'elbow',
        query: '',
        linksOpen: false,
        referenceTab: 'backlinks',
        positions: {},
        mapViews: {},
        historyBack: [],
        historyForward: [],
      },
    },
  })
  const store = createLoreStore({ adapter, settings: { ...DEFAULT_SETTINGS } })
  await store.load()
  return { store, adapter }
}

describe('view：跨视图 reveal 消费记录', () => {
  it('跨视图切换后 reveal 保持 pending 直到新面板挂载消费；旧面板 watcher 不抢先消费', async () => {
    const { store } = await makeStore()
    expect(store.state.view).toBe('detail')
    expect(isRevealPending(store)).toBe(false)
    const uid = store.state.activeUid
    expect(uid).toBe('n1')

    // 1) 详情页「在条目中定位」：先 setView('write') 再 revealTick++（同一同步调用栈），
    //    旧详情视图无消费者；新挂载的 WriteView 必须发现 pending 并消费。
    store.selectNode(DOC, uid!, { switchView: 'write', reveal: true })
    expect(store.state.view).toBe('write')
    expect(isRevealPending(store)).toBe(true)

    const renderer = makeRenderer()
    const events: string[] = []
    const writeRoot: HostNode = { type: 'root', parent: null, children: [] }
    const writeApp = renderer.createApp({ render: () => h(probeComponent('write', store, events)) })
    writeApp.mount(writeRoot)
    await nextTick()
    expect(events).toEqual(['write:mount'])
    expect(isRevealPending(store)).toBe(false)

    // 2) 普通视图切换（tick 不变）不产生新的 pending
    store.setView('map')
    store.setView('write')
    expect(isRevealPending(store)).toBe(false)

    // 3) 「查看导图」：setView('map') 后 selectNode(..., { reveal:true })。
    //    此时 WriteView 的 watcher 可能先在调度队列中执行；因 view 已是 map，它不得消费请求。
    store.setView('map')
    store.selectNode(DOC, uid!, { reveal: true })
    expect(store.state.view).toBe('map')
    expect(isRevealPending(store)).toBe(true)
    await nextTick()
    expect(events).toEqual(['write:mount']) // 旧 WriteView 未抢消费
    expect(isRevealPending(store)).toBe(true)
    writeApp.unmount()

    // 新挂载的 TreeMap 消费 pending
    const mapRoot: HostNode = { type: 'root', parent: null, children: [] }
    const mapApp = renderer.createApp({ render: () => h(probeComponent('map', store, events)) })
    mapApp.mount(mapRoot)
    await nextTick()
    expect(events).toEqual(['write:mount', 'map:mount'])
    expect(isRevealPending(store)).toBe(false)

    // 4) 同视图（已挂载）reveal → watcher 正常触发并标记消费
    store.selectNode(DOC, 'n2', { reveal: true })
    await nextTick()
    expect(events).toEqual(['write:mount', 'map:mount', 'map:watch'])
    expect(isRevealPending(store)).toBe(false)

    // 5) openLocation 跨视图（Peek「进入目标」/ 历史返回）：同样保持 pending 直到新面板消费
    store.openLocation({ view: 'write', docPath: DOC, blockId: null, weakKey: null, uid: 'n1' })
    expect(store.state.view).toBe('write')
    expect(isRevealPending(store)).toBe(true)
    mapApp.unmount() // 旧 map 面板卸载（watcher 已因 view 不匹配未消费）
    expect(isRevealPending(store)).toBe(true)
    const writeRoot2: HostNode = { type: 'root', parent: null, children: [] }
    const writeApp2 = renderer.createApp({ render: () => h(probeComponent('write', store, events)) })
    writeApp2.mount(writeRoot2)
    await nextTick()
    expect(events.at(-1)).toBe('write:mount')
    expect(isRevealPending(store)).toBe(false)

    writeApp2.unmount()
    store.dispose()
  })
})
