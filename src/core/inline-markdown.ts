/**
 * 行内 Markdown ↔ 富文本 HTML / 纯文本（纯字符串实现，零 DOM 依赖）。
 * 契约见 docs/CONTRACTS.md 1.4.3、2.2 `inline-markdown.ts`。
 *
 * 支持：
 * - 强调：`***x***` / `**x**` / `__x__` / `*x*` / `~~x~~`（孤立 `* ` 按字面，`$...$` 原样）；
 * - 行内 HTML：`<u>`、`<s>`、`<strong>/<b>`、`<em>/<i>`、`<br>`、`<span style="color/background-color:...">`、
 *   兼容幕布 `<span class="bold">`（→ `<strong>`）；
 * - 原子：`[[双链]]`、`![[附件嵌入]]`、`![alt](url)`、`[label](url)`；
 * - 安全：外链仅 `isSafeExternalUrl` 渲染为 `<a>`；`http://file/...` / `javascript:` 等输出无 `href` 的
 *   `span.rl-link.is-unsupported`；`sanitizeInlineHtml` 为严格白名单清洗（纯字符串实现）。
 */

import { parseEmbed, parseWikilinks } from './wikilinks'
import type { InlineRenderOptions, LoreImageRef } from './types'

export type { InlineRenderOptions } from './types'

/* ============================================================================
 * 一、基础转义 / 实体 / URL 安全
 * ========================================================================== */

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** HTML 转义（文本与属性值通用）。 */
export function escapeHtml(text: string): string {
  return String(text ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch)
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
}

function decodeHtmlEntities(text: string): string {
  return String(text ?? '').replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]{1,10});/g, (full, body: string) => {
    if (body.charAt(0) === '#') {
      const isHex = body.charAt(1) === 'x' || body.charAt(1) === 'X'
      const code = parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return full
      try {
        return String.fromCodePoint(code)
      } catch {
        return full
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()]
    return named !== undefined ? named : full
  })
}

function trimUrl(raw: string): string {
  return String(raw ?? '').trim()
}

function hasUnsafeUrlChars(url: string): boolean {
  return /[\u0000-\u001f\u007f\s"'<>`\\]/.test(url)
}

/** 外链安全判定：`^https?://` 且 hostname !== 'file'（`http://file/...` 返回 false）。 */
export function isSafeExternalUrl(url: string): boolean {
  const u = trimUrl(url)
  if (!u || hasUnsafeUrlChars(u)) return false
  if (!/^https?:\/\//i.test(u)) return false
  try {
    const parsed = new URL(u)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return host.length > 0 && host !== 'file'
  } catch {
    return false
  }
}

/** 图片 URL 安全判定：安全 http(s) 外链，或 `data:image/(png|jpeg|gif|webp);base64,`。 */
export function isSafeImageUrl(url: string): boolean {
  const u = trimUrl(url)
  if (!u) return false
  if (isSafeExternalUrl(u)) return true
  if (hasUnsafeUrlChars(u)) return false
  return /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(u)
}

/** 宿主资源 URL：`app://`、`capacitor://` 或 Capacitor Android 本地 `/_capacitor_file_/`。 */
export function isSafeResourceUrl(url: string): boolean {
  const u = trimUrl(url)
  if (!u || hasUnsafeUrlChars(u)) return false
  if (/^(?:app|capacitor):\/\//i.test(u)) return true
  return /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/_capacitor_file_\//i.test(u)
}

/* ============================================================================
 * 二、属性 / 样式解析（渲染、清洗、DOM→Markdown 共用）
 * ========================================================================== */

function parseHtmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null)
  const text = String(raw ?? '').replace(/\/\s*$/, '')
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  for (const m of text.matchAll(re)) {
    const name = (m[1] ?? '').toLowerCase()
    if (!name || name === '/') continue
    if (Object.prototype.hasOwnProperty.call(attrs, name)) continue
    const value = m[2] ?? m[3] ?? m[4] ?? ''
    attrs[name] = decodeHtmlEntities(value)
  }
  return attrs
}

function splitClassList(value: string): string[] {
  return String(value ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
}

const SAFE_CSS_COLOR_RE =
  /^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)|[a-zA-Z]{3,20})$/
const UNSAFE_CSS_RE = /(?:url\s*\(|expression\s*\(|@import|javascript\s*:|[\\{}<>])/i
const BAD_CSS_KEYWORDS = new Set(['url', 'expression', 'javascript', 'import', 'var', 'calc', 'attr', 'env'])

function isSafeCssColor(value: string): boolean {
  const v = String(value ?? '').trim()
  if (!v || v.length > 64) return false
  if (UNSAFE_CSS_RE.test(v)) return false
  if (BAD_CSS_KEYWORDS.has(v.toLowerCase())) return false
  if (!SAFE_CSS_COLOR_RE.test(v)) return false
  if (/^rgba?\(/i.test(v)) {
    const nums = v.match(/\d{1,3}/g) ?? []
    if (nums.length < 3) return false
    if (nums.slice(0, 3).some((n) => Number(n) > 255)) return false
  }
  return true
}

/** 仅保留 `color` / `background-color` 且值安全的声明；返回规范化 CSS 文本。 */
function sanitizeStyleText(style: string): { css: string; declarations: Array<[string, string]> } {
  const declarations: Array<[string, string]> = []
  const seen = new Set<string>()
  for (const part of String(style ?? '').split(';')) {
    const colon = part.indexOf(':')
    if (colon < 0) continue
    const prop = part.slice(0, colon).trim().toLowerCase()
    if (prop !== 'color' && prop !== 'background-color') continue
    if (seen.has(prop)) continue
    const value = part
      .slice(colon + 1)
      .trim()
      .replace(/\s+/g, ' ')
    if (!isSafeCssColor(value)) continue
    seen.add(prop)
    declarations.push([prop, value])
  }
  return { css: declarations.map(([p, v]) => `${p}:${v}`).join(';'), declarations }
}

/* ============================================================================
 * 三、图片引用解析
 * ========================================================================== */

const WIKILINK_RAW_RE = /^\[\[[^\[\]\n]+\]\]$/
const MARKDOWN_LINK_RAW_RE = /^\[[^\]\n]+\]\([^)\s]+\)$/
const MARKDOWN_LINK_URL_RE = /^\[[^\]\n]+\]\(([^)\s]+)\)$/

