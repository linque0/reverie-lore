<script setup lang="ts">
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
 * - 条目计数 / 搜索命中 N / 总数 + 清除筛选。
 *
 * 工具栏根节点 `@mousedown.prevent` 以保持编辑器焦点与选区（点击按钮不丢选区）。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { LoreHeadingLevel, LoreNode } from '../core/types'
import { EDITOR_HIGHLIGHT_COLORS, EDITOR_TEXT_COLORS } from '../core/constants'
import { loreActiveFoldLevel, loreTreeMaxDepth } from '../core/layout'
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

const store = useLoreStore()

const TEXT_COLORS = EDITOR_TEXT_COLORS
const HIGHLIGHT_COLORS = EDITOR_HIGHLIGHT_COLORS
const HEADING_LEVELS: LoreHeadingLevel[] = [0, 1, 2, 3]

const docPath = computed<string | null>(() => store.state.activeDocPath)
const index = computed(() => store.state.activeIndex)

/** 工具栏目标节点：优先当前焦点编辑器所在行，其次 active 节点。 */
const editorUid = computed<string | null>(() => {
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

const canEditTarget = computed<boolean>(() => Boolean(targetNode.value) && targetNode.value!.blockType !== 'image')
const canHeading = computed<boolean>(() => {
  const node = targetNode.value
  return Boolean(node) && (node!.blockType === 'bullet' || node!.blockType === 'heading')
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
    rootIds: idx.roots.map((root) => root.uid),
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
  return store.state.foldedByDoc[dp] ?? new Set<string>()
})

const activeFoldLevel = computed<number | null>(() => {
  const graph = treeGraph.value
  if (!graph) return null
  return loreActiveFoldLevel(graph.rootIds, graph.childrenOf, foldedSet.value)
})

const foldLabel = computed<string>(() => {
  const level = activeFoldLevel.value
  if (level === Infinity) return '全部'
  if (level === null || !Number.isFinite(level)) return '级别'
  return `${level}级`
})

/* ------------------------------ 计数 / 搜索 ------------------------------ */

const searchTokens = computed<string[]>(() => (store.state.searchResult?.tokens ?? []).filter(Boolean))
const isSearching = computed<boolean>(() => searchTokens.value.length > 0)
const totalCount = computed<number>(() => index.value?.live.length ?? 0)
const hitCount = computed<number>(() => {
  const dp = docPath.value
  if (!dp) return 0
  return store.state.searchResult.hitIds[dp]?.size ?? 0
})

function clearSearch(): void {
  store.clearSearch()
}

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
  unfoldLoreAncestors(store, dp, created)
  void revealAndFocusLoreRow(created, 'start')
}

/* ------------------------------ 折叠 ------------------------------ */

function foldAllNow(): void {
  const dp = docPath.value
  if (!dp) return
  flushAllLoreEditors()
  store.foldAll(dp)
}

function unfoldAllNow(): void {
  const dp = docPath.value
  if (!dp) return
  flushAllLoreEditors()
  store.unfoldAll(dp)
}

function foldToLevelNow(level: number): void {
  closeMenus()
  const dp = docPath.value
  if (!dp) return
  flushAllLoreEditors()
  if (level === Infinity) store.unfoldAll(dp)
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
  for (const root of roots) unfoldLoreAncestors(store, dp, root)
  const first = roots[0]
  if (first) void revealAndFocusLoreRow(first, 'end')
  showLoreHint(`导入完成：新增 ${added} 个节点`)
}

/* ------------------------------ 生命周期 ------------------------------ */

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown, true)
  window.addEventListener('keydown', onWinKeyDown, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  window.removeEventListener('keydown', onWinKeyDown, true)
})
</script>

