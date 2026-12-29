<script lang="ts">
/**
 * 行内富文本编辑器（InlineRichText）与节点大纲共享编辑运行时。
 *
 * 1. 组件本身：`contenteditable` 富文本行内编辑
 *    - Markdown ↔ DOM 通过 `core/inline-markdown` 双向转换：载入用 store 生成的 `node.html`（或
 *      `renderInlineMarkdown(markdown, { resolveEmbed })`），保存用 `htmlToMarkdownInline(innerHTML)`；
 *    - 输入防抖（160ms）写入 `store.updateNodeMarkdown(docPath, uid, markdown)`（默认 text group 合并撤销）；
 *      失焦 / 结构操作前立即冲刷；store 以内容不变式 I6 拒绝时恢复上一次内容并提示；
 *    - 严格 IME 保护：`compositionstart/end` + `isComposing` + `keyCode === 229`，组合输入期间不写回、不触发快捷键；
 *    - 键盘：Enter 拆分并新建同级，Shift+Enter 批注、Alt+Enter 软换行、Tab/Shift+Tab 降级/升级、
 *      Alt+↑/↓ 移动、行首 Backspace 合并/升级、↑/↓ 跨行、Ctrl+Z/Y 撤销重做、
 *      Ctrl/Cmd+B/I/U 格式；`[[` 触发链接选择器（`openLinkPicker`，replaceRange 为源节点 markdown 偏移）；
 *    - 粘贴：图片文件 → `store.importImage`；多行文本 → `store.pastePlainText`；单行文本 → 光标处插入；
 *    - 点击原子链接/外链走 `common/link-click.ts::handleLoreHtmlClick`（外链 `window.open`，双链 `store.openLink`）。
 *
 * 2. 共享运行时（供 WriteView / WriteRow / WriteToolbar / LinkPicker / ContextMenu 引用）：
 *    - 编辑器注册与冲刷（`flushLoreEditor` / `flushAllLoreEditors`）；
 *    - 选区格式操作（`applyLoreInlineOp` / `transformNodeMarkdown`）：手动 DOM 选区算法，不依赖 `execCommand`
 *      的 HTML 产物（折叠光标下的 B/I/U/S 才回退 `execCommand` 以进入「下一次输入」状态）；
 *    - 光标单位计数（原子链接/图片/`<br>` 各计 1，文本按长度；`loreCaretOffset` 与 `setLoreCaret` 一致）；
 *    - 行焦点定位（`focusLoreRow` / `revealAndFocusLoreRow` / `requestLoreReveal`）；
 *    - 拖拽状态与落点引擎（圆点按住拖动 → before / after / inside / 根级末尾 + 边缘自动滚动 → `store.moveNode`）；
 *    - 图片导入（`importLoreImageFiles`）与文本解码（`decodeLoreText`）；
 *    - 共享响应式状态（`loreEditorState` / `writeDragState` / `writeDom`）；
 *    - 浮层单例归属（`useOverlayOwner`）：WriteView / LoreShell 同时挂载 LinkPicker 时只渲染一份。
 */
import {
  reactive as vueReactive,
  ref as vueRef,
  watch as vueWatch,
  nextTick as vueNextTick,
  onBeforeUnmount as vueOnBeforeUnmount,
  type Ref as VueRef,
} from 'vue'
import { Notice } from 'obsidian'
import type { LoreStore } from '../core/contracts'
import type { ImageImportResult, LoreNode } from '../core/types'
import { MAX_IMAGE_BYTES } from '../core/constants'
import { htmlToMarkdownInline, renderInlineMarkdown } from '../core/inline-markdown'
import { loreDescendants, lorePathIds } from '../core/tree'
import { handleLoreHtmlClick } from './common/link-click'

/* ============================================================================
 * 一、类型与共享状态
 * ========================================================================== */

export type InlineFormatCommand = 'bold' | 'italic' | 'underline' | 'strike'

export type InlineOp =
  | { kind: 'format'; command: InlineFormatCommand }
  | { kind: 'color'; value: string }
  | { kind: 'clear-color' }
  | { kind: 'background'; value: string }
  | { kind: 'clear-background' }
  | { kind: 'clear-format' }

export type LoreDropMode = 'before' | 'after' | 'inside' | 'root'

export interface LoreEditorState {
  docPath: string | null
  uid: string | null
  focused: boolean
  composing: boolean
  hasSelection: boolean
  selectedText: string
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  /** 当前选区/光标处文字颜色（规范小写 hex，无则 ''）。 */
  color: string
  /** 当前选区/光标处底色（规范小写 hex，无则 ''）。 */
  background: string
}

/** 工具栏读取的当前选区/焦点编辑器状态（随选区与节点变化）。 */
export const loreEditorState = vueReactive<LoreEditorState>({
  docPath: null,
  uid: null,
  focused: false,
  composing: false,
  hasSelection: false,
  selectedText: '',
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  color: '',
  background: '',
})

/** 当前挂载的大纲 DOM（WriteView 注册；供焦点定位、跨行移动、拖拽落点与选区状态识别使用）。 */
export const writeDom = vueReactive<{
  container: HTMLElement | null
  scroller: HTMLElement | null
  docPath: string | null
  neighbor: ((uid: string, dir: number) => string | undefined) | null
}>({ container: null, scroller: null, docPath: null, neighbor: null })

// 连续上下移动时穿过短行也保留原来的屏幕列。
let verticalColumn: { field: HTMLElement; x: number } | null = null

/** 请求滚动/展开/渲染到某一行（WriteView 监听后挂载目标行、展开祖先并清理搜索筛选）。 */
export const writeRevealRequest = vueReactive<{ uid: string; nonce: number }>({ uid: '', nonce: 0 })

export function requestLoreReveal(uid: string): void {
  if (!uid) return
  writeRevealRequest.uid = uid
  writeRevealRequest.nonce += 1
}

export interface WriteDragState {
  active: boolean
  dragging: boolean
  sourceUid: string | null
  targetUid: string | null
  mode: LoreDropMode | null
  /** 最近一次拖拽结束时间（用于抑制拖拽后的 click）。 */
  lastEndAt: number
}

export const writeDragState = vueReactive<WriteDragState>({
  active: false,
  dragging: false,
  sourceUid: null,
  targetUid: null,
  mode: null,
  lastEndAt: 0,
})

/* ------------------------------ 轻提示 ------------------------------ */

let lastHintText = ''
let lastHintAt = 0

/** 统一轻提示（Obsidian Notice；相同文案 800ms 内去重避免刷屏）。无运行时（测试）时回退 console。 */
export function showLoreHint(message: string): void {
  const text = String(message ?? '').trim()
  if (!text) return
  const now = Date.now()
  if (text === lastHintText && now - lastHintAt < 800) return
  lastHintText = text
  lastHintAt = now
  try {
    new Notice(text)
  } catch {
    console.warn('[reverie-lore]', text)
  }
}

/* ============================================================================
 * 二、编辑器注册 / 冲刷
 * ========================================================================== */

export interface LoreEditorHandle {
  el: () => HTMLElement | null
  flush: (options?: { group?: string | null }) => boolean
}

const editorRegistry = new Map<string, LoreEditorHandle>()

export function loreEditorKey(docPath: string, uid: string): string {
  return `${docPath}\u0000${uid}`
}

export function registerLoreEditor(docPath: string, uid: string, handle: LoreEditorHandle): () => void {
  const key = loreEditorKey(docPath, uid)
  editorRegistry.set(key, handle)
  return () => {
    if (editorRegistry.get(key) === handle) editorRegistry.delete(key)
  }
}

export function findLoreEditor(docPath: string, uid: string): HTMLElement | null {
  const handle = editorRegistry.get(loreEditorKey(docPath, uid))
  return handle ? handle.el() : null
}

export function flushLoreEditor(docPath: string, uid: string, options?: { group?: string | null }): boolean {
  const handle = editorRegistry.get(loreEditorKey(docPath, uid))
  return handle ? handle.flush(options) : true
}

export function flushAllLoreEditors(options?: { group?: string | null }): boolean {
  let ok = true
  for (const handle of Array.from(editorRegistry.values())) {
    if (!handle.flush(options)) ok = false
  }
  return ok
}

/* ============================================================================
 * 三、HTML / Markdown 转换与文本解码
 * ========================================================================== */

/** 节点展示 HTML：优先 store 生成的清洗后 `node.html`；为空时按 markdown 渲染（带嵌入解析）。 */
export function editorHtmlOf(node: LoreNode, docPath: string, store: LoreStore): string {
  if (node.html) return node.html
  if (!node.markdown) return ''
  return renderInlineMarkdown(node.markdown, {
    resolveEmbed: (target: string) => store.resolveEmbed(target, docPath),
  })
}

/** contenteditable DOM → 行内 Markdown（`htmlToMarkdownInline` 内部按白名单处理颜色/原子/块边界）。 */
export function readEditorMarkdown(el: HTMLElement): string {
  // Chromium 会把最后一个格式化字符替换为 <strong><br></strong> 等占位内容。
  if (editorIsBlank(el)) return ''
  return htmlToMarkdownInline(el.innerHTML).trim()
}

function editorIsBlank(el: HTMLElement): boolean {
  return !el.textContent?.replace(/[\s\u200b\ufeff]/g, '') && !el.querySelector('img, .rl-link, a[data-md]')
}

/** 解码导入文本：BOM 优先（UTF-16LE/BE、UTF-8），否则 UTF-8 严格解码失败回退 GB18030。 */
export function decodeLoreText(bytes: Uint8Array): string {
  if (!bytes || !bytes.length) return ''
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3))
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
}

/* ============================================================================
 * 四、光标 / 选区单位（原子按 1 计）
 * ========================================================================== */

function isAtomElement(el: Element): boolean {
  const tag = el.tagName
  if (tag === 'IMG') return true
  if (tag === 'BR') return false
  if (el.getAttribute('contenteditable') === 'false') return true
  return el.matches('span[data-rl-link], span.rl-link, a.rl-external-link')
}

function isProtectedAtom(el: Element): boolean {
  if (el.tagName === 'IMG' || el.tagName === 'BR') return true
  if (el.classList.contains('rl-link') || el.hasAttribute('data-rl-link')) return true
  if (el.classList.contains('rl-external-link')) return true
  if (el.getAttribute('contenteditable') === 'false') return true
  return false
}

