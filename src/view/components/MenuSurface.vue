<script setup lang="ts">
import { vLabel } from '../common/label'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, type ObjectDirective } from 'vue'
import { setIcon } from 'obsidian'
import { menuSide, type MenuSide } from '../../core/context-actions'
import type { MenuItem } from '../common/menu-target'

const props = defineProps<{ x: number; y: number; items: MenuItem[]; label: string }>()
const emit = defineEmits<{ close: []; execute: [item: MenuItem] }>()
const vIcon: ObjectDirective<HTMLElement, string> = {
  mounted(el, { value }) { setIcon(el, value) },
  updated(el, { value, oldValue }) { if (value !== oldValue) setIcon(el, value) },
}
const root = ref<HTMLElement | null>(null)
const main = ref<HTMLElement | null>(null)
const child = ref<HTMLElement | null>(null)
const side = ref<MenuSide>('right')
const opened = ref('')
const parent = computed(() => props.items.find(item => item.id === opened.value))
const inline = computed(() => !!parent.value && side.value === 'inline')
const childItems = computed(() => parent.value?.children ?? [])
const hot = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
let closeTimer: ReturnType<typeof setTimeout> | undefined
let frame = 0
let keyboardChild = false
const previous = document.activeElement as HTMLElement | null
function dismiss() {
  if (previous?.isConnected && root.value?.contains(document.activeElement)) previous.focus({ preventScroll: true })
  emit('close')
}
const edge = 8
const clamp = (n: number, max: number) => Math.max(edge, Math.min(n, max - edge))

function position() {
  const a = main.value
  if (!a) return
  const x = clamp(props.x, innerWidth - a.offsetWidth)
  const y = clamp(props.y, innerHeight - a.offsetHeight)
  a.style.left = x + 'px'
  a.style.top = y + 'px'
  const b = child.value
  if (!b || !parent.value) return
  const rect = a.querySelector<HTMLElement>('[data-open="true"]')?.getBoundingClientRect()
  if (!rect) return
  const left = inline.value ? x : side.value === 'left' ? x - b.offsetWidth - 4 : x + a.offsetWidth + 4
  b.style.left = clamp(left, innerWidth - b.offsetWidth) + 'px'
  b.style.top = clamp(inline.value ? y : rect.top - 5, innerHeight - b.offsetHeight) + 'px'
}

