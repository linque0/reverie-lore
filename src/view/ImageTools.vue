<script setup lang="ts">
import { vLabel } from './common/label'
import { computed, inject, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import { Modal, Notice } from 'obsidian'
import type { LoreImageRef, LoreImageUi, LoreNode } from '../core/types'
import { imageConfig } from './common/image-display'
import { useLoreStore } from './lore-context'
import { WORKBENCH } from './workbench'

const props = defineProps<{ node: LoreNode; image: LoreImageRef; index: number }>()
const host = inject(WORKBENCH)!
const store = useLoreStore()
const tools = ref<HTMLElement | null>(null)
const pending = ref(false)
const draft = ref<number | null>(null)
const config = computed(() => imageConfig(store, props.node))
const key = computed(() => config.value?.[props.image.raw] ? props.image.raw : props.image.target)
const ui = computed(() => config.value?.[key.value])
const pixels = computed(() => draft.value ?? ui.value?.width ?? props.image.width)
function imageEl() {
  return tools.value?.parentElement?.querySelectorAll<HTMLImageElement>('img.rl-image')[props.index]
}
function paint() {
  const width = pixels.value
  const hidden = ui.value?.hidden
  const el = imageEl()
  if (!el) return
  // 只改显示样式，保留 contenteditable 的 data-md 和 width 原值。
  el.style.display = hidden ? 'none' : ''
  el.style.width = width ? width + 'px' : ''
  el.style.maxWidth = width ? '100%' : ''
  el.style.cursor = 'zoom-in'
}
watchEffect(paint, { flush: 'post' })
let observer: MutationObserver | undefined
let modal: Modal | null = null
function preview() {
  const src = imageEl()?.getAttribute('src')
  if (!src) { new Notice('未找到图片，请检查附件路径'); return }
  modal = new Modal(host.app)
  modal.titleEl.setText(props.image.alt || '图片预览')
  const img = modal.contentEl.createEl('img', { attr: { src, alt: props.image.alt } })
  img.style.cssText = 'max-width:100%;max-height:70vh;display:block;margin:auto;object-fit:contain'
  modal.open()
}
function onImage(event: MouseEvent) {
  if (event.target !== imageEl()) return
  event.preventDefault()
  event.stopPropagation()
  preview()
}
onMounted(() => {
  const root = tools.value?.parentElement
  if (!root) return
  root.addEventListener('click', onImage, true)
  observer = new MutationObserver(paint)
  observer.observe(root, { childList: true, subtree: true })
  paint()
})
onBeforeUnmount(() => {
  observer?.disconnect()
  tools.value?.parentElement?.removeEventListener('click', onImage, true)
  modal?.close()
})

async function save(next: LoreImageUi | null) {
  if (pending.value) return
  pending.value = true
  try {
    if (!await store.setNodeImageUi(props.node.docPath, props.node.uid, key.value, next))
      new Notice('图片显示设置未保存')
  } finally {
    draft.value = null
    pending.value = false
  }
}
function resize(e: Event) {
  draft.value = (e.target as HTMLInputElement).valueAsNumber
}
</script>

<template>
  <div ref="tools" class="rl-img-tools" @click.stop @pointerdown.stop>
    <button type="button" @click="preview">{{ ui?.hidden ? '已隐藏' : '预览' }}{{ node.images.length > 1 ? index + 1 : '' }}</button>
    <template v-if="!ui?.hidden">
      <input type="range" v-label="'图片显示宽度'" min="48" max="960" step="8"
        :value="pixels || 320" :disabled="pending" @input="resize"
        @change="save({ width: ($event.target as HTMLInputElement).valueAsNumber })" />
      <span>{{ pixels ? pixels + ' px' : '自动' }}</span>
    </template>
    <button type="button" :disabled="pending" @click="save(ui?.hidden ? (ui.width ? { width: ui.width } : null) : { ...ui, hidden: true })">
      {{ ui?.hidden ? '显示图片' : '隐藏' }}
    </button>
    <button v-if="ui" type="button" :disabled="pending" @click="save(null)">恢复默认</button>
    <small v-if="!node.blockId">首次调整会添加块 ID</small>
  </div>
</template>

<style scoped>
.rl-img-tools { display: flex; flex: 1 0 100%; align-items: center; flex-wrap: wrap; gap: 4px 7px;
  margin: 4px 0; color: var(--rl-ink-muted); font: var(--rl-fs-xs)/1.4 var(--rl-font-ui); min-width: 0 }
.rl-img-tools button { padding: 3px 6px; height: auto; background: var(--rl-paper-secondary);
  border: none; border-radius: var(--rl-radius-s); color: inherit; box-shadow: none }
.rl-img-tools button:hover { background: var(--rl-accent-soft); color: var(--text-accent) }
.rl-img-tools input { width: min(112px, 42%); margin: 0; accent-color: var(--rl-accent) }
.rl-img-tools span { font-variant-numeric: tabular-nums; min-width: 40px }
</style>
