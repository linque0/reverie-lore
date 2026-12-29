<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import type { LoreNode } from '../core/types'
import { useLoreStore } from './lore-context'
import { vLabel } from './common/label'

const props = defineProps<{ node: LoreNode }>()
const emit = defineEmits<{ close: []; back: []; enter: []; history: [redo: boolean] }>()
const store = useLoreStore()
const field = ref<HTMLTextAreaElement | null>(null)
const draft = ref(props.node.annotation ?? '')
let pending: ReturnType<typeof setTimeout> | undefined
let composing = false

function flush(): boolean {
  if (composing) return false
  if (!pending) return true
  clearTimeout(pending)
  pending = undefined
  return store.updateNodeAnnotation(props.node.docPath, props.node.uid, draft.value)
}

function onInput() {
  if (!field.value) return
  draft.value = field.value.value
  clearTimeout(pending)
  pending = setTimeout(flush, 160)
}

function onFocus() {
  const { docPath, uid } = props.node
  if (store.state.activeUid !== uid) store.selectNode(docPath, uid, { recordHistory: false, reveal: false })
}

function onBlur() {
  if (composing) return
  flush()
  emit('close')
}

function endComposition() {
  composing = false
  onInput()
  if (field.value !== document.activeElement) onBlur()
}

function onKeydown(event: KeyboardEvent) {
  if (composing || event.isComposing || event.keyCode === 229) return
  const el = field.value
  if (!el) return
  const key = event.key.toLowerCase()
  const mod = event.ctrlKey || event.metaKey
  const atStart = el.selectionStart === 0 && el.selectionEnd === 0
  if (mod && (key === 'z' || key === 'y')) {
    event.preventDefault()
    if (flush()) emit('history', key === 'y' || event.shiftKey)
  } else if (key === 'escape' || (atStart && !event.shiftKey && (key === 'backspace' || key === 'arrowup'))) {
    event.preventDefault()
    if (!event.repeat && flush()) emit('back')
  } else if (key === 'enter' && !event.shiftKey && !event.altKey) {
    event.preventDefault()
    if (flush()) emit('enter')
  }
}

function focus() {
  const el = field.value
  if (!el) return
  el.focus({ preventScroll: true })
  el.setSelectionRange(el.value.length, el.value.length)
  el.scrollIntoView({ block: 'nearest' })
}

// 输入后立即撤销时，提交和回退可能在同一帧内完成。历史恢复会替换节点对象。
watch(() => [props.node, props.node.annotation] as const, ([, value]) => {
  if (!pending && !composing) draft.value = value ?? ''
})
onBeforeUnmount(() => {
  if (!composing) flush()
  clearTimeout(pending)
})
defineExpose({ focus, flush })
</script>

<template>
  <div class="rl-annotation" @contextmenu.stop>
    <span class="rl-annotation__mirror" aria-hidden="true">{{ draft }}</span>
    <textarea ref="field" :value="draft" v-label="'节点批注'" placeholder="输入批注…" rows="1"
      spellcheck="false" @focus="onFocus" @blur="onBlur" @input="onInput" @keydown.stop="onKeydown"
      @compositionstart="composing = true" @compositionend="endComposition" />
  </div>
</template>

<style scoped>
/* 让批注随内容、缩放和分栏宽度一起换行，行高交由大纲的 ResizeObserver 记录。 */
.rl-annotation {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  font: 400 .85em/1.5 var(--rl-font-content);
  letter-spacing: normal;
}
.rl-annotation__mirror {
  visibility: hidden;
  pointer-events: none;
}
.rl-annotation__mirror::after { content: ' '; }
.rl-annotation__mirror,
.rl-annotation textarea {
  grid-area: 1 / 1;
  font: inherit;
  letter-spacing: inherit;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 0 2px;
  border: 0;
}
.rl-annotation textarea {
  width: 100%;
  min-width: 0;
  min-height: 1.5em;
  height: 100%;
  margin: 0;
  resize: none;
  overflow: hidden;
  box-shadow: none;
  background: transparent;
  color: var(--rl-text-muted);
  caret-color: var(--rl-accent);
  border-radius: var(--rl-radius-s);
}
.rl-annotation textarea:focus {
  outline: none;
  box-shadow: none;
  background: color-mix(in srgb, var(--rl-accent) 4%, transparent);
}
</style>
