/**
 * 空想书典 · 设定 —— 插件设置接口、默认值、规范化与设置页（PluginSettingTab 工厂）。
 *
 * 本文件保持 **零 Obsidian 运行时依赖**（只做 `import type`），以便 Node 环境单测可直接导入
 * `normalizeSettings` / `extractSettings`（obsidian 包只有类型声明，运行时无法 import）。
 * 设置页需要继承宿主的 `PluginSettingTab`，因此通过
 * `createLoreSettingTab(app, host, { PluginSettingTab, Setting })` 由入口注入宿主类；
 * `main.ts` 在 onload 中导入并注册该 Tab。
 *
 * 数据存储：设置随 `data.json` 存于 `{ version, settings, meta, ui }` 的 `settings` 字段
 *（`.obsidian/plugins/reverie-lore/data.json`）；修改设置经 `main.ts::updateSettings()`
 * → `LoreStore.updateSettings()`（data.json 的唯一写者，见 docs/CONTRACTS.md 7.11 P11）保存，
 * 并由 store 决定是否重扫设定文件夹 / 刷新附件嵌入（`settingsFolder` / `tabSize` / `keepEmptyItems`
 * 变化会触发重载；`attachmentFolder` 变化会刷新 `![[...]]` 解析）。
 */

import {
  AUTOSAVE_DEBOUNCE_MS,
  DEFAULT_ATTACHMENT_FOLDER,
  DEFAULT_BACKUP_FOLDER,
  DEFAULT_SETTINGS_FOLDER,
  DEFAULT_TAB_SIZE,
  DEFAULT_TREE_DIRECTION,
  DEFAULT_TREE_EDGE_STYLE,
  DEFAULT_VIEW_MODE,
  HISTORY_LIMIT,
  MAX_AUTOSAVE_DELAY,
  MAX_HISTORY_LIMIT,
  MAX_IMAGE_BYTES,
  MAX_TAB_SIZE,
  MIN_AUTOSAVE_DELAY,
  MIN_HISTORY_LIMIT,
  MIN_TAB_SIZE,
} from './core/constants'
import type {
  App,
  Plugin,
  PluginSettingTab as ObsidianPluginSettingTab,
  Setting as ObsidianSetting,
  TextComponent as ObsidianTextComponent,
} from 'obsidian'

/* ============================================================================
 * 一、设置模型（持久化到 data.json 的 settings 字段）
 * ========================================================================== */

/**
 * 可选实验性选项（默认全部关闭）：保存在 `data.json` 的 `settings.experimental` 中。
 * 这些开关只影响插件入口层行为，不改变 Markdown 真源与元数据格式。
 */
export interface LoreExperimentalSettings {
  /** 诊断日志：在开发者控制台输出载入/重载/设置变更/存储状态概要（默认 false）。 */
  debugLogging: boolean
  /** 每次打开设定工作台都新开标签页（默认 false：已打开时聚焦现有工作台）。 */
  openWorkbenchInNewTab: boolean
}

export interface LoreSettings {
  /** 设定文件夹（仓库相对路径，默认「设定」）。 */
  settingsFolder: string
  /** 附件文件夹（仓库相对路径）；空串 = 跟随 Obsidian 附件配置，未配置时兜底 `${settingsFolder}/附件`。 */
  attachmentFolder: string
  /** 首次写入前的备份目录（相对插件数据目录 `.obsidian/plugins/reverie-lore/`，默认 `backups`）。 */
  backupFolder: string
  /** 是否在首次写入某篇笔记前自动备份原文（默认 true；失败时中止写入）。 */
  backupEnabled: boolean
  /** 解析列表缩进时 Tab 停靠列宽（默认 4）。 */
  tabSize: number
  /** 是否把空列表项保留为空节点（默认 true，避免无损往返丢行）。 */
  keepEmptyItems: boolean
  /** Markdown 写回防抖毫秒数（默认 350）。 */
  autosaveDelay: number
  /** 每篇笔记撤销历史上限（默认 60）。 */
  historyLimit: number
  /** 工作台首次打开时的默认视图。 */
  defaultView: 'write' | 'detail' | 'map'
  /** 层级导图默认布局方向。 */
  defaultTreeDirection: 'single' | 'double'
  /** 层级导图默认连线样式。 */
  defaultTreeEdgeStyle: 'elbow' | 'curve'
  /** 单张图片导入大小上限（字节，默认 10MB）。 */
  maxImageBytes: number
  /** 可选实验性选项（旧 data.json 缺失时按默认值补齐，见 normalizeSettings）。 */
  experimental?: LoreExperimentalSettings
}

