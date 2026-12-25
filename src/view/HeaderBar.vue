<script setup lang="ts">
/**
 * 工作台页头（HeaderBar，零 props 容器；契约见 docs/CONTRACTS.md 5.1 / 6.3）。
 *
 * 内容：
 * - 后退 / 前进（`Alt+←/→`；禁用态取 `state.ui.historyBack/historyForward` 长度）；
 * - 面包屑：世界设定（→ 展开目录 / 窄档抽屉）› 设定集 › 祖先 … › 当前条目（点击祖先 `selectNode` 切换）；
 * - 标题（当前条目 / 设定集 / 视觉导图）、子节点与后代计数、当前设定集节点数、标签（点击联动目录检索）；
 * - 视图切换：节点大纲 / 阅读视图 / 视觉导图（`data-view` + `.is-active` → `store.setView`，保留当前条目）；
 * - 链接与引用开关（`setLinksOpen`）、同级条目入口（阅读视图）、新建节点（`addRoot` + `selectNode`）、
 *   新建设定集（内置标题输入浮层 → `createDocument`）、重新载入（`reload`）、插件设置（宿主设置页）。
 *
 * 事件：`open-nav`（请求外壳展开目录 / 打开抽屉）、`open-list`（阅读视图展开同级条目列 / 抽屉）。
 * 所有动作在 store 缺失时安全空操作；异步动作不抛出（store 内部已捕获）。
 */

import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { InjectionKey } from 'vue'
import type { LoreStore } from '../core/contracts'
import type { LoreNode, LoreViewMode } from '../core/types'
import { loreDescendants } from '../core/tree'
import { tagColor } from '../core/tags'

defineOptions({ name: 'HeaderBar' })

const emit = defineEmits<{
  (e: 'open-nav'): void
  (e: 'open-list'): void
}>()

/* ------------------------------ store 解析（零 props 约定） ------------------------------ */

const LORE_STORE_FALLBACK_KEY = Symbol.for('reverie-lore.store') as unknown as InjectionKey<LoreStore>
type LoreContextModule = { useLoreStore?: () => LoreStore }
const loreContextModules = import.meta.glob<LoreContextModule>('./lore-context.ts', { eager: true })
const externalUseLoreStore: (() => LoreStore) | null = (() => {
  for (const mod of Object.values(loreContextModules)) {
    if (mod && typeof mod.useLoreStore === 'function') return mod.useLoreStore
  }
  return null
})()

function resolveLoreStore(): LoreStore | null {
  const injected = inject(LORE_STORE_FALLBACK_KEY, null)
  if (injected) return injected
  if (externalUseLoreStore) {
    try {
      return externalUseLoreStore()
    } catch {
      return null
    }
  }
  return null
}

const store = resolveLoreStore()

/* ------------------------------ 派生状态 ------------------------------ */

const VIEW_OPTIONS: ReadonlyArray<{ id: LoreViewMode; label: string; title: string }> = [
  { id: 'write', label: '节点大纲', title: '节点大纲：按幕布方式编辑整棵设定树' },
  { id: 'detail', label: '阅读视图', title: '阅读视图：同级条目列 + 条目详情' },
  { id: 'map', label: '视觉导图', title: '视觉导图：层级导图与条目摘要列' },
]

const view = computed<LoreViewMode>(() => store?.state.view ?? 'write')
const ui = computed(() => store?.state.ui ?? null)
const docs = computed(() => store?.state.docs ?? [])
const activeDoc = computed(() => store?.state.activeDoc ?? null)
const activeDocPath = computed(() => store?.state.activeDocPath ?? null)
const activeNode = computed<LoreNode | null>(() => store?.state.activeNode ?? null)
const activeIndex = computed(() => store?.state.activeIndex ?? null)
const activePath = computed<LoreNode[]>(() => store?.state.activePath ?? [])
const scope = computed(() => store?.state.scope ?? 'all')
const linksOpen = computed(() => ui.value?.linksOpen === true)
const canBack = computed(() => (ui.value?.historyBack?.length ?? 0) > 0)
const canForward = computed(() => (ui.value?.historyForward?.length ?? 0) > 0)
const saving = computed(() => {
  if (!store) return false
  return store.state.saving || store.state.pendingWriteCount > 0
})
const saveError = computed(() => store?.state.saveError ?? null)
const totalNodeCount = computed(() =>
  docs.value.reduce((sum, doc) => sum + (doc.stats?.total ?? doc.nodes.length), 0)
)

