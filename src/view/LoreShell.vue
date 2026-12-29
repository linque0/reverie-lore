<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 设定工作台外壳（LoreShell，零 props 容器；契约见 docs/CONTRACTS.md 5.1 / 6.3）。
 *
 * 布局：
 * - 宽档（> 1099px）：页头 + 列矩阵（左侧目录 `.rl-nav` | 1px 分隔线 | 主区 `.rl-main`
 *   | 右侧链接与引用 `.rl-detail`）。两列均可拖拽 / 键盘（`←/→ ±10`、`Shift ±40`、`Home` 复位）调宽，
 *   收起后通过页头按钮重新打开。
 * - 窄档（≤ 1099px）：单主屏 + 页头目录入口；目录改为抽屉（`.rl-drawer` + 遮罩），
 *   引用面板按剩余空间停靠在右侧或底部。
 * - 主区按 `store.view` 渲染：`WriteView`（write）/ `MapView`（map；MapView 自身已含右侧条目摘要列
 *   `Inspector`，故外壳不重复渲染；仅当 MapView 缺失时才在右侧列渲染 `Inspector` 作为降级）。
 *
 * 视图切换：`store.setView` 保留当前条目；外壳按 `view::docPath` 记录各面板滚动容器的 `scrollTop/scrollLeft`，
 * 在手动切换视图 / 文档后恢复（若同一次切换里带有 `revealTick` 定位请求，则让面板自行滚动到条目）。
 *
 * 面板发现：使用 `import.meta.glob` 按约定路径（扁平 `./X.vue` 与契约子目录 `./dir/X.vue`）延迟加载；
 * 缺失时渲染最小占位（`.rl-panel-state`），不阻塞其余界面。浮层宿主按 `state.overlays` 渲染已交付的
 * `TagPanel / RelationPanel / LinkPicker / ContextMenu / PeekPanel`，缺失时用 `FloatingLayer` 最小占位并保证可关闭。
 *
 * 工作台内键盘：`Alt+←/→` 后退 / 前进（非编辑焦点）；`Esc` 依次关闭 contextMenu → linkPicker → tagPanel/relationPanel → peek，
 * 否则关闭窄档抽屉。状态横幅：外部修改冲突 / 写回失败 / 致命错误 / 解析告警 / 保存中指示。
 */

import {
  computed,
  defineAsyncComponent,
  defineComponent,
  h,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  watch,
  type Component,
  type InjectionKey,
  type PropType,
} from 'vue'
import type { LoreStore } from '../core/contracts'
import OrbitView from './OrbitView.vue'
import type { LoreOverlayState, LorePaneKey, LoreViewMode } from '../core/types'
import {
  LORE_PANE,
  DIVIDER_W,
  referenceColumnLimit,
  footerLayout,
  RAIL_W,
  clampWidth,
  keyboardDelta,
  loreWidths,
  resetWidth,
} from '../core/lore-layout'
import { Notice } from 'obsidian'
import { WORKBENCH } from './workbench'
import HeaderBar from './HeaderBar.vue'
import ContextMenu from './ContextMenu.vue'
import { DELETE_EMPTY_ROW, MERGE_ROW, PASTE_LINES } from './lore-context'
import NavPane from './NavPane.vue'
import FloatingLayer from './components/FloatingLayer.vue'

defineOptions({ name: 'LoreShell' })

/* ============================================================================
 * store 解析：契约 `src/view/lore-context.ts` 若已交付则自动接入（构建期 glob 延迟发现）；
 * 否则回退到内部注入键 `Symbol.for('reverie-lore.store')`（LoreView 也可直接 app.provide 该键）。
 * ========================================================================== */

const LORE_STORE_FALLBACK_KEY = Symbol.for('reverie-lore.store') as unknown as InjectionKey<LoreStore>
type LoreContextModule = { useLoreStore?: () => LoreStore }
const loreContextModules = import.meta.glob<LoreContextModule>('./lore-context.ts', { eager: true })
const externalUseLoreStore: (() => LoreStore) | null = (() => {
  for (const mod of Object.values(loreContextModules)) {
    if (mod && typeof mod.useLoreStore === 'function') return mod.useLoreStore
  }
  return null
})()

function resolveLoreStore(): LoreStore | null {
  const injected = inject(LORE_STORE_FALLBACK_KEY, null)
  if (injected) return injected
  if (externalUseLoreStore) {
    try {
      return externalUseLoreStore()
    } catch {
      return null
    }
  }
  return null
}

const store = resolveLoreStore()
// 供 HeaderBar / NavPane / NavNode 及浮层解析同一 store（零 props 约定的内部通道）
if (store) provide(LORE_STORE_FALLBACK_KEY, store)

/* ============================================================================
 * 面板发现与降级占位
 * ========================================================================== */

type PanelModule = { default: Component }
const panelModules = import.meta.glob<PanelModule>([
  './WriteView.vue',
  './write/WriteView.vue',
  './MapView.vue',
  './map/MapView.vue',
  './Inspector.vue',
  './map/Inspector.vue',
  './ReferencesPane.vue',
  './panes/ReferencesPane.vue',
  './PeekPanel.vue',
  './panes/PeekPanel.vue',
  './overlays/PeekPanel.vue',
  './TagPanel.vue',
  './overlays/TagPanel.vue',
  './RelationPanel.vue',
  './overlays/RelationPanel.vue',
  './LinkPicker.vue',
  './overlays/LinkPicker.vue',
])

const PanelLoading = defineComponent({
  name: 'RlPanelLoading',
  setup() {
    return () =>
      h('div', { class: 'rl-panel-state is-loading', role: 'status', 'aria-live': 'polite' }, [
        h('span', { class: 'rl-spinner', 'aria-hidden': 'true' }),
        h('span', '正在载入面板…'),
      ])
  },
})

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error ?? '未知错误')
}

const PanelError = defineComponent({
  name: 'RlPanelError',
  props: {
    error: { type: null as unknown as PropType<unknown>, default: null },
    retry: { type: Function as PropType<() => void>, default: undefined },
  },
  setup(props) {
    return () =>
      h('div', { class: 'rl-panel-state is-error', role: 'alert' }, [
        h('p', '面板加载失败：' + describeError(props.error as unknown)),
        h(
          'button',
          {
            class: 'rl-btn',
            type: 'button',
            onClick: () => {
              const retry = props.retry as (() => void) | undefined
              retry?.()
            },
          },
          '重试'
        ),
      ])
  },
})

function makeMissingPanel(label: string, hint: string, path: string): Component {
  return defineComponent({
    name: 'RlMissingPanel',
    setup() {
      return () =>
        h('div', { class: 'rl-panel-state rl-missing', role: 'status' }, [
          h('span', { class: 'rl-missing__glyph', 'aria-hidden': 'true' }, '◇'),
          h('strong', { class: 'rl-missing__title' }, `${label}尚未接入`),
          h('p', { class: 'rl-missing__hint' }, hint),
          path ? h('code', { class: 'rl-missing__path' }, path) : null,
        ])
    },
  })
}

interface PanelSlot {
  comp: Component
  present: boolean
}

function loadPanel(paths: string[], label: string, hint: string): PanelSlot {
  const path = paths.find((p) => typeof panelModules[p] === 'function')
  if (!path) {
    return {
      comp: makeMissingPanel(label, `${hint}交付后会自动出现在这里。`, paths[0] ?? ''),
      present: false,
    }
  }
  const loader = panelModules[path]
  const comp = defineAsyncComponent({
    loader: () => loader().then((mod) => mod.default),
    loadingComponent: PanelLoading,
    errorComponent: PanelError,
    delay: 120,
    timeout: 30000,
    suspensible: false,
    onError(error, retry, fail, attempts) {
      console.warn(`[reverie-lore] 面板加载失败：${label}（${path}）`, error)
      if (attempts <= 1) retry()
      else fail()
    },
  })
  return { comp, present: true }
}

