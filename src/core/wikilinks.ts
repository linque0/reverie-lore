/**
 * Obsidian 双链 / 嵌入解析、生成、目标解析与反向链接索引。
 * 契约见 docs/CONTRACTS.md 1.4.3、2.2 `wikilinks.ts`。
 *
 * 支持形态：
 * - `[[笔记]]` / `[[笔记|别名]]`
 * - `[[笔记#标题|别名]]` / `[[#标题|别名]]`
 * - `[[笔记#^块ID|别名]]` / `[[#^块ID|别名]]`
 * - `![[图片.png]]` / `![[图片.png|300]]`（嵌入；`parseWikilinks` 跳过）
 */

import { BACKLINK_EXCERPT_MAX_LENGTH, BACKLINK_SOURCE_MAX_LENGTH } from './constants'
import { nodeMetaKey } from './block-id'
import type {
  LoreBacklink,
  LoreBacklinkIndex,
  LoreDocument,
  LoreNode,
  LoreNodeUid,
  LoreOutgoingLink,
  LoreOutgoingLinkKind,
} from './types'

export interface ParsedWikilink {
  /** `[[...]]` 整段原文。 */
  raw: string
  /** 在 `markdown` 中的起始偏移（含）。 */
  start: number
  /** 在 `markdown` 中的结束偏移（不含）。 */
  end: number
  /** `#` 前路径（trim）；同笔记引用为 `''`。 */
  linkpath: string
  /** `#` 后内容（trim）；如 `^lingneng` / `标题`；无则 null。 */
  subpath: string | null
  /** `subpath` 以 `^` 开头时去掉 `^`；否则 null。 */
  blockId: string | null
  /** `subpath` 不以 `^` 开头时为目标标题；否则 null。 */
  heading: string | null
  /** `|` 后别名（trim）；无则 null。 */
  alias: string | null
}

export interface BuildLinkOptions {
  alias?: string | null
  /** 默认 false：生成完整仓库路径（去 `.md`）；仅当确认 basename 全库唯一时才传 true。 */
  shortest?: boolean
}

/** 双链目标解析抽象（由 store 注入 Obsidian adapter / metadataCache 能力）。 */
export interface WikilinkResolver {
  resolveLinkpath(linkpath: string, sourceDocPath: string): string | null
  resolveNodeByBlock(docPath: string, blockId: string): { uid: string } | null
}

/** 单个双链的解析结果（供 `resolveWikilinkTarget` 辅助函数使用）。 */
export interface ResolvedWikilinkTarget {
  kind: LoreOutgoingLinkKind
  targetDocPath: string | null
  targetUid: LoreNodeUid | null
  resolved: boolean
}

const WIKILINK_RE = /\[\[([^\[\]\n]+)\]\]/g
const EMBED_RAW_RE = /^!\[\[([^\]]+)\]\]$/
const MD_EXT_RE = /\.md$/i

function countTrailingBackslashes(text: string, index: number): number {
  let count = 0
  let i = index - 1
  while (i >= 0 && text[i] === '\\') {
    count++
    i--
  }
  return count
}

function normalizeSlashes(path: string): string {
  return String(path ?? '').replace(/\\/g, '/').trim()
}

function stripMdExt(path: string): string {
  return path.replace(MD_EXT_RE, '')
}

function basenameOf(path: string): string {
  const clean = normalizeSlashes(path)
  const idx = clean.lastIndexOf('/')
  return idx >= 0 ? clean.slice(idx + 1) : clean
}

function linkpathFor(targetPath: string, shortest: boolean): string {
  const clean = normalizeSlashes(targetPath).replace(/^\/+/, '')
  if (!clean) return ''
  if (shortest) return stripMdExt(basenameOf(clean))
  return stripMdExt(clean)
}

function truncateText(text: string, max: number): string {
  const s = String(text ?? '')
  return s.length > max ? s.slice(0, max) : s
}

