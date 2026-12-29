import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, triggerRef, watch,
  type ObjectDirective, type Ref } from 'vue'
import { OutlineMetrics } from '../../core/outline-window'
import type { LoreFlatRow } from '../../core/tree'
import { nodeUiKey } from '../../core/block-id'
import type { LoreScrollPosition } from '../../core/types'

/** 一个滚动容器只用一个尺寸观察器。编辑行、拖动源、选区两端即使滚到视口外也保持挂载。 */
export function useOutlineWindow(
  el: Ref<HTMLElement | null>, rows: Readonly<Ref<LoreFlatRow[]>>,
  getDragUid: () => string | null, refreshDrop: () => void, selectionPins: Readonly<Ref<string[]>>
) {
  const list = ref<HTMLElement | null>(null)
  const sizes = new Map<string, number>()
  let width = 0
  const paneWidth = ref(0)
  const textWidth = ref(0)
  let height = 820
  let line = 39
  let origin = 14
  let frame = 0
  let closed = false
  let observer: ResizeObserver | undefined
  let doc = ''
  let revision = 0
  let atEnd = false
  let restoring: { top: number; index: number; offset: number } | null = null
  const metrics = shallowRef(new OutlineMetrics([], sizes, line))
  const range = shallowRef({ start: 0, end: 0 })
  const focused = ref('')
  const forced = ref('')
  const rendered = computed(() => {
    const { start, end } = range.value
    return metrics.value.slice(start, end, [focused.value, forced.value, getDragUid() ?? '', ...selectionPins.value])
  })

  function currentTop() { return Math.max(0, (el.value?.scrollTop ?? 0) - origin) }

  // 先保证当前屏完整，再用后续帧补齐上下缓冲。缓冲内移动不更新 Vue 列表。
  function update(top = currentTop(), reset = false, prefetch = false) {
    const m = metrics.value
    if (closed || !m.rows.length) return
    const { start, end } = range.value
    const bottom = top + height
    if (!reset && !prefetch && (start === 0 || m.offsets[start] <= top - 180) &&
        (end === m.rows.length || m.offsets[end] >= bottom + 180)) return
    const buffer = Math.min(620, Math.max(300, height * 0.55))
    const batch = 3
    const left = m.at(top - buffer)
    const right = m.at(bottom + buffer) + 1
    const first = m.at(top)
    const last = m.at(bottom) + 1
    const jump = reset || first >= end || last <= start
    const a = Math.max(left, Math.min(first, (jump ? first : start) - batch))
    const b = Math.min(right, Math.max(last, (jump ? last : end) + batch))
    if (a !== start || b !== end) range.value = { start: a, end: b }
    if ((a > left || b < right) && !frame && el.value) {
      frame = requestAnimationFrame(() => {
        frame = 0
        update(currentTop(), false, true)
      })
    }
  }

  function rebuild(next: LoreFlatRow[]) {
    if (metrics.value.rows === next) return
    restoring = null
    atEnd = false
    const path = next[0]?.node.docPath
    if (path && path !== doc) { sizes.clear(); doc = path; focused.value = '' }
    metrics.value = new OutlineMetrics(next, sizes, line)
    if (!metrics.value.byUid.has(forced.value)) forced.value = ''
    update(currentTop(), true)
  }
  watch(rows, rebuild, { immediate: true })

  function focusChanged() {
    const target = el.value?.ownerDocument.activeElement
    const row = target?.closest<HTMLElement>('.rl-row')
    focused.value = row && el.value?.contains(row) ? row.dataset.uid ?? '' : ''
  }

  function ensure(uid: string) {
    if (metrics.value.rows !== rows.value) rebuild(rows.value)
    if (!metrics.value.byUid.has(uid)) return false
    restoring = null
    atEnd = false
    forced.value = uid
    return true
  }

  function onScroll() {
    const scroller = el.value
    if (!scroller) return
    revision++
    if (restoring && Math.abs(scroller.scrollTop - restoring.top) > 1) restoring = null
    atEnd = scroller.scrollTop > 0 && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1
    update()
    if (forced.value) forced.value = ''
  }

  function restore(top: number, saved?: LoreScrollPosition) {
    const scroller = el.value
    if (!scroller) return
    if (list.value) origin = list.value.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    atEnd = false
    const m = metrics.value
    let i = -1
    if (saved?.rowKey) {
      i = m.rows.findIndex(row => nodeUiKey(row.node, row.pathIndex) === saved.rowKey)
      if (i >= 0) top = Math.max(0, origin + m.offsets[i] + (saved.rowOffset ?? 0))
    }
    restoring = { top, index: i, offset: saved?.rowOffset ?? 0 }
    update(Math.max(0, top - origin), true)
    scroller.scrollTop = top
  }

  function position(scrollTop: number): LoreScrollPosition {
    const m = metrics.value
    const i = m.at(scrollTop - origin)
    if (i < 0 || scrollTop < origin) return { scrollTop }
    const row = m.rows[i]
    return { scrollTop, rowKey: nodeUiKey(row.node, row.pathIndex), rowOffset: scrollTop - origin - m.offsets[i] }
  }

  function neighbor(uid: string, dir: number) {
    const m = metrics.value
    const index = m.byUid.get(uid)
    if (index === undefined || !dir) return
    for (let i = index + dir; i >= 0 && i < m.rows.length; i += dir) {
      const node = m.rows[i].node
      if (node.blockType !== 'image') return node.uid
    }
  }

  const vMeasure: ObjectDirective<HTMLElement> = {
    mounted(target) { observer?.observe(target) },
    beforeUnmount(target) { observer?.unobserve(target) },
  }

  // 复用同一个观察器。只在面板改变大小时调整工具栏和行缩进，不让每行依赖容器查询。
  function measureWidth(scroller: HTMLElement) {
    paneWidth.value = scroller.parentElement?.clientWidth || scroller.clientWidth
    textWidth.value = Math.max(0, scroller.clientWidth - 12)
  }

  function measure(entries: ResizeObserverEntry[]) {
    const scroller = el.value
    if (!scroller || closed || !scroller.clientHeight) return
    if (entries.some(entry => entry.target === scroller)) measureWidth(scroller)
    if (!list.value) return
    let top = scroller.scrollTop
    height = scroller.clientHeight
    const newWidth = list.value.clientWidth
    const resized = width !== newWidth
    const previous = resized && width > 0 ? metrics.value : null
    const relativeTop = top - origin
    if (resized) {
      width = newWidth
      const style = getComputedStyle(scroller)
      line = Math.max(28, parseFloat(style.fontSize) * 1.7 + 8)
      sizes.clear()
    }
    origin = list.value.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    const changes = new Map<string, number>()
    for (const entry of entries) {
      const uid = (entry.target as HTMLElement).dataset.measureUid
      if (!uid || !entry.target.isConnected) continue
      const h = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height
      if (h > 0) { changes.set(uid, h); sizes.set(uid, h) }
    }
    if (resized) {
      for (const wrapper of list.value.querySelectorAll<HTMLElement>('[data-measure-uid]')) {
        const uid = wrapper.dataset.measureUid!
        if (changes.has(uid)) continue
        const h = wrapper.getBoundingClientRect().height
        if (h > 0) { changes.set(uid, h); sizes.set(uid, h) }
      }
    }
    if (resized) metrics.value = new OutlineMetrics(rows.value, sizes, line)
    const m = metrics.value
    const shift = resized ? null : m.measure(changes, top - origin)
    if (shift !== null) triggerRef(metrics)
    const stamp = revision
    if (previous && relativeTop >= 0) {
      // 等可见行测量完再换算，避免拿估算的单行高度去定位多行段落。
      top = origin + m.reflowTop(previous, relativeTop)
      restoring = null
    } else {
      top += shift ?? 0
    }
    if (restoring) {
      const { index, offset } = restoring
      if (index >= 0) restoring.top = origin + m.offsets[index] + offset
      top = restoring.top
    }
    update(Math.max(0, top - origin), resized)
    void nextTick(() => {
      if (closed || stamp !== revision || metrics.value !== m) return
      if (atEnd) scroller.scrollTop = scroller.scrollHeight
      else if (Math.abs(scroller.scrollTop - top) > 0.5) scroller.scrollTop = top
      if (getDragUid()) refreshDrop()
    })
  }

  onMounted(() => {
    if (!el.value) return
    measureWidth(el.value)
    observer = new ResizeObserver(measure)
    observer.observe(el.value)
    for (const target of el.value.querySelectorAll<HTMLElement>('[data-measure-uid]')) observer.observe(target)
    if (el.value.clientHeight) height = el.value.clientHeight
    update(currentTop(), true)
  })
  onBeforeUnmount(() => {
    closed = true
    observer?.disconnect()
    if (frame) cancelAnimationFrame(frame)
  })
  function refreshWidth() { measure([]) }
  return { list, rendered, vMeasure, paneWidth, textWidth, onScroll, ensure, restore, position, neighbor, focusChanged, refreshWidth }
}