function titleOfNode(n: LoreNode | null | undefined): string {
  if (!n) return ''
  const text = String(n.text || '').trim()
  if (text) return text
  if ((n.images?.length ?? 0) > 0) return '（图片）'
  return '（空节点）'
}

const activeNodeTitle = computed(() => titleOfNode(activeNode.value))
const activeDocTitle = computed(() => activeDoc.value?.title || '')

const title = computed(() => {
  if (view.value === 'map') return '视觉导图'
  return activeNodeTitle.value || activeDocTitle.value || '世界设定'
})

const childCount = computed(() => {
  const idx = activeIndex.value
  const n = activeNode.value
  if (!idx || !n) return 0
  return idx.children.get(n.uid)?.length ?? 0
})

const descendantCount = computed(() => {
  const idx = activeIndex.value
  const n = activeNode.value
  if (!idx || !n) return 0
  return loreDescendants(idx, n.uid).length
})

const docNodeCount = computed(() => activeDoc.value?.stats?.total ?? activeDoc.value?.nodes.length ?? 0)

interface Crumb {
  uid: string
  text: string
}

const crumbs = computed<Crumb[]>(() =>
  activePath.value.map((n) => ({ uid: n.uid, text: titleOfNode(n) || '未命名节点' }))
)

/** 设定集回车：设定集标题与首个根节点同名时省略，避免重复。 */
const docCrumb = computed(() => {
  const docTitle = activeDocTitle.value
  if (!docTitle) return ''
  if (crumbs.value[0]?.text === docTitle) return ''
  return docTitle
})

const tags = computed<string[]>(() => activeNode.value?.tags ?? [])

function shortText(text: string, max = 14): string {
  const s = String(text || '')
  if (s.length <= max) return s
  return `${s.slice(0, max)}…`
}

function tagStyle(tag: string): Record<string, string> {
  const color = tagColor(tag)
  return {
    color,
    borderColor: `color-mix(in srgb, ${color} 40%, transparent)`,
    background: `color-mix(in srgb, ${color} 10%, transparent)`,
  }
}

/* ------------------------------ 导航动作 ------------------------------ */

function goBack(): void {
  store?.goBack()
}

function goForward(): void {
  store?.goForward()
}

function onRootCrumb(): void {
  emit('open-nav')
}

function onDocCrumb(): void {
  if (!store || !activeDocPath.value) return
  store.selectDocument(activeDocPath.value)
}

function onCrumbClick(crumb: Crumb): void {
  if (!store || !activeDocPath.value) return
  store.selectNode(activeDocPath.value, crumb.uid)
}

function switchView(next: LoreViewMode): void {
  if (!store) return
  if (store.state.view === next) return
  store.setView(next)
}

function toggleLinks(): void {
  if (!store) return
  store.setLinksOpen(!store.state.ui.linksOpen)
}

function openList(): void {
  emit('open-list')
}

function filterByTag(tag: string): void {
  if (!store) return
  store.setSearchQuery(tag)
  emit('open-nav')
  flash(`已按标签「${tag}」筛选目录`)
}

/* ------------------------------ 轻提示 ------------------------------ */

const flashMsg = ref('')
let flashTimer: ReturnType<typeof setTimeout> | null = null

function flash(message: string): void {
  flashMsg.value = message
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    flashMsg.value = ''
    flashTimer = null
  }, 2600)
}

/* ------------------------------ 新建节点 ------------------------------ */

function openNewDocPanel(): void {
  docPanelOpen.value = true
  docError.value = ''
  docInput.value = ''
  nextTick(() => docInputEl.value?.focus())
}

function closeNewDoc(): void {
  docPanelOpen.value = false
  docError.value = ''
}

function onNewNode(): void {
  if (!store) return
  const s = store.state
  const docPath = s.activeDocPath ?? s.docs[0]?.docPath ?? null
  if (!docPath || !s.docsByPath[docPath]) {
    flash('还没有设定集：请先新建一篇设定集')
    openNewDocPanel()
    return
  }
  // 与 main.ts 命令一致：文档级追加位（含根 heading 的文档落入最后一个根 heading 的末尾子树）
  const uid = store.addRoot(docPath, '')
  if (!uid) {
    flash('无法在该设定集中新建节点：目标位置在 Markdown 中无法表示')
    return
  }
  store.selectNode(docPath, uid, { reveal: true })
  flash('已新建节点')
}

