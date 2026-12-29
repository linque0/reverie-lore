<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 节点大纲行（WriteRow）：折叠箭头 / 圆点（单击聚焦分支、按住拖动排序或重挂）/ 缩进引导线 /
 * 行内富文本（InlineRichText，contenteditable）/ 内嵌图片 / 标签 chips /
 * 关系摘要 chip（点击打开关系面板）/ 行尾操作（加子节点 / 节点菜单 / 删除）/ 折叠摘要。
 *
 * 契约（docs/CONTRACTS.md 5.1 / 5.3 / 6.3）：
 * - props `{ docPath, node, depth, hasChildren, rowIndex }`，直接调用 `useLoreStore()` 的动作（全部显式带 docPath）；
 * - 折叠子树由父级 WriteView 通过 `flattenVisibleRows` 裁剪（本组件只渲染当前行，不递归子节点）；
 * - 拖拽：圆点按住 → 共享拖拽引擎（落点 before / after / inside / 根级末尾 + 边缘自动滚动），
 *   松手 `store.moveNode(docPath, src, target, mode, { allowRoot: true })`（内部 planLoreMove + 可表达树校验）；
 * - 右键 `store.openContextMenu`（target 带 docPath / nodeUid），菜单由 ContextMenu.vue 渲染；
 * - `v-html` 仅用于 store 生成的清洗后 `node.html`（图片节点），并绑定链接点击委托。
 */
import ImageTools from './ImageTools.vue'
import { insideSelection, menuLinkAt } from './common/menu-target'
import { imageSettings } from './common/image-display'
import { WORKBENCH } from './workbench'
import { computed, inject, onBeforeUnmount, ref } from 'vue'
import type { LoreNode, LoreRelationEndpoint, LoreRelationView } from '../core/types'
import { relationsOf } from '../core/relations'
import type { RelationEndpointInfo } from '../core/relations'
import { loreDescendants, loreSibling } from '../core/tree'
import { tagColor } from '../core/tags'
import { SUMMARY_TEXT_MAX_LENGTH } from '../core/constants'
import { useLoreStore } from './lore-context'
import OIcon from './components/OIcon.vue'
import InlineRichText, {
  beginLoreDrag,
  cancelLoreDrag,
  loreEditorState,
  flushLoreEditor,
  finishLoreDrag,
  flushAllLoreEditors,
  openLoreHtmlClick,
  revealAndFocusLoreRow,
  showLoreHint,
  unfoldLoreAncestors,
  updateLoreDrag,
  writeDragState,
} from './InlineRichText.vue'

const props = defineProps<{
  docPath: string
  node: LoreNode
  depth: number
  hasChildren: boolean
  rowIndex: number
}>()

const store = useLoreStore()
const host = inject(WORKBENCH)!

/* ------------------------------ 派生状态 ------------------------------ */

const folded = computed<boolean>(() => {
  const root = host.branch.value
  if (root?.path === props.docPath && root.uid === props.node.uid) return host.branchCollapsed.value
  return store.state.foldedUids.has(props.node.uid)
})

const searchTokens = computed<string[]>(() => (store.state.searchResult?.tokens ?? []).filter(Boolean))
const searchActive = computed<boolean>(() => searchTokens.value.length > 0)
const isSearchHit = computed<boolean>(
  () => searchActive.value && Boolean(store.state.searchResult.hitIds[props.docPath]?.has(props.node.uid))
)
const isSearchContext = computed<boolean>(
  () =>
    searchActive.value &&
    !isSearchHit.value &&
    Boolean(store.state.searchResult.keepIds[props.docPath]?.has(props.node.uid))
)

/** 搜索时命中路径强制展开（仅视觉，不改写 ui.folded）。 */
const effectiveFolded = computed<boolean>(() => folded.value && !searchActive.value)
const active = computed<boolean>(
  () => store.state.activeDocPath === props.docPath && store.state.activeUid === props.node.uid
)
const editable = computed<boolean>(() => props.node.blockType !== 'image')
const isImage = computed<boolean>(() => props.node.blockType === 'image')

const placeholder = computed<string>(() => {
  const type = props.node.blockType
  if (type === 'heading') return '输入标题…'
  if (type === 'quote') return '输入引用内容…'
  if (type === 'text') return '输入内容…'
  return '输入内容，回车新建节点…'
})

