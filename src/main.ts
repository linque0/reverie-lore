/**
 * 空想书典 · 设定 —— Obsidian 插件入口。
 *
 * 职责（docs/CONTRACTS.md ④ / 3.5 / 7.11 / 8.1）：
 * 1. onload：
 *    - 读取 data.json 的 settings（extractSettings 规范化）；
 *    - 创建 `ObsidianVaultAdapter`（store/vault-io.ts）与插件级单例 `LoreStore`（store/lore-store.ts），
 *      并 `await store.load()`（载入 data.json + 扫描设定文件夹 + 解析 + 恢复 UI）；
 *    - 注册自定义 ItemView `LoreView`（viewType = `reverie-lore-view`）、左侧 Ribbon 图标、
 *      命令面板命令、文件菜单「在设定工作台中打开」、设置页（PluginSettingTab 工厂位于 settings.ts）；
 * 2. vault 事件（create / modify / delete / rename）：
 *    **业务处理全部通过 store / adapter，入口不重复实现** —— `LoreStore.load()` 内部会调用
 *    `VaultIO.subscribe(settingsFolder, excludePrefixes)`（外部新建/修改/删除/重命名 → 重载、冲突、
 *    孤儿迁移、重命名迁移），并额外用 `ObsidianVaultAdapter.on('create'|'delete'|'rename')` 做附件
 *    嵌入选刷（300ms 防抖 `refreshEmbeds()`）。`ObsidianVaultAdapter.on()` 内部包装了 `vault.on/offref`，
 *    因此这里不再注册 `vault.on(...)` 业务监听（否则同一事件会被双路径处理：重复重载/重复迁移）。
 *    入口只通过同一个 adapter.on 订阅 4 类事件做**诊断日志**（`experimental.debugLogging` 开启时输出，
 *    `onunload` 取消订阅），不读写文档/元数据，避免任何业务分叉。
 * 3. 设置写入：`store.updateSettings()` 是 data.json 的唯一写者（P11）。命令 / 设置页都经
 *    `updateSettings()` → `store.updateSettings()`，不再使用 read-merge-write 覆盖 meta/ui；
 *    仅当 store 未能创建（极端异常）时退回只写 settings 字段的兼容路径。
 * 4. onunload：detach 所有工作台叶子（触发 LoreView.onClose → Vue unmount）→ `await store.save()`
 *    → `store.dispose()`（释放 VaultIO 定时器与 vault 订阅）；命令 / Ribbon / 文件菜单 / 设置页由
 *    Obsidian 的 register* 机制随插件卸载自动清理。
 */

import {
  MarkdownView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  type Editor,
  type WorkspaceLeaf,
} from 'obsidian'
import type { LoreStore, VaultEventPayload } from './core/contracts'
import type { LoreViewMode } from './core/types'
import {
  createLoreSettingTab,
  experimentalOf,
  extractSettings,
  normalizeSettings,
  type LoreSettings,
} from './settings'
import { createLoreStore } from './store/lore-store'
import { ObsidianVaultAdapter } from './store/vault-io'
import { LoreView, VIEW_TYPE_LORE } from './view/LoreView'
import { NewSettingDocumentModal } from './view/plugin-services'
import { nodeAtLine } from './view/common/vault-links'
import { HOVER_SOURCE, LoreSwitcher, captureInsertion, insertSettingLink, jumpToSetting } from './view/workbench'
import './styles/main.css'

const PLUGIN_ID = 'reverie-lore'

