<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Modal } from 'obsidian'
import type { LoreNode } from '../core/types'
import { EDITOR_HIGHLIGHT_COLORS, EDITOR_TEXT_COLORS } from '../core/constants'
import { lorePath, loreSibling, subtreeNodes } from '../core/tree'
import { vaultCitations } from './common/vault-links'
import { deletionImpact, unlinkAt } from '../core/context-actions'
import { useLoreStore } from './lore-context'
import { WORKBENCH } from './workbench'
import MenuSurface from './components/MenuSurface.vue'
import type { MenuItem } from './common/menu-target'
import {
  applyLoreInlineOp, applyOpToRange, findLoreEditor, flushAllLoreEditors, flushLoreEditor,
  insertTextIntoEditor, loreEditorState, refreshLoreEditorState, revealAndFocusLoreRow,
  showLoreHint, transformNodeMarkdown, unfoldLoreAncestors, type InlineOp,
} from './InlineRichText.vue'

const emit = defineEmits<{ navigate: [] }>()
const store = useLoreStore()
const host = inject(WORKBENCH)!
const menu = computed(() => {
  const current = store.state.overlays.contextMenu
  return current?.target.viewId == null || current.target.viewId === host.id ? current : null
})
const anchor = computed(() => menu.value?.target.anchor)
const docPath = computed(() => menu.value?.target.docPath ?? null)
const nodeUid = computed(() => menu.value?.target.nodeUid ?? null)
const link = computed(() => menu.value?.target.link)
const hasTextSelection = computed(() => anchor.value === 'editor')
const serial = ref(0)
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

// 捕获落点与选区边界。即使两个位置的文本完全相同，也不替换另一个选区。
function captureRange(dp: string, uid: string) {
  const card = store.state.view === 'map'
  const field = document.activeElement as HTMLElement | null
  const el = card ? field?.closest<HTMLElement>('.rl-tm-input') : findLoreEditor(dp, uid)
  if (card && el?.dataset.editorUid !== uid) return null
  const sel = el?.ownerDocument.getSelection()
  if (!el || !sel?.rangeCount) return null
  const range = sel.getRangeAt(0)
  if (!el.contains(range.commonAncestorContainer)) return null
  const { startContainer, startOffset, endContainer, endOffset } = range
  const text = range.toString()
  return {
    text, el, card,
    current() {
      const live = sel.rangeCount ? sel.getRangeAt(0) : null
      return el.isConnected && el.isContentEditable && live && el.contains(live.commonAncestorContainer)
        && live.startContainer === startContainer && live.startOffset === startOffset
        && live.endContainer === endContainer && live.endOffset === endOffset && live.toString() === text
        ? live : null
    },
  }
}

let savedRange: ReturnType<typeof captureRange> = null
let original: LoreNode | null = null
let originalMarkdown = ''
let originalDoc: object | null = null
let disposed = false
const changed = '条目或选区已变化，请重新打开菜单'
function closeMenu() {
  if (menu.value) store.closeContextMenu()
}

watch(menu, cur => {
  if (!cur) { savedRange = null; original = null; originalDoc = null; return }
  serial.value++
  const { docPath: dp, nodeUid: uid, anchor } = cur.target
  original = uid ? store.getNode(dp, uid) : null
  originalMarkdown = original?.markdown ?? ''
  originalDoc = store.state.docsByPath[dp]
  savedRange = uid && (anchor === 'editor' || anchor === 'row') ? captureRange(dp, uid) : null
  if (anchor !== 'editor' && savedRange?.text) savedRange = null
}, { immediate: true, flush: 'sync' })

watch(node, current => {
  if (menu.value?.target.nodeUid && current !== original) closeMenu()
})

function run(item: MenuItem) {
  const cur = menu.value
  if (!cur || !item.run || loreEditorState.composing) return
  if (originalDoc !== store.state.docsByPath[cur.target.docPath] ||
      (cur.target.nodeUid && (!original || original !== node.value || original.markdown !== originalMarkdown)) ||
      (hasTextSelection.value && (!savedRange?.text || !savedRange.current()))) {
    closeMenu()
    showLoreHint(changed)
    return
  }
  try {
    void Promise.resolve(item.run()).catch(error => showLoreHint(String(error)))
  } catch (error) { showLoreHint(String(error)) }
  if (cur === menu.value) closeMenu()
}

