<script setup lang="ts">
/**
 * 标签与权重面板（全局单例浮层，零 props 容器；移植自桌面端 `src/components/MubuTagPanel.vue`）。
 *
 * 读 `state.overlays.tagPanel`（`{ target: { docPath, uid }, x, y }`）+ `getNode(target)` / `meta.tagMeta` /
 * `effectiveWeightOf`；动作 `setNodeTags` / `setNodeWeight` / `createTag` / `setTagWeight`。
 *
 * - 条目权重分段选择器（五档来自 `core/weights.ts::ENTRY_WEIGHTS`：核心 / 关键 / 标准 / 点缀 / 末节，
 *   图标由 `WeightIcon.vue` 按同一份元数据绘制，颜色 `meta.color` 与 `--lw-*` 变量一致）：
 *   点击档位 → `setNodeWeight(docPath, uid, w)`；点回「由标签派生」的档位 → `setNodeWeight(..., null)` 清除显式覆盖，
 *   恢复跟随标签推导；「跟随标签」快捷按钮同样清除显式覆盖。
 * - 标签池 = `meta.tagMeta` 键 ∪ 所有节点已用标签（去重，按创建时间升序、同时间按名称）：
 *   彩色卡片（`tagColor(name)`，非标准权重带 `WeightIcon` 微图标）；点击卡片 → 应用/取消（`setNodeTags`）；
 *   右键或「···」→ 展开该标签的权重编辑器 → `setTagWeight(name, w)`。
 * - 超出 9 个标签折叠为「显示全部（N 个）」；创建栏输入标签名 + 选择重要度 → `createTag` 并立即绑定到当前条目
 *   （重名标签则同步权重并选中已有标签）。
 * - 浮层用 `FloatingLayer`（`position: fixed`，视口坐标 = `x/y`；拖动 → `moveOverlay('tagPanel', x, y)`）；
 *   点外部 / `Esc` 由 FloatingLayer 通知后调用 `closeTagPanel()`。输入法组合输入时回车不创建（`isComposing`）。
 */
import { computed, defineComponent, h, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type { EntryWeight } from '../core/types'
import { MAX_TAG_LENGTH, MAX_TAGS_PER_NODE } from '../core/constants'
import { normalizeTagName, tagColor } from '../core/tags'
import {
  DEFAULT_ENTRY_WEIGHT,
  ENTRY_WEIGHTS,
  deriveWeightFromTags,
  entryWeightMeta,
  isValidEntryWeight,
  tagMetaCreatedAt,
  tagMetaWeight,
  tagWeightOf,
} from '../core/weights'
import { useLoreStore } from './lore-context'
import FloatingLayer from './components/FloatingLayer.vue'

/** 本地内联关闭图标（与桌面端 `OIcon.vue` 的 close 同路径；组件自包含，不依赖外部图标文件）。 */
const ICON_PATHS: Record<string, string> = {
  close: '<path d="M6 6l12 12"/><path d="M18 6L6 18"/>',
}

const OIcon = defineComponent({
  name: 'RlOIcon',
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
        innerHTML: ICON_PATHS[props.name] || '',
      })
  },
})

/**
 * 本地内联五档权重徽标（与桌面端 `LoreWeightIcon.vue` 逐路径一致；颜色走 `--lw-*` 变量，
 * 由 `styles/main.css` 的 `.rl-root` / `.theme-light .rl-root` 提供亮/暗覆盖；五档定义来自 `core/weights.ts`）。
 */
