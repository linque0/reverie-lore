/**
 * 持久化 IO 层：`VaultIO`（防抖写回 / 首次备份 / 自身写入回声抑制 / CAS 冲突保护 / vault 事件过滤）
 * 与 `ObsidianVaultAdapter`（Obsidian 宿主适配层，`VaultAdapter` 的真实实现）。
 *
 * 文件所有权说明（docs/CONTRACTS.md 2.4）：契约把 `ObsidianVaultAdapter` 列在
 * `src/store/obsidian-vault-adapter.ts`；本任务允许修改的文件里只有 `vault-io.ts` 是「唯一可以直接 import obsidian
 * 的 store 文件」，因此适配器实现放在本文件。为避免单测在 Node 环境加载 `obsidian` 运行时包失败，
 * 本文件对 `obsidian` 只做 **type-only import**，内部按结构类型对 `App` 做鸭子类型访问（不调用 `normalizePath` 等
 * 运行时导出，改用本地规范化函数）。
 *
 * 持久化安全规则（CONTRACTS §7 P1–P5 / P6）：
 * - P1：每篇文档防抖写回（默认 350ms，新写入覆盖旧待写）；`adapter.process` 内比对 baseHash 做 CAS；
 * - P2：每个文档每个会话首次写入前备份原文（`settings.backupEnabled`）；备份失败中止写入；
 * - P3：写入成功后记录自身写入哈希；`modify` 事件读到相同哈希时忽略（回声抑制）；
 * - P4：CAS 失败或文件缺失 → 冲突回调（保留待写，不自动覆盖）；
 * - P5：`subscribe` 只把设定文件夹内 `.md` 的 create/modify/delete/rename 转发给 hooks（隐藏目录与排除前缀忽略）。
 */

import { AUTOSAVE_DEBOUNCE_MS, PLUGIN_BACKUP_ROOT } from '../core/constants'
import { hashText } from '../core/hash'
import type {
  ProcessResult,
  VaultAdapter,
  VaultEventPayload,
  VaultEventType,
  VaultFileInfo,
  VaultFileStat,
} from '../core/contracts'
import type { LoreWriteConflict } from '../core/types'
import type { LoreSettings } from '../settings'
import type { App } from 'obsidian'

/* ============================================================================
 * 通用辅助
 * ========================================================================== */