async function writeClipboardText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true }
  catch { showLoreHint('无法写入剪贴板，请使用复制快捷键'); return false }
}

function copyTextAction() {
  const text = hasTextSelection.value ? savedRange?.text : node.value?.text
  if (text) return writeClipboardText(text)
}

async function cutTextAction() {
  const dp = docPath.value, uid = nodeUid.value, saved = savedRange, target = original
  const md = originalMarkdown, current = serial.value
  if (!dp || !uid || !saved?.text || !await writeClipboardText(saved.text)) return
  const range = saved.current()
  if (disposed || current !== serial.value || !range || loreEditorState.composing ||
      store.getNode(dp, uid) !== target || target?.markdown !== md) return showLoreHint(changed)
  range.deleteContents()
  if (saved.card) return
  flushLoreEditor(dp, uid, { group: null })
  refreshLoreEditorState()
}

async function pastePlainAction() {
  const dp = docPath.value, uid = nodeUid.value, target = original
  const saved = savedRange, md = originalMarkdown, current = serial.value
  if (!dp || !uid || !target) return
  let text = ''
  try { text = await navigator.clipboard.readText() } catch { /* 宿主可能禁止读取 */ }
  if (!text) return showLoreHint('无法读取剪贴板，请直接粘贴到正文')
  if (disposed || current !== serial.value || store.getNode(dp, uid) !== target || target.markdown !== md ||
      loreEditorState.composing || (saved && !saved.current())) return showLoreHint(changed)
  if (saved?.card) {
    if (!insertTextIntoEditor(saved.el, text)) showLoreHint(changed)
    return
  }
  if (!flushAllLoreEditors()) return
  if (saved && /\r?\n/.test(text.trim())) return pasteLines(dp, uid, text, saved.el)
  if (target.blockType === 'image' || /\r?\n/.test(text.trim())) {
    const ids = store.pastePlainText(dp, uid, 'after', text)
    if (!ids.length) return showLoreHint('此处无法粘贴多行内容')
    if (store.state.activeDocPath === dp) void revealAndFocusLoreRow(ids[0], 'end')
    return
  }
  const single = text.replace(/\r?\n/g, ' ')
  if (saved) {
    if (!saved.current() || !insertTextIntoEditor(saved.el, single)) return showLoreHint(changed)
    flushLoreEditor(dp, uid, { group: null })
    refreshLoreEditorState()
    return
  }
  const next = target.markdown ? target.markdown + ' ' + single : single
  if (!store.updateNodeMarkdown(dp, uid, next, { group: null })) showLoreHint('此处无法粘贴')
}

function formatAction(op: InlineOp) {
  const dp = docPath.value, uid = nodeUid.value, n = node.value
  if (!dp || !uid || !n || !canEditNode.value || !flushAllLoreEditors()) return
  if (hasTextSelection.value) {
    const range = savedRange?.current()
    if (!range || !savedRange) return showLoreHint(changed)
    if (savedRange.card) {
      applyOpToRange(savedRange.el, range, op, true)
      return
    }
    applyLoreInlineOp(store, dp, uid, op)
    return
  }
  const text = transformNodeMarkdown(n, dp, store, op)
  if (text !== null && text !== n.markdown && !store.updateNodeMarkdown(dp, uid, text, { group: null }))
    showLoreHint('此处无法应用格式')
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
  if (!flushAllLoreEditors()) return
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
  const hit = link.value
  if (!dp || !uid || !current || !hit || !flushAllLoreEditors()) return
  if (current.markdown !== originalMarkdown) return showLoreHint(changed)
  const next = unlinkAt(current.markdown, hit.raw, hit.occurrence)
  if (next == null) {
    showLoreHint('未找到该关系链接')
    return
  }
  const ok = store.updateNodeMarkdown(dp, uid, next, { group: null })
  if (!ok) showLoreHint('移除关系链接失败：内容无法表示')
}

/* ------------------------------ 标签 / 关系 / 视图 ------------------------------ */

function pinItem() {
  if (!node.value) return
  host.pinned.value = { path: node.value.docPath, uid: node.value.uid }
  host.overview.value = true
  host.focused.value = false
  store.setLinksOpen(true)
}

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

/* ------------------------------ 新建 / 折叠 / 删除 ------------------------------ */

