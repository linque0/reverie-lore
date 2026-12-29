<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 关联关系行（纯展示组件，移植自桌面端 `src/components/LoreRelRows.vue`）。
 *
 * 行结构：[类型 pill（同色胶囊 + 图标）] [方向 →/←] [对端标题] [描述] [填充] [× 或跳转图标]。
 * 使用方（链接与引用面板 / 关系设置面板 / 摘要列）各自决定 pick / remove 的处理：
 * - pick(view)：点击行（跳转 / 切换详情）；调用方传 `clickable=false` 时行不可点；
 * - remove(id)：行尾 ×（仅 `removable`）；由调用方调 `store.removeRelation(id)`；
 * - hover(view | null)：悬停联动（供调用方回传 `hoverId` 做跨列表高亮）。
 *
 * 契约：docs/CONTRACTS.md ⑤ 5.1 `components/RelationRows.vue`（props/emits 一致）+ 第 ⑥ 节 `.rl-` 命名与
 * `.rl-chip.is-relation` 类名；颜色走 `view.color`（= `relColor(label)`，与标签同一套 hash 取色），
 * 图标走 `view.icon`（`relIconFor(label)`，未知回落 `link`）。失效目标（`resolved=false`）以 `失效` 徽标提示。
 */
import { defineComponent, h, ref } from 'vue'
import type { LoreRelationView } from '../core/types'
import { relColor, relIconFor, relKindLabel } from '../core/relations'

/**
 * 本地内联图标（24 viewBox / 1.5px 描边 / 继承 currentColor；与桌面端 `OIcon.vue` 同路径）。
 * 只收录关系类型预设与行尾跳转用到的图标，组件自包含、不依赖外部图标文件。
 */
const REL_ICON_PATHS: Record<string, string> = {
  'map-pin':
    '<path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z"/><circle cx="7.5" cy="7.5" r="1"/>',
  landmark:
    '<path d="M3 21h18"/><path d="M5 21V11"/><path d="M9.6 21V11"/><path d="M14.4 21V11"/><path d="M19 21V11"/><path d="M12 3l9 5H3z"/>',
  megaphone: '<path d="M3 11v2a1 1 0 0 0 1 1h2l9 5V5L6 10H4a1 1 0 0 0-1 1z"/><path d="M18 9.5a4 4 0 0 1 0 5"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7"/>',
  external:
    '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M20 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h6"/>',
}

const OIcon = defineComponent({
  name: 'RlRelIcon',
  props: {
    name: { type: String, required: true },
    size: { type: Number, default: 14 },
  },
  setup(props) {
    return () =>
      h('svg', {
        class: 'rl-oicon',
        width: props.size,
        height: props.size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 1.5,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
        style: 'flex:none;vertical-align:-0.18em',
        innerHTML: REL_ICON_PATHS[props.name] || '',
      })
  },
})

const props = withDefaults(
  defineProps<{
    /** 关系视图列表（出向在前、入向在后，来自 `relationsOf` / `state.activeRelations`）。 */
    items?: LoreRelationView[]
    /** 紧凑模式：不显示行尾「跳转」图标（窄面板）。 */
    compact?: boolean
    /** 可删除：行尾显示 ×。 */
    removable?: boolean
    /** 行是否可点；默认 true。 */
    clickable?: boolean
    /** 预聚焦的关系 id（关系面板 focusRelationId）：高亮该关系的行。 */
    focusId?: string | null
    /** 外部联动高亮的关系 id（例如引用面板 / 摘要列的悬停联动）。 */
    hoverId?: string | null
  }>(),
  {
    items: () => [],
    compact: false,
    removable: false,
    clickable: true,
    focusId: null,
    hoverId: null,
  }
)

const emit = defineEmits<{
  (e: 'pick', view: LoreRelationView): void
  (e: 'remove', id: string): void
  (e: 'hover', view: LoreRelationView | null): void
}>()

/** 行内悬停高亮（本地）；与外部 hoverId / focusId 合并判断。 */
const hoveredKey = ref('')

function rowKey(view: LoreRelationView): string {
  return `${view.relation.id}:${view.direction}`
}

function isHighlighted(view: LoreRelationView): boolean {
  if (hoveredKey.value && hoveredKey.value === rowKey(view)) return true
  if (props.focusId && props.focusId === view.relation.id) return true
  if (props.hoverId && props.hoverId === view.relation.id) return true
  return false
}

/** 关系类型 pill 样式：与标签同一套 hash 取色（同色胶囊 + 边框 + 弱底色）。 */
function kindStyle(view: LoreRelationView): Record<string, string> {
  const color = view.color || relColor(view.label)
  return {
    color,
    borderColor: `color-mix(in srgb, ${color} 42%, transparent)`,
    background: `color-mix(in srgb, ${color} 9%, transparent)`,
  }
}

function iconOf(view: LoreRelationView): string {
  return view.icon || relIconFor(view.label)
}

function otherLabel(view: LoreRelationView): string {
  return view.otherTitle || relKindLabel(view.other.kind)
}

