/**
 * 设定条目五档权重（Entry Weight）统一领域模型（移植自桌面端 `src/services/lore-weights.js`）。
 *
 * 行为约定（见 docs/CONTRACTS.md 2.3）：
 * - 五档：core（核心）/ key（关键）/ standard（标准）/ accent（点缀）/ trivial（末节）；
 * - 兼容历史 `tagMeta`：旧格式 `{ [name]: createdAt }` 与新格式 `{ [name]: { weight, createdAt } }`；
 * - 条目显式合法权重优先；否则由绑定标签中权重最高者推导（无非标准标签时回退 `standard`）。
 *
 * 本模块零 DOM / 零框架依赖。
 */

import type { EntryWeight, EntryWeightMeta, LoreTagMetaEntry, LoreTagMetaRaw } from './types'

/** 默认权重（无显式覆盖且无有效标签推导时）。 */
export const DEFAULT_ENTRY_WEIGHT: EntryWeight = 'standard'

/** 五档权重的展示 / 排序顺序（高 → 低）。 */
export const ENTRY_WEIGHT_ORDER: readonly EntryWeight[] = Object.freeze([
  'core',
  'key',
  'standard',
  'accent',
  'trivial',
] as EntryWeight[])

/** 五档权重元数据（与桌面端逐字段一致）。 */
export const ENTRY_WEIGHTS: readonly Readonly<EntryWeightMeta>[] = Object.freeze([
  Object.freeze({
    id: 'core',
    label: '核心',
    en: 'CORE',
    value: 5,
    tier: 1,
    scale: 1.38,
    radialMin: 0.12,
    radialMax: 0.32,
    lodZoom: 0,
    concept: '双层四芒十字星核',
    color: '#47D7E8',
  }),
  Object.freeze({
    id: 'key',
    label: '关键',
    en: 'KEY',
    value: 4,
    tier: 2,
    scale: 1.18,
    radialMin: 0.3,
    radialMax: 0.52,
    lodZoom: 1.12,
    concept: '日蚀星环',
    color: '#5CE1F2',
  }),
  Object.freeze({
    id: 'standard',
    label: '标准',
    en: 'STANDARD',
    value: 3,
    tier: 3,
    scale: 1.0,
    radialMin: 0.46,
    radialMax: 0.7,
    lodZoom: 1.25,
    concept: '经典双切面实心菱晶',
    color: '#EAF3FF',
  }),
  Object.freeze({
    id: 'accent',
    label: '点缀',
    en: 'ACCENT',
    value: 2,
    tier: 4,
    scale: 0.8,
    radialMin: 0.62,
    radialMax: 0.8,
    lodZoom: 1.42,
    concept: '双星共轭结',
    color: '#96B6FF',
  }),
  Object.freeze({
    id: 'trivial',
    label: '末节',
    en: 'TRIVIAL',
    value: 1,
    tier: 5,
    scale: 0.62,
    radialMin: 0.72,
    radialMax: 0.86,
    lodZoom: 1.65,
    concept: '悬涡星屑',
    color: '#8CB4FF',
  }),
] as Readonly<EntryWeightMeta>[])

/** 权重 → 元数据。 */
export const ENTRY_WEIGHT_MAP: Readonly<Record<EntryWeight, EntryWeightMeta>> = Object.freeze(
  Object.fromEntries(ENTRY_WEIGHTS.map((item) => [item.id, item])) as Record<EntryWeight, EntryWeightMeta>
)

/** 类型守卫：值是否为合法权重 id。 */
export function isValidEntryWeight(value: unknown): value is EntryWeight {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ENTRY_WEIGHT_MAP, value)
}

/** 规范化权重：非法 / 缺失回退 `DEFAULT_ENTRY_WEIGHT`。 */
export function normalizeEntryWeight(value: unknown): EntryWeight {
  return isValidEntryWeight(value) ? value : DEFAULT_ENTRY_WEIGHT
}

/** 取权重元数据（非法值退回标准档，不抛错）。 */
export function entryWeightMeta(weight: unknown): EntryWeightMeta {
  return ENTRY_WEIGHT_MAP[normalizeEntryWeight(weight)]
}

/** 权重排序值（数值越大越重要：5..1）。 */
export function entryWeightRank(weight: unknown): number {
  return entryWeightMeta(weight).value
}

/** 权重视觉倍率。 */
export function entryWeightScale(weight: unknown): number {
  return entryWeightMeta(weight).scale
}

/** 兼容旧数字条目与新对象条目的 `createdAt`（非法回退 0）。 */
export function tagMetaCreatedAt(entry: LoreTagMetaEntry | number | null | undefined): number {
  if (typeof entry === 'number') return Number.isFinite(entry) ? entry : 0
  if (entry && typeof entry === 'object') {
    const t = Number((entry as { createdAt?: unknown }).createdAt)
    return Number.isFinite(t) ? t : 0
  }
  return 0
}

/** 兼容旧数字条目与新对象条目的权重（旧数字一律视为 `standard`）。 */
export function tagMetaWeight(entry: LoreTagMetaEntry | number | null | undefined): EntryWeight {
  if (entry && typeof entry === 'object') {
    return normalizeEntryWeight((entry as { weight?: unknown }).weight)
  }
  return DEFAULT_ENTRY_WEIGHT
}

/** 查询标签池中某标签的权重（缺失 / 非法回退 `standard`）。 */
export function tagWeightOf(tagMeta: LoreTagMetaRaw | null | undefined, tagName: string): EntryWeight {
  if (!tagMeta || typeof tagMeta !== 'object' || !tagName) return DEFAULT_ENTRY_WEIGHT
  return tagMetaWeight(tagMeta[tagName])
}

/**
 * 仅从条目绑定的标签推导有效权重：
 * - 若挂载了一个或多个非标准权重标签，优先取优先级最高者（core > key > accent > trivial）；
 * - 若全为标准或无标签，返回 `standard`。
 */
export function deriveWeightFromTags(
  tags: readonly string[] | null | undefined,
  tagMeta: LoreTagMetaRaw | null | undefined
): EntryWeight {
  if (!Array.isArray(tags) || !tags.length || !tagMeta || typeof tagMeta !== 'object') {
    return DEFAULT_ENTRY_WEIGHT
  }
  let best: EntryWeight | null = null
  let bestRank = -1
  for (const raw of tags) {
    const name = String(raw || '').trim()
    if (!name) continue
    const w = tagWeightOf(tagMeta, name)
    if (w === DEFAULT_ENTRY_WEIGHT) continue
    const rank = entryWeightRank(w)
    if (rank > bestRank) {
      bestRank = rank
      best = w
    }
  }
  return best || DEFAULT_ENTRY_WEIGHT
}

/**
 * 解析条目的最终生效权重：
 * - 若条目自身显式设置了合法的 `weight` 字段，以显式值为准（含显式 `'standard'`）；
 * - 否则自动依据所绑定标签的权重推导（无非标准标签时回退 `'standard'`）。
 */
export function resolveEntryWeight(
  entry: { weight?: unknown; tags?: readonly string[] | null } | null | undefined,
  tagMeta: LoreTagMetaRaw | null | undefined
): EntryWeight {
  if (entry && isValidEntryWeight(entry.weight)) return entry.weight
  return deriveWeightFromTags(entry?.tags, tagMeta)
}
