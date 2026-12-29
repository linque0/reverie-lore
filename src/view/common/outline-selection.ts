import { onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue'
import { Notice } from 'obsidian'
import { outlineScrollSpeed, outlineSelectionText } from '../../core/outline-selection'
import type { LoreFlatRow } from '../../core/tree'

const textFields = '.rl-row__text, .rl-annotation__mirror'

function rowOf(node: Node | null) {
  const el = node?.nodeType === Node.ELEMENT_NODE ? node as Element : node?.parentElement
  return el?.closest<HTMLElement>('.rl-row[data-row-index]')
}

/** 命中实际排版后的字符。缩进、行间留白和行尾空白取最近一行的首尾。 */
function caretAt(field: HTMLElement, x: number, y: number) {
  const doc = field.ownerDocument
  const rect = field.getBoundingClientRect()
  if (y < rect.top) return { node: field, offset: 0 }
  if (y > rect.bottom) return { node: field, offset: field.childNodes.length }
  const left = Math.max(rect.left + 2, Math.min(x, rect.right - 2))
  const top = Math.max(rect.top + 2, Math.min(y, rect.bottom - 2))
  const hit = doc.caretPositionFromPoint?.(left, top)
  if (hit && field.contains(hit.offsetNode)) return { node: hit.offsetNode, offset: hit.offset }
  const range = doc.caretRangeFromPoint?.(left, top)
  if (range && field.contains(range.startContainer)) return { node: range.startContainer, offset: range.startOffset }
  return { node: field, offset: x <= rect.left ? 0 : field.childNodes.length }
}

function nearestField(scroll: HTMLElement, y: number) {
  let best: HTMLElement | null = null
  let distance = Infinity
  for (const field of scroll.querySelectorAll<HTMLElement>(textFields)) {
    const rect = field.getBoundingClientRect()
    if (!rect.height) continue
    const d = Math.max(0, rect.top - y, y - rect.bottom)
    if (d < distance) { best = field; distance = d }
    if (!d || rect.top > y) break
  }
  return best
}

/** 只取正文与批注，排除行尾按钮、标签、折叠摘要等界面文本。 */
function selectedPart(row: HTMLElement, selection: Range) {
  const parts: string[] = []
  for (const field of row.querySelectorAll<HTMLElement>(textFields)) {
    if (!selection.intersectsNode(field)) continue
    const part = field.ownerDocument.createRange()
    part.selectNodeContents(field)
    if (field.contains(selection.startContainer)) part.setStart(selection.startContainer, selection.startOffset)
    if (field.contains(selection.endContainer)) part.setEnd(selection.endContainer, selection.endOffset)
    const content = part.cloneContents()
    content.querySelectorAll('br').forEach(br => br.replaceWith('\n'))
    content.querySelectorAll('img').forEach(img => img.replaceWith(img.alt))
    parts.push((content.textContent ?? '').replace(/\u200b/g, ''))
  }
  return parts.join('\n')
}

export function useOutlineSelection(scrollEl: Ref<HTMLElement | null>, rows: Readonly<Ref<LoreFlatRow[]>>) {
  const pins = shallowRef<string[]>([])
  const dragging = ref(false)
  const count = ref(0)
  const menu = shallowRef<{ x: number; y: number; text: string } | null>(null)
  let stop: (() => void) | undefined

  function currentRange() {
    const root = scrollEl.value
    const sel = root?.ownerDocument.getSelection()
    if (!root || !pins.value.length || !sel?.rangeCount || sel.isCollapsed) return
    const range = sel.getRangeAt(0)
    if (root.contains(range.commonAncestorContainer)) return range
  }

  function selectedText(range: Range) {
    const first = rowOf(range.startContainer)
    const last = rowOf(range.endContainer)
    if (!first || !last) return ''
    const a = Number(first.dataset.rowIndex)
    const b = Number(last.dataset.rowIndex)
    if (rows.value[a]?.node.uid !== first.dataset.uid || rows.value[b]?.node.uid !== last.dataset.uid) return ''
    return outlineSelectionText(rows.value, a, b, selectedPart(first, range), selectedPart(last, range))
  }

  function copy(event: ClipboardEvent) {
    const range = currentRange()
    if (!range || !event.clipboardData) return
    event.preventDefault()
    event.stopPropagation()
    event.clipboardData.setData('text/plain', selectedText(range))
  }

  function rangeAt(event: MouseEvent) {
    const range = currentRange()
    if (!range || !(event.target as Element).closest('.rl-row__editor')) return
    if (Array.from(range.getClientRects()).some(rect => event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom)) return range
  }

  function onContextMenu(event: MouseEvent) {
    const range = rangeAt(event)
    if (!range) return
    event.preventDefault()
    event.stopPropagation()
    menu.value = { x: event.clientX, y: event.clientY, text: selectedText(range) }
  }

  async function copyFromMenu() {
    const range = currentRange()
    const text = menu.value?.text ?? (range && selectedText(range))
    menu.value = null
    if (!text) return
    try { await navigator.clipboard.writeText(text) }
    catch { new Notice('无法写入剪贴板，请使用复制快捷键') }
  }

  function clear() {
    stop?.()
    count.value = 0
    if (currentRange()) scrollEl.value?.ownerDocument.getSelection()?.removeAllRanges()
    if (pins.value.length) pins.value = []
  }

  function selectionChanged() {
    if (dragging.value || !pins.value.length) return
    const range = currentRange()
    const first = rowOf(range?.startContainer ?? null)
    const last = rowOf(range?.endContainer ?? null)
    if (!first || !last) { pins.value = []; count.value = 0; return }
    count.value = Number(last.dataset.rowIndex) - Number(first.dataset.rowIndex) + 1
    pins.value = [first.dataset.uid!, last.dataset.uid!]
  }

  function onPointerDown(event: PointerEvent) {
    // 选区内右键不要重新激活命中行的编辑器。
    if (event.button === 2 && rangeAt(event)) event.preventDefault()
    if (event.button !== 0 || event.pointerType !== 'mouse' || !event.isPrimary) return
    clear()
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
    const field = (event.target as Element).closest<HTMLElement>('.rl-row__text')
    const scroll = scrollEl.value
    if (!field || !scroll || (event.target as Element).closest('a, .rl-link, img')) return
    const doc = field.ownerDocument
    const win = doc.defaultView!
    const uid = rowOf(field)!.dataset.uid!
    const start = caretAt(field, event.clientX, event.clientY)
    let x = event.clientX, y = event.clientY
    let frame = 0, lastTime = 0

    function select() {
      if (!scroll || !field?.isConnected || !field.contains(start.node)) return
      const rect = scroll.getBoundingClientRect()
      const top = Math.min(rect.bottom - 1, Math.max(y, rect.top + 1))
      const to = nearestField(scroll, top)
      if (!to) return
      const end = caretAt(to, x, top)
      const endUid = rowOf(to)!.dataset.uid!
      if (pins.value[1] !== endUid) pins.value = [uid, endUid]
      doc.getSelection()?.setBaseAndExtent(start.node, start.offset, end.node, end.offset)
    }
    function draw(now: number) {
      frame = 0
      if (!dragging.value || !scroll) return
      const rect = scroll.getBoundingClientRect()
      const speed = outlineScrollSpeed(y, rect.top, rect.bottom)
      const before = scroll.scrollTop
      if (speed) scroll.scrollTop += speed * Math.min(40, now - lastTime) / 1000
      lastTime = now
      select()
      if (scroll.scrollTop !== before) schedule()
    }
    function schedule() {
      if (!frame) frame = win.requestAnimationFrame(draw)
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== event.pointerId || !field) return
      if (!(e.buttons & 1)) return stop?.()
      x = e.clientX
      y = e.clientY
      if (!dragging.value) {
        const rect = field.getBoundingClientRect()
        if (y >= rect.top && y <= rect.bottom) return
        // 单行使用浏览器原生编辑选区。离开编辑框后先提交正文，解除可编辑边界。
        pins.value = [uid]
        dragging.value = true
        field.blur()
        lastTime = win.performance.now()
      }
      schedule()
    }
    function finish(e: PointerEvent) {
      if (e.pointerId !== event.pointerId || !field) return
      if (dragging.value) {
        x = e.clientX
        y = e.clientY
        select()
        const sel = doc.getSelection()
        if (sel && field.contains(sel.focusNode)) {
          const { focusNode, focusOffset } = sel
          pins.value = []
          field.focus({ preventScroll: true })
          if (focusNode && field.contains(start.node)) sel.setBaseAndExtent(start.node, start.offset, focusNode, focusOffset)
        }
      }
      stop?.()
      selectionChanged()
    }
    function preventDrag(e: MouseEvent) { if (dragging.value) e.preventDefault() }
    const controller = new win.AbortController()
    const opts = { capture: true, signal: controller.signal }
    stop = () => {
      stop = undefined
      dragging.value = false
      win.cancelAnimationFrame(frame)
      controller.abort()
    }
    win.addEventListener('pointermove', move, opts)
    win.addEventListener('pointerup', finish, opts)
    win.addEventListener('pointercancel', clear, opts)
    win.addEventListener('dragstart', preventDrag, opts)
    win.addEventListener('mousemove', preventDrag, opts)
    win.addEventListener('blur', clear, { signal: controller.signal })
    scroll.addEventListener('scroll', schedule, { passive: true, signal: controller.signal })
  }

  function escape(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !pins.value.length || menu.value) return
    e.preventDefault()
    clear()
  }

  watch(rows, (next, prev) => {
    if (next[0]?.node.docPath !== prev[0]?.node.docPath ||
        pins.value.some(uid => !next.some(row => row.node.uid === uid))) clear()
  })
  let listeners: AbortController | undefined
  onMounted(() => {
    const doc = scrollEl.value!.ownerDocument
    listeners = new doc.defaultView!.AbortController()
    const { signal } = listeners
    doc.addEventListener('copy', copy, { capture: true, signal })
    doc.addEventListener('selectionchange', selectionChanged, { signal })
    doc.addEventListener('keydown', escape, { capture: true, signal })
  })
  onBeforeUnmount(() => { clear(); listeners?.abort() })
  return { pins, dragging, count, clear, menu, onPointerDown, onContextMenu, copyFromMenu }
}