function lineAtOffset(markdown: string, offset: number): string {
  const pos = Math.max(0, Math.min(offset, markdown.length))
  const before = markdown.slice(0, pos)
  const lineStart = before.lastIndexOf('\n') + 1
  const nextBreak = markdown.indexOf('\n', pos)
  const lineEnd = nextBreak < 0 ? markdown.length : nextBreak
  return markdown.slice(lineStart, lineEnd)
}

/**
 * 扫描 `[[...]]`；跳过前面紧跟 `!` 的嵌入（`![[...]]`）与反斜杠转义（`\[[...]]`）。
 * 不支持嵌套/跨行；`raw` 为 `[[...]]` 整段；`start/end` 为在 `markdown` 中的偏移。
 */
export function parseWikilinks(markdown: string): ParsedWikilink[] {
  const src = String(markdown ?? '')
  const out: ParsedWikilink[] = []
  for (const match of src.matchAll(WIKILINK_RE)) {
    const raw = match[0]
    const start = match.index ?? 0
    const end = start + raw.length
    if (start > 0 && src[start - 1] === '!') continue
    if (start > 0 && src[start - 1] === '\\' && countTrailingBackslashes(src, start) % 2 === 1) continue
    const inner = match[1] ?? ''
    if (!inner.trim()) continue

    let targetRaw = inner
    let aliasRaw: string | null = null
    const pipeIdx = inner.indexOf('|')
    if (pipeIdx >= 0) {
      targetRaw = inner.slice(0, pipeIdx)
      if (targetRaw.endsWith('\\')) targetRaw = targetRaw.slice(0, -1)
      aliasRaw = inner.slice(pipeIdx + 1).replace(/\\\|/g, '|')
    }

    const hashIdx = targetRaw.indexOf('#')
    const linkpath = (hashIdx >= 0 ? targetRaw.slice(0, hashIdx) : targetRaw).trim()
    const subpathRaw = hashIdx >= 0 ? targetRaw.slice(hashIdx + 1).trim() : ''
    const subpath = subpathRaw.length > 0 ? subpathRaw : null

    let blockId: string | null = null
    let heading: string | null = null
    if (subpath) {
      if (subpath.startsWith('^')) {
        const id = subpath.slice(1).trim()
        blockId = id.length > 0 ? id : null
      } else {
        heading = subpath
      }
    }

    const alias = aliasRaw !== null ? aliasRaw.trim() || null : null
    if (linkpath === '' && subpath === null) continue
    out.push({ raw, start, end, linkpath, subpath, blockId, heading, alias })
  }
  return out
}

/**
 * 解析整串嵌入写法 `![[target]]` / `![[target|300]]`。
 * 末段为纯数字（> 0）时作为 `width`，否则整段作为 `target`；不规范返回 null。
 */
export function parseEmbed(raw: string): { target: string; width: number | null; raw: string } | null {
  const text = String(raw ?? '')
  if (!text || text !== text.trim()) return null
  const match = text.match(EMBED_RAW_RE)
  if (!match) return null
  const inner = (match[1] ?? '').trim()
  if (!inner) return null

  let target = inner
  let width: number | null = null
  const pipeIdx = inner.lastIndexOf('|')
  if (pipeIdx >= 0) {
    const seg = inner.slice(pipeIdx + 1).trim()
    if (/^\d+$/.test(seg) && Number(seg) > 0) {
      width = Number(seg)
      target = inner.slice(0, pipeIdx).trim()
    }
  }
  if (target.endsWith('\\')) target = target.slice(0, -1).trim()
  if (!target) return null
  return { target, width, raw: text }
}

