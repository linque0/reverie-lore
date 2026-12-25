<script setup lang="ts">
/**
 * 左侧设定目录（NavPane，零 props 容器，契约见 docs/CONTRACTS.md 5.1 / 6.3）。
 *
 * 结构：
 * - 页头「世界设定」+ 收起按钮（emit `collapse`，由外壳决定宽档收起为细轨 / 窄档关闭抽屉）；
 * - 检索框：多词元 AND（store.searchResult），相关性排序的命中列表（标题高亮 / 路径 / 标签），
 *   `↑/↓` 移动光标、`Enter` 选中、`Esc` 清空筛选；命中列表下方保留「命中路径」树（keepIds = 命中 + 祖先）；
 * - 范围切换：「世界设定」（当前设定集，scope='set'）/「全部条目」（全部设定集，scope='all'）；
 * - 设定集列表：每篇设定集一个可折叠分区（`ui.navFold` 的 docPath 键），根节点交给 NavNode 递归渲染；
 *   大目录（> 200 节点）首次出现时默认折叠，折叠的子树不渲染（控制 DOM 规模）；
 * - 聚焦 / 下钻：`navFocus` 存在时显示 hoist 条（祖先面包屑 + 返回上一级 + 返回完整目录），树显示该分支的子节点；
 * - 两段式「收起无关分支」→ `store.collapseNavUnrelated(docPath)`；
 * - 拖拽：拖到根区（「全部条目」/ 空白处）→ 归根；拖到设定集标题 → 文档级追加位；
 *   拖到 hoist 当前条目 → 成为其子节点；行内落点由 NavNode 处理；
 * - 右键：`ContextMenu.vue` 存在时调用 `store.openContextMenu({ anchor:'nav', ... })`；
 *   缺失时用内置最小菜单（FloatingLayer 包裹）提供 聚焦分支 / 目录下钻 / 返回完整目录 / 新建 / 打开阅读 / 标签 / 删除。
 */

import { computed, inject, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch } from 'vue'
import type { InjectionKey } from 'vue'
import type { LoreStore } from '../core/contracts'
import type { LoreDocument, LoreNode, LoreNodeIndex, LoreSearchHit } from '../core/types'
import { lorePath, nodeUiKey } from '../core/tree'
import { highlightSegments } from '../core/search'
import { tagColor } from '../core/tags'
import NavNode from './NavNode.vue'
import FloatingLayer from './components/FloatingLayer.vue'

defineOptions({ name: 'NavPane' })

/* ------------------------------ store 解析（零 props 约定） ------------------------------ */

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

/* ------------------------------ 全局右键菜单是否已交付 ------------------------------ */

const globalMenuModules = import.meta.glob(['./ContextMenu.vue', './overlays/ContextMenu.vue'])
const hasGlobalContextMenu = Object.keys(globalMenuModules).length > 0

const store = resolveLoreStore()

const emit = defineEmits<{
  (e: 'collapse'): void
  (e: 'pick', docPath: string, uid: string | null): void
}>()

/* ------------------------------ 拖拽共享状态（供 NavNode 注入） ------------------------------ */

interface NavDragState {
  docPath: string
  uid: string
}

const dragState = reactive<NavDragState>({ docPath: '', uid: '' })
provide('rlNavDrag', dragState)

/* ------------------------------ 派生状态 ------------------------------ */

const EMPTY_SET: ReadonlySet<string> = new Set()

const docs = computed<LoreDocument[]>(() => store?.state.docs ?? [])
const activeDocPath = computed(() => store?.state.activeDocPath ?? null)
const activeUid = computed(() => store?.state.activeUid ?? null)
const scope = computed(() => store?.state.scope ?? 'all')
const query = computed(() => store?.state.searchQuery ?? '')
const tokens = computed<readonly string[]>(() => store?.state.searchResult.tokens ?? [])
const hits = computed<LoreSearchHit[]>(() => store?.state.searchResult.hits ?? [])
const isSearching = computed(() => tokens.value.length > 0)
const navFoldKeys = computed<ReadonlySet<string>>(() => store?.state.navFoldKeys ?? EMPTY_SET)
const navFocus = computed(() => store?.state.navFocus ?? null)
const settingsFolder = computed(() => store?.state.settings.settingsFolder ?? '设定')
const relationCount = computed(() => store?.state.meta.relations.length ?? 0)
const totalNodeCount = computed(() =>
  docs.value.reduce((sum, doc) => sum + (doc.stats?.total ?? doc.nodes.length), 0)
)

/** 当前活动文档的祖先路径（用于聚焦当前分支）。 */
function pathIndexOf(index: LoreNodeIndex, target: LoreNode): number[] {
  const chain = lorePath(index, target.uid)
  const out: number[] = []
  let parentUid: string | null = null
  for (const item of chain) {
    const siblings = index.children.get(parentUid) ?? []
    const pos = siblings.findIndex((s) => s.uid === item.uid)
    out.push(pos >= 0 ? pos : 0)
    parentUid = item.uid
  }
  return out
}

/* ------------------------------ 聚焦 / 下钻 ------------------------------ */

interface FocusInfo {
  docPath: string
  uid: string
  node: LoreNode
  index: LoreNodeIndex
  path: LoreNode[]
  pathIndex: number[]
}

const focus = computed<FocusInfo | null>(() => {
  const f = navFocus.value
  if (!f || !store) return null
  const index = store.state.indexes[f.docPath]
  const node = index?.byId.get(f.uid)
  if (!index || !node) return null
  return {
    docPath: f.docPath,
    uid: f.uid,
    node,
    index,
    path: lorePath(index, node.uid),
    pathIndex: pathIndexOf(index, node),
  }
})

const focusDocPath = computed(() => focus.value?.docPath ?? '')
const focusUid = computed(() => focus.value?.uid ?? '')
const focusTitle = computed(() => {
  const n = focus.value?.node
  if (!n) return ''
  return String(n.text || '').trim() || ((n.images?.length ?? 0) > 0 ? '（图片）' : '未命名节点')
})
const focusAncestors = computed<LoreNode[]>(() => {
  const f = focus.value
  return f ? f.path.slice(0, -1) : []
})
const focusChildRows = computed(() => {
  const f = focus.value
  if (!f) return []
  const children = f.index.children.get(f.uid) ?? []
  return children.map((child, i) => ({ node: child, pathIndex: [...f.pathIndex, i] }))
})

function exitFocus(): void {
  if (!store) return
  store.setNavFocus(focus.value?.docPath ?? activeDocPath.value ?? '', null)
}

function stepUpFocus(): void {
  const f = focus.value
  if (!store || !f) return
  const parent = f.path.length >= 2 ? f.path[f.path.length - 2] : null
  if (parent) store.setNavFocus(f.docPath, parent.uid)
  else exitFocus()
}

function drillTo(uid: string): void {
  const f = focus.value
  if (!store || !f) return
  store.setNavFocus(f.docPath, uid)
}

function focusActiveBranch(): void {
  if (!store || !activeDocPath.value || !activeUid.value) return
  store.setScope('set')
  store.setNavFocus(activeDocPath.value, activeUid.value)
}

