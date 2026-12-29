import { removeRelationsForNodes } from './relations'
import { subtreeNodes } from './tree'
import { parseWikilinks } from './wikilinks'
import type { LoreNodeIndex, LoreRelation } from './types'

/** 按实际级联删除的端点计算。分支内部的关系即使两端都删除也只计一次。 */
export function deletionImpact(index: LoreNodeIndex, uid: string, relations: readonly LoreRelation[]) {
  const nodes = subtreeNodes(index, uid)
  if (!nodes.length) return null
  const root = nodes[0]
  const ids = nodes.flatMap(n => n.blockId ? [n.blockId] : [])
  const { removed } = removeRelationsForNodes(relations, root.docPath, ids)
  const annotations = nodes.filter(node => node.annotation).length
  return {
    descendants: nodes.length - 1,
    relations: removed.length,
    annotations,
    needsConfirmation: nodes.length > 1 || removed.length > 0 || annotations > 0,
    signature: JSON.stringify([root.text, nodes.map(n => [n.uid, n.annotation]), removed.map(r => r.id).sort()]),
  }
}

/** 只解开点中的那一个双链，保留中文标点、别名和原有空白。 */
export function unlinkAt(markdown: string, raw: string, occurrence: number): string | null {
  const link = parseWikilinks(markdown).filter(item => item.raw === raw)[occurrence]
  if (!link) return null
  const label = link.alias || link.linkpath || link.subpath?.replace(/^\^/, '') || ''
  return markdown.slice(0, link.start) + label + markdown.slice(link.end)
}

export type MenuSide = 'left' | 'right' | 'inline'
export function menuSide(x: number, width: number, viewport: number, child: number): MenuSide {
  if (x + width + child + 12 <= viewport) return 'right'
  if (x >= child + 12) return 'left'
  return 'inline'
}
