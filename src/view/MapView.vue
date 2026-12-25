<script setup lang="ts">
/**
 * 视觉导图容器（MapView）—— 仅「层级导图」（原版「关系星系」不在插件范围内）。
 *
 * 结构：工具栏（模式 / 单侧-双侧排布 / 折线-曲线连线 / 按层级折叠 / 缩放百分比 / 适应视图 / 聚焦当前 / 内联编辑提示）
 *       + 层级导图画布（TreeMap） + 右侧条目摘要列（Inspector，可收起为 40px 细轨）。
 *
 * 状态读取：`state.view`、`state.status/error/saveError/conflict`、`state.activeDoc/activeIndex/activeUid`、
 * `state.ui.treeDirection/treeEdgeStyle`。视图/缩放/折叠的持久化由 TreeMap 经 store 动作完成（`setMapViewport`、
 * `toggleFold`、`foldToLevel`、`setTreeDirection`、`setTreeEdgeStyle`）；本组件只做工具栏编排与空/错状态展示。
 *
 * 缩放百分比、折叠层级、聚焦状态由 TreeMap 通过事件上报（`zoom-change` / `fold-change` / `focus-change`），
 * 工具栏命令经模板 ref 调用 TreeMap 暴露的局部操作方法（不涉及全局状态）。
 */

import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useLoreStore } from './lore-context'
import TreeMap from './TreeMap.vue'
import Inspector from './Inspector.vue'

interface FoldInfo {
  maxDepth: number
  level: number | null
}

interface FocusInfo {
  focused: boolean
  uid: string | null
}

const store = useLoreStore()
const treeMapRef = ref<InstanceType<typeof TreeMap> | null>(null)

const zoomPercent = ref(100)
const focusState = ref<FocusInfo>({ focused: false, uid: null })
const foldInfo = ref<FoldInfo>({ maxDepth: 1, level: Infinity })
const foldMenuOpen = ref(false)
const foldWrap = ref<HTMLElement | null>(null)
const inspectorCollapsed = ref(false)

/* ------------------------------ 派生状态 ------------------------------ */

/** 读取 state.view（供外层 / 调试标记；LoreShell 仅在 view === 'map' 时挂载本组件）。 */
const view = computed(() => store.state.view)
const status = computed(() => store.state.status)
const activeDoc = computed(() => store.state.activeDoc)
const activeUid = computed(() => store.state.activeUid)
const direction = computed(() => store.state.ui.treeDirection)
const edgeStyle = computed(() => store.state.ui.treeEdgeStyle)
const saveError = computed(() => store.state.saveError)
const conflict = computed(() => store.state.conflict)
const errorText = computed(() => store.state.error ?? '')

const isLoading = computed(() => status.value === 'idle' || status.value === 'loading')
const isError = computed(() => status.value === 'error')
const hasDoc = computed(() => status.value === 'ready' && !!activeDoc.value)
const isEmptyDoc = computed(() => hasDoc.value && (store.state.activeIndex?.live.length ?? 0) === 0)

const foldLabel = computed(() => {
  const level = foldInfo.value.level
  if (level === Infinity) return '全部展开'
  if (level === null) return '自定义'
  if (level === 0) return '全部折叠'
  return `展开至 ${level} 级`
})

const foldLevels = computed(() => {
  const max = Math.max(1, Math.floor(foldInfo.value.maxDepth || 1))
  return Array.from({ length: Math.min(max, 16) }, (_, i) => i + 1)
})

const focusActiveHere = computed(
  () => focusState.value.focused && !!activeUid.value && focusState.value.uid === activeUid.value
)
const focusLabel = computed(() => (focusActiveHere.value ? '退出聚焦' : '聚焦当前'))
const focusHint = computed(() => {
  if (!activeUid.value) return '先在导图或目录中选择一个条目'
  if (focusActiveHere.value) return '退出聚焦，回到设定集总览'
  return '把当前条目提升为中心卡片，聚焦它的子条目'
})
const editHint = '双击卡片或按 Enter / F2 编辑；编辑时 Ctrl+Enter 完成、Esc 取消；拖拽卡片侧边圆点可重排或重挂（前 / 后 / 内部）。'

/* ------------------------------ 工具栏动作 ------------------------------ */

function onFocusClick(): void {
  if (focusActiveHere.value) treeMapRef.value?.exitFocus()
  else treeMapRef.value?.focusActive()
}

function toggleFoldMenu(): void {
  foldMenuOpen.value = !foldMenuOpen.value
}

function applyFold(level: number): void {
  foldMenuOpen.value = false
  treeMapRef.value?.applyFoldLevel(level)
}

