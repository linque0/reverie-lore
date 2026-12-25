/**
 * 内存 VaultAdapter —— 仅用于单测 / 无宿主时的降级实现。
 *
 * 与 `VaultAdapter`（src/core/contracts.ts）语义一致：
 * - 文本文件 / 二进制文件存在内存 Map 中；路径统一为仓库相对 POSIX 路径；
 * - 通过适配器方法写入（modify / process / create / delete / rename）时会像 Obsidian 一样派发 vault 事件
 *   （可用 `emitEvents: false` 关闭），用于验证「自身写入回声抑制」；
 * - `externalModify / externalCreate / externalDelete / externalRename` 模拟外部程序（Obsidian 原生编辑器、
 *   Git 同步、其他插件）直接改动磁盘并派发事件；
 * - `backups` 记录备份调用（验证首次写入前备份）；`failNextBackups` 模拟备份失败；
 * - 可注入 `linkResolver` 覆盖默认的链接解析（验证外部笔记解析）。
 *
 * 本文件不 import obsidian，可在 Vitest Node 环境直接使用。
 */

import type {
  ProcessResult,
  VaultAdapter,
  VaultEventPayload,
  VaultEventType,
  VaultFileInfo,
  VaultFileStat,
} from '../core/contracts'

/** 备份记录（测试断言用）。 */
export interface MemoryBackupRecord {
  /** 备份文件路径（相对插件目录，形如 `backups/20261225-020304/设定/a.md`）。 */
  path: string
  /** 被备份的仓库文件路径。 */
  sourcePath: string
  /** 备份内容。 */
  text: string
  label?: string
  at: number
}

export interface MemoryOpenNoteRecord {
  path: string
  options?: { newLeaf?: boolean; subpath?: string; mode?: 'tab' | 'peek' }
}

export interface MemoryWriteLogEntry {
  op: 'create' | 'modify' | 'createBinary' | 'rename' | 'delete' | 'process'
  path: string
  text?: string
}

export interface MemoryVaultAdapterOptions {
  /** 初始文本文件（路径 → 内容）。 */
  files?: Record<string, string>
  /** 初始二进制文件（路径 → 字节）。 */
  binaryFiles?: Record<string, Uint8Array>
  /** 初始插件 data.json 内容（loadPluginData 返回其深拷贝）。 */
  pluginData?: unknown
  /** 通过适配器方法写入时是否派发 vault 事件（模拟 Obsidian 的 modify/create 回声）；默认 true。 */
  emitEvents?: boolean
  /** Obsidian 库级附件目录配置（`getAttachmentFolder` 返回值）；默认 null。 */
  attachmentFolder?: string | null
  vaultName?: string
  now?: () => number
  /** 覆盖默认链接解析（linkpath, sourcePath）→ 仓库相对路径 | null。 */
  linkResolver?: (linkpath: string, sourcePath: string) => string | null
}

type MemoryListener = (payload: VaultEventPayload) => void

/** 仓库相对 POSIX 路径规范化。 */
function normalizePath(input: string): string {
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

function basenameOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? path : path.slice(index + 1)
}

