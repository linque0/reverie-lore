<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { MAX_TAG_LENGTH, MAX_TAGS_PER_NODE } from '../core/constants'
import { cleanTagInput, collectTagPool, tagColor } from '../core/tags'
import { vLabel } from './common/label'
import FloatingLayer from './components/FloatingLayer.vue'
import OIcon from './components/OIcon.vue'
import { useLoreStore } from './lore-context'

const store = useLoreStore()
const panel = computed(() => store.state.overlays.tagPanel)
const target = computed(() => panel.value?.target)
const node = computed(() => {
  const t = target.value
  return t && store.getNode(t.docPath, t.uid)
})
const selected = computed(() => node.value?.tags ?? [])
const full = computed(() => selected.value.length >= MAX_TAGS_PER_NODE)
const pool = computed(() => collectTagPool(store.state.docs, Object.keys(store.state.meta.tagMeta)))

const input = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const query = ref('')
const active = ref(-1)
const error = ref('')
const busy = ref(false)
const name = computed(() => cleanTagInput(query.value))
const term = computed(() => name.value.toLowerCase())
const invalid = computed(() => {
  if (full.value) return '最多添加 ' + MAX_TAGS_PER_NODE + ' 个标签，请先移除一个'
  if (name.value.length > MAX_TAG_LENGTH) return '标签名最多 ' + MAX_TAG_LENGTH + ' 个字符'
  if (query.value.trim() && !name.value) return '请输入标签名'
  return ''
})

const alreadyAdded = computed(() => selected.value.some(tag => tag.toLowerCase() === term.value))
const choices = computed(() => {
  const available = pool.value.filter(tag => !selected.value.includes(tag.name)
    && tag.name.toLowerCase().includes(term.value))
  const exact = available.find(tag => tag.name.toLowerCase() === term.value)
  if (exact) return [exact, ...available.filter(tag => tag !== exact)]
  if (term.value && !invalid.value && !alreadyAdded.value) {
    return [{ name: name.value, count: null }, ...available]
  }
  return available
})
const hint = computed(() => {
  if (invalid.value || error.value) return invalid.value || error.value
  if (alreadyAdded.value) return '此节点已有该标签'
  if (!choices.value.length) return selected.value.length
    ? '已添加全部标签，输入新名称即可创建'
    : '输入标签名，按 Enter 创建并添加'
  return ''
})

function focusSearch(): void {
  void nextTick(() => input.value?.focus({ preventScroll: true }))
}

watch(target, t => {
  query.value = ''
  error.value = ''
  active.value = -1
  if (t) focusSearch()
}, { immediate: true })

watch(node, n => {
  if (target.value && !n) store.closeTagPanel()
})

watch([query, invalid, alreadyAdded], () => {
  error.value = ''
  active.value = term.value && !invalid.value && !alreadyAdded.value ? 0 : -1
  if (list.value) list.value.scrollTop = 0
})