/* ------------------------------ 新建设定集（内置标题输入浮层） ------------------------------ */

const docPanelOpen = ref(false)
const docInput = ref('')
const docError = ref('')
const docInputEl = ref<HTMLInputElement | null>(null)
const creatingDoc = ref(false)
const settingsFolder = computed(() => store?.state.settings.settingsFolder ?? '设定')

// 切换设定集后收起新建浮层，避免标题输入框停留在旧上下文
watch(
  () => activeDocPath.value,
  () => {
    if (docPanelOpen.value) closeNewDoc()
  }
)

function toggleDocPanel(): void {
  if (docPanelOpen.value) closeNewDoc()
  else openNewDocPanel()
}

function onDocInputKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closeNewDoc()
    return
  }
  if (e.key === 'Enter') {
    e.preventDefault()
    void submitNewDoc()
  }
}

async function submitNewDoc(): Promise<void> {
  if (!store || creatingDoc.value) return
  const raw = docInput.value.trim()
  const titleText = raw || '新设定集'
  creatingDoc.value = true
  try {
    const created = await store.createDocument(titleText)
    if (created) {
      docPanelOpen.value = false
      docInput.value = ''
      docError.value = ''
      flash(`已创建设定集：${created}`)
    } else {
      docError.value = '无法创建：标题为空、路径非法或同名文件已达上限。'
    }
  } catch {
    docError.value = '新建设定集失败，请稍后重试。'
  } finally {
    creatingDoc.value = false
  }
}

/* ------------------------------ 重新载入 / 设置 ------------------------------ */

const reloading = ref(false)

async function onReload(): Promise<void> {
  if (!store || reloading.value) return
  reloading.value = true
  try {
    await store.reload()
    if (store.state.status === 'error' && store.state.error) {
      flash(`重新载入失败：${store.state.error}`)
    } else if (store.state.saveError) {
      flash(`重新载入时出现保存错误：${store.state.saveError}`)
    } else {
      flash('已重新载入设定')
    }
  } catch {
    flash('重新载入失败')
  } finally {
    reloading.value = false
  }
}

interface ObsidianAppLike {
  setting?: {
    open?: () => void
    openTabById?: (id: string) => void
  }
}

function onOpenSettings(): void {
  const host = window as unknown as { app?: ObsidianAppLike }
  try {
    const setting = host.app?.setting
    if (setting && typeof setting.openTabById === 'function') {
      setting.openTabById('reverie-lore')
      flash('已打开「空想书典 · 设定」设置页')
      return
    }
    if (setting && typeof setting.open === 'function') {
      setting.open()
      flash('请在设置中选择「空想书典 · 设定」')
      return
    }
  } catch {
    // 宿主 API 不可用时给出指引
  }
  flash('请从 Obsidian 设置 → 第三方插件 → 空想书典 · 设定 打开设置')
}

/* ------------------------------ 生命周期 ------------------------------ */

onBeforeUnmount(() => {
  if (flashTimer) {
    clearTimeout(flashTimer)
    flashTimer = null
  }
})
</script>