/** 计长：文本节点按 `data.length`；`<br>` / `<img>` / 原子链接 / `[contenteditable=false]` 各计 1。 */
export function countDomUnits(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) return (node as Text).data.length
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element
    if (el.tagName === 'BR' || el.tagName === 'IMG') return 1
    if (isAtomElement(el)) return 1
  }
  let total = 0
  for (let child = node.firstChild; child; child = child.nextSibling) total += countDomUnits(child)
  return total
}

export function totalEditorUnits(el: HTMLElement): number {
  return countDomUnits(el)
}

/** 当前选区起点在编辑器内的字符单位偏移（无选区或不在编辑器内返回 0）。 */
export function loreCaretOffset(el: HTMLElement): number {
  if (typeof window === 'undefined') return 0
  const sel = window.getSelection()
  if (!sel || !sel.rangeCount) return 0
  const range = sel.getRangeAt(0)
  if (!el.contains(range.startContainer)) return 0
  const before = document.createRange()
  before.selectNodeContents(el)
  try {
    before.setEnd(range.startContainer, range.startOffset)
  } catch {
    return 0
  }
  return countDomUnits(before.cloneContents())
}

/** 设置光标（`start` / `end` / 字符单位偏移）；与 `loreCaretOffset` 计数规则一致。 */
export function setLoreCaret(el: HTMLElement, offset: number | 'start' | 'end'): void {
  if (!el) return
  try {
    el.focus({ preventScroll: true })
  } catch {
    el.focus()
  }
  const sel = window.getSelection()
  if (!sel) return
  const range = document.createRange()
  if (offset === 'start') {
    range.selectNodeContents(el)
    range.collapse(true)
    sel.removeAllRanges()
    sel.addRange(range)
    return
  }
  if (offset === 'end' || !Number.isFinite(offset)) {
    range.selectNodeContents(el)
    range.collapse(false)
    sel.removeAllRanges()
    sel.addRange(range)
    return
  }
  let remaining = Math.max(0, Math.floor(offset))
  let placed = false
  const placeAtNode = (node: Node, after: boolean): void => {
    if (after) range.setStartAfter(node)
    else range.setStartBefore(node)
    range.collapse(true)
    placed = true
  }
  const walk = (node: Node): void => {
    if (placed) return
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node as Text
      const len = text.data.length
      if (remaining <= len) {
        range.setStart(text, remaining)
        range.collapse(true)
        placed = true
        return
      }
      remaining -= len
      return
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const elNode = node as Element
      if (elNode.tagName === 'BR' || elNode.tagName === 'IMG' || isAtomElement(elNode)) {
        if (remaining <= 0) {
          placeAtNode(elNode, false)
          return
        }
        remaining -= 1
        if (remaining === 0) placeAtNode(elNode, true)
        return
      }
    }
    for (let child = node.firstChild; child && !placed; child = child.nextSibling) walk(child)
  }
  walk(el)
  if (!placed) {
    range.selectNodeContents(el)
    range.collapse(false)
  }
  sel.removeAllRanges()
  sel.addRange(range)
}

/** 光标（或编辑器）的视口矩形，用于链接选择器定位。 */
export function caretClientRect(el: HTMLElement): DOMRect | null {
  if (typeof window === 'undefined') return null
  const sel = window.getSelection()
  if (sel && sel.rangeCount) {
    const range = sel.getRangeAt(0)
    if (el.contains(range.startContainer)) {
      const rects = range.getClientRects()
      if (rects.length) return rects[rects.length - 1] ?? null
      const rect = range.getBoundingClientRect()
      if (rect && (rect.width || rect.height)) return rect
    }
  }
  try {
    return el.getBoundingClientRect()
  } catch {
    return null
  }
}

/** 在光标处切分编辑器：返回光标左右两侧的行内 Markdown（不修改 DOM；选区非折叠时选中内容被丢弃）。 */
export function splitEditorAtSelection(el: HTMLElement): { before: string; after: string } | null {
  if (typeof window === 'undefined') return null
  const sel = window.getSelection()
  if (!sel || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  if (!el.contains(range.commonAncestorContainer)) return null
  const toMd = (r: Range): string => {
    const div = document.createElement('div')
    div.appendChild(r.cloneContents())
    return htmlToMarkdownInline(div.innerHTML).trim()
  }
  const beforeRange = document.createRange()
  beforeRange.selectNodeContents(el)
  try {
    beforeRange.setEnd(range.startContainer, range.startOffset)
  } catch {
    return null
  }
  const afterRange = document.createRange()
  afterRange.selectNodeContents(el)
  try {
    afterRange.setStart(range.endContainer, range.endOffset)
  } catch {
    return null
  }
  return { before: toMd(beforeRange), after: toMd(afterRange) }
}

function currentRangeIn(el: HTMLElement): Range | null {
  if (typeof window === 'undefined') return null
  const sel = window.getSelection()
  if (!sel || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  return el.contains(range.commonAncestorContainer) ? range : null
}

/** 在光标处插入纯文本（先删除选区）。 */
export function insertTextIntoEditor(el: HTMLElement, text: string): boolean {
  const range = currentRangeIn(el)
  if (!range) return false
  range.deleteContents()
  const node = document.createTextNode(text)
  range.insertNode(node)
  const next = document.createRange()
  next.setStart(node, node.data.length)
  next.collapse(true)
  const sel = window.getSelection()
  if (sel) {
    sel.removeAllRanges()
    sel.addRange(next)
  }
  return true
}

/** 在光标处插入软换行 `<br>`（尾部附零宽占位以便在新行显示光标；序列化时自动剥离）。 */
export function insertBreakIntoEditor(el: HTMLElement): boolean {
  const range = currentRangeIn(el)
  if (!range) return false
  range.deleteContents()
  const br = document.createElement('br')
  const zwsp = document.createTextNode('\u200b')
  const frag = document.createDocumentFragment()
  frag.appendChild(br)
  frag.appendChild(zwsp)
  range.insertNode(frag)
  const next = document.createRange()
  next.setStart(zwsp, 1)
  next.collapse(true)
  const sel = window.getSelection()
  if (sel) {
    sel.removeAllRanges()
    sel.addRange(next)
  }
  return true
}

/* ============================================================================
 * 五、选区格式算法（手动 DOM 操作，避免 execCommand 产物污染 Markdown）
 * ========================================================================== */

const FORMAT_TAG_MAP: Record<InlineFormatCommand, readonly string[]> = {
  bold: ['strong', 'b'],
  italic: ['em', 'i'],
  underline: ['u', 'ins'],
  strike: ['s', 'strike', 'del'],
}

const CLEAR_FORMAT_TAGS = new Set([
  'b',
  'strong',
  'i',
  'em',
  'u',
  'ins',
  's',
  'strike',
  'del',
  'mark',
  'font',
])

function unwrapElement(el: Element): void {
  const parent = el.parentNode
  if (!parent) return
  while (el.firstChild) parent.insertBefore(el.firstChild, el)
  parent.removeChild(el)
}

function unwrapTagsIn(container: Node, tags: readonly string[]): void {
  const walk = (parent: Node): void => {
    let child = parent.firstChild
    while (child) {
      const next = child.nextSibling
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element
        if (!isProtectedAtom(el)) {
          walk(el)
          if (tags.includes(el.tagName.toLowerCase())) unwrapElement(el)
        }
      }
      child = next
    }
  }
  walk(container)
}

function collectEditableTextNodes(root: HTMLElement, range: Range): Text[] {
  const out: Text[] = []
  if (range.collapsed) return out
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    const text = node as Text
    if (text.data.length > 0 && range.intersectsNode(text)) {
      const parent = text.parentElement
      if (!parent || !parent.closest('[contenteditable="false"]')) out.push(text)
    }
    node = walker.nextNode()
  }
  return out
}

function findFormatAncestor(node: Node, root: HTMLElement, tags: readonly string[]): HTMLElement | null {
  let el: HTMLElement | null =
    node.nodeType === Node.TEXT_NODE
      ? (node as Text).parentElement
      : node.nodeType === Node.ELEMENT_NODE
        ? (node as HTMLElement)
        : null
  while (el && el !== root) {
    if (isProtectedAtom(el)) return null
    if (tags.includes(el.tagName.toLowerCase())) return el
    el = el.parentElement
  }
  return null
}

function selectDomRange(first: Node, last: Node): void {
  if (typeof window === 'undefined') return
  const sel = window.getSelection()
  if (!sel) return
  const range = document.createRange()
  try {
    range.setStartBefore(first)
    range.setEndAfter(last)
    sel.removeAllRanges()
    sel.addRange(range)
  } catch {
    /* ignore */
  }
}

/**
 * 把 DOM 边界点（container, offset）拆分到 `root` 的子节点边界，返回 root 的子索引。
 * 拆分过程中被部分选中的行内格式元素拆成左右克隆（保持各自格式），从而让「提取选区 → 修改 → 插回」
 * 发生在 root 层级，避免插回后仍被原有格式外壳包裹（例如仅取消加粗一段加粗文字时又变回粗体）。
 */
function splitDomBoundaryToRoot(root: HTMLElement, container: Node, offset: number): number | null {
  let parent: Node | null
  let index: number
  if (container.nodeType === Node.TEXT_NODE) {
    const text = container as Text
    const len = text.data.length
    const off = Math.max(0, Math.min(len, Math.floor(offset)))
    if (off === 0) {
      parent = text.parentNode
      index = parent ? Array.prototype.indexOf.call(parent.childNodes, text) : -1
    } else if (off >= len) {
      parent = text.parentNode
      index = parent ? Array.prototype.indexOf.call(parent.childNodes, text) + 1 : -1
    } else {
      const right = text.splitText(off)
      parent = right.parentNode
      index = parent ? Array.prototype.indexOf.call(parent.childNodes, right) : -1
    }
  } else {
    parent = container
    index = Math.max(0, Math.floor(offset))
  }
  if (!parent) return null
  let guard = 0
  while (parent !== root && guard < 64) {
    guard += 1
    if (!parent || !root.contains(parent)) return null
    const p = parent as HTMLElement
    if (isProtectedAtom(p)) return null
    const gp = p.parentNode
    if (!gp) return null
    if (index <= 0) {
      parent = gp
      index = Array.prototype.indexOf.call(gp.childNodes, p)
      continue
    }
    if (index >= p.childNodes.length) {
      parent = gp
      index = Array.prototype.indexOf.call(gp.childNodes, p) + 1
      continue
    }
    const right = p.cloneNode(false) as HTMLElement
    while (p.childNodes.length > index) right.appendChild(p.childNodes[index]!)
    gp.insertBefore(right, p.nextSibling)
    parent = gp
    index = Array.prototype.indexOf.call(gp.childNodes, right)
  }
  if (parent !== root) return null
  return Math.max(0, Math.min(root.childNodes.length, index))
}