function drillActive(): void {
  if (!store || !activeDocPath.value || !activeUid.value) return
  store.setNavFocus(activeDocPath.value, activeUid.value)
}

/* ------------------------------ 范围切换 / 设定集列表 ------------------------------ */

function setScope(next: 'set' | 'all'): void {
  if (!store) return
  if (focus.value) store.setNavFocus(focus.value.docPath, null)
  store.setScope(next)
  if (next === 'set' && !activeDocPath.value && docs.value[0]) {
    store.selectDocument(docs.value[0].docPath)
  }
}

const scopedDocs = computed<LoreDocument[]>(() => {
  if (scope.value === 'set') {
    const active = docs.value.find((doc) => doc.docPath === activeDocPath.value)
    return active ? [active] : []
  }
  return docs.value
})

interface DocSection {
  doc: LoreDocument
  isCurrent: boolean
  folded: boolean
  roots: Array<{ node: LoreNode; pathIndex: number[] }>
}

const docSections = computed<DocSection[]>(() =>
  scopedDocs.value.map((doc) => {
    const index = store?.state.indexes[doc.docPath]
    return {
      doc,
      isCurrent: doc.docPath === activeDocPath.value,
      folded: navFoldKeys.value.has(doc.docPath),
      roots: (index?.roots ?? []).map((node, i) => ({ node, pathIndex: [i] })),
    }
  })
)

const collapseTargetDoc = computed<string | null>(
  () => focus.value?.docPath ?? activeDocPath.value ?? docs.value[0]?.docPath ?? null
)

function toggleDoc(docPath: string): void {
  store?.toggleNavDocFold(docPath)
}

function pickDoc(doc: LoreDocument): void {
  if (!store) return
  store.selectDocument(doc.docPath)
  emit('pick', doc.docPath, null)
}

/** 展开导航树中通往 uid 的祖先（含整篇折叠），保证新建 / 定位后的节点可见。 */
function revealInNav(docPath: string, uid: string): void {
  if (!store) return
  const idx = store.state.indexes[docPath]
  if (!idx) return
  if (store.state.navFoldKeys.has(docPath)) store.setNavDocFold(docPath, false)
  const chain = lorePath(idx, uid)
  for (const anc of chain) {
    if (anc.uid === uid) break
    const key = `${docPath}#${nodeUiKey(anc, pathIndexOf(idx, anc))}`
    if (store.state.navFoldKeys.has(key)) store.setNavNodeFold(docPath, anc.uid, false)
  }
}

function createRoot(docPath?: string): void {
  if (!store) return
  const targetDoc = docPath ?? activeDocPath.value ?? docs.value[0]?.docPath ?? null
  if (!targetDoc || !store.state.docsByPath[targetDoc]) return
  const uid = store.addRoot(targetDoc, '')
  if (!uid) return
  if (store.state.searchQuery) store.clearSearch()
  if (store.state.activeDocPath !== targetDoc) store.selectDocument(targetDoc)
  revealInNav(targetDoc, uid)
  store.selectNode(targetDoc, uid, { reveal: true })
  emit('pick', targetDoc, uid)
}

function createInScope(): void {
  if (!store) return
  const f = focus.value
  if (!f) {
    createRoot()
    return
  }
  const uid = store.addChild(f.docPath, f.uid, '')
  if (!uid) return
  if (store.state.searchQuery) store.clearSearch()
  revealInNav(f.docPath, uid)
  store.selectNode(f.docPath, uid, { reveal: true })
  emit('pick', f.docPath, uid)
}

function collapseUnrelated(): void {
  if (!store) return
  const target = collapseTargetDoc.value
  if (!target) return
  store.collapseNavUnrelated(target)
}

/* ------------------------------ 点选节点 ------------------------------ */

function onPick(docPath: string, uid: string): void {
  if (!store) return
  store.selectNode(docPath, uid, { reveal: true })
  emit('pick', docPath, uid)
}

function onBodyClick(): void {
  if (focus.value) exitFocus()
}

/* ------------------------------ 检索 ------------------------------ */

const searchInputEl = ref<HTMLInputElement | null>(null)
const bodyEl = ref<HTMLElement | null>(null)
const searchLimit = ref(100)
const searchCursor = ref(0)

const visibleHits = computed(() => hits.value.slice(0, searchLimit.value))
const hasMoreHits = computed(() => hits.value.length > visibleHits.value.length)

const searchDocSections = computed(() => {
  if (!isSearching.value || !store) return []
  const keepIds = store.state.searchResult.keepIds ?? {}
  return docs.value
    .filter((doc) => (keepIds[doc.docPath]?.size ?? 0) > 0)
    .map((doc) => {
      const index = store.state.indexes[doc.docPath]
      return {
        doc,
        roots: (index?.roots ?? []).map((node, i) => ({ node, pathIndex: [i] })),
      }
    })
})

watch(
  () => [query.value, tokens.value.join(' ')] as const,
  () => {
    searchCursor.value = 0
    searchLimit.value = 100
    if (bodyEl.value) bodyEl.value.scrollTop = 0
  }
)

watch(
  () => hits.value.length,
  (len) => {
    if (searchCursor.value > Math.max(0, len - 1)) searchCursor.value = Math.max(0, len - 1)
  }
)

function onSearchInput(e: Event): void {
  const value = (e.target as HTMLInputElement | null)?.value ?? ''
  store?.setSearchQuery(value)
}

function clearSearch(focusInput = false): void {
  store?.clearSearch()
  if (focusInput) nextTick(() => searchInputEl.value?.focus())
}