function focusNew(dp: string, uid: string) {
  if (anchor.value === 'nav') {
    emit('navigate')
    const idx = store.state.indexes[dp]
    if (store.state.navFoldKeys.has(dp)) store.setNavDocFold(dp, false)
    if (idx) for (const ancestor of lorePath(idx, uid).slice(0, -1)) store.setNavNodeFold(dp, ancestor.uid, false)
    if (dp !== store.state.activeDocPath) store.selectNode(dp, uid, { reveal: true })
  }
  if (store.state.activeDocPath !== dp) return
  if (store.state.view === 'map') void nextTick(() => host.editMapNode?.(uid))
  else void revealAndFocusLoreRow(uid, 'start')
}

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
  focusNew(dp, created)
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
  unfoldLoreAncestors(store, dp, created, false, host.branch.value?.uid)
  focusNew(dp, created)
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
  focusNew(dp, created)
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

/* ------------------------------ 撤销 / 重做 ------------------------------ */

function undoAction() {
  const dp = docPath.value
  if (!dp) return
  if (!flushAllLoreEditors()) return
  return store.undo(dp)
}

function redoAction() {
  const dp = docPath.value
  if (!dp) return
  if (!flushAllLoreEditors()) return
  return store.redo(dp)
}

/* ------------------------------ 智能确认和按文档撤销 ------------------------------ */

const undoTicket = ref<{ dp: string; revision: number; name: string } | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | undefined
let confirmation: Modal | null = null

function ticketCurrent(ticket: NonNullable<typeof undoTicket.value>) {
  const state = store.menuHistory(ticket.dp)
  return !!store.state.docsByPath[ticket.dp] && state.canUndo && state.revision === ticket.revision
}
watch(() => undoTicket.value && ticketCurrent(undoTicket.value), valid => {
  if (!valid) undoTicket.value = null
})

async function undoDeletion() {
  const ticket = undoTicket.value
  if (!ticket || loreEditorState.composing || !flushAllLoreEditors()) return
  undoTicket.value = null
  if (!ticketCurrent(ticket) || !await store.undo(ticket.dp)) showLoreHint('记录已更新，请在原设定集中撤销')
}

function deleteAction() {
  const dp = docPath.value, uid = nodeUid.value, target = node.value
  if (!dp || !uid || !target || !flushAllLoreEditors()) return
  confirmDeletion(dp, uid, target)
}

function deleteEmptyRow(dp: string, uid: string) {
  const target = store.getNode(dp, uid)
  if (target && !target.markdown && target.blockType !== 'image') confirmDeletion(dp, uid, target, true)
}

defineExpose({ deleteEmptyRow, mergeRow, pasteLines })

type Choice = { label: string; action: () => void; danger?: boolean }
function ask(title: string, detail: string, choices: Choice[], onCancel?: () => void) {
  confirmation?.close()
  const modal = new Modal(host.app)
  confirmation = modal
  modal.titleEl.textContent = title
  const body = modal.contentEl
  const message = body.ownerDocument.createElement('p')
  message.style.whiteSpace = 'pre-wrap'
  message.textContent = detail
  const buttons = body.ownerDocument.createElement('div')
  buttons.className = 'modal-button-container'
  const cancel = body.ownerDocument.createElement('button')
  cancel.textContent = '取消'
  cancel.onclick = () => modal.close()
  buttons.append(cancel)
  let accepted = false
  for (const choice of choices) {
    const button = body.ownerDocument.createElement('button')
    button.textContent = choice.label
    button.className = choice.danger ? 'mod-warning' : 'mod-cta'
    button.onclick = () => {
      if (confirmation !== modal || disposed) return
      accepted = true
      modal.close()
      choice.action()
    }
    buttons.append(button)
  }
  body.append(message, buttons)
  modal.onClose = () => {
    if (confirmation === modal) confirmation = null
    if (!accepted && !disposed) onCancel?.()
  }
  modal.open()
  cancel.focus()
}

function referenceSites(dp: string, nodes: LoreNode[], deleting = false) {
  const ids = new Set(nodes.flatMap(n => n.blockId ? [n.blockId] : []))
  if (!ids.size) return []
  const removed = new Set(deleting ? nodes.map(n => n.uid) : [])
  const refs = store.blockReferences(dp, ids).filter(ref => ref.path !== dp || !removed.has(ref.uid))
  const other = vaultCitations(host.cache, dp, new Set(Object.keys(store.state.docsByPath)))
  for (const id of ids) {
    for (const hit of other.get(id) ?? []) refs.push({ path: hit.path, line: hit.line, uid: '', raw: hit.text })
  }
  return refs
}

