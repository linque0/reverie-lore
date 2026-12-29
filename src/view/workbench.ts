import { FuzzySuggestModal, Menu, Notice, TFile, type App, type Editor, type HoverParent, type HoverPopover } from 'obsidian'
import { ref, shallowRef, type InjectionKey } from 'vue'
import type { LoreStore } from '../core/contracts'
import { lorePathIds } from '../core/tree'
import { parseWikilinks, sanitizeLinkAlias } from '../core/wikilinks'
import { flushAllLoreEditors } from './InlineRichText.vue'

export const WORKBENCH: InjectionKey<Workbench> = Symbol('reverie-lore.workbench')
export const HOVER_SOURCE = 'reverie-lore'
const TOOLBAR_KEY = 'reverie-lore:compact-toolbar'
const OUTLINE_LAYOUT_KEY = 'reverie-lore:outline-layout'
export type OutlineLayout = 'center' | 'left'

export interface Location { path: string; uid: string }
interface ReadingPoint {
  root: Location | null
  selected: string | null
  top: number
  caret: number | null
}

export interface Destination {
  path: string
  uid: string | null
  text: string
  needsId?: boolean
  identity?: object
}

export class LoreSwitcher extends FuzzySuggestModal<Destination> {
  private readonly items: Destination[] = []

  constructor(app: App, store: LoreStore, private readonly choose: (item: Destination) => void, inserting = false) {
    super(app)
    this.setPlaceholder(inserting ? '插入设定引用 · 可搜索条目或标签' : '跳转到设定集或条目，支持搜索标签…')
    for (const doc of store.state.docs) {
      const path = doc.docPath
      this.items.push({ path, uid: null, text: doc.title + '　·　' + path })
      for (const node of store.state.indexes[path]?.live ?? []) {
        if (!node.text && !node.tags.length && !node.annotation) continue
        const tags = node.tags.map(t => '#' + t).join(' ')
        this.items.push({
          path, uid: node.uid, identity: node, needsId: !node.blockId,
          text: [node.text, node.annotation, tags, doc.title, inserting && !node.blockId ? '将添加块 ID' : ''].filter(Boolean).join('　·　'),
        })
      }
    }
  }

  getItems() { return this.items }
  getItemText(item: Destination) { return item.text }
  onChooseItem(item: Destination) { this.choose(item) }
}

// 模态选择期间用户可能切换文件或继续编辑。只替换打开时的选区。
export function captureInsertion(editor: Editor, path: string, currentPath: () => string | undefined) {
  const from = editor.getCursor('from')
  const to = editor.getCursor('to')
  const alias = editor.getSelection()
  const before = editor.getValue()
  return {
    path, alias,
    check() {
      if (currentPath() !== path || editor.getValue() !== before) throw new Error('正文已改变，请重新选择插入位置')
    },
    insert(text: string) {
      this.check()
      editor.replaceRange(text, from, to)
      editor.setCursor(editor.offsetToPos(editor.posToOffset(from) + text.length))
      editor.focus()
    },
  }
}

export async function insertSettingLink(app: App, store: LoreStore, dest: Destination,
  target: ReturnType<typeof captureInsertion>) {
  target.check()
  const file = app.vault.getAbstractFileByPath(dest.path)
  const node = dest.uid ? store.getNode(dest.path, dest.uid) : null
  if (!(file instanceof TFile) || !store.state.docsByPath[dest.path] ||
      (dest.uid && (!node || (dest.identity && dest.identity !== node)))) throw new Error('设定已变更，请重新选择')
  if (store.state.conflict || store.state.saveError) throw new Error('请先处理设定保存冲突')
  if (node && !node.blockId && dest.path === target.path) {
    throw new Error('同篇笔记请先在工作台复制目标条目链接以生成块 ID，再插入引用')
  }
  const id = node ? node.blockId ?? await store.ensureBlockId(dest.path, node.uid) : null
  if (node && !id) throw new Error('生成块 ID 失败，正文未修改')
  const alias = sanitizeLinkAlias(target.alias || node?.text.slice(0, 48) || '')
  const text = app.fileManager.generateMarkdownLink(file, target.path, id ? '#^' + id : '', alias || undefined)
  target.insert(text)
}

export function jumpToSetting(store: LoreStore, { path, uid }: Destination): void {
  if (!store.state.docsByPath[path] || (uid && !store.getNode(path, uid))) {
    new Notice('该条目已变更，请重新查找')
    return
  }
  store.clearSearch()
  if (uid) store.selectNode(path, uid, { reveal: true })
  else store.selectDocument(path)
}