function scrollHitIntoView(): void {
  nextTick(() => {
    const el = bodyEl.value?.querySelector<HTMLElement>(`[data-hit-index="${searchCursor.value}"]`)
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
}

function hitKey(hit: LoreSearchHit): string {
  return `${hit.docPath}::${hit.node.uid}`
}

function hitIsActive(hit: LoreSearchHit): boolean {
  return hit.docPath === activeDocPath.value && hit.node.uid === activeUid.value
}

function hitContext(hit: LoreSearchHit): string {
  const docTitle = store?.state.docsByPath[hit.docPath]?.title ?? ''
  const base = hit.path || ''
  if (!docTitle) return base
  if (!base) return docTitle
  return `${docTitle} › ${base}`
}

function hitSegments(text: string) {
  return highlightSegments(text || '未命名节点', tokens.value)
}

function hitTagStyle(tag: string, isHit: boolean): Record<string, string> {
  const color = tagColor(tag)
  return isHit
    ? {
        color,
        borderColor: `color-mix(in srgb, ${color} 58%, transparent)`,
        background: `color-mix(in srgb, ${color} 16%, transparent)`,
      }
    : { color, borderColor: `color-mix(in srgb, ${color} 28%, transparent)` }
}

function pickHit(hit: LoreSearchHit): void {
  if (!store) return
  const f = focus.value
  if (f) {
    const inside =
      f.docPath === hit.docPath &&
      (hit.node.uid === f.uid || lorePath(f.index, hit.node.uid).some((n) => n.uid === f.uid))
    if (!inside) store.setNavFocus(f.docPath, null)
  }
  store.selectNode(hit.docPath, hit.node.uid, { reveal: true })
  emit('pick', hit.docPath, hit.node.uid)
}

function onSearchKeydown(e: KeyboardEvent): void {
  if (e.isComposing) return
  if (e.key === 'Escape' && query.value) {
    e.preventDefault()
    e.stopPropagation()
    clearSearch(true)
    return
  }
  if (!isSearching.value || !hits.value.length) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    const next = Math.min(hits.value.length - 1, searchCursor.value + 1)
    if (next >= searchLimit.value) searchLimit.value = next + 50
    searchCursor.value = next
    scrollHitIntoView()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    searchCursor.value = Math.max(0, searchCursor.value - 1)
    scrollHitIntoView()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const hit = hits.value[searchCursor.value] || hits.value[0]
    if (hit) pickHit(hit)
  }
}

/* ------------------------------ 右键菜单（全局 / 内置降级） ------------------------------ */

interface MenuPayload {
  docPath: string
  uid: string
  event: MouseEvent
  /** true = 行尾「⋯」目录操作按钮：始终使用内置目录菜单（聚焦 / 下钻 / 返回完整目录等）。 */
  viaMore?: boolean
}

interface FallbackMenuState {
  docPath: string
  uid: string | null
  x: number
  y: number
}

const fallbackMenu = ref<FallbackMenuState | null>(null)
const menuConfirm = ref(false)

function clampMenuPos(clientX: number, clientY: number, width = 216, height = 300): { x: number; y: number } {
  const vw = typeof window === 'undefined' ? 1280 : window.innerWidth
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight
  const x = Math.min(Math.max(8, vw - width - 8), Math.max(8, clientX || 12))
  const y = Math.min(Math.max(8, vh - height - 8), Math.max(8, clientY || 12))
  return { x, y }
}

function openNodeMenu(payload: MenuPayload): void {
  if (!store) return
  const { x, y } = clampMenuPos(payload.event.clientX, payload.event.clientY)
  // 右键（非 ⋯ 按钮）且全局右键菜单已交付 → 走 store.openContextMenu（契约 5.1）；
  // 全局菜单不含目录专属的聚焦 / 下钻动作，因此「⋯」目录操作按钮始终打开内置目录菜单。
  if (hasGlobalContextMenu && !payload.viaMore) {
    store.openContextMenu({
      x,
      y,
      target: {
        anchor: 'nav',
        docPath: payload.docPath,
        nodeUid: payload.uid,
        selectedUids: [payload.uid],
      },
    })
    return
  }
  menuConfirm.value = false
  fallbackMenu.value = { docPath: payload.docPath, uid: payload.uid, x, y }
}

function openDocMenu(doc: LoreDocument, event: MouseEvent): void {
  if (!store) return
  const { x, y } = clampMenuPos(event.clientX, event.clientY, 216, 160)
  if (hasGlobalContextMenu) {
    store.openContextMenu({
      x,
      y,
      target: { anchor: 'nav', docPath: doc.docPath, nodeUid: null, selectedUids: [] },
    })
    return
  }
  menuConfirm.value = false
  fallbackMenu.value = { docPath: doc.docPath, uid: null, x, y }
}

function closeFallback(): void {
  fallbackMenu.value = null
  menuConfirm.value = false
}

function onFallbackMove(x: number, y: number): void {
  if (!fallbackMenu.value) return
  fallbackMenu.value = { ...fallbackMenu.value, x, y }
}

function menuNode(): LoreNode | null {
  const m = fallbackMenu.value
  if (!m || !m.uid || !store) return null
  return store.getNode(m.docPath, m.uid)
}

function menuNodeTitle(): string {
  const n = menuNode()
  if (!n) return '未命名节点'
  const text = String(n.text || '').trim()
  return (text || ((n.images?.length ?? 0) > 0 ? '（图片）' : '未命名节点')).slice(0, 24)
}

function menuDocTitle(): string {
  const m = fallbackMenu.value
  if (!m) return ''
  return store?.state.docsByPath[m.docPath]?.title ?? m.docPath
}

function isMenuDocFolded(): boolean {
  const m = fallbackMenu.value
  if (!m) return false
  return navFoldKeys.value.has(m.docPath)
}

function menuFocusBranch(): void {
  const m = fallbackMenu.value
  if (!m || !m.uid || !store) return
  store.setScope('set')
  store.setNavFocus(m.docPath, m.uid)
  store.selectNode(m.docPath, m.uid, { reveal: true })
  emit('pick', m.docPath, m.uid)
  closeFallback()
}

function menuDrillDown(): void {
  const m = fallbackMenu.value
  if (!m || !m.uid || !store) return
  store.setNavFocus(m.docPath, m.uid)
  closeFallback()
}

function menuExitDrill(): void {
  exitFocus()
  closeFallback()
}

function menuAddChild(): void {
  const m = fallbackMenu.value
  if (!m || !m.uid || !store) return
  const uid = store.addChild(m.docPath, m.uid, '')
  if (uid) {
    revealInNav(m.docPath, uid)
    store.selectNode(m.docPath, uid, { reveal: true })
    emit('pick', m.docPath, uid)
  }
  closeFallback()
}

function menuAddSibling(): void {
  const m = fallbackMenu.value
  if (!m || !m.uid || !store) return
  const uid = store.addSibling(m.docPath, m.uid, 'after', '')
  if (uid) {
    revealInNav(m.docPath, uid)
    store.selectNode(m.docPath, uid, { reveal: true })
    emit('pick', m.docPath, uid)
  }
  closeFallback()
}

function menuOpenDetail(): void {
  const m = fallbackMenu.value
  if (!m || !m.uid || !store) return
  store.selectNode(m.docPath, m.uid, { switchView: 'detail', reveal: false })
  closeFallback()
}

function menuEditTags(): void {
  const m = fallbackMenu.value
  if (!m || !m.uid || !store) return
  store.openTagPanel({ docPath: m.docPath, uid: m.uid }, m.x + 12, m.y + 12)
  closeFallback()
}

function menuDelete(): void {
  const m = fallbackMenu.value
  if (!m || !m.uid || !store) return
  store.deleteNode(m.docPath, m.uid)
  closeFallback()
}

function menuNewRoot(): void {
  const m = fallbackMenu.value
  if (!m || !store) return
  createRoot(m.docPath)
  closeFallback()
}

function menuToggleDoc(): void {
  const m = fallbackMenu.value
  if (!m || !store) return
  store.toggleNavDocFold(m.docPath)
  closeFallback()
}

function menuSelectDoc(): void {
  const m = fallbackMenu.value
  if (!m || !store) return
  store.selectDocument(m.docPath)
  emit('pick', m.docPath, null)
  closeFallback()
}

/* ------------------------------ 拖拽归根 / 入分支（容器级落点） ------------------------------ */

const rootDropActive = ref(false)
const docDropActive = ref('')
const focusDropActive = ref(false)

function readDragPayload(e: DragEvent): { docPath: string; uid: string } | null {
  let raw = ''
  try {
    raw = e.dataTransfer?.getData('application/x-rl-node') || e.dataTransfer?.getData('text/plain') || ''
  } catch {
    raw = ''
  }
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { docPath?: unknown; uid?: unknown }
    if (parsed && typeof parsed.uid === 'string' && parsed.uid) {
      return { docPath: typeof parsed.docPath === 'string' ? parsed.docPath : '', uid: parsed.uid }
    }
  } catch {
    return { docPath: '', uid: raw }
  }
  return null
}

