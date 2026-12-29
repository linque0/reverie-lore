<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 链接选择器（LinkPicker，零 props 容器，全局单例浮层）。
 *
 * 读 `state.overlays.linkPicker`（`{ docPath, nodeUid, x, y, query, replaceRange? }`）：
 * - 输入变化调 `setLinkPickerQuery(q)`，候选经 `store.searchLinkTargets(q, { limit: 40 })` 防抖 80ms 获取
 *   （设定节点 / 设定集 / 仓库笔记；排除源节点自身）；
 * - 键盘：↑/↓ 选择、Enter 插入、Esc / Tab 关闭（捕获阶段处理并阻止传入编辑器；IME 组合输入不处理）；
 * - 选中候选 → `store.insertLink({ sourceDocPath, sourceUid, target, replaceRange })`
 *   （目标为设定节点时 store 自动 `ensureBlockId` 并生成完整路径 `[[笔记#^块ID|标题]]`）；
 * - 查询非空且无精确同名设定节点 → 列表末尾「新建设定节点：query」→ `store.createLinkedNode(...)`；
 * - 失败（目标已失效 / 当前位置无法写入）在面板内提示；点击外部 / Esc 由 FloatingLayer 通知关闭并把焦点还给源行。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  InsertLinkTarget,
  LinkPickerState,
  LoreLinkTargetCandidate,
} from '../core/types'
import { useLoreStore } from './lore-context'
import OIcon from './components/OIcon.vue'
import FloatingLayer from './components/FloatingLayer.vue'
import {
  revealAndFocusLoreRow,
  unfoldLoreAncestors,
  useOverlayOwner,
} from './InlineRichText.vue'

const store = useLoreStore()
const owner = useOverlayOwner('linkPicker')

const panel = computed<LinkPickerState | null>(() => store.state.overlays.linkPicker)

const inputEl = ref<HTMLInputElement | null>(null)
const query = ref('')
const results = ref<LoreLinkTargetCandidate[]>([])
const active = ref(0)
const loading = ref(false)
const busy = ref(false)
const error = ref('')

let searchTimer: ReturnType<typeof setTimeout> | null = null
let searchSeq = 0
let lastKey = ''
let composing = false

const trimmed = computed<string>(() => query.value.trim())
const layerX = computed<number>(() => panel.value?.x ?? 0)
const layerY = computed<number>(() => panel.value?.y ?? 0)
const hasReplaceRange = computed<boolean>(() => Boolean(panel.value?.replaceRange))

const exactMatch = computed<boolean>(() =>
  results.value.some((item) => item.title.trim() === trimmed.value)
)

const showCreate = computed<boolean>(() => trimmed.value.length > 0 && !exactMatch.value)
const itemCount = computed<number>(() => results.value.length + (showCreate.value ? 1 : 0))

function kindLabel(kind: LoreLinkTargetCandidate['kind']): string {
  if (kind === 'node') return '设定节点'
  if (kind === 'set') return '设定集'
  return '笔记'
}

function candidateIcon(item: LoreLinkTargetCandidate): string {
  if (item.icon) return item.icon
  if (item.kind === 'node') return 'tag'
  if (item.kind === 'set') return 'container'
  return 'file-text'
}

function candidateKey(item: LoreLinkTargetCandidate): string {
  if (item.kind === 'node') return `node:${item.docPath}:${item.uid ?? ''}`
  if (item.kind === 'set') return `set:${item.docPath}`
  return `note:${item.path ?? ''}`
}

/* ------------------------------ 搜索 ------------------------------ */

function scheduleSearch(value: string): void {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = null
    void runSearch(value)
  }, 80)
}

async function runSearch(value: string): Promise<void> {
  const seq = ++searchSeq
  loading.value = true
  try {
    const list = await store.searchLinkTargets(value, { limit: 40 })
    if (seq !== searchSeq) return
    const cur = panel.value
    const selfDoc = cur?.docPath
    const selfUid = cur?.nodeUid
    results.value = list.filter(
      (item) => !(item.kind === 'node' && item.docPath === selfDoc && item.uid === selfUid)
    )
    if (active.value >= itemCount.value) active.value = Math.max(0, itemCount.value - 1)
  } catch {
    if (seq === searchSeq) results.value = []
  } finally {
    if (seq === searchSeq) loading.value = false
  }
}

/* ------------------------------ 打开 / 关闭 ------------------------------ */

function focusInput(): void {
  const el = inputEl.value
  if (!el) return
  try {
    el.focus({ preventScroll: true })
  } catch {
    el.focus()
  }
  const len = el.value.length
  try {
    el.setSelectionRange(len, len)
  } catch {
    /* ignore */
  }
}

