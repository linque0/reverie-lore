<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 关联关系设置面板（全局单例浮层，零 props 容器；移植自桌面端 `src/components/LoreRelationPanel.vue`）。
 *
 * 读 `state.overlays.relationPanel`：`{ target: { docPath, uid }, x, y, focusRelationId? }`。
 * 来源固定为 `target` 节点（不要求它是当前活动节点）：目标是活动节点时直接复用 `state.activeRelations`
 * （与详情页失效判定完全一致）；否则用 `relationsOf(meta.relations, { kind:'node', docPath, blockId }, lookup)`
 * 计算已有关系（出向在前、入向在后；入向展示反向名），lookup 与 store 的 `endpointLookup` 同口径
 * （节点：`index.live` 按块 ID 查找并给出 `target`；设定集：`docsByPath`；笔记：basename + 路径，默认已解析）。
 *
 * - 已有关系行：`RelationRows`（`removable`、`clickable=false`）→ `removeRelation(id)`；失效目标行显示「失效」。
 *   删除条目时 store 负责级联清理关系与 meta（`deleteNode`），本面板不重复处理。
 * - 新建关系：目标搜索 `searchLinkTargets(query)`（防抖 80ms；候选 = 设定节点 / 设定集 / 仓库任意 Markdown 笔记；
 *   过滤当前条目自身）；预设 chips 来自 `core/relations.ts::REL_PRESETS`
 *   （位于/包含、属于/拥有、控制/被控制、影响/受影响、关联）+ 自定义正向名 / 反向名 + 描述；
 *   提交前用 `validateRelationInput` 预检（禁自连、同向同标签同端点去重、长度），通过后
 *   `addRelation({ from: { kind:'node', docPath, uid }, to, label, reverseLabel, description })`；
 *   store 返回 null（重复 / 自连 / 端点失效）时以内联错误提示，不关闭面板。
 * - 浮层用 `FloatingLayer`（`position: fixed`，视口坐标 = `x/y`；拖动 → `moveOverlay('relationPanel', x, y)`）；
 *   点外部 / `Esc` 由 FloatingLayer 通知后调用 `closeRelationPanel()`。
 */
