/**
 * 空想书典 · 设定 —— 响应式 LoreStore（唯一工厂 `createLoreStore`）。
 *
 * 职责（docs/CONTRACTS.md ③ / ⑦ / 2.4）：
 * - 载入 data.json（settings / meta / ui）与设定文件夹全部 Markdown，解析为 `LoreDocument → LoreNode` 树；
 * - 提供状态 `LoreStoreState`（Vue `reactive`）与全部动作 `LoreStore`（结构编辑、标签/关系、双链、导入/图片、撤销重做、UI 记忆）；
 * - 所有写回经 `VaultIO`（350ms 防抖 / 首次备份 / 自身写入回声抑制 / CAS 冲突保护 / 外部事件迁移）；
 * - 结构动作一律「候选树 → validateLoreTreeInvariants → 提交」；失败不修改、不压历史。
 *
 * 依赖方向：只依赖 `core/*`、`settings`、`VaultIO` 与 `VaultAdapter` 接口；本文件不 import `obsidian`。
 * 说明：契约把 `data.json` 规范化列在 `src/store/data-normalize.ts`；本任务允许的文件集合没有该文件，
 * 因此 `LoreDataVersionError` / `createEmptyMeta` / `createDefaultUiState` / `normalizeMeta` / `normalizeUiState` /
 * `normalizePluginData` 以具名导出实现于本文件（签名与 2.4 一致），后续可直接迁移/转发到独立文件。
 */

import { reactive, shallowReactive } from 'vue'
import { normalizeOrbitViews, sanitizeOrbitState } from '../core/orbit-state'
import {
  DATA_SAVE_DEBOUNCE_MS,
  DEFAULT_ATTACHMENT_SUBFOLDER,
  HISTORY_TEXT_GROUP_MS,
  LORE_DATA_VERSION,
  MAX_RELATION_DESCRIPTION_LENGTH,
  MAX_RELATION_LABEL_LENGTH,
  MAX_TAG_LENGTH,
  NAV_HISTORY_LIMIT,
  RELATION_TITLE_MAX_LENGTH,
} from '../core/constants'
import { hashText } from '../core/hash'
import type {
  AddNodeInput,
  AddRelationInput,
  CreateLinkedNodeInput,
  ImageImportInput,
  ImageImportResult,
  ImportMarkdownOptions,
  InlineRenderOptions,
  InsertLinkInput,
  LoreBacklink,
  LoreBacklinkIndex,
  LoreCleanupResult,
  LoreClipboard,
  LoreCutPayload,
  LoreDocument,
  LoreDocumentStats,
  LoreHeadingLevel,
  LoreHistorySnapshot,
  LoreHistoryState,
  LoreImageUi,
  LoreKindId,
  LoreLinkTargetCandidate,
  LoreLocation,
  LoreMapViewport,
  LoreMeta,
  LoreNavigationLocation,
  LoreNode,
  LoreNodeIndex,
  LoreNodeMeta,
  LoreNodeSource,
  LoreNodeTarget,
  LoreNodeUid,
  LoreOpenLocationOptions,
  LoreOrphanEntry,
  LoreOutgoingLink,
  LoreOverlayKey,
  LoreOverlayState,
  LorePeekContent,
  LorePluginData,
  LoreReloadOptions,
  LoreRelation,
  LoreRelationEndpoint,
  LoreRelationView,
  LoreScrollPosition,
  LoreSearchResult,
  LoreSelectDocumentOptions,
  LoreSelectNodeOptions,
  LoreTitleMode,
  LoreTreeDirection,
  LoreTreeEdgeStyle,
  LoreUiState,
  LoreViewMode,
  LoreWriteConflict,
  MoveMode,
  MovePlacement,
  OpenLinkPickerInput,
  ParseLoreMarkdownOptions,
  PastePosition,
  PeekTarget,
  RelationPatch,
  ContextMenuState,
} from '../core/types'
import type {
  CreateLoreStoreOptions,
  LoreStore,
  LoreStoreState,
  ProcessResult,
  VaultAdapter,
  VaultEventPayload,
  VaultFileInfo,
  VaultFileStat,
} from '../core/contracts'
import { normalizeSettings, type LoreSettings } from '../settings'
import {
  collectBlockIds,
  createBlockId,
  extractBlockId,
  isValidBlockId,
  nodeMetaKey,
  nodeUiKey,
  parseNodeMetaKey,
  parseUiKey,
} from '../core/block-id'
import {
  extractEmbedTargets,
  extractImageRefs,
  inlineMarkdownToText,
  parseInlineImage,
  renderInlineMarkdown,
} from '../core/inline-markdown'
import { parseLoreImport, parseLoreMarkdown, splitSourceLines } from '../core/markdown-parse'
import {
  serializeClipboardMarkdown,
  separateQuotes,
  serializeLoreDocument,
  serializeLoreNodeLine,
  serializeNodeSubtreeMarkdown,
} from '../core/markdown-serialize'
import {
  computeDepthMap,
  findNodeByUiKey,
  flattenAllRows,
  indexLoreTree,
  lorePath,
  lorePathIds,
  loreSibling,
  resolveDocumentAppendParent,
  resolveLastChildTarget,
  subtreeNodes,
  validateLoreTreeInvariants,
} from '../core/tree'
import { applyLoreMovePlan, planLoreMove } from '../core/move'
import { KINDS } from '../core/kinds'
import { normalizeTagName, sanitizeNodeTags } from '../core/tags'
import {
  createRelationId,
  endpointKey,
  relationColor,
  relationIcon,
  relationsOf,
  remapDocRelations,
  remapNodeRelations,
  removeRelationsForNodes,
  sameEndpoint,
  validateRelationInput,
  type RelationEndpointInfo,
} from '../core/relations'
import { searchLoreDocuments } from '../core/search'
import {
  backlinksForNode,
  backlinksForNote,
  buildBacklinkIndex,
  buildBlockLink,
  buildNoteLink,
  isSettingNotePath,
  parseWikilinks,
  scanNodeLinks,
  type WikilinkResolver,
} from '../core/wikilinks'
import { resolveDocumentCreatePath, sanitizeDocumentTitle } from '../core/doc-path'
import { isImageFileName, sanitizeAttachmentName } from '../core/media'
import { clampWidth, resetWidth } from '../core/lore-layout'
import { loreFoldedIdsForLevel, loreInitialFoldedIds } from '../core/layout'
import { loreNavCollapseIds } from '../core/nav-tree'
import { VaultIO } from './vault-io'
import { canRedo, canUndo, checkpointLore, createLoreHistory, stepLoreHistory } from './history'

/* ============================================================================
 * 一、data.json 规范化（data-normalize 等价实现；见文件头说明）
 * ========================================================================== */

/** data.json 的 `version` 高于当前支持版本：只读不写，避免覆盖新版本数据。 */
export class LoreDataVersionError extends Error {
  readonly found: number

  constructor(found: number) {
    super(`数据版本 ${found} 高于当前支持的版本 ${LORE_DATA_VERSION}，已进入只读模式以保护数据`)
    this.name = 'LoreDataVersionError'
    this.found = found
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickEnum<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T {
  return typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback
}

/** 深拷贝纯数据（JSON 往返；兼容 Vue 响应式 Proxy）。 */
function clonePlain<T>(value: T): T {
  if (value === null || value === undefined) return value
  if (typeof value !== 'object') return value
  return JSON.parse(JSON.stringify(value)) as T
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function basenameOfDoc(docPath: string): string {
  const norm = String(docPath ?? '').replace(/\\/g, '/')
  const segment = norm.slice(norm.lastIndexOf('/') + 1)
  return segment.replace(/\.md$/i, '')
}

function dirnameOf(path: string): string {
  const norm = String(path ?? '').replace(/\\/g, '/')
  const index = norm.lastIndexOf('/')
  return index < 0 ? '' : norm.slice(0, index)
}

function normalizeRelPath(input: string): string {
  return String(input ?? '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
}

function truncateText(text: string, max: number): string {
  const value = String(text ?? '')
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1))}…`
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function emptySearchResult(): LoreSearchResult {
  return { query: '', tokens: [], hits: [], hitIds: {}, keepIds: {} }
}

/** 空 meta（含 docs / orphans 空容器）。 */
export function createEmptyMeta(): LoreMeta {
  return {
    nodes: {},
    tagMeta: {},
    relations: [],
    docs: {},
    orphans: { nodes: {}, relations: {}, docs: {} },
  }
}

/** 默认 UI 状态（见 CONTRACTS 1.7）。 */
export function createDefaultUiState(settings: LoreSettings): LoreUiState {
  return {
    view: settings.defaultView,
    activeDocPath: null,
    activeBlockId: null,
    activeWeakKey: null,
    scope: 'all',
    navFold: [],
    folded: {},
    widths: { nav: 220, detail: 348 },
    navClosed: false,
    detailClosed: false,
    treeDirection: settings.defaultTreeDirection,
    treeEdgeStyle: settings.defaultTreeEdgeStyle,
    query: '',
    linksOpen: false,
    referenceTab: 'backlinks',
    positions: {},
    mapViews: {},
    historyBack: [],
    historyForward: [],
  }
}

function sanitizeNodeMetaValue(raw: Record<string, unknown>): { entry: LoreNodeMeta; hasField: boolean } {
  const entry: LoreNodeMeta = {}
  let hasField = false
  if (Array.isArray(raw.tags)) {
    entry.tags = sanitizeNodeTags(raw.tags.filter((t): t is string => typeof t === 'string'))
    hasField = true
  }
  if ('kind' in raw) {
    entry.kind =
      typeof raw.kind === 'string' && Object.prototype.hasOwnProperty.call(KINDS, raw.kind)
        ? (raw.kind as LoreKindId)
        : null
    hasField = true
  }
  if (isRecord(raw.imageUi)) {
    const imageUi: Record<string, LoreImageUi> = {}
    for (const [key, value] of Object.entries(raw.imageUi)) {
      if (!key || !isRecord(value)) continue
      const clean: LoreImageUi = {}
      if (typeof value.hidden === 'boolean') clean.hidden = value.hidden
      if (value.width === null) clean.width = null
      else if (typeof value.width === 'number' && Number.isFinite(value.width) && value.width > 0) {
        clean.width = Math.round(value.width)
      }
      if (Object.keys(clean).length > 0) imageUi[key] = clean
    }
    if (Object.keys(imageUi).length > 0) {
      entry.imageUi = imageUi
      hasField = true
    }
  }
  return { entry, hasField }
}

function normalizeEndpoint(raw: unknown): LoreRelationEndpoint | null {
  if (!isRecord(raw)) return null
  if (raw.kind === 'node') {
    if (typeof raw.docPath !== 'string' || !raw.docPath) return null
    if (typeof raw.blockId !== 'string' || !isValidBlockId(raw.blockId)) return null
    return { kind: 'node', docPath: raw.docPath, blockId: raw.blockId }
  }
  if (raw.kind === 'set') {
    if (typeof raw.docPath !== 'string' || !raw.docPath) return null
    return { kind: 'set', docPath: raw.docPath }
  }
  if (raw.kind === 'note') {
    if (typeof raw.path !== 'string' || !raw.path || !/\.md$/i.test(raw.path)) return null
    return { kind: 'note', path: raw.path }
  }
  return null
}

function normalizeRelationRecord(
  raw: unknown,
  now: () => number,
  warnings: string[]
): LoreRelation | null {
  if (!isRecord(raw)) {
    warnings.push('meta.relations 中有非对象条目，已丢弃')
    return null
  }
  if (typeof raw.id !== 'string' || !raw.id.trim()) {
    warnings.push('meta.relations 中有缺少 id 的条目，已丢弃')
    return null
  }
  const id = raw.id.trim()
  const from = normalizeEndpoint(raw.from)
  const to = normalizeEndpoint(raw.to)
  if (!from || !to) {
    warnings.push(`关系 "${id}" 端点非法，已丢弃`)
    return null
  }
  const label = typeof raw.label === 'string' ? raw.label.trim().replace(/\s+/g, ' ') : ''
  if (!label) {
    warnings.push(`关系 "${id}" 缺少标签，已丢弃`)
    return null
  }
  const relation: LoreRelation = {
    id,
    from,
    to,
    label: label.slice(0, MAX_RELATION_LABEL_LENGTH),
  }
  if (typeof raw.reverseLabel === 'string' && raw.reverseLabel.trim()) {
    relation.reverseLabel = raw.reverseLabel.trim().slice(0, MAX_RELATION_LABEL_LENGTH)
  }
  if (typeof raw.description === 'string' && raw.description.trim()) {
    relation.description = raw.description.trim().slice(0, MAX_RELATION_DESCRIPTION_LENGTH)
  }
  if (typeof raw.color === 'string' && raw.color) relation.color = raw.color
  relation.createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now()
  return relation
}

function normalizeMetaInternal(raw: unknown, now: () => number, warnings: string[]): LoreMeta {
  const meta = createEmptyMeta()
  if (!isRecord(raw)) return meta

  if (isRecord(raw.nodes)) {
    for (const [key, value] of Object.entries(raw.nodes)) {
      if (!parseNodeMetaKey(key)) {
        warnings.push(`meta.nodes 键 "${key}" 非法（应为 docPath#blockId），已忽略`)
        continue
      }
      if (!isRecord(value)) {
        warnings.push(`meta.nodes["${key}"] 不是对象，已丢弃`)
        continue
      }
      const { entry, hasField } = sanitizeNodeMetaValue(value)
      if (hasField) meta.nodes[key] = entry
      else warnings.push(`meta.nodes["${key}"] 无可识别字段（heading 以 Markdown 为真源），已忽略`)
    }
  }

  if (isRecord(raw.tagMeta)) {
    const catalog: LoreMeta['tagMeta'] = Object.create(null)
    for (const [name, value] of Object.entries(raw.tagMeta)) {
      const clean = normalizeTagName(name)
      if (!clean) {
        warnings.push('meta.tagMeta 中有空标签名，已忽略')
        continue
      }
      // 接受旧时间戳或对象记录，只保留标签的创建时间。
      const created = isRecord(value) ? value.createdAt : value
      const createdAt = typeof created === 'number' && Number.isFinite(created) ? created : now()
      catalog[clean] = { createdAt }
    }
    meta.tagMeta = catalog
  }

  if (Array.isArray(raw.relations)) {
    const usedIds = new Set<string>()
    for (const item of raw.relations) {
      const relation = normalizeRelationRecord(item, now, warnings)
      if (!relation) continue
      if (usedIds.has(relation.id)) {
        relation.id = createRelationId(usedIds)
        warnings.push(`关系 id 冲突，已重新生成：${relation.id}`)
      }
      usedIds.add(relation.id)
      meta.relations.push(relation)
    }
  }

  if (isRecord(raw.docs)) {
    for (const [path, value] of Object.entries(raw.docs)) {
      if (
        typeof path !== 'string' ||
        !path ||
        !isRecord(value) ||
        (value.titleMode !== 'lone-h1' && value.titleMode !== 'none')
      ) {
        warnings.push(`meta.docs["${path}"] 非法，已丢弃`)
        continue
      }
      meta.docs![path] = { titleMode: value.titleMode }
    }
  }

  const orphans = meta.orphans!
  if (isRecord(raw.orphans)) {
    if (isRecord(raw.orphans.nodes)) {
      for (const [key, value] of Object.entries(raw.orphans.nodes)) {
        if (!parseNodeMetaKey(key) || !isRecord(value) || !isRecord(value.value)) continue
        const { entry } = sanitizeNodeMetaValue(value.value)
        const deletedAt =
          typeof value.deletedAt === 'number' && Number.isFinite(value.deletedAt)
            ? value.deletedAt
            : now()
        orphans.nodes[key] = { value: entry, deletedAt }
      }
    }
    if (isRecord(raw.orphans.relations)) {
      for (const [key, value] of Object.entries(raw.orphans.relations)) {
        if (!isRecord(value) || !isRecord(value.value)) continue
        const relation = normalizeRelationRecord(value.value, now, [])
        if (!relation) continue
        const deletedAt =
          typeof value.deletedAt === 'number' && Number.isFinite(value.deletedAt)
            ? value.deletedAt
            : now()
        orphans.relations[key] = { value: relation, deletedAt }
      }
    }
    if (isRecord(raw.orphans.docs)) {
      for (const [path, value] of Object.entries(raw.orphans.docs)) {
        if (!path || !isRecord(value) || !isRecord(value.value)) continue
        const mode = value.value.titleMode
        if (mode !== 'lone-h1' && mode !== 'none') continue
        const deletedAt =
          typeof value.deletedAt === 'number' && Number.isFinite(value.deletedAt)
            ? value.deletedAt
            : now()
        orphans.docs![path] = { value: { titleMode: mode }, deletedAt }
      }
    }
  }

  return meta
}

/** 规范化 `meta` 段（签名见 2.4；脏条目丢弃，不修改入参）。 */
export function normalizeMeta(raw: unknown, now: () => number = () => Date.now()): LoreMeta {
  return normalizeMetaInternal(raw, now, [])
}

function normalizePositions(raw: unknown): Record<string, LoreScrollPosition> {
  const out: Record<string, LoreScrollPosition> = {}
  if (!isRecord(raw)) return out
  for (const [docPath, value] of Object.entries(raw)) {
    if (!docPath || !isRecord(value)) continue
    const scrollTop =
      typeof value.scrollTop === 'number' && Number.isFinite(value.scrollTop) && value.scrollTop >= 0
        ? value.scrollTop
        : 0
    const pos: LoreScrollPosition = { scrollTop }
    if (typeof value.rowKey === 'string' && value.rowKey && typeof value.rowOffset === 'number' && Number.isFinite(value.rowOffset)) {
      pos.rowKey = value.rowKey
      pos.rowOffset = Math.max(0, value.rowOffset)
    }
    if (typeof value.scrollLeft === 'number' && Number.isFinite(value.scrollLeft)) {
      pos.scrollLeft = value.scrollLeft
    }
    if (typeof value.anchorBlockId === 'string' && value.anchorBlockId) {
      pos.anchorBlockId = value.anchorBlockId
    } else if (value.anchorBlockId === null) {
      pos.anchorBlockId = null
    }
    out[docPath] = pos
  }
  return out
}

function normalizeMapViews(raw: unknown): Record<string, LoreMapViewport> {
  const out: Record<string, LoreMapViewport> = {}
  if (!isRecord(raw)) return out
  for (const [docPath, value] of Object.entries(raw)) {
    if (!docPath || !isRecord(value)) continue
    const zoom =
      typeof value.zoom === 'number' && Number.isFinite(value.zoom) && value.zoom > 0 ? value.zoom : 1
    const panX = typeof value.panX === 'number' && Number.isFinite(value.panX) ? value.panX : 0
    const panY = typeof value.panY === 'number' && Number.isFinite(value.panY) ? value.panY : 0
    out[docPath] = { zoom, panX, panY }
  }
  return out
}

function normalizeNavLocation(raw: unknown): LoreNavigationLocation | null {
  if (!isRecord(raw)) return null
  const view = pickEnum(raw.view, ['write', 'map', 'orbit'] as const, 'write')
  const docPath = typeof raw.docPath === 'string' && raw.docPath ? raw.docPath : null
  const blockId = typeof raw.blockId === 'string' && raw.blockId ? raw.blockId : null
  const weakKey = typeof raw.weakKey === 'string' && raw.weakKey ? raw.weakKey : null
  return { view, docPath, blockId, weakKey }
}

function normalizeNavLocations(raw: unknown): LoreNavigationLocation[] {
  if (!Array.isArray(raw)) return []
  const list: LoreNavigationLocation[] = []
  for (const item of raw) {
    const loc = normalizeNavLocation(item)
    if (loc) list.push(loc)
  }
  return list.slice(-NAV_HISTORY_LIMIT)
}

function isValidNavFoldKey(key: string): boolean {
  if (!key) return false
  const index = key.lastIndexOf('#')
  if (index < 0) return true
  const docPart = key.slice(0, index)
  const uiKey = key.slice(index + 1)
  return docPart.length > 0 && parseUiKey(uiKey) !== null
}

/** 规范化 `ui` 段（见 CONTRACTS 1.7 / 2.4）。 */
export function normalizeUiState(raw: unknown, settings: LoreSettings): LoreUiState {
  const def = createDefaultUiState(settings)
  if (!isRecord(raw)) return def
  const ui: LoreUiState = { ...def }

  ui.view = pickEnum(raw.view, ['write', 'map', 'orbit'] as const, settings.defaultView)
  ui.activeDocPath = typeof raw.activeDocPath === 'string' && raw.activeDocPath ? raw.activeDocPath : null
  ui.activeBlockId = typeof raw.activeBlockId === 'string' && raw.activeBlockId ? raw.activeBlockId : null
  ui.activeWeakKey = typeof raw.activeWeakKey === 'string' && raw.activeWeakKey ? raw.activeWeakKey : null
  ui.scope = raw.scope === 'set' ? 'set' : 'all'

  if (Array.isArray(raw.navFold)) {
    const items: string[] = []
    for (const item of raw.navFold) {
      if (typeof item === 'string' && isValidNavFoldKey(item)) items.push(item)
    }
    ui.navFold = [...new Set(items)]
  }

  if (isRecord(raw.folded)) {
    const folded: Record<string, string[]> = {}
    for (const [docPath, keys] of Object.entries(raw.folded)) {
      if (!docPath || !Array.isArray(keys)) continue
      const list: string[] = []
      for (const key of keys) {
        if (typeof key === 'string' && parseUiKey(key) !== null) list.push(key)
      }
      const unique = [...new Set(list)]
      if (unique.length > 0 || (keys.length === 0 && /\.md$/i.test(docPath))) folded[docPath] = unique
    }
    ui.folded = folded
  }

  if (isRecord(raw.widths)) {
    const widths = raw.widths as { nav?: unknown; detail?: unknown }
    ui.widths = {
      nav: clampWidth('nav', (widths.nav ?? def.widths.nav) as number | string | null | undefined),
      detail: clampWidth('detail', (widths.detail ?? def.widths.detail) as number | string | null | undefined),
    }
  }

  ui.navClosed = raw.navClosed === true
  ui.detailClosed = raw.detailClosed === true
  ui.treeDirection = pickEnum(raw.treeDirection, ['single', 'double'] as const, settings.defaultTreeDirection)
  ui.treeEdgeStyle = pickEnum(raw.treeEdgeStyle, ['elbow', 'curve'] as const, settings.defaultTreeEdgeStyle)
  ui.query = typeof raw.query === 'string' ? raw.query : ''
  ui.linksOpen = raw.linksOpen === true
  ui.referenceTab = pickEnum(raw.referenceTab, ['backlinks', 'toc', 'relations'] as const, 'backlinks')
  ui.positions = normalizePositions(raw.positions)
  ui.mapViews = normalizeMapViews(raw.mapViews)
  if (raw.orbitViews) ui.orbitViews = normalizeOrbitViews(raw.orbitViews)
  ui.historyBack = normalizeNavLocations(raw.historyBack)
  ui.historyForward = normalizeNavLocations(raw.historyForward)
  return ui
}

/** 规范化整份 data.json（null → 全新；version > 1 抛 `LoreDataVersionError`）。 */
export function normalizePluginData(
  raw: unknown,
  fallbackSettings: LoreSettings,
  now: () => number = () => Date.now()
): { data: LorePluginData; warnings: string[] } {
  const warnings: string[] = []
  if (raw === null || raw === undefined || !isRecord(raw)) {
    const settings = normalizeSettings(fallbackSettings)
    return {
      data: { version: LORE_DATA_VERSION, settings, meta: createEmptyMeta(), ui: createDefaultUiState(settings) },
      warnings,
    }
  }
  const rawVersion = raw.version
  const found =
    typeof rawVersion === 'number'
      ? rawVersion
      : typeof rawVersion === 'string' && rawVersion.trim()
        ? Number(rawVersion)
        : 1
  if (Number.isFinite(found) && found > LORE_DATA_VERSION) {
    throw new LoreDataVersionError(found)
  }
  const settings =
    raw.settings !== undefined && raw.settings !== null
      ? normalizeSettings(raw.settings)
      : normalizeSettings(fallbackSettings)
  const meta = normalizeMetaInternal(raw.meta, now, warnings)
  const ui = normalizeUiState(raw.ui, settings)
  return { data: { version: LORE_DATA_VERSION, settings, meta, ui }, warnings }
}

/* ============================================================================
 * 二、模块级小工具
 * ========================================================================== */

function newSource(): LoreNodeSource {
  return { lineStart: -1, lineEnd: -1, rawLines: [], blankBefore: 0, dirty: true }
}

function relationTouchesDoc(relation: LoreRelation, docPath: string): boolean {
  const hits = (endpoint: LoreRelationEndpoint): boolean => {
    if (!endpoint) return false
    if (endpoint.kind === 'node' || endpoint.kind === 'set') return endpoint.docPath === docPath
    return endpoint.path === docPath
  }
  return hits(relation.from) || hits(relation.to)
}

function relationTouchesBlocks(relation: LoreRelation, docPath: string, blockIds: ReadonlySet<string>): boolean {
  const hits = (endpoint: LoreRelationEndpoint): boolean =>
    endpoint?.kind === 'node' && endpoint.docPath === docPath && blockIds.has(endpoint.blockId)
  return hits(relation.from) || hits(relation.to)
}

function relationDocOf(from: LoreRelationEndpoint, to: LoreRelationEndpoint): string | null {
  if (from.kind === 'node') return from.docPath
  if (to.kind === 'node') return to.docPath
  if (from.kind === 'set') return from.docPath
  if (to.kind === 'set') return to.docPath
  return null
}

/** 关系去重键（from, to, label）。 */
function relationDedupeKey(relation: Pick<LoreRelation, 'from' | 'to' | 'label'>): string {
  return `${endpointKey(relation.from)}|${endpointKey(relation.to)}|${relation.label}`
}

function dedupeRelations(relations: readonly LoreRelation[]): LoreRelation[] {
  const seen = new Set<string>()
  const out: LoreRelation[] = []
  for (const relation of relations) {
    const key = relationDedupeKey(relation)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(relation)
  }
  return out
}

/** 节点文本行首是否命中 heading/list/quote/整行图片语法（I6c：text 行不得命中）。 */
function isForbiddenTextLine(markdown: string): boolean {
  if (/^#{1,6}\s/.test(markdown)) return true
  if (/^[-*+](?:[ \t]|$)/.test(markdown)) return true
  if (/^>/.test(markdown)) return true
  if (/^!\[[^\]]*\]\([^)\s]+\)$/.test(markdown)) return true
  if (/^!\[\[([^\]]+)\]\]$/.test(markdown)) return true
  return false
}

interface NormalizedNodeContent {
  blockType: LoreNode['blockType']
  markdown: string
  heading: LoreHeadingLevel
  rawLevel: number | null
  images?: LoreNode['images']
}

/**
 * 按内容不变式 I6 归一/校验「更新节点正文」的输入（CONTRACTS 3.3 `updateNodeMarkdown`）。
 * 返回 null 表示应拒绝且不修改任何状态。
 */
