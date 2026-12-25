/**
 * 设定笔记 Markdown 解析（移植 `parseMubuMd` 思路并按契约重写）。
 * 契约见 docs/CONTRACTS.md 1.4、2.2 `markdown-parse.ts`、2.5 真实笔记回归基线。
 *
 * 与桌面 `parseMubuMd` 的关键差异：
 * - Tab 按 `tabSize`（默认 4）列停靠展开（真实笔记 `浮世地域集.md` 的父子关系依赖 Tab=4）；
 * - 独立 H1 可由 `titleMode` 识别为文档标题（不丢弃，保留 `titleLine`）；
 * - 空列表项保留为 `blockType:'empty'` 节点；
 * - 独立图片行成为 `blockType:'image'` 叶子节点（挂到缩进最近的祖先）；
 * - 块 ID（`^id`）从正文剥离为 `node.blockId`，同文档重复 ID 降级 + `warnings`；
 * - 输出节点树 + 行内 Markdown + 原始行（`source.rawLines`），而非 HTML。
 */

import { DEFAULT_TAB_SIZE } from './constants'
import { hashText } from './hash'
import { extractBlockId, nodeMetaKey } from './block-id'
import {
  extractImageRefs,
  inlineMarkdownToText,
  parseInlineImage,
  renderInlineMarkdown,
} from './inline-markdown'
import type {
  EntryWeight,
  LoreBlockType,
  LoreDocumentStats,
  LoreHeadingLevel,
  LoreImageRef,
  LoreKindId,
  LoreNode,
  LoreTitleMode,
  LoreTreeInvariantViolation,
  LoreTreeInvariantViolationCode,
  ParsedLoreMarkdown,
  ParseLoreMarkdownOptions,
} from './types'

/* ============================================================================
 * 一、基础行工具
 * ========================================================================== */

/** 按 `/\r?\n/` 切分源文本；`lines` 不含「末尾换行产生的虚构空行」。 */
export function splitSourceLines(text: string): {
  lines: string[]
  eol: '\n' | '\r\n'
  endsWithNewline: boolean
} {
  const src = String(text ?? '')
  const crlf = src.indexOf('\r\n')
  const lf = src.indexOf('\n')
  let eol: '\n' | '\r\n' = '\n'
  if (crlf >= 0 && (lf < 0 || crlf < lf)) eol = '\r\n'
  const endsWithNewline = /\r?\n$/.test(src)
  if (src === '') return { lines: [], eol, endsWithNewline }
  const lines = src.split(/\r?\n/)
  if (endsWithNewline) lines.pop()
  return { lines, eol, endsWithNewline }
}

/** 前导空白展开为列宽：空格 +1；Tab 停靠到下一个 `tabSize` 的倍数。 */
export function expandIndentCols(ws: string, tabSize: number = DEFAULT_TAB_SIZE): number {
  const size = Number.isFinite(tabSize) && tabSize > 0 ? Math.floor(tabSize) : DEFAULT_TAB_SIZE
  let col = 0
  for (const ch of String(ws ?? '')) {
    if (ch === '\t') col += size - (col % size)
    else col += 1
  }
  return col
}

/** 独立标题行 → 纯文本标题：去行首 `#`/空白 → 去行尾块 ID → 行内 Markdown 转纯文本。 */
export function extractMarkdownTitle(line: string): string {
  const stripped = String(line ?? '').replace(/^[ \t]*#{1,6}[ \t]*/, '')
  const { inline } = extractBlockId(stripped)
  return inlineMarkdownToText(inline)
}

const BLANK_RE = /^\s*$/
const HEADING_RE = /^(#{1,6})\s+(.*)$/
const LIST_RE = /^([ \t]*)[-*+](?:[ \t]+(.*)|[ \t]*)$/
const QUOTE_RE = /^([ \t]*)>[ \t]?(.*)$/
const LEADING_WS_RE = /^([ \t]*)([\s\S]*)$/
const LIST_HEADING_PREFIX_RE = /^(#{1,6})\s+(.*)$/
const H1_LINE_RE = /^#\s/
const LONE_H1_RE = /^#\s+\S/
const TEXT_FORBIDDEN_HEADING_RE = /^#{1,6}\s/
const TEXT_FORBIDDEN_LIST_RE = /^[-*+](?:[ \t]|$)/
const TEXT_FORBIDDEN_QUOTE_RE = /^>/
const IMAGE_MD_FULL_RE = /^!\[[^\]]*\]\([^)\s]+\)$/
const EMBED_FULL_RE = /^!\[\[([^\]]+)\]\]$/

