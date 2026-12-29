import type { LoreStoreState } from './contracts'
import type { LoreEndpointInput, LoreNode, LoreRelationEndpoint } from './types'
import { flattenAllRows, nodeUiKey } from './tree'
import { weakNodeKey } from './block-id'
import { parseWikilinks } from './wikilinks'

export interface OrbitNode {
  id: number
  key: string
  alias?: string
  name: string
  desc: string
  type: string
  level: number
  parent: number
  children: number[]
  total: number
  external: boolean
  endpoint: LoreEndpointInput
}
export interface OrbitLink {
  a: number
  b: number
  name: string
  relationId?: string
  reverse?: string
  description?: string
  ref?: string
  quote?: string
  tree?: boolean
}
export interface OrbitGraph {
  path: string
  title: string
  nodes: OrbitNode[]
  links: OrbitLink[]
  mentions: () => OrbitLink[]
  ids: Map<string, number>
  maxDepth: number
  localCount: number
}

const label = (text: string) => text.replace(/\s+/g, ' ').trim()
const short = (text: string) => (text.length > 22 ? text.slice(0, 21) + '…' : text)
const basename = (path: string) => path.split('/').pop()!.replace(/\.md$/i, '')

// Build only on demand. Ambiguous names never select an arbitrary namesake.
// Neither code spans nor explicit wikilinks are evidence of a plain-text mention.
function detectMentions(records: { name: string; markdown: string }[]): OrbitLink[] {
  const ids = new Map<string, number>()
  records.forEach(({ name }, id) => {
    if (name.length >= 2 && name.length <= 32) ids.set(name, ids.has(name) ? -1 : id)
  })
  const byPrefix = new Map<string, string[]>()
  for (const [name, id] of ids) {
    if (id < 0) continue
    const first = name.slice(0, 2)
    const list = byPrefix.get(first) ?? []
    list.push(name)
    byPrefix.set(first, list)
  }
  for (const list of byPrefix.values()) list.sort((a, b) => b.length - a.length)
  const edges: OrbitLink[] = []
  records.forEach(({ markdown }, a) => {
    const text = markdown.replace(/!?(?:\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\))|`[^`]*`/g, ' ')
    const seen = new Set<number>()
    for (let i = 0; i < text.length - 1; i++) {
      const names = byPrefix.get(text.slice(i, i + 2))
      const name = names?.find((s) => ids.get(s) !== a && text.startsWith(s, i))
      if (!name) continue
      const b = ids.get(name)!
      if (a !== b && !seen.has(b)) {
        edges.push({ a, b, name: '', quote: text.slice(Math.max(0, i - 24), i + name.length + 24) })
        seen.add(b)
      }
      i += name.length - 1
    }
  })
  return edges
}

/** Adapt the live DFS tree, metadata and resolved backlinks without allocating block IDs. */
export function buildOrbitGraph(
  state: Pick<LoreStoreState, 'activeDocPath' | 'indexes' | 'docsByPath' | 'backlinks' | 'meta'>,
): OrbitGraph | null {
  const path = state.activeDocPath
  if (!path || !state.indexes[path] || !state.docsByPath[path]) return null
  const doc = state.docsByPath[path]
  const nodes: OrbitNode[] = [],
    links: OrbitLink[] = []
  const ids = new Map<string, number>(),
    targets = new Map<string, number>()
  const records: { name: string; markdown: string }[] = []
  let maxDepth = 1
  function add(
    key: string,
    endpoint: LoreEndpointInput,
    name: string,
    desc: string,
    type: string,
    level = 1,
    parent = -1,
    external = true,
  ) {
    const id = nodes.length
    nodes.push({
      id,
      key,
      endpoint,
      name: short(name),
      desc,
      type,
      level,
      parent,
      external,
      total: 0,
      children: [],
    })
    if (parent >= 0) nodes[parent].children.push(id)
    targets.set(key, id)
    return id
  }
  for (const { node, pathIndex } of flattenAllRows(state.indexes[path])) {
    const parent = node.parentId ? (ids.get(node.parentId) ?? -1) : -1
    const level = parent < 0 ? 1 : nodes[parent].level + 1
    maxDepth = Math.max(level, maxDepth)
    const text = label(node.text)
    const name =
      text || (node.blockType === 'image' ? '图片' : '空白条目') + ' · ' + (node.source.lineStart + 1)
    const id = add(
      nodeUiKey(node, pathIndex),
      { kind: 'node', docPath: path, uid: node.uid },
      name,
      [text, node.annotation].filter(Boolean).join('\n').slice(0, 500),
      '条目',
      level,
      parent,
      false,
    )
    if (node.blockId) nodes[id].alias = weakNodeKey(pathIndex, node.text)
    ids.set(node.uid, id)
    records.push({ name: text, markdown: node.markdown })
  }
  const localCount = nodes.length
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]
    if (node.parent >= 0) nodes[node.parent].total += 1 + node.total
  }

  const byBlock = new Map<string, Map<string, LoreNode>>()
  const endpointPath = (e: LoreRelationEndpoint) => (e.kind === 'note' ? e.path : e.docPath)
  function resolve(e: LoreRelationEndpoint): number | undefined {
    const target = endpointPath(e)
    const index = state.indexes[target]
    if (e.kind === 'node' && index) {
      const key = target === path ? 'b:' + e.blockId : 'x:' + JSON.stringify([target, e.blockId])
      if (target === path || targets.has(key)) return targets.get(key)
      if (!byBlock.has(target))
        byBlock.set(target, new Map(index.live.filter((n) => n.blockId).map((n) => [n.blockId!, n])))
      const node = byBlock.get(target)?.get(e.blockId)
      if (!node) return
      return add(
        key,
        { kind: 'node', docPath: target, uid: node.uid },
        label(node.text) || '未命名条目',
        target,
        '外部条目',
        node.depth + 1,
      )
    }
    if (e.kind === 'node' && target === path) return
    const key = target === path ? 's:current' : (index ? 's:' : 'n:') + target
    if (targets.has(key)) return targets.get(key)
    return add(
      key,
      index ? { kind: 'set', docPath: target } : { kind: 'note', path: target },
      state.docsByPath[target]?.title || basename(target),
      target,
      index ? '设定集' : '外部笔记',
    )
  }
  for (const relation of state.meta.relations) {
    const from = relation.from,
      to = relation.to
    if (endpointPath(from) !== path && endpointPath(to) !== path) continue
    const a = resolve(from),
      b = resolve(to)
    if (a != null && b != null && a !== b)
      links.push({
        a,
        b,
        relationId: relation.id,
        name: relation.label,
        reverse: relation.reverseLabel,
        description: relation.description,
      })
  }

  // Use the store's resolved targets (including inbound links); do not crawl
  // the linked documents or rerun vault resolution for every graph frame.
  for (const table of [state.backlinks.byNodeKey, state.backlinks.byNotePath]) {
    for (const list of Object.values(table))
      for (const link of list) {
        const src = link.sourceDocPath,
          dst = link.targetDocPath
        if (src !== path && dst !== path) continue
        let b: number | undefined
        if (link.targetBlockId) {
          b = resolve({ kind: 'node', docPath: dst, blockId: link.targetBlockId })
        } else {
          const heading = state.indexes[dst] && parseWikilinks(link.raw)[0]?.heading
          const match = heading && state.indexes[dst].live.find((n) => n.heading > 0 && n.text === heading)
          b =
            match && dst === path
              ? ids.get(match.uid)
              : match && match.blockId
                ? resolve({ kind: 'node', docPath: dst, blockId: match.blockId })
                : resolve({ kind: 'note', path: dst })
        }
        if (b == null) continue
        const a =
          src === path
            ? ids.get(link.sourceUid)
            : link.sourceBlockId
              ? resolve({ kind: 'node', docPath: src, blockId: link.sourceBlockId })
              : resolve({ kind: 'set', docPath: src })
        if (a != null && a !== b) links.push({ a, b, name: '', ref: link.raw })
      }
  }
  let mentions: OrbitLink[] | undefined
  return {
    path,
    title: doc.title,
    nodes,
    links,
    ids,
    maxDepth,
    localCount,
    mentions: () => (mentions ??= detectMentions(records)),
  }
}
