<script setup lang="ts">
/**
 * 节点大纲 / 目录 / 导图右键菜单（ContextMenu，零 props 容器，全局单例浮层）。
 *
 * 读 `state.overlays.contextMenu`（`{ x, y, target: { anchor, docPath, nodeUid, selectedUids } }`）、
 * `state.clipboard`、`state.canUndo/canRedo`；所有动作的 `docPath` 一律取 `target.docPath`
 * （目录树/导图可右键非活动文档节点，不假设是活动文档）。
 *
 * 菜单项（对齐桌面端 MubuView 与方案 §二.2）：
 * - 文本：复制/剪切选中文本、粘贴纯文本（剪贴板读取失败时提示改用 Ctrl+V）；
 * - 格式：加粗/斜体/下划线/删除线、文字颜色 8 色 + 恢复默认、底色 6 色 + 清除、清除格式
 *   （经 `InlineRichText.vue::applyLoreInlineOp`：有选区改选区，无选区整节点变换后落库）；
 * - 结构：降级 / 升级 / 上移 / 下移；复制 / 剪切节点子树；粘贴为同级 / 子节点；
 * - 链接：插入关系链接（双链，打开 LinkPicker）/ 移除右键目标处的行内链接原子；
 * - 条目：设置标签（`openTagPanel`）/ 设置关系（`openRelationPanel`）/ 打开阅读视图（`selectNode(..., { switchView:'detail' })`）；
 * - 节点：新建同级 / 子节点、折叠/展开、删除节点；
 * - 历史：撤销 / 重做；
 * - 文档级菜单（`nodeUid === null`）：新建根节点、粘贴到文档末尾、全部折叠/展开、撤销/重做。
 *
 * 浮层用 `FloatingLayer`（`position: fixed`，点外 / Esc 关闭）；点击菜单项不丢编辑器选区（`@mousedown.prevent`）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { LoreNode } from '../core/types'
import { EDITOR_HIGHLIGHT_COLORS, EDITOR_TEXT_COLORS } from '../core/constants'
import { loreSibling } from '../core/tree'
import { useLoreStore } from './lore-context'
import OIcon from './components/OIcon.vue'
import FloatingLayer from './components/FloatingLayer.vue'
import {
  applyLoreInlineOp,
  clearLoreContextInfo,
  findLoreEditor,
  flushAllLoreEditors,
  flushLoreEditor,
  focusLoreRow,
  insertTextIntoEditor,
  loreContextInfo,
  refreshLoreEditorState,
  removeLinkAtomFromMarkdown,
  revealAndFocusLoreRow,
  setLoreCaret,
  showLoreHint,
  unfoldLoreAncestors,
  useOverlayOwner,
  type InlineOp,
} from './InlineRichText.vue'

const store = useLoreStore()
const owner = useOverlayOwner('contextMenu')

const TEXT_COLORS = EDITOR_TEXT_COLORS
const HIGHLIGHT_COLORS = EDITOR_HIGHLIGHT_COLORS

const menu = computed(() => store.state.overlays.contextMenu)
const layerX = computed<number>(() => menu.value?.x ?? 0)
const layerY = computed<number>(() => menu.value?.y ?? 0)
const docPath = computed<string | null>(() => menu.value?.target.docPath ?? null)
const nodeUid = computed<string | null>(() => menu.value?.target.nodeUid ?? null)
const isDocMenu = computed<boolean>(() => Boolean(menu.value) && !nodeUid.value)

const node = computed<LoreNode | null>(() => {
  const dp = docPath.value
  const uid = nodeUid.value
  return dp && uid ? store.getNode(dp, uid) : null
})

const index = computed(() => {
  const dp = docPath.value
  return dp ? store.state.indexes[dp] ?? null : null
})

const prevSibling = computed<LoreNode | null>(() => {
  const idx = index.value
  const uid = nodeUid.value
  return idx && uid ? loreSibling(idx, uid, -1) : null
})

const nextSibling = computed<LoreNode | null>(() => {
  const idx = index.value
  const uid = nodeUid.value
  return idx && uid ? loreSibling(idx, uid, 1) : null
})

const parentNode = computed<LoreNode | null>(() => {
  const parentId = node.value?.parentId ?? null
  return parentId && index.value ? index.value.byId.get(parentId) ?? null : null
})

const hasChildren = computed<boolean>(() => {
  const idx = index.value
  const uid = nodeUid.value
  return Boolean(idx && uid && (idx.children.get(uid)?.length ?? 0) > 0)
})

const folded = computed<boolean>(() => {
  const dp = docPath.value
  const uid = nodeUid.value
  return Boolean(dp && uid && store.state.foldedByDoc[dp]?.has(uid))
})

const clipboard = computed(() => store.state.clipboard)
const isActiveDoc = computed<boolean>(() => Boolean(docPath.value) && docPath.value === store.state.activeDocPath)
const canUndo = computed<boolean>(() => (isActiveDoc.value ? store.state.canUndo : true))
const canRedo = computed<boolean>(() => (isActiveDoc.value ? store.state.canRedo : true))

const canEditNode = computed<boolean>(() => Boolean(node.value) && node.value!.blockType !== 'image')
const canIndent = computed<boolean>(
  () =>
    Boolean(node.value) &&
    node.value!.blockType !== 'heading' &&
    Boolean(prevSibling.value) &&
    prevSibling.value!.blockType !== 'image'
)
const canOutdent = computed<boolean>(
  () =>
    Boolean(node.value) &&
    node.value!.blockType !== 'heading' &&
    Boolean(node.value!.parentId) &&
    Boolean(parentNode.value) &&
    parentNode.value!.blockType !== 'heading'
)
const canMoveUp = computed<boolean>(() => Boolean(prevSibling.value))
const canMoveDown = computed<boolean>(() => Boolean(nextSibling.value))
const canAddChild = computed<boolean>(() => Boolean(node.value) && node.value!.blockType !== 'image')

/* ------------------------------ 选区 / 链接原子 ------------------------------ */

