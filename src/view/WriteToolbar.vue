<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 节点大纲工具栏（WriteToolbar，零 props 容器）。
 *
 * 分组（对齐桌面端 MubuView 工具条与方案 §五.1）：
 * - 撤销 / 重做（`undo/redo(activeDocPath)`，`canUndo/canRedo` 驱动禁用）；
 * - 格式：加粗 / 斜体 / 下划线 / 删除线（随选区状态高亮）、字体颜色（8 色 + 恢复默认）、
 *   底色（6 色 + 清除底色）、清除格式；按钮状态读 `InlineRichText.vue` 共享的 `loreEditorState`，
 *   格式写入经 `applyLoreInlineOp` → DOM 选区算法 + `store.updateNodeMarkdown`（折叠光标 B/I/U/S 走待生效状态）；
 * - 导入 MD/TXT（隐藏 file input + 本地解码 → `store.importMarkdown`）、插入图片（`importLoreImageFiles` → `store.importImage`）；
 * - 新建同级 / 子级（`addSibling/addChild`，图片节点不可加子节点）；
 * - 全部折叠 / 全部展开 / 按层级折叠（`loreActiveFoldLevel` + `loreTreeMaxDepth`，`foldToLevel`）；
 * - 标题级别 0–3（`setHeading`）、插入链接（`openLinkPicker`）；
 * - 紧凑布局通过 Aa 展开格式行。
 *
 * 工具栏根节点 `@mousedown.prevent` 以保持编辑器焦点与选区（点击按钮不丢选区）。
 */
import { WORKBENCH } from './workbench'
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { LoreHeadingLevel, LoreNode } from '../core/types'
import { EDITOR_HIGHLIGHT_COLORS, EDITOR_TEXT_COLORS } from '../core/constants'
import { loreActiveFoldLevel, loreTreeMaxDepth, loreFoldedIdsForLevel } from '../core/layout'
import { subtreeNodes } from '../core/tree'
import { useLoreStore } from './lore-context'
import OIcon from './components/OIcon.vue'
import {
  applyLoreInlineOp,
  decodeLoreText,
  flushAllLoreEditors,
  importLoreImageFiles,
  loreEditorState,
  revealAndFocusLoreRow,
  showLoreHint,
  unfoldLoreAncestors,
  type InlineOp,
} from './InlineRichText.vue'

const props = defineProps<{ editingNote: boolean; crossSelection: boolean }>()
const store = useLoreStore()
const host = inject(WORKBENCH)!
const layouts = [
  { id: 'center', label: '居中', hint: '大纲居中，使用阅读宽度' },
  { id: 'left', label: '靠左', hint: '大纲靠左，使用可用宽度' },
] as const
const bar = ref<HTMLElement | null>(null)
const selectionPosition = ref<{left: string; top: string} | null>(null)
function positionFormats() {
  const toolbar = bar.value
  const selection = document.getSelection()
  if (!toolbar || !selection?.rangeCount || selection.isCollapsed || loreEditorState.composing ||
      !host.compact.value || formatOpen.value || !selection.toString().trim()) {
    selectionPosition.value = null
    return
  }
  const range = selection.getRangeAt(0)
  const start = range.startContainer
  const field = (start instanceof Element ? start : start.parentElement)?.closest('.rl-row__text')
  if (!field || !field.contains(range.endContainer) || !toolbar.parentElement?.contains(field)) {
    selectionPosition.value = null
    return
  }
  const r = range.getBoundingClientRect()
  const bounds = toolbar.getBoundingClientRect()
  const bottom = toolbar.parentElement.getBoundingClientRect().bottom
  if (r.bottom < bounds.bottom || r.top > bottom || bounds.width < 265) {
    selectionPosition.value = null
    return
  }
  const y = r.top - 46 > bounds.bottom ? r.top - 46 : r.bottom + 5
  selectionPosition.value = {
    left: Math.max(4, Math.min(bounds.width - 258, (r.left + r.right) / 2 - bounds.left - 122)) + 'px',
    top: Math.max(bounds.height, Math.min(y, bottom - 44) - bounds.top) + 'px',
  }
}
function dismissFormats() { selectionPosition.value = null }