async function toggleTag(tag: string): Promise<void> {
  const t = target.value
  if (!t || busy.value) return
  const tags = selected.value
  const remove = tags.includes(tag)
  if (!remove && full.value) return
  busy.value = true
  error.value = ''
  try {
    const ok = await store.setNodeTags(t.docPath, t.uid, remove
      ? tags.filter(item => item !== tag)
      : [...tags, tag])
    if (target.value !== t) return
    if (!ok) {
      error.value = '无法保存标签，请检查文档是否可写'
      return
    }
    if (!remove) {
      query.value = ''
      active.value = -1
    }
    await nextTick()
    if (store.state.saveError) error.value = '标签已更新，保存遇到问题，请检查工作台提示'
    focusSearch()
  } finally {
    busy.value = false
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') return // FloatingLayer 统一处理最上层浮窗
  e.stopPropagation()
  if (e.isComposing || e.keyCode === 229 || busy.value) return
  const count = choices.value.length
  if (e.key === 'Enter') {
    e.preventDefault()
    const choice = choices.value[active.value]
    if (choice && !invalid.value) void toggleTag(choice.name)
  } else if (!full.value && count && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault()
    active.value = e.key === 'ArrowDown'
      ? (active.value + 1) % count
      : active.value <= 0 ? count - 1 : active.value - 1
    void nextTick(() => list.value?.children[active.value]?.scrollIntoView({ block: 'nearest' }))
  }
}

function close(reason: string): void {
  if (reason === 'esc' && query.value) {
    query.value = ''
    focusSearch()
  } else {
    store.closeTagPanel()
  }
}

function onMove(x: number, y: number): void {
  store.moveOverlay('tagPanel', x, y)
}
</script>

<template>
  <FloatingLayer v-if="panel && node" :x="panel.x" :y="panel.y" :width="360"
    draggable layer-key="tagPanel" :z-index="1010" @move="onMove" @close="close">
    <section class="rl-tag-panel" role="dialog" v-label="'编辑标签'">
      <header aria-description="按住拖动面板">
        <OIcon name="tag" :size="16" />
        <strong>编辑标签</strong>
        <span class="rl-tag-title">{{ node.text.trim() || '空节点' }}</span>
        <button type="button" class="rl-tag-icon" v-label="'关闭标签面板'" data-rl-close>
          <OIcon name="close" :size="16" />
        </button>
      </header>

      <div class="rl-tag-body" data-rl-no-drag>
        <div v-if="selected.length" class="rl-tag-current">
          <div class="rl-tag-caption">已添加 <span>{{ selected.length }} / {{ MAX_TAGS_PER_NODE }}</span></div>
          <div class="rl-tag-chips">
            <button v-for="tag in selected" :key="tag" type="button" class="rl-tag-chip"
              :style="{ '--tag-color': tagColor(tag) }" :disabled="busy"
              v-label="'从此节点移除标签 ' + tag" @click="toggleTag(tag)">
              <span>#{{ tag }}</span><OIcon name="close" :size="12" />
            </button>
          </div>
        </div>

        <div class="rl-tag-search">
          <OIcon name="search" :size="15" />
          <input ref="input" v-model="query" type="text" placeholder="搜索或新建标签"
            v-label="'搜索或新建标签'" autocomplete="off" :readonly="busy" @keydown="onKeydown" />
          <button v-if="query" type="button" class="rl-tag-icon" v-label="'清空搜索'"
            @click="query = ''; focusSearch()"><OIcon name="close" :size="14" /></button>
        </div>
        <div v-if="hint" class="rl-tag-hint" :class="{ 'is-error': error || invalid }" role="status">{{ hint }}</div>
        <template v-if="choices.length && !full">
          <div v-if="!term" class="rl-tag-caption">可用标签 <span>使用次数</span></div>
          <div ref="list" class="rl-tag-list">
            <button v-for="(tag, index) in choices" :key="tag.name" type="button" class="rl-tag-choice"
              :class="{ 'is-active': active === index, 'is-new': tag.count === null }"
              :disabled="busy" @click="toggleTag(tag.name)">
              <template v-if="tag.count === null">
                <OIcon name="plus" :size="15" /><span>创建并添加「{{ tag.name }}」</span>
              </template>
              <template v-else>
                <b :style="{ color: tagColor(tag.name) }">#</b><span>{{ tag.name }}</span>
                <small>{{ tag.count }}</small>
              </template>
            </button>
          </div>
        </template>
      </div>
    </section>
  </FloatingLayer>
</template>

<style scoped>
.rl-tag-panel {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: min(480px, calc(100vh - 18px));
  overflow: hidden;
  font: 400 13px/1.45 var(--rl-font-ui);
  color: var(--rl-text);
  background: var(--rl-bg);
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-l);
  box-shadow: var(--rl-shadow-l);
}
.rl-tag-panel button {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  min-width: 0;
  max-width: 100%;
  height: auto;
  min-height: 0;
  padding: 0;
  margin: 0;
  font: inherit;
  color: inherit;
  background: transparent;
  box-shadow: none;
  border: 0;
  cursor: pointer;
}
.rl-tag-panel button:focus-visible {
  outline: 2px solid var(--rl-accent-line);
  outline-offset: -2px;
}
.rl-tag-panel :deep(svg) { flex: none; }
.rl-tag-panel header, .rl-tag-search, .rl-tag-caption {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
}
.rl-tag-panel header {
  padding: 9px 12px 9px 14px;
  background: var(--rl-paper-wash);
  border-bottom: 1px solid var(--rl-border);
  cursor: move;
}
.rl-tag-panel header strong { flex: none; font-size: 14px; font-weight: 600; }
.rl-tag-title {
  flex: 1;
  padding-left: 10px;
  border-left: 1px solid var(--rl-border);
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  color: var(--rl-text-muted);
}
.rl-tag-panel .rl-tag-icon {
  justify-content: center;
  width: 24px;
  height: 24px;
  color: var(--rl-text-muted);
}
.rl-tag-panel .rl-tag-icon:hover { background: var(--rl-bg-hover); color: var(--rl-text); }
.rl-tag-body, .rl-tag-current {
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: 10px;
  overflow-y: auto;
}
.rl-tag-body { padding: 14px; }
.rl-tag-current { flex: none; gap: 6px; }
.rl-tag-caption {
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
}
.rl-tag-caption span, .rl-tag-hint, .rl-tag-choice small {
  font-size: 12px;
  font-weight: 400;
  color: var(--rl-text-muted);
}
.rl-tag-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 108px;
  overflow-y: auto;
}
.rl-tag-panel .rl-tag-chip {
  padding: 4px 8px;
  border-radius: var(--rl-radius-m);
  background: color-mix(in srgb, var(--tag-color) 11%, var(--rl-bg));
  color: color-mix(in srgb, var(--tag-color) 38%, var(--rl-text));
}
.rl-tag-panel .rl-tag-chip:hover { background: color-mix(in srgb, var(--tag-color) 19%, var(--rl-bg)); }
.rl-tag-panel button span { white-space: normal; overflow-wrap: anywhere; text-align: left; }
.rl-tag-search {
  padding: 3px 7px 3px 10px;
  border-radius: var(--rl-radius-m);
  border: 1px solid var(--rl-border);
  color: var(--rl-text-muted);
}
.rl-tag-search:focus-within { border-color: var(--rl-accent); box-shadow: var(--rl-focus-ring); }
.rl-tag-search input[type=text] {
  flex: 1;
  width: 0;
  min-width: 0;
  height: 28px;
  padding: 0;
  margin: 0;
  outline: 0;
  border: 0;
  background: transparent;
  color: var(--rl-text);
  box-shadow: none;
  font: inherit;
  font-size: 14px;
}
.rl-tag-hint.is-error { color: var(--text-error); }
.rl-tag-list { min-height: 72px; overflow-y: auto; overscroll-behavior: contain; }
.rl-tag-list:has(> :only-child) { min-height: 0; }
.rl-tag-caption + .rl-tag-list { margin-top: -6px; }
.rl-tag-panel .rl-tag-choice {
  width: 100%;
  padding: 8px;
  justify-content: flex-start;
  border-radius: var(--rl-radius-m);
}
.rl-tag-choice b { width: 15px; font-size: 14px; }
.rl-tag-choice small { margin-left: auto; font-variant-numeric: tabular-nums; }
.rl-tag-panel .rl-tag-choice.is-new { color: var(--text-accent); }
.rl-tag-panel .rl-tag-choice.is-active { background: var(--rl-accent-soft); }
.rl-tag-panel .rl-tag-choice:hover { background: var(--rl-bg-hover); }
</style>
