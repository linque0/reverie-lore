<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 节点大纲视图（WriteView，零 props 容器）。
 *
 * 读 `state.activeDocPath / activeDoc / activeIndex / foldedUids / searchResult / revealTick / ui.positions`：
 * - 行模型：`flattenVisibleRows`（折叠子树不渲染，支撑 1000+ 节点）；搜索时改用 `searchResult.keepIds[docPath]`
 *   过滤「命中 + 祖先」并自动展开命中路径（不改写 `ui.folded`）；
 * - 可变高度行窗口：按实际行高和视口范围渲染，保留输入、拖动与跳转载体；
 * - 搜索高亮：Chromium 用 CSS Custom Highlight API（`::highlight(rl-search)`），移动端降级由 WriteRow/InlineRichText
 *   的 `<mark class="rl-search-mark">` 完成；筛选栏显示「命中 N / 总数」与清除；
 * - 定位：`watch(state.revealTick)` / `writeRevealRequest` → 展开祖先、清理遮挡的搜索筛选、挂载目标行、
 *   在大纲内居中并闪烁 `.is-reveal-flash`；
 * - 拖入图片：`.rl-write__scroll` 捕获 `dragover/drop` → `importLoreImageFiles`（`store.importImage`）；
 * - 底部路径与快捷键统一由 LoreShell 展示。
 * - 挂载 `LinkPicker`（零 props 容器，读 `state.overlays`；与外壳同时挂载时由共享归属去重）。
 */
import { WORKBENCH } from './workbench'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { flattenAllRows, flattenVisibleRows, type LoreFlatRow } from '../core/tree'
import { useLoreStore } from './lore-context'
import { isRevealPending, markRevealConsumed } from './common/reveal-consume'
import { useOutlineWindow } from './common/outline-window'
import { useOutlineSelection } from './common/outline-selection'
import MenuSurface from './components/MenuSurface.vue'
import { revealOutlineRow } from './common/reveal-row'
import WriteToolbar from './WriteToolbar.vue'
import WriteRow from './WriteRow.vue'
import LinkPicker from './LinkPicker.vue'
import {
  cancelLoreDrag,
  refreshDragRows,
  flushAllLoreEditors,
  importLoreImageFiles,
  loreEditorState,
  refreshLoreEditorState,
  loreCaretOffset,
  setLoreCaret,
  revealAndFocusLoreRow,
  unfoldLoreAncestors,
  writeDom,
  writeDragState,
  writeRevealRequest,
} from './InlineRichText.vue'

const store = useLoreStore()
const host = inject(WORKBENCH)!
const branch = host.branch

const rootEl = ref<HTMLElement | null>(null)
const scrollEl = ref<HTMLElement | null>(null)
const flashUid = ref<string | null>(null)
let flashTimer: ReturnType<typeof setTimeout> | null = null
let scrollSaveTimer: ReturnType<typeof setTimeout> | null = null

/* ------------------------------ 派生数据 ------------------------------ */

const docPath = computed<string | null>(() => store.state.activeDocPath)
const doc = computed(() => store.state.activeDoc)
const index = computed(() => store.state.activeIndex)
const tokens = computed<string[]>(() => (store.state.searchResult?.tokens ?? []).filter(Boolean))
const isSearching = computed<boolean>(() => tokens.value.length > 0)
const docHitIds = computed<Set<string>>(() => {
  const dp = docPath.value
  return dp ? store.state.searchResult.hitIds[dp] ?? new Set<string>() : new Set<string>()
})
const docKeepIds = computed<Set<string>>(() => {
  const dp = docPath.value
  return dp ? store.state.searchResult.keepIds[dp] ?? new Set<string>() : new Set<string>()
})
const totalCount = computed<number>(() => index.value?.live.length ?? 0)
const hitCount = computed<number>(() => docHitIds.value.size)
const editingUid = ref('')
const editingNote = ref(false)
function trackEditor() {
  const scroll = scrollEl.value
  const field = scroll?.ownerDocument.activeElement
  const row = field && scroll?.contains(field) && field.matches('.rl-row__text, .rl-annotation textarea')
    ? field.closest<HTMLElement>('.rl-row') : null
  editingUid.value = row?.dataset.uid ?? ''
  editingNote.value = !!row && field?.tagName === 'TEXTAREA'
  windowed.focusChanged()
}
function leaveEditor() { void nextTick(trackEditor) }

