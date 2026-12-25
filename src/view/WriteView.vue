<script setup lang="ts">
/**
 * 节点大纲视图（WriteView，零 props 容器）。
 *
 * 读 `state.activeDocPath / activeDoc / activeIndex / foldedUids / searchResult / revealTick / ui.positions`：
 * - 行模型：`flattenVisibleRows`（折叠子树不渲染，支撑 1000+ 节点）；搜索时改用 `searchResult.keepIds[docPath]`
 *   过滤「命中 + 祖先」并自动展开命中路径（不改写 `ui.folded`）；
 * - 渐进渲染：先渲染 200 行，接近底部自动追加（或点「显示更多」）；行本身再加 `content-visibility: auto`；
 * - 搜索高亮：Chromium 用 CSS Custom Highlight API（`::highlight(rl-search)`），移动端降级由 WriteRow/InlineRichText
 *   的 `<mark class="rl-search-mark">` 完成；筛选栏显示「命中 N / 总数」与清除；
 * - 定位：`watch(state.revealTick)` / `writeRevealRequest` → 展开祖先、清理遮挡的搜索筛选、扩大渲染窗口、
 *   `scrollIntoView({ block:'center' })` 并闪烁 `.is-reveal-flash`；
 * - 拖入图片：`.rl-write__scroll` 捕获 `dragover/drop` → `importLoreImageFiles`（`store.importImage`）；
 * - 底部：当前层级路径（文档标题 › 根 › … › 当前节点）+ 快捷键提示；空状态 / 空结果状态；
 * - 挂载 `LinkPicker` 与 `ContextMenu`（零 props 容器，读 `state.overlays`；与外壳同时挂载时由共享归属去重）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { flattenAllRows, flattenVisibleRows, type LoreFlatRow } from '../core/tree'
import { useLoreStore } from './lore-context'
import { isRevealPending, markRevealConsumed } from './common/reveal-consume'
import WriteToolbar from './WriteToolbar.vue'
import WriteRow from './WriteRow.vue'
import LinkPicker from './LinkPicker.vue'
import ContextMenu from './ContextMenu.vue'
import {
  cancelLoreDrag,
  flushAllLoreEditors,
  importLoreImageFiles,
  refreshLoreEditorState,
  revealAndFocusLoreRow,
  unfoldLoreAncestors,
  writeDom,
  writeDragState,
  writeRevealRequest,
} from './InlineRichText.vue'

const store = useLoreStore()

const ROW_CHUNK = 200
const rootEl = ref<HTMLElement | null>(null)
const scrollEl = ref<HTMLElement | null>(null)
const renderLimit = ref<number>(ROW_CHUNK)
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

const visibleRows = computed<LoreFlatRow[]>(() => {
  const idx = index.value
  const dp = docPath.value
  if (!idx || !dp) return []
  if (isSearching.value) {
    const keep = store.state.searchResult.keepIds[dp]
    if (!keep || keep.size === 0) return []
    return flattenAllRows(idx).filter((row) => keep.has(row.node.uid))
  }
  const folded = store.state.foldedUids
  return flattenVisibleRows(
    idx,
    idx.roots.map((root) => root.uid),
    folded
  )
})

const renderedRows = computed<LoreFlatRow[]>(() => visibleRows.value.slice(0, renderLimit.value))
const hasMoreRows = computed<boolean>(() => visibleRows.value.length > renderedRows.value.length)

const emptyKind = computed<'no-doc' | 'no-rows' | 'no-hit' | null>(() => {
  if (!docPath.value || !doc.value) return 'no-doc'
  if (visibleRows.value.length > 0) return null
  if (isSearching.value) return 'no-hit'
  return totalCount.value === 0 ? 'no-rows' : null
})

const pathText = computed<string>(() => {
  const d = doc.value
  if (!d) return '未选择条目'
  const segs = store.state.activePath
    .map((node) => {
      const text = String(node.text || node.markdown || '').trim()
      if (text) return text
      return (node.images?.length ?? 0) > 0 ? '（图片）' : '（空节点）'
    })
    .filter(Boolean)
  const title = String(d.title || d.basename || '').trim()
  const parts = title && segs[0] !== title ? [title, ...segs] : segs
  return parts.join(' › ') || title || '未选择条目'
})

/* ------------------------------ 渐进渲染与滚动 ------------------------------ */