// 布局切换保留选区，但旧的浮动工具条坐标已经失效。
watch(host.outlineLayout, (_, __, onCleanup) => {
  closeMenus()
  if (!selectionPosition.value) return
  dismissFormats()
  // 等虚拟列表完成滚动补偿，再定位浮条，避免被同一帧的 scroll 事件关闭。
  const frame = requestAnimationFrame(positionFormats)
  onCleanup(() => cancelAnimationFrame(frame))
}, { flush: 'post' })

const TEXT_COLORS = EDITOR_TEXT_COLORS
const HIGHLIGHT_COLORS = EDITOR_HIGHLIGHT_COLORS
const HEADING_LEVELS: LoreHeadingLevel[] = [0, 1, 2, 3]

const docPath = computed<string | null>(() => store.state.activeDocPath)
const index = computed(() => store.state.activeIndex)

/** 工具栏目标节点：优先当前焦点编辑器所在行，其次 active 节点。 */
const editorUid = computed<string | null>(() => {
  if (props.crossSelection) return null
  const dp = docPath.value
  if (!dp) return null
  const st = loreEditorState
  if (st.uid && st.docPath === dp && store.getNode(dp, st.uid)) return st.uid
  const active = store.state.activeUid
  return active && store.getNode(dp, active) ? active : null
})

const targetNode = computed<LoreNode | null>(() => {
  const dp = docPath.value
  const uid = editorUid.value
  return dp && uid ? store.getNode(dp, uid) : null
})

const canEditTarget = computed<boolean>(() => !props.editingNote && !!targetNode.value && targetNode.value.blockType !== 'image')
const canHeading = computed<boolean>(() => {
  const node = targetNode.value
  return !props.editingNote && !!node && (node.blockType === 'bullet' || node.blockType === 'heading')
})
const targetHeading = computed<number>(() => targetNode.value?.heading ?? 0)

const canUndo = computed<boolean>(() => Boolean(docPath.value) && store.state.canUndo)
const canRedo = computed<boolean>(() => Boolean(docPath.value) && store.state.canRedo)

const fmt = computed(() => ({
  bold: loreEditorState.bold,
  italic: loreEditorState.italic,
  underline: loreEditorState.underline,
  strike: loreEditorState.strike,
  color: loreEditorState.color,
  background: loreEditorState.background,
}))

/* ------------------------------ 折叠层级 ------------------------------ */

const treeGraph = computed(() => {
  const idx = index.value
  if (!idx) return null
  return {
    rootIds: host.branch.value ? [host.branch.value.uid] : idx.roots.map((root) => root.uid),
    childrenOf: (uid: string) => (idx.children.get(uid) ?? []).map((child) => child.uid),
  }
})

const maxDepth = computed<number>(() => {
  const graph = treeGraph.value
  return graph ? Math.max(1, loreTreeMaxDepth(graph.rootIds, graph.childrenOf)) : 1
})

const foldedSet = computed<ReadonlySet<string>>(() => {
  const dp = docPath.value
  if (!dp) return new Set<string>()
  return host.outlineFolds(dp)
})

const activeFoldLevel = computed<number | null>(() => {
  const graph = treeGraph.value
  if (!graph) return null
  return loreActiveFoldLevel(graph.rootIds, graph.childrenOf, foldedSet.value)
})

const foldLabel = computed<string>(() => {
  const level = activeFoldLevel.value
  if (level === Infinity) return '全部'
  if (level === 0) return '收起'
  if (level === null || !Number.isFinite(level)) return '自定义'
  return `${level}级`
})

const formatOpen = ref(false)

/* ------------------------------ 菜单开合 ------------------------------ */

type MenuKey = 'color' | 'background' | 'fold' | 'heading'
const openMenu = ref<MenuKey | null>(null)

function toggleMenu(key: MenuKey): void {
  openMenu.value = openMenu.value === key ? null : key
}

function closeMenus(): void {
  openMenu.value = null
}

function onDocPointerDown(event: PointerEvent): void {
  if (!openMenu.value) return
  const target = event.target as HTMLElement | null
  if (target && typeof target.closest === 'function' && target.closest('.rl-tb-menu')) return
  openMenu.value = null
}

function onWinKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && openMenu.value) {
    event.preventDefault()
    event.stopPropagation()
    openMenu.value = null
  }
}

/* ------------------------------ 撤销 / 重做 ------------------------------ */

