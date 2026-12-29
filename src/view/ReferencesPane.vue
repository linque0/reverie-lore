<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 链接与引用面板（stacked 表示停靠在底部，移植自桌面端 `src/components/skins/latent/lore/LoreReferences.vue`）。
 *
 * 三标签（`state.ui.referenceTab`）：反向链接 / 本页目录 / 关系。
 * - 反向链接：直接读 store 的 `activeBacklinks`（由 `buildBacklinkIndex` 按节点级块 ID 扫描 `[[...#^id]]` 得到；
 *   当前节点无块 ID 时 store 回退为当前设定集的页链反向链接）。每条展示来源路径 + 摘录，并汇总「N 处引用 · M 个来源」；
 *   点击来源 → `openPeek({ kind:'local-node', docPath: sourceDocPath, uid: sourceUid })` 打开侧边 Peek。
 *   下方「出链」读 `activeOutgoingLinks`（`scanNodeLinks`），点击同样打开 Peek（笔记 → note Peek）；未解析的链接标灰，
 *   点击走 `openLink` 再尝试解析一次。
 * - 本页目录：`activeDoc` 中「文档根 / 标题行」节点；点击 → 展开祖先并 `selectNode(..., { reveal: true })` 定位。
 * - 关系：`activeRelations`（出向在前、入向在后）；点击行跳转（节点 → `selectNode`；设定集 → 首个根条目；笔记 → `openNote`）；
 *   「＋ 建立关系」→ `openRelationPanel`。
 * 标签切换 → `setReferenceTab`；关闭 → `setLinksOpen(false)`。
 */
import { vaultCitations } from './common/vault-links'
import { WORKBENCH } from './workbench'
import { computed, defineComponent, h, inject, onBeforeUnmount, ref, watch } from 'vue'
import type {
  LoreBacklink,
  LoreOutgoingLink,
  LoreReferenceTab,
  LoreRelationView,
} from '../core/types'
import { lorePath } from '../core/tree'
import { useLoreStore } from './lore-context'
import Inspector from './Inspector.vue'
import RelationRows from './RelationRows.vue'

/**
 * 本地内联图标（24 viewBox / 1.5px 描边 / 继承 currentColor；与桌面端 `OIcon.vue` 同路径）。
 * 本组件只用到 link / close / file-text / caret-right；组件自包含，不依赖外部图标文件。
 */
const ICON_PATHS: Record<string, string> = {
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7"/>',
  close: '<path d="M6 6l12 12"/><path d="M18 6L6 18"/>',
  'file-text':
    '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/>',
  'caret-right': '<path d="M9 6l6 6-6 6"/>',
}

const OIcon = defineComponent({
  name: 'RlOIcon',
  props: {
    name: { type: String, required: true },
    size: { type: Number, default: 14 },
  },
  setup(props) {
    return () =>
      h('svg', {
        class: 'rl-oicon',
        width: props.size,
        height: props.size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 1.5,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
        style: 'flex:none;vertical-align:-0.18em',
        innerHTML: ICON_PATHS[props.name] || '',
      })
  },
})

defineProps<{ stacked?: boolean }>()
const store = useLoreStore()

const host = inject(WORKBENCH)!
const pin = host.pinned
const targetPath = computed(() => pin.value?.path ?? store.state.activeDocPath)
const targetDoc = computed(() => targetPath.value ? store.state.docsByPath[targetPath.value] : null)
const current = computed(() => pin.value ? store.getNode(pin.value.path, pin.value.uid) : store.state.activeNode)
watch(current, n => { if (!n && pin.value) pin.value = null }, { immediate: true })
const pinnedLinks = computed(() => pin.value ? store.inspectLinks(pin.value.path, pin.value.uid) : null)
function togglePin() {
  if (pin.value) pin.value = null
  else if (current.value) pin.value = { path: current.value.docPath, uid: current.value.uid }
}

const revision = ref(0)
const cacheEvent = host.cache.on('resolved', () => { revision.value++ })
onBeforeUnmount(() => host.cache.offref(cacheEvent))
const citations = computed(() => {
  const path = targetPath.value
  if (!path) return null
  void revision.value
  return vaultCitations(host.cache, path, new Set(Object.keys(store.state.docsByPath)))
})
const externalSources = computed(() => citations.value?.get(current.value?.blockId ?? '') ?? [])
const totalLinks = computed(() => backlinks.value.length + externalSources.value.length)