function normalizeTabSize(tabSize: number | undefined): number {
  return typeof tabSize === 'number' && Number.isFinite(tabSize) && tabSize > 0
    ? Math.floor(tabSize)
    : DEFAULT_TAB_SIZE
}

function imageNodeText(ref: LoreImageRef): string {
  if (ref.alt && ref.alt.trim()) return ref.alt.trim()
  const clean = String(ref.target ?? '').replace(/\\/g, '/')
  const base = clean.slice(clean.lastIndexOf('/') + 1).replace(/^#.*$/, '')
  const noExt = base.replace(/\.[^.]+$/, '')
  return noExt || base || '图片'
}

/* ============================================================================
 * 二、parseLoreMarkdown
 * ========================================================================== */

interface StackEntry {
  rank: number
  indentCols: number
  uid: string
  depth: number
  blockType: LoreBlockType
}

/** 解析设定笔记 Markdown → 节点树（DFS 前序扁平数组）+ 标题/统计/告警。 */
export function parseLoreMarkdown(
  text: string,
  options: ParseLoreMarkdownOptions = {}
): ParsedLoreMarkdown {
  const opts = options ?? {}
  const src = String(text ?? '')
  const docPath = opts.docPath ?? ''
  const tabSize = normalizeTabSize(opts.tabSize)
  const keepEmptyItems = opts.keepEmptyItems !== false
  const meta = opts.meta ?? null
  const inlineOptions = opts.inlineOptions
  const { lines, eol, endsWithNewline } = splitSourceLines(src)

  // ---- 标题模式探测（1.4.2）
  let h1Count = 0
  let hasLists = false
  let firstNonEmpty = ''
  let firstLoneH1Line: string | null = null
  let firstLoneH1Index = -1
  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx]
    if (!firstNonEmpty && raw.trim() !== '') firstNonEmpty = raw
    if (H1_LINE_RE.test(raw)) h1Count++
    if (firstLoneH1Line === null && LONE_H1_RE.test(raw)) {
      firstLoneH1Line = raw
      firstLoneH1Index = idx
    }
    if (LIST_RE.test(raw)) hasLists = true
  }
  const requestedMode = opts.titleMode ?? 'auto'
  let effectiveMode: LoreTitleMode
  if (requestedMode === 'auto') {
    effectiveMode = hasLists && h1Count === 1 && LONE_H1_RE.test(firstNonEmpty) ? 'lone-h1' : 'none'
  } else if (requestedMode === 'lone-h1') {
    effectiveMode = firstLoneH1Line !== null ? 'lone-h1' : 'none'
  } else {
    effectiveMode = 'none'
  }

  // ---- 解析状态
  const nodes: LoreNode[] = []
  const warnings: string[] = []
  const seenBlockIds = new Set<string>()
  const blockIdOccurrences = new Map<string, number>()
  const childCount = new Map<string | null, number>()
  const stack: StackEntry[] = []
  let uidSeq = 0
  let blankCount = 0
  let title: string | null = null
  let titleLine: string | null = null

  const stats: LoreDocumentStats = {
    total: 0,
    roots: 0,
    maxDepth: 0,
    bullets: 0,
    empties: 0,
    quotes: 0,
    headings: 0,
    images: 0,
    texts: 0,
    h1Count,
    lineCount: lines.length,
  }

  const popTo = (rank: number): void => {
    while (stack.length > 0 && stack[stack.length - 1].rank >= rank) stack.pop()
  }

  const resolveIdentity = (rawBlockId: string | null, lineNo: number): { uid: string; blockId: string | null } => {
    if (rawBlockId) {
      const count = (blockIdOccurrences.get(rawBlockId) ?? 0) + 1
      blockIdOccurrences.set(rawBlockId, count)
      if (count === 1) {
        seenBlockIds.add(rawBlockId)
        return { uid: `b:${rawBlockId}`, blockId: rawBlockId }
      }
      warnings.push(
        `重复块 ID "${rawBlockId}"（第 ${count} 次出现，行 ${lineNo + 1}）：已降级为无块 ID 节点，原行保留`
      )
      return { uid: `n${++uidSeq}`, blockId: null }
    }
    return { uid: `n${++uidSeq}`, blockId: null }
  }

  const hydrateMeta = (
    blockId: string | null
  ): { tags: string[]; weight: EntryWeight | null; kind: LoreKindId | null } => {
    if (!blockId || !meta || !meta.nodes) return { tags: [], weight: null, kind: null }
    const entry = meta.nodes[nodeMetaKey(docPath, blockId)]
    if (!entry) return { tags: [], weight: null, kind: null }
    return {
      tags: Array.isArray(entry.tags) ? [...entry.tags] : [],
      weight: entry.weight ?? null,
      kind: entry.kind ?? null,
    }
  }

  const currentParent = (): { parentId: string | null; depth: number } => {
    const top = stack.length > 0 ? stack[stack.length - 1] : null
    return { parentId: top ? top.uid : null, depth: top ? top.depth + 1 : 0 }
  }

  const nextSortOrder = (parentId: string | null): number => {
    const idx = childCount.get(parentId) ?? 0
    childCount.set(parentId, idx + 1)
    return idx * 1000
  }

  const pushNode = (node: LoreNode): void => {
    nodes.push(node)
    stats.total++
    if (node.parentId === null) stats.roots++
    if (node.depth > stats.maxDepth) stats.maxDepth = node.depth
    if (node.blockType === 'bullet') stats.bullets++
    else if (node.blockType === 'empty') stats.empties++
    else if (node.blockType === 'quote') stats.quotes++
    else if (node.blockType === 'heading') stats.headings++
    else if (node.blockType === 'image') stats.images++
    else if (node.blockType === 'text') stats.texts++
  }

  const buildNode = (params: {
    blockType: LoreBlockType
    markdown: string
    heading: LoreHeadingLevel
    rawLevel: number | null
    blockId: string | null
    uid: string
    parentId: string | null
    depth: number
    sortOrder: number
    lineStart: number
    lineEnd: number
    rawLines: string[]
    blankBefore: number
    text?: string
    images?: LoreImageRef[]
  }): LoreNode => {
    const hydrated = hydrateMeta(params.blockId)
    const markdown = params.markdown
    const text = params.text !== undefined ? params.text : inlineMarkdownToText(markdown)
    const html = markdown ? renderInlineMarkdown(markdown, inlineOptions) : ''
    const images = params.images !== undefined ? params.images : extractImageRefs(markdown)
    return {
      uid: params.uid,
      blockId: params.blockId,
      docPath,
      parentId: params.parentId,
      sortOrder: params.sortOrder,
      depth: params.depth,
      blockType: params.blockType,
      markdown,
      text,
      html,
      heading: params.heading,
      rawLevel: params.rawLevel,
      images,
      tags: hydrated.tags,
      weight: hydrated.weight,
      kind: hydrated.kind,
      source: {
        lineStart: params.lineStart,
        lineEnd: params.lineEnd,
        rawLines: params.rawLines,
        blankBefore: params.blankBefore,
        dirty: false,
      },
    }
  }

  // ---- 主循环
  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    // 1. 空行
    if (BLANK_RE.test(line)) {
      blankCount++
      i++
      continue
    }

    // 2. 独立标题（零缩进）
    const hm = line.match(HEADING_RE)
    if (hm) {
      if (effectiveMode === 'lone-h1' && i === firstLoneH1Index) {
        const rawTitle = line
        const extractedTitle = extractMarkdownTitle(rawTitle)
        if (extractedTitle) {
          title = extractedTitle
          titleLine = rawTitle
        }
        blankCount = 0
        i++
        continue
      }
      const level = (hm[1] ?? '#').length
      const bodyRaw = hm[2] ?? ''
      const extracted = extractBlockId(bodyRaw)
      if (extracted.inline === '') {
        // 异常标题行（`# ` 空标题 / 仅块 ID）：降级为 text 节点保留原文语义，满足 I6
        const markdown = '#'.repeat(level)
        const ident = resolveIdentity(extracted.blockId, i)
        popTo(1000)
        const parent = currentParent()
        const node = buildNode({
          blockType: 'text',
          markdown,
          heading: 0,
          rawLevel: null,
          blockId: ident.blockId,
          uid: ident.uid,
          parentId: parent.parentId,
          depth: parent.depth,
          sortOrder: nextSortOrder(parent.parentId),
          lineStart: i,
          lineEnd: i + 1,
          rawLines: [line],
          blankBefore: blankCount,
        })
        pushNode(node)
        stack.push({ rank: 1000, indentCols: 0, uid: node.uid, depth: node.depth, blockType: 'text' })
        blankCount = 0
        i++
        continue
      }
      const ident = resolveIdentity(extracted.blockId, i)
      popTo(level)
      const parent = currentParent()
      const node = buildNode({
        blockType: 'heading',
        markdown: extracted.inline,
        heading: Math.min(3, level) as LoreHeadingLevel,
        rawLevel: level,
        blockId: ident.blockId,
        uid: ident.uid,
        parentId: parent.parentId,
        depth: parent.depth,
        sortOrder: nextSortOrder(parent.parentId),
        lineStart: i,
        lineEnd: i + 1,
        rawLines: [line],
        blankBefore: blankCount,
      })
      pushNode(node)
      stack.push({ rank: level, indentCols: 0, uid: node.uid, depth: node.depth, blockType: 'heading' })
      blankCount = 0
      i++
      continue
    }

    // 3. 列表项
    const bm = line.match(LIST_RE)
    if (bm) {
      const indentCols = expandIndentCols(bm[1] ?? '', tabSize)
      const rawBody = (bm[2] ?? '').trim()
      let heading: LoreHeadingLevel = 0
      let body = rawBody
      const listHeading = rawBody.match(LIST_HEADING_PREFIX_RE)
      if (listHeading) {
        heading = Math.min(3, (listHeading[1] ?? '#').length) as LoreHeadingLevel
        body = (listHeading[2] ?? '').trim()
      }
      const extracted = extractBlockId(body)
      const markdown = extracted.inline
      let blockType: LoreBlockType
      if (markdown === '') {
        if (!keepEmptyItems) {
          i++
          continue
        }
        blockType = 'empty'
        heading = 0
      } else {
        blockType = 'bullet'
      }
      const ident = resolveIdentity(extracted.blockId, i)
      const rank = 1000 + indentCols
      popTo(rank)
      const parent = currentParent()
      const node = buildNode({
        blockType,
        markdown,
        heading,
        rawLevel: null,
        blockId: ident.blockId,
        uid: ident.uid,
        parentId: parent.parentId,
        depth: parent.depth,
        sortOrder: nextSortOrder(parent.parentId),
        lineStart: i,
        lineEnd: i + 1,
        rawLines: [line],
        blankBefore: blankCount,
      })
      pushNode(node)
      stack.push({ rank, indentCols, uid: node.uid, depth: node.depth, blockType })
      blankCount = 0
      i++
      continue
    }

    // 4. 独立图片（可带前导缩进与行尾块 ID）；不压栈 → 永远叶子
    const lm = line.match(LEADING_WS_RE)
    const leadingWs = lm ? lm[1] ?? '' : ''
    const rest = lm ? lm[2] ?? '' : line
    const restIndentCols = expandIndentCols(leadingWs, tabSize)
    const restExtracted = extractBlockId(rest)
    const imageRef = parseInlineImage(restExtracted.inline)
    if (imageRef) {
      const ident = resolveIdentity(restExtracted.blockId, i)
      const imageRank = 1000 + restIndentCols
      let parentEntry: StackEntry | null = null
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s].rank < imageRank) {
          parentEntry = stack[s]
          break
        }
      }
      const parentId = parentEntry ? parentEntry.uid : null
      const depth = parentEntry ? parentEntry.depth + 1 : 0
      const node = buildNode({
        blockType: 'image',
        markdown: imageRef.raw,
        heading: 0,
        rawLevel: null,
        blockId: ident.blockId,
        uid: ident.uid,
        parentId,
        depth,
        sortOrder: nextSortOrder(parentId),
        lineStart: i,
        lineEnd: i + 1,
        rawLines: [line],
        blankBefore: blankCount,
        text: imageNodeText(imageRef),
        images: [imageRef],
      })
      pushNode(node)
      blankCount = 0
      i++
      continue
    }

    // 5. 引用行（同缩进连续 `>` 合并；空 `>` 行跳过并中断合并）
    const qm = line.match(QUOTE_RE)
    if (qm) {
      const indentCols = expandIndentCols(qm[1] ?? '', tabSize)
      const firstBody = (qm[2] ?? '').trim()
      if (firstBody === '') {
        i++
        continue
      }
      const groupBodies: string[] = [firstBody]
      const rawLines: string[] = [line]
      let j = i + 1
      while (j < lines.length) {
        const nextLine = lines[j]
        const nm = nextLine.match(QUOTE_RE)
        if (!nm) break
        if (expandIndentCols(nm[1] ?? '', tabSize) !== indentCols) break
        const nb = (nm[2] ?? '').trim()
        if (nb === '') break
        groupBodies.push(nb)
        rawLines.push(nextLine)
        j++
      }
      const lastIdx = groupBodies.length - 1
      const lastExtracted = extractBlockId(groupBodies[lastIdx])
      const bodyLines = groupBodies.slice()
      if (lastExtracted.blockId && lastExtracted.inline === '') bodyLines.pop()
      else bodyLines[lastIdx] = lastExtracted.inline
      if (bodyLines.length === 0 || bodyLines.every((l) => l === '')) {
        i = j
        continue
      }
      const markdown = bodyLines.join('\n')
      const ident = resolveIdentity(lastExtracted.blockId, j - 1)
      const rank = 1000 + indentCols
      popTo(rank)
      const parent = currentParent()
      const node = buildNode({
        blockType: 'quote',
        markdown,
        heading: 0,
        rawLevel: null,
        blockId: ident.blockId,
        uid: ident.uid,
        parentId: parent.parentId,
        depth: parent.depth,
        sortOrder: nextSortOrder(parent.parentId),
        lineStart: i,
        lineEnd: j,
        rawLines,
        blankBefore: blankCount,
      })
      pushNode(node)
      stack.push({ rank, indentCols, uid: node.uid, depth: node.depth, blockType: 'quote' })
      blankCount = 0
      i = j
      continue
    }

    // 6. 其它非空行 → text（裸文本行，按 indentCols 正常入树；可带块 ID）
    {
      const indentCols = expandIndentCols(leadingWs, tabSize)
      const extracted = extractBlockId(rest)
      let markdown = extracted.inline
      let rawBlockId: string | null = extracted.blockId
      if (markdown === '') {
        // 仅含块 ID / 空内容的裸文本行：保留原文字面，避免空 text 节点（I6c）
        markdown = rest.trim()
        rawBlockId = null
      }
      const ident = resolveIdentity(rawBlockId, i)
      const rank = 1000 + indentCols
      popTo(rank)
      const parent = currentParent()
      const node = buildNode({
        blockType: 'text',
        markdown,
        heading: 0,
        rawLevel: null,
        blockId: ident.blockId,
        uid: ident.uid,
        parentId: parent.parentId,
        depth: parent.depth,
        sortOrder: nextSortOrder(parent.parentId),
        lineStart: i,
        lineEnd: i + 1,
        rawLines: [line],
        blankBefore: blankCount,
      })
      pushNode(node)
      stack.push({ rank, indentCols, uid: node.uid, depth: node.depth, blockType: 'text' })
      blankCount = 0
      i++
      continue
    }
  }

  const trailingBlankLines = blankCount
  const titleSource: 'h1' | 'filename' = title !== null ? 'h1' : 'filename'

  return {
    title,
    titleLine,
    titleMode: effectiveMode,
    titleSource,
    nodes,
    stats,
    eol,
    endsWithNewline,
    trailingBlankLines,
    hash: hashText(src),
    warnings,
  }
}