const selText = ref('')
const selInTarget = ref(false)

function refreshSelectionInfo(): void {
  const cur = menu.value
  const uid = cur?.target.nodeUid ?? null
  const dp = cur?.target.docPath ?? null
  const selection = typeof window !== 'undefined' ? window.getSelection() : null
  const text = selection && !selection.isCollapsed ? selection.toString() : ''
  let inTarget = false
  if (text && selection && uid && dp) {
    const anchor = selection.anchorNode
    const anchorEl =
      anchor && anchor.nodeType === Node.TEXT_NODE
        ? anchor.parentElement
        : anchor && anchor.nodeType === Node.ELEMENT_NODE
          ? (anchor as HTMLElement)
          : null
    const rowEl = anchorEl?.closest?.('.rl-row[data-uid]') as HTMLElement | null
    inTarget = Boolean(rowEl && rowEl.dataset.uid === uid && rowEl.dataset.docPath === dp)
  }
  selText.value = text
  selInTarget.value = inTarget
}

const hasTextSelection = computed<boolean>(() => selInTarget.value && selText.value.length > 0)
const canCutText = computed<boolean>(() => hasTextSelection.value && canEditNode.value)

const contextLinkRaw = computed<string>(() => {
  const raw = loreContextInfo.linkRaw
  if (!raw) return ''
  if (loreContextInfo.docPath !== docPath.value || loreContextInfo.nodeUid !== nodeUid.value) return ''
  return raw
})
const canRemoveContextLink = computed<boolean>(
  () => Boolean(contextLinkRaw.value) && Boolean(node.value && node.value.markdown.includes(contextLinkRaw.value))
)

/* ------------------------------ 关闭 / 执行 ------------------------------ */

function closeMenu(): void {
  store.closeContextMenu()
  clearLoreContextInfo()
}

function onLayerClose(): void {
  closeMenu()
}

