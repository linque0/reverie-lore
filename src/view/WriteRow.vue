<script setup lang="ts">
/**
 * 节点大纲行（WriteRow）：折叠箭头 / 圆点（单击聚焦分支、按住拖动排序或重挂）/ 缩进引导线 /
 * 行内富文本（InlineRichText，contenteditable）/ 内嵌图片 / 权重 chip / 标签 chips /
 * 关系摘要 chip（悬停浮层 + 点击打开关系面板）/ 行尾操作（加子节点 / 节点菜单 / 删除）/ 折叠摘要。
 *
 * 契约（docs/CONTRACTS.md 5.1 / 5.3 / 6.3）：
 * - props `{ docPath, node, depth, hasChildren, rowIndex }`，直接调用 `useLoreStore()` 的动作（全部显式带 docPath）；
 * - 折叠子树由父级 WriteView 通过 `flattenVisibleRows` 裁剪（本组件只渲染当前行，不递归子节点）；
 * - 拖拽：圆点按住 → 共享拖拽引擎（落点 before / after / inside / 根级末尾 + 边缘自动滚动），
 *   松手 `store.moveNode(docPath, src, target, mode, { allowRoot: true })`（内部 planLoreMove + 可表达树校验）；
 * - 右键 `store.openContextMenu`（target 带 docPath / nodeUid），菜单由 ContextMenu.vue 渲染；
 * - `v-html` 仅用于 store 生成的清洗后 `node.html`（图片节点），并绑定链接点击委托。
 */
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import type { EntryWeight, LoreNode, LoreRelationEndpoint, LoreRelationView } from '../core/types'
import { relationsOf } from '../core/relations'
import type { RelationEndpointInfo } from '../core/relations'
import { loreDescendants, loreSibling } from '../core/tree'
import { tagColor } from '../core/tags'
import { entryWeightMeta, tagWeightOf } from '../core/weights'
import { SUMMARY_TEXT_MAX_LENGTH } from '../core/constants'
import { useLoreStore } from './lore-context'
import OIcon from './components/OIcon.vue'
import WeightIcon from './components/WeightIcon.vue'
import InlineRichText, {
  beginLoreDrag,
  cancelLoreDrag,
  captureLoreContextLink,
  clearLoreContextInfo,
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

/* ------------------------------ 派生状态 ------------------------------ */

const folded = computed<boolean>(() => {
  const set = store.state.foldedByDoc[props.docPath] ?? store.state.foldedUids
  return Boolean(set && set.has(props.node.uid))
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

const weight = computed<EntryWeight>(() => store.effectiveWeightOf(props.docPath, props.node.uid))
const weightMeta = computed(() => entryWeightMeta(weight.value))
const showWeight = computed<boolean>(() => weight.value !== 'standard')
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
  store.toggleFold(props.docPath, props.node.uid)
}

function onBulletClick(): void {
  if (Date.now() - writeDragState.lastEndAt < 250) return
  const docPath = props.docPath
  if (!store.state.docsByPath[docPath]) return
  store.selectNode(docPath, props.node.uid, { recordHistory: false, reveal: false })
  store.setNavFocus(docPath, props.node.uid)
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

function placeCaretFromPoint(event: MouseEvent, textEl: HTMLElement): void {
  const selection = window.getSelection()
  if (!selection) return
  const existing = selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  if (existing && !existing.collapsed && textEl.contains(existing.commonAncestorContainer)) return
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }
  if (typeof doc.caretRangeFromPoint !== 'function') return
  try {
    const range = doc.caretRangeFromPoint(event.clientX, event.clientY)
    if (!range || !textEl.contains(range.startContainer)) return
    selection.removeAllRanges()
    selection.addRange(range)
  } catch {
    /* ignore */
  }
}

function onContextMenu(event: MouseEvent): void {
  event.preventDefault()
  event.stopPropagation()
  const target = event.target as HTMLElement | null
  const textEl =
    target && typeof target.closest === 'function'
      ? (target.closest('.rl-row__text') as HTMLElement | null)
      : null
  if (textEl) placeCaretFromPoint(event, textEl)
  captureLoreContextLink(event, props.docPath, props.node.uid)
  if (store.state.activeDocPath === props.docPath && store.state.activeUid !== props.node.uid) {
    store.selectNode(props.docPath, props.node.uid, { recordHistory: false, reveal: false })
  }
  store.openContextMenu({
    x: event.clientX,
    y: event.clientY,
    target: {
      anchor: 'row',
      docPath: props.docPath,
      nodeUid: props.node.uid,
      selectedUids: [props.node.uid],
    },
  })
}

function onDblClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  if (
    target &&
    typeof target.closest === 'function' &&
    target.closest(
      'button, a, .rl-chip, .rl-row__actions, .rl-link, .rl-image, .rl-row__fold, .rl-row__bullet'
    )
  ) {
    return
  }
  flushAllLoreEditors()
  store.selectNode(props.docPath, props.node.uid, { switchView: 'detail' })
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
  unfoldLoreAncestors(store, props.docPath, uid)
  void revealAndFocusLoreRow(uid, 'start')
}

function deleteRow(): void {
  if (!flushAllLoreEditors()) return
  const ok = store.deleteNode(props.docPath, props.node.uid)
  if (!ok) showLoreHint('删除节点失败')
  if (writeDragState.active && writeDragState.sourceUid === props.node.uid) cancelLoreDrag()
}

function openRowMenu(event: MouseEvent): void {
  const anchor = event.currentTarget as HTMLElement | null
  const rect = anchor?.getBoundingClientRect()
  const x = rect ? rect.left : event.clientX
  const y = rect ? rect.bottom + 4 : event.clientY
  clearLoreContextInfo()
  if (store.state.activeDocPath === props.docPath && store.state.activeUid !== props.node.uid) {
    store.selectNode(props.docPath, props.node.uid, { recordHistory: false, reveal: false })
  }
  store.openContextMenu({
    x,
    y,
    target: {
      anchor: 'row',
      docPath: props.docPath,
      nodeUid: props.node.uid,
      selectedUids: [props.node.uid],
    },
  })
}

/* ------------------------------ 权重 / 标签 / 关系 chips ------------------------------ */

function openTagPanelFromEvent(event: MouseEvent): void {
  store.openTagPanel(
    { docPath: props.docPath, uid: props.node.uid },
    event.clientX + 8,
    event.clientY + 8
  )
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
    color,
    borderColor: `color-mix(in srgb, ${color} 42%, transparent)`,
    background: `color-mix(in srgb, ${color} 10%, transparent)`,
  }
}

