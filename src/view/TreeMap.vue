<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 层级导图画布（TreeMap）。
 *
 * 职责（见 docs/CONTRACTS.md 5.1 / 5.4 / 6.3）：
 * - 读取 `state.activeDocPath / activeIndex / activeUid / foldedUids / ui.treeDirection / ui.treeEdgeStyle / mapViews`；
 * - 使用 `core/layout` 的 `loreTreeEntriesFromIndex` + `layoutLoreTree` 计算卡片树（工作中心卡片 + 单侧/双侧分支）；
 * - `ResizeObserver` 实测卡片尺寸（只在尺寸变化时更新，避免每帧重排），平移/缩放只改 transform，不触发重新布局；
 * - 滚轮光标锚定缩放、空白处拖拽平移、适应视图、缩放百分比、按层级折叠（`loreFoldedIdsForLevel`）、
 *   聚焦当前条目（`lorePathIds` 展开祖先 + 居中，或把当前条目提升为中心卡片）；
 * - 卡片内联富文本编辑（格式工具栏：粗/斜/下划线/删除线/文字颜色/底色/清除颜色/清除格式 + `Ctrl+Enter` 完成 / `Esc` 取消），
 *   提交经 `store.updateNodeMarkdown(..., { group: null })` 写回（Markdown 与节点大纲共用同一 store，天然同步）；
 *   内容违反 I6 被 store 拒绝时恢复原内容并提示；
 * - 拖拽卡片重挂（before / after / inside / 移到根级）：用 `planLoreMove` 预校验落点，松手调用
 *   `store.moveNode(..., { allowRoot: true })`；落点无效或 store 返回 false 时卡片保持原位（自然回弹）；
 * - 悬停/选中边高亮；卡片 `v-html` 绑定点击委托（外链只经 `window.open`，双链走 `store.openLink`，未知协议仅提示）。
 *
 * 折叠状态直接读写 store（`ui.folded` 持久化，与节点大纲一致），不在组件内维护第二份可写副本；
 * 普通挂载和文档切换不展开选中项的祖先，显式定位由 focusReveal 处理。
 */

import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type ComponentPublicInstance
} from 'vue'
import { WORKBENCH } from './workbench'
import { insideSelection, menuLinkAt } from './common/menu-target'
import { handleLoreHtmlClick } from './common/link-click'
import { Notice } from 'obsidian'
import MapAnnotation from './components/MapAnnotation.vue'
import { useLoreStore } from './lore-context'
import { isRevealPending, markRevealConsumed } from './common/reveal-consume'
import {
  layoutLoreTree,
  loreActiveFoldLevel,
  loreFoldedIdsForLevel,
  loreTreeEntriesFromIndex,
  loreTreeMaxDepth,
  type LoreTreeLayoutEdge,
  type LoreTreeLayoutEntry,
  type LoreTreeLayoutNode,
  type LoreTreeSize
} from '../core/layout'
import { EDITOR_HIGHLIGHT_COLORS, EDITOR_TEXT_COLORS } from '../core/constants'
import { htmlToMarkdownInline } from '../core/inline-markdown'
import { imageSettings, mapImageWidth, vCardImages } from './common/image-display'
import { applyLoreMovePlan, planLoreMove } from '../core/move'
import { lorePathIds, resolveDocumentAppendParent, resolveLastChildTarget, validateLoreTreeInvariants } from '../core/tree'
import type { LoreMovePatch, LoreNode } from '../core/types'

/* ------------------------------ 常量 ------------------------------ */

/** 工作中心卡片（文档 / 聚焦节点）在尺寸表与拖拽落点中的键（不会与 uid 冲突）。 */
const CENTER_KEY = '__rl_tm_center__'
const MIN_ZOOM = 0.08
const MAX_ZOOM = 2.5
const READABLE_MIN_ZOOM = 0.6
const DEFAULT_READABLE_ZOOM = 0.75
const FOCUS_TARGET_ZOOM = 0.9
const FIT_PADDING = 48
const PERSIST_DELAY_MS = 120

const textColors = EDITOR_TEXT_COLORS
const highlightColors = EDITOR_HIGHLIGHT_COLORS

type RefEl = Element | ComponentPublicInstance | null
type DropDropMode = 'before' | 'after' | 'inside'
type DropMode = DropDropMode | 'root'

interface DropTarget {
  /** 落点键：节点 uid，或 CENTER_KEY。 */
  key: string
  /** 目标节点 uid；`null` = 文档根级（中心卡片 = 设定集时）。 */
  id: string | null
  mode: DropMode
}

interface DragGesture {
  uid: string
  pointerId: number
  handle: HTMLElement
  startX: number
  startY: number
  label: string
  moved: boolean
}

interface PanGesture {
  pointerId: number
  startX: number
  startY: number
  origX: number
  origY: number
}

interface EditState {
  uid: string
  target: 'node' | 'center'
}

const emit = defineEmits<{
  (e: 'zoom-change', percent: number): void
  (e: 'focus-change', payload: { focused: boolean; uid: string | null }): void
  (e: 'fold-change', payload: { maxDepth: number; level: number | null }): void
}>()

const store = useLoreStore()

/* ------------------------------ 派生自 store ------------------------------ */

const docPath = computed(() => store.state.activeDocPath)
const index = computed(() => store.state.activeIndex)
const activeUid = computed(() => store.state.activeUid)
const foldedSet = computed<ReadonlySet<string>>(() => store.state.foldedUids)
const direction = computed(() => store.state.ui.treeDirection)
const edgeStyle = computed(() => store.state.ui.treeEdgeStyle)
const docTitle = computed(() => store.state.activeDoc?.title ?? '')

/* ------------------------------ 本地视图状态 ------------------------------ */

const canvasEl = ref<HTMLElement | null>(null)
const hoveredUid = ref('')
/** 聚焦模式：该节点成为工作中心卡片，其直接子条目作为分支；null = 文档总览。 */
const host = inject(WORKBENCH)!
const focusedUid = computed(() => host.branch.value?.path === docPath.value ? host.branch.value.uid : null)
const minimap = ref(false)
const overviewFrame = ref<SVGRectElement | null>(null)
let previousCamera: { x: number; y: number; zoom: number } | null = null
function rememberCamera() {
  previousCamera = { x: panX, y: panY, zoom: zoom.value }
}
function goPrevious() {
  if (!previousCamera) return showCenter()
  const last = previousCamera
  rememberCamera()
  panX = last.x
  panY = last.y
  zoom.value = last.zoom
  applyTransform()
  afterViewportChange()
}
function showCenter() {
  rememberCamera()
  const center = layout.value.center
  centerNode(center)
  afterViewportChange()
}
function onMiniClick(e: MouseEvent) {
  const svg = e.currentTarget as SVGSVGElement
  const matrix = svg.getScreenCTM()
  if (!matrix) return
  const at = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse())
  rememberCamera()
  centerOn(at.x, at.y)
  afterViewportChange()
}
function updateMini() {
  const box = overviewFrame.value
  const canvas = canvasEl.value
  if (!box || !canvas) return
  box.setAttribute('x', String(-panX / zoom.value))
  box.setAttribute('y', String(-panY / zoom.value))
  box.setAttribute('width', String(canvas.clientWidth / zoom.value))
  box.setAttribute('height', String(canvas.clientHeight / zoom.value))
}
function toggleMini() {
  minimap.value = !minimap.value
  void nextTick(updateMini)
}

const editing = ref<EditState | null>(null)
const editField = ref<HTMLElement | null>(null)
let initialHtml = ''
// 卡片处在 v-for 内，字符串 ref 会产生数组。中心和普通卡片共享唯一活动编辑器。
function setEditField(el: RefEl) {
  editField.value = el instanceof HTMLElement ? el : null
}
const dropTarget = shallowRef<DropTarget | null>(null)
const draggingUid = ref('')
const dragLabel = ref('')
const dragLabelEl = ref<HTMLElement | null>(null)
const sizes = shallowRef<Map<string, LoreTreeSize>>(new Map())
const innerEl = ref<HTMLElement | null>(null)
const zoom = ref(1)
/** 平移量用普通变量并直接写内层 transform：拖动平移时零 Vue 重渲染（大图性能，避免每帧 diff 上千卡片）。 */
let panX = 0
let panY = 0
const panning = ref(false)

/* 非响应式内部句柄（避免无谓的响应式开销）。 */
let observer: ResizeObserver | null = null
let panGesture: PanGesture | null = null
let dragGesture: DragGesture | null = null
let persistTimer: number | null = null
let pendingFrame = true
let foldHintShown = false
let composing = false
const nodesEls = new Map<string, HTMLElement>()
const refSetters = new Map<string, (el: RefEl) => void>()

/* ------------------------------ 布局数据 ------------------------------ */

const entries = computed<Map<string, LoreTreeLayoutEntry>>(() => {
  const idx = index.value
  if (!idx) return new Map()
  return loreTreeEntriesFromIndex(idx, (node) => mapImageWidth(store, node))
})

const focusedNode = computed<LoreNode | null>(() => {
  const uid = focusedUid.value
  if (!uid) return null
  return index.value?.byId.get(uid) ?? null
})

/** 当前作用域的根节点：总览 = 文档根；聚焦 = 聚焦节点的直接子节点。 */
const roots = computed<string[]>(() => {
  const idx = index.value
  if (!idx) return []
  const focus = focusedNode.value
  if (focus) return (idx.children.get(focus.uid) ?? []).map((child) => child.uid)
  return idx.roots.map((root) => root.uid)
})

const layout = computed(() => {
  const centerSize = sizes.value.get(CENTER_KEY)
  return layoutLoreTree(roots.value, entries.value, foldedSet.value, sizes.value, {
    mode: direction.value,
    edgeStyle: edgeStyle.value,
    centerWidth: centerSize?.width || 132,
    centerHeight: centerSize?.height || 42
  })
})

const childrenOf = (uid: string): string[] => entries.value.get(uid)?.children ?? []
const maxDepth = computed(() => Math.max(1, loreTreeMaxDepth(roots.value, childrenOf)))
const foldLevel = computed<number | null>(() => loreActiveFoldLevel(roots.value, childrenOf, foldedSet.value))