function run(action: () => void | Promise<void>): void {
  if (!menu.value) return
  try {
    const result = action()
    if (result && typeof (result as Promise<void>).then === 'function') {
      void (result as Promise<void>).catch((error) => {
        showLoreHint(error instanceof Error ? error.message : String(error))
      })
    }
  } catch (error) {
    showLoreHint(error instanceof Error ? error.message : String(error))
  }
  closeMenu()
}

watch(
  menu,
  (cur) => {
    if (cur) {
      selText.value = ''
      selInTarget.value = false
      void nextTick(refreshSelectionInfo)
    } else {
      selText.value = ''
      selInTarget.value = false
    }
  },
  { immediate: true }
)

/* ------------------------------ 剪贴板 ------------------------------ */

async function writeClipboardText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fallthrough */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.left = '-9999px'
    area.style.top = '0'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.focus()
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

async function readClipboardText(): Promise<string> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      return await navigator.clipboard.readText()
    }
  } catch {
    /* fallthrough */
  }
  return ''
}

/* ------------------------------ 文本操作 ------------------------------ */

function copyTextAction(): void {
  const text = hasTextSelection.value ? selText.value : node.value?.text || ''
  if (!text) {
    showLoreHint('没有可复制的文本')
    return
  }
  void writeClipboardText(text).then((ok) => {
    if (!ok) showLoreHint('复制到剪贴板失败')
  })
}

function cutTextAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid || !hasTextSelection.value) return
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) return
  const range = selection.getRangeAt(0)
  const el = findLoreEditor(dp, uid)
  if (!el || !el.contains(range.commonAncestorContainer)) return
  const text = range.toString()
  if (!text) return
  void writeClipboardText(text).then((ok) => {
    if (!ok) showLoreHint('复制到剪贴板失败')
  })
  range.deleteContents()
  selection.removeAllRanges()
  selection.addRange(range)
  flushLoreEditor(dp, uid, { group: null })
  refreshLoreEditorState()
}

async function pastePlainAction(): Promise<void> {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp) return
  const text = await readClipboardText()
  if (!text) {
    showLoreHint('无法读取剪贴板，请在编辑器中直接按 Ctrl+V 粘贴')
    return
  }
  if (!uid) {
    const ids = store.pastePlainText(dp, null, 'inside', text)
    if (!ids.length) showLoreHint('无法粘贴：内容在当前位置无法表示')
    else if (store.state.activeDocPath === dp) void revealAndFocusLoreRow(ids[0] ?? '', 'end')
    return
  }
  const target = store.getNode(dp, uid)
  if (!target) return
  if (target.blockType === 'image') {
    const ids = store.pastePlainText(dp, uid, 'after', text)
    if (!ids.length) showLoreHint('无法粘贴：内容在当前位置无法表示')
    else if (store.state.activeDocPath === dp) void revealAndFocusLoreRow(ids[0] ?? '', 'end')
    return
  }
  if (!flushAllLoreEditors()) return
  if (/\r?\n/.test(text.trim())) {
    const ids = store.pastePlainText(dp, uid, 'after', text)
    if (!ids.length) {
      showLoreHint('无法粘贴：内容在当前位置无法表示')
      return
    }
    if (store.state.activeDocPath === dp) void revealAndFocusLoreRow(ids[0] ?? '', 'end')
    return
  }
  const single = text.replace(/\r?\n/g, ' ')
  const el = findLoreEditor(dp, uid)
  if (el) {
    const selection = window.getSelection()
    const hasCaret = Boolean(selection && selection.rangeCount > 0 && el.contains(selection.anchorNode))
    if (!hasCaret) {
      focusLoreRow(uid, 'end')
      setLoreCaret(el, 'end')
    }
    if (insertTextIntoEditor(el, single)) {
      flushLoreEditor(dp, uid, { group: null })
      refreshLoreEditorState()
      return
    }
  }
  const next = target.markdown ? `${target.markdown} ${single}` : single
  const ok = store.updateNodeMarkdown(dp, uid, next, { group: null })
  if (!ok) showLoreHint('粘贴失败：内容在该节点无法表示')
}

/* ------------------------------ 格式操作 ------------------------------ */