const visibleRows = computed<LoreFlatRow[]>(() => {
  const idx = index.value
  const dp = docPath.value
  if (!idx || !dp) return []
  if (isSearching.value) {
    const keep = new Set(store.state.searchResult.keepIds[dp])
    // 输入过程中即使不再命中，也保留当前编辑行及其路径，失焦后再应用筛选。
    let editing = idx.byId.get(editingUid.value)
    while (editing && !keep.has(editing.uid)) {
      keep.add(editing.uid)
      editing = editing.parentId ? idx.byId.get(editing.parentId) : undefined
    }
    return flattenAllRows(idx).filter(row => keep.has(row.node.uid))
      .map((row, index) => ({ ...row, index }))
  }
  const folded = host.outlineFolds(dp)
  const root = branch.value?.path === dp ? idx.byId.get(branch.value.uid) : null
  if (root) return flattenVisibleRows(idx, [root.uid], folded).map(row => ({ ...row, depth: row.depth - root.depth }))
  return flattenVisibleRows(
    idx,
    idx.roots.map((root) => root.uid),
    folded
  )
})

const { pins, dragging, count, clear, menu: selectionMenu, onPointerDown, onContextMenu, copyFromMenu } =
  useOutlineSelection(scrollEl, visibleRows)
const windowed = useOutlineWindow(scrollEl, visibleRows, () => writeDragState.sourceUid, refreshDragRows, pins)
const { list, rendered, vMeasure, paneWidth, textWidth, ensure: ensureRowRendered } = windowed
// 只有行容器宽度改变时，滚动区自身不会触发 ResizeObserver。
watch(host.outlineLayout, windowed.refreshWidth, { flush: 'post' })

// 历史快照还原的是节点，浏览器光标必须等目标行重新挂载后再恢复。
watch(() => store.state.historyTick, async () => {
  const uid = store.state.activeUid
  const dp = docPath.value
  const root = rootEl.value
  if (!root || !dp || store.state.view !== 'write') return
  const active = root.ownerDocument.activeElement
  if (active !== root.ownerDocument.body && !root.contains(active)) return
  if (uid && editingUid.value === uid && editingNote.value) return
  clear()
  if (!uid || store.getNode(dp, uid)?.blockType === 'image') {
    root.focus({ preventScroll: true })
    return
  }
  revealPath(dp, uid)
  if (isSearching.value && !docKeepIds.value.has(uid)) store.clearSearch()
  await nextTick()
  if (!ensureRowRendered(uid)) return
  await nextTick()
  if (!root.isConnected || dp !== docPath.value || uid !== store.state.activeUid) return
  const target = root.querySelector<HTMLElement>('.rl-row[data-uid="' + CSS.escape(uid) + '"] .rl-row__text')
  if (!target) return
  if (target !== root.ownerDocument.activeElement) {
    setLoreCaret(target, host.carets.get(host.caretKey(dp, uid)) ?? 'end')
  }
  target.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })

function onHistoryKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey ||
      (e.target as Element).closest('input, textarea, [contenteditable="true"]')) return
  const key = e.key.toLowerCase()
  if (!docPath.value || (key !== 'z' && key !== 'y')) return
  e.preventDefault()
  e.stopPropagation()
  if (key === 'y' || e.shiftKey) void store.redo(docPath.value)
  else void store.undo(docPath.value)
}

const emptyKind = computed<'no-doc' | 'no-rows' | 'no-hit' | null>(() => {
  if (!docPath.value || !doc.value) return 'no-doc'
  if (visibleRows.value.length > 0) return null
  if (isSearching.value) return 'no-hit'
  return totalCount.value === 0 ? 'no-rows' : null
})

/* ------------------------------ 滚动与位置记忆 ------------------------------ */

function onScroll(): void {
  const el = scrollEl.value
  if (!el?.isConnected || !el.clientHeight) return
  windowed.onScroll()
  host.scrollTop = el.scrollTop
  if (writeDragState.active || branch.value || isSearching.value) return
  if (scrollSaveTimer) clearTimeout(scrollSaveTimer)
  scrollSaveTimer = setTimeout(savePendingScroll, 180)
}