watch(
  [maxDepth, foldLevel],
  () => emit('fold-change', { maxDepth: maxDepth.value, level: foldLevel.value }),
  { immediate: true }
)
watch(focusedUid, (uid) => emit('focus-change', { focused: !!uid && !!focusedNode.value, uid: uid ?? null }), { immediate: true })

/* ------------------------------ 小工具 ------------------------------ */

function nodeOf(uid: string): LoreNode | null {
  return index.value?.byId.get(uid) ?? null
}

function htmlOf(uid: string): string {
  return nodeOf(uid)?.html ?? ''
}

function isEmptyCard(uid: string): boolean {
  return !htmlOf(uid)
}

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value))
}

function emitZoom(): void {
  emit('zoom-change', Math.round(zoom.value * 100))
}

/* ------------------------------ 视口：缩放 / 平移 / 适应 ------------------------------ */

/** 仅随缩放变化的样式变量（连线宽度按缩放补偿，避免放大后线条过粗）。 */
const zoomVars = computed<Record<string, string>>(() => {
  const z = Math.round((zoom.value || 1) * 1000) / 1000
  const edgeW = Math.min(3.6, Math.max(0.8, 1.35 / z)).toFixed(2)
  const edgeActiveW = Math.min(4.2, Math.max(1, 1.75 / z)).toFixed(2)
  return {
    '--rl-tm-edge-w': `${edgeW}px`,
    '--rl-tm-edge-active-w': `${edgeActiveW}px`
  }
})

/** 直接把平移 / 缩放写到画布内层 transform（不经过响应式，平移不触发重渲染）。 */
function applyTransform(): void {
  const el = innerEl.value
  if (!el) return
  const z = Math.round((zoom.value || 1) * 1000) / 1000
  updateMini()
  el.style.transformOrigin = '0 0'
  el.style.transform = `translate(${Math.round(panX)}px, ${Math.round(panY)}px) scale(${z})`
}

function schedulePersist(): void {
  if (persistTimer != null) return
  persistTimer = window.setTimeout(() => {
    persistTimer = null
    persistCurrent()
  }, PERSIST_DELAY_MS)
}

function persistCurrent(): void {
  const path = docPath.value
  if (!path) return
  if (focusedUid.value) return
  store.setMapViewport(path, { zoom: zoom.value, panX, panY })
}

function afterViewportChange(): void {
  emitZoom()
  schedulePersist()
}

function loadViewport(path: string | null): void {
  const saved = path && !focusedUid.value ? store.state.ui.mapViews[path] : undefined
  if (saved && typeof saved.zoom === 'number' && saved.zoom > 0) {
    zoom.value = clampZoom(saved.zoom)
    panX = Math.round(saved.panX || 0)
    panY = Math.round(saved.panY || 0)
    pendingFrame = false
    applyTransform()
    emitZoom()
    return
  }
  zoom.value = 1
  panX = 0
  panY = 0
  pendingFrame = true
  applyTransform()
  emitZoom()
}

function centerOn(x: number, y: number): void {
  const el = canvasEl.value
  if (!el) return
  panX = Math.round(el.clientWidth / 2 - x * zoom.value)
  panY = Math.round(el.clientHeight / 2 - y * zoom.value)
  applyTransform()
}

function centerNode(node: { x: number; y: number; width: number; height: number }): void {
  centerOn(node.x + node.width / 2, node.y + node.height / 2)
}

function anchorCamera(): void {
  const current = layout.value
  const active = activeUid.value ? current.nodes.find((node) => node.id === activeUid.value) : null
  const focus = focusedNode.value
  if (focus && !active) {
    centerOn(current.center.x + current.center.width / 2, current.center.y + current.center.height / 2)
    return
  }
  if (active) {
    centerNode(active)
    return
  }
  centerOn(current.center.x + current.center.width / 2, current.center.y + current.center.height / 2)
}

function zoomAt(nextZoom: number, clientX?: number, clientY?: number): void {
  const el = canvasEl.value
  const prev = zoom.value || 1
  const next = clampZoom(nextZoom)
  if (Math.abs(next - prev) < 1e-4) return
  let cx = 0
  let cy = 0
  if (el) {
    const rect = el.getBoundingClientRect()
    cx = clientX == null ? rect.width / 2 : clientX - rect.left
    cy = clientY == null ? rect.height / 2 : clientY - rect.top
  }
  // 以光标（或视口中心）为锚点：保持锚点对应的画布坐标在变换前后不动。
  panX = cx - ((cx - panX) * next) / prev
  panY = cy - ((cy - panY) * next) / prev
  zoom.value = next
  applyTransform()
  afterViewportChange()
}

function zoomIn(): void {
  const step = zoom.value < 0.25 ? 1.45 : 1.2
  zoomAt(zoom.value * step)
}

function zoomOut(): void {
  const step = zoom.value <= 0.25 ? 1.45 : 1.2
  zoomAt(zoom.value / step)
}

function zoomReset(): void {
  rememberCamera()
  zoom.value = 1
  anchorCamera()
  applyTransform()
  afterViewportChange()
}

function computeFit(
  bounds: { x: number; y: number; w: number; h: number },
  maxZoom: number
): { zoom: number; panX: number; panY: number } | null {
  const el = canvasEl.value
  if (!el || !el.clientWidth || !el.clientHeight || !bounds.w || !bounds.h) return null
  const cw = el.clientWidth
  const ch = el.clientHeight
  const z = clampZoom(
    Math.min(maxZoom, (cw - FIT_PADDING * 2) / bounds.w, (ch - FIT_PADDING * 2) / bounds.h)
  )
  return {
    zoom: z,
    panX: Math.round((cw - bounds.w * z) / 2 - bounds.x * z),
    panY: Math.round((ch - bounds.h * z) / 2 - bounds.y * z)
  }
}

/** 适应视图（工具栏「适应视图」）：完整容纳当前布局范围；过小时提示改用折叠/聚焦。 */
function fitAll(): void {
  rememberCamera()
  const fit = computeFit(layout.value.bounds, 1.2)
  if (!fit) return
  zoom.value = fit.zoom
  panX = fit.panX
  panY = fit.panY
  pendingFrame = false
  applyTransform()
  afterViewportChange()
  if (fit.zoom < 0.35 && !foldHintShown) {
    foldHintShown = true
    new Notice('当前展开条目较多，可按层级折叠或聚焦当前条目浏览')
  }
}

/** 初始取景：能完整看清就用适应；否则用可读缩放并锚定当前条目 / 中心卡片。 */
function frameTree(): void {
  const el = canvasEl.value
  if (!el || !el.clientWidth || !el.clientHeight) return
  const fit = computeFit(layout.value.bounds, 1.1)
  if (fit && fit.zoom >= READABLE_MIN_ZOOM) {
    zoom.value = fit.zoom
    panX = fit.panX
    panY = fit.panY
    applyTransform()
  } else {
    zoom.value = Math.max(READABLE_MIN_ZOOM, DEFAULT_READABLE_ZOOM)
    anchorCamera()
    applyTransform()
  }
  pendingFrame = false
  afterViewportChange()
}

function onWheel(event: WheelEvent): void {
  const el = canvasEl.value
  if (!el) return
  const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
  const factor = Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0016))
  zoomAt(zoom.value * factor, event.clientX, event.clientY)
}

/* ------------------------------ 折叠 ------------------------------ */

/** 展开某节点的全部祖先，保证目标可见（只改 store 折叠，不触碰节点数据）。 */
function openPath(uid: string | null): void {
  const path = docPath.value
  const idx = index.value
  if (!path || !idx || !uid) return
  if (!idx.byId.has(uid)) return
  const ids = lorePathIds(idx, uid)
  const start = focusedUid.value ? ids.indexOf(focusedUid.value) + 1 : 0
  for (const ancestor of ids.slice(start, -1)) {
    if (foldedSet.value.has(ancestor)) store.setFold(path, ancestor, false)
  }
}

function toggleFold(uid: string): void {
  const path = docPath.value
  if (!path) return
  if (editing.value) finishEdit('commit')
  store.toggleFold(path, uid)
}

/**
 * 按层级折叠 / 展开（level：0=全部折叠，1..N=展开至第 N 级，Infinity=全部展开）。
 * - 总览模式直接走 `store.foldToLevel`（与节点大纲共用 `ui.folded`，按文档根计算）；
 * - 聚焦模式只调整聚焦子树内节点的折叠，不影响文档其余分支。
 */
function applyFoldLevel(level: number): void {
  const path = docPath.value
  const idx = index.value
  if (!path || !idx) return
  if (editing.value) finishEdit('commit')
  cancelDrag()
  const normalized = Number.isFinite(level) ? Math.max(0, Math.floor(level)) : Infinity
  const scopeRoots = roots.value
  if (!focusedNode.value) {
    store.foldToLevel(path, normalized)
  } else {
    const target = loreFoldedIdsForLevel(scopeRoots, childrenOf, normalized)
    const scope = new Set<string>()
    const walk = (uid: string): void => {
      if (scope.has(uid)) return
      scope.add(uid)
      for (const child of childrenOf(uid)) walk(child)
    }
    for (const rootId of scopeRoots) walk(rootId)
    for (const uid of scope) {
      if (!childrenOf(uid).length) continue
      const shouldFold = target.has(uid)
      if (foldedSet.value.has(uid) !== shouldFold) store.setFold(path, uid, shouldFold)
    }
  }
  void nextTick(() => {
    measureAll()
    frameTree()
  })
}

/* ------------------------------ 聚焦 ------------------------------ */

/** 聚焦当前条目：当前条目提升为工作中心卡片，其直接子条目作为分支。 */
function focusActive(): void {
  const uid = activeUid.value
  const path = docPath.value
  if (!uid || !path || !index.value?.byId.has(uid)) return
  if (editing.value) finishEdit('commit')
  cancelDrag()
  host.enterBranch(path, uid)
}

function exitFocus(): void {
  if (!focusedUid.value) return
  if (editing.value) finishEdit('commit')
  cancelDrag()
  host.leaveBranch()
}

watch(focusedUid, () => {
  // 离开分支时恢复原来的折叠层级，仅显式定位时展开路径。
  void nextTick(() => {
    measureAll()
    frameTree()
  })
})