/**
 * 将选区边界拆分到 root 子节点边界（先拆开始边界，再拆结束边界；Range 为 live 会自动跟随）。
 * 返回 false 表示选区包含不可拆分的原子结构或已折叠，调用方应放弃本次 DOM 变换。
 */
function normalizeRangeToRoot(root: HTMLElement, range: Range): boolean {
  if (range.collapsed) return false
  try {
    // 1) 先按结束边界拆分（其移动的节点都在开始边界之后，不会影响开始边界）；
    // 2) 在 root 层结束边界处放临时注释节点作为锚点（开始边界拆分可能移动后续内容，纯下标会失效）；
    // 3) 再按开始边界拆分；
    // 4) 把 Range 收敛到 root 子节点边界后移除锚点。
    // 注意：移动含 Range 边界的节点会让该边界回退到移除点，因此这里不依赖结束边界的 live 更新。
    const endIndexInitial = splitDomBoundaryToRoot(root, range.endContainer, range.endOffset)
    if (endIndexInitial == null) return false
    const marker = document.createComment('rl-range-end')
    root.insertBefore(marker, root.childNodes[endIndexInitial] ?? null)
    const startIndex = splitDomBoundaryToRoot(root, range.startContainer, range.startOffset)
    if (startIndex == null) {
      root.removeChild(marker)
      return false
    }
    const markerIndex = Array.prototype.indexOf.call(root.childNodes, marker)
    root.removeChild(marker)
    const endIndex = markerIndex < 0 ? endIndexInitial : markerIndex
    if (endIndex <= startIndex) return false
    range.setStart(root, Math.max(0, Math.min(root.childNodes.length, startIndex)))
    range.setEnd(root, Math.max(0, Math.min(root.childNodes.length, endIndex)))
  } catch {
    return false
  }
  return !range.collapsed
}

function applyFormatToRange(
  root: HTMLElement,
  range: Range,
  command: InlineFormatCommand,
  live: boolean
): boolean {
  if (range.collapsed) return false
  const tags = FORMAT_TAG_MAP[command]
  const segments = collectEditableTextNodes(root, range)
  if (!segments.length) return false
  const allIn = segments.every((text) => Boolean(findFormatAncestor(text, root, tags)))
  if (!normalizeRangeToRoot(root, range)) return false
  const frag = range.extractContents()
  unwrapTagsIn(frag, tags)
  if (!allIn) {
    const wrapper = document.createElement(tags[0] ?? 'strong')
    while (frag.firstChild) wrapper.appendChild(frag.firstChild)
    if (!wrapper.firstChild) return false
    frag.appendChild(wrapper)
  }
  const first = frag.firstChild
  const last = frag.lastChild
  if (!first || !last) return false
  range.insertNode(frag)
  if (live) selectDomRange(first, last)
  return true
}

function removeStylePropFromElement(el: HTMLElement, prop: 'color' | 'background-color'): boolean {
  if (isProtectedAtom(el)) return false
  let changed = false
  const style = el.style
  if (style && style.getPropertyValue(prop)) {
    style.removeProperty(prop)
    changed = true
  }
  if (prop === 'color' && el.tagName === 'FONT' && el.hasAttribute('color')) {
    el.removeAttribute('color')
    changed = true
  }
  const styleAttr = el.getAttribute('style')
  if (styleAttr !== null && !styleAttr.trim()) el.removeAttribute('style')
  if (el.tagName === 'SPAN' && el.attributes.length === 0) unwrapElement(el)
  return changed
}

function stripStylePropIn(container: Node, prop: 'color' | 'background-color'): boolean {
  let changed = false
  const walk = (parent: Node): void => {
    let child = parent.firstChild
    while (child) {
      const next = child.nextSibling
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement
        if (!isProtectedAtom(el)) {
          walk(el)
          if (removeStylePropFromElement(el, prop)) changed = true
        }
      }
      child = next
    }
  }
  walk(container)
  return changed
}

function setColorInRange(
  root: HTMLElement,
  range: Range,
  prop: 'color' | 'background-color',
  value: string,
  live: boolean
): boolean {
  if (range.collapsed) return false
  const segments = collectEditableTextNodes(root, range)
  if (!segments.length) return false
  if (!normalizeRangeToRoot(root, range)) return false
  const frag = range.extractContents()
  stripStylePropIn(frag, prop)
  const span = document.createElement('span')
  span.setAttribute('style', `${prop}:${value}`)
  while (frag.firstChild) span.appendChild(frag.firstChild)
  if (!span.firstChild) return false
  const out = document.createDocumentFragment()
  out.appendChild(span)
  const first = out.firstChild
  const last = out.lastChild
  range.insertNode(out)
  if (live && first && last) selectDomRange(first, last)
  return true
}

function clearColorInRange(
  root: HTMLElement,
  range: Range,
  prop: 'color' | 'background-color',
  live: boolean
): boolean {
  if (range.collapsed) {
    const startEl =
      range.startContainer.nodeType === Node.TEXT_NODE
        ? (range.startContainer as Text).parentElement
        : range.startContainer.nodeType === Node.ELEMENT_NODE
          ? (range.startContainer as HTMLElement)
          : null
    let changed = false
    let el: HTMLElement | null = startEl
    while (el && el !== root) {
      if (isProtectedAtom(el)) break
      if (removeStylePropFromElement(el, prop)) changed = true
      el = el.parentElement
    }
    return changed
  }
  const segments = collectEditableTextNodes(root, range)
  if (!segments.length) return false
  if (!normalizeRangeToRoot(root, range)) return false
  const frag = range.extractContents()
  stripStylePropIn(frag, prop)
  const first = frag.firstChild
  const last = frag.lastChild
  if (!first || !last) return false
  range.insertNode(frag)
  if (live) selectDomRange(first, last)
  return true
}

function clearFormatInContainer(container: Node): boolean {
  let changed = false
  const walk = (parent: Node): void => {
    let child = parent.firstChild
    while (child) {
      const next = child.nextSibling
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement
        const tag = el.tagName.toLowerCase()
        if (isProtectedAtom(el) || tag === 'br') {
          child = next
          continue
        }
        walk(el)
        if (CLEAR_FORMAT_TAGS.has(tag)) {
          unwrapElement(el)
          changed = true
        } else if (tag === 'span') {
          el.removeAttribute('style')
          el.removeAttribute('class')
          if (el.attributes.length === 0) {
            unwrapElement(el)
            changed = true
          }
        } else {
          unwrapElement(el)
          changed = true
        }
      }
      child = next
    }
  }
  walk(container)
  return changed
}

function clearFormatInRange(root: HTMLElement, range: Range, live: boolean): boolean {
  if (range.collapsed) return false
  const segments = collectEditableTextNodes(root, range)
  if (!segments.length) return false
  if (!normalizeRangeToRoot(root, range)) return false
  const frag = range.extractContents()
  clearFormatInContainer(frag)
  const first = frag.firstChild
  const last = frag.lastChild
  if (!first || !last) return false
  range.insertNode(frag)
  if (live) selectDomRange(first, last)
  return true
}

export function applyOpToRange(root: HTMLElement, range: Range, op: InlineOp, live: boolean): boolean {
  if (op.kind === 'format') return applyFormatToRange(root, range, op.command, live)
  if (op.kind === 'color') return setColorInRange(root, range, 'color', op.value, live)
  if (op.kind === 'background') return setColorInRange(root, range, 'background-color', op.value, live)
  if (op.kind === 'clear-color') return clearColorInRange(root, range, 'color', live)
  if (op.kind === 'clear-background') return clearColorInRange(root, range, 'background-color', live)
  return clearFormatInRange(root, range, live)
}

/** 对节点整体（脱离 DOM 的副本）应用格式操作，返回新的行内 Markdown（图片节点返回 null）。 */
export function transformNodeMarkdown(
  node: LoreNode,
  docPath: string,
  store: LoreStore,
  op: InlineOp
): string | null {
  if (!node || node.blockType === 'image') return null
  const box = document.createElement('div')
  box.innerHTML = editorHtmlOf(node, docPath, store)
  const range = document.createRange()
  range.selectNodeContents(box)
  applyOpToRange(box, range, op, false)
  return htmlToMarkdownInline(box.innerHTML).trim()
}

function execCollapsedFormat(el: HTMLElement, command: InlineFormatCommand): boolean {
  const doc = document as Document & {
    execCommand?: (commandId: string, showUI?: boolean, value?: string) => boolean
  }
  if (typeof doc.execCommand !== 'function') return false
  try {
    el.focus({ preventScroll: true })
    doc.execCommand('styleWithCSS', false, 'false')
    return doc.execCommand(command === 'strike' ? 'strikeThrough' : command, false)
  } catch {
    return false
  }
}

/**
 * 对节点应用一次格式操作（工具栏 / 右键菜单 / 快捷键共用）：
 * - 选区非折叠且位于该行编辑器内 → 只改选区 DOM 并立即提交；
 * - 光标折叠：B/I/U/S 走 `execCommand` 进入「下一次输入」状态；清除颜色按桌面语义剥离光标祖先样式；
 *   其余（设色 / 底色 / 清除格式）落到整节点变换；
 * - 无活选区（如通过目录树/导图右键）→ 整节点变换后 `updateNodeMarkdown(..., { group: null })`。
 */
