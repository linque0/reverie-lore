/**
 * 设定工作台视图（ItemView）：把 Vue 应用挂载到 Obsidian 叶子中。
 *
 * 生命周期（docs/CONTRACTS.md 3.5 / 5.1）：
 * - onOpen：等待插件级 store 就绪 → `createApp(LoreShell)` → `provideLoreStore(app, store)` →
 *   `app.mount(mountEl)`（store 仍为 loading 时由 LoreShell 按 `state.status` 渲染加载/错误/就绪）；
 * - onClose：unmount Vue 应用、移除挂载点、释放观察器，并冲刷 store 尚未写回的修改（save 幂等）；
 *   store 归插件所有，视图关闭时不 dispose，插件 onunload 才 dispose。
 *
 * 多实例策略（契约明确为「插件级单例 store + 每叶子独立 Vue 应用」）：
 * - 同一插件内只有一个 `LoreStore`（main.ts::onload 创建），所有 LoreView 叶子共享它；
 * - 每个叶子各自 createApp(LoreShell) 并分别注入同一个 store（provide 作用域是 Vue 应用而非全局），
 *   因此多个工作台标签页/分屏可同时打开且状态实时一致（选中、视图、折叠、浮层均以 store 为准）；
 * - 组件不得缓存第二份可写状态；本视图不持有业务状态（不存 activeDoc / 折叠 / 滚动），
 *   所以重复 onOpen / 多实例不会互相覆盖；浮层在全插件范围内单例（由 store.overlays 保证）。
 * - 注意：store.overlays 为全局单例（同一时刻只有一个浮层）；多实例同时显示浮层时以 store 为准。
 *
 * 尺寸/滚动最小化：
 * - 宿主 `contentEl` 固定为不滚动的纵向 flex 容器（外层不滚动，滚动交给 LoreShell 内部各栏），
 *   挂载点铺满整个叶子（height:100% / flex:1 / min-height:0）；
 * - 尺寸变化只在 `onResize` / ResizeObserver 中合并为一次 requestAnimationFrame，
 *   仅更新 `.is-narrow` 类与 `--rl-view-width` / `--rl-view-height` CSS 变量，
 *   不重建、不重挂 Vue 应用，也不注册任何滚动监听；onClose 时取消 rAF 并断开观察器。
 */

import { WORKBENCH, Workbench } from './workbench'
import { ItemView, WorkspaceLeaf, type Menu } from 'obsidian'
import { createApp, type App as VueApplication } from 'vue'
import LoreShell from './LoreShell.vue'
import type ReverieLorePlugin from '../main'
import { provideLoreStoreCompat } from './plugin-services'

/** Obsidian 视图类型 ID（registerView / getLeavesOfType / setViewState 共用）。 */
export const VIEW_TYPE_LORE = 'reverie-lore-view'

/** 与方案一致的窄窗口阈值（<=1099px 时由 LoreShell 降级为单主屏；视图层只打标，不重排）。 */
const NARROW_VIEW_WIDTH = 1099

export class LoreView extends ItemView {
  private readonly plugin: ReverieLorePlugin
  workbench: Workbench | null = null
  private vueApp: VueApplication<Element> | null = null
  private mountEl: HTMLElement | null = null
  private resizeObserver: ResizeObserver | null = null
  private windowResizeHandler: (() => void) | null = null
  private resizeRaf = 0
  private disposed = false
  private storeInjected = false

  constructor(leaf: WorkspaceLeaf, plugin: ReverieLorePlugin) {
    super(leaf)
    this.plugin = plugin
  }

  getViewType(): string {
    return VIEW_TYPE_LORE
  }

  getDisplayText(): string {
    return '空想书典 · 设定'
  }