/** 解析整串图片写法（`![alt](url)` 或 `![[target|width]]`）；不合法返回 null。 */
export function parseInlineImage(raw: string): LoreImageRef | null {
  const text = String(raw ?? '')
  if (!text || text !== text.trim()) return null
  const md = text.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/)
  if (md) {
    return { alt: md[1] ?? '', target: md[2] ?? '', embed: false, width: null, raw: text }
  }
  if (text.startsWith('![[') && text.endsWith(']]')) {
    const embed = parseEmbed(text)
    if (!embed) return null
    return { alt: '', target: embed.target, embed: true, width: embed.width, raw: text }
  }
  return null
}

function isEscapedAt(src: string, index: number): boolean {
  let count = 0
  let i = index - 1
  while (i >= 0 && src.charAt(i) === '\\') {
    count++
    i--
  }
  return count % 2 === 1
}

/** 扫描任意行内文本中的 `![alt](url)` 与 `![[target|width]]`（按出现顺序）。 */
export function extractImageRefs(markdown: string): LoreImageRef[] {
  const src = String(markdown ?? '')
  const refs: LoreImageRef[] = []
  const re = /!\[\[([^\]\n]+)\]\]|!\[([^\]]*)\]\(([^)\s]+)\)/g
  for (const m of src.matchAll(re)) {
    const start = m.index ?? 0
    if (isEscapedAt(src, start)) continue
    const raw = m[0]
    if (raw.startsWith('![[')) {
      const embed = parseEmbed(raw)
      if (embed) refs.push({ alt: '', target: embed.target, embed: true, width: embed.width, raw })
    } else {
      refs.push({ alt: m[2] ?? '', target: m[3] ?? '', embed: false, width: null, raw })
    }
  }
  return refs
}

/** 扫描 `![[target|width]]`，返回去重后的 target（去空白、去 `|width`）。 */
export function extractEmbedTargets(markdown: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const ref of extractImageRefs(markdown)) {
    if (!ref.embed) continue
    if (!ref.target || seen.has(ref.target)) continue
    seen.add(ref.target)
    out.push(ref.target)
  }
  return out
}

/* ============================================================================
 * 四、Markdown → 安全 HTML
 * ========================================================================== */

interface TokenItem {
  html: string
  text: string
}

interface TokenStore {
  items: TokenItem[]
  put: (html: string, text?: string) => string
}

const TOKEN_RE = /\u0000RLT_(\d+)\u0000/g

function createTokenStore(): TokenStore {
  const items: TokenItem[] = []
  return {
    items,
    put(html: string, text = ''): string {
      const idx = items.length
      items.push({ html, text })
      return `\u0000RLT_${idx}\u0000`
    },
  }
}

function resolveTokens(input: string, store: TokenStore, field: 'html' | 'text'): string {
  let out = input
  for (let guard = 0; guard < 64; guard++) {
    const next = out.replace(TOKEN_RE, (_full, idx: string) => store.items[Number(idx)]?.[field] ?? '')
    if (next === out) return next
    out = next
  }
  return out.replace(TOKEN_RE, '')
}