async function doUndo(): Promise<void> {
  const dp = docPath.value
  if (!dp) return
  if (!flushAllLoreEditors()) return
  await store.undo(dp)
}

async function doRedo(): Promise<void> {
  const dp = docPath.value
  if (!dp) return
  if (!flushAllLoreEditors()) return
  await store.redo(dp)
}

/* ------------------------------ 格式 ------------------------------ */

function runOp(op: InlineOp): void {
  const dp = docPath.value
  const uid = editorUid.value
  if (!dp || !uid || !canEditTarget.value) return
  applyLoreInlineOp(store, dp, uid, op)
}

function pickColor(kind: 'color' | 'background', value: string): void {
  runOp(kind === 'color' ? { kind: 'color', value } : { kind: 'background', value })
  closeMenus()
}

function resetColor(kind: 'color' | 'background'): void {
  runOp(kind === 'color' ? { kind: 'clear-color' } : { kind: 'clear-background' })
  closeMenus()
}

/* ------------------------------ 新建节点 ------------------------------ */

function addSibling(): void {
  const dp = docPath.value
  const uid = editorUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  const created = store.addSibling(dp, uid, 'after', '')
  if (!created) {
    showLoreHint('无法新建同级节点（标题层级限制）')
    return
  }
  void revealAndFocusLoreRow(created, 'start')
}

function addChild(): void {
  const dp = docPath.value
  const uid = editorUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  const created = store.addChild(dp, uid, '')
  if (!created) {
    showLoreHint('无法新建子节点（图片节点为叶子）')
    return
  }
  unfoldLoreAncestors(store, dp, created, false, host.branch.value?.uid)
  void revealAndFocusLoreRow(created, 'start')
}

/* ------------------------------ 折叠 ------------------------------ */

function foldToLevelNow(level: number): void {
  closeMenus()
  const dp = docPath.value
  if (!dp) return
  const branch = host.branch.value
  const graph = treeGraph.value
  if (branch && graph && index.value) {
    const target = loreFoldedIdsForLevel(graph.rootIds, graph.childrenOf, level)
    for (const n of subtreeNodes(index.value, branch.uid)) {
      if (graph.childrenOf(n.uid).length && target.has(n.uid) !== foldedSet.value.has(n.uid)) {
        if (n.uid === branch.uid) host.branchCollapsed.value = target.has(n.uid)
        else store.setFold(dp, n.uid, target.has(n.uid))
      }
    }
  } else if (level === 0) store.foldAll(dp)
  else if (level === Infinity) store.unfoldAll(dp)
  else store.foldToLevel(dp, level)
}

/* ------------------------------ 标题级别 / 链接 ------------------------------ */

function headingLabel(level: LoreHeadingLevel): string {
  if (level === 1) return '一级标题'
  if (level === 2) return '二级标题'
  if (level === 3) return '三级标题'
  return '普通节点'
}

function setHeadingLevel(level: LoreHeadingLevel): void {
  closeMenus()
  const dp = docPath.value
  const uid = editorUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  const ok = store.setHeading(dp, uid, level)
  if (!ok) showLoreHint('该节点无法设置为该标题级别（会破坏标题层级或内容为空）')
}

function openLinkPickerFromToolbar(event: MouseEvent): void {
  const dp = docPath.value
  const uid = editorUid.value
  if (!dp || !uid) return
  const node = store.getNode(dp, uid)
  if (!node || node.blockType === 'image') {
    showLoreHint('图片节点不能插入链接')
    return
  }
  if (!flushAllLoreEditors()) return
  const anchor = event.currentTarget as HTMLElement | null
  const rect = anchor?.getBoundingClientRect()
  const x = rect ? Math.max(8, Math.min(window.innerWidth - 360, rect.left)) : 40
  const y = rect ? Math.max(8, Math.min(window.innerHeight - 300, rect.bottom + 6)) : 80
  store.openLinkPicker({ docPath: dp, nodeUid: uid, x, y, replaceRange: null, query: '' })
}

/* ------------------------------ 导入 / 图片 ------------------------------ */

const imageInput = ref<HTMLInputElement | null>(null)
const importInput = ref<HTMLInputElement | null>(null)

function chooseImages(): void {
  if (!docPath.value) return
  imageInput.value?.click()
}