const VIEW_LABELS: Record<LoreViewMode, string> = {
  write: '节点大纲',
  map: '视觉导图',
  orbit: '关系图谱',
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function sameSettings(a: LoreSettings, b: LoreSettings): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export default class ReverieLorePlugin extends Plugin {
  /**
   * 当前设置镜像（data.json 的 settings 字段规范化结果）。
   * 不能声明为 getter：Obsidian `Plugin` 基类已把 `settings?: unknown` 声明为字段（TS2611）。
   * store 存在时以 `store.state.settings` 为准（P11 单写者），本字段在载入 / 设置更新 / 卸载时同步，
   * 供外部（含旧骨架 SettingsTab）读取 `plugin.settings`。
   */
  settings: LoreSettings = normalizeSettings(null)

  /** Obsidian 宿主适配器（store 创建时装配；onunload 置空）。 */
  adapter: ObsidianVaultAdapter | null = null

  /** 插件级单例 store：所有 LoreView 实例与命令共享（见 LoreView 多实例策略）。 */
  store: LoreStore | null = null

  private storeReady: Promise<void> | null = null
  private disposePromise: Promise<void> | null = null
  private registeredSettingTab: PluginSettingTab | null = null
  private vaultDiagnosticUnsubs: Array<() => void> = []
  private unloaded = false

  /** 读取当前生效设置：store 存在时直接取 store.state.settings（权威），否则取 settings 镜像。 */
  private currentSettings(): LoreSettings {
    return this.store ? this.store.state.settings : this.settings
  }

  /* ==========================================================================
   * 生命周期
   * ======================================================================== */

  async onload(): Promise<void> {
    this.unloaded = false
    this.storeReady = null
    this.disposePromise = null
    this.registeredSettingTab = null

    // 1) 读取插件数据中的 settings（data.json → settings 字段；规范化容错）
    await this.loadSettings()
    if (this.unloaded) return

    // 2) 装配 ObsidianVaultAdapter + LoreStore（单例）
    this.initStoreServices()
    // 入口仅通过 adapter.on 做 vault 事件诊断日志（业务监听在 store 内，见文件头说明）
    this.bindVaultDiagnostics()

    // 3) 注册视图 / 设置页 / Ribbon / 命令 / 文件菜单
    this.registerWorkbenchView()
    this.registerSettingsTab()
    this.registerHoverLinkSource(HOVER_SOURCE, { display: '空想书典 · 设定', defaultMod: true })
    this.registerCommands()
    this.registerFileMenu()

    // 4) 载入设定（内部订阅 vault create/modify/delete/rename；入口不重复注册业务监听）
    await this.ensureStoreReady()
    this.logDebug('插件已加载', {
      status: this.store?.state.status ?? 'unavailable',
      docs: this.store?.state.docs.length ?? 0,
      warnings: this.store?.state.warnings.length ?? 0,
    })
  }

  async onunload(): Promise<void> {
    this.unloaded = true

    // 关闭所有工作台叶子：LoreView.onClose 会卸载对应的 Vue 应用并冲刷待写内容
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_LORE)) {
      try {
        leaf.detach()
      } catch (error) {
        console.warn('[reverie-lore] 关闭工作台叶子失败', error)
      }
    }

    // 取消入口层的 vault 诊断订阅（store 的订阅在其 dispose() 中释放）
    for (const unsub of this.vaultDiagnosticUnsubs) {
      try {
        unsub()
      } catch {
        // 忽略取消订阅异常
      }
    }
    this.vaultDiagnosticUnsubs = []

    // 若 onunload 早于首次载入结束，先等载入 Promise 收尾，再冲刷并释放 store（CONTRACTS P1）
    if (this.storeReady) {
      try {
        await this.storeReady
      } catch {
        // runInitialLoad 已捕获并提示
      }
    }
    await this.disposeStore()
    this.registeredSettingTab = null
    this.storeReady = null
  }

  /* ==========================================================================
   * 数据层装配
   * ======================================================================== */

  /** 创建 ObsidianVaultAdapter 与 LoreStore（同步；重复调用返回已有实例）。 */
  private initStoreServices(): LoreStore | null {
    if (this.store) return this.store
    try {
      const adapter = new ObsidianVaultAdapter({
        app: this.app,
        plugin: this,
        settings: () => this.currentSettings(),
      })
      this.adapter = adapter
      this.store = createLoreStore({ adapter, settings: this.currentSettings() })
    } catch (error) {
      console.error('[reverie-lore] 初始化 Obsidian VaultAdapter / LoreStore 失败', error)
      this.notify(`初始化设定数据层失败：${errorMessage(error)}`)
    }
    return this.store
  }

  /**
   * 入口层 vault 事件监听：只做诊断日志（不读写文档/元数据、不触发重载）。
   * 业务处理（外部 create/modify/delete/rename 的重载、冲突、孤儿/重命名迁移、嵌入刷新）
   * 由 LoreStore 通过 VaultIO.subscribe 与 ObsidianVaultAdapter.on 完成，避免重复实现。
   */
  private bindVaultDiagnostics(): void {
    const adapter = this.adapter
    if (!adapter || this.vaultDiagnosticUnsubs.length > 0) return
    const log = (payload: VaultEventPayload): void => {
      this.logDebug('vault 事件', payload)
    }
    try {
      this.vaultDiagnosticUnsubs.push(
        adapter.on('create', log),
        adapter.on('modify', log),
        adapter.on('delete', log),
        adapter.on('rename', log)
      )
    } catch (error) {
      console.warn('[reverie-lore] 注册 vault 诊断订阅失败（不影响 store 的业务监听）', error)
    }
  }

  /**
   * 确保 store 已创建并完成首次载入（并发调用共享同一个 load Promise）。
   * 命令与 LoreView 在动作前调用；载入失败时 store.state.status === 'error'，由调用方/LoreShell 展示。
   */
  async ensureStoreReady(): Promise<LoreStore | null> {
    if (this.unloaded) return null
    const store = this.initStoreServices()
    if (!store) return null
    if (!this.storeReady) {
      if (store.state.status === 'idle') {
        this.storeReady = this.runInitialLoad(store)
      }
    }
    if (this.storeReady) {
      try {
        await this.storeReady
      } catch {
        // runInitialLoad 内部已捕获
      }
    }
    return this.unloaded ? null : store
  }

  private async runInitialLoad(store: LoreStore): Promise<void> {
    try {
      await store.load()
    } catch (error) {
      console.error('[reverie-lore] 载入设定失败', error)
      this.notify(`载入设定失败：${errorMessage(error)}`)
    }
    if (this.unloaded || this.store !== store) return
    // 载入后 data.json 的 settings（已规范化）为权威值：同步到 plugin.settings 镜像
    this.settings = normalizeSettings(store.state.settings)
    if (store.state.status === 'error' && store.state.error) {
      this.notify(`载入设定失败：${store.state.error}`)
    }
    this.logDebug('设定载入完成', {
      status: store.state.status,
      docs: store.state.docs.length,
      warnings: store.state.warnings.length,
      error: store.state.error ?? null,
    })
  }

  /** 冲刷待写并释放 store（幂等；onunload 调用）。 */
  private disposeStore(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    const store = this.store
    if (!store) {
      this.store = null
      this.adapter = null
      // 不缓存 Promise：若 store 稍后才创建，后续 disposeStore 仍能正确释放它
      return Promise.resolve()
    }
    // adapter 的 settings() 回调在 save/backup 期间仍会读取当前设置：先同步镜像再置空 store
    this.settings = normalizeSettings(store.state.settings)
    this.store = null
    this.adapter = null
    this.disposePromise = (async () => {
      // 仅在 store 处于 ready 时冲刷保存：
      // - idle（从未载入）或致命 error（如 data.json 解析失败 / 版本不兼容）时不写，
      //   避免用空 meta/ui 覆盖已有或被新版本写入的数据（CONTRACTS 1.5 / P1）。
      if (store.state.status === 'ready') {
        try {
          await store.save()
        } catch (error) {
          console.warn('[reverie-lore] 卸载前保存失败', error)
        }
      }
      try {
        store.dispose()
      } catch (error) {
        console.warn('[reverie-lore] 释放 store 失败', error)
      }
    })()
    return this.disposePromise
  }

  /* ==========================================================================
   * 视图 / Ribbon / 命令 / 文件菜单 / 设置页
   * ======================================================================== */

  private registerWorkbenchView(): void {
    // 每个叶子独立挂载一份 Vue 应用（LoreView 内 createApp(LoreShell) + provide 同一个 store）
    this.registerView(VIEW_TYPE_LORE, (leaf) => new LoreView(leaf, this))

    // 左侧 Ribbon 入口
    this.addRibbonIcon('book-open', '打开空想书典 · 设定', () => {
      this.runAction(() => this.openWorkbench())
    })
  }

  private registerSettingsTab(): void {
    if (this.registeredSettingTab) return
    // 设置页由 settings.ts 的 PluginSettingTab 工厂创建（宿主类在此注入，settings.ts 保持零运行时 obsidian 依赖）
    const tab = createLoreSettingTab(this.app, this, { PluginSettingTab, Setting })
    this.registeredSettingTab = tab
    this.addSettingTab(tab)
  }

  newLoreDocument(): void {
    this.runAction(() => this.commandNewSettingDocument())
  }

  quickSwitch(): void {
    this.runAction(async () => {
      const store = await this.ensureStoreReady()
      if (!store || this.unloaded) return
      if (store.state.status !== 'ready') return this.notifyNotReady(store)
      new LoreSwitcher(this.app, store, (target) => {
        this.runAction(async () => {
          if (this.unloaded || this.store !== store) return
          if (!this.app.workspace.getActiveViewOfType(LoreView)) await this.activateLoreView()
          if (!this.unloaded && this.store === store) jumpToSetting(store, target)
        })
      }).open()
    })
  }

  private insertSetting(editor: Editor, current: () => string | undefined) {
    const path = current()
    const store = this.store
    if (!path || !store || store.state.status !== 'ready') return this.notify('请先打开正文并等待设定加载完成')
    const target = captureInsertion(editor, path, current)
    new LoreSwitcher(this.app, store, item => {
      this.runAction(async () => {
        if (this.unloaded || store !== this.store) return
        await insertSettingLink(this.app, store, item, target)
      })
    }, true).open()
  }

  private registerCommands(): void {
    this.addCommand({
      id: 'insert-setting-reference', name: '插入设定引用',
      editorCallback: (editor, ctx) => this.insertSetting(editor, () => ctx.file?.path),
    })
    this.addCommand({
      id: 'toggle-branch', name: '进入或返回设定分支',
      checkCallback: checking => {
        const host = this.app.workspace.getActiveViewOfType(LoreView)?.workbench
        const node = this.store?.state.activeNode
        if (!host || (!node && !host.branch.value)) return false
        if (!checking) {
          if (host.branch.value) host.leaveBranch()
          else if (node) host.enterBranch(node.docPath, node.uid)
        }
        return true
      },
    })
    this.addCommand({
      id: 'toggle-outline-layout',
      name: '切换大纲布局（居中 / 靠左）',
      checkCallback: checking => {
        const host = this.app.workspace.getActiveViewOfType(LoreView)?.workbench
        if (!host || this.store?.state.view !== 'write') return false
        if (!checking) host.toggleOutlineLayout()
        return true
      },
    })
    this.addCommand({ id: 'quick-switch-setting', name: '快速跳转到设定集或条目', callback: () => this.quickSwitch() })
    for (const [action, name] of [
      ['focus', '切换专注模式'], ['tab', '在新标签页打开源笔记'],
      ['split', '在右侧打开源笔记'], ['copy', '复制当前设定链接（条目缺少块 ID 时生成）'],
    ] as const) {
      this.addCommand({
        id: 'workbench-' + action,
        name,
        checkCallback: checking => {
          const view = this.app.workspace.getActiveViewOfType(LoreView)?.workbench
          if (!view || (action !== 'focus' && !this.store?.state.activeDocPath)) return false
          if (!checking) {
            if (action === 'focus') view.toggleFocus()
            else void view.source(action)
          }
          return true
        },
      })
    }

    this.addCommand({
      id: 'open-workbench',
      name: '打开设定工作台',
      callback: () => {
        this.runAction(() => this.openWorkbench())
      },
    })

    this.addCommand({
      id: 'open-current-setting-note',
      name: '在设定工作台中打开当前设定笔记',
      checkCallback: (checking: boolean) => {
        const docPath = this.resolveActiveSettingNotePath()
        if (!docPath) return false
        if (!checking) {
          const editor = this.app.workspace.getActiveViewOfType(MarkdownView)?.editor
          const line = editor?.getCursor().line
          this.runAction(() => this.openSettingNoteInWorkbench(docPath, line))
        }
        return true
      },
    })

    this.addCommand({
      id: 'new-setting-node',
      name: '新建设定节点',
      callback: () => {
        this.runAction(() => this.commandNewSettingNode())
      },
    })

    this.addCommand({
      id: 'new-setting-document',
      name: '新建设定集',
      callback: () => this.newLoreDocument(),
    })

    this.addCommand({
      id: 'switch-view-write',
      name: '切换视图：节点大纲',
      callback: () => {
        this.runAction(() => this.commandSwitchView('write'))
      },
    })
    this.addCommand({
      id: 'switch-view-map',
      name: '切换视图：视觉导图',
      callback: () => {
        this.runAction(() => this.commandSwitchView('map'))
      },
    })

    this.addCommand({
      id: 'switch-view-orbit',
      name: '切换视图：关系图谱',
      callback: () => {
        this.runAction(() => this.commandSwitchView('orbit'))
      },
    })
    this.addCommand({
      id: 'toggle-references-pane',
      name: '打开/关闭链接与引用',
      callback: () => {
        this.runAction(() => this.commandToggleReferences())
      },
    })

    this.addCommand({
      id: 'reload-lore',
      name: '重新载入设定',
      callback: () => {
        this.runAction(() => this.reloadLore())
      },
    })
  }

  private registerFileMenu(): void {
    this.registerEvent(this.app.workspace.on('editor-menu', (menu, editor, info) => {
      const path = info.file?.path
      if (path) menu.addItem(i => i.setTitle('插入设定引用').setIcon('book-open')
        .onClick(() => this.insertSetting(editor, () => info.file?.path)))
      if (!path || !this.isSettingNote(path)) return
      const line = editor.getCursor().line
      menu.addItem(i => i.setTitle('在设定大纲中定位此行').setIcon('list-tree')
        .onClick(() => this.runAction(() => this.openSettingNoteInWorkbench(path, line))))
    }))
    // 文件菜单：设定文件夹内的 Markdown 笔记增加「在设定工作台中打开」
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') return
        if (!this.isSettingNote(file.path)) return
        menu.addItem((item) => {
          item
            .setTitle('在设定工作台中打开')
            .setIcon('book-open')
            .onClick(() => {
              this.runAction(() => this.openSettingNoteInWorkbench(file.path))
            })
        })
      })
    )
  }

  /* ==========================================================================
   * 命令实现
   * ======================================================================== */

  private async openWorkbench(): Promise<void> {
    if (this.unloaded) return
    await this.ensureStoreReady()
    if (this.unloaded) return
    await this.activateLoreView()
  }

  /** 在设定工作台中打开指定设定笔记（必要时先按外部新建重载该篇）。 */
  private async openSettingNoteInWorkbench(docPath: string, line?: number): Promise<void> {
    const store = await this.ensureStoreReady()
    if (!store || this.unloaded) return
    await this.activateLoreView()
    if (!store.state.docsByPath[docPath]) {
      await store.reload({ docPath })
    }
    if (this.unloaded || this.store !== store) return
    if (store.state.docsByPath[docPath]) {
      const node = line === undefined ? null : nodeAtLine(store.state.indexes[docPath]?.live ?? [], line)
      if (node) {
        store.clearSearch()
        store.selectNode(docPath, node.uid, { switchView: 'write', reveal: true })
      } else store.selectDocument(docPath)
      this.logDebug('在设定工作台中打开', { docPath })
    } else {
      this.notify(`无法在工作台中打开：${docPath}（未找到该设定笔记）`)
    }
  }

  private async commandNewSettingNode(): Promise<void> {
    const store = await this.ensureStoreReady()
    if (!store || this.unloaded) return
    if (store.state.status !== 'ready') {
      this.notifyNotReady(store)
      return
    }
    const docPath = store.state.activeDocPath ?? store.state.docs[0]?.docPath ?? null
    if (!docPath || !store.state.docsByPath[docPath]) {
      this.notify('尚未找到设定集，请先执行「新建设定集」创建一篇设定笔记。')
      return
    }
    const view = this.app.workspace.getActiveViewOfType(LoreView) ?? (await this.activateLoreView())?.view
    if (this.unloaded) return
    // addRoot 走文档级追加位（含根 heading 的文档落入最后一个根 heading 的末尾子树），保证 Markdown 可表达
    const uid = view instanceof LoreView && view.workbench ? view.workbench.append(docPath) : store.addRoot(docPath)
    if (!uid) {
      this.notify('无法在该设定集中新建设定节点：目标位置在 Markdown 中无法表示。')
      return
    }
    store.selectNode(docPath, uid, { reveal: true })
    this.logDebug('已新建设定节点', { docPath, uid })
  }

  private async commandNewSettingDocument(): Promise<void> {
    const store = await this.ensureStoreReady()
    if (!store || this.unloaded) return
    if (store.state.status !== 'ready') {
      this.notifyNotReady(store)
      return
    }
    new NewSettingDocumentModal(this.app, async (title) => {
      if (this.unloaded || this.store !== store) return
      const created = await store.createDocument(title)
      if (this.unloaded || this.store !== store) return
      if (!created) {
        this.notify('新建设定集失败：标题或路径不合法，或同名文件已达上限。')
        return
      }
      await this.activateLoreView()
      store.selectDocument(created)
      this.notify(`已新建设定集：${created}`)
      this.logDebug('已新建设定集', { docPath: created })
    }).open()
  }

  private async commandSwitchView(view: LoreViewMode): Promise<void> {
    const store = await this.ensureStoreReady()
    if (!store || this.unloaded) return
    await this.activateLoreView()
    store.setView(view)
    this.logDebug('切换视图', { view: VIEW_LABELS[view] })
  }

  private async commandToggleReferences(): Promise<void> {
    const store = await this.ensureStoreReady()
    if (!store || this.unloaded) return
    const active = this.app.workspace.getActiveViewOfType(LoreView)
    const view = active ?? (await this.activateLoreView())?.view
    const focused = view instanceof LoreView ? view.workbench?.focused : null
    const next = focused?.value || !store.state.ui.linksOpen
    if (focused) focused.value = false
    store.setLinksOpen(next)
    this.logDebug('链接与引用面板', { open: next })
  }

  /** 重新载入设定（命令与设置页共用；先冲刷待写，再重读磁盘）。 */
  async reloadLore(): Promise<void> {
    const store = await this.ensureStoreReady()
    if (!store || this.unloaded) return
    await store.reload()
    if (this.unloaded || this.store !== store) return
    if (store.state.status === 'error' && store.state.error) {
      this.notify(`重新载入设定失败：${store.state.error}`)
    } else if (store.state.saveError) {
      this.notify(`重新载入设定时出现保存错误：${store.state.saveError}`)
    } else {
      this.notify(`已重新载入设定（${store.state.docs.length} 篇设定集）。`)
    }
    this.logDebug('重新载入设定完成', {
      status: store.state.status,
      docs: store.state.docs.length,
    })
  }

  /* ==========================================================================
   * 设置（settings.ts 的 LoreSettingsTabHost 契约实现）
   * ======================================================================== */

  /** 读取当前生效设置（设置页使用）。 */
  getSettings(): LoreSettings {
    return this.currentSettings()
  }

  /** 轻提示（设置页等复用 Obsidian Notice）。 */
  notify(message: string): void {
    new Notice(message)
  }

  /**
   * 应用设置补丁：保存到插件数据（data.json 的 settings 字段）并通知 store 更新配置 / 重载。
   * `store.updateSettings()` 是 data.json 的唯一写者（CONTRACTS P11）：
   * - settingsFolder / tabSize / keepEmptyItems 变化 → store 重载全部设定笔记；
   * - attachmentFolder 变化 → store 更新排除前缀并刷新 `![[...]]` 嵌入；
   * - 其它字段（备份、防抖、历史、默认视图、实验性选项）→ 仅持久化 settings。
   */
  async updateSettings(patch: Partial<LoreSettings>): Promise<void> {
    if (this.unloaded) return
    const next = normalizeSettings({ ...this.currentSettings(), ...patch })
    this.settings = next
    const store = await this.ensureStoreReady()
    if (!store) {
      // 极端异常（store 未创建）：仅写 settings 字段，不触碰 meta/ui
      await this.saveSettingsLegacy(next)
      return
    }
    if (store.state.status === 'error') {
      // data.json 解析失败或版本不兼容（只读）时拒绝写入，避免用空 meta/ui 覆盖已有数据
      this.notify(
        `设置未保存：设定数据处于错误状态（${store.state.error ?? '载入失败'}）。请先修复 data.json 或执行「重新载入设定」。`
      )
      return
    }
    await store.updateSettings(patch)
    if (this.store !== store) return
    this.settings = normalizeSettings(store.state.settings)
    const applied = normalizeSettings(store.state.settings)
    const expected = normalizeSettings({ ...applied, ...patch })
    if (!sameSettings(applied, expected)) {
      this.notify('设置未能保存：当前 data.json 处于只读状态（版本不兼容或加载失败）。')
    } else if (store.state.saveError) {
      this.notify(`保存设置失败：${store.state.saveError}`)
    }
    this.logDebug('设置已更新', patch)
  }

  /**
   * 兼容旧骨架 `src/view/SettingsTab.ts` 的保存入口：该文件会先给 `plugin.settings` 赋值再调用本方法。
   * 若 store 已存在，则把 `plugin.settings` 当前值作为补丁交给 store.updateSettings（仍保持 data.json 单写者）。
   */
  async saveSettings(): Promise<void> {
    if (this.store) {
      if (this.store.state.status === 'error') return
      await this.store.updateSettings(this.settings)
      if (this.store) this.settings = normalizeSettings(this.store.state.settings)
      return
    }
    await this.saveSettingsLegacy(this.settings)
  }

  /** 读取 data.json 并规范化 settings（兼容尚无 settings 字段的空数据）。 */
  async loadSettings(): Promise<void> {
    this.settings = extractSettings(await this.loadData())
  }

  /** 兼容路径：store 不存在时以 read-merge-write 仅更新 settings 字段。 */
  private async saveSettingsLegacy(settings: LoreSettings): Promise<void> {
    const normalized = normalizeSettings(settings)
    this.settings = normalized
    const raw = await this.loadData()
    const base =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {}
    await this.saveData({ ...base, settings: normalized })
  }

  /* ==========================================================================
   * 工作台激活 / 判定 / 调试
   * ======================================================================== */

  /**
   * 打开（或聚焦已有的）设定工作台视图并返回其叶子。
   * 注意：`Workspace.revealLeaf` 需要 Obsidian >= 1.7.2，而 manifest.minAppVersion 为 1.6.0；
   * 这里使用 0.16.3 起可用的 `setActiveLeaf(leaf, { focus: true })` 保持版本下限一致。
   * 实验性选项 `openWorkbenchInNewTab` 开启时总是新建标签页。
   */
  async activateLoreView(): Promise<WorkspaceLeaf | null> {
    const { workspace } = this.app
    const experimental = experimentalOf(this.currentSettings())
    const existing = workspace.getLeavesOfType(VIEW_TYPE_LORE)
    if (existing.length > 0 && !experimental.openWorkbenchInNewTab) {
      const leaf = existing[0]
      workspace.setActiveLeaf(leaf, { focus: true })
      return leaf
    }
    const leaf = workspace.getLeaf('tab')
    await leaf.setViewState({ type: VIEW_TYPE_LORE, active: true })
    workspace.setActiveLeaf(leaf, { focus: true })
    return leaf
  }

  /** 路径是否位于设置中的设定文件夹内（仅 .md）。 */
  isSettingNote(path: string): boolean {
    const normalized = String(path ?? '')
      .replace(/\\/g, '/')
      .replace(/^\.?\/*/, '')
    const folder = normalizeSettings(this.currentSettings()).settingsFolder
    return normalized.startsWith(`${folder}/`) && normalized.toLowerCase().endsWith('.md')
  }

  /** 当前可打开的设定笔记：优先活动 Markdown 编辑器文件；工作台处于活动状态时取 store 的 activeDocPath。 */
  private resolveActiveSettingNotePath(): string | null {
    if (this.app.workspace.getActiveViewOfType(LoreView)) {
      return this.store?.state.activeDocPath ?? null
    }
    const activeFile = this.app.workspace.getActiveFile()
    if (
      activeFile instanceof TFile &&
      activeFile.extension.toLowerCase() === 'md' &&
      this.isSettingNote(activeFile.path)
    ) {
      return activeFile.path
    }
    return null
  }

  private notifyNotReady(store: LoreStore): void {
    if (store.state.status === 'loading') {
      this.notify('设定仍在载入中，请稍后再试。')
    } else if (store.state.error) {
      this.notify(`设定尚未就绪：${store.state.error}`)
    } else {
      this.notify('设定尚未就绪，请稍后再试。')
    }
  }

  /** 执行异步命令/回调并统一捕获异常（不留下未处理的 rejection）。 */
  private runAction(action: () => Promise<void> | void): void {
    try {
      const result = action()
      if (result && typeof (result as Promise<void>).then === 'function') {
        void (result as Promise<void>).catch((error) => {
          console.error('[reverie-lore] 命令执行失败', error)
          this.notify(`操作失败：${errorMessage(error)}`)
        })
      }
    } catch (error) {
      console.error('[reverie-lore] 命令执行失败', error)
      this.notify(`操作失败：${errorMessage(error)}`)
    }
  }

  /** 诊断日志（仅在实验性选项 settings.experimental.debugLogging 开启时输出）。 */
  logDebug(message: string, detail?: unknown): void {
    if (!experimentalOf(this.currentSettings()).debugLogging) return
    if (detail === undefined) console.debug(`[${PLUGIN_ID}] ${message}`)
    else console.debug(`[${PLUGIN_ID}] ${message}`, detail)
  }
}