type InspectorTab = LoreReferenceTab | 'overview'
const tab = computed<InspectorTab>(() => host.overview.value ? 'overview' : store.state.ui.referenceTab)
const backlinks = computed<LoreBacklink[]>(() => pinnedLinks.value?.backlinks ?? store.state.activeBacklinks)
const outgoing = computed<LoreOutgoingLink[]>(() => pinnedLinks.value?.outgoing ?? store.state.activeOutgoingLinks)
const relations = computed<LoreRelationView[]>(() => pinnedLinks.value?.relations ?? store.state.activeRelations)
const hoverRelationId = ref<string | null>(null)
const actionError = ref('')

/** 本页目录：文档根节点（parentId === null）与标题行（blockType === 'heading'），保持文档顺序。 */
const tocItems = computed(() => {
  const doc = targetDoc.value
  if (!doc) return []
  return doc.nodes
    .filter((n) => n.parentId === null || n.blockType === 'heading')
    .map((n) => ({
      uid: n.uid,
      text:
        String(n.text || n.markdown || '').trim() ||
        ((n.images?.length ?? 0) > 0 ? '（图片）' : '（空节点）'),
      depth: Math.min(n.depth, 5),
      isHeading: n.blockType === 'heading',
    }))
})

const tabs = computed(() => [
  { id: 'overview' as const, label: '概览', count: null },
  { id: 'backlinks' as LoreReferenceTab, label: '引用', count: totalLinks.value },
  { id: 'toc' as LoreReferenceTab, label: '目录', count: tocItems.value.length },
  { id: 'relations' as LoreReferenceTab, label: '关系', count: relations.value.length },
])

const backlinkTargetTitle = computed(() => {
  const n = current.value
  const d = targetDoc.value
  return String(n?.blockId ? n.text : d?.title || '').trim() || '当前设定集'
})

const backlinkSourceCount = computed(() => new Set([...backlinks.value.map(b => b.sourceDocPath), ...externalSources.value.map(b => b.path)]).size)

function switchTab(next: InspectorTab): void {
  host.overview.value = next === 'overview'
  if (next !== 'overview') store.setReferenceTab(next)
}

function close(): void {
  store.setLinksOpen(false)
}

/** 点击位置 → Peek 坐标（视口坐标；键盘触发时回退到面板右侧中部）。 */
function peekPoint(e: MouseEvent): { x: number; y: number } {
  const hasPoint = Boolean(e && (e.clientX || e.clientY))
  if (hasPoint) return { x: e.clientX + 8, y: e.clientY + 8 }
  return { x: Math.max(8, Math.round(window.innerWidth * 0.62)), y: Math.max(8, Math.round(window.innerHeight / 4)) }
}

function shortPath(path: string): string {
  return String(path || '').replace(/\.md$/i, '') || '（未知来源）'
}

function backlinkKey(bl: LoreBacklink, i: number): string {
  return `${bl.sourceDocPath}#${bl.sourceUid}#${i}`
}

/** 点击反向链接来源 → 打开 Peek 预览来源节点（「进入目标」在 Peek 中定位到来源）。 */
function openBacklinkPeek(bl: LoreBacklink, e: MouseEvent): void {
  const p = peekPoint(e)
  store.openPeek({ kind: 'local-node', docPath: bl.sourceDocPath, uid: bl.sourceUid }, p.x, p.y)
}

/** 出链展示名：别名优先，其次链接路径 / 块 ID / 原始写法。 */
function outgoingTitle(link: LoreOutgoingLink): string {
  const alias = (link.alias || '').trim()
  if (alias) return alias
  if (link.linkpath) {
    const base = link.linkpath.split('/').pop() || link.linkpath
    return base.replace(/\.md$/i, '') || base
  }
  if (link.blockId) return `^${link.blockId}`
  if (link.subpath) return link.subpath
  return link.raw
}

function outgoingTitleAttr(link: LoreOutgoingLink): string {
  const kind =
    link.kind === 'block'
      ? '块引用'
      : link.kind === 'heading'
        ? '标题链接'
        : link.kind === 'note'
          ? '笔记链接'
          : '未解析'
  const target = link.targetDocPath || link.linkpath || link.raw
  return `${kind} · ${target}${link.resolved ? '' : '（未解析）'}`
}