function pasteLines(dp: string, uid: string, text: string, field: HTMLElement) {
  const target = store.getNode(dp, uid)
  const original = field.innerHTML
  const selection = field.ownerDocument.getSelection()
  const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null
  const valid = () => !disposed && field.isConnected && store.state.activeDocPath === dp &&
    store.getNode(dp, uid) === target && field.innerHTML === original
  const pasteNodes = () => {
    if (!valid()) return showLoreHint(changed)
    const ids = store.pastePlainText(dp, uid, 'after', text)
    if (!ids.length) return showLoreHint('此处无法粘贴多行内容')
    void revealAndFocusLoreRow(ids[0], 'end')
  }
  if (!range || range.collapsed || !field.contains(range.commonAncestorContainer)) return pasteNodes()
  const restore = () => {
    if (!valid() || !field.contains(range.commonAncestorContainer)) return false
    field.focus({ preventScroll: true })
    selection?.removeAllRanges()
    selection?.addRange(range)
    return true
  }
  ask('粘贴多行文字', '替换时保留当前节点和换行。粘贴为多个节点会保留原文，并在下方添加节点。', [
    { label: '粘贴为多个节点', action: pasteNodes },
    { label: '替换所选文字', action: () => {
      if (!restore() || !insertTextIntoEditor(field, text.replace(/\r\n?/g, '\n'))) return showLoreHint(changed)
      flushLoreEditor(dp, uid, { group: null })
      refreshLoreEditorState()
    } },
  ], restore)
}

function locations(refs: ReturnType<typeof referenceSites>) {
  return refs.map(ref => ref.path + (ref.line >= 0 ? ' · 第 ' + (ref.line + 1) + ' 行' : ' · ' + ref.raw)).join('\n')
}

function mergeRow(dp: string, uid: string, offset: number) {
  const index = store.state.indexes[dp]
  const source = index?.byId.get(uid)
  const prev = index && loreSibling(index, uid, -1)
  if (!source || !prev || [source, prev].some(n => n.blockType === 'heading' || n.blockType === 'image')) {
    return showLoreHint('标题或图片节点不可合并')
  }
  const revision = store.menuHistory(dp).revision
  const refs = referenceSites(dp, [source])
  const children = index.children.get(uid)?.length ?? 0
  const conflict = !!prev.blockId && !!source.blockId
  const blocked = conflict && refs.some(ref => ref.path !== dp)
  const cancel = () => { void revealAndFocusLoreRow(uid, 'start') }
  const commit = () => {
    if (store.state.activeDocPath !== dp || !flushAllLoreEditors() || store.menuHistory(dp).revision !== revision ||
        store.getNode(dp, uid) !== source || store.getNode(dp, prev.uid) !== prev ||
        JSON.stringify(referenceSites(dp, [source])) !== JSON.stringify(refs)) return showLoreHint(changed)
    if (store.state.conflict || store.state.saveError) return showLoreHint('请先处理保存冲突或错误')
    if (!store.mergeNodes(dp, uid, prev.uid, prev.markdown + source.markdown, refs.length > 0)) {
      return showLoreHint('无法合并，请检查节点层级和引用')
    }
    void revealAndFocusLoreRow(prev.uid, offset)
  }
  if (!refs.length && !children) return commit()
  const info = []
  if (children) info.push('保留 ' + children + ' 个直接子节点，依次接在上一节点原有的子节点之后。')
  if (refs.length) info.push('有 ' + refs.length + ' 处块引用。' + (blocked
    ? '两个节点各有块 ID，其他笔记仍引用当前节点。请先调整这些链接，再合并。'
    : conflict ? '合并时会将本文中的链接指向上一节点，保留别名。' : '合并后沿用当前块 ID。') + '\n' + locations(refs))
  ask(blocked ? '暂时无法合并' : '合并到「' + (prev.text || '空节点').slice(0, 36) + '」？',
    info.join('\n'), blocked ? [] : [{ label: conflict && refs.length ? '迁移引用并合并' : '保留层级并合并', action: commit }], cancel)
}