/** 响应 `store.state.revealTick`（来自目录树 / Peek / 历史返回 / 「在条目中定位」）：展开祖先并居中当前条目。 */
async function focusReveal(): Promise<void> {
  const uid = activeUid.value
  if (!uid || !docPath.value || !index.value?.byId.has(uid)) return
  if (editing.value && editing.value.uid !== uid) finishEdit('commit')
  if (focusedUid.value) {
    const pathIds = lorePathIds(index.value, uid)
    if (!pathIds.includes(focusedUid.value)) host.clearBranch()
  }
  openPath(uid)
  await nextTick()
  measureAll()
  if (focusedNode.value && focusedNode.value.uid === uid) {
    // 当前条目正是聚焦中心卡片：直接居中中心卡片。
    if (zoom.value < 0.75) zoom.value = FOCUS_TARGET_ZOOM
    const center = layout.value.center
    centerOn(center.x + center.width / 2, center.y + center.height / 2)
    pendingFrame = false
    afterViewportChange()
    return
  }
  const target = layout.value.nodes.find((node) => node.id === uid)
  if (!target) return
  if (zoom.value < 0.75) zoom.value = FOCUS_TARGET_ZOOM
  centerNode(target)
  pendingFrame = false
  afterViewportChange()
}

/* ------------------------------ 卡片尺寸实测 ------------------------------ */

function nodeRef(key: string): (el: RefEl) => void {
  let setter = refSetters.get(key)
  if (!setter) {
    setter = (el: RefEl) => trackNode(key, el)
    refSetters.set(key, setter)
  }
  return setter
}

function trackNode(key: string, el: RefEl): void {
  const next = el instanceof HTMLElement ? el : null
  const prev = nodesEls.get(key) ?? null
  if (next === prev) return
  if (prev) {
    observer?.unobserve(prev)
    nodesEls.delete(key)
  }
  if (next) {
    nodesEls.set(key, next)
    observer?.observe(next)
  }
}

/** 读取当前卡片布局尺寸；仅当有变化时替换 sizes（驱动 layout 重算一次）。 */
function measureAll(): void {
  let next: Map<string, LoreTreeSize> | null = null
  for (const [key, el] of nodesEls) {
    const width = el.offsetWidth
    const height = el.offsetHeight
    if (!width || !height) continue
    const prev = sizes.value.get(key)
    if (prev && prev.width === width && prev.height === height) continue
    if (!next) next = new Map(sizes.value)
    next.set(key, { width, height })
  }
  if (next) sizes.value = next
}

let lastCanvas: { w: number; h: number } | null = null
function onResize(list: ResizeObserverEntry[]): void {
  let next: Map<string, LoreTreeSize> | null = null
  let canvasResized = false
  for (const entry of list) {
    const target = entry.target as HTMLElement
    if (target === canvasEl.value) {
      const { clientWidth: w, clientHeight: h } = target
      if (!w || !h) continue
      // 展开侧栏、切换专注或调整分屏时保留画布中心，不改变用户的缩放。
      if (lastCanvas && !pendingFrame) {
        panX += (w - lastCanvas.w) / 2
        panY += (h - lastCanvas.h) / 2
        applyTransform()
        afterViewportChange()
      }
      lastCanvas = { w, h }
      canvasResized = true
      continue
    }
    const key = target.dataset.rlTmKey
    if (!key || nodesEls.get(key) !== target) continue
    const width = target.offsetWidth
    const height = target.offsetHeight
    const prev = sizes.value.get(key)
    if (!width || !height || (prev && prev.width === width && prev.height === height)) continue
    if (!next) next = new Map(sizes.value)
    next.set(key, { width, height })
  }
  if (next) sizes.value = next
  if (pendingFrame && (next || canvasResized)) {
    void nextTick(() => {
      if (!pendingFrame) return
      measureAll()
      frameTree()
    })
  }
}

/* ------------------------------ 指针：平移 / 拖拽重挂 ------------------------------ */

function onCanvasPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  const target = event.target as HTMLElement | null
  if (!target) return
  // 卡片 / 中心卡片 / 按钮 / 输入控件上不平移（卡片自身处理拖拽与编辑）。
  if (
    target.closest(
      '.rl-tm-node, .rl-tm-center, .rl-tm-dock, .rl-tm-editor, .rl-tm-input, button, a, input, textarea, [contenteditable="true"]'
    )
  ) {
    return
  }
  if (editing.value) finishEdit('commit')
  const el = canvasEl.value
  if (!el) return
  panGesture = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    origX: panX,
    origY: panY
  }
  panning.value = true
  try {
    el.setPointerCapture(event.pointerId)
  } catch {
    /* 忽略捕获失败（部分宿主不支持） */
  }
}

function onCanvasPointerMove(event: PointerEvent): void {
  const gesture = panGesture
  if (!gesture || event.pointerId !== gesture.pointerId) return
  panX = Math.round(gesture.origX + (event.clientX - gesture.startX))
  panY = Math.round(gesture.origY + (event.clientY - gesture.startY))
  applyTransform()
  schedulePersist()
}

function onCanvasPointerUp(event: PointerEvent): void {
  const gesture = panGesture
  if (!gesture || event.pointerId !== gesture.pointerId) return
  panGesture = null
  panning.value = false
  const el = canvasEl.value
  try {
    if (el?.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId)
  } catch {
    /* 忽略 */
  }
  afterViewportChange()
}

/** 拖拽落点探测：中心卡片 → 根级 / 聚焦节点内部；节点卡片 → 上缘 before / 下缘 after / 中间 inside。 */
function targetAt(x: number, y: number): DropTarget | null {
  const canvas = canvasEl.value
  if (!canvas) return null
  const hit = document.elementFromPoint(x, y) as HTMLElement | null
  if (!hit || !canvas.contains(hit)) return null
  if (hit.closest('[data-rl-tm-center]')) {
    const focus = focusedUid.value
    return { key: CENTER_KEY, id: focus, mode: focus ? 'inside' : 'root' }
  }
  const el = hit.closest('.rl-tm-node[data-uid]') as HTMLElement | null
  if (!el) return null
  const uid = el.dataset.uid ?? ''
  if (!uid) return null
  const rect = el.getBoundingClientRect()
  const edge = Math.min(16, rect.height * 0.25)
  const mode: DropDropMode = y < rect.top + edge ? 'before' : y > rect.bottom - edge ? 'after' : 'inside'
  return { key: uid, id: uid, mode }
}

/**
 * 落点预校验：在节点副本上模拟 `store.moveNode` 的落点修正 → `planLoreMove` → `applyLoreMovePlan`
 * → `validateLoreTreeInvariants`，只有会被 store 接受并满足可表达树不变式的落点才高亮。
 * 全程只读 store（不改折叠、不改块 ID、不改任何节点），单次悬停目标变化最多一次 O(n) 校验。
 */
function isValidDrop(sourceUid: string, target: DropTarget): boolean {
  const doc = store.state.activeDoc
  const idx = index.value
  const source = idx?.byId.get(sourceUid)
  if (!doc || !idx || !source) return false
  const clone: LoreNode[] = doc.nodes.map((node) => ({ ...node, source: { ...node.source } }))
  const isHeading = source.blockType === 'heading'
  const targetNode = target.id ? idx.byId.get(target.id) : null
  let patches: LoreMovePatch[] = []

  if (target.mode === 'root') {
    if (!isHeading) {
      // 与 store.moveNode 一致：非标题落到文档级追加位（末尾标题子树）或根级末尾。
      const appendParent = resolveDocumentAppendParent(idx)
      patches =
        appendParent !== null
          ? planLoreMove(clone, sourceUid, appendParent, 'inside', { allowRoot: true })
          : planLoreMove(clone, sourceUid, null, 'root', { allowRoot: true })
    } else {
      patches = planLoreMove(clone, sourceUid, target.id, 'root', { allowRoot: true })
    }
  } else if (target.mode === 'inside' && !isHeading && target.id) {
    if (!targetNode) return false
    // 与 store.moveNode 一致：非标题 inside 先沿最后的标题子链下钻。
    const parent = resolveLastChildTarget(idx, target.id)
    patches = planLoreMove(clone, sourceUid, parent, 'inside', { allowRoot: true })
  } else if (target.mode === 'after' && !isHeading && targetNode?.blockType === 'heading') {
    // 与 store.moveNode / moveAsFirstChildOf 一致：非标题 after 标题 → 改为该标题的首个子节点。
    if (lorePathIds(idx, targetNode.uid).includes(sourceUid)) return false
    if (source.parentId === targetNode.uid && source.sortOrder <= 0) return false
    const children = idx.children.get(targetNode.uid) ?? []
    const minOrder = children.reduce((min, child) => Math.min(min, child.sortOrder), 0)
    const moving = clone.find((node) => node.uid === sourceUid)
    if (!moving) return false
    moving.parentId = targetNode.uid
    moving.sortOrder = minOrder - 1000
    return validateLoreTreeInvariants(clone).length === 0
  } else if (!target.id) {
    return false
  } else {
    patches = planLoreMove(clone, sourceUid, target.id, target.mode, { allowRoot: true })
  }

  if (!patches.length) return false
  const applied = applyLoreMovePlan(clone, patches, { markDirty: false })
  if (!applied.changed) return false
  return validateLoreTreeInvariants(clone).length === 0
}

function startDrag(node: LoreTreeLayoutNode, event: PointerEvent): void {
  if (event.button !== 0 || dragGesture) return
  if (editing.value) finishEdit('cancel')
  const path = docPath.value
  if (!path) return
  const current = nodeOf(node.id)
  if (!current) return
  store.selectNode(path, node.id, { reveal: false })
  const handle = event.currentTarget as HTMLElement | null
  if (!handle) return
  try {
    handle.setPointerCapture(event.pointerId)
  } catch {
    /* 忽略 */
  }
  dragGesture = {
    uid: node.id,
    pointerId: event.pointerId,
    handle,
    startX: event.clientX,
    startY: event.clientY,
    label: (current.text || '（空节点）').trim().slice(0, 50) || '条目',
    moved: false
  }
}

function moveDragLabel(x: number, y: number): void {
  const el = dragLabelEl.value
  if (!el) return
  el.style.left = `${Math.round(x + 14)}px`
  el.style.top = `${Math.round(y + 12)}px`
}