/** 去掉 `[`、`]`、`|`、`#` 与换行，其它控制字符视作空白并折叠空白，避免破坏链接语法。 */
export function sanitizeLinkAlias(alias: string): string {
  return String(alias ?? '')
    .replace(/[[\]|#\r\n]/g, '')
    .replace(/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 生成块引用：
 * - 同文档 → `[[#^id|alias]]`；
 * - 跨文档 → `[[<linkpath>#^id|alias]]`（linkpath 默认完整路径去 `.md`；`shortest:true` 才用 basename）。
 */
export function buildBlockLink(
  sourceDocPath: string,
  targetDocPath: string,
  targetBlockId: string,
  options?: BuildLinkOptions
): string {
  const id = String(targetBlockId ?? '').trim().replace(/^\^/, '')
  if (!id) return ''
  const alias = sanitizeLinkAlias(options?.alias ?? '')
  const aliasPart = alias ? `|${alias}` : ''
  const source = normalizeSlashes(sourceDocPath)
  const target = normalizeSlashes(targetDocPath)
  const sameDoc = target === '' || target === source || stripMdExt(target) === stripMdExt(source)
  if (sameDoc) return `[[#^${id}${aliasPart}]]`
  const linkpath = linkpathFor(target, options?.shortest === true)
  if (!linkpath) return `[[#^${id}${aliasPart}]]`
  return `[[${linkpath}#^${id}${aliasPart}]]`
}

/**
 * 生成笔记链接（页链）：`[[<linkpath>]]` / `[[<linkpath>|alias]]`。
 * linkpath 默认完整路径去 `.md`；`shortest:true` 才使用 basename。
 */
export function buildNoteLink(
  targetPath: string,
  _sourceDocPath: string | null,
  options?: BuildLinkOptions
): string {
  const target = normalizeSlashes(targetPath)
  if (!target) return ''
  const linkpath = linkpathFor(target, options?.shortest === true)
  if (!linkpath) return ''
  const alias = sanitizeLinkAlias(options?.alias ?? '')
  return alias ? `[[${linkpath}|${alias}]]` : `[[${linkpath}]]`
}

/** 路径是否位于设定文件夹内且为 `.md` 笔记（扩展名大小写不敏感）。 */
export function isSettingNotePath(path: string, settingsFolder: string): boolean {
  const folder = normalizeSlashes(settingsFolder).replace(/\/+$/, '')
  if (!folder) return false
  const p = normalizeSlashes(path).replace(/^\/+/, '')
  if (!MD_EXT_RE.test(p)) return false
  return p.startsWith(`${folder}/`)
}

/**
 * 解析单个双链的目标（供 `scanNodeLinks` / `buildBacklinkIndex` 与测试复用）。
 * - 块引用（`blockId !== null`）：目标文档解析后经 `resolveNodeByBlock` 找 uid；
 * - 页链 / 标题链接：经 `resolveLinkpath` 找目标文档；`linkpath === ''` 为同笔记。
 */
export function resolveWikilinkTarget(
  link: Pick<ParsedWikilink, 'linkpath' | 'blockId' | 'heading'>,
  sourceDocPath: string,
  resolver: WikilinkResolver
): ResolvedWikilinkTarget {
  const source = String(sourceDocPath ?? '')
  if (link.blockId !== null) {
    const targetDocPath =
      link.linkpath === '' ? source : resolver.resolveLinkpath(link.linkpath, source)
    if (targetDocPath === null) {
      return { kind: 'unresolved', targetDocPath: null, targetUid: null, resolved: false }
    }
    const found = resolver.resolveNodeByBlock(targetDocPath, link.blockId)
    if (found && found.uid) {
      return { kind: 'block', targetDocPath, targetUid: found.uid, resolved: true }
    }
    return { kind: 'unresolved', targetDocPath, targetUid: null, resolved: false }
  }

  if (link.linkpath === '') {
    const kind: LoreOutgoingLinkKind = link.heading ? 'heading' : 'note'
    return { kind, targetDocPath: source, targetUid: null, resolved: true }
  }

  const targetDocPath = resolver.resolveLinkpath(link.linkpath, source)
  if (targetDocPath === null) {
    return { kind: 'unresolved', targetDocPath: null, targetUid: null, resolved: false }
  }
  return {
    kind: link.heading ? 'heading' : 'note',
    targetDocPath,
    targetUid: null,
    resolved: true,
  }
}

/** 解析节点 `markdown` 中的全部出链（按出现顺序）。 */
export function scanNodeLinks(node: LoreNode, resolver: WikilinkResolver): LoreOutgoingLink[] {
  const out: LoreOutgoingLink[] = []
  for (const wl of parseWikilinks(node.markdown)) {
    const target = resolveWikilinkTarget(wl, node.docPath, resolver)
    out.push({
      raw: wl.raw,
      linkpath: wl.linkpath,
      subpath: wl.subpath,
      blockId: wl.blockId,
      alias: wl.alias,
      kind: target.kind,
      targetDocPath: target.targetDocPath,
      targetUid: target.targetUid,
      resolved: target.resolved,
    })
  }
  return out
}

function makeBacklink(
  node: LoreNode,
  raw: string,
  excerpt: string,
  kind: 'block' | 'note',
  targetDocPath: string,
  targetBlockId: string | null
): LoreBacklink {
  return {
    sourceDocPath: node.docPath,
    sourceUid: node.uid,
    sourceBlockId: node.blockId,
    sourceLine: node.source && node.source.lineStart >= 0 ? node.source.lineStart : null,
    sourceText: truncateText(node.text, BACKLINK_SOURCE_MAX_LENGTH),
    excerpt: truncateText(excerpt, BACKLINK_EXCERPT_MAX_LENGTH),
    raw,
    kind,
    targetDocPath,
    targetBlockId,
    targetPath: kind === 'note' ? targetDocPath : null,
  }
}

/**
 * 扫描全部文档全部节点，建立反向链接索引：
 * - 块引用（含同笔记 `[[#^id]]`，即使目标块暂不存在）→ `byNodeKey['docPath#blockId']`；
 * - 页链 / 标题链接 → `byNotePath[targetDoc]`；
 * - 排除指向同一节点的自引用；同一节点内完全相同的重复链接只记一次。
 */
export function buildBacklinkIndex(
  docs: readonly LoreDocument[],
  resolver: WikilinkResolver
): LoreBacklinkIndex {
  const index: LoreBacklinkIndex = { byNodeKey: {}, byNotePath: {} }
  const seen = new Set<string>()

  for (const doc of docs) {
    for (const node of doc.nodes) {
      const markdown = node.markdown
      for (const wl of parseWikilinks(markdown)) {
        const target = resolveWikilinkTarget(wl, node.docPath, resolver)
        const excerpt = lineAtOffset(markdown, wl.start)

        if (wl.blockId !== null) {
          if (target.targetDocPath === null) continue
          const sameNode =
            target.targetDocPath === node.docPath &&
            ((target.targetUid !== null && target.targetUid === node.uid) ||
              (target.targetUid === null && node.blockId !== null && node.blockId === wl.blockId))
          if (sameNode) continue
          const dedupeKey = `${node.docPath}\u0000${node.uid}\u0000block\u0000${target.targetDocPath}#${wl.blockId}\u0000${wl.raw}`
          if (seen.has(dedupeKey)) continue
          seen.add(dedupeKey)
          const key = nodeMetaKey(target.targetDocPath, wl.blockId)
          const entry = makeBacklink(node, wl.raw, excerpt, 'block', target.targetDocPath, wl.blockId)
          const list = index.byNodeKey[key]
          if (list) list.push(entry)
          else index.byNodeKey[key] = [entry]
          continue
        }

        const targetDocPath = target.targetDocPath
        if (targetDocPath === null) continue
        const dedupeKey = `${node.docPath}\u0000${node.uid}\u0000note\u0000${targetDocPath}\u0000${wl.raw}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        const entry = makeBacklink(node, wl.raw, excerpt, 'note', targetDocPath, null)
        const list = index.byNotePath[targetDocPath]
        if (list) list.push(entry)
        else index.byNotePath[targetDocPath] = [entry]
      }
    }
  }

  return index
}

/** 指向某节点（docPath + blockId）的反向链接；无则空数组。 */
export function backlinksForNode(index: LoreBacklinkIndex, docPath: string, blockId: string): LoreBacklink[] {
  return index.byNodeKey[nodeMetaKey(docPath, blockId)] ?? []
}

/** 指向某笔记（页链 / 标题链接）的反向链接；无则空数组。 */
export function backlinksForNote(index: LoreBacklinkIndex, path: string): LoreBacklink[] {
  return index.byNotePath[String(path ?? '')] ?? []
}