function confirmDeletion(dp: string, uid: string, target: LoreNode, keyboard = false) {
  function attempt(confirmed?: string) {
    if (disposed || loreEditorState.composing || !flushAllLoreEditors()) return
    const idx = store.state.indexes[dp]
    if (!idx || idx.byId.get(uid) !== target) return showLoreHint(changed)
    if (keyboard && (target.markdown || store.state.activeDocPath !== dp)) return
    const impact = deletionImpact(idx, uid, store.state.meta.relations)
    if (!impact) return
    const name = (target.text || '未命名节点').slice(0, 38)
    const refs = referenceSites(dp, subtreeNodes(idx, uid), true)
    const signature = JSON.stringify([impact.signature, refs])
    if ((impact.needsConfirmation || refs.length || confirmed) && confirmed !== signature) {
      const message: string[] = []
      if (impact.descendants) message.push('同时删除 ' + impact.descendants + ' 个下级节点')
      if (impact.annotations) message.push('删除 ' + impact.annotations + ' 条批注')
      if (impact.relations) message.push('移除 ' + impact.relations + ' 条关联关系')
      if (!message.length) message.push('删除此节点')
      let detail = (confirmed ? '影响范围已改变，请重新确认。' : '') + '将' + message.join('，') + '。删除后可撤销。'
      if (refs.length) detail += '\n以下 ' + refs.length + ' 处引用将失去目标，原有链接不会自动改写。\n' + locations(refs)
      ask('删除「' + name + '」？', detail, [{ label: '确认删除', danger: true, action: () => attempt(signature) }],
        keyboard ? () => { void revealAndFocusLoreRow(uid, 'start') } : undefined)
      return
    }
    if (store.state.conflict || store.state.saveError) return showLoreHint('请先处理保存冲突或错误')
    const previous = keyboard ? loreSibling(idx, uid, -1)?.uid ?? target.parentId : null
    const focus = keyboard ? previous ?? loreSibling(idx, uid, 1)?.uid : null
    const outline = keyboard ? findLoreEditor(dp, uid)?.closest<HTMLElement>('.rl-write') : null
    if (!store.deleteNode(dp, uid)) return showLoreHint('删除节点失败')
    if (focus && idx.byId.get(focus)?.blockType !== 'image') void revealAndFocusLoreRow(focus, previous ? 'end' : 'start')
    else if (outline) void nextTick(() => outline.focus({ preventScroll: true }))
    clearTimeout(toastTimer)
    undoTicket.value = { dp, revision: store.menuHistory(dp).revision, name }
    toastTimer = setTimeout(() => { undoTicket.value = null }, 6500)
  }
  attempt()
}

onBeforeUnmount(() => {
  disposed = true
  clearTimeout(toastTimer)
  confirmation?.close()
  closeMenu()
})

/* ------------------------------ 命令与分组 ------------------------------ */

function command(id: string, label: string, icon: string, run: () => unknown, hint?: string): MenuItem {
  return { id, label, icon, run, hint }
}
function section(id: string, label: string, icon: string, children: MenuItem[]): MenuItem {
  return { id, label, icon, children }
}
function groups(...sets: MenuItem[][]) {
  return sets.filter(set => set.length).flatMap((set, i) => set.map((item, j) =>
    i && j === 0 ? { ...item, separator: true } : item))
}
function palette(kind: 'color' | 'background', label: string, values: readonly string[]): MenuItem {
  const colors = values.map(value => ({
    ...command(kind + value, label + ' ' + value, '', () => formatAction({ kind, value })), color: value,
  }))
  return { id: kind, label, icon: '', colors: [
    ...colors, command(kind + '-reset', '恢复默认' + label, 'ban',
      () => formatAction({ kind: kind === 'color' ? 'clear-color' : 'clear-background' })),
  ] }
}
const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'
const formats = section('format', '文字格式', 'type', groups([
  command('bold', '加粗', 'bold', () => formatAction({ kind: 'format', command: 'bold' }), mod + 'B'),
  command('italic', '斜体', 'italic', () => formatAction({ kind: 'format', command: 'italic' }), mod + 'I'),
  command('underline', '下划线', 'underline', () => formatAction({ kind: 'format', command: 'underline' }), mod + 'U'),
  command('strike', '删除线', 'strikethrough', () => formatAction({ kind: 'format', command: 'strike' })),
], [
  palette('color', '文字颜色', EDITOR_TEXT_COLORS),
  palette('background', '底色', EDITOR_HIGHLIGHT_COLORS),
], [command('clear-format', '清除格式', 'remove-formatting', () => formatAction({ kind: 'clear-format' }))]))