<template>
  <header class="rl-header" role="banner">
    <div class="rl-header__main">
      <!-- 第一行：历史 + 面包屑 -->
      <div class="rl-header__crumbs">
        <div class="rl-history" role="group" aria-label="导航历史">
          <button
            type="button"
            class="rl-header__icon-btn"
            :disabled="!canBack"
            title="后退（Alt+←）"
            aria-label="后退"
            @click="goBack"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M19 12H5m0 0 5.2-5.2M5 12l5.2 5.2"
                fill="none"
                stroke="currentColor"
                stroke-width="1.9"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            class="rl-header__icon-btn"
            :disabled="!canForward"
            title="前进（Alt+→）"
            aria-label="前进"
            @click="goForward"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M5 12h14m0 0-5.2-5.2M19 12l-5.2 5.2"
                fill="none"
                stroke="currentColor"
                stroke-width="1.9"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        </div>

        <nav class="rl-header__crumbs-track" aria-label="当前位置">
          <button
            type="button"
            class="rl-header__crumb rl-header__crumb--root"
            title="打开设定目录"
            @click="onRootCrumb"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M3.5 7.2V6.1c0-.9.7-1.6 1.6-1.6h4l1.8 2h8c.9 0 1.6.7 1.6 1.6v9.7c0 .9-.7 1.6-1.6 1.6H5.1c-.9 0-1.6-.7-1.6-1.6V7.2Z"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linejoin="round"
              />
            </svg>
            <span>世界设定</span>
          </button>
          <template v-if="docCrumb">
            <span class="rl-header__crumb-sep" aria-hidden="true">›</span>
            <button
              type="button"
              class="rl-header__crumb"
              :title="docCrumb"
              @click="onDocCrumb"
            >{{ shortText(docCrumb, 16) }}</button>
          </template>
          <template v-for="(crumb, i) in crumbs" :key="crumb.uid">
            <span class="rl-header__crumb-sep" aria-hidden="true">›</span>
            <span
              v-if="i === crumbs.length - 1"
              class="rl-header__crumb is-current"
              :title="crumb.text"
              aria-current="page"
            >{{ shortText(crumb.text) }}</span>
            <button
              v-else
              type="button"
              class="rl-header__crumb"
              :title="`切换到：${crumb.text}`"
              @click="onCrumbClick(crumb)"
            >{{ shortText(crumb.text) }}</button>
          </template>
        </nav>
      </div>

      <!-- 第二行：标题 -->
      <div class="rl-header__title-row">
        <h1 class="rl-header__title" :title="title">{{ title }}</h1>
      </div>

      <!-- 第三行：统计 / 标签 / 保存状态 -->
      <div class="rl-header__meta">
        <template v-if="view === 'map' && activeNodeTitle">
          <span class="rl-header__meta-item">{{ activeNodeTitle }}</span>
          <span class="rl-header__meta-sep" aria-hidden="true">·</span>
        </template>
        <template v-if="activeNode">
          <span class="rl-header__meta-item">{{ childCount }} 个子节点</span>
          <span class="rl-header__meta-sep" aria-hidden="true">·</span>
          <span class="rl-header__meta-item">{{ descendantCount }} 个后代节点</span>
        </template>
        <template v-else-if="activeDoc">
          <span class="rl-header__meta-item">{{ activeDocTitle }}</span>
          <span class="rl-header__meta-sep" aria-hidden="true">·</span>
          <span class="rl-header__meta-item">{{ docNodeCount }} 个节点</span>
        </template>
        <span v-else class="rl-header__meta-item">还没有选定设定集</span>

        <template v-if="scope === 'all' && docs.length > 1">
          <span class="rl-header__meta-sep" aria-hidden="true">·</span>
          <span class="rl-header__meta-item rl-header__meta-item--muted">全部条目 {{ totalNodeCount }}</span>
        </template>

        <span v-if="saveError" class="rl-header__status is-error" role="alert" :title="saveError">
          保存失败
        </span>
        <span v-else-if="saving" class="rl-header__status" role="status">保存中…</span>

        <template v-if="tags.length">
          <span class="rl-header__meta-sep" aria-hidden="true">·</span>
          <span class="rl-header__tags">
            <button
              v-for="tag in tags"
              :key="tag"
              type="button"
              class="rl-chip is-tag rl-header__tag"
              :style="tagStyle(tag)"
              :title="`按标签「${tag}」筛选目录`"
              @click="filterByTag(tag)"
            >{{ tag }}</button>
          </span>
        </template>
      </div>
    </div>

    <!-- 右侧动作区 -->
    <div class="rl-header__actions">
      <nav class="rl-header__switch" role="tablist" aria-label="设定视图">
        <button
          v-for="opt in VIEW_OPTIONS"
          :key="opt.id"
          type="button"
          role="tab"
          class="rl-header__switch-btn"
          :class="{ 'is-active': view === opt.id }"
          :aria-selected="view === opt.id"
          :data-view="opt.id"
          :title="opt.title"
          @click="switchView(opt.id)"
        >{{ opt.label }}</button>
      </nav>

      <button
        v-if="view === 'detail'"
        type="button"
        class="rl-header__icon-btn"
        title="同级条目列"
        aria-label="同级条目列"
        @click="openList"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M4 6h16M4 12h16M4 18h10"
            fill="none"
            stroke="currentColor"
            stroke-width="1.9"
            stroke-linecap="round"
          />
        </svg>
      </button>

      <button
        type="button"
        class="rl-header__icon-btn rl-header__links-toggle"
        :class="{ 'is-active': linksOpen }"
        :aria-pressed="linksOpen"
        title="链接与引用"
        aria-label="链接与引用"
        @click="toggleLinks"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M10.2 13.8a4 4 0 0 0 5.6 0l2.8-2.8a4 4 0 0 0-5.6-5.6l-1.4 1.4M13.8 10.2a4 4 0 0 0-5.6 0l-2.8 2.8a4 4 0 0 0 5.6 5.6l1.4-1.4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          />
        </svg>
      </button>

      <button
        type="button"
        class="rl-header__btn rl-header__btn--primary"
        title="新建节点（追加到当前设定集末尾）"
        @click="onNewNode"
      >
        <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" />
        </svg>
        <span class="rl-header__btn-label">新建节点</span>
      </button>

      <button
        type="button"
        class="rl-header__btn rl-header__btn--doc"
        :class="{ 'is-active': docPanelOpen }"
        :aria-expanded="docPanelOpen"
        aria-haspopup="dialog"
        title="新建设定集（新建一篇设定 Markdown 笔记）"
        @click="toggleDocPanel"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M5 4.2h10.2c.9 0 1.6.7 1.6 1.6v14.8c0 .7-.7 1.2-1.4 1.1-2-.5-4.1-.5-6.1 0-1.1.2-2.1.4-3.1.4-.7 0-1.2-.5-1.2-1.2V5.8c0-.9.7-1.6 1.6-1.6Z"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linejoin="round"
          />
          <path d="M12 8.6v5.2M9.4 11.2h5.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
        <span class="rl-header__btn-label">新建设定集</span>
      </button>

      <button
        type="button"
        class="rl-header__icon-btn"
        :disabled="reloading"
        :class="{ 'is-active': reloading }"
        title="重新载入设定"
        aria-label="重新载入设定"
        @click="onReload"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.6h-4.6"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>

      <button
        type="button"
        class="rl-header__icon-btn"
        title="插件设置"
        aria-label="插件设置"
        @click="onOpenSettings"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" stroke-width="1.7" />
          <path
            d="M12 3.4v2.2M12 18.4v2.2M4.6 12h2.2M17.2 12h2.2M6.8 6.8l1.6 1.6M15.6 15.6l1.6 1.6M17.2 6.8l-1.6 1.6M8.4 15.6l-1.6 1.6"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </div>

    <!-- 轻提示 -->
    <div v-if="flashMsg" class="rl-header__flash" role="status" aria-live="polite">{{ flashMsg }}</div>

    <!-- 新建设定集浮层 -->
    <template v-if="docPanelOpen">
      <button
        type="button"
        class="rl-header__popover-scrim"
        aria-label="关闭新建设定集浮层"
        tabindex="-1"
        @click="closeNewDoc"
      />
      <div class="rl-header__popover" role="dialog" aria-label="新建设定集">
        <label class="rl-header__popover-label" for="rl-new-doc-title">新建设定集</label>
        <p class="rl-header__popover-desc">
          将在「{{ settingsFolder }}」文件夹中新建同名 Markdown 笔记；重名时自动追加序号。
        </p>
        <input
          id="rl-new-doc-title"
          ref="docInputEl"
          v-model="docInput"
          class="rl-header__popover-input"
          type="text"
          placeholder="例如：新的世界观"
          aria-label="设定集标题"
          autocomplete="off"
          spellcheck="false"
          :disabled="creatingDoc"
          @keydown="onDocInputKeydown"
        />
        <p v-if="docError" class="rl-header__popover-error" role="alert">{{ docError }}</p>
        <div class="rl-header__popover-actions">
          <button type="button" class="rl-header__btn" :disabled="creatingDoc" @click="closeNewDoc">取消</button>
          <button
            type="button"
            class="rl-header__btn rl-header__btn--primary"
            :disabled="creatingDoc"
            @click="submitNewDoc"
          >{{ creatingDoc ? '创建中…' : '创建' }}</button>
        </div>
      </div>
    </template>
  </header>