// Obsidian 切换标签或重载时可能先移除 DOM，再卸载 Vue。此时读取 scrollTop 会得到 0。
function savePendingScroll(): void {
  scrollSaveTimer = null
  const dp = docPath.value
  if (!dp || branch.value || isSearching.value) return
  if (store.state.ui.positions[dp]?.scrollTop !== host.scrollTop) {
    store.setScrollPosition(dp, windowed.position(host.scrollTop))
  }
}

/* ------------------------------ 定位 / 闪烁 ------------------------------ */

let cancelRevealFrame: () => void = () => {}

function scrollToRow(uid: string): void {
  cancelRevealFrame()
  const container = scrollEl.value
  if (!container) return
  const row = container.querySelector<HTMLElement>(`.rl-row[data-uid="${CSS.escape(uid)}"]`)
  if (!row) return
  cancelRevealFrame = revealOutlineRow(container, row, () => writeDragState.active)
  flashUid.value = uid
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    if (flashUid.value === uid) flashUid.value = null
  }, 1500)
}

function revealPath(dp: string, uid: string) {
  const root = branch.value?.path === dp ? branch.value.uid : undefined
  if (root && uid !== root) host.branchCollapsed.value = false
  unfoldLoreAncestors(store, dp, uid, false, root)
}

function handleReveal(uid: string): void {
  cancelRevealFrame()
  const dp = docPath.value
  const idx = index.value
  if (!dp || !idx || !uid) return
  if (idx.byId.has(uid)) {
    revealPath(dp, uid)
    if (isSearching.value && !docKeepIds.value.has(uid)) store.clearSearch()
  }
  if (!ensureRowRendered(uid)) {
    void nextTick(() => {
      if (ensureRowRendered(uid)) scrollToRow(uid)
    })
    return
  }
  void nextTick(() => scrollToRow(uid))
}

watch(
  () => store.state.revealTick,
  () => {
    // 仅当前视图确实是大纲时消费：切走视图时旧面板可能在本 microtask 内尚未卸载，
    // 不得抢先把属于新视图的 reveal 请求消费掉。
    if (store.state.view !== 'write') return
    markRevealConsumed(store)
    const uid = store.state.activeUid
    if (uid) handleReveal(uid)
  }
)

watch(
  () => writeRevealRequest.nonce,
  () => {
    const uid = writeRevealRequest.uid
    const dp = docPath.value
    const idx = index.value
    if (!uid || !dp || !idx) return
    if (idx.byId.has(uid)) {
      revealPath(dp, uid)
      if (isSearching.value && !docKeepIds.value.has(uid)) store.clearSearch()
    }
    ensureRowRendered(uid)
  },
  { flush: 'sync' }
)

/* ------------------------------ 搜索高亮（CSS.highlights） ------------------------------ */

interface HighlightRegistryLike {
  set: (name: string, highlight: unknown) => void
  delete: (name: string) => void
}
interface HighlightCtorLike {
  new (...ranges: Range[]): unknown
}

function highlightApi(): { registry: HighlightRegistryLike; ctor: HighlightCtorLike } | null {
  const g = globalThis as unknown as {
    CSS?: { highlights?: HighlightRegistryLike }
    Highlight?: HighlightCtorLike
  }
  if (!g.CSS?.highlights || typeof g.Highlight !== 'function') return null
  return { registry: g.CSS.highlights, ctor: g.Highlight }
}

function clearCssHighlights(): void {
  const api = highlightApi()
  if (!api) return
  try {
    api.registry.delete('rl-search')
  } catch {
    /* ignore */
  }
}

function syncCssHighlights(): void {
  const api = highlightApi()
  if (!api) return
  const container = scrollEl.value
  const queryTokens = tokens.value
  if (!container || !queryTokens.length) {
    clearCssHighlights()
    return
  }
  const ranges: Range[] = []
  const textEls = container.querySelectorAll<HTMLElement>('.rl-row.is-search-hit .rl-row__text')
  for (const el of Array.from(textEls)) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node) {
      const text = node as Text
      const parent = text.parentElement
      if (parent && parent.tagName !== 'MARK' && !parent.closest('[contenteditable="false"]')) {
        const low = (text.data || '').toLowerCase()
        if (low) {
          for (const token of queryTokens) {
            if (!token) continue
            let from = 0
            while (from < low.length) {
              const idx = low.indexOf(token, from)
              if (idx < 0) break
              try {
                const range = document.createRange()
                range.setStart(text, idx)
                range.setEnd(text, idx + token.length)
                ranges.push(range)
              } catch {
                /* ignore */
              }
              from = idx + token.length
            }
          }
        }
      }
      node = walker.nextNode()
    }
  }
  try {
    if (ranges.length) api.registry.set('rl-search', new api.ctor(...ranges))
    else api.registry.delete('rl-search')
  } catch {
    /* ignore */
  }
}