function clearDragState(): void {
  dragState.docPath = ''
  dragState.uid = ''
}

function moveToRoot(payload: { docPath: string; uid: string }): void {
  clearDragState()
  if (!store) return
  const docPath = payload.docPath || activeDocPath.value || docs.value[0]?.docPath || ''
  if (!docPath || !store.state.indexes[docPath]) return
  store.moveNode(docPath, payload.uid, null, 'root', { allowRoot: true })
  revealInNav(docPath, payload.uid)
}

function onBodyDragOver(e: DragEvent): void {
  if (e.target !== e.currentTarget) return
  if (!dragState.uid) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  rootDropActive.value = true
}

function onBodyDragLeave(e: DragEvent): void {
  const current = e.currentTarget as HTMLElement | null
  const next = e.relatedTarget as Node | null
  if (current && next && current.contains(next)) return
  rootDropActive.value = false
}

function onBodyDrop(e: DragEvent): void {
  rootDropActive.value = false
  docDropActive.value = ''
  const payload = readDragPayload(e)
  clearDragState()
  if (payload) moveToRoot(payload)
}

function onScopeDragOver(e: DragEvent): void {
  if (!dragState.uid) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  rootDropActive.value = true
}

function onScopeDragLeave(): void {
  rootDropActive.value = false
}

function onScopeDrop(e: DragEvent): void {
  rootDropActive.value = false
  const payload = readDragPayload(e)
  clearDragState()
  if (payload) moveToRoot(payload)
}

function onDocDragOver(doc: LoreDocument, e: DragEvent): void {
  if (!dragState.uid || dragState.docPath !== doc.docPath) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  docDropActive.value = doc.docPath
}

function onDocDragLeave(doc: LoreDocument, e: DragEvent): void {
  const current = e.currentTarget as HTMLElement | null
  const next = e.relatedTarget as Node | null
  if (current && next && current.contains(next)) return
  if (docDropActive.value === doc.docPath) docDropActive.value = ''
}

function onDocDrop(doc: LoreDocument, e: DragEvent): void {
  docDropActive.value = ''
  clearDragState()
  const payload = readDragPayload(e)
  if (!payload || !store) return
  const sourceDoc = payload.docPath || doc.docPath
  if (sourceDoc !== doc.docPath) return
  const ok = store.moveNode(doc.docPath, payload.uid, null, 'root', { allowRoot: true })
  if (ok) revealInNav(doc.docPath, payload.uid)
}

function onFocusDragOver(e: DragEvent): void {
  const f = focus.value
  if (!f || !dragState.uid || dragState.docPath !== f.docPath || dragState.uid === f.uid) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  focusDropActive.value = true
}

function onFocusDragLeave(e: DragEvent): void {
  const current = e.currentTarget as HTMLElement | null
  const next = e.relatedTarget as Node | null
  if (current && next && current.contains(next)) return
  focusDropActive.value = false
}

function onFocusDrop(e: DragEvent): void {
  focusDropActive.value = false
  clearDragState()
  const f = focus.value
  if (!f || !store) return
  const payload = readDragPayload(e)
  if (!payload || payload.uid === f.uid) return
  const sourceDoc = payload.docPath || f.docPath
  if (sourceDoc !== f.docPath) return
  const ok = store.moveNode(f.docPath, payload.uid, f.uid, 'inside', { allowRoot: true })
  if (ok) revealInNav(f.docPath, payload.uid)
}

/* ------------------------------ 大目录：首次出现时默认折叠以控制渲染量 ------------------------------ */

const LARGE_DOC_THRESHOLD = 200
const seededDocs = new Set<string>()

function seedLargeDocs(): void {
  if (!store) return
  const s = store.state
  for (const doc of s.docs) {
    if (seededDocs.has(doc.docPath)) continue
    const index = s.indexes[doc.docPath]
    if (!index) continue
    if ((doc.stats?.total ?? doc.nodes.length) <= LARGE_DOC_THRESHOLD) {
      seededDocs.add(doc.docPath)
      continue
    }
    const hasKeys = s.ui.navFold.some(
      (key) => key === doc.docPath || key.startsWith(`${doc.docPath}#`)
    )
    if (hasKeys) {
      seededDocs.add(doc.docPath)
      continue
    }
    seededDocs.add(doc.docPath)
    if (s.activeDocPath === doc.docPath && s.activeUid) {
      // 两段式「收起无关分支」第一段：保留活动路径展开，其余父节点折叠
      store.collapseNavUnrelated(doc.docPath)
    } else {
      store.setNavDocFold(doc.docPath, true)
      for (const root of index.roots) {
        if ((index.children.get(root.uid)?.length ?? 0) > 0) {
          store.setNavNodeFold(doc.docPath, root.uid, true)
        }
      }
    }
  }
}

watch(
  () =>
    [
      store?.state.docs.map((doc) => `${doc.docPath}:${doc.stats?.total ?? doc.nodes.length}`).join('|') ?? '',
      activeDocPath.value ?? '',
      activeUid.value ?? '',
      navFoldKeys.value.size,
    ].join('::'),
  () => seedLargeDocs(),
  { immediate: true }
)

/* ------------------------------ 生命周期 ------------------------------ */

let bodyCleanup: (() => void) | null = null

onMounted(() => {
  // 确保首屏大目录折叠种子在挂载后立即执行一次
  seedLargeDocs()
  const onResize = () => {
    if (bodyEl.value) rootDropActive.value = false
  }
  window.addEventListener('resize', onResize, { passive: true })
  bodyCleanup = () => window.removeEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  bodyCleanup?.()
  bodyCleanup = null
})
</script>

