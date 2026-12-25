/**
 * 设定类型（kind）与默认设定集（移植自桌面端 `src/components/skins/latent/lore/lore-kinds.js`）。
 *
 * `kindOf` 兜底顺序（自上而下，先命中先返回）：
 * ① `node.kind` 命中 KINDS（键名或中文 label）；
 * ② `node.tags[0]` 命中 KINDS（键名或中文 label）；
 * ③ 名称启发式（`node.text`，兼容 `node.name`）；
 * ④ 未命中 → `{ kind:'entry', label:'条目', icon:'tag' }`。
 *
 * `setKindOf` 走完全相同的 ①②③，仅 ④ 的兜底换成设定集 `{ kind:'container', label:'设定集', icon:'container' }`；
 * `container` 不是「类型」，所以不进入 KINDS。
 */

import type { LoreKindId, LoreKindMeta, LoreSetKindId } from './types'

/** 设定条目输入（宽容接受节点或轻量对象）。 */
export interface LoreKindInput {
  kind?: string | null
  tags?: readonly string[] | null
  text?: string | null
  name?: string | null
}

/** 12 类领域分类 + `entry` 兜底（与桌面端一致）。 */
export const KINDS: Readonly<Record<LoreKindId, { label: string; icon: string }>> = Object.freeze({
  place: { label: '地点', icon: 'map-pin' },
  faction: { label: '势力', icon: 'landmark' },
  rule: { label: '规则', icon: 'anchor' },
  history: { label: '历史', icon: 'history' },
  object: { label: '物件', icon: 'tag' },
  belief: { label: '民俗', icon: 'moon' },
  tech: { label: '科技', icon: 'gear' },
  creature: { label: '生灵', icon: 'user' },
  power: { label: '能力', icon: 'sparkle' },
  record: { label: '典籍', icon: 'books' },
  resource: { label: '资源', icon: 'diamond' },
  event: { label: '事件', icon: 'flag' },
  entry: { label: '条目', icon: 'tag' },
})

/** 12 类新作品默认顶层条目（文本与桌面端逐字一致）。 */
export const DEFAULT_MUBU_SETS: ReadonlyArray<{ kind: Exclude<LoreKindId, 'entry'>; text: string }> =
  Object.freeze([
    { kind: 'place', text: '地理与场所' },
    { kind: 'faction', text: '社会与势力' },
    { kind: 'rule', text: '规则与禁忌' },
    { kind: 'history', text: '历史与纪年' },
    { kind: 'object', text: '物件与线索' },
    { kind: 'belief', text: '民俗与信仰' },
    { kind: 'tech', text: '科技与造物' },
    { kind: 'creature', text: '生灵与异类' },
    { kind: 'power', text: '能力与体系' },
    { kind: 'record', text: '典籍与传闻' },
    { kind: 'resource', text: '货币与资源' },
    { kind: 'event', text: '事件与伏笔' },
  ] as Array<{ kind: Exclude<LoreKindId, 'entry'>; text: string }>)

/** 兜底（④）：条目 / 设定集。container 只出现在这里，不进 KINDS。 */
const ENTRY_FALLBACK: Readonly<LoreKindMeta> = Object.freeze({ kind: 'entry', label: '条目', icon: 'tag' })
const SET_FALLBACK: Readonly<LoreKindMeta> = Object.freeze({
  kind: 'container' as LoreSetKindId,
  label: '设定集',
  icon: 'container',
})

/** ③ 名称启发式表（顺序即优先级，取第一个命中的关键词组）。 */
const NAME_HINTS: ReadonlyArray<readonly [readonly string[], Exclude<LoreKindId, 'entry'>]> = [
  [['地理', '场所', '地点'], 'place'],
  [['社会', '组织', '势力'], 'faction'],
  [['规则', '禁忌'], 'rule'],
  [['历史', '纪年', '大事记'], 'history'],
  [['物件', '线索', '物品'], 'object'],
  [['民俗', '信仰', '习俗'], 'belief'],
  [['科技', '造物', '器物'], 'tech'],
  [['生灵', '异类', '物种'], 'creature'],
  [['能力', '体系', '超凡'], 'power'],
  [['典籍', '传闻', '文献'], 'record'],
  [['货币', '资源', '经济'], 'resource'],
  [['事件', '伏笔', '秘辛'], 'event'],
]

function metaOf(kind: LoreKindId): LoreKindMeta {
  const meta = KINDS[kind]
  return { kind, label: meta.label, icon: meta.icon }
}

/** 令牌 → kind：先按键名，再按中文 label（旧数据里标签常写成「地点」而不是 place）。 */
function kindFromToken(token: unknown): LoreKindId | null {
  const t = String(token == null ? '' : token).trim()
  if (!t) return null
  if (Object.prototype.hasOwnProperty.call(KINDS, t)) return t as LoreKindId
  for (const key of Object.keys(KINDS) as LoreKindId[]) {
    if (KINDS[key].label === t) return key
  }
  return null
}

/** ①②③ —— 命中返回类型元数据，未命中返回 null（由调用方决定 ④ 兜底成条目还是设定集）。 */
function resolveKind(node: LoreKindInput | null | undefined): LoreKindMeta | null {
  if (!node) return null
  const direct = kindFromToken(node.kind)
  if (direct) return metaOf(direct)
  const tags = Array.isArray(node.tags) ? node.tags : []
  const byTag = kindFromToken(tags[0])
  if (byTag) return metaOf(byTag)
  const name = String(node.text || node.name || '').trim()
  if (name) {
    for (const [words, kind] of NAME_HINTS) {
      if (words.some((w) => name.includes(w))) return metaOf(kind)
    }
  }
  return null
}

/** 条目用：node.kind → node.tags[0] → 名称启发式 → entry。 */
export function kindOf(node: LoreKindInput | null | undefined): LoreKindMeta {
  return resolveKind(node) || { ...ENTRY_FALLBACK }
}

/** 设定集用：node.kind → node.tags[0] → 名称启发式 → container（设定集）。 */
export function setKindOf(node: LoreKindInput | null | undefined): LoreKindMeta {
  return resolveKind(node) || { ...SET_FALLBACK }
}