const WEIGHT_PATHS: Record<EntryWeight, string> = {
  core: '<path d="M8 .6V15.4M.6 8H15.4" stroke="var(--lw-cyan, #47D7E8)" stroke-width="1" opacity=".86"/><path d="M8 2.1L9.8 6.2L13.9 8L9.8 9.8L8 13.9L6.2 9.8L2.1 8L6.2 6.2Z" fill="var(--lw-core-fill, #04070D)" stroke="var(--lw-white, #EAF3FF)" stroke-width="1.15"/><path d="M8 5.4L10.6 8L8 10.6L5.4 8Z" stroke="var(--lw-cyan, #47D7E8)" stroke-width="1"/>',
  key: '<ellipse cx="8" cy="8" rx="6.8" ry="2.2" transform="rotate(-26 8 8)" stroke="var(--lw-cyan, #47D7E8)" stroke-width="1.15"/><circle cx="8" cy="8" r="3.8" fill="var(--lw-core-fill, #060E1C)" stroke="var(--lw-dim, rgba(159, 180, 204, 0.52))" stroke-width=".85"/><path d="M4.7 9.2A3.8 3.8 0 0 1 9.6 4.4A3.1 3.1 0 0 0 4.7 9.2Z" fill="var(--lw-white, #EAF3FF)"/><circle cx="13.2" cy="5.8" r="1.25" fill="var(--lw-white, #EAF3FF)"/>',
  standard:
    '<path d="M8 2.0V14.0L3.9 8Z" fill="var(--lw-white, #EAF3FF)"/><path d="M8 2.0L12.1 8L8 14.0Z" fill="var(--lw-cyan-soft, #5CE1F2)" opacity=".50"/><path d="M8 2.0L12.1 8L8 14.0L3.9 8Z" stroke="var(--lw-white, #EAF3FF)" stroke-width=".95"/>',
  accent:
    '<path d="M8 1.9L9.8 8L8 14.1L6.2 8Z" transform="rotate(-28 8 8)" fill="var(--lw-violet, #8C7BFF)" fill-opacity=".42" stroke="var(--lw-moon, #96B6FF)" stroke-width=".95"/><path d="M8 1.9L9.8 8L8 14.1L6.2 8Z" transform="rotate(28 8 8)" fill="var(--lw-white, #EAF3FF)" fill-opacity=".55" stroke="var(--lw-white, #EAF3FF)" stroke-width=".95"/><path d="M8 6.1L9.9 8L8 9.9L6.1 8Z" fill="var(--lw-white, #FFFFFF)"/>',
  trivial:
    '<path d="M3.4 6.4A4.9 4.9 0 0 1 9.6 3.4" stroke="var(--lw-white, #EAF3FF)" stroke-width="1.25" stroke-linecap="round"/><path d="M12.6 9.6A4.9 4.9 0 0 1 6.4 12.6" stroke="var(--lw-cyan, #47D7E8)" stroke-width="1.25" stroke-linecap="round"/><circle cx="8" cy="8" r="1.8" fill="var(--lw-white, #FFFFFF)"/>',
}

const WeightIcon = defineComponent({
  name: 'RlWeightIcon',
  props: {
    weight: { type: String as PropType<EntryWeight>, required: true },
    size: { type: Number, default: 12 },
  },
  setup(props) {
    return () => {
      const id = entryWeightMeta(props.weight).id
      return h('svg', {
        class: `rl-weight-icon is-${id}`,
        width: props.size,
        height: props.size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        style: 'flex:none;vertical-align:-1.5px',
        innerHTML: WEIGHT_PATHS[id] || '',
      })
    }
  },
})

interface TagPoolItem {
  name: string
  color: string
  /** 使用该标签的节点数（全库统计；仅存在于 tagMeta 时为 0）。 */
  count: number
  createdAt: number
  weight: EntryWeight
}

/** 标签池最多直接展示 9 张卡片，其余折叠。 */
const MAX_VISIBLE = 9

const store = useLoreStore()

const panel = computed(() => store.state.overlays.tagPanel)
const docPath = computed(() => panel.value?.target.docPath ?? null)
const uid = computed(() => panel.value?.target.uid ?? null)

const node = computed(() => {
  const dp = docPath.value
  const id = uid.value
  return dp && id ? store.getNode(dp, id) : null
})

const nodeTitle = computed(() => {
  const text = String(node.value?.text || '').trim()
  return text || '（空节点）'
})

const nodeTags = computed<string[]>(() => node.value?.tags ?? [])

/** 五档权重元数据（展示顺序：核心 → 关键 → 标准 → 点缀 → 末节）。 */
const weights = ENTRY_WEIGHTS