function resetState(): void {
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
  searchSeq += 1
  lastKey = ''
  query.value = ''
  results.value = []
  active.value = 0
  loading.value = false
  busy.value = false
  error.value = ''
  composing = false
}

watch(
  [owner, panel],
  ([isOwner, cur]) => {
    if (!isOwner) {
      // 同一时刻只有归属实例响应浮层状态，避免与外壳挂载的另一份实例重复搜索/重复处理键盘
      if (lastKey || query.value) resetState()
      return
    }
    if (!cur) {
      resetState()
      return
    }
    const key = `${cur.docPath}\u0000${cur.nodeUid}\u0000${cur.x}\u0000${cur.y}`
    const isNewOpen = key !== lastKey
    if (isNewOpen) {
      lastKey = key
      query.value = cur.query ?? ''
      active.value = 0
      error.value = ''
      busy.value = false
      results.value = []
      if (!store.getNode(cur.docPath, cur.nodeUid)) {
        error.value = '源节点已不存在（可能已被删除），无法插入链接'
      }
      void runSearch(query.value)
      void nextTick(focusInput)
    } else if ((cur.query ?? '') !== query.value) {
      query.value = cur.query ?? ''
      void runSearch(query.value)
    }
  },
  { immediate: true }
)

function restoreFocus(cur: LinkPickerState | null): void {
  if (!cur) return
  if (store.state.activeDocPath !== cur.docPath) return
  void revealAndFocusLoreRow(cur.nodeUid, 'end')
}

function cancel(): void {
  const cur = panel.value
  if (!cur) return
  store.closeLinkPicker()
  restoreFocus(cur)
}

function onLayerClose(): void {
  cancel()
}

/* ------------------------------ 输入与选择 ------------------------------ */

function onInput(event?: Event): void {
  if (composing) return
  const target = event?.target as HTMLInputElement | null
  const value = target ? target.value : query.value
  query.value = value
  store.setLinkPickerQuery(value)
  error.value = ''
  active.value = 0
  scheduleSearch(value)
}

function onCompositionStart(): void {
  composing = true
}

function onCompositionEnd(): void {
  composing = false
  const el = inputEl.value
  if (el) query.value = el.value
  onInput()
}

function clearQuery(): void {
  query.value = ''
  store.setLinkPickerQuery('')
  error.value = ''
  active.value = 0
  scheduleSearch('')
  void nextTick(focusInput)
}

function moveActive(delta: number): void {
  const count = itemCount.value
  if (!count) return
  active.value = (active.value + delta + count) % count
  void nextTick(() => {
    const el = document.querySelector<HTMLElement>(
      `.rl-link-picker__item[data-index="${active.value}"]`
    )
    try {
      el?.scrollIntoView({ block: 'nearest' })
    } catch {
      /* ignore */
    }
  })
}

function finishSuccess(cur: LinkPickerState): void {
  store.closeLinkPicker()
  restoreFocus(cur)
}

async function chooseCandidate(candidate: LoreLinkTargetCandidate): Promise<void> {
  const cur = panel.value
  if (!cur || busy.value) return
  let target: InsertLinkTarget
  if (candidate.kind === 'node') {
    if (!candidate.uid) {
      error.value = '该设定节点已失效，无法插入链接'
      return
    }
    target = { kind: 'node', docPath: candidate.docPath, uid: candidate.uid }
  } else if (candidate.kind === 'set') {
    target = { kind: 'set', docPath: candidate.docPath }
  } else {
    if (!candidate.path) {
      error.value = '笔记路径缺失，无法插入链接'
      return
    }
    target = { kind: 'note', path: candidate.path }
  }
  error.value = ''
  busy.value = true
  try {
    const ok = await store.insertLink({
      sourceDocPath: cur.docPath,
      sourceUid: cur.nodeUid,
      target,
      replaceRange: cur.replaceRange ?? null,
    })
    if (!ok) {
      error.value = '插入链接失败：目标可能已失效，或当前位置无法写入链接'
      return
    }
    finishSuccess(cur)
  } catch {
    error.value = '插入链接失败'
  } finally {
    busy.value = false
  }
}

async function createNode(): Promise<void> {
  const cur = panel.value
  if (!cur || busy.value) return
  const text = trimmed.value
  if (!text) {
    error.value = '请输入要新建的节点名称'
    return
  }
  error.value = ''
  busy.value = true
  try {
    const res = await store.createLinkedNode({
      sourceDocPath: cur.docPath,
      sourceUid: cur.nodeUid,
      newText: text,
      replaceRange: cur.replaceRange ?? null,
      alias: text,
    })
    if (!res) {
      error.value = '新建设定节点失败：当前位置无法插入，或节点内容不合法'
      return
    }
    unfoldLoreAncestors(store, cur.docPath, res.uid)
    finishSuccess(cur)
  } catch {
    error.value = '新建设定节点失败'
  } finally {
    busy.value = false
  }
}