/** 反斜杠转义：`\*`、`\[`、`\<`、`\&`、`\^` 等 → 字面字符。 */
const ESCAPABLE_RE = /\\([\\`*_{}\[\]()#+\-.!~<>&^])/g

const RE_BOLD_ITALIC = /\*\*\*([^*\n](?:[^\n]*?[^*\n])?)\*\*\*/g
// 粗体：可选内段必须由非 `*` 字符起止（可包含单段 `*斜体*`），避免 `**a** b **c**` 跨段吞并
const RE_BOLD = /\*\*([^*\n](?:[^*\n]|[^*\n][^\n]*?[^*\n])?)\*\*/g
const RE_UNDER_BOLD = /__([^_\n](?:[^_\n]*?[^_\n])?)__/g
const RE_STRIKE = /~~([^~\s\n](?:[^~\n]*?[^~\s\n])?)~~/g
// 斜体：与粗体同形（内部不再含 `*`），避免 `*a* *b*` 被跨段吞成一个 `<em>`
const RE_ITALIC = /\*([^*\s\n](?:[^*\n]*?[^*\s\n])?)\*/g

const RE_EMBED_G = /!\[\[([^\]\n]+)\]\]/g
const RE_IMAGE_G = /!\[([^\]]*)\]\(([^)\s]+)\)/g
const RE_WIKILINK_G = /\[\[([^\[\]\n]+)\]\]/g
const RE_LINK_G = /\[([^\]\n]+)\]\(([^)\s]+)\)/g
const RE_BR_G = /<br\s*\/?>/gi
const RE_CONTAINER_OPEN = /<(u|s|strong|b|em|i|span)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/i

function applyEmphasisHtml(input: string): string {
  let out = input
  out = out.replace(RE_BOLD_ITALIC, '<strong><em>$1</em></strong>')
  out = out.replace(RE_BOLD, '<strong>$1</strong>')
  out = out.replace(RE_UNDER_BOLD, '<strong>$1</strong>')
  out = out.replace(RE_STRIKE, '<s>$1</s>')
  out = out.replace(RE_ITALIC, '<em>$1</em>')
  return out
}

function stripEmphasisMarkers(input: string): string {
  let out = input
  out = out.replace(RE_BOLD_ITALIC, '$1')
  out = out.replace(RE_BOLD, '$1')
  out = out.replace(RE_UNDER_BOLD, '$1')
  out = out.replace(RE_STRIKE, '$1')
  out = out.replace(RE_ITALIC, '$1')
  return out
}

function findMatchingCloseTag(
  src: string,
  tagName: string,
  fromIndex: number
): { start: number; end: number } | null {
  const re = new RegExp(`<(\\/)?${tagName}\\b((?:"[^"]*"|'[^']*'|[^>"'])*)>`, 'gi')
  const tail = src.slice(fromIndex)
  let depth = 0
  for (const m of tail.matchAll(re)) {
    const isClose = m[1] === '/'
    const attrsRaw = m[2] ?? ''
    const selfClosing = !isClose && /\/\s*$/.test(attrsRaw)
    const absStart = fromIndex + (m.index ?? 0)
    const absEnd = absStart + m[0].length
    if (isClose) {
      depth--
      if (depth <= 0) return { start: absStart, end: absEnd }
    } else if (!selfClosing) {
      depth++
    }
  }
  return null
}

function renderEmbedAtom(raw: string, options: InlineRenderOptions, store: TokenStore): string | null {
  const parsed = parseEmbed(raw)
  if (!parsed) return null
  let resolved: string | null = null
  if (typeof options.resolveEmbed === 'function') {
    try {
      resolved = options.resolveEmbed(parsed.target)
    } catch {
      resolved = null
    }
  }
  const safeSrc =
    typeof resolved === 'string' && (isSafeImageUrl(resolved) || isSafeResourceUrl(resolved)) ? resolved : ''
  let attrs = `class="rl-image" data-md="${escapeHtml(raw)}"`
  if (safeSrc) attrs += ` src="${escapeHtml(safeSrc)}"`
  attrs += ' alt=""'
  if (parsed.width !== null) attrs += ` width="${parsed.width}"`
  attrs += ` data-embed="1" data-target="${escapeHtml(parsed.target)}"`
  return store.put(`<img ${attrs}>`, '')
}

function renderImageAtom(raw: string, alt: string, url: string, store: TokenStore): string {
  let attrs = `class="rl-image" data-md="${escapeHtml(raw)}"`
  if (isSafeImageUrl(url)) attrs += ` src="${escapeHtml(url)}"`
  attrs += ` alt="${escapeHtml(alt)}"`
  return store.put(`<img ${attrs}>`, alt)
}

function renderWikilinkAtom(raw: string, options: InlineRenderOptions, store: TokenStore): string {
  const wl = parseWikilinks(raw)[0]
  if (!wl) return store.put(escapeHtml(raw), raw)
  let resolvedTitle: string | null = null
  const hasResolver = typeof options.wikilinkTitle === 'function'
  if (hasResolver) {
    try {
      resolvedTitle = options.wikilinkTitle!(wl.linkpath, wl.subpath)
    } catch {
      resolvedTitle = null
    }
  }
  const unresolved = hasResolver ? !(typeof resolvedTitle === 'string' && resolvedTitle.length > 0) : false
  const fallback = wl.linkpath || (wl.subpath ? wl.subpath.replace(/^\^/, '') : '')
  const display =
    wl.alias && wl.alias.length > 0
      ? wl.alias
      : typeof resolvedTitle === 'string' && resolvedTitle.length > 0
        ? resolvedTitle
        : fallback
  const cls = unresolved ? 'rl-link is-unresolved' : 'rl-link'
  const html =
    `<span class="${cls}" data-rl-link="1" data-md="${escapeHtml(raw)}" data-linkpath="${escapeHtml(wl.linkpath)}"` +
    ` data-subpath="${escapeHtml(wl.subpath ?? '')}" contenteditable="false">${escapeHtml(display)}</span>`
  return store.put(html, display)
}

function renderMarkdownLinkAtom(raw: string, label: string, url: string, store: TokenStore): string {
  if (isSafeExternalUrl(url)) {
    const html =
      `<a class="rl-external-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"` +
      ` data-md="${escapeHtml(raw)}">${escapeHtml(label)}</a>`
    return store.put(html, label)
  }
  const html = `<span class="rl-link is-unsupported" data-rl-link="1" data-md="${escapeHtml(raw)}">${escapeHtml(label)}</span>`
  return store.put(html, label)
}

function processHtmlContainers(s: string, options: InlineRenderOptions, store: TokenStore, depth: number): string {
  if (depth > 16) return s
  let out = ''
  let cursor = 0
  while (cursor < s.length) {
    const rest = s.slice(cursor)
    const m = rest.match(RE_CONTAINER_OPEN)
    if (!m || typeof m.index !== 'number') {
      out += rest
      break
    }
    const start = cursor + m.index
    const tag = (m[1] ?? '').toLowerCase()
    const attrsRaw = m[2] ?? ''
    const openEnd = start + m[0].length
    if (/\/\s*$/.test(attrsRaw)) {
      out += s.slice(cursor, openEnd)
      cursor = openEnd
      continue
    }
    const close = findMatchingCloseTag(s, tag, openEnd)
    if (!close) {
      out += s.slice(cursor, openEnd)
      cursor = openEnd
      continue
    }
    const innerRaw = s.slice(openEnd, close.start)
    const innerHtml = renderCore(innerRaw, options, store, depth + 1)
    out += s.slice(cursor, start)
    let html: string
    if (innerHtml === '') {
      html = ''
    } else if (tag === 'u') {
      html = `<u>${innerHtml}</u>`
    } else if (tag === 's') {
      html = `<s>${innerHtml}</s>`
    } else if (tag === 'strong' || tag === 'b') {
      html = `<strong>${innerHtml}</strong>`
    } else if (tag === 'em' || tag === 'i') {
      html = `<em>${innerHtml}</em>`
    } else {
      const attrs = parseHtmlAttributes(attrsRaw)
      const style = sanitizeStyleText(attrs.style ?? '').css
      const isBold = splitClassList(attrs.class ?? '').includes('bold')
      const content = isBold ? `<strong>${innerHtml}</strong>` : innerHtml
      html = style ? `<span style="${escapeHtml(style)}">${content}</span>` : content
    }
    out += store.put(html, '')
    cursor = close.end
  }
  return out
}

function renderCore(s: string, options: InlineRenderOptions, store: TokenStore, depth: number): string {
  let text = s
  text = text.replace(ESCAPABLE_RE, (_full, ch: string) => store.put(escapeHtml(ch), ch))
  text = text.replace(RE_EMBED_G, (raw) => renderEmbedAtom(raw, options, store) ?? store.put(escapeHtml(raw), ''))
  text = text.replace(RE_IMAGE_G, (raw, alt: string, url: string) => renderImageAtom(raw, alt, url, store))
  text = text.replace(RE_WIKILINK_G, (raw) => renderWikilinkAtom(raw, options, store))
  text = text.replace(RE_LINK_G, (raw, label: string, url: string) => renderMarkdownLinkAtom(raw, label, url, store))
  text = text.replace(RE_BR_G, () => store.put('<br>', '\n'))
  text = processHtmlContainers(text, options, store, depth)
  let html = escapeHtml(decodeHtmlEntities(text))
  html = applyEmphasisHtml(html)
  if (options.breaks !== false) html = html.replace(/\n/g, '<br>')
  return html
}

/**
 * 行内 Markdown → 可渲染的安全 HTML。
 * - 原子双链输出 `span.rl-link[data-rl-link="1"][data-md]`（未解析加 `is-unresolved`）；
 * - `![[...]]` 的 `src` 由 `options.resolveEmbed` 注入且必须通过安全 URL 校验；
 * - 不安全外链（含 `http://file/...`）输出无 `href` 的 `span.rl-link.is-unsupported`。
 */
export function renderInlineMarkdown(markdown: string, options: InlineRenderOptions = {}): string {
  const src = String(markdown ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
  if (!src) return ''
  const store = createTokenStore()
  const core = renderCore(src, options, store, 0)
  return resolveTokens(core, store, 'html')
}

/** 行内 Markdown → 纯文本（双链取别名或目标名、图片嵌入为空、去格式标记、解码实体、trim）。 */
export function inlineMarkdownToText(markdown: string): string {
  const src = String(markdown ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
  if (!src) return ''
  const store = createTokenStore()
  const core = textCore(src, store, 0)
  return resolveTokens(core, store, 'text').trim()
}

function textContainers(s: string, store: TokenStore, depth: number): string {
  if (depth > 16) return s
  let out = ''
  let cursor = 0
  while (cursor < s.length) {
    const rest = s.slice(cursor)
    const m = rest.match(RE_CONTAINER_OPEN)
    if (!m || typeof m.index !== 'number') {
      out += rest
      break
    }
    const start = cursor + m.index
    const tag = (m[1] ?? '').toLowerCase()
    const attrsRaw = m[2] ?? ''
    const openEnd = start + m[0].length
    if (/\/\s*$/.test(attrsRaw)) {
      out += s.slice(cursor, openEnd)
      cursor = openEnd
      continue
    }
    const close = findMatchingCloseTag(s, tag, openEnd)
    if (!close) {
      out += s.slice(cursor, openEnd)
      cursor = openEnd
      continue
    }
    const innerRaw = s.slice(openEnd, close.start)
    const innerText = textCore(innerRaw, store, depth + 1)
    out += s.slice(cursor, start)
    out += store.put(escapeHtml(innerText), innerText)
    cursor = close.end
  }
  return out
}

function textCore(s: string, store: TokenStore, depth: number): string {
  let text = s
  text = text.replace(ESCAPABLE_RE, (_full, ch: string) => store.put(escapeHtml(ch), ch))
  text = text.replace(RE_EMBED_G, (raw) => (parseEmbed(raw) ? store.put('', '') : store.put(escapeHtml(raw), raw)))
  text = text.replace(RE_IMAGE_G, (_raw, alt: string) => {
    const altText = inlineMarkdownToText(alt)
    return store.put(escapeHtml(altText), altText)
  })
  text = text.replace(RE_WIKILINK_G, (raw) => {
    const wl = parseWikilinks(raw)[0]
    if (!wl) return store.put(escapeHtml(raw), raw)
    const display =
      wl.alias && wl.alias.length > 0
        ? wl.alias
        : wl.linkpath || (wl.subpath ? wl.subpath.replace(/^\^/, '') : '')
    return store.put(escapeHtml(display), display)
  })
  text = text.replace(RE_LINK_G, (_raw, label: string) => {
    const labelText = inlineMarkdownToText(label)
    return store.put(escapeHtml(labelText), labelText)
  })
  text = text.replace(RE_BR_G, () => store.put('\n', '\n'))
  text = textContainers(text, store, depth)
  // 未识别的原始 HTML 标签按标签剥除（保留内容）
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, '')
  text = decodeHtmlEntities(text)
  text = stripEmphasisMarkers(text)
  return text
}

/* ============================================================================
 * 五、HTML 清洗白名单（sanitizeInlineHtml / cleanInlineHtml 共用）
 * ========================================================================== */

interface HtmlTokenText {
  kind: 'text'
  value: string
}
interface HtmlTokenOpen {
  kind: 'open'
  name: string
  attrsRaw: string
  selfClosing: boolean
}
interface HtmlTokenClose {
  kind: 'close'
  name: string
}
type HtmlToken = HtmlTokenText | HtmlTokenOpen | HtmlTokenClose

const ALLOWED_INLINE_TAGS = new Set(['strong', 'em', 'b', 'i', 'u', 's', 'br', 'span', 'a', 'img'])
const VOID_HTML_TAGS = new Set([
  'br',
  'img',
  'input',
  'embed',
  'link',
  'meta',
  'base',
  'area',
  'col',
  'hr',
  'param',
  'source',
  'track',
  'wbr',
])
const DROP_HTML_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'template',
  'noscript',
  'link',
  'meta',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'optgroup',
  'canvas',
  'video',
  'audio',
  'source',
  'track',
  'frame',
  'frameset',
  'applet',
  'base',
  'title',
  'head',
  'body',
  'html',
  'xmp',
  'plaintext',
  'noembed',
  'noframes',
  'marquee',
])

function tokenizeHtml(html: string): HtmlToken[] {
  const s = String(html ?? '')
  const tokens: HtmlToken[] = []
  let i = 0
  while (i < s.length) {
    const lt = s.indexOf('<', i)
    if (lt < 0) {
      tokens.push({ kind: 'text', value: s.slice(i) })
      break
    }
    if (lt > i) tokens.push({ kind: 'text', value: s.slice(i, lt) })
    const rest = s.slice(lt)
    if (rest.startsWith('<!--')) {
      const end = s.indexOf('-->', lt + 4)
      i = end < 0 ? s.length : end + 3
      continue
    }
    if (/^<[!?]/.test(rest)) {
      const end = s.indexOf('>', lt + 2)
      i = end < 0 ? s.length : end + 1
      continue
    }
    const close = rest.match(/^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/)
    if (close) {
      tokens.push({ kind: 'close', name: (close[1] ?? '').toLowerCase() })
      i = lt + close[0].length
      continue
    }
    const open = rest.match(/^<([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/)
    if (open) {
      let attrsRaw = open[2] ?? ''
      let selfClosing = false
      if (/\/\s*$/.test(attrsRaw)) {
        selfClosing = true
        attrsRaw = attrsRaw.replace(/\/\s*$/, '')
      }
      tokens.push({ kind: 'open', name: (open[1] ?? '').toLowerCase(), attrsRaw, selfClosing })
      i = lt + open[0].length
      continue
    }
    tokens.push({ kind: 'text', value: '<' })
    i = lt + 1
  }
  return tokens
}

function sanitizeSpanOpen(attrs: Record<string, string>): string {
  const classTokens = splitClassList(attrs.class ?? '')
  const style = sanitizeStyleText(attrs.style ?? '').css
  if (classTokens.includes('rl-link')) {
    const dataMd = attrs['data-md'] ?? ''
    if (WIKILINK_RAW_RE.test(dataMd)) {
      const wl = parseWikilinks(dataMd)[0]
      if (wl) {
        const cls = classTokens.includes('is-unresolved') ? 'rl-link is-unresolved' : 'rl-link'
        return (
          `<span class="${cls}" data-rl-link="1" data-md="${escapeHtml(dataMd)}"` +
          ` data-linkpath="${escapeHtml(wl.linkpath)}" data-subpath="${escapeHtml(wl.subpath ?? '')}" contenteditable="false">`
        )
      }
    }
    if (MARKDOWN_LINK_RAW_RE.test(dataMd)) {
      return `<span class="rl-link is-unsupported" data-rl-link="1" data-md="${escapeHtml(dataMd)}" contenteditable="false">`
    }
    // 伪造 / 畸形原子：降级为普通 span（保留安全样式）
    return style ? `<span style="${escapeHtml(style)}">` : '<span>'
  }
  return style ? `<span style="${escapeHtml(style)}">` : '<span>'
}

function sanitizeAnchorOpen(attrs: Record<string, string>): string | null {
  const classTokens = splitClassList(attrs.class ?? '')
  if (!classTokens.includes('rl-external-link')) return null
  const href = attrs.href ?? ''
  if (!isSafeExternalUrl(href)) return null
  const dataMd = attrs['data-md'] ?? ''
  if (!MARKDOWN_LINK_RAW_RE.test(dataMd)) return null
  const urlInMd = dataMd.match(MARKDOWN_LINK_URL_RE)?.[1] ?? ''
  if (urlInMd !== href) return null
  return (
    `<a class="rl-external-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"` +
    ` data-md="${escapeHtml(dataMd)}" contenteditable="false">`
  )
}

function sanitizeImgOpen(attrsRaw: string): string | null {
  const attrs = parseHtmlAttributes(attrsRaw)
  const classTokens = splitClassList(attrs.class ?? '')
  if (!classTokens.includes('rl-image')) return null
  let out = '<img class="rl-image"'
  const src = attrs.src ?? ''
  if (src && (isSafeImageUrl(src) || isSafeResourceUrl(src))) out += ` src="${escapeHtml(src)}"`
  out += ` alt="${escapeHtml(attrs.alt ?? '')}"`
  const width = attrs.width ?? ''
  if (/^[1-9]\d{0,4}$/.test(width)) out += ` width="${width}"`
  const dataMd = attrs['data-md'] ?? ''
  if (dataMd && parseInlineImage(dataMd)) out += ` data-md="${escapeHtml(dataMd)}"`
  if (attrs['data-embed'] === '1') out += ' data-embed="1"'
  const target = attrs['data-target'] ?? ''
  if (target) out += ` data-target="${escapeHtml(target)}"`
  out += ' contenteditable="false">'
  return out
}

interface SanitizeFrame {
  name: string
  emit: boolean
}

/**
 * 行内 HTML 白名单清洗（纯字符串实现，无 DOM）。
 * - 允许标签：`strong, em, b, i, u, s, br, span, a, img`；
 * - `span.rl-link[data-md]`、`a.rl-external-link[href]`、`img.rl-image[src]` 按契约校验属性；
 * - 丢弃 script/iframe/object/embed/style/link/meta/form/input/svg 等及其内容，删除全部 `on*` 等未列出属性；
 * - 拒绝 `javascript:` / `data:text/html` / `vbscript:` URL 与 CSS `url()` / `expression` / `@import`。
 */
export function sanitizeInlineHtml(html: string): string {
  const tokens = tokenizeHtml(html)
  const out: string[] = []
  const frames: SanitizeFrame[] = []
  const skip: string[] = []

  for (const tok of tokens) {
    if (skip.length > 0) {
      const top = skip[skip.length - 1]
      if (tok.kind === 'open' && tok.name === top && !tok.selfClosing && !VOID_HTML_TAGS.has(tok.name)) {
        skip.push(top)
      } else if (tok.kind === 'close' && tok.name === top) {
        skip.pop()
      }
      continue
    }
    if (tok.kind === 'text') {
      out.push(tok.value.replace(/</g, '&lt;'))
      continue
    }
    if (tok.kind === 'open') {
      const name = tok.name
      if (DROP_HTML_TAGS.has(name)) {
        if (!VOID_HTML_TAGS.has(name) && !tok.selfClosing) skip.push(name)
        continue
      }
      if (!ALLOWED_INLINE_TAGS.has(name)) continue
      if (name === 'br') {
        out.push('<br>')
        continue
      }
      if (name === 'img') {
        const img = sanitizeImgOpen(tok.attrsRaw)
        if (img) out.push(img)
        continue
      }
      const attrs = parseHtmlAttributes(tok.attrsRaw)
      if (name === 'span') {
        out.push(sanitizeSpanOpen(attrs))
        frames.push({ name: 'span', emit: true })
        continue
      }
      if (name === 'a') {
        const anchor = sanitizeAnchorOpen(attrs)
        if (anchor) {
          out.push(anchor)
          frames.push({ name: 'a', emit: true })
        } else {
          frames.push({ name: 'a', emit: false })
        }
        continue
      }
      out.push(`<${name}>`)
      frames.push({ name, emit: true })
      continue
    }
    // close
    const name = tok.name
    for (let idx = frames.length - 1; idx >= 0; idx--) {
      if (frames[idx].name === name) {
        while (frames.length > idx) {
          const frame = frames.pop() as SanitizeFrame
          if (frame.emit) out.push(`</${frame.name}>`)
        }
        break
      }
    }
  }
  while (frames.length > 0) {
    const frame = frames.pop() as SanitizeFrame
    if (frame.emit) out.push(`</${frame.name}>`)
  }
  return out.join('')
}

/* ============================================================================
 * 六、normalizeInlineMarkdown（幂等整理）
 * ========================================================================== */

const NORMALIZE_ATOM_RE = /!\[\[[^\]\n]+\]\]|!\[[^\]]*\]\([^)\s]+\)|\[\[[^\[\]\n]+\]\]|\[[^\]\n]+\]\([^)\s]+\)/g