async function onImageFiles(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  const dp = docPath.value
  if (!dp || !files.length) return
  await importLoreImageFiles(files, dp, store, editorUid.value)
}

function chooseImport(): void {
  if (!docPath.value) return
  importInput.value?.click()
}

async function onImportFiles(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  const dp = docPath.value
  if (!dp || !files.length) return
  if (!flushAllLoreEditors()) return
  const targetUid0 = editorUid.value
  const target = targetUid0 ? store.getNode(dp, targetUid0) : null
  const targetUid = target && target.blockType !== 'image' ? targetUid0 : null
  const roots: string[] = []
  let added = 0
  for (const file of files) {
    let text = ''
    try {
      text = decodeLoreText(new Uint8Array(await file.arrayBuffer()))
    } catch {
      showLoreHint(`读取文件失败：${file.name}`)
      continue
    }
    if (!text.trim()) {
      showLoreHint(`导入失败：${file.name} 为空文件`)
      continue
    }
    const format: 'md' | 'txt' = /\.txt$/i.test(file.name) ? 'txt' : 'md'
    let ids: string[] = []
    try {
      ids = store.importMarkdown(dp, targetUid, text, { format })
    } catch {
      ids = []
    }
    if (!ids.length) {
      showLoreHint(`导入失败：${file.name} 的内容无法插入当前位置`)
      continue
    }
    roots.push(...ids)
    const idx = store.state.indexes[dp]
    if (idx) {
      for (const id of ids) added += subtreeNodes(idx, id).length
    }
  }
  if (!roots.length) return
  for (const root of roots) unfoldLoreAncestors(store, dp, root, false, host.branch.value?.uid)
  const first = roots[0]
  if (first) void revealAndFocusLoreRow(first, 'end')
  showLoreHint(`导入完成：新增 ${added} 个节点`)
}

/* ------------------------------ 生命周期 ------------------------------ */

