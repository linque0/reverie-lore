<script setup lang="ts">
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
import { computed, defineComponent, h, onBeforeUnmount, ref, watch } from 'vue'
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
let searchBlurTimer: ReturnType<typeof setTimeout> | null = null
let searchSeq = 0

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

async function runSearch(q: string): Promise<void> {
  const seq = ++searchSeq
  searching.value = true
  try {
    const list = await store.searchLinkTargets(q, { limit: 30 })
    if (seq !== searchSeq) return
    candidates.value = list.filter((c) => !isSelfCandidate(c))
  } catch {
    if (seq === searchSeq) candidates.value = []
  } finally {
    if (seq === searchSeq) searching.value = false
  }
}

/** 防抖 80ms 触发目标搜索。 */
function scheduleSearch(): void {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = null
    void runSearch(query.value)
  }, 80)
}

function onTargetInput(): void {
  selected.value = null
  error.value = ''
  resultsOpen.value = true
  scheduleSearch()
}

function openResults(): void {
  if (searchBlurTimer) {
    clearTimeout(searchBlurTimer)
    searchBlurTimer = null
  }
  resultsOpen.value = true
  scheduleSearch()
}

function onTargetBlur(): void {
  if (searchBlurTimer) clearTimeout(searchBlurTimer)
  searchBlurTimer = setTimeout(() => {
    searchBlurTimer = null
    resultsOpen.value = false
  }, 120)
}

function pickCandidate(c: LoreLinkTargetCandidate): void {
  selected.value = c
  resultsOpen.value = false
  error.value = ''
  if (searchBlurTimer) {
    clearTimeout(searchBlurTimer)
    searchBlurTimer = null
  }
}

function clearSelected(): void {
  selected.value = null
  query.value = ''
  candidates.value = []
  resultsOpen.value = false
  error.value = ''
}

function onSearchEnter(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  if (!resultsOpen.value || !candidates.value.length) return
  e.preventDefault()
  pickCandidate(candidates.value[0])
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
    if (!t) return
    query.value = ''
    candidates.value = []
    resultsOpen.value = false
    selected.value = null
    label.value = ''
    reverse.value = ''
    desc.value = ''
    error.value = ''
    hoverId.value = null
    searchSeq += 1
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    if (searchBlurTimer) {
      clearTimeout(searchBlurTimer)
      searchBlurTimer = null
    }
  }
)