function normalizeNodeContentForUpdate(
  blockType: LoreNode['blockType'],
  markdown: string,
  heading: LoreHeadingLevel,
  rawLevel: number | null
): NormalizedNodeContent | null {
  const input = typeof markdown === 'string' ? markdown : ''
  // 所有节点：末尾不得含可被 extractBlockId 识别的块 ID（块 ID 只经 node.blockId 表达）
  if (extractBlockId(input).blockId !== null) return null
  if (blockType === 'bullet' || blockType === 'empty') {
    const m = input.trim()
    if (m === '') return { blockType: 'empty', markdown: '', heading: 0, rawLevel: null }
    if (heading === 0 && /^#{1,6}\s/.test(m)) return null
    return { blockType: 'bullet', markdown: m, heading: heading ?? 0, rawLevel: null }
  }
  if (blockType === 'quote') {
    const m = input
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n')
    return { blockType: 'quote', markdown: m, heading: heading ?? 0, rawLevel: null }
  }
  if (blockType === 'text') {
    const m = input.trim()
    if (isForbiddenTextLine(m)) return null
    return { blockType: 'text', markdown: m, heading: 0, rawLevel: null }
  }
  if (blockType === 'heading') {
    const m = input.trim()
    const rl = rawLevel ?? Math.max(1, heading || 1)
    return {
      blockType: 'heading',
      markdown: m,
      heading: Math.min(3, rl) as LoreHeadingLevel,
      rawLevel: rl,
    }
  }
  if (blockType === 'image') {
    const m = input.trim()
    const ref = parseInlineImage(m)
    if (!ref || ref.raw !== m) return null
    return { blockType: 'image', markdown: m, heading: 0, rawLevel: null, images: [ref] }
  }
  return null
}

/** 同一父级下按 sortOrder 升序的子节点（保持输入顺序用于相等排序）。 */
function sortedChildrenOf(nodes: readonly LoreNode[], parentId: string | null): LoreNode[] {
  return nodes.filter((n) => (n.parentId ?? null) === parentId).sort((a, b) => a.sortOrder - b.sortOrder)
}

/** 所有同级按当前顺序重新编号为 index * 1000。 */
function reindexAll(nodes: LoreNode[]): void {
  const groups = new Map<string | null, LoreNode[]>()
  for (const node of nodes) {
    const key = node.parentId ?? null
    const arr = groups.get(key)
    if (arr) arr.push(node)
    else groups.set(key, [node])
  }
  for (const arr of groups.values()) {
    arr.sort((a, b) => a.sortOrder - b.sortOrder)
    arr.forEach((node, index) => {
      node.sortOrder = index * 1000
    })
  }
}

function assignDepths(nodes: LoreNode[]): void {
  const depths = computeDepthMap(nodes)
  for (const node of nodes) node.depth = depths.get(node.uid) ?? 0
}

interface ImportPlacement {
  kind: 'root-end' | 'doc-append' | 'append-child' | 'target'
  parentUid?: string
  targetUid?: string
  position?: PastePosition
}

interface PreparedImport {
  nodes: LoreNode[]
  rootUids: string[]
}

interface WriteHooksState {
  conflict: LoreWriteConflict | null
}

/* ============================================================================
 * 三、createLoreStore
 * ========================================================================== */

/**
 * 创建响应式 LoreStore。
 * 返回对象实现 `LoreStore` 接口；`state` 为 Vue `reactive` 对象（组件只读，修改一律走动作）。
 */
export function createLoreStore(options: CreateLoreStoreOptions): LoreStore {
  const adapter: VaultAdapter = options.adapter
  const now: () => number = options.now ?? (() => Date.now())
  const random: () => number = options.random ?? (() => Math.random())
  const initialSettings = normalizeSettings(options.settings)
  const initialUi = createDefaultUiState(initialSettings)
  const hooksState: WriteHooksState = { conflict: null }

  const state = reactive({
    status: 'idle',
    error: null,
    saveError: null,
    warnings: [],
    saving: false,
    pendingWriteCount: 0,
    lastSavedAt: null,
    settings: initialSettings,
    docs: [],
    docsByPath: {},
    indexes: {},
    meta: createEmptyMeta(),
    ui: initialUi,
    activeDocPath: null,
    activeUid: null,
    activeDoc: null,
    activeIndex: null,
    activeNode: null,
    activePath: [],
    view: initialUi.view,
    scope: initialUi.scope,
    foldedUids: new Set(),
    foldedByDoc: {},
    navFoldKeys: new Set(),
    revealTick: 0,
    navFocus: null,
    searchQuery: '',
    searchResult: emptySearchResult(),
    backlinks: { byNodeKey: {}, byNotePath: {} },
    activeBacklinks: [],
    activeOutgoingLinks: [],
    activeRelations: [],
    overlays: { tagPanel: null, relationPanel: null, linkPicker: null, contextMenu: null, peek: null },
    clipboard: null,
    canUndo: false,
    canRedo: false,
    historyDepth: { undo: 0, redo: 0 },
    historyTick: 0,
    conflict: null,
  }) as unknown as LoreStoreState

  /* ---------------------------- 内部状态（非响应式） ---------------------------- */

  let disposed = false
  let readOnly = false
  let dataVersion = 0
  let savedDataVersion = 0
  let dataSaveTimer: ReturnType<typeof setTimeout> | null = null
  let savePromise: Promise<void> | null = null
  let saveAllPromise: Promise<void> | null = null
  let embedRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let dataWarnings: string[] = []
  let currentFolder = ''
  let unsubscribeVault: (() => void) | null = null
  let embedUnsubs: Array<() => void> = []
  let allNotesCache: VaultFileInfo[] | null = null
  const creatingDocs = new Set<string>()

  const histories = new Map<string, LoreHistoryState>()
  const navigationGuards = new Set<() => boolean>()
  function canNavigate(): boolean {
    for (const guard of navigationGuards) if (!guard()) return false
    return true
  }
  const revisions = shallowReactive(new WeakMap<LoreHistoryState, number>())
  let historySequence = 0
  function menuHistory(docPath: string) {
    const stack = histories.get(docPath)
    return {
      canUndo: !!stack && canUndo(stack), canRedo: !!stack && canRedo(stack),
      revision: stack ? revisions.get(stack) ?? 0 : 0,
    }
  }
  const uidSeqByDoc = new Map<string, number>()
  const embedCache = new Map<string, string | null>()
  const externalResolveCache = new Map<string, string | null>()
  const noteExistsCache = new Map<string, boolean>()
  /**
   * 链接缓存代际：invalidateLinkCaches() 递增后，正在执行的 prefetch 发现代际变化会提前放弃，
   * 避免把失效前解析出的旧结果写回缓存。
   */
  let linkCacheGeneration = 0

  /** 整体失效外部链接解析与笔记存在性缓存（外部笔记/设定文档增删改后调用）。 */
  function invalidateLinkCaches(): void {
    linkCacheGeneration += 1
    externalResolveCache.clear()
    noteExistsCache.clear()
  }

  /* ---------------------------- 基础同步辅助 ---------------------------- */

  function syncPending(): void {
    const dataPending = !readOnly && dataVersion > savedDataVersion ? 1 : 0
    state.pendingWriteCount = vaultIO.pendingCount() + dataPending
  }

  function markDataDirty(): void {
    if (readOnly) return
    dataVersion += 1
    if (!dataSaveTimer) {
      dataSaveTimer = setTimeout(() => {
        dataSaveTimer = null
        void persistData().catch(() => undefined)
      }, DATA_SAVE_DEBOUNCE_MS)
    }
    syncPending()
  }

  async function persistData(): Promise<void> {
    if (readOnly) return
    if (dataSaveTimer) {
      clearTimeout(dataSaveTimer)
      dataSaveTimer = null
    }
    if (savePromise) {
      await savePromise.catch(() => undefined)
      if (dataVersion <= savedDataVersion) return
    }
    const targetVersion = dataVersion
    const payload = clonePlain({
      version: LORE_DATA_VERSION,
      settings: state.settings,
      meta: state.meta,
      ui: state.ui,
    })
    state.saving = true
    syncPending()
    const task = (async (): Promise<void> => {
      try {
        await adapter.savePluginData(payload)
        savedDataVersion = targetVersion
        state.lastSavedAt = now()
      } catch (error) {
        state.saveError = `保存 data.json 失败：${errorMessage(error)}`
      } finally {
        state.saving = false
        syncPending()
      }
    })()
    savePromise = task
    try {
      await task
    } finally {
      if (savePromise === task) savePromise = null
    }
    if (dataVersion > savedDataVersion && !readOnly && state.saveError === null && !dataSaveTimer) {
      dataSaveTimer = setTimeout(() => {
        dataSaveTimer = null
        void persistData().catch(() => undefined)
      }, DATA_SAVE_DEBOUNCE_MS)
    }
  }

  function rebuildWarnings(): void {
    const list = [...dataWarnings]
    for (const doc of state.docs) for (const message of doc.warnings ?? []) list.push(message)
    state.warnings = list
  }

  /* ---------------------------- 历史快照 ---------------------------- */

  function getHistory(docPath: string): LoreHistoryState {
    let history = histories.get(docPath)
    if (!history) {
      history = createLoreHistory()
      histories.set(docPath, history)
    }
    return history
  }

  function syncHistoryFlags(): void {
    const docPath = state.activeDocPath
    const history = docPath ? histories.get(docPath) : undefined
    state.canUndo = history ? canUndo(history) : false
    state.canRedo = history ? canRedo(history) : false
    state.historyDepth = {
      undo: history ? history.past.length : 0,
      redo: history ? history.future.length : 0,
    }
  }

  function captureHistorySnapshot(docPath: string, label?: string): LoreHistorySnapshot {
    const doc = state.docsByPath[docPath]
    const nodes = doc ? clonePlain(doc.nodes) : []
    const metaNodes: Record<string, LoreNodeMeta> = {}
    for (const [key, value] of Object.entries(state.meta.nodes)) {
      if (key.startsWith(`${docPath}#`)) metaNodes[key] = clonePlain(value)
    }
    const relations = state.meta.relations
      .filter((relation) => relationTouchesDoc(relation, docPath))
      .map((relation) => clonePlain(relation))
    const activeUid = state.activeDocPath === docPath ? state.activeUid : null
    const snapshot: LoreHistorySnapshot = {
      nodes,
      meta: { nodes: metaNodes, relations },
      activeUid,
      selectedUids: activeUid ? [activeUid] : [],
    }
    if (label) snapshot.label = label
    return snapshot
  }

  /**
   * 外部重命名时迁移某文档历史快照内的文档范围数据：
   * - `snapshot.nodes[].docPath`（保持与文档一致）；
   * - `snapshot.meta.nodes` 的 `${oldPath}#` 键前缀 → `${newPath}#`；
   * - `snapshot.meta.relations` 的 node/set/note 端点路径（与实时 meta 同一套 remapDocRelations）；
   * - `history.group` 的文本合并组前缀 `text:${oldPath}:` → `text:${newPath}:`。
   * 若不迁移，重命名后的 undo 会按新路径过滤掉快照内旧路径关系，并把旧路径 meta 键写回磁盘。
   */
  function migrateHistorySnapshots(history: LoreHistoryState, oldPath: string, newPath: string): void {
    const migrateSnapshot = (snapshot: LoreHistorySnapshot): void => {
      for (const node of snapshot.nodes) node.docPath = newPath
      const nextMetaNodes: Record<string, LoreNodeMeta> = {}
      for (const [key, value] of Object.entries(snapshot.meta?.nodes ?? {})) {
        if (key.startsWith(`${oldPath}#`)) {
          nextMetaNodes[`${newPath}#${key.slice(oldPath.length + 1)}`] = value
        } else {
          nextMetaNodes[key] = value
        }
      }
      snapshot.meta = {
        nodes: nextMetaNodes,
        relations: remapDocRelations(snapshot.meta?.relations ?? [], oldPath, newPath).relations,
      }
    }
    for (const snapshot of history.past) migrateSnapshot(snapshot)
    for (const snapshot of history.future) migrateSnapshot(snapshot)
    if (typeof history.group === 'string') {
      const prefix = `text:${oldPath}:`
      if (history.group.startsWith(prefix)) {
        history.group = `text:${newPath}:${history.group.slice(prefix.length)}`
      }
    }
  }

  /**
   * 其他文档的历史快照也会按 `relationTouchesDoc(relation, docPath)` 收录跨文档关系；
   * 被重命名文档的端点同样要改成新路径，否则在另一篇文档里 undo 会恢复出指向旧路径的关系。
   */
  function remapHistoryRelationsForAll(oldPath: string, newPath: string): void {
    for (const history of histories.values()) {
      const migrateRelations = (snapshot: LoreHistorySnapshot): void => {
        const relations = snapshot.meta?.relations ?? []
        if (relations.length === 0) return
        snapshot.meta = {
          nodes: snapshot.meta?.nodes ?? {},
          relations: remapDocRelations(relations, oldPath, newPath).relations,
        }
      }
      for (const snapshot of history.past) migrateRelations(snapshot)
      for (const snapshot of history.future) migrateRelations(snapshot)
    }
  }

  function checkpointDoc(docPath: string, snapshot: LoreHistorySnapshot, group: string | null): void {
    const stack = getHistory(docPath)
    checkpointLore(stack, snapshot, {
      group,
      at: now(),
      limit: state.settings.historyLimit,
      textGroupMs: HISTORY_TEXT_GROUP_MS,
    })
    revisions.set(stack, ++historySequence)
    syncHistoryFlags()
  }

  /* ---------------------------- 响应式派生同步 ---------------------------- */

  function syncActiveContext(): void {
    const docPath = state.activeDocPath
    // 目录聚焦/下钻只属于当前活动设定集：切换文档（或清空）时必须退回完整目录。
    if (state.navFocus && state.navFocus.docPath !== docPath) state.navFocus = null
    const doc = docPath ? state.docsByPath[docPath] ?? null : null
    if (!doc || !docPath) {
      state.activeDoc = null
      state.activeIndex = null
      state.activeUid = null
      state.activeNode = null
      state.activePath = []
      return
    }
    const index = state.indexes[docPath] ?? null
    state.activeDoc = doc
    state.activeIndex = index
    if (!index || !state.activeUid || !index.byId.has(state.activeUid)) {
      state.activeUid = null
    }
    const node = state.activeUid && index ? index.byId.get(state.activeUid) ?? null : null
    state.activeNode = node
    state.activePath = node && index ? lorePath(index, node.uid) : []
  }

  // 树结构和内容变化时 store 都会更换 index。仅对每份索引建立一次双向键表。
  const keyCache = new WeakMap<LoreNodeIndex, { uid: Map<string, string>; key: Map<string, string> }>()
  function uiKeys(index: LoreNodeIndex) {
    const cached = keyCache.get(index)
    if (cached) return cached
    const uid = new Map<string, string>()
    const key = new Map<string, string>()
    for (const row of flattenAllRows(index)) {
      const id = row.node.uid
      const k = nodeUiKey(row.node, row.pathIndex)
      key.set(id, k)
      if (!uid.has(k)) uid.set(k, id)
    }
    const result = { uid, key }
    keyCache.set(index, result)
    return result
  }

  function uiKeyOfUid(docPath: string, uid: string): string | null {
    const index = state.indexes[docPath]
    return index ? uiKeys(index).key.get(uid) ?? null : null
  }

  function syncActiveUi(options?: { restoring?: boolean }): void {
    const docPath = state.activeDocPath
    const node = state.activeNode
    state.ui.activeDocPath = docPath
    state.ui.activeBlockId = node?.blockId ?? null
    if (node && docPath && !node.blockId) {
      const key = uiKeyOfUid(docPath, node.uid)
      state.ui.activeWeakKey = key && key.startsWith('w:') ? key : null
    } else {
      state.ui.activeWeakKey = null
    }
    if (docPath) {
      const ui = state.ui
      const prev = ui.positions[docPath]
      // 旧版全部展开时会删除 folded 键。已有阅读位置、导图视口或正在恢复的文档都沿用原状。
      // 只在第一次直接进入导图时初始化，在写入首次阅读位置前一次性计算，视图挂载不再改折叠。
      if (!prev && state.view === 'map' && !options?.restoring && !ui.mapViews[docPath] &&
          !ui.folded[docPath] && state.activeIndex && state.activeIndex.live.length > 40) {
        const tree = foldRootAndChildren(docPath)
        if (tree) {
          const initial = loreInitialFoldedIds(tree.rootUids, tree.childrenOf, { activeId: state.activeUid })
          ui.folded[docPath] = foldKeys(docPath, initial)
        }
      }
      ui.positions[docPath] = { ...(prev ?? { scrollTop: 0 }), anchorBlockId: node?.blockId ?? null }
    }
  }

  function syncNavFold(): void {
    state.navFoldKeys = new Set(state.ui.navFold)
  }

  function syncFoldedMaps(): void {
    const byDoc: Record<string, ReadonlySet<LoreNodeUid>> = {}
    for (const doc of state.docs) {
      const index = state.indexes[doc.docPath]
      const keys = state.ui.folded[doc.docPath] ?? []
      const set = new Set<LoreNodeUid>()
      if (index && keys.length > 0) {
        const map = uiKeys(index).uid
        for (const key of keys) {
          const uid = map.get(key)
          if (uid) set.add(uid)
        }
      }
      byDoc[doc.docPath] = set
    }
    state.foldedByDoc = byDoc
    state.foldedUids = state.activeDocPath
      ? byDoc[state.activeDocPath] ?? new Set<LoreNodeUid>()
      : new Set<LoreNodeUid>()
  }

  /** 剔除无法解析到当前节点的折叠 UI 键（弱键/被删节点）；返回是否有改动。 */
  function pruneFoldedKeys(docPath: string): boolean {
    const index = state.indexes[docPath]
    const keys = state.ui.folded[docPath]
    if (!index || !keys) return false
    const map = uiKeys(index).uid
    const kept = keys.filter((key) => map.has(key))
    if (kept.length === keys.length) return false
    if (kept.length === 0) delete state.ui.folded[docPath]
    else state.ui.folded[docPath] = kept
    return true
  }

  function expandAncestors(docPath: string, uids: readonly string[]): void {
    const index = state.indexes[docPath]
    const keys = state.ui.folded[docPath]
    if (!index || !keys || keys.length === 0) return
    const keyByUid = uiKeys(index).key
    const remove = new Set<string>()
    for (const uid of uids) {
      if (!index.byId.has(uid)) continue
      const pathIds = lorePathIds(index, uid)
      for (const ancestor of pathIds.slice(0, -1)) {
        const key = keyByUid.get(ancestor)
        if (key) remove.add(key)
      }
    }
    if (remove.size === 0) return
    const next = keys.filter((key) => !remove.has(key))
    if (next.length !== keys.length) state.ui.folded[docPath] = next
  }

  function syncSearch(): void {
    state.searchQuery = state.ui.query
    state.searchResult = searchLoreDocuments(state.docs, state.indexes, state.ui.query)
  }

  /* ---------------------------- 双链 / 反向链接 ---------------------------- */

  function externalKey(sourceDocPath: string, linkpath: string): string {
    return `${sourceDocPath}\u0000${linkpath}`
  }

  function matchLocalDoc(linkpath: string): string | null {
    if (!linkpath) return null
    const clean = linkpath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
    const candidates = [clean, clean.toLowerCase().endsWith('.md') ? clean : `${clean}.md`]
    for (const candidate of candidates) {
      if (state.docsByPath[candidate]) return candidate
    }
    const base = clean.replace(/\.md$/i, '')
    const matches = state.docs.filter(
      (doc) =>
        doc.basename === base ||
        doc.basename === clean ||
        doc.docPath.endsWith(`/${clean}`) ||
        doc.docPath.endsWith(`/${clean}.md`)
    )
    return matches.length === 1 ? matches[0].docPath : null
  }

  function resolveLinkpathSync(linkpath: string, sourceDocPath: string): string | null {
    if (!linkpath) return sourceDocPath
    const local = matchLocalDoc(linkpath)
    if (local) return local
    const key = externalKey(sourceDocPath, linkpath)
    if (externalResolveCache.has(key)) return externalResolveCache.get(key) ?? null
    return null
  }

  function linkResolver(): WikilinkResolver {
    return {
      resolveLinkpath: (linkpath, sourceDocPath) => resolveLinkpathSync(linkpath, sourceDocPath),
      resolveNodeByBlock: (docPath, blockId) => {
        const doc = state.docsByPath[docPath]
        if (!doc) return null
        const index = state.indexes[docPath]
        const node = index
          ? index.live.find((item) => item.blockId === blockId) ?? null
          : doc.nodes.find((item) => item.blockId === blockId) ?? null
        return node ? { uid: node.uid } : null
      },
    }
  }

  function resolveWikilinkTitle(linkpath: string, subpath: string | null, sourceDocPath: string): string | null {
    const targetDocPath = linkpath ? resolveLinkpathSync(linkpath, sourceDocPath) : sourceDocPath
    if (targetDocPath) {
      const doc = state.docsByPath[targetDocPath]
      if (doc) {
        if (subpath && subpath.startsWith('^')) {
          const blockId = subpath.slice(1)
          const node = state.indexes[targetDocPath]?.live.find((item) => item.blockId === blockId)
          if (node) return truncateText(node.text || node.markdown, RELATION_TITLE_MAX_LENGTH) || null
          return null
        }
        return doc.title || doc.basename
      }
      if (!subpath) return basenameOfDoc(targetDocPath)
    }
    if (!linkpath) {
      if (subpath && subpath.startsWith('^')) return subpath.slice(1)
      return null
    }
    return null
  }

  function inlineOptionsFor(docPath: string): InlineRenderOptions {
    return {
      resolveEmbed: (target: string) => embedCache.get(`${docPath}|${target}`) ?? null,
      wikilinkTitle: (linkpath: string, subpath: string | null) =>
        resolveWikilinkTitle(linkpath, subpath, docPath),
    }
  }

  /**
   * 预解析非设定笔记的外部双链目标。
   * @param force true = 清空已有解析缓存后强制重新解析（refreshLinks 公共动作使用）；
   *   默认 false 只补解析未缓存键（外部笔记事件会先 invalidateLinkCaches 清空缓存）。
   * @returns 是否有任一解析结果新增或变化（用于决定是否需要重建 node.html）。
   */
  async function prefetchExternalLinks(force = false): Promise<boolean> {
    const generation = linkCacheGeneration
    if (force) externalResolveCache.clear()
    let changed = force
    const pairs: Array<{ linkpath: string; sourceDocPath: string }> = []
    const seen = new Set<string>()
    for (const doc of state.docs) {
      for (const node of doc.nodes) {
        for (const link of parseWikilinks(node.markdown)) {
          if (!link.linkpath) continue
          if (matchLocalDoc(link.linkpath)) continue
          const key = externalKey(doc.docPath, link.linkpath)
          if (seen.has(key) || externalResolveCache.has(key)) continue
          seen.add(key)
          pairs.push({ linkpath: link.linkpath, sourceDocPath: doc.docPath })
        }
      }
    }
    for (const pair of pairs) {
      let resolved: string | null = null
      try {
        const path = await adapter.resolveLink(pair.linkpath, pair.sourceDocPath)
        resolved = path ? normalizeRelPath(path) : null
      } catch {
        resolved = null
      }
      if (disposed || generation !== linkCacheGeneration) return changed
      const key = externalKey(pair.sourceDocPath, pair.linkpath)
      const had = externalResolveCache.has(key)
      const previous = externalResolveCache.get(key) ?? null
      externalResolveCache.set(key, resolved)
      if (!had || previous !== resolved) changed = true
    }
    return changed
  }

  /**
   * 预解析关系端点中 note 类型的存在性。
   * @param force true = 清空缓存后强制重新检查。
   * @returns 是否存在新增或变化（用于决定是否重建 node.html / 关系视图）。
   */
  async function prefetchNoteExistence(force = false): Promise<boolean> {
    const generation = linkCacheGeneration
    if (force) noteExistsCache.clear()
    let changed = force
    const paths = new Set<string>()
    for (const relation of state.meta.relations) {
      if (relation.from.kind === 'note') paths.add(relation.from.path)
      if (relation.to.kind === 'note') paths.add(relation.to.path)
    }
    for (const path of paths) {
      if (noteExistsCache.has(path)) continue
      let exists = false
      try {
        exists = await adapter.exists(path)
      } catch {
        exists = false
      }
      if (disposed || generation !== linkCacheGeneration) return changed
      const had = noteExistsCache.has(path)
      const previous = noteExistsCache.get(path) === true
      noteExistsCache.set(path, exists)
      if (!had || previous !== exists) changed = true
    }
    return changed
  }

  function buildBacklinksNow(): void {
    state.backlinks = buildBacklinkIndex(state.docs, linkResolver())
  }

  function endpointLookup(endpoint: LoreRelationEndpoint): RelationEndpointInfo {
    if (endpoint.kind === 'node') {
      const doc = state.docsByPath[endpoint.docPath]
      const index = state.indexes[endpoint.docPath]
      const node = index
        ? index.live.find((item) => item.blockId === endpoint.blockId) ?? null
        : doc?.nodes.find((item) => item.blockId === endpoint.blockId) ?? null
      if (doc && node) {
        return {
          title: truncateText(node.text || '未命名节点', RELATION_TITLE_MAX_LENGTH),
          subtitle: doc.title || doc.docPath,
          resolved: true,
          target: { docPath: endpoint.docPath, uid: node.uid },
        }
      }
      return { title: '失效节点', subtitle: endpoint.docPath, resolved: false }
    }
    if (endpoint.kind === 'set') {
      const doc = state.docsByPath[endpoint.docPath]
      if (doc) return { title: doc.title || doc.basename, subtitle: doc.docPath, resolved: true }
      return { title: '失效设定集', subtitle: endpoint.docPath, resolved: false }
    }
    const resolved = noteExistsCache.has(endpoint.path) ? noteExistsCache.get(endpoint.path) === true : true
    return { title: basenameOfDoc(endpoint.path), subtitle: endpoint.path, resolved }
  }

  function inspectLinks(docPath: string, uid: string | null) {
    const node = uid ? state.indexes[docPath]?.byId.get(uid) : null
    return {
      backlinks: node?.blockId ? backlinksForNode(state.backlinks, docPath, node.blockId)
        : docPath ? backlinksForNote(state.backlinks, docPath) : [],
      outgoing: node ? scanNodeLinks(node, linkResolver()) : [],
      relations: node?.blockId ? relationsOf(state.meta.relations,
        { kind: 'node', docPath, blockId: node.blockId }, endpointLookup) : [],
    }
  }

  function syncLinkDerived(): void {
    const links = inspectLinks(state.activeDocPath ?? '', state.activeUid)
    state.activeBacklinks = links.backlinks
    state.activeOutgoingLinks = links.outgoing
    state.activeRelations = links.relations
  }

  /**
   * 链接解析结果变化后重建受影响节点的 `html`：
   * `node.html` 在解析时经 `resolveWikilinkTitle` 写入 resolved / `is-unresolved` 与显示标题，
   * 外部笔记创建/删除/重命名后若只更新缓存而不重建 html，界面仍会显示旧的 `is-unresolved`。
   * 仅处理含非嵌入双链的节点；含嵌入的节点需确保 embedCache 已有对应键，避免丢失 img src。
   */
  function refreshWikilinkHtml(): void {
    for (const doc of state.docs) {
      for (const node of doc.nodes) {
        if (parseWikilinks(node.markdown).length === 0) continue
        const embedTargets = extractEmbedTargets(node.markdown)
        if (
          embedTargets.length > 0 &&
          !embedTargets.every((target) => embedCache.has(`${doc.docPath}|${target}`))
        ) {
          continue
        }
        const html = renderInlineMarkdown(node.markdown, inlineOptionsFor(doc.docPath))
        if (html !== node.html) node.html = html
      }
    }
  }

  /**
   * 刷新全库双链 / 反向链接 / 关系端点解析。
   * @param force true = 强制重新解析已缓存的外部链接与 note 存在性（公共 refreshLinks 动作）。
   */
  async function refreshLinksAsync(force = false): Promise<void> {
    if (disposed) return
    const generation = linkCacheGeneration
    const linksChanged = await prefetchExternalLinks(force)
    if (disposed || generation !== linkCacheGeneration) return
    const existsChanged = await prefetchNoteExistence(force)
    if (disposed || generation !== linkCacheGeneration) return
    if (linksChanged || existsChanged) refreshWikilinkHtml()
    buildBacklinksNow()
    syncLinkDerived()
  }

  function refreshLinksSync(force = false): void {
    buildBacklinksNow()
    syncLinkDerived()
    if (!disposed) void refreshLinksAsync(force).catch(() => undefined)
  }

  /* ---------------------------- 索引 / 统计 / 节点元数据水合 ---------------------------- */

  function hydrateNodesMeta(docPath: string, nodes: readonly LoreNode[]): void {
    for (const node of nodes) {
      if (!node.blockId) {
        node.tags = []
        node.kind = null
        continue
      }
      const meta = state.meta.nodes[nodeMetaKey(docPath, node.blockId)]
      node.tags = meta?.tags ? [...meta.tags] : []
      node.kind = meta?.kind ?? null
    }
  }

  function computeStatsFromNodes(doc: LoreDocument): LoreDocumentStats {
    const prev = doc.stats
    let total = 0
    let roots = 0
    let maxDepth = 0
    let bullets = 0
    let empties = 0
    let quotes = 0
    let headings = 0
    let images = 0
    let texts = 0
    let h1Count = 0
    for (const node of doc.nodes) {
      total += 1
      if (node.parentId === null) roots += 1
      if (node.depth > maxDepth) maxDepth = node.depth
      if (node.blockType === 'bullet') bullets += 1
      else if (node.blockType === 'empty') empties += 1
      else if (node.blockType === 'quote') quotes += 1
      else if (node.blockType === 'heading') {
        headings += 1
        if (node.rawLevel === 1) h1Count += 1
      } else if (node.blockType === 'image') images += 1
      else if (node.blockType === 'text') texts += 1
    }
    if (doc.titleLine) h1Count += 1
    return {
      total,
      roots,
      maxDepth,
      bullets,
      empties,
      quotes,
      headings,
      images,
      texts,
      h1Count,
      lineCount: prev?.lineCount ?? 0,
    }
  }

  function refreshDocStats(docPath: string): void {
    const doc = state.docsByPath[docPath]
    if (!doc) return
    doc.stats = computeStatsFromNodes(doc)
  }

  function initUidSeq(docPath: string, nodes: readonly LoreNode[]): void {
    let max = 0
    for (const node of nodes) {
      const match = node.uid.match(/^n(\d+)$/)
      if (match) {
        const value = Number(match[1])
        if (Number.isFinite(value) && value > max) max = value
      }
    }
    const current = uidSeqByDoc.get(docPath) ?? 1
    uidSeqByDoc.set(docPath, Math.max(current, max + 1))
  }

  function ensureUidSeqAtLeast(docPath: string, nodes: readonly LoreNode[]): void {
    initUidSeq(docPath, nodes)
  }

  function nextUid(docPath: string): string {
    let seq = uidSeqByDoc.get(docPath) ?? 1
    const index = state.indexes[docPath]
    const nodes = state.docsByPath[docPath]?.nodes ?? []
    while (index?.byId.has(`n${seq}`) || nodes.some((node) => node.uid === `n${seq}`)) {
      seq += 1
    }
    uidSeqByDoc.set(docPath, seq + 1)
    return `n${seq}`
  }

  /* ---------------------------- 嵌入（![[...]]）解析 ---------------------------- */

  async function resolveEmbedsForTargets(targetsByDoc: Map<string, Set<string>>): Promise<void> {
    for (const [docPath, targets] of targetsByDoc) {
      for (const target of targets) {
        const key = `${docPath}|${target}`
        let url: string | null = null
        try {
          if (options.embedResolver) {
            url = await options.embedResolver(target, docPath)
          } else {
            const resolved = await adapter.resolveLink(target, docPath)
            url = resolved ? adapter.getResourcePath(resolved) : null
          }
        } catch {
          url = null
        }
        embedCache.set(key, url && url.length > 0 ? url : null)
      }
    }
  }

  async function refreshEmbedsInternal(): Promise<void> {
    if (disposed) return
    const targetsByDoc = new Map<string, Set<string>>()
    for (const doc of state.docs) {
      const set = new Set<string>()
      for (const node of doc.nodes) {
        if (node.markdown.includes('![[')) {
          for (const target of extractEmbedTargets(node.markdown)) set.add(target)
        }
        for (const image of node.images ?? []) {
          if (image.embed) set.add(image.target)
        }
      }
      if (set.size > 0) targetsByDoc.set(doc.docPath, set)
    }
    embedCache.clear()
    await resolveEmbedsForTargets(targetsByDoc)
    if (disposed) return
    for (const doc of state.docs) {
      for (const node of doc.nodes) {
        if (!node.markdown.includes('![[')) continue
        const html = renderInlineMarkdown(node.markdown, inlineOptionsFor(doc.docPath))
        if (html !== node.html) node.html = html
      }
    }
  }

  function scheduleEmbedRefresh(): void {
    if (embedRefreshTimer) clearTimeout(embedRefreshTimer)
    embedRefreshTimer = setTimeout(() => {
      embedRefreshTimer = null
      if (disposed) return
      void refreshEmbedsInternal().catch(() => undefined)
    }, 300)
  }

  function isSettingDocPath(path: string): boolean {
    return isSettingNotePath(path, state.settings.settingsFolder)
  }

  function shouldRefreshEmbedsForPath(path: string): boolean {
    const norm = normalizeRelPath(path)
    if (!norm) return false
    if (isSettingDocPath(norm)) return false
    return true
  }

  function resolveExcludePrefixes(): string[] {
    const settings = state.settings
    const folder = normalizeRelPath(settings.settingsFolder)
    const out = new Set<string>()
    if (settings.attachmentFolder) {
      const normalized = clampRelFolder(settings.attachmentFolder)
      if (normalized) out.add(normalized)
    } else {
      out.add(folder ? `${folder}/${DEFAULT_ATTACHMENT_SUBFOLDER}` : DEFAULT_ATTACHMENT_SUBFOLDER)
    }
    return [...out]
  }

  function ensureSubscriptions(force = false): void {
    const folder = normalizeRelPath(state.settings.settingsFolder)
    if (!force && unsubscribeVault && currentFolder === folder) return
    unsubscribeVault?.()
    unsubscribeVault = vaultIO.subscribe(folder, resolveExcludePrefixes())
    for (const unsub of embedUnsubs) {
      try {
        unsub()
      } catch {
        // 忽略
      }
    }
    embedUnsubs = []
    const handler = (payload: VaultEventPayload): void => {
      if (disposed) return
      const paths = payload.type === 'rename' ? [payload.oldPath, payload.path] : [payload.path]
      if (!paths.some((path) => shouldRefreshEmbedsForPath(path))) return
      scheduleEmbedRefresh()
      // 非设定笔记（外部 Markdown）的 create/delete/rename 会改变双链解析与关系端点存在性：
      // 使缓存失效并重新解析，否则已缓存键永不刷新、界面会持续显示 is-unresolved 或陈旧 resolved。
      const affectsExternalNotes = paths.some((path) => {
        const norm = normalizeRelPath(path)
        return !!norm && norm.toLowerCase().endsWith('.md') && !isSettingDocPath(norm)
      })
      if (affectsExternalNotes) {
        invalidateLinkCaches()
        allNotesCache = null
        void refreshLinksAsync().catch(() => undefined)
      }
    }
    embedUnsubs.push(adapter.on('create', handler), adapter.on('delete', handler), adapter.on('rename', handler))
    currentFolder = folder
  }

  /* ---------------------------- 文档解析 ---------------------------- */

  function parseDocument(
    docPath: string,
    text: string,
    stat: VaultFileStat | null
  ): { doc: LoreDocument; metaChanged: boolean } {
    const settings = state.settings
    if (!state.meta.docs) state.meta.docs = {}
    const persisted = state.meta.docs[docPath]?.titleMode
    const requested: LoreTitleMode | 'auto' = persisted ?? 'auto'
    const parseOptions: ParseLoreMarkdownOptions = {
      docPath,
      tabSize: settings.tabSize,
      keepEmptyItems: settings.keepEmptyItems,
      meta: state.meta,
      titleMode: requested,
      inlineOptions: inlineOptionsFor(docPath),
    }
    const parsed = parseLoreMarkdown(text, parseOptions)
    let metaChanged = false
    if (!persisted) {
      state.meta.docs[docPath] = { titleMode: parsed.titleMode }
      metaChanged = true
    } else if (persisted === 'lone-h1' && parsed.titleMode === 'none') {
      // 标题行被删除/不再有 H1：回退持久模式，避免下次误判
      state.meta.docs[docPath] = { titleMode: 'none' }
      metaChanged = true
    }
    const basename = basenameOfDoc(docPath)
    const title = parsed.title ?? basename
    const doc: LoreDocument = {
      docPath,
      basename,
      title,
      titleSource: parsed.titleSource,
      titleLine: parsed.titleLine,
      nodes: parsed.nodes,
      stats: parsed.stats,
      source: {
        text,
        eol: parsed.eol,
        endsWithNewline: parsed.endsWithNewline,
        trailingBlankLines: parsed.trailingBlankLines,
        hash: parsed.hash || hashText(text),
        tabSize: settings.tabSize,
        keepEmptyItems: settings.keepEmptyItems,
        loadedAt: now(),
        mtime: stat?.mtime ?? null,
        size: stat?.size ?? null,
      },
      warnings: parsed.warnings ?? [],
    }
    return { doc, metaChanged }
  }

  /** 把文档写入/替换进 state（含索引、uid 序号、历史容器）。 */
  function registerDoc(doc: LoreDocument, opts: { replace?: boolean; resetHistory?: boolean } = {}): void {
    const existingIndex = state.docs.findIndex((item) => item.docPath === doc.docPath)
    if (existingIndex >= 0) {
      if (opts.replace !== false) state.docs[existingIndex] = doc
    } else {
      state.docs.push(doc)
      state.docs.sort((a, b) => a.docPath.localeCompare(b.docPath))
    }
    state.docsByPath[doc.docPath] = doc
    state.indexes[doc.docPath] = indexLoreTree(doc.nodes)
    initUidSeq(doc.docPath, doc.nodes)
    if (opts.resetHistory) histories.set(doc.docPath, createLoreHistory())
    else if (!histories.has(doc.docPath)) histories.set(doc.docPath, createLoreHistory())
  }

  /* ---------------------------- 写回队列 / 写回钩子 ---------------------------- */

  function queueDocWrite(docPath: string): boolean {
    if (readOnly) return false
    const doc = state.docsByPath[docPath]
    if (!doc) return false
    const violations = validateLoreTreeInvariants(doc.nodes)
    if (violations.length > 0) {
      state.saveError = '树结构不满足 Markdown 可表达不变式'
      syncPending()
      return false
    }
    let text: string
    try {
      text = serializeLoreDocument(doc)
    } catch (error) {
      state.saveError = `序列化失败：${errorMessage(error)}`
      syncPending()
      return false
    }
    vaultIO.scheduleWrite(docPath, text, doc.source.hash)
    syncPending()
    return true
  }

  /**
   * 写回成功后，把节点的行源信息（rawLines / lineStart / lineEnd / dirty）与已落盘文本对齐。
   *
   * 必要性：`source.dirty` 的语义是「rawLines 已失效、序列化必须由字段重建」（见 types.ts），
   * 但 `handleExternalModify` 也用它判断是否存在本地未保存修改。若写回成功后不清 dirty，
   * 任何被编辑并保存过的文档在外部修改时都会一直被判为「有本地修改」而反复报冲突。
   *
   * 安全约束：
   * - 若有更新的待写（写入期间又发生编辑），当前 `text` 已不是最新内存树的序列化结果 → 保留 dirty，
   *   等最后一次写回成功再同步；
   * - 按 `serializeLoreDocument` 相同的发射顺序逐行归属到节点，只有与写入文本逐行完全一致时才提交；
   *   若宿主改写了文本（行数/内容不符），保持 dirty 不回写错误的 rawLines；
   * - 绝不能只把 dirty 置 false 而不刷新 rawLines（否则下次序列化会回退到旧行内容）。
   */
  function reconcileSourceAfterWrite(docPath: string, text: string): void {
    const doc = state.docsByPath[docPath]
    if (!doc) return
    if (vaultIO.hasPending(docPath)) return
    const parsedLines = splitSourceLines(text)
    const lines = parsedLines.lines
    const eol = parsedLines.eol
    const index = indexLoreTree(doc.nodes)
    const emitted: string[] = []
    const records = new Map<
      LoreNode,
      { lineStart: number; lineEnd: number; rawLines: string[]; blankBefore: number }
    >()
    if (typeof doc.titleLine === 'string' && doc.titleLine !== '') emitted.push(doc.titleLine)
    let previous: LoreNode | undefined
    const walk = (node: LoreNode, nonHeadingAncestors: number): void => {
      const indentCols = nonHeadingAncestors * 2
      const source = node.source
      const blanks = Math.max(separateQuotes(previous, node) ? 1 : 0, Math.floor(source?.blankBefore ?? 0))
      previous = node
      for (let b = 0; b < blanks; b++) emitted.push('')
      const contentStart = emitted.length
      const rawLines: string[] = []
      if (source && !source.dirty && Array.isArray(source.rawLines) && source.rawLines.length > 0) {
        for (const raw of source.rawLines) {
          const line = String(raw)
          rawLines.push(line)
          emitted.push(line)
        }
      } else {
        const line = serializeLoreNodeLine(node, indentCols, { eol })
        for (const part of line.split(eol)) {
          rawLines.push(part)
          emitted.push(part)
        }
      }
      records.set(node, {
        lineStart: contentStart,
        lineEnd: emitted.length,
        rawLines,
        blankBefore: blanks,
      })
      const childBase = nonHeadingAncestors + (node.blockType === 'heading' ? 0 : 1)
      for (const kid of index.children.get(node.uid) ?? []) walk(kid, childBase)
    }
    for (const root of index.roots) walk(root, 0)
    const trailing = Math.max(0, Math.floor(doc.source?.trailingBlankLines ?? 0))
    for (let b = 0; b < trailing; b++) emitted.push('')
    if (emitted.length !== lines.length) return
    for (let i = 0; i < emitted.length; i++) {
      if (emitted[i] !== lines[i]) return
    }
    for (const [node, rec] of records) {
      if (!node.source) continue
      node.source.lineStart = rec.lineStart
      node.source.lineEnd = rec.lineEnd
      node.source.rawLines = rec.rawLines
      node.source.blankBefore = rec.blankBefore
      node.source.dirty = false
    }
  }

  function handleWriteSuccess(docPath: string, text: string, hash: string, stat: VaultFileStat | null): void {
    const doc = state.docsByPath[docPath]
    if (doc) {
      doc.source.text = text
      doc.source.hash = hash
      doc.source.loadedAt = now()
      if (stat) {
        doc.source.mtime = stat.mtime
        doc.source.size = stat.size
      } else {
        doc.source.mtime = null
        doc.source.size = null
      }
      try {
        doc.stats = { ...doc.stats, lineCount: splitSourceLines(text).lines.length }
      } catch {
        // 忽略统计更新失败
      }
      reconcileSourceAfterWrite(docPath, text)
    }
    if (hooksState.conflict && hooksState.conflict.docPath === docPath) hooksState.conflict = null
    if (state.conflict && state.conflict.docPath === docPath) state.conflict = null
    state.lastSavedAt = now()
    if (!state.conflict && vaultIO.pendingCount() === 0) state.saveError = null
    syncPending()
  }

  function handleWriteConflict(conflict: LoreWriteConflict): void {
    hooksState.conflict = conflict
    state.conflict = conflict
    state.saveError =
      conflict.reason === 'missing-file'
        ? '文件在待写期间被外部删除，已中止写入；请选择重新载入或覆盖'
        : '外部修改冲突：已中止写回，请选择重新载入或覆盖'
    syncPending()
  }

  function handleWriteError(_docPath: string, message: string): void {
    state.saveError = message
    syncPending()
  }

  const vaultIO = new VaultIO({
    adapter,
    settings: () => state.settings,
    now,
    hooks: {
      onWriteSuccess: handleWriteSuccess,
      onWriteConflict: handleWriteConflict,
      onWriteError: handleWriteError,
      onExternalCreate: (path) => {
        void handleExternalCreate(path).catch((error) => {
          state.saveError = `处理外部新建失败：${errorMessage(error)}`
        })
      },
      onExternalModify: (path) => {
        void handleExternalModify(path).catch((error) => {
          state.saveError = `处理外部修改失败：${errorMessage(error)}`
        })
      },
      onExternalDelete: (path) => {
        void handleExternalDelete(path).catch((error) => {
          state.saveError = `处理外部删除失败：${errorMessage(error)}`
        })
      },
      onExternalRename: (oldPath, newPath) => {
        void handleExternalRename(oldPath, newPath).catch((error) => {
          state.saveError = `处理外部重命名失败：${errorMessage(error)}`
        })
      },
    },
  })

  /* ---------------------------- 载入 / 单篇重读 ---------------------------- */

  async function loadImpl(): Promise<void> {
    state.status = 'loading'
    state.error = null
    state.saveError = null
    state.conflict = null
    hooksState.conflict = null
    state.warnings = []
    state.navFocus = null
    state.activeDocPath = null
    state.activeUid = null
    state.activeDoc = null
    state.activeIndex = null
    state.activeNode = null
    state.activePath = []
    state.docs = []
    state.docsByPath = {}
    state.indexes = {}
    state.backlinks = { byNodeKey: {}, byNotePath: {} }
    state.activeBacklinks = []
    state.activeOutgoingLinks = []
    state.activeRelations = []
    histories.clear()
    uidSeqByDoc.clear()
    embedCache.clear()
    invalidateLinkCaches()
    allNotesCache = null
    dataWarnings = []

    let raw: unknown
    try {
      raw = await adapter.loadPluginData()
    } catch (error) {
      readOnly = false
      state.status = 'error'
      state.error = `读取 data.json 失败：${errorMessage(error)}`
      return
    }
    let normalized: { data: LorePluginData; warnings: string[] }
    try {
      normalized = normalizePluginData(raw, initialSettings, now)
    } catch (error) {
      if (error instanceof LoreDataVersionError) {
        readOnly = true
        state.status = 'error'
        state.error = error.message
        syncPending()
        return
      }
      state.status = 'error'
      state.error = `解析 data.json 失败：${errorMessage(error)}`
      return
    }
    readOnly = false
    state.settings = normalized.data.settings
    state.meta = normalized.data.meta
    state.ui = normalized.data.ui
    state.view = state.ui.view
    state.scope = state.ui.scope
    state.searchQuery = state.ui.query
    dataWarnings = normalized.warnings
    rebuildWarnings()
    ensureSubscriptions(true)

    let loadError: string | null = null
    const settings = state.settings
    let files: VaultFileInfo[] = []
    try {
      files = await adapter.listMarkdown(settings.settingsFolder, {
        recursive: true,
        excludePrefixes: resolveExcludePrefixes(),
      })
    } catch (error) {
      loadError = `扫描设定文件夹失败：${errorMessage(error)}`
    }
    files = [...files].sort((a, b) => a.path.localeCompare(b.path))

    const texts = new Map<string, string>()
    const embedTargetsByDoc = new Map<string, Set<string>>()
    for (const file of files) {
      try {
        const text = await adapter.read(file.path)
        texts.set(file.path, text)
        const targets = new Set<string>(extractEmbedTargets(text))
        if (targets.size > 0) embedTargetsByDoc.set(file.path, targets)
      } catch (error) {
        if (!loadError) loadError = `读取文档失败（${file.path}）：${errorMessage(error)}`
      }
    }
    await resolveEmbedsForTargets(embedTargetsByDoc)

    let metaChanged = false
    for (const file of files) {
      const text = texts.get(file.path)
      if (text === undefined) continue
      try {
        const { doc, metaChanged: changed } = parseDocument(file.path, text, {
          mtime: file.mtime,
          size: file.size,
        })
        registerDoc(doc, { replace: false, resetHistory: true })
        if (changed) metaChanged = true
      } catch (error) {
        if (!loadError) loadError = `解析文档失败（${file.path}）：${errorMessage(error)}`
      }
    }
    state.docs.sort((a, b) => a.docPath.localeCompare(b.docPath))

    let uiChanged = false
    for (const doc of state.docs) {
      if (pruneFoldedKeys(doc.docPath)) uiChanged = true
    }
    // 已不存在文档的折叠键一并剔除
    for (const foldedDocPath of Object.keys(state.ui.folded)) {
      if (!state.docsByPath[foldedDocPath]) {
        delete state.ui.folded[foldedDocPath]
        uiChanged = true
      }
    }

    // 恢复 UI 状态（active 节点：activeBlockId → activeWeakKey → 首个根节点）
    const ui = state.ui
    const previousActiveDoc = ui.activeDocPath
    const activeDocPath =
      ui.activeDocPath && state.docsByPath[ui.activeDocPath]
        ? ui.activeDocPath
        : state.docs[0]?.docPath ?? null
    state.activeDocPath = activeDocPath
    state.activeUid = null
    if (activeDocPath) {
      const index = state.indexes[activeDocPath]
      let uid: string | null = null
      if (ui.activeBlockId) {
        uid = index.live.find((node) => node.blockId === ui.activeBlockId)?.uid ?? null
      }
      if (!uid && ui.activeWeakKey) {
        uid = findNodeByUiKey(index, ui.activeWeakKey)?.uid ?? null
      }
      if (!uid) uid = index.roots[0]?.uid ?? null
      state.activeUid = uid
    }
    if (previousActiveDoc !== activeDocPath) uiChanged = true
    syncActiveContext()
    syncActiveUi({ restoring: previousActiveDoc === activeDocPath })
    syncNavFold()
    syncFoldedMaps()
    syncSearch()
    syncHistoryFlags()
    await refreshLinksAsync()
    rebuildWarnings()
    state.status = 'ready'
    state.lastSavedAt = now()
    if (loadError) state.error = loadError
    if (metaChanged || uiChanged) markDataDirty()
    syncPending()
  }

  async function reloadDocumentFromDisk(
    docPath: string,
    opts: { text?: string; stat?: VaultFileStat | null; clearHistory?: boolean } = {}
  ): Promise<boolean> {
    let text = opts.text
    let stat = opts.stat ?? null
    if (text === undefined) {
      try {
        const read = await vaultIO.readDocument(docPath)
        text = read.text
        stat = read.stat
      } catch {
        return false
      }
    }
    const targets = new Set<string>(extractEmbedTargets(text))
    if (targets.size > 0) await resolveEmbedsForTargets(new Map([[docPath, targets]]))
    let parsed: { doc: LoreDocument; metaChanged: boolean }
    try {
      parsed = parseDocument(docPath, text, stat)
    } catch (error) {
      state.error = `解析文档失败（${docPath}）：${errorMessage(error)}`
      return false
    }
    const { doc, metaChanged } = parsed
    registerDoc(doc, { replace: true, resetHistory: opts.clearHistory === true })
    if (state.activeDocPath === docPath) {
      const index = state.indexes[docPath]
      let uid: string | null = null
      if (state.ui.activeBlockId) {
        uid = index.live.find((node) => node.blockId === state.ui.activeBlockId)?.uid ?? null
      }
      if (!uid && state.ui.activeWeakKey) {
        uid = findNodeByUiKey(index, state.ui.activeWeakKey)?.uid ?? null
      }
      if (!uid) uid = index.roots[0]?.uid ?? null
      state.activeUid = uid
    }
    syncActiveContext()
    if (state.activeDocPath === docPath) syncActiveUi()
    pruneFoldedKeys(docPath)
    rebuildWarnings()
    syncFoldedMaps()
    syncHistoryFlags()
    syncSearch()
    await refreshLinksAsync()
    if (metaChanged) markDataDirty()
    syncPending()
    return true
  }

  /* ---------------------------- 外部 vault 事件处理 ---------------------------- */

  async function handleExternalCreate(docPath: string): Promise<void> {
    if (disposed) return
    const norm = normalizeRelPath(docPath)
    if (!norm || creatingDocs.has(norm)) return
    if (state.docsByPath[norm]) return
    if (readOnly) return
    // 新进入存储的路径：清掉可能残留的「已备份」标记（例如外部删除后同名重建），保证首次写入前重新备份原文
    vaultIO.forgetBackup(norm)
    let text: string
    let stat: VaultFileStat | null = null
    try {
      const read = await vaultIO.readDocument(norm)
      text = read.text
      stat = read.stat
    } catch {
      return
    }
    if (state.docsByPath[norm]) return
    const targets = new Set<string>(extractEmbedTargets(text))
    if (targets.size > 0) await resolveEmbedsForTargets(new Map([[norm, targets]]))
    let parsed: { doc: LoreDocument; metaChanged: boolean }
    try {
      parsed = parseDocument(norm, text, stat)
    } catch (error) {
      state.error = `解析外部新建文档失败（${norm}）：${errorMessage(error)}`
      return
    }
    registerDoc(parsed.doc, { replace: false, resetHistory: true })
    allNotesCache = null
    invalidateLinkCaches()
    if (!state.activeDocPath) {
      state.activeDocPath = norm
      state.activeUid = null
      syncActiveContext()
      syncActiveUi()
      state.revealTick += 1
    } else {
      syncActiveContext()
    }
    rebuildWarnings()
    syncFoldedMaps()
    syncHistoryFlags()
    syncSearch()
    await refreshLinksAsync()
    if (parsed.metaChanged) markDataDirty()
    else markDataDirty()
    syncPending()
  }

  async function handleExternalModify(docPath: string): Promise<void> {
    if (disposed) return
    const norm = normalizeRelPath(docPath)
    if (creatingDocs.has(norm)) return
    const doc = state.docsByPath[norm]
    if (!doc) {
      await handleExternalCreate(norm)
      return
    }
    let diskText: string
    let stat: VaultFileStat | null = null
    try {
      const read = await vaultIO.readDocument(norm)
      diskText = read.text
      stat = read.stat
    } catch {
      return
    }
    const diskHash = hashText(diskText)
    if (diskHash === doc.source.hash) return
    if (vaultIO.isSelfWrite(norm, diskText)) return
    if (state.conflict && state.conflict.docPath === norm && state.conflict.diskHash === diskHash) return
    const hasLocal =
      vaultIO.hasPending(norm) || doc.nodes.some((node) => node.source.dirty) || (hooksState.conflict !== null && hooksState.conflict.docPath === norm)
    if (hasLocal) {
      handleWriteConflict({
        docPath: norm,
        expectedHash: doc.source.hash,
        diskHash,
        diskText,
        detectedAt: now(),
        reason: 'external-modify',
      })
      return
    }
    await reloadDocumentFromDisk(norm, { text: diskText, stat, clearHistory: false })
  }

  function ensureOrphans(): NonNullable<LoreMeta['orphans']> {
    if (!state.meta.orphans) {
      state.meta.orphans = { nodes: {}, relations: {}, docs: {} }
    }
    const orphans = state.meta.orphans
    if (!orphans.nodes) orphans.nodes = {}
    if (!orphans.relations) orphans.relations = {}
    if (!orphans.docs) orphans.docs = {}
    return orphans
  }

  async function handleExternalDelete(docPath: string): Promise<void> {
    if (disposed) return
    const norm = normalizeRelPath(docPath)
    const doc = state.docsByPath[norm]
    if (!doc) {
      vaultIO.discard(norm)
      vaultIO.forgetBackup(norm)
      syncPending()
      return
    }
    const hadPending = vaultIO.hasPending(norm)
    vaultIO.discard(norm)
    // 文件已删除：清掉备份标记，同名重建后的新文件首次写入前必须重新备份其原文
    vaultIO.forgetBackup(norm)
    const deletedAt = now()
    const orphans = ensureOrphans()

    for (const [key, value] of Object.entries(state.meta.nodes)) {
      if (key.startsWith(`${norm}#`)) {
        orphans.nodes[key] = { value: clonePlain(value), deletedAt }
        delete state.meta.nodes[key]
      }
    }
    const keptRelations: LoreRelation[] = []
    for (const relation of state.meta.relations) {
      if (relationTouchesDoc(relation, norm)) {
        orphans.relations[relation.id] = { value: clonePlain(relation), deletedAt }
      } else {
        keptRelations.push(relation)
      }
    }
    state.meta.relations = keptRelations
    if (state.meta.docs && state.meta.docs[norm]) {
      orphans.docs![norm] = { value: clonePlain(state.meta.docs[norm]), deletedAt }
      delete state.meta.docs[norm]
    }

    state.docs = state.docs.filter((item) => item.docPath !== norm)
    delete state.docsByPath[norm]
    delete state.indexes[norm]
    histories.delete(norm)
    uidSeqByDoc.delete(norm)
    invalidateLinkCaches()
    allNotesCache = null

    if (state.ui.folded[norm]) delete state.ui.folded[norm]
    if (state.ui.positions[norm]) delete state.ui.positions[norm]
    if (state.ui.mapViews[norm]) delete state.ui.mapViews[norm]
    if (state.ui.orbitViews) delete state.ui.orbitViews[norm]
    state.ui.navFold = state.ui.navFold.filter((key) => key !== norm && !key.startsWith(`${norm}#`))
    syncNavFold()
    if (state.ui.historyBack.some((loc) => loc.docPath === norm)) {
      state.ui.historyBack = state.ui.historyBack.map((loc) =>
        loc.docPath === norm ? { ...loc, docPath: null, blockId: null, weakKey: null } : loc
      )
    }
    if (state.ui.historyForward.some((loc) => loc.docPath === norm)) {
      state.ui.historyForward = state.ui.historyForward.map((loc) =>
        loc.docPath === norm ? { ...loc, docPath: null, blockId: null, weakKey: null } : loc
      )
    }

    if (state.activeDocPath === norm) {
      const next = state.docs[0]?.docPath ?? null
      state.activeDocPath = next
      state.activeUid = next ? state.indexes[next]?.roots[0]?.uid ?? null : null
      syncActiveContext()
      syncActiveUi()
      state.revealTick += 1
    } else {
      syncActiveContext()
    }
    rebuildWarnings()
    syncFoldedMaps()
    syncHistoryFlags()
    syncSearch()
    await refreshLinksAsync()
    if (hadPending) state.saveError = `文档「${norm}」已被外部删除，未写入的本地修改已丢弃`
    markDataDirty()
    syncPending()
  }

  async function handleExternalRename(oldPath: string, newPath: string): Promise<void> {
    if (disposed) return
    const oldNorm = normalizeRelPath(oldPath)
    const newNorm = normalizeRelPath(newPath)
    if (!oldNorm || !newNorm || oldNorm === newNorm) return
    const oldDoc = state.docsByPath[oldNorm]
    const newManaged = isSettingNotePath(newNorm, state.settings.settingsFolder)
    if (!oldDoc) {
      if (newManaged) await handleExternalCreate(newNorm)
      else vaultIO.forgetBackup(oldNorm)
      return
    }
    if (!newManaged || !newNorm.toLowerCase().endsWith('.md')) {
      // 移出设定文件夹（或改成非 .md）：按外部删除做孤儿处理，不删除磁盘文件
      await handleExternalDelete(oldNorm)
      return
    }
    // 新路径若曾残留旧文件缓存一并清除（重命名后的文件按新路径重新建立备份基线）。
    vaultIO.forgetBackup(newNorm)

    // 1) 待写处理：先尝试写回旧路径；失败/冲突则重绑到新路径（保持旧 baseHash，让 CAS 自然检测新路径内容是否一致）
    if (vaultIO.hasPending(oldNorm)) {
      await vaultIO.flush(oldNorm)
      if (vaultIO.hasPending(oldNorm)) {
        vaultIO.rebindPending(oldNorm, newNorm, oldDoc.source.hash)
      }
    }
    // 旧路径已不存在：清除备份标记（放在 flush 之后，避免在途写回又把旧路径写回缓存），
    // 保证后续同名重建的新文件首次写入前重新备份其原文。
    vaultIO.forgetBackup(oldNorm)
    if (state.conflict && state.conflict.docPath === oldNorm) {
      state.conflict = { ...state.conflict, docPath: newNorm }
      hooksState.conflict = state.conflict
    }

    // 2) 文档对象迁移
    const doc = oldDoc
    doc.docPath = newNorm
    doc.basename = basenameOfDoc(newNorm)
    if (doc.titleSource === 'filename') doc.title = doc.basename
    for (const node of doc.nodes) node.docPath = newNorm
    const oldIndex = state.indexes[oldNorm]
    delete state.docsByPath[oldNorm]
    delete state.indexes[oldNorm]
    state.docs = state.docs
      .map((item) => (item.docPath === oldNorm ? doc : item))
      .sort((a, b) => a.docPath.localeCompare(b.docPath))
    state.docsByPath[newNorm] = doc
    state.indexes[newNorm] = oldIndex ?? indexLoreTree(doc.nodes)

    const oldHistory = histories.get(oldNorm)
    histories.delete(oldNorm)
    if (oldHistory) {
      // 历史快照内的 meta 键 / 关系端点 / 文本合并组也必须随路径迁移（否则 undo 会写回旧路径并丢关系）
      migrateHistorySnapshots(oldHistory, oldNorm, newNorm)
      histories.set(newNorm, oldHistory)
    } else if (!histories.has(newNorm)) histories.set(newNorm, createLoreHistory())
    // 重复迁移是幂等的（改指后的端点不再等于 oldNorm）；不跳过 newNorm，覆盖其原有历史快照
    remapHistoryRelationsForAll(oldNorm, newNorm)
    const oldSeq = uidSeqByDoc.get(oldNorm)
    uidSeqByDoc.delete(oldNorm)
    if (oldSeq !== undefined) uidSeqByDoc.set(newNorm, oldSeq)

    // 3) meta 迁移
    if (state.meta.docs && state.meta.docs[oldNorm]) {
      state.meta.docs[newNorm] = state.meta.docs[oldNorm]
      delete state.meta.docs[oldNorm]
    }
    const nextNodesMeta: Record<string, LoreNodeMeta> = {}
    for (const [key, value] of Object.entries(state.meta.nodes)) {
      if (key.startsWith(`${oldNorm}#`)) {
        nextNodesMeta[`${newNorm}#${key.slice(oldNorm.length + 1)}`] = value
      } else {
        nextNodesMeta[key] = value
      }
    }
    state.meta.nodes = nextNodesMeta
    const orphans = state.meta.orphans
    if (orphans) {
      const nextOrphanNodes: Record<string, LoreOrphanEntry<LoreNodeMeta>> = {}
      for (const [key, entry] of Object.entries(orphans.nodes ?? {})) {
        if (key.startsWith(`${oldNorm}#`)) {
          nextOrphanNodes[`${newNorm}#${key.slice(oldNorm.length + 1)}`] = entry
        } else {
          nextOrphanNodes[key] = entry
        }
      }
      orphans.nodes = nextOrphanNodes
      if (orphans.relations) {
        for (const entry of Object.values(orphans.relations)) {
          const remapped = remapDocRelations([entry.value], oldNorm, newNorm)
          if (remapped.changed && remapped.relations[0]) entry.value = remapped.relations[0]
        }
      }
      if (orphans.docs && orphans.docs[oldNorm]) {
        orphans.docs[newNorm] = orphans.docs[oldNorm]
        delete orphans.docs[oldNorm]
      }
    }
    const remappedRelations = remapDocRelations(state.meta.relations, oldNorm, newNorm)
    state.meta.relations = remappedRelations.relations

    // 4) ui 迁移
    const ui = state.ui
    if (ui.activeDocPath === oldNorm) ui.activeDocPath = newNorm
    if (ui.folded[oldNorm]) {
      ui.folded[newNorm] = [...new Set([...(ui.folded[newNorm] ?? []), ...ui.folded[oldNorm]])]
      delete ui.folded[oldNorm]
    }
    if (ui.positions[oldNorm]) {
      ui.positions[newNorm] = ui.positions[oldNorm]
      delete ui.positions[oldNorm]
    }
    if (ui.orbitViews?.[oldNorm]) {
      ui.orbitViews[newNorm] = ui.orbitViews[oldNorm]
      delete ui.orbitViews[oldNorm]
    }
    if (ui.mapViews[oldNorm]) {
      ui.mapViews[newNorm] = ui.mapViews[oldNorm]
      delete ui.mapViews[oldNorm]
    }
    ui.navFold = ui.navFold.map((key) => {
      if (key === oldNorm) return newNorm
      if (key.startsWith(`${oldNorm}#`)) return `${newNorm}${key.slice(oldNorm.length)}`
      return key
    })
    ui.historyBack = ui.historyBack.map((loc) =>
      loc.docPath === oldNorm ? { ...loc, docPath: newNorm } : loc
    )
    ui.historyForward = ui.historyForward.map((loc) =>
      loc.docPath === oldNorm ? { ...loc, docPath: newNorm } : loc
    )
    syncNavFold()

    // 5) 缓存迁移 & 重建
    const movedEmbedKeys: Array<[string, string | null]> = []
    for (const [key, value] of [...embedCache.entries()]) {
      if (key.startsWith(`${oldNorm}|`)) {
        movedEmbedKeys.push([`${newNorm}|${key.slice(oldNorm.length + 1)}`, value])
        embedCache.delete(key)
      }
    }
    for (const [key, value] of movedEmbedKeys) embedCache.set(key, value)
    invalidateLinkCaches()
    allNotesCache = null

    if (state.activeDocPath === oldNorm) {
      state.activeDocPath = newNorm
      syncActiveContext()
      syncActiveUi()
    } else {
      syncActiveContext()
    }
    pruneFoldedKeys(newNorm)
    rebuildWarnings()
    syncFoldedMaps()
    syncHistoryFlags()
    syncSearch()
    await refreshLinksAsync()
    await refreshEmbedsInternal()
    markDataDirty()
    syncPending()
  }

  /* ---------------------------- 节点结构编辑公共辅助 ---------------------------- */

  function cloneNodes(nodes: readonly LoreNode[]): LoreNode[] {
    return clonePlain(nodes as LoreNode[])
  }

  /** 把归一后的内容写回节点（dirty=true；派生 text/html/images 同步重算）。 */
  function applyNormalizedContent(docPath: string, node: LoreNode, normalized: NormalizedNodeContent): void {
    node.blockType = normalized.blockType
    node.heading = normalized.heading
    node.rawLevel = normalized.rawLevel
    node.markdown = normalized.markdown
    node.text = inlineMarkdownToText(normalized.markdown)
    node.html = renderInlineMarkdown(normalized.markdown, inlineOptionsFor(docPath))
    node.images = normalized.images ?? extractImageRefs(normalized.markdown)
    node.source.dirty = true
  }

  function appendChildNode(candidate: LoreNode[], parentId: string | null, node: LoreNode): void {
    const siblings = sortedChildrenOf(candidate, parentId)
    node.parentId = parentId
    node.sortOrder = siblings.length * 1000
    candidate.push(node)
  }

  function insertNodeAt(candidate: LoreNode[], parentId: string | null, position: number, node: LoreNode): void {
    const siblings = sortedChildrenOf(candidate, parentId)
    const at = Math.max(0, Math.min(position, siblings.length))
    siblings.splice(at, 0, node)
    siblings.forEach((item, index) => {
      item.parentId = parentId
      item.sortOrder = index * 1000
    })
    node.parentId = parentId
    candidate.push(node)
  }

  function insertRelativeNode(
    candidate: LoreNode[],
    target: Pick<LoreNode, 'uid' | 'parentId'>,
    placement: 'before' | 'after',
    node: LoreNode
  ): boolean {
    const parentId = target.parentId ?? null
    const siblings = sortedChildrenOf(candidate, parentId)
    const pos = siblings.findIndex((item) => item.uid === target.uid)
    if (pos < 0) return false
    siblings.splice(placement === 'before' ? pos : pos + 1, 0, node)
    siblings.forEach((item, index) => {
      item.parentId = parentId
      item.sortOrder = index * 1000
    })
    node.parentId = parentId
    candidate.push(node)
    return true
  }

  function buildNewNode(
    docPath: string,
    spec: { blockType: 'bullet' | 'heading'; markdown: string; heading: LoreHeadingLevel }
  ): LoreNode | null {
    const uid = nextUid(docPath)
    const rawMarkdown = typeof spec.markdown === 'string' ? spec.markdown : ''
    let blockType: LoreNode['blockType']
    let markdown = rawMarkdown
    let heading: LoreHeadingLevel = spec.heading ?? 0
    let rawLevel: number | null = null
    if (spec.blockType === 'heading') {
      const m = rawMarkdown.trim()
      if (!m) return null
      rawLevel = Math.max(1, Math.min(6, heading || 1))
      heading = Math.min(3, rawLevel) as LoreHeadingLevel
      blockType = 'heading'
      markdown = m
    } else {
      const m = rawMarkdown.trim()
      if (m === '') {
        blockType = 'empty'
        markdown = ''
        heading = 0
        rawLevel = null
      } else {
        blockType = 'bullet'
        markdown = m
        heading = Math.max(0, Math.min(3, heading || 0)) as LoreHeadingLevel
        rawLevel = null
      }
    }
    const images = extractImageRefs(markdown)
    return {
      uid,
      blockId: null,
      docPath,
      parentId: null,
      sortOrder: 0,
      depth: 0,
      blockType,
      markdown,
      text: inlineMarkdownToText(markdown),
      html: renderInlineMarkdown(markdown, inlineOptionsFor(docPath)),
      heading,
      rawLevel,
      images,
      tags: [],
      kind: null,
      source: newSource(),
    }
  }

  function removeNodeMetaEntries(docPath: string, blockIds: readonly string[]): void {
    if (blockIds.length === 0) return
    const ids = new Set(blockIds)
    const next: Record<string, LoreNodeMeta> = {}
    for (const [key, value] of Object.entries(state.meta.nodes)) {
      const parsed = parseNodeMetaKey(key)
      if (parsed && parsed.docPath === docPath && ids.has(parsed.blockId)) continue
      next[key] = value
    }
    state.meta.nodes = next
  }

  function collectExistingBlockIds(docPath: string, extraNodes?: readonly LoreNode[]): Set<string> {
    const existing = new Set<string>()
    const doc = state.docsByPath[docPath]
    if (doc) {
      for (const id of collectBlockIds(doc.source.text)) existing.add(id)
      for (const node of doc.nodes) if (node.blockId) existing.add(node.blockId)
    }
    for (const item of state.docs) {
      for (const node of item.nodes) if (node.blockId) existing.add(node.blockId)
    }
    for (const key of Object.keys(state.meta.nodes)) {
      const parsed = parseNodeMetaKey(key)
      if (parsed) existing.add(parsed.blockId)
    }
    if (extraNodes) for (const node of extraNodes) if (node.blockId) existing.add(node.blockId)
    return existing
  }

  function createUniqueBlockId(docPath: string, extraNodes?: readonly LoreNode[]): string {
    return createBlockId(collectExistingBlockIds(docPath, extraNodes), random)
  }

  function markSubtreeDirty(nodes: LoreNode[], rootUid: string): void {
    const index = indexLoreTree(nodes)
    for (const node of subtreeNodes(index, rootUid)) node.source.dirty = true
  }

  function isInSubtree(index: LoreNodeIndex, uid: string, rootUid: string): boolean {
    if (!index.byId.has(uid)) return false
    return lorePathIds(index, uid).includes(rootUid)
  }

  function commitNodes(
    docPath: string,
    candidate: LoreNode[],
    opts: {
      group?: string | null
      snapshot?: LoreHistorySnapshot
      expandAncestorsOf?: readonly string[]
      reveal?: boolean
      activeUidAfter?: string | null
    } = {}
  ): void {
    const doc = state.docsByPath[docPath]
    if (!doc) return
    const snapshot = opts.snapshot ?? captureHistorySnapshot(docPath)
    checkpointDoc(docPath, snapshot, opts.group === undefined ? null : opts.group)
    doc.nodes = candidate
    afterDocMutation(docPath, opts)
  }

  function afterDocMutation(
    docPath: string,
    opts: {
      expandAncestorsOf?: readonly string[]
      reveal?: boolean
      activeUidAfter?: string | null
    } = {}
  ): void {
    const doc = state.docsByPath[docPath]
    if (!doc) return
    refreshDocStats(docPath)
    const index = indexLoreTree(doc.nodes)
    state.indexes[docPath] = index
    if (state.activeDocPath === docPath) {
      if (opts.activeUidAfter !== undefined) {
        if (opts.activeUidAfter && index.byId.has(opts.activeUidAfter)) state.activeUid = opts.activeUidAfter
        else if (opts.activeUidAfter === null) state.activeUid = null
        else state.activeUid = index.roots[0]?.uid ?? null
      } else if (!state.activeUid || !index.byId.has(state.activeUid)) {
        state.activeUid = index.roots[0]?.uid ?? null
      }
      syncActiveContext()
      syncActiveUi()
    } else {
      syncActiveContext()
    }
    if (opts.expandAncestorsOf && opts.expandAncestorsOf.length > 0) {
      expandAncestors(docPath, opts.expandAncestorsOf)
    }
    pruneFoldedKeys(docPath)
    syncFoldedMaps()
    syncHistoryFlags()
    syncSearch()
    buildBacklinksNow()
    syncLinkDerived()
    if (!disposed) void refreshLinksAsync().catch(() => undefined)
    queueDocWrite(docPath)
    if (opts.reveal) state.revealTick += 1
    syncPending()
  }

  /* ---------------------------- 新建节点 ---------------------------- */

  function addNodeImpl(docPath: string, input: AddNodeInput): string | null {
    const doc = state.docsByPath[docPath]
    if (!doc) return null
    const candidate = cloneNodes(doc.nodes)
    const idx = indexLoreTree(candidate)
    const specType: 'bullet' | 'heading' = input.blockType === 'heading' ? 'heading' : 'bullet'
    const newNode = buildNewNode(docPath, {
      blockType: specType,
      markdown: input.markdown ?? '',
      heading: input.heading ?? 0,
    })
    if (!newNode) return null
    const isHeading = newNode.blockType === 'heading'
    let placed = false

    const appendDocumentEnd = (): void => {
      const parent = resolveDocumentAppendParent(idx)
      appendChildNode(candidate, parent, newNode)
      placed = true
    }
    const appendToParent = (parentUid: string): void => {
      if (!idx.byId.has(parentUid)) return
      const target = resolveLastChildTarget(idx, parentUid)
      appendChildNode(candidate, target, newNode)
      placed = true
    }
    const insertAsFirstChild = (parentUid: string): void => {
      if (!idx.byId.has(parentUid)) return
      insertNodeAt(candidate, parentUid, 0, newNode)
      placed = true
    }

    if (input.parentUid !== undefined) {
      if (input.parentUid === null) appendDocumentEnd()
      else if (idx.byId.has(input.parentUid)) appendToParent(input.parentUid)
      else return null
    } else if (!input.targetUid) {
      appendDocumentEnd()
    } else {
      const target = idx.byId.get(input.targetUid)
      if (!target) return null
      const placement = input.placement ?? 'after'
      if (placement === 'inside' || placement === 'last-child') {
        appendToParent(target.uid)
      } else if (placement === 'first-child') {
        insertAsFirstChild(target.uid)
      } else if (placement === 'after' && !isHeading && target.blockType === 'heading') {
        insertAsFirstChild(target.uid)
      } else {
        placed = insertRelativeNode(candidate, target, placement, newNode)
      }
    }
    if (!placed) return null
    reindexAll(candidate)
    if (validateLoreTreeInvariants(candidate).length > 0) return null
    assignDepths(candidate)
    commitNodes(docPath, candidate, { group: null })
    return newNode.uid
  }

  /* ---------------------------- Enter 拆分 ---------------------------- */

  function splitNodeImpl(
    docPath: string,
    uid: string,
    beforeMarkdown: string,
    afterMarkdown: string
  ): string | null {
    const doc = state.docsByPath[docPath]
    if (!doc) return null
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    const node = idx.byId.get(uid)
    if (!node) return null
    if (node.blockType === 'image') return null
    const normalized = normalizeNodeContentForUpdate(node.blockType, beforeMarkdown, node.heading, node.rawLevel)
    if (!normalized) return null
    const afterRaw = typeof afterMarkdown === 'string' ? afterMarkdown : ''
    const afterTrim = afterRaw.trim()
    if (afterTrim !== '' && /^#{1,6}\s/.test(afterTrim)) return null
    const afterMd = afterTrim === '' ? '' : afterTrim
    const afterType: LoreNode['blockType'] = afterTrim === '' ? 'empty' : 'bullet'
    const newUid = nextUid(docPath)
    const newNode: LoreNode = {
      uid: newUid,
      blockId: null,
      docPath,
      parentId: null,
      sortOrder: 0,
      depth: 0,
      blockType: afterType,
      markdown: afterMd,
      text: inlineMarkdownToText(afterMd),
      html: renderInlineMarkdown(afterMd, inlineOptionsFor(docPath)),
      heading: 0,
      rawLevel: null,
      images: extractImageRefs(afterMd),
      tags: [],
      kind: null,
      source: newSource(),
    }
    const candidate = cloneNodes(doc.nodes)
    const cNode = candidate.find((item) => item.uid === uid)
    if (!cNode) return null
    applyNormalizedContent(docPath, cNode, normalized)
    if (node.blockType === 'heading') {
      insertNodeAt(candidate, uid, 0, newNode)
    } else if (!insertRelativeNode(candidate, { uid, parentId: cNode.parentId ?? null }, 'after', newNode)) {
      return null
    }
    reindexAll(candidate)
    if (validateLoreTreeInvariants(candidate).length > 0) return null
    assignDepths(candidate)
    commitNodes(docPath, candidate, { group: null })
    return newUid
  }

  /* ---------------------------- 更新正文 / 标题级别 ---------------------------- */

  function updateNodeMarkdownImpl(
    docPath: string,
    uid: string,
    markdown: string,
    options?: { group?: string | null }
  ): boolean {
    const doc = state.docsByPath[docPath]
    if (!doc) return false
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    const node = idx.byId.get(uid)
    if (!node) return false
    const normalized = normalizeNodeContentForUpdate(node.blockType, markdown, node.heading, node.rawLevel)
    if (!normalized) return false
    if (
      normalized.markdown === node.markdown &&
      normalized.blockType === node.blockType &&
      normalized.heading === node.heading
    ) {
      return true
    }
    const group =
      options && 'group' in options
        ? options.group === null
          ? null
          : options.group ?? `text:${docPath}:${uid}`
        : `text:${docPath}:${uid}`
    const snapshot = captureHistorySnapshot(docPath)
    checkpointDoc(docPath, snapshot, group)
    applyNormalizedContent(docPath, node, normalized)
    afterDocMutation(docPath, {})
    return true
  }

  function updateNodeAnnotationImpl(docPath: string, uid: string, value: string): boolean {
    const node = state.indexes[docPath]?.byId.get(uid)
    if (!node || node.blockType === 'image') return false
    const annotation = value.trim() ? value.replace(/\r\n?/g, '\n') : ''
    if (annotation === (node.annotation ?? '')) return true
    checkpointDoc(docPath, captureHistorySnapshot(docPath), 'annotation:' + docPath + ':' + uid)
    if (annotation) node.annotation = annotation
    else delete node.annotation
    node.source.dirty = true
    afterDocMutation(docPath, {})
    return true
  }

  function setHeadingImpl(docPath: string, uid: string, heading: LoreHeadingLevel): boolean {
    const doc = state.docsByPath[docPath]
    if (!doc) return false
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    const node = idx.byId.get(uid)
    if (!node) return false
    const target = Math.max(0, Math.min(3, Math.round(heading || 0))) as LoreHeadingLevel
    if (node.blockType === 'empty') return target === 0
    if (node.blockType === 'bullet') {
      if (target === 0 && /^#{1,6}\s/.test(node.markdown)) return false
      if (node.heading === target) return true
      const snapshot = captureHistorySnapshot(docPath)
      checkpointDoc(docPath, snapshot, null)
      node.heading = target
      node.source.dirty = true
      afterDocMutation(docPath, {})
      return true
    }
    if (node.blockType === 'heading') {
      const newRawLevel = Math.max(1, Math.min(6, target || 1))
      const newHeading = Math.min(3, newRawLevel) as LoreHeadingLevel
      if (node.rawLevel === newRawLevel && node.heading === newHeading) return true
      const candidate = cloneNodes(doc.nodes)
      const cNode = candidate.find((item) => item.uid === uid)
      if (!cNode) return false
      cNode.rawLevel = newRawLevel
      cNode.heading = newHeading
      cNode.source.dirty = true
      if (validateLoreTreeInvariants(candidate).length > 0) return false
      assignDepths(candidate)
      commitNodes(docPath, candidate, { group: null })
      return true
    }
    return false
  }

  /* ---------------------------- 缩进 / 提升 / 移动 ---------------------------- */

  function moveWithPlan(
    docPath: string,
    sourceUid: string,
    targetUid: string | null,
    mode: MoveMode,
    placement: MovePlacement | undefined,
    revealAlways: boolean
  ): boolean {
    const doc = state.docsByPath[docPath]
    if (!doc) return false
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    if (!idx.byId.has(sourceUid)) return false
    const candidate = cloneNodes(doc.nodes)
    const patches = planLoreMove(candidate, sourceUid, targetUid, mode, placement)
    if (patches.length === 0) return false
    const applied = applyLoreMovePlan(candidate, patches, {
      markDirty: true,
      tabSize: state.settings.tabSize,
    })
    if (!applied.changed) return false
    reindexAll(candidate)
    if (validateLoreTreeInvariants(candidate).length > 0) return false
    assignDepths(candidate)
    const activeInSubtree =
      state.activeDocPath === docPath && state.activeUid ? isInSubtree(idx, state.activeUid, sourceUid) : false
    commitNodes(docPath, candidate, {
      group: null,
      expandAncestorsOf: [sourceUid],
      reveal: revealAlways || activeInSubtree,
    })
    return true
  }

  function indentNodeImpl(docPath: string, uid: string): boolean {
    const idx = state.indexes[docPath]
    if (!idx) return false
    const node = idx.byId.get(uid)
    if (!node) return false
    if (node.blockType === 'heading') return false
    const prev = loreSibling(idx, uid, -1)
    if (!prev) return false
    if (prev.blockType === 'image') return false
    return moveWithPlan(docPath, uid, prev.uid, 'inside', { allowRoot: true }, true)
  }

  function outdentNodeImpl(docPath: string, uid: string): boolean {
    const idx = state.indexes[docPath]
    if (!idx) return false
    const node = idx.byId.get(uid)
    if (!node) return false
    if (node.blockType === 'heading') return false
    if (!node.parentId) return false
    const parent = idx.byId.get(node.parentId)
    if (!parent) return false
    if (parent.blockType === 'heading') return false
    return moveWithPlan(docPath, uid, parent.uid, 'outdent', { allowRoot: true }, true)
  }

  function moveAsFirstChildOf(docPath: string, sourceUid: string, targetUid: string): boolean {
    const doc = state.docsByPath[docPath]
    if (!doc) return false
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    const source = idx.byId.get(sourceUid)
    const target = idx.byId.get(targetUid)
    if (!source || !target) return false
    if (sourceUid === targetUid) return false
    if (isInSubtree(idx, targetUid, sourceUid)) return false
    const candidate = cloneNodes(doc.nodes)
    const cSource = candidate.find((item) => item.uid === sourceUid)
    const cTarget = candidate.find((item) => item.uid === targetUid)
    if (!cSource || !cTarget) return false
    if (cSource.parentId === cTarget.uid && cSource.sortOrder <= 0) return false
    cSource.parentId = cTarget.uid
    const children = candidate
      .filter((item) => item.parentId === cTarget.uid && item.uid !== sourceUid)
      .sort((a, b) => a.sortOrder - b.sortOrder)
    const ordered = [cSource, ...children]
    ordered.forEach((item, index) => {
      item.parentId = cTarget.uid
      item.sortOrder = index * 1000
    })
    reindexAll(candidate)
    if (validateLoreTreeInvariants(candidate).length > 0) return false
    // 成为子节点后规范缩进变化：整棵子树按规范行重写
    markSubtreeDirty(candidate, sourceUid)
    assignDepths(candidate)
    const activeInSubtree =
      state.activeDocPath === docPath && state.activeUid ? isInSubtree(idx, state.activeUid, sourceUid) : false
    commitNodes(docPath, candidate, {
      group: null,
      expandAncestorsOf: [sourceUid],
      reveal: activeInSubtree,
    })
    return true
  }

  function moveNodeImpl(
    docPath: string,
    sourceUid: string,
    targetUid: string | null,
    mode: MoveMode,
    placement?: MovePlacement
  ): boolean {
    const doc = state.docsByPath[docPath]
    if (!doc) return false
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    const source = idx.byId.get(sourceUid)
    if (!source) return false
    const isHeading = source.blockType === 'heading'
    const allowRoot = placement?.allowRoot === true
    const candidate = cloneNodes(doc.nodes)
    let patches = [] as ReturnType<typeof planLoreMove>

    if (mode === 'root') {
      if (!allowRoot) return false
      if (!isHeading) {
        const parent = resolveDocumentAppendParent(idx)
        if (parent !== null) {
          patches = planLoreMove(candidate, sourceUid, parent, 'inside', { ...placement, allowRoot: true })
        } else {
          patches = planLoreMove(candidate, sourceUid, null, 'root', { ...placement, allowRoot: true })
        }
      } else {
        patches = planLoreMove(candidate, sourceUid, targetUid, 'root', placement)
      }
    } else if (mode === 'inside' && !isHeading) {
      if (!targetUid || !idx.byId.has(targetUid)) return false
      const parent = resolveLastChildTarget(idx, targetUid)
      patches = planLoreMove(candidate, sourceUid, parent, 'inside', placement)
    } else if (mode === 'after' && targetUid && !isHeading) {
      const target = idx.byId.get(targetUid)
      if (!target) return false
      if (target.blockType === 'heading') {
        return moveAsFirstChildOf(docPath, sourceUid, targetUid)
      }
      patches = planLoreMove(candidate, sourceUid, targetUid, mode, placement)
    } else {
      patches = planLoreMove(candidate, sourceUid, targetUid, mode, placement)
    }
    if (patches.length === 0) return false
    const applied = applyLoreMovePlan(candidate, patches, {
      markDirty: true,
      tabSize: state.settings.tabSize,
    })
    if (!applied.changed) return false
    reindexAll(candidate)
    if (validateLoreTreeInvariants(candidate).length > 0) return false
    assignDepths(candidate)
    const activeInSubtree =
      state.activeDocPath === docPath && state.activeUid ? isInSubtree(idx, state.activeUid, sourceUid) : false
    commitNodes(docPath, candidate, {
      group: null,
      expandAncestorsOf: [sourceUid],
      reveal: activeInSubtree,
    })
    return true
  }

  function moveNodeUpImpl(docPath: string, uid: string): boolean {
    const idx = state.indexes[docPath]
    if (!idx || !idx.byId.has(uid)) return false
    const prev = loreSibling(idx, uid, -1)
    if (!prev) return false
    return moveWithPlan(docPath, uid, prev.uid, 'before', { allowRoot: true }, true)
  }

  function moveNodeDownImpl(docPath: string, uid: string): boolean {
    const idx = state.indexes[docPath]
    if (!idx || !idx.byId.has(uid)) return false
    const next = loreSibling(idx, uid, 1)
    if (!next) return false
    return moveWithPlan(docPath, uid, next.uid, 'after', { allowRoot: true }, true)
  }

  /* ---------------------------- 删除节点（级联清理） ---------------------------- */

  function deleteNodeImpl(docPath: string, uid: string): boolean {
    const doc = state.docsByPath[docPath]
    if (!doc) return false
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    const node = idx.byId.get(uid)
    if (!node) return false
    const subtree = subtreeNodes(idx, uid)
    const subtreeUids = new Set(subtree.map((item) => item.uid))
    const blockIds = subtree.map((item) => item.blockId).filter((id): id is string => !!id)
    const candidate = cloneNodes(doc.nodes).filter((item) => !subtreeUids.has(item.uid))
    reindexAll(candidate)
    if (validateLoreTreeInvariants(candidate).length > 0) return false
    assignDepths(candidate)
    const snapshot = captureHistorySnapshot(docPath)
    let activeAfter: string | null | undefined = undefined
    if (state.activeDocPath === docPath && state.activeUid && subtreeUids.has(state.activeUid)) {
      const prev = loreSibling(idx, uid, -1)
      if (prev && !subtreeUids.has(prev.uid)) activeAfter = prev.uid
      else if (node.parentId && !subtreeUids.has(node.parentId)) activeAfter = node.parentId
      else activeAfter = null
    }
    removeNodeMetaEntries(docPath, blockIds)
    const { kept } = removeRelationsForNodes(state.meta.relations, docPath, blockIds)
    state.meta.relations = kept
    commitNodes(docPath, candidate, { group: null, snapshot, activeUidAfter: activeAfter })
    return true
  }

  /* ---------------------------- 合并节点 ---------------------------- */

  // 编辑操作需要逐处统计，含嵌入、自引用、同一行重复链接。普通反链索引会去重。
  function blockLinks(markdown: string, from: string, path: string, ids: ReadonlySet<string>) {
    if (!markdown.includes('#^') && !/#\s+\^/.test(markdown)) return []
    const searchable = markdown.replace(/!(?=\[\[)/g, ' ')
    return parseWikilinks(searchable).filter(link => link.blockId && ids.has(link.blockId) &&
      resolveLinkpathSync(link.linkpath, from) === path)
  }

  function blockReferences(docPath: string, ids: ReadonlySet<string>) {
    const found: Array<{ path: string; uid: string; line: number; raw: string }> = []
    if (!ids.size) return found
    for (const doc of state.docs) {
      for (const node of doc.nodes) {
        for (const link of blockLinks(node.markdown, doc.docPath, docPath, ids)) {
          found.push({ path: doc.docPath, uid: node.uid, line: node.source.lineStart, raw: link.raw })
        }
      }
    }
    return found
  }

  function isMergeForbidden(node: LoreNode): boolean {
    return node.blockType === 'heading' || node.blockType === 'image'
  }

  function mergeNodesImpl(
    docPath: string,
    sourceUid: string,
    targetUid: string,
    mergedMarkdown: string,
    migrateReferences = false
  ): boolean {
    const doc = state.docsByPath[docPath]
    if (!doc) return false
    if (sourceUid === targetUid) return false
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    const source = idx.byId.get(sourceUid)
    const target = idx.byId.get(targetUid)
    if (!source || !target) return false
    if (isMergeForbidden(source) || isMergeForbidden(target)) return false
    if ((source.parentId ?? null) !== (target.parentId ?? null)) return false
    const siblings = idx.children.get(target.parentId ?? null) ?? idx.roots
    const si = siblings.findIndex((item) => item.uid === sourceUid)
    const ti = siblings.findIndex((item) => item.uid === targetUid)
    if (si < 0 || ti < 0 || si !== ti + 1) return false

    const normalized = normalizeNodeContentForUpdate(target.blockType, mergedMarkdown, target.heading, target.rawLevel)
    if (!normalized) return false

    const candidate = cloneNodes(doc.nodes)
    const cSource = candidate.find((item) => item.uid === sourceUid)
    const cTarget = candidate.find((item) => item.uid === targetUid)
    if (!cSource || !cTarget) return false
    applyNormalizedContent(docPath, cTarget, normalized)
    if (source.annotation) cTarget.annotation = [target.annotation, source.annotation].filter(Boolean).join('\n')

    // 无冲突时沿用原 ID，跨笔记链接无需改动。两个不同 ID 仅在明确选择后改写本文链接。
    if (!cTarget.blockId && cSource.blockId) {
      cTarget.blockId = cSource.blockId
      cTarget.source.dirty = true
    } else if (cSource.blockId && cTarget.blockId && cSource.blockId !== cTarget.blockId) {
      const ids = new Set([cSource.blockId])
      const refs = blockReferences(docPath, ids)
      if (refs.some(ref => ref.path !== docPath) || (refs.length && !migrateReferences)) return false
      for (const item of candidate) {
        if (item === cSource) continue
        let md = item.markdown
        for (const link of blockLinks(md, docPath, docPath, ids).reverse()) {
          const caret = link.raw.indexOf('^', link.raw.indexOf('#'))
          const idStart = link.start + link.raw.indexOf(cSource.blockId, caret + 1)
          md = md.slice(0, idStart) + cTarget.blockId + md.slice(idStart + cSource.blockId.length)
        }
        if (md !== item.markdown) {
          const content = normalizeNodeContentForUpdate(item.blockType, md, item.heading, item.rawLevel)
          if (!content) return false
          applyNormalizedContent(docPath, item, content)
        }
      }
    }

    const targetKey = cTarget.blockId ? nodeMetaKey(docPath, cTarget.blockId) : null
    const sourceKey = cSource.blockId ? nodeMetaKey(docPath, cSource.blockId) : null
    const existingTargetMeta = targetKey ? state.meta.nodes[targetKey] : undefined
    const existingSourceMeta = sourceKey ? state.meta.nodes[sourceKey] : undefined
    let mergedMeta: LoreNodeMeta | null = null
    if (existingTargetMeta || existingSourceMeta) {
      const t = existingTargetMeta ?? {}
      const s = existingSourceMeta ?? {}
      const meta: LoreNodeMeta = {}
      const tags = sanitizeNodeTags([...(t.tags ?? cTarget.tags ?? []), ...(s.tags ?? cSource.tags ?? [])])
      if (tags.length > 0) meta.tags = tags
      const kind = t.kind ?? s.kind ?? null
      if (kind !== null) meta.kind = kind
      const imageUi = { ...(s.imageUi ?? {}), ...(t.imageUi ?? {}) }
      if (Object.keys(imageUi).length > 0) meta.imageUi = imageUi
      mergedMeta = meta
      cTarget.tags = meta.tags ? [...meta.tags] : []
      cTarget.kind = meta.kind ?? null
    }

    let nextRelations = state.meta.relations
    if (cSource.blockId && cTarget.blockId && cSource.blockId !== cTarget.blockId) {
      const remapped = remapNodeRelations(nextRelations, docPath, cSource.blockId, cTarget.blockId)
      // 合并后 source/target 指向彼此的关系会改指成 target→target 自连，必须剔除（模型禁止自连）
      nextRelations = dedupeRelations(
        remapped.relations.filter((relation) => !sameEndpoint(relation.from, relation.to))
      )
    }

    // 子节点留在原深度，接在合并目标原有子节点之后。
    const sourceChildren = sortedChildrenOf(candidate, sourceUid)
    const children = [...sortedChildrenOf(candidate, targetUid), ...sourceChildren]
    children.forEach((item, index) => {
      item.parentId = targetUid
      item.sortOrder = index * 1000
    })
    const sourcePos = candidate.findIndex((item) => item.uid === sourceUid)
    if (sourcePos < 0) return false
    candidate.splice(sourcePos, 1)
    reindexAll(candidate)
    if (validateLoreTreeInvariants(candidate).length > 0) return false
    assignDepths(candidate)

    const snapshot = captureHistorySnapshot(docPath)
    const nextNodesMeta: Record<string, LoreNodeMeta> = {}
    for (const [key, value] of Object.entries(state.meta.nodes)) {
      if (sourceKey && key === sourceKey) continue
      if (targetKey && key === targetKey) continue
      nextNodesMeta[key] = value
    }
    if (targetKey && mergedMeta && Object.keys(mergedMeta).length > 0) nextNodesMeta[targetKey] = mergedMeta
    state.meta.nodes = nextNodesMeta
    state.meta.relations = nextRelations

    let activeAfter: string | null | undefined = undefined
    if (state.activeDocPath === docPath && state.activeUid === sourceUid) activeAfter = targetUid
    commitNodes(docPath, candidate, { group: null, snapshot, activeUidAfter: activeAfter })
    return true
  }

  function mergeNodeWithPreviousImpl(docPath: string, uid: string, mergedMarkdown?: string): boolean {
    const idx = state.indexes[docPath]
    if (!idx) return false
    const node = idx.byId.get(uid)
    if (!node) return false
    if (node.blockType === 'image') return false
    const prev = loreSibling(idx, uid, -1)
    if (prev) {
      if (prev.blockType === 'heading' || prev.blockType === 'image') return false
      const merged = mergedMarkdown !== undefined ? mergedMarkdown : prev.markdown + node.markdown
      return mergeNodesImpl(docPath, uid, prev.uid, merged)
    }
    if (node.parentId) return outdentNodeImpl(docPath, uid)
    return false
  }

  /* ---------------------------- 复制 / 剪切 ---------------------------- */

  function copySubtreeImpl(docPath: string, uid: string): void {
    const idx = state.indexes[docPath]
    if (!idx || !idx.byId.has(uid)) return
    const markdown = serializeNodeSubtreeMarkdown(idx, uid, { stripBlockIds: true }).markdown
    state.clipboard = { mode: 'copy', markdown, at: now() }
  }

  function cutSubtreeImpl(docPath: string, uid: string): boolean {
    const doc = state.docsByPath[docPath]
    if (!doc) return false
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    const node = idx.byId.get(uid)
    if (!node) return false
    const subtree = subtreeNodes(idx, uid)
    const subtreeUids = new Set(subtree.map((item) => item.uid))
    const blockIds = subtree.map((item) => item.blockId).filter((id): id is string => !!id)
    const blockIdSet = new Set(blockIds)
    const markdown = serializeClipboardMarkdown(idx, [uid], { stripBlockIds: true })
    const payload: LoreCutPayload = {
      sourceDocPath: docPath,
      rootUids: [uid],
      nodes: clonePlain(subtree),
      meta: {},
      relations: state.meta.relations
        .filter((relation) => relationTouchesBlocks(relation, docPath, blockIdSet))
        .map((relation) => clonePlain(relation)),
    }
    for (const blockId of blockIds) {
      const key = nodeMetaKey(docPath, blockId)
      const value = state.meta.nodes[key]
      if (value) payload.meta[key] = clonePlain(value)
    }
    const candidate = cloneNodes(doc.nodes).filter((item) => !subtreeUids.has(item.uid))
    reindexAll(candidate)
    if (validateLoreTreeInvariants(candidate).length > 0) return false
    assignDepths(candidate)
    const snapshot = captureHistorySnapshot(docPath)
    let activeAfter: string | null | undefined = undefined
    if (state.activeDocPath === docPath && state.activeUid && subtreeUids.has(state.activeUid)) {
      const prev = loreSibling(idx, uid, -1)
      if (prev && !subtreeUids.has(prev.uid)) activeAfter = prev.uid
      else if (node.parentId && !subtreeUids.has(node.parentId)) activeAfter = node.parentId
      else activeAfter = null
    }
    removeNodeMetaEntries(docPath, blockIds)
    const { kept } = removeRelationsForNodes(state.meta.relations, docPath, blockIds)
    state.meta.relations = kept
    commitNodes(docPath, candidate, { group: null, snapshot, activeUidAfter: activeAfter })
    state.clipboard = { mode: 'cut', payload, markdown, at: now() }
    return true
  }

  /* ---------------------------- 导入 / 粘贴落点（含 heading） ---------------------------- */

  function prepareFreshImport(docPath: string, parsedNodes: readonly LoreNode[]): PreparedImport {
    const uidMap = new Map<string, string>()
    for (const node of parsedNodes) uidMap.set(node.uid, nextUid(docPath))
    const nodes: LoreNode[] = parsedNodes.map((node) => {
      const uid = uidMap.get(node.uid) as string
      const parentId = node.parentId ? uidMap.get(node.parentId) ?? null : null
      const markdown = node.markdown ?? ''
      return {
        uid,
        blockId: null,
        docPath,
        parentId,
        sortOrder: node.sortOrder ?? 0,
        depth: 0,
        blockType: node.blockType,
        markdown,
        annotation: node.annotation,
        text: inlineMarkdownToText(markdown),
        html: renderInlineMarkdown(markdown, inlineOptionsFor(docPath)),
        heading: node.heading ?? 0,
        rawLevel: node.rawLevel ?? null,
        images: extractImageRefs(markdown),
        tags: [],
        kind: null,
        source: newSource(),
      }
    })
    return { nodes, rootUids: nodes.filter((node) => node.parentId === null).map((node) => node.uid) }
  }

  function downgradePreparedHeadings(docPath: string, prepared: PreparedImport): PreparedImport {
    const nodes = clonePlain(prepared.nodes).map((node) => {
      if (node.blockType !== 'heading') return node
      const rawLevel = node.rawLevel ?? 1
      return {
        ...node,
        blockType: 'bullet' as const,
        heading: Math.min(3, rawLevel || 1) as LoreHeadingLevel,
        rawLevel: null,
        html: renderInlineMarkdown(node.markdown, inlineOptionsFor(docPath)),
        source: { ...node.source, dirty: true },
      }
    })
    return { nodes, rootUids: nodes.filter((node) => node.parentId === null).map((node) => node.uid) }
  }

  function placeImportCandidate(
    docPath: string,
    prepared: PreparedImport,
    placement: ImportPlacement,
    afterHeadingAsFirstChild: boolean
  ): { candidate: LoreNode[]; rootUids: string[] } | null {
    const doc = state.docsByPath[docPath]
    if (!doc) return null
    const base = cloneNodes(doc.nodes)
    const idx = indexLoreTree(base)
    const imported = cloneNodes(prepared.nodes)
    const importedRoots = imported
      .filter((node) => node.parentId === null)
      .sort((a, b) => a.sortOrder - b.sortOrder)
    if (importedRoots.length === 0) return null
    const candidate = [...base, ...imported]
    const byUid = new Map(candidate.map((node) => [node.uid, node]))
    const assignOrder = (parentId: string | null, orderUids: string[]): void => {
      orderUids.forEach((uid, index) => {
        const node = byUid.get(uid)
        if (node) {
          node.parentId = parentId
          node.sortOrder = index * 1000
        }
      })
    }
    const rootIds = importedRoots.map((node) => node.uid)

    if (placement.kind === 'root-end') {
      const existing = sortedChildrenOf(base, null)
      assignOrder(null, [...existing.map((node) => node.uid), ...rootIds])
    } else if (placement.kind === 'doc-append') {
      const parent = resolveDocumentAppendParent(idx)
      if (parent === null) return null
      const existing = sortedChildrenOf(base, parent)
      assignOrder(parent, [...existing.map((node) => node.uid), ...rootIds])
    } else if (placement.kind === 'append-child') {
      const parentUid = placement.parentUid
      if (!parentUid || !idx.byId.has(parentUid)) return null
      const parent = resolveLastChildTarget(idx, parentUid)
      const existing = sortedChildrenOf(base, parent)
      assignOrder(parent, [...existing.map((node) => node.uid), ...rootIds])
    } else if (placement.kind === 'target') {
      const targetUid = placement.targetUid
      const position = placement.position ?? 'after'
      const target = targetUid ? idx.byId.get(targetUid) : undefined
      if (!target) return null
      let parentId: string | null
      let existing: LoreNode[]
      let insertAt: number
      if (position === 'inside' || position === 'last-child') {
        parentId = resolveLastChildTarget(idx, target.uid)
        existing = sortedChildrenOf(base, parentId)
        insertAt = existing.length
      } else if (position === 'first-child') {
        parentId = target.uid
        existing = sortedChildrenOf(base, target.uid)
        insertAt = 0
      } else if (position === 'after' && afterHeadingAsFirstChild && target.blockType === 'heading') {
        parentId = target.uid
        existing = sortedChildrenOf(base, target.uid)
        insertAt = 0
      } else {
        parentId = target.parentId ?? null
        existing = sortedChildrenOf(base, parentId)
        const targetPos = existing.findIndex((node) => node.uid === target.uid)
        if (targetPos < 0) return null
        insertAt = position === 'before' ? targetPos : targetPos + 1
      }
      const order = existing.map((node) => node.uid)
      order.splice(insertAt, 0, ...rootIds)
      assignOrder(parentId, order)
    } else {
      return null
    }

    reindexAll(candidate)
    if (validateLoreTreeInvariants(candidate).length > 0) return null
    assignDepths(candidate)
    return { candidate, rootUids: rootIds }
  }

  function tryPrepared(
    docPath: string,
    prepared: PreparedImport,
    placements: readonly ImportPlacement[],
    afterHeadingAsFirstChild: boolean
  ): { candidate: LoreNode[]; rootUids: string[] } | null {
    for (const placement of placements) {
      const result = placeImportCandidate(docPath, prepared, placement, afterHeadingAsFirstChild)
      if (result) return result
    }
    return null
  }

  function insertPreparedTrees(
    docPath: string,
    prepared: PreparedImport,
    placements: readonly ImportPlacement[],
    afterHeadingAsFirstChild: boolean
  ): { candidate: LoreNode[]; rootUids: string[] } | null {
    const direct = tryPrepared(docPath, prepared, placements, afterHeadingAsFirstChild)
    if (direct) return direct
    if (prepared.nodes.some((node) => node.blockType === 'heading')) {
      const downgraded = downgradePreparedHeadings(docPath, prepared)
      return tryPrepared(docPath, downgraded, placements, afterHeadingAsFirstChild)
    }
    return null
  }

  function pasteImportedTextImpl(
    docPath: string,
    targetUid: string | null,
    position: PastePosition,
    text: string,
    format: 'md' | 'txt',
    fillEmpty = false
  ): LoreNodeUid[] {
    const doc = state.docsByPath[docPath]
    if (!doc) return []
    let parsed: { nodes: LoreNode[] }
    try {
      parsed = parseLoreImport(text ?? '', { format, tabSize: state.settings.tabSize })
    } catch {
      return []
    }
    if (!parsed.nodes || parsed.nodes.length === 0) return []
    const prepared = prepareFreshImport(docPath, parsed.nodes)
    const placements: ImportPlacement[] =
      targetUid === null
        ? [{ kind: 'root-end' }, { kind: 'doc-append' }]
        : [{ kind: 'target', targetUid, position }]
    const result = insertPreparedTrees(docPath, prepared, placements, true)
    if (!result) return []
    // 普通多行粘贴复用当前空行，保持原有 uid、块 ID、标签、批注和子树，整体只记一次历史。
    if (fillEmpty && targetUid && position === 'after') {
      const row = result.candidate.find(n => n.uid === targetUid)
      const first = result.candidate.find(n => n.uid === result.rootUids[0])
      if (row && first && !row.markdown && (row.parentId === first.parentId || row.uid === first.parentId) &&
          first.blockType === 'bullet') {
        const content = normalizeNodeContentForUpdate(row.blockType, first.markdown, first.heading, row.rawLevel)
        if (!content) return []
        applyNormalizedContent(docPath, row, content)
        if (first.annotation) row.annotation = [row.annotation, first.annotation].filter(Boolean).join('\n')
        const retained = sortedChildrenOf(result.candidate, row.uid).filter(n => n !== first)
        const added = sortedChildrenOf(result.candidate, first.uid)
        const children = first.parentId === row.uid ? [...added, ...retained] : [...retained, ...added]
        children.forEach((child, i) => { child.parentId = row.uid; child.sortOrder = i * 1000 })
        result.candidate.splice(result.candidate.indexOf(first), 1)
        result.rootUids[0] = row.uid
        reindexAll(result.candidate)
        assignDepths(result.candidate)
        if (validateLoreTreeInvariants(result.candidate).length) return []
      }
    }
    const snapshot = captureHistorySnapshot(docPath)
    commitNodes(docPath, result.candidate, { group: null, snapshot })
    return result.rootUids
  }

  function prepareCutImport(
    docPath: string,
    payload: LoreCutPayload
  ): { prepared: PreparedImport; restoredMeta: Record<string, LoreNodeMeta> } {
    const existingNodes = state.docsByPath[docPath]?.nodes ?? []
    const existingUids = new Set(existingNodes.map((node) => node.uid))
    const existingBlockIds = new Set(
      existingNodes.map((node) => node.blockId).filter((id): id is string => !!id)
    )
    const nodes = clonePlain(payload.nodes)
    const rootSet = new Set(payload.rootUids)
    const assigned = new Set(existingUids)
    const uidMap = new Map<string, string>()
    for (const node of nodes) {
      let uid = node.uid
      if (assigned.has(uid)) {
        uid = nextUid(docPath)
        while (assigned.has(uid)) uid = nextUid(docPath)
      }
      assigned.add(uid)
      uidMap.set(node.uid, uid)
    }
    for (const node of nodes) {
      const oldUid = node.uid
      node.uid = uidMap.get(oldUid) ?? oldUid
      node.docPath = docPath
      if (rootSet.has(oldUid) || !node.parentId) node.parentId = null
      else node.parentId = uidMap.get(node.parentId) ?? null
      node.source = {
        lineStart: -1,
        lineEnd: -1,
        rawLines: Array.isArray(node.source?.rawLines) ? [...node.source.rawLines] : [],
        blankBefore: node.source?.blankBefore ?? 0,
        dirty: node.source?.dirty ?? true,
      }
      if (node.blockId && existingBlockIds.has(node.blockId)) {
        node.blockId = null
        node.tags = []
        node.kind = null
        node.source.dirty = true
      }
    }
    const validBlockIds = new Set(
      nodes.map((node) => node.blockId).filter((id): id is string => !!id)
    )
    const restoredMeta: Record<string, LoreNodeMeta> = {}
    for (const [key, value] of Object.entries(payload.meta ?? {})) {
      const parsed = parseNodeMetaKey(key)
      if (!parsed || parsed.docPath !== docPath) continue
      if (!validBlockIds.has(parsed.blockId)) continue
      restoredMeta[key] = clonePlain(value)
    }
    for (const node of nodes) {
      if (node.blockId) {
        const meta = restoredMeta[nodeMetaKey(docPath, node.blockId)]
        if (meta) {
          node.tags = meta.tags ? [...meta.tags] : []
          node.kind = meta.kind ?? null
        }
      } else {
        node.tags = []
        node.kind = null
      }
    }
    return {
      prepared: { nodes, rootUids: nodes.filter((node) => node.parentId === null).map((node) => node.uid) },
      restoredMeta,
    }
  }

  function restoreRelationsForCut(
    docPath: string,
    payload: LoreCutPayload,
    candidate: readonly LoreNode[]
  ): LoreRelation[] {
    const candidateBlockIds = new Set(
      candidate
        .filter((node) => node.docPath === docPath)
        .map((node) => node.blockId)
        .filter((id): id is string => !!id)
    )
    const endpointPresent = (endpoint: LoreRelationEndpoint): boolean => {
      if (endpoint.kind === 'node') {
        if (endpoint.docPath === docPath) return candidateBlockIds.has(endpoint.blockId)
        const doc = state.docsByPath[endpoint.docPath]
        if (!doc) return false
        return doc.nodes.some((node) => node.blockId === endpoint.blockId)
      }
      if (endpoint.kind === 'set') return !!state.docsByPath[endpoint.docPath]
      const cached = noteExistsCache.get(endpoint.path)
      return cached === undefined ? true : cached
    }
    const seen = new Set(state.meta.relations.map((relation) => relationDedupeKey(relation)))
    const additions: LoreRelation[] = []
    for (const relation of payload.relations ?? []) {
      if (!endpointPresent(relation.from) || !endpointPresent(relation.to)) continue
      if (sameEndpoint(relation.from, relation.to)) continue
      const key = relationDedupeKey(relation)
      if (seen.has(key)) continue
      seen.add(key)
      additions.push(clonePlain(relation))
    }
    return additions
  }

  function insertCutPayload(
    docPath: string,
    targetUid: string | null,
    position: PastePosition,
    payload: LoreCutPayload
  ): LoreNodeUid[] {
    const doc = state.docsByPath[docPath]
    if (!doc) return []
    const { prepared, restoredMeta } = prepareCutImport(docPath, payload)
    if (prepared.nodes.length === 0) return []
    const placements: ImportPlacement[] =
      targetUid === null
        ? [{ kind: 'root-end' }, { kind: 'doc-append' }]
        : [{ kind: 'target', targetUid, position }]
    const result = insertPreparedTrees(docPath, prepared, placements, true)
    if (!result) return []
    const originalDepth = new Map(prepared.nodes.map((node) => [node.uid, node.depth]))
    for (const node of result.candidate) {
      if (originalDepth.has(node.uid) && node.depth !== originalDepth.get(node.uid)) {
        node.source.dirty = true
      }
    }
    for (const node of result.candidate) {
      if (!node.blockId) continue
      const meta = restoredMeta[nodeMetaKey(docPath, node.blockId)]
      if (!meta) continue
      node.tags = meta.tags ? [...meta.tags] : []
      node.kind = meta.kind ?? null
    }
    const additions = restoreRelationsForCut(docPath, payload, result.candidate)
    const snapshot = captureHistorySnapshot(docPath)
    if (Object.keys(restoredMeta).length > 0) {
      state.meta.nodes = { ...state.meta.nodes, ...restoredMeta }
    }
    if (additions.length > 0) state.meta.relations = [...state.meta.relations, ...additions]
    commitNodes(docPath, result.candidate, { group: null, snapshot })
    return result.rootUids
  }

  function pasteClipboardImpl(
    docPath: string,
    targetUid: string | null,
    position: PastePosition
  ): LoreNodeUid[] {
    const doc = state.docsByPath[docPath]
    if (!doc) return []
    const clip = state.clipboard
    if (!clip) return []
    if (clip.mode === 'copy') {
      return pasteImportedTextImpl(docPath, targetUid, position, clip.markdown, 'md')
    }
    if (clip.payload.sourceDocPath === docPath) {
      const result = insertCutPayload(docPath, targetUid, position, clip.payload)
      if (result.length > 0) state.clipboard = null
      return result
    }
    // 跨文档粘贴：降级为 copy 语义
    const result = pasteImportedTextImpl(docPath, targetUid, position, clip.markdown, 'md')
    if (result.length > 0) state.clipboard = null
    return result
  }

  function pastePlainTextImpl(
    docPath: string,
    targetUid: string | null,
    position: PastePosition,
    text: string
  ): LoreNodeUid[] {
    const doc = state.docsByPath[docPath]
    if (!doc) return []
    const raw = typeof text === 'string' ? text : ''
    const isMd = /(^|\n)[ \t]*([-*+]|#{1,6})\s/.test(raw)
    return pasteImportedTextImpl(docPath, targetUid, position, raw, isMd ? 'md' : 'txt', true)
  }

  function importMarkdownImpl(
    docPath: string,
    targetUid: string | null,
    text: string,
    options?: ImportMarkdownOptions
  ): LoreNodeUid[] {
    const doc = state.docsByPath[docPath]
    if (!doc) return []
    let parsed: { nodes: LoreNode[] }
    try {
      parsed = parseLoreImport(text ?? '', {
        format: options?.format ?? 'md',
        tabSize: state.settings.tabSize,
      })
    } catch {
      return []
    }
    if (!parsed.nodes || parsed.nodes.length === 0) return []
    const prepared = prepareFreshImport(docPath, parsed.nodes)
    const placements: ImportPlacement[] =
      targetUid === null
        ? [{ kind: 'root-end' }, { kind: 'doc-append' }]
        : [{ kind: 'append-child', parentUid: targetUid }]
    const result = insertPreparedTrees(docPath, prepared, placements, true)
    if (!result) return []
    const snapshot = captureHistorySnapshot(docPath)
    commitNodes(docPath, result.candidate, { group: null, snapshot })
    return result.rootUids
  }

  function duplicateNodeImpl(docPath: string, uid: string): string | null {
    const doc = state.docsByPath[docPath]
    if (!doc) return null
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    if (!idx.byId.has(uid)) return null
    const markdown = serializeNodeSubtreeMarkdown(idx, uid, { stripBlockIds: true }).markdown
    let parsed: { nodes: LoreNode[] }
    try {
      parsed = parseLoreImport(markdown, { format: 'md', tabSize: state.settings.tabSize })
    } catch {
      return null
    }
    if (!parsed.nodes || parsed.nodes.length === 0) return null
    const prepared = prepareFreshImport(docPath, parsed.nodes)
    // 副本保留 heading 同层级、literal after（不把 heading 目标改判为首个子节点）
    const result = tryPrepared(
      docPath,
      prepared,
      [{ kind: 'target', targetUid: uid, position: 'after' }],
      false
    )
    if (!result) return null
    const snapshot = captureHistorySnapshot(docPath)
    commitNodes(docPath, result.candidate, { group: null, snapshot })
    return result.rootUids[0] ?? null
  }

  /* ---------------------------- 块 ID 懒生成 ---------------------------- */

  async function ensureBlockIdImpl(docPath: string, uid: string): Promise<string | null> {
    if (readOnly) return null
    const doc = state.docsByPath[docPath]
    if (!doc) return null
    const idx = state.indexes[docPath] ?? indexLoreTree(doc.nodes)
    const node = idx.byId.get(uid)
    if (!node) return null
    if (node.blockId) return node.blockId

    const id = createUniqueBlockId(docPath)
    const prevBlockId = node.blockId
    const prevRawLines = [...node.source.rawLines]
    const prevDirty = node.source.dirty
    const prevIndex = state.indexes[docPath]
    const lastRaw = node.source.rawLines[node.source.rawLines.length - 1]
    const rawHasBlockId = lastRaw !== undefined && extractBlockId(lastRaw).blockId !== null
    const canAppendInPlace =
      !node.source.dirty && node.source.rawLines.length > 0 && !rawHasBlockId

    node.blockId = id
    if (canAppendInPlace) {
      const last = node.source.rawLines.length - 1
      node.source.rawLines[last] = `${node.source.rawLines[last].replace(/\s+$/, '')} ^${id}`
    } else {
      node.source.dirty = true
    }
    state.indexes[docPath] = indexLoreTree(doc.nodes)

    const rollback = (): null => {
      node.blockId = prevBlockId
      node.source.rawLines = prevRawLines
      node.source.dirty = prevDirty
      state.indexes[docPath] = prevIndex ?? indexLoreTree(doc.nodes)
      queueDocWrite(docPath)
      syncPending()
      return null
    }

    if (!queueDocWrite(docPath)) return rollback()
    await vaultIO.flush(docPath)
    if (vaultIO.hasPending(docPath) || (hooksState.conflict && hooksState.conflict.docPath === docPath)) {
      return rollback()
    }
    syncPending()
    return id
  }

  /* ---------------------------- 节点元数据（标签 / 分类 / 图片 UI） ---------------------------- */

  function writeNodeMeta(docPath: string, blockId: string, mutate: (meta: LoreNodeMeta) => void): void {
    const key = nodeMetaKey(docPath, blockId)
    const meta: LoreNodeMeta = clonePlain(state.meta.nodes[key] ?? {})
    mutate(meta)
    if (meta.tags && meta.tags.length === 0) delete meta.tags
    if (meta.kind === null || meta.kind === undefined) delete meta.kind
    if (meta.imageUi && Object.keys(meta.imageUi).length === 0) delete meta.imageUi
    const next: Record<string, LoreNodeMeta> = { ...state.meta.nodes }
    if (meta.tags || meta.kind || meta.imageUi) next[key] = meta
    else delete next[key]
    state.meta.nodes = next
  }

  async function setNodeTagsImpl(docPath: string, uid: string, tags: readonly string[]): Promise<boolean> {
    if (readOnly) return false
    if (!state.docsByPath[docPath]) return false
    let node = getNode(docPath, uid)
    if (!node) return false
    const sanitized = sanitizeNodeTags(Array.isArray(tags) ? tags.map((tag) => String(tag)) : [])
    if (sanitized.length > 0) {
      const id = await ensureBlockIdImpl(docPath, uid)
      if (!id) return false
      node = getNode(docPath, uid)
      if (!node || !node.blockId) return false
    } else if (!node.blockId) {
      return node.tags.length === 0
    }
    if (!node.blockId) return true
    if (sameStringArray(node.tags, sanitized)) return true
    const blockId = node.blockId
    const snapshot = captureHistorySnapshot(docPath)
    checkpointDoc(docPath, snapshot, null)
    writeNodeMeta(docPath, blockId, (meta) => {
      if (sanitized.length > 0) meta.tags = [...sanitized]
      else delete meta.tags
    })
    // 标签和绑定一次写入，第一次分配块 ID 失败时不会留下空标签。
    const additions: LoreMeta['tagMeta'] = Object.create(null)
    for (const tag of [...node.tags, ...sanitized]) {
      if (!Object.hasOwn(state.meta.tagMeta, tag)) additions[tag] ??= { createdAt: now() }
    }
    if (Object.keys(additions).length) state.meta.tagMeta = { ...state.meta.tagMeta, ...additions }
    node.tags = [...sanitized]
    syncSearch()
    markDataDirty()
    await persistData()
    syncLinkDerived()
    return true
  }

  async function setNodeKindImpl(docPath: string, uid: string, kind: LoreKindId | null): Promise<boolean> {
    if (readOnly) return false
    if (!state.docsByPath[docPath]) return false
    if (kind !== null && (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(KINDS, kind))) {
      return false
    }
    let node = getNode(docPath, uid)
    if (!node) return false
    if (kind !== null) {
      const id = await ensureBlockIdImpl(docPath, uid)
      if (!id) return false
      node = getNode(docPath, uid)
      if (!node) return false
    }
    if (!node.blockId) return kind === null && node.kind === null
    if (node.kind === kind) return true
    const blockId = node.blockId
    const snapshot = captureHistorySnapshot(docPath)
    checkpointDoc(docPath, snapshot, null)
    writeNodeMeta(docPath, blockId, (meta) => {
      if (kind === null) delete meta.kind
      else meta.kind = kind
    })
    node.kind = kind
    await persistData()
    syncLinkDerived()
    return true
  }

  async function setNodeImageUiImpl(
    docPath: string,
    uid: string,
    imageKey: string,
    ui: LoreImageUi | null
  ): Promise<boolean> {
    if (readOnly) return false
    if (!state.docsByPath[docPath]) return false
    const key = typeof imageKey === 'string' ? imageKey : ''
    if (!key) return false
    let node = getNode(docPath, uid)
    if (!node) return false
    if (!(node.images ?? []).some((image) => image.raw === key || image.target === key)) return false
    let clean: LoreImageUi | null = null
    if (ui) {
      const next: LoreImageUi = {}
      if (typeof ui.hidden === 'boolean') next.hidden = ui.hidden
      if (ui.width === null) next.width = null
      else if (ui.width !== undefined) {
        if (typeof ui.width !== 'number' || !Number.isFinite(ui.width) || ui.width <= 0) return false
        next.width = Math.round(ui.width)
      }
      clean = Object.keys(next).length > 0 ? next : null
    }
    if (clean !== null) {
      const id = await ensureBlockIdImpl(docPath, uid)
      if (!id) return false
      node = getNode(docPath, uid)
      if (!node) return false
    }
    if (!node.blockId) return clean === null
    const blockId = node.blockId
    const existing = state.meta.nodes[nodeMetaKey(docPath, blockId)]?.imageUi?.[key]
    if (clean === null && !existing) return true
    if (
      clean !== null &&
      existing &&
      (existing.hidden ?? false) === (clean.hidden ?? false) &&
      (existing.width ?? null) === (clean.width ?? null)
    ) {
      return true
    }
    const snapshot = captureHistorySnapshot(docPath)
    checkpointDoc(docPath, snapshot, null)
    writeNodeMeta(docPath, blockId, (meta) => {
      const imageUi: Record<string, LoreImageUi> = { ...(meta.imageUi ?? {}) }
      if (clean === null) delete imageUi[key]
      else imageUi[key] = { ...clean }
      if (Object.keys(imageUi).length > 0) meta.imageUi = imageUi
      else delete meta.imageUi
    })
    await persistData()
    syncLinkDerived()
    return true
  }

  /* ---------------------------- 标签池（不可经文档 undo 撤销） ---------------------------- */

  async function createTagImpl(name: string): Promise<boolean> {
    const clean = normalizeTagName(name)
    if (readOnly || !clean || Object.hasOwn(state.meta.tagMeta, clean)) return false
    state.meta.tagMeta = { ...state.meta.tagMeta, [clean]: { createdAt: now() } }
    markDataDirty()
    await persistData()
    return true
  }

  /* ---------------------------- 关联关系 ---------------------------- */

  async function resolveEndpointInput(input: AddRelationInput['from']): Promise<LoreRelationEndpoint | null> {
    if (!input || typeof input !== 'object') return null
    if (input.kind === 'node') {
      const docPath = normalizeRelPath(input.docPath)
      const doc = state.docsByPath[docPath]
      if (!doc) return null
      if (input.uid) {
        if (!getNode(docPath, input.uid)) return null
        const blockId = await ensureBlockIdImpl(docPath, input.uid)
        if (!blockId) return null
        return { kind: 'node', docPath, blockId }
      }
      if (input.blockId) {
        if (!isValidBlockId(input.blockId)) return null
        const index = state.indexes[docPath]
        const exists =
          index?.live.some((node) => node.blockId === input.blockId) ||
          collectBlockIds(doc.source.text).has(input.blockId)
        if (!exists) return null
        return { kind: 'node', docPath, blockId: input.blockId }
      }
      return null
    }
    if (input.kind === 'set') {
      const docPath = normalizeRelPath(input.docPath)
      if (!state.docsByPath[docPath]) return null
      return { kind: 'set', docPath }
    }
    if (input.kind === 'note') {
      const path = normalizeRelPath(input.path)
      if (!path || !/\.md$/i.test(path)) return null
      let exists = false
      try {
        exists = await adapter.exists(path)
      } catch {
        exists = false
      }
      if (!exists) return null
      noteExistsCache.set(path, true)
      return { kind: 'note', path }
    }
    return null
  }

  async function addRelationImpl(input: AddRelationInput): Promise<LoreRelation | null> {
    if (readOnly) return null
    if (!input || typeof input !== 'object') return null
    const from = await resolveEndpointInput(input.from)
    if (!from) return null
    const to = await resolveEndpointInput(input.to)
    if (!to) return null
    if (sameEndpoint(from, to)) return null
    const validation = validateRelationInput(
      {
        from,
        to,
        label: input.label,
        reverseLabel: input.reverseLabel,
        description: input.description,
      },
      state.meta.relations
    )
    if (!validation.ok) return null
    const histDoc = relationDocOf(from, to)
    if (histDoc && state.docsByPath[histDoc]) {
      checkpointDoc(histDoc, captureHistorySnapshot(histDoc), null)
    }
    const id = createRelationId(
      state.meta.relations.map((relation) => relation.id),
      random
    )
    const relation: LoreRelation = {
      id,
      from,
      to,
      label: validation.normalized.label,
      reverseLabel: validation.normalized.reverseLabel,
      description: validation.normalized.description,
      createdAt: now(),
    }
    state.meta.relations = [...state.meta.relations, relation]
    await persistData()
    syncLinkDerived()
    return clonePlain(relation)
  }

  async function removeRelationImpl(id: string): Promise<boolean> {
    if (readOnly) return false
    const relation = state.meta.relations.find((item) => item.id === id)
    if (!relation) return false
    const histDoc = relationDocOf(relation.from, relation.to)
    if (histDoc && state.docsByPath[histDoc]) {
      checkpointDoc(histDoc, captureHistorySnapshot(histDoc), null)
    }
    state.meta.relations = state.meta.relations.filter((item) => item.id !== id)
    await persistData()
    syncLinkDerived()
    return true
  }

  async function updateRelationImpl(id: string, patch: RelationPatch): Promise<boolean> {
    if (readOnly) return false
    const relation = state.meta.relations.find((item) => item.id === id)
    if (!relation) return false
    const merged = {
      label: patch?.label ?? relation.label,
      reverseLabel: patch?.reverseLabel ?? relation.reverseLabel ?? '',
      description: patch?.description ?? relation.description ?? '',
    }
    const validation = validateRelationInput(
      { from: relation.from, to: relation.to, ...merged },
      state.meta.relations,
      { ignoreId: id }
    )
    if (!validation.ok) return false
    const histDoc = relationDocOf(relation.from, relation.to)
    if (histDoc && state.docsByPath[histDoc]) {
      checkpointDoc(histDoc, captureHistorySnapshot(histDoc), null)
    }
    const updated: LoreRelation = {
      ...relation,
      label: validation.normalized.label,
      reverseLabel: validation.normalized.reverseLabel,
      description: validation.normalized.description,
    }
    state.meta.relations = state.meta.relations.map((item) => (item.id === id ? updated : item))
    await persistData()
    syncLinkDerived()
    return true
  }

  async function endpointExists(endpoint: LoreRelationEndpoint): Promise<boolean> {
    if (endpoint.kind === 'node') {
      const doc = state.docsByPath[endpoint.docPath]
      if (!doc) return false
      const index = state.indexes[endpoint.docPath]
      return !!index?.live.some((node) => node.blockId === endpoint.blockId)
    }
    if (endpoint.kind === 'set') return !!state.docsByPath[endpoint.docPath]
    try {
      const exists = await adapter.exists(endpoint.path)
      noteExistsCache.set(endpoint.path, exists)
      return exists
    } catch {
      return false
    }
  }

  async function cleanupOrphanDataImpl(): Promise<LoreCleanupResult> {
    if (readOnly) {
      return { removedRelations: 0, removedOrphanNodes: 0, removedOrphanRelations: 0, removedOrphanDocs: 0 }
    }
    const kept: LoreRelation[] = []
    let removedRelations = 0
    for (const relation of state.meta.relations) {
      const fromOk = await endpointExists(relation.from)
      const toOk = await endpointExists(relation.to)
      if (fromOk && toOk) kept.push(relation)
      else removedRelations += 1
    }
    state.meta.relations = kept
    const orphans = state.meta.orphans ?? { nodes: {}, relations: {}, docs: {} }
    const removedOrphanNodes = Object.keys(orphans.nodes ?? {}).length
    const removedOrphanRelations = Object.keys(orphans.relations ?? {}).length
    const removedOrphanDocs = Object.keys(orphans.docs ?? {}).length
    state.meta.orphans = { nodes: {}, relations: {}, docs: {} }
    await persistData()
    syncLinkDerived()
    syncPending()
    return { removedRelations, removedOrphanNodes, removedOrphanRelations, removedOrphanDocs }
  }

  /* ---------------------------- 查询 / 链接插入 ---------------------------- */

  function getNode(docPath: string, uid: string): LoreNode | null {
    const norm = normalizeRelPath(docPath)
    const index = state.indexes[norm]
    if (index) return index.byId.get(uid) ?? null
    return state.docsByPath[norm]?.nodes.find((node) => node.uid === uid) ?? null
  }

  async function insertLinkImpl(input: InsertLinkInput): Promise<boolean> {
    if (readOnly) return false
    if (!input || typeof input !== 'object') return false
    const sourceDocPath = normalizeRelPath(input.sourceDocPath)
    if (!state.docsByPath[sourceDocPath]) return false
    if (!getNode(sourceDocPath, input.sourceUid)) return false
    const target = input.target
    if (!target) return false
    let linkMarkdown = ''
    if (target.kind === 'node') {
      if (!state.docsByPath[target.docPath] || !getNode(target.docPath, target.uid)) return false
      const blockId = await ensureBlockIdImpl(target.docPath, target.uid)
      if (!blockId) return false
      const targetNode = getNode(target.docPath, target.uid)
      if (!targetNode) return false
      const alias =
        (input.alias ?? '').trim() ||
        truncateText(targetNode.text || targetNode.markdown || '', RELATION_TITLE_MAX_LENGTH) ||
        '未命名节点'
      linkMarkdown = buildBlockLink(sourceDocPath, target.docPath, blockId, { alias, shortest: false })
    } else if (target.kind === 'set') {
      const targetDoc = state.docsByPath[target.docPath]
      if (!targetDoc) return false
      const alias = (input.alias ?? '').trim() || targetDoc.title || targetDoc.basename || '未命名设定集'
      linkMarkdown = buildNoteLink(target.docPath, sourceDocPath, { alias, shortest: false })
    } else if (target.kind === 'note') {
      const path = normalizeRelPath(target.path)
      if (!path || !/\.md$/i.test(path)) return false
      let exists = false
      try {
        exists = await adapter.exists(path)
      } catch {
        exists = false
      }
      if (!exists) return false
      noteExistsCache.set(path, true)
      const alias = (input.alias ?? '').trim() || basenameOfDoc(path) || '未命名笔记'
      linkMarkdown = buildNoteLink(path, sourceDocPath, { alias, shortest: false })
    }
    if (!linkMarkdown) return false
    const node = getNode(sourceDocPath, input.sourceUid)
    if (!node) return false
    let nextMarkdown: string
    if (input.replaceRange) {
      const length = node.markdown.length
      const start = Math.max(0, Math.min(length, Math.floor(input.replaceRange.start)))
      const end = Math.max(start, Math.min(length, Math.floor(input.replaceRange.end)))
      nextMarkdown = node.markdown.slice(0, start) + linkMarkdown + node.markdown.slice(end)
    } else {
      nextMarkdown = node.markdown ? `${node.markdown} ${linkMarkdown}` : linkMarkdown
    }
    const ok = updateNodeMarkdownImpl(sourceDocPath, input.sourceUid, nextMarkdown, { group: null })
    if (!ok) return false
    await refreshLinksAsync()
    await persistData()
    return true
  }

  function rollbackCommittedChange(docPath: string, snapshot: LoreHistorySnapshot): void {
    const history = histories.get(docPath)
    if (history) {
      history.past.pop()
      syncHistoryFlags()
    }
    const doc = state.docsByPath[docPath]
    if (!doc) return
    doc.nodes = clonePlain(snapshot.nodes)
    state.indexes[docPath] = indexLoreTree(doc.nodes)
    ensureUidSeqAtLeast(docPath, doc.nodes)
    refreshDocStats(docPath)
    syncActiveContext()
    syncFoldedMaps()
    syncSearch()
    buildBacklinksNow()
    syncLinkDerived()
    queueDocWrite(docPath)
    syncPending()
  }

  async function createLinkedNodeImpl(
    input: CreateLinkedNodeInput
  ): Promise<{ uid: LoreNodeUid; blockId: string; linkMarkdown: string } | null> {
    if (readOnly) return null
    if (!input || typeof input !== 'object') return null
    const docPath = normalizeRelPath(input.sourceDocPath)
    const doc = state.docsByPath[docPath]
    if (!doc) return null
    const sourceNode = getNode(docPath, input.sourceUid)
    if (!sourceNode) return null
    if (sourceNode.blockType === 'image') return null
    const newText = typeof input.newText === 'string' ? input.newText : ''
    const candidate = cloneNodes(doc.nodes)
    const idx = indexLoreTree(candidate)
    const newNode = buildNewNode(docPath, { blockType: 'bullet', markdown: newText, heading: 0 })
    if (!newNode) return null
    if (input.parentUid !== undefined && input.parentUid !== null) {
      if (!idx.byId.has(input.parentUid)) return null
      appendChildNode(candidate, resolveLastChildTarget(idx, input.parentUid), newNode)
    } else {
      appendChildNode(candidate, resolveDocumentAppendParent(idx), newNode)
    }
    reindexAll(candidate)
    if (validateLoreTreeInvariants(candidate).length > 0) return null
    assignDepths(candidate)
    const snapshot = captureHistorySnapshot(docPath)
    const newUid = newNode.uid
    commitNodes(docPath, candidate, { group: null, snapshot })

    const blockId = await ensureBlockIdImpl(docPath, newUid)
    if (!blockId) {
      rollbackCommittedChange(docPath, snapshot)
      return null
    }
    const source = getNode(docPath, input.sourceUid)
    if (!source) {
      rollbackCommittedChange(docPath, snapshot)
      return null
    }
    const alias =
      (input.alias ?? '').trim() ||
      truncateText(newText.trim(), RELATION_TITLE_MAX_LENGTH) ||
      '未命名节点'
    const linkMarkdown = buildBlockLink(docPath, docPath, blockId, { alias, shortest: false })
    let nextMarkdown: string
    if (input.replaceRange) {
      const length = source.markdown.length
      const start = Math.max(0, Math.min(length, Math.floor(input.replaceRange.start)))
      const end = Math.max(start, Math.min(length, Math.floor(input.replaceRange.end)))
      nextMarkdown = source.markdown.slice(0, start) + linkMarkdown + source.markdown.slice(end)
    } else {
      nextMarkdown = source.markdown ? `${source.markdown} ${linkMarkdown}` : linkMarkdown
    }
    const normalized = normalizeNodeContentForUpdate(source.blockType, nextMarkdown, source.heading, source.rawLevel)
    if (!normalized) {
      rollbackCommittedChange(docPath, snapshot)
      return null
    }
    applyNormalizedContent(docPath, source, normalized)
    afterDocMutation(docPath, {})
    await refreshLinksAsync()
    return { uid: newUid, blockId, linkMarkdown }
  }

  async function openLinkImpl(
    raw: string,
    sourceDocPath: string,
    options?: { newLeaf?: boolean }
  ): Promise<boolean> {
    const links = parseWikilinks(typeof raw === 'string' ? raw : '')
    const link = links[0]
    if (!link) return false
    const source = normalizeRelPath(sourceDocPath)
    let targetDocPath: string | null = null
    if (link.linkpath) {
      try {
        const resolved = await adapter.resolveLink(link.linkpath, source)
        targetDocPath = resolved ? normalizeRelPath(resolved) : null
      } catch {
        targetDocPath = null
      }
    } else {
      targetDocPath = source
    }
    if (!targetDocPath) return false

    if (link.blockId) {
      const settingDoc = state.docsByPath[targetDocPath]
      if (settingDoc) {
        const index = state.indexes[targetDocPath]
        const node = index?.live.find((item) => item.blockId === link.blockId) ?? null
        if (!node) return false
        if (options?.newLeaf) {
          try {
            await adapter.openNote(targetDocPath, { newLeaf: true, subpath: `#^${link.blockId}` })
            return true
          } catch {
            return false
          }
        }
        openLocationImpl(
          { view: state.view, docPath: targetDocPath, blockId: link.blockId, weakKey: null, uid: node.uid },
          { recordHistory: true }
        )
        return true
      }
      let exists = false
      try {
        exists = await adapter.exists(targetDocPath)
      } catch {
        exists = false
      }
      if (!exists) return false
      try {
        await adapter.openNote(targetDocPath, { newLeaf: options?.newLeaf, subpath: `#^${link.blockId}` })
        return true
      } catch {
        return false
      }
    }

    if (state.docsByPath[targetDocPath]) {
      if (options?.newLeaf) {
        try {
          await adapter.openNote(targetDocPath, {
            newLeaf: true,
            subpath: link.subpath ? `#${link.subpath}` : undefined,
          })
          return true
        } catch {
          return false
        }
      }
      selectDocumentImpl(targetDocPath)
      return true
    }
    let exists = false
    try {
      exists = await adapter.exists(targetDocPath)
    } catch {
      exists = false
    }
    if (!exists) return false
    try {
      await adapter.openNote(targetDocPath, {
        newLeaf: options?.newLeaf,
        subpath: link.subpath ? `#${link.subpath}` : undefined,
      })
      return true
    } catch {
      return false
    }
  }

  async function openNoteImpl(
    path: string,
    options?: { newLeaf?: boolean; subpath?: string }
  ): Promise<boolean> {
    const norm = normalizeRelPath(path)
    if (!norm || !/\.md$/i.test(norm)) return false
    let exists = false
    try {
      exists = await adapter.exists(norm)
    } catch {
      exists = false
    }
    if (!exists) return false
    try {
      await adapter.openNote(norm, options)
      return true
    } catch {
      return false
    }
  }

  /* ---------------------------- Peek / 链接目标搜索 ---------------------------- */

  async function resolvePeekImpl(target: PeekTarget): Promise<LorePeekContent | null> {
    if (!target || typeof target !== 'object') return null
    if (target.kind === 'node' || target.kind === 'local-node') {
      const doc = state.docsByPath[target.docPath]
      const index = state.indexes[target.docPath]
      let node: LoreNode | null = null
      if (index) {
        node = target.kind === 'node' ? index.live.find((item) => item.blockId === target.blockId) ?? null : index.byId.get(target.uid) ?? null
      }
      if (!doc || !node) {
        return {
          target,
          title: target.kind === 'node' ? '失效节点' : '未找到节点',
          subtitle: target.docPath,
          kind: 'node',
          resolved: false,
          children: [],
          backlinkCount: 0,
          relationCount: 0,
        }
      }
      const children = (index?.children.get(node.uid) ?? []).slice(0, 8).map((child) => ({
        uid: child.uid,
        text: child.text || child.markdown || '(空)',
        hasChildren: (index?.children.get(child.uid)?.length ?? 0) > 0,
      }))
      const blockId = node.blockId
      return {
        target,
        title: node.text || node.markdown || '未命名节点',
        subtitle: doc.title || doc.basename,
        kind: 'node',
        resolved: true,
        node,
        doc,
        children,
        backlinkCount: blockId ? backlinksForNode(state.backlinks, target.docPath, blockId).length : 0,
        relationCount: blockId
          ? relationsOf(state.meta.relations, { kind: 'node', docPath: target.docPath, blockId }, endpointLookup).length
          : 0,
      }
    }
    if (target.kind === 'set') {
      const doc = state.docsByPath[target.docPath]
      if (!doc) {
        return {
          target,
          title: '失效设定集',
          subtitle: target.docPath,
          kind: 'set',
          resolved: false,
          children: [],
          backlinkCount: 0,
          relationCount: 0,
        }
      }
      const index = state.indexes[target.docPath]
      const children = (index?.roots ?? []).slice(0, 8).map((child) => ({
        uid: child.uid,
        text: child.text || child.markdown || '(空)',
        hasChildren: (index?.children.get(child.uid)?.length ?? 0) > 0,
      }))
      return {
        target,
        title: doc.title || doc.basename,
        subtitle: doc.docPath,
        kind: 'set',
        resolved: true,
        doc,
        children,
        backlinkCount: backlinksForNote(state.backlinks, doc.docPath).length,
        relationCount: relationsOf(state.meta.relations, { kind: 'set', docPath: doc.docPath }, endpointLookup).length,
      }
    }
    if (target.kind === 'note') {
      let exists = false
      let bodyLines: string[] = []
      try {
        exists = await adapter.exists(target.path)
        if (exists) {
          const text = await adapter.read(target.path)
          bodyLines = text
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .slice(0, 12)
        }
      } catch {
        exists = false
      }
      noteExistsCache.set(target.path, exists)
      return {
        target,
        title: exists ? basenameOfDoc(target.path) : '笔记不存在',
        subtitle: target.path,
        kind: 'note',
        resolved: exists,
        bodyLines,
        children: [],
        backlinkCount: backlinksForNote(state.backlinks, target.path).length,
        relationCount: relationsOf(state.meta.relations, { kind: 'note', path: target.path }, endpointLookup).length,
      }
    }
    return null
  }

  async function searchLinkTargetsImpl(
    query: string,
    opts?: { limit?: number }
  ): Promise<LoreLinkTargetCandidate[]> {
    const limit = opts?.limit && opts.limit > 0 ? Math.floor(opts.limit) : 50
    const raw = String(query ?? '').trim().toLowerCase()
    const tokens = raw ? raw.split(/\s+/).filter(Boolean) : []
    const scoreOf = (text: string): number => {
      if (tokens.length === 0) return 0.1
      const lower = text.toLowerCase()
      let score = 0
      for (const token of tokens) {
        if (!lower.includes(token)) return 0
        score += 1
      }
      return score
    }
    type Scored = LoreLinkTargetCandidate & { _score: number }
    const scored: Scored[] = []

    for (const doc of state.docs) {
      const index = state.indexes[doc.docPath]
      for (const node of doc.nodes) {
        const text = node.text || node.markdown || ''
        const score = scoreOf(`${text} ${doc.title} ${(node.tags ?? []).join(' ')}`)
        if (tokens.length > 0 && score <= 0) continue
        const ancestors = index
          ? lorePath(index, node.uid)
              .slice(0, -1)
              .map((item) => item.text || item.markdown)
              .filter(Boolean)
              .join(' › ')
          : ''
        const titleBoost = tokens.length > 0 && text.toLowerCase().includes(tokens[0]) ? 0.5 : 0
        const total = score + titleBoost
        scored.push({
          kind: 'node',
          title: truncateText(text || '(空节点)', 60),
          subtitle: [doc.title || doc.basename, ancestors].filter(Boolean).join(' › '),
          docPath: doc.docPath,
          uid: node.uid,
          blockId: node.blockId,
          icon: 'tag',
          score: total,
          _score: total,
        })
      }
    }
    for (const doc of state.docs) {
      const score = scoreOf(`${doc.title} ${doc.basename} ${doc.docPath}`)
      if (tokens.length > 0 && score <= 0) continue
      scored.push({
        kind: 'set',
        title: doc.title || doc.basename,
        subtitle: doc.docPath,
        docPath: doc.docPath,
        icon: 'container',
        score,
        _score: score,
      })
    }
    let notes = allNotesCache
    if (!notes) {
      try {
        notes = await adapter.listMarkdown('', { recursive: true })
        allNotesCache = notes
      } catch {
        notes = []
      }
    }
    const folder = normalizeRelPath(state.settings.settingsFolder)
    for (const file of notes) {
      const path = normalizeRelPath(file.path)
      if (!path || !path.toLowerCase().endsWith('.md')) continue
      if (folder && isSettingNotePath(path, folder)) continue
      const score = scoreOf(`${file.basename} ${path}`)
      if (tokens.length > 0 && score <= 0) continue
      scored.push({
        kind: 'note',
        title: file.basename,
        subtitle: path,
        docPath: '',
        path,
        icon: 'file-text',
        score,
        _score: score,
      })
    }
    scored.sort((a, b) => b._score - a._score || a.title.localeCompare(b.title))
    return scored.slice(0, limit).map((item) => {
      const { _score: _ignored, ...candidate } = item
      void _ignored
      return candidate
    })
  }

  /* ---------------------------- 新建文档 / 标题模式转换 ---------------------------- */

  async function createDocumentImpl(title: string, opts?: { folder?: string }): Promise<string | null> {
    if (readOnly) return null
    const settings = state.settings
    const safeTitle = sanitizeDocumentTitle(title ?? '')
    let docPath = resolveDocumentCreatePath(settings.settingsFolder, opts?.folder, title ?? '')
    if (!docPath) return null
    try {
      if (await adapter.exists(docPath)) {
        const dir = dirnameOf(docPath)
        const base = basenameOfDoc(docPath)
        let found: string | null = null
        for (let index = 2; index <= 999; index += 1) {
          const candidate = `${dir ? `${dir}/` : ''}${base} ${index}.md`
          if (!(await adapter.exists(candidate))) {
            found = candidate
            break
          }
        }
        if (!found) return null
        docPath = found
      }
    } catch {
      return null
    }
    if (!isSettingNotePath(docPath, settings.settingsFolder)) return null
    const content = `# ${safeTitle}\n`
    creatingDocs.add(docPath)
    try {
      await adapter.create(docPath, content)
    } catch {
      creatingDocs.delete(docPath)
      return null
    }
    creatingDocs.delete(docPath)
    if (!state.meta.docs) state.meta.docs = {}
    state.meta.docs[docPath] = { titleMode: 'none' }
    if (!state.docsByPath[docPath]) {
      let stat: VaultFileStat | null = null
      try {
        stat = await adapter.stat(docPath)
      } catch {
        stat = null
      }
      const parsed = parseDocument(docPath, content, stat)
      registerDoc(parsed.doc, { replace: false, resetHistory: true })
    }
    allNotesCache = null
    rebuildWarnings()
    syncFoldedMaps()
    syncSearch()
    await refreshLinksAsync()
    selectDocumentImpl(docPath)
    markDataDirty()
    syncPending()
    return docPath
  }

  function endpointIsNode(endpoint: LoreRelationEndpoint, docPath: string, blockId: string): boolean {
    return endpoint.kind === 'node' && endpoint.docPath === docPath && endpoint.blockId === blockId
  }

  async function setDocumentTitleModeImpl(docPath: string, mode: LoreTitleMode): Promise<boolean> {
    if (readOnly) return false
    const norm = normalizeRelPath(docPath)
    const doc = state.docsByPath[norm]
    if (!doc) return false
    if (mode !== 'lone-h1' && mode !== 'none') return false
    const current = state.meta.docs?.[norm]?.titleMode ?? 'none'
    if (current === mode) return true

    const existingUidSet = new Set((state.indexes[norm]?.live ?? doc.nodes).map((node) => node.uid))
    const existingBlockIds = new Set(
      (state.indexes[norm]?.live ?? doc.nodes)
        .map((node) => node.blockId)
        .filter((id): id is string => !!id)
    )
    let candidate: LoreNode[]
    let nextTitleLine: string | null
    let nextTitle: string
    let nextTitleSource: 'h1' | 'filename'

    if (mode === 'none') {
      if (!doc.titleLine) return false
      const match = doc.titleLine.match(/^(#{1,6})\s+(.*)$/)
      if (!match) return false
      const rawLevel = Math.max(1, Math.min(6, match[1].length))
      const extracted = extractBlockId(match[2])
      const markdown = extracted.inline.trim()
      if (!markdown) return false
      const blockId = extracted.blockId && !existingBlockIds.has(extracted.blockId) ? extracted.blockId : null
      let uid = blockId ? `b:${blockId}` : ''
      if (!uid || existingUidSet.has(uid)) uid = nextUid(norm)
      const meta = blockId ? state.meta.nodes[nodeMetaKey(norm, blockId)] : undefined
      const headingNode: LoreNode = {
        uid,
        blockId,
        docPath: norm,
        parentId: null,
        sortOrder: 0,
        depth: 0,
        blockType: 'heading',
        markdown,
        text: inlineMarkdownToText(markdown),
        html: renderInlineMarkdown(markdown, inlineOptionsFor(norm)),
        heading: Math.min(3, rawLevel) as LoreHeadingLevel,
        rawLevel,
        images: extractImageRefs(markdown),
        tags: meta?.tags ? [...meta.tags] : [],
        kind: meta?.kind ?? null,
        source: { lineStart: 0, lineEnd: 1, rawLines: [doc.titleLine], blankBefore: 0, dirty: false },
      }
      const base = cloneNodes(doc.nodes)
      const roots = sortedChildrenOf(base, null)
      for (const root of roots) root.parentId = uid
      candidate = [headingNode, ...base]
      reindexAll(candidate)
      const violations = validateLoreTreeInvariants(candidate)
      if (violations.length > 0) return false
      assignDepths(candidate)
      nextTitleLine = null
      nextTitle = doc.basename
      nextTitleSource = 'filename'
    } else {
      if (doc.titleLine !== null) return false
      const roots = sortedChildrenOf(doc.nodes, null)
      const first = roots[0]
      if (!first) return false
      if (first.blockType !== 'heading' || first.rawLevel !== 1 || first.blockId !== null ||
          !first.markdown || first.annotation) return false
      if (first.blockId) {
        if (state.meta.nodes[nodeMetaKey(norm, first.blockId)]) return false
        if (
          state.meta.relations.some(
            (relation) =>
              endpointIsNode(relation.from, norm, first.blockId as string) ||
              endpointIsNode(relation.to, norm, first.blockId as string)
          )
        ) {
          return false
        }
      }
      const titleLine =
        !first.source.dirty && first.source.rawLines.length > 0
          ? first.source.rawLines[0]
          : `# ${first.markdown}`
      const base = cloneNodes(doc.nodes)
      const children = sortedChildrenOf(base, first.uid)
      const rootList = roots.filter((node) => node.uid !== first.uid).map((node) => node.uid)
      const firstPos = roots.findIndex((node) => node.uid === first.uid)
      const newRoots = [
        ...rootList.slice(0, firstPos),
        ...children.map((child) => child.uid),
        ...rootList.slice(firstPos),
      ]
      const newRootSet = new Set(newRoots)
      candidate = base.filter((node) => node.uid !== first.uid)
      for (const node of candidate) {
        if (newRootSet.has(node.uid)) {
          node.parentId = null
          node.sortOrder = newRoots.indexOf(node.uid) * 1000
        }
      }
      reindexAll(candidate)
      // 非根节点按原 sortOrder 保持相对顺序（reindexAll 已按 sortOrder 重排）
      const violations = validateLoreTreeInvariants(candidate)
      if (violations.length > 0) return false
      assignDepths(candidate)
      nextTitleLine = titleLine
      nextTitle = first.text || first.markdown || basenameOfDoc(norm)
      nextTitleSource = 'h1'
    }

    doc.nodes = candidate
    doc.titleLine = nextTitleLine
    doc.title = nextTitle
    doc.titleSource = nextTitleSource
    if (!state.meta.docs) state.meta.docs = {}
    state.meta.docs[norm] = { titleMode: mode }
    histories.set(norm, createLoreHistory())
    state.indexes[norm] = indexLoreTree(candidate)
    ensureUidSeqAtLeast(norm, candidate)
    hydrateNodesMeta(norm, candidate)
    refreshDocStats(norm)
    if (state.activeDocPath === norm) {
      if (!state.activeUid || !state.indexes[norm].byId.has(state.activeUid)) {
        state.activeUid = state.indexes[norm].roots[0]?.uid ?? null
      }
      syncActiveContext()
      syncActiveUi()
    } else {
      syncActiveContext()
    }
    pruneFoldedKeys(norm)
    syncFoldedMaps()
    syncHistoryFlags()
    syncSearch()
    buildBacklinksNow()
    syncLinkDerived()
    queueDocWrite(norm)
    markDataDirty()
    syncPending()
    return true
  }

  /* ---------------------------- 图片导入 ---------------------------- */

  function clampRelFolder(input: string): string | null {
    const value = String(input ?? '').trim().replace(/\\/g, '/')
    if (!value) return ''
    if (/^[A-Za-z]:/.test(value) || value.startsWith('/')) return null
    const parts: string[] = []
    for (const segment of value.split('/')) {
      if (!segment || segment === '.') continue
      if (segment === '..') {
        if (parts.length > 0) parts.pop()
        continue
      }
      parts.push(segment)
    }
    return parts.join('/')
  }

  function joinVaultPath(a: string, b: string): string {
    return [normalizeRelPath(a), normalizeRelPath(b)].filter(Boolean).join('/')
  }

  function resolveAttachmentFolder(docPath: string): string {
    const settings = state.settings
    const folder = normalizeRelPath(settings.settingsFolder)
    const fallback = folder
      ? `${folder}/${DEFAULT_ATTACHMENT_SUBFOLDER}`
      : DEFAULT_ATTACHMENT_SUBFOLDER
    if (settings.attachmentFolder) {
      const normalized = clampRelFolder(settings.attachmentFolder)
      if (normalized) return normalized
    }
    let vaultSetting: string | null = null
    try {
      vaultSetting = adapter.getAttachmentFolder()
    } catch {
      vaultSetting = null
    }
    if (!vaultSetting) return fallback
    const raw = vaultSetting.replace(/\\/g, '/').trim()
    if (!raw) return fallback
    const noteDir = dirnameOf(docPath)
    if (raw === './' || raw === '.') return noteDir
    if (raw.startsWith('./')) {
      const normalized = clampRelFolder(`${noteDir}/${raw.slice(2)}`)
      if (normalized === null) return fallback
      return normalized || noteDir
    }
    const normalized = clampRelFolder(raw)
    return normalized === null ? fallback : normalized || fallback
  }

  async function importImageImpl(
    docPath: string,
    uid: string,
    input: ImageImportInput
  ): Promise<ImageImportResult | null> {
    if (readOnly) return null
    const norm = normalizeRelPath(docPath)
    const doc = state.docsByPath[norm]
    if (!doc) return null
    const node = getNode(norm, uid)
    if (!node) return null
    if (!input || !(input.data instanceof Uint8Array) || input.data.byteLength === 0) return null
    if (input.data.byteLength > state.settings.maxImageBytes) return null
    if (input.mime && !input.mime.toLowerCase().startsWith('image/')) return null
    if (!isImageFileName(input.fileName)) return null
    let fileName = sanitizeAttachmentName(input.fileName)
    if (!isImageFileName(fileName)) return null
    const folder = resolveAttachmentFolder(norm)
    let path = joinVaultPath(folder, fileName)
    let seq = 1
    while (await adapter.exists(path)) {
      if (seq > 999) return null
      const dot = fileName.lastIndexOf('.')
      const stem = dot > 0 ? fileName.slice(0, dot) : fileName
      const ext = dot > 0 ? fileName.slice(dot) : ''
      fileName = `${stem}-${seq}${ext}`
      path = joinVaultPath(folder, fileName)
      seq += 1
    }
    const width =
      typeof input.width === 'number' && Number.isFinite(input.width) && input.width > 0
        ? Math.round(input.width)
        : null
    const embed = `![[${fileName}${width ? `|${width}` : ''}]]`
    const newMarkdown = node.markdown ? `${node.markdown} ${embed}` : embed
    const normalized = normalizeNodeContentForUpdate(node.blockType, newMarkdown, node.heading, node.rawLevel)
    if (!normalized) return null
    if (folder) {
      try {
        if (!(await adapter.exists(folder))) await adapter.mkdir(folder)
      } catch {
        return null
      }
    }
    const bytes = input.data
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    try {
      await adapter.createBinary(path, buffer)
    } catch {
      return null
    }
    try {
      embedCache.set(`${norm}|${fileName}`, adapter.getResourcePath(path))
      const snapshot = captureHistorySnapshot(norm)
      checkpointDoc(norm, snapshot, null)
      const fresh = getNode(norm, uid)
      if (!fresh) {
        await adapter.delete(path).catch(() => undefined)
        embedCache.delete(`${norm}|${fileName}`)
        return null
      }
      applyNormalizedContent(norm, fresh, normalized)
      afterDocMutation(norm, {})
      syncLinkDerived()
      return { path, fileName, embed }
    } catch (error) {
      await adapter.delete(path).catch(() => undefined)
      embedCache.delete(`${norm}|${fileName}`)
      state.saveError = `插入图片失败：${errorMessage(error)}`
      return null
    }
  }

  /* ---------------------------- 导航（同步） ---------------------------- */

  function locationFromCurrent(): LoreNavigationLocation {
    const docPath = state.activeDocPath
    const node = state.activeNode
    let weakKey: string | null = null
    if (node && docPath && !node.blockId) {
      const key = uiKeyOfUid(docPath, node.uid)
      if (key && key.startsWith('w:')) weakKey = key
    }
    return { view: state.view, docPath, blockId: node?.blockId ?? null, weakKey }
  }

  function sameLocation(a: LoreNavigationLocation, b: LoreNavigationLocation): boolean {
    return (
      a.view === b.view &&
      a.docPath === b.docPath &&
      (a.blockId ?? null) === (b.blockId ?? null) &&
      (a.weakKey ?? null) === (b.weakKey ?? null)
    )
  }

  function pushNavHistory(
    stack: LoreNavigationLocation[],
    location: LoreNavigationLocation
  ): void {
    stack.push({
      view: location.view,
      docPath: location.docPath,
      blockId: location.blockId,
      weakKey: location.weakKey,
    })
    while (stack.length > NAV_HISTORY_LIMIT) stack.shift()
  }

  function resolveUidInDoc(
    docPath: string,
    opts: { uid?: string | null; blockId?: string | null; weakKey?: string | null; fallbackRoot?: boolean }
  ): string | null {
    const index = state.indexes[docPath]
    if (!index) return null
    if (opts.uid && index.byId.has(opts.uid)) return opts.uid
    if (opts.blockId) {
      const node = index.live.find((item) => item.blockId === opts.blockId)
      if (node) return node.uid
    }
    if (opts.weakKey) {
      const node = findNodeByUiKey(index, opts.weakKey)
      if (node) return node.uid
    }
    return opts.fallbackRoot ? index.roots[0]?.uid ?? null : null
  }

  function applyNavLocation(location: LoreNavigationLocation): void {
    if (location.docPath !== null && state.docsByPath[location.docPath]) {
      state.activeDocPath = location.docPath
      state.ui.activeDocPath = location.docPath
      state.activeUid = resolveUidInDoc(location.docPath, {
        blockId: location.blockId,
        weakKey: location.weakKey,
        fallbackRoot: true,
      })
    } else if (location.docPath === null) {
      state.activeDocPath = null
      state.activeUid = null
      state.ui.activeDocPath = null
      state.ui.activeBlockId = null
      state.ui.activeWeakKey = null
    } else {
      const next = state.docs[0]?.docPath ?? null
      state.activeDocPath = next
      state.ui.activeDocPath = next
      state.activeUid = next ? state.indexes[next]?.roots[0]?.uid ?? null : null
    }
    if (location.view === 'write' || location.view === 'map' || location.view === 'orbit') {
      state.view = location.view
      state.ui.view = location.view
    }
    syncActiveContext()
    syncActiveUi()
    syncFoldedMaps()
    syncHistoryFlags()
    syncLinkDerived()
    state.revealTick += 1
    markDataDirty()
  }

  function applySearchQuery(query: string): void {
    const value = typeof query === 'string' ? query : ''
    state.searchQuery = value
    state.ui.query = value
    state.searchResult = searchLoreDocuments(state.docs, state.indexes, value)
  }

  function selectDocumentImpl(docPath: string | null, options?: LoreSelectDocumentOptions): void {
    if (docPath !== state.activeDocPath && !canNavigate()) return
    if (docPath === null) {
      state.activeDocPath = null
      state.activeUid = null
      state.ui.activeDocPath = null
      state.ui.activeBlockId = null
      state.ui.activeWeakKey = null
      if (options?.view) setViewImpl(options.view)
      if (options?.keepSearch === false) applySearchQuery('')
      syncActiveContext()
      syncFoldedMaps()
      syncHistoryFlags()
      syncLinkDerived()
      markDataDirty()
      return
    }
    const norm = normalizeRelPath(docPath)
    const doc = state.docsByPath[norm]
    if (!doc) return
    if (options?.view) setViewImpl(options.view)
    let newUid: string | null = null
    // uid 仅文档内唯一（n1、n2… 每篇文档都从 n1 重新编号）：只有切到同一文档时才保留 activeUid，
    // 跨文档必须回退到该文档记录的位置（anchorBlockId），否则会误选同序号的无关节点的。
    if (state.activeDocPath === norm && state.activeUid && state.indexes[norm]?.byId.has(state.activeUid)) {
      newUid = state.activeUid
    }
    if (!newUid) {
      const anchor = state.ui.positions[norm]?.anchorBlockId ?? null
      if (anchor) newUid = resolveUidInDoc(norm, { blockId: anchor })
    }
    state.activeDocPath = norm
    state.activeUid = newUid
    state.ui.activeDocPath = norm
    if (options?.keepSearch === false) applySearchQuery('')
    syncActiveContext()
    syncActiveUi()
    syncFoldedMaps()
    syncHistoryFlags()
    syncLinkDerived()
    markDataDirty()
  }

  function selectNodeImpl(
    docPath: string,
    uid: string | null,
    options?: LoreSelectNodeOptions
  ): void {
    const norm = normalizeRelPath(docPath)
    const doc = state.docsByPath[norm]
    if (!doc) return
    const before = options?.recordHistory === false ? null : locationFromCurrent()
    const switched = state.activeDocPath !== norm
    if ((switched || uid !== state.activeUid || (options?.switchView && options.switchView !== state.view)) && !canNavigate()) return
    if (state.activeDocPath !== norm) {
      state.activeDocPath = norm
      state.ui.activeDocPath = norm
      state.activeUid = null
      syncActiveContext()
    }
    const index = state.indexes[norm]
    let validUid: string | null = null
    if (uid !== null) validUid = index?.byId.has(uid) ? uid : null
    state.activeUid = validUid
    if (
      (options?.switchView === 'write' || options?.switchView === 'map' || options?.switchView === 'orbit') &&
      options.switchView !== state.view
    ) {
      state.view = options.switchView
      state.ui.view = options.switchView
    }
    syncActiveContext()
    syncActiveUi()
    if (switched) {
      syncFoldedMaps()
      syncHistoryFlags()
    }
    syncLinkDerived()
    if (before && !sameLocation(before, locationFromCurrent())) {
      pushNavHistory(state.ui.historyBack, before)
      state.ui.historyForward = []
    }
    if (options?.reveal !== false) state.revealTick += 1
    markDataDirty()
  }

  function openLocationImpl(location: LoreLocation, options?: LoreOpenLocationOptions): void {
    if (!location || typeof location !== 'object') return
    if (!canNavigate()) return
    const before = locationFromCurrent()
    const docPath = location.docPath ? normalizeRelPath(location.docPath) : null
    if (docPath !== null && !state.docsByPath[docPath]) return
    const view: LoreViewMode =
      location.view === 'write' || location.view === 'map' || location.view === 'orbit' ? location.view : state.view
    if (docPath === null) {
      state.view = view
      state.ui.view = view
      state.activeDocPath = null
      state.activeUid = null
      state.ui.activeDocPath = null
      state.ui.activeBlockId = null
      state.ui.activeWeakKey = null
    } else {
      state.activeDocPath = docPath
      state.ui.activeDocPath = docPath
      state.activeUid = resolveUidInDoc(docPath, {
        uid: location.uid ?? null,
        blockId: location.blockId ?? null,
        weakKey: location.weakKey ?? null,
        fallbackRoot: false,
      })
      state.view = view
      state.ui.view = view
    }
    syncActiveContext()
    syncActiveUi()
    syncFoldedMaps()
    syncHistoryFlags()
    syncLinkDerived()
    const after = locationFromCurrent()
    if (options?.recordHistory !== false && !sameLocation(before, after)) {
      pushNavHistory(state.ui.historyBack, before)
      state.ui.historyForward = []
    }
    state.revealTick += 1
    markDataDirty()
  }

  function goBackImpl(): void {
    if (!canNavigate()) return
    const previous = state.ui.historyBack.pop()
    if (!previous) return
    const current = locationFromCurrent()
    pushNavHistory(state.ui.historyForward, current)
    applyNavLocation(previous)
  }

  function goForwardImpl(): void {
    if (!canNavigate()) return
    const next = state.ui.historyForward.pop()
    if (!next) return
    const current = locationFromCurrent()
    pushNavHistory(state.ui.historyBack, current)
    applyNavLocation(next)
  }

  function setViewImpl(view: LoreViewMode): void {
    if (view !== 'write' && view !== 'map' && view !== 'orbit') return
    if (state.view === view && state.ui.view === view) return
    if (!canNavigate()) return
    const current = locationFromCurrent()
    pushNavHistory(state.ui.historyBack, current)
    state.ui.historyForward = []
    state.view = view
    state.ui.view = view
    markDataDirty()
  }

  function setScopeImpl(scope: 'all' | 'set'): void {
    if (scope !== 'all' && scope !== 'set') return
    state.ui.scope = scope
    state.scope = scope
    markDataDirty()
  }

  function setNavFocusImpl(docPath: string, uid: string | null): void {
    if (uid === null) {
      state.navFocus = null
      return
    }
    const norm = normalizeRelPath(docPath)
    if (!state.indexes[norm]?.byId.has(uid)) {
      state.navFocus = null
      return
    }
    state.navFocus = { docPath: norm, uid }
  }

  function collapseNavUnrelatedImpl(docPath?: string): void {
    const targetDoc = docPath ? normalizeRelPath(docPath) : state.activeDocPath
    if (!targetDoc) return
    const index = state.indexes[targetDoc]
    if (!index || !state.docsByPath[targetDoc]) return
    const keyToUid = uiKeys(index).uid
    const prefix = `${targetDoc}#`
    const currentFoldIds: string[] = []
    for (const key of state.ui.navFold) {
      if (!key.startsWith(prefix)) continue
      const uid = keyToUid.get(key.slice(prefix.length))
      if (uid) currentFoldIds.push(uid)
    }
    const activePathIds =
      targetDoc === state.activeDocPath && state.activeUid
        ? lorePathIds(index, state.activeUid)
        : []
    const result = loreNavCollapseIds(
      index.live,
      (uid) => index.children.get(uid) ?? [],
      activePathIds,
      currentFoldIds,
      { pinOpenIds: [] }
    )
    const keyByUid = uiKeys(index).key
    const next = state.ui.navFold.filter((key) => !key.startsWith(prefix))
    for (const uid of result) {
      const key = keyByUid.get(uid)
      if (key) next.push(`${prefix}${key}`)
    }
    state.ui.navFold = [...new Set(next)]
    syncNavFold()
    markDataDirty()
  }

  function setSearchQueryImpl(query: string): void {
    applySearchQuery(query)
    markDataDirty()
  }

  function clearSearchImpl(): void {
    applySearchQuery('')
    markDataDirty()
  }

  /* ---------------------------- 折叠（大纲 / 导图） ---------------------------- */

  function setFoldImpl(docPath: string, uid: string, folded: boolean): void {
    const norm = normalizeRelPath(docPath)
    const index = state.indexes[norm]
    if (!index || !index.byId.has(uid)) return
    const key = uiKeyOfUid(norm, uid)
    if (!key) return
    const list = state.ui.folded[norm] ? [...state.ui.folded[norm]] : []
    const pos = list.indexOf(key)
    if (folded) {
      if (pos < 0) list.push(key)
    } else if (pos >= 0) {
      list.splice(pos, 1)
    }
    state.ui.folded[norm] = list
    syncFoldedMaps()
    markDataDirty()
  }

  function toggleFoldImpl(docPath: string, uid: string): void {
    const norm = normalizeRelPath(docPath)
    const index = state.indexes[norm]
    if (!index || !index.byId.has(uid)) return
    const folded = state.foldedByDoc[norm]?.has(uid) === true
    setFoldImpl(norm, uid, !folded)
  }

  function foldRootAndChildren(norm: string): { rootUids: string[]; childrenOf: (uid: string) => string[] } | null {
    const index = state.indexes[norm]
    if (!index) return null
    return {
      rootUids: index.roots.map((root) => root.uid),
      childrenOf: (uid: string) => (index.children.get(uid) ?? []).map((child) => child.uid),
    }
  }

  function foldKeys(norm: string, uids: Iterable<string>): string[] {
    const index = state.indexes[norm]
    if (!index) return []
    const keyByUid = uiKeys(index).key
    const keys: string[] = []
    for (const uid of uids) {
      const key = keyByUid.get(uid)
      if (key) keys.push(key)
    }
    return [...new Set(keys)]
  }

  function setFoldedUidsToUiKeys(norm: string, uids: Iterable<string>): void {
    state.ui.folded[norm] = foldKeys(norm, uids)
    syncFoldedMaps()
    markDataDirty()
  }

  function foldAllImpl(docPath: string): void {
    const norm = normalizeRelPath(docPath)
    const helper = foldRootAndChildren(norm)
    if (!helper) return
    setFoldedUidsToUiKeys(norm, loreFoldedIdsForLevel(helper.rootUids, helper.childrenOf, 1))
  }

  function unfoldAllImpl(docPath: string): void {
    const norm = normalizeRelPath(docPath)
    if (!state.docsByPath[norm]) return
    state.ui.folded[norm] = []
    syncFoldedMaps()
    markDataDirty()
  }

  function foldToLevelImpl(docPath: string, level: number): void {
    const norm = normalizeRelPath(docPath)
    if (!state.docsByPath[norm]) return
    if (level === Infinity || !Number.isFinite(level)) {
      unfoldAllImpl(norm)
      return
    }
    const helper = foldRootAndChildren(norm)
    if (!helper) return
    setFoldedUidsToUiKeys(norm, loreFoldedIdsForLevel(helper.rootUids, helper.childrenOf, Math.max(0, Math.floor(level))))
  }

  /* ---------------------------- 导航树折叠（ui.navFold） ---------------------------- */

  function setNavDocFoldImpl(docPath: string, folded: boolean): void {
    const norm = normalizeRelPath(docPath)
    if (!norm) return
    const set = new Set(state.ui.navFold)
    if (folded) set.add(norm)
    else set.delete(norm)
    state.ui.navFold = [...set]
    syncNavFold()
    markDataDirty()
  }

  function toggleNavDocFoldImpl(docPath: string): void {
    const norm = normalizeRelPath(docPath)
    if (!norm) return
    setNavDocFoldImpl(norm, !state.navFoldKeys.has(norm))
  }

  function setNavNodeFoldImpl(docPath: string, uid: string, folded: boolean): void {
    const norm = normalizeRelPath(docPath)
    const index = state.indexes[norm]
    if (!index || !index.byId.has(uid)) return
    const uiKey = uiKeyOfUid(norm, uid)
    if (!uiKey) return
    const key = `${norm}#${uiKey}`
    const set = new Set(state.ui.navFold)
    if (folded) set.add(key)
    else set.delete(key)
    state.ui.navFold = [...set]
    syncNavFold()
    markDataDirty()
  }

  function toggleNavNodeFoldImpl(docPath: string, uid: string): void {
    const norm = normalizeRelPath(docPath)
    const index = state.indexes[norm]
    if (!index || !index.byId.has(uid)) return
    const uiKey = uiKeyOfUid(norm, uid)
    if (!uiKey) return
    setNavNodeFoldImpl(norm, uid, !state.navFoldKeys.has(`${norm}#${uiKey}`))
  }

  function clearNavFoldImpl(docPath?: string): void {
    if (!docPath) {
      state.ui.navFold = []
    } else {
      const norm = normalizeRelPath(docPath)
      state.ui.navFold = state.ui.navFold.filter(
        (key) => key !== norm && !key.startsWith(`${norm}#`)
      )
    }
    syncNavFold()
    markDataDirty()
  }

  /* ---------------------------- 撤销 / 重做 ---------------------------- */

  function applyHistorySnapshot(docPath: string, snapshot: LoreHistorySnapshot): boolean {
    const doc = state.docsByPath[docPath]
    if (!doc) return false
    const restored: LoreNode[] = clonePlain(snapshot.nodes).map((node) => ({
      ...node,
      docPath,
      tags: Array.isArray(node.tags) ? [...node.tags] : [],
      images: Array.isArray(node.images) ? node.images : [],
      source: {
        lineStart: -1,
        lineEnd: -1,
        rawLines: Array.isArray(node.source?.rawLines) ? [...node.source.rawLines] : [],
        blankBefore: node.source?.blankBefore ?? 0,
        dirty: true,
      },
    }))
    if (validateLoreTreeInvariants(restored).length > 0) return false
    doc.nodes = restored

    const nextNodes: Record<string, LoreNodeMeta> = {}
    for (const [key, value] of Object.entries(state.meta.nodes)) {
      if (!key.startsWith(`${docPath}#`)) nextNodes[key] = value
    }
    for (const [key, value] of Object.entries(snapshot.meta.nodes)) {
      nextNodes[key] = clonePlain(value)
    }
    state.meta.nodes = nextNodes
    const keptRelations = state.meta.relations.filter((relation) => !relationTouchesDoc(relation, docPath))
    const restoredRelations = snapshot.meta.relations
      .filter((relation) => relationTouchesDoc(relation, docPath))
      .map((relation) => clonePlain(relation))
    const restoredIds = new Set(restoredRelations.map((relation) => relation.id))
    state.meta.relations = [
      ...keptRelations.filter((relation) => !restoredIds.has(relation.id)),
      ...restoredRelations,
    ]

    hydrateNodesMeta(docPath, restored)
    if (state.activeDocPath === docPath) state.historyTick++
    state.indexes[docPath] = indexLoreTree(restored)
    ensureUidSeqAtLeast(docPath, restored)
    refreshDocStats(docPath)
    if (state.activeDocPath === docPath) {
      const index = state.indexes[docPath]
      let uid: string | null = null
      if (snapshot.activeUid && index.byId.has(snapshot.activeUid)) uid = snapshot.activeUid
      if (!uid) {
        const picked = snapshot.selectedUids.find((item) => index.byId.has(item))
        if (picked) uid = picked
      }
      if (!uid) uid = index.roots[0]?.uid ?? null
      state.activeUid = uid
      syncActiveContext()
      syncActiveUi()
    } else {
      syncActiveContext()
    }
    pruneFoldedKeys(docPath)
    syncFoldedMaps()
    syncHistoryFlags()
    syncSearch()
    buildBacklinksNow()
    syncLinkDerived()
    if (!disposed) void refreshLinksAsync().catch(() => undefined)
    queueDocWrite(docPath)
    syncPending()
    return true
  }

  async function undoImpl(docPath?: string): Promise<boolean> {
    if (readOnly) return false
    const targetDoc = docPath ? normalizeRelPath(docPath) : state.activeDocPath
    if (!targetDoc || !state.docsByPath[targetDoc]) return false
    const history = histories.get(targetDoc)
    if (!history) {
      syncHistoryFlags()
      return false
    }
    const current = captureHistorySnapshot(targetDoc)
    const snapshot = stepLoreHistory(history, current, 'undo')
    if (!snapshot) {
      syncHistoryFlags()
      return false
    }
    revisions.set(history, ++historySequence)
    if (!applyHistorySnapshot(targetDoc, snapshot)) {
      history.future.pop()
      history.past.push(current)
      syncHistoryFlags()
      return false
    }
    await persistData()
    return true
  }

  async function redoImpl(docPath?: string): Promise<boolean> {
    if (readOnly) return false
    const targetDoc = docPath ? normalizeRelPath(docPath) : state.activeDocPath
    if (!targetDoc || !state.docsByPath[targetDoc]) return false
    const history = histories.get(targetDoc)
    if (!history) {
      syncHistoryFlags()
      return false
    }
    const current = captureHistorySnapshot(targetDoc)
    const snapshot = stepLoreHistory(history, current, 'redo')
    if (!snapshot) {
      syncHistoryFlags()
      return false
    }
    revisions.set(history, ++historySequence)
    if (!applyHistorySnapshot(targetDoc, snapshot)) {
      history.past.pop()
      history.future.push(current)
      syncHistoryFlags()
      return false
    }
    await persistData()
    return true
  }

  /* ---------------------------- 生命周期 / 设置 / 冲突 / 保存 ---------------------------- */

  function saveAll(): Promise<void> {
    if (readOnly) return Promise.resolve()
    if (saveAllPromise) return saveAllPromise
    const task = (async (): Promise<void> => {
      state.saving = true
      syncPending()
      try {
        await vaultIO.flushAll()
        await persistData()
        if (
          !state.conflict &&
          vaultIO.pendingCount() === 0 &&
          state.saveError &&
          !state.saveError.startsWith('保存 data.json')
        ) {
          state.saveError = null
        }
      } catch (error) {
        state.saveError = `保存失败：${errorMessage(error)}`
      } finally {
        state.saving = false
        saveAllPromise = null
        syncPending()
      }
    })()
    saveAllPromise = task
    return task
  }

  async function reloadImpl(opts?: LoreReloadOptions): Promise<void> {
    if (readOnly) return
    if (opts?.docPath) {
      const docPath = normalizeRelPath(opts.docPath)
      if (!docPath) return
      await saveAll()
      let exists = true
      try {
        exists = await adapter.exists(docPath)
      } catch {
        exists = false
      }
      if (!exists) {
        await handleExternalDelete(docPath)
        return
      }
      if (!state.docsByPath[docPath]) {
        await handleExternalCreate(docPath)
        return
      }
      await reloadDocumentFromDisk(docPath, { clearHistory: true })
      return
    }
    await saveAll()
    await loadImpl()
  }

  async function updateSettingsImpl(patch: Partial<LoreSettings>): Promise<void> {
    if (readOnly) return
    const prev = state.settings
    const next = normalizeSettings({ ...prev, ...(patch ?? {}) })
    state.settings = next
    markDataDirty()
    await persistData()
    const folderChanged = prev.settingsFolder !== next.settingsFolder
    const parseChanged = prev.tabSize !== next.tabSize || prev.keepEmptyItems !== next.keepEmptyItems
    const attachmentChanged = prev.attachmentFolder !== next.attachmentFolder
    if (folderChanged || attachmentChanged) ensureSubscriptions(true)
    if (folderChanged || parseChanged) {
      await reloadImpl()
    } else if (attachmentChanged) {
      await refreshEmbedsInternal()
      await persistData()
    }
    syncPending()
  }

  async function resolveConflictImpl(choice: 'reload' | 'overwrite'): Promise<void> {
    const conflict = state.conflict
    if (!conflict) return
    const docPath = normalizeRelPath(conflict.docPath)
    if (choice === 'reload') {
      vaultIO.discard(docPath)
      state.conflict = null
      hooksState.conflict = null
      if (state.saveError && /冲突|外部删除/.test(state.saveError)) state.saveError = null
      let exists = true
      try {
        exists = await adapter.exists(docPath)
      } catch {
        exists = false
      }
      if (!exists) {
        await handleExternalDelete(docPath)
        syncPending()
        return
      }
      if (!state.docsByPath[docPath]) {
        await handleExternalCreate(docPath)
        syncPending()
        return
      }
      await reloadDocumentFromDisk(docPath, { clearHistory: true })
      syncPending()
      return
    }

    // overwrite：以本地当前序列化内容覆盖（先备份磁盘当前内容）
    const doc = state.docsByPath[docPath]
    if (!doc) {
      state.conflict = null
      hooksState.conflict = null
      return
    }
    if (validateLoreTreeInvariants(doc.nodes).length > 0) {
      state.saveError = '树结构不满足 Markdown 可表达不变式'
      return
    }
    let text: string
    try {
      text = serializeLoreDocument(doc)
    } catch (error) {
      state.saveError = `序列化失败：${errorMessage(error)}`
      return
    }
    let fileExists = true
    try {
      fileExists = await adapter.exists(docPath)
    } catch {
      fileExists = false
    }
    if (!fileExists) {
      try {
        await adapter.create(docPath, text)
      } catch (error) {
        state.saveError = `重建文件失败：${errorMessage(error)}`
        return
      }
      vaultIO.discard(docPath)
      vaultIO.markSelfWrite(docPath, text)
      const hash = hashText(text)
      let stat: VaultFileStat | null = null
      try {
        stat = await adapter.stat(docPath)
      } catch {
        stat = null
      }
      hooksState.conflict = null
      state.conflict = null
      handleWriteSuccess(docPath, text, hash, stat)
      await persistData()
      return
    }
    if (state.settings.backupEnabled) {
      let backupPath: string | null = null
      try {
        backupPath = await adapter.backup(docPath, {
          originalText: conflict.diskText,
          label: 'conflict-overwrite',
        })
      } catch {
        backupPath = null
      }
      if (!backupPath) {
        state.saveError = '覆盖前备份失败，已中止写入'
        return
      }
    }
    let diskText: string
    try {
      const read = await vaultIO.readDocument(docPath)
      diskText = read.text
    } catch {
      state.saveError = '读取磁盘当前内容失败，已中止覆盖'
      return
    }
    const diskHash = hashText(diskText)
    if (diskHash !== conflict.diskHash) {
      state.conflict = {
        docPath,
        expectedHash: conflict.expectedHash,
        diskHash,
        diskText,
        detectedAt: now(),
        reason: 'external-modify',
      }
      hooksState.conflict = state.conflict
      state.saveError = '磁盘内容再次变化，请重新选择'
      return
    }
    hooksState.conflict = null
    state.conflict = null
    vaultIO.scheduleWrite(docPath, text, diskHash)
    await vaultIO.flush(docPath)
    if (vaultIO.hasPending(docPath)) {
      syncPending()
      return
    }
    syncPending()
    await persistData()
  }

  /* ---------------------------- UI 列宽 / 视图记忆 ---------------------------- */

  function setPaneWidthImpl(pane: 'nav' | 'detail', width: number): void {
    if (pane !== 'nav' && pane !== 'detail') return
    state.ui.widths = { ...state.ui.widths, [pane]: clampWidth(pane, width) }
    markDataDirty()
  }

  function resetPaneWidthImpl(pane: 'nav' | 'detail'): void {
    if (pane !== 'nav' && pane !== 'detail') return
    state.ui.widths = { ...state.ui.widths, [pane]: resetWidth(pane) }
    markDataDirty()
  }

  function setPaneClosedImpl(pane: 'nav' | 'detail', closed: boolean): void {
    if (pane === 'nav') state.ui.navClosed = !!closed
    else if (pane === 'detail') state.ui.detailClosed = !!closed
    else return
    markDataDirty()
  }

  function setTreeDirectionImpl(direction: LoreTreeDirection): void {
    if (direction !== 'single' && direction !== 'double') return
    state.ui.treeDirection = direction
    markDataDirty()
  }

  function setTreeEdgeStyleImpl(style: LoreTreeEdgeStyle): void {
    if (style !== 'elbow' && style !== 'curve') return
    state.ui.treeEdgeStyle = style
    markDataDirty()
  }

  function setScrollPositionImpl(docPath: string, position: LoreScrollPosition): void {
    const norm = normalizeRelPath(docPath)
    if (!norm || !position) return
    const prev = state.ui.positions[norm] ?? { scrollTop: 0 }
    const next: LoreScrollPosition = { ...prev }
    if (typeof position.scrollTop === 'number' && Number.isFinite(position.scrollTop)) {
      next.scrollTop = Math.max(0, position.scrollTop)
      if (position.rowKey && position.rowOffset != null && Number.isFinite(position.rowOffset)) {
        next.rowKey = position.rowKey
        next.rowOffset = Math.max(0, position.rowOffset)
      } else {
        delete next.rowKey
        delete next.rowOffset
      }
    }
    if (typeof position.scrollLeft === 'number' && Number.isFinite(position.scrollLeft)) {
      next.scrollLeft = position.scrollLeft
    }
    if (position.anchorBlockId !== undefined) next.anchorBlockId = position.anchorBlockId
    state.ui.positions[norm] = next
    markDataDirty()
  }

  function setMapViewportImpl(docPath: string, viewport: Partial<LoreMapViewport>): void {
    const norm = normalizeRelPath(docPath)
    if (!norm || !viewport) return
    const prev = state.ui.mapViews[norm] ?? { zoom: 1, panX: 0, panY: 0 }
    const next: LoreMapViewport = { ...prev }
    if (typeof viewport.zoom === 'number' && Number.isFinite(viewport.zoom) && viewport.zoom > 0) {
      next.zoom = viewport.zoom
    }
    if (typeof viewport.panX === 'number' && Number.isFinite(viewport.panX)) next.panX = viewport.panX
    if (typeof viewport.panY === 'number' && Number.isFinite(viewport.panY)) next.panY = viewport.panY
    state.ui.mapViews[norm] = next
    markDataDirty()
  }

  function setLinksOpenImpl(open: boolean): void {
    state.ui.linksOpen = !!open
    markDataDirty()
  }

  function setReferenceTabImpl(tab: LoreUiState['referenceTab']): void {
    if (tab !== 'backlinks' && tab !== 'toc' && tab !== 'relations') return
    state.ui.referenceTab = tab
    markDataDirty()
  }

  /* ---------------------------- 浮层（运行时不持久化） ---------------------------- */

  function closeMutuallyExclusive(keep: LoreOverlayKey): void {
    const keys: LoreOverlayKey[] = ['tagPanel', 'relationPanel', 'linkPicker', 'contextMenu']
    for (const key of keys) {
      if (key !== keep) state.overlays[key] = null
    }
  }

  function openTagPanelImpl(target: LoreNodeTarget, x: number, y: number): void {
    closeMutuallyExclusive('tagPanel')
    state.overlays.tagPanel = { target: { docPath: target.docPath, uid: target.uid }, x, y }
  }

  function openRelationPanelImpl(
    target: LoreNodeTarget,
    x: number,
    y: number,
    focusRelationId?: string | null
  ): void {
    closeMutuallyExclusive('relationPanel')
    state.overlays.relationPanel = {
      target: { docPath: target.docPath, uid: target.uid },
      x,
      y,
      focusRelationId: focusRelationId ?? null,
    }
  }

  function openLinkPickerImpl(input: OpenLinkPickerInput): void {
    closeMutuallyExclusive('linkPicker')
    state.overlays.linkPicker = {
      docPath: input.docPath,
      nodeUid: input.nodeUid,
      x: input.x,
      y: input.y,
      query: input.query ?? '',
      replaceRange: input.replaceRange ?? null,
    }
  }

  function setLinkPickerQueryImpl(query: string): void {
    const current = state.overlays.linkPicker
    if (!current) return
    state.overlays.linkPicker = { ...current, query: typeof query === 'string' ? query : '' }
  }

  function openContextMenuImpl(menu: ContextMenuState): void {
    closeMutuallyExclusive('contextMenu')
    state.overlays.contextMenu = {
      x: menu.x,
      y: menu.y,
      target: {
        anchor: menu.target.anchor,
        ...(menu.target.viewId != null && { viewId: menu.target.viewId }),
        ...(menu.target.link && { link: { ...menu.target.link } }),
        ...(menu.target.navFolded != null && { navFolded: menu.target.navFolded }),
        docPath: menu.target.docPath,
        nodeUid: menu.target.nodeUid ?? null,
        selectedUids: Array.isArray(menu.target.selectedUids) ? [...menu.target.selectedUids] : [],
      },
    }
  }

  function openPeekImpl(
    target: PeekTarget,
    x: number,
    y: number,
    opts?: { pinned?: boolean }
  ): void {
    state.overlays.peek = { target, x, y, pinned: opts?.pinned === true }
  }

  function moveOverlayImpl(overlay: 'tagPanel' | 'relationPanel' | 'peek', x: number, y: number): void {
    if (overlay === 'tagPanel') {
      const current = state.overlays.tagPanel
      if (current) state.overlays.tagPanel = { ...current, x, y }
    } else if (overlay === 'relationPanel') {
      const current = state.overlays.relationPanel
      if (current) state.overlays.relationPanel = { ...current, x, y }
    } else if (overlay === 'peek') {
      const current = state.overlays.peek
      if (current) state.overlays.peek = { ...current, x, y }
    }
  }

  function closeOverlayImpl(overlay: LoreOverlayKey): void {
    if (overlay === 'tagPanel') state.overlays.tagPanel = null
    else if (overlay === 'relationPanel') state.overlays.relationPanel = null
    else if (overlay === 'linkPicker') state.overlays.linkPicker = null
    else if (overlay === 'contextMenu') state.overlays.contextMenu = null
    else if (overlay === 'peek') state.overlays.peek = null
  }

  function closeAllOverlaysImpl(): void {
    state.overlays.tagPanel = null
    state.overlays.relationPanel = null
    state.overlays.linkPicker = null
    state.overlays.contextMenu = null
    state.overlays.peek = null
  }

  function disposeImpl(): void {
    disposed = true
    unsubscribeVault?.()
    unsubscribeVault = null
    for (const unsub of embedUnsubs) {
      try {
        unsub()
      } catch {
        // 忽略
      }
    }
    embedUnsubs = []
    if (dataSaveTimer) {
      clearTimeout(dataSaveTimer)
      dataSaveTimer = null
    }
    if (embedRefreshTimer) {
      clearTimeout(embedRefreshTimer)
      embedRefreshTimer = null
    }
    vaultIO.dispose()
  }

  /* ---------------------------- 对外接口 ---------------------------- */

  const store: LoreStore = {
    state,
    beforeNavigate(guard) {
      navigationGuards.add(guard)
      return () => { navigationGuards.delete(guard) }
    },

    load: () => loadImpl(),
    reload: (reloadOptions?: LoreReloadOptions) => reloadImpl(reloadOptions),
    save: () => saveAll(),
    updateSettings: (patch: Partial<LoreSettings>) => updateSettingsImpl(patch),
    resolveConflict: (choice: 'reload' | 'overwrite') => resolveConflictImpl(choice),
    dismissError: () => {
      state.error = null
    },
    dismissSaveError: () => {
      state.saveError = null
    },
    dispose: () => disposeImpl(),

    selectDocument: (docPath: string | null, selectOptions?: LoreSelectDocumentOptions) =>
      selectDocumentImpl(docPath, selectOptions),
    selectNode: (docPath: string, uid: LoreNodeUid | null, selectOptions?: LoreSelectNodeOptions) =>
      selectNodeImpl(docPath, uid, selectOptions),
    openLocation: (location: LoreLocation, openOptions?: LoreOpenLocationOptions) =>
      openLocationImpl(location, openOptions),
    goBack: () => goBackImpl(),
    goForward: () => goForwardImpl(),
    setView: (view: LoreViewMode) => setViewImpl(view),
    setScope: (scope: 'all' | 'set') => setScopeImpl(scope),
    setNavFocus: (docPath: string, uid: LoreNodeUid | null) => setNavFocusImpl(docPath, uid),
    collapseNavUnrelated: (docPath?: string) => collapseNavUnrelatedImpl(docPath),
    setSearchQuery: (query: string) => setSearchQueryImpl(query),
    clearSearch: () => clearSearchImpl(),
    openLink: (raw: string, sourceDocPath: string, openOptions?: { newLeaf?: boolean }) =>
      openLinkImpl(raw, sourceDocPath, openOptions),
    openNote: (path: string, noteOptions?: { newLeaf?: boolean; subpath?: string }) =>
      openNoteImpl(path, noteOptions),
    createDocument: (title: string, createOptions?: { folder?: string }) =>
      createDocumentImpl(title, createOptions),
    setDocumentTitleMode: (docPath: string, mode: LoreTitleMode) => setDocumentTitleModeImpl(docPath, mode),
    getNode: (docPath: string, uid: LoreNodeUid) => getNode(docPath, uid),
    blockReferences,
    resolvePeek: (target: PeekTarget) => resolvePeekImpl(target),
    searchLinkTargets: (query: string, searchOptions?: { limit?: number }) =>
      searchLinkTargetsImpl(query, searchOptions),

    toggleFold: (docPath: string, uid: LoreNodeUid) => toggleFoldImpl(docPath, uid),
    setFold: (docPath: string, uid: LoreNodeUid, folded: boolean) => setFoldImpl(docPath, uid, folded),
    foldAll: (docPath: string) => foldAllImpl(docPath),
    unfoldAll: (docPath: string) => unfoldAllImpl(docPath),
    foldToLevel: (docPath: string, level: number) => foldToLevelImpl(docPath, level),

    toggleNavDocFold: (docPath: string) => toggleNavDocFoldImpl(docPath),
    setNavDocFold: (docPath: string, folded: boolean) => setNavDocFoldImpl(docPath, folded),
    toggleNavNodeFold: (docPath: string, uid: LoreNodeUid) => toggleNavNodeFoldImpl(docPath, uid),
    setNavNodeFold: (docPath: string, uid: LoreNodeUid, folded: boolean) =>
      setNavNodeFoldImpl(docPath, uid, folded),
    clearNavFold: (docPath?: string) => clearNavFoldImpl(docPath),

    addNode: (docPath: string, input: AddNodeInput) => addNodeImpl(docPath, input),
    addSibling: (docPath: string, uid: LoreNodeUid, placement: 'before' | 'after', markdown?: string) => {
      const node = getNode(docPath, uid)
      if (!node) return null
      return addNodeImpl(docPath, { targetUid: uid, placement, markdown: markdown ?? '', blockType: 'bullet' })
    },
    addChild: (docPath: string, uid: LoreNodeUid, markdown?: string) => {
      const node = getNode(docPath, uid)
      if (!node) return null
      return addNodeImpl(docPath, { parentUid: uid, placement: 'last-child', markdown: markdown ?? '', blockType: 'bullet' })
    },
    addRoot: (docPath: string, markdown?: string, rootOptions?: { heading?: LoreHeadingLevel }) =>
      addNodeImpl(docPath, {
        parentUid: null,
        markdown: markdown ?? '',
        heading: rootOptions?.heading ?? 0,
        blockType: 'bullet',
      }),
    splitNode: (docPath: string, uid: LoreNodeUid, beforeMarkdown: string, afterMarkdown: string) =>
      splitNodeImpl(docPath, uid, beforeMarkdown, afterMarkdown),
    updateNodeMarkdown: (
      docPath: string,
      uid: LoreNodeUid,
      markdown: string,
      updateOptions?: { group?: string | null }
    ) => updateNodeMarkdownImpl(docPath, uid, markdown, updateOptions),
    updateNodeAnnotation: updateNodeAnnotationImpl,
    setHeading: (docPath: string, uid: LoreNodeUid, heading: LoreHeadingLevel) =>
      setHeadingImpl(docPath, uid, heading),
    indentNode: (docPath: string, uid: LoreNodeUid) => indentNodeImpl(docPath, uid),
    outdentNode: (docPath: string, uid: LoreNodeUid) => outdentNodeImpl(docPath, uid),
    moveNode: (
      docPath: string,
      sourceUid: LoreNodeUid,
      targetUid: LoreNodeUid | null,
      mode: MoveMode,
      placement?: MovePlacement
    ) => moveNodeImpl(docPath, sourceUid, targetUid, mode, placement),
    moveNodeUp: (docPath: string, uid: LoreNodeUid) => moveNodeUpImpl(docPath, uid),
    moveNodeDown: (docPath: string, uid: LoreNodeUid) => moveNodeDownImpl(docPath, uid),
    deleteNode: (docPath: string, uid: LoreNodeUid) => deleteNodeImpl(docPath, uid),
    mergeNodeWithPrevious: (docPath: string, uid: LoreNodeUid, mergedMarkdown?: string) =>
      mergeNodeWithPreviousImpl(docPath, uid, mergedMarkdown),
    mergeNodes: mergeNodesImpl,
    copySubtree: (docPath: string, uid: LoreNodeUid) => copySubtreeImpl(docPath, uid),
    cutSubtree: (docPath: string, uid: LoreNodeUid) => cutSubtreeImpl(docPath, uid),
    pasteClipboard: (docPath: string, targetUid: LoreNodeUid | null, position: PastePosition) =>
      pasteClipboardImpl(docPath, targetUid, position),
    pastePlainText: (docPath: string, targetUid: LoreNodeUid | null, position: PastePosition, text: string) =>
      pastePlainTextImpl(docPath, targetUid, position, text),
    duplicateNode: (docPath: string, uid: LoreNodeUid) => duplicateNodeImpl(docPath, uid),

    ensureBlockId: (docPath: string, uid: LoreNodeUid) => ensureBlockIdImpl(docPath, uid),
    setNodeTags: (docPath: string, uid: LoreNodeUid, tags: readonly string[]) =>
      setNodeTagsImpl(docPath, uid, tags),
    setNodeKind: (docPath: string, uid: LoreNodeUid, kind: LoreKindId | null) =>
      setNodeKindImpl(docPath, uid, kind),
    setNodeImageUi: (docPath: string, uid: LoreNodeUid, imageKey: string, ui: LoreImageUi | null) =>
      setNodeImageUiImpl(docPath, uid, imageKey, ui),
    createTag: createTagImpl,

    addRelation: (input: AddRelationInput) => addRelationImpl(input),
    removeRelation: (id: string) => removeRelationImpl(id),
    updateRelation: (id: string, patch: RelationPatch) => updateRelationImpl(id, patch),
    cleanupOrphanData: () => cleanupOrphanDataImpl(),

    insertLink: (input: InsertLinkInput) => insertLinkImpl(input),
    createLinkedNode: (input: CreateLinkedNodeInput) => createLinkedNodeImpl(input),
    // 公共「刷新链接」动作：强制重新解析外部链接与笔记存在性（不沿用可能已过期的缓存）
    inspectLinks,
    refreshLinks: () => refreshLinksSync(true),
    resolveEmbed: (target: string, docPath: string) =>
      embedCache.get(`${normalizeRelPath(docPath)}|${target}`) ?? null,
    refreshEmbeds: () => refreshEmbedsInternal(),

    importMarkdown: (
      docPath: string,
      targetUid: LoreNodeUid | null,
      text: string,
      importOptions?: ImportMarkdownOptions
    ) => importMarkdownImpl(docPath, targetUid, text, importOptions),
    importImage: (docPath: string, uid: LoreNodeUid, input: ImageImportInput) =>
      importImageImpl(docPath, uid, input),

    menuHistory,
    undo: (docPath?: string) => undoImpl(docPath),
    redo: (docPath?: string) => redoImpl(docPath),

    setPaneWidth: (pane: 'nav' | 'detail', width: number) => setPaneWidthImpl(pane, width),
    resetPaneWidth: (pane: 'nav' | 'detail') => resetPaneWidthImpl(pane),
    setPaneClosed: (pane: 'nav' | 'detail', closed: boolean) => setPaneClosedImpl(pane, closed),
    setTreeDirection: (direction: LoreTreeDirection) => setTreeDirectionImpl(direction),
    setTreeEdgeStyle: (style: LoreTreeEdgeStyle) => setTreeEdgeStyleImpl(style),
    setScrollPosition: (docPath: string, position: LoreScrollPosition) =>
      setScrollPositionImpl(docPath, position),
    setOrbitView: (docPath, view) => {
      const path = normalizeRelPath(docPath)
      if (disposed || !state.docsByPath[path]) return
      const snapshot = sanitizeOrbitState(view)
      if (!snapshot) return
      state.ui.orbitViews ??= {}
      state.ui.orbitViews[path] = snapshot
      markDataDirty()
    },
    setMapViewport: (docPath: string, viewport: Partial<LoreMapViewport>) =>
      setMapViewportImpl(docPath, viewport),
    setLinksOpen: (open: boolean) => setLinksOpenImpl(open),
    setReferenceTab: (tab: LoreUiState['referenceTab']) => setReferenceTabImpl(tab),

    openTagPanel: (target: LoreNodeTarget, x: number, y: number) => openTagPanelImpl(target, x, y),
    closeTagPanel: () => {
      state.overlays.tagPanel = null
    },
    openRelationPanel: (target: LoreNodeTarget, x: number, y: number, focusRelationId?: string | null) =>
      openRelationPanelImpl(target, x, y, focusRelationId),
    closeRelationPanel: () => {
      state.overlays.relationPanel = null
    },
    openLinkPicker: (input: OpenLinkPickerInput) => openLinkPickerImpl(input),
    setLinkPickerQuery: (query: string) => setLinkPickerQueryImpl(query),
    closeLinkPicker: () => {
      state.overlays.linkPicker = null
    },
    openContextMenu: (menu: ContextMenuState) => openContextMenuImpl(menu),
    closeContextMenu: () => {
      state.overlays.contextMenu = null
    },
    openPeek: (target: PeekTarget, x: number, y: number, peekOptions?: { pinned?: boolean }) =>
      openPeekImpl(target, x, y, peekOptions),
    closePeek: () => {
      state.overlays.peek = null
    },
    moveOverlay: (overlay: 'tagPanel' | 'relationPanel' | 'peek', x: number, y: number) =>
      moveOverlayImpl(overlay, x, y),
    closeOverlay: (overlay: LoreOverlayKey) => closeOverlayImpl(overlay),
    closeAllOverlays: () => closeAllOverlaysImpl(),
  }

  return store
}