export function applyLoreInlineOp(store: LoreStore, docPath: string, uid: string, op: InlineOp): boolean {
  const node = store.getNode(docPath, uid)
  if (!node || node.blockType === 'image') return false
  const el = findLoreEditor(docPath, uid)
  const sel = typeof window !== 'undefined' ? window.getSelection() : null
  const liveRange =
    el && sel && sel.rangeCount > 0 && el.contains(sel.anchorNode) ? sel.getRangeAt(0) : null
  if (el && liveRange) {
    if (liveRange.collapsed) {
      if (op.kind === 'format') {
        if (execCollapsedFormat(el, op.command)) {
          refreshLoreEditorState()
          return true
        }
        return false
      }
      if (op.kind === 'clear-color' || op.kind === 'clear-background') {
        const prop = op.kind === 'clear-color' ? 'color' : 'background-color'
        const changed = clearColorInRange(el, liveRange, prop, true)
        if (changed) {
          flushLoreEditor(docPath, uid, { group: null })
          refreshLoreEditorState()
        }
        return changed
      }
      // 设色 / 底色 / 清除格式（折叠光标）→ 先落盘当前输入，再整节点变换
      if (!flushLoreEditor(docPath, uid)) return false
    } else {
      const changed = applyOpToRange(el, liveRange, op, true)
      if (changed) {
        flushLoreEditor(docPath, uid, { group: null })
        refreshLoreEditorState()
      }
      return changed
    }
  } else if (el) {
    if (!flushLoreEditor(docPath, uid)) return false
  }
  const fresh = store.getNode(docPath, uid)
  if (!fresh || fresh.blockType === 'image') return false
  const md = transformNodeMarkdown(fresh, docPath, store, op)
  if (md == null) return false
  if (md === fresh.markdown) return true
  const ok = store.updateNodeMarkdown(docPath, uid, md, { group: null })
  if (!ok) showLoreHint('格式无法写入该节点（内容在 Markdown 中无法表示）')
  refreshLoreEditorState()
  return ok
}

/* ============================================================================
 * 六、选区/焦点状态刷新（工具栏按钮状态）
 * ========================================================================== */

function normalizeCssColor(value: string): string {
  const raw = String(value ?? '').trim().toLowerCase()
  if (!raw) return ''
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw
  if (/^#[0-9a-f]{3}$/.test(raw)) return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`
  const m = raw.match(/^rgba?\(\s*(\d{1,3})[,\s]+(\d{1,3})[,\s]+(\d{1,3})/)
  if (m) {
    const toHex = (n: string | undefined): string =>
      Math.max(0, Math.min(255, Number(n ?? 0))).toString(16).padStart(2, '0')
    return `#${toHex(m[1])}${toHex(m[2])}${toHex(m[3])}`
  }
  return raw
}

function findColorAncestor(
  node: Node,
  root: HTMLElement,
  prop: 'color' | 'background-color'
): HTMLElement | null {
  let el: HTMLElement | null =
    node.nodeType === Node.TEXT_NODE
      ? (node as Text).parentElement
      : node.nodeType === Node.ELEMENT_NODE
        ? (node as HTMLElement)
        : null
  while (el && el !== root) {
    if (isProtectedAtom(el)) return null
    if (prop === 'color') {
      if (el.tagName === 'FONT' && el.hasAttribute('color')) return el
      if (el.style && el.style.getPropertyValue('color')) return el
    } else if (el.style && el.style.getPropertyValue('background-color')) {
      return el
    }
    el = el.parentElement
  }
  return null
}

function readColorOf(el: HTMLElement, prop: 'color' | 'background-color'): string {
  if (prop === 'color' && el.tagName === 'FONT' && el.hasAttribute('color')) {
    return normalizeCssColor(el.getAttribute('color') ?? '')
  }
  return normalizeCssColor(el.style.getPropertyValue(prop))
}

/** 刷新 `loreEditorState`（选区变化 / 聚焦 / 输入 / 按键后调用）。 */
export function refreshLoreEditorState(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const st = loreEditorState
  const sel = window.getSelection()
  const anchorNode = sel && sel.rangeCount > 0 ? sel.anchorNode : null
  const container = writeDom.container
  let field: HTMLElement | null = null
  if (anchorNode) {
    const anchorEl =
      anchorNode.nodeType === Node.TEXT_NODE
        ? anchorNode.parentElement
        : anchorNode.nodeType === Node.ELEMENT_NODE
          ? (anchorNode as HTMLElement)
          : null
    const candidate = anchorEl?.closest?.('.rl-row__text[contenteditable="true"]') as HTMLElement | null
    if (candidate && (!container || container.contains(candidate))) field = candidate
  }
  if (!field) {
    const active = document.activeElement as HTMLElement | null
    if (
      active &&
      active.matches?.('.rl-row__text[contenteditable="true"]') &&
      (!container || container.contains(active))
    ) {
      field = active
    }
  }
  if (!field) {
    st.focused = false
    st.docPath = null
    st.uid = null
    st.hasSelection = false
    st.selectedText = ''
    st.bold = false
    st.italic = false
    st.underline = false
    st.strike = false
    st.color = ''
    st.background = ''
    return
  }
  const row = field.closest('.rl-row[data-uid]') as HTMLElement | null
  st.uid = row?.dataset.uid ?? null
  st.docPath = row?.dataset.docPath ?? writeDom.docPath
  st.focused = document.activeElement === field || Boolean(sel && sel.rangeCount > 0 && field.contains(sel.anchorNode))
  const range = sel && sel.rangeCount > 0 && field.contains(sel.anchorNode) ? sel.getRangeAt(0) : null
  st.hasSelection = Boolean(range && !range.collapsed)
  st.selectedText = st.hasSelection && range ? range.toString() : ''
  if (!range) {
    st.bold = false
    st.italic = false
    st.underline = false
    st.strike = false
    st.color = ''
    st.background = ''
    return
  }
  const segments: Text[] = range.collapsed
    ? range.startContainer.nodeType === Node.TEXT_NODE
      ? [range.startContainer as Text]
      : []
    : collectEditableTextNodes(field, range)
  const caretEl =
    range.startContainer.nodeType === Node.TEXT_NODE
      ? (range.startContainer as Text).parentElement
      : range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : null
  const allFormatted = (tags: readonly string[]): boolean => {
    if (!segments.length) return caretEl ? Boolean(findFormatAncestor(caretEl, field!, tags)) : false
    return segments.every((text) => Boolean(findFormatAncestor(text, field!, tags)))
  }
  st.bold = allFormatted(FORMAT_TAG_MAP.bold)
  st.italic = allFormatted(FORMAT_TAG_MAP.italic)
  st.underline = allFormatted(FORMAT_TAG_MAP.underline)
  st.strike = allFormatted(FORMAT_TAG_MAP.strike)
  // 折叠光标 + execCommand 待生效状态
  if (range.collapsed && document.activeElement === field) {
    try {
      const doc = document as Document & { queryCommandState?: (commandId: string) => boolean }
      if (typeof doc.queryCommandState === 'function') {
        if (doc.queryCommandState('bold')) st.bold = true
        if (doc.queryCommandState('italic')) st.italic = true
        if (doc.queryCommandState('underline')) st.underline = true
        if (doc.queryCommandState('strikeThrough')) st.strike = true
      }
    } catch {
      /* ignore */
    }
  }
  const pickColor = (prop: 'color' | 'background-color'): string => {
    if (!segments.length) return ''
    let found = ''
    for (const text of segments) {
      const el = findColorAncestor(text, field!, prop)
      const color = el ? readColorOf(el, prop) : ''
      if (!color) return ''
      if (!found) found = color
      else if (found !== color) return ''
    }
    return found
  }
  st.color = pickColor('color')
  st.background = pickColor('background-color')
}

/* ============================================================================
 * 七、行焦点定位与祖先展开
 * ========================================================================== */

export function findRowTextEl(uid: string, container = writeDom.container): HTMLElement | null {
  if (!container || !uid) return null
  const rows = container.querySelectorAll<HTMLElement>('.rl-row[data-uid]')
  for (const row of Array.from(rows)) {
    if (row.dataset.uid === uid) return row.querySelector<HTMLElement>('.rl-row__text')
  }
  return null
}

export function focusLoreRow(
  uid: string,
  offset: number | 'start' | 'end' = 'end',
  options?: { reveal?: boolean }
): boolean {
  if (!uid) return false
  const el = findRowTextEl(uid)
  if (!el) return false
  if (options?.reveal !== false) {
    const row = el.closest('.rl-row') as HTMLElement | null
    try {
      row?.scrollIntoView({ block: 'nearest', behavior: 'auto' })
    } catch {
      /* ignore */
    }
  }
  setLoreCaret(el, offset)
  return true
}

/** 请求 WriteView 渲染目标行后聚焦（用于新建/拆分/导入/链接插入后的焦点转移）。 */
export async function revealAndFocusLoreRow(
  uid: string,
  offset: number | 'start' | 'end' = 'end'
): Promise<boolean> {
  if (!uid) return false
  requestLoreReveal(uid)
  await vueNextTick()
  if (focusLoreRow(uid, offset)) return true
  await vueNextTick()
  return focusLoreRow(uid, offset)
}

/** 展开指定节点（默认不含自身）的折叠祖先。 */
export function unfoldLoreAncestors(store: LoreStore, docPath: string, uid: string, includeSelf = false, scope?: string): void {
  const index = store.state.indexes[docPath]
  if (!index) return
  const folded = store.state.foldedByDoc[docPath]
  if (!folded || folded.size === 0) return
  const ids = lorePathIds(index, uid)
  if (scope && ids.includes(scope)) ids.splice(0, ids.indexOf(scope) + 1)
  if (!includeSelf) ids.pop()
  for (const id of ids) {
    if (folded.has(id)) store.setFold(docPath, id, false)
  }
}

/* ============================================================================
 * 八、行内链接点击委托
 * ========================================================================== */

/** v-html / contenteditable 内链接点击：交给 `common/link-click.ts`（外链 window.open，双链 store.openLink）。 */
export function openLoreHtmlClick(event: MouseEvent, docPath: string, store: LoreStore): boolean {
  try {
    return handleLoreHtmlClick(event, docPath, store)
  } catch (error) {
    console.warn('[reverie-lore] 链接点击处理失败', error)
    return false
  }
}

/* ============================================================================
 * 九、图片导入
 * ========================================================================== */

function extFromMime(mime: string): string {
  const m = String(mime ?? '').toLowerCase()
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg'
  if (m.includes('png')) return 'png'
  if (m.includes('gif')) return 'gif'
  if (m.includes('webp')) return 'webp'
  if (m.includes('svg')) return 'svg'
  if (m.includes('bmp')) return 'bmp'
  if (m.includes('avif')) return 'avif'
  return 'png'
}

/**
 * 批量导入图片（工具栏选择 / 剪贴板粘贴 / 拖入共用）：全部经 `store.importImage` 写入附件目录并在节点末尾插入 `![[...]]`。
 * - 目标节点为图片节点时新建同级空节点承接；无目标时新建根节点；全部失败时回滚新建的空节点。
 */
export async function importLoreImageFiles(
  files: readonly File[],
  docPath: string,
  store: LoreStore,
  targetUid: string | null,
  options?: { width?: number | null }
): Promise<ImageImportResult[]> {
  const list = Array.from(files || []).filter(Boolean)
  if (!list.length || !docPath || !store.state.docsByPath[docPath]) return []
  if (!flushAllLoreEditors()) return []
  const maxBytes = store.state.settings.maxImageBytes || MAX_IMAGE_BYTES
  let uid: string | null = null
  let createdUid: string | null = null
  const existingTarget = targetUid ? store.getNode(docPath, targetUid) : null
  if (existingTarget && existingTarget.blockType !== 'image') {
    uid = existingTarget.uid
  } else if (existingTarget) {
    createdUid = store.addSibling(docPath, existingTarget.uid, 'after', '')
    uid = createdUid
  } else {
    createdUid = store.addRoot(docPath, '')
    uid = createdUid
  }
  if (!uid) {
    showLoreHint('无法插入图片：当前位置不能新建节点')
    return []
  }
  const results: ImageImportResult[] = []
  for (const file of list) {
    const label = file.name || '剪贴板图片'
    if (file.size > maxBytes) {
      showLoreHint(`图片超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB）：${label}`)
      continue
    }
    let data: Uint8Array
    try {
      data = new Uint8Array(await file.arrayBuffer())
    } catch {
      showLoreHint(`读取图片失败：${label}`)
      continue
    }
    if (!data.byteLength) continue
    const mime = file.type || ''
    const fileName =
      file.name && /\.[A-Za-z0-9]+$/.test(file.name)
        ? file.name
        : `image-${Date.now()}.${extFromMime(mime)}`
    const result = await store.importImage(docPath, uid, {
      data,
      fileName,
      mime: mime || undefined,
      width: options?.width ?? null,
    })
    if (result) results.push(result)
    else showLoreHint(`插入图片失败：${fileName}（请检查图片格式或大小上限）`)
  }
  if (!results.length) {
    if (createdUid) store.deleteNode(docPath, createdUid)
    return []
  }
  unfoldLoreAncestors(store, docPath, uid)
  if (store.state.activeDocPath === docPath) void revealAndFocusLoreRow(uid, 'end')
  return results
}

/* ============================================================================
 * 十、拖拽引擎（圆点按住拖动：前后/内部/根级末尾 + 边缘自动滚动）
 * ========================================================================== */

interface DragCacheRow {
  uid: string
  top: number
  bottom: number
  left: number
  right: number
  blockType: LoreNode['blockType']
  descendant: boolean
}

interface DragSession {
  store: LoreStore
  docPath: string
  sourceUid: string
  startX: number
  startY: number
  pointerX: number
  pointerY: number
  dragged: boolean
  rows: DragCacheRow[]
  descendants: Set<string>
  raf: number | null
  keyHandler: ((event: KeyboardEvent) => void) | null
  blurHandler: (() => void) | null
  prevUserSelect: string | null
}

let dragSession: DragSession | null = null

function dragRows(container: HTMLElement, store: LoreStore, docPath: string, descendants: Set<string>) {
  const index = store.state.indexes[docPath]
  const rows: DragCacheRow[] = []
  const rowEls = container.querySelectorAll<HTMLElement>('.rl-row[data-uid]')
  for (const el of Array.from(rowEls)) {
    const uid = el.dataset.uid
    if (!uid) continue
    const rect = el.getBoundingClientRect()
    if (rect.height <= 0) continue
    const node = index?.byId.get(uid)
    rows.push({
      uid,
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      blockType: node?.blockType ?? 'bullet',
      descendant: descendants.has(uid),
    })
  }
  return rows
}

/** 自动滚动挂载新行后刷新落点，避免继续使用滚动前的坐标。 */
export function refreshDragRows() {
  const session = dragSession
  if (!session || !writeDom.container || !session.dragged) return
  session.rows = dragRows(writeDom.container, session.store, session.docPath, session.descendants)
  computeDropTarget(session)
}

function computeDropTarget(session: DragSession): void {
  const scroller = writeDom.scroller
  const scrollRect = scroller ? scroller.getBoundingClientRect() : null
  const rows = session.rows
  let targetUid: string | null = null
  let mode: LoreDropMode | null = null
  if (rows.length && scrollRect) {
    const withinX = session.pointerX >= scrollRect.left - 40 && session.pointerX <= scrollRect.right + 40
    if (withinX) {
      const y = session.pointerY
      if (y >= scrollRect.top && y <= scrollRect.bottom) {
        let hit: DragCacheRow | null = null
        for (const row of rows) {
          if (y >= row.top && y <= row.bottom) {
            hit = row
            break
          }
        }
        if (hit) {
          if (!hit.descendant) {
            targetUid = hit.uid
            const height = Math.max(1, hit.bottom - hit.top)
            const rel = (y - hit.top) / height
            if (hit.blockType === 'image') mode = rel < 0.5 ? 'before' : 'after'
            else if (rel < 0.28) mode = 'before'
            else if (rel > 0.72) mode = 'after'
            else mode = 'inside'
          }
        } else if (y > rows[rows.length - 1].bottom && scroller && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
          mode = 'root'
          targetUid = null
        } else if (y < rows[0].top && y >= rows[0].top - 40) {
          const first = rows.find((row) => !row.descendant)
          if (first) {
            targetUid = first.uid
            mode = 'before'
          }
        }
      }
    }
  }
  if (writeDragState.targetUid !== targetUid) writeDragState.targetUid = targetUid
  if (writeDragState.mode !== mode) writeDragState.mode = mode
  void session
}

function dragAutoScrollTick(): void {
  const session = dragSession
  if (!session) return
  session.raf = window.requestAnimationFrame(dragAutoScrollTick)
  if (!session.dragged) return
  const scroller = writeDom.scroller
  if (!scroller) return
  const rect = scroller.getBoundingClientRect()
  if (rect.height <= 0) return
  const edge = 56
  let delta = 0
  if (session.pointerY < rect.top + edge) {
    delta = -Math.ceil(((rect.top + edge - session.pointerY) / edge) * 16)
  } else if (session.pointerY > rect.bottom - edge) {
    delta = Math.ceil(((session.pointerY - (rect.bottom - edge)) / edge) * 16)
  }
  if (!delta) return
  delta = Math.max(-40, Math.min(40, delta))
  const before = scroller.scrollTop
  scroller.scrollTop = Math.max(0, before + delta)
  const actual = scroller.scrollTop - before
  if (actual !== 0) {
    for (const row of session.rows) {
      row.top -= actual
      row.bottom -= actual
    }
    computeDropTarget(session)
  }
}

function stopDragSession(): void {
  const session = dragSession
  if (!session) return
  if (session.raf != null) window.cancelAnimationFrame(session.raf)
  if (session.keyHandler) window.removeEventListener('keydown', session.keyHandler, true)
  if (session.blurHandler) window.removeEventListener('blur', session.blurHandler)
  if (session.prevUserSelect !== null && typeof document !== 'undefined') {
    document.body.style.userSelect = session.prevUserSelect
  }
  dragSession = null
  writeDragState.active = false
  writeDragState.dragging = false
  writeDragState.sourceUid = null
  writeDragState.targetUid = null
  writeDragState.mode = null
}

/** 开始一次圆点拖拽（尚未进入拖动状态，移动超过 4px 后才显示落点）。 */
export function beginLoreDrag(store: LoreStore, docPath: string, sourceUid: string, x: number, y: number): void {
  if (!sourceUid || !docPath) return
  stopDragSession()
  const container = writeDom.container
  if (!container) return
  const index = store.state.indexes[docPath]
  const descendants = new Set<string>([sourceUid])
  if (index) {
    for (const node of loreDescendants(index, sourceUid)) descendants.add(node.uid)
  }
  const rows = dragRows(container, store, docPath, descendants)
  if (!rows.length) return
  const keyHandler = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && dragSession) {
      event.preventDefault()
      event.stopPropagation()
      cancelLoreDrag()
    }
  }
  const blurHandler = (): void => cancelLoreDrag()
  const session: DragSession = {
    store,
    docPath,
    sourceUid,
    startX: x,
    startY: y,
    pointerX: x,
    pointerY: y,
    dragged: false,
    rows,
    descendants,
    raf: null,
    keyHandler,
    blurHandler,
    prevUserSelect: null,
  }
  dragSession = session
  writeDragState.active = true
  writeDragState.dragging = false
  writeDragState.sourceUid = sourceUid
  writeDragState.targetUid = null
  writeDragState.mode = null
  window.addEventListener('keydown', keyHandler, true)
  window.addEventListener('blur', blurHandler)
  session.raf = window.requestAnimationFrame(dragAutoScrollTick)
}