</template>

<style scoped>
.rl-header {
  position: relative;
  z-index: 12;
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
  min-width: 0;
  padding: 10px 16px 9px;
  border-bottom: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--interactive-accent) 5%, var(--background-secondary, var(--background-primary))),
    var(--background-secondary, var(--background-primary))
  );
  color: var(--rl-text, var(--text-normal, #222222));
  font-family: var(--rl-font, var(--font-text, system-ui, sans-serif));
}

.rl-header__main {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}

/* ------------------------------ 历史 + 面包屑 ------------------------------ */

.rl-header__crumbs {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.rl-history {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 1px;
  margin-right: 2px;
}

.rl-header__icon-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font: inherit;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}

.rl-header__icon-btn:hover:not(:disabled) {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-header__icon-btn:focus-visible,
.rl-header__crumb:focus-visible,
.rl-header__switch-btn:focus-visible,
.rl-header__btn:focus-visible,
.rl-header__tag:focus-visible {
  outline: 1.5px solid var(--rl-accent, var(--interactive-accent));
  outline-offset: 1px;
}

.rl-header__icon-btn:disabled {
  opacity: 0.32;
  cursor: default;
}

.rl-header__icon-btn.is-active {
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 16%, transparent);
  border-color: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 38%, transparent);
  color: var(--rl-accent, var(--interactive-accent));
}