onMounted(() => {
  document.addEventListener('selectionchange', positionFormats)
  document.addEventListener('scroll', dismissFormats, true)
  window.addEventListener('resize', dismissFormats)
  document.addEventListener('pointerdown', onDocPointerDown, true)
  window.addEventListener('keydown', onWinKeyDown, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', positionFormats)
  document.removeEventListener('scroll', dismissFormats, true)
  window.removeEventListener('resize', dismissFormats)
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  window.removeEventListener('keydown', onWinKeyDown, true)
})
</script>

<template>
  <div ref="bar" class="rl-write-toolbar" :class="{ 'is-compact': host.compact.value }" role="toolbar" v-label="'节点大纲工具栏'" @mousedown.prevent>
    <!-- 撤销 / 重做 -->
    <div class="rl-tb-group">
      <button
        type="button"
        class="rl-btn rl-tb-btn rl-tb-glyph"
        :disabled="!canUndo"
        v-label="'撤销 (Ctrl+Z)'"
        @click="doUndo"
      >
        ↶
      </button>
      <button
        type="button"
        class="rl-btn rl-tb-btn rl-tb-glyph"
        :disabled="!canRedo"
        v-label="'重做 (Ctrl+Y)'"
        @click="doRedo"
      >
        ↷
      </button>
    </div>

    <span class="rl-tb-sep" role="separator" aria-hidden="true" />

    <button type="button" class="rl-btn rl-tb-btn rl-tb-format-toggle" :class="{ 'is-active': formatOpen }"
      :aria-expanded="formatOpen" v-label="'文字格式'" @click="formatOpen = !formatOpen; dismissFormats(); closeMenus()">Aa</button>
    <div class="rl-tb-group rl-tb-formats" :class="{ 'is-open': formatOpen, 'is-floating': !!selectionPosition }" :style="selectionPosition || undefined">
      <button
        type="button"
        class="rl-btn rl-tb-btn rl-tb-fmt"
        :class="{ 'is-active': fmt.bold }"
        :disabled="!canEditTarget"
        :aria-pressed="fmt.bold"
        v-label="'加粗 (Ctrl+B)'"
        @click="runOp({ kind: 'format', command: 'bold' })"
      >
        <b>B</b>
      </button>
      <button
        type="button"
        class="rl-btn rl-tb-btn rl-tb-fmt"
        :class="{ 'is-active': fmt.italic }"
        :disabled="!canEditTarget"
        :aria-pressed="fmt.italic"
        v-label="'斜体 (Ctrl+I)'"
        @click="runOp({ kind: 'format', command: 'italic' })"
      >
        <i>I</i>
      </button>
      <button
        type="button"
        class="rl-btn rl-tb-btn rl-tb-fmt"
        :class="{ 'is-active': fmt.underline }"
        :disabled="!canEditTarget"
        :aria-pressed="fmt.underline"
        v-label="'下划线 (Ctrl+U)'"
        @click="runOp({ kind: 'format', command: 'underline' })"
      >
        <u>U</u>
      </button>
      <button
        type="button"
        class="rl-btn rl-tb-btn rl-tb-fmt"
        :class="{ 'is-active': fmt.strike }"
        :disabled="!canEditTarget"
        :aria-pressed="fmt.strike"
        v-label="'删除线'"
        @click="runOp({ kind: 'format', command: 'strike' })"
      >
        <s>S</s>
      </button>

      <!-- 字体颜色 8 色 + 恢复默认 -->
      <div class="rl-tb-menu">
        <button
          type="button"
          class="rl-btn rl-tb-btn rl-tb-color"
          :class="{ 'is-active': Boolean(fmt.color) || openMenu === 'color' }"
          :disabled="!canEditTarget"
          :aria-expanded="openMenu === 'color'"
          v-label="'字体颜色'"
          @click="toggleMenu('color')"
        >
          <span class="rl-tb-color__glyph">A</span>
          <span class="rl-tb-color__bar" :style="{ background: fmt.color || 'var(--rl-accent)' }"></span>
        </button>
        <div v-if="openMenu === 'color'" class="rl-tb-pop" role="menu" v-label="'字体颜色'">
          <div class="rl-tb-swatches">
            <button
              v-for="color in TEXT_COLORS"
              :key="color"
              type="button"
              class="rl-tb-swatch"
              :class="{ 'is-on': fmt.color === color.toLowerCase() }"
              :style="{ background: color }"
              v-label="`字体颜色 ${color}`"
              @click="pickColor('color', color)"
            ></button>
          </div>
          <button type="button" class="rl-tb-pop__reset" @click="resetColor('color')">
            恢复默认颜色（保留其他格式）
          </button>
        </div>
      </div>

      <!-- 底色 6 色 + 清除 -->
      <div class="rl-tb-menu">
        <button
          type="button"
          class="rl-btn rl-tb-btn rl-tb-color"
          :class="{ 'is-active': Boolean(fmt.background) || openMenu === 'background' }"
          :disabled="!canEditTarget"
          :aria-expanded="openMenu === 'background'"
          v-label="'底色'"
          @click="toggleMenu('background')"
        >
          <span class="rl-tb-color__glyph">底</span>
          <span
            class="rl-tb-color__bar"
            :style="{ background: fmt.background || 'transparent', borderTop: fmt.background ? 'none' : '1px dashed var(--rl-border-strong)' }"
          ></span>
        </button>
        <div v-if="openMenu === 'background'" class="rl-tb-pop" role="menu" v-label="'底色'">
          <div class="rl-tb-swatches">
            <button
              v-for="color in HIGHLIGHT_COLORS"
              :key="color"
              type="button"
              class="rl-tb-swatch"
              :class="{ 'is-on': fmt.background === color.toLowerCase() }"
              :style="{ background: color }"
              v-label="`底色 ${color}`"
              @click="pickColor('background', color)"
            ></button>
          </div>
          <button type="button" class="rl-tb-pop__reset" @click="resetColor('background')">
            清除底色（保留其他格式）
          </button>
        </div>
      </div>

      <button
        type="button"
        class="rl-btn rl-tb-btn"
        :disabled="!canEditTarget"
        v-label="'清除格式（保留双链与图片）'"
        @click="runOp({ kind: 'clear-format' })"
      >
        清除
      </button>
    </div>

    <span class="rl-tb-sep" role="separator" aria-hidden="true" />

    <!-- 导入 / 图片 -->
    <div class="rl-tb-group rl-tb-media">
      <button
        type="button"
        class="rl-btn rl-tb-btn"
        :disabled="!docPath"
        v-label="'导入 MD 或 TXT'" @click="chooseImport"
      >
        <OIcon name="upload" :size="12" />
        <span>导入</span>
      </button>
      <button
        type="button"
        class="rl-btn rl-tb-btn"
        :disabled="!docPath"
        v-label="'插入图片'" @click="chooseImages"
      >
        <OIcon name="image" :size="12" />
        <span>图片</span>
      </button>
      <input
        ref="imageInput"
        class="rl-tb-file"
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/bmp,image/avif"
        multiple
        tabindex="-1"
        aria-hidden="true"
        @change="onImageFiles"
      />
      <input
        ref="importInput"
        class="rl-tb-file"
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        multiple
        tabindex="-1"
        aria-hidden="true"
        @change="onImportFiles"
      />
    </div>

    <span class="rl-tb-sep" role="separator" aria-hidden="true" />

    <!-- 新建同级 / 子级 -->
    <div class="rl-tb-group">
      <button
        type="button"
        class="rl-btn rl-tb-btn"
        :disabled="!docPath || !editorUid"
        v-label="'新建同级节点'"
        @click="addSibling"
      >
        <OIcon name="plus" :size="11" />
        <span>同级</span>
      </button>
      <button
        type="button"
        class="rl-btn rl-tb-btn"
        :disabled="!docPath || !editorUid || !canEditTarget"
        v-label="'新建子节点（先选中一个节点；图片节点不可加子节点）'"
        @click="addChild"
      >
        <OIcon name="plus" :size="11" />
        <span>子级</span>
      </button>
    </div>

    <span class="rl-tb-sep" role="separator" aria-hidden="true" />

    <!-- 折叠 / 展开 / 按层级折叠 -->
    <div class="rl-tb-group">
      <div class="rl-tb-menu">
        <button
          type="button"
          class="rl-btn rl-tb-btn"
          :disabled="!docPath"
          :aria-expanded="openMenu === 'fold'"
          v-label="'按层级折叠 / 展开'"
          @click="toggleMenu('fold')"
        >
          <span>层级 · {{ foldLabel }}</span>
          <span class="rl-tb-caret" aria-hidden="true">▾</span>
        </button>
        <div v-if="openMenu === 'fold'" class="rl-tb-pop rl-tb-pop--list rl-tb-pop--end" role="menu" v-label="'按层级折叠展开'">
          <button
            type="button"
            class="rl-tb-item"
            :class="{ 'is-on': activeFoldLevel === 0 }"
            @click="foldToLevelNow(0)"
          >
            全部折叠
          </button>
          <button
            v-for="level in maxDepth"
            :key="level"
            type="button"
            class="rl-tb-item"
            :class="{ 'is-on': activeFoldLevel === level }"
            @click="foldToLevelNow(level)"
          >
            展开至 {{ level }} 级
          </button>
          <button
            type="button"
            class="rl-tb-item"
            :class="{ 'is-on': activeFoldLevel === Infinity }"
            @click="foldToLevelNow(Infinity)"
          >
            全部展开
          </button>
        </div>
      </div>
    </div>

    <span class="rl-tb-sep" role="separator" aria-hidden="true" />

    <!-- 标题级别 / 插入链接 -->
    <div class="rl-tb-group">
      <div class="rl-tb-menu">
        <button
          type="button"
          class="rl-btn rl-tb-btn"
          :class="{ 'is-active': openMenu === 'heading' || targetHeading > 0 }"
          :disabled="!canHeading"
          :aria-expanded="openMenu === 'heading'"
          v-label="'节点标题级别'"
          @click="toggleMenu('heading')"
        >
          <span>H</span>
          <span v-if="targetHeading > 0" class="rl-tb-hbadge">{{ targetHeading }}</span>
          <span class="rl-tb-caret" aria-hidden="true">▾</span>
        </button>
        <div v-if="openMenu === 'heading'" class="rl-tb-pop rl-tb-pop--list rl-tb-pop--end" role="menu" v-label="'节点标题级别'">
          <button
            v-for="level in HEADING_LEVELS"
            :key="level"
            type="button"
            class="rl-tb-item"
            :class="{ 'is-on': targetHeading === level }"
            @click="setHeadingLevel(level)"
          >
            {{ headingLabel(level) }}
          </button>
        </div>
      </div>
      <button
        type="button"
        class="rl-btn rl-tb-btn"
        :disabled="!docPath || !editorUid || !canEditTarget"
        v-label="'插入双链（正文输入 [[ 也可触发）'"
        @click="openLinkPickerFromToolbar"
      >
        <OIcon name="link" :size="12" />
        <span>链接</span>
      </button>
    </div>

    <div class="rl-layout-switch" role="group" v-label="'大纲布局'">
      <button v-for="layout in layouts" :key="layout.id" type="button"
        :data-layout="layout.id" v-label="layout.hint"
        :aria-pressed="host.outlineLayout.value === layout.id"
        @click="host.setOutlineLayout(layout.id)">
        <OIcon :name="'align-' + layout.id" :size="15" />
        <span>{{ layout.label }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.rl-write-toolbar {
  position: relative;
  z-index: 22;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--rl-hairline);
  background: var(--rl-paper);
  color: var(--rl-text);
  font-family: var(--rl-font-ui);
  font-size: 0.8rem;
  user-select: none;
}

.rl-layout-switch {
  display: inline-flex;
  flex: none;
  margin-inline-start: auto;
  padding: 2px;
  gap: 2px;
  background: var(--background-secondary);
  border-radius: var(--rl-radius-m);
  box-shadow: inset 0 0 0 1px var(--rl-hairline);
}

.rl-layout-switch button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 28px;
  height: 22px;
  padding: 0 8px;
  border: none;
  border-radius: var(--rl-radius-s);
  box-shadow: none;
  background: transparent;
  font: var(--rl-fs-xs)/1 var(--rl-font-ui);
  color: var(--rl-ink-muted);
  cursor: pointer;
}