/** 更新指针位置（超过阈值后进入拖拽并实时计算落点）。 */
export function updateLoreDrag(x: number, y: number): void {
  const session = dragSession
  if (!session) return
  session.pointerX = x
  session.pointerY = y
  if (!session.dragged) {
    if (Math.hypot(x - session.startX, y - session.startY) < 4) return
    session.dragged = true
    writeDragState.dragging = true
    if (typeof document !== 'undefined') {
      session.prevUserSelect = document.body.style.userSelect
      document.body.style.userSelect = 'none'
    }
    try {
      window.getSelection()?.removeAllRanges()
    } catch {
      /* ignore */
    }
  }
  computeDropTarget(session)
}

/** 结束拖拽：松手调用 `store.moveNode`（内部经 `planLoreMove` + 可表达树校验），失败保持原位并提示。 */
export function finishLoreDrag(store: LoreStore, docPath: string): boolean {
  const session = dragSession
  if (!session) return false
  const targetUid = writeDragState.targetUid
  const mode = writeDragState.mode
  const dragged = session.dragged
  const sourceUid = session.sourceUid
  const descendants = session.descendants
  stopDragSession()
  if (!dragged) return false
  writeDragState.lastEndAt = Date.now()
  let ok = false
  if (mode === 'root') {
    ok = store.moveNode(docPath, sourceUid, null, 'root', { allowRoot: true })
  } else if (targetUid && mode && targetUid !== sourceUid && !descendants.has(targetUid)) {
    ok = store.moveNode(docPath, sourceUid, targetUid, mode, { allowRoot: true })
  }
  if (!ok && mode) showLoreHint('该位置在 Markdown 中无法表示，节点保持原位')
  return ok
}