<template>
  <nav class="rl-nav-pane" aria-label="设定目录">
    <!-- 页头 -->
    <div class="rl-nav-pane__head">
      <svg class="rl-nav-pane__head-icon" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M3.5 7.2V6.1c0-.9.7-1.6 1.6-1.6h4l1.8 2h8c.9 0 1.6.7 1.6 1.6v9.7c0 .9-.7 1.6-1.6 1.6H5.1c-.9 0-1.6-.7-1.6-1.6V7.2Z"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linejoin="round"
        />
      </svg>
      <h2 class="rl-nav-pane__title">世界设定</h2>
      <button
        type="button"
        class="rl-nav-pane__icon-btn rl-nav-pane__collapse"
        title="收起设定目录"
        aria-label="收起设定目录"
        @click="emit('collapse')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M14.5 6 8.5 12l6 6"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
    </div>

    <!-- 检索框 -->
    <label class="rl-nav-pane__search" :class="{ 'is-active': isSearching }">
      <svg class="rl-nav-pane__search-icon" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10.8" cy="10.8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.8" />
        <path d="m15.4 15.4 4.4 4.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
      </svg>
      <input
        ref="searchInputEl"
        class="rl-nav-pane__search-input"
        type="search"
        :value="query"
        placeholder="搜索节点、标签…"
        aria-label="搜索节点或标签"
        autocomplete="off"
        spellcheck="false"
        @input="onSearchInput"
        @keydown="onSearchKeydown"
      />
      <button
        v-if="query"
        type="button"
        class="rl-nav-pane__search-clear"
        title="清除筛选 (Esc)"
        aria-label="清除筛选"
        @click.stop.prevent="clearSearch(true)"
      >
        <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" />
        </svg>
      </button>
    </label>

    <!-- 范围切换 -->
    <div class="rl-nav-pane__scope" role="tablist" aria-label="目录范围">
      <button
        type="button"
        role="tab"
        class="rl-nav-pane__scope-btn"
        :class="{ 'is-active': scope === 'set' }"
        :aria-selected="scope === 'set'"
        title="只看当前设定集"
        @click="setScope('set')"
      >世界设定</button>
      <button
        type="button"
        role="tab"
        class="rl-nav-pane__scope-btn"
        :class="{ 'is-active': scope === 'all', 'is-drag-over': rootDropActive }"
        :aria-selected="scope === 'all'"
        title="显示全部设定集（可拖到此处归根）"
        @click="setScope('all')"
        @dragover="onScopeDragOver"
        @dragleave="onScopeDragLeave"
        @drop.prevent.stop="onScopeDrop"
      >
        全部条目
        <small class="rl-nav-pane__scope-count">{{ totalNodeCount }}</small>
      </button>
    </div>

    <!-- 树 / 检索结果 -->
    <div
      ref="bodyEl"
      class="rl-nav-pane__body"
      :class="{ 'is-searching': isSearching, 'is-root-drop': rootDropActive }"
      @click.self="onBodyClick"
      @dragover="onBodyDragOver"
      @dragleave="onBodyDragLeave"
      @drop.prevent="onBodyDrop"
    >
      <!-- ========== 检索态 ========== -->
      <template v-if="isSearching">
        <div class="rl-nav-pane__section-label">
          <span class="rl-nav-pane__section-title">
            检索结果
            <em class="rl-nav-pane__count">{{ hits.length }}</em>
          </span>
          <button type="button" class="rl-nav-pane__text-btn" @click="clearSearch(false)">清除筛选</button>
        </div>

        <div v-if="hits.length" class="rl-nav-results" role="listbox" aria-label="设定检索结果">
          <button
            v-for="(hit, idx) in visibleHits"
            :key="hitKey(hit)"
            type="button"
            role="option"
            class="rl-nav-hit"
            :class="{ 'is-active': hitIsActive(hit), 'is-kb-active': searchCursor === idx }"
            :aria-selected="hitIsActive(hit)"
            :data-hit-index="idx"
            :title="hit.node.text || '未命名节点'"
            @click="pickHit(hit)"
            @mouseenter="searchCursor = idx"
          >
            <strong class="rl-nav-hit__title">
              <template v-for="(seg, sIdx) in hitSegments(hit.node.text)" :key="sIdx">
                <mark v-if="seg.mark" class="rl-nav-mark">{{ seg.text }}</mark>
                <template v-else>{{ seg.text }}</template>
              </template>
            </strong>
            <span v-if="hitContext(hit)" class="rl-nav-hit__path">{{ hitContext(hit) }}</span>
            <span v-if="hit.tags.length" class="rl-nav-hit__tags">
              <span
                v-for="t in hit.tags"
                :key="t"
                class="rl-nav-hit__tag"
                :class="{ 'is-hit': hit.matchedTagSet.has(t) }"
                :style="hitTagStyle(t, hit.matchedTagSet.has(t))"
              >{{ t }}</span>
            </span>
          </button>
          <button
            v-if="hasMoreHits"
            type="button"
            class="rl-nav-pane__more-btn"
            @click="searchLimit = hits.length"
          >显示全部 {{ hits.length }} 条结果</button>
        </div>
        <div v-else class="rl-nav-empty rl-nav-empty--search">
          <p>没有匹配「{{ query.trim() }}」的设定节点</p>
          <button type="button" class="rl-nav-pane__text-btn" @click="clearSearch(true)">清除筛选</button>
        </div>

        <template v-if="hits.length">
          <div class="rl-nav-pane__section-label rl-nav-pane__section-label--tree">
            <span class="rl-nav-pane__section-title">
              命中路径
              <small class="rl-nav-pane__hint">保留祖先上下文 · ↑↓ 选择 · Enter 打开 · Esc 清除</small>
            </span>
          </div>
          <div class="rl-nav-tree" role="tree" aria-label="命中条目路径">
            <template v-for="section in searchDocSections" :key="`hit-doc:${section.doc.docPath}`">
              <div class="rl-nav-doc__caption">{{ section.doc.title }}</div>
              <NavNode
                v-for="row in section.roots"
                :key="row.node.uid"
                :doc-path="section.doc.docPath"
                :uid="row.node.uid"
                :depth="0"
                :path-index="row.pathIndex"
                @pick="onPick"
                @menu="openNodeMenu"
              />
            </template>
          </div>
        </template>
      </template>

      <!-- ========== 目录态 ========== -->
      <template v-else>
        <div class="rl-nav-pane__section-label">
          <span class="rl-nav-pane__section-title">
            {{ scope === 'all' ? '设定集列表' : '条目目录' }}
            <em class="rl-nav-pane__count">{{ docSections.length }}</em>
          </span>
          <span class="rl-nav-pane__actions">
            <button
              type="button"
              class="rl-nav-pane__icon-btn"
              :disabled="!activeUid || !activeDocPath || !!focus"
              title="聚焦当前条目所在分支"
              aria-label="聚焦当前条目所在分支"
              @click="focusActiveBranch"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.7" />
                <path
                  d="M12 3v3.2M12 17.8V21M3 12h3.2M17.8 12H21"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.7"
                  stroke-linecap="round"
                />
              </svg>
            </button>
            <button
              type="button"
              class="rl-nav-pane__icon-btn"
              :disabled="!activeUid || !activeDocPath || !!focus"
              title="在当前条目处下钻目录"
              aria-label="在当前条目处下钻目录"
              @click="drillActive"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="M4 6h7m0 0-2.2-2.2M11 6l-2.2 2.2M4 12h12m0 0-2.2-2.2M16 12l-2.2 2.2M4 18h9m0 0-2.2-2.2M13 18l-2.2 2.2"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.7"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              class="rl-nav-pane__icon-btn"
              :disabled="!collapseTargetDoc"
              title="收起无关分支（再次点击全部折叠）"
              aria-label="收起无关分支"
              @click="collapseUnrelated"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="m12 3.2 8.3 4.2-8.3 4.2-8.3-4.2L12 3.2Z"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.7"
                  stroke-linejoin="round"
                />
                <path
                  d="m4 12.2 8 4 8-4M4 16.4l8 4 8-4"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.7"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              class="rl-nav-pane__icon-btn"
              :disabled="!docs.length"
              :title="focus ? '在聚焦分支下新建子条目' : '新建顶层条目'"
              :aria-label="focus ? '在聚焦分支下新建子条目' : '新建顶层条目'"
              @click="createInScope"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
              </svg>
            </button>
          </span>
        </div>

        <!-- 聚焦 / 下钻 hoist -->
        <template v-if="focus">
          <div class="rl-nav-hoist">
            <div class="rl-nav-hoist__top">
              <button
                type="button"
                class="rl-nav-hoist__icon"
                title="返回上一级"
                aria-label="返回上一级"
                @click="stepUpFocus"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M14.5 6 8.5 12l6 6"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </button>
              <div class="rl-nav-hoist__crumbs" aria-label="目录层级路径">
                <button type="button" class="rl-nav-hoist__crumb" @click="exitFocus">全部</button>
                <template v-for="anc in focusAncestors" :key="anc.uid">
                  <span class="rl-nav-hoist__sep" aria-hidden="true">›</span>
                  <button
                    type="button"
                    class="rl-nav-hoist__crumb"
                    :title="anc.text || '未命名节点'"
                    @click="drillTo(anc.uid)"
                  >{{ (anc.text || '未命名节点').slice(0, 16) }}</button>
                </template>
              </div>
              <button
                type="button"
                class="rl-nav-hoist__icon"
                title="返回完整目录"
                aria-label="返回完整目录"
                @click="exitFocus"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" />
                </svg>
              </button>
            </div>
            <button
              type="button"
              class="rl-nav-hoist__current"
              :class="{ 'is-drag-over': focusDropActive }"
              :title="`${focusTitle}（点击选中；可拖入成为子条目）`"
              @click="onPick(focusDocPath, focusUid)"
              @dragover="onFocusDragOver"
              @dragleave="onFocusDragLeave"
              @drop.prevent.stop="onFocusDrop"
            >
              <span class="rl-nav-hoist__current-text">{{ focusTitle }}</span>
              <small>{{ focusChildRows.length }}</small>
            </button>
          </div>

          <div class="rl-nav-tree" role="tree" :aria-label="`分支：${focusTitle}`">
            <NavNode
              v-for="row in focusChildRows"
              :key="row.node.uid"
              :doc-path="focusDocPath"
              :uid="row.node.uid"
              :depth="0"
              :path-index="row.pathIndex"
              @pick="onPick"
              @menu="openNodeMenu"
            />
          </div>
          <p v-if="!focusChildRows.length" class="rl-nav-empty">该分支暂无子条目</p>
        </template>

        <!-- 设定集分区列表 -->
        <template v-else>
          <section
            v-for="section in docSections"
            :key="section.doc.docPath"
            class="rl-nav-doc"
            :class="{
              'is-current': section.isCurrent && !activeUid,
              'is-folded': section.folded,
              'is-drag-over': docDropActive === section.doc.docPath,
            }"
          >
            <div
              class="rl-nav-doc__head"
              @contextmenu.prevent.stop="openDocMenu(section.doc, $event)"
              @dragover="onDocDragOver(section.doc, $event)"
              @dragleave="onDocDragLeave(section.doc, $event)"
              @drop.prevent.stop="onDocDrop(section.doc, $event)"
            >
              <button
                type="button"
                class="rl-nav-node__fold rl-nav-doc__fold"
                :class="{ 'is-folded': section.folded }"
                :aria-label="(section.folded ? '展开 ' : '折叠 ') + section.doc.title"
                :aria-expanded="!section.folded"
                :title="section.folded ? '展开此设定集' : '折叠此设定集'"
                @click="toggleDoc(section.doc.docPath)"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M9 5.5 15.5 12 9 18.5"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.1"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                class="rl-nav-doc__title"
                :class="{ 'is-active': section.isCurrent && !activeUid }"
                :title="`${section.doc.title}${section.isCurrent ? '（当前设定集）' : ''}`"
                :aria-current="section.isCurrent ? 'true' : undefined"
                @click="pickDoc(section.doc)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M5 4.2h10.2c.9 0 1.6.7 1.6 1.6v14.8c0 .7-.7 1.2-1.4 1.1-2-.5-4.1-.5-6.1 0-1.1.2-2.1.4-3.1.4-.7 0-1.2-.5-1.2-1.2V5.8c0-.9.7-1.6 1.6-1.6Z"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.6"
                    stroke-linejoin="round"
                  />
                  <path d="M8.5 8.5h6M8.5 12h6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                </svg>
                <span class="rl-nav-doc__title-text">{{ section.doc.title }}</span>
              </button>
              <span class="rl-nav-doc__count" :title="`${section.doc.stats?.total ?? 0} 个节点`">
                {{ section.doc.stats?.total ?? 0 }}
              </span>
            </div>

            <div v-if="!section.folded" class="rl-nav-doc__body">
              <div
                v-if="section.roots.length"
                class="rl-nav-tree"
                role="tree"
                :aria-label="section.doc.title"
              >
                <NavNode
                  v-for="row in section.roots"
                  :key="row.node.uid"
                  :doc-path="section.doc.docPath"
                  :uid="row.node.uid"
                  :depth="0"
                  :path-index="row.pathIndex"
                  @pick="onPick"
                  @menu="openNodeMenu"
                />
              </div>
              <p v-else class="rl-nav-empty rl-nav-empty--doc">
                此设定集还没有条目
                <button
                  type="button"
                  class="rl-nav-pane__text-btn"
                  @click="createRoot(section.doc.docPath)"
                >新建顶层条目</button>
              </p>
            </div>
          </section>

          <p v-if="!docSections.length" class="rl-nav-empty rl-nav-empty--docs">
            <template v-if="scope === 'set'">
              还没有打开的设定集：请切换到「全部条目」选择一篇设定集，或新建一篇。
            </template>
            <template v-else>
              还没有设定集。在「{{ settingsFolder }}」文件夹中新建 Markdown 笔记即可开始。
            </template>
          </p>
        </template>
      </template>
    </div>

    <!-- 页脚 -->
    <footer class="rl-nav-pane__foot">
      <span class="rl-nav-pane__foot-stat">{{ relationCount }} 条关联关系</span>
      <button
        type="button"
        class="rl-nav-pane__foot-btn"
        :disabled="!docs.length"
        :title="focus ? '在聚焦分支下新建子条目' : '新建顶层条目'"
        @click="createInScope"
      >＋ 新建节点</button>
    </footer>

    <!-- 内置降级右键菜单（仅当 ContextMenu.vue 缺失时使用） -->
    <FloatingLayer
      v-if="fallbackMenu"
      class="rl-context-menu rl-nav-menu"
      :x="fallbackMenu.x"
      :y="fallbackMenu.y"
      :width="216"
      draggable
      :close-on-outside="true"
      :close-on-esc="true"
      layer-key="nav-context-menu"
      :z-index="1000"
      @move="onFallbackMove"
      @close="closeFallback"
    >
      <div class="rl-nav-menu__body" role="menu" aria-label="节点操作">
        <template v-if="fallbackMenu.uid">
          <strong class="rl-nav-menu__title" :title="menuNodeTitle()">{{ menuNodeTitle() }}</strong>
          <template v-if="!menuConfirm">
            <button type="button" role="menuitem" class="rl-nav-menu__item" @click="menuFocusBranch">
              聚焦此分支
            </button>
            <button
              type="button"
              role="menuitem"
              class="rl-nav-menu__item"
              @click="menuDrillDown"
            >在目录中下钻此分支</button>
            <button
              v-if="focus"
              type="button"
              role="menuitem"
              class="rl-nav-menu__item"
              @click="menuExitDrill"
            >返回完整目录</button>
            <div class="rl-nav-menu__sep" role="separator" />
            <button type="button" role="menuitem" class="rl-nav-menu__item" @click="menuAddChild">
              添加子条目
            </button>
            <button type="button" role="menuitem" class="rl-nav-menu__item" @click="menuAddSibling">
              添加同级条目
            </button>
            <button type="button" role="menuitem" class="rl-nav-menu__item" @click="menuOpenDetail">
              打开阅读视图
            </button>
            <button type="button" role="menuitem" class="rl-nav-menu__item" @click="menuEditTags">
              编辑标签与权重
            </button>
            <div class="rl-nav-menu__sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              class="rl-nav-menu__item is-danger"
              @click="menuConfirm = true"
            >删除此条目…</button>
          </template>
          <template v-else>
            <p class="rl-nav-menu__note">删除此条目及其全部子条目？可在节点大纲中撤销恢复。</p>
            <button
              type="button"
              role="menuitem"
              class="rl-nav-menu__item is-danger"
              @click="menuDelete"
            >确认删除</button>
            <button
              type="button"
              role="menuitem"
              class="rl-nav-menu__item"
              @click="menuConfirm = false"
            >取消</button>
          </template>
        </template>
        <template v-else>
          <strong class="rl-nav-menu__title" :title="menuDocTitle()">{{ menuDocTitle() }}</strong>
          <button type="button" role="menuitem" class="rl-nav-menu__item" @click="menuNewRoot">
            新建顶层条目
          </button>
          <button type="button" role="menuitem" class="rl-nav-menu__item" @click="menuToggleDoc">
            {{ isMenuDocFolded() ? '展开此设定集' : '折叠此设定集' }}
          </button>
          <button type="button" role="menuitem" class="rl-nav-menu__item" @click="menuSelectDoc">
            打开此设定集
          </button>
        </template>
      </div>
    </FloatingLayer>
  </nav>