const writePanel = loadPanel(
  ['./WriteView.vue', './write/WriteView.vue'],
  '节点大纲',
  '编辑设定树的 WriteView 面板'
)
const mapViewPanel = loadPanel(
  ['./MapView.vue', './map/MapView.vue'],
  '视觉导图',
  '带工具栏与条目摘要列的 MapView 面板'
)
const inspectorPanel = loadPanel(
  ['./Inspector.vue', './map/Inspector.vue'],
  '条目摘要列',
  '导图右侧的 Inspector 检查器'
)
const refsPanel = loadPanel(
  ['./ReferencesPane.vue', './panes/ReferencesPane.vue'],
  '链接与引用',
  'ReferencesPane 反向链接 / 本页目录 / 关系面板'
)
const peekPanelSlot = loadPanel(
  ['./PeekPanel.vue', './panes/PeekPanel.vue', './overlays/PeekPanel.vue'],
  '侧边查看',
  'Peek 预览面板'
)
const tagPanelSlot = loadPanel(['./TagPanel.vue', './overlays/TagPanel.vue'], '编辑标签', 'TagPanel 面板')
const relationPanelSlot = loadPanel(
  ['./RelationPanel.vue', './overlays/RelationPanel.vue'],
  '关联关系',
  'RelationPanel 面板'
)
const linkPickerSlot = loadPanel(
  ['./LinkPicker.vue', './overlays/LinkPicker.vue'],
  '链接选择器',
  'LinkPicker 面板'
)
/* ============================================================================
 * 状态投影（store 缺失 / 加载 / 错误 / 就绪）
 * ========================================================================== */

const EMPTY_OVERLAYS: LoreOverlayState = Object.freeze({
  tagPanel: null,
  relationPanel: null,
  linkPicker: null,
  contextMenu: null,
  peek: null,
})

const status = computed(() => store?.state.status ?? 'idle')
const view = computed<LoreViewMode>(() => store?.state.view ?? 'write')
const ui = computed(() => store?.state.ui ?? null)
const overlays = computed<LoreOverlayState>(() => store?.state.overlays ?? EMPTY_OVERLAYS)
const docs = computed(() => store?.state.docs ?? [])
const activeDocPath = computed(() => store?.state.activeDocPath ?? null)
const activeDoc = computed(() => store?.state.activeDoc ?? null)
const settingsFolder = computed(() => store?.state.settings.settingsFolder ?? '设定')
const hasDocs = computed(() => docs.value.length > 0)
const hasActiveDoc = computed(() => !!activeDocPath.value && !!activeDoc.value)
const isEmptyWorkspace = computed(() => !hasDocs.value || !hasActiveDoc.value)

const fatalError = computed(() => store?.state.error ?? '')
const errorBanner = computed(() => (store && store.state.status === 'ready' ? store.state.error : null))
const saveError = computed(() => (store && store.state.status === 'ready' ? store.state.saveError : null))
const conflict = computed(() => store?.state.conflict ?? null)
const warnings = computed<string[]>(() => store?.state.warnings ?? [])
const warningCount = computed(() => warnings.value.length)

const navClosed = computed(() => ui.value?.navClosed === true)
const detailClosed = computed(() => ui.value?.detailClosed === true)
const linksOpen = computed(() => ui.value?.linksOpen === true)

/* ============================================================================
 * 响应式宽度与列矩阵
 * ========================================================================== */

const shellEl = ref<HTMLElement | null>(null)
const mainEl = ref<HTMLElement | null>(null)
const footer = ref(footerLayout({ left: 0, right: 0, top: 0, bottom: 0 }, { left: 0, right: 0 }))
const containerWidth = ref(
  typeof window === 'undefined' ? 1440 : Math.min(Math.max(window.innerWidth, 320), 4000)
)
let resizeObserver: ResizeObserver | null = null

const host = inject(WORKBENCH, null)
const contextMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
provide(DELETE_EMPTY_ROW, (path, uid) => contextMenu.value?.deleteEmptyRow(path, uid))
provide(MERGE_ROW, (...args) => contextMenu.value?.mergeRow(...args))
provide(PASTE_LINES, (...args) => contextMenu.value?.pasteLines(...args))
const focused = host?.focused ?? ref(false)
const branch = host?.branch ?? ref(null)
const branchNode = computed(() => branch.value && store?.getNode(branch.value.path, branch.value.uid))
watch(() => [activeDocPath.value, store?.state.activeUid, store?.state.activeIndex], () => host?.reconcileBranch())

const showRefs = computed(() => !focused.value && linksOpen.value)
/** MapView 自身已内嵌右侧 Inspector；仅当 MapView 缺失时由外壳在右列渲染 Inspector 作为降级。 */
const showMapInspector = computed(() => view.value === 'map' && !mapViewPanel.present)

const widths = computed(() => {
  if (!store) return { nav: LORE_PANE.nav.def, detail: 0, narrow: false }
  const u = store.state.ui
  return loreWidths({
    view: view.value,
    innerWidth: containerWidth.value,
    navWidth: u.widths.nav,
    detailWidth: u.widths.detail,
    navClosed: u.navClosed,
    // 引用列打开时不受导图摘要列的 detailClosed 影响
    detailClosed: showRefs.value ? false : u.detailClosed,
  })
})

const narrow = computed(() => widths.value.narrow || containerWidth.value <= 1099)
const columnLimit = computed(() => referenceColumnLimit(
  containerWidth.value, narrow.value || navClosed.value ? 0 : widths.value.nav
))
const refsStacked = computed(() => columnLimit.value === 0)
const showRightPane = computed(() => showRefs.value || showMapInspector.value)
const rightClosed = computed(() => !showRefs.value && showMapInspector.value && detailClosed.value)
const inspectorCollapsed = computed(() => showMapInspector.value && detailClosed.value)

const rightWidth = computed(() => {
  if (!store || !showRightPane.value) return 0
  if (rightClosed.value) return RAIL_W
  if (showMapInspector.value) {
    // loreWidths 已按 map 视图预算计算（此时 detailClosed 视作 false）
    return widths.value.detail || clampWidth('detail', store.state.ui.widths.detail)
  }
  if (refsStacked.value) return 0
  const cap = clampWidth('detail', store.state.ui.widths.detail)
  return Math.min(cap, columnLimit.value)
})

const shellStyle = computed<Record<string, string>>(() => ({
  '--rl-divider-w': DIVIDER_W + 'px',
  '--rl-host-footer-height': footer.value.height + 'px',
  '--rl-footer-end': footer.value.end + 'px',
  '--rl-footer-below': footer.value.below + 'px',
  '--rl-detail-bottom': footer.value.detailBottom + 'px',
  '--rl-nav-w': `${widths.value.nav}px`,
  '--rl-detail-w': `${rightWidth.value}px`,
}))

const mainPanel = computed<Component>(() => {
  if (view.value === 'orbit') return OrbitView
  if (view.value === 'map') return mapViewPanel.comp
  return writePanel.comp
})

/* ============================================================================
 * 窄档抽屉
 * ========================================================================== */

type DrawerKind = 'nav' | null
const drawer = ref<DrawerKind>(null)

const navOpen = computed(() => !focused.value && (narrow.value ? drawer.value === 'nav' : !navClosed.value))
function toggleNav(): void {
  if (navOpen.value) onNavCollapse()
  else openNav()
}

watch(focused, value => { if (value) closeDrawer() })

function openNav(): void {
  focused.value = false
  if (!store) return
  if (narrow.value) {
    drawer.value = 'nav'
    return
  }
  if (store.state.ui.navClosed) store.setPaneClosed('nav', false)
}

function closeDrawer(): void {
  drawer.value = null
}

function onNavCollapse(): void {
  if (!store) return
  if (narrow.value) {
    drawer.value = null
    return
  }
  store.setPaneClosed('nav', true)
}

function onNavPick(): void {
  if (narrow.value) drawer.value = null
}

function setPaneClosed(pane: LorePaneKey, closed: boolean): void {
  store?.setPaneClosed(pane, closed)
}

