<script setup lang="ts">
/**
 * 目录树递归节点（NavNode）。
 *
 * 契约：docs/CONTRACTS.md 5.1 —— props `{ docPath, uid, depth, pathIndex }`，emit `pick(docPath, uid)`
 * 以及本实现扩展的 `menu(payload)` / `moved(payload)`（交给 NavPane 统一处理右键菜单与拖拽回落）。
 *
 * 能力：
 * - 无限层级缩进与引导线：`loreNavIndentPx` / `loreNavGuideX`（core/nav-tree.ts，按导航列宽切换宽/窄档）；
 * - 折叠：`state.navFoldKeys` 的 `${docPath}#${nodeUiKey(node, pathIndex)}`；折叠后不渲染子树（控制大目录渲染量）；
 * - 当前条目高亮（`.is-active`）、权重图标（`effectiveWeightOf`，非标准权重才显示）；
 * - 检索态：仅渲染 `searchResult.keepIds` 内的命中 + 祖先；命中祖先强制展开；命中标题用 `<mark>` 高亮；
 * - 拖拽：拖动节点到其他行（前 / 后 / 内部）→ `store.moveNode(docPath, src, target, zone, { allowRoot: true })`；
 *   跨文档 / 拖到自身不显示落点；拖拽状态由 NavPane `provide('rlNavDrag')` 共享（独立使用时可缺省）。
 */

import { computed, inject, ref } from 'vue'
import type { InjectionKey } from 'vue'
import type { LoreStore } from '../core/contracts'
import type { LoreNode } from '../core/types'
import { nodeUiKey } from '../core/tree'
import { highlightSegments } from '../core/search'
import { kindOf } from '../core/kinds'
import { entryWeightMeta } from '../core/weights'
import {
  LORE_NAV_WIDE_THRESHOLD,
  loreNavDepthCap,
  loreNavGuideX,
  loreNavIndentPx,
} from '../core/nav-tree'

defineOptions({ name: 'NavNode' })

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

/* ------------------------------ props / emits / 注入 ------------------------------ */

const props = defineProps<{
  docPath: string
  uid: string
  depth: number
  pathIndex: number[]
}>()

interface NavMenuPayload {
  docPath: string
  uid: string
  event: MouseEvent
  /** true = 由行尾「⋯」按钮触发（目录操作菜单：聚焦 / 下钻 / 新建 / 删除等）。 */
  viaMore?: boolean
}

interface NavMovedPayload {
  docPath: string
  uid: string
}

const emit = defineEmits<{
  (e: 'pick', docPath: string, uid: string): void
  (e: 'menu', payload: NavMenuPayload): void
  (e: 'moved', payload: NavMovedPayload): void
}>()

interface NavDragState {
  docPath: string
  uid: string
}

const dragState = inject<NavDragState | null>('rlNavDrag', null)
const store = resolveLoreStore()

const EMPTY_TOKENS: readonly string[] = Object.freeze([])

/* ------------------------------ 节点派生 ------------------------------ */

const state = computed(() => store?.state ?? null)
const index = computed(() => state.value?.indexes?.[props.docPath] ?? null)
const node = computed<LoreNode | null>(() => index.value?.byId.get(props.uid) ?? null)
const children = computed<LoreNode[]>(() => index.value?.children.get(props.uid) ?? [])
const childRows = computed(() =>
  children.value.map((child, i) => ({ node: child, pathIndex: [...props.pathIndex, i] }))
)

const label = computed(() => {
  const n = node.value
  if (!n) return ''
  const text = String(n.text || '').trim()
  if (text) return text
  if ((n.images?.length ?? 0) > 0) return '（图片）'
  return '未命名节点'
})

/* ------------------------------ 检索态（命中高亮 / 祖先保留） ------------------------------ */

const tokens = computed<readonly string[]>(() => state.value?.searchResult.tokens ?? EMPTY_TOKENS)
const searching = computed(() => tokens.value.length > 0)
const hitSet = computed<ReadonlySet<string> | null>(
  () => state.value?.searchResult.hitIds?.[props.docPath] ?? null
)
const keepSet = computed<ReadonlySet<string> | null>(
  () => state.value?.searchResult.keepIds?.[props.docPath] ?? null
)
const visible = computed(() => !searching.value || (keepSet.value?.has(props.uid) ?? false))
const isHit = computed(() => searching.value && (hitSet.value?.has(props.uid) ?? false))
/** 命中祖先：位于保留集合中但不是直接命中 → 强制展开并弱化显示（保留上下文）。 */
const isSearchAncestor = computed(() => searching.value && visible.value && !isHit.value)
/** 检索态下整棵「命中路径」保持展开（忽略持久折叠）；其余情况使用用户折叠状态。 */
const forceOpen = computed(() => searching.value)
const segments = computed(() =>
  highlightSegments(label.value, isHit.value ? tokens.value : EMPTY_TOKENS)
)