.rl-layout-switch button:focus-visible { outline: 2px solid var(--interactive-accent); outline-offset: 1px }
.rl-layout-switch button:hover { color: var(--text-normal); background: var(--background-modifier-hover) }
.rl-layout-switch button[aria-pressed="true"] {
  color: var(--text-accent);
  background: var(--background-primary);
  box-shadow: 0 1px 3px rgb(0 0 0 / 10%), 0 0 0 1px var(--rl-hairline);
}
:where(.rl-write-compact) .rl-layout-switch button { padding-inline: 4px }
:where(.rl-write-compact) .rl-layout-switch button span { display: none }
@media (pointer: coarse) {
  .rl-layout-switch button { min-width: 34px; height: 30px }
}

.rl-tb-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.rl-tb-sep {
  display: inline-block;
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: var(--rl-border);
}

.rl-tb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 26px;
  height: 26px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: var(--rl-radius-s);
  background: transparent;
  color: var(--rl-ink-muted);
  font-size: var(--rl-fs-xs);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.rl-tb-btn:hover:not(:disabled) {
  background: var(--rl-bg-hover);
}

.rl-tb-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.rl-tb-btn.is-active {
  color: var(--rl-accent);
  background: color-mix(in srgb, var(--rl-accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--rl-accent) 34%, transparent);
}