/* ============================================================================
 * 视图切换：滚动位置记忆 / 恢复
 * ========================================================================== */

interface ScrollStamp {
  top: number
  left: number
}

const stageEl = ref<HTMLElement | null>(null)
const scrollMemory = new Map<string, ScrollStamp>()
let restoreToken = 0
let restoreFrame = 0

function currentViewKey(viewMode: LoreViewMode = view.value): string {
  return `${viewMode}::${store?.state.activeDocPath ?? ''}`
}

/** 捕获阶段监听主区内部任意滚动容器的滚动事件（面板根节点由其它工程师实现，类名不固定）。 */
function onStageScroll(e: Event): void {
  const target = e.target
  if (!(target instanceof HTMLElement)) return
  // 大纲按顶部条目恢复，不能再用旧的像素值覆盖。
  if (view.value !== 'map') return
  const overflowY = target.scrollHeight - target.clientHeight
  const overflowX = target.scrollWidth - target.clientWidth
  if (overflowY <= 1 && overflowX <= 1) return
  scrollMemory.set(currentViewKey(), { top: target.scrollTop, left: target.scrollLeft })
}

function findScroller(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null
  let best: HTMLElement | null = null
  let bestScore = 0
  const all = root.querySelectorAll<HTMLElement>('*')
  for (let i = 0; i < all.length; i++) {
    const el = all[i]
    const overflowY = el.scrollHeight - el.clientHeight
    const overflowX = el.scrollWidth - el.clientWidth
    if (overflowY <= 1 && overflowX <= 1) continue
    const style = window.getComputedStyle(el)
    const oy = style.overflowY
    const ox = style.overflowX
    const canY = oy === 'auto' || oy === 'scroll' || oy === 'overlay'
    const canX = ox === 'auto' || ox === 'scroll' || ox === 'overlay'
    if (!canY && !canX) continue
    const score =
      (canY ? overflowY * 1000 : 0) + (canX ? overflowX * 100 : 0) + Math.min(el.clientHeight, 4000)
    if (score > bestScore) {
      bestScore = score
      best = el
    }
  }
  return best
}

function cancelPendingRestore(): void {
  restoreToken += 1
  if (restoreFrame && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(restoreFrame)
    restoreFrame = 0
  }
}

/** 恢复 `view::docPath` 对应滚动位置；面板异步挂载 / 内容尚未撑开时在若干帧内重试。 */
function scheduleRestoreScroll(token: number): void {
  const stamp = scrollMemory.get(currentViewKey())
  if (!stamp || (!stamp.top && !stamp.left)) return
  let attempts = 0
  const tick = () => {
    restoreFrame = 0
    if (token !== restoreToken) return
    const scroller = findScroller(stageEl.value)
    if (scroller) {
      if (scroller.scrollTop !== stamp.top) scroller.scrollTop = stamp.top
      if (stamp.left && scroller.scrollLeft !== stamp.left) scroller.scrollLeft = stamp.left
      const okY = Math.abs(scroller.scrollTop - stamp.top) <= 2
      const okX = !stamp.left || Math.abs(scroller.scrollLeft - stamp.left) <= 2
      if (okY && okX) return
    }
    attempts += 1
    if (attempts < 24 && typeof requestAnimationFrame === 'function') {
      restoreFrame = requestAnimationFrame(tick)
    }
  }
  if (typeof requestAnimationFrame === 'function') restoreFrame = requestAnimationFrame(tick)
  else tick()
}

let revealSeq = 0
// 记录显式「定位/滚动到条目」请求（revealTick 递增），用于区分手动视图切换与定位跳转
watch(
  () => store?.state.revealTick ?? 0,
  () => {
    revealSeq += 1
    if (host) host.resume.value = null
    cancelPendingRestore()
  },
  { flush: 'sync' }
)

function handleViewChanged(): void {
  if (!store) return
  store.closeAllOverlays()
  drawer.value = null
}

function scheduleRestoreAfterChange(revealAtChange: number): void {
  if (view.value !== 'map') return
  const token = ++restoreToken
  nextTick(() => {
    nextTick(() => {
      if (token !== restoreToken) return
      if (revealSeq !== revealAtChange) return
      scheduleRestoreScroll(token)
    })
  })
}

watch(
  () => store?.state.view ?? 'write',
  (next, prev) => {
    if (!store || next === prev) return
    const revealAtChange = revealSeq
    handleViewChanged()
    scheduleRestoreAfterChange(revealAtChange)
  },
  { flush: 'sync' }
)

watch(
  () => store?.state.activeDocPath ?? null,
  (next, prev) => {
    if (!store || next === prev) return
    const revealAtChange = revealSeq
    if (drawer.value) drawer.value = null
    scheduleRestoreAfterChange(revealAtChange)
  },
  { flush: 'sync' }
)

watch(
  () => [store?.state.activeUid ?? null, store?.state.activeDocPath ?? null] as const,
  ([uid, doc], [oldUid, oldDoc]) => {
    if (!drawer.value) return
    if (uid !== oldUid || doc !== oldDoc) drawer.value = null
  }
)

watch(narrow, (isNarrow) => {
  if (!isNarrow) drawer.value = null
})

/* ============================================================================
 * 列宽拖拽 / 键盘 / 复位
 * ========================================================================== */

const draggingPane = ref<LorePaneKey | null>(null)
let dividerCleanup: (() => void) | null = null

function paneStoredWidth(pane: LorePaneKey): number {
  return clampWidth(pane, store?.state.ui.widths[pane] ?? resetWidth(pane))
}

function isPaneClosed(pane: LorePaneKey): boolean {
  if (!store) return false
  if (pane === 'nav') return store.state.ui.navClosed
  if (showRefs.value) return false
  return store.state.ui.detailClosed
}

function paneNow(pane: LorePaneKey): number {
  if (pane === 'nav') return navClosed.value ? paneStoredWidth('nav') : widths.value.nav
  if (pane === 'detail') {
    return rightClosed.value ? paneStoredWidth('detail') : rightWidth.value || paneStoredWidth('detail')
  }
  return 0
}

function paneMin(pane: LorePaneKey): number {
  return LORE_PANE[pane].min
}

function paneMax(pane: LorePaneKey): number {
  if (pane === 'detail' && showRefs.value) return columnLimit.value
  return LORE_PANE[pane].max
}

function resizeBaseWidth(pane: LorePaneKey): number {
  if (pane === 'detail') {
    return rightClosed.value ? paneStoredWidth('detail') : rightWidth.value || paneStoredWidth('detail')
  }
  return isPaneClosed('nav') ? paneStoredWidth('nav') : widths.value.nav
}

function onDividerPointerDown(pane: LorePaneKey, e: PointerEvent): void {
  if (!store || e.button !== 0) return
  e.preventDefault()
  dividerCleanup?.()
  const startX = e.clientX
  const sign = pane === 'detail' ? -1 : 1
  const startWidth = resizeBaseWidth(pane)
  if (isPaneClosed(pane)) store.setPaneClosed(pane, false)
  const el = e.currentTarget as HTMLElement | null
  draggingPane.value = pane
  el?.classList.add('is-dragging')
  const move = (ev: PointerEvent) => {
    store.setPaneWidth(pane, startWidth + (ev.clientX - startX) * sign)
  }
  const cleanup = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', cleanup)
    window.removeEventListener('pointercancel', cleanup)
    el?.classList.remove('is-dragging')
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    if (draggingPane.value === pane) draggingPane.value = null
    if (dividerCleanup === cleanup) dividerCleanup = null
  }
  dividerCleanup = cleanup
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', cleanup)
  window.addEventListener('pointercancel', cleanup)
}

function togglePaneCollapse(pane: LorePaneKey): void {
  if (!store) return
  if (pane === 'nav') {
    store.setPaneClosed('nav', !store.state.ui.navClosed)
    return
  }
  if (showRefs.value) {
    store.setLinksOpen(false)
    return
  }
  store.setPaneClosed('detail', !store.state.ui.detailClosed)
}