/* ============================================================================
 * 三、parseLoreImport（导入 / 粘贴 / 复制）
 * ========================================================================== */

function parseImportTxt(
  text: string,
  docPath: string
): { nodes: LoreNode[]; stats: LoreDocumentStats } {
  const { lines } = splitSourceLines(String(text ?? ''))
  const nodes: LoreNode[] = []
  let h1Count = 0
  let seq = 0
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    let markdown = line
    let heading: LoreHeadingLevel = 0
    const hm = line.match(/^(#{1,6})\s+(.*)$/)
    if (hm) {
      const level = (hm[1] ?? '#').length
      const rest = (hm[2] ?? '').trim()
      if (rest) {
        heading = Math.min(3, level) as LoreHeadingLevel
        markdown = rest
        if (level === 1) h1Count++
      }
    }
    // 防御：heading=0 的 bullet 正文不得以 `# ` 开头（I6b）
    if (heading === 0 && TEXT_FORBIDDEN_HEADING_RE.test(markdown)) {
      const stripped = markdown.replace(/^#+\s*/, '')
      markdown = stripped || '#'
    }
    const uid = `n${++seq}`
    const node: LoreNode = {
      uid,
      blockId: null,
      docPath,
      parentId: null,
      sortOrder: (nodes.length) * 1000,
      depth: 0,
      blockType: 'bullet',
      markdown,
      text: inlineMarkdownToText(markdown),
      html: renderInlineMarkdown(markdown),
      heading,
      rawLevel: null,
      images: extractImageRefs(markdown),
      tags: [],
      weight: null,
      kind: null,
      source: { lineStart: -1, lineEnd: -1, rawLines: [], blankBefore: 0, dirty: true },
    }
    nodes.push(node)
  }
  return {
    nodes,
    stats: {
      total: nodes.length,
      roots: nodes.length,
      maxDepth: 0,
      bullets: nodes.length,
      empties: 0,
      quotes: 0,
      headings: 0,
      images: 0,
      texts: 0,
      h1Count,
      lineCount: lines.length,
    },
  }
}

/**
 * 导入 / 粘贴解析：
 * - `format:'md'`（默认）：固定 `titleMode:'none'`（任何 H1 都保留为 heading 节点，绝不吞首 H1）；
 *   剥离所有块 ID、uid 重排为 `n1…`、parentId 同步重映射、source 置为新建 dirty；
 * - `format:'txt'`：每行 trim 后生成顶层 bullet；行首 `#{1,6}\s` 解析为 heading 前缀并剥离。
 */
export function parseLoreImport(
  text: string,
  options: { format?: 'md' | 'txt'; docPath?: string; tabSize?: number } = {}
): { nodes: LoreNode[]; stats: LoreDocumentStats } {
  const opts = options ?? {}
  const docPath = opts.docPath ?? ''
  if (opts.format === 'txt') return parseImportTxt(text, docPath)

  const parsed = parseLoreMarkdown(text, {
    docPath,
    titleMode: 'none',
    keepEmptyItems: true,
    tabSize: opts.tabSize,
  })
  const oldToNew = new Map<string, string>()
  parsed.nodes.forEach((node, idx) => oldToNew.set(node.uid, `n${idx + 1}`))
  const nodes: LoreNode[] = parsed.nodes.map((node, idx) => ({
    ...node,
    uid: `n${idx + 1}`,
    blockId: null,
    parentId: node.parentId === null ? null : oldToNew.get(node.parentId) ?? null,
    source: { lineStart: -1, lineEnd: -1, rawLines: [], blankBefore: 0, dirty: true },
    tags: [],
    weight: null,
    kind: null,
  }))
  return { nodes, stats: { ...parsed.stats } }
}

/* ============================================================================
 * 四、内容级不变式 I6 校验
 * ========================================================================== */

/**
 * 内容级不变式 I6 单节点校验（I6a–I6g）。
 * 合法返回 `[]`；违规项含 `{ code, uid, parentUid, message }`。
 */
export function validateLoreNodeContent(
  node: Pick<LoreNode, 'uid' | 'parentId' | 'blockType' | 'markdown' | 'heading' | 'rawLevel' | 'blockId'>
): LoreTreeInvariantViolation[] {
  const violations: LoreTreeInvariantViolation[] = []
  const add = (code: LoreTreeInvariantViolationCode, message: string): void => {
    violations.push({ code, uid: node.uid, parentUid: node.parentId, message })
  }
  const md = String(node.markdown ?? '')
  const trimmed = md.trim()

  switch (node.blockType) {
    case 'empty': {
      // I6a 字面：empty 仅要求 markdown.trim() === '' 且 heading === 0
      if (trimmed !== '') add('empty-content', 'empty 节点的 markdown 必须为空')
      if (node.heading !== 0) add('empty-heading', 'empty 节点的 heading 必须为 0')
      break
    }
    case 'bullet': {
      if (trimmed === '' || md !== trimmed) {
        add('empty-content', 'bullet 节点的 markdown 必须非空且已 trim')
      }
      if (node.heading === 0 && TEXT_FORBIDDEN_HEADING_RE.test(md)) {
        add('bullet-heading', 'bullet 且 heading=0 时 markdown 不得以 `#{1,6} ` 开头')
      }
      break
    }
    case 'text': {
      const bad =
        trimmed === '' ||
        md !== trimmed ||
        TEXT_FORBIDDEN_HEADING_RE.test(md) ||
        TEXT_FORBIDDEN_LIST_RE.test(md) ||
        TEXT_FORBIDDEN_QUOTE_RE.test(md) ||
        IMAGE_MD_FULL_RE.test(md) ||
        EMBED_FULL_RE.test(md) ||
        node.heading !== 0 ||
        node.rawLevel !== null
      if (bad) {
        add('text-line', 'text 节点的 markdown 必须非空已 trim，且不得命中标题/列表/引用/图片行首语法')
      }
      break
    }
    case 'quote': {
      const lines = md.split('\n')
      const bad =
        trimmed === '' ||
        lines.some((line) => line.trim() === '' || line !== line.trim())
      if (bad) add('quote-empty', 'quote 节点的 markdown 必须非空，且每一行都非空并已 trim')
      break
    }
    case 'heading': {
      if (trimmed === '' || md !== trimmed) {
        add('heading-content', 'heading 节点的 markdown 必须非空且已 trim')
      }
      const level = node.rawLevel
      if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 6) {
        add('heading-level', 'heading 节点的 rawLevel 必须为 1-6 的整数')
      } else if (node.heading !== Math.min(3, level)) {
        add('heading-level', 'heading 节点的 heading 必须等于 min(3, rawLevel)')
      }
      break
    }
    case 'image': {
      const img = parseInlineImage(md)
      const bad = !img || img.raw !== md || node.heading !== 0 || node.rawLevel !== null
      if (bad) add('image-syntax', 'image 节点的 markdown 必须是完整合法的图片写法，且 heading=0、rawLevel=null')
      break
    }
    default:
      break
  }

  // I6g：任意节点正文末尾不得含可被 extractBlockId 识别的块 ID
  if (extractBlockId(md).blockId !== null) {
    add('block-id-suffix', 'markdown 末尾含块 ID 形态（` ^id`）；块 ID 只能经 node.blockId / 行尾 idSuffix 表达')
  }

  return violations
}
