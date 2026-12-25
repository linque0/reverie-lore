<script setup lang="ts">
/**
 * 浮层宿主组件（纯展示 + 交互，无 store 依赖；契约见 docs/CONTRACTS.md 5.1 / 3.4）。
 *
 * 职责：
 * - `Teleport to="body"`，根节点写 `.rl-root.rl-portal.rl-floating`，继承 `--rl-*` / `--lw-*` 主题变量；
 * - 以视口坐标（`x` / `y`，即 clientX / clientY）定位，自动夹在视口内（四周 8px 安全边距）；
 * - `draggable` 时按住空白处拖动，实时 emit `move(x, y)`（已夹紧的坐标，父级可直接写回 store）；
 * - `closeOnOutside` 时点击浮层外部 emit `close('outside')`；`closeOnEsc` 时按 Esc（仅最上层浮层响应）emit `close('esc')`；
 * - 插槽内带 `data-rl-close` 的元素被点击时 emit `close('button')`（可选约定）。
 *
 * 说明：Esc 只由 z-index 最高（同层取后挂载）的浮层处理并阻止继续冒泡，从而满足契约 3.4 的关闭顺序
 * （contextMenu 1000 → peek 990；linkPicker 1020 最高；tagPanel / relationPanel 1010）。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

defineOptions({ name: 'RlFloatingLayer', inheritAttrs: false })

interface FloatingLayerProps {
  x: number
  y: number
  width?: number
  height?: number
  minWidth?: number
  draggable?: boolean
  closeOnOutside?: boolean
  closeOnEsc?: boolean
  layerKey?: string
  zIndex?: number
}

const props = withDefaults(defineProps<FloatingLayerProps>(), {
  width: undefined,
  height: undefined,
  minWidth: undefined,
  draggable: false,
  closeOnOutside: true,
  closeOnEsc: true,
  layerKey: '',
  zIndex: 1010,
})

const emit = defineEmits<{
  (e: 'move', x: number, y: number): void
  (e: 'close', reason: 'outside' | 'esc' | 'button'): void
}>()

/* ------------------------------ 浮层层级栈（模块级单例） ------------------------------ */

interface LayerEntry {
  id: number
  getZ: () => number
}

const openLayers: LayerEntry[] = []
let layerSeq = 0

/* ------------------------------ 元素与视口测量 ------------------------------ */

const VIEWPORT_PAD = 8
const INTERACTIVE_SELECTOR =
  'input, textarea, select, option, button, a[href], [contenteditable="true"], [data-rl-no-drag], [data-no-drag]'

const layerId = ++layerSeq
const rootEl = ref<HTMLElement | null>(null)
const localPos = ref<{ x: number; y: number } | null>(null)
const dragging = ref(false)
const measured = ref({ w: 0, h: 0 })
const viewport = ref({
  w: typeof window === 'undefined' ? 1440 : window.innerWidth,
  h: typeof window === 'undefined' ? 900 : window.innerHeight,
})

let resizeObserver: ResizeObserver | null = null
let measureFrame = 0
let dragOrigin: { pointerX: number; pointerY: number; startX: number; startY: number } | null = null
let prevUserSelect: string | null = null

const effectiveZ = computed(() =>
  typeof props.zIndex === 'number' && Number.isFinite(props.zIndex) ? Math.round(props.zIndex) : 1010
)

function clampToViewport(x: number, y: number): { x: number; y: number } {
  const w = measured.value.w || (typeof props.width === 'number' ? props.width : 0)
  const h = measured.value.h || (typeof props.height === 'number' ? props.height : 0)
  const maxX = Math.max(VIEWPORT_PAD, viewport.value.w - w - VIEWPORT_PAD)
  const maxY = Math.max(VIEWPORT_PAD, viewport.value.h - h - VIEWPORT_PAD)
  const nx = Number.isFinite(x) ? x : VIEWPORT_PAD
  const ny = Number.isFinite(y) ? y : VIEWPORT_PAD
  return {
    x: Math.min(Math.max(VIEWPORT_PAD, Math.round(nx)), maxX),
    y: Math.min(Math.max(VIEWPORT_PAD, Math.round(ny)), maxY),
  }
}

/** 实际渲染位置：拖动中/拖动后使用本地坐标；否则使用父级传入并夹紧后的坐标。 */
const shown = computed(() => clampToViewport(localPos.value?.x ?? props.x, localPos.value?.y ?? props.y))

const rootStyle = computed<Record<string, string | number | undefined>>(() => ({
  position: 'fixed',
  left: `${shown.value.x}px`,
  top: `${shown.value.y}px`,
  width: typeof props.width === 'number' ? `${props.width}px` : undefined,
  height: typeof props.height === 'number' ? `${props.height}px` : undefined,
  minWidth: typeof props.minWidth === 'number' ? `${props.minWidth}px` : undefined,
  zIndex: effectiveZ.value,
}))

function syncMetrics(): void {
  if (typeof window !== 'undefined') {
    viewport.value = { w: window.innerWidth, h: window.innerHeight }
  }
  const el = rootEl.value
  if (!el) return
  const w = el.offsetWidth
  const h = el.offsetHeight
  if (w !== measured.value.w || h !== measured.value.h) measured.value = { w, h }
}

function scheduleMeasure(): void {
  if (typeof requestAnimationFrame !== 'function') {
    syncMetrics()
    return
  }
  if (measureFrame) return
  measureFrame = requestAnimationFrame(() => {
    measureFrame = 0
    syncMetrics()
  })
}

/* ------------------------------ 父级坐标变化：清掉本地拖动覆盖 ------------------------------ */