export const DEFAULT_EXPERIMENTAL_SETTINGS: Readonly<LoreExperimentalSettings> = Object.freeze({
  debugLogging: false,
  openWorkbenchInNewTab: false,
})

export const DEFAULT_SETTINGS: Readonly<LoreSettings> = Object.freeze({
  settingsFolder: DEFAULT_SETTINGS_FOLDER,
  attachmentFolder: DEFAULT_ATTACHMENT_FOLDER,
  backupFolder: DEFAULT_BACKUP_FOLDER,
  backupEnabled: true,
  tabSize: DEFAULT_TAB_SIZE,
  keepEmptyItems: true,
  autosaveDelay: AUTOSAVE_DEBOUNCE_MS,
  historyLimit: HISTORY_LIMIT,
  defaultView: DEFAULT_VIEW_MODE,
  defaultTreeDirection: DEFAULT_TREE_DIRECTION,
  defaultTreeEdgeStyle: DEFAULT_TREE_EDGE_STYLE,
  maxImageBytes: MAX_IMAGE_BYTES,
  experimental: DEFAULT_EXPERIMENTAL_SETTINGS,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 规范化仓库相对文件夹路径：统一 `/`、去掉首尾斜杠与 `.`/`..` 段；空串按默认值处理。 */
function normalizeFolderPath(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const segments = raw
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== '.' && segment !== '..')
  const path = segments.join('/')
  return path || fallback
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN
  if (!Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.round(value)))
}

function pickEnum<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T {
  return typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback
}

function normalizeExperimental(raw: unknown): LoreExperimentalSettings {
  const source = isRecord(raw) ? raw : {}
  return {
    debugLogging:
      typeof source.debugLogging === 'boolean'
        ? source.debugLogging
        : DEFAULT_EXPERIMENTAL_SETTINGS.debugLogging,
    openWorkbenchInNewTab:
      typeof source.openWorkbenchInNewTab === 'boolean'
        ? source.openWorkbenchInNewTab
        : DEFAULT_EXPERIMENTAL_SETTINGS.openWorkbenchInNewTab,
  }
}

/** 读取实验性选项（对未经 normalizeSettings 的对象也安全）。 */
export function experimentalOf(settings: LoreSettings | null | undefined): LoreExperimentalSettings {
  return normalizeExperimental(settings?.experimental)
}

/**
 * 把任意来源（data.json 的 settings 字段、设置页输入、旧版本数据）规范化为完整 LoreSettings。
 * 永不抛错：非法字段回退默认值，数值夹紧到合法范围，路径清理 `..` 防止逃逸。
 */