function wrapMarker(inner: string, marker: string): string {
  const core = inner.trim()
  if (!core) return inner
  if (core === inner) return `${marker}${core}${marker}`
  const lead = inner.slice(0, inner.indexOf(core))
  const trail = inner.slice(inner.indexOf(core) + core.length)
  return `${lead}${marker}${core}${marker}${trail}`
}

function replaceSpansToMarkdown(input: string): string {
  const spanRe = /<span\b((?:"[^"]*"|'[^']*'|[^>"'])*)>((?:(?!<span\b)[\s\S])*?)<\/span>/gi
  return input.replace(spanRe, (_full, attrsRaw: string, inner: string) => {
    const attrs = parseHtmlAttributes(attrsRaw)
    const style = sanitizeStyleText(attrs.style ?? '').css
    const isBold = splitClassList(attrs.class ?? '').includes('bold')
    if (!inner.trim()) return inner
    let content = isBold ? wrapMarker(inner, '**') : inner
    if (style) return `<span style="${escapeHtml(style)}">${content}</span>`
    return content
  })
}

/**
 * 行内 Markdown 幂等整理：合并相邻同格式、去空标签、统一 `***` 为外粗内斜；
 * 不改动 `$...$`、孤立 `*` 与受保护的双链/图片/链接原子。
 */
export function normalizeInlineMarkdown(markdown: string): string {
  const src = String(markdown ?? '').replace(/\u0000/g, '')
  if (!src) return ''
  const store = createTokenStore()
  let s = src.replace(ESCAPABLE_RE, (full) => store.put(full, full))
  s = s.replace(NORMALIZE_ATOM_RE, (full) => store.put(full, full))

  s = s.replace(/<br\s*\/?>/gi, '<br>')

  for (let pass = 0; pass < 10; pass++) {
    const before = s
    // 粗斜体嵌套 → 统一 ***
    s = s.replace(
      /<(strong|b)\b[^>]*>\s*<(em|i)\b[^>]*>([\s\S]*?)<\/(em|i)>\s*<\/(strong|b)>/gi,
      (_f, _o: string, _i: string, inner: string) => wrapMarker(inner, '***')
    )
    s = s.replace(
      /<(em|i)\b[^>]*>\s*<(strong|b)\b[^>]*>([\s\S]*?)<\/(strong|b)>\s*<\/(em|i)>/gi,
      (_f, _o: string, _i: string, inner: string) => wrapMarker(inner, '***')
    )
    // span → 保留安全样式 / class="bold" → ** / 否则剥壳
    s = replaceSpansToMarkdown(s)
    // 其它成对标签 → Markdown 标记
    s = s.replace(
      /<(strong|b)\b[^>]*>([\s\S]*?)<\/(strong|b)>/gi,
      (_f, _t: string, inner: string) => wrapMarker(inner, '**')
    )
    s = s.replace(
      /<(em|i)\b[^>]*>([\s\S]*?)<\/(em|i)>/gi,
      (_f, _t: string, inner: string) => wrapMarker(inner, '*')
    )
    s = s.replace(
      /<(s|del|strike)\b[^>]*>([\s\S]*?)<\/(s|del|strike)>/gi,
      (_f, _t: string, inner: string) => wrapMarker(inner, '~~')
    )
    // 清理空标签 / 空标记
    s = s.replace(/<(u|s)\b[^>]*>\s*<\/\1>/gi, '')
    s = s.replace(/<span\b[^>]*>\s*<\/span>/gi, '')
    s = s.replace(/\*{4,}/g, '')
    s = s.replace(/~{4,}/g, '')
    // 合并相邻同格式
    s = s.replace(/\*\*([^*\n]+)\*\*\*\*([^*\n]+)\*\*/g, '**$1$2**')
    s = s.replace(/~~([^~\n]+)~~~~([^~\n]+)~~/g, '~~$1$2~~')
    // 仅合并紧邻（中间无空白/其它内容）的同格式标签，避免吞掉词间空格
    s = s.replace(/<u>([^<]*)<\/u><u>([^<]*)<\/u>/g, '<u>$1$2</u>')
    s = s.replace(
      /<span style="([^"]+)">([^<]*)<\/span><span style="\1">([^<]*)<\/span>/g,
      '<span style="$1">$2$3</span>'
    )
    if (s === before) break
  }

  return resolveTokens(s, store, 'html')
}

