<script setup lang="ts">
import { vLabel } from './common/label'
import { computed, inject, type ObjectDirective } from 'vue'
import { Notice, setIcon } from 'obsidian'
import { useLoreStore } from './lore-context'
import { WORKBENCH } from './workbench'
import { flushAllLoreEditors, revealAndFocusLoreRow } from './InlineRichText.vue'

defineProps<{ navOpen: boolean }>()
const emit = defineEmits<{ (e: 'toggle-nav'): void }>()
const host = inject(WORKBENCH)!
const store = useLoreStore()
const state = store.state
const focused = host.focused
const doc = computed(() => state.activeDoc)
const views = [
  { id: 'write', label: '节点大纲', icon: 'list-tree' },
  { id: 'map', label: '视觉导图', icon: 'network' },
  { id: 'orbit', label: '关系图谱', icon: 'orbit' },
] as const

const vIcon: ObjectDirective<HTMLElement, string> = {
  mounted(el, { value }) { setIcon(el, value) },
  updated(el, { value, oldValue }) { if (value !== oldValue) setIcon(el, value) },
}

function newNode() {
  const path = state.activeDocPath
  if (!path) return host.newDocument()
  if (!flushAllLoreEditors()) return
  const uid = host.append(path)
  if (!uid) { new Notice('无法在当前位置追加节点'); return }
  store.selectNode(path, uid, { reveal: true })
  if (state.view === 'write') void revealAndFocusLoreRow(uid)
}

function toggleLinks() {
  const open = focused.value || !state.ui.linksOpen
  focused.value = false
  store.setLinksOpen(open)
}
</script>

<template>
  <header class="rl-top" v-label="'工作台导航'">
    <button class="clickable-icon" v-label="'设定目录'" :aria-expanded="navOpen" @click="emit('toggle-nav')">
      <span v-icon="'panel-left'" />
    </button>
    <div class="rl-top-history">
      <button class="clickable-icon" v-label="'后退 (Alt+←)'" :disabled="!host.branch.value && !state.ui.historyBack.length" @click="host.branch.value ? host.leaveBranch() : store.goBack()"><span v-icon="'chevron-left'" /></button>
      <button class="clickable-icon" v-label="'前进 (Alt+→)'" :disabled="!state.ui.historyForward.length" @click="store.goForward()"><span v-icon="'chevron-right'" /></button>
    </div>
    <button class="rl-top-doc clickable-icon" v-label="'快速跳转到设定集或条目'" @click="host.quickSwitch()">
      <span v-icon="'book-open'" />
      <strong>{{ doc?.title || '世界设定' }}</strong>
      <span v-icon="'chevron-down'" />
    </button>
    <nav class="rl-top-views" v-label="'设定视图'">
      <button v-for="v in views" :key="v.id" class="clickable-icon" :data-view="v.id" :class="{ 'is-active': state.view === v.id }" v-label="v.label"
        :aria-pressed="state.view === v.id" @click="store.setView(v.id)">
        <span v-icon="v.icon" /><span class="rl-top-label">{{ v.label }}</span>
      </button>
    </nav>
    <button class="clickable-icon rl-top-source" v-label="'在右侧打开源笔记'" :disabled="!doc" @click="host.source('split')"><span v-icon="'file-text'" /></button>
    <button class="clickable-icon" v-label="focused ? '退出专注模式' : '专注模式'" :aria-pressed="focused" @click="host.toggleFocus()">
      <span v-icon="focused ? 'minimize' : 'maximize'" />
    </button>
    <button class="clickable-icon" v-label="host.pinned.value ? '条目检查器（已固定）' : '链接与引用'" :aria-pressed="!focused && state.ui.linksOpen" @click="toggleLinks">
      <span v-icon="'panel-right'" />
    </button>
    <button class="clickable-icon rl-top-new" v-label="doc ? (host.branch.value ? '添加子项' : '新建节点') : '新建设定集'" @click="newNode">
      <span v-icon="'plus'" /><span class="rl-top-label">{{ doc ? (host.branch.value ? '添加子项' : '新建节点') : '新建设定集' }}</span>
    </button>
    <button class="clickable-icon" v-label="'更多操作'" aria-haspopup="menu" @click="host.more($event)"><span v-icon="'more-horizontal'" /></button>
  </header>
</template>

<style scoped>
.rl-top, .rl-top-history, .rl-top-views, .rl-top button, .rl-top span {
  display: flex;
  align-items: center;
}
.rl-top {
  flex: none;
  padding: 8px 12px;
  gap: 5px;
  background: var(--rl-paper);
  border-bottom: 1px solid var(--rl-hairline);
  font: var(--rl-fs-xs)/1.4 var(--rl-font-ui);
}
.rl-top button {
  flex: none;
  justify-content: center;
  gap: 6px;
  padding: 0 7px;
  height: 30px;
  border-radius: var(--rl-radius-s);
  box-shadow: none;
  background: transparent;
  border: none;
  color: var(--rl-ink-muted);
  white-space: nowrap;
  --icon-size: 16px;
}
.rl-top button:disabled { opacity: .4 }
.rl-top button:hover:not(:disabled) { background: var(--rl-bg-hover); color: var(--rl-ink) }
.rl-top button[aria-pressed="true"] { color: var(--text-accent); background: var(--rl-accent-soft) }
.rl-top .rl-top-doc { min-width: 0; flex: 0 1 auto; margin-right: auto; color: var(--rl-ink); font-size: var(--rl-fs-s) }
.rl-top-doc strong { font-weight: 600; overflow: hidden; text-overflow: ellipsis }
.rl-top-doc span { color: var(--rl-ink-muted); --icon-size: 14px }
.rl-top-views { gap: 2px; background: var(--rl-paper-secondary); border-radius: var(--rl-radius-m); padding: 3px; margin-inline: 4px }
.rl-top-views button { height: 26px; padding-inline: 10px }
.rl-top-views button[aria-pressed="true"] { background: var(--rl-paper); box-shadow: var(--shadow-s); color: var(--rl-ink); font-weight: 600 }
.rl-top .rl-top-new { background: var(--rl-accent); color: var(--rl-on-accent); padding-inline: 10px }
.rl-top .rl-top-new:hover:not(:disabled) { background: var(--rl-accent-hover); color: var(--rl-on-accent) }
@container rl-shell (max-width: 875px) {
  .rl-top .rl-top-label { display: none }
  .rl-top { gap: 2px; padding: 6px }
  .rl-top-views button, .rl-top .rl-top-new { padding-inline: 7px }
}
@container rl-shell (max-width: 540px) {
  .rl-top-history, .rl-top .rl-top-source, .rl-top-doc span:first-child { display: none }
}
@container rl-shell (max-width: 390px) {
  .rl-top .rl-top-doc { margin-right: 0 }
  .rl-top-doc strong { display: none }
  .rl-top-doc span:first-child { display: flex }
  .rl-top-doc span:last-child { display: none }
  .rl-top { justify-content: space-between; flex-wrap: wrap }
  .rl-top-views { margin-inline: 0 }
}
@media (pointer: coarse) {
  .rl-top button { min-height: 38px; min-width: 34px }
}
</style>