function closeFoldMenu(): void {
  foldMenuOpen.value = false
}

function onDocPointerDown(event: PointerEvent): void {
  if (!foldMenuOpen.value) return
  const target = event.target as HTMLElement | null
  if (target && foldWrap.value?.contains(target)) return
  foldMenuOpen.value = false
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && foldMenuOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    foldMenuOpen.value = false
  }
}

watch(foldMenuOpen, (open) => {
  if (open) {
    document.addEventListener('pointerdown', onDocPointerDown, true)
    window.addEventListener('keydown', onWindowKeydown, true)
  } else {
    document.removeEventListener('pointerdown', onDocPointerDown, true)
    window.removeEventListener('keydown', onWindowKeydown, true)
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  window.removeEventListener('keydown', onWindowKeydown, true)
})

/* ------------------------------ 空 / 错状态动作 ------------------------------ */

function retryLoad(): void {
  void store.reload()
}

function retrySave(): void {
  void store.save()
}

function resolveConflict(choice: 'reload' | 'overwrite'): void {
  void store.resolveConflict(choice)
}

function collapseInspector(): void {
  inspectorCollapsed.value = true
}

function expandInspector(): void {
  inspectorCollapsed.value = false
}

/* ------------------------------ 子组件事件 ------------------------------ */

function onZoomChange(percent: number): void {
  zoomPercent.value = Math.min(999, Math.max(1, Math.round(percent)))
}

function onFocusChange(payload: FocusInfo): void {
  focusState.value = payload
}

function onFoldChange(payload: FoldInfo): void {
  foldInfo.value = { maxDepth: Math.max(1, payload.maxDepth), level: payload.level }
}

/* 切换文档时重置工具栏显示的折叠层级默认值（TreeMap 会立即重新上报）。 */
watch(
  () => store.state.activeDocPath,
  () => {
    foldMenuOpen.value = false
    focusState.value = { focused: false, uid: null }
  }
)
</script>

<template>
  <div class="rl-map" :data-view="view" aria-label="视觉导图">
    <!-- 载入中 -->
    <div v-if="isLoading" class="rl-map__state is-loading" role="status" aria-live="polite">
      <span class="rl-map__spinner" aria-hidden="true" />
      <p class="rl-map__state-title">正在载入设定…</p>
      <p class="rl-map__state-desc">读取设定文件夹并解析节点树，请稍候。</p>
    </div>

    <!-- 载入失败 -->
    <div v-else-if="isError" class="rl-map__state is-error" role="alert">
      <p class="rl-map__state-title">设定工作台载入失败</p>
      <p class="rl-map__state-desc">{{ errorText || '读取设定笔记或插件数据时发生错误。' }}</p>
      <div class="rl-map__state-actions">
        <button class="rl-map__state-btn is-primary" type="button" @click="retryLoad">重新载入</button>
        <button v-if="store.state.error" class="rl-map__state-btn" type="button" @click="store.dismissError()">忽略</button>
      </div>
    </div>

    <!-- 空状态：没有设定集 -->
    <div v-else-if="!hasDoc" class="rl-map__state is-empty" role="status">
      <p class="rl-map__state-title">当前没有可显示的设定集</p>
      <p class="rl-map__state-desc">
        在设定文件夹中新建 Markdown 笔记后会自动出现在这里；也可以手动重新载入设定文件夹。
      </p>
      <div class="rl-map__state-actions">
        <button class="rl-map__state-btn is-primary" type="button" @click="retryLoad">重新载入</button>
      </div>
    </div>

    <!-- 导图主体 -->
    <template v-else>
      <!-- 错误提示条：外部修改冲突 / 写回失败（不遮挡工具栏与画布） -->
      <div v-if="conflict || saveError" class="rl-map__banners">
        <div v-if="conflict" class="rl-map__banner is-warn" role="alert">
          <span class="rl-map__banner-text">
            「{{ conflict.docPath }}」在外部被修改，存在写入冲突；本地修改尚未覆盖磁盘。
          </span>
          <button class="rl-map__banner-btn" type="button" @click="resolveConflict('reload')">重新载入</button>
          <button class="rl-map__banner-btn is-primary" type="button" @click="resolveConflict('overwrite')">以本地覆盖</button>
        </div>
        <div v-if="saveError" class="rl-map__banner is-error" role="alert">
          <span class="rl-map__banner-text">写回失败：{{ saveError }}</span>
          <button class="rl-map__banner-btn" type="button" @click="retrySave">重试保存</button>
          <button class="rl-map__banner-btn" type="button" @click="store.dismissSaveError()">忽略</button>
        </div>
      </div>

      <!-- 工具栏 -->
      <div class="rl-map__toolbar" role="toolbar" aria-label="视觉导图工具栏">
        <span
          class="rl-map__mode"
          role="tab"
          aria-selected="true"
          title="视觉导图：仅层级导图（原版「关系星系」不在插件范围内）"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="2.5" y="9.5" width="5" height="5" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.7" />
            <rect x="16.5" y="3" width="5" height="5" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.7" />
            <rect x="16.5" y="16" width="5" height="5" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.7" />
            <path
              d="M7.5 12h3.5c1.6 0 2-4.5 3.5-4.5h2M11 12c1.6 0 2 6.5 3.5 6.5h2"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
            />
          </svg>
          层级导图
        </span>

        <!-- 排布模式（单侧 / 双侧） -->
        <div class="rl-map__group" role="group" aria-label="分支排布">
          <button
            class="rl-map__btn"
            :class="{ 'is-active': direction === 'single' }"
            type="button"
            :aria-pressed="direction === 'single'"
            title="单侧排布：所有分支位于中心卡片右侧"
            @click="store.setTreeDirection('single')"
          >单侧</button>
          <button
            class="rl-map__btn"
            :class="{ 'is-active': direction === 'double' }"
            type="button"
            :aria-pressed="direction === 'double'"
            title="双侧排布：根条目交替分布于中心卡片左右两侧"
            @click="store.setTreeDirection('double')"
          >双侧</button>
        </div>

        <!-- 连线样式（肘形 / 曲线） -->
        <div class="rl-map__group" role="group" aria-label="连线样式">
          <button
            class="rl-map__btn"
            :class="{ 'is-active': edgeStyle === 'elbow' }"
            type="button"
            :aria-pressed="edgeStyle === 'elbow'"
            title="肘形连线"
            @click="store.setTreeEdgeStyle('elbow')"
          >折线</button>
          <button
            class="rl-map__btn"
            :class="{ 'is-active': edgeStyle === 'curve' }"
            type="button"
            :aria-pressed="edgeStyle === 'curve'"
            title="贝塞尔曲线连线"
            @click="store.setTreeEdgeStyle('curve')"
          >曲线</button>
        </div>

        <!-- 按层级折叠 -->
        <div ref="foldWrap" class="rl-map__fold-wrap">
          <button
            class="rl-map__btn"
            :class="{ 'is-active': foldMenuOpen }"
            type="button"
            aria-haspopup="menu"
            :aria-expanded="foldMenuOpen"
            title="按层级折叠或展开（与节点大纲共用折叠状态）"
            @click="toggleFoldMenu"
          >
            折叠：{{ foldLabel }}
            <span class="rl-map__caret" aria-hidden="true">▾</span>
          </button>
          <div v-if="foldMenuOpen" class="rl-map__fold-menu" role="menu" aria-label="按层级折叠展开">
            <button
              class="rl-map__fold-item"
              :class="{ 'is-active': foldInfo.level === 0 }"
              type="button"
              role="menuitemradio"
              :aria-checked="foldInfo.level === 0"
              @click="applyFold(0)"
            >全部折叠</button>
            <button
              v-for="level in foldLevels"
              :key="level"
              class="rl-map__fold-item"
              :class="{ 'is-active': foldInfo.level === level }"
              type="button"
              role="menuitemradio"
              :aria-checked="foldInfo.level === level"
              @click="applyFold(level)"
            >展开至 {{ level }} 级</button>
            <button
              class="rl-map__fold-item"
              :class="{ 'is-active': foldInfo.level === Infinity }"
              type="button"
              role="menuitemradio"
              :aria-checked="foldInfo.level === Infinity"
              @click="applyFold(Infinity)"
            >全部展开</button>
          </div>
        </div>

        <!-- 缩放百分比 -->
        <div class="rl-map__group" role="group" aria-label="缩放">
          <button
            class="rl-map__btn is-square"
            type="button"
            title="缩小"
            aria-label="缩小"
            @click="treeMapRef?.zoomOut()"
          >−</button>
          <button
            class="rl-map__btn is-zoom"
            type="button"
            title="恢复 100% 并居中当前条目（或中心卡片）"
            @click="treeMapRef?.zoomReset()"
          >{{ zoomPercent }}%</button>
          <button
            class="rl-map__btn is-square"
            type="button"
            title="放大"
            aria-label="放大"
            @click="treeMapRef?.zoomIn()"
          >+</button>
        </div>

        <button
          class="rl-map__btn"
          type="button"
          title="适应视图：完整显示当前导图范围"
          @click="treeMapRef?.fitAll()"
        >适应视图</button>
        <button
          class="rl-map__btn"
          :class="{ 'is-active': focusActiveHere }"
          type="button"
          :disabled="!activeUid"
          :title="focusHint"
          :aria-pressed="focusActiveHere"
          @click="onFocusClick"
        >{{ focusLabel }}</button>

        <span class="rl-map__hint" :title="editHint">双击卡片编辑 · Ctrl+Enter 完成 · Esc 取消 · 拖拽重挂</span>
      </div>

      <!-- 画布 + 右侧条目摘要列 -->
      <div class="rl-map__body">
        <div class="rl-map__stage">
          <TreeMap
            ref="treeMapRef"
            @zoom-change="onZoomChange"
            @focus-change="onFocusChange"
            @fold-change="onFoldChange"
          />
          <p v-if="isEmptyDoc" class="rl-map__empty-hint" role="status">
            「{{ activeDoc?.title || '未命名设定集' }}」还没有条目：切到「节点大纲」新增或导入后，导图会自动同步。
          </p>
        </div>

        <aside class="rl-map__inspector" :class="{ 'is-collapsed': inspectorCollapsed }" aria-label="条目摘要列">
          <Inspector v-if="!inspectorCollapsed" @collapse="collapseInspector" />
          <button
            v-else
            class="rl-map__rail rl-rail"
            type="button"
            title="展开条目摘要"
            aria-label="展开条目摘要"
            @click="expandInspector"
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
            <span class="rl-map__rail-text">条目摘要</span>
          </button>
        </aside>
      </div>
    </template>
  </div>
</template>

<style scoped>
.rl-map {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  position: relative;
  color: var(--rl-text, var(--text-normal, #222222));
  background: var(--rl-bg, var(--background-primary, #ffffff));
  font-family: var(--rl-font, var(--font-text, system-ui, sans-serif));
}

/* ------------------------------ 载入 / 错误 / 空状态 ------------------------------ */
.rl-map__state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px;
  text-align: center;
}
.rl-map__state-title {
  margin: 0;
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 15px;
  font-weight: 600;
}
.rl-map__state-desc {
  margin: 0;
  max-width: 44em;
  color: var(--rl-text-muted, #666666);
  font-size: 12.5px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.rl-map__state.is-error .rl-map__state-title {
  color: var(--text-error, #c0392b);
}
.rl-map__state-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}
.rl-map__state-btn {
  min-height: 30px;
  padding: 4px 14px;
  border: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  border-radius: 7px;
  background: var(--rl-bg, var(--background-primary, #ffffff));
  color: var(--rl-text, var(--text-normal, #222222));
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
}
.rl-map__state-btn:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
}
.rl-map__state-btn.is-primary {
  border-color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  background: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  color: var(--rl-on-accent, var(--text-on-accent, #ffffff));
  font-weight: 600;
}
.rl-map__state-btn.is-primary:hover {
  background: var(--rl-accent-hover, var(--interactive-accent-hover, #3b5bdb));
}
.rl-map__spinner {
  width: 22px;
  height: 22px;
  border: 2px solid color-mix(in srgb, var(--rl-text-muted, #666666) 30%, transparent);
  border-top-color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  border-radius: 50%;
  animation: rl-map-spin 0.9s linear infinite;
}
@keyframes rl-map-spin {
  to {
    transform: rotate(360deg);
  }
}

/* ------------------------------ 错误提示条 ------------------------------ */
.rl-map__banners {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 10px 0;
}
.rl-map__banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid color-mix(in srgb, var(--text-error, #c0392b) 45%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-error, #c0392b) 10%, var(--rl-bg, #ffffff));
  font-size: 12px;
  line-height: 1.5;
}
.rl-map__banner.is-warn {
  border-color: color-mix(in srgb, var(--color-orange, #d35400) 48%, transparent);
  background: color-mix(in srgb, var(--color-orange, #d35400) 10%, var(--rl-bg, #ffffff));
}
.rl-map__banner-text {
  flex: 1;
  min-width: 180px;
  color: var(--rl-text, var(--text-normal, #222222));
  overflow-wrap: anywhere;
}
.rl-map__banner-btn {
  min-height: 24px;
  padding: 2px 9px;
  border: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  border-radius: 5px;
  background: var(--rl-bg, var(--background-primary, #ffffff));
  color: var(--rl-text, var(--text-normal, #222222));
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.rl-map__banner-btn:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
}
.rl-map__banner-btn.is-primary {
  border-color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  font-weight: 600;
}

/* ------------------------------ 工具栏 ------------------------------ */
.rl-map__toolbar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  background: var(--rl-bg-secondary, var(--background-secondary, #f7f7f7));
}
.rl-map__mode {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border: 1px solid color-mix(in srgb, var(--rl-accent, #4c6ef5) 45%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--rl-accent, #4c6ef5) 10%, var(--rl-bg, #ffffff));
  color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  font-size: 12px;
  font-weight: 600;
  line-height: 1.6;
  white-space: nowrap;
}
.rl-map__group {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 2px;
  border: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  border-radius: 8px;
  background: var(--rl-bg, var(--background-primary, #ffffff));
}
.rl-map__group .rl-map__btn {
  border-color: transparent;
  background: transparent;
}
.rl-map__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 26px;
  padding: 2px 9px;
  border: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  border-radius: 6px;
  background: var(--rl-bg, var(--background-primary, #ffffff));
  color: var(--rl-text, var(--text-normal, #222222));
  font-family: inherit;
  font-size: 12px;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 130ms ease, border-color 130ms ease, color 130ms ease;
}
.rl-map__btn:hover:not(:disabled) {
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
}
.rl-map__btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.rl-map__btn.is-active {
  border-color: color-mix(in srgb, var(--rl-accent, #4c6ef5) 65%, transparent);
  background: color-mix(in srgb, var(--rl-accent, #4c6ef5) 14%, var(--rl-bg, #ffffff));
  color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  font-weight: 600;
}
.rl-map__btn.is-square {
  width: 26px;
  padding: 2px 0;
  font-size: 14px;
  line-height: 1;
}
.rl-map__btn.is-zoom {
  min-width: 54px;
  font-variant-numeric: tabular-nums;
}
.rl-map__caret {
  font-size: 9px;
  opacity: 0.7;
}

/* 按层级折叠下拉菜单（相对工具栏按钮定位；非浮层单例） */
.rl-map__fold-wrap {
  position: relative;
}
.rl-map__fold-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  min-width: 150px;
  padding: 4px;
  border: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  border-radius: 8px;
  background: var(--rl-bg, var(--background-primary, #ffffff));
  box-shadow: var(--rl-shadow-l, 0 10px 28px rgba(0, 0, 0, 0.22));
}
.rl-map__fold-item {
  display: flex;
  align-items: center;
  padding: 5px 9px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--rl-text, var(--text-normal, #222222));
  font-family: inherit;
  font-size: 12px;
  line-height: 1.5;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
.rl-map__fold-item:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
}
.rl-map__fold-item.is-active {
  color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  font-weight: 600;
}
.rl-map__fold-item.is-active::before {
  content: '✓';
  margin-right: 6px;
  font-size: 11px;
}

.rl-map__hint {
  margin-left: auto;
  color: var(--rl-text-muted, #666666);
  font-size: 11px;
  line-height: 1.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

/* ------------------------------ 主体：画布 + 摘要列 ------------------------------ */
.rl-map__body {
  flex: 1;
  display: flex;
  min-height: 0;
  min-width: 0;
}
.rl-map__stage {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.rl-map__empty-hint {
  position: absolute;
  left: 14px;
  bottom: 14px;
  z-index: 4;
  margin: 0;
  max-width: min(420px, calc(100% - 140px));
  padding: 6px 10px;
  border: 1px dashed var(--rl-border-strong, var(--background-modifier-border-hover, #b0b0b0));
  border-radius: 8px;
  background: color-mix(in srgb, var(--rl-bg, #ffffff) 88%, transparent);
  color: var(--rl-text-muted, #666666);
  font-size: 12px;
  line-height: 1.6;
  pointer-events: none;
}

.rl-map__inspector {
  flex: none;
  display: flex;
  flex-direction: column;
  width: var(--rl-map-inspector-w, 320px);
  max-width: 44%;
  min-width: 0;
  min-height: 0;
  border-left: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  background: var(--rl-bg, var(--background-primary, #ffffff));
  transition: width 160ms ease;
}
.rl-map__inspector.is-collapsed {
  width: 40px;
}
.rl-map__rail {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  width: 100%;
  padding: 12px 0;
  border: 0;
  background: transparent;
  color: var(--rl-text-muted, #666666);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}
.rl-map__rail:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
  color: var(--rl-text, var(--text-normal, #222222));
}
.rl-map__rail-text {
  writing-mode: vertical-rl;
  letter-spacing: 0.18em;
  white-space: nowrap;
}

/* 窄窗口：摘要列收窄，避免挤压画布 */
@media (max-width: 1023px) {
  .rl-map__inspector {
    width: 264px;
  }
  .rl-map__hint {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .rl-map__spinner {
    animation: none;
  }
  .rl-map__inspector,
  .rl-map__btn {
    transition: none;
  }
}
</style>