let filling = false
function fillViewport(): void {
  if (filling) return
  const el = scrollEl.value
  if (!el || !hasMoreRows.value) return
  if (el.scrollHeight <= el.clientHeight + 4) {
    filling = true
    renderLimit.value = Math.min(visibleRows.value.length, renderLimit.value + ROW_CHUNK)
    void nextTick(() => {
      filling = false
      fillViewport()
    })
  }
}

function loadMore(): void {
  renderLimit.value = Math.min(visibleRows.value.length, renderLimit.value + ROW_CHUNK)
  void nextTick(fillViewport)
}

function onScroll(): void {
  if (writeDragState.active) return
  const el = scrollEl.value
  if (!el) return
  if (hasMoreRows.value && el.scrollTop + el.clientHeight >= el.scrollHeight - 360) {
    renderLimit.value = Math.min(visibleRows.value.length, renderLimit.value + ROW_CHUNK)
    void nextTick(fillViewport)
  }
  if (scrollSaveTimer) clearTimeout(scrollSaveTimer)
  scrollSaveTimer = setTimeout(() => {
    const dp = docPath.value
    if (dp && scrollEl.value) {
      store.setScrollPosition(dp, { scrollTop: scrollEl.value.scrollTop })
    }
  }, 180)
}

function restoreScrollAfterRender(dp: string, target: number, tries: number): void {
  const el = scrollEl.value
  if (!el || docPath.value !== dp || tries >= 6 || !hasMoreRows.value) return
  const maxScroll = el.scrollHeight - el.clientHeight
  if (target <= maxScroll + 2) return
  renderLimit.value = Math.min(visibleRows.value.length, renderLimit.value + ROW_CHUNK)
  void nextTick(() => {
    el.scrollTop = target
    restoreScrollAfterRender(dp, target, tries + 1)
  })
}

/* ------------------------------ 定位 / 闪烁 ------------------------------ */

function ensureRowRendered(uid: string): boolean {
  const rows = visibleRows.value
  const idx = rows.findIndex((row) => row.node.uid === uid)
  if (idx < 0) return false
  if (idx >= renderLimit.value) renderLimit.value = Math.min(rows.length, idx + 100)
  return true
}

function scrollToRow(uid: string): void {
  ensureRowRendered(uid)
  const container = scrollEl.value
  if (!container) return
  const row = Array.from(container.querySelectorAll<HTMLElement>('.rl-row[data-uid]')).find(
    (el) => el.dataset.uid === uid
  )
  if (!row) return
  const containerRect = container.getBoundingClientRect()
  const rowRect = row.getBoundingClientRect()
  const fullyVisible =
    rowRect.top >= containerRect.top + 4 && rowRect.bottom <= containerRect.bottom - 4
  if (!fullyVisible) {
    try {
      row.scrollIntoView({ block: 'center', behavior: 'smooth' })
    } catch {
      row.scrollIntoView()
    }
  }
  flashUid.value = uid
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    if (flashUid.value === uid) flashUid.value = null
  }, 1500)
}

function handleReveal(uid: string): void {
  const dp = docPath.value
  const idx = index.value
  if (!dp || !idx || !uid) return
  if (idx.byId.has(uid)) {
    unfoldLoreAncestors(store, dp, uid)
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
      unfoldLoreAncestors(store, dp, uid)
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
  [renderedRows, tokens],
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
    if (scrollSaveTimer) {
      clearTimeout(scrollSaveTimer)
      scrollSaveTimer = null
    }
    if (prev && scrollEl.value) {
      store.setScrollPosition(prev, { scrollTop: scrollEl.value.scrollTop })
    }
    writeDom.docPath = next
    renderLimit.value = ROW_CHUNK
    flashUid.value = null
    clearCssHighlights()
    void nextTick(() => {
      if (scrollEl.value) scrollEl.value.scrollTop = 0
      fillViewport()
      const dp = docPath.value
      if (!dp || !scrollEl.value) return
      const saved = store.state.ui.positions[dp]?.scrollTop ?? 0
      if (saved > 0) {
        scrollEl.value.scrollTop = saved
        restoreScrollAfterRender(dp, saved, 0)
      }
      void nextTick(syncCssHighlights)
    })
  },
  { flush: 'sync' }
)