const derivedWeight = computed<EntryWeight>(() =>
  deriveWeightFromTags(nodeTags.value, store.state.meta.tagMeta)
)
const hasExplicitWeight = computed(() => isValidEntryWeight(node.value?.weight))
const effectiveWeight = computed<EntryWeight>(() => {
  const dp = docPath.value
  const id = uid.value
  return dp && id ? store.effectiveWeightOf(dp, id) : DEFAULT_ENTRY_WEIGHT
})
const effectiveMeta = computed(() => entryWeightMeta(effectiveWeight.value))

/** 标签池：tagMeta 键 ∪ 所有节点已用标签；按创建时间升序、同时间按名称。 */
const pool = computed<TagPoolItem[]>(() => {
  const counts = new Map<string, number>()
  for (const doc of store.state.docs) {
    for (const n of doc.nodes) {
      for (const tag of n.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
  }
  const tagMeta = store.state.meta.tagMeta
  const names = new Set<string>(Object.keys(tagMeta))
  for (const name of counts.keys()) names.add(name)
  const items: TagPoolItem[] = []
  for (const name of names) {
    const entry = tagMeta[name]
    items.push({
      name,
      color: tagColor(name),
      count: counts.get(name) ?? 0,
      createdAt: tagMetaCreatedAt(entry),
      weight: tagMetaWeight(entry),
    })
  }
  return items.sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name))
})

const expanded = ref(false)
const shown = computed<TagPoolItem[]>(() => (expanded.value ? pool.value : pool.value.slice(0, MAX_VISIBLE)))

const input = ref('')
const newTagWeight = ref<EntryWeight>(DEFAULT_ENTRY_WEIGHT)
const editingTag = ref('')
const editingTagWeight = computed<EntryWeight>(() =>
  editingTag.value ? tagWeightOf(store.state.meta.tagMeta, editingTag.value) : DEFAULT_ENTRY_WEIGHT
)
/** 内联提示（创建失败 / 绑定上限 / 权重保存失败等）。 */
const message = ref('')

// 面板重新打开（target 为新对象）时重置本地 UI 状态；拖动（moveOverlay 保留同一 target 引用）不重置。
watch(
  () => store.state.overlays.tagPanel?.target ?? null,
  (target) => {
    if (!target) return
    expanded.value = false
    input.value = ''
    newTagWeight.value = DEFAULT_ENTRY_WEIGHT
    editingTag.value = ''
    message.value = ''
  }
)

// 目标节点被删除 / 文档关闭导致找不到节点时，自动关闭残留浮层。
watch(
  () => Boolean(panel.value) && !node.value,
  (stale) => {
    if (stale) store.closeTagPanel()
  }
)

function isOn(name: string): boolean {
  return nodeTags.value.includes(name)
}

function cardStyle(name: string): Record<string, string> {
  const on = isOn(name)
  const c = tagColor(name)
  return {
    color: c,
    borderColor: `color-mix(in srgb, ${c} ${on ? 55 : 30}%, transparent)`,
    background: `color-mix(in srgb, ${c} ${on ? 15 : 6}%, transparent)`,
  }
}

function cardTitle(t: TagPoolItem): string {
  const weightText = t.weight !== 'standard' ? ` · ${entryWeightMeta(t.weight).label}` : ''
  const action = isOn(t.name) ? '已选，点击取消；右键编辑权重' : '点击选用；右键编辑权重'
  return `${t.name}${weightText} · ${t.count} 个节点（${action}）`
}

/** 选择条目权重：点回由标签派生的档位 → 传 null 清除显式覆盖；否则写入显式权重。 */
async function pickEntryWeight(weight: EntryWeight): Promise<void> {
  const dp = docPath.value
  const id = uid.value
  if (!dp || !id) return
  message.value = ''
  const next = weight === derivedWeight.value ? null : weight
  const ok = await store.setNodeWeight(dp, id, next)
  if (!ok) message.value = '无法设置条目权重（保存失败或当前只读）'
}