function utf8Size(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

export class MemoryVaultAdapter implements VaultAdapter {
  readonly files = new Map<string, string>()
  readonly binaries = new Map<string, Uint8Array>()
  readonly dirs = new Set<string>()
  readonly backups: MemoryBackupRecord[] = []
  readonly writes: MemoryWriteLogEntry[] = []
  readonly openedNotes: MemoryOpenNoteRecord[] = []
  readonly savedSnapshots: unknown[] = []
  /** 备份路径根目录（模拟 `<pluginDir>`；备份记录路径会带上该前缀）。 */
  backupRoot = ''
  /** 下一次保存 data.json 之后的 saveCount。 */
  saveCount = 0
  /** 接下来 N 次 backup 调用失败（返回 null）；用完后恢复。 */
  failNextBackups = 0
  /** 接下来 N 次 process / modify 抛错（模拟权限/IO 错误）；用完后恢复。 */
  failNextWrites = 0
  pluginData: unknown = null
  emitEvents: boolean
  attachmentFolder: string | null
  vaultName: string

  private readonly now: () => number
  private readonly linkResolver?: (linkpath: string, sourcePath: string) => string | null
  private readonly listeners = new Map<VaultEventType, Set<MemoryListener>>()
  private readonly mtimes = new Map<string, number>()
  private clock = 0

  constructor(options: MemoryVaultAdapterOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.emitEvents = options.emitEvents ?? true
    this.attachmentFolder = options.attachmentFolder ?? null
    this.vaultName = options.vaultName ?? 'memory-vault'
    this.linkResolver = options.linkResolver
    this.pluginData = options.pluginData ?? null
    if (options.files) {
      for (const [path, text] of Object.entries(options.files)) {
        const norm = normalizePath(path)
        this.files.set(norm, text)
        this.ensureDirs(dirnameOf(norm))
        this.mtimes.set(norm, this.tick())
      }
    }
    if (options.binaryFiles) {
      for (const [path, bytes] of Object.entries(options.binaryFiles)) {
        const norm = normalizePath(path)
        this.binaries.set(norm, new Uint8Array(bytes))
        this.ensureDirs(dirnameOf(norm))
        this.mtimes.set(norm, this.tick())
      }
    }
  }

  /* ============================ 测试/模拟辅助 ============================ */

  /** 直接写入文件（不派发事件），用于准备夹具。 */
  setFile(path: string, text: string): void {
    const norm = normalizePath(path)
    this.files.set(norm, text)
    this.ensureDirs(dirnameOf(norm))
    this.mtimes.set(norm, this.tick())
  }

  getFile(path: string): string | undefined {
    return this.files.get(normalizePath(path))
  }

  getBinary(path: string): Uint8Array | undefined {
    const value = this.binaries.get(normalizePath(path))
    return value ? new Uint8Array(value) : undefined
  }

  /** 外部修改：直接改磁盘内容并派发 modify 事件。 */
  externalModify(path: string, text: string): void {
    const norm = normalizePath(path)
    this.setFile(norm, text)
    this.fire({ type: 'modify', path: norm, stat: this.statSync(norm) })
  }

  /** 外部新建：直接写文件并派发 create 事件。 */
  externalCreate(path: string, text: string): void {
    const norm = normalizePath(path)
    this.setFile(norm, text)
    this.fire({ type: 'create', path: norm })
  }

  /** 外部删除：直接删文件并派发 delete 事件。 */
  externalDelete(path: string): void {
    const norm = normalizePath(path)
    this.files.delete(norm)
    this.binaries.delete(norm)
    this.mtimes.delete(norm)
    this.fire({ type: 'delete', path: norm })
  }

  /** 外部重命名：直接移动文件并派发 rename 事件。 */
  externalRename(oldPath: string, newPath: string): void {
    const oldNorm = normalizePath(oldPath)
    const newNorm = normalizePath(newPath)
    if (this.files.has(oldNorm)) {
      this.files.set(newNorm, this.files.get(oldNorm) as string)
      this.files.delete(oldNorm)
    }
    if (this.binaries.has(oldNorm)) {
      this.binaries.set(newNorm, this.binaries.get(oldNorm) as Uint8Array)
      this.binaries.delete(oldNorm)
    }
    this.ensureDirs(dirnameOf(newNorm))
    this.mtimes.delete(oldNorm)
    this.mtimes.set(newNorm, this.tick())
    this.fire({ type: 'rename', oldPath: oldNorm, path: newNorm })
  }

  /** 派发任意 vault 事件（不检查 emitEvents）。 */
  emitEvent(payload: VaultEventPayload): void {
    this.dispatch(payload)
  }

  /** 当前所有文本文件快照。 */
  snapshotFiles(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [path, text] of this.files) out[path] = text
    return out
  }

  /* ============================ VaultAdapter ============================ */

  async listMarkdown(
    folder: string,
    options?: { recursive?: boolean; excludePrefixes?: readonly string[] }
  ): Promise<VaultFileInfo[]> {
    const root = normalizePath(folder)
    const recursive = options?.recursive ?? true
    const excludes = (options?.excludePrefixes ?? []).map(normalizePath).filter(Boolean)
    const out: VaultFileInfo[] = []
    for (const [path, text] of this.files) {
      if (!path.toLowerCase().endsWith('.md')) continue
      if (root && !(path === root || path.startsWith(`${root}/`))) continue
      if (!recursive) {
        const rest = root ? path.slice(root.length).replace(/^\//, '') : path
        if (rest.includes('/')) continue
      }
      const segments = path.split('/')
      if (segments.some((segment) => segment.startsWith('.'))) continue
      if (excludes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) continue
      out.push({
        path,
        basename: basenameOf(path).replace(/\.md$/i, ''),
        mtime: this.mtimes.get(path) ?? 0,
        size: utf8Size(text),
      })
    }
    out.sort((a, b) => a.path.localeCompare(b.path))
    return out
  }

  async read(path: string): Promise<string> {
    const norm = normalizePath(path)
    if (!this.files.has(norm)) {
      throw createFsError('ENOENT', `文件不存在：${norm}`)
    }
    return this.files.get(norm) as string
  }

  async create(path: string, data: string): Promise<void> {
    const norm = normalizePath(path)
    if (this.files.has(norm) || this.binaries.has(norm)) {
      throw createFsError('EEXIST', `文件已存在：${norm}`)
    }
    this.consumeFailure()
    this.files.set(norm, data)
    this.ensureDirs(dirnameOf(norm))
    this.mtimes.set(norm, this.tick())
    this.writes.push({ op: 'create', path: norm, text: data })
    this.fire({ type: 'create', path: norm })
  }

  async modify(path: string, data: string): Promise<void> {
    const norm = normalizePath(path)
    if (!this.files.has(norm)) {
      throw createFsError('ENOENT', `文件不存在：${norm}`)
    }
    this.consumeFailure()
    this.files.set(norm, data)
    this.mtimes.set(norm, this.tick())
    this.writes.push({ op: 'modify', path: norm, text: data })
    this.fire({ type: 'modify', path: norm, stat: this.statSync(norm) })
  }

  async createBinary(path: string, data: ArrayBuffer): Promise<void> {
    const norm = normalizePath(path)
    if (this.files.has(norm) || this.binaries.has(norm)) {
      throw createFsError('EEXIST', `文件已存在：${norm}`)
    }
    this.consumeFailure()
    this.binaries.set(norm, new Uint8Array(data.slice(0)))
    this.ensureDirs(dirnameOf(norm))
    this.mtimes.set(norm, this.tick())
    this.writes.push({ op: 'createBinary', path: norm })
    this.fire({ type: 'create', path: norm })
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const oldNorm = normalizePath(oldPath)
    const newNorm = normalizePath(newPath)
    const hasText = this.files.has(oldNorm)
    const hasBinary = this.binaries.has(oldNorm)
    if (!hasText && !hasBinary) {
      throw createFsError('ENOENT', `文件不存在：${oldNorm}`)
    }
    this.consumeFailure()
    if (hasText) {
      this.files.set(newNorm, this.files.get(oldNorm) as string)
      this.files.delete(oldNorm)
    }
    if (hasBinary) {
      this.binaries.set(newNorm, this.binaries.get(oldNorm) as Uint8Array)
      this.binaries.delete(oldNorm)
    }
    this.ensureDirs(dirnameOf(newNorm))
    this.mtimes.delete(oldNorm)
    this.mtimes.set(newNorm, this.tick())
    this.writes.push({ op: 'rename', path: newNorm })
    this.fire({ type: 'rename', oldPath: oldNorm, path: newNorm })
  }

  async delete(path: string): Promise<void> {
    const norm = normalizePath(path)
    if (!this.files.has(norm) && !this.binaries.has(norm)) {
      throw createFsError('ENOENT', `文件不存在：${norm}`)
    }
    this.consumeFailure()
    this.files.delete(norm)
    this.binaries.delete(norm)
    this.mtimes.delete(norm)
    this.writes.push({ op: 'delete', path: norm })
    this.fire({ type: 'delete', path: norm })
  }

  async exists(path: string): Promise<boolean> {
    const norm = normalizePath(path)
    return this.files.has(norm) || this.binaries.has(norm) || this.dirs.has(norm)
  }

  async mkdir(path: string): Promise<void> {
    this.ensureDirs(normalizePath(path))
  }

  async process(path: string, mutate: (current: string) => string): Promise<ProcessResult> {
    const norm = normalizePath(path)
    if (!this.files.has(norm)) {
      throw createFsError('ENOENT', `文件不存在：${norm}`)
    }
    this.consumeFailure()
    const before = this.files.get(norm) as string
    const after = mutate(before)
    this.files.set(norm, after)
    this.mtimes.set(norm, this.tick())
    this.writes.push({ op: 'process', path: norm, text: after })
    this.fire({ type: 'modify', path: norm, stat: this.statSync(norm) })
    return { before, after }
  }

  async stat(path: string): Promise<VaultFileStat | null> {
    return this.statSync(normalizePath(path))
  }

  async backup(
    path: string,
    options?: { label?: string; originalText?: string }
  ): Promise<string | null> {
    if (this.failNextBackups > 0) {
      this.failNextBackups -= 1
      return null
    }
    const norm = normalizePath(path)
    const text = options?.originalText ?? this.files.get(norm)
    if (typeof text !== 'string') return null
    const stamp = formatBackupStamp(new Date(this.now()))
    const root = this.backupRoot ? `${normalizePath(this.backupRoot)}/` : ''
    let backupPath = `${root}backups/${stamp}/${norm}`
    if (this.backups.some((record) => record.path === backupPath)) {
      let seq = 2
      while (this.backups.some((record) => record.path === backupPath)) {
        backupPath = `${root}backups/${stamp}/${norm.replace(/\.md$/i, `-${seq}.md`)}`
        if (!this.backups.some((record) => record.path === backupPath)) break
        seq += 1
      }
    }
    this.backups.push({ path: backupPath, sourcePath: norm, text, label: options?.label, at: this.now() })
    return backupPath
  }

  getResourcePath(path: string): string {
    return `app://local/${encodeURI(normalizePath(path))}`
  }

  async resolveLink(linkpath: string, sourcePath: string): Promise<string | null> {
    if (linkpath === '') return normalizePath(sourcePath)
    if (this.linkResolver) return this.linkResolver(linkpath, sourcePath)
    return this.defaultResolveLink(linkpath, sourcePath)
  }

  async openNote(
    path: string,
    options?: { newLeaf?: boolean; subpath?: string; mode?: 'tab' | 'peek' }
  ): Promise<void> {
    const norm = normalizePath(path)
    if (!this.files.has(norm) && !this.binaries.has(norm)) {
      throw createFsError('ENOENT', `文件不存在：${norm}`)
    }
    this.openedNotes.push({ path: norm, options })
  }

  getAttachmentFolder(): string | null {
    return this.attachmentFolder
  }

  getVaultName(): string {
    return this.vaultName
  }

  async loadPluginData<T = unknown>(): Promise<T | null> {
    return this.pluginData === null || this.pluginData === undefined
      ? null
      : (cloneJson(this.pluginData) as T)
  }

  async savePluginData(data: unknown): Promise<void> {
    this.saveCount += 1
    const cloned = cloneJson(data)
    this.pluginData = cloned
    this.savedSnapshots.push(cloned)
  }

  on(event: VaultEventType, listener: (payload: VaultEventPayload) => void): () => void {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
    }
  }

  /* ============================ 内部实现 ============================ */

  private tick(): number {
    const value = Math.max(this.now(), this.clock + 1)
    this.clock = value
    return value
  }

  private statSync(path: string): VaultFileStat | null {
    if (this.files.has(path)) {
      const text = this.files.get(path) as string
      return { mtime: this.mtimes.get(path) ?? 0, size: utf8Size(text) }
    }
    if (this.binaries.has(path)) {
      const bytes = this.binaries.get(path) as Uint8Array
      return { mtime: this.mtimes.get(path) ?? 0, size: bytes.byteLength }
    }
    return null
  }

  private ensureDirs(dir: string): void {
    if (!dir) return
    const parts = dir.split('/')
    let current = ''
    for (const part of parts) {
      current = current ? `${current}/${part}` : part
      this.dirs.add(current)
    }
  }

  private consumeFailure(): void {
    if (this.failNextWrites > 0) {
      this.failNextWrites -= 1
      throw createFsError('EACCES', '模拟写入失败（failNextWrites）')
    }
  }

  private defaultResolveLink(linkpath: string, sourcePath: string): string | null {
    const raw = normalizePath(linkpath)
    if (!raw) return null
    const withMd = raw.toLowerCase().endsWith('.md') ? raw : `${raw}.md`
    const sourceDir = dirnameOf(normalizePath(sourcePath))
    const tryPaths = [
      raw,
      withMd,
      sourceDir ? `${sourceDir}/${raw}` : raw,
      sourceDir ? `${sourceDir}/${withMd}` : withMd,
    ]
    for (const candidate of tryPaths) {
      if (this.files.has(candidate) || this.binaries.has(candidate)) return candidate
    }
    // 按 basename / 路径后缀匹配
    const matches: string[] = []
    const all = [...this.files.keys(), ...this.binaries.keys()]
    for (const path of all) {
      const base = basenameOf(path)
      if (base === raw || base === withMd) {
        matches.push(path)
        continue
      }
      if (path === withMd || path.endsWith(`/${withMd}`)) matches.push(path)
    }
    const unique = [...new Set(matches)]
    return unique.length === 1 ? unique[0] : null
  }

  private fire(payload: VaultEventPayload): void {
    if (!this.emitEvents) return
    this.dispatch(payload)
  }

  private dispatch(payload: VaultEventPayload): void {
    const set = this.listeners.get(payload.type)
    if (!set) return
    for (const listener of [...set]) {
      try {
        listener(payload)
      } catch {
        // 监听器异常不应破坏适配器写入；store 内部自行捕获。
      }
    }
  }
}

function createFsError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function formatBackupStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}