function formatAction(op: InlineOp): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid || !canEditNode.value) return
  if (!flushAllLoreEditors()) return
  applyLoreInlineOp(store, dp, uid, op)
}

/* ------------------------------ 结构操作 ------------------------------ */

function indentAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  if (!store.indentNode(dp, uid)) {
    showLoreHint('无法降级：需要前一兄弟节点（标题与图片节点不可作为父级）')
    return
  }
  unfoldLoreAncestors(store, dp, uid)
}

function outdentAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  if (!store.outdentNode(dp, uid)) {
    showLoreHint('无法升级：已是顶层、标题节点或父级为标题')
  }
}

function moveUpAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  if (!store.moveNodeUp(dp, uid)) showLoreHint('无法上移：已到同级首位或破坏标题层级')
}

function moveDownAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  if (!store.moveNodeDown(dp, uid)) showLoreHint('无法下移：已到同级末位或破坏标题层级')
}

/* ------------------------------ 子树复制 / 剪切 / 粘贴 ------------------------------ */

function copySubtreeAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  store.copySubtree(dp, uid)
  showLoreHint('已复制节点子树（粘贴时自动剥离块 ID 与元数据）')
}

function cutSubtreeAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  const ok = store.cutSubtree(dp, uid)
  if (!ok) showLoreHint('剪切节点子树失败')
}

function pasteSiblingAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  const ids = store.pasteClipboard(dp, uid, 'after')
  if (!ids.length) {
    showLoreHint('无法粘贴：目标位置在 Markdown 中无法表示')
    return
  }
  if (store.state.activeDocPath === dp) void revealAndFocusLoreRow(ids[0] ?? '', 'end')
}

function pasteChildAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  const ids = store.pasteClipboard(dp, uid, 'inside')
  if (!ids.length) {
    showLoreHint('无法粘贴：目标位置在 Markdown 中无法表示')
    return
  }
  if (store.state.activeDocPath === dp) void revealAndFocusLoreRow(ids[0] ?? '', 'end')
}

function pasteDocumentEndAction(): void {
  const dp = docPath.value
  if (!dp) return
  if (!flushAllLoreEditors()) return
  const ids = store.pasteClipboard(dp, null, 'inside')
  if (!ids.length) {
    showLoreHint('无法粘贴：目标位置在 Markdown 中无法表示')
    return
  }
  if (store.state.activeDocPath === dp) void revealAndFocusLoreRow(ids[0] ?? '', 'end')
}

/* ------------------------------ 链接 ------------------------------ */

function insertLinkAction(): void {
  const cur = menu.value
  if (!cur) return
  const uid = cur.target.nodeUid
  if (!uid) return
  if (!flushAllLoreEditors()) return
  store.openLinkPicker({
    docPath: cur.target.docPath,
    nodeUid: uid,
    x: cur.x,
    y: cur.y,
    replaceRange: null,
    query: '',
  })
}

function removeContextLinkAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  const current = node.value
  const raw = contextLinkRaw.value
  if (!dp || !uid || !current || !raw) return
  const next = removeLinkAtomFromMarkdown(current.markdown, raw)
  if (next == null) {
    showLoreHint('未找到该关系链接')
    return
  }
  const ok = store.updateNodeMarkdown(dp, uid, next, { group: null })
  if (!ok) showLoreHint('移除关系链接失败：内容无法表示')
}

/* ------------------------------ 标签 / 关系 / 视图 ------------------------------ */

function openTagPanelAction(): void {
  const cur = menu.value
  if (!cur || !cur.target.nodeUid) return
  const x = Math.max(8, Math.min(window.innerWidth - 360, cur.x + 8))
  const y = Math.max(8, Math.min(window.innerHeight - 400, cur.y + 8))
  store.openTagPanel({ docPath: cur.target.docPath, uid: cur.target.nodeUid }, x, y)
}

function openRelationPanelAction(): void {
  const cur = menu.value
  if (!cur || !cur.target.nodeUid) return
  const x = Math.max(8, Math.min(window.innerWidth - 400, cur.x + 8))
  const y = Math.max(8, Math.min(window.innerHeight - 420, cur.y + 8))
  store.openRelationPanel({ docPath: cur.target.docPath, uid: cur.target.nodeUid }, x, y)
}

function openDetailAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  store.selectNode(dp, uid, { switchView: 'detail' })
}

/* ------------------------------ 新建 / 折叠 / 删除 ------------------------------ */

function addSiblingAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp) return
  if (!flushAllLoreEditors()) return
  const created = uid ? store.addSibling(dp, uid, 'after', '') : store.addRoot(dp, '')
  if (!created) {
    showLoreHint('无法新建同级节点（标题层级限制）')
    return
  }
  if (store.state.activeDocPath === dp) void revealAndFocusLoreRow(created, 'start')
}

function addChildAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  const created = store.addChild(dp, uid, '')
  if (!created) {
    showLoreHint('无法新建子节点（图片节点为叶子）')
    return
  }
  unfoldLoreAncestors(store, dp, created)
  if (store.state.activeDocPath === dp) void revealAndFocusLoreRow(created, 'start')
}

function addRootAction(): void {
  const dp = docPath.value
  if (!dp) return
  if (!flushAllLoreEditors()) return
  const created = store.addRoot(dp, '')
  if (!created) {
    showLoreHint('无法新建根节点')
    return
  }
  if (store.state.activeDocPath === dp) void revealAndFocusLoreRow(created, 'start')
}

function toggleFoldAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid || !hasChildren.value) return
  store.toggleFold(dp, uid)
}

function foldAllAction(): void {
  const dp = docPath.value
  if (!dp) return
  flushAllLoreEditors()
  store.foldAll(dp)
}

function unfoldAllAction(): void {
  const dp = docPath.value
  if (!dp) return
  flushAllLoreEditors()
  store.unfoldAll(dp)
}

function deleteAction(): void {
  const dp = docPath.value
  const uid = nodeUid.value
  if (!dp || !uid) return
  if (!flushAllLoreEditors()) return
  const ok = store.deleteNode(dp, uid)
  if (!ok) showLoreHint('删除节点失败')
}

/* ------------------------------ 撤销 / 重做 ------------------------------ */

function undoAction(): void {
  const dp = docPath.value
  if (!dp) return
  if (!flushAllLoreEditors()) return
  void store.undo(dp)
}

function redoAction(): void {
  const dp = docPath.value
  if (!dp) return
  if (!flushAllLoreEditors()) return
  void store.redo(dp)
}

/* ------------------------------ 全局监听 ------------------------------ */

function onSelectionChange(): void {
  if (owner.value && menu.value) refreshSelectionInfo()
}

function onWinWheel(event: WheelEvent): void {
  if (!owner.value || !menu.value) return
  const target = event.target as HTMLElement | null
  if (target && typeof target.closest === 'function' && target.closest('.rl-context-menu')) return
  closeMenu()
}

function onWinResize(): void {
  if (owner.value && menu.value) closeMenu()
}

function onWinBlur(): void {
  if (owner.value && menu.value) closeMenu()
}

onMounted(() => {
  document.addEventListener('selectionchange', onSelectionChange)
  window.addEventListener('wheel', onWinWheel, { capture: true, passive: true })
  window.addEventListener('resize', onWinResize)
  window.addEventListener('blur', onWinBlur)
})

onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', onSelectionChange)
  window.removeEventListener('wheel', onWinWheel, true)
  window.removeEventListener('resize', onWinResize)
  window.removeEventListener('blur', onWinBlur)
})
</script>