.rl-header__crumbs-track {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  font-size: 11px;
  line-height: 1.6;
  scrollbar-width: none;
}

.rl-header__crumbs-track::-webkit-scrollbar {
  display: none;
}

.rl-header__crumb {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 170px;
  padding: 2px 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font: inherit;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

button.rl-header__crumb:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-header__crumb.is-current {
  color: var(--rl-text, var(--text-normal, #222222));
  font-weight: 500;
  cursor: default;
}

.rl-header__crumb--root {
  color: var(--rl-text-muted, var(--text-muted, #666666));
}

.rl-header__crumb-sep {
  flex: none;
  color: var(--rl-text-faint, var(--text-faint, #999999));
  font-size: 10px;
  opacity: 0.7;
}

/* ------------------------------ 标题 / 元信息 ------------------------------ */

.rl-header__title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin-top: 2px;
}

.rl-header__title {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  color: var(--rl-text, var(--text-normal, #222222));
  font-family: var(--rl-font, var(--font-text, system-ui, sans-serif));
  font-size: clamp(17px, 1.6vw, 21px);
  font-weight: 600;
  line-height: 1.35;
  letter-spacing: 0.02em;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rl-header__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 6px;
  min-width: 0;
  margin-top: 2px;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 11px;
  line-height: 1.6;
}

.rl-header__meta-item {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rl-header__meta-item--muted {
  opacity: 0.8;
}

.rl-header__meta-sep {
  color: var(--rl-text-faint, var(--text-faint, #999999));
  opacity: 0.6;
}

.rl-header__status {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--rl-bg-hover, var(--background-modifier-hover));
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 10px;
  line-height: 1.7;
}

.rl-header__status.is-error {
  background: color-mix(in srgb, var(--text-error, #c0392b) 14%, transparent);
  color: var(--text-error, #c0392b);
}

.rl-header__tags {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.rl-chip.is-tag.rl-header__tag {
  display: inline-flex;
  align-items: center;
  max-width: 140px;
  padding: 0 7px;
  border: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  border-radius: 999px;
  font: inherit;
  font-size: 10px;
  line-height: 1.7;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: filter 0.12s ease;
}

.rl-chip.is-tag.rl-header__tag:hover {
  filter: brightness(1.08);
}

/* ------------------------------ 动作区 ------------------------------ */

.rl-header__actions {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 5px;
  max-width: 66%;
  padding-top: 1px;
}

.rl-header__switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  margin-right: 2px;
  border: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  border-radius: 999px;
  background: var(--background-primary, var(--rl-bg));
}

.rl-header__switch-btn {
  padding: 4px 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font: inherit;
  font-size: 11px;
  line-height: 1.5;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.rl-header__switch-btn:hover:not(.is-active) {
  color: var(--rl-text, var(--text-normal, #222222));
  background: var(--rl-bg-hover, var(--background-modifier-hover));
}

.rl-header__switch-btn.is-active {
  background: var(--rl-accent, var(--interactive-accent));
  color: var(--rl-on-accent, var(--text-on-accent, #ffffff));
  font-weight: 600;
}

.rl-header__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 28px;
  padding: 4px 10px;
  border: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  border-radius: 999px;
  background: var(--background-primary, var(--rl-bg));
  color: var(--rl-text, var(--text-normal, #222222));
  font: inherit;
  font-size: 11.5px;
  line-height: 1.5;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.rl-header__btn:hover:not(:disabled) {
  background: var(--rl-bg-hover, var(--background-modifier-hover));
}

.rl-header__btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.rl-header__btn--primary {
  border-color: transparent;
  background: var(--rl-accent, var(--interactive-accent));
  color: var(--rl-on-accent, var(--text-on-accent, #ffffff));
  font-weight: 600;
}

.rl-header__btn--primary:hover:not(:disabled) {
  background: var(--rl-accent-hover, var(--interactive-accent-hover, var(--interactive-accent)));
}

.rl-header__btn--doc.is-active {
  border-color: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 46%, transparent);
  background: color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 12%, transparent);
  color: var(--rl-accent, var(--interactive-accent));
}

/* ------------------------------ 轻提示 / 弹出层 ------------------------------ */

.rl-header__flash {
  position: absolute;
  top: calc(100% + 6px);
  left: 50%;
  z-index: 8;
  transform: translateX(-50%);
  max-width: calc(100vw - 24px);
  padding: 5px 12px;
  border: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  border-radius: 999px;
  background: var(--background-primary, var(--rl-bg));
  box-shadow: var(--rl-shadow, 0 2px 10px rgba(0, 0, 0, 0.18));
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}

.rl-header__popover-scrim {
  position: fixed;
  inset: 0;
  z-index: 5;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: default;
}

.rl-header__popover {
  position: absolute;
  top: calc(100% - 2px);
  right: 14px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  gap: 7px;
  width: min(310px, calc(100vw - 24px));
  padding: 12px;
  border: 1px solid var(--rl-border-strong, var(--background-modifier-border-hover, var(--divider-color)));
  border-radius: var(--rl-radius-m, 10px);
  background: var(--background-primary, var(--rl-bg));
  box-shadow: var(--rl-shadow-l, 0 12px 32px rgba(0, 0, 0, 0.24));
  color: var(--rl-text, var(--text-normal, #222222));
}

.rl-header__popover-label {
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 12.5px;
  font-weight: 600;
}

.rl-header__popover-desc {
  margin: 0;
  color: var(--rl-text-muted, var(--text-muted, #666666));
  font-size: 11px;
  line-height: 1.65;
}

.rl-header__popover-input {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 9px;
  border: 1px solid var(--rl-border, var(--divider-color, var(--background-modifier-border)));
  border-radius: var(--rl-radius-s, 6px);
  background: var(--background-secondary, var(--background-primary));
  color: var(--rl-text, var(--text-normal, #222222));
  font: inherit;
  font-size: 12px;
  outline: none;
}

.rl-header__popover-input:focus {
  border-color: var(--rl-accent, var(--interactive-accent));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--rl-accent, var(--interactive-accent)) 18%, transparent);
}

.rl-header__popover-error {
  margin: 0;
  color: var(--text-error, #c0392b);
  font-size: 11px;
  line-height: 1.5;
}

.rl-header__popover-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 2px;
}

/* ------------------------------ 窄档适配（外壳根节点加 .is-narrow） ------------------------------ */

.rl-shell.is-narrow .rl-header {
  flex-wrap: wrap;
  padding: 8px 12px;
  gap: 6px 10px;
}

.rl-shell.is-narrow .rl-header__main {
  flex-basis: 100%;
}

.rl-shell.is-narrow .rl-header__actions {
  max-width: 100%;
  width: 100%;
  justify-content: flex-start;
  padding-top: 0;
}

.rl-shell.is-narrow .rl-header__switch {
  margin-right: 0;
}

.rl-shell.is-narrow .rl-header__title {
  font-size: 18px;
}

.rl-shell.is-narrow .rl-header__popover {
  left: 12px;
  right: 12px;
  width: auto;
}

@media (max-width: 640px) {
  .rl-shell .rl-header__btn--doc .rl-header__btn-label {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rl-header__icon-btn,
  .rl-header__switch-btn,
  .rl-header__btn,
  .rl-chip.is-tag.rl-header__tag {
    transition: none;
  }
}
</style>