async function chooseActive(): Promise<void> {
  if (busy.value) return
  const idx = active.value
  const candidate = results.value[idx]
  if (candidate) {
    await chooseCandidate(candidate)
    return
  }
  if (showCreate.value && idx >= results.value.length) {
    await createNode()
  }
}

/* ------------------------------ 键盘（捕获阶段） ------------------------------ */

function onGlobalKeydown(event: KeyboardEvent): void {
  if (!owner.value || !panel.value) return
  if (event.isComposing || composing || event.keyCode === 229) return
  const key = event.key
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    moveActive(key === 'ArrowDown' ? 1 : -1)
    return
  }
  if (key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    void chooseActive()
    return
  }
  if (key === 'Escape' || key === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    cancel()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown, true)
  if (owner.value && panel.value) {
    if (!results.value.length) void runSearch(panel.value.query ?? '')
    void nextTick(focusInput)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown, true)
  if (searchTimer) clearTimeout(searchTimer)
  searchSeq += 1
})
</script>

<template>
  <FloatingLayer
    v-if="owner && panel"
    :x="layerX"
    :y="layerY"
    :width="420"
    :min-width="320"
    :close-on-outside="true"
    :close-on-esc="true"
    layer-key="linkPicker"
    :z-index="1020"
    @close="onLayerClose"
  >
    <section class="rl-link-picker" role="dialog" v-label="'插入链接'" @contextmenu.prevent>
      <header class="rl-link-picker__head">
        <OIcon name="link" :size="13" />
        <span class="rl-link-picker__title">插入链接</span>
        <span class="rl-link-picker__hint">设定节点 · 设定集 · 仓库笔记</span>
      </header>

      <label class="rl-link-picker__search">
        <OIcon name="search" :size="13" />
        <input
          ref="inputEl"
          :value="query"
          type="text"
          class="rl-link-picker__input"
          placeholder="搜索名称，或按 Enter 新建设定节点…"
          spellcheck="false"
          autocomplete="off"
          :disabled="busy"
          @input="onInput"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
        />
        <button
          v-if="query"
          type="button"
          class="rl-link-picker__clear"

          v-label="'清空搜索'"
          @click="clearQuery"
        >
          <OIcon name="close" :size="11" />
        </button>
      </label>

      <div class="rl-link-picker__list" role="listbox" v-label="'链接候选'">
        <div v-if="loading && !results.length" class="rl-link-picker__state">搜索中…</div>

        <button
          v-for="(item, idx) in results"
          :key="candidateKey(item)"
          type="button"
          role="option"
          class="rl-link-picker__item"
          :class="{ 'is-active': active === idx }"
          :aria-selected="active === idx"
          :data-index="idx"
          @mouseenter="active = idx"
          @click="chooseCandidate(item)"
        >
          <span class="rl-link-picker__icon">
            <OIcon :name="candidateIcon(item)" :size="13" />
          </span>
          <span class="rl-link-picker__body">
            <span class="rl-link-picker__name">{{ item.title }}</span>
            <span v-if="item.subtitle" class="rl-link-picker__sub">{{ item.subtitle }}</span>
          </span>
          <span class="rl-link-picker__kind" :class="`is-${item.kind}`">
            {{ kindLabel(item.kind) }}
          </span>
        </button>

        <button
          v-if="showCreate"
          type="button"
          role="option"
          class="rl-link-picker__item rl-link-picker__create"
          :class="{ 'is-active': active === results.length }"
          :aria-selected="active === results.length"
          :data-index="results.length"
          @mouseenter="active = results.length"
          @click="createNode"
        >
          <span class="rl-link-picker__icon">
            <OIcon name="plus" :size="13" />
          </span>
          <span class="rl-link-picker__body">
            <span class="rl-link-picker__name">新建设定节点：{{ trimmed }}</span>
            <span class="rl-link-picker__sub">创建后自动补块 ID 并插入 [[#^块ID|标题]]</span>
          </span>
        </button>

        <div
          v-if="!loading && !results.length && !showCreate"
          class="rl-link-picker__state"
        >
          {{ trimmed ? '没有匹配的目标，可直接新建' : '输入关键词搜索设定节点、设定集或仓库笔记' }}
        </div>
      </div>

      <div v-if="error" class="rl-link-picker__error" role="alert">{{ error }}</div>

      <footer class="rl-link-picker__foot">
        <span>↑ ↓ 选择 · Enter 插入 · Esc / Tab 关闭</span>
        <span v-if="hasReplaceRange" class="rl-link-picker__replace">将替换正文中的 [[ 输入</span>
      </footer>
    </section>
  </FloatingLayer>
</template>

<style scoped>
.rl-link-picker {
  display: flex;
  flex-direction: column;
  max-height: min(460px, calc(100vh - 24px));
  overflow: hidden;
  color: var(--rl-text);
  background: var(--rl-bg);
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-l);
  box-shadow: var(--rl-shadow-l);
  font-family: var(--rl-font);
  font-size: 0.84rem;
}

.rl-link-picker__head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 12px 7px;
  color: var(--rl-text);
  border-bottom: 1px solid var(--rl-border);
}

.rl-link-picker__title {
  font-weight: 600;
  font-size: 0.86rem;
}

.rl-link-picker__hint {
  margin-left: auto;
  color: var(--rl-text-faint);
  font-size: 0.72rem;
  white-space: nowrap;
}

.rl-link-picker__search {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 8px 10px 4px;
  padding: 4px 8px;
  border: 1px solid var(--rl-border-strong);
  border-radius: var(--rl-radius-m);
  background: var(--rl-bg-secondary);
  color: var(--rl-text-muted);
}

.rl-link-picker__search:focus-within {
  border-color: var(--rl-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--rl-accent) 20%, transparent);
}

.rl-link-picker__input {
  flex: 1 1 auto;
  min-width: 0;
  height: 24px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--rl-text);
  font-size: 0.84rem;
  outline: none;
}