/** 点击出链 → 打开 Peek（设定节点 / 设定集 / 普通笔记）；未解析时再尝试 `openLink`。 */
function openOutgoingPeek(link: LoreOutgoingLink, e: MouseEvent): void {
  const sourceDocPath = targetPath.value
  if (!sourceDocPath) return
  if (e.ctrlKey || e.metaKey) {
    void store.openLink(link.raw, sourceDocPath, { newLeaf: true })
    return
  }
  const p = peekPoint(e)
  if (!link.resolved || !link.targetDocPath) {
    void store.openLink(link.raw, sourceDocPath)
    return
  }
  const targetDoc = link.targetDocPath
  if (link.kind === 'block') {
    if (link.targetUid) {
      store.openPeek({ kind: 'local-node', docPath: targetDoc, uid: link.targetUid }, p.x, p.y)
      return
    }
    if (link.blockId) {
      store.openPeek({ kind: 'node', docPath: targetDoc, blockId: link.blockId }, p.x, p.y)
      return
    }
  }
  if (store.state.docsByPath[targetDoc]) {
    store.openPeek({ kind: 'set', docPath: targetDoc }, p.x, p.y)
    return
  }
  store.openPeek({ kind: 'note', path: targetDoc }, p.x, p.y)
}

/** 本页目录点击定位：展开目标祖先、请求滚动/闪烁。 */
function locateNode(uid: string): void {
  const dp = targetPath.value
  if (!dp) return
  const idx = store.state.indexes[dp]
  const folded = store.state.foldedByDoc[dp]
  if (idx && folded) {
    for (const anc of lorePath(idx, uid).slice(0, -1)) {
      if (folded.has(anc.uid)) store.setFold(dp, anc.uid, false)
    }
  }
  store.selectNode(dp, uid, { reveal: true })
}

/** 点击关系行：与其它视图同一口径的跳转。 */
function pickRelation(view: LoreRelationView | null): void {
  if (!view) return
  if (!view.resolved) {
    actionError.value = '该关系的目标已失效，可以在关系面板中删除它'
    return
  }
  actionError.value = ''
  if (view.target) {
    store.selectNode(view.target.docPath, view.target.uid)
    return
  }
  if (view.other.kind === 'set') {
    const targetIndex = store.state.indexes[view.other.docPath]
    const first = targetIndex?.roots[0] ?? null
    if (first) store.selectNode(view.other.docPath, first.uid)
    else store.selectDocument(view.other.docPath)
    return
  }
  if (view.other.kind === 'note') {
    void store.openNote(view.other.path)
  }
}

function onHoverRelation(view: LoreRelationView | null): void {
  hoverRelationId.value = view ? view.relation.id : null
}

/** 打开关系面板：来源固定为当前活动节点。 */
function openRelations(e?: MouseEvent): void {
  const dp = targetPath.value
  const n = current.value
  if (!dp || !n) return
  const hasPoint = Boolean(e && (e.clientX || e.clientY))
  const x = hasPoint && e ? e.clientX + 8 : Math.max(8, Math.round(window.innerWidth * 0.58))
  const y = hasPoint && e ? e.clientY + 8 : Math.max(8, Math.round(window.innerHeight / 4))
  store.openRelationPanel({ docPath: dp, uid: n.uid }, x, y)
}
</script>