// 目标节点被删除 / 文档关闭导致找不到来源节点时，自动关闭残留浮层。
watch(
  () => Boolean(panel.value) && !sourceNode.value,
  (stale) => {
    if (stale) store.closeRelationPanel()
  }
)

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
  if (searchBlurTimer) clearTimeout(searchBlurTimer)
})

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
    :width="384"
    :min-width="320"
    draggable
    :close-on-outside="true"
    :close-on-esc="true"
    layer-key="relationPanel"
    :z-index="1010"
    @move="onMove"
    @close="close"
  >
    <section class="rl-relation-panel" role="dialog" aria-label="关联关系" @contextmenu.prevent>
      <header class="rl-relation-panel__head" title="按住拖动面板">
        <span class="rl-relation-panel__grip" aria-hidden="true">⠿</span>
        <span class="rl-relation-panel__title" :title="sourceTitle">关联关系 · {{ sourceTitle }}</span>
        <button
          type="button"
          class="rl-relation-panel__close"
          title="关闭（Esc）"
          aria-label="关闭关系面板"
          @click="close"
        >
          <OIcon name="close" :size="14" />
        </button>
      </header>

      <div class="rl-relation-panel__body">
        <!-- 已有关系 -->
        <div class="rl-relation-panel__label">
          <span>已有关系</span>
          <span class="rl-relation-panel__hint">{{ entries.length }} 条 · 失效目标标「失效」</span>
        </div>
        <div class="rl-relation-panel__box">
          <RelationRows
            v-if="entries.length"
            :items="entries"
            removable
            :clickable="false"
            :focus-id="panel.focusRelationId ?? null"
            :hover-id="hoverId"
            @remove="remove"
            @hover="onHoverRelation"
          />
          <div v-else class="rl-relation-panel__empty">暂无关联关系，用下方新建</div>
        </div>

        <!-- 新建关系 -->
        <div class="rl-relation-panel__label">
          <span>新建关系</span>
          <span class="rl-relation-panel__hint">当前：{{ relKindLabel('node') }} → 目标</span>
        </div>

        <div class="rl-relation-panel__search">
          <OIcon name="search" :size="13" />
          <input
            v-model="query"
            class="rl-input rl-relation-panel__search-input"
            type="text"
            placeholder="搜索目标（设定节点 / 设定集 / 仓库笔记）"
            spellcheck="false"
            aria-label="搜索关系目标"
            @input="onTargetInput"
            @focus="openResults"
            @blur="onTargetBlur"
            @keydown.enter="onSearchEnter"
          />
          <span v-if="searching" class="rl-relation-panel__searching">搜索中…</span>
        </div>

        <div v-if="resultsOpen" class="rl-relation-panel__results" role="listbox" aria-label="关系目标候选">
          <button
            v-for="c in candidates"
            :key="candidateKey(c)"
            type="button"
            role="option"
            class="rl-relation-panel__candidate"
            :title="`${relKindLabel(c.kind)} · ${c.title} · ${c.subtitle}`"
            @mousedown.prevent="pickCandidate(c)"
          >
            <OIcon :name="candidateIcon(c)" :size="13" />
            <span class="rl-relation-panel__cand-main">
              <span class="rl-relation-panel__cand-title">{{ c.title }}</span>
              <small class="rl-relation-panel__cand-sub">{{ relKindLabel(c.kind) }} · {{ c.subtitle }}</small>
            </span>
          </button>
          <div v-if="!candidates.length" class="rl-relation-panel__cand-empty">
            {{ searching ? '搜索中…' : '没有匹配的目标（可搜索设定节点、设定集或仓库中的 Markdown 笔记）' }}
          </div>
        </div>

        <div v-if="selected" class="rl-relation-panel__picked" :title="`${relKindLabel(selected.kind)} · ${selected.subtitle}`">
          <OIcon :name="candidateIcon(selected)" :size="12" />
          <span class="rl-relation-panel__picked-title">{{ selected.title }}</span>
          <small class="rl-relation-panel__picked-kind">（{{ relKindLabel(selected.kind) }}）</small>
          <button
            type="button"
            class="rl-relation-panel__picked-clear"
            title="清除目标"
            aria-label="清除已选目标"
            @click="clearSelected"
          >×</button>
        </div>

        <div class="rl-relation-panel__chips" role="group" aria-label="关系类型预设">
          <button
            v-for="p in REL_PRESETS"
            :key="p.label"
            type="button"
            class="rl-relation-panel__chip"
            :class="{ 'is-on': label === p.label }"
            :aria-pressed="label === p.label"
            :title="`${p.label}${p.reverse ? ` / ${p.reverse}` : ''}`"
            @click="pickPreset(p)"
          >
            <OIcon :name="p.icon" :size="11" />
            <span>{{ p.label }}</span>
            <small v-if="p.reverse" class="rl-relation-panel__chip-reverse">/{{ p.reverse }}</small>
          </button>
        </div>

        <div class="rl-relation-panel__row2">
          <input
            v-model="label"
            class="rl-input"
            type="text"
            :maxlength="MAX_RELATION_LABEL_LENGTH"
            placeholder="关系类型（可自定义）"
            spellcheck="false"
            aria-label="关系类型"
            @input="error = ''"
          />
          <input
            v-model="reverse"
            class="rl-input"
            type="text"
            :maxlength="MAX_RELATION_LABEL_LENGTH"
            placeholder="反向名（可选）"
            spellcheck="false"
            aria-label="反向名（可选）"
            @input="error = ''"
          />
        </div>
        <input
          v-model="desc"
          class="rl-input"
          type="text"
          :maxlength="MAX_RELATION_DESCRIPTION_LENGTH"
          placeholder="描述（可选，如：大陆东南沿海）"
          spellcheck="false"
          aria-label="关系描述"
          @input="error = ''"
        />

        <p v-if="error" class="rl-relation-panel__error" role="alert">{{ error }}</p>

        <div class="rl-relation-panel__actions">
          <span class="rl-relation-panel__direction-hint">方向：当前条目 → 目标</span>
          <button
            type="button"
            class="rl-btn rl-btn--primary"
            :disabled="!selected || !label.trim()"
            title="添加关联关系"
            @click="add"
          >添加</button>
        </div>
      </div>
    </section>
  </FloatingLayer>
</template>

<style scoped>
.rl-relation-panel {
  display: flex;
  flex-direction: column;
  width: 384px;
  max-width: calc(100vw - 16px);
  max-height: min(640px, calc(100vh - 24px));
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

.rl-relation-panel__head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--rl-border);
  background: var(--rl-bg-secondary);
  cursor: move;
}

.rl-relation-panel__grip {
  flex: none;
  color: var(--rl-text-faint);
  font-size: 12px;
  letter-spacing: -1px;
}