/** 清除显式覆盖，恢复跟随标签推导。 */
async function resetEntryWeight(): Promise<void> {
  const dp = docPath.value
  const id = uid.value
  if (!dp || !id) return
  message.value = ''
  const ok = await store.setNodeWeight(dp, id, null)
  if (!ok) message.value = '无法恢复跟随标签（保存失败或当前只读）'
}

/** 点击标签卡片 → 应用 / 取消绑定（即时落库）。 */
async function toggleTag(name: string): Promise<void> {
  const dp = docPath.value
  const id = uid.value
  if (!dp || !id) return
  const cur = nodeTags.value
  const on = cur.includes(name)
  if (!on && cur.length >= MAX_TAGS_PER_NODE) {
    message.value = `每个条目最多绑定 ${MAX_TAGS_PER_NODE} 个标签`
    return
  }
  const next = on ? cur.filter((x) => x !== name) : [...cur, name]
  message.value = ''
  const ok = await store.setNodeTags(dp, id, next)
  if (!ok) message.value = '无法更新标签绑定（保存失败或当前只读）'
}

function toggleEditTag(name: string): void {
  editingTag.value = editingTag.value === name ? '' : name
  message.value = ''
}

/** 修改标签池中某标签的权重（`setTagWeight`；影响所有绑定该标签且未显式覆盖的条目）。 */
async function pickTagWeight(weight: EntryWeight): Promise<void> {
  const name = editingTag.value
  if (!name) return
  message.value = ''
  await store.setTagWeight(name, weight)
}

/** 创建标签并指定权重，然后立即绑定到当前条目（同名标签同步权重并沿用已有标签）。 */
async function create(): Promise<void> {
  const dp = docPath.value
  const id = uid.value
  if (!dp || !id) return
  const name = normalizeTagName(input.value)
  if (!name) return
  message.value = ''
  const existed = store.state.meta.tagMeta[name] !== undefined
  const created = await store.createTag(name, newTagWeight.value)
  if (!created && !existed) {
    message.value = '无法创建标签（保存失败或当前只读）'
    return
  }
  const cur = nodeTags.value
  if (!cur.includes(name)) {
    if (cur.length >= MAX_TAGS_PER_NODE) {
      message.value = `每个条目最多绑定 ${MAX_TAGS_PER_NODE} 个标签（标签已创建）`
      return
    }
    const ok = await store.setNodeTags(dp, id, [...cur, name])
    if (!ok) {
      message.value = '标签已创建，但无法绑定到当前条目'
      return
    }
  }
  input.value = ''
  newTagWeight.value = DEFAULT_ENTRY_WEIGHT
}

function onMove(x: number, y: number): void {
  store.moveOverlay('tagPanel', x, y)
}

function close(): void {
  store.closeTagPanel()
}

function onKeydownEnter(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  e.preventDefault()
  void create()
}
</script>