/* ============================================================================
 * 七、HTML → 行内 Markdown（token/树方式，无 DOM）
 * ========================================================================== */

interface HtmlDomText {
  type: 'text'
  value: string
}
interface HtmlDomElement {
  type: 'el'
  name: string
  attrs: Record<string, string>
  children: HtmlDomNode[]
}
type HtmlDomNode = HtmlDomText | HtmlDomElement

const BLOCK_HTML_TAGS = new Set([
  'div',
  'p',
  'li',
  'ul',
  'ol',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'aside',
  'nav',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'dl',
  'dt',
  'dd',
  'figure',
  'figcaption',
  'hr',
])

function buildHtmlTree(tokens: HtmlToken[]): HtmlDomNode[] {
  const rootChildren: HtmlDomNode[] = []
  const stack: Array<{ name: string; node: HtmlDomElement }> = []
  const push = (node: HtmlDomNode): void => {
    if (stack.length > 0) stack[stack.length - 1].node.children.push(node)
    else rootChildren.push(node)
  }
  for (const tok of tokens) {
    if (tok.kind === 'text') {
      push({ type: 'text', value: tok.value })
      continue
    }
    if (tok.kind === 'open') {
      const el: HtmlDomElement = {
        type: 'el',
        name: tok.name,
        attrs: parseHtmlAttributes(tok.attrsRaw),
        children: [],
      }
      push(el)
      if (!VOID_HTML_TAGS.has(tok.name) && !tok.selfClosing) stack.push({ name: tok.name, node: el })
      continue
    }
    if (VOID_HTML_TAGS.has(tok.name)) continue
    for (let idx = stack.length - 1; idx >= 0; idx--) {
      if (stack[idx].name === tok.name) {
        stack.length = idx
        break
      }
    }
  }
  return rootChildren
}