/** 行的读屏说明：类型 · 对端标题 · 对端副标题 · 描述；失效目标追加提示。 */
function rowTitle(view: LoreRelationView): string {
  const parts: string[] = []
  if (view.label) parts.push(view.label)
  if (view.otherTitle) parts.push(view.otherTitle)
  if (view.otherSubtitle) parts.push(view.otherSubtitle)
  if (view.description) parts.push(view.description)
  if (!view.resolved) parts.push('目标已失效（可在关系面板中删除该关系）')
  return parts.join(' · ')
}

function rowAria(view: LoreRelationView): string {
  const dir = view.direction === 'out' ? '出向' : '入向'
  const stale = view.resolved ? '' : '（目标已失效）'
  const desc = view.description ? `，${view.description}` : ''
  return `${dir}关系 ${view.label}：${otherLabel(view)}${stale}${desc}`
}

function pick(view: LoreRelationView): void {
  if (!props.clickable) return
  emit('pick', view)
}

function remove(view: LoreRelationView): void {
  emit('remove', view.relation.id)
}

function onEnter(view: LoreRelationView): void {
  hoveredKey.value = rowKey(view)
  emit('hover', view)
}

function onLeave(view: LoreRelationView): void {
  if (hoveredKey.value === rowKey(view)) hoveredKey.value = ''
  emit('hover', null)
}
</script>

<template>
  <div class="rl-rel-rows" :class="{ 'is-compact': compact }">
    <div
      v-for="view in items"
      :key="rowKey(view)"
      class="rl-rel-row"
      :class="{
        'is-compact': compact,
        'is-static': !clickable,
        'is-on': isHighlighted(view),
        'is-unresolved': !view.resolved,
      }"
      :data-relation-id="view.relation.id"
      :data-direction="view.direction"
      :aria-description="rowTitle(view)"
      :role="clickable ? 'button' : undefined"
      :tabindex="clickable ? 0 : undefined"
      v-label="rowAria(view)"
      @click="pick(view)"
      @keydown.enter.self.prevent="pick(view)"
      @keydown.space.self.prevent="pick(view)"
      @mouseenter="onEnter(view)"
      @mouseleave="onLeave(view)"
    >
      <span class="rl-chip is-relation rl-rel-row__kind" :style="kindStyle(view)">
        <OIcon :name="iconOf(view)" :size="11" />
        <span class="rl-rel-row__kind-label">{{ view.label }}</span>
      </span>
      <span class="rl-rel-row__dir" aria-hidden="true">{{ view.direction === 'out' ? '→' : '←' }}</span>
      <span class="rl-rel-row__other">{{ otherLabel(view) }}</span>
      <span
        v-if="!view.resolved"
        class="rl-rel-row__stale"
        aria-description="目标已失效（可在关系面板中删除该关系）"
      >失效</span>
      <span v-if="view.description" class="rl-rel-row__desc">{{ view.description }}</span>
      <span class="rl-rel-row__fill" aria-hidden="true" />
      <button
        v-if="removable"
        type="button"
        class="rl-rel-row__remove"
        v-label="'解除与「' + otherLabel(view) + '」的' + view.label + '关系'"
        @click.stop="remove(view)"
      >×</button>
      <OIcon v-else-if="!compact" class="rl-rel-row__go" name="external" :size="11" />
    </div>
  </div>
</template>

<style scoped>
.rl-rel-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.rl-rel-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 4px 6px;
  border-radius: var(--rl-radius-s, 4px);
  color: var(--rl-text);
  font-size: 12.5px;
  line-height: 1.5;
  cursor: pointer;
  outline: none;
  transition: background-color 0.12s ease;
}

.rl-rel-row:hover,
.rl-rel-row.is-on {
  background: var(--rl-bg-hover);
}

.rl-rel-row:focus-visible {
  box-shadow: 0 0 0 1px var(--rl-accent);
}

.rl-rel-row.is-static {
  cursor: default;
}

.rl-rel-row.is-unresolved .rl-rel-row__other {
  color: var(--rl-text-faint);
}

.rl-chip.is-relation {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  max-width: 100%;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: var(--rl-radius-s, 4px);
  font-size: 11px;
  line-height: 17px;
  white-space: nowrap;
}

.rl-rel-row__kind {
  flex: none;
  max-width: 132px;
}

.rl-rel-row__kind-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rl-rel-row__dir {
  flex: none;
  color: var(--rl-text-faint);
  font-size: 11px;
}

.rl-rel-row__other {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: var(--rl-text);
}

.rl-rel-row__stale {
  flex: none;
  padding: 0 4px;
  border: 1px solid var(--rl-border-strong);
  border-radius: var(--rl-radius-s, 4px);
  color: var(--rl-text-faint);
  font-size: 10px;
  line-height: 16px;
  white-space: nowrap;
}

.rl-rel-row__desc {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rl-text-muted);
  font-size: 11.5px;
}

.rl-rel-row__fill {
  flex: 1 1 auto;
  min-width: 0;
}

.rl-rel-row__remove {
  flex: none;
  padding: 0 4px;
  border: none;
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text-muted);
  font-size: 14px;
  line-height: 1.3;
  cursor: pointer;
}

.rl-rel-row__remove:hover {
  color: var(--rl-text);
  background: var(--rl-bg-active);
}

.rl-rel-row__go {
  flex: none;
  color: var(--rl-text-faint);
}

.rl-rel-rows.is-compact .rl-rel-row {
  padding: 3px 5px;
  gap: 5px;
}
</style>