function stopTimer() {
  clearTimeout(timer)
  clearTimeout(closeTimer)
}
function buttons(sub: boolean) {
  return Array.from((sub ? child : main).value?.querySelectorAll<HTMLButtonElement>('button[data-action]') ?? [])
}
function mark(button?: HTMLButtonElement) {
  if (!button) return
  hot.value = button.dataset.action ?? ''
  button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  // 行内编辑器持有真实选区，键盘漫游时保留其焦点。
  if (!document.activeElement?.closest('[contenteditable="true"]')) button.focus({ preventScroll: true })
}
function back(keyboard = false) {
  stopTimer()
  const old = opened.value
  opened.value = ''
  keyboardChild = false
  hot.value = keyboard ? old : ''
  if (keyboard) void nextTick(() => mark(buttons(false).find(b => b.dataset.action === old)))
}
function expand(item: MenuItem, keyboard: boolean) {
  stopTimer()
  const a = main.value
  if (!a) return
  side.value = menuSide(a.getBoundingClientRect().left, a.offsetWidth, innerWidth, a.offsetWidth)
  opened.value = item.id
  hot.value = item.id
  keyboardChild = keyboard || inline.value
  void nextTick(() => {
    if (child.value) child.value.scrollTop = 0
    position()
    if (keyboard) mark(buttons(true).find(b => b.dataset.action !== 'return'))
  })
}
function hover(item: MenuItem, event: PointerEvent, sub: boolean) {
  if (event.pointerType === 'touch') return
  stopTimer()
  keyboardChild = sub
  hot.value = item.id
  if (sub || item.id === opened.value) return
  // 经过相邻行斜移到子菜单时，短暂保留旧面板。
  if (item.children) {
    const a = main.value!
    if (menuSide(a.getBoundingClientRect().left, a.offsetWidth, innerWidth, a.offsetWidth) !== 'inline')
      timer = setTimeout(() => expand(item, false), opened.value ? 235 : 140)
  } else if (opened.value) {
    timer = setTimeout(() => { opened.value = '' }, 240)
  }
}
function leave() {
  clearTimeout(timer)
  if (!inline.value && opened.value) closeTimer = setTimeout(() => back(), 320)
}
function choose(item: MenuItem, keyboard = false) {
  if (item.children) expand(item, keyboard)
  else emit('execute', item)
}
function outside(event: Event) {
  if (!root.value?.contains(event.target as Node)) emit('close')
}
function keydown(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) { emit('close'); return }
  if (e.ctrlKey || e.metaKey || e.altKey) {
    if (!['Control', 'Meta', 'Alt'].includes(e.key)) dismiss()
    return
  }
  const key = e.key
  if (key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); dismiss(); return }
  if (!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Escape','Home','End','Enter',' '].includes(key)) {
    if (key === 'Backspace' || key === 'Delete') {
      e.preventDefault()
      e.stopImmediatePropagation()
      dismiss()
    } else if (key.length === 1) dismiss()
    return
  }
  e.preventDefault()
  e.stopImmediatePropagation()
  stopTimer()
  if (key === 'Escape' || key === 'ArrowLeft') {
    if (parent.value) back(true)
    else if (key === 'Escape') dismiss()
    return
  }
  const sub = !!parent.value && (keyboardChild || inline.value)
  const list = buttons(sub)
  const i = list.findIndex(b => b.dataset.action === hot.value)
  if (key === 'ArrowRight' || key === 'Enter' || key === ' ') {
    if (i < 0) { mark(list[0]); return }
    const item = (sub ? childItems.value : props.items).find(it => it.id === hot.value)
    if (item?.children) expand(item, true)
    else if (key !== 'ArrowRight') {
      if (hot.value === 'return') back(true)
      else list[i].click()
    }
    return
  }
  if (!sub && opened.value) opened.value = ''
  const index = key === 'Home' ? 0 : key === 'End' ? list.length - 1
    : key === 'ArrowDown' ? (i + 1) % list.length : i <= 0 ? list.length - 1 : i - 1
  mark(list[index])
}
function close() { emit('close') }
function reposition() {
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; position() })
}
let observer: ResizeObserver | undefined
onMounted(() => {
  position()
  observer = new ResizeObserver(reposition)
  if (main.value) observer.observe(main.value)
  window.addEventListener('pointerdown', outside, true)
  window.addEventListener('scroll', outside, true)
  window.addEventListener('wheel', outside, { capture: true, passive: true })
  window.addEventListener('keydown', keydown, true)
  window.addEventListener('resize', close)
  window.addEventListener('blur', close)
})
onBeforeUnmount(() => {
  stopTimer()
  observer?.disconnect()
  if (frame) cancelAnimationFrame(frame)
  window.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('scroll', outside, true)
  window.removeEventListener('wheel', outside, true)
  window.removeEventListener('keydown', keydown, true)
  window.removeEventListener('resize', close)
  window.removeEventListener('blur', close)
})
function panelRef(el: unknown, sub: boolean) {
  if (sub) child.value = el as HTMLElement | null
  else main.value = el as HTMLElement | null
}
</script>