function collectDomText(nodes: HtmlDomNode[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.type === 'text') {
      out += decodeHtmlEntities(node.value).replace(/\u00a0/g, ' ')
    } else if (!DROP_HTML_TAGS.has(node.name)) {
      out += collectDomText(node.children)
    }
  }
  return out
}

function escapeActiveAsteriskRuns(input: string): string {
  const chars = input.split('')
  const active = new Array<boolean>(chars.length).fill(false)
  let i = 0
  while (i < chars.length) {
    if (chars[i] !== '*') {
      i++
      continue
    }
    let j = i
    while (j < chars.length && chars[j] === '*') j++
    const prev = i > 0 ? chars[i - 1] : ''
    const next = j < chars.length ? chars[j] : ''
    const prevSpace = prev === '' || /\s/.test(prev)
    const nextSpace = next === '' || /\s/.test(next)
    const activeRun = j - i >= 2 || !prevSpace || !nextSpace
    if (activeRun) {
      for (let k = i; k < j; k++) active[k] = true
    }
    i = j
  }
  return chars.map((c, idx) => (active[idx] ? '\\*' : c)).join('')
}

const LINK_LIKE_RE = /!\[\[[^\]\n]+\]\]|!\[[^\]]*\]\([^)\s]+\)|\[\[[^\[\]\n]+\]\]|\[[^\]\n]+\]\([^)\s]+\)/g