function onDragMove(event: PointerEvent): void {
  const gesture = dragGesture
  if (!gesture || event.pointerId !== gesture.pointerId) return
  const x = event.clientX
  const y = event.clientY
  if (!gesture.moved) {
    if (Math.hypot(x - gesture.startX, y - gesture.startY) < 5) return
    gesture.moved = true
    draggingUid.value = gesture.uid
    dragLabel.value = gesture.label
    moveDragLabel(x, y)
  } else {
    moveDragLabel(x, y)
  }
  const next = targetAt(x, y)
  const prev = dropTarget.value
  if (prev?.key === next?.key && prev?.mode === next?.mode) return
  dropTarget.value = next && isValidDrop(gesture.uid, next) ? next : null
}

function endDrag(event: PointerEvent | null, apply: boolean): void {
  const gesture = dragGesture
  if (!gesture) return
  if (event && event.pointerId !== gesture.pointerId) return
  dragGesture = null
  try {
    if (gesture.handle.hasPointerCapture(gesture.pointerId)) {
      gesture.handle.releasePointerCapture(gesture.pointerId)
    }
  } catch {
    /* 忽略 */
  }
  draggingUid.value = ''
  dragLabel.value = ''
  dropTarget.value = null
  if (!apply || !gesture.moved || !event) return
  const raw = targetAt(event.clientX, event.clientY)
  const target = raw && isValidDrop(gesture.uid, raw) ? raw : null
  if (!target) return
  const path = docPath.value
  if (!path) return
  // 松手调用 store.moveNode（before/after/inside/root，根级移动需 allowRoot）；返回 false 时卡片留在原位。
  const ok = store.moveNode(path, gesture.uid, target.id, target.mode, { allowRoot: true })
  if (!ok) return
  openPath(gesture.uid)
  void nextTick(() => {
    measureAll()
    nodesEls.get(gesture.uid)?.focus({ preventScroll: true })
  })
}

function cancelDrag(): void {
  const gesture = dragGesture
  dragGesture = null
  if (gesture) {
    try {
      if (gesture.handle.hasPointerCapture(gesture.pointerId)) {
        gesture.handle.releasePointerCapture(gesture.pointerId)
      }
    } catch {
      /* 忽略 */
    }
  }
  draggingUid.value = ''
  dragLabel.value = ''
  dropTarget.value = null
}

/* ------------------------------ 卡片内容点击委托（外链 / 双链） ------------------------------ */

function onCardHtmlClick(event: MouseEvent): void {
  const path = docPath.value
  const root = event.currentTarget as HTMLElement | null
  if (!path || !root) return
  handleLoreHtmlClick(event, path, store)
}

/* ------------------------------ 选择 / 右键菜单 ------------------------------ */

function selectCard(uid: string): void {
  const path = docPath.value
  if (!path) return
  if (editing.value && editing.value.uid !== uid) finishEdit('commit')
  // reveal:false：画布内点击只切换选中，不让 revealTick 触发镜头跳动。
  store.selectNode(path, uid, { reveal: false })
}

function onCenterClick(): void {
  if (focusedUid.value) selectCard(focusedUid.value)
}

function openCardSelection(event: MouseEvent, docPath: string): boolean {
  const field = editField.value
  if (!editing.value || !field || !field.contains(event.target as Node)) return false
  const sel = field.ownerDocument.getSelection()
  const range = sel?.rangeCount ? sel.getRangeAt(0) : null
  if (!range || !insideSelection(range, field, event.clientX, event.clientY)) return false
  const uid = editing.value.uid
  store.openContextMenu({
    x: event.clientX, y: event.clientY,
    target: { anchor: 'editor', viewId: host.id, docPath, nodeUid: uid, selectedUids: [uid] },
  })
  return true
}

function onNodeContextMenu(node: LoreTreeLayoutNode, event: MouseEvent): void {
  const path = docPath.value
  if (!path) return
  if (composing || openCardSelection(event, path) || !finishEdit('commit')) return
  selectCard(node.id)
  store.openContextMenu({
    x: event.clientX,
    y: event.clientY,
    target: { anchor: 'map-card', viewId: host.id, link: menuLinkAt(event), docPath: path, nodeUid: node.id, selectedUids: [node.id] }
  })
}

function onCenterContextMenu(event: MouseEvent): void {
  const path = docPath.value
  if (!path) return
  if (composing || openCardSelection(event, path) || !finishEdit('commit')) return
  const uid = focusedUid.value
  store.openContextMenu({
    x: event.clientX,
    y: event.clientY,
    target: { anchor: 'map-card', viewId: host.id, link: menuLinkAt(event), docPath: path, nodeUid: uid, selectedUids: uid ? [uid] : [] }
  })
}

/* ------------------------------ 内联富文本编辑 ------------------------------ */

function placeCaret(field: HTMLElement, point: { x: number; y: number } | null): void {
  const selection = window.getSelection()
  if (!selection) return
  if (point) {
    const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }
    if (typeof doc.caretRangeFromPoint === 'function') {
      const range = doc.caretRangeFromPoint(point.x, point.y)
      if (range && field.contains(range.startContainer)) {
        selection.removeAllRanges()
        selection.addRange(range)
        return
      }
    }
  }
  const range = document.createRange()
  range.selectNodeContents(field)
  range.collapse(false)
  selection.removeAllRanges()
  selection.addRange(range)
}

function startEdit(uid: string, target: 'node' | 'center', event?: MouseEvent): void {
  const path = docPath.value
  const node = nodeOf(uid)
  if (!path || !node) return
  if (editing.value) {
    if (editing.value.uid === uid) return
    if (!finishEdit('commit')) return
  }
  if (node.blockType === 'image') {
    new Notice('图片条目请在节点大纲中编辑')
    return
  }
  cancelDrag()
  if (target === 'node') selectCard(uid)
  editing.value = { uid, target }
  hoveredUid.value = ''
  const point = event && event.detail ? { x: event.clientX, y: event.clientY } : null
  void nextTick(() => {
    const field = editField.value
    if (!field) return
    field.innerHTML = nodeOf(uid)?.html ?? ''
    initialHtml = field.innerHTML
    field.focus({ preventScroll: true })
    placeCaret(field, point)
    measureAll()
  })
}

/**
 * 结束编辑：commit = 序列化为行内 Markdown 并经 `store.updateNodeMarkdown(..., { group: null })` 写回；
 * cancel = 丢弃 DOM 修改。校验失败时保留草稿并阻止导航，供用户继续修正。
 */
function finishEdit(reason: 'commit' | 'cancel'): boolean {
  const current = editing.value
  if (!current) return true
  const path = docPath.value
  const node = nodeOf(current.uid)
  if (reason === 'commit' && composing) {
    new Notice('请先完成输入法选字')
    return false
  }
  if (reason === 'commit' && path && node && editField.value && editField.value.innerHTML !== initialHtml) {
    const field = editField.value
    // 先归一 execCommand 产物（<font> → <span style>、嵌套颜色 span 展平），再交给行内 Markdown 序列化器：
    // htmlToMarkdownInline 自行处理白名单标签 / 原子 data-md 转义，无需先经 sanitizeInlineHtml（后者会剥离 <div>/<strike> 等编辑中间态）。
    normalizeColorNodes(field)
    flattenColorSpans(field)
    const markdown = htmlToMarkdownInline(field.innerHTML)
    if (markdown !== node.markdown) {
      const ok = store.updateNodeMarkdown(path, current.uid, markdown, { group: null })
      if (!ok) {
        new Notice('内容无法保存，请修改后再切换，或按 Esc 取消编辑')
        field.focus({ preventScroll: true })
        placeCaret(field, null)
        return false
      }
    }
  }
  editing.value = null
  composing = false
  const uid = current.uid
  void nextTick(() => {
    measureAll()
    if (reason === 'cancel' || current.target === 'node') {
      const el = current.target === 'center' ? nodesEls.get(CENTER_KEY) : nodesEls.get(uid)
      el?.focus({ preventScroll: true })
    }
  })
  return true
}

function onEditorKeydown(event: KeyboardEvent): void {
  if (event.isComposing || composing || event.keyCode === 229) return
  const modifier = event.ctrlKey || event.metaKey
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    finishEdit('cancel')
    return
  }
  if (modifier && event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    finishEdit('commit')
    return
  }
  if (event.key === 'Enter' && !modifier) {
    // 单独 Enter：软换行（<br>），不触发卡片级 Enter 快捷键。
    event.stopPropagation()
  }
  // 阻止冒泡到画布撤销快捷键（编辑态撤销交给浏览器原生 contenteditable 栈）。
  event.stopPropagation()
}

function onEditorInput(): void {
  // 不在输入过程中写回（提交时机：Ctrl+Enter / 完成 / 失焦点击外部），避免每键一次 store 写与重排。
}

function onEditorPaste(event: ClipboardEvent): void {
  event.preventDefault()
  event.stopPropagation()
  const text = event.clipboardData?.getData('text/plain') ?? ''
  if (!text) return
  const doc = document as Document & { execCommand?: (cmd: string, ui?: boolean, value?: string) => boolean }
  if (typeof doc.execCommand === 'function') {
    doc.execCommand('insertText', false, text)
  }
}

function onEditorClick(event: MouseEvent): void {
  const path = docPath.value
  const root = editField.value
  if (!path || !root) return
  if (handleLoreHtmlClick(event, path, store)) {
    // 原子链接/外链点击后保持编辑焦点
    root.focus({ preventScroll: true })
  }
}

/** 把 execCommand 产生的 `<font>` 统一成 `<span style="...">`，便于 htmlToMarkdownInline 还原颜色。 */
function normalizeColorNodes(root: HTMLElement): void {
  const fonts = Array.from(root.querySelectorAll('font'))
  for (const font of fonts) {
    const span = document.createElement('span')
    const color = font.getAttribute('color')
    const style = (font.getAttribute('style') ?? '').trim()
    const css = [style, color ? `color:${color}` : ''].filter(Boolean).join(';')
    if (css) span.setAttribute('style', css)
    while (font.firstChild) span.appendChild(font.firstChild)
    font.replaceWith(span)
  }
}

/**
 * 展平嵌套的纯样式 `<span style>`（execCommand 先加文字色再加底色时可能产生内层 span）。
 * 仅合并 class 为空的普通样式 span；原子 span.rl-link 不动。
 */