.rl-link-picker__input::placeholder {
  color: var(--rl-text-faint);
}

.rl-link-picker__clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--rl-text-muted);
  cursor: pointer;
}

.rl-link-picker__clear:hover {
  background: var(--rl-bg-hover);
  color: var(--rl-text);
}

.rl-link-picker__list {
  flex: 1 1 auto;
  min-height: 40px;
  max-height: 300px;
  overflow-y: auto;
  padding: 4px 6px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.rl-link-picker__item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: var(--rl-radius-s);
  background: transparent;
  color: var(--rl-text);
  text-align: left;
  cursor: pointer;
}

.rl-link-picker__item.is-active,
.rl-link-picker__item:hover {
  background: var(--rl-bg-hover);
  border-color: var(--rl-border);
}

.rl-link-picker__item.is-active {
  border-color: color-mix(in srgb, var(--rl-accent) 36%, transparent);
  background: color-mix(in srgb, var(--rl-accent) 10%, transparent);
}

.rl-link-picker__icon {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: var(--rl-radius-s);
  background: var(--rl-bg-secondary);
  color: var(--rl-text-muted);
}

.rl-link-picker__body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.rl-link-picker__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.84rem;
  font-weight: 500;
}

.rl-link-picker__sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rl-text-muted);
  font-size: 0.72rem;
}

.rl-link-picker__kind {
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--rl-bg-secondary);
  color: var(--rl-text-muted);
  font-size: 0.68rem;
  white-space: nowrap;
}

.rl-link-picker__kind.is-node {
  color: var(--rl-accent);
  background: color-mix(in srgb, var(--rl-accent) 12%, transparent);
}

.rl-link-picker__kind.is-note {
  color: var(--rl-text-muted);
}

.rl-link-picker__create {
  border-top: 1px dashed var(--rl-border);
  border-radius: 0 0 var(--rl-radius-s) var(--rl-radius-s);
}

.rl-link-picker__create .rl-link-picker__icon {
  color: var(--rl-accent);
}

.rl-link-picker__state {
  padding: 14px 10px;
  color: var(--rl-text-muted);
  font-size: 0.8rem;
  text-align: center;
}

.rl-link-picker__error {
  margin: 2px 10px 4px;
  padding: 5px 8px;
  border: 1px solid color-mix(in srgb, var(--color-red, #e05252) 40%, transparent);
  border-radius: var(--rl-radius-s);
  background: color-mix(in srgb, var(--color-red, #e05252) 9%, transparent);
  color: var(--color-red, #e05252);
  font-size: 0.76rem;
  line-height: 1.45;
}

.rl-link-picker__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px 8px;
  border-top: 1px solid var(--rl-border);
  color: var(--rl-text-faint);
  font-size: 0.7rem;
}

.rl-link-picker__replace {
  color: var(--rl-text-muted);
  white-space: nowrap;
}
</style>