/** 每个叶子独立持有显示偏好，文档、导航和历史仍由同一 store 管理。 */
let workbenchId = 0
export class Workbench implements HoverParent {
  readonly id = ++workbenchId
  editMapNode: ((uid: string) => void) | null = null
  hoverPopover: HoverPopover | null = null
  readonly focused = ref(false)
  readonly branch = shallowRef<Location | null>(null)
  readonly branchCollapsed = ref(false)
  readonly pinned = shallowRef<Location | null>(null)
  readonly compact = ref(true)
  readonly outlineLayout = ref<OutlineLayout>('center')
  readonly overview = ref(false)
  readonly resume = shallowRef<ReadingPoint | null>(null)
  readonly carets = new Map<string, number>()
  readonly trail: ReadingPoint[] = []
  scrollTop = 0

  caretKey(path: string, uid: string) { return JSON.stringify([path, uid]) }

  enterBranch(path: string, uid: string) {
    if (!this.store.getNode(path, uid)) return
    const { activeUid, activeDocPath } = this.store.state
    if (activeDocPath !== path) this.clearBranch()
    if (this.branch.value?.uid === uid) return
    const selected = activeDocPath === path ? activeUid : null
    this.trail.push({
      root: this.branch.value, selected, top: activeDocPath === path ? this.scrollTop : 0,
      caret: selected ? this.carets.get(this.caretKey(path, selected)) ?? null : null,
    })
    this.resume.value = null
    this.branch.value = { path, uid }
    this.store.clearSearch()
    this.branchCollapsed.value = false
    this.store.selectNode(path, uid, { reveal: true, recordHistory: false })
  }

  clearBranch() {
    this.branch.value = null
    this.trail.length = 0
    this.resume.value = null
  }

  leaveBranch(all = false) {
    const current = this.branch.value
    if (!current) return
    const prev = all ? this.trail[0] : this.trail.pop()
    if (all) this.trail.length = 0
    this.store.clearSearch()
    this.branchCollapsed.value = false
    this.branch.value = prev?.root ?? null
    if (prev && this.store.state.activeDocPath === current.path) {
      const uid = prev.selected && this.store.getNode(current.path, prev.selected) ? prev.selected : null
      this.store.selectNode(current.path, uid, { reveal: false, recordHistory: false })
      this.resume.value = { ...prev, selected: uid }
    }
  }

  reconcileBranch() {
    const root = this.branch.value
    if (!root) return
    const { activeDocPath, activeUid, activeIndex } = this.store.state
    if (!activeIndex || activeDocPath !== root.path || !activeIndex.byId.has(root.uid) ||
        (activeUid && !lorePathIds(activeIndex, activeUid).includes(root.uid))) this.clearBranch()
  }

  // 分支根只在当前标签页临时展开，返回时沿用原文折叠记录。
  outlineFolds(path: string): ReadonlySet<string> {
    const folded = this.store.state.foldedByDoc[path] ?? this.store.state.foldedUids
    const root = this.branch.value
    if (!root || root.path !== path || folded.has(root.uid) === this.branchCollapsed.value) return folded
    const visible = new Set(folded)
    if (this.branchCollapsed.value) visible.add(root.uid)
    else visible.delete(root.uid)
    return visible
  }

  toggleOutlineFold(path: string, uid: string) {
    const root = this.branch.value
    if (root?.path === path && root.uid === uid) this.branchCollapsed.value = !this.branchCollapsed.value
    else this.store.toggleFold(path, uid)
  }

  append(path: string) {
    const branch = this.branch.value
    if (!branch || branch.path !== path) return this.store.addRoot(path)
    const id = this.store.addChild(path, branch.uid)
    if (id) this.branchCollapsed.value = false
    return id
  }

  constructor(
    readonly app: App,
    private readonly store: LoreStore,
    readonly newDocument: () => void,
    readonly quickSwitch: () => void,
  ) {
    this.compact.value = app.loadLocalStorage?.(TOOLBAR_KEY) !== false
    if (app.loadLocalStorage?.(OUTLINE_LAYOUT_KEY) === 'left') this.outlineLayout.value = 'left'
  }

  setOutlineLayout(layout: OutlineLayout) {
    if (this.outlineLayout.value === layout) return
    this.outlineLayout.value = layout
    this.app.saveLocalStorage?.(OUTLINE_LAYOUT_KEY, layout)
  }

  toggleOutlineLayout() {
    this.setOutlineLayout(this.outlineLayout.value === 'left' ? 'center' : 'left')
  }

  toggleToolbar() {
    this.compact.value = !this.compact.value
    this.app.saveLocalStorage?.(TOOLBAR_KEY, this.compact.value)
  }

  get cache() { return this.app.metadataCache }