function flattenColorSpans(root: HTMLElement): void {
  const spans = Array.from(root.querySelectorAll<HTMLElement>('span[style]'))
  for (const span of spans) {
    if (span.classList.length > 0 || span.hasAttribute('data-md')) continue
    const parent = span.parentElement
    if (!parent || parent === root) continue
    if (parent.tagName !== 'SPAN' || parent.classList.length > 0 || parent.hasAttribute('data-md')) continue
    for (const prop of ['color', 'background-color'] as const) {
      const value = span.style.getPropertyValue(prop)
      if (value) parent.style.setProperty(prop, value)
    }
    while (span.firstChild) parent.insertBefore(span.firstChild, span)
    parent.removeChild(span)
  }
}

function focusEditor(): boolean {
  const field = editField.value
  if (!field) return false
  field.focus({ preventScroll: true })
  return true
}

function runCommand(command: string, value?: string): void {
  if (!focusEditor()) return
  const doc = document as Document & { execCommand?: (cmd: string, ui?: boolean, val?: string) => boolean }
  if (typeof doc.execCommand !== 'function') return
  try {
    doc.execCommand(command, false, value)
  } catch {
    /* 忽略宿主不支持的命令 */
  }
}

function formatInline(command: 'bold' | 'italic' | 'underline' | 'strikeThrough'): void {
  // 布尔格式用默认 styleWithCSS=false，生成 <b>/<i>/<u>/<strike>，与行内 Markdown 序列化一致。
  const doc = document as Document & { execCommand?: (cmd: string, ui?: boolean, val?: string) => boolean }
  if (!focusEditor() || typeof doc.execCommand !== 'function') return
  try {
    doc.execCommand('styleWithCSS', false, 'false')
    doc.execCommand(command, false)
  } catch {
    /* 忽略 */
  }
  const field = editField.value
  if (field) normalizeColorNodes(field)
}

function applyEditorColor(property: 'color' | 'background-color', value: string): void {
  const doc = document as Document & { execCommand?: (cmd: string, ui?: boolean, val?: string) => boolean }
  if (!focusEditor() || typeof doc.execCommand !== 'function') return
  try {
    doc.execCommand('styleWithCSS', false, 'true')
    doc.execCommand(property === 'color' ? 'foreColor' : 'hiliteColor', false, value)
    doc.execCommand('styleWithCSS', false, 'false')
  } catch {
    /* 忽略 */
  }
  const field = editField.value
  if (field) {
    normalizeColorNodes(field)
    flattenColorSpans(field)
  }
}

/** 当前选区（非折叠）或整张卡片（折叠/无选区）内命中的格式元素。 */
function selectionTargets(root: HTMLElement, selector: string): HTMLElement[] {
  const all = Array.from(root.querySelectorAll<HTMLElement>(selector))
  const selection = window.getSelection()
  const range =
    selection && selection.rangeCount > 0 && selection.anchorNode && root.contains(selection.anchorNode)
      ? selection.getRangeAt(0)
      : null
  if (!range || range.collapsed) return all
  return all.filter((el) => range.intersectsNode(el))
}

function stripColorFromElement(el: HTMLElement, properties: readonly ('color' | 'background-color')[]): void {
  let target = el
  if (target.tagName === 'FONT') {
    const span = document.createElement('span')
    const color = target.getAttribute('color')
    const style = (target.getAttribute('style') ?? '').trim()
    const css = [style, color ? `color:${color}` : ''].filter(Boolean).join(';')
    if (css) span.setAttribute('style', css)
    while (target.firstChild) span.appendChild(target.firstChild)
    target.replaceWith(span)
    target = span
  }
  for (const prop of properties) target.style.removeProperty(prop)
  const style = target.getAttribute('style')
  if (!style || !style.trim()) {
    const parent = target.parentNode
    if (parent) {
      while (target.firstChild) parent.insertBefore(target.firstChild, target)
      parent.removeChild(target)
    }
  }
}

/** 清除文字颜色 / 底色（保留粗斜下划线删除线等其它格式）。 */
function clearEditorColor(properties: readonly ('color' | 'background-color')[]): void {
  const root = editField.value
  if (!root || !focusEditor()) return
  const targets = selectionTargets(root, 'span[style], font')
  for (const el of targets) stripColorFromElement(el, properties)
}

/** 清除全部行内格式（保留原子链接与图片）。 */
function clearEditorFormat(): void {
  const root = editField.value
  if (!root || !focusEditor()) return
  runCommand('styleWithCSS', 'false')
  runCommand('removeFormat')
  const targets = selectionTargets(
    root,
    'b, strong, i, em, u, ins, s, strike, del, font, span:not(.rl-link)'
  )
  for (const el of targets) {
    if (el.classList.contains('rl-link')) continue
    if (el.querySelector('span.rl-link, img, a')) {
      // 含原子节点的容器仅展开，不丢原子
      const parent = el.parentNode
      if (!parent) continue
      while (el.firstChild) parent.insertBefore(el.firstChild, el)
      parent.removeChild(el)
      continue
    }
    const parent = el.parentNode
    if (!parent) continue
    while (el.firstChild) parent.insertBefore(el.firstChild, el)
    parent.removeChild(el)
  }
  normalizeColorNodes(root)
}

/** 点击画布外（非编辑器 / 工具栏）时提交编辑，避免内容丢失。 */
function onDocPointerDown(event: PointerEvent): void {
  if (!editing.value) return
  const target = event.target as HTMLElement | null
  if (!target) return
  if (target.closest('.rl-tm-dock, .rl-tm-editor, .rl-tm-input, .rl-menu-host')) return
  if (!finishEdit('commit')) {
    event.preventDefault()
    event.stopPropagation()
  }
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && dragGesture) {
    event.preventDefault()
    cancelDrag()
  }
}

/* ------------------------------ 画布快捷键（撤销 / 重做） ------------------------------ */

async function onCanvasKeydown(event: KeyboardEvent): Promise<void> {
  if (event.isComposing || event.defaultPrevented) return
  const target = event.target as HTMLElement | null
  if (target?.closest?.('.rl-tm-input')) return
  if (!(event.ctrlKey || event.metaKey)) return
  const key = event.key.toLowerCase()
  if (key !== 'z' && key !== 'y') return
  const path = docPath.value
  if (!path) return
  event.preventDefault()
  const ok = key === 'y' || event.shiftKey ? await store.redo(path) : await store.undo(path)
  if (ok) openPath(activeUid.value)
}

/* ------------------------------ 渲染辅助 ------------------------------ */

function nodeStyle(node: LoreTreeLayoutNode): Record<string, string> {
  const isEditing = editing.value?.uid === node.id && editing.value.target === 'node'
  return {
    left: `${node.x}px`,
    top: `${node.y}px`,
    maxWidth: `${isEditing ? Math.max(node.columnWidth, 560) : node.columnWidth}px`
  }
}

function centerStyle(): Record<string, string> {
  const center = layout.value.center
  const isEditing = editing.value?.target === 'center'
  return {
    left: `${center.x}px`,
    top: `${center.y}px`,
    maxWidth: `${isEditing ? 560 : 320}px`
  }
}

function nodeClasses(node: LoreTreeLayoutNode): Record<string, boolean> {
  const current = nodeOf(node.id)
  const drop = dropTarget.value
  const isEditing = editing.value?.uid === node.id
  return {
    'is-root': node.depth === 0,
    'is-empty': isEmptyCard(node.id),
    'is-active': node.id === activeUid.value,
    'is-selected': node.id === activeUid.value,
    'is-hovered': hoveredUid.value === node.id,
    'is-editing': isEditing,
    'is-collapsed': node.collapsed,
    'is-heading': current?.blockType === 'heading',
    'is-image': current?.blockType === 'image',
    'is-dragging': draggingUid.value === node.id,
    'is-drop-before': !!drop && drop.key === node.id && drop.mode === 'before',
    'is-drop-after': !!drop && drop.key === node.id && drop.mode === 'after',
    'is-drop-inside': !!drop && drop.key === node.id && drop.mode === 'inside'
  }
}

const activePathIds = computed(() => new Set(store.state.activePath.map(node => node.uid)))

function edgeClass(edge: LoreTreeLayoutEdge): Record<string, boolean> {
  const active = activeUid.value
  const hover = hoveredUid.value
  return {
    'is-root-edge': edge.depth === 0,
    'is-active': !!active && (activePathIds.value.has(edge.id) || edge.parentId === active),
    'is-hovered': !!hover && (edge.id === hover || edge.parentId === hover)
  }
}

function onNodeLeave(uid: string): void {
  if (hoveredUid.value === uid) hoveredUid.value = ''
}

const emptyText = computed(() => {
  if (!docPath.value) return '暂无设定集'
  const idx = index.value
  if (!idx) return ''
  if (focusedNode.value) {
    return roots.value.length ? '' : '该条目下暂无子条目'
  }
  if (!idx.roots.length) return '暂无设定条目'
  return ''
})

const centerIsEmpty = computed(() => !!focusedNode.value && isEmptyCard(focusedNode.value.uid))

/* ------------------------------ 生命周期与监听 ------------------------------ */

watch(
  docPath,
  (next, prev) => {
    if (next === prev) return
    if (editing.value) finishEdit('cancel')
    cancelDrag()
    previousCamera = null
    hoveredUid.value = ''
    sizes.value = new Map()
    loadViewport(next)
    emit('focus-change', { focused: false, uid: null })
    void nextTick(() => {
      measureAll()
      if (pendingFrame) frameTree()
    })
  },
  { flush: 'post' }
)

watch(entries, (current) => {
  let stale = false
  for (const key of sizes.value.keys()) {
    if (key !== CENTER_KEY && !current.has(key)) {
      stale = true
      break
    }
  }
  if (!stale) return
  const next = new Map<string, LoreTreeSize>()
  for (const [key, size] of sizes.value) {
    if (key === CENTER_KEY || current.has(key)) next.set(key, size)
  }
  sizes.value = next
})

watch([focusedUid, index], () => {
  if (focusedUid.value && !index.value?.byId.has(focusedUid.value)) {
    host.clearBranch()
  }
  if (editing.value && !index.value?.byId.has(editing.value.uid)) {
    editing.value = null
    composing = false
  }
})