</template>

<style scoped>
.rl-nav-pane {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  color: var(--rl-text, var(--text-normal, #222222));
  background: transparent;
  font-family: var(--rl-font, var(--font-text, system-ui, sans-serif));
  font-size: 12px;
}

/* ------------------------------ 页头 ------------------------------ */

.rl-nav-pane__head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 14px 0;
}

.rl-nav-pane__head-icon {
  flex: none;
  color: var(--rl-text-muted, var(--text-muted, #666666));
}

.rl-nav-pane__title {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.04em;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rl-nav-pane__icon-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--rl-radius-s, 5px);
  background: transparent;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font: inherit;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.rl-nav-pane__icon-btn:hover:not(:disabled) {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-nav-pane__icon-btn:focus-visible,
.rl-nav-pane__scope-btn:focus-visible,
.rl-nav-pane__text-btn:focus-visible,
.rl-nav-pane__more-btn:focus-visible,
.rl-nav-pane__foot-btn:focus-visible,
.rl-nav-pane__search-clear:focus-visible,
.rl-nav-doc__title:focus-visible,
.rl-nav-hit:focus-visible {
  outline: 1px solid var(--rl-accent, var(--interactive-accent));
  outline-offset: -1px;
}

.rl-nav-pane__icon-btn:disabled {
  opacity: 0.36;
  cursor: default;
}

/* ------------------------------ 检索框 ------------------------------ */

.rl-nav-pane__search {
  flex: none;
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 14px 12px 10px;
  padding: 7px 9px;
  border: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  border-radius: var(--rl-radius-m, 9px);
  background: var(--background-primary, var(--rl-bg));
  color: var(--rl-text-muted, var(--text-muted, #666666));
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}

.rl-nav-pane__search:focus-within,
.rl-nav-pane__search.is-active {
  border-color: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 62%, var(--rl-border, var(--divider-color)));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 16%, transparent);
}

.rl-nav-pane__search-icon {
  flex: none;
  color: var(--rl-text-faint, var(--text-faint, #999999));
}

.rl-nav-pane__search-input {
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--rl-text, var(--text-normal, #222222));
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  outline: none;
  -webkit-appearance: none;
  appearance: none;
}

.rl-nav-pane__search-input::placeholder {
  color: var(--rl-text-faint, var(--text-faint, #999999));
}

.rl-nav-pane__search-input::-webkit-search-cancel-button,
.rl-nav-pane__search-input::-webkit-search-decoration {
  display: none;
  -webkit-appearance: none;
}

.rl-nav-pane__search-clear {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  cursor: pointer;
}

.rl-nav-pane__search-clear:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

/* ------------------------------ 范围切换 ------------------------------ */

.rl-nav-pane__scope {
  flex: none;
  display: flex;
  gap: 2px;
  margin: 0 12px 8px;
  padding: 3px;
  border: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  border-radius: 999px;
  background: var(--rl-bg-hover, var(--background-modifier-hover));
}

.rl-nav-pane__scope-btn {
  flex: 1 1 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 0;
  padding: 4px 6px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font: inherit;
  font-size: 11px;
  line-height: 1.5;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.rl-nav-pane__scope-btn:hover {
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-nav-pane__scope-btn.is-active {
  background: var(--background-primary, var(--rl-bg));
  color: var(--rl-text, var(--text-normal, #222222));
  font-weight: 600;
  box-shadow: var(--rl-shadow, 0 1px 4px rgba(0, 0, 0, 0.14));
}

.rl-nav-pane__scope-btn.is-drag-over {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 20%, transparent);
  color: var(--rl-text, var(--text-normal, #222222));
  box-shadow: inset 0 0 0 1px var(--rl-accent, var(--interactive-accent));
}

.rl-nav-pane__scope-count {
  padding: 0 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 14%, transparent);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
}

/* ------------------------------ 区块标签 / 动作 ------------------------------ */

.rl-nav-pane__section-label {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 14px;
  margin-bottom: 6px;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 11px;
  letter-spacing: 0.03em;
}

.rl-nav-pane__section-label--tree {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
}

.rl-nav-pane__section-title {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}

.rl-nav-pane__hint {
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font-size: 9.5px;
  letter-spacing: 0;
}

.rl-nav-pane__count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 16%, transparent);
  color: var(--rl-accent, var(--interactive-accent));
  font-size: 10px;
  font-style: normal;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.rl-nav-pane__actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 1px;
}

.rl-nav-pane__text-btn {
  padding: 2px 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--rl-accent, var(--interactive-accent));
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.rl-nav-pane__text-btn:hover {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 14%, transparent);
}

.rl-nav-pane__more-btn {
  width: 100%;
  margin-top: 4px;
  padding: 7px 10px;
  border: 1px dashed var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  border-radius: var(--rl-radius-m, 8px);
  background: transparent;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.rl-nav-pane__more-btn:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

/* ------------------------------ 滚动主体 ------------------------------ */

.rl-nav-pane__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0 6px 12px;
  scrollbar-width: thin;
  scrollbar-color: var(--rl-border-strong, var(--background-modifier-border-hover, var(--divider-color))) transparent;
}

.rl-nav-pane__body.is-root-drop {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 50%, transparent);
  border-radius: var(--rl-radius-m, 8px);
}

/* ------------------------------ 检索结果 ------------------------------ */

.rl-nav-results {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 2px 2px 6px;
}

.rl-nav-hit {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: var(--rl-radius-m, 8px);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  white-space: normal;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.rl-nav-hit:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
}

.rl-nav-hit.is-kb-active {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  border-color: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 40%, transparent);
}

.rl-nav-hit.is-active {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 13%, transparent);
  border-color: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 46%, transparent);
}

.rl-nav-hit__title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.45;
  word-break: break-word;
}

.rl-nav-mark {
  padding: 0 2px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 30%, transparent);
  color: var(--rl-text, var(--text-normal, #222222));
  font-weight: 600;
}

.rl-nav-hit__path {
  display: block;
  overflow: hidden;
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font-size: 10px;
  line-height: 1.4;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rl-nav-hit__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.rl-nav-hit__tag {
  display: inline-flex;
  align-items: center;
  max-width: 132px;
  padding: 1px 6px;
  border: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 5%, transparent);
  font-size: 10px;
  line-height: 1.4;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rl-nav-hit__tag.is-hit {
  font-weight: 600;
}

/* ------------------------------ 设定集分区 ------------------------------ */

.rl-nav-doc {
  margin-bottom: 2px;
  border-radius: var(--rl-radius-m, 8px);
}

.rl-nav-doc.is-drag-over > .rl-nav-doc__head {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 16%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 55%, transparent);
}

.rl-nav-doc__head {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  padding: 2px 4px 2px 2px;
  border-radius: var(--rl-radius-s, 6px);
  background: var(--rl-bg-secondary, var(--background-secondary, var(--background-primary)));
}

.rl-nav-doc__fold,
.rl-nav-doc .rl-nav-node__fold {
  flex: none;
  display: grid;
  place-items: center;
  width: 16px;
  min-width: 16px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font: inherit;
  cursor: pointer;
}

.rl-nav-doc__fold:hover,
.rl-nav-doc .rl-nav-node__fold:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-nav-doc__fold svg {
  transform: rotate(90deg);
  transition: transform 140ms ease;
}

.rl-nav-doc__fold.is-folded svg {
  transform: none;
}

.rl-nav-doc__title {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 26px;
  padding: 3px 4px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--rl-text, var(--text-normal, #222222));
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.rl-nav-doc__title:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
}

.rl-nav-doc__title.is-active {
  color: var(--rl-accent, var(--interactive-accent));
}

.rl-nav-doc__title svg {
  flex: none;
  color: var(--rl-text-muted, var(--text-muted, #666666));
}

.rl-nav-doc.is-current .rl-nav-doc__title svg {
  color: var(--rl-accent, var(--interactive-accent));
}

.rl-nav-doc__title-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rl-nav-doc__count {
  flex: none;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.rl-nav-doc__body {
  padding-bottom: 4px;
}

.rl-nav-doc__caption {
  padding: 10px 8px 3px;
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font-size: 10px;
  letter-spacing: 0.04em;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rl-nav-tree {
  min-width: 0;
  padding: 1px 0 4px;
}

/* ------------------------------ hoist（聚焦 / 下钻） ------------------------------ */

.rl-nav-hoist {
  position: sticky;
  top: 0;
  z-index: 3;
  margin: 2px 2px 6px;
  padding: 6px 7px;
  border: 1px solid color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 30%, var(--rl-border, var(--divider-color)));
  border-radius: var(--rl-radius-m, 9px);
  background: color-mix(in srgb, var(--rl-bg-secondary, var(--background-secondary)) 88%, transparent);
  backdrop-filter: blur(10px);
  box-shadow: var(--rl-shadow, 0 2px 8px rgba(0, 0, 0, 0.12));
}

.rl-nav-hoist__top {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  margin-bottom: 4px;
}

.rl-nav-hoist__icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  cursor: pointer;
}

.rl-nav-hoist__icon:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-nav-hoist__crumbs {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow-x: auto;
  white-space: nowrap;
  scrollbar-width: none;
}

.rl-nav-hoist__crumbs::-webkit-scrollbar {
  display: none;
}

.rl-nav-hoist__crumb {
  flex: none;
  max-width: 92px;
  padding: 1px 4px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font: inherit;
  font-size: 10px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  cursor: pointer;
}

.rl-nav-hoist__crumb:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-nav-hoist__sep {
  flex: none;
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font-size: 10px;
  opacity: 0.6;
}

.rl-nav-hoist__current {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 4px 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--rl-accent, var(--interactive-accent));
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.rl-nav-hoist__current:hover {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 12%, transparent);
}

.rl-nav-hoist__current.is-drag-over {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 20%, transparent);
  box-shadow: inset 0 0 0 1px var(--rl-accent, var(--interactive-accent));
}

.rl-nav-hoist__current-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rl-nav-hoist__current small {
  flex: none;
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font-size: 10px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

/* ------------------------------ 空状态 ------------------------------ */

.rl-nav-empty {
  margin: 0;
  padding: 12px 10px;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 11px;
  line-height: 1.7;
}

.rl-nav-empty--search,
.rl-nav-empty--docs {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 16px 10px;
}

.rl-nav-empty p {
  margin: 0;
}

.rl-nav-empty--doc {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 4px 8px 8px 24px;
}

/* ------------------------------ 页脚 ------------------------------ */

.rl-nav-pane__foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 14px;
  border-top: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font-size: 10px;
  white-space: nowrap;
}

.rl-nav-pane__foot-stat {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rl-nav-pane__foot-btn {
  flex: none;
  padding: 2px 5px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--rl-accent, var(--interactive-accent));
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.rl-nav-pane__foot-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 14%, transparent);
}

.rl-nav-pane__foot-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

/* ------------------------------ 内置降级右键菜单 ------------------------------ */

.rl-nav-menu__body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 6px;
  border: 1px solid var(--rl-border-strong, var(--background-modifier-border-hover, var(--divider-color)));
  border-radius: var(--rl-radius-m, 9px);
  background: var(--rl-bg, var(--background-primary));
  color: var(--rl-text, var(--text-normal, #222222));
  box-shadow: var(--rl-shadow-l, 0 12px 32px rgba(0, 0, 0, 0.25));
  font-family: var(--rl-font, var(--font-text, system-ui, sans-serif));
  font-size: 12px;
}

.rl-nav-menu__title {
  display: block;
  padding: 6px 8px 7px;
  overflow: hidden;
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rl-nav-menu__item {
  display: block;
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--rl-text, var(--text-normal, #222222));
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.rl-nav-menu__item:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
}

.rl-nav-menu__item.is-danger {
  color: var(--text-error, #c0392b);
}

.rl-nav-menu__sep {
  height: 1px;
  margin: 4px 2px;
  background: var(--rl-border, var(--divider-color, var(--background-modifier-border)));
}

.rl-nav-menu__note {
  margin: 0;
  padding: 4px 8px 6px;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 11px;
  line-height: 1.65;
}

@media (prefers-reduced-motion: reduce) {
  .rl-nav-pane__icon-btn,
  .rl-nav-pane__search,
  .rl-nav-pane__scope-btn,
  .rl-nav-doc__fold svg,
  .rl-nav-hit {
    transition: none;
  }
}
</style>