const tags = computed<string[]>(() => props.node.tags ?? [])

const relViews = computed<LoreRelationView[]>(() => {
  const node = props.node
  if (!node.blockId) return []
  const endpoint: LoreRelationEndpoint = { kind: 'node', docPath: props.docPath, blockId: node.blockId }
  return relationsOf(store.state.meta.relations, endpoint, lookupEndpoint)
})

const relChip = computed<{ label: string; color: string; count: number; unresolved: boolean } | null>(() => {
  const views = relViews.value
  if (!views.length) return null
  const first = views[0]!
  return {
    label: views.length > 1 ? `${first.label} +${views.length - 1}` : first.label,
    color: first.color || 'var(--rl-accent)',
    count: views.length,
    unresolved: views.some((view) => !view.resolved),
  }
})

const relChipStyle = computed<Record<string, string>>(() => {
  const color = relChip.value?.color ?? 'var(--rl-accent)'
  return {
    color,
    borderColor: `color-mix(in srgb, ${color} 42%, transparent)`,
    background: `color-mix(in srgb, ${color} 10%, transparent)`,
  }
})

/** 图片节点缺图（`<img>` 无 src）时展示的占位说明。 */
const imageMissing = computed<string>(() => {
  if (!isImage.value) return ''
  const html = props.node.html || ''
  if (/\ssrc\s*=/.test(html)) return ''
  const first = props.node.images?.[0]
  if (first && imageSettings(store, props.node)?.[0]?.hidden) return ''
  return first?.target || props.node.text || '未知图片'
})

/** 折叠时（或空父节点）展示子树叶子摘要；非折叠且有正文时不计算，避免大笔记额外遍历。 */
const leafSummary = computed<string>(() => {
  if (!props.hasChildren) return ''
  const collapsedNow = effectiveFolded.value
  const textEmpty = !String(props.node.text || '').trim()
  if (!collapsedNow && !textEmpty) return ''
  const index = store.state.indexes[props.docPath]
  if (!index) return ''
  const collected: string[] = []
  const walk = (uid: string, level: number): void => {
    if (level > 2 || collected.length >= 4) return
    const children = index.children.get(uid) ?? []
    for (const child of children) {
      if (collected.length >= 4) return
      const text = String(child.text || child.markdown || '').trim()
      const grand = index.children.get(child.uid) ?? []
      if (!grand.length) {
        if (text) collected.push(text)
      } else if (level < 2) {
        walk(child.uid, level + 1)
      }
    }
  }
  walk(props.node.uid, 0)
  const joined = collected.join(' · ')
  const clipped = joined.length > SUMMARY_TEXT_MAX_LENGTH ? `${joined.slice(0, SUMMARY_TEXT_MAX_LENGTH)}…` : joined
  if (collapsedNow) {
    const total = Math.max(1, loreDescendants(index, props.node.uid).length)
    return clipped ? `${total} 项 · ${clipped}` : `${total} 项`
  }
  return clipped ? `子项：${clipped}` : ''
})

const rowClasses = computed<Record<string, boolean>>(() => {
  const drag = writeDragState
  const isSource = drag.dragging && drag.sourceUid === props.node.uid
  const targetHere = drag.dragging && drag.targetUid === props.node.uid
  return {
    'is-active': active.value,
    'is-selected': active.value,
    'is-folded': effectiveFolded.value,
    'is-heading': props.node.blockType === 'heading',
    'is-image': isImage.value,
    'is-empty': props.node.blockType === 'empty',
    'is-quote': props.node.blockType === 'quote',
    'has-children': props.hasChildren,
    [`heading-${props.node.heading}`]: props.node.heading > 0,
    'is-search-hit': isSearchHit.value,
    'is-search-context': isSearchContext.value,
    'is-dragging': Boolean(isSource),
    'is-drop-before': Boolean(targetHere && drag.mode === 'before'),
    'is-drop-after': Boolean(targetHere && drag.mode === 'after'),
    'is-drop-inside': Boolean(targetHere && drag.mode === 'inside'),
  }
})

/* ------------------------------ 关系端点查找 ------------------------------ */

function basenameNoExt(path: string): string {
  const seg = String(path || '').split('/').pop() ?? String(path || '')
  return seg.replace(/\.md$/i, '')
}