/** 检索态下只渲染保留集合内的子节点，避免为未命中分支生成 DOM / 引导线。 */
const visibleChildRows = computed(() => {
  if (!searching.value) return childRows.value
  const keep = keepSet.value
  if (!keep) return []
  return childRows.value.filter((row) => keep.has(row.node.uid))
})
const hasChildren = computed(() => children.value.length > 0)
const hasVisibleChildren = computed(() => visibleChildRows.value.length > 0)

/* ------------------------------ 折叠 / 高亮 / 权重 ------------------------------ */

const uiKey = computed(() => (node.value ? nodeUiKey(node.value, props.pathIndex) : ''))
const foldKey = computed(() => `${props.docPath}#${uiKey.value}`)
const manualFolded = computed(() => state.value?.navFoldKeys?.has(foldKey.value) ?? false)
const folded = computed(() => (forceOpen.value ? false : manualFolded.value))

const isActive = computed(() => {
  const s = state.value
  return !!s && s.activeDocPath === props.docPath && s.activeUid === props.uid
})

const weight = computed(() => {
  if (!store || !node.value) return 'standard'
  return store.effectiveWeightOf(props.docPath, props.uid)
})
const weightMeta = computed(() => entryWeightMeta(weight.value))
const kind = computed(() => kindOf(node.value))

const wide = computed(() => (state.value?.ui.widths.nav ?? 0) >= LORE_NAV_WIDE_THRESHOLD)
const depthCap = computed(() => loreNavDepthCap(wide.value))
const indentPx = computed(() => loreNavIndentPx(props.depth, { wide: wide.value }))
const guideX = computed(() => loreNavGuideX(props.depth, { wide: wide.value }))
const capped = computed(() => hasChildren.value && props.depth >= depthCap.value)

const rowStyle = computed(() => ({
  '--rl-nav-depth': String(props.depth),
  '--rl-nav-indent': `${indentPx.value}px`,
}))
const groupStyle = computed(() =>
  guideX.value != null ? { '--rl-nav-guide-x': `${guideX.value}px` } : undefined
)

const tooltip = computed(() => {
  const n = node.value
  if (!n) return ''
  const bits: string[] = []
  if (weight.value !== 'standard') bits.push(`权重：${weightMeta.value.label}`)
  if (n.tags?.length) bits.push(`标签：${n.tags.join(' / ')}`)
  return bits.length ? `${label.value} · ${bits.join(' · ')}` : label.value
})

/* ------------------------------ 交互 ------------------------------ */

function onClick(): void {
  emit('pick', props.docPath, props.uid)
}

function toggleFold(): void {
  if (!store || !node.value || forceOpen.value) return
  store.toggleNavNodeFold(props.docPath, props.uid)
}

function onContextMenu(e: MouseEvent): void {
  if (!node.value) return
  emit('menu', { docPath: props.docPath, uid: props.uid, event: e })
}

function onMoreClick(e: MouseEvent): void {
  e.stopPropagation()
  if (!node.value) return
  emit('menu', { docPath: props.docPath, uid: props.uid, event: e, viaMore: true })
}

/* ------------------------------ 拖拽 ------------------------------ */

type DropZone = '' | 'before' | 'after' | 'inside'
const dropZone = ref<DropZone>('')
const dragging = ref(false)

function readPayload(e: DragEvent): { docPath: string; uid: string } | null {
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
    // 兼容纯 uid 载荷
    return { docPath: '', uid: raw }
  }
  return null
}

function onDragStart(e: DragEvent): void {
  if (!node.value) return
  const payload = { docPath: props.docPath, uid: props.uid }
  try {
    e.dataTransfer?.setData('application/x-rl-node', JSON.stringify(payload))
    e.dataTransfer?.setData('text/plain', JSON.stringify(payload))
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
  } catch {
    // 忽略 dataTransfer 异常（部分宿主限制）
  }
  dragging.value = true
  if (dragState) {
    dragState.docPath = props.docPath
    dragState.uid = props.uid
  }
}