watch(
  [rendered, tokens],
  () => {
    void nextTick(syncCssHighlights)
  },
  { flush: 'post' }
)

/* ------------------------------ 文档切换 / 滚动恢复 ------------------------------ */

watch(
  docPath,
  (next, prev) => {
    if (next === prev) return
    cancelRevealFrame()
    if (scrollSaveTimer) {
      clearTimeout(scrollSaveTimer)
      scrollSaveTimer = null
    }
    if (prev && scrollEl.value && !branch.value && !isSearching.value && store.state.ui.positions[prev]?.scrollTop !== scrollEl.value.scrollTop) {
      store.setScrollPosition(prev, windowed.position(scrollEl.value.scrollTop))
    }
    writeDom.docPath = next
    flashUid.value = null
    clearCssHighlights()
    void nextTick(() => {
      const dp = docPath.value
      if (!dp || !scrollEl.value) return
      const saved = store.state.ui.positions[dp]
      if (!isRevealPending(store)) windowed.restore(saved?.scrollTop ?? 0, saved)
      void nextTick(syncCssHighlights)
    })
  },
  { flush: 'sync' }
)

watch(isSearching, () => {
  void nextTick(() => {
    if (isSearching.value) windowed.restore(0)
    else if (docPath.value) {
      const saved = store.state.ui.positions[docPath.value]
      windowed.restore(saved?.scrollTop ?? 0, saved)
    }
    syncCssHighlights()
  })
})

/* ------------------------------ 空状态操作 ------------------------------ */

function createFirstNode(): void {
  const dp = docPath.value
  if (!dp) return
  if (!flushAllLoreEditors()) return
  const uid = store.addRoot(dp, '')
  if (uid) void revealAndFocusLoreRow(uid, 'start')
}

/* ------------------------------ 拖入图片 ------------------------------ */