function lookupEndpoint(endpoint: LoreRelationEndpoint): RelationEndpointInfo {
  if (endpoint.kind === 'node') {
    const index = store.state.indexes[endpoint.docPath]
    const doc = store.state.docsByPath[endpoint.docPath]
    const target = index ? index.live.find((item) => item.blockId === endpoint.blockId) ?? null : null
    return {
      title: target ? target.text || target.markdown || '（空节点）' : endpoint.blockId,
      subtitle: doc?.title || endpoint.docPath,
      resolved: Boolean(target),
      target: target ? { docPath: endpoint.docPath, uid: target.uid } : undefined,
    }
  }
  if (endpoint.kind === 'set') {
    const doc = store.state.docsByPath[endpoint.docPath]
    return {
      title: doc?.title || basenameNoExt(endpoint.docPath),
      subtitle: endpoint.docPath,
      resolved: Boolean(doc),
    }
  }
  return { title: basenameNoExt(endpoint.path), subtitle: endpoint.path, resolved: true }
}

/* ------------------------------ 折叠 / 圆点 / 拖拽 ------------------------------ */

function toggleFold(): void {
  if (!props.hasChildren) return
  host.toggleOutlineFold(props.docPath, props.node.uid)
}

function onBulletClick(): void {
  if (Date.now() - writeDragState.lastEndAt < 250) return
  const docPath = props.docPath
  if (!store.state.docsByPath[docPath]) return
  host.enterBranch(docPath, props.node.uid)
}

let pointerCleanup: (() => void) | null = null

function onBulletPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  pointerCleanup?.()
  const docPath = props.docPath
  const uid = props.node.uid
  beginLoreDrag(store, docPath, uid, event.clientX, event.clientY)
  // 不在 pointerdown 上 preventDefault：保留普通单击的 click（单击 = 聚焦分支），
  // 仅在移动超过阈值进入拖拽后阻止默认行为并禁用文本选择。
  const onMove = (ev: PointerEvent): void => {
    updateLoreDrag(ev.clientX, ev.clientY)
    if (writeDragState.dragging) ev.preventDefault()
  }
  const cleanup = (): void => {
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('pointerup', onUp, true)
    window.removeEventListener('pointercancel', onCancel, true)
    window.removeEventListener('keydown', onKey, true)
    if (pointerCleanup === cleanup) pointerCleanup = null
  }
  const onUp = (): void => {
    cleanup()
    if (writeDragState.active) finishLoreDrag(store, docPath)
  }
  const onCancel = (): void => {
    cleanup()
    cancelLoreDrag()
  }
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') {
      cleanup()
      cancelLoreDrag()
    }
  }
  window.addEventListener('pointermove', onMove, { capture: true, passive: false })
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('pointercancel', onCancel, true)
  window.addEventListener('keydown', onKey, true)
  pointerCleanup = cleanup
}

/* ------------------------------ 行交互 ------------------------------ */

function onContextMenu(event: MouseEvent): void {
  event.preventDefault()
  event.stopPropagation()
  if (loreEditorState.composing || !flushLoreEditor(props.docPath, props.node.uid)) return
  const field = (event.target as Element)?.closest<HTMLElement>('.rl-row__text')
  const selection = window.getSelection()
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null
  const selected = field && range && insideSelection(range, field, event.clientX, event.clientY)
  const link = selected ? undefined : menuLinkAt(event)
  if (!selected) {
    if (range && !range.collapsed) selection?.removeAllRanges()
    if (field && !link) {
      field.focus({ preventScroll: true })
      const doc = field.ownerDocument as Document & { caretRangeFromPoint?(x: number, y: number): Range | null }
      const point = doc.caretRangeFromPoint?.(event.clientX, event.clientY)
      if (point && field.contains(point.startContainer)) {
        selection?.removeAllRanges()
        selection?.addRange(point)
      }
    }
  }
  if (store.state.activeDocPath === props.docPath && store.state.activeUid !== props.node.uid) {
    store.selectNode(props.docPath, props.node.uid, { recordHistory: false, reveal: false })
  }
  store.openContextMenu({
    x: event.clientX,
    y: event.clientY,
    target: {
      anchor: selected ? 'editor' : 'row', viewId: host.id, link,
      docPath: props.docPath,
      nodeUid: props.node.uid,
      selectedUids: [props.node.uid],
    },
  })
}

function onImageClick(event: MouseEvent): void {
  openLoreHtmlClick(event, props.docPath, store)
}