<template>
  <aside v-if="store.state.ui.linksOpen" class="rl-refs" :class="{ 'is-stacked': stacked }" v-label="'链接与引用'">
    <header class="rl-refs__head">
      <span class="rl-refs__title">
        <OIcon name="link" :size="14" />
        <span>{{ pin ? '已固定条目' : '条目检查器' }}</span>
      </span>
      <button type="button" class="rl-refs-pin" :disabled="!current" :aria-pressed="!!pin"
        v-label="pin ? '取消固定条目' : '固定当前条目'" @click="togglePin">{{ pin ? '取消固定' : '固定' }}</button>
      <button
        type="button"
        class="rl-icon-btn"
        v-label="'关闭链接与引用'"
        @click="close"
      >
        <OIcon name="close" :size="14" />
      </button>
    </header>

    <nav class="rl-refs__tabs" v-label="'引用面板'">
      <button
        v-for="t in tabs"
        :key="t.id"
        type="button"
        class="rl-refs__tab"
        :class="{ 'is-active': tab === t.id }"
        :aria-pressed="tab === t.id"
        @click="switchTab(t.id)"
      >
        <span>{{ t.label }}</span>
        <small v-if="t.count">{{ t.count }}</small>
      </button>
    </nav>

    <Inspector v-if="tab === 'overview' && current" :key="current.docPath + '#' + current.uid"
      :target="current" :target-relations="relations" embedded @collapse="close" />
    <div v-else class="rl-refs__scroll" :key="tab">
      <div v-if="current" class="rl-refs-context">
        <strong :aria-description="current.text">{{ current.text || '未命名节点' }}</strong>
        <div v-if="current.tags.length" class="rl-refs-tags">
          <button v-for="tag in current.tags" :key="tag" type="button"
            :aria-description="'筛选标签 ' + tag" @click="store.setSearchQuery(store.state.searchQuery === '#' + tag ? '' : '#' + tag)">#{{ tag }}</button>
        </div>
      </div>
      <!-- 反向链接 -->
      <p v-if="tab === 'overview'" class="rl-refs__empty">选择一个条目查看概览</p>
      <template v-else-if="tab === 'backlinks'">
        <p class="rl-refs__caption">
          <span class="rl-refs__caption-text">引用「{{ backlinkTargetTitle.slice(0, 20) }}」</span>
          <span v-if="totalLinks" class="rl-refs__stat">
            {{ totalLinks }} 处 · {{ backlinkSourceCount }} 个来源
          </span>
        </p>

        <button
          v-for="(bl, i) in backlinks"
          :key="backlinkKey(bl, i)"
          type="button"
          class="rl-refs__backlink"
          :data-source="`${bl.kind}:${bl.sourceDocPath}#${bl.sourceUid}`"
          :aria-description="`${bl.sourceDocPath} · ${bl.sourceText || bl.excerpt}`"
          @click="openBacklinkPeek(bl, $event)"
        >
          <span class="rl-refs__backlink-path">
            <OIcon name="file-text" :size="11" />
            <span class="rl-refs__backlink-path-text">{{ shortPath(bl.sourceDocPath) }}</span>
          </span>
          <span class="rl-refs__backlink-text">{{ bl.excerpt || bl.sourceText || '（无摘录）' }}</span>
        </button>
        <button v-for="(hit,i) in externalSources" :key="hit.path + ':' + i" type="button"
          class="rl-refs__backlink" :aria-description="hit.path + ' · 在新标签页打开来源'"
          @click="host.openCitation(hit.path, hit.line)">
          <span class="rl-refs__backlink-path">
            <OIcon name="file-text" :size="12" />
            <span class="rl-refs__backlink-path-text">{{ shortPath(hit.path) }}</span>
          </span>
          <span class="rl-refs__backlink-text">第 {{ hit.line + 1 }} 行 · {{ hit.text }}</span>
        </button>
        <p v-if="!totalLinks" class="rl-refs__empty">
          还没有内容链接到这里。<br />在其他节点输入 [[ 即可建立引用。
        </p>

        <h3 class="rl-refs__subhead">
          <span>出链</span>
          <small>{{ outgoing.length }}</small>
        </h3>
        <button
          v-for="(link, i) in outgoing"
          :key="`${link.raw}:${i}`"
          type="button"
          class="rl-refs__outgoing"
          :class="{ 'is-unresolved': !link.resolved }"
          :aria-description="outgoingTitleAttr(link)"
          @click="openOutgoingPeek(link, $event)"
        >
          <OIcon name="link" :size="12" />
          <span class="rl-refs__outgoing-name">{{ outgoingTitle(link) }}</span>
          <span v-if="!link.resolved" class="rl-refs__stale">未解析</span>
          <OIcon name="caret-right" :size="11" class="rl-refs__outgoing-go" />
        </button>
        <p v-if="!outgoing.length" class="rl-refs__empty rl-refs__empty--inline">当前条目没有出链</p>
      </template>

      <!-- 本页目录 -->
      <template v-else-if="tab === 'toc'">
        <p class="rl-refs__caption">
          <span class="rl-refs__caption-text">本页目录</span>
          <span class="rl-refs__stat">{{ tocItems.length }} 项</span>
        </p>
        <button
          v-for="item in tocItems"
          :key="item.uid"
          type="button"
          class="rl-refs__toc-item"
          :class="{ 'is-active': current?.uid === item.uid, 'is-heading': item.isHeading }"
          :style="{ paddingLeft: 10 + item.depth * 12 + 'px' }"
          :aria-description="item.text"
          @click="locateNode(item.uid)"
        >
          <OIcon name="caret-right" :size="11" class="rl-refs__toc-caret" />
          <span class="rl-refs__toc-text">{{ item.text }}</span>
        </button>
        <p v-if="!tocItems.length" class="rl-refs__empty">当前设定集没有条目</p>
      </template>

      <!-- 关系 -->
      <template v-else>
        <p class="rl-refs__caption">
          <span class="rl-refs__caption-text">手动建立的设定关系</span>
          <span class="rl-refs__stat">{{ relations.length }} 条</span>
        </p>
        <p v-if="actionError" class="rl-refs__error" role="alert">{{ actionError }}</p>
        <RelationRows
          v-if="relations.length"
          :items="relations"
          :hover-id="hoverRelationId"
          @pick="pickRelation"
          @hover="onHoverRelation"
        />
        <p v-else class="rl-refs__empty">还没有设定关系</p>
        <div class="rl-refs__actions">
          <button
            type="button"
            class="rl-btn rl-btn--primary"
            :disabled="!current"
            aria-description="为当前条目建立关联关系"
            @click="openRelations"
          >
            ＋ 建立关系
          </button>
        </div>
      </template>
    </div>
  </aside>
</template>

<style scoped>
.rl-refs {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  color: var(--rl-text);
  background: var(--rl-bg);
  border-left: 1px solid var(--rl-border);
}

.rl-refs-pin {
  margin-left: auto; background: transparent; color: var(--rl-ink-muted);
  height: 26px; padding: 0 6px; font-size: var(--rl-fs-xs); border: 0;
}
.rl-refs-pin[aria-pressed=true], .rl-refs-pin:hover { color: var(--text-accent); background: var(--rl-accent-soft) }
.rl-refs .rl-refs__tab { padding-inline: 2px; gap: 2px; white-space: nowrap }
.rl-refs.is-stacked > :deep(.rl-inspector) { grid-area: 2 / 1 / 3 / -1 }
.rl-refs.is-stacked {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-rows: auto minmax(0, 1fr);
  border-left: none;
}
.rl-refs.is-stacked .rl-refs__head { grid-area: 1 / 2; padding: 2px 6px; background: var(--rl-bg) }
.rl-refs.is-stacked .rl-refs__title { display: none }
.rl-refs.is-stacked .rl-refs__tabs { grid-area: 1 / 1; padding: 2px 4px 0 }
.rl-refs.is-stacked .rl-refs__scroll { grid-area: 2 / 1 / 3 / -1; padding-top: 6px }
.rl-refs.is-stacked .rl-refs-context { display: flex; align-items: baseline; gap: 8px; margin-bottom: 4px }
.rl-refs.is-stacked .rl-refs-context strong { flex: 0 1 auto; max-width: 45%; font-size: var(--rl-fs-xs) }
.rl-refs.is-stacked .rl-refs-tags { margin: 0; max-height: none; flex: 1; overflow: visible }
.rl-refs-context { margin-bottom: 12px; min-width: 0 }
.rl-refs-context strong { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: var(--rl-fs-m) }
.rl-refs-tags { display: flex; flex-wrap: wrap; margin-top: 6px; gap: 2px 8px; max-height: 76px; overflow: auto }
.rl-refs-tags button { background: transparent; border: none; color: var(--text-accent); font: var(--rl-fs-xs)/1.7 var(--rl-font-ui); height: auto; padding: 1px; white-space: normal; overflow-wrap: anywhere }
.rl-refs-tags button:hover { text-decoration: underline }
.rl-refs button { box-shadow: none }
.rl-refs__head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--rl-border);
  background: var(--rl-bg-secondary);
}