function onDragOver(event: DragEvent): void {
  const types = event.dataTransfer?.types
  if (!types) return
  let hasFiles = false
  for (const type of Array.from(types)) {
    if (type === 'Files') {
      hasFiles = true
      break
    }
  }
  if (!hasFiles) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

async function onDrop(event: DragEvent): Promise<void> {
  const dataTransfer = event.dataTransfer
  if (!dataTransfer) return
  const files: File[] = []
  for (const file of Array.from(dataTransfer.files ?? [])) {
    if (file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(file.name)) {
      files.push(file)
    }
  }
  if (!files.length) return
  event.preventDefault()
  event.stopPropagation()
  const dp = docPath.value
  if (!dp) return
  const targetEl = (event.target as HTMLElement | null)?.closest?.('.rl-row[data-uid]') as
    | HTMLElement
    | null
  let targetUid = targetEl?.dataset.uid ?? null
  if (!targetUid) {
    const active = store.state.activeUid
    targetUid = active && store.getNode(dp, active) ? active : null
  }
  await importLoreImageFiles(files, dp, store, targetUid)
}

/* ------------------------------ 生命周期 ------------------------------ */

function onSelectionChange(): void {
  refreshLoreEditorState()
  const field = document.activeElement as HTMLElement | null
  const row = field?.closest<HTMLElement>('.rl-row')
  const selection = document.getSelection()
  if (field?.matches('.rl-row__text') && row?.dataset.uid && row.dataset.docPath && rootEl.value?.contains(row)
      && selection?.isCollapsed && field.contains(selection.anchorNode)) {
    host.carets.set(host.caretKey(row.dataset.docPath, row.dataset.uid), loreCaretOffset(field))
  }
}

async function restoreReading(top?: number, offset?: number | null) {
  const el = scrollEl.value
  const dp = docPath.value
  const uid = store.state.activeUid
  if (!el || !dp) return
  if (top !== undefined) {
    windowed.restore(top)
  }
  if (!uid) return
  const caret = offset === undefined ? host.carets.get(host.caretKey(dp, uid)) : offset
  if (caret == null || !ensureRowRendered(uid)) return
  await nextTick()
  if (!el.isConnected || store.state.activeUid !== uid || dp !== docPath.value) return
  const field = el.querySelector<HTMLElement>(`.rl-row[data-uid="${CSS.escape(uid)}"] .rl-row__text`)
  if (!field || (document.activeElement !== document.body && !rootEl.value?.closest('.rl-shell')?.contains(document.activeElement))) return
  setLoreCaret(field, caret)
  if (top !== undefined) el.scrollTop = top
  else field.scrollIntoView({ block: 'nearest' })
}

watch(branch, () => {
  cancelRevealFrame()
  if (scrollSaveTimer) clearTimeout(scrollSaveTimer)
  scrollSaveTimer = null
  if (!host.resume.value && scrollEl.value) windowed.restore(0)
})
watch(host.resume, point => {
  if (!point) return
  host.resume.value = null
  void nextTick(() => restoreReading(point.top, point.caret))
})

onMounted(() => {
  writeDom.container = rootEl.value
  writeDom.scroller = scrollEl.value
  writeDom.neighbor = windowed.neighbor
  writeDom.docPath = docPath.value
  document.addEventListener('selectionchange', onSelectionChange)
  // 跨视图切换时 selectNode/openLocation/goBack 会先改 view 再递增 revealTick，本面板是重新挂载的：
  // 普通 watch 不会触发，需在挂载时消费待处理的 reveal 请求（滚动到 activeUid 并闪烁），
  // 且不能再用旧的 positions.scrollTop 覆盖。
  const hadPendingReveal = store.state.view === 'write' && isRevealPending(store)
  const revealUid = hadPendingReveal ? store.state.activeUid : null
  if (hadPendingReveal) markRevealConsumed(store)
  const dp = docPath.value
  if (!revealUid && dp && scrollEl.value && !branch.value) {
    const saved = store.state.ui.positions[dp]
    if (saved) windowed.restore(saved.scrollTop, saved)
  }
  if (revealUid) {
    void nextTick(() => handleReveal(revealUid))
  } else {
    const point = host.resume.value
    host.resume.value = null
    void nextTick(() => restoreReading(point?.top, point?.caret))
  }
  refreshLoreEditorState()
  void nextTick(syncCssHighlights)
})

onBeforeUnmount(() => {
  cancelRevealFrame()
  document.removeEventListener('selectionchange', onSelectionChange)
  if (flashTimer) clearTimeout(flashTimer)
  if (scrollSaveTimer) {
    clearTimeout(scrollSaveTimer)
    savePendingScroll()
  }
  cancelLoreDrag()
  clearCssHighlights()
  try {
    flushAllLoreEditors()
  } catch {
    /* ignore */
  }
  if (writeDom.container === rootEl.value) {
    writeDom.container = null
    writeDom.scroller = null
    writeDom.neighbor = null
  }
})
</script>

<template>
  <section ref="rootEl" class="rl-write" v-label="'节点大纲'" tabindex="-1" @keydown="onHistoryKey"
    :class="{ 'rl-write-compact': paneWidth > 0 && paneWidth <= 810, 'rl-write-slim': paneWidth > 0 && paneWidth <= 700,
      'rl-outline-compact': textWidth > 0 && textWidth <= 640, 'rl-outline-slim': textWidth > 0 && textWidth <= 400 }"
    :style="textWidth ? { '--rl-indent-limit': textWidth * 0.32 + 'px' } : undefined">
    <WriteToolbar :editing-note="editingNote" :cross-selection="!!pins.length" />
    <div v-if="count" class="rl-selection-tools" @mousedown.prevent role="group" v-label="'跨节点选区'">
      <span>已选 {{ count }} 行</span>
      <button type="button" @click="copyFromMenu">复制</button>
      <button type="button" @click="clear">取消</button>
    </div>

    <div
      ref="scrollEl"
      class="rl-write__scroll"
      :class="{ 'is-dragging-list': writeDragState.dragging, 'is-cross-selecting': pins.length, 'is-dragging-text': dragging }"
      @scroll.passive="onScroll"
      @focusin="trackEditor"
      @focusout="leaveEditor"
      @wheel.passive="cancelRevealFrame()"
      @pointerdown="cancelRevealFrame(); if (!loreEditorState.composing) onPointerDown($event)"
      @contextmenu.capture="onContextMenu"
      @dragover="onDragOver"
      @drop="onDrop"
    >
      <div class="rl-write__inner" :class="{ 'is-left': host.outlineLayout.value === 'left' }">
        <div v-if="isSearching && docPath" class="rl-write__filter" role="status">
          <span class="rl-write__filter-text">
            筛选「{{ store.state.searchQuery }}」 · 命中 {{ hitCount }} / {{ totalCount }} 条目
          </span>
          <button type="button" class="rl-write__filter-clear" @click="store.clearSearch()">清除筛选</button>
        </div>

        <div v-if="visibleRows.length" ref="list" class="rl-write__list" role="tree" v-label="'节点大纲列表'">
          <div
            v-for="{ row, gap } in rendered.items"
            :key="row.node.docPath + '#' + row.node.uid"
            v-measure
            class="rl-window-row"
            role="presentation"
            :data-measure-uid="row.node.uid"
            :style="gap ? { marginTop: gap + 'px' } : undefined"
          >
            <WriteRow
              :doc-path="docPath ?? ''"
              :node="row.node"
              :depth="row.depth"
              :has-children="row.hasChildren"
              :row-index="row.index"
              :class="flashUid === row.node.uid ? 'is-reveal-flash' : ''"
            />
          </div>
          <div v-if="rendered.tail" aria-hidden="true" :style="{ flex: '0 0 ' + rendered.tail + 'px' }" />
        </div>

        <div
          v-if="writeDragState.dragging && writeDragState.mode === 'root'"
          class="rl-write__drop-end"
          aria-hidden="true"
        >
          <span>移到文档末尾</span>
        </div>

        <!-- 空状态 / 空结果状态 -->
        <div v-if="emptyKind" class="rl-write__empty">
          <template v-if="emptyKind === 'no-doc'">
            <p class="rl-write__empty-title">未打开设定集</p>
            <p class="rl-write__empty-hint">请在左侧「世界设定」目录中选择一篇设定集，或新建一篇设定集。</p>
          </template>
          <template v-else-if="emptyKind === 'no-hit'">
            <p class="rl-write__empty-title">没有匹配条目</p>
            <p class="rl-write__empty-hint">
              当前筛选「{{ store.state.searchQuery }}」在本设定集中没有命中；可清除筛选查看全部节点。
            </p>
            <button type="button" class="rl-btn rl-write__empty-btn" @click="store.clearSearch()">
              清除筛选
            </button>
          </template>
          <template v-else>
            <p class="rl-write__empty-title">暂无设定节点</p>
            <p class="rl-write__empty-hint">新建第一个节点开始书写；Enter 新建同级，Tab 降级，圆点拖动可重排或重挂。</p>
            <button type="button" class="rl-btn rl-write__empty-btn" @click="createFirstNode">
              新建节点
            </button>
          </template>
        </div>
      </div>
    </div>

    <MenuSurface v-if="selectionMenu" :x="selectionMenu.x" :y="selectionMenu.y" label="跨行选区"
      :items="[{ id: 'copy-selection', label: '复制选中文字', icon: 'copy', run: copyFromMenu }]"
      @execute="copyFromMenu" @close="selectionMenu = null" />
    <LinkPicker />
  </section>