function addChild(): void {
  if (!flushAllLoreEditors()) return
  const uid = store.addChild(props.docPath, props.node.uid, '')
  if (!uid) {
    showLoreHint('无法添加子节点（图片节点为叶子）')
    return
  }
  unfoldLoreAncestors(store, props.docPath, uid, false, host.branch.value?.uid)
  void revealAndFocusLoreRow(uid, 'start')
}

function openRowMenu(event: MouseEvent): void {
  const anchor = event.currentTarget as HTMLElement | null
  const rect = anchor?.getBoundingClientRect()
  const x = rect ? rect.left : event.clientX
  const y = rect ? rect.bottom + 4 : event.clientY
  if (loreEditorState.composing) return
  if (store.state.activeDocPath === props.docPath && store.state.activeUid !== props.node.uid) {
    store.selectNode(props.docPath, props.node.uid, { recordHistory: false, reveal: false })
  }
  store.openContextMenu({
    x,
    y,
    target: {
      anchor: 'row', viewId: host.id,
      docPath: props.docPath,
      nodeUid: props.node.uid,
      selectedUids: [props.node.uid],
    },
  })
}

/* ------------------------------ 标签 / 关系 chips ------------------------------ */

function openTagPanelFromEvent(event: MouseEvent): void {
  if (loreEditorState.composing || !flushAllLoreEditors()) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  store.openTagPanel({ docPath: props.docPath, uid: props.node.uid }, rect.right - 360, rect.bottom + 6)
}

function openRelationPanelFromEvent(event: MouseEvent): void {
  store.openRelationPanel(
    { docPath: props.docPath, uid: props.node.uid },
    event.clientX + 8,
    event.clientY + 8
  )
}

function tagChipStyle(tag: string): Record<string, string> {
  const color = tagColor(tag)
  return {
    color: `color-mix(in srgb, ${color} 40%, var(--rl-ink))`,
    borderColor: 'transparent',
    background: `color-mix(in srgb, ${color} 9%, var(--rl-paper))`,
  }
}

function isTagMatched(tag: string): boolean {
  if (!searchActive.value) return false
  const low = String(tag || '').toLowerCase()
  return searchTokens.value.some(token => token.startsWith('#') ? low === token.slice(1) : low.includes(token))
}

// 保持标签筛选命中可见，长列表通过「+N」展开，不挤占正文。
const expanded = ref(false)
const shownTags = computed(() => {
  if (expanded.value || tags.value.length <= 2) return tags.value
  const matches = tags.value.filter(isTagMatched)
  return [...matches, ...tags.value.filter(t => !isTagMatched(t))].slice(0, 2)
})

function filterByTag(tag: string): void {
  const name = String(tag || '').trim()
  if (!name) return
  if (!flushAllLoreEditors()) return
  store.setSearchQuery(store.state.searchQuery === '#' + name ? '' : '#' + name)
}

/* ------------------------------ 生命周期 ------------------------------ */

onBeforeUnmount(() => {
  pointerCleanup?.()
  if (writeDragState.active && writeDragState.sourceUid === props.node.uid) cancelLoreDrag()
})
</script>