watch(isSearching, () => {
  renderLimit.value = ROW_CHUNK
  void nextTick(() => {
    fillViewport()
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
}

onMounted(() => {
  writeDom.container = rootEl.value
  writeDom.scroller = scrollEl.value
  writeDom.docPath = docPath.value
  document.addEventListener('selectionchange', onSelectionChange)
  // 跨视图切换时 selectNode/openLocation/goBack 会先改 view 再递增 revealTick，本面板是重新挂载的：
  // 普通 watch 不会触发，需在挂载时消费待处理的 reveal 请求（滚动到 activeUid 并闪烁），
  // 且不能再用旧的 positions.scrollTop 覆盖。
  const hadPendingReveal = store.state.view === 'write' && isRevealPending(store)
  const revealUid = hadPendingReveal ? store.state.activeUid : null
  if (hadPendingReveal) markRevealConsumed(store)
  const dp = docPath.value
  if (!revealUid && dp && scrollEl.value) {
    const saved = store.state.ui.positions[dp]?.scrollTop ?? 0
    if (saved > 0) {
      scrollEl.value.scrollTop = saved
      restoreScrollAfterRender(dp, saved, 0)
    }
  }
  if (revealUid) {
    void nextTick(() => handleReveal(revealUid))
  }
  refreshLoreEditorState()
  void nextTick(syncCssHighlights)
})

onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', onSelectionChange)
  if (flashTimer) clearTimeout(flashTimer)
  if (scrollSaveTimer) {
    clearTimeout(scrollSaveTimer)
    const dp = docPath.value
    if (dp && scrollEl.value) store.setScrollPosition(dp, { scrollTop: scrollEl.value.scrollTop })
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
  }
})
</script>

<template>
  <section ref="rootEl" class="rl-write" aria-label="节点大纲">
    <WriteToolbar />

    <div
      ref="scrollEl"
      class="rl-write__scroll"
      :class="{ 'is-dragging-list': writeDragState.dragging }"
      @scroll="onScroll"
      @dragover="onDragOver"
      @drop="onDrop"
    >
      <div class="rl-write__inner">
        <div v-if="isSearching && docPath" class="rl-write__filter" role="status">
          <span class="rl-write__filter-text">
            筛选「{{ store.state.searchQuery }}」 · 命中 {{ hitCount }} / {{ totalCount }} 条目
          </span>
          <button type="button" class="rl-write__filter-clear" @click="store.clearSearch()">清除筛选</button>
        </div>

        <div v-if="renderedRows.length" class="rl-write__list" role="tree" aria-label="节点大纲列表">
          <WriteRow
            v-for="row in renderedRows"
            :key="row.node.uid"
            :doc-path="docPath ?? ''"
            :node="row.node"
            :depth="row.depth"
            :has-children="row.hasChildren"
            :row-index="row.index"
            :class="{ 'is-reveal-flash': flashUid === row.node.uid }"
          />
        </div>

        <div v-if="hasMoreRows" class="rl-write__more">
          <button type="button" class="rl-write__more-btn" @click="loadMore">
            已显示 {{ renderedRows.length }} / {{ visibleRows.length }} 行，点击或滚动加载更多
          </button>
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

    <footer class="rl-write__footer">
      <span class="rl-write__path" :title="pathText">{{ pathText }}</span>
      <span class="rl-write__keys">Enter 同级 · Shift+Enter 换行 · Tab 层级 · 圆点拖动 · [[ 链接</span>
    </footer>

    <LinkPicker />
    <ContextMenu />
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
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  padding: 6px 2px 14px;
  scrollbar-gutter: stable;
}

.rl-write__scroll.is-dragging-list {
  user-select: none;
  cursor: grabbing;
}

.rl-write__inner {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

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

.rl-write__more {
  display: flex;
  justify-content: center;
  padding: 8px 10px;
}

.rl-write__more-btn {
  padding: 4px 12px;
  border: 1px dashed var(--rl-border-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--rl-text-muted);
  font-size: 0.76rem;
  cursor: pointer;
}

.rl-write__more-btn:hover {
  color: var(--rl-text);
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

.rl-write__footer {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 5px 12px;
  border-top: 1px solid var(--rl-border);
  background: var(--rl-bg-secondary);
  color: var(--rl-text-muted);
  font-size: 0.74rem;
  line-height: 1.4;
}

.rl-write__path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rl-write__keys {
  flex: 0 0 auto;
  color: var(--rl-text-faint);
  white-space: nowrap;
}

@media (max-width: 860px) {
  .rl-write__keys {
    display: none;
  }
}

/* CSS Custom Highlight API（Chromium / Obsidian 桌面；不支持时由组件内 <mark> 降级） */
:global(.rl-write) ::highlight(rl-search) {
  background-color: color-mix(in srgb, var(--color-yellow, #f2c94c) 68%, transparent);
  color: inherit;
}
</style>