function onDragEnd(): void {
  dragging.value = false
  dropZone.value = ''
  if (dragState && dragState.uid === props.uid) {
    dragState.docPath = ''
    dragState.uid = ''
  }
}

function computeZone(e: DragEvent): Exclude<DropZone, ''> {
  const target = e.currentTarget as HTMLElement | null
  const rect = target?.getBoundingClientRect()
  const ratio = rect && rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5
  let zone: Exclude<DropZone, ''> = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside'
  // 图片节点是叶子：不允许「内部」落点
  if (zone === 'inside' && node.value?.blockType === 'image') zone = 'after'
  return zone
}

function canAcceptDrag(): boolean {
  const drag = dragState
  if (!drag || !drag.uid) return true
  if (drag.docPath && drag.docPath !== props.docPath) return false
  return drag.uid !== props.uid
}

function onDragOver(e: DragEvent): void {
  if (!node.value || !canAcceptDrag()) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  const zone = computeZone(e)
  if (dropZone.value !== zone) dropZone.value = zone
}

function onDragLeave(e: DragEvent): void {
  const current = e.currentTarget as HTMLElement | null
  const next = e.relatedTarget as Node | null
  if (current && next && current.contains(next)) return
  dropZone.value = ''
}

function onDrop(e: DragEvent): void {
  const zone = dropZone.value || computeZone(e)
  dropZone.value = ''
  if (!store || !node.value) return
  const payload = readPayload(e)
  if (!payload || !payload.uid) return
  const sourceDoc = payload.docPath || props.docPath
  if (sourceDoc !== props.docPath || payload.uid === props.uid) return
  const ok = store.moveNode(props.docPath, payload.uid, props.uid, zone, { allowRoot: true })
  if (dragState) {
    dragState.docPath = ''
    dragState.uid = ''
  }
  if (ok) emit('moved', { docPath: props.docPath, uid: payload.uid })
}

/* ------------------------------ 递归转发 ------------------------------ */

function forwardPick(docPath: string, uid: string): void {
  emit('pick', docPath, uid)
}

function forwardMenu(payload: NavMenuPayload): void {
  emit('menu', payload)
}

function forwardMoved(payload: NavMovedPayload): void {
  emit('moved', payload)
}
</script>