  async openCitation(path: string, line: number) {
    const file = this.app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) { new Notice('引用来源已移动或删除'); return }
    try {
      await this.app.workspace.getLeaf('tab').openFile(file, { active: true, eState: { line } })
    } catch { new Notice('无法打开引用来源') }
  }

  toggleFocus() { this.focused.value = !this.focused.value }

  preview(event: MouseEvent) {
    const targetEl = (event.target as HTMLElement | null)?.closest<HTMLElement>('span.rl-link[data-rl-link]')
    if (!targetEl || (event.relatedTarget && event.relatedTarget instanceof Node && targetEl.contains(event.relatedTarget))) return
    const raw = targetEl.dataset.md ?? ''
    if (!raw.startsWith('[[')) return
    const link = parseWikilinks(raw)[0]
    const sourcePath = targetEl.closest<HTMLElement>('[data-doc-path]')?.dataset.docPath ?? this.store.state.activeDocPath
    if (!link || !sourcePath) return
    const linktext = link.linkpath + (link.subpath ? '#' + link.subpath : '')
    if (linktext) this.app.workspace.trigger('hover-link', {
      event, source: HOVER_SOURCE, hoverParent: this, targetEl, linktext, sourcePath,
    })
  }

  async source(action: 'tab' | 'split' | 'copy', path = this.store.state.activeDocPath, uid = this.store.state.activeUid) {
    const { state } = this.store
    if (!path) return
    try {
      if (state.conflict || !flushAllLoreEditors()) throw new Error('请先处理未保存的修改或文件冲突')
      const previous = uid ? this.store.getNode(path, uid) : null
      await this.store.save()
      if (state.conflict || state.saveError) throw new Error('笔记尚未成功保存')
      const file = this.app.vault.getAbstractFileByPath(path)
      const node = uid ? this.store.getNode(path, uid) : null
      if (!(file instanceof TFile) || (uid && (!node || node !== previous))) throw new Error('笔记或条目已变更，请重新选择')
      if (action === 'copy') {
        const id = node ? node.blockId ?? await this.store.ensureBlockId(path, node.uid) : null
        if (node && !id) throw new Error('无法为条目生成块引用')
        const link = this.app.fileManager.generateMarkdownLink(file, '', id ? '#^' + id : '',
          node ? sanitizeLinkAlias(node.text.slice(0, 48)) || undefined : undefined)
        await navigator.clipboard.writeText(link)
        new Notice(node ? '已复制条目链接' : '已复制笔记链接')
        return
      }
      const line = node?.source.lineStart ?? -1
      const leaf = action === 'split' ? this.app.workspace.getLeaf('split', 'vertical') : this.app.workspace.getLeaf('tab')
      await leaf.openFile(file, {
        active: true, eState: line >= 0 ? { line } : undefined,
      })
    } catch (error) {
      new Notice('操作失败 · ' + (error instanceof Error ? error.message : String(error)))
    }
  }

  addSourceItems(menu: Menu) {
    const { activeDocPath, activeNode } = this.store.state
    if (!activeDocPath) return
    menu.addItem(i => i.setTitle('在新标签页打开源笔记').setIcon('file-text').onClick(() => this.source('tab')))
    menu.addItem(i => i.setTitle('在右侧打开源笔记').setIcon('columns').onClick(() => this.source('split')))
    if (activeNode) {
      const label = activeNode.blockId ? '复制条目链接' : '复制条目链接（生成块 ID）'
      menu.addItem(i => i.setTitle(label).setIcon('link').onClick(() => this.source('copy', activeDocPath, activeNode.uid)))
    }
    menu.addItem(i => i.setTitle('复制笔记链接').setIcon('link-2').onClick(() => this.source('copy', activeDocPath, null)))
  }

  more(event: MouseEvent) {
    const menu = new Menu()
    this.addSourceItems(menu)
    menu.addSeparator()
    if (this.store.state.view === 'write') {
      const left = this.outlineLayout.value === 'left'
      menu.addItem(i => i.setTitle(left ? '切换为居中布局' : '切换为靠左布局')
        .setIcon(left ? 'align-center' : 'align-left').onClick(() => this.toggleOutlineLayout()))
    }
    menu.addItem(i => i.setTitle(this.compact.value ? '使用完整工具栏' : '使用精简工具栏')
      .setIcon('sliders-horizontal').onClick(() => this.toggleToolbar()))
    menu.addItem(i => i.setTitle('快速跳转').setIcon('search').onClick(this.quickSwitch))
    menu.addItem(i => i.setTitle('新建设定集').setIcon('file-plus').onClick(this.newDocument))
    menu.addItem(i => i.setTitle('重新载入设定').setIcon('refresh-cw').onClick(() => this.store.reload()))
    menu.addItem(i => i.setTitle('插件设置').setIcon('settings').onClick(() => {
      const { setting } = this.app as App & { setting?: { open(): void; openTabById(id: string): void } }
      if (!setting?.openTabById) { new Notice('请在 Obsidian 设置中选择「空想书典 · 设定」'); return }
      setting.open()
      setting.openTabById('reverie-lore')
    }))
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    menu.showAtPosition({ x: rect.left, y: rect.bottom })
  }
}