.rl-tb-glyph {
  font-size: 1rem;
  font-weight: 600;
}

.rl-tb-fmt {
  min-width: 24px;
  padding: 0 5px;
  font-size: 0.84rem;
}

.rl-tb-fmt b,
.rl-tb-fmt i,
.rl-tb-fmt u,
.rl-tb-fmt s {
  font-size: 0.84rem;
}

.rl-tb-menu {
  position: relative;
  display: inline-flex;
}

.rl-tb-caret {
  margin-left: 1px;
  font-size: 0.62rem;
  opacity: 0.72;
}

.rl-tb-hbadge {
  margin-left: 1px;
  padding: 0 3px;
  border-radius: var(--rl-radius-s);
  background: var(--rl-bg-hover);
  font-size: 0.68rem;
  line-height: 1.3;
}

.rl-tb-color {
  flex-direction: column;
  gap: 1px;
  height: 26px;
  padding: 1px 5px 2px;
}

.rl-tb-color__glyph {
  font-size: 0.82rem;
  font-weight: 600;
  line-height: 1.05;
}

.rl-tb-color__bar {
  display: block;
  width: 14px;
  height: 3px;
  border-radius: 1px;
}

.rl-tb-pop {
  position: absolute;
  top: calc(100% + 5px);
  left: 0;
  z-index: 45;
  min-width: 172px;
  padding: 8px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m);
  background: var(--rl-bg);
  color: var(--rl-text);
  box-shadow: var(--rl-shadow-l);
}