import { computed, defineComponent, h, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import type {
  LoreEndpointInput,
  LoreLinkTargetCandidate,
  LoreNode,
  LoreRelationEndpoint,
  LoreRelationView,
} from '../core/types'
import {
  MAX_RELATION_DESCRIPTION_LENGTH,
  MAX_RELATION_LABEL_LENGTH,
  RELATION_TITLE_MAX_LENGTH,
} from '../core/constants'
import {
  REL_PRESETS,
  normalizeRelationFields,
  relKindLabel,
  relationsOf,
  validateRelationInput,
  type RelationEndpointInfo,
  type RelationRejectReason,
  type RelPreset,
} from '../core/relations'
import { useLoreStore } from './lore-context'
import FloatingLayer from './components/FloatingLayer.vue'
import RelationRows from './RelationRows.vue'

/**
 * 本地内联图标（24 viewBox / 1.5px 描边 / 继承 currentColor；与桌面端 `OIcon.vue` 同路径）。
 * 覆盖关系面板按钮 + 预设 chips 图标 + 候选类型图标（设定节点 / 设定集 / 笔记）；组件自包含。
 */
const ICON_PATHS: Record<string, string> = {
  close: '<path d="M6 6l12 12"/><path d="M18 6L6 18"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  'map-pin':
    '<path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z"/><circle cx="7.5" cy="7.5" r="1"/>',
  landmark:
    '<path d="M3 21h18"/><path d="M5 21V11"/><path d="M9.6 21V11"/><path d="M14.4 21V11"/><path d="M19 21V11"/><path d="M12 3l9 5H3z"/>',
  megaphone: '<path d="M3 11v2a1 1 0 0 0 1 1h2l9 5V5L6 10H4a1 1 0 0 0-1 1z"/><path d="M18 9.5a4 4 0 0 1 0 5"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7"/>',
  container: '<path d="M4 8h16v12H4z"/><path d="M4 8l2-4h12l2 4"/><path d="M10 12h4"/>',
  'file-text':
    '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/>',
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

const store = useLoreStore()

const panel = computed(() => store.state.overlays.relationPanel)
const target = computed(() => panel.value?.target ?? null)
const sourceNode = computed<LoreNode | null>(() => {
  const t = target.value
  return t ? store.getNode(t.docPath, t.uid) : null
})
const sourceTitle = computed(() => {
  const text = String(sourceNode.value?.text || '').trim()
  return text || '（空节点）'
})

/** 当前来源端点：关系端点必须带块 ID；节点尚无块 ID 时没有已有关系（首次添加时 store 会 ensureBlockId）。 */
const sourceEndpoint = computed<LoreRelationEndpoint | null>(() => {
  const t = target.value
  const n = sourceNode.value
  if (!t || !n || !n.blockId) return null
  return { kind: 'node', docPath: t.docPath, blockId: n.blockId }
})

function truncateTitle(text: string, max: number): string {
  const value = String(text ?? '')
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1))}…`
}

function basenameOf(path: string): string {
  const clean = String(path || '').replace(/\\/g, '/')
  const seg = clean.split('/').pop() || clean
  return seg.replace(/\.md$/i, '') || seg
}

/** 与 store 内部 `endpointLookup` 同口径的对端解析（store 未暴露该函数，按同一规则在组件内重建）。 */
function endpointLookup(endpoint: LoreRelationEndpoint): RelationEndpointInfo {
  if (endpoint.kind === 'node') {
    const doc = store.state.docsByPath[endpoint.docPath]
    const index = store.state.indexes[endpoint.docPath]
    const node = index?.live.find((item) => item.blockId === endpoint.blockId) ?? null
    if (doc && node) {
      return {
        title: truncateTitle(node.text || '未命名节点', RELATION_TITLE_MAX_LENGTH),
        subtitle: doc.title || doc.basename || doc.docPath,
        resolved: true,
        target: { docPath: endpoint.docPath, uid: node.uid },
      }
    }
    return { title: '失效节点', subtitle: endpoint.docPath, resolved: false }
  }
  if (endpoint.kind === 'set') {
    const doc = store.state.docsByPath[endpoint.docPath]
    if (doc) return { title: doc.title || doc.basename, subtitle: doc.docPath, resolved: true }
    return { title: '失效设定集', subtitle: endpoint.docPath, resolved: false }
  }
  return { title: basenameOf(endpoint.path) || '笔记', subtitle: endpoint.path, resolved: true }
}

const entries = computed<LoreRelationView[]>(() => {
  const t = target.value
  if (!t) return []
  const active = store.state.activeNode
  // 目标是当前活动节点时直接复用 store 的 activeRelations（其 lookup 含笔记存在性缓存，失效目标判定与详情页一致）。
  if (active && active.uid === t.uid && store.state.activeDocPath === t.docPath) {
    return store.state.activeRelations
  }
  // 非活动节点（如从目录/大纲右键打开）：用同一 lookup 规则在组件内计算；笔记端点默认视为已解析。
  const ep = sourceEndpoint.value
  if (!ep) return []
  return relationsOf(store.state.meta.relations, ep, endpointLookup)
})

const hoverId = ref<string | null>(null)
const error = ref('')

/* ------------------------------ 新建关系表单 ------------------------------ */

const query = ref('')
const candidates = ref<LoreLinkTargetCandidate[]>([])
const searching = ref(false)
const resultsOpen = ref(false)
const selected = ref<LoreLinkTargetCandidate | null>(null)
const label = ref('')
const reverse = ref('')
const desc = ref('')

let searchTimer: ReturnType<typeof setTimeout> | null = null
let searchSeq = 0
const searchField = ref<HTMLInputElement | null>(null)
const labelField = ref<HTMLInputElement | null>(null)
const results = ref<HTMLElement | null>(null)
const listId = useId()
const activeIndex = ref(0)

function candidateKey(c: LoreLinkTargetCandidate): string {
  return `${c.kind}:${c.docPath}:${c.uid ?? c.path ?? ''}:${c.title}`
}

function candidateIcon(c: LoreLinkTargetCandidate): string {
  if (c.icon) return c.icon
  if (c.kind === 'set') return 'container'
  if (c.kind === 'note') return 'file-text'
  return 'tag'
}

/** 当前来源条目本身（同文档同 uid，或同块 ID）不作为目标候选（禁止自连）。 */
function isSelfCandidate(c: LoreLinkTargetCandidate): boolean {
  const t = target.value
  const n = sourceNode.value
  if (!t || !n) return false
  if (c.kind !== 'node' || c.docPath !== t.docPath) return false
  if (c.uid && c.uid === t.uid) return true
  return Boolean(n.blockId && c.blockId && c.blockId === n.blockId)
}

async function runSearch(q: string, seq: number): Promise<void> {
  try {
    const list = await store.searchLinkTargets(q, { limit: 30 })
    if (seq !== searchSeq) return
    candidates.value = list.filter((c) => !isSelfCandidate(c))
    activeIndex.value = 0
    if (results.value) results.value.scrollTop = 0
  } catch {
    if (seq === searchSeq) candidates.value = []
  } finally {
    if (seq === searchSeq) searching.value = false
  }
}

/** 防抖 80ms 触发目标搜索。 */
function scheduleSearch(): void {
  if (searchTimer) clearTimeout(searchTimer)
  // 在防抖窗口开始时让上一轮请求失效，避免快速回车选中旧查询的第一项。
  const seq = ++searchSeq
  searching.value = true
  searchTimer = setTimeout(() => {
    searchTimer = null
    void runSearch(query.value, seq)
  }, 80)
}

function onTargetInput(): void {
  selected.value = null
  error.value = ''
  resultsOpen.value = true
  scheduleSearch()
}

function openResults(): void {
  if (resultsOpen.value) return
  resultsOpen.value = true
  scheduleSearch()
}

function closeResults(): void {
  searchSeq++
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = null
  searching.value = false
  resultsOpen.value = false
  candidates.value = []
  activeIndex.value = 0
}

function pickCandidate(c: LoreLinkTargetCandidate): void {
  closeResults()
  selected.value = c
  query.value = ''
  error.value = ''
}

function clearSelected(): void {
  closeResults()
  selected.value = null
  query.value = ''
  error.value = ''
  void nextTick(() => {
    searchField.value?.focus()
    openResults()
  })
}

function onSearchKey(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Escape' && resultsOpen.value) {
    e.preventDefault()
    e.stopPropagation()
    closeResults()
    return
  }
  if (searching.value) return
  if (e.key === 'Enter') {
    const candidate = candidates.value[activeIndex.value]
    if (!resultsOpen.value || !candidate) return
    e.preventDefault()
    pickCandidate(candidate)
    void nextTick(() => labelField.value?.focus())
    return
  }
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  e.preventDefault()
  if (!resultsOpen.value) return openResults()
  if (!candidates.value.length) return
  const next = activeIndex.value + (e.key === 'ArrowDown' ? 1 : -1)
  activeIndex.value = Math.max(0, Math.min(next, candidates.value.length - 1))
  const item = results.value?.children[activeIndex.value]
  item?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

/** 候选 → `addRelation.to` 入参（node 端点用 uid，由 store 负责 ensureBlockId）。 */
function candidateEndpoint(c: LoreLinkTargetCandidate): LoreEndpointInput | null {
  if (c.kind === 'node') {
    if (!c.docPath || !c.uid) return null
    return { kind: 'node', docPath: c.docPath, uid: c.uid }
  }
  if (c.kind === 'set') return c.docPath ? { kind: 'set', docPath: c.docPath } : null
  const path = String(c.path || c.subtitle || '').trim()
  return path ? { kind: 'note', path } : null
}

/** 候选的持久端点（仅用于提交前预检；无块 ID 的节点端点返回 null，交由 store 校验）。 */
function endpointForCheck(input: LoreEndpointInput, candidate: LoreLinkTargetCandidate): LoreRelationEndpoint | null {
  if (input.kind === 'node') {
    if (candidate.kind === 'node' && candidate.blockId) {
      return { kind: 'node', docPath: input.docPath, blockId: candidate.blockId }
    }
    return null
  }
  if (input.kind === 'set') return { kind: 'set', docPath: input.docPath }
  return { kind: 'note', path: input.path }
}

function rejectMessage(reason: RelationRejectReason): string {
  switch (reason) {
    case 'empty-label':
      return '请填写关系类型（或点选上方预设）'
    case 'label-too-long':
      return `关系类型不能超过 ${MAX_RELATION_LABEL_LENGTH} 字`
    case 'description-too-long':
      return `描述不能超过 ${MAX_RELATION_DESCRIPTION_LENGTH} 字`
    case 'self':
      return '不能把条目关联到自身'
    case 'duplicate':
      return '已存在相同的关系（目标与类型相同）'
    default:
      return '关系内容不合法'
  }
}

/** 预设 chips：点选即用（再点取消）；自定义类型直接改下方输入框。 */
function pickPreset(p: RelPreset): void {
  error.value = ''
  if (label.value === p.label) {
    label.value = ''
    reverse.value = ''
  } else {
    label.value = p.label
    reverse.value = p.reverse || ''
  }
}

/** 添加关系：预检（自连 / 长度 / 重复）→ `addRelation`；失败内联提示。 */
async function add(): Promise<void> {
  error.value = ''
  const p = panel.value
  const src = sourceNode.value
  if (!p || !src) {
    error.value = '来源条目不存在'
    return
  }
  const cand = selected.value
  if (!cand) {
    error.value = '请先搜索并选择关系目标'
    return
  }
  const toInput = candidateEndpoint(cand)
  if (!toInput) {
    error.value = '目标无效，请重新选择'
    return
  }
  if (isSelfCandidate(cand)) {
    error.value = '不能把条目关联到自身'
    return
  }
  const fields = normalizeRelationFields({
    label: label.value,
    reverseLabel: reverse.value,
    description: desc.value,
  })
  if (!fields.label) {
    error.value = '请填写关系类型（或点选上方预设）'
    return
  }
  const fromEp = sourceEndpoint.value
  const toEp = endpointForCheck(toInput, cand)
  if (fromEp && toEp) {
    const check = validateRelationInput(
      {
        from: fromEp,
        to: toEp,
        label: fields.label,
        reverseLabel: fields.reverseLabel,
        description: fields.description,
      },
      store.state.meta.relations
    )
    if (!check.ok) {
      error.value = rejectMessage(check.reason)
      return
    }
  } else {
    if (fields.label.length > MAX_RELATION_LABEL_LENGTH) {
      error.value = `关系类型不能超过 ${MAX_RELATION_LABEL_LENGTH} 字`
      return
    }
    if (fields.description.length > MAX_RELATION_DESCRIPTION_LENGTH) {
      error.value = `描述不能超过 ${MAX_RELATION_DESCRIPTION_LENGTH} 字`
      return
    }
  }
  const created = await store.addRelation({
    from: { kind: 'node', docPath: p.target.docPath, uid: p.target.uid },
    to: toInput,
    label: fields.label,
    reverseLabel: fields.reverseLabel,
    description: fields.description,
  })
  if (!created) {
    error.value = '无法添加关系：目标无效、与已有关系重复（同目标同类型），或当前只读'
    return
  }
  // 成功：保留关系类型 / 反向名，清空目标与描述，便于继续添加同类关系。
  selected.value = null
  query.value = ''
  candidates.value = []
  resultsOpen.value = false
  desc.value = ''
}

/** 删除已有关系（store 负责持久化与历史快照；节点删除的级联清理由 store 保证）。 */
async function remove(id: string): Promise<void> {
  error.value = ''
  const ok = await store.removeRelation(id)
  if (!ok) error.value = '删除失败（关系不存在或当前只读）'
}

function onHoverRelation(view: LoreRelationView | null): void {
  hoverId.value = view ? view.relation.id : null
}

// 面板打开 / 切换目标时重置表单（拖动只替换坐标、target 引用不变，不触发重置）。
watch(
  () => store.state.overlays.relationPanel?.target ?? null,
  (t) => {
    closeResults()
    if (!t) return
    query.value = ''
    selected.value = null
    label.value = ''
    reverse.value = ''
    desc.value = ''
    error.value = ''
    hoverId.value = null
  }
)

// 目标节点被删除 / 文档关闭导致找不到来源节点时，自动关闭残留浮层。
watch(
  () => Boolean(panel.value) && !sourceNode.value,
  (stale) => {
    if (stale) store.closeRelationPanel()
  }
)

onBeforeUnmount(closeResults)

function onMove(x: number, y: number): void {
  store.moveOverlay('relationPanel', x, y)
}

function close(): void {
  store.closeRelationPanel()
}
</script>

<template>
  <FloatingLayer
    v-if="panel && sourceNode"
    :x="panel.x"
    :y="panel.y"
    :width="424"
    draggable
    layer-key="relationPanel"
    :z-index="1010"
    @move="onMove"
    @close="close"
  >
    <section class="rl-relation-panel" role="dialog" v-label="'关联关系'" @contextmenu.prevent>
      <header class="rl-relation-panel__head" aria-description="按住拖动面板">
        <span class="rl-relation-panel__grip" aria-hidden="true">⠿</span>
        <strong>关联关系</strong>
        <span class="rl-relation-panel__title" :aria-description="sourceTitle">{{ sourceTitle }}</span>
        <button type="button" class="rl-relation-panel__close" v-label="'关闭关系面板'" @click="close">
          <OIcon name="close" :size="16" />
        </button>
      </header>

      <div class="rl-relation-panel__body" data-rl-no-drag>
        <div class="rl-relation-panel__existing">
          <div class="rl-relation-panel__label">
            <strong>已有关系</strong>
            <span class="rl-relation-panel__hint">{{ entries.length ? entries.length + ' 条' : '暂无关联' }}</span>
          </div>
          <div v-if="entries.length" class="rl-relation-panel__box">
            <RelationRows
              :items="entries"
              removable
              :clickable="false"
              :focus-id="panel.focusRelationId ?? null"
              :hover-id="hoverId"
              @remove="remove"
              @hover="onHoverRelation"
            />
          </div>
        </div>

        <div class="rl-relation-panel__label"><strong>新建关系</strong></div>
        <div v-if="selected" class="rl-relation-panel__picked">
          <OIcon :name="candidateIcon(selected)" :size="15" />
          <span class="rl-relation-panel__cand-main">
            <span class="rl-relation-panel__cand-title">{{ selected.title }}</span>
            <small class="rl-relation-panel__cand-sub">{{ relKindLabel(selected.kind) }} · {{ selected.subtitle }}</small>
          </span>
          <button type="button" class="rl-relation-panel__picked-clear" v-label="'清除已选目标'" @click="clearSelected">
            <OIcon name="close" :size="15" />
          </button>
        </div>
        <div v-else class="rl-relation-panel__target">
          <div class="rl-relation-panel__search">
            <OIcon name="search" :size="15" />
            <input
              ref="searchField"
              v-model="query"
              class="rl-relation-panel__search-input"
              type="text"
              role="combobox"
              aria-autocomplete="list"
              :aria-expanded="resultsOpen"
              :aria-controls="resultsOpen ? listId : undefined"
              :aria-activedescendant="resultsOpen && candidates.length ? listId + '-' + activeIndex : undefined"
              placeholder="搜索设定节点、设定集或笔记"
              spellcheck="false"
              v-label="'搜索关系目标'"
              @input="onTargetInput"
              @focus="openResults"
              @click="openResults"
              @keydown="onSearchKey"
            />
            <button v-if="query" type="button" class="rl-relation-panel__picked-clear"
              v-label="'清空搜索'" @mousedown.prevent @click="clearSelected">
              <OIcon name="close" :size="14" />
            </button>
          </div>
          <div v-if="resultsOpen" :id="listId" ref="results" class="rl-relation-panel__results"
            role="listbox" :aria-busy="searching" v-label="'关系目标候选'">
            <button
              v-for="(c, i) in candidates"
              :key="candidateKey(c)"
              :id="listId + '-' + i"
              type="button"
              role="option"
              tabindex="-1"
              class="rl-relation-panel__candidate"
              :aria-selected="i === activeIndex"
              :aria-description="relKindLabel(c.kind) + ' · ' + c.title + ' · ' + c.subtitle"
              @mousedown.prevent
              @pointermove="!searching && (activeIndex = i)"
              @click="!searching && pickCandidate(c)"
            >
              <OIcon :name="candidateIcon(c)" :size="15" />
              <span class="rl-relation-panel__cand-main">
                <span class="rl-relation-panel__cand-title">{{ c.title }}</span>
                <small class="rl-relation-panel__cand-sub">{{ relKindLabel(c.kind) }} · {{ c.subtitle }}</small>
              </span>
            </button>
            <div v-if="!candidates.length" class="rl-relation-panel__cand-empty" role="status">
              {{ searching ? '搜索中…' : '未找到匹配的目标，试试其他关键词' }}
            </div>
          </div>
        </div>

        <div class="rl-relation-panel__fields" @focusin="closeResults">
          <div class="rl-relation-panel__label"><strong>关系类型</strong></div>
          <div class="rl-relation-panel__chips" role="group" v-label="'关系类型预设'">
            <button
              v-for="p in REL_PRESETS"
              :key="p.label"
              type="button"
              class="rl-relation-panel__chip"
              :class="{ 'is-on': label === p.label }"
              :aria-pressed="label === p.label"
              :aria-description="p.reverse ? p.label + ' / ' + p.reverse : p.label"
              @mousedown.prevent
              @click="pickPreset(p)"
            >
              <OIcon :name="p.icon" :size="13" />
              <span>{{ p.label }}</span>
            </button>
          </div>
          <div class="rl-relation-panel__row2">
            <label>正向名称
              <input ref="labelField" v-model="label" class="rl-input" type="text"
                :maxlength="MAX_RELATION_LABEL_LENGTH" placeholder="选择或自定义" spellcheck="false" @input="error = ''" />
            </label>
            <label>反向名称
              <input v-model="reverse" class="rl-input" type="text"
                :maxlength="MAX_RELATION_LABEL_LENGTH" placeholder="选填" spellcheck="false" @input="error = ''" />
            </label>
          </div>
          <input v-model="desc" class="rl-input" type="text"
            :maxlength="MAX_RELATION_DESCRIPTION_LENGTH" placeholder="关系描述（选填）"
            spellcheck="false" v-label="'关系描述'" @input="error = ''" />
        </div>
      </div>

      <footer class="rl-relation-panel__footer" data-rl-no-drag>
        <p v-if="error" class="rl-relation-panel__error" role="alert">{{ error }}</p>
        <div class="rl-relation-panel__actions">
          <div class="rl-relation-panel__direction-hint">
            <span>{{ sourceTitle }}</span>
            <strong>{{ label.trim() }}</strong>
            <span aria-hidden="true">→</span>
            <span>{{ selected?.title || '目标' }}</span>
          </div>
          <button type="button" class="rl-btn rl-btn--primary" :disabled="!selected || !label.trim()"
            aria-description="添加关联关系" @click="add">添加关系</button>
        </div>
      </footer>
    </section>
  </FloatingLayer>
</template>

<style scoped>
.rl-relation-panel {
  --panel-pad: clamp(10px, 3.5vw, 16px);
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  max-height: min(700px, calc(100vh - 18px));
  color: var(--rl-text);
  background: var(--rl-bg);
  box-shadow: var(--rl-shadow-l);
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-l);
  overflow: hidden;
  font: 400 13px/1.45 var(--rl-font-ui);
  user-select: none;
}

.rl-relation-panel__head,
.rl-relation-panel__label,
.rl-relation-panel__actions,
.rl-relation-panel__direction-hint,
.rl-relation-panel__search,
.rl-relation-panel__picked {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rl-relation-panel__head {
  flex: none;
  padding: 10px var(--panel-pad);
  background: var(--rl-paper-wash);
  border-bottom: 1px solid var(--rl-border);
  cursor: move;
}

.rl-relation-panel__grip {
  color: var(--rl-text-faint);
  font-size: 15px;
}

.rl-relation-panel__head strong {
  flex: none;
  font-size: 14px;
  font-weight: 600;
}

.rl-relation-panel__title {
  min-width: 0;
  flex: 1;
  padding-left: 10px;
  border-left: 1px solid var(--rl-border);
  font-size: 13px;
  font-weight: 400;
  color: var(--rl-text-muted);
}

/* 限定在本浮层，避免 Obsidian 的单行按钮高度、阴影和默认内边距挤压两行候选。 */
.rl-relation-panel button {
  appearance: none;
  min-width: 0;
  max-height: none;
  height: auto;
  margin: 0;
  box-shadow: none;
  cursor: pointer;
  font-family: inherit;
}

.rl-relation-panel button:focus-visible {
  outline: 2px solid var(--rl-accent);
  outline-offset: 1px;
}

.rl-relation-panel button:is(.rl-relation-panel__close, .rl-relation-panel__picked-clear),
.rl-relation-panel :deep(.rl-rel-row__remove) {
  flex: none;
  width: 24px;
  height: 24px;
  display: inline-grid;
  place-items: center;
  border: 0;
  padding: 0;
  border-radius: var(--rl-radius-s);
  color: var(--rl-text-muted);
  background: transparent;
  box-shadow: none;
}

.rl-relation-panel button:is(.rl-relation-panel__close, .rl-relation-panel__picked-clear):hover {
  background: var(--rl-bg-hover);
  color: var(--rl-text);
}

.rl-relation-panel__body {
  flex: 1 1 auto;
  display: block;
  min-height: 0;
  padding: 12px var(--panel-pad) 14px;
  overflow: hidden auto;
  overscroll-behavior: contain;
}

.rl-relation-panel__existing {
  padding-bottom: 12px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--rl-border);
}

.rl-relation-panel__label {
  justify-content: space-between;
  color: var(--rl-text);
  font-size: 13px;
}

.rl-relation-panel__label strong { font-weight: 600 }
.rl-relation-panel__hint { font-size: 12px; font-weight: 400; color: var(--rl-text-muted) }

.rl-relation-panel__box {
  overflow: hidden auto;
  padding: 0;
  margin-top: 6px;
  max-height: clamp(70px, 17vh, 142px);
  border: 0;
  background: transparent;
}

/* 关系描述独占第二行，避免在短行内与关系两端及删除按钮抢宽度。 */
.rl-relation-panel__box :deep(.rl-rel-row) {
  display: grid;
  grid-template-columns: fit-content(32%) auto minmax(0, 1fr) auto auto;
  gap: 2px 6px;
  padding: 5px 4px;
}

.rl-relation-panel__box :deep(.rl-rel-row__kind) { min-width: 0 }
.rl-relation-panel__box :deep(.rl-rel-row__other) { max-width: none }
.rl-relation-panel__box :deep(.rl-rel-row__fill) { display: none }
.rl-relation-panel__box :deep(.rl-rel-row__desc) {
  grid-column: 1 / 5;
  grid-row: 2;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.5;
}
.rl-relation-panel__box :deep(.rl-rel-row__remove) {
  grid-column: 5;
  grid-row: 1;
  font-size: 16px;
}
.rl-relation-panel__box :deep(.rl-rel-row__remove:hover) {
  color: var(--rl-danger);
  background: var(--rl-bg-hover);
}

.rl-relation-panel__target,
.rl-relation-panel__picked { margin-top: 7px }

.rl-relation-panel__search,
.rl-relation-panel input.rl-input {
  min-width: 0;
  width: 100%;
  height: auto;
  min-height: 34px;
  padding: 6px 10px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m);
  color: var(--rl-text);
  background: var(--rl-bg);
  box-shadow: none;
  font: inherit;
  font-size: 13px;
  line-height: 1.45;
  outline: none;
}

.rl-relation-panel__search { color: var(--rl-text-muted); padding-block: 4px }
.rl-relation-panel__search:focus-within,
.rl-relation-panel input.rl-input:focus {
  outline: none;
  border-color: var(--rl-accent);
  box-shadow: var(--rl-focus-ring);
}

/* 仅外层绘制焦点框，内部输入框不再叠加通用 .rl-input 的边框。 */
.rl-relation-panel__search input.rl-relation-panel__search-input,
.rl-relation-panel__search input.rl-relation-panel__search-input:focus {
  flex: 1 1 0;
  width: 0;
  min-width: 0;
  height: 26px;
  min-height: 0;
  margin: 0;
  padding: 0;
  appearance: none;
  background: transparent;
  border: 0;
  outline: none;
  box-shadow: none;
  color: var(--rl-text);
  font: inherit;
}
.rl-relation-panel input::placeholder { color: var(--rl-text-faint) }

.rl-relation-panel__results {
  display: block;
  margin-top: 6px;
  padding: 4px;
  max-height: clamp(114px, 30vh, 218px);
  overflow: hidden auto;
  overscroll-behavior: contain;
  scroll-padding-block: 4px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m);
  background: var(--rl-bg);
  box-shadow: none;
}

.rl-relation-panel button.rl-relation-panel__candidate,
.rl-relation-panel__picked {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  align-items: center;
  justify-content: stretch;
  gap: 8px;
  box-sizing: border-box;
  width: 100%;
  height: auto;
  min-height: 52px;
  padding: 7px 9px;
  border: 0;
  border-radius: var(--rl-radius-s);
  background: transparent;
  box-shadow: none;
  font: inherit;
  color: var(--rl-text-muted);
  text-align: left;
}
.rl-relation-panel button.rl-relation-panel__candidate[aria-selected="true"] {
  color: var(--rl-accent);
  background: var(--rl-accent-wash);
}
.rl-relation-panel__results[aria-busy="true"] .rl-relation-panel__candidate { opacity: .6 }

.rl-relation-panel__cand-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  row-gap: 2px;
  min-width: 0;
}

.rl-relation-panel__title,
.rl-relation-panel__cand-title,
.rl-relation-panel__cand-sub,
.rl-relation-panel__direction-hint > * {
  display: block;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rl-relation-panel__cand-title {
  color: var(--rl-text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.45;
}

.rl-relation-panel__cand-sub {
  color: var(--rl-text-muted);
  font-size: 11.5px;
  font-weight: 400;
  line-height: 1.45;
}
.rl-relation-panel__cand-empty {
  padding: 15px 8px;
  color: var(--rl-text-muted);
  font-size: 12px;
  text-align: center;
}

.rl-relation-panel__picked {
  grid-template-columns: 18px minmax(0, 1fr) 24px;
  color: var(--rl-accent);
  border: 1px solid var(--rl-accent-line);
  background: var(--rl-accent-wash);
  border-radius: var(--rl-radius-m);
}
.rl-relation-panel__picked .rl-relation-panel__cand-sub {
  white-space: normal;
  overflow-wrap: anywhere;
}

.rl-relation-panel__fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 9px;
  margin-top: 14px;
}
.rl-relation-panel__chips {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
}

.rl-relation-panel button.rl-relation-panel__chip {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 4px;
  padding: 5px 1px;
  min-height: 30px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s);
  background: transparent;
  color: var(--rl-text-muted);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
}

.rl-relation-panel button.rl-relation-panel__chip:hover {
  border-color: var(--rl-border-strong);
  color: var(--rl-text);
  background: var(--rl-bg-hover);
}

.rl-relation-panel button.rl-relation-panel__chip.is-on {
  border-color: var(--rl-accent-line);
  color: var(--text-accent, var(--rl-accent));
  background: var(--rl-accent-soft);
  font-weight: 600;
}

.rl-relation-panel__row2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.rl-relation-panel__row2 label {
  display: grid;
  gap: 4px;
  min-width: 0;
  font-size: 12px;
  color: var(--rl-text-muted);
}

.rl-relation-panel__footer {
  flex: none;
  padding: 10px var(--panel-pad);
  border-top: 1px solid var(--rl-border);
  background: var(--rl-paper-wash);
}
.rl-relation-panel__error {
  margin: 0 0 6px;
  color: var(--rl-danger);
  overflow-wrap: anywhere;
  font-size: 12px;
}

.rl-relation-panel__direction-hint {
  flex: 1 1 auto;
  gap: 5px;
  font-size: 12px;
  color: var(--rl-text-muted);
}
.rl-relation-panel__direction-hint strong {
  max-width: 32%;
  color: var(--text-accent, var(--rl-accent));
}
.rl-relation-panel__direction-hint strong:empty { display: none }
.rl-relation-panel__direction-hint > :nth-child(3) { flex: none }

.rl-relation-panel button.rl-btn--primary {
  flex: none;
  padding: 6px 14px;
  border-radius: var(--rl-radius-m);
  background: var(--rl-accent);
  color: var(--rl-on-accent);
  border: none;
  font: inherit;
  font-weight: 600;
  min-height: 32px;
}
.rl-relation-panel button.rl-btn--primary:hover:not(:disabled) { background: var(--rl-accent-hover) }
.rl-relation-panel button.rl-btn--primary:disabled { opacity: .48; cursor: default }

@media (max-width: 370px) {
  .rl-relation-panel__chips { gap: 4px }
  .rl-relation-panel__chip :deep(svg) { display: none }
  .rl-relation-panel button.rl-btn--primary { padding-inline: 9px }
}
@media (max-height: 550px) {
  .rl-relation-panel__head, .rl-relation-panel__footer { padding-block: 6px }
  .rl-relation-panel__body { padding-block: 8px }
  .rl-relation-panel__existing { margin-bottom: 8px; padding-bottom: 8px }
  .rl-relation-panel__fields { margin-top: 10px; gap: 7px }
}
</style>