watch(direction, () => {
  if (editing.value) finishEdit('cancel')
  cancelDrag()
  void nextTick(() => {
    measureAll()
    frameTree()
  })
})

watch(
  () => store.state.revealTick,
  () => {
    // 仅当前视图确实是导图时消费，避免切走视图时旧面板抢先消费属于新视图的 reveal
    if (store.state.view !== 'map') return
    markRevealConsumed(store)
    void focusReveal()
  }
)

onMounted(() => {
  host.editMapNode = uid => startEdit(uid, uid === focusedUid.value ? 'center' : 'node')
  window.addEventListener('keydown', onWindowKeydown, true)
  document.addEventListener('pointerdown', onDocPointerDown, true)
  observer = new ResizeObserver(onResize)
  const canvas = canvasEl.value
  if (canvas) observer.observe(canvas)
  for (const el of nodesEls.values()) observer.observe(el)
  // 跨视图切换（「查看导图」/ Peek 进入目标 / 历史返回）会先改 view 再递增 revealTick；
  // 本面板重新挂载后 watch 不会触发，故挂载时消费待处理的 reveal 并聚焦当前条目
  // （优先于恢复旧 mapViews 视口，否则会停留在旧位置）。
  const hadPendingReveal = store.state.view === 'map' && isRevealPending(store)
  if (hadPendingReveal) markRevealConsumed(store)
  loadViewport(docPath.value)
  void nextTick(() => {
    measureAll()
    void nextTick(() => {
      const hits = store.state.searchResult.hitIds[docPath.value ?? '']
      const hit = hits?.size && layout.value.nodes.find(n => hits.has(n.id))
      if (hadPendingReveal || (activeUid.value && hits?.has(activeUid.value))) void focusReveal()
      else if (hit) {
        centerNode(hit)
        pendingFrame = false
        afterViewportChange()
      } else if (pendingFrame) frameTree()
    })
  })
})

const stopGuard = store.beforeNavigate(() => finishEdit('commit'))
onBeforeUnmount(() => {
  stopGuard()
  if (editing.value) finishEdit('commit')
  host.editMapNode = null
  window.removeEventListener('keydown', onWindowKeydown, true)
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  cancelDrag()
  if (persistTimer != null) {
    window.clearTimeout(persistTimer)
    persistTimer = null
    persistCurrent()
  }
  observer?.disconnect()
  observer = null
  nodesEls.clear()
  refSetters.clear()
})

defineExpose({ toggleMini, goPrevious, showCenter, zoomIn, zoomOut, zoomReset, fitAll, focusActive, exitFocus, applyFoldLevel })
</script>

<template>
  <div
    ref="canvasEl"
    class="rl-tm rl-tm-canvas"
    :class="{ 'is-panning': panning, 'is-editing': !!editing }"
    tabindex="-1"
    v-label="'层级导图画布'"
    @pointerdown="onCanvasPointerDown"
    @pointermove="onCanvasPointerMove"
    @pointerup="onCanvasPointerUp"
    @pointercancel="onCanvasPointerUp"
    @wheel.prevent="onWheel"
    @keydown="onCanvasKeydown"
  >
    <!-- 内联编辑格式工具栏（固定在画布顶部） -->
    <div v-if="editing" class="rl-tm-dock" @pointerdown.stop @mousedown.prevent>
      <div class="rl-tm-dock__bar" role="toolbar" v-label="'导图条目编辑'">
        <button class="rl-tm-tool is-bold" type="button" aria-description="加粗（Ctrl+B）" v-label="'加粗'" @click="formatInline('bold')">B</button>
        <button class="rl-tm-tool is-italic" type="button" aria-description="斜体（Ctrl+I）" v-label="'斜体'" @click="formatInline('italic')">I</button>
        <button class="rl-tm-tool is-underline" type="button" aria-description="下划线（Ctrl+U）" v-label="'下划线'" @click="formatInline('underline')">U</button>
        <button class="rl-tm-tool is-strike" type="button" v-label="'删除线'" @click="formatInline('strikeThrough')">S</button>
        <i class="rl-tm-dock__sep" />
        <span class="rl-tm-dock__label">文字</span>
        <button
          v-for="color in textColors"
          :key="`t-${color}`"
          class="rl-tm-swatch"
          type="button"

          v-label="`文字颜色 ${color}`"
          @click="applyEditorColor('color', color)"
        >
          <span :style="{ color }">A</span>
        </button>
        <i class="rl-tm-dock__sep" />
        <span class="rl-tm-dock__label">底色</span>
        <button
          v-for="color in highlightColors"
          :key="`h-${color}`"
          class="rl-tm-swatch is-bg"
          type="button"

          v-label="`底色 ${color}`"
          :style="{ background: color }"
          @click="applyEditorColor('background-color', color)"
        />
        <i class="rl-tm-dock__sep" />
        <button class="rl-tm-tool" type="button" aria-description="清除文字颜色与底色（无选区时作用于整张卡片）" @click="clearEditorColor(['color', 'background-color'])">清除颜色</button>
        <button class="rl-tm-tool" type="button" aria-description="清除全部行内格式（无选区时作用于整张卡片）" @click="clearEditorFormat()">清除格式</button>
        <i class="rl-tm-dock__sep" />
        <button class="rl-tm-tool is-primary" type="button" aria-description="完成编辑（Ctrl+Enter）" @click="finishEdit('commit')">完成</button>
        <button class="rl-tm-tool" type="button" aria-description="取消编辑（Esc）" @click="finishEdit('cancel')">取消</button>
      </div>
    </div>

    <!-- 画布内容层：平移 / 缩放只改这一层的 transform -->
    <div ref="innerEl" class="rl-tm-inner" :style="zoomVars">
      <svg
        class="rl-tm-edges"
        :width="layout.bounds.w"
        :height="layout.bounds.h"
        :style="{ left: `${layout.bounds.x}px`, top: `${layout.bounds.y}px` }"
        :viewBox="`${layout.bounds.x} ${layout.bounds.y} ${layout.bounds.w} ${layout.bounds.h}`"
        aria-hidden="true"
      >
        <path
          v-for="edge in layout.edges"
          :key="edge.id"
          class="rl-tm-edge"
          :class="edgeClass(edge)"
          :d="edge.d"
        />
      </svg>

      <!-- 工作中心卡片：设定集总览，或聚焦模式下的当前条目 -->
      <div
        :ref="nodeRef(CENTER_KEY)"
        class="rl-tm-center"
        :class="{
          'is-focus': !!focusedNode,
          'is-active': !!focusedNode && focusedNode.uid === activeUid,
          'is-editing': editing?.target === 'center',
          'is-empty': centerIsEmpty,
          'is-drop-inside': !!dropTarget && dropTarget.key === CENTER_KEY
        }"
        data-rl-tm-center="1"
        :data-rl-tm-key="CENTER_KEY"
        :data-drop="dropTarget && dropTarget.key === CENTER_KEY ? dropTarget.mode : undefined"
        :style="centerStyle()"
        tabindex="0"
        @pointerdown.stop
        @click.stop="onCenterClick"
        @contextmenu.stop.prevent="onCenterContextMenu"
        @dblclick.stop="focusedNode && startEdit(focusedNode.uid, 'center', $event)"
        @keydown.enter.self.prevent="focusedNode && startEdit(focusedNode.uid, 'center')"
        @keydown.f2.self.prevent="focusedNode && startEdit(focusedNode.uid, 'center')"
      >
        <template v-if="focusedNode">
          <div class="rl-tm-center__head">
            <span class="rl-tm-center__eyebrow">聚焦条目</span>
            <button
              class="rl-tm-center__exit"
              type="button"
              aria-description="退出聚焦，回到设定集总览"
              @click.stop="exitFocus"
              @pointerdown.stop
            >退出聚焦</button>
          </div>
          <template v-if="editing?.target === 'center' && editing.uid === focusedNode.uid">
            <div class="rl-tm-editor">
              <div
                :ref="setEditField"
                class="rl-tm-input" :data-editor-uid="editing.uid"
                contenteditable="true"
                role="textbox"
                v-label="'编辑设定条目'"
                aria-multiline="true"
                spellcheck="false"
                @compositionstart="composing = true"
                @compositionend="composing = false"
                @keydown="onEditorKeydown"
                @paste="onEditorPaste"
                @click.stop="onEditorClick"
                @dblclick.stop
                @pointerdown.stop
              />
            </div>
          </template>
          <template v-else>
            <div v-if="centerIsEmpty" class="rl-tm-content is-placeholder">（空节点）</div>
            <div v-else class="rl-tm-content" v-card-images="imageSettings(store, focusedNode)" v-html="focusedNode.html" @click="onCardHtmlClick" />
            <MapAnnotation v-if="focusedNode.annotation" :text="focusedNode.annotation" />
          </template>
        </template>
        <template v-else>
          <span class="rl-tm-center__eyebrow">设定集</span>
          <span class="rl-tm-center__title">{{ docTitle || '未命名设定集' }}</span>
          <span class="rl-tm-center__meta">
            {{ index?.roots.length ?? 0 }} 个根条目 · 共 {{ index?.live.length ?? 0 }} 条
          </span>
        </template>
      </div>

      <!-- 条目卡片 -->
      <div
        v-for="node in layout.nodes"
        :key="node.id"
        :ref="nodeRef(node.id)"
        class="rl-tm-node"
        :class="nodeClasses(node)"
        :data-uid="node.id"
        :data-side="node.side"
        :data-rl-tm-key="node.id"
        :data-drop="dropTarget && dropTarget.key === node.id ? dropTarget.mode : undefined"
        :style="nodeStyle(node)"
        tabindex="0"
        role="treeitem"
        :aria-current="node.id === activeUid ? 'true' : undefined"
        :aria-expanded="node.childCount ? !node.collapsed : undefined"
        @pointerdown.stop
        @click.stop="selectCard(node.id)"
        @dblclick.stop="startEdit(node.id, 'node', $event)"
        @keydown.enter.self.prevent="startEdit(node.id, 'node')"
        @keydown.f2.self.prevent="startEdit(node.id, 'node')"
        @keydown.space.self.prevent="selectCard(node.id)"
        @mouseenter="hoveredUid = node.id"
        @mouseleave="onNodeLeave(node.id)"
        @contextmenu.stop.prevent="onNodeContextMenu(node, $event)"
      >
        <template v-if="editing?.uid === node.id && editing.target === 'node'">
          <div class="rl-tm-editor">
            <div
              :ref="setEditField"
              class="rl-tm-input" :data-editor-uid="editing.uid"
              contenteditable="true"
              role="textbox"
              v-label="'编辑设定条目'"
              aria-multiline="true"
              spellcheck="false"
              @compositionstart="composing = true"
              @compositionend="composing = false"
              @keydown="onEditorKeydown"
              @paste="onEditorPaste"
              @click.stop="onEditorClick"
              @dblclick.stop
              @pointerdown.stop
            />
          </div>
        </template>
        <template v-else>
          <div v-if="isEmptyCard(node.id)" class="rl-tm-content is-placeholder">（空节点）</div>
          <div v-else class="rl-tm-content" v-card-images="imageSettings(store, nodeOf(node.id))" v-html="htmlOf(node.id)" @click="onCardHtmlClick" />
          <MapAnnotation v-if="nodeOf(node.id)?.annotation" :text="nodeOf(node.id)?.annotation ?? ''" />
        </template>

        <button
          v-if="node.childCount"
          class="rl-tm-fold"
          :class="{ 'is-collapsed': node.collapsed }"
          type="button"
          :aria-expanded="!node.collapsed"
          v-label="node.collapsed ? `展开 ${node.childCount} 项` : `收起 ${node.childCount} 项`"
          @pointerdown.stop
          @click.stop="toggleFold(node.id)"
          @dblclick.stop
        >{{ node.collapsed ? node.childCount : '−' }}</button>

        <button
          v-if="!(editing?.uid === node.id && editing.target === 'node')"
          class="rl-tm-handle"
          type="button"
          aria-description="拖动条目（前 / 后 / 内部重挂）"
          v-label="'拖动条目'"
          @pointerdown.stop.prevent="startDrag(node, $event)"
          @pointermove="onDragMove"
          @pointerup="endDrag($event, true)"
          @pointercancel="endDrag($event, false)"
          @lostpointercapture="endDrag($event, false)"
          @click.stop
          @dblclick.stop
        />
      </div>
    </div>

    <svg v-if="minimap" class="rl-tm-mini" role="img" v-label="'缩略图，点击移动画布'"
      :viewBox="[layout.bounds.x, layout.bounds.y, layout.bounds.w, layout.bounds.h].join(' ')"
      @pointerdown.stop @click.stop="onMiniClick" @wheel.stop>
      <path v-for="edge in layout.edges" :key="'l' + edge.id" :d="edge.d" fill="none"
        stroke="var(--rl-ink-muted)" vector-effect="non-scaling-stroke" opacity=".45" />
      <rect v-for="n in layout.nodes" :key="n.id" :x="n.x" :y="n.y" :width="n.width" :height="n.height"
        :fill="activePathIds.has(n.id) ? 'var(--rl-accent)' : 'var(--rl-ink-muted)'" rx="4" />
      <rect :x="layout.center.x" :y="layout.center.y" :width="layout.center.width" :height="layout.center.height" fill="var(--rl-accent)" />
      <rect ref="overviewFrame" stroke="var(--text-accent)" fill="var(--rl-accent-soft)" vector-effect="non-scaling-stroke" stroke-width="1.5" />
    </svg>
    <p v-if="emptyText" class="rl-tm-empty" role="status">{{ emptyText }}</p>

    <!-- 拖拽标签（Teleport 到 body，根节点带 rl-root rl-portal 以继承主题变量） -->
    <Teleport to="body">
      <div
        v-show="!!draggingUid"
        ref="dragLabelEl"
        class="rl-root rl-portal rl-tm-drag-label"
        aria-hidden="true"
      >{{ dragLabel }}</div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ------------------------------ 画布 ------------------------------ */
