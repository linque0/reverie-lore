/**
 * 标签配色与名称规范化（移植自桌面端 `src/services/tagcolors.js`，并按 CONTRACTS 2.3 扩展清洗规则）。
 *
 * - 颜色由标签名稳定 FNV-1a hash 映射 7 色固定色板：同名恒同色、无需用户配置；
 * - 关系色（`relations.ts::relColor`）复用 `tagColor`，保证全站同一套观感。
 */

import { MAX_TAG_LENGTH, MAX_TAGS_PER_NODE } from './constants'
import { fnv1a32 } from './hash'
import type { LoreDocument } from './types'

/** 7 色固定色板（顺序与桌面端 `TAG_PALETTE` 一致）。 */
export const TAG_PALETTE: readonly string[] = Object.freeze([
  '#c0392b',
  '#2980b9',
  '#27ae60',
  '#8e44ad',
  '#d35400',
  '#16a085',
  '#b8860b',
])

/**
 * 标签名 → 颜色（FNV-1a 32 位，与桌面端 `tagcolors.js` 同种子、同取模）。
 * 注意：`fnv1a32` 的种子与迭代算法与桌面端逐行一致（见 hash.ts）。
 */
export function tagColor(name: string): string {
  const s = String(name || '')
  return TAG_PALETTE[fnv1a32(s) % TAG_PALETTE.length]
}

/**
 * 规范化标签名：trim → 去首部 `#` → 内部空白折叠为单空格 → 截断 20 字；空串返回 `''`。
 * 同时容忍 `# 标签` 这类带空白的写法（去 `#` 后再 trim）。
 */
export function normalizeTagName(name: string): string {
  return cleanTagInput(name).slice(0, MAX_TAG_LENGTH)
}

/** 面板在保存前检查长度，避免长名称被悄悄截断。 */
export function cleanTagInput(name: string): string {
  return String(name ?? '').trim().replace(/^#+\s*/, '').replace(/\s+/g, ' ')
}

/** 合并标签库与历史节点中单独保存的标签。筛选时不必重新遍历文档。 */
export function collectTagPool(docs: readonly LoreDocument[], names: readonly string[]) {
  const usage = new Map(names.map(name => [name, 0]))
  for (const doc of docs) {
    for (const node of doc.nodes) {
      for (const tag of node.tags) usage.set(tag, (usage.get(tag) ?? 0) + 1)
    }
  }
  return Array.from(usage, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
}

/**
 * 规范化节点标签列表：逐个 `normalizeTagName` → 去空 → 去重（保留首次出现顺序）→ 最多 12 个。
 * 不修改入参。
 */
export function sanitizeNodeTags(tags: readonly string[]): string[] {
  const source: readonly string[] = Array.isArray(tags) ? tags : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of source) {
    const name = normalizeTagName(raw)
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
    if (out.length >= MAX_TAGS_PER_NODE) break
  }
  return out
}
