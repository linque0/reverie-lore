<script setup lang="ts">
/**
 * 阅读视图 · 同级条目列（零 props 容器，移植自桌面端 `src/components/skins/latent/lore/LoreEntryList.vue`）。
 *
 * 内容：父条目名、同级数量、标签筛选下拉、条目卡（权重图标 / 标题 / 叶子摘要 / 标签 / 关系数）、新建条目、收起。
 * 数据来源：直接读 `useLoreStore()` 的 `state.activeDocPath / activeNode / activeUid / activeIndex / meta / docs`；
 * 与节点大纲一致（同一份 `indexes[docPath]`、`meta.relations`、`effectiveWeightOf`）。
 *
 * 叶子摘要算法（`descOf`，与桌面端 `LoreEntryList.vue` 的 `descOf` 逐行等价，向下最多两层）：
 * - 从目标条目出发收集「没有子节点的直接子条目」文字作为叶子（level 0）；
 * - 有子节点的直接子条目，其文字在 level 0 记入 titles（仅当没有叶子时兜底）；
 * - 仅当 level < 1 时继续向下一层收集（level 1）的叶子文字；不再深入第三层；
 * - 结果 = `(leaves.join(' ') || titles.join(' ')).slice(0, SUMMARY_TEXT_MAX_LENGTH)`，为空时回退父级名 /「顶层条目」。
 * 空文字子条目直接跳过（不递归）。截断长度取 `core/constants.ts::SUMMARY_TEXT_MAX_LENGTH`（90）。
 */
