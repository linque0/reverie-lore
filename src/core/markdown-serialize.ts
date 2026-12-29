/**
 * 节点树 / 脏行 → Markdown 序列化。
 * 契约见 docs/CONTRACTS.md 1.4.4、2.2 `markdown-serialize.ts`。
 *
 * 规则摘要：
 * - `preserveRaw`（默认 true）：未修改（`!dirty && rawLines.length > 0`）节点原样输出 `rawLines`，
 *   保留 `blankBefore` / `trailingBlankLines` / 末尾换行，未修改文档字节级往返；
 * - `preserveRaw=false`（整篇规范化）：全部走规范行；根 heading 前插 1 空行；
 * - 规范缩进：`2 × 非 heading 祖先数量`（标题的子节点从 0 缩进开始）；
 * - 块 ID 仅在 `node.blockId` 存在时写回行尾 ` ^id`（空正文为 `^id`）。
 */

import { encodeNodeBody } from './node-content'
import type {
  LoreDocument,
  LoreNode,
  LoreNodeIndex,
  LoreNodeUid,
} from './types'

export interface SerializeLoreOptions {
  /** 默认 true。 */
  preserveRaw?: boolean
  /** 默认 2。 */
  indentStep?: number
  /** 默认 doc.source.eol。 */
  eol?: '\n' | '\r\n'
  /** 默认：preserveRaw ? doc.source.endsWithNewline : true。 */
  finalNewline?: boolean
  /** 默认：preserveRaw ? doc.source.trailingBlankLines : 0。 */
  trailingBlankLines?: number
  /** 默认 true。 */
  includeTitleLine?: boolean
}

interface LocalIndex {
  byId: Map<LoreNodeUid, LoreNode>
  children: Map<LoreNodeUid | null, LoreNode[]>
  roots: LoreNode[]
}

function buildLocalIndex(nodes: readonly LoreNode[]): LocalIndex {
  const byId = new Map<LoreNodeUid, LoreNode>()
  const children = new Map<LoreNodeUid | null, LoreNode[]>()
  for (const node of nodes) {
    byId.set(node.uid, node)
    const parentKey = node.parentId
    const list = children.get(parentKey)
    if (list) list.push(node)
    else children.set(parentKey, [node])
  }
  for (const list of children.values()) list.sort((a, b) => a.sortOrder - b.sortOrder)
  return { byId, children, roots: children.get(null) ?? [] }
}

function clampInt(value: number, fallback: number, min = 0): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(min, Math.floor(value))
}

/**
 * 单节点规范行（不含缩进前缀以外的空行）。`eol` 仅用于多行 quote 的换行。
 * `includeBlockId` 默认 true。
 */
export function serializeLoreNodeLine(
  node: LoreNode,
  indentCols: number,
  options: { includeBlockId?: boolean; eol?: string } = {}
): string {
  const indent = ' '.repeat(clampInt(indentCols, 0, 0))
  const eol = options.eol ?? '\n'
  const includeId = options.includeBlockId !== false
  const id = includeId && node.blockId ? String(node.blockId) : ''
  const listItem = node.blockType === 'bullet' || node.blockType === 'empty'
  const markdown = encodeNodeBody(node.markdown, node.annotation, listItem)

  switch (node.blockType) {
    case 'bullet': {
      if (markdown.trim() === '') return `${indent}-${id ? ` ^${id}` : ''}`
      const headingPrefix = node.heading > 0 ? `${'#'.repeat(clampInt(node.heading, 0, 0))} ` : ''
      const body = `${indent}- ${headingPrefix}${markdown}`
      return id ? `${body} ^${id}` : body
    }
    case 'empty': {
      // 防线：empty 节点若含非空正文，按 bullet 输出正文（不得丢弃）
      if (markdown.trim() !== '') {
        const body = `${indent}- ${markdown}`
        return id ? `${body} ^${id}` : body
      }
      return `${indent}-${id ? ` ^${id}` : ''}`
    }
    case 'heading': {
      const level = node.rawLevel && node.rawLevel > 0 ? clampInt(node.rawLevel, 1, 1) : Math.max(1, clampInt(node.heading, 1, 1))
      const body = `${'#'.repeat(level)} ${markdown}`
      return id ? `${body} ^${id}` : body
    }
    case 'quote': {
      const parts = markdown.split('\n')
      const lines = parts.map((part, idx) => {
        const isLast = idx === parts.length - 1
        if (isLast && id) {
          if (part.trim() === '') return `${indent}> ^${id}`
          return `${indent}> ${part} ^${id}`
        }
        return `${indent}> ${part}`
      })
      return lines.join(eol)
    }
    case 'image': {
      const body = `${indent}${markdown}`
      return id ? `${body} ^${id}` : body
    }
    case 'text':
    default: {
      if (markdown === '') return id ? `${indent}^${id}` : indent
      return id ? `${indent}${markdown} ^${id}` : `${indent}${markdown}`
    }
  }
}

/**
 * 文档 → Markdown 文本。
 * `preserveRaw:true` 时未修改节点原样输出 rawLines（含 Tab、行尾空格、空行），未修改文档字节级一致。
 */
