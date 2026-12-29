import type { MetadataCache } from 'obsidian'
import type { LoreNode } from '../../core/types'

export interface VaultCitation {
  path: string
  line: number
  text: string
}

type LinkCache = Pick<MetadataCache, 'resolvedLinks' | 'getCache' | 'getFirstLinkpathDest'>

/** 只处理工作台以外的笔记。每次切换设定集或索引更新时分组一次，切换节点只查表。 */
export function vaultCitations(cache: LinkCache, path: string, settings: ReadonlySet<string>) {
  const groups = new Map<string, VaultCitation[]>()
  for (const source in cache.resolvedLinks) {
    if (!cache.resolvedLinks[source]?.[path] || settings.has(source) || !source.endsWith('.md')) continue
    const data = cache.getCache(source)
    if (!data) continue
    for (const link of [...(data.links ?? []), ...(data.embeds ?? [])]) {
      const [name, fragment = ''] = link.link.split('#')
      if (!name || cache.getFirstLinkpathDest(name, source)?.path !== path) continue
      const key = fragment.startsWith('^') ? fragment.slice(1) : ''
      const hits = groups.get(key) ?? []
      hits.push({ path: source, line: link.position.start.line, text: link.original })
      groups.set(key, hits)
    }
  }
  return groups
}

export function nodeAtLine(nodes: readonly LoreNode[], line: number) {
  return nodes.find(({ source }) => source.lineStart >= 0 && source.lineStart <= line && line < source.lineEnd)
}