/** 规范化仓库相对 POSIX 路径（去首尾斜杠、折叠重复斜杠、反斜杠转正斜杠）。 */
export function normalizeVaultPath(input: string): string {
  return String(input ?? '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
}

function dirnameOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function isMissingError(error: unknown): boolean {
  if (!error) return false
  if (typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    if (code === 'ENOENT') return true
  }
  return /not found|不存在|ENOENT/i.test(errorMessage(error))
}

function formatBackupStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/** CAS 比对失败时在 `adapter.process` 回调内抛出，VaultIO 捕获后转为冲突。 */
export class WriteConflictError extends Error {
  readonly docPath: string
  readonly expectedHash: string
  /** 磁盘上读到的当前文本。 */
  readonly current: string

  constructor(docPath: string, expectedHash: string, current: string) {
    super(`写入冲突：${docPath} 在磁盘上已被外部修改`)
    this.name = 'WriteConflictError'
    this.docPath = docPath
    this.expectedHash = expectedHash
    this.current = current
  }
}

/* ============================================================================
 * VaultIO
 * ========================================================================== */

export interface VaultIOHooks {
  onWriteSuccess(docPath: string, text: string, hash: string, stat: VaultFileStat | null): void
  onWriteConflict(conflict: LoreWriteConflict): void
  onWriteError(docPath: string, message: string): void
  onExternalCreate(path: string): void
  onExternalModify(path: string): void
  onExternalDelete(path: string): void
  onExternalRename(oldPath: string, newPath: string): void
}

export interface VaultIOOptions {
  adapter: VaultAdapter
  settings: () => LoreSettings
  hooks: VaultIOHooks
  /** 防抖毫秒数；缺省取 `settings().autosaveDelay`（默认 350）。 */
  debounceMs?: number
  now?: () => number
}

interface PendingWrite {
  text: string
  baseHash: string
}

interface SelfWriteMark {
  hash: string
  at: number
}

export class VaultIO {
  private readonly adapter: VaultAdapter
  private readonly settings: () => LoreSettings
  private readonly hooks: VaultIOHooks
  private readonly debounceOverride: number | undefined
  private readonly now: () => number

  private readonly pending = new Map<string, PendingWrite>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly inFlight = new Map<string, Promise<boolean>>()
  private readonly selfWrites = new Map<string, SelfWriteMark>()
  private readonly lastWrittenHashes = new Map<string, string>()
  private readonly backupPromises = new Map<string, Promise<string | null>>()
  private readonly backupResults = new Map<string, string>()
  /** 备份缓存代际：forgetBackup（外部删除/重建/重命名）递增，使 in-flight 备份结果不再回填旧缓存。 */
  private readonly backupEpochs = new Map<string, number>()

  private subscriptionUnsub: (() => void) | null = null
  private disposed = false

  constructor(options: VaultIOOptions) {
    this.adapter = options.adapter
    this.settings = options.settings
    this.hooks = options.hooks
    this.debounceOverride = options.debounceMs
    this.now = options.now ?? (() => Date.now())
  }

  /* ---------------------------- 写入队列 ---------------------------- */

  /** 排队写回（防抖；同文档新写入覆盖旧待写）。 */
  scheduleWrite(docPath: string, text: string, baseHash: string): void {
    if (this.disposed) return
    const norm = normalizeVaultPath(docPath)
    if (!norm) return
    this.pending.set(norm, { text, baseHash })
    const existingTimer = this.timers.get(norm)
    if (existingTimer) clearTimeout(existingTimer)
    const timer = setTimeout(() => {
      this.timers.delete(norm)
      void this.flush(norm).catch(() => undefined)
    }, this.debounceDelay())
    this.timers.set(norm, timer)
  }

  /** 立即冲刷（指定文档 / 全部待写）。写入失败时保留待写并结束本轮，不自动重试覆盖。 */
  async flush(docPath?: string): Promise<void> {
    if (docPath !== undefined) {
      await this.flushOne(normalizeVaultPath(docPath))
      return
    }
    // 先冲刷当前待写与在途；写入期间新排队的再做一轮；任一篇失败即结束本轮。
    for (let round = 0; round < 4; round++) {
      const paths = new Set<string>([...this.pending.keys(), ...this.inFlight.keys()])
      if (paths.size === 0) break
      const results = await Promise.all([...paths].map((path) => this.flushOne(path)))
      if (results.some((ok) => !ok)) break
      if (this.pending.size === 0 && this.inFlight.size === 0) break
    }
  }

  async flushAll(): Promise<void> {
    await this.flush()
  }

  private debounceDelay(): number {
    if (typeof this.debounceOverride === 'number' && Number.isFinite(this.debounceOverride)) {
      return Math.max(0, this.debounceOverride)
    }
    const fromSettings = this.settings().autosaveDelay
    return typeof fromSettings === 'number' && Number.isFinite(fromSettings)
      ? Math.max(0, fromSettings)
      : AUTOSAVE_DEBOUNCE_MS
  }

  private async flushOne(docPath: string): Promise<boolean> {
    if (!docPath) return true
    const timer = this.timers.get(docPath)
    if (timer) {
      clearTimeout(timer)
      this.timers.delete(docPath)
    }
    const existing = this.inFlight.get(docPath)
    if (existing) {
      await existing.catch(() => false)
    }
    // 逐次写入；失败（冲突/备份失败/IO）时保留待写并结束本轮，等待下一次编辑或 save() 重试。
    for (let round = 0; round < 8; round++) {
      const item = this.pending.get(docPath)
      if (!item) break
      const ok = await this.writePending(docPath, item)
      if (!ok) return false
      if (this.pending.get(docPath) === item) break
    }
    return true
  }

  private writePending(docPath: string, item: PendingWrite): Promise<boolean> {
    const task = this.doWrite(docPath, item).finally(() => {
      if (this.inFlight.get(docPath) === task) this.inFlight.delete(docPath)
    })
    this.inFlight.set(docPath, task)
    return task
  }

  private async doWrite(docPath: string, item: PendingWrite): Promise<boolean> {
    const settings = this.settings()
    const text = item.text
    const baseHash = item.baseHash

    // 先标记自身写入内容：Obsidian 的 modify 事件可能在 process 返回前就触发。
    this.markSelfWrite(docPath, text)

    try {
      // P2：首次写入前备份原文（每文档每会话一次）。
      if (settings.backupEnabled && !this.backupResults.has(docPath)) {
        let originalText: string
        try {
          originalText = await this.adapter.read(docPath)
        } catch (error) {
          if (isMissingError(error)) {
            this.hooks.onWriteConflict({
              docPath,
              expectedHash: baseHash,
              diskHash: '',
              diskText: '',
              detectedAt: this.now(),
              reason: 'missing-file',
            })
            return false
          }
          this.hooks.onWriteError(docPath, `读取原文备份失败：${errorMessage(error)}`)
          return false
        }
        const backupPath = await this.backupOnce(docPath, originalText)
        if (backupPath === null) {
          this.hooks.onWriteError(docPath, '首次写入前备份失败，已中止写入')
          return false
        }
      }

      // P1 / P4：CAS 写入。
      let conflictDisk: string | null = null
      let result: ProcessResult
      try {
        result = await this.adapter.process(docPath, (current) => {
          if (hashText(current) !== baseHash) {
            conflictDisk = current
            throw new WriteConflictError(docPath, baseHash, current)
          }
          return text
        })
      } catch (error) {
        if (error instanceof WriteConflictError) {
          const diskText = conflictDisk ?? error.current ?? ''
          this.hooks.onWriteConflict({
            docPath,
            expectedHash: baseHash,
            diskHash: hashText(diskText),
            diskText,
            detectedAt: this.now(),
            reason: 'external-modify',
          })
          return false
        }
        const exists = await this.adapter.exists(docPath).catch(() => true)
        if (!exists || isMissingError(error)) {
          this.hooks.onWriteConflict({
            docPath,
            expectedHash: baseHash,
            diskHash: '',
            diskText: '',
            detectedAt: this.now(),
            reason: 'missing-file',
          })
          return false
        }
        this.hooks.onWriteError(docPath, `写入失败：${errorMessage(error)}`)
        return false
      }

      // 成功：更新自身写入标记与账本。
      const written = result.after ?? text
      const hash = hashText(written)
      let stat: VaultFileStat | null = null
      try {
        stat = await this.adapter.stat(docPath)
      } catch {
        stat = null
      }
      this.lastWrittenHashes.set(docPath, hash)
      this.markSelfWrite(docPath, written)

      const currentPending = this.pending.get(docPath)
      if (currentPending === item) {
        this.pending.delete(docPath)
      } else if (currentPending) {
        // 写入期间又有新编辑：新待写以刚刚写入的内容为基线。
        currentPending.baseHash = hash
      }
      this.hooks.onWriteSuccess(docPath, written, hash, stat)
      return true
    } catch (error) {
      this.hooks.onWriteError(docPath, `写入失败：${errorMessage(error)}`)
      return false
    }
  }

  /* ---------------------------- 自身写入标记 ---------------------------- */

  /** 记录一次自身写入（哈希）；收到相同内容的 modify 事件即视为回声。 */
  markSelfWrite(docPath: string, text: string): void {
    this.selfWrites.set(normalizeVaultPath(docPath), { hash: hashText(text), at: this.now() })
  }

  isSelfWrite(docPath: string, diskText: string): boolean {
    const mark = this.selfWrites.get(normalizeVaultPath(docPath))
    return !!mark && mark.hash === hashText(diskText)
  }

  /* ---------------------------- 读取 / 备份 ---------------------------- */

  async readDocument(docPath: string): Promise<{ text: string; stat: VaultFileStat | null }> {
    const norm = normalizeVaultPath(docPath)
    const text = await this.adapter.read(norm)
    let stat: VaultFileStat | null = null
    try {
      stat = await this.adapter.stat(norm)
    } catch {
      stat = null
    }
    return { text, stat }
  }

  /**
   * 每篇文档每会话只备份一次（成功结果缓存；失败不缓存，允许下次重试）。
   * `backupEnabled === false` 时跳过并返回 null（调用方应据设置自行跳过）。
   */
  async backupOnce(docPath: string, originalText: string): Promise<string | null> {
    const norm = normalizeVaultPath(docPath)
    if (!this.settings().backupEnabled) return null
    const cached = this.backupResults.get(norm)
    if (cached !== undefined) return cached
    const inflight = this.backupPromises.get(norm)
    if (inflight) return inflight
    const epoch = this.backupEpochs.get(norm) ?? 0
    let task: Promise<string | null> | null = null
    task = (async (): Promise<string | null> => {
      try {
        const result = await this.adapter.backup(norm, { originalText, label: 'first-write' })
        if (typeof result === 'string' && result.length > 0) {
          // 备份期间该路径被外部删除/重建/重命名（forgetBackup）→ 不再把旧文件备份写回缓存
          if ((this.backupEpochs.get(norm) ?? 0) === epoch) this.backupResults.set(norm, result)
          return result
        }
        return null
      } catch {
        return null
      } finally {
        if (task !== null && this.backupPromises.get(norm) === task) this.backupPromises.delete(norm)
      }
    })()
    this.backupPromises.set(norm, task)
    return task
  }

  /**
   * 清除某路径的「本会话已备份」标记（外部删除/同名重建/重命名旧路径时调用）。
   * 仅清除备份标记：新文件首次写入前必须重新备份其原文（CONTRACTS P2）。
   * 同时递增代际并丢弃 in-flight 引用，避免旧文件的备份任务完成后把陈旧结果写回缓存。
   */
  forgetBackup(docPath: string): void {
    const norm = normalizeVaultPath(docPath)
    if (!norm) return
    this.backupEpochs.set(norm, (this.backupEpochs.get(norm) ?? 0) + 1)
    this.backupResults.delete(norm)
    this.backupPromises.delete(norm)
  }

  /* ---------------------------- 队列辅助（store 内部） ---------------------------- */

  pendingCount(): number {
    return this.pending.size
  }

  pendingPaths(): string[] {
    return [...this.pending.keys()]
  }

  hasPending(docPath: string): boolean {
    return this.pending.has(normalizeVaultPath(docPath))
  }

  pendingText(docPath: string): string | null {
    return this.pending.get(normalizeVaultPath(docPath))?.text ?? null
  }

  getLastWrittenHash(docPath: string): string | null {
    return this.lastWrittenHashes.get(normalizeVaultPath(docPath)) ?? null
  }

  isBackedUp(docPath: string): boolean {
    return this.backupResults.has(normalizeVaultPath(docPath))
  }

  /** 丢弃某文档待写（冲突解决 / 外部删除时使用）。 */
  discard(docPath: string): void {
    const norm = normalizeVaultPath(docPath)
    const timer = this.timers.get(norm)
    if (timer) {
      clearTimeout(timer)
      this.timers.delete(norm)
    }
    this.pending.delete(norm)
  }

  /** 改写待写的 baseHash（覆盖冲突解决后以磁盘当前哈希为基线重试）。 */
  rebase(docPath: string, baseHash: string): void {
    const item = this.pending.get(normalizeVaultPath(docPath))
    if (item) item.baseHash = baseHash
  }

  /** 重命名时把待写从旧路径重绑到新路径（新 baseHash 以新路径当前内容为准）。 */
  rebindPending(oldPath: string, newPath: string, baseHash: string): void {
    const oldNorm = normalizeVaultPath(oldPath)
    const newNorm = normalizeVaultPath(newPath)
    const item = this.pending.get(oldNorm)
    if (!item) return
    const timer = this.timers.get(oldNorm)
    if (timer) {
      clearTimeout(timer)
      this.timers.delete(oldNorm)
    }
    this.pending.delete(oldNorm)
    this.pending.set(newNorm, { text: item.text, baseHash })
    const existingTimer = this.timers.get(newNorm)
    if (existingTimer) clearTimeout(existingTimer)
    this.timers.set(
      newNorm,
      setTimeout(() => {
        this.timers.delete(newNorm)
        void this.flush(newNorm).catch(() => undefined)
      }, this.debounceDelay())
    )
  }

  /* ---------------------------- vault 事件订阅 ---------------------------- */

  /**
   * 订阅仓库事件（只转发设定文件夹内 `.md` 文档；隐藏路径段与 excludePrefixes 忽略）。
   * - create/modify/delete：命中即转发；
   * - rename：旧路径命中或新路径命中都转发（旧命中新不命中 = 移出设定文件夹；旧不命中新命中 = 移入 → 按 create）。
   * @returns 取消订阅函数。
   */
  subscribe(settingsFolder: string, excludePrefixes?: readonly string[]): () => void {
    this.subscriptionUnsub?.()
    const folder = normalizeVaultPath(settingsFolder)
    const excludes = (excludePrefixes ?? []).map(normalizeVaultPath).filter(Boolean)

    const isManaged = (path: string): boolean => {
      const norm = normalizeVaultPath(path)
      if (!norm || !norm.toLowerCase().endsWith('.md')) return false
      if (folder && !norm.startsWith(`${folder}/`)) return false
      const segments = norm.split('/')
      if (segments.some((segment) => segment.startsWith('.'))) return false
      if (excludes.some((prefix) => norm === prefix || norm.startsWith(`${prefix}/`))) return false
      return true
    }

    const unsubs: Array<() => void> = []
    const onEvent = (payload: VaultEventPayload): void => {
      if (this.disposed) return
      if (payload.type === 'create') {
        if (isManaged(payload.path)) this.hooks.onExternalCreate(payload.path)
        return
      }
      if (payload.type === 'modify') {
        if (isManaged(payload.path)) this.hooks.onExternalModify(payload.path)
        return
      }
      if (payload.type === 'delete') {
        if (isManaged(payload.path)) this.hooks.onExternalDelete(payload.path)
        return
      }
      const oldManaged = isManaged(payload.oldPath)
      const newManaged = isManaged(payload.path)
      if (oldManaged) {
        // 新路径不在设定文件夹内（或不是 .md）时也转发：store 按「从设定文件夹移除」处理。
        this.hooks.onExternalRename(payload.oldPath, payload.path)
      } else if (newManaged) {
        this.hooks.onExternalCreate(payload.path)
      }
    }

    const types: VaultEventType[] = ['create', 'modify', 'delete', 'rename']
    for (const type of types) {
      const unsub = this.adapter.on(type, (payload) => onEvent(payload))
      unsubs.push(unsub)
    }
    const combined = (): void => {
      for (const unsub of unsubs) {
        try {
          unsub()
        } catch {
          // 忽略取消订阅异常
        }
      }
    }
    this.subscriptionUnsub = combined
    return combined
  }

  dispose(): void {
    this.disposed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.subscriptionUnsub?.()
    this.subscriptionUnsub = null
  }
}

/* ============================================================================
 * ObsidianVaultAdapter（真实宿主实现；对 obsidian 仅 type-only import）
 * ========================================================================== */

/** 仅描述本适配器用到的最小 Obsidian 结构（避免运行时 import obsidian）。 */
interface ObsidianTFileLike {
  path: string
  name?: string
  basename?: string
  extension?: string
  stat?: { mtime: number; size: number }
}

interface ObsidianDataAdapterLike {
  exists(path: string): Promise<boolean>
  stat(path: string): Promise<{ mtime: number; size: number } | null>
  read(path: string): Promise<string>
  write(path: string, data: string): Promise<void>
  mkdir(path: string): Promise<void>
  getResourcePath?(path: string): string
}

interface ObsidianVaultLike {
  getAbstractFileByPath(path: string): unknown
  getMarkdownFiles(): ObsidianTFileLike[]
  read(file: ObsidianTFileLike): Promise<string>
  create(path: string, data: string): Promise<unknown>
  createBinary(path: string, data: ArrayBuffer): Promise<unknown>
  modify(file: ObsidianTFileLike, data: string): Promise<void>
  rename(file: ObsidianTFileLike, newPath: string): Promise<void>
  delete(file: ObsidianTFileLike): Promise<void>
  createFolder(path: string): Promise<unknown>
  process(file: ObsidianTFileLike, fn: (data: string) => string): Promise<string>
  getResourcePath(file: ObsidianTFileLike): string
  on(event: string, callback: (...args: any[]) => unknown): unknown
  offref(ref: unknown): void
  getName?(): string
  getConfig?(key: string): unknown
  adapter: ObsidianDataAdapterLike
}

interface ObsidianWorkspaceLeafLike {
  openFile(file: unknown, openState?: unknown): Promise<void>
}

interface ObsidianAppLike {
  vault: ObsidianVaultLike
  metadataCache?: { getFirstLinkpathDest(linkpath: string, sourcePath: string): ObsidianTFileLike | null }
  workspace?: { getLeaf(newLeaf?: 'tab' | 'split' | false): ObsidianWorkspaceLeafLike }
  fileManager?: { renameFile(file: unknown, newPath: string): Promise<void> }
  plugins?: {
    plugins?: Record<string, { manifest?: { dir?: string } } | undefined>
    manifests?: Record<string, { dir?: string } | undefined>
  }
}

export interface ObsidianVaultAdapterOptions {
  app: App
  plugin: { loadData(): Promise<unknown>; saveData(data: unknown): Promise<void> }
  settings: () => LoreSettings
}

function isFileLike(value: unknown): value is ObsidianTFileLike {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (typeof record.path !== 'string') return false
  if (Array.isArray(record.children)) return false
  return record.extension !== undefined || record.stat !== undefined || record.basename !== undefined
}

export class ObsidianVaultAdapter implements VaultAdapter {
  private readonly options: ObsidianVaultAdapterOptions
  private readonly app: ObsidianAppLike

  constructor(options: ObsidianVaultAdapterOptions) {
    this.options = options
    this.app = options.app as unknown as ObsidianAppLike
  }

  private get vault(): ObsidianVaultLike {
    return this.app.vault
  }

  private getFile(path: string): ObsidianTFileLike | null {
    const norm = normalizeVaultPath(path)
    if (!norm) return null
    const abstract = this.vault.getAbstractFileByPath(norm)
    return isFileLike(abstract) ? abstract : null
  }

  async listMarkdown(
    folder: string,
    options?: { recursive?: boolean; excludePrefixes?: readonly string[] }
  ): Promise<VaultFileInfo[]> {
    const root = normalizeVaultPath(folder)
    const recursive = options?.recursive ?? true
    const excludes = (options?.excludePrefixes ?? []).map(normalizeVaultPath).filter(Boolean)
    const out: VaultFileInfo[] = []
    for (const file of this.vault.getMarkdownFiles()) {
      const path = normalizeVaultPath(file.path)
      if (root && !(path === root || path.startsWith(`${root}/`))) continue
      if (!recursive) {
        const rest = root ? path.slice(root.length).replace(/^\//, '') : path
        if (rest.includes('/')) continue
      }
      const segments = path.split('/')
      if (segments.some((segment) => segment.startsWith('.'))) continue
      if (excludes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) continue
      const stat = file.stat ?? { mtime: 0, size: 0 }
      out.push({
        path,
        basename: file.basename ?? (file.name ? file.name.replace(/\.md$/i, '') : path.split('/').pop()?.replace(/\.md$/i, '') ?? ''),
        mtime: stat.mtime,
        size: stat.size,
      })
    }
    out.sort((a, b) => a.path.localeCompare(b.path))
    return out
  }

  async read(path: string): Promise<string> {
    const file = this.getFile(path)
    if (!file) throw new Error(`文件不存在：${normalizeVaultPath(path)}`)
    return this.vault.read(file)
  }

  async create(path: string, data: string): Promise<void> {
    const norm = normalizeVaultPath(path)
    await this.ensureParentFolder(norm)
    await this.vault.create(norm, data)
  }

  async modify(path: string, data: string): Promise<void> {
    const file = this.getFile(path)
    if (!file) throw new Error(`文件不存在：${normalizeVaultPath(path)}`)
    await this.vault.modify(file, data)
  }

  async createBinary(path: string, data: ArrayBuffer): Promise<void> {
    const norm = normalizeVaultPath(path)
    await this.ensureParentFolder(norm)
    await this.vault.createBinary(norm, data)
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const file = this.getFile(oldPath)
    if (!file) throw new Error(`文件不存在：${normalizeVaultPath(oldPath)}`)
    const normNew = normalizeVaultPath(newPath)
    await this.ensureParentFolder(normNew)
    if (this.app.fileManager?.renameFile) {
      await this.app.fileManager.renameFile(file, normNew)
    } else {
      await this.vault.rename(file, normNew)
    }
  }

  async delete(path: string): Promise<void> {
    const file = this.getFile(path)
    if (!file) throw new Error(`文件不存在：${normalizeVaultPath(path)}`)
    await this.vault.delete(file)
  }

  async exists(path: string): Promise<boolean> {
    const norm = normalizeVaultPath(path)
    if (!norm) return false
    try {
      return await this.vault.adapter.exists(norm)
    } catch {
      return !!this.vault.getAbstractFileByPath(norm)
    }
  }

  async mkdir(path: string): Promise<void> {
    const norm = normalizeVaultPath(path)
    if (!norm) return
    const segments = norm.split('/')
    let current = ''
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment
      try {
        const exists =
          typeof this.vault.adapter.exists === 'function' ? await this.vault.adapter.exists(current) : false
        if (!exists) {
          if (typeof this.vault.adapter.mkdir === 'function') await this.vault.adapter.mkdir(current)
          else if (typeof this.vault.createFolder === 'function') await this.vault.createFolder(current)
        }
      } catch {
        // 目录可能已存在或被并发创建；忽略。
      }
    }
  }

  async process(path: string, mutate: (current: string) => string): Promise<ProcessResult> {
    const file = this.getFile(path)
    if (!file) throw new Error(`文件不存在：${normalizeVaultPath(path)}`)
    let before = ''
    if (typeof this.vault.process === 'function') {
      const after = await this.vault.process(file, (data) => {
        before = data
        return mutate(data)
      })
      return { before, after }
    }
    // 兼容极旧宿主：退化为 read → mutate → modify（无宿主级原子性）
    before = await this.vault.read(file)
    const after = mutate(before)
    await this.vault.modify(file, after)
    return { before, after }
  }

  async stat(path: string): Promise<VaultFileStat | null> {
    const norm = normalizeVaultPath(path)
    if (!norm) return null
    try {
      const stat = await this.vault.adapter.stat(norm)
      if (!stat) return null
      return { mtime: stat.mtime, size: stat.size }
    } catch {
      return null
    }
  }

  async backup(
    path: string,
    options?: { label?: string; originalText?: string }
  ): Promise<string | null> {
    try {
      const norm = normalizeVaultPath(path)
      let originalText = options?.originalText
      if (originalText === undefined) {
        const file = this.getFile(norm)
        if (!file) return null
        originalText = await this.vault.read(file)
      }
      if (typeof originalText !== 'string') return null
      const pluginDir = this.resolvePluginDir()
      const backupFolder = normalizeVaultPath(this.options.settings().backupFolder || PLUGIN_BACKUP_ROOT)
      const stamp = formatBackupStamp(new Date())
      const dataAdapter = this.vault.adapter
      let target = `${pluginDir}/${backupFolder}/${stamp}/${norm}`
      let seq = 2
      const targetExists = async (candidate: string): Promise<boolean> => {
        try {
          return typeof dataAdapter.exists === 'function' ? await dataAdapter.exists(candidate) : false
        } catch {
          return false
        }
      }
      while (await targetExists(target)) {
        target = `${pluginDir}/${backupFolder}/${stamp}/${norm.replace(/\.md$/i, `-${seq}.md`)}`
        seq += 1
      }
      await this.ensureDataDirs(dirnameOf(target))
      await dataAdapter.write(target, originalText)
      return target
    } catch {
      return null
    }
  }

  getResourcePath(path: string): string {
    const norm = normalizeVaultPath(path)
    const file = this.getFile(norm)
    try {
      if (file && typeof this.vault.getResourcePath === 'function') return this.vault.getResourcePath(file)
    } catch {
      // 继续尝试 adapter.getResourcePath
    }
    try {
      if (typeof this.vault.adapter.getResourcePath === 'function') {
        return this.vault.adapter.getResourcePath(norm)
      }
    } catch {
      // 忽略
    }
    return ''
  }

  async resolveLink(linkpath: string, sourcePath: string): Promise<string | null> {
    if (linkpath === '') return normalizeVaultPath(sourcePath)
    const dest = this.app.metadataCache?.getFirstLinkpathDest(linkpath, sourcePath)
    return dest?.path ? normalizeVaultPath(dest.path) : null
  }

  async openNote(
    path: string,
    options?: { newLeaf?: boolean; subpath?: string; mode?: 'tab' | 'peek' }
  ): Promise<void> {
    const file = this.getFile(path)
    if (!file) throw new Error(`文件不存在：${normalizeVaultPath(path)}`)
    const leaf = this.app.workspace?.getLeaf(options?.newLeaf ? 'tab' : false)
    if (!leaf) throw new Error('无法获取 Obsidian 工作区叶子')
    await leaf.openFile(file, {
      active: true,
      ...(options?.subpath ? { eState: { subpath: options.subpath } } : {}),
    })
  }

  getAttachmentFolder(): string | null {
    try {
      const value = this.vault.getConfig?.('attachmentFolderPath')
      return typeof value === 'string' && value.length > 0 ? value : null
    } catch {
      return null
    }
  }

  getVaultName(): string {
    try {
      return this.vault.getName?.() ?? 'vault'
    } catch {
      return 'vault'
    }
  }

  async loadPluginData<T = unknown>(): Promise<T | null> {
    const raw = await this.options.plugin.loadData()
    return (raw ?? null) as T | null
  }

  async savePluginData(data: unknown): Promise<void> {
    await this.options.plugin.saveData(data)
  }

  on(event: VaultEventType, listener: (payload: VaultEventPayload) => void): () => void {
    const vault = this.vault
    let ref: unknown
    if (event === 'rename') {
      ref = vault.on('rename', (file: unknown, oldPath: string) => {
        if (!isFileLike(file)) return
        listener({ type: 'rename', oldPath: normalizeVaultPath(oldPath), path: normalizeVaultPath(file.path) })
      })
    } else if (event === 'modify') {
      ref = vault.on('modify', (file: unknown) => {
        if (!isFileLike(file)) return
        const stat = file.stat ? { mtime: file.stat.mtime, size: file.stat.size } : null
        listener({ type: 'modify', path: normalizeVaultPath(file.path), stat })
      })
    } else if (event === 'create') {
      ref = vault.on('create', (file: unknown) => {
        if (!isFileLike(file)) return
        listener({ type: 'create', path: normalizeVaultPath(file.path) })
      })
    } else {
      ref = vault.on('delete', (file: unknown) => {
        if (!isFileLike(file)) return
        listener({ type: 'delete', path: normalizeVaultPath(file.path) })
      })
    }
    return () => {
      try {
        vault.offref(ref)
      } catch {
        // 忽略 offref 异常
      }
    }
  }

  /* ---------------------------- 内部辅助 ---------------------------- */

  private resolvePluginDir(): string {
    const plugins = this.app.plugins
    const dir =
      plugins?.plugins?.['reverie-lore']?.manifest?.dir ??
      plugins?.manifests?.['reverie-lore']?.dir ??
      '.obsidian/plugins/reverie-lore'
    return normalizeVaultPath(dir) || '.obsidian/plugins/reverie-lore'
  }

  private async ensureParentFolder(normPath: string): Promise<void> {
    const parent = dirnameOf(normPath)
    if (parent) await this.mkdir(parent)
  }

  private async ensureDataDirs(dir: string): Promise<void> {
    const norm = normalizeVaultPath(dir)
    if (!norm) return
    const segments = norm.split('/')
    let current = ''
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment
      try {
        const exists =
          typeof this.vault.adapter.exists === 'function' ? await this.vault.adapter.exists(current) : false
        if (!exists) {
          if (typeof this.vault.adapter.mkdir === 'function') await this.vault.adapter.mkdir(current)
          else if (typeof this.vault.createFolder === 'function') await this.vault.createFolder(current)
        }
      } catch {
        // 目录已存在等情况忽略
      }
    }
  }
}