<template>
  <FloatingLayer
    v-if="panel && node"
    :x="panel.x"
    :y="panel.y"
    :width="352"
    :min-width="300"
    draggable
    :close-on-outside="true"
    :close-on-esc="true"
    layer-key="tagPanel"
    :z-index="1010"
    @move="onMove"
    @close="close"
  >
    <section class="rl-tag-panel" role="dialog" aria-label="标签与权重" @contextmenu.prevent>
      <header class="rl-tag-panel__head" title="按住拖动面板">
        <span class="rl-tag-panel__grip" aria-hidden="true">⠿</span>
        <span class="rl-tag-panel__title" :title="nodeTitle">标签 · {{ nodeTitle }}</span>
        <button type="button" class="rl-tag-panel__close" title="关闭（Esc）" aria-label="关闭标签面板" @click="close">
          <OIcon name="close" :size="14" />
        </button>
      </header>

      <div class="rl-tag-panel__body">
        <!-- 条目权重：跟随标签派生 vs 显式覆盖 -->
        <div class="rl-tag-panel__label">
          <span>条目权重</span>
          <span class="rl-tag-panel__hint">
            <template v-if="hasExplicitWeight">
              单独指定 ·
              <button type="button" class="rl-tag-panel__link" @click="resetEntryWeight">跟随标签</button>
            </template>
            <template v-else-if="derivedWeight !== 'standard'">
              由标签推导（{{ entryWeightMeta(derivedWeight).label }}）
            </template>
            <template v-else>默认标准</template>
          </span>
        </div>
        <div class="rl-tag-panel__weights" role="radiogroup" aria-label="条目权重">
          <button
            v-for="w in weights"
            :key="w.id"
            type="button"
            role="radio"
            class="rl-tag-panel__weight-btn"
            :class="[`is-${w.id}`, { 'is-active': effectiveWeight === w.id }]"
            :aria-checked="effectiveWeight === w.id"
            :title="`${w.label}（${w.concept}）`"
            @click="pickEntryWeight(w.id)"
          >
            <WeightIcon :weight="w.id" :size="12" />
            <span class="rl-tag-panel__weight-label">{{ w.label }}</span>
          </button>
        </div>
        <p class="rl-tag-panel__subhint" :title="effectiveMeta.concept">
          当前生效：{{ effectiveMeta.label }}<template v-if="hasExplicitWeight">（显式覆盖）</template>
          <template v-else-if="derivedWeight !== 'standard'">（跟随标签）</template>
        </p>

        <!-- 标签池 -->
        <div class="rl-tag-panel__label">
          <span>选择标签</span>
          <span class="rl-tag-panel__hint">已选 {{ nodeTags.length }} / 共 {{ pool.length }} · 右键改权重</span>
        </div>
        <div class="rl-tag-panel__box">
          <div v-if="pool.length" class="rl-tag-panel__grid">
            <div
              v-for="t in shown"
              :key="t.name"
              class="rl-tag-panel__card-wrap"
              :class="{ 'is-editing': editingTag === t.name }"
            >
              <button
                type="button"
                class="rl-tag-panel__card"
                :class="{ 'is-on': isOn(t.name) }"
                :style="cardStyle(t.name)"
                :title="cardTitle(t)"
                @click="toggleTag(t.name)"
                @contextmenu.prevent.stop="toggleEditTag(t.name)"
              >
                <WeightIcon
                  v-if="t.weight !== 'standard'"
                  :weight="t.weight"
                  :size="11"
                  class="rl-tag-panel__card-wi"
                />
                <span class="rl-tag-panel__card-name">{{ t.name }}</span>
              </button>
              <button
                type="button"
                class="rl-tag-panel__card-edit"
                :class="{ 'is-active': editingTag === t.name }"
                :title="`编辑「${t.name}」的权重`"
                :aria-label="`编辑「${t.name}」的权重`"
                @click.stop="toggleEditTag(t.name)"
              >···</button>
            </div>
          </div>
          <div v-else class="rl-tag-panel__empty">暂无标签，用下方创建栏新建</div>

          <div v-if="editingTag" class="rl-tag-panel__tag-editor">
            <div class="rl-tag-panel__tag-editor-head">
              <span>「{{ editingTag }}」权重</span>
              <button type="button" class="rl-tag-panel__link" @click="editingTag = ''">完成</button>
            </div>
            <div class="rl-tag-panel__weights is-compact" role="radiogroup" :aria-label="`编辑标签「${editingTag}」权重`">
              <button
                v-for="w in weights"
                :key="w.id"
                type="button"
                role="radio"
                class="rl-tag-panel__weight-btn"
                :class="[`is-${w.id}`, { 'is-active': editingTagWeight === w.id }]"
                :aria-checked="editingTagWeight === w.id"
                :title="`标签权重：${w.label}（${w.concept}）`"
                @click="pickTagWeight(w.id)"
              >
                <WeightIcon :weight="w.id" :size="11" />
                <span class="rl-tag-panel__weight-label">{{ w.label }}</span>
              </button>
            </div>
          </div>

          <button
            v-if="pool.length > MAX_VISIBLE"
            type="button"
            class="rl-tag-panel__more"
            @click="expanded = !expanded"
          >
            {{ expanded ? '▴ 收起' : `▾ 显示全部（${pool.length} 个）` }}
          </button>
        </div>

        <!-- 新建标签 -->
        <div class="rl-tag-panel__label">
          <span>新建标签</span>
          <span class="rl-tag-panel__hint">附带重要度：{{ entryWeightMeta(newTagWeight).label }}</span>
        </div>
        <div class="rl-tag-panel__weights is-compact" role="radiogroup" aria-label="新建标签重要度">
          <button
            v-for="w in weights"
            :key="w.id"
            type="button"
            role="radio"
            class="rl-tag-panel__weight-btn"
            :class="[`is-${w.id}`, { 'is-active': newTagWeight === w.id }]"
            :aria-checked="newTagWeight === w.id"
            :title="`新建标签重要度：${w.label}（${w.concept}）`"
            @click="newTagWeight = w.id"
          >
            <WeightIcon :weight="w.id" :size="11" />
            <span class="rl-tag-panel__weight-label">{{ w.label }}</span>
          </button>
        </div>
        <div class="rl-tag-panel__create">
          <input
            v-model="input"
            class="rl-input rl-tag-panel__input"
            type="text"
            :maxlength="MAX_TAG_LENGTH"
            placeholder="输入标签名，回车或点「创建」"
            spellcheck="false"
            aria-label="新建标签名"
            @keydown.enter="onKeydownEnter"
          />
          <button
            type="button"
            class="rl-btn rl-btn--primary"
            :disabled="!input.trim()"
            @click="create"
          >创建</button>
        </div>

        <p v-if="message" class="rl-tag-panel__message" role="alert">{{ message }}</p>
      </div>
    </section>
  </FloatingLayer>