<template>
  <Teleport to="body">
    <div ref="root" class="rl-root rl-portal rl-menu-host" @contextmenu.prevent.stop @mousedown.prevent>
      <section v-for="(panel, depth) in (parent ? [items, childItems] : [items])" :key="depth"
        :ref="el => panelRef(el, !!depth)" class="rl-context-menu"
        :class="{ 'is-sub': depth, 'is-covered': !depth && inline }"
        role="menu" v-label="depth ? parent?.label : label" :aria-hidden="!depth && inline || undefined"
        @pointerenter="stopTimer" @pointerleave="leave" @scroll="!depth && parent && !inline && back()">
        <template v-if="depth && inline">
          <button class="rl-cm-item rl-cm-back" role="menuitem" type="button" data-action="return" tabindex="-1"
            :class="{ 'is-hot': hot === 'return' }" @click="back(true)" @pointerenter="hot = 'return'">
            <span v-icon="'chevron-left'" class="rl-cm-icon" />{{ parent?.label }}
          </button>
          <div class="rl-cm-rule" role="separator" />
        </template>
        <template v-for="item in panel" :key="item.id">
          <div v-if="item.separator" class="rl-cm-rule" role="separator" />
          <div v-if="item.colors" class="rl-cm-palette" role="group" v-label="item.label">
            <div>{{ item.label }}</div>
            <div class="rl-cm-shades">
              <button v-for="color in item.colors" :key="color.id" type="button" class="rl-cm-color"
                :class="{ 'is-hot': hot === color.id }" role="menuitem" tabindex="-1"
                v-label="color.label" :data-action="color.id" @pointerenter="hot = color.id"
                @click="choose(color)">
                <span v-if="color.color" :style="{ backgroundColor: color.color }" />
                <span v-else v-icon="'ban'" class="rl-cm-icon" />
              </button>
            </div>
          </div>
          <button v-else class="rl-cm-item" role="menuitem" type="button" tabindex="-1"
            :aria-haspopup="item.children ? 'menu' : undefined" :aria-expanded="item.children ? item.id === opened : undefined"
            :data-action="item.id" :data-open="!depth && opened === item.id"
            :class="{ 'is-hot': hot === item.id, 'is-danger': item.id === 'delete' }"
            @pointerenter="hover(item, $event, !!depth)" @click="choose(item)">
            <span class="rl-cm-icon" v-icon="item.icon" aria-hidden="true" />
            <span class="rl-cm-label">{{ item.label }}</span>
            <span v-if="item.children" v-icon="'chevron-right'" class="rl-cm-icon rl-cm-next" aria-hidden="true" />
            <span v-else-if="item.hint" class="rl-cm-key">{{ item.hint }}</span>
          </button>
        </template>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.rl-menu-host { position: fixed; inset: 0; pointer-events: none; z-index: max(1100, var(--layer-menu, 1100)); user-select: none }
.rl-context-menu {
  position: absolute; width: min(258px, calc(100vw - 16px)); max-height: calc(100vh - 16px);
  pointer-events: auto; padding: 5px; overflow: auto; overscroll-behavior: contain;
  background: var(--background-primary); border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-l, 10px); box-shadow: var(--shadow-s, 0 3px 14px #0002), 0 8px 28px #0000000c;
  font: max(13px, var(--font-ui-small, 13px))/1.45 var(--rl-font-ui); color: var(--text-normal);
}
.rl-context-menu.is-covered { visibility: hidden; pointer-events: none }
.rl-cm-rule { border-top: 1px solid var(--background-modifier-border); margin: 4px 6px; opacity: .76 }
.rl-context-menu button.rl-cm-item, .rl-context-menu button.rl-cm-color {
  display: flex; align-items: center; justify-content: flex-start; gap: 10px; width: 100%;
  min-height: 31px; height: auto; margin: 0; padding: 5px 9px; text-align: left; border: 0;
  font: inherit; font-weight: 400; color: inherit; background: none; border-radius: var(--radius-s, 5px);
  cursor: pointer; box-shadow: none; white-space: nowrap; outline-offset: -2px;
}
.rl-cm-icon { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; color: var(--text-muted) }
.rl-cm-icon :deep(svg) { width: 16px; height: 16px; stroke-width: 1.75 }
.rl-cm-next, .rl-cm-key { margin-left: auto; color: var(--text-muted); flex: none }
.rl-cm-label { min-width: 0; overflow: hidden; text-overflow: ellipsis }
.rl-cm-next :deep(svg) { width: 14px; height: 14px }
.rl-cm-key { font-size: var(--font-ui-smaller, 12px); font-variant-numeric: tabular-nums }
.rl-context-menu button:is(.is-hot, [data-open="true"], :focus-visible) {
  background: var(--background-modifier-hover); color: var(--text-normal)
}
.rl-context-menu .rl-cm-item.is-danger, .rl-cm-item.is-danger .rl-cm-icon { color: var(--text-error, #bd4444) }
.rl-context-menu .rl-cm-item.is-danger.is-hot { background: color-mix(in srgb, var(--text-error, #bd4444) 10%, transparent) }
.rl-cm-back { color: var(--text-muted) }
.rl-cm-palette { padding: 3px 6px; color: var(--text-muted); font-size: var(--font-ui-smaller, 12px) }
.rl-cm-shades { display: flex; flex-wrap: wrap; margin-top: 3px }
.rl-context-menu button.rl-cm-color { width: 25px; padding: 4px; min-height: 26px; justify-content: center }
.rl-cm-color span:not(.rl-cm-icon) { width: 16px; height: 16px; border-radius: 4px; border: 1px solid #80808040 }
@media (pointer: coarse) { .rl-context-menu button.rl-cm-item { min-height: 40px } }
</style>