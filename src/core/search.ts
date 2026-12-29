/**
 * 设定模块共享纯逻辑检索（移植自桌面端 `src/services/lore-search.js`）。
 *
 * - 多词元 AND 匹配（正文 / 标签，大小写不敏感）；
 * - 相关性打分（完全匹配 > 前缀匹配 > 中间命中；标签命中按完全/前缀/中间加权）；
 * - 命中节点保留祖先链（keepIds）；
 * - 高亮区间切分与重叠区间合并（供 Vue 声明式渲染 `<mark>`）。
 *
 * 本模块零 DOM / 零框架依赖。
 */

import type {
  HighlightSegment,
  LoreDocument,
  LoreNode,
  LoreNodeIndex,
  LoreSearchDocResult,
  LoreSearchHit,
  LoreSearchResult,
} from './types'

/**
 * 普通搜索按空白分词。以 # 开头时按完整标签名匹配，保留名称中间的空格。
 */
export function parseLoreQuery(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const query = String(raw || '').trim().toLowerCase()
  if (query.startsWith('#') && query.length > 1) return [query.replace(/\s+/g, ' ')]
  for (const part of query.split(/\s+/)) {
    if (!part || seen.has(part)) continue
    seen.add(part)
    out.push(part)
  }
  return out
}

/**
 * 判定单条设定节点是否命中所有检索词元，并返回匹配明细与相关性分值。
 */
export function matchLoreNode(
  node: LoreNode,
  tokens: readonly string[]
): { matched: boolean; textHit: boolean; matchedTags: string[]; score: number } {
  if (!node || !tokens.length) return { matched: false, textHit: false, matchedTags: [], score: 0 }
  const textRaw = node.annotation ? node.text + '\n' + node.annotation : String(node.text || '')
  const textLow = textRaw.toLowerCase()
  const tags = Array.isArray(node.tags) ? node.tags.map((t) => String(t || '')).filter(Boolean) : []
  const tagsLow = tags.map((t) => t.toLowerCase())

  let textHit = false
  const matchedTagSet = new Set<string>()
  let score = 0

  for (const tok of tokens) {
    if (tok.startsWith('#') && tok.length > 1) {
      const index = tagsLow.indexOf(tok.slice(1))
      if (index === -1) return { matched: false, textHit: false, matchedTags: [], score: 0 }
      matchedTagSet.add(tags[index])
      score += 70
      continue
    }
    const textIdx = textLow.indexOf(tok)
    const inText = textIdx !== -1
    let inTag = false
    for (let i = 0; i < tagsLow.length; i++) {
      const idx = tagsLow[i].indexOf(tok)
      if (idx !== -1) {
        inTag = true
        matchedTagSet.add(tags[i])
        score += tagsLow[i] === tok ? 70 : idx === 0 ? 45 : 30
      }
    }
    if (!inText && !inTag) {
      return { matched: false, textHit: false, matchedTags: [], score: 0 }
    }
    if (inText) {
      textHit = true
      if (textLow === tok) score += 120
      else if (textIdx === 0) score += 90
      else score += Math.max(25, 65 - Math.min(textIdx, 40))
    }
  }

  // 多词整体连续命中额外加权
  if (tokens.length > 1) {
    const phrase = tokens.join(' ')
    if (textLow.includes(phrase)) score += 35
  }

  return {
    matched: true,
    textHit,
    matchedTags: tags.filter((t) => matchedTagSet.has(t)),
    score,
  }
}

/** 基于 O(1) byId Map 收集祖先链标题（不含自身），带防环保护。 */
export function ancestorPathText(
  node: LoreNode,
  byId: ReadonlyMap<string, LoreNode>,
  separator = ' › '
): string {
  if (!node?.parentId || !byId) return ''
  const segs: string[] = []
  const visited = new Set<string>([node.uid])
  let cur: LoreNode | undefined = byId.get(node.parentId) || undefined
  let guard = 0
  while (cur && !visited.has(cur.uid) && guard++ < 200) {
    visited.add(cur.uid)
    segs.unshift((cur.text || '').trim() || '未命名节点')
    cur = cur.parentId ? byId.get(cur.parentId) || undefined : undefined
  }
  return segs.join(separator)
}

/**
 * 执行单文档设定检索，返回排序后的命中列表、直接命中集合与包含祖先链的保留集合。
 */