const label = computed(() => link.value ? '双链操作' : hasTextSelection.value ? '文字操作' : nodeUid.value ? '节点操作' : '设定集操作')
const items = computed<MenuItem[]>(() => {
  const dp = docPath.value, uid = nodeUid.value
  if (!menu.value || !dp) return []
  const nav = anchor.value === 'nav'
  const card = anchor.value === 'map-card'
  const hist = store.menuHistory(dp)
  const local = store.state.activeDocPath === dp
  const history: MenuItem[] = []
  if (hist.canUndo) history.push(command('undo', '撤销', 'undo-2', undoAction, local ? mod + 'Z' : undefined))
  if (hist.canRedo) history.push(command('redo', '重做', 'redo-2', redoAction, local ? mod + 'Y' : undefined))
  if (!uid) {
    const openDoc = command('open-doc', '打开设定集', 'book-open', () => { host.clearBranch(); store.selectDocument(dp); emit('navigate') })
    const collapsed = store.state.navFoldKeys.has(dp)
    const docActions = [command('root', '新建顶层节点', 'plus', addRootAction)]
    if (clipboard.value) docActions.push(command('paste-end', '粘贴到设定集末尾', 'clipboard-paste', pasteDocumentEndAction))
    return groups(nav ? [openDoc, command('nav-doc', collapsed ? '展开目录' : '收起目录',
      collapsed ? 'chevron-right' : 'chevron-down', () => store.toggleNavDocFold(dp))] : [],
      docActions, [command('collapse', '全部折叠', 'fold-vertical', foldAllAction),
        command('expand', '全部展开', 'unfold-vertical', unfoldAllAction)], history)
  }
  const n = node.value
  if (!n) return []
  const branch = host.branch.value
  const inBranch = branch?.path === dp && branch.uid === uid
  const enter = command('branch', inBranch ? '返回上一级分支' : '进入分支', inBranch ? 'arrow-left' : 'focus',
    () => {
      if (inBranch) host.leaveBranch()
      else host.enterBranch(dp, uid)
      if (nav) emit('navigate')
    })
  const primary: MenuItem[] = [enter]
  if (card && canEditNode.value) primary.unshift(command('edit', '编辑卡片', 'pencil', () => host.editMapNode?.(uid), 'F2'))
  if (nav) {
    if (hasChildren.value) primary.push(command('drill', '下钻到此条目', 'list-tree', () => store.setNavFocus(dp, uid)))
    const focus = store.state.navFocus
    if (focus) {
      const parent = store.getNode(focus.docPath, focus.uid)?.parentId
      if (parent) primary.push(command('nav-up', '返回上一级目录', 'corner-left-up', () => store.setNavFocus(focus.docPath, parent)))
      primary.push(command('nav-all', '返回完整目录', 'list', () => store.setNavFocus(focus.docPath, null)))
    }
  }
  if (canAddChild.value) primary.push(command('child', '新建子节点', 'corner-down-right', addChildAction))
  primary.push(command('sibling', '新建同级节点', 'plus', addSiblingAction))

  const text: MenuItem[] = []
  if (hasTextSelection.value || n.text.trim()) text.push(command('copy', hasTextSelection.value ? '复制选中文字' : '复制节点文本', 'copy', copyTextAction, hasTextSelection.value ? mod + 'C' : undefined))
  if (hasTextSelection.value) text.push(command('cut', '剪切', 'scissors', cutTextAction, mod + 'X'))
  text.push(command('paste', '粘贴为纯文本', 'clipboard', pastePlainAction, anchor.value === 'editor' ? mod + 'V' : undefined))
  if (hasTextSelection.value && savedRange?.card) return groups(text, [formats])

  const move: MenuItem[] = []
  if (canIndent.value) move.push(command('indent', '降级为子节点', 'indent-increase', indentAction, 'Tab'))
  if (canOutdent.value) move.push(command('outdent', '提升一级', 'indent-decrease', outdentAction, 'Shift+Tab'))
  if (canMoveUp.value) move.push(command('up', '上移', 'arrow-up', moveUpAction, 'Alt+↑'))
  if (canMoveDown.value) move.push(command('down', '下移', 'arrow-down', moveDownAction, 'Alt+↓'))
  const tree = [command('copy-tree', '复制整个分支', 'copy-plus', copySubtreeAction),
    command('cut-tree', '剪切整个分支', 'scissors', cutSubtreeAction)]
  if (clipboard.value) {
    tree.push(command('paste-sibling', '粘贴为同级节点', 'clipboard-paste', pasteSiblingAction))
    if (canAddChild.value) tree.push(command('paste-child', '粘贴为子节点', 'corner-down-right', pasteChildAction))
  }
  const structure = section('move', '移动与层级', 'list-tree', groups(move, tree))
  const source = section('source', '链接与源笔记', 'link', [
    ...(canEditNode.value ? [command('insert-link', '插入双链…', 'link-2', insertLinkAction)] : []),
    command('copy-node-link', n.blockId ? '复制节点链接' : '复制节点链接（生成块 ID）', 'copy', () => host.source('copy', dp, uid)),
    command('source-split', '在右侧打开源笔记', 'columns-2', () => host.source('split', dp, uid)),
  ])
  const tags = section('tags', '标签与关联', 'tag', [
    command('tag', '编辑标签…', 'tags', openTagPanelAction),
    command('relations', '设置关联关系…', 'network', openRelationPanelAction),
  ])
  const extra = [command('pin', '固定到检查器', 'pin', pinItem)]
  if (hasChildren.value) {
    const collapsed = nav ? menu.value.target.navFolded : inBranch ? host.branchCollapsed.value : folded.value
    const fold = command('fold', collapsed ? '展开子节点' : '折叠子节点',
      collapsed ? 'chevron-right' : 'chevron-down', () => nav ? store.toggleNavNodeFold(dp, uid) : host.toggleOutlineFold(dp, uid))
    if (nav || card) primary.splice(1, 0, fold)
    else extra.push(fold)
  }
  const more = section('more', '更多操作', 'ellipsis', groups(extra, nav || card ? text : [], history))
  const remove = command('delete', '删除节点', 'trash-2', deleteAction)
  const tools = canEditNode.value ? [formats, source] : [source]
  const manage = [structure, tags, more]
  const quick = section('node', '节点操作', 'layers', groups(primary, extra, history, [remove]))
  if (link.value) {
    const raw = link.value.raw
    const open = async (newLeaf: boolean) => {
      if (!await store.openLink(raw, dp, { newLeaf })) showLoreHint('未找到链接目标')
    }
    return groups([
      command('open-link', '打开链接', 'arrow-up-right', () => open(false)),
      command('new-tab', '在新标签页打开', 'external-link', () => open(true)),
      command('copy-link', '复制双链', 'copy', () => writeClipboardText(raw)),
      command('unlink', '移除链接，保留文字', 'unlink', removeContextLinkAction),
    ], [source, quick, tags])
  }
  if (hasTextSelection.value) return groups(text, tools, [quick, tags, structure])
  return groups(primary, nav || card ? [] : text, tools, manage, [remove])
})
</script>