export function normalizeSettings(raw: unknown): LoreSettings {
  const source = isRecord(raw) ? raw : {}
  return {
    settingsFolder: normalizeFolderPath(source.settingsFolder, DEFAULT_SETTINGS.settingsFolder),
    // 附件目录允许留空（表示跟随 Obsidian）；不能回退成默认值
    attachmentFolder:
      typeof source.attachmentFolder === 'string'
        ? normalizeFolderPath(source.attachmentFolder, '')
        : DEFAULT_SETTINGS.attachmentFolder,
    backupFolder: normalizeFolderPath(source.backupFolder, DEFAULT_SETTINGS.backupFolder),
    backupEnabled:
      typeof source.backupEnabled === 'boolean'
        ? source.backupEnabled
        : DEFAULT_SETTINGS.backupEnabled,
    tabSize: clampInt(source.tabSize, DEFAULT_SETTINGS.tabSize, MIN_TAB_SIZE, MAX_TAB_SIZE),
    keepEmptyItems:
      typeof source.keepEmptyItems === 'boolean'
        ? source.keepEmptyItems
        : DEFAULT_SETTINGS.keepEmptyItems,
    autosaveDelay: clampInt(
      source.autosaveDelay,
      DEFAULT_SETTINGS.autosaveDelay,
      MIN_AUTOSAVE_DELAY,
      MAX_AUTOSAVE_DELAY
    ),
    historyLimit: clampInt(
      source.historyLimit,
      DEFAULT_SETTINGS.historyLimit,
      MIN_HISTORY_LIMIT,
      MAX_HISTORY_LIMIT
    ),
    defaultView: pickEnum(
      source.defaultView,
      ['write', 'detail', 'map'] as const,
      DEFAULT_SETTINGS.defaultView
    ),
    defaultTreeDirection: pickEnum(
      source.defaultTreeDirection,
      ['single', 'double'] as const,
      DEFAULT_SETTINGS.defaultTreeDirection
    ),
    defaultTreeEdgeStyle: pickEnum(
      source.defaultTreeEdgeStyle,
      ['elbow', 'curve'] as const,
      DEFAULT_SETTINGS.defaultTreeEdgeStyle
    ),
    maxImageBytes: clampInt(
      source.maxImageBytes,
      DEFAULT_SETTINGS.maxImageBytes,
      1024 * 64,
      100 * 1024 * 1024
    ),
    experimental: normalizeExperimental(source.experimental),
  }
}

/**
 * 从 data.json 原始值中提取设置：
 * - 新格式：`{ version, settings, meta, ui }` → 取 `settings`；
 * - 旧/裸格式：直接是设置对象 → 按设置对象规范化。
 */
export function extractSettings(raw: unknown): LoreSettings {
  if (isRecord(raw) && 'settings' in raw) return normalizeSettings(raw.settings)
  return normalizeSettings(raw)
}

/* ============================================================================
 * 二、设置页（PluginSettingTab）
 * ========================================================================== */

/** 设置页与宿主（main.ts）之间的最小契约。 */
export interface LoreSettingsTabHost {
  /** 读取当前生效设置（store 就绪后即 `store.state.settings`）。 */
  getSettings(): LoreSettings
  /**
   * 应用设置补丁：保存到插件数据（data.json 的 settings 字段）并通知 store 重载 / 刷新配置。
   * 入口层实现为 `store.updateSettings(patch)`（data.json 唯一写者，CONTRACTS P11）。
   */
  updateSettings(patch: Partial<LoreSettings>): Promise<void>
  /** 从磁盘重新载入设定（需先冲刷待写内容）；设置页「重新载入」按钮使用。 */
  reloadLore?(): Promise<void>
  /** 轻提示（由入口用 Obsidian `Notice` 实现）。 */
  notify?(message: string): void
}

/** 由入口注入的宿主类（保持本模块零 Obsidian 运行时依赖）。 */
export interface ObsidianSettingTabDeps {
  PluginSettingTab: typeof ObsidianPluginSettingTab
  Setting: typeof ObsidianSetting
}