<template>
  <div
    v-if="node && visible"
    class="rl-nav-branch"
    role="treeitem"
    :aria-level="depth + 1"
    :aria-expanded="hasVisibleChildren ? !folded : undefined"
    :aria-selected="isActive ? 'true' : 'false'"
  >
    <div
      class="rl-nav-row"
      :class="{
        'is-active': isActive,
        'is-root': depth === 0,
        'is-leaf': !hasVisibleChildren,
        'is-folded': folded,
        'is-capped': capped,
        'is-search-hit': isHit,
        'is-search-ancestor': isSearchAncestor,
        'is-dragging': dragging,
        'is-drag-over': dropZone !== '',
      }"
      :data-uid="uid"
      :data-doc-path="docPath"
      :data-depth="depth"
      :data-drop-zone="dropZone || undefined"
      :style="rowStyle"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop.prevent.stop="onDrop"
      @contextmenu.prevent.stop="onContextMenu"
    >
      <button
        v-if="hasVisibleChildren && !forceOpen"
        type="button"
        class="rl-nav-node__fold"
        :class="{ 'is-folded': folded }"
        :aria-label="(folded ? '展开 ' : '折叠 ') + label"
        :aria-expanded="!folded"
        :title="folded ? '展开子条目' : '折叠子条目'"
        @click.stop="toggleFold"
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
      <span v-else-if="hasVisibleChildren" class="rl-nav-node__fold is-static" aria-hidden="true">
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
      </span>
      <span v-else class="rl-nav-node__fold-space" aria-hidden="true" />

      <button
        type="button"
        class="rl-nav-node"
        :class="{ 'is-active': isActive, 'is-hit': isHit }"
        :data-uid="uid"
        :data-kind="kind.kind"
        :data-weight="weight"
        :title="tooltip"
        :aria-current="isActive ? 'true' : undefined"
        draggable="true"
        @dragstart="onDragStart"
        @dragend="onDragEnd"
        @click="onClick"
      >
        <span v-if="depth > 0 && !hasVisibleChildren" class="rl-nav-node__dot" aria-hidden="true" />
        <span class="rl-nav-node__label">
          <template v-for="(seg, i) in segments" :key="i">
            <mark v-if="seg.mark" class="rl-nav-mark">{{ seg.text }}</mark>
            <template v-else>{{ seg.text }}</template>
          </template>
        </span>
        <span
          v-if="capped"
          class="rl-nav-depth"
          :aria-label="`第 ${depth + 1} 层`"
          :title="`第 ${depth + 1} 层`"
        >L{{ depth + 1 }}</span>
        <span
          v-if="weight !== 'standard'"
          class="rl-nav-weight"
          :class="`is-${weight}`"
          :title="`权重：${weightMeta.label}`"
        >
          <svg
            v-if="weight === 'core'"
            width="12"
            height="12"
            viewBox="0 0 12 12"
            aria-hidden="true"
          >
            <path d="M6 .9 7.42 4.58 11.1 6 7.42 7.42 6 11.1 4.58 7.42.9 6l3.68-1.42Z" fill="currentColor" />
            <circle cx="6" cy="6" r="1.2" fill="var(--rl-bg, var(--background-primary))" />
          </svg>
          <svg
            v-else-if="weight === 'key'"
            width="12"
            height="12"
            viewBox="0 0 12 12"
            aria-hidden="true"
          >
            <circle cx="6" cy="6" r="4.1" fill="none" stroke="currentColor" stroke-width="1.3" />
            <circle cx="6" cy="6" r="1.35" fill="currentColor" />
          </svg>
          <svg
            v-else-if="weight === 'accent'"
            width="12"
            height="12"
            viewBox="0 0 12 12"
            aria-hidden="true"
          >
            <path d="M3.9 2.2 6.9 6 3.9 9.8.9 6Z" fill="currentColor" />
            <path d="M8.7 3.2 11.4 6 8.7 8.8 6 6Z" fill="currentColor" opacity=".62" />
          </svg>
          <svg
            v-else-if="weight === 'trivial'"
            width="12"
            height="12"
            viewBox="0 0 12 12"
            aria-hidden="true"
          >
            <circle cx="4.4" cy="7.2" r="1.8" fill="currentColor" />
            <circle cx="9.2" cy="4" r="1" fill="currentColor" opacity=".75" />
            <circle cx="9.7" cy="8.8" r=".65" fill="currentColor" opacity=".55" />
          </svg>
          <svg v-else width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <circle cx="6" cy="6" r="2.2" fill="currentColor" />
          </svg>
        </span>
      </button>

      <button
        type="button"
        class="rl-nav-node__more"
        title="目录操作（聚焦 / 下钻 / 新建 / 删除）"
        :aria-label="`${label || '节点'} 的目录操作`"
        @click="onMoreClick"
      >⋯</button>
    </div>

    <div
      v-if="hasVisibleChildren && !folded"
      class="rl-nav-group"
      :class="{ 'no-guide': guideX == null }"
      :style="groupStyle"
      role="group"
    >
      <span v-if="guideX != null" class="rl-nav-guide" aria-hidden="true" />
      <NavNode
        v-for="row in visibleChildRows"
        :key="row.node.uid"
        :doc-path="docPath"
        :uid="row.node.uid"
        :depth="depth + 1"
        :path-index="row.pathIndex"
        @pick="forwardPick"
        @menu="forwardMenu"
        @moved="forwardMoved"
      />
    </div>
  </div>
</template>

<style scoped>
.rl-nav-branch {
  position: relative;
  min-width: 0;
}