<template>
  <MenuSurface v-if="menu && items.length" :key="serial" :x="menu.x" :y="menu.y" :label="label"
    :items="items" @execute="run" @close="closeMenu" />
  <Teleport to="body">
    <div v-if="undoTicket" class="rl-root rl-portal rl-delete-toast" role="status">
      <span>已删除「{{ undoTicket.name }}」</span>
      <button type="button" @click="undoDeletion">撤销</button>
    </div>
  </Teleport>
</template>

<style scoped>
.rl-delete-toast {
  position: fixed; bottom: max(52px, 7vh); left: 50%; transform: translateX(-50%);
  z-index: 1100; display: flex; align-items: center; gap: 16px; padding: 8px 10px 8px 15px;
  max-width: min(420px, 90vw); border-radius: var(--radius-m, 8px); box-shadow: var(--shadow-s, 0 4px 18px #0002);
  background: var(--background-primary); color: var(--text-normal); border: 1px solid var(--background-modifier-border);
  font: var(--font-ui-small, 13px)/1.5 var(--rl-font-ui);
}
.rl-delete-toast span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.rl-delete-toast button { padding: 3px 8px; height: auto; color: var(--text-accent); font: inherit; box-shadow: none; background: none; flex: none }
.rl-delete-toast button:hover { background: var(--background-modifier-hover) }
</style>