export function serializeLoreDocument(doc: LoreDocument, options: SerializeLoreOptions = {}): string {
  const preserveRaw = options.preserveRaw !== false
  const indentStep = clampInt(options.indentStep ?? 2, 2, 0)
  const eol = options.eol ?? doc.source?.eol ?? '\n'
  const finalNewline = options.finalNewline ?? (preserveRaw ? Boolean(doc.source?.endsWithNewline) : true)
  const trailingBlankLines = clampInt(
    options.trailingBlankLines ?? (preserveRaw ? doc.source?.trailingBlankLines ?? 0 : 0),
    0,
    0
  )
  const includeTitleLine = options.includeTitleLine !== false

  const index = buildLocalIndex(doc.nodes ?? [])
  const out: string[] = []

  if (includeTitleLine && typeof doc.titleLine === 'string' && doc.titleLine !== '') {
    out.push(doc.titleLine)
  }

  let previous: LoreNode | undefined

  const pushCanonical = (node: LoreNode, indentCols: number): void => {
    const line = serializeLoreNodeLine(node, indentCols, { eol })
    for (const part of line.split(eol)) out.push(part)
  }

  const walk = (node: LoreNode, nonHeadingAncestors: number): void => {
    const indentCols = nonHeadingAncestors * indentStep
    const source = node.source
    // 连续同缩进的引用在 Markdown 中属于同一块。保留原有分隔，结构编辑后缺失时补一行。
    const separate = separateQuotes(previous, node)
    if (preserveRaw) {
      const blanks = clampInt(source?.blankBefore ?? 0, 0, separate ? 1 : 0)
      for (let b = 0; b < blanks; b++) out.push('')
      if (source && !source.dirty && Array.isArray(source.rawLines) && source.rawLines.length > 0) {
        for (const raw of source.rawLines) out.push(String(raw))
      } else {
        pushCanonical(node, indentCols)
      }
    } else {
      if (separate || (node.blockType === 'heading' && node.parentId === null && previous)) out.push('')
      pushCanonical(node, indentCols)
    }
    previous = node

    const childBase = nonHeadingAncestors + (node.blockType === 'heading' ? 0 : 1)
    const kids = index.children.get(node.uid) ?? []
    for (const kid of kids) walk(kid, childBase)
  }

  for (const root of index.roots) walk(root, 0)

  for (let b = 0; b < trailingBlankLines; b++) out.push('')

  let result = out.join(eol)
  if (finalNewline) result += eol
  return result
}

/**
 * 子树 → 规范行 Markdown（复制 / 剪切 / 纯文本粘贴）。
 * - `stripBlockIds` 默认 true；缩进相对根（根在 `baseIndentCols`，默认 0）；
 * - 返回输出节点数 `count`。
 */
export function serializeNodeSubtreeMarkdown(
  index: LoreNodeIndex,
  uid: LoreNodeUid,
  options: { stripBlockIds?: boolean; baseIndentCols?: number; indentStep?: number } = {}
): { markdown: string; count: number } {
  const root = index.byId.get(uid)
  if (!root) return { markdown: '', count: 0 }
  const stripBlockIds = options.stripBlockIds !== false
  const baseIndentCols = clampInt(options.baseIndentCols ?? 0, 0, 0)
  const indentStep = clampInt(options.indentStep ?? 2, 2, 0)

  const lines: string[] = []
  let count = 0
  let previous: LoreNode | undefined

  const walk = (node: LoreNode, indentCols: number): void => {
    if (separateQuotes(previous, node)) lines.push('')
    previous = node
    lines.push(serializeLoreNodeLine(node, indentCols, { includeBlockId: !stripBlockIds, eol: '\n' }))
    count++
    const childIndent = indentCols + (node.blockType === 'heading' ? 0 : indentStep)
    const kids = index.children.get(node.uid) ?? []
    for (const kid of kids) walk(kid, childIndent)
  }

  walk(root, baseIndentCols)
  return { markdown: lines.join('\n'), count }
}

/** 依次拼接多个子树（每个根 `baseIndentCols=0`，根之间不插空行）。 */
export function serializeClipboardMarkdown(
  index: LoreNodeIndex,
  uids: readonly LoreNodeUid[],
  options: { stripBlockIds?: boolean } = {}
): string {
  const stripBlockIds = options.stripBlockIds !== false
  const parts: string[] = []
  for (const uid of uids) {
    const sub = serializeNodeSubtreeMarkdown(index, uid, { stripBlockIds, baseIndentCols: 0 })
    if (sub.markdown) {
      if (parts.at(-1)?.split('\n').at(-1)?.startsWith('> ') && sub.markdown.startsWith('> ')) parts.push('')
      parts.push(sub.markdown)
    }
  }
  return parts.join('\n')
}

export function separateQuotes(previous: LoreNode | undefined, next: LoreNode): boolean {
  return previous?.blockType === 'quote' && next.blockType === 'quote' && previous.parentId === next.parentId
}
