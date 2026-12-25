/**
 * 关联关系（LoreRelation）纯逻辑：端点键 / 校验清洗 / 去重 / 自连禁止 / 双向展示 / 级联与迁移辅助。
 *
 * 约定（见 docs/CONTRACTS.md 1.6 / 2.3）：
 * - 单向存储、双向展示：`from -> to` 展示 `label`，在 `to` 一侧展示 `reverseLabel || label`；
 * - 端点三类：`node`（设定节点，`docPath#blockId`）/ `set`（整篇设定笔记）/ `note`（仓库任意 Markdown 笔记）；
 * - `set(docPath)` 与 `note(path)` 不互相等于（即使指向同一文件）；
 * - 禁止自连；同向同标签同端点视为重复（反向同标签不重复）；
 * - 颜色默认 `tagColor(label || '关联')`；图标按预设 5 种，未知回落 `link`。
 *
 * 本模块零 DOM / 零框架依赖。
 */

import { MAX_RELATION_DESCRIPTION_LENGTH, MAX_RELATION_LABEL_LENGTH } from './constants'
import { tagColor } from './tags'
import type {
  LoreNodeTarget,
  LoreRelation,
  LoreRelationEndpoint,
  LoreRelationEndpointKind,
  LoreRelationView,
} from './types'

/** 关系类型预设（与桌面端 `relation-kinds.js` 逐项一致）。 */
export interface RelPreset {
  label: string
  reverse: string
  icon: string
}

export const REL_PRESETS: readonly RelPreset[] = Object.freeze([
  Object.freeze({ label: '位于', reverse: '包含', icon: 'map-pin' }),
  Object.freeze({ label: '属于', reverse: '拥有', icon: 'tag' }),
  Object.freeze({ label: '控制', reverse: '被控制', icon: 'landmark' }),
  Object.freeze({ label: '影响', reverse: '受影响', icon: 'megaphone' }),
  Object.freeze({ label: '关联', reverse: '', icon: 'link' }),
])

/** 端点类型中文标签（相对桌面端 mubu/character 扩展为 node/set/note）。 */
export const REL_KIND_LABEL: Readonly<Record<LoreRelationEndpointKind, string>> = Object.freeze({
  node: '设定节点',
  set: '设定集',
  note: '笔记',
})

/** 端点类型展示名；未知 kind 回落 `条目`（与桌面端一致）。 */
export function relKindLabel(kind: LoreRelationEndpointKind): string {
  return (REL_KIND_LABEL as Readonly<Record<string, string | undefined>>)[kind] || '条目'
}

/** 关系类型 → 图标（先按预设 label 精确匹配，未知回落 `link`）。 */
export function relIconFor(label: string): string {
  const found = REL_PRESETS.find((preset) => preset.label === label)
  return found ? found.icon : 'link'
}

/** 关系类型 → 颜色（与标签同一套 hash 取色；空标签按「关联」取色）。 */
export function relColor(label: string): string {
  return tagColor(label || '关联')
}

const RELATION_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'
const RELATION_ID_LENGTH = 8
const RELATION_ID_MAX_ATTEMPTS = 64

/** 生成 `rel_` + 8 位 base36 小写 ID；与 `existing` 冲突时重试，最多 64 次。 */
export function createRelationId(existing?: Iterable<string>, random?: () => number): string {
  const used = new Set<string>()
  if (existing) {
    for (const id of existing) used.add(id)
  }
  const rnd = random ?? Math.random
  for (let attempt = 0; attempt < RELATION_ID_MAX_ATTEMPTS; attempt++) {
    let suffix = ''
    for (let i = 0; i < RELATION_ID_LENGTH; i++) {
      const r = Number(rnd())
      const clamped = Number.isFinite(r) ? Math.min(Math.max(r, 0), 0.9999999999999999) : 0
      suffix += RELATION_ID_ALPHABET[Math.floor(clamped * RELATION_ID_ALPHABET.length)]
    }
    const id = `rel_${suffix}`
    if (!used.has(id)) return id
  }
  throw new Error('无法生成唯一关系 ID')
}

/** 端点相等键：`node:${docPath}#${blockId}` / `set:${docPath}` / `note:${path}`。 */
export function endpointKey(endpoint: LoreRelationEndpoint): string {
  if (!endpoint) return ''
  if (endpoint.kind === 'node') return `node:${endpoint.docPath}#${endpoint.blockId}`
  if (endpoint.kind === 'set') return `set:${endpoint.docPath}`
  if (endpoint.kind === 'note') return `note:${endpoint.path}`
  return ''
}