.rl-nav-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 1px;
  min-width: 0;
  min-height: 28px;
  padding-left: var(--rl-nav-indent, calc(var(--rl-nav-depth, 0) * 10px));
  padding-right: 2px;
  border-radius: var(--rl-radius-s, 5px);
  color: var(--rl-text-muted, var(--text-muted, #666666));
  transition: background-color 0.12s ease, color 0.12s ease;
}

.rl-nav-row:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-nav-row.is-active {
  background: var(--rl-bg-active, var(--background-modifier-active-hover, var(--background-modifier-hover)));
  color: var(--rl-text, var(--text-normal, #222222));
  box-shadow: inset 2px 0 0 var(--rl-accent, var(--interactive-accent));
}

.rl-nav-row.is-dragging {
  opacity: 0.55;
}

.rl-nav-row[data-drop-zone='before'] {
  box-shadow: inset 0 2px 0 var(--rl-accent, var(--interactive-accent));
}

.rl-nav-row[data-drop-zone='after'] {
  box-shadow: inset 0 -2px 0 var(--rl-accent, var(--interactive-accent));
}

.rl-nav-row[data-drop-zone='inside'] {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 16%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 52%, transparent);
}

.rl-nav-row.is-search-hit {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 10%, transparent);
  box-shadow: inset 2px 0 0 color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 66%, transparent);
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-nav-row.is-search-ancestor .rl-nav-node__label {
  opacity: 0.8;
}

.rl-nav-node__fold,
.rl-nav-node__fold-space {
  flex: none;
  width: 16px;
  min-width: 16px;
  height: 26px;
}

.rl-nav-node__fold {
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font: inherit;
  cursor: pointer;
  border-radius: 4px;
}

.rl-nav-node__fold:hover {
  color: var(--rl-text, var(--text-normal, #222222));
  background: var(--rl-bg-hover, var(--background-modifier-hover));
}

.rl-nav-node__fold svg {
  transform: rotate(90deg);
  transition: transform 140ms ease;
}

.rl-nav-node__fold.is-folded svg {
  transform: none;
}

.rl-nav-node__fold.is-static {
  cursor: default;
  pointer-events: none;
}

.rl-nav-node__fold-space {
  display: block;
}

.rl-nav-node {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 4px;
  min-width: 0;
  min-height: 26px;
  padding: 4px 2px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
}

.rl-nav-node:focus-visible,
.rl-nav-node__fold:focus-visible,
.rl-nav-node__more:focus-visible {
  outline: 1px solid var(--rl-accent, var(--interactive-accent));
  outline-offset: -1px;
}

.rl-nav-row.is-root .rl-nav-node {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-nav-node__label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rl-nav-node__dot {
  flex: none;
  width: 3px;
  height: 3px;
  margin: 0 1px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.55;
}

.rl-nav-mark {
  padding: 0 2px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 30%, transparent);
  color: var(--rl-text, var(--text-normal, #222222));
  font-weight: 600;
}

.rl-nav-depth {
  flex: none;
  padding: 1px 3px;
  border-radius: 3px;
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font-size: 9px;
  font-style: normal;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}

.rl-nav-weight {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  margin-left: 1px;
  opacity: 0.88;
}

.rl-nav-weight.is-core {
  color: var(--lw-cyan, #47d7e8);
  opacity: 1;
  filter: drop-shadow(0 0 4px color-mix(in srgb, var(--lw-cyan, #47d7e8) 45%, transparent));
}

.rl-nav-weight.is-key {
  color: var(--lw-cyan-soft, #5ce1f2);
  opacity: 0.95;
}

.rl-nav-weight.is-accent {
  color: var(--lw-moon, #96b6ff);
  opacity: 0.72;
}

.rl-nav-weight.is-trivial {
  color: var(--lw-violet, #8c7bff);
  opacity: 0.58;
}

.rl-nav-node__more {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font: inherit;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.42;
}

.rl-nav-row:hover .rl-nav-node__more,
.rl-nav-row:focus-within .rl-nav-node__more,
.rl-nav-row.is-active .rl-nav-node__more {
  opacity: 0.95;
}

.rl-nav-node__more:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-nav-group {
  position: relative;
}

.rl-nav-guide {
  position: absolute;
  top: 2px;
  bottom: 3px;
  left: var(--rl-nav-guide-x, 12px);
  width: 1px;
  background: var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  opacity: 0.55;
  pointer-events: none;
  transition: background-color 140ms ease;
}

.rl-nav-branch:hover > .rl-nav-group > .rl-nav-guide {
  background: var(--rl-accent, var(--interactive-accent));
  opacity: 0.32;
}

.rl-nav-group:has(.rl-nav-row.is-active) > .rl-nav-guide {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 52%, transparent);
  opacity: 0.75;
}

@media (prefers-reduced-motion: reduce) {
  .rl-nav-row,
  .rl-nav-node__fold svg,
  .rl-nav-guide {
    transition: none;
  }
}
</style>