function onDividerKeydown(pane: LorePaneKey, e: KeyboardEvent): void {
  if (!store || e.isComposing) return
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    togglePaneCollapse(pane)
    return
  }
  if (e.key !== 'Home' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  const closed = isPaneClosed(pane)
  if (closed) store.setPaneClosed(pane, false)
  if (e.key === 'Home') {
    store.resetPaneWidth(pane)
    return
  }
  const base = resizeBaseWidth(pane)
  store.setPaneWidth(pane, base + keyboardDelta(pane, e.key, e.shiftKey))
}

function onDividerDblClick(pane: LorePaneKey): void {
  if (!store) return
  if (isPaneClosed(pane)) store.setPaneClosed(pane, false)
  store.resetPaneWidth(pane)
}

/* ============================================================================
 * 全局按键（Alt+←/→ 历史；Esc 浮层 / 抽屉）
 * ========================================================================== */

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || typeof el.closest !== 'function') return false
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true
  if (el.isContentEditable) return true
  return !!el.closest('[contenteditable="true"], [contenteditable=""]')
}

function hasOpenOverlay(): boolean {
  if (!store) return false
  const o = store.state.overlays
  return !!(o.contextMenu || o.linkPicker || o.tagPanel || o.relationPanel || o.peek)
}

/**
 * 当前工作台按键：
 * - `Alt+←/→`：非编辑焦点时后退 / 前进；
 * - `Esc`：浮层打开时交给各浮层的 FloatingLayer 处理（其内部按 z-index 仅最上层响应并关闭：
 *   contextMenu 1000 → peek 990；linkPicker 1020；tagPanel / relationPanel 1010，满足契约 3.4 顺序）；
 *   无浮层且窄档抽屉打开时关闭抽屉（NavPane 搜索框有内容时让搜索框先清除筛选）。
 */
function onShellKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229 || !shellEl.value?.contains(e.target as Node)) return
  if (e.defaultPrevented) return
  if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    if (isEditableTarget(e.target)) return
    if (!store) return
    e.preventDefault()
    if (e.key === 'ArrowLeft' && branch.value) host?.leaveBranch()
    else if (e.key === 'ArrowLeft') store.goBack()
    else store.goForward()
    return
  }
  if (e.key === 'Escape' && !e.altKey && !e.ctrlKey && !e.metaKey) {
    if (hasOpenOverlay() || (e.target as Element)?.closest?.('.rl-tm-input')) return
    if (!drawer.value) {
      if (showRefs.value && refsStacked.value) store?.setLinksOpen(false)
      else if (branch.value) host?.leaveBranch()
      else if (focused.value) focused.value = false
      else return
      e.preventDefault()
      return
    }
    const el = e.target as HTMLElement | null
    const inNavSearch = !!el?.closest?.('.rl-nav-pane__search-input')
    // 搜索框有内容时让 NavPane 自己处理（清除筛选并聚焦回输入框）
    if (inNavSearch && (store?.state.searchQuery ?? '').trim()) return
    e.preventDefault()
    e.stopPropagation()
    drawer.value = null
  }
}

/* ============================================================================
 * 状态横幅动作 / 空状态动作 / 浮层降级动作
 * ========================================================================== */

const creatingDoc = ref(false)

function retryLoad(): void {
  if (!store) return
  void store.reload()
}

async function createFirstDoc(): Promise<void> {
  if (!store || creatingDoc.value) return
  creatingDoc.value = true
  try {
    await store.createDocument('新设定集')
  } catch {
    // store 内部已捕获；忽略
  } finally {
    creatingDoc.value = false
  }
}

function openDoc(docPath: string): void {
  store?.selectDocument(docPath)
}

function resolveConflict(choice: 'reload' | 'overwrite'): void {
  void store?.resolveConflict(choice)
}

function retrySave(): void {
  void store?.save()
}

function dismissError(): void {
  store?.dismissError()
}

function dismissSaveError(): void {
  store?.dismissSaveError()
}

function closeTagPanel(): void {
  store?.closeTagPanel()
}

function closeRelationPanel(): void {
  store?.closeRelationPanel()
}

function closeLinkPicker(): void {
  store?.closeLinkPicker()
}

function closePeek(): void {
  store?.closePeek()
}

function moveTagPanel(x: number, y: number): void {
  store?.moveOverlay('tagPanel', x, y)
}

function moveRelationPanel(x: number, y: number): void {
  store?.moveOverlay('relationPanel', x, y)
}

function movePeek(x: number, y: number): void {
  store?.moveOverlay('peek', x, y)
}

/* ============================================================================
 * 底部路径和快捷键
 * ========================================================================== */

const crumbs = computed(() => {
  const path = store?.state.activePath ?? []
  return path.slice(-4).map(n => ({ uid: n.uid, label: n.text || '未命名' }))
})
const keyHints = computed(() => view.value === 'write'
  ? 'Enter 拆分 / 新建 · Shift+Enter 批注 · Alt+Enter 换行 · 空行退格删除 · Tab 降级 · Shift+Tab 升级 · Alt+↑/↓ 移动 · [[ 双链'
  : view.value === 'orbit'
    ? '拖动画布旋转 · 拖动节点定位 · 双击聚焦 · Shift + 单击两点寻路 · Esc 返回 · ? 操作指南'
    : '双击编辑 · Ctrl+Enter 完成 · 滚轮缩放 · 拖动画布平移 · Esc 取消')

function showKeys() { new Notice(keyHints.value, 8000) }

/* ============================================================================
 * 生命周期与尺寸观察
 * ========================================================================== */

// 测量实际列边界，不假设主栏一直延伸到窗口右侧。
let barEl: Element | null = null
let profileEl: Element | null = null
function measureContainer(): void {
  const el = shellEl.value
  if (!el) return
  if (el.clientWidth > 0) containerWidth.value = el.clientWidth
  if (!mainEl.value || !el.clientWidth) return
  const view = el.getBoundingClientRect()
  footer.value = footerLayout(view, mainEl.value.getBoundingClientRect(),
    barEl?.getBoundingClientRect(), profileEl?.getBoundingClientRect(), focused.value)
}

function observeHost() {
  const doc = shellEl.value?.ownerDocument
  if (!doc) return
  const bar = doc.querySelector('.status-bar')
  const profile = doc.querySelector('.workspace-sidedock-vault-profile')
  if (barEl && barEl !== bar) resizeObserver?.unobserve(barEl)
  if (profileEl && profileEl !== profile) resizeObserver?.unobserve(profileEl)
  barEl = bar
  profileEl = profile
  if (bar) resizeObserver?.observe(bar)
  if (profile) resizeObserver?.observe(profile)
  measureContainer()
}

watch(mainEl, (el, prev) => {
  if (prev) resizeObserver?.unobserve(prev)
  if (el) resizeObserver?.observe(el)
  measureContainer()
}, { flush: 'post' })
watch(focused, measureContainer, { flush: 'post' })

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && shellEl.value) {
    resizeObserver = new ResizeObserver(measureContainer)
    resizeObserver.observe(shellEl.value)
    if (mainEl.value) resizeObserver.observe(mainEl.value)
  }
  observeHost()
  host?.app.workspace.on?.('layout-change', observeHost)
  window.addEventListener('resize', measureContainer, { passive: true })
})

onBeforeUnmount(() => {
  host?.app.workspace.off?.('layout-change', observeHost)
  dividerCleanup?.()
  dividerCleanup = null
  cancelPendingRestore()
  if (resizeObserver) {
    try {
      resizeObserver.disconnect()
    } catch {
      // ignore
    }
    resizeObserver = null
  }
  window.removeEventListener('resize', measureContainer)
})
</script>