.rl-tm {
  position: absolute;
  inset: 0;
  overflow: hidden;
  cursor: grab;
  outline: none;
  touch-action: none;
  user-select: none;
  color: var(--rl-text, var(--text-normal, #222222));
  font-family: var(--rl-font, var(--font-text, system-ui, sans-serif));
  background-color: var(--rl-bg, var(--background-primary, #ffffff));
  background-image: radial-gradient(
    circle at 1px 1px,
    color-mix(in srgb, var(--rl-text-faint, #888888) 19%, transparent) 1px,
    transparent 0
  );
  background-size: 24px 24px;
}
.rl-tm.is-panning {
  cursor: grabbing;
}
.rl-tm.is-editing {
  cursor: default;
}

.rl-tm-inner {
  position: absolute;
  left: 0;
  top: 0;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: geometricPrecision;
}

/* ------------------------------ 连线 ------------------------------ */
.rl-tm-edges {
  position: absolute;
  overflow: visible;
  pointer-events: none;
}
.rl-tm-edge {
  fill: none;
  stroke: color-mix(in srgb, var(--rl-border-strong, #9aa0a6) 82%, transparent);
  stroke-width: var(--rl-tm-edge-w, 1.35px);
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.72;
  transition: stroke 160ms ease, opacity 160ms ease;
}
.rl-tm-edge.is-root-edge {
  stroke: color-mix(in srgb, var(--rl-accent, #4c6ef5) 55%, var(--rl-border-strong, #9aa0a6));
  opacity: 0.85;
}
.rl-tm-edge.is-active,
.rl-tm-edge.is-hovered {
  stroke: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  stroke-width: var(--rl-tm-edge-active-w, 1.75px);
  opacity: 0.96;
}

/* ------------------------------ 条目卡片 ------------------------------ */
.rl-tm-node {
  position: absolute;
  display: flex;
  flex-direction: column;
  width: max-content;
  min-width: 0;
  padding: 6px 13px;
  box-sizing: border-box;
  border: 1px solid transparent;
  border-radius: 10px;
  background: var(--rl-paper);
  border-color: var(--rl-hairline);
  color: var(--rl-text, var(--text-normal, #222222));
  outline: none;
  cursor: default;
  transition: background-color 150ms ease, border-color 150ms ease, box-shadow 150ms ease, opacity 150ms ease;
}
.rl-tm-node.is-root {
  padding: 8px 14px;
  border-color: color-mix(in srgb, var(--rl-accent, #4c6ef5) 26%, var(--rl-border, #cccccc));
  border-radius: 12px;
  background: color-mix(in srgb, var(--rl-accent, #4c6ef5) 7%, var(--rl-bg, #ffffff));
  box-shadow: 0 2px 10px color-mix(in srgb, var(--rl-text, #000000) 10%, transparent);
}
.rl-tm-node.is-heading {
  border-left: 3px solid color-mix(in srgb, var(--rl-accent, #4c6ef5) 70%, transparent);
}
.rl-tm-node:hover,
.rl-tm-node.is-hovered {
  border-color: color-mix(in srgb, var(--rl-accent, #4c6ef5) 34%, var(--rl-border, #cccccc));
  background: color-mix(in srgb, var(--rl-accent, #4c6ef5) 6%, var(--rl-bg, #ffffff));
}
.rl-tm-node.is-active,
.rl-tm-node.is-selected {
  border-color: color-mix(in srgb, var(--rl-accent, #4c6ef5) 78%, var(--rl-border, #cccccc));
  background: color-mix(in srgb, var(--rl-accent, #4c6ef5) 13%, var(--rl-bg, #ffffff));
  box-shadow:
    0 0 0 2.5px color-mix(in srgb, var(--rl-accent, #4c6ef5) 18%, transparent),
    0 8px 22px color-mix(in srgb, var(--rl-text, #000000) 14%, transparent);
}
.rl-tm-node.is-editing {
  border-color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--rl-accent, #4c6ef5) 24%, transparent);
  cursor: text;
}
.rl-tm-node.is-dragging {
  opacity: 0.45;
}
.rl-tm-node.is-drop-before {
  box-shadow: 0 -3px 0 0 var(--rl-accent, var(--interactive-accent, #4c6ef5));
}
.rl-tm-node.is-drop-after {
  box-shadow: 0 3px 0 0 var(--rl-accent, var(--interactive-accent, #4c6ef5));
}
.rl-tm-node.is-drop-inside {
  outline: 2px solid var(--rl-accent, var(--interactive-accent, #4c6ef5));
  outline-offset: 3px;
}

.rl-tm-content {
  flex: 0 0 auto;
  min-width: 0;
  font-size: 14px;
  font-weight: 400;
  line-height: 1.62;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  -webkit-font-smoothing: antialiased;
}
.rl-tm-node.is-root .rl-tm-content {
  font-weight: 600;
}
.rl-tm-node.is-heading .rl-tm-content {
  font-weight: 600;
}
.rl-tm-node.is-empty .rl-tm-content,
.rl-tm-center.is-empty .rl-tm-content {
  color: var(--rl-text-faint, #999999);
  opacity: 0.78;
  font-weight: 400;
}
.rl-tm-content.is-placeholder {
  color: var(--rl-text-faint, #999999);
  font-style: italic;
}
/* 非编辑态：纯文本卡片最多 3 行，避免超长条目撑爆布局（含图片的卡片不裁剪）。 */
.rl-tm-node:not(.is-editing) .rl-tm-content:not(:has(img)),
.rl-tm-center:not(.is-editing) .rl-tm-content:not(:has(img)) {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
.rl-tm-content.has-hidden-image::after {
  content: '图片已隐藏';
  display: block;
  color: var(--text-muted);
  font: var(--font-ui-smaller) var(--font-interface);
}
.rl-tm-content :deep(img),
.rl-tm-content :deep(img.rl-image) {
  display: block;
  max-width: 100%;
  height: auto;
  border-radius: 6px;
}
.rl-tm-content :deep(.rl-link) {
  cursor: pointer;
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, currentColor 42%, transparent);
  text-underline-offset: 2px;
}
.rl-tm-content :deep(.rl-link.is-unresolved) {
  color: var(--rl-text-muted, #888888);
  text-decoration-style: dashed;
}
.rl-tm-content :deep(a.rl-external-link) {
  color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  text-decoration: underline;
  cursor: pointer;
}
.rl-tm-node[data-side='left']:not(.is-editing) .rl-tm-content {
  text-align: right;
}

/* ------------------------------ 折叠按钮 / 拖拽手柄 ------------------------------ */
.rl-tm-fold {
  position: absolute;
  top: calc(50% - 10px);
  right: -10px;
  z-index: 3;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--rl-accent, #4c6ef5) 62%, transparent);
  border-radius: 50%;
  background: var(--rl-bg, var(--background-primary, #ffffff));
  color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  box-shadow: 0 2px 8px color-mix(in srgb, var(--rl-text, #000000) 16%, transparent);
  transition: transform 140ms ease, background-color 140ms ease, border-color 140ms ease;
}
.rl-tm-node[data-side='left'] > .rl-tm-fold {
  left: -10px;
  right: auto;
}
.rl-tm-fold:hover {
  transform: scale(1.08);
  background: color-mix(in srgb, var(--rl-accent, #4c6ef5) 14%, var(--rl-bg, #ffffff));
  border-color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
}
.rl-tm-fold.is-collapsed {
  background: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  border-color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  color: var(--rl-on-accent, var(--text-on-accent, #ffffff));
}

.rl-tm-handle {
  position: absolute;
  top: calc(50% - 6px);
  left: -7px;
  z-index: 3;
  width: 12px;
  height: 12px;
  padding: 0;
  border: 1.75px solid var(--rl-accent, var(--interactive-accent, #4c6ef5));
  border-radius: 50%;
  background: color-mix(in srgb, var(--rl-accent, #4c6ef5) 16%, var(--rl-bg, #ffffff));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rl-accent, #4c6ef5) 16%, transparent);
  opacity: 0;
  transform: scale(0.82);
  cursor: grab;
  touch-action: none;
  transition: opacity 140ms ease, transform 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
}
.rl-tm-node[data-side='left'] > .rl-tm-handle {
  left: auto;
  right: -7px;
}
.rl-tm-node:hover > .rl-tm-handle,
.rl-tm-node:focus-within > .rl-tm-handle,
.rl-tm-node.is-hovered > .rl-tm-handle {
  opacity: 1;
  transform: scale(1);
}
.rl-tm-handle:hover {
  background: color-mix(in srgb, var(--rl-accent, #4c6ef5) 34%, var(--rl-bg, #ffffff));
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--rl-accent, #4c6ef5) 26%, transparent);
  transform: scale(1.12);
}
.rl-tm-handle:active {
  cursor: grabbing;
}
@media (hover: none) {
  .rl-tm-handle {
    opacity: 1;
    transform: scale(1);
  }
}

/* ------------------------------ 工作中心卡片 ------------------------------ */
.rl-tm-center {
  position: absolute;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  width: max-content;
  min-width: 120px;
  padding: 10px 20px;
  box-sizing: border-box;
  border: 1px solid color-mix(in srgb, var(--rl-accent, #4c6ef5) 62%, var(--rl-border, #cccccc));
  border-radius: 999px;
  color: var(--rl-text, var(--text-normal, #222222));
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--rl-accent, #4c6ef5) 22%, var(--rl-bg, #ffffff)),
    color-mix(in srgb, var(--rl-accent, #4c6ef5) 8%, var(--rl-bg, #ffffff))
  );
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, #ffffff 22%, transparent),
    0 8px 24px color-mix(in srgb, var(--rl-text, #000000) 18%, transparent);
  text-align: center;
  outline: none;
  cursor: default;
  transition: border-color 150ms ease, box-shadow 150ms ease, background-color 150ms ease;
}
.rl-tm-center.is-focus {
  align-items: stretch;
  min-width: 180px;
  padding: 8px 14px 10px;
  border-radius: 14px;
  text-align: left;
  cursor: pointer;
}
.rl-tm-center.is-focus.is-active {
  border-color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  box-shadow:
    0 0 0 2.5px color-mix(in srgb, var(--rl-accent, #4c6ef5) 20%, transparent),
    0 8px 24px color-mix(in srgb, var(--rl-text, #000000) 20%, transparent);
}
.rl-tm-center.is-editing {
  cursor: text;
  border-radius: 12px;
}
.rl-tm-center.is-drop-inside {
  outline: 2px solid var(--rl-accent, var(--interactive-accent, #4c6ef5));
  outline-offset: 4px;
}
.rl-tm-center__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 2px;
}
.rl-tm-center__eyebrow {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--rl-text-muted, #666666);
  text-transform: uppercase;
}
.rl-tm-center__title {
  max-width: 280px;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
  letter-spacing: 0.02em;
  overflow-wrap: anywhere;
}
.rl-tm-center__meta {
  font-size: 10.5px;
  color: var(--rl-text-muted, #666666);
}
.rl-tm-center__exit {
  flex: none;
  padding: 1px 7px;
  border: 1px solid color-mix(in srgb, var(--rl-accent, #4c6ef5) 42%, transparent);
  border-radius: 999px;
  background: transparent;
  color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  font-family: inherit;
  font-size: 10px;
  line-height: 1.6;
  cursor: pointer;
}
.rl-tm-center__exit:hover {
  background: color-mix(in srgb, var(--rl-accent, #4c6ef5) 14%, transparent);
}
.rl-tm-center .rl-tm-content {
  font-size: 15px;
  font-weight: 500;
  line-height: 1.55;
  text-align: start;
}

/* ------------------------------ 内联编辑器 ------------------------------ */
.rl-tm-editor {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.rl-tm-input {
  min-width: 140px;
  min-height: 1.62em;
  outline: none;
  cursor: text;
  user-select: text;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 14px;
  font-weight: 400;
  line-height: 1.62;
  color: inherit;
  text-align: start;
}
.rl-tm-node.is-root .rl-tm-input,
.rl-tm-center .rl-tm-input {
  font-size: 15px;
  font-weight: 500;
}
.rl-tm-input :deep(img),
.rl-tm-input :deep(img.rl-image) {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 2px 0;
  border-radius: 6px;
}
.rl-tm-input :deep(.rl-link) {
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.rl-tm-input :deep(a.rl-external-link) {
  color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  text-decoration: underline;
  cursor: pointer;
}

/* ------------------------------ 格式工具栏 ------------------------------ */
.rl-tm-dock {
  position: absolute;
  top: 10px;
  left: 10px;
  right: 10px;
  z-index: 6;
  display: flex;
  justify-content: center;
  pointer-events: none;
}
.rl-tm-dock__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  padding: 5px 6px;
  border: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  border-radius: 10px;
  background: var(--rl-bg, var(--background-primary, #ffffff));
  color: var(--rl-text, var(--text-normal, #222222));
  box-shadow: var(--rl-shadow-l, 0 10px 28px rgba(0, 0, 0, 0.22));
  pointer-events: auto;
  user-select: none;
}
.rl-tm-tool {
  display: inline-flex;
  align-items: center;
  min-height: 26px;
  padding: 2px 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}
.rl-tm-tool:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
}
.rl-tm-tool.is-bold {
  font-weight: 700;
}
.rl-tm-tool.is-italic {
  font-style: italic;
  font-family: Georgia, 'Times New Roman', serif;
}
.rl-tm-tool.is-underline {
  text-decoration: underline;
}
.rl-tm-tool.is-strike {
  text-decoration: line-through;
}
.rl-tm-tool.is-primary {
  background: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  color: var(--rl-on-accent, var(--text-on-accent, #ffffff));
  font-weight: 600;
}
.rl-tm-tool.is-primary:hover {
  background: var(--rl-accent-hover, var(--interactive-accent-hover, #3b5bdb));
}
.rl-tm-dock__label {
  padding: 0 2px;
  font-size: 11px;
  color: var(--rl-text-muted, #666666);
}
.rl-tm-dock__sep {
  display: inline-block;
  width: 1px;
  height: 18px;
  margin: 0 2px;
  background: var(--rl-border, var(--divider-color, #d0d0d0));
}
.rl-tm-swatch {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  border-radius: 5px;
  background: transparent;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
}
.rl-tm-swatch.is-bg {
  border-color: color-mix(in srgb, var(--rl-text, #000000) 22%, transparent);
}
.rl-tm-swatch:hover {
  transform: scale(1.08);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--rl-accent, #4c6ef5) 26%, transparent);
}

/* ------------------------------ 空状态 / 拖拽标签 ------------------------------ */
.rl-tm-empty {
  position: absolute;
  left: 50%;
  bottom: 20px;
  transform: translateX(-50%);
  margin: 0;
  padding: 4px 12px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--rl-bg, #ffffff) 86%, transparent);
  color: var(--rl-text-muted, #666666);
  font-size: 12px;
  pointer-events: none;
}

.rl-tm-drag-label {
  position: fixed;
  z-index: 1300;
  left: 0;
  top: 0;
  max-width: 240px;
  padding: 5px 10px;
  border: 1px solid var(--rl-accent, var(--interactive-accent, #4c6ef5));
  border-radius: 6px;
  background: var(--rl-bg, var(--background-primary, #ffffff));
  color: var(--rl-text, var(--text-normal, #222222));
  box-shadow: var(--rl-shadow-l, 0 10px 28px rgba(0, 0, 0, 0.22));
  font-family: var(--rl-font, var(--font-text, system-ui, sans-serif));
  font-size: 12px;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .rl-tm-edge,
  .rl-tm-node,
  .rl-tm-fold,
  .rl-tm-handle,
  .rl-tm-center {
    transition: none;
  }
}
.rl-tm-mini {
  position: absolute; z-index: 5; inset: auto auto 12px 12px; width: min(174px, 35%); height: min(112px, 28%);
  background: var(--rl-paper); border: 1px solid var(--rl-border-strong); border-radius: var(--rl-radius-m);
  padding: 7px; box-shadow: var(--rl-shadow); cursor: crosshair;
}
.rl-tm-node:not(.is-root, .is-active, .is-selected, .is-editing, :hover) { border-color: var(--rl-hairline); box-shadow: none }
.rl-tm-node.is-root .rl-tm-content, .rl-tm-center__title { font-family: var(--rl-heading-font); font-weight: 600 }
.rl-tm-edge:not(.is-root-edge, .is-active, .is-hovered) { opacity: .58 }
.rl-tm-node.is-active { box-shadow: var(--rl-focus-ring) }
</style>