</template>

<style scoped>
.rl-write {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--rl-bg);
  color: var(--rl-text);
  font-family: var(--rl-font);
}

.rl-write__scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-anchor: none;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  padding: 14px 6px 36px;
  font-size: var(--rl-font-size);
  scrollbar-gutter: stable;
}

.rl-write__scroll.is-dragging-list {
  user-select: none;
  cursor: grabbing;
}

.rl-write__scroll.is-cross-selecting :deep(.rl-row) { user-select: none }
.rl-write__scroll.is-cross-selecting :deep(.rl-row__text .rl-link) { user-select: text }
.rl-write__scroll.is-dragging-text { cursor: text }
.rl-selection-tools {
  position: absolute;
  z-index: 6;
  right: 18px;
  bottom: 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 7px 4px 12px;
  background: var(--rl-bg);
  border: 1px solid var(--rl-border);
  border-radius: 8px;
  box-shadow: 0 3px 14px rgb(0 0 0 / 10%);
  font-size: var(--rl-fs-xs);
  user-select: none;
}
.rl-selection-tools button { height: 26px; padding-inline: 8px; font-size: inherit; cursor: pointer; border: none; border-radius: 5px; background: transparent; box-shadow: none }
.rl-selection-tools button:hover { background: var(--rl-bg-hover) }
.rl-selection-tools button:first-of-type { color: var(--rl-accent) }
/* textarea 的选区独立于文档，跨行拖选时使用同尺寸的批注文本参与选区。 */
.rl-write__scroll.is-cross-selecting :deep(.rl-annotation__mirror) {
  visibility: visible;
  color: var(--rl-text-muted);
  user-select: text;
}
.rl-write__scroll.is-cross-selecting :deep(.rl-annotation textarea) { opacity: 0 }
.rl-write__scroll.is-dragging-text :deep(.rl-annotation textarea) { pointer-events: none }
.rl-write__scroll.is-dragging-text :deep(.rl-annotation__mirror) { pointer-events: auto }