<template>
  <div
    class="rl-row"
    :class="rowClasses"
    :data-uid="node.uid"
    :data-doc-path="docPath"
    :data-depth="depth"
    :data-row-index="rowIndex"
    :data-block-type="node.blockType"
    :style="{ '--rl-depth': Math.max(0, depth) }"
    role="treeitem"
    :aria-expanded="hasChildren ? !effectiveFolded : undefined"
    :aria-selected="active"
    @contextmenu="onContextMenu"
  >
    <span v-if="depth > 0" class="rl-row__guide" aria-hidden="true" />

    <button
      type="button"
      class="rl-row__fold"
      :class="{ 'is-folded': effectiveFolded, 'is-placeholder': !hasChildren }"
      :disabled="!hasChildren"
      :aria-expanded="hasChildren ? !effectiveFolded : undefined"
      v-label="hasChildren ? (effectiveFolded ? '展开子节点' : '折叠子节点') : undefined"
      @mousedown.prevent
      @click.stop="toggleFold"
    >
      <OIcon v-if="hasChildren" name="caret-right" :size="12" />
    </button>

    <button
      type="button"
      class="rl-row__bullet"
      :class="{
        'has-children': hasChildren,
        'is-folded': folded,
        'is-active': active,
        'is-heading': node.blockType === 'heading',
        'is-image': isImage,
      }"
      v-label="'单击聚焦分支，拖动调整层级'"
      :aria-description="node.text || '空节点'"
      @pointerdown="onBulletPointerDown"
      @click.stop="onBulletClick"
      @dblclick.stop
    />

    <div class="rl-row__main">
      <InlineRichText
        v-if="editable"
        :doc-path="docPath"
        :node="node"
        :placeholder="placeholder"
        :search-tokens="searchTokens"
        :search-hit="isSearchHit"
      />
      <template v-else>
        <!-- 图片节点：node.html 为 store 清洗后的输出（![[文件|宽度]] 已带解析 src） -->
        <div class="rl-row__image" @click="onImageClick" v-html="node.html"></div>
        <span v-if="imageMissing" class="rl-row__image-missing">图片未找到：{{ imageMissing }}</span>
      </template>

      <ImageTools v-for="(image, i) in node.images" :key="image.raw + i" :node="node" :image="image" :index="i" />
      <span v-if="leafSummary" class="rl-row__summary" :aria-description="leafSummary">{{ leafSummary }}</span>

      <span v-if="tags.length" class="rl-row__chips">
        <button
          v-for="tag in shownTags"
          :key="tag"
          type="button"
          class="rl-chip is-tag"
          :class="{ 'is-active': isTagMatched(tag) }"
          :style="tagChipStyle(tag)"
          :aria-description="`按标签筛选「${tag}」`"
          @mousedown.prevent
          @click.stop="filterByTag(tag)"
        >
          <span>#{{ tag }}</span>
        </button>
        <button v-if="tags.length > 2" class="rl-chip rl-tags-more" type="button"
          :aria-expanded="expanded" v-label="expanded ? '收起标签' : '显示全部标签'"
          @mousedown.prevent @click.stop="expanded = !expanded">
          {{ expanded ? '收起' : '+' + (tags.length - shownTags.length) }}
        </button>
      </span>
    </div>

    <span v-if="relChip" class="rl-row__rel">
      <button
        type="button"
        class="rl-chip is-relation"
        :class="{ 'is-unresolved': relChip.unresolved }"
        :style="relChipStyle"
        :aria-description="`关联关系 ${relChip.count} 条，点击设置`"
        @mousedown.prevent
        @click.stop="openRelationPanelFromEvent"
      >
        <OIcon name="link" :size="11" />
        <span>{{ relChip.label }}</span>
      </button>
    </span>

    <span class="rl-row__actions">
      <button type="button" class="rl-row__action rl-tag-action" v-label="'编辑标签'"
        @mousedown.prevent @click.stop="openTagPanelFromEvent">
        <OIcon name="tag" :size="13" />
      </button>
      <button
        type="button"
        class="rl-row__action"
        v-label="'添加子节点'"
        @mousedown.prevent
        @click.stop="addChild"
      >
        <OIcon name="plus" :size="12" />
      </button>
      <button
        type="button"
        class="rl-row__action rl-row-menu"
        v-label="'节点菜单'"
        @mousedown.prevent
        @click.stop="openRowMenu"
      >
        ···
      </button>
    </span>
  </div>
</template>

<style scoped>
.rl-row {
  --rl-indent-offset: min(var(--rl-indent-limit, 300px), var(--rl-depth, 0) * var(--rl-row-indent));
  --rl-fold-width: 18px;
  --rl-first-line-size: 1em;
  --rl-row-start: 8px;
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 4px;
  padding: 3px 10px 3px calc(var(--rl-row-start) + var(--rl-indent-offset));
  border-radius: var(--rl-radius-s);
  color: var(--rl-text);
  line-height: 1.62;
  contain: layout style;
}

.rl-row:hover {
  background: var(--rl-bg-hover);
}

.rl-row.is-active {
  background: var(--rl-accent-wash);
}

.rl-row.is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 4px;
  bottom: 4px;
  width: 2px;
  border-radius: 1px;
  background: var(--rl-accent);
}