import { computed, defineComponent, h, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type { EntryWeight, LoreNode, LoreRelationEndpoint } from '../core/types'
import { loreChildren } from '../core/tree'
import { sameEndpoint } from '../core/relations'
import { SUMMARY_TEXT_MAX_LENGTH } from '../core/constants'
import { tagColor } from '../core/tags'
import { entryWeightMeta, tagWeightOf } from '../core/weights'
import { useLoreStore } from './lore-context'

/**
 * 本地内联图标（24 viewBox / 1.5px 描边 / 继承 currentColor；与桌面端 `OIcon.vue` 同路径）。
 * 本组件只用到 rows / caret-right；组件自包含，不依赖外部图标文件。
 */
const ICON_PATHS: Record<string, string> = {
  rows: '<path d="M4 5h16"/><path d="M4 12h16"/><path d="M4 19h16"/>',
  'caret-right': '<path d="M9 6l6 6-6 6"/>',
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
 * 由 `styles/main.css` 的 `.rl-root` / `.theme-light .rl-root` 提供亮/暗覆盖）。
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

const store = useLoreStore()
const emit = defineEmits<{ (e: 'collapse'): void }>()

const tagFilter = ref('')
const actionError = ref('')

const docPath = computed(() => store.state.activeDocPath)
const activeUid = computed(() => store.state.activeUid)
const index = computed(() => store.state.activeIndex)
const allSiblings = computed<LoreNode[]>(() => {
  const idx = index.value
  if (!idx) return []
  const n = store.state.activeNode
  // 有当前条目 → 它的父层（parentId === null 时为根级）；无当前条目 → 根级条目。
  return loreChildren(idx, n ? n.parentId : null)
})

/** 父条目（当前条目的父节点；顶层条目为 null）。 */
const parent = computed<LoreNode | null>(() => {
  const path = store.state.activePath
  return path.length >= 2 ? path[path.length - 2] : null
})

/** 同级条目上出现过的全部标签（去重、字典序），供筛选下拉使用。 */
const tagsOfSet = computed<string[]>(() => {
  const seen = new Set<string>()
  for (const s of allSiblings.value) {
    for (const t of s.tags ?? []) seen.add(t)
  }
  return [...seen].sort((a, b) => a.localeCompare(b))
})

const siblings = computed<LoreNode[]>(() =>
  tagFilter.value
    ? allSiblings.value.filter((s) => (s.tags ?? []).includes(tagFilter.value))
    : allSiblings.value
)

// 同级集合变化后，失效的标签筛选自动复位到「全部标签」。
watch(tagsOfSet, (tags) => {
  if (tagFilter.value && !tags.includes(tagFilter.value)) tagFilter.value = ''
})

const parentName = computed(() => {
  const n = store.state.activeNode
  const p = parent.value
  if (!n || !p) return '顶层条目'
  return titleOf(p)
})

/** 条目展示标题：纯文本优先；图片节点展示「（图片）」；空节点展示「（空节点）」。 */
function titleOf(n: LoreNode | null | undefined): string {
  if (!n) return '（空节点）'
  const text = String(n.text || '').trim()
  if (text) return text
  return (n.images?.length ?? 0) > 0 ? '（图片）' : '（空节点）'
}

/**
 * 叶子摘要（向下最多两层）：见文件头注释。与桌面端 `LoreEntryList.vue` 的 `descOf` 等价。
 */
function descOf(n: LoreNode): string {
  const idx = index.value
  if (!idx) return n.parentId ? parentName.value : '顶层条目'
  const leaves: string[] = []
  const titles: string[] = []
  const childrenOf = (uid: string): LoreNode[] => idx.children.get(uid) ?? []
  const collect = (parentUid: string, level: number): void => {
    for (const c of childrenOf(parentUid)) {
      const text = String(c.text || '').trim()
      if (!text) continue
      if (!childrenOf(c.uid).length) {
        leaves.push(text)
        continue
      }
      if (level === 0) titles.push(text)
      if (level < 1) collect(c.uid, level + 1)
    }
  }
  collect(n.uid, 0)
  return (
    (leaves.join(' ') || titles.join(' ')).slice(0, SUMMARY_TEXT_MAX_LENGTH) ||
    (n.parentId ? parentName.value : '顶层条目')
  )
}

/** 条目生效权重（显式优先，否则标签推导；与大纲一致）。 */
function weightOf(n: LoreNode): EntryWeight {
  const dp = docPath.value
  return dp ? store.effectiveWeightOf(dp, n.uid) : 'standard'
}

/** 标签权重（标签池 tagMeta；缺失按标准）。 */
function tagWeight(tag: string): EntryWeight {
  return tagWeightOf(store.state.meta.tagMeta, tag)
}

/** 标签配色（与桌面端同一 FNV-1a hash 取色）。 */
function tagStyle(tag: string): Record<string, string> {
  const c = tagColor(tag)
  return {
    color: c,
    borderColor: `color-mix(in srgb, ${c} 42%, transparent)`,
    background: `color-mix(in srgb, ${c} 9%, transparent)`,
  }
}

/** 条目的关联关系数（出向 + 入向，按节点块 ID 端点统计，与 `relationsOf` 同口径）。 */
function relCountOf(n: LoreNode): number {
  const dp = docPath.value
  if (!dp || !n.blockId) return 0
  const ep: LoreRelationEndpoint = { kind: 'node', docPath: dp, blockId: n.blockId }
  let count = 0
  for (const r of store.state.meta.relations) {
    if (sameEndpoint(r.from, ep) || sameEndpoint(r.to, ep)) count += 1
  }
  return count
}

/** 点击条目卡：同步切换当前条目（保持阅读视图；写入导航历史并请求定位）。 */
function pick(n: LoreNode): void {
  const dp = docPath.value
  if (!dp) return
  store.selectNode(dp, n.uid)
}

/** 新建条目：与当前条目同级（插在它之后）；无当前条目时追加到文档级末尾。 */
function build(): void {
  const dp = docPath.value
  if (!dp) return
  const n = store.state.activeNode
  const uid = n ? store.addSibling(dp, n.uid, 'after', '新节点') : store.addRoot(dp, '新节点')
  if (!uid) {
    actionError.value = '无法在这一层新建条目（该位置在 Markdown 中无法表示）'
    return
  }
  actionError.value = ''
  store.selectNode(dp, uid)
}

/** 收起同级条目列：由外壳决定宽档收成细轨，还是窄档关闭抽屉。 */
function collapse(): void {
  emit('collapse')
}
</script>

<template>
  <div class="rl-sibling" role="region" aria-label="同级条目">
    <header class="rl-sibling__head">
      <div class="rl-sibling__context">
        <span>同级条目</span>
        <span class="rl-sibling__dot" aria-hidden="true" />
        <span>{{ siblings.length }} 项</span>
      </div>
      <div class="rl-sibling__title-row">
        <h2 class="rl-sibling__title" :title="parentName">{{ parentName }}</h2>
        <button
          type="button"
          class="rl-icon-btn rl-sibling__collapse"
          title="收起条目列表"
          aria-label="收起同级条目列表"
          @click="collapse"
        >
          <OIcon name="caret-right" :size="14" />
        </button>
      </div>
      <div class="rl-sibling__filter">
        <OIcon name="rows" :size="12" />
        <select v-model="tagFilter" class="rl-sibling__select" aria-label="按标签筛选同级条目">
          <option value="">全部标签</option>
          <option v-for="t in tagsOfSet" :key="t" :value="t">{{ t }}</option>
        </select>
      </div>
    </header>

    <div class="rl-sibling__entries">
      <button
        v-for="s in siblings"
        :key="s.uid"
        type="button"
        class="rl-sibling__entry"
        :class="{ 'is-selected': s.uid === activeUid }"
        :aria-current="s.uid === activeUid ? 'true' : undefined"
        :title="titleOf(s)"
        @click="pick(s)"
      >
        <span class="rl-sibling__entry-head">
          <span class="rl-sibling__entry-title">
            <WeightIcon
              v-if="weightOf(s) !== 'standard'"
              :weight="weightOf(s)"
              :size="12"
              class="rl-sibling__entry-weight"
            />
            <span class="rl-sibling__entry-text">{{ titleOf(s) }}</span>
          </span>
          <OIcon v-if="s.uid === activeUid" name="caret-right" :size="12" class="rl-sibling__entry-caret" />
        </span>
        <span class="rl-sibling__desc">{{ descOf(s) }}</span>
        <span class="rl-sibling__meta">
          <span
            v-for="t in (s.tags || []).slice(0, 2)"
            :key="t"
            class="rl-chip is-tag rl-sibling__tag"
            :style="tagStyle(t)"
          >
            <WeightIcon v-if="tagWeight(t) !== 'standard'" :weight="tagWeight(t)" :size="10" />
            <span class="rl-sibling__tag-name">{{ t }}</span>
          </span>
          <span class="rl-sibling__rel-count">{{ relCountOf(s) }} 关联</span>
        </span>
      </button>
      <p v-if="!siblings.length" class="rl-sibling__empty">这一层没有匹配的条目</p>
    </div>

    <footer class="rl-sibling__bottom">
      <p v-if="actionError" class="rl-sibling__error" role="alert">{{ actionError }}</p>
      <button
        type="button"
        class="rl-btn rl-btn--primary rl-btn--block"
        :disabled="!docPath"
        title="在当前层级新建一个条目"
        @click="build"
      >
        ＋ 新建条目
      </button>
    </footer>
  </div>
</template>

<style scoped>
.rl-sibling {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  color: var(--rl-text);
  background: var(--rl-bg);
}

.rl-sibling__head {
  flex: none;
  padding: 18px 18px 12px;
  border-bottom: 1px solid var(--rl-border);
}

.rl-sibling__context {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--rl-text-muted);
  font-size: 11px;
  letter-spacing: 0.04em;
}

.rl-sibling__dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--rl-text-faint);
}