<template>
  <div
    ref="shellEl"
    class="rl-root rl-shell"
    @keydown="onShellKeydown"
    @mouseover="host?.preview($event)"
    :class="{ 'is-focused': focused, 'is-narrow': narrow, 'is-loading': status === 'loading' || status === 'idle' }"
    :data-view="view"
    :data-status="status"
    :style="shellStyle"
  >
    <!-- ========== store 未注入（独立挂载 / 接入前的防御态） ========== -->
    <template v-if="!store">
      <div class="rl-empty rl-empty--store" role="status">
        <span class="rl-empty__glyph" aria-hidden="true">◇</span>
        <strong class="rl-empty__title">设定数据服务尚未注入</strong>
        <p class="rl-empty__hint">
          请在 LoreView 中调用 <code>provideLoreStore(app, store)</code>（或
          <code>app.provide(Symbol.for('reverie-lore.store'), store)</code>）后再挂载工作台。
        </p>
      </div>
    </template>

    <!-- ========== 载入中 ========== -->
    <template v-else-if="status === 'loading' || status === 'idle'">
      <header class="rl-header rl-header--plain">
        <div class="rl-header__brand">
          <span class="rl-header__brand-mark" aria-hidden="true">◇</span>
          <span class="rl-header__brand-title">空想书典 · 设定</span>
        </div>
      </header>
      <div class="rl-loading" role="status" aria-live="polite">
        <span class="rl-spinner" aria-hidden="true" />
        <p class="rl-loading__title">正在载入设定…</p>
        <p class="rl-loading__hint">读取设定文件夹与插件数据，请稍候。</p>
      </div>
    </template>

    <!-- ========== 载入失败 ========== -->
    <template v-else-if="status === 'error'">
      <header class="rl-header rl-header--plain">
        <div class="rl-header__brand">
          <span class="rl-header__brand-mark" aria-hidden="true">◇</span>
          <span class="rl-header__brand-title">空想书典 · 设定</span>
        </div>
      </header>
      <div class="rl-empty rl-empty--error" role="alert">
        <span class="rl-empty__glyph" aria-hidden="true">!</span>
        <strong class="rl-empty__title">设定工作台载入失败</strong>
        <p class="rl-empty__hint">{{ fatalError || '读取设定笔记或插件数据时发生错误。' }}</p>
        <div class="rl-empty__actions">
          <button type="button" class="rl-btn is-primary" @click="retryLoad">重新载入</button>
        </div>
      </div>
    </template>

    <!-- ========== 就绪 ========== -->
    <template v-else>
      <HeaderBar :nav-open="navOpen" @toggle-nav="toggleNav" />

      <nav v-if="branchNode" class="rl-branch" v-label="'当前分支'">
        <button type="button" @click="host?.leaveBranch()" v-label="'返回上一级分支'">← 返回</button>
        <button type="button" @click="host?.leaveBranch(true)">全部条目</button>
        <span aria-hidden="true">›</span>
        <strong :aria-description="branchNode.text">{{ branchNode.text || '未命名条目' }}</strong>
        <span v-if="store.state.searchQuery">搜索全部</span>
        <span v-else>{{ store.state.activeIndex?.children.get(branchNode.uid)?.length ?? 0 }} 个子项</span>
      </nav>

      <!-- 状态横幅 -->
      <div
        v-if="conflict || saveError || errorBanner || warningCount"
        class="rl-banners"
        role="region"
        v-label="'状态提示'"
      >
        <div v-if="conflict" class="rl-banner is-warn" role="alert">
          <span class="rl-banner__text">
            「{{ conflict.docPath }}」在外部被修改，本地修改尚未覆盖磁盘。请选择处理方式：
          </span>
          <span class="rl-banner__actions">
            <button type="button" class="rl-banner__btn" @click="resolveConflict('reload')">重新载入磁盘内容</button>
            <button type="button" class="rl-banner__btn is-primary" @click="resolveConflict('overwrite')">以本地覆盖</button>
          </span>
        </div>
        <div v-if="saveError" class="rl-banner is-error" role="alert">
          <span class="rl-banner__text">写回失败：{{ saveError }}</span>
          <span class="rl-banner__actions">
            <button type="button" class="rl-banner__btn" @click="retrySave">重试保存</button>
            <button type="button" class="rl-banner__btn" @click="dismissSaveError">忽略</button>
          </span>
        </div>
        <div v-if="errorBanner" class="rl-banner is-error" role="alert">
          <span class="rl-banner__text">{{ errorBanner }}</span>
          <span class="rl-banner__actions">
            <button type="button" class="rl-banner__btn" @click="retryLoad">重新载入</button>
            <button type="button" class="rl-banner__btn" @click="dismissError">忽略</button>
          </span>
        </div>
        <details v-if="warningCount" class="rl-banner is-warn rl-banner--details">
          <summary class="rl-banner__summary">解析告警 {{ warningCount }} 条（点击查看）</summary>
          <ul class="rl-banner__list">
            <li v-for="(w, i) in warnings.slice(0, 30)" :key="i">{{ w }}</li>
            <li v-if="warnings.length > 30">…另有 {{ warnings.length - 30 }} 条</li>
          </ul>
        </details>
      </div>

      <!-- 列矩阵 -->
      <div class="rl-body">
        <template v-if="!narrow && navOpen">
          <aside class="rl-nav" data-pane="nav" v-label="'设定目录列'">
            <NavPane @collapse="onNavCollapse" />
          </aside>
          <div
            class="rl-divider"
            role="separator"
            aria-orientation="vertical"
            tabindex="0"
            data-pane="nav"
            v-label="'调整目录列宽度（方向键 ±10，Shift ±40，Home 复位，Enter 收起 / 展开）'"
            :aria-valuenow="paneNow('nav')"
            :aria-valuemin="paneMin('nav')"
            :aria-valuemax="paneMax('nav')"
            :class="{ 'is-dragging': draggingPane === 'nav', 'is-closed': navClosed }"
            @pointerdown="onDividerPointerDown('nav', $event)"
            @dblclick="onDividerDblClick('nav')"
            @keydown="onDividerKeydown('nav', $event)"
          >
            <span class="rl-divider__grip" aria-hidden="true" />
          </div>
        </template>

        <!-- 主区 -->
        <main ref="mainEl" class="rl-main" data-pane="main">
          <div ref="stageEl" class="rl-main__stage" @scroll.capture="onStageScroll">
            <!-- 空状态 -->
            <div v-if="isEmptyWorkspace" class="rl-empty" role="status">
              <template v-if="!hasDocs">
                <span class="rl-empty__glyph" aria-hidden="true">◇</span>
                <strong class="rl-empty__title">还没有设定集</strong>
                <p class="rl-empty__hint">
                  在「{{ settingsFolder }}」文件夹中新建 Markdown 笔记即可开始，或先创建第一篇设定集。
                </p>
                <div class="rl-empty__actions">
                  <button type="button" class="rl-btn is-primary" :disabled="creatingDoc" @click="createFirstDoc">
                    {{ creatingDoc ? '创建中…' : '新建设定集' }}
                  </button>
                </div>
              </template>
              <template v-else>
                <span class="rl-empty__glyph" aria-hidden="true">◇</span>
                <strong class="rl-empty__title">选择一篇设定集开始整理</strong>
                <p class="rl-empty__hint">也可以从左侧目录切换，或新建一篇设定集。</p>
                <div class="rl-empty__actions rl-empty__docs">
                  <button
                    v-for="doc in docs"
                    :key="doc.docPath"
                    type="button"
                    class="rl-btn"
                    :aria-description="doc.docPath"
                    @click="openDoc(doc.docPath)"
                  >{{ doc.title }}</button>
                </div>
              </template>
            </div>

            <!-- 主面板（按 store.view 渲染） -->
            <component v-else :is="mainPanel" :key="view" />
          </div>

          <!-- 空间不足时保留上方工具栏，引用面板独立滚动 -->
          <div v-if="showRefs && refsStacked" class="rl-refs-host is-stacked">
            <component :is="refsPanel.comp" stacked />
          </div>

          <footer v-if="!focused" class="rl-foot" :class="{ 'is-compact': footer.compact }" v-label="'位置与保存状态'">
            <nav class="rl-foot-path" v-label="'当前条目路径'">
              <template v-for="(crumb, i) in crumbs" :key="crumb.uid">
                <span v-if="i" aria-hidden="true">›</span>
                <button v-if="i < crumbs.length - 1 && activeDocPath" type="button"
                  :aria-description="crumb.label" @click="store.selectNode(activeDocPath, crumb.uid)">{{ crumb.label }}</button>
                <span v-else class="rl-foot-current" :aria-description="crumb.label">{{ crumb.label }}</span>
              </template>
            </nav>
            <span v-if="store.state.activeDoc" class="rl-foot-count">{{ store.state.activeDoc.stats.total }} 条目</span>
            <span v-if="saveError || conflict" class="rl-foot-error">未保存</span>
            <span v-else-if="store.state.saving || store.state.pendingWriteCount">保存中…</span>
            <button v-if="store.state.activeDoc" class="rl-foot-keys" type="button" @click="showKeys">快捷键</button>
          </footer>
        </main>

        <!-- 宽档：右侧列（链接与引用 / 导图摘要降级） -->
        <template v-if="!refsStacked">
          <template v-if="showRefs">
            <div
              class="rl-divider rl-divider--refs"
              role="separator"
              aria-orientation="vertical"
              tabindex="0"
              data-pane="detail"
              v-label="'调整链接与引用列宽度（方向键 ±10，Shift ±40，Home 复位，Enter 关闭）'"
              :aria-valuenow="paneNow('detail')"
              :aria-valuemin="paneMin('detail')"
              :aria-valuemax="paneMax('detail')"
              :class="{ 'is-dragging': draggingPane === 'detail' }"
              @pointerdown="onDividerPointerDown('detail', $event)"
              @dblclick="onDividerDblClick('detail')"
              @keydown="onDividerKeydown('detail', $event)"
            >
              <span class="rl-divider__grip" aria-hidden="true" />
            </div>
            <aside class="rl-detail rl-refs-host" data-pane="refs" v-label="'链接与引用列'">
              <component :is="refsPanel.comp" />
            </aside>
          </template>

          <template v-else-if="showMapInspector && !narrow">
            <template v-if="inspectorCollapsed">
              <aside class="rl-detail is-collapsed" data-pane="detail" v-label="'条目摘要细轨'">
                <button
                  type="button"
                  class="rl-rail"
                  v-label="'展开条目摘要'"
                  @click="setPaneClosed('detail', false)"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11Z"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.7"
                      stroke-linejoin="round"
                    />
                    <circle cx="12" cy="10" r="2.4" fill="none" stroke="currentColor" stroke-width="1.7" />
                  </svg>
                  <span>条目摘要</span>
                </button>
              </aside>
            </template>
            <template v-else>
              <div
                class="rl-divider"
                role="separator"
                aria-orientation="vertical"
                tabindex="0"
                data-pane="detail"
                v-label="'调整条目摘要列宽度（方向键 ±10，Shift ±40，Home 复位，Enter 收起）'"
                :aria-valuenow="paneNow('detail')"
                :aria-valuemin="paneMin('detail')"
                :aria-valuemax="paneMax('detail')"
                :class="{ 'is-dragging': draggingPane === 'detail' }"
                @pointerdown="onDividerPointerDown('detail', $event)"
                @dblclick="onDividerDblClick('detail')"
                @keydown="onDividerKeydown('detail', $event)"
              >
                <span class="rl-divider__grip" aria-hidden="true" />
              </div>
              <aside class="rl-detail rl-detail--inspector" data-pane="detail" v-label="'条目摘要列'">
                <component :is="inspectorPanel.comp" />
              </aside>
            </template>
          </template>
        </template>

        <!-- 窄档抽屉：目录 -->
        <Transition name="rl-drawer">
          <div v-if="narrow && drawer === 'nav'" class="rl-drawer-host">
            <aside class="rl-drawer rl-drawer--nav rl-nav" data-pane="nav" role="dialog" aria-modal="true" v-label="'设定目录'">
              <NavPane @collapse="closeDrawer" @pick="onNavPick" />
            </aside>
            <button type="button" class="rl-scrim" v-label="'关闭设定目录'" tabindex="-1" @click="closeDrawer" />
          </div>
        </Transition>
      </div>

      <!-- ========== 浮层宿主 ========== -->
      <component :is="tagPanelSlot.comp" v-if="tagPanelSlot.present" />
      <FloatingLayer
        v-else-if="overlays.tagPanel"
        class="rl-overlay-fallback-host"
        :x="overlays.tagPanel.x"
        :y="overlays.tagPanel.y"
        :width="264"
        draggable
        :close-on-outside="true"
        :close-on-esc="true"
        layer-key="tagPanel"
        :z-index="1010"
        @move="moveTagPanel"
        @close="closeTagPanel"
      >
        <div class="rl-overlay-fallback" role="dialog" v-label="'编辑标签'">
          <strong>编辑标签</strong>
          <p>标签面板组件尚未接入（约定路径 <code>TagPanel.vue</code>）。</p>
          <button type="button" class="rl-btn" @click="closeTagPanel">关闭</button>
        </div>
      </FloatingLayer>

      <component :is="relationPanelSlot.comp" v-if="relationPanelSlot.present" />
      <FloatingLayer
        v-else-if="overlays.relationPanel"
        class="rl-overlay-fallback-host"
        :x="overlays.relationPanel.x"
        :y="overlays.relationPanel.y"
        :width="280"
        draggable
        :close-on-outside="true"
        :close-on-esc="true"
        layer-key="relationPanel"
        :z-index="1010"
        @move="moveRelationPanel"
        @close="closeRelationPanel"
      >
        <div class="rl-overlay-fallback" role="dialog" v-label="'关联关系'">
          <strong>关联关系</strong>
          <p>关系面板组件尚未接入（约定路径 <code>RelationPanel.vue</code>）。</p>
          <button type="button" class="rl-btn" @click="closeRelationPanel">关闭</button>
        </div>
      </FloatingLayer>

      <component :is="linkPickerSlot.comp" v-if="linkPickerSlot.present" />
      <FloatingLayer
        v-else-if="overlays.linkPicker"
        class="rl-overlay-fallback-host"
        :x="overlays.linkPicker.x"
        :y="overlays.linkPicker.y"
        :width="280"
        :close-on-outside="true"
        :close-on-esc="true"
        layer-key="linkPicker"
        :z-index="1020"
        @close="closeLinkPicker"
      >
        <div class="rl-overlay-fallback" role="dialog" v-label="'链接选择器'">
          <strong>链接选择器</strong>
          <p>链接选择器组件尚未接入（约定路径 <code>LinkPicker.vue</code>）。</p>
          <button type="button" class="rl-btn" @click="closeLinkPicker">关闭</button>
        </div>
      </FloatingLayer>

      <ContextMenu ref="contextMenu" @navigate="onNavPick" />

      <component :is="peekPanelSlot.comp" v-if="peekPanelSlot.present" />
      <FloatingLayer
        v-else-if="overlays.peek"
        class="rl-overlay-fallback-host"
        :x="overlays.peek.x"
        :y="overlays.peek.y"
        :width="300"
        draggable
        :close-on-outside="false"
        :close-on-esc="true"
        layer-key="peek"
        :z-index="990"
        @move="movePeek"
        @close="closePeek"
      >
        <div class="rl-overlay-fallback" role="dialog" v-label="'侧边查看'">
          <strong>侧边查看</strong>
          <p>Peek 预览组件尚未接入（约定路径 <code>PeekPanel.vue</code>）。</p>
          <button type="button" class="rl-btn" @click="closePeek">关闭</button>
        </div>
      </FloatingLayer>
    </template>
  </div>