.rl-tb-pop--end {
  left: auto;
  right: 0;
}

.rl-tb-pop--list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 136px;
  padding: 4px;
}

.rl-tb-swatches {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 5px;
}

.rl-tb-swatch {
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--rl-border-strong) 70%, transparent);
  border-radius: var(--rl-radius-s);
  cursor: pointer;
  transition: transform 0.1s ease, box-shadow 0.1s ease;
}

.rl-tb-swatch:hover {
  transform: scale(1.08);
}

.rl-tb-swatch.is-on {
  box-shadow: 0 0 0 2px var(--rl-accent);
}

.rl-tb-pop__reset {
  display: block;
  width: 100%;
  margin-top: 7px;
  padding: 4px 6px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s);
  background: var(--rl-bg-secondary);
  color: var(--rl-text);
  font-size: 0.74rem;
  text-align: left;
  cursor: pointer;
}

.rl-tb-pop__reset:hover {
  background: var(--rl-bg-hover);
}

.rl-tb-item {
  display: block;
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: var(--rl-radius-s);
  background: transparent;
  color: var(--rl-text);
  font-size: 0.78rem;
  text-align: left;
  cursor: pointer;
}

.rl-tb-item:hover {
  background: var(--rl-bg-hover);
}

.rl-tb-item.is-on {
  color: var(--rl-accent);
  background: color-mix(in srgb, var(--rl-accent) 12%, transparent);
  font-weight: 600;
}

.rl-tb-file {
  display: none;
}


.rl-write-toolbar .rl-tb-btn:not(.is-on) { box-shadow: none }
.rl-tb-btn:not(:disabled):hover { color: var(--rl-ink) }
.rl-tb-btn.rl-tb-format-toggle { display: none }
.rl-tb-pop { max-height: min(320px, 48vh); overflow-y: auto }
:where(.rl-write-compact) .rl-tb-btn.rl-tb-format-toggle { display: inline-flex }
:where(.rl-write-compact) .rl-tb-formats { display: none }
:where(.rl-write-compact) .rl-tb-formats.is-open { display: flex; flex-wrap: wrap; order: 1; width: 100%; padding-top: 4px; border-top: 1px solid var(--rl-hairline) }
:where(.rl-write-slim) .rl-write-toolbar { padding: 5px; gap: 2px }
:where(.rl-write-slim) .rl-tb-sep { display: none }
:where(.rl-write-slim) .rl-tb-btn { padding-inline: 4px }
:where(.rl-write-slim) .rl-tb-group { gap: 0 }
:where(.rl-write-slim) .rl-tb-menu { position: static }
:where(.rl-write-slim) .rl-tb-pop { left: auto; right: 6px; max-width: calc(100% - 12px) }
:where(.rl-write-slim) .rl-tb-formats .rl-tb-pop { right: auto; left: 6px }
:where(.rl-write-slim) .rl-tb-media .rl-tb-btn span { display: none }
@media (pointer: coarse) {
  .rl-tb-btn { min-height: 34px; min-width: 32px }
}

.rl-write-toolbar.is-compact .rl-tb-format-toggle { display: inline-flex; font-weight: 600 }
.rl-write-toolbar.is-compact .rl-tb-formats:not(.is-open, .is-floating) { display: none }
.rl-write-toolbar.is-compact .rl-tb-formats.is-open {
  display: flex; flex-wrap: wrap; order: 1; width: 100%; padding-top: 5px; border-top: 1px solid var(--rl-hairline);
}
.rl-write-toolbar .rl-tb-formats.is-floating {
  position: absolute; display: flex; flex-wrap: wrap; width: max-content; max-width: calc(100% - 8px); z-index: 30;
  padding: 5px; gap: 2px; box-shadow: var(--rl-shadow-l); background: var(--rl-paper);
  border: 1px solid var(--rl-border); border-radius: var(--rl-radius-m);
}
.rl-tb-formats.is-floating .rl-tb-menu { position: static }
.rl-tb-formats.is-floating .rl-tb-pop { left: 0; right: auto }
.rl-tb-group .rl-tb-btn { font-family: var(--rl-font-ui) }
</style>