export function searchLoreNodes(
  live: readonly LoreNode[],
  byId: ReadonlyMap<string, LoreNode>,
  rawQuery: string,
  docPath?: string
): LoreSearchDocResult {
  const query = String(rawQuery || '').trim()
  const tokens = parseLoreQuery(query)
  const hitIds = new Set<string>()
  const keepIds = new Set<string>()
  if (!tokens.length || !Array.isArray(live)) {
    return { query, tokens, hits: [], hitIds, keepIds }
  }

  const hits: LoreSearchHit[] = []
  for (let order = 0; order < live.length; order++) {
    const n = live[order]
    // `deletedAt` 为桌面端软删字段；插件节点没有该字段，宽容兼容旧形状数据。
    if (!n || (n as { deletedAt?: unknown }).deletedAt) continue
    const m = matchLoreNode(n, tokens)
    if (!m.matched) continue
    hitIds.add(n.uid)
    keepIds.add(n.uid)
    let cur: LoreNode | undefined = n
    let guard = 0
    while (cur?.parentId && guard++ < 200) {
      if (keepIds.has(cur.parentId)) break
      keepIds.add(cur.parentId)
      cur = byId?.get(cur.parentId) || undefined
    }
    hits.push({
      docPath: docPath ?? n.docPath ?? '',
      node: n,
      path: ancestorPathText(n, byId),
      tags: Array.isArray(n.tags) ? n.tags : [],
      matchedTags: m.matchedTags,
      matchedTagSet: new Set(m.matchedTags),
      textHit: m.textHit,
      score: m.score,
      order,
    })
  }

  hits.sort((a, b) => b.score - a.score || a.order - b.order)
  return { query, tokens, hits, hitIds, keepIds }
}

/**
 * 全库检索：对每篇文档调用 `searchLoreNodes`，合并 hits 并做全局相关性排序。
 *
 * - `hit.order` 使用 `文档起点偏移 + 文档内原始顺序`，保证跨文档唯一且对单文档调用与
 *   `searchLoreNodes` 完全一致；
 * - 最终命中按 `score` 降序、`order` 升序稳定排序（跨文档共享同一相关性尺度）；
 * - `hitIds[docPath]` / `keepIds[docPath]` 为每篇文档的直接命中 / 保留集合（含空集合）。
 */
export function searchLoreDocuments(
  docs: readonly LoreDocument[],
  indexes: Readonly<Record<string, LoreNodeIndex>>,
  rawQuery: string
): LoreSearchResult {
  const query = String(rawQuery || '').trim()
  const tokens = parseLoreQuery(query)
  const hitIds: Record<string, Set<string>> = {}
  const keepIds: Record<string, Set<string>> = {}
  if (!tokens.length) return { query: '', tokens: [], hits: [], hitIds, keepIds }

  const hits: LoreSearchHit[] = []
  let orderBase = 0
  for (const doc of docs || []) {
    if (!doc) continue
    const docPath = doc.docPath
    const index = indexes?.[docPath]
    let live: readonly LoreNode[]
    let byId: ReadonlyMap<string, LoreNode>
    if (index) {
      live = index.live
      byId = index.byId
    } else {
      // 宽容：调用方未提供索引时退化到文档节点自身构建临时索引。
      const nodes = Array.isArray(doc.nodes) ? doc.nodes : []
      live = nodes
      byId = new Map(nodes.map((n) => [n.uid, n]))
    }
    const result = searchLoreNodes(live, byId, query, docPath)
    hitIds[docPath] = result.hitIds
    keepIds[docPath] = result.keepIds
    for (const hit of result.hits) {
      hits.push({ ...hit, order: orderBase + hit.order })
    }
    orderBase += live.length
  }

  hits.sort((a, b) => b.score - a.score || a.order - b.order)
  return { query, tokens, hits, hitIds, keepIds }
}

/**
 * 将纯文本按词元切分为高亮片段，自动合并重叠 / 相邻区间，供 Vue 声明式渲染 `<mark>`。
 *
 * @param tokens 小写去重词元数组（`parseLoreQuery` 的输出）
 */
export function highlightSegments(text: string, tokens: readonly string[]): HighlightSegment[] {
  const str = String(text || '')
  if (!str || !tokens?.length) return [{ text: str, mark: false }]
  const low = str.toLowerCase()
  const ranges: Array<[number, number]> = []
  for (const tok of tokens) {
    if (!tok) continue
    let from = 0
    while (from < low.length) {
      const idx = low.indexOf(tok, from)
      if (idx === -1) break
      ranges.push([idx, idx + tok.length])
      from = idx + tok.length
    }
  }
  if (!ranges.length) return [{ text: str, mark: false }]
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: Array<[number, number]> = [ranges[0]]
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1]
    const cur = ranges[i]
    if (cur[0] <= prev[1]) prev[1] = Math.max(prev[1], cur[1])
    else merged.push(cur)
  }
  const out: HighlightSegment[] = []
  let pos = 0
  for (const [start, end] of merged) {
    if (start > pos) out.push({ text: str.slice(pos, start), mark: false })
    out.push({ text: str.slice(start, end), mark: true })
    pos = end
  }
  if (pos < str.length) out.push({ text: str.slice(pos), mark: false })
  return out
}