</template>

<style scoped>
/* ============================================================================
 * 外壳骨架
 * ========================================================================== */

.rl-shell {
  container: rl-shell / inline-size;
  position: relative;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--rl-text, var(--text-normal, #222222));
  background: var(--rl-bg, var(--background-primary, #ffffff));
  font-family: var(--rl-font-ui);
}

.rl-branch {
  display: flex; gap: 9px; padding: 5px 14px; align-items: center; flex: none;
  background: var(--rl-accent-wash); color: var(--rl-ink-muted); font-size: var(--rl-fs-xs);
  border-bottom: 1px solid var(--rl-hairline); white-space: nowrap;
}
.rl-branch button { border: none; color: var(--text-accent); padding: 2px 5px; height: auto; background: none; box-shadow: none }
.rl-branch button:hover { background: var(--rl-bg-hover) }
.rl-branch strong { min-width: 0; text-overflow: ellipsis; overflow: hidden; margin-right: auto; color: var(--rl-ink) }
.rl-shell.is-focused {
  --rl-line-width: var(--file-line-width, 800px);
  --rl-writing-leading: 1.85;
}
.rl-shell.is-focused :deep(.rl-write-toolbar) { display: none }
.rl-shell.is-focused :deep(.rl-write__scroll) { padding-top: 30px }
.rl-shell.is-focused :deep(.rl-row:not(.is-active, :focus-within, :hover) .rl-row__chips) { opacity: 0 }
.rl-shell.is-focused :deep(.rl-write__inner) { padding-bottom: 22vh }

.rl-shell *,
.rl-shell *::before,
.rl-shell *::after {
  box-sizing: border-box;
}

/* 扁平页头（加载 / 错误态） */
.rl-header--plain {
  position: relative;
  z-index: 2;
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 16px;
  border-bottom: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  background: var(--rl-bg-secondary, var(--background-secondary, var(--background-primary)));
}

.rl-header__brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rl-header__brand-mark {
  color: var(--rl-accent, var(--interactive-accent));
  font-size: 14px;
  line-height: 1;
}

.rl-header__brand-title {
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

/* ============================================================================
 * 横幅
 * ========================================================================== */

.rl-banners {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 1px;
  max-height: 168px;
  overflow-y: auto;
  border-bottom: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  background: var(--rl-bg-secondary, var(--background-secondary, var(--background-primary)));
}

.rl-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
  padding: 6px 14px;
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 11.5px;
  line-height: 1.6;
}

.rl-banner.is-error {
  background: color-mix(in srgb, var(--text-error, #c0392b) 11%, transparent);
}

.rl-banner.is-warn {
  background: color-mix(in srgb, var(--interactive-accent) 9%, transparent);
}

.rl-banner__text {
  min-width: 0;
  overflow-wrap: anywhere;
}

.rl-banner__actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.rl-banner__btn {
  padding: 2px 9px;
  border: 1px solid var(--rl-border-strong, var(--background-modifier-border-hover, var(--divider-color)));
  border-radius: 999px;
  background: var(--background-primary, var(--rl-bg));
  color: var(--rl-text, var(--text-normal, #222222));
  font: inherit;
  font-size: 11px;
  line-height: 1.6;
  cursor: pointer;
}

.rl-banner__btn:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
}

.rl-banner__btn.is-primary {
  border-color: transparent;
  background: var(--rl-accent, var(--interactive-accent));
  color: var(--rl-on-accent, var(--text-on-accent, #ffffff));
  font-weight: 600;
}

.rl-banner--details {
  display: block;
}

.rl-banner__summary {
  cursor: pointer;
  color: var(--rl-text-muted, var(--text-muted, #666666));
}

.rl-banner__list {
  margin: 4px 0 2px;
  padding-left: 18px;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 11px;
  line-height: 1.7;
}

/* ============================================================================
 * 列矩阵
 * ========================================================================== */

.rl-body {
  margin-bottom: var(--rl-footer-below, 0px);
  position: relative;
  display: flex;
  flex: 1 1 auto;
  align-items: stretch;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

/* ------------------------------ 左目录列 ------------------------------ */

.rl-nav {
  flex: 0 0 var(--rl-nav-w, 220px);
  width: var(--rl-nav-w, 220px);
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--rl-bg-secondary, var(--background-secondary, var(--background-primary)));
}

.rl-nav > :deep(*) {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

/* ------------------------------ 右列（引用 / 摘要降级） ------------------------------ */

.rl-detail {
  padding-bottom: var(--rl-detail-bottom, 0px);
  box-sizing: border-box;
  flex: 0 0 var(--rl-detail-w, 348px);
  width: var(--rl-detail-w, 348px);
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--rl-bg, var(--background-primary, #ffffff));
}

.rl-detail > :deep(*) {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

/* ------------------------------ 细轨（40px） ------------------------------ */

.rl-rail {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font: inherit;
  font-size: 11px;
  letter-spacing: 0.16em;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.rl-rail:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-rail:focus-visible {
  outline: 1.5px solid var(--rl-accent, var(--interactive-accent));
  outline-offset: -3px;
}

.rl-rail span {
  writing-mode: vertical-rl;
  text-orientation: upright;
  white-space: nowrap;
}

/* ------------------------------ 分隔条（分隔线与拖拽热区分离） ------------------------------ */

.rl-divider {
  position: relative;
  flex: 0 0 var(--rl-divider-w);
  width: var(--rl-divider-w);
  z-index: 3;
  min-height: 0;
  background: transparent;
  cursor: col-resize;
  touch-action: none;
  outline: none;
}

/* 向右覆盖内边距，给左侧列的滚动条留出完整的操作区。 */
.rl-divider::after {
  content: '';
  position: absolute;
  inset: 0 -7px 0 0;
}
.rl-divider::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  opacity: 0.7;
  transition: background-color 0.14s ease, opacity 0.14s ease;
}

.rl-divider--refs::before {
  opacity: 0;
}

.rl-divider__grip {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 4px;
  height: 44px;
  border-radius: 999px;
  background: var(--rl-border-strong, var(--background-modifier-border-hover, var(--divider-color)));
  transform: translate(-50%, -50%);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.14s ease, background-color 0.14s ease;
}

.rl-divider:focus-visible::before,
.rl-divider:hover::before,
.rl-divider.is-dragging::before {
  background: var(--rl-accent, var(--interactive-accent));
  opacity: 0.55;
}

.rl-divider:hover .rl-divider__grip,
.rl-divider:focus-visible .rl-divider__grip,
.rl-divider.is-dragging .rl-divider__grip {
  opacity: 0.9;
}

.rl-divider:focus-visible .rl-divider__grip {
  background: var(--rl-accent, var(--interactive-accent));
}

.rl-divider.is-dragging .rl-divider__grip {
  background: var(--rl-accent, var(--interactive-accent));
  height: 64px;
}

/* ------------------------------ 主区 ------------------------------ */

.rl-main {
  position: relative;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--rl-bg, var(--background-primary, #ffffff));
}

.rl-main__stage {
  position: relative;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.rl-main__stage > :deep(*) {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

.rl-refs-host.is-stacked {
  flex: 0 0 42%;
  min-height: 0;
  overflow: hidden;
  border-top: 1px solid var(--rl-border);
}
.rl-refs-host :deep(.rl-refs) { height: 100% }

/* ------------------------------ 底部路径和快捷键 ------------------------------ */

.rl-foot {
  display: flex;
  align-items: center;
  flex: none;
  gap: 12px;
  height: var(--rl-footer-height);
  box-sizing: border-box;
  padding: 0 calc(12px + var(--rl-footer-end, 0px)) 0 12px;
  border-top: 1px solid var(--rl-hairline);
  background: var(--rl-paper);
  color: var(--rl-ink-muted);
  font: var(--rl-fs-xs)/1.5 var(--rl-font-ui);
  white-space: nowrap;
}
.rl-foot-path { flex: 0 1 auto; display: flex; gap: 6px; align-items: center; min-width: 0; overflow: hidden }
.rl-foot-path button, .rl-foot-current, .rl-foot-keys {
  min-width: 0; height: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  border: none; padding: 0; color: inherit; background: transparent; box-shadow: none; font: inherit;
}
.rl-foot-path button { display: block; max-width: 13em }
.rl-foot-path button:hover, .rl-foot-keys:hover { color: var(--text-accent); text-decoration: underline }
.rl-foot-current { color: var(--rl-text) }
.rl-foot-error { color: var(--rl-danger) }
.rl-foot-keys { cursor: pointer }
.rl-foot.is-compact .rl-foot-keys { display: none }
.rl-foot-path:empty { display: none }
.rl-foot-path:not(:empty) + .rl-foot-count { padding-left: 12px; border-left: 1px solid var(--rl-border) }
@container rl-shell (max-width: 490px) {
  .rl-foot-keys { display: none }
}

/* ------------------------------ 窄档抽屉 ------------------------------ */

.rl-drawer-host {
  position: absolute;
  inset: 0;
  z-index: 45;
  display: flex;
  align-items: stretch;
  min-height: 0;
}

.rl-drawer {
  flex: 0 0 min(320px, 86%);
  width: min(320px, 86%);
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--rl-bg, var(--background-primary, #ffffff));
  border-right: 1px solid var(--rl-border-strong, var(--background-modifier-border-hover, var(--divider-color)));
  box-shadow: var(--rl-shadow-l, 0 12px 32px rgba(0, 0, 0, 0.3));
}

.rl-drawer > :deep(*) {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

.rl-drawer__bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  background: var(--rl-bg-secondary, var(--background-secondary, var(--background-primary)));
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.rl-drawer__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  cursor: pointer;
}

.rl-drawer__close:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-drawer__panel {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.rl-drawer__panel > :deep(*) {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

.rl-scrim {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  border: 0;
  background: rgba(0, 0, 0, 0.32);
  cursor: pointer;
}

.rl-drawer-enter-active,
.rl-drawer-leave-active {
  transition: opacity 0.16s ease;
}

.rl-drawer-enter-active .rl-drawer,
.rl-drawer-leave-active .rl-drawer {
  transition: transform 0.18s ease;
}

.rl-drawer-enter-from,
.rl-drawer-leave-to {
  opacity: 0;
}

.rl-drawer-enter-from .rl-drawer,
.rl-drawer-leave-to .rl-drawer {
  transform: translateX(-18px);
}

/* ============================================================================
 * 空状态 / 加载 / 错误
 * ========================================================================== */

.rl-empty {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 0;
  padding: 32px 24px;
  text-align: center;
  color: var(--rl-text, var(--text-normal, #222222));
  overflow: auto;
}

.rl-empty--store,
.rl-empty--error {
  height: 100%;
}

.rl-empty__glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  margin-bottom: 4px;
  border: 1px solid color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 34%, var(--rl-border, var(--divider-color)));
  border-radius: 50%;
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 8%, transparent);
  color: var(--rl-accent, var(--interactive-accent));
  font-size: 18px;
  line-height: 1;
}

.rl-empty--error .rl-empty__glyph {
  border-color: color-mix(in srgb, var(--text-error, #c0392b) 42%, transparent);
  background: color-mix(in srgb, var(--text-error, #c0392b) 10%, transparent);
  color: var(--text-error, #c0392b);
}

.rl-empty__title {
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.rl-empty__hint {
  max-width: 44em;
  margin: 0;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 12px;
  line-height: 1.75;
  overflow-wrap: anywhere;
}

.rl-empty__hint code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  font-family: var(--rl-font-mono, var(--font-monospace, ui-monospace, monospace));
  font-size: 0.9em;
}

.rl-empty__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 6px;
}

.rl-empty__docs {
  max-width: 46em;
}

.rl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 30px;
  padding: 5px 13px;
  border: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  border-radius: 999px;
  background: var(--background-primary, var(--rl-bg));
  color: var(--rl-text, var(--text-normal, #222222));
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.rl-btn:hover:not(:disabled) {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
}

.rl-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.rl-btn.is-primary {
  border-color: transparent;
  background: var(--rl-accent, var(--interactive-accent));
  color: var(--rl-on-accent, var(--text-on-accent, #ffffff));
  font-weight: 600;
}

.rl-btn.is-primary:hover:not(:disabled) {
  background: var(--rl-accent-hover, var(--interactive-accent-hover, var(--interactive-accent)));
}

.rl-btn:focus-visible,
.rl-banner__btn:focus-visible,
.rl-rail:focus-visible,
.rl-drawer__close:focus-visible {
  outline: 1.5px solid var(--rl-accent, var(--interactive-accent));
  outline-offset: 1px;
}

.rl-loading {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 0;
  padding: 32px;
  text-align: center;
}

.rl-loading__title {
  margin: 0;
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 14px;
  font-weight: 600;
}

.rl-loading__hint {
  margin: 0;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 12px;
}

.rl-spinner {
  display: inline-block;
  width: 20px;
  height: 20px;
  border: 2px solid color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 26%, transparent);
  border-top-color: var(--rl-accent, var(--interactive-accent));
  border-radius: 50%;
  animation: rl-spin 0.8s linear infinite;
}

@keyframes rl-spin {
  to {
    transform: rotate(360deg);
  }
}

/* ============================================================================
 * 面板占位 / 加载失败 / 浮层降级
 * ========================================================================== */

.rl-shell :deep(.rl-panel-state) {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-width: 0;
  min-height: 0;
  padding: 24px 18px;
  text-align: center;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 12px;
  line-height: 1.7;
}

.rl-shell :deep(.rl-panel-state.is-loading) {
  flex-direction: row;
  gap: 9px;
}

.rl-shell :deep(.rl-panel-state.is-error) {
  color: var(--text-error, #c0392b);
}

.rl-shell :deep(.rl-missing__glyph) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px dashed color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 40%, var(--rl-border, var(--divider-color)));
  border-radius: 50%;
  color: var(--rl-accent, var(--interactive-accent));
  font-size: 15px;
  line-height: 1;
}

.rl-shell :deep(.rl-missing__title) {
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 13px;
  font-weight: 600;
}

.rl-shell :deep(.rl-missing__hint) {
  max-width: 30em;
  margin: 0;
}

.rl-shell :deep(.rl-missing__path) {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  font-family: var(--rl-font-mono, var(--font-monospace, ui-monospace, monospace));
  font-size: 10.5px;
}

.rl-overlay-fallback {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 12px;
  border: 1px solid var(--rl-border-strong, var(--background-modifier-border-hover, var(--divider-color)));
  border-radius: var(--rl-radius-m, 10px);
  background: var(--rl-bg, var(--background-primary, #ffffff));
  color: var(--rl-text, var(--text-normal, #222222));
  box-shadow: var(--rl-shadow-l, 0 12px 32px rgba(0, 0, 0, 0.25));
  font-family: var(--rl-font, var(--font-text, system-ui, sans-serif));
  font-size: 12px;
}

.rl-overlay-fallback strong {
  font-size: 12.5px;
  font-weight: 600;
}

.rl-overlay-fallback p {
  margin: 0;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 11.5px;
  line-height: 1.65;
}

.rl-overlay-fallback code {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  font-family: var(--rl-font-mono, var(--font-monospace, ui-monospace, monospace));
  font-size: 0.92em;
}

.rl-overlay-fallback .rl-btn {
  align-self: flex-end;
}

/* ============================================================================
 * 窄档细节
 * ========================================================================== */

.rl-shell.is-narrow .rl-foot {
  padding: 0 calc(10px + var(--rl-footer-end, 0px)) 0 10px;
  gap: 6px;
}

@media (prefers-reduced-motion: reduce) {
  .rl-spinner {
    animation: none;
  }

  .rl-rail,
  .rl-divider::before,
  .rl-divider__grip,
  .rl-btn,
  .rl-drawer-enter-active,
  .rl-drawer-leave-active,
  .rl-drawer-enter-active .rl-drawer,
  .rl-drawer-leave-active .rl-drawer {
    transition: none;
  }
}
</style>