<template>
  <div class="rl-write-toolbar" role="toolbar" aria-label="节点大纲工具栏" @mousedown.prevent>
    <!-- 撤销 / 重做 -->
    <div class="rl-tb-group">
      <button
        type="button"
        class="rl-btn rl-tb-btn rl-tb-glyph"
        :disabled="!canUndo"
        title="撤销 (Ctrl+Z)"
        aria-label="撤销"
        @click="doUndo"
      >
        ↶
      </button>
      <button
        type="button"
        class="rl-btn rl-tb-btn rl-tb-glyph"
        :disabled="!canRedo"
        title="重做 (Ctrl+Y)"
        aria-label="重做"
        @click="doRedo"
      >
        ↷
      </button>
    </div>

    <span class="rl-tb-sep" role="separator" aria-hidden="true" />

    <!-- 行内格式 -->
    <div class="rl-tb-group">
      <button
        type="button"
        class="rl-btn rl-tb-btn rl-tb-fmt"
        :class="{ 'is-active': fmt.bold }"
        :disabled="!canEditTarget"
        :aria-pressed="fmt.bold"
        title="加粗 (Ctrl+B)"
        aria-label="加粗"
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
        title="斜体 (Ctrl+I)"
        aria-label="斜体"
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
        title="下划线 (Ctrl+U)"
        aria-label="下划线"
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
        title="删除线"
        aria-label="删除线"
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
          title="字体颜色"
          aria-label="字体颜色"
          @click="toggleMenu('color')"
        >
          <span class="rl-tb-color__glyph">A</span>
          <span class="rl-tb-color__bar" :style="{ background: fmt.color || 'var(--rl-accent)' }"></span>
        </button>
        <div v-if="openMenu === 'color'" class="rl-tb-pop" role="menu" aria-label="字体颜色">
          <div class="rl-tb-swatches">
            <button
              v-for="color in TEXT_COLORS"
              :key="color"
              type="button"
              class="rl-tb-swatch"
              :class="{ 'is-on': fmt.color === color.toLowerCase() }"
              :style="{ background: color }"
              :title="color"
              :aria-label="`字体颜色 ${color}`"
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
          title="底色"
          aria-label="底色"
          @click="toggleMenu('background')"
        >
          <span class="rl-tb-color__glyph">底</span>
          <span
            class="rl-tb-color__bar"
            :style="{ background: fmt.background || 'transparent', borderTop: fmt.background ? 'none' : '1px dashed var(--rl-border-strong)' }"
          ></span>
        </button>
        <div v-if="openMenu === 'background'" class="rl-tb-pop" role="menu" aria-label="底色">
          <div class="rl-tb-swatches">
            <button
              v-for="color in HIGHLIGHT_COLORS"
              :key="color"
              type="button"
              class="rl-tb-swatch"
              :class="{ 'is-on': fmt.background === color.toLowerCase() }"
              :style="{ background: color }"
              :title="color"
              :aria-label="`底色 ${color}`"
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
        title="清除格式（保留双链与图片）"
        @click="runOp({ kind: 'clear-format' })"
      >
        清除
      </button>
    </div>

    <span class="rl-tb-sep" role="separator" aria-hidden="true" />

    <!-- 导入 / 图片 -->
    <div class="rl-tb-group">
      <button
        type="button"
        class="rl-btn rl-tb-btn"
        :disabled="!docPath"
        title="导入 MD / TXT（标题层级自动转为节点层级）"
        @click="chooseImport"
      >
        <OIcon name="upload" :size="12" />
        <span>导入</span>
      </button>
      <button
        type="button"
        class="rl-btn rl-tb-btn"
        :disabled="!docPath"
        title="插入图片（写入附件目录并插入 ![[...]]）"
        @click="chooseImages"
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
        title="新建同级节点"
        @click="addSibling"
      >
        <OIcon name="plus" :size="11" />
        <span>同级</span>
      </button>
      <button
        type="button"
        class="rl-btn rl-tb-btn"
        :disabled="!docPath || !editorUid || !canEditTarget"
        title="新建子节点（先选中一个节点；图片节点不可加子节点）"
        @click="addChild"
      >
        <OIcon name="plus" :size="11" />
        <span>子级</span>
      </button>
    </div>

    <span class="rl-tb-sep" role="separator" aria-hidden="true" />

    <!-- 折叠 / 展开 / 按层级折叠 -->
    <div class="rl-tb-group">
      <button type="button" class="rl-btn rl-tb-btn" :disabled="!docPath" title="全部折叠" @click="foldAllNow">
        折叠
      </button>
      <button type="button" class="rl-btn rl-tb-btn" :disabled="!docPath" title="全部展开" @click="unfoldAllNow">
        展开
      </button>
      <div class="rl-tb-menu">
        <button
          type="button"
          class="rl-btn rl-tb-btn"
          :disabled="!docPath"
          :aria-expanded="openMenu === 'fold'"
          title="按层级折叠 / 展开"
          @click="toggleMenu('fold')"
        >
          <span>{{ foldLabel }}</span>
          <span class="rl-tb-caret" aria-hidden="true">▾</span>
        </button>
        <div v-if="openMenu === 'fold'" class="rl-tb-pop rl-tb-pop--list rl-tb-pop--end" role="menu" aria-label="按层级折叠展开">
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
          title="节点标题级别"
          @click="toggleMenu('heading')"
        >
          <span>H</span>
          <span v-if="targetHeading > 0" class="rl-tb-hbadge">{{ targetHeading }}</span>
          <span class="rl-tb-caret" aria-hidden="true">▾</span>
        </button>
        <div v-if="openMenu === 'heading'" class="rl-tb-pop rl-tb-pop--list rl-tb-pop--end" role="menu" aria-label="节点标题级别">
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
        title="插入双链（正文输入 [[ 也可触发）"
        @click="openLinkPickerFromToolbar"
      >
        <OIcon name="link" :size="12" />
        <span>链接</span>
      </button>
    </div>

    <span class="rl-tb-spacer" />

    <!-- 条目计数 / 搜索命中 -->
    <div class="rl-tb-count" :class="{ 'is-search': isSearching }">
      <template v-if="isSearching">
        <span class="rl-tb-count__text">命中 {{ hitCount }} / {{ totalCount }} 条目</span>
        <button type="button" class="rl-tb-clear" title="清除搜索筛选" @click="clearSearch">清除</button>
      </template>
      <template v-else>
        <span class="rl-tb-count__text">{{ totalCount }} 条目</span>
      </template>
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
  gap: 3px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--rl-border);
  background: var(--rl-bg-secondary);
  color: var(--rl-text);
  font-family: var(--rl-font);
  font-size: 0.8rem;
  user-select: none;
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

.rl-tb-spacer {
  flex: 1 1 auto;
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
  color: var(--rl-text);
  font-size: 0.78rem;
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

.rl-tb-count {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: 4px;
  color: var(--rl-text-muted);
  font-size: 0.76rem;
  white-space: nowrap;
}

.rl-tb-count.is-search {
  color: var(--rl-text);
}

.rl-tb-clear {
  padding: 1px 6px;
  border: 1px solid var(--rl-border-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--rl-text-muted);
  font-size: 0.7rem;
  cursor: pointer;
}

.rl-tb-clear:hover {
  color: var(--rl-text);
  background: var(--rl-bg-hover);
}
</style>