</template>

<style scoped>
.rl-tag-panel {
  display: flex;
  flex-direction: column;
  width: 352px;
  max-width: calc(100vw - 16px);
  max-height: min(620px, calc(100vh - 24px));
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-l, 12px);
  background: var(--rl-bg);
  box-shadow: var(--rl-shadow-l);
  color: var(--rl-text);
  font-family: var(--rl-font);
  font-size: 12.5px;
  user-select: none;
  overflow: hidden;
}

.rl-tag-panel__head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--rl-border);
  background: var(--rl-bg-secondary);
  cursor: move;
}

.rl-tag-panel__grip {
  flex: none;
  color: var(--rl-text-faint);
  font-size: 12px;
  letter-spacing: -1px;
}

.rl-tag-panel__title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rl-text);
  font-size: 12.5px;
  font-weight: 600;
}

.rl-tag-panel__close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text-muted);
  cursor: pointer;
}

.rl-tag-panel__close:hover {
  color: var(--rl-text);
  background: var(--rl-bg-hover);
}

.rl-tag-panel__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
}

.rl-tag-panel__label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  color: var(--rl-text-muted);
  font-size: 11px;
}

.rl-tag-panel__hint {
  color: var(--rl-text-faint);
  text-align: right;
}

.rl-tag-panel__subhint {
  margin: -2px 0 2px;
  color: var(--rl-text-faint);
  font-size: 10.5px;
  line-height: 1.5;
}

.rl-tag-panel__link {
  padding: 0;
  border: none;
  background: none;
  color: var(--rl-accent);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.rl-tag-panel__link:hover {
  color: var(--rl-accent-hover, var(--rl-accent));
}

.rl-tag-panel__weights {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m, 8px);
  background: var(--rl-bg-secondary);
}

.rl-tag-panel__weights.is-compact {
  gap: 2px;
  padding: 2px;
}

.rl-tag-panel__weight-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 0;
  padding: 4px 3px;
  border: 1px solid transparent;
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text-muted);
  font: inherit;
  font-size: 11px;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.rl-tag-panel__weights.is-compact .rl-tag-panel__weight-btn {
  padding: 3px 2px;
  font-size: 10.5px;
}

.rl-tag-panel__weight-btn:hover {
  color: var(--rl-text);
  background: var(--rl-bg-hover);
}

.rl-tag-panel__weight-btn:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: 1px;
}