.rl-sibling__title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.rl-sibling__title {
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rl-text);
  font-size: 20px;
  font-weight: 600;
  line-height: 1.4;
}

.rl-icon-btn {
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
  transition: background-color 0.12s ease, color 0.12s ease;
}

.rl-icon-btn:hover {
  color: var(--rl-text);
  background: var(--rl-bg-hover);
}

.rl-icon-btn:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: 1px;
}

.rl-sibling__filter {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 14px;
  color: var(--rl-text-muted);
  font-size: 11px;
}

.rl-sibling__select {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 4px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s, 4px);
  background: var(--rl-bg);
  color: var(--rl-text);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.rl-sibling__select:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: 1px;
}

.rl-sibling__entries {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.rl-sibling__entry {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding: 14px 18px;
  border: none;
  border-bottom: 1px solid var(--rl-border);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.rl-sibling__entry:hover {
  background: var(--rl-bg-hover);
}

.rl-sibling__entry.is-selected {
  background: var(--rl-bg-active);
}

.rl-sibling__entry.is-selected::before {
  content: '';
  position: absolute;
  top: 14px;
  bottom: 14px;
  left: 0;
  width: 2px;
  background: var(--rl-accent);
}

.rl-sibling__entry:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: -2px;
}

.rl-sibling__entry-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rl-sibling__entry-title {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  flex: 1;
  min-width: 0;
}

.rl-sibling__entry-weight {
  flex: none;
}

.rl-sibling__entry-text {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--rl-text);
  font-size: 15.5px;
  font-weight: 600;
  line-height: 1.5;
}

.rl-sibling__entry-caret {
  flex: none;
  color: var(--rl-text-muted);
}

.rl-sibling__desc {
  display: -webkit-box;
  overflow: hidden;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  color: var(--rl-text-muted);
  font-size: 11.5px;
  line-height: 1.75;
  overflow-wrap: anywhere;
}

.rl-sibling__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--rl-text-muted);
  font-size: 10.5px;
}

.rl-chip.is-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  max-width: 100%;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: var(--rl-radius-s, 4px);
  font-size: 10px;
  line-height: 18px;
  white-space: nowrap;
}

.rl-sibling__tag-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rl-sibling__rel-count {
  flex: none;
  margin-left: auto;
  color: var(--rl-text-muted);
  white-space: nowrap;
}

.rl-sibling__empty {
  margin: 0;
  padding: 18px;
  color: var(--rl-text-muted);
  font-size: 12px;
}

.rl-sibling__bottom {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 18px;
  border-top: 1px solid var(--rl-border);
}

.rl-sibling__error {
  margin: 0;
  color: var(--text-error, var(--rl-text-muted));
  font-size: 11px;
  line-height: 1.5;
}

.rl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 5px 10px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.5;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.rl-btn:hover {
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

.rl-btn--block {
  width: 100%;
}

.rl-btn--primary {
  border-color: color-mix(in srgb, var(--rl-accent) 62%, var(--rl-border));
  background: color-mix(in srgb, var(--rl-accent) 14%, transparent);
  color: var(--rl-text);
  font-weight: 600;
}

.rl-btn--primary:hover:not(:disabled) {
  border-color: var(--rl-accent);
  background: color-mix(in srgb, var(--rl-accent) 22%, transparent);
}
</style>