.rl-write__inner {
  width: 100%;
  max-width: var(--rl-line-width, 940px);
  margin-inline: auto;
  padding-inline: min(2%, 26px);
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.rl-write__inner.is-left {
  max-width: none;
  margin-inline: 0;
  padding-inline: min(1.5%, 12px);
}

/* 包含标题外边距，让 ResizeObserver 取得每一行实际占据的高度。 */
.rl-window-row { display: flow-root; flex: none; min-width: 0 }

.rl-write__list {
  display: flex;
  flex-direction: column;
  gap: 0;
}

.rl-write__list :deep(.rl-row.is-reveal-flash) {
  animation: rl-reveal-flash 1.5s ease;
}

@keyframes rl-reveal-flash {
  0% {
    background: color-mix(in srgb, var(--rl-accent) 30%, transparent);
  }
  60% {
    background: color-mix(in srgb, var(--rl-accent) 18%, transparent);
  }
  100% {
    background: transparent;
  }
}

.rl-write__filter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 2px 10px 6px;
  padding: 5px 10px;
  border: 1px solid color-mix(in srgb, var(--rl-accent) 30%, var(--rl-border));
  border-radius: var(--rl-radius-m);
  background: color-mix(in srgb, var(--rl-accent) 8%, transparent);
  color: var(--rl-text);
  font-size: 0.8rem;
}

.rl-write__filter-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rl-write__filter-clear {
  flex: 0 0 auto;
  padding: 2px 9px;
  border: 1px solid var(--rl-border-strong);
  border-radius: 999px;
  background: var(--rl-bg);
  color: var(--rl-text);
  font-size: 0.74rem;
  cursor: pointer;
}

.rl-write__filter-clear:hover {
  background: var(--rl-bg-hover);
}

.rl-write__drop-end {
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 4px 12px 6px;
  height: 26px;
  border: 1.5px dashed var(--rl-accent);
  border-radius: var(--rl-radius-s);
  color: var(--rl-accent);
  background: color-mix(in srgb, var(--rl-accent) 8%, transparent);
  font-size: 0.76rem;
  pointer-events: none;
}

.rl-write__empty {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 24px;
  text-align: center;
}

.rl-write__empty-title {
  margin: 0;
  color: var(--rl-text);
  font-size: 1rem;
  font-weight: 600;
}

.rl-write__empty-hint {
  margin: 0;
  max-width: 34em;
  color: var(--rl-text-muted);
  font-size: 0.84rem;
  line-height: 1.65;
}

.rl-write__empty-btn {
  margin-top: 4px;
  padding: 5px 14px;
  border: 1px solid var(--rl-accent);
  border-radius: var(--rl-radius-m);
  background: var(--rl-accent);
  color: var(--rl-on-accent);
  font-size: 0.82rem;
  cursor: pointer;
}

.rl-write__empty-btn:hover {
  background: var(--rl-accent-hover);
}

/* CSS Custom Highlight API（Chromium / Obsidian 桌面；不支持时由组件内 <mark> 降级） */
:global(.rl-write) ::highlight(rl-search) {
  background-color: color-mix(in srgb, var(--color-yellow, #f2c94c) 68%, transparent);
  color: inherit;
}
</style>