.rl-tag-panel__weight-btn.is-active {
  color: var(--rl-text);
  font-weight: 600;
  border-color: color-mix(in srgb, var(--rl-accent) 58%, transparent);
  background: color-mix(in srgb, var(--rl-accent) 14%, transparent);
}

.rl-tag-panel__weight-btn.is-active.is-core,
.rl-tag-panel__weight-btn.is-active.is-key {
  border-color: color-mix(in srgb, var(--lw-cyan, #47d7e8) 68%, transparent);
  background: color-mix(in srgb, var(--lw-cyan, #47d7e8) 16%, transparent);
}

.rl-tag-panel__weight-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rl-tag-panel__box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m, 8px);
  background: var(--rl-bg-secondary);
}

.rl-tag-panel__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.rl-tag-panel__card-wrap {
  position: relative;
  display: flex;
  min-width: 0;
}

.rl-tag-panel__card {
  flex: 1;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 3px 16px 3px 6px;
  border: 1px solid transparent;
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  font: inherit;
  font-size: 11.5px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
  opacity: 0.68;
  transition: opacity 0.12s ease, filter 0.12s ease;
}

.rl-tag-panel__card:hover {
  opacity: 1;
  filter: brightness(1.1);
}

.rl-tag-panel__card.is-on {
  opacity: 1;
  font-weight: 600;
}

.rl-tag-panel__card:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: 1px;
}

.rl-tag-panel__card-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rl-tag-panel__card-wi {
  flex: none;
}

.rl-tag-panel__card-edit {
  position: absolute;
  top: 50%;
  right: 2px;
  width: 15px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--rl-text-muted);
  font-size: 10px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transform: translateY(-50%);
  transition: opacity 0.12s ease, background-color 0.12s ease, color 0.12s ease;
}

.rl-tag-panel__card-wrap:hover .rl-tag-panel__card-edit,
.rl-tag-panel__card-wrap:focus-within .rl-tag-panel__card-edit,
.rl-tag-panel__card-edit.is-active {
  opacity: 0.85;
}

.rl-tag-panel__card-edit:hover,
.rl-tag-panel__card-edit.is-active {
  opacity: 1;
  color: var(--rl-text);
  background: var(--rl-bg-hover);
}

.rl-tag-panel__tag-editor {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 6px;
  border-top: 1px dashed var(--rl-border);
}

.rl-tag-panel__tag-editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--rl-text-muted);
  font-size: 10.5px;
}

.rl-tag-panel__empty {
  padding: 6px 2px;
  color: var(--rl-text-muted);
  font-size: 11.5px;
  text-align: center;
}

.rl-tag-panel__more {
  padding: 3px 0 1px;
  border: none;
  border-top: 1px dashed var(--rl-border);
  background: none;
  color: var(--rl-text-muted);
  font: inherit;
  font-size: 11.5px;
  text-align: center;
  cursor: pointer;
}

.rl-tag-panel__more:hover {
  color: var(--rl-text);
}

.rl-tag-panel__create {
  display: flex;
  gap: 6px;
}

.rl-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 4px 8px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s, 4px);
  background: var(--rl-bg);
  color: var(--rl-text);
  font: inherit;
  font-size: 12px;
}

.rl-input:focus {
  outline: 1px solid var(--rl-accent);
  outline-offset: 0;
}

.rl-input::placeholder {
  color: var(--rl-text-faint);
}

.rl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text);
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.rl-btn:hover:not(:disabled) {
  background: var(--rl-bg-hover);
}

.rl-btn:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: 1px;
}

.rl-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.rl-btn--primary {
  border-color: color-mix(in srgb, var(--rl-accent) 62%, var(--rl-border));
  background: color-mix(in srgb, var(--rl-accent) 14%, transparent);
  font-weight: 600;
}

.rl-btn--primary:hover:not(:disabled) {
  border-color: var(--rl-accent);
  background: color-mix(in srgb, var(--rl-accent) 22%, transparent);
}

.rl-tag-panel__message {
  margin: 0;
  color: var(--text-error, var(--rl-text-muted));
  font-size: 11px;
  line-height: 1.5;
}
</style>