  getIcon(): string {
    return 'book-open'
  }

  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source)
    this.workbench?.addSourceItems(menu)
  }

  async onOpen(): Promise<void> {
    // 防御重复 onOpen（同一叶子偶发重复调用）：已有挂载时直接复用。
    if (this.vueApp || this.mountEl) return
    this.disposed = false

    const { contentEl } = this
    contentEl.empty()
    contentEl.addClass('rl-host')
    // 宿主内容区只做承载：不滚动、纵向 flex；具体滚动由 LoreShell 内部各栏自行管理。
    contentEl.setCssStyles({
      padding: '0',
      overflow: 'hidden',
      display: 'flex',
      flexDirection: 'column',
      minHeight: '0',
    })

    const mountEl = contentEl.createDiv({ cls: 'rl-root rl-view-root' })
    mountEl.setCssStyles({
      flex: '1 1 auto',
      minHeight: '0',
      height: '100%',
      width: '100%',
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
    })
    this.mountEl = mountEl

    // store 通常在 onload 中已创建并载入；若视图先于载入完成打开，则等待同一次载入 Promise。
    let store = this.plugin.store
    if (!store) store = await this.plugin.ensureStoreReady()
    if (this.disposed) {
      mountEl.remove()
      this.mountEl = null
      return
    }
    if (!store) {
      mountEl.createEl('p', {
        cls: 'rl-placeholder__lead',
        text: '设定工作台尚未就绪：无法创建数据存储。请重新启用插件或查看开发者控制台。',
      })
      return
    }

    const app = createApp(LoreShell)
    app.config.errorHandler = (error, _instance, info) => {
      console.error(`[reverie-lore] 视图渲染错误（${info}）`, error)
    }

    // 注入插件级单例 store：优先调用 view 工程师的 src/view/lore-context.ts::provideLoreStore；
    // 该模块尚未交付（阶段 0 骨架）时降级为不注入，不阻塞视图挂载。
    this.storeInjected = await provideLoreStoreCompat(app, store)
    if (this.disposed) return
    if (!this.storeInjected) {
      this.plugin.logDebug?.('LoreView：未找到 src/view/lore-context.ts 的 provideLoreStore，已按未注入 store 方式挂载（阶段 0 骨架）')
    }

    this.workbench = new Workbench(this.app, store, () => this.plugin.newLoreDocument(), () => this.plugin.quickSwitch())
    app.provide(WORKBENCH, this.workbench)
    app.mount(mountEl)
    this.vueApp = app

    this.setupResizeHandling()
    this.applyLayoutState()
    // 宿主外框不滚动；打开时归零，滚动位置由 store.ui.positions 在 LoreShell 内恢复。
    contentEl.scrollTop = 0
  }

  async onClose(): Promise<void> {
    this.disposed = true
    this.workbench = null
    this.teardownResizeHandling()

    const app = this.vueApp
    this.vueApp = null
    if (app) {
      try {
        app.unmount()
      } catch (error) {
        console.error('[reverie-lore] 卸载 Vue 应用失败', error)
      }
    }

    this.mountEl?.remove()
    this.mountEl = null
    this.contentEl.empty()
    this.contentEl.removeClass('rl-host')
    this.contentEl.setCssStyles({
      padding: '',
      overflow: '',
      display: '',
      flexDirection: '',
      minHeight: '',
    })
    this.storeInjected = false

    // 关闭工作台标签时冲刷尚未写回的 Markdown / data.json（save 幂等；多视图时由 store 串行化）。
    // 仅在 ready 时保存：idle/致命 error 时不写 data.json，避免覆盖已有数据。
    // 插件卸载路径由 main.onunload 负责 await save() 后再 dispose()。
    const store = this.plugin.store
    if (store && store.state.status === 'ready') {
      try {
        await store.save()
      } catch (error) {
        console.warn('[reverie-lore] 关闭视图时保存失败', error)
      }
    }
  }

  /** Obsidian 在叶子尺寸变化时回调：合并到一次 rAF，避免重排抖动（不触发 Vue 重渲染）。 */
  onResize(): void {
    super.onResize()
    this.scheduleLayoutState()
  }

  /* ---------------------------- 视图层尺寸最小化 ---------------------------- */

  private setupResizeHandling(): void {
    if (typeof ResizeObserver !== 'undefined') {
      try {
        this.resizeObserver = new ResizeObserver(() => {
          this.scheduleLayoutState()
        })
        this.resizeObserver.observe(this.contentEl)
        return
      } catch (error) {
        this.resizeObserver = null
        console.warn('[reverie-lore] 初始化 ResizeObserver 失败，改用 window resize 兜底', error)
      }
    }
    this.windowResizeHandler = () => {
      this.scheduleLayoutState()
    }
    window.addEventListener('resize', this.windowResizeHandler, { passive: true })
  }

  private teardownResizeHandling(): void {
    if (this.resizeObserver) {
      try {
        this.resizeObserver.disconnect()
      } catch {
        // 忽略断开异常
      }
      this.resizeObserver = null
    }
    if (this.windowResizeHandler) {
      window.removeEventListener('resize', this.windowResizeHandler)
      this.windowResizeHandler = null
    }
    if (this.resizeRaf) {
      window.cancelAnimationFrame(this.resizeRaf)
      this.resizeRaf = 0
    }
  }

  private scheduleLayoutState(): void {
    if (this.resizeRaf) return
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      this.applyLayoutState()
      return
    }
    this.resizeRaf = window.requestAnimationFrame(() => {
      this.resizeRaf = 0
      this.applyLayoutState()
    })
  }

  /** 只写类与 CSS 变量（不触碰 Vue 响应式状态，也不重建 DOM）。 */
  private applyLayoutState(): void {
    const mountEl = this.mountEl
    if (!mountEl) return
    const rect = this.contentEl.getBoundingClientRect()
    const width = this.contentEl.clientWidth || rect.width || 0
    const height = this.contentEl.clientHeight || rect.height || 0
    mountEl.toggleClass('is-narrow', width > 0 && width <= NARROW_VIEW_WIDTH)
    mountEl.style.setProperty('--rl-view-width', `${Math.round(width)}px`)
    mountEl.style.setProperty('--rl-view-height', `${Math.round(height)}px`)
  }
}