function escapeMarkdownText(text: string): string {
  if (!text) return ''
  // 1. 反斜杠
  let out = text.replace(/\\/g, '\\\\')
  // 2. 链接 / 图片 / 双链 / 嵌入：转义前导 `[`
  out = out.replace(LINK_LIKE_RE, (m) => {
    const idx = m.startsWith('!') ? 1 : 0
    return m.slice(0, idx) + '\\' + m.slice(idx)
  })
  // 3. 类 HTML 标签的 `<`
  out = out.replace(/<(?=[a-zA-Z/!?])/g, '\\<')
  // 4. 形似实体引用的 `&`
  out = out.replace(/&(?=(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,10});)/g, '\\&')
  // 5. 下划线连写（__bold__）
  out = out.replace(/_{2,}/g, (run) => run.split('').map(() => '\\_').join(''))
  // 6. 波浪线连写（~~strike~~）
  out = out.replace(/~{2,}/g, (run) => run.split('').map(() => '\\~').join(''))
  // 7. 可能参与强调的星号
  out = escapeActiveAsteriskRuns(out)
  // 8. 行尾块 ID 形态（文本中的 ` ^id`）
  out = escapeBlockIdSuffix(out)
  return out
}

function escapeBlockIdSuffix(input: string): string {
  return input.replace(/(^|\s)\^([A-Za-z0-9-]+\s*)$/, (_m, ws: string, id: string) => `${ws}\\^${id}`)
}

function escapeLeadingBlockSyntax(md: string): string {
  let out = md
  if (/^#{1,6}\s/.test(out)) out = '\\' + out
  else if (/^[-*+](?:[ \t]|$)/.test(out)) out = '\\' + out
  else if (/^>/.test(out)) out = '\\' + out
  // 注意：不转义图片/嵌入形态——那来自 DOM 中的图片原子（应有语义即图片），
  // 文本节点里的字面 `![...]` 已在 escapeMarkdownText 中转义为 `!\[...]`。
  return out
}

function textNodeToMarkdown(raw: string): string {
  const decoded = decodeHtmlEntities(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b\u200c\u200d\ufeff]/g, '')
    .replace(/\r\n?/g, '\n')
  return decoded.split('\n').map(escapeMarkdownText).join('<br>')
}

function wrapEmphasis(inner: string, marker: string): string {
  if (!inner || !inner.trim()) return inner
  return wrapMarker(inner, marker)
}

function convertImgElement(el: HtmlDomElement): string {
  const attrs = el.attrs
  const dataMd = attrs['data-md']
  if (typeof dataMd === 'string' && parseInlineImage(dataMd)) return dataMd
  const target = String(attrs['data-target'] ?? '').trim()
  if (attrs['data-embed'] === '1' || target) {
    if (target) {
      const widthRaw = attrs.width ?? ''
      const width = /^[1-9]\d{0,4}$/.test(widthRaw) ? widthRaw : ''
      return `![[${target}${width ? `|${width}` : ''}]]`
    }
  }
  const src = String(attrs.src ?? '').trim()
  if (src && isSafeImageUrl(src)) {
    const alt = String(attrs.alt ?? '')
      .replace(/[\[\]\r\n]/g, '')
      .trim()
    return `![${alt}](${src})`
  }
  return ''
}