export function cancelLoreDrag(): void {
  if (!dragSession) return
  const wasDragging = dragSession.dragged
  stopDragSession()
  if (wasDragging) writeDragState.lastEndAt = Date.now()
}

export function isLoreDragging(): boolean {
  return Boolean(dragSession)
}

/* ============================================================================
 * 十一、浮层单例归属（避免 WriteView 与外壳同时挂载 LinkPicker / ContextMenu 造成重复）
 * ========================================================================== */

const overlayOwners: Record<'linkPicker' | 'contextMenu', number> = { linkPicker: 0, contextMenu: 0 }
const overlayOwnerVersion = vueRef(0)
let overlaySlotSeq = 0

/**
 * 为 LinkPicker / ContextMenu 申请渲染归属：同一时刻仅第一个挂载者渲染；
 * 若它卸载，其余已挂载实例自动接管。
 */
export function useOverlayOwner(key: 'linkPicker' | 'contextMenu'): VueRef<boolean> {
  const mine = vueRef(false)
  const id = ++overlaySlotSeq
  const sync = (): void => {
    if (overlayOwners[key] === 0) {
      overlayOwners[key] = id
      mine.value = true
    } else {
      mine.value = overlayOwners[key] === id
    }
  }
  sync()
  vueWatch(overlayOwnerVersion, () => sync())
  vueOnBeforeUnmount(() => {
    if (overlayOwners[key] === id) {
      overlayOwners[key] = 0
      overlayOwnerVersion.value += 1
    }
  })
  return mine
}
</script>

<script setup lang="ts">
import { vLabel } from './common/label'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { DELETE_EMPTY_ROW, MERGE_ROW, PASTE_LINES, useLoreStore } from './lore-context'
import NodeAnnotation from './NodeAnnotation.vue'
import { loreSibling } from '../core/tree'

const props = defineProps<{
  docPath: string
  node: LoreNode
  placeholder?: string
  searchTokens?: readonly string[]
  searchHit?: boolean
}>()

const store = useLoreStore()
const elRef = ref<HTMLElement | null>(null)
const deleteEmptyRow = inject(DELETE_EMPTY_ROW)
const mergeRow = inject(MERGE_ROW)
const pasteLines = inject(PASTE_LINES)
const annotation = ref<InstanceType<typeof NodeAnnotation> | null>(null)
const annotationOpen = ref(false)

const INPUT_DEBOUNCE_MS = 160

let pendingTimer: ReturnType<typeof setTimeout> | null = null
let lastCommitted = props.node.markdown
let committedHtml: string | null = null
let composing = false
let pendingExternal = false
let unregister: (() => void) | null = null

/* ------------------------------ 搜索回退高亮（无 CSS.highlights 时） ------------------------------ */

function supportsCssHighlights(): boolean {
  const g = globalThis as unknown as { CSS?: { highlights?: unknown }; Highlight?: unknown }
  return typeof g.CSS?.highlights !== 'undefined' && typeof g.Highlight !== 'undefined'
}

function applyFallbackMarks(el: HTMLElement): void {
  if (supportsCssHighlights()) return
  const tokens = (props.searchTokens ?? []).map((t) => String(t || '').toLowerCase()).filter(Boolean)
  if (!props.searchHit || !tokens.length) return
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  let node = walker.nextNode()
  while (node) {
    const text = node as Text
    const parent = text.parentElement
    if (
      text.data &&
      parent &&
      parent.tagName !== 'MARK' &&
      !parent.closest('[contenteditable="false"]')
    ) {
      texts.push(text)
    }
    node = walker.nextNode()
  }
  for (const text of texts) {
    const raw = text.data
    const lower = raw.toLowerCase()
    const ranges: Array<[number, number]> = []
    for (const token of tokens) {
      let from = 0
      while (from < lower.length) {
        const idx = lower.indexOf(token, from)
        if (idx < 0) break
        ranges.push([idx, idx + token.length])
        from = idx + token.length
      }
    }
    if (!ranges.length) continue
    ranges.sort((a, b) => a[0] - b[0])
    const merged: Array<[number, number]> = []
    for (const r of ranges) {
      const last = merged[merged.length - 1]
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
      else merged.push([r[0], r[1]])
    }
    const frag = document.createDocumentFragment()
    let cursor = 0
    for (const [s, e] of merged) {
      if (s > cursor) frag.appendChild(document.createTextNode(raw.slice(cursor, s)))
      const mark = document.createElement('mark')
      mark.className = 'rl-search-mark'
      mark.textContent = raw.slice(s, e)
      frag.appendChild(mark)
      cursor = e
    }
    if (cursor < raw.length) frag.appendChild(document.createTextNode(raw.slice(cursor)))
    text.parentNode?.replaceChild(frag, text)
  }
}

function removeFallbackMarks(el: HTMLElement): void {
  const marks = el.querySelectorAll('mark.rl-search-mark')
  for (const mark of Array.from(marks)) unwrapElement(mark)
}

/* ------------------------------ DOM 同步与提交 ------------------------------ */

function domHtmlFor(node: LoreNode): string {
  return editorHtmlOf(node, props.docPath, store)
}

function postProcess(el: HTMLElement): void {
  el.querySelectorAll<HTMLElement>('span.rl-link').forEach((span) => {
    span.setAttribute('contenteditable', 'false')
  })
  el.querySelectorAll<HTMLElement>('a.rl-external-link').forEach((anchor) => {
    anchor.setAttribute('contenteditable', 'false')
  })
  el.querySelectorAll<HTMLImageElement>('img.rl-image').forEach((img) => {
    img.setAttribute('contenteditable', 'false')
    if (!img.getAttribute('src')) img.classList.add('is-missing')
  })
}

function syncDomFromNode(): void {
  const el = elRef.value
  if (!el) return
  const focused = document.activeElement === el
  const oldCaret = focused ? loreCaretOffset(el) : 0
  const oldTotal = focused ? totalEditorUnits(el) : 0
  const atEnd = focused && oldCaret >= oldTotal
  el.innerHTML = domHtmlFor(props.node)
  postProcess(el)
  applyFallbackMarks(el)
  committedHtml = focused ? el.innerHTML : null
  if (focused) setLoreCaret(el, atEnd ? 'end' : Math.min(oldCaret, totalEditorUnits(el)))
}

function cancelTimer(): void {
  if (pendingTimer != null) {
    clearTimeout(pendingTimer)
    pendingTimer = null
  }
}

function flushNow(options?: { group?: string | null }): boolean {
  cancelTimer()
  if (composing) return true
  const el = elRef.value
  if (!el) return true
  const uid = props.node.uid
  // 只进入批注时保留原行内语法，例如多行引用，不把展示用 <br> 反写进正文。
  if (el.innerHTML === committedHtml) return true
  const md = readEditorMarkdown(el)
  if (md === lastCommitted) return true
  const current = store.getNode(props.docPath, uid)
  if (!current) return false
  const updateOptions =
    options && Object.prototype.hasOwnProperty.call(options, 'group')
      ? options.group === undefined
        ? undefined
        : { group: options.group }
      : undefined
  const ok = store.updateNodeMarkdown(props.docPath, uid, md, updateOptions)
  if (!ok) {
    const fresh = store.getNode(props.docPath, uid) ?? current
    lastCommitted = fresh.markdown
    el.innerHTML = domHtmlFor(fresh)
    postProcess(el)
    applyFallbackMarks(el)
    if (document.activeElement === el) setLoreCaret(el, 'end')
    showLoreHint('该内容在当前节点类型下无法保存，已恢复为上一次内容')
    return false
  }
  const fresh = store.getNode(props.docPath, uid)
  lastCommitted = fresh?.markdown ?? md
  committedHtml = el.innerHTML
  return true
}

function scheduleFlush(): void {
  cancelTimer()
  pendingTimer = setTimeout(() => {
    pendingTimer = null
    flushNow()
  }, INPUT_DEBOUNCE_MS)
}

/* ------------------------------ 输入 / IME ------------------------------ */

function onInput(event: Event): void {
  verticalColumn = null
  const ev = event as InputEvent
  if (composing || ev.isComposing) return
  if (!detectLinkTrigger()) scheduleFlush()
  refreshLoreEditorState()
}

function onBeforeInput(event: Event): void {
  const ev = event as InputEvent
  if (ev.isComposing || ev.inputType === 'insertCompositionText') return
}

function onCompositionStart(): void {
  composing = true
  loreEditorState.composing = true
  cancelTimer()
}

function onCompositionEnd(): void {
  composing = false
  loreEditorState.composing = false
  void nextTick(() => {
    if (!elRef.value) return
    if (pendingExternal) {
      pendingExternal = false
      lastCommitted = props.node.markdown
      syncDomFromNode()
    }
    if (document.activeElement !== elRef.value) {
      flushNow()
      elRef.value.contentEditable = 'false'
    } else if (!detectLinkTrigger()) scheduleFlush()
    refreshLoreEditorState()
  })
}

/* ------------------------------ 焦点 / 失焦 ------------------------------ */

function activateEditor(event?: PointerEvent): void {
  const el = elRef.value
  if (!el || el.isContentEditable || (event && event.button !== 0) || (event?.target as Element | undefined)?.closest('a, .rl-link, img')) return
  el.contentEditable = 'true'
}

function onFocus(): void {
  const el = elRef.value
  if (!el) return
  activateEditor()
  if (!composing && lastCommitted !== props.node.markdown) {
    lastCommitted = props.node.markdown
    el.innerHTML = domHtmlFor(props.node)
    postProcess(el)
    applyFallbackMarks(el)
  }
  if (!composing && !pendingTimer) committedHtml = el.innerHTML
  if (store.state.activeDocPath === props.docPath && store.state.activeUid !== props.node.uid) {
    store.selectNode(props.docPath, props.node.uid, { recordHistory: false, reveal: false })
  }
  refreshLoreEditorState()
}

function onBlur(): void {
  if (composing) {
    window.setTimeout(() => {
      if (composing) return
      flushNow()
      refreshLoreEditorState()
    }, 0)
    return
  }
  const ok = flushNow()
  const el = elRef.value
  if (ok && el && lastCommitted === '' && el.innerHTML.trim() !== '') el.innerHTML = ''
  if (el) el.contentEditable = 'false'
  refreshLoreEditorState()
}

function onKeyup(): void {
  refreshLoreEditorState()
}

function onMouseUp(): void {
  refreshLoreEditorState()
}