/** 两个端点是否表示同一对象（set 与 note 永不相等）。 */
export function sameEndpoint(a: LoreRelationEndpoint, b: LoreRelationEndpoint): boolean {
  return endpointKey(a) === endpointKey(b)
}

/** 是否自连（禁止）。 */
export function isSelfRelation(from: LoreRelationEndpoint, to: LoreRelationEndpoint): boolean {
  return sameEndpoint(from, to)
}

export type RelationRejectReason =
  | 'empty-label'
  | 'label-too-long'
  | 'description-too-long'
  | 'self'
  | 'duplicate'

export interface NormalizedRelationFields {
  label: string
  reverseLabel: string
  description: string
}

/**
 * 关系字段清洗：
 * - `label`：合并空白 + trim（不截断，超长由 `validateRelationInput` 以 `label-too-long` 拒绝）；
 * - `reverseLabel`：trim 后截断至 24 字（可为空）；
 * - `description`：trim（不截断，超长由 `validateRelationInput` 以 `description-too-long` 拒绝）。
 */
export function normalizeRelationFields(input: {
  label: string
  reverseLabel?: string
  description?: string
}): NormalizedRelationFields {
  const label = String(input?.label ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  const reverseLabel = String(input?.reverseLabel ?? '')
    .trim()
    .slice(0, MAX_RELATION_LABEL_LENGTH)
  const description = String(input?.description ?? '').trim()
  return { label, reverseLabel, description }
}

/**
 * 校验关系输入（清洗 → 长度 → 禁止自连 → 同向同标签去重）。
 * 检查顺序：empty-label → label-too-long → description-too-long → self → duplicate。
 */
export function validateRelationInput(
  input: {
    from: LoreRelationEndpoint
    to: LoreRelationEndpoint
    label: string
    reverseLabel?: string
    description?: string
  },
  existing: readonly LoreRelation[],
  options: { ignoreId?: string } = {}
): { ok: true; normalized: NormalizedRelationFields } | { ok: false; reason: RelationRejectReason } {
  const normalized = normalizeRelationFields(input)
  if (!normalized.label) return { ok: false, reason: 'empty-label' }
  if (normalized.label.length > MAX_RELATION_LABEL_LENGTH) return { ok: false, reason: 'label-too-long' }
  if (normalized.description.length > MAX_RELATION_DESCRIPTION_LENGTH) {
    return { ok: false, reason: 'description-too-long' }
  }
  if (isSelfRelation(input?.from, input?.to)) return { ok: false, reason: 'self' }
  const ignoreId = options?.ignoreId
  const duplicate = (existing || []).some(
    (relation) =>
      relation &&
      relation.id !== ignoreId &&
      sameEndpoint(relation.from, input.from) &&
      sameEndpoint(relation.to, input.to) &&
      String(relation.label ?? '').trim() === normalized.label
  )
  if (duplicate) return { ok: false, reason: 'duplicate' }
  return { ok: true, normalized }
}

export interface RelationEndpointInfo {
  title: string
  subtitle?: string
  resolved: boolean
  target?: LoreNodeTarget
}

export type RelationEndpointLookup = (endpoint: LoreRelationEndpoint) => RelationEndpointInfo

/** 关系记录的颜色：显式 `color` 优先，否则 `relColor(label)`。 */
export function relationColor(relation: Pick<LoreRelation, 'label' | 'color'>): string {
  return relation?.color || relColor(relation?.label ?? '')
}

/** 关系记录的图标：`relIconFor(label)`。 */
export function relationIcon(relation: Pick<LoreRelation, 'label'>): string {
  return relIconFor(relation?.label ?? '')
}

/**
 * 某端点的关系视图列表：出向在前、入向在后，各自保持 `relations` 输入顺序。
 * 入向展示标签为 `reverseLabel || label`；对端信息来自 `lookup`。
 */
export function relationsOf(
  relations: readonly LoreRelation[],
  endpoint: LoreRelationEndpoint,
  lookup: RelationEndpointLookup
): LoreRelationView[] {
  const outgoing: LoreRelationView[] = []
  const incoming: LoreRelationView[] = []

  const buildView = (relation: LoreRelation, direction: 'out' | 'in', other: LoreRelationEndpoint): LoreRelationView => {
    const info = lookup(other) || { title: '', resolved: false }
    const label =
      direction === 'out'
        ? relation.label || '关联'
        : relation.reverseLabel || relation.label || '关联'
    const view: LoreRelationView = {
      relation,
      direction,
      other,
      otherTitle: info.title,
      label,
      color: relationColor(relation),
      icon: relationIcon(relation),
      resolved: Boolean(info.resolved),
    }
    if (info.subtitle !== undefined) view.otherSubtitle = info.subtitle
    if (relation.description !== undefined) view.description = relation.description
    if (info.target !== undefined) view.target = info.target
    return view
  }

  for (const relation of relations || []) {
    if (!relation) continue
    if (sameEndpoint(relation.from, endpoint)) {
      outgoing.push(buildView(relation, 'out', relation.to))
    } else if (sameEndpoint(relation.to, endpoint)) {
      incoming.push(buildView(relation, 'in', relation.from))
    }
  }
  return [...outgoing, ...incoming]
}

/** 移除端点为指定文档内指定块 ID 集合的关系（节点删除级联）；保持输入顺序，不修改原数组。 */
export function removeRelationsForNodes(
  relations: readonly LoreRelation[],
  docPath: string,
  blockIds: Iterable<string>
): { kept: LoreRelation[]; removed: LoreRelation[] } {
  const ids = new Set<string>(blockIds ?? [])
  const kept: LoreRelation[] = []
  const removed: LoreRelation[] = []
  const hits = (endpoint: LoreRelationEndpoint): boolean =>
    endpoint?.kind === 'node' && endpoint.docPath === docPath && ids.has(endpoint.blockId)
  for (const relation of relations || []) {
    if (!relation) continue
    if (hits(relation.from) || hits(relation.to)) removed.push(relation)
    else kept.push(relation)
  }
  return { kept, removed }
}

/** 把以 `fromBlockId` 为端点的关系改指 `toBlockId`（节点合并）；返回新数组，不修改入参。 */
export function remapNodeRelations(
  relations: readonly LoreRelation[],
  docPath: string,
  fromBlockId: string,
  toBlockId: string
): { relations: LoreRelation[]; changed: boolean } {
  const next: LoreRelation[] = []
  let changed = false
  const remap = (endpoint: LoreRelationEndpoint): LoreRelationEndpoint => {
    if (
      fromBlockId !== toBlockId &&
      endpoint?.kind === 'node' &&
      endpoint.docPath === docPath &&
      endpoint.blockId === fromBlockId
    ) {
      return { ...endpoint, blockId: toBlockId }
    }
    return endpoint
  }
  for (const relation of relations || []) {
    if (!relation) continue
    const from = remap(relation.from)
    const to = remap(relation.to)
    if (from !== relation.from || to !== relation.to) {
      next.push({ ...relation, from, to })
      changed = true
    } else {
      next.push(relation)
    }
  }
  return { relations: next, changed }
}

/**
 * 文档重命名迁移：`node` / `set` 的 `docPath` 与 `note` 的 `path` 若等于 `oldPath` 则改为 `newPath`。
 * 返回新数组，不修改入参。
 */
export function remapDocRelations(
  relations: readonly LoreRelation[],
  oldPath: string,
  newPath: string
): { relations: LoreRelation[]; changed: boolean } {
  if (oldPath === newPath) {
    return { relations: [...(relations || [])], changed: false }
  }
  const next: LoreRelation[] = []
  let changed = false
  const remap = (endpoint: LoreRelationEndpoint): LoreRelationEndpoint => {
    if (!endpoint) return endpoint
    if ((endpoint.kind === 'node' || endpoint.kind === 'set') && endpoint.docPath === oldPath) {
      return { ...endpoint, docPath: newPath }
    }
    if (endpoint.kind === 'note' && endpoint.path === oldPath) {
      return { ...endpoint, path: newPath }
    }
    return endpoint
  }
  for (const relation of relations || []) {
    if (!relation) continue
    const from = remap(relation.from)
    const to = remap(relation.to)
    if (from !== relation.from || to !== relation.to) {
      next.push({ ...relation, from, to })
      changed = true
    } else {
      next.push(relation)
    }
  }
  return { relations: next, changed }
}

/** 按端点存在性拆分有效 / 失效关系（清理失效数据用）；保持输入顺序。 */
export function findDanglingRelations(
  relations: readonly LoreRelation[],
  exists: (endpoint: LoreRelationEndpoint) => boolean
): { valid: LoreRelation[]; dangling: LoreRelation[] } {
  const valid: LoreRelation[] = []
  const dangling: LoreRelation[] = []
  for (const relation of relations || []) {
    if (!relation) continue
    if (exists(relation.from) && exists(relation.to)) valid.push(relation)
    else dangling.push(relation)
  }
  return { valid, dangling }
}