.rl-relation-panel__title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rl-text);
  font-size: 12.5px;
  font-weight: 600;
}

.rl-relation-panel__close {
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

.rl-relation-panel__close:hover {
  color: var(--rl-text);
  background: var(--rl-bg-hover);
}

.rl-relation-panel__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px;
}

.rl-relation-panel__label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  color: var(--rl-text-muted);
  font-size: 11px;
}

.rl-relation-panel__hint {
  color: var(--rl-text-faint);
  text-align: right;
}

.rl-relation-panel__box {
  max-height: 190px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m, 8px);
  background: var(--rl-bg-secondary);
}

.rl-relation-panel__empty {
  padding: 8px 2px;
  color: var(--rl-text-muted);
  font-size: 11.5px;
  text-align: center;
}

.rl-relation-panel__search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s, 4px);
  background: var(--rl-bg);
  color: var(--rl-text-muted);
}

.rl-relation-panel__search:focus-within {
  border-color: var(--rl-accent);
}

.rl-relation-panel__search-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 4px 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--rl-text);
  font: inherit;
  font-size: 12px;
}

.rl-relation-panel__searching {
  flex: none;
  color: var(--rl-text-faint);
  font-size: 10.5px;
  white-space: nowrap;
}

.rl-relation-panel__results {
  max-height: 184px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 4px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m, 8px);
  background: var(--rl-bg);
  box-shadow: var(--rl-shadow);
}

.rl-relation-panel__candidate {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  width: 100%;
  min-width: 0;
  padding: 5px 6px;
  border: none;
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.rl-relation-panel__candidate:hover,
.rl-relation-panel__candidate:focus-visible {
  background: var(--rl-bg-hover);
  outline: none;
}

.rl-relation-panel__candidate > :first-child {
  flex: none;
  margin-top: 2px;
}

.rl-relation-panel__cand-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}

.rl-relation-panel__cand-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rl-text);
  font-size: 12px;
  font-weight: 600;
}

.rl-relation-panel__cand-sub {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rl-text-muted);
  font-size: 10.5px;
  font-weight: 400;
}

.rl-relation-panel__cand-empty {
  padding: 8px 6px;
  color: var(--rl-text-muted);
  font-size: 11.5px;
  line-height: 1.6;
}

.rl-relation-panel__picked {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid color-mix(in srgb, var(--rl-accent) 45%, var(--rl-border));
  border-radius: var(--rl-radius-s, 4px);
  background: color-mix(in srgb, var(--rl-accent) 10%, transparent);
}

.rl-relation-panel__picked > :first-child {
  flex: none;
  color: var(--rl-text-muted);
}

.rl-relation-panel__picked-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rl-text);
  font-size: 12px;
  font-weight: 600;
}

.rl-relation-panel__picked-kind {
  flex: none;
  color: var(--rl-text-muted);
  font-size: 10.5px;
}

.rl-relation-panel__picked-clear {
  flex: none;
  margin-left: auto;
  padding: 0 4px;
  border: none;
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text-muted);
  font-size: 14px;
  line-height: 1.3;
  cursor: pointer;
}

.rl-relation-panel__picked-clear:hover {
  color: var(--rl-text);
  background: var(--rl-bg-hover);
}

.rl-relation-panel__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.rl-relation-panel__chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text-muted);
  font: inherit;
  font-size: 11.5px;
  line-height: 16px;
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease, background-color 0.12s ease;
}

.rl-relation-panel__chip:hover {
  color: var(--rl-text);
  border-color: var(--rl-border-strong);
}

.rl-relation-panel__chip-reverse {
  color: var(--rl-text-faint);
  font-size: 10px;
  font-weight: 400;
}

.rl-relation-panel__chip:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: 1px;
}

.rl-relation-panel__chip.is-on {
  color: var(--rl-text);
  border-color: color-mix(in srgb, var(--rl-accent) 65%, transparent);
  background: color-mix(in srgb, var(--rl-accent) 14%, transparent);
  font-weight: 600;
}

.rl-relation-panel__row2 {
  display: flex;
  gap: 6px;
}

.rl-relation-panel__row2 > * {
  flex: 1;
  min-width: 0;
}

.rl-input {
  width: 100%;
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

.rl-relation-panel__error {
  margin: 0;
  color: var(--text-error, var(--rl-text-muted));
  font-size: 11.5px;
  line-height: 1.5;
}

.rl-relation-panel__actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
}

.rl-relation-panel__direction-hint {
  color: var(--rl-text-faint);
  font-size: 10.5px;
}

.rl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 4px 12px;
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
</style>