function tagWeightOfName(tag: string): EntryWeight {
  return tagWeightOf(store.state.meta.tagMeta, tag)
}

function isTagMatched(tag: string): boolean {
  if (!searchActive.value) return false
  const low = String(tag || '').toLowerCase()
  return searchTokens.value.some((token) => low.includes(token))
}

function filterByTag(tag: string): void {
  const name = String(tag || '').trim()
  if (!name) return
  flushAllLoreEditors()
  store.setSearchQuery(name)
}

/* ------------------------------ 关系悬停浮层 ------------------------------ */

const relPop = ref<{ x: number; y: number; flip: boolean } | null>(null)
const relPopEl = ref<HTMLElement | null>(null)
let relPopTimer: ReturnType<typeof setTimeout> | null = null

function showRelPop(event: MouseEvent): void {
  if (!relChip.value) return
  if (relPopTimer) clearTimeout(relPopTimer)
  const anchor = event.currentTarget as HTMLElement
  const rect = anchor.getBoundingClientRect()
  const flip = rect.bottom > window.innerHeight - 220 && rect.top > 220
  relPop.value = {
    x: Math.max(8, Math.min(rect.left, window.innerWidth - 300)),
    y: flip ? rect.top - 6 : rect.bottom + 6,
    flip,
  }
  void nextTick(() => {
    const el = relPopEl.value
    if (!el || !relPop.value) return
    const box = el.getBoundingClientRect()
    const pad = 8
    const gap = 6
    const width = box.width || 300
    const height = box.height || 120
    let x = rect.left + width <= window.innerWidth - pad ? rect.left : rect.right - width
    x = Math.max(pad, Math.min(x, window.innerWidth - width - pad))
    let nextFlip = false
    let y = rect.bottom + gap
    if (y + height > window.innerHeight - pad) {
      if (rect.top - gap - height >= pad) {
        nextFlip = true
        y = rect.top - gap
      } else {
        y = Math.max(pad, window.innerHeight - height - pad)
      }
    }
    relPop.value = { x, y, flip: nextFlip }
  })
}

function hideRelPopSoon(): void {
  if (relPopTimer) clearTimeout(relPopTimer)
  relPopTimer = setTimeout(() => {
    relPop.value = null
  }, 220)
}

function keepRelPop(): void {
  if (relPopTimer) clearTimeout(relPopTimer)
}