watch(
  () => [props.x, props.y] as const,
  ([nx, ny]) => {
    if (dragging.value) return
    const local = localPos.value
    if (local && local.x === nx && local.y === ny) return
    // 父级坐标变化（例如外部重新定位 / 切换目标）时以父级为准
    if (local) localPos.value = null
  }
)

/* ------------------------------ 拖动 ------------------------------ */

function startDrag(e: PointerEvent): void {
  if (!props.draggable || e.button !== 0) return
  const target = e.target as HTMLElement | null
  if (target?.closest(INTERACTIVE_SELECTOR)) return
  // 正在浮层内选中文字时不抢占拖动（浮层之外的编辑器选区不影响面板拖动）
  const selection = typeof window.getSelection === 'function' ? window.getSelection() : null
  if (
    selection &&
    selection.toString() &&
    rootEl.value &&
    selection.anchorNode &&
    rootEl.value.contains(selection.anchorNode)
  ) {
    return
  }
  e.preventDefault()
  const origin = shown.value
  dragOrigin = { pointerX: e.clientX, pointerY: e.clientY, startX: origin.x, startY: origin.y }
  dragging.value = true
  localPos.value = origin
  try {
    ;(e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId)
  } catch {
    // 某些环境不支持 pointer capture：退回普通 pointermove
  }
  prevUserSelect = document.body.style.userSelect
  document.body.style.userSelect = 'none'
  // 指针捕获不可用 / 指针释放到窗口外时的兜底
  window.addEventListener('pointerup', onWindowPointerEnd)
  window.addEventListener('pointercancel', onWindowPointerEnd)
}

function moveDrag(e: PointerEvent): void {
  const origin = dragOrigin
  if (!dragging.value || !origin) return
  e.preventDefault()
  const next = clampToViewport(
    origin.startX + (e.clientX - origin.pointerX),
    origin.startY + (e.clientY - origin.pointerY)
  )
  localPos.value = next
  emit('move', next.x, next.y)
}

function onWindowPointerEnd(): void {
  endDrag()
}

function endDrag(e?: PointerEvent): void {
  window.removeEventListener('pointerup', onWindowPointerEnd)
  window.removeEventListener('pointercancel', onWindowPointerEnd)
  if (!dragging.value) return
  dragging.value = false
  dragOrigin = null
  if (e && typeof e.pointerId === 'number') {
    try {
      ;(e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId)
    } catch {
      // 未捕获时忽略
    }
  }
  if (prevUserSelect !== null) {
    document.body.style.userSelect = prevUserSelect
    prevUserSelect = null
  }
}

/* ------------------------------ 关闭：外部点击 / Esc / data-rl-close ------------------------------ */

function onDocPointerDown(e: Event): void {
  if (!props.closeOnOutside) return
  const el = rootEl.value
  const target = e.target as Node | null
  if (!el || !target) return
  if (el.contains(target)) return
  emit('close', 'outside')
}

function isTopLayer(): boolean {
  const myZ = effectiveZ.value
  for (const entry of openLayers) {
    if (entry.id === layerId) continue
    const z = entry.getZ()
    if (z > myZ || (z === myZ && entry.id > layerId)) return false
  }
  return true
}

function onDocKeydown(e: KeyboardEvent): void {
  if (!props.closeOnEsc) return
  if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
  if (e.altKey || e.ctrlKey || e.metaKey) return
  if (!isTopLayer()) return
  e.preventDefault()
  e.stopPropagation()
  emit('close', 'esc')
}

function onRootClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null
  if (target?.closest('[data-rl-close]')) emit('close', 'button')
}

function closeLayer(reason: 'outside' | 'esc' | 'button'): void {
  emit('close', reason)
}

/* ------------------------------ 生命周期 ------------------------------ */

onMounted(() => {
  openLayers.push({ id: layerId, getZ: () => effectiveZ.value })
  syncMetrics()
  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    try {
      resizeObserver = new ResizeObserver(() => scheduleMeasure())
      resizeObserver.observe(rootEl.value)
    } catch {
      resizeObserver = null
    }
  }
  window.addEventListener('resize', scheduleMeasure, { passive: true })
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('keydown', onDocKeydown)
})

onBeforeUnmount(() => {
  endDrag()
  const idx = openLayers.findIndex((entry) => entry.id === layerId)
  if (idx >= 0) openLayers.splice(idx, 1)
  if (resizeObserver) {
    try {
      resizeObserver.disconnect()
    } catch {
      // ignore
    }
    resizeObserver = null
  }
  if (measureFrame && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(measureFrame)
    measureFrame = 0
  }
  window.removeEventListener('resize', scheduleMeasure)
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onDocKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div
      ref="rootEl"
      v-bind="$attrs"
      class="rl-root rl-portal rl-floating"
      :class="{ 'is-draggable': draggable, 'is-dragging': dragging }"
      :data-layer-key="layerKey || undefined"
      :style="rootStyle"
      @pointerdown="startDrag"
      @pointermove="moveDrag"
      @pointerup="endDrag"
      @pointercancel="endDrag"
      @click="onRootClick"
    >
      <slot :close="closeLayer" :dragging="dragging" />
    </div>
  </Teleport>
</template>

<style scoped>
.rl-floating {
  box-sizing: border-box;
  /* 视口极小时不溢出；具体面板的宽度优先由 width 属性与自身样式决定 */
  max-width: calc(100vw - 16px);
  max-height: calc(100vh - 16px);
  outline: none;
}

.rl-floating.is-dragging {
  user-select: none;
  -webkit-user-select: none;
}

@media (prefers-reduced-motion: reduce) {
  .rl-floating {
    scroll-behavior: auto;
  }
}
</style>