function onMouseDown(event: MouseEvent): void {
  verticalColumn = null
  const target = event.target as HTMLElement | null
  if (
    target &&
    typeof target.closest === 'function' &&
    target.closest('a.rl-external-link, span.rl-link[data-rl-link]')
  ) {
    event.preventDefault()
  }
}

function onClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  if (!target || typeof target.closest !== 'function') return
  const hit = target.closest('a.rl-external-link, span.rl-link[data-rl-link]')
  if (!hit || !elRef.value?.contains(hit)) return
  event.preventDefault()
  event.stopPropagation()
  const handled = openLoreHtmlClick(event, props.docPath, store)
  if (!handled) {
    const raw = hit.getAttribute('data-md') ?? ''
    if (hit.classList.contains('is-unresolved')) showLoreHint(`链接目标不存在或已失效：${raw}`)
    else showLoreHint(`无法打开链接：${raw || '未知目标'}`)
  }
}

/* ------------------------------ `[[` 链接触发 ------------------------------ */

function detectLinkTrigger(): boolean {
  const el = elRef.value
  if (!el || composing) return false
  if (store.state.overlays.linkPicker) return false
  if (typeof document === 'undefined' || document.activeElement !== el) return false
  const sel = window.getSelection()
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false
  const range = sel.getRangeAt(0)
  if (!el.contains(range.startContainer)) return false
  const before = document.createRange()
  before.selectNodeContents(el)
  try {
    before.setEnd(range.startContainer, range.startOffset)
  } catch {
    return false
  }
  const probe = document.createElement('div')
  probe.appendChild(before.cloneContents())
  const prefixMd = htmlToMarkdownInline(probe.innerHTML).trim()
  // 光标可能位于加粗/斜体/下划线/颜色等行内格式内：剥掉「闭合整段前缀」的格式外壳再匹配 [[，
  // 同时累计被剥掉的开头格式标记长度，保证 replaceRange 是源节点 markdown 的真实偏移。
  let core = prefixMd
  let prefixOffset = 0
  const wrappers: ReadonlyArray<readonly [string, string]> = [
    ['***', '***'],
    ['**', '**'],
    ['*', '*'],
    ['~~', '~~'],
    ['<u>', '</u>'],
    ['<s>', '</s>'],
    ['<em>', '</em>'],
    ['<strong>', '</strong>'],
  ]
  for (let depth = 0; depth < 8; depth += 1) {
    let peeled = false
    for (const [open, close] of wrappers) {
      if (core.length > open.length + close.length && core.startsWith(open) && core.endsWith(close)) {
        core = core.slice(open.length, core.length - close.length)
        prefixOffset += open.length
        peeled = true
        break
      }
    }
    if (!peeled && core.startsWith('<span') && core.endsWith('</span>')) {
      const gt = core.indexOf('>')
      if (gt > 5) {
        core = core.slice(gt + 1, core.length - '</span>'.length)
        prefixOffset += gt + 1
        peeled = true
      }
    }
    if (!peeled) break
  }
  const match = core.match(/\[\[([^\[\]\n]*)$/)
  if (!match) return false
  if (!flushNow()) return false
  const node = store.getNode(props.docPath, props.node.uid)
  if (!node) return false
  const md = node.markdown
  let end = Math.min(prefixOffset + core.length, md.length)
  let start = Math.max(0, end - match[0].length)
  if (md.slice(start, end) !== match[0]) {
    // 序列化细节（转义 / 格式边界）导致偏移不一致时：在 md 中回退定位当前 [[ 输入
    const needle = match[0]
    const found = md.lastIndexOf(needle)
    if (found >= 0) {
      start = found
      end = found + needle.length
    } else {
      const idx = md.lastIndexOf('[[')
      if (idx < 0 || !/^\[\[([^\[\]\n]*)$/.test(md.slice(idx))) return false
      start = idx
      end = md.length
    }
  }
  const query = md.slice(start + 2, end)
  const rect = caretClientRect(el)
  const fallback = el.getBoundingClientRect()
  const x = Math.max(8, Math.min(window.innerWidth - 340, rect?.left ?? fallback.left))
  const y = Math.max(8, Math.min(window.innerHeight - 300, (rect?.bottom ?? fallback.bottom) + 6))
  store.openLinkPicker({
    docPath: props.docPath,
    nodeUid: props.node.uid,
    x,
    y,
    replaceRange: { start, end },
    query,
  })
  return true
}

/* ------------------------------ 键盘 ------------------------------ */

function unitsOfNode(node: LoreNode): number {
  const div = document.createElement('div')
  div.innerHTML = editorHtmlForUnit(node)
  return totalEditorUnits(div)
}

function editorHtmlForUnit(node: LoreNode): string {
  return node.html || (node.markdown ? renderInlineMarkdown(node.markdown) : '')
}

function applyLiveFormat(command: InlineFormatCommand): void {
  const el = elRef.value
  if (!el) return
  const current = store.getNode(props.docPath, props.node.uid)
  if (!current || current.blockType === 'image') return
  const sel = window.getSelection()
  const liveRange = sel && sel.rangeCount > 0 && el.contains(sel.anchorNode) ? sel.getRangeAt(0) : null
  if (liveRange && liveRange.collapsed) {
    cancelTimer()
    if (execCollapsedFormat(el, command)) {
      refreshLoreEditorState()
      return
    }
  }
  applyLoreInlineOp(store, props.docPath, props.node.uid, { kind: 'format', command })
}

async function handleUndoRedo(redo: boolean): Promise<void> {
  const el = elRef.value
  const hasPending = pendingTimer != null && el != null && readEditorMarkdown(el) !== lastCommitted
  cancelTimer()
  if (hasPending && !flushNow()) return
  if (redo) await store.redo(props.docPath)
  else await store.undo(props.docPath)
  refreshLoreEditorState()
}

function splitAtCaret(): void {
  const el = elRef.value
  if (!el) return
  if (!flushNow()) return
  const split = splitEditorAtSelection(el)
  if (!split) return
  const newUid = store.splitNode(props.docPath, props.node.uid, split.before, split.after)
  if (!newUid) {
    showLoreHint('该位置无法拆分为节点')
    return
  }
  void revealAndFocusLoreRow(newUid, 'start')
}

async function openAnnotation(): Promise<void> {
  if (!flushNow()) return
  annotationOpen.value = true
  await nextTick()
  annotation.value?.focus()
}

function newRowAfterAnnotation(): void {
  const node = store.getNode(props.docPath, props.node.uid)
  if (!node) return
  const uid = store.splitNode(props.docPath, node.uid, node.markdown, '')
  if (uid) void revealAndFocusLoreRow(uid, 'start')
  else showLoreHint('该位置无法新建节点')
}

function softBreak(): void {
  const el = elRef.value
  if (!el) return
  insertBreakIntoEditor(el)
  scheduleFlush()
  refreshLoreEditorState()
}

function keepCaretAround(action: () => boolean, errorHint: string): void {
  const el = elRef.value
  if (!el) return
  if (!flushNow()) return
  const uid = props.node.uid
  const offset = loreCaretOffset(el)
  if (!action()) {
    showLoreHint(errorHint)
    return
  }
  void nextTick(() => {
    focusLoreRow(uid, offset)
  })
}

function backspaceAtStart(): void {
  const el = elRef.value
  if (!el) return
  if (!flushNow()) return
  const uid = props.node.uid
  const index = store.state.indexes[props.docPath]
  const current = store.getNode(props.docPath, uid) ?? props.node
  const prev = index ? loreSibling(index, uid, -1) : null
  if (!prev) {
    if (!current.parentId) return
    const ok = store.mergeNodeWithPrevious(props.docPath, uid)
    if (!ok) {
      showLoreHint('无法升级当前节点（标题节点或父级为标题）')
      return
    }
    void nextTick(() => {
      focusLoreRow(uid, 'start')
    })
    return
  }
  mergeRow?.(props.docPath, uid, unitsOfNode(prev))
}

function visualLines(el: HTMLElement) {
  const range = el.ownerDocument.createRange()
  range.selectNodeContents(el)
  return Array.from(range.getClientRects()).filter(r => r.height > 0)
}

function verticalMove(event: KeyboardEvent, el: HTMLElement, sel: Selection, dir: -1 | 1) {
  const lines = visualLines(el)
  const edge = dir < 0 ? lines[0] : lines.at(-1)
  const caret = sel.getRangeAt(0).getClientRects()[0]
  if (edge && caret?.height) {
    const y = caret.top + caret.height / 2
    if (dir < 0 ? y > edge.bottom : y < edge.top) {
      verticalColumn = null
      return // 软换行或自动换行的内部仍由浏览器处理。
    }
  }
  const uid = writeDom.neighbor?.(props.node.uid, dir)
  if (!uid) return
  event.preventDefault()
  const x = verticalColumn?.field === el ? verticalColumn.x :
    caret?.left ?? (loreCaretOffset(el) ? edge?.right : edge?.left) ?? el.getBoundingClientRect().left
  const place = () => {
    const next = findRowTextEl(uid)
    if (!next || next.ownerDocument.activeElement !== next) return
    verticalColumn = { field: next, x }
    const rects = visualLines(next)
    const line = dir < 0 ? rects.at(-1) : rects[0]
    if (!line) return
    const rect = next.getBoundingClientRect()
    const px = Math.max(rect.left + 2, Math.min(x, rect.right - 2))
    const py = line.top + line.height / 2
    const doc = next.ownerDocument
    const hit = doc.caretPositionFromPoint?.(px, py)
    if (hit && next.contains(hit.offsetNode)) doc.getSelection()?.collapse(hit.offsetNode, hit.offset)
    else {
      const range = doc.caretRangeFromPoint?.(px, py)
      if (range && next.contains(range.startContainer)) doc.getSelection()?.collapse(range.startContainer, range.startOffset)
    }
  }
  const edgeOffset = dir < 0 ? 'end' : 'start'
  if (focusLoreRow(uid, edgeOffset)) place()
  else void revealAndFocusLoreRow(uid, edgeOffset).then(place)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || composing || event.keyCode === 229) return
  const el = elRef.value
  if (!el) return
  // 链接选择器打开时让位给选择器（其捕获阶段处理 ↑↓/Enter/Esc/Tab 并 stopPropagation）
  if (store.state.overlays.linkPicker) return
  const mod = event.ctrlKey || event.metaKey
  const key = event.key
  const lower = key.toLowerCase()
  if (key !== 'ArrowUp' && key !== 'ArrowDown') verticalColumn = null

  if (mod && (lower === 'z' || lower === 'y')) {
    event.preventDefault()
    event.stopPropagation()
    void handleUndoRedo(lower === 'y' || (lower === 'z' && event.shiftKey))
    return
  }
  if (mod && !event.altKey && (lower === 'b' || lower === 'i' || lower === 'u')) {
    event.preventDefault()
    event.stopPropagation()
    applyLiveFormat(lower === 'b' ? 'bold' : lower === 'i' ? 'italic' : 'underline')
    return
  }
  if (event.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
    event.preventDefault()
    event.stopPropagation()
    const up = key === 'ArrowUp'
    keepCaretAround(
      () => (up ? store.moveNodeUp(props.docPath, props.node.uid) : store.moveNodeDown(props.docPath, props.node.uid)),
      up ? '无法上移：已到同级首位或破坏标题层级' : '无法下移：已到同级末位或破坏标题层级'
    )
    return
  }
  if (key === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    if (event.shiftKey) {
      keepCaretAround(
        () => store.outdentNode(props.docPath, props.node.uid),
        '无法升级：已是顶层、标题节点或父级为标题'
      )
    } else {
      keepCaretAround(
        () => store.indentNode(props.docPath, props.node.uid),
        '无法降级：需要前一兄弟节点（标题与图片节点不可作为父级）'
      )
    }
    return
  }
  if (key === 'Enter' && event.shiftKey) {
    event.preventDefault()
    event.stopPropagation()
    void openAnnotation()
    return
  }
  if (key === 'Enter' && event.altKey) {
    event.preventDefault()
    event.stopPropagation()
    softBreak()
    return
  }
  if (key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    splitAtCaret()
    return
  }
  if ((key === 'Backspace' || key === 'Delete') && !mod && !event.altKey) {
    const sel = window.getSelection()
    if (!sel?.isCollapsed || !sel.rangeCount || !el.contains(sel.anchorNode)) return
    // 浏览器在清空 contenteditable 后可能留一个 <br>。长按只清空，松开再按才删除整行。
    if (editorIsBlank(el)) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat && flushNow()) deleteEmptyRow?.(props.docPath, props.node.uid)
    } else if (key === 'Backspace' && loreCaretOffset(el) === 0) {
      event.preventDefault()
      event.stopPropagation()
      backspaceAtStart()
    }
    return
  }
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    if (mod || event.altKey || event.shiftKey) return
    const sel = window.getSelection()
    if (!sel || !sel.isCollapsed || !sel.rangeCount || !el.contains(sel.anchorNode)) return
    verticalMove(event, el, sel, key === 'ArrowUp' ? -1 : 1)
  }
}