function convertAnchorElement(el: HtmlDomElement): string {
  const attrs = el.attrs
  const href = String(attrs.href ?? '').trim()
  const dataMd = attrs['data-md']
  if (typeof dataMd === 'string' && MARKDOWN_LINK_RAW_RE.test(dataMd)) {
    const url = dataMd.match(MARKDOWN_LINK_URL_RE)?.[1] ?? ''
    // 仅在 data-md 安全且与 href 一致（或未提供 href）时信任 data-md
    if (url && isSafeExternalUrl(url) && (href === '' || href === url)) return dataMd
  }
  const inner = serializeDomChildren(el.children)
  if (href && isSafeExternalUrl(href)) {
    const label = inner.replace(/[\[\]]/g, '').trim() || href
    return `[${label}](${href})`
  }
  return inner
}

function convertDomNode(node: HtmlDomNode): string {
  if (node.type === 'text') return textNodeToMarkdown(node.value)
  const el = node
  const name = el.name
  if (DROP_HTML_TAGS.has(name)) return ''
  const attrs = el.attrs

  if (name === 'img') return convertImgElement(el)

  if (name === 'a') return convertAnchorElement(el)

  // 原子双链 / 不支持链接 span
  if (name === 'span' && (splitClassList(attrs.class ?? '').includes('rl-link') || 'data-rl-link' in attrs || 'data-wikilink' in attrs)) {
    const dataMd = attrs['data-md']
    if (typeof dataMd === 'string' && (WIKILINK_RAW_RE.test(dataMd) || MARKDOWN_LINK_RAW_RE.test(dataMd))) {
      return dataMd
    }
    const wikilinkRaw = attrs['data-wikilink']
    if (typeof wikilinkRaw === 'string' && (WIKILINK_RAW_RE.test(wikilinkRaw) || /^!\[\[[^\]]+\]\]$/.test(wikilinkRaw))) {
      return wikilinkRaw
    }
    if (typeof attrs['data-linkpath'] === 'string' || typeof attrs['data-subpath'] === 'string') {
      const linkpath = String(attrs['data-linkpath'] ?? '').trim()
      const subpath = String(attrs['data-subpath'] ?? '').trim()
      const display = collectDomText(el.children).replace(/[\[\]|#\n]/g, '').trim()
      const target = `${linkpath}${subpath ? `#${subpath}` : ''}`
      if (target) return `[[${target}${display ? `|${display}` : ''}]]`
    }
  }

  if (name === 'br') return '<br>'
  if (name === 'hr') return ''

  const inner = serializeDomChildren(el.children)

  if (name === 'strong' || name === 'b') return wrapEmphasis(inner, '**')
  if (name === 'em' || name === 'i') return wrapEmphasis(inner, '*')
  if (name === 'u' || name === 'ins') return inner.trim() ? `<u>${inner}</u>` : inner
  if (name === 's' || name === 'strike' || name === 'del') return wrapEmphasis(inner, '~~')

  if (name === 'span') {
    if (splitClassList(attrs.class ?? '').includes('bold')) return wrapEmphasis(inner, '**')
    const css = sanitizeStyleText(attrs.style ?? '').css
    if (css) return inner.trim() ? `<span style="${css}">${inner}</span>` : inner
    return inner
  }

  if (name === 'font') {
    const color = String(attrs.color ?? '').trim()
    if (isSafeCssColor(color)) return inner.trim() ? `<span style="color:${color}">${inner}</span>` : inner
    return inner
  }

  return inner
}

function serializeDomChildren(nodes: HtmlDomNode[]): string {
  let result = ''
  let lastWasBlock = false
  for (const node of nodes) {
    if (node.type === 'el' && DROP_HTML_TAGS.has(node.name)) continue
    // 块级元素之间仅含换行的排版空白不算内容
    if (node.type === 'text' && node.value.includes('\n') && /^\s*$/.test(node.value)) continue
    const isBlock = node.type === 'el' && BLOCK_HTML_TAGS.has(node.name)
    const part = isBlock ? serializeDomChildren(node.children) : convertDomNode(node)
    if (part === '') continue
    if (isBlock) {
      if (result && !result.endsWith('<br>')) result += '<br>'
      result += part
      lastWasBlock = true
    } else {
      if (lastWasBlock) {
        if (result && !result.endsWith('<br>')) result += '<br>'
        lastWasBlock = false
      }
      result += part
    }
  }
  return result
}

/**
 * contenteditable 富文本 HTML → 行内 Markdown。
 * token/树方式解析（零 DOM）：原子元素直接输出 `data-md`；格式标签输出 `**`/`*`/`~~`/`<u>`/颜色 span；
 * `<br>` 输出 `<br>`；`div/p` 等块边界以 `<br>` 分隔；文本节点做最小必要转义；最终经
 * `normalizeInlineMarkdown` 幂等整理并转义行首块语法。
 */
export function htmlToMarkdownInline(html: string): string {
  const src = String(html ?? '')
  if (!src) return ''
  const tokens = tokenizeHtml(src)
  const nodes = buildHtmlTree(tokens)
  let md = serializeDomChildren(nodes)
  md = md.replace(/^(?:<br>)+/, '').replace(/(?:<br>)+$/, '')
  md = md.trim()
  md = normalizeInlineMarkdown(md)
  md = escapeLeadingBlockSyntax(md)
  md = escapeBlockIdSuffix(md)
  return md.trim()
}

/* ============================================================================
 * 八、兼容别名（需求 / 视图侧常用命名）
 * ========================================================================== */

/** `renderInlineMarkdown` 的别名。 */
export const markdownInlineToHtml = renderInlineMarkdown
/** `inlineMarkdownToText` 的别名。 */
export const plainTextFromMarkdown = inlineMarkdownToText
/** `sanitizeInlineHtml` 的别名。 */
export const sanitizeLoreHtml = sanitizeInlineHtml