.rl-refs__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--rl-text);
  font-size: 13px;
  font-weight: 600;
}

.rl-refs__tabs {
  flex: none;
  display: flex;
  align-items: stretch;
  gap: 2px;
  padding: 6px 8px 0;
  border-bottom: 1px solid var(--rl-border);
}

.rl-refs__tab {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  padding: 5px 4px 7px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--rl-text-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease;
}

.rl-refs__tab small {
  color: var(--rl-text-muted);
  font-size: 10px;
  font-weight: 400;
}

.rl-refs__tab:hover {
  color: var(--rl-text);
}

.rl-refs__tab.is-active {
  color: var(--rl-text);
  border-bottom-color: var(--rl-accent);
  font-weight: 600;
}

.rl-refs__tab.is-active small {
  color: var(--rl-text-muted);
}

.rl-refs__tab:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: -2px;
}

.rl-refs__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px 16px;
}

.rl-refs__caption {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin: 0 0 8px;
  color: var(--rl-text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.rl-refs__caption-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rl-refs__stat {
  flex: none;
  color: var(--rl-text-muted);
  white-space: nowrap;
}

.rl-refs__backlink {
  height: auto;
  align-items: stretch;
  white-space: normal;
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  margin-bottom: 6px;
  padding: 7px 8px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m, 8px);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.rl-refs__backlink:hover {
  border-color: var(--rl-border-strong);
  background: var(--rl-bg-hover);
}

.rl-refs__backlink:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: 1px;
}

.rl-refs__backlink-path {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  color: var(--rl-text-muted);
  font-size: var(--rl-fs-xs);
}

.rl-refs__backlink-path-text {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rl-refs__backlink-text {
  color: var(--rl-text);
  font-size: 12px;
  line-height: 1.65;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.rl-refs__subhead {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 16px 0 6px;
  padding-top: 12px;
  border-top: 1px solid var(--rl-border);
  color: var(--rl-text);
  font-size: 12px;
  font-weight: 600;
}

.rl-refs__subhead small {
  color: var(--rl-text-muted);
  font-size: 10.5px;
  font-weight: 400;
}

.rl-refs__outgoing,
.rl-refs__toc-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  padding: 5px 6px;
  border: none;
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text);
  font: inherit;
  font-size: 12px;
  line-height: 1.55;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.rl-refs__outgoing:hover,
.rl-refs__toc-item:hover {
  background: var(--rl-bg-hover);
}

.rl-refs__outgoing:focus-visible,
.rl-refs__toc-item:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: -1px;
}

.rl-refs__outgoing-name,
.rl-refs__toc-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rl-refs__outgoing.is-unresolved .rl-refs__outgoing-name {
  color: var(--rl-text-faint);
  text-decoration: line-through;
  text-decoration-style: dotted;
}

.rl-refs__stale {
  flex: none;
  padding: 0 4px;
  border: 1px solid var(--rl-border-strong);
  border-radius: var(--rl-radius-s, 4px);
  color: var(--rl-text-faint);
  font-size: 10px;
  line-height: 16px;
  white-space: nowrap;
}

.rl-refs__outgoing-go {
  flex: none;
  color: var(--rl-text-faint);
}

.rl-refs__toc-item.is-heading {
  font-weight: 600;
}

.rl-refs__toc-item.is-active {
  color: var(--rl-text);
  background: var(--rl-bg-active);
}

.rl-refs__toc-item.is-active .rl-refs__toc-caret {
  color: var(--rl-accent);
}

.rl-refs__toc-caret {
  flex: none;
  color: var(--rl-text-faint);
}

.rl-refs__empty {
  margin: 4px 0 0;
  padding: 10px 2px;
  color: var(--rl-text-muted);
  font-size: 12px;
  line-height: 1.7;
}

.rl-refs__empty--inline {
  padding: 4px 2px;
  font-size: 11.5px;
}

.rl-refs__error {
  margin: 0 0 6px;
  color: var(--text-error, var(--rl-text-muted));
  font-size: 11.5px;
  line-height: 1.5;
}

.rl-refs__actions {
  display: flex;
  justify-content: flex-start;
  margin-top: 10px;
}

.rl-icon-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text-muted);
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.rl-icon-btn:hover {
  color: var(--rl-text);
  background: var(--rl-bg-hover);
}

.rl-icon-btn:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: 1px;
}

.rl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text);
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.rl-btn:hover:not(:disabled) {
  background: var(--rl-bg-hover);
}

.rl-btn:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: 1px;
}

.rl-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.rl-btn--primary {
  border-color: color-mix(in srgb, var(--rl-accent) 62%, var(--rl-border));
  background: color-mix(in srgb, var(--rl-accent) 14%, transparent);
  font-weight: 600;
}

.rl-btn--primary:hover:not(:disabled) {
  border-color: var(--rl-accent);
  background: color-mix(in srgb, var(--rl-accent) 22%, transparent);
}
</style>