.rl-row.is-search-hit {
  background: color-mix(in srgb, var(--color-yellow, #f2c94c) 13%, transparent);
}

.rl-row.is-search-context {
  opacity: 0.82;
}

.rl-row.is-dragging {
  opacity: 0.38;
}

.rl-row.is-drop-before::after,
.rl-row.is-drop-after::after {
  content: '';
  position: absolute;
  left: calc(var(--rl-row-start) + var(--rl-indent-offset));
  right: 10px;
  height: 2px;
  border-radius: 1px;
  background: var(--rl-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--rl-accent) 22%, transparent);
  pointer-events: none;
  z-index: 2;
}

.rl-row.is-drop-before::after {
  top: -1px;
}

.rl-row.is-drop-after::after {
  bottom: -1px;
}

.rl-row.is-drop-inside {
  outline: 1.5px dashed var(--rl-accent);
  outline-offset: -1.5px;
  background: color-mix(in srgb, var(--rl-accent) 9%, transparent);
}

/* 每条线对准祖先箭头中心。缩进封顶时，裁掉离本行箭头过近的线。 */
.rl-row__guide {
  position: absolute;
  inset-block: 0;
  left: calc(var(--rl-row-start) + (var(--rl-fold-width) - 1px) / 2);
  width: max(0px, calc(var(--rl-indent-offset) - 9px));
  color: var(--rl-border);
  background: linear-gradient(to right, currentColor 1px, transparent 1px) 0 0 / var(--rl-row-indent) 100% repeat-x;
  opacity: .55;
  pointer-events: none;
}

.rl-row__fold {
  flex: 0 0 var(--rl-fold-width);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--rl-fold-width);
  height: 24px;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: var(--rl-radius-s);
  background: transparent;
  color: var(--rl-text-muted);
  cursor: pointer;
  transition: transform 0.12s ease, background-color 0.12s ease;
}

.rl-row__fold:hover:not(:disabled) {
  background: var(--rl-bg-hover);
  color: var(--rl-text);
}

/* 只转动图标，按钮热区在两种状态下保持不变。 */
.rl-row__fold :deep(svg) { transition: transform 120ms ease }
.rl-row__fold:not(.is-folded) :deep(svg) { transform: rotate(90deg) }
@media (prefers-reduced-motion: reduce) {
  .rl-row__fold :deep(svg) { transition: none }
}

.rl-row__fold.is-placeholder {
  visibility: hidden;
  pointer-events: none;
}

.rl-row__bullet {
  flex: 0 0 14px;
  position: relative;
  width: 14px;
  height: 24px;
  margin: 0 2px 0 0;
  padding: 0;
  border: none;
  background: transparent;
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}

.rl-row__fold, .rl-row__bullet {
  font-size: inherit;
  margin-top: max(0px, calc(var(--rl-first-line-size) * var(--rl-writing-leading, 1.7) / 2 - 11px));
}

.rl-row__bullet::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  width: 7px;
  height: 7px;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  background: var(--rl-text-muted);
  transition: background-color 0.12s ease, transform 0.12s ease, box-shadow 0.12s ease;
}

.rl-row__bullet.has-children::before {
  background: var(--rl-accent);
}

.rl-row__bullet.is-active::before {
  transform: translate(-50%, -50%) scale(1.22);
  background: var(--rl-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rl-accent) 22%, transparent);
}

.rl-row__bullet.is-heading::before {
  border-radius: 2px;
  transform: translate(-50%, -50%) rotate(45deg);
  background: var(--rl-text);
}

.rl-row__bullet.is-image::before {
  border-radius: 2px;
  background: transparent;
  border: 1.5px solid var(--rl-text-muted);
}

.rl-row__bullet:hover::before {
  background: var(--rl-accent);
}

.rl-row__bullet:active {
  cursor: grabbing;
}

.rl-row__main {
  flex: 1 1 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 6px;
  min-width: 0;
}

.rl-row.is-heading .rl-row__main {
  font-weight: 600;
}

.rl-row.heading-1 { --rl-first-line-size: 1.28em }
.rl-row.heading-2 { --rl-first-line-size: 1.13em }
.rl-row.heading-3 { --rl-first-line-size: 1.02em }
.rl-row.has-children:not(.is-heading) { --rl-first-line-size: 1.045em }
.rl-row .rl-row__main { font-size: var(--rl-first-line-size) }

.rl-row.heading-1 .rl-row__main {
  letter-spacing: 0.01em;
}

.rl-row.is-heading {
  margin-top: 14px;
}

.rl-row.is-quote .rl-row__main {
  color: var(--rl-text-muted);
  border-left: 2px solid var(--rl-border-strong);
  padding-left: 8px;
}