/* ------------------------------ 粘贴 ------------------------------ */

async function onPaste(event: ClipboardEvent): Promise<void> {
  const data = event.clipboardData
  if (!data) return
  const imageFiles: File[] = []
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile()
      if (file) imageFiles.push(file)
    }
  }
  if (!imageFiles.length) {
    for (const file of Array.from(data.files ?? [])) {
      if (file.type.startsWith('image/')) imageFiles.push(file)
    }
  }
  if (imageFiles.length) {
    event.preventDefault()
    event.stopPropagation()
    await importLoreImageFiles(imageFiles, props.docPath, store, props.node.uid)
    return
  }
  let text = data.getData('text/plain') || ''
  if (!text) {
    const html = data.getData('text/html') || ''
    if (html) {
      const box = document.createElement('div')
      box.innerHTML = html
      text = box.textContent || ''
    }
  }
  if (!text) return
  event.preventDefault()
  event.stopPropagation()
  const trimmed = text.trim()
  if (!trimmed) return
  if (/\r?\n/.test(trimmed)) {
    if (!flushNow()) return
    if (elRef.value) pasteLines?.(props.docPath, props.node.uid, text, elRef.value)
    return
  }
  const single = text.replace(/\r?\n/g, ' ')
  if (insertTextIntoEditor(elRef.value!, single)) {
    if (!detectLinkTrigger()) scheduleFlush()
    refreshLoreEditorState()
  }
}

/* ------------------------------ 生命周期 ------------------------------ */

onMounted(() => {
  const el = elRef.value
  if (!el) return
  lastCommitted = props.node.markdown
  el.innerHTML = domHtmlFor(props.node)
  postProcess(el)
  applyFallbackMarks(el)
  const uid = props.node.uid
  const docPath = props.docPath
  unregister = registerLoreEditor(docPath, uid, {
    el: () => elRef.value,
    flush: (options) => (annotation.value?.flush() ?? true) &&
      (!el.isContentEditable && !pendingTimer ? true : flushNow(options)),
  })
})

onBeforeUnmount(() => {
  const hadPending = pendingTimer != null
  cancelTimer()
  if (hadPending && !composing && elRef.value) {
    try {
      flushNow()
    } catch {
      /* ignore */
    }
  }
  if (composing) {
    composing = false
    if (loreEditorState.uid === props.node.uid && loreEditorState.docPath === props.docPath) {
      loreEditorState.composing = false
    }
  }
  unregister?.()
  unregister = null
  if (loreEditorState.uid === props.node.uid && loreEditorState.docPath === props.docPath) {
    refreshLoreEditorState()
  }
})

watch(
  () => [props.node.markdown, props.node.html] as const,
  (next, prev) => {
    const el = elRef.value
    if (!el) return
    const md = next[0]
    const html = next[1]
    if (composing) {
      pendingExternal = true
      return
    }
    if (md !== lastCommitted) {
      cancelTimer()
      lastCommitted = md
      syncDomFromNode()
      return
    }
    if (html !== (prev ? prev[1] : '') && document.activeElement !== el) {
      const nextHtml = domHtmlFor(props.node)
      if (el.innerHTML !== nextHtml) {
        el.innerHTML = nextHtml
        postProcess(el)
        applyFallbackMarks(el)
      }
    }
  }
)

watch(
  () => [props.searchHit ? 1 : 0, (props.searchTokens ?? []).join('\u0000')] as const,
  () => {
    const el = elRef.value
    if (!el || supportsCssHighlights()) return
    removeFallbackMarks(el)
    applyFallbackMarks(el)
  }
)

const placeholderText = computed(() => props.placeholder || '输入内容，回车新建节点…')
</script>

<template>
  <div class="rl-row__editor">
    <div
      ref="elRef"
      class="rl-row__text"
      :class="{ 'is-empty': !node.markdown }"
      contenteditable="false"
      tabindex="0"
      @pointerdown="activateEditor"
      spellcheck="false"
      role="textbox"
      aria-multiline="true"
      :aria-placeholder="placeholderText"
      v-label="node.markdown ? undefined : placeholderText"
      :data-placeholder="placeholderText"
      @input="onInput"
      @keydown="onKeydown"
      @keyup="onKeyup"
      @mousedown="onMouseDown"
      @mouseup="onMouseUp"
      @click="onClick"
      @focus="onFocus"
      @blur="onBlur"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @beforeinput="onBeforeInput"
      @paste="onPaste"
    ></div>
    <NodeAnnotation
      v-if="annotationOpen || node.annotation"
      ref="annotation"
      :node="node"
      @focusin="annotationOpen = true"
      @close="annotationOpen = false"
      @back="elRef && setLoreCaret(elRef, 'end')"
      @enter="newRowAfterAnnotation"
      @history="handleUndoRedo"
    />
  </div>
</template>

<style scoped>
.rl-row__editor {
  flex: 1 1 auto;
  min-width: 40px;
}

.rl-row__text {
  min-height: 1.55em;
  padding: 1px 2px;
  color: var(--rl-text);
  font-family: var(--rl-font-content);
  font-size: inherit;
  line-height: var(--rl-writing-leading, 1.7);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  outline: none;
  border-radius: var(--rl-radius-s);
  caret-color: var(--rl-accent);
  user-select: text;
  cursor: text;
}

.rl-row__text:empty::before {
  content: attr(data-placeholder);
  color: var(--rl-text-faint);
  pointer-events: none;
}

.rl-row__text:focus {
  background: color-mix(in srgb, var(--rl-accent) 4%, transparent);
}

.rl-row__text :deep(strong),
.rl-row__text :deep(b) {
  font-weight: 700;
  color: var(--rl-text);
}

.rl-row__text :deep(em),
.rl-row__text :deep(i) {
  font-style: italic;
}

.rl-row__text :deep(u) {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.rl-row__text :deep(s),
.rl-row__text :deep(strike),
.rl-row__text :deep(del) {
  text-decoration: line-through;
  color: var(--rl-text-muted);
}

.rl-row__text :deep(br) {
  user-select: text;
}

.rl-row__text :deep(span.rl-link) {
  display: inline-block;
  max-width: 100%;
  margin: 0 1px;
  color: var(--link-color, var(--text-accent));
  text-decoration: var(--link-decoration, underline);
  text-underline-offset: 3px;
  font-size: inherit;
  line-height: 1.5;
  border: 0;
  padding: 0;
  background: transparent;
  vertical-align: baseline;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  user-select: none;
}

.rl-row__text :deep(span.rl-link.is-unresolved) {
  color: var(--rl-text-muted);
  background: transparent;
  border: 1px dashed var(--rl-border-strong);
  text-decoration: line-through dotted;
}

.rl-row__text :deep(span.rl-link.is-unsupported) {
  color: var(--rl-text-muted);
  background: color-mix(in srgb, var(--rl-text-muted) 8%, transparent);
  border: 1px dashed var(--rl-border-strong);
  cursor: not-allowed;
}

.rl-row__text :deep(a.rl-external-link) {
  color: var(--rl-accent);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

.rl-row__text :deep(img.rl-image) {
  display: inline-block;
  max-width: min(100%, 520px);
  height: auto;
  margin: 2px 3px;
  border-radius: var(--rl-radius-s);
  vertical-align: middle;
  user-select: none;
}

.rl-row__text :deep(img.rl-image.is-missing) {
  display: inline-block;
  min-width: 120px;
  min-height: 34px;
  border: 1px dashed var(--rl-border-strong);
  background: var(--rl-bg-hover);
  border-radius: var(--rl-radius-s);
}

.rl-row__text :deep(mark.rl-search-mark) {
  padding: 0 1px;
  border-radius: 2px;
  color: inherit;
  background: color-mix(in srgb, var(--color-yellow, #f2c94c) 62%, transparent);
}
</style>