function onRelPopPick(view: LoreRelationView): void {
  relPop.value = null
  if (!view.resolved) {
    showLoreHint('该关系的目标已失效，可在关系面板中删除')
    return
  }
  if (view.target) {
    store.selectNode(view.target.docPath, view.target.uid)
    return
  }
  if (view.other.kind === 'set') {
    store.selectDocument(view.other.docPath)
    return
  }
  if (view.other.kind === 'note') {
    void store.openNote(view.other.path)
  }
}

/* ------------------------------ 生命周期 ------------------------------ */

onBeforeUnmount(() => {
  pointerCleanup?.()
  if (relPopTimer) clearTimeout(relPopTimer)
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
    :data-block-type="node.blockType"
    :style="{ '--rl-depth': Math.max(0, depth) }"
    role="treeitem"
    :aria-expanded="hasChildren ? !effectiveFolded : undefined"
    :aria-selected="active"
    @contextmenu="onContextMenu"
    @dblclick="onDblClick"
  >
    <span
      v-for="d in Math.max(0, depth)"
      :key="d"
      class="rl-row__guide"
      :style="{ left: (d - 1) * 22 + 37 + 'px' }"
      aria-hidden="true"
    />

    <button
      type="button"
      class="rl-row__fold"
      :class="{ 'is-folded': effectiveFolded, 'is-placeholder': !hasChildren }"
      :disabled="!hasChildren"
      :aria-expanded="hasChildren ? !effectiveFolded : undefined"
      :aria-label="effectiveFolded ? '展开子节点' : '折叠子节点'"
      :title="hasChildren ? (effectiveFolded ? '展开子节点' : '折叠子节点') : ''"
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
      :title="`单击进入/聚焦分支，按住拖动排序或重挂：${node.text || '（空节点）'}`"
      :aria-label="`聚焦分支：${node.text || '空节点'}`"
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

      <span v-if="leafSummary" class="rl-row__summary" :title="leafSummary">{{ leafSummary }}</span>

      <span v-if="showWeight || tags.length" class="rl-row__chips">
        <button
          v-if="showWeight"
          type="button"
          class="rl-chip is-weight"
          :class="`is-${weight}`"
          :title="`条目权重：${weightMeta.label}（点击编辑标签与权重）`"
          @mousedown.prevent
          @click.stop="openTagPanelFromEvent"
        >
          <WeightIcon :weight="weight" :size="11" />
          <span>{{ weightMeta.label }}</span>
        </button>
        <button
          v-for="tag in tags"
          :key="tag"
          type="button"
          class="rl-chip is-tag"
          :class="{ 'is-active': isTagMatched(tag) }"
          :style="tagChipStyle(tag)"
          :title="`按标签筛选「${tag}」`"
          @mousedown.prevent
          @click.stop="filterByTag(tag)"
        >
          <WeightIcon v-if="tagWeightOfName(tag) !== 'standard'" :weight="tagWeightOfName(tag)" :size="10" />
          <span>{{ tag }}</span>
        </button>
      </span>
    </div>

    <span v-if="relChip" class="rl-row__rel">
      <button
        type="button"
        class="rl-chip is-relation"
        :class="{ 'is-unresolved': relChip.unresolved }"
        :style="relChipStyle"
        :title="`关联关系 ${relChip.count} 条 · 悬停查看 · 点击设置`"
        @mousedown.prevent
        @click.stop="openRelationPanelFromEvent"
        @mouseenter="showRelPop"
        @mouseleave="hideRelPopSoon"
      >
        <OIcon name="link" :size="11" />
        <span>{{ relChip.label }}</span>
      </button>
    </span>

    <span class="rl-row__actions">
      <button
        type="button"
        class="rl-row__action"
        title="添加子节点"
        aria-label="添加子节点"
        @mousedown.prevent
        @click.stop="addChild"
      >
        <OIcon name="plus" :size="12" />
      </button>
      <button
        type="button"
        class="rl-row__action"
        title="节点菜单（格式 / 标签 / 关系 / 复制 / 删除）"
        aria-label="节点菜单"
        @mousedown.prevent
        @click.stop="openRowMenu"
      >
        ···
      </button>
      <button
        type="button"
        class="rl-row__action is-danger"
        title="删除节点（可撤销）"
        aria-label="删除节点"
        @mousedown.prevent
        @click.stop="deleteRow"
      >
        <OIcon name="close" :size="12" />
      </button>
    </span>

    <!-- 关系摘要悬停浮层（Teleport 到 body，避免被滚动容器裁切） -->
    <Teleport to="body">
      <div
        v-if="relPop && relViews.length"
        ref="relPopEl"
        class="rl-root rl-portal rl-rel-pop"
        :class="{ 'is-flip': relPop.flip }"
        :style="{ left: relPop.x + 'px', top: relPop.y + 'px' }"
        role="tooltip"
        @mouseenter="keepRelPop"
        @mouseleave="hideRelPopSoon"
        @contextmenu.prevent
      >
        <div class="rl-rel-pop__head">关联关系 · {{ relViews.length }}</div>
        <ul class="rl-rel-pop__list">
          <li v-for="view in relViews" :key="view.relation.id">
            <button
              type="button"
              class="rl-rel-pop__row"
              :class="{ 'is-unresolved': !view.resolved }"
              :title="view.resolved ? '点击跳转到对端条目' : '目标已失效'"
              @click="onRelPopPick(view)"
            >
              <span class="rl-rel-pop__arrow" :style="{ color: view.color }">
                {{ view.direction === 'out' ? '→' : '←' }}
              </span>
              <span class="rl-rel-pop__label" :style="{ color: view.color }">{{ view.label }}</span>
              <span class="rl-rel-pop__title">{{ view.otherTitle || '（未命名）' }}</span>
              <span v-if="view.otherSubtitle" class="rl-rel-pop__sub">{{ view.otherSubtitle }}</span>
              <span v-if="view.description" class="rl-rel-pop__desc">{{ view.description }}</span>
            </button>
          </li>
        </ul>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.rl-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 4px;
  padding: 3px 10px 3px calc(8px + var(--rl-depth, 0) * 22px);
  border-radius: var(--rl-radius-s);
  color: var(--rl-text);
  line-height: 1.62;
  content-visibility: auto;
  contain-intrinsic-size: auto 30px;
}

.rl-row:hover {
  background: var(--rl-bg-hover);
}

.rl-row.is-active {
  background: var(--rl-bg-active);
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
  left: calc(8px + var(--rl-depth, 0) * 22px);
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

.rl-row__guide {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--rl-border);
  opacity: 0.55;
  pointer-events: none;
}

.rl-row__fold {
  flex: 0 0 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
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

.rl-row__fold.is-folded {
  transform: rotate(0deg);
}

.rl-row__fold:not(.is-folded) {
  transform: rotate(90deg);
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

.rl-row.heading-1 .rl-row__main {
  font-size: 1.14rem;
  letter-spacing: 0.01em;
}

.rl-row.heading-2 .rl-row__main {
  font-size: 1.04rem;
}

.rl-row.heading-3 .rl-row__main {
  font-size: 0.97rem;
}

.rl-row.is-heading {
  margin-top: 8px;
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
  color: var(--rl-text-faint);
  font-size: 0.78rem;
  line-height: 1.45;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rl-row__chips {
  flex: 0 0 auto;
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

.rl-chip.is-weight {
  color: var(--rl-text);
  border-color: var(--rl-border-strong);
  background: var(--rl-bg-secondary);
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

/* 关系悬停浮层（Teleport 到 body） */
.rl-rel-pop {
  position: fixed;
  z-index: 995;
  width: 300px;
  max-width: calc(100vw - 16px);
  max-height: 280px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m);
  background: var(--rl-bg);
  color: var(--rl-text);
  box-shadow: var(--rl-shadow-l);
  font-family: var(--rl-font);
}

.rl-rel-pop__head {
  padding: 2px 6px 6px;
  color: var(--rl-text-muted);
  font-size: 0.74rem;
  letter-spacing: 0.04em;
}

.rl-rel-pop__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.rl-rel-pop__row {
  display: grid;
  grid-template-columns: auto auto 1fr;
  align-items: baseline;
  gap: 2px 6px;
  width: 100%;
  padding: 5px 6px;
  border: none;
  border-radius: var(--rl-radius-s);
  background: transparent;
  color: var(--rl-text);
  font-size: 0.8rem;
  text-align: left;
  cursor: pointer;
}

.rl-rel-pop__row:hover {
  background: var(--rl-bg-hover);
}

.rl-rel-pop__row.is-unresolved {
  opacity: 0.62;
  text-decoration: line-through dotted;
}

.rl-rel-pop__arrow {
  font-size: 0.78rem;
}

.rl-rel-pop__label {
  font-weight: 600;
}

.rl-rel-pop__title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rl-rel-pop__sub,
.rl-rel-pop__desc {
  grid-column: 1 / -1;
  color: var(--rl-text-muted);
  font-size: 0.72rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