<template>
  <FloatingLayer
    v-if="owner && menu"
    :x="layerX"
    :y="layerY"
    :width="310"
    :min-width="260"
    :close-on-outside="true"
    :close-on-esc="true"
    layer-key="contextMenu"
    :z-index="1000"
    @close="onLayerClose"
  >
    <section class="rl-context-menu" role="menu" aria-label="节点操作" @contextmenu.prevent @mousedown.prevent>
      <!-- ================= 文档级菜单 ================= -->
      <template v-if="isDocMenu">
        <div class="rl-cm-head">
          <span class="rl-cm-title">设定集操作</span>
        </div>
        <button type="button" role="menuitem" class="rl-cm-item" @click="run(addRootAction)">
          <span>新建根节点</span>
          <span class="rl-cm-hint">末尾</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="rl-cm-item"
          :disabled="!clipboard"
          @click="run(pasteDocumentEndAction)"
        >
          <span>粘贴为节点（文档末尾）</span>
        </button>
        <div class="rl-cm-sep" role="separator"></div>
        <button type="button" role="menuitem" class="rl-cm-item" @click="run(foldAllAction)">
          <span>全部折叠</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item" @click="run(unfoldAllAction)">
          <span>全部展开</span>
        </button>
        <div class="rl-cm-sep" role="separator"></div>
        <button type="button" role="menuitem" class="rl-cm-item" :disabled="!canUndo" @click="run(undoAction)">
          <span>撤销</span>
          <span class="rl-cm-hint">Ctrl+Z</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item" :disabled="!canRedo" @click="run(redoAction)">
          <span>重做</span>
          <span class="rl-cm-hint">Ctrl+Y</span>
        </button>
      </template>

      <!-- ================= 节点级菜单 ================= -->
      <template v-else>
        <!-- 文本 -->
        <div class="rl-cm-head">
          <span class="rl-cm-title" :title="node?.text || '（空节点）'">{{ (node?.text || '（空节点）').slice(0, 22) }}</span>
        </div>
        <button
          type="button"
          role="menuitem"
          class="rl-cm-item"
          :disabled="!hasTextSelection && !(node?.text || '').trim()"
          @click="run(copyTextAction)"
        >
          <span>复制{{ hasTextSelection ? '选中文本' : '节点文本' }}</span>
          <span class="rl-cm-hint">Ctrl+C</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="rl-cm-item"
          :disabled="!canCutText"
          @click="run(cutTextAction)"
        >
          <span>剪切选中文本</span>
          <span class="rl-cm-hint">Ctrl+X</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item" @click="run(pastePlainAction)">
          <span>粘贴为纯文本</span>
          <span class="rl-cm-hint">Ctrl+V</span>
        </button>

        <div class="rl-cm-sep" role="separator"></div>

        <!-- 格式 -->
        <div class="rl-cm-formats" role="group" aria-label="行内格式">
          <button
            type="button"
            class="rl-cm-fmt"
            :disabled="!canEditNode"
            title="加粗 (Ctrl+B)"
            aria-label="加粗"
            @click="run(() => formatAction({ kind: 'format', command: 'bold' }))"
          >
            <b>B</b>
          </button>
          <button
            type="button"
            class="rl-cm-fmt"
            :disabled="!canEditNode"
            title="斜体 (Ctrl+I)"
            aria-label="斜体"
            @click="run(() => formatAction({ kind: 'format', command: 'italic' }))"
          >
            <i>I</i>
          </button>
          <button
            type="button"
            class="rl-cm-fmt"
            :disabled="!canEditNode"
            title="下划线 (Ctrl+U)"
            aria-label="下划线"
            @click="run(() => formatAction({ kind: 'format', command: 'underline' }))"
          >
            <u>U</u>
          </button>
          <button
            type="button"
            class="rl-cm-fmt"
            :disabled="!canEditNode"
            title="删除线"
            aria-label="删除线"
            @click="run(() => formatAction({ kind: 'format', command: 'strike' }))"
          >
            <s>S</s>
          </button>
          <button
            type="button"
            class="rl-cm-fmt rl-cm-fmt--wide"
            :disabled="!canEditNode"
            title="清除格式（保留双链与图片）"
            @click="run(() => formatAction({ kind: 'clear-format' }))"
          >
            清除格式
          </button>
        </div>

        <div class="rl-cm-colors" role="group" aria-label="字体颜色">
          <span class="rl-cm-colors__label">文字颜色</span>
          <div class="rl-cm-colors__row">
            <button
              v-for="color in TEXT_COLORS"
              :key="color"
              type="button"
              class="rl-cm-swatch"
              :disabled="!canEditNode"
              :style="{ background: color }"
              :title="color"
              :aria-label="`文字颜色 ${color}`"
              @click="run(() => formatAction({ kind: 'color', value: color }))"
            ></button>
            <button
              type="button"
              class="rl-cm-swatch rl-cm-swatch--reset"
              :disabled="!canEditNode"
              title="恢复默认字体颜色（保留其他格式）"
              aria-label="恢复默认字体颜色"
              @click="run(() => formatAction({ kind: 'clear-color' }))"
            >
              默认
            </button>
          </div>
        </div>

        <div class="rl-cm-colors" role="group" aria-label="底色">
          <span class="rl-cm-colors__label">底色</span>
          <div class="rl-cm-colors__row">
            <button
              v-for="color in HIGHLIGHT_COLORS"
              :key="color"
              type="button"
              class="rl-cm-swatch"
              :disabled="!canEditNode"
              :style="{ background: color }"
              :title="color"
              :aria-label="`底色 ${color}`"
              @click="run(() => formatAction({ kind: 'background', value: color }))"
            ></button>
            <button
              type="button"
              class="rl-cm-swatch rl-cm-swatch--reset"
              :disabled="!canEditNode"
              title="清除底色（保留其他格式）"
              aria-label="清除底色"
              @click="run(() => formatAction({ kind: 'clear-background' }))"
            >
              清除
            </button>
          </div>
        </div>

        <div class="rl-cm-sep" role="separator"></div>

        <!-- 结构 -->
        <button type="button" role="menuitem" class="rl-cm-item" :disabled="!canIndent" @click="run(indentAction)">
          <span>降级</span>
          <span class="rl-cm-hint">Tab</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item" :disabled="!canOutdent" @click="run(outdentAction)">
          <span>升级</span>
          <span class="rl-cm-hint">Shift+Tab</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item" :disabled="!canMoveUp" @click="run(moveUpAction)">
          <span>上移</span>
          <span class="rl-cm-hint">Alt+↑</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item" :disabled="!canMoveDown" @click="run(moveDownAction)">
          <span>下移</span>
          <span class="rl-cm-hint">Alt+↓</span>
        </button>

        <div class="rl-cm-sep" role="separator"></div>

        <!-- 子树 -->
        <button type="button" role="menuitem" class="rl-cm-item" @click="run(copySubtreeAction)">
          <span>复制节点子树</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item" @click="run(cutSubtreeAction)">
          <span>剪切节点子树</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="rl-cm-item"
          :disabled="!clipboard"
          @click="run(pasteSiblingAction)"
        >
          <span>粘贴为同级</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="rl-cm-item"
          :disabled="!clipboard"
          @click="run(pasteChildAction)"
        >
          <span>粘贴为子节点</span>
        </button>

        <div class="rl-cm-sep" role="separator"></div>

        <!-- 链接 -->
        <button
          type="button"
          role="menuitem"
          class="rl-cm-item"
          :disabled="!canEditNode"
          @click="run(insertLinkAction)"
        >
          <span class="rl-cm-item-icon"><OIcon name="link" :size="12" /></span>
          <span>插入关系链接（双链）…</span>
          <span class="rl-cm-hint">[[</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="rl-cm-item"
          :disabled="!canRemoveContextLink"
          :title="canRemoveContextLink ? `移除 ${contextLinkRaw}` : '右键点击行内链接后可用'"
          @click="run(removeContextLinkAction)"
        >
          <span>移除该关系链接</span>
        </button>

        <div class="rl-cm-sep" role="separator"></div>

        <!-- 条目 -->
        <button type="button" role="menuitem" class="rl-cm-item" @click="run(openTagPanelAction)">
          <span>设置标签与权重…</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item" @click="run(openRelationPanelAction)">
          <span>设置关联关系…</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item" @click="run(openDetailAction)">
          <span>打开阅读视图</span>
        </button>

        <div class="rl-cm-sep" role="separator"></div>

        <!-- 节点 -->
        <button type="button" role="menuitem" class="rl-cm-item" @click="run(addSiblingAction)">
          <span>新建同级节点</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="rl-cm-item"
          :disabled="!canAddChild"
          @click="run(addChildAction)"
        >
          <span>新建子节点</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="rl-cm-item"
          :disabled="!hasChildren"
          @click="run(toggleFoldAction)"
        >
          <span>{{ folded ? '展开子节点' : '折叠子节点' }}</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item is-danger" @click="run(deleteAction)">
          <span>删除节点（可撤销）</span>
        </button>

        <div class="rl-cm-sep" role="separator"></div>

        <!-- 历史 -->
        <button type="button" role="menuitem" class="rl-cm-item" :disabled="!canUndo" @click="run(undoAction)">
          <span>撤销</span>
          <span class="rl-cm-hint">Ctrl+Z</span>
        </button>
        <button type="button" role="menuitem" class="rl-cm-item" :disabled="!canRedo" @click="run(redoAction)">
          <span>重做</span>
          <span class="rl-cm-hint">Ctrl+Y</span>
        </button>
      </template>
    </section>
  </FloatingLayer>
</template>

<style scoped>
.rl-context-menu {
  max-height: min(620px, calc(100vh - 24px));
  overflow-y: auto;
  padding: 5px;
  color: var(--rl-text);
  background: var(--rl-bg);
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-l);
  box-shadow: var(--rl-shadow-l);
  font-family: var(--rl-font);
  font-size: 0.82rem;
  user-select: none;
}

.rl-cm-head {
  padding: 4px 8px 6px;
  color: var(--rl-text-muted);
  font-size: 0.72rem;
  letter-spacing: 0.03em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rl-cm-title {
  font-weight: 600;
}

.rl-cm-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  border: none;
  border-radius: var(--rl-radius-s);
  background: transparent;
  color: var(--rl-text);
  font-size: 0.82rem;
  text-align: left;
  cursor: pointer;
}

.rl-cm-item:hover:not(:disabled) {
  background: var(--rl-bg-hover);
}

.rl-cm-item:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.rl-cm-item.is-danger:hover:not(:disabled) {
  color: var(--color-red, #e05252);
  background: color-mix(in srgb, var(--color-red, #e05252) 11%, transparent);
}

.rl-cm-item-icon {
  display: inline-flex;
  align-items: center;
  color: var(--rl-text-muted);
}

.rl-cm-hint {
  margin-left: auto;
  color: var(--rl-text-faint);
  font-size: 0.7rem;
  white-space: nowrap;
}

.rl-cm-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--rl-border);
}

.rl-cm-formats {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 2px 5px 4px;
}

.rl-cm-fmt {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s);
  background: var(--rl-bg-secondary);
  color: var(--rl-text);
  font-size: 0.82rem;
  cursor: pointer;
}

.rl-cm-fmt:hover:not(:disabled) {
  background: var(--rl-bg-hover);
}

.rl-cm-fmt:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.rl-cm-fmt--wide {
  margin-left: auto;
  font-size: 0.74rem;
}

.rl-cm-colors {
  padding: 2px 6px 5px;
}

.rl-cm-colors__label {
  display: block;
  margin-bottom: 3px;
  color: var(--rl-text-muted);
  font-size: 0.72rem;
}

.rl-cm-colors__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.rl-cm-swatch {
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--rl-border-strong) 70%, transparent);
  border-radius: var(--rl-radius-s);
  cursor: pointer;
  transition: transform 0.1s ease;
}

.rl-cm-swatch:hover:not(:disabled) {
  transform: scale(1.08);
}

.rl-cm-swatch:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.rl-cm-swatch--reset {
  width: auto;
  height: 22px;
  padding: 0 6px;
  background: var(--rl-bg-secondary);
  color: var(--rl-text-muted);
  font-size: 0.7rem;
  line-height: 1;
}

.rl-cm-swatch--reset:hover:not(:disabled) {
  color: var(--rl-text);
  background: var(--rl-bg-hover);
}
</style>