/** data.json 元数据存储说明（设置页顶部与底部展示，也用于 README/提示复用）。 */
export const DATA_JSON_STORAGE_NOTE =
  '设定笔记是唯一真源：正文、层级与块 ID 都保存在仓库的 Markdown 笔记里。' +
  '插件只在 .obsidian/plugins/reverie-lore/data.json 保存 { version, settings, meta, ui }：' +
  'settings = 本页设置；meta = 标签、权重、分类、关联关系与已删除文件的孤儿元数据；' +
  'ui = 当前视图、激活条目、折叠、列宽、滚动位置与导图视口。' +
  '首次写回某篇笔记前，原文快照保存到插件目录下的备份子目录（默认 backups）。'

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function sameSettings(a: LoreSettings, b: LoreSettings): boolean {
  // normalizeSettings 的输出键序固定，可直接序列化比较（含 experimental 嵌套对象）。
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * 创建并返回设置页实例（继承宿主 `PluginSettingTab`）。
 *
 * @param app Obsidian App
 * @param host 入口插件（需实现 LoreSettingsTabHost 且为 Plugin 子类）
 * @param deps 宿主导出 `{ PluginSettingTab, Setting }`（由 main.ts 静态导入后传入）
 */
export function createLoreSettingTab(
  app: App,
  host: LoreSettingsTabHost & Plugin,
  deps: ObsidianSettingTabDeps
): ObsidianPluginSettingTab {
  const { PluginSettingTab: BaseSettingTab, Setting } = deps

  class LoreSettingTab extends BaseSettingTab {
    private readonly tabHost: LoreSettingsTabHost = host
    private readonly pendingPatches = new Map<string, Partial<LoreSettings>>()
    private readonly pendingTimers = new Map<string, number>()
    private commitChain: Promise<void> = Promise.resolve()

    display(): void {
      this.flushPending()
      const { containerEl } = this
      containerEl.empty()

      containerEl.createEl('h2', { text: '空想书典 · 设定' })
      containerEl.createEl('p', { cls: 'setting-item-description', text: DATA_JSON_STORAGE_NOTE })

      containerEl.createEl('h3', { text: '目录与备份' })
      this.addTextSetting({
        key: 'settingsFolder',
        name: '设定文件夹',
        desc: '放置设定笔记的仓库相对文件夹（默认「设定」）。修改后会保存到 data.json，并由 store 重新扫描该文件夹。',
        placeholder: '设定',
        // 设定文件夹变化会触发全量重扫：只在失焦 / 回车 / 关闭设置页时提交，避免输入过程中反复重载
        blurOnly: true,
      })
      this.addTextSetting({
        key: 'attachmentFolder',
        name: '附件文件夹',
        desc: '新导入图片的写入目录（仓库相对路径）。留空 = 跟随 Obsidian 的附件文件夹配置；若库未配置，则兜底为「设定文件夹/附件」。修改后会刷新已有 ![[...]] 嵌入解析。',
        placeholder: '留空跟随 Obsidian（未配置时为 设定/附件）',
      })
      this.addTextSetting({
        key: 'backupFolder',
        name: '备份目录',
        desc: '首次写入某篇笔记前，原文快照保存在插件数据目录（.obsidian/plugins/reverie-lore/）下的该子目录（默认 backups）。',
        placeholder: 'backups',
      })
      this.addToggleSetting(
        '首次写入前自动备份',
        '关闭后首次写回不再生成原文快照；建议保持开启（备份失败时 store 会中止写入，避免无备份覆盖原文）。',
        this.currentSettings().backupEnabled,
        (value) => ({ backupEnabled: value })
      )

      containerEl.createEl('h3', { text: '解析与编辑' })
      this.addNumberSetting({
        key: 'tabSize',
        name: 'Tab 缩进列宽',
        desc: '解析列表缩进时 Tab 停靠的列宽（1-8，默认 4）。修改后 store 会重新解析全部设定笔记。',
        min: MIN_TAB_SIZE,
        max: MAX_TAB_SIZE,
      })
      this.addToggleSetting(
        '保留空列表项',
        '开启后空列表项（`- `）保留为空节点，保证笔记无损往返（默认开启）。修改后 store 会重新解析。',
        this.currentSettings().keepEmptyItems,
        (value) => ({ keepEmptyItems: value })
      )
      new Setting(containerEl)
        .setName('默认视图')
        .setDesc('工作台首次打开（或 ui 状态缺省）时显示的视图：节点大纲 / 阅读视图 / 视觉导图。')
        .addDropdown((dropdown) =>
          dropdown
            .addOption('write', '节点大纲')
            .addOption('detail', '阅读视图')
            .addOption('map', '视觉导图')
            .setValue(this.currentSettings().defaultView)
            .onChange((value) => {
              void this.commit({ defaultView: value as LoreSettings['defaultView'] })
            })
        )
      this.addNumberSetting({
        key: 'autosaveDelay',
        name: '写回防抖（毫秒）',
        desc: '编辑停止后等待多久写回 Markdown（100-5000，默认 350）。',
        min: MIN_AUTOSAVE_DELAY,
        max: MAX_AUTOSAVE_DELAY,
      })
      this.addNumberSetting({
        key: 'historyLimit',
        name: '每篇撤销历史上限',
        desc: '每篇笔记保留的撤销步数（10-200，默认 60）。',
        min: MIN_HISTORY_LIMIT,
        max: MAX_HISTORY_LIMIT,
      })

      containerEl.createEl('h3', { text: '实验性选项' })
      containerEl.createEl('p', {
        cls: 'setting-item-description',
        text: '以下选项默认关闭，可能随版本调整；保存在 data.json 的 settings.experimental 中，不影响 Markdown 真源。',
      })
      this.addExperimentalToggle(
        '诊断日志',
        '在开发者控制台输出设定工作台的载入 / 重载 / 设置变更 / 存储状态概要，便于排查问题。',
        'debugLogging'
      )
      this.addExperimentalToggle(
        '每次打开都新开标签页',
        '开启后，执行「打开设定工作台」等命令时总是新建标签页；关闭时若工作台已打开则聚焦现有标签页。',
        'openWorkbenchInNewTab'
      )

      containerEl.createEl('h3', { text: '数据存储与维护' })
      containerEl.createEl('p', {
        cls: 'setting-item-description',
        text:
          'data.json 只保存元数据与界面状态，不保存设定正文；它位于插件目录，不会写入仓库笔记目录，也不会修改 .obsidian 的其它配置。' +
          '若 data.json 的 version 高于当前插件支持的版本，store 会进入只读错误状态并拒绝覆盖新版本数据。',
      })
      new Setting(containerEl)
        .setName('重新载入设定')
        .setDesc('从磁盘重新读取全部设定笔记（会先冲刷尚未写回的修改）。也可通过命令面板的「重新载入设定」执行。')
        .addButton((button) => {
          button.setButtonText('重新载入').onClick(async () => {
            const reload = this.tabHost.reloadLore
            if (!reload) {
              this.notify('当前宿主未提供重新载入入口。')
              return
            }
            button.setDisabled(true)
            try {
              await reload.call(this.tabHost)
            } catch (error) {
              this.notify(`重新载入设定失败：${errorMessage(error)}`)
            } finally {
              button.setDisabled(false)
            }
          })
        })
    }

    hide(): void {
      this.flushPending()
      super.hide()
    }

    /* ---------------------------- 提交与防抖 ---------------------------- */

    private currentSettings(): LoreSettings {
      return normalizeSettings(this.tabHost.getSettings())
    }

    private experimental(): LoreExperimentalSettings {
      return experimentalOf(this.tabHost.getSettings())
    }

    private notify(message: string): void {
      if (this.tabHost.notify) this.tabHost.notify(message)
      else console.warn('[reverie-lore]', message)
    }

    /** 串行提交设置补丁：normalize → 若实际有变化则交给入口/ store 保存并重载。 */
    private commit(patch: Partial<LoreSettings>): Promise<void> {
      const run = async (): Promise<void> => {
        const before = this.currentSettings()
        const next = normalizeSettings({ ...before, ...patch })
        if (sameSettings(before, next)) return
        try {
          await this.tabHost.updateSettings(patch)
        } catch (error) {
          this.notify(`保存设置失败：${errorMessage(error)}`)
        }
      }
      this.commitChain = this.commitChain.then(run, run)
      return this.commitChain
    }

    private stagePatch(key: string, patch: Partial<LoreSettings>): void {
      this.pendingPatches.set(key, { ...(this.pendingPatches.get(key) ?? {}), ...patch })
    }

    private schedulePatch(key: string, patch: Partial<LoreSettings>, delay = 500): void {
      this.stagePatch(key, patch)
      const existing = this.pendingTimers.get(key)
      if (existing !== undefined) window.clearTimeout(existing)
      const timer = window.setTimeout(() => {
        this.pendingTimers.delete(key)
        void this.flushPatch(key)
      }, delay)
      this.pendingTimers.set(key, timer)
    }

    private flushPatch(key: string): Promise<void> {
      const timer = this.pendingTimers.get(key)
      if (timer !== undefined) {
        window.clearTimeout(timer)
        this.pendingTimers.delete(key)
      }
      const patch = this.pendingPatches.get(key)
      if (!patch) return Promise.resolve()
      this.pendingPatches.delete(key)
      return this.commit(patch)
    }

    private flushPending(): void {
      for (const timer of this.pendingTimers.values()) window.clearTimeout(timer)
      this.pendingTimers.clear()
      const patches = [...this.pendingPatches.values()]
      this.pendingPatches.clear()
      if (patches.length === 0) return
      const merged: Partial<LoreSettings> = {}
      for (const patch of patches) Object.assign(merged, patch)
      void this.commit(merged)
    }

    /* ---------------------------- 控件构造辅助 ---------------------------- */

    private addTextSetting(options: {
      key: 'settingsFolder' | 'attachmentFolder' | 'backupFolder'
      name: string
      desc: string
      placeholder: string
      /** true = 不在输入时防抖提交，只在失焦 / 回车 / hide 时提交（用于会触发全量重扫的设定文件夹）。 */
      blurOnly?: boolean
    }): void {
      const { key } = options
      let component: ObsidianTextComponent | null = null
      new Setting(this.containerEl)
        .setName(options.name)
        .setDesc(options.desc)
        .addText((text) => {
          component = text
          text
            .setPlaceholder(options.placeholder)
            .setValue(this.currentSettings()[key])
            .onChange((value) => {
              if (options.blurOnly) {
                this.stagePatch(key, { [key]: value } as Partial<LoreSettings>)
              } else {
                this.schedulePatch(key, { [key]: value } as Partial<LoreSettings>)
              }
            })
          text.inputEl.addEventListener('blur', () => {
            void this.flushPatch(key).then(() => {
              component?.setValue(this.currentSettings()[key])
            })
          })
          text.inputEl.addEventListener('keydown', (event: KeyboardEvent) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            void this.flushPatch(key).then(() => {
              component?.setValue(this.currentSettings()[key])
            })
          })
        })
    }

    private addNumberSetting(options: {
      key: 'tabSize' | 'autosaveDelay' | 'historyLimit'
      name: string
      desc: string
      min: number
      max: number
    }): void {
      const { key } = options
      let component: ObsidianTextComponent | null = null
      new Setting(this.containerEl)
        .setName(options.name)
        .setDesc(options.desc)
        .addText((text) => {
          component = text
          text.inputEl.type = 'number'
          text.inputEl.min = String(options.min)
          text.inputEl.max = String(options.max)
          text
            .setPlaceholder(String(this.currentSettings()[key]))
            .setValue(String(this.currentSettings()[key]))
            .onChange((value) => {
              // 输入框被清空时不立即提交（等待失焦恢复或继续输入）
              if (value.trim() === '') return
              this.schedulePatch(key, { [key]: Number(value) } as Partial<LoreSettings>)
            })
          text.inputEl.addEventListener('blur', () => {
            void this.flushPatch(key).then(() => {
              component?.setValue(String(this.currentSettings()[key]))
            })
          })
          text.inputEl.addEventListener('keydown', (event: KeyboardEvent) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            void this.flushPatch(key).then(() => {
              component?.setValue(String(this.currentSettings()[key]))
            })
          })
        })
    }

    private addToggleSetting(
      name: string,
      desc: string,
      value: boolean,
      patch: (next: boolean) => Partial<LoreSettings>
    ): void {
      new Setting(this.containerEl)
        .setName(name)
        .setDesc(desc)
        .addToggle((toggle) =>
          toggle.setValue(value).onChange((next) => {
            void this.commit(patch(next))
          })
        )
    }

    private addExperimentalToggle(
      name: string,
      desc: string,
      key: keyof LoreExperimentalSettings
    ): void {
      const experimental = this.experimental()
      new Setting(this.containerEl)
        .setName(name)
        .setDesc(desc)
        .addToggle((toggle) =>
          toggle.setValue(experimental[key]).onChange((next) => {
            const updated: LoreExperimentalSettings = { ...this.experimental(), [key]: next }
            void this.commit({ experimental: updated })
          })
        )
    }
  }

  return new LoreSettingTab(app, host)
}