.rl-row__image {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 2px 0;
}

.rl-row__image :deep(img.rl-image) {
  display: block;
  max-width: min(100%, 560px);
  height: auto;
  border-radius: var(--rl-radius-s);
  border: 1px solid var(--rl-border);
  background: var(--rl-bg-secondary);
}

.rl-row__image :deep(img.rl-image.is-missing) {
  min-width: 140px;
  min-height: 40px;
  border-style: dashed;
}

.rl-row__image-missing {
  color: var(--rl-text-faint);
  font-size: 0.8rem;
}

.rl-row__summary {
  flex: 1 0 100%;
  display: block;
  color: var(--rl-text-muted);
  font-size: var(--rl-fs-xs);
  font-weight: 400;
  font-family: var(--rl-font-ui);
  line-height: 1.65;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rl-row__chips {
  min-width: 0;
  max-width: 100%;
  flex: 0 1 auto;
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
  margin-left: 2px;
}

.rl-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 180px;
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--rl-border);
  border-radius: 999px;
  background: transparent;
  color: var(--rl-text-muted);
  font-size: 0.72rem;
  line-height: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.rl-chip:hover {
  filter: brightness(1.12);
}

.rl-chip.is-tag.is-active {
  box-shadow: 0 0 0 1.5px color-mix(in srgb, currentColor 48%, transparent);
}

.rl-chip.is-relation.is-unresolved {
  opacity: 0.7;
  border-style: dashed;
  text-decoration: line-through dotted;
}

.rl-row__rel {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  margin-left: 2px;
}

.rl-row__actions {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 1px;
  margin-left: 4px;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.rl-row:hover .rl-row__actions,
.rl-row:focus-within .rl-row__actions {
  opacity: 1;
}

.rl-row__action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 4px;
  border: none;
  border-radius: var(--rl-radius-s);
  background: transparent;
  color: var(--rl-text-muted);
  font-size: 0.78rem;
  line-height: 1;
  cursor: pointer;
}

.rl-row__action:hover {
  background: var(--rl-bg-hover);
  color: var(--rl-text);
}

.rl-row__action.is-danger:hover {
  color: var(--color-red, #e05252);
  background: color-mix(in srgb, var(--color-red, #e05252) 12%, transparent);
}

@media (hover: none) {
  .rl-row__actions {
    opacity: 1;
  }
}

.rl-row :is(.rl-row__bullet, .rl-row__action, .rl-row__fold) { box-shadow: none }
.rl-row .rl-chip.is-tag { border-radius: var(--rl-radius-s) }
.rl-row.has-children:not(.is-active) .rl-row__bullet::before { background: var(--rl-text-muted) }
.rl-row .rl-tags-more { color: var(--rl-ink-muted); background: var(--rl-paper-sink) }
.rl-row .rl-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.rl-row .rl-chip { font: var(--rl-fs-xs)/1.3 var(--rl-font-ui); box-shadow: none }
:where(.rl-outline-compact) .rl-row { --rl-row-indent: 14px; padding-right: 2px; gap: 2px }
:where(.rl-outline-compact) .rl-row__actions .rl-row__action:not(.rl-row-menu) { display: none }
:where(.rl-outline-compact) .rl-row__action { width: 28px; height: 28px }
:where(.rl-outline-compact) .rl-row__rel { max-width: 56px }
:where(.rl-outline-compact) .rl-row__rel .rl-chip { min-width: 0; max-width: 100% }
:where(.rl-outline-slim) .rl-row { --rl-row-indent: 10px }
:where(.rl-outline-slim) .rl-row__rel { max-width: 28px }
:where(.rl-outline-slim) .rl-row__rel span { display: none }

.rl-row.has-children:not(.is-heading) .rl-row__main { font-weight: 550 }
.rl-row.is-heading :deep(.rl-row__text), .rl-row.has-children :deep(.rl-row__text) {
  font-family: var(--rl-heading-font, var(--font-text));
  letter-spacing: .015em;
}
.rl-row.is-heading { margin-block: .9em .24em }
.rl-row[data-depth="0"]:not([data-row-index="0"], .is-heading) { margin-top: .46em }
.rl-row.is-active .rl-row__guide { color: var(--rl-accent-line); opacity: 1 }
.rl-row .rl-row__action { font-family: var(--rl-font-ui) }
</style>
