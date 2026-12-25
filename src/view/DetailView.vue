<script setup lang="ts">
/**
 * 阅读视图 · 详情页（零 props 容器，移植自桌面端 `src/components/skins/latent/lore/LoreDetail.vue`）。
 *
 * 结构：返回 / 路径上下文 / 在条目中定位 / 查看导图 → 类型图标与权重徽章 / 大标题 / 可点击标签 /
 * 图片 / 直属叶子正文 / 关联关系列表 + 添加 / 子条目编号列表（含摘要）+ 添加子条目 → 底部编辑入口。
 * 数据全部来自 `useLoreStore()`（`activeDocPath / activeNode / activeIndex / activePath / activeRelations`），
 * 与节点大纲读取同一份索引与元数据，保证详情与大纲一致。
 *
 * 交互约定（docs/CONTRACTS.md ⑤ 5.1）：
 * -「在条目中定位」→ 展开目标祖先（`setFold(docPath, uid, false)`）、清理可能隐藏目标的搜索筛选、
 *   `selectNode(docPath, uid, { reveal: true, switchView: 'write' })`（store 递增 `revealTick`，大纲滚动并闪烁）；
 * -「查看导图」→ `setView('map')` + `selectNode(..., { reveal: true })`（MapView 监听 `revealTick` 聚焦当前节点）；
 * - 子条目 / 关系行点击 → `selectNode`（详情就地切换）或打开设定集 / 笔记；
 * - `Esc` → 返回（有历史走 `goBack()`，否则回到 `write`）；浮层打开时不抢占 Esc；输入控件聚焦时不触发。
 */
import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref } from 'vue'
import type { PropType } from 'vue'
import type { EntryWeight, LoreNode, LoreRelationView } from '../core/types'
import { loreChildren, lorePath } from '../core/tree'
import { kindOf } from '../core/kinds'
import { tagColor } from '../core/tags'
import { entryWeightMeta, tagWeightOf } from '../core/weights'
import { SUMMARY_TEXT_MAX_LENGTH } from '../core/constants'
import { escapeHtml } from '../core/inline-markdown'
import { useLoreStore } from './lore-context'
import { handleLoreHtmlClick } from './common/link-click'
import RelationRows from './RelationRows.vue'

/**
 * 本地内联图标（24 viewBox / 1.5px 描边 / 继承 currentColor；与桌面端 `OIcon.vue` 同路径）。
 * 覆盖详情页操作按钮 + `core/kinds.ts::KINDS` 全部类型图标（kindOf(node).icon）；组件自包含，不依赖外部图标文件。
 */
const ICON_PATHS: Record<string, string> = {
  back: '<path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  edit: '<path d="M17 3l4 4L7 21H3v-4z"/><path d="M14 6l4 4"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7"/>',
  container: '<path d="M4 8h16v12H4z"/><path d="M4 8l2-4h12l2 4"/><path d="M10 12h4"/>',
  'caret-right': '<path d="M9 6l6 6-6 6"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h13l-3 4 3 4H5"/>',
  anchor: '<circle cx="12" cy="5" r="3"/><path d="M12 8v13"/><path d="M5 12H3a9 9 0 0 0 18 0h-2"/>',
  diamond: '<path d="M12 3l8 9-8 9-8-9z"/>',
  sparkle: '<path d="M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z"/>',
  books:
    '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/>',
  history: '<path d="M3 11a9 9 0 1 1 2.6 7.4"/><path d="M3 4v7h7"/><path d="M12 7v5l3 2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z"/><circle cx="7.5" cy="7.5" r="1"/>',
  user: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20c1.2-4 3.6-5.8 7-5.8s5.8 1.8 7 5.8"/>',
  'map-pin':
    '<path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  landmark:
    '<path d="M3 21h18"/><path d="M5 21V11"/><path d="M9.6 21V11"/><path d="M14.4 21V11"/><path d="M19 21V11"/><path d="M12 3l9 5H3z"/>',
  megaphone: '<path d="M3 11v2a1 1 0 0 0 1 1h2l9 5V5L6 10H4a1 1 0 0 0-1 1z"/><path d="M18 9.5a4 4 0 0 1 0 5"/>',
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

/** 本地内联五档权重徽标（与桌面端 `LoreWeightIcon.vue` 逐路径一致；颜色走 `--lw-*` 变量）。 */
const WEIGHT_PATHS: Record<EntryWeight, string> = {
  core: '<path d="M8 .6V15.4M.6 8H15.4" stroke="var(--lw-cyan, #47D7E8)" stroke-width="1" opacity=".86"/><path d="M8 2.1L9.8 6.2L13.9 8L9.8 9.8L8 13.9L6.2 9.8L2.1 8L6.2 6.2Z" fill="var(--lw-core-fill, #04070D)" stroke="var(--lw-white, #EAF3FF)" stroke-width="1.15"/><path d="M8 5.4L10.6 8L8 10.6L5.4 8Z" stroke="var(--lw-cyan, #47D7E8)" stroke-width="1"/>',
  key: '<ellipse cx="8" cy="8" rx="6.8" ry="2.2" transform="rotate(-26 8 8)" stroke="var(--lw-cyan, #47D7E8)" stroke-width="1.15"/><circle cx="8" cy="8" r="3.8" fill="var(--lw-core-fill, #060E1C)" stroke="var(--lw-dim, rgba(159, 180, 204, 0.52))" stroke-width=".85"/><path d="M4.7 9.2A3.8 3.8 0 0 1 9.6 4.4A3.1 3.1 0 0 0 4.7 9.2Z" fill="var(--lw-white, #EAF3FF)"/><circle cx="13.2" cy="5.8" r="1.25" fill="var(--lw-white, #EAF3FF)"/>',
  standard:
    '<path d="M8 2.0V14.0L3.9 8Z" fill="var(--lw-white, #EAF3FF)"/><path d="M8 2.0L12.1 8L8 14.0Z" fill="var(--lw-cyan-soft, #5CE1F2)" opacity=".50"/><path d="M8 2.0L12.1 8L8 14.0L3.9 8Z" stroke="var(--lw-white, #EAF3FF)" stroke-width=".95"/>',
  accent:
    '<path d="M8 1.9L9.8 8L8 14.1L6.2 8Z" transform="rotate(-28 8 8)" fill="var(--lw-violet, #8C7BFF)" fill-opacity=".42" stroke="var(--lw-moon, #96B6FF)" stroke-width=".95"/><path d="M8 1.9L9.8 8L8 14.1L6.2 8Z" transform="rotate(28 8 8)" fill="var(--lw-white, #EAF3FF)" fill-opacity=".55" stroke="var(--lw-white, #EAF3FF)" stroke-width=".95"/><path d="M8 6.1L9.9 8L8 9.9L6.1 8Z" fill="var(--lw-white, #FFFFFF)"/>',
  trivial:
    '<path d="M3.4 6.4A4.9 4.9 0 0 1 9.6 3.4" stroke="var(--lw-white, #EAF3FF)" stroke-width="1.25" stroke-linecap="round"/><path d="M12.6 9.6A4.9 4.9 0 0 1 6.4 12.6" stroke="var(--lw-cyan, #47D7E8)" stroke-width="1.25" stroke-linecap="round"/><circle cx="8" cy="8" r="1.8" fill="var(--lw-white, #FFFFFF)"/>',
}

const WeightIcon = defineComponent({
  name: 'RlWeightIcon',
  props: {
    weight: { type: String as PropType<EntryWeight>, required: true },
    size: { type: Number, default: 12 },
  },
  setup(props) {
    return () => {
      const id = entryWeightMeta(props.weight).id
      return h('svg', {
        class: `rl-weight-icon is-${id}`,
        width: props.size,
        height: props.size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        style: 'flex:none;vertical-align:-1.5px',
        innerHTML: WEIGHT_PATHS[id] || '',
      })
    }
  },
})

const store = useLoreStore()

const docPath = computed(() => store.state.activeDocPath)
const node = computed<LoreNode | null>(() => store.state.activeNode)
const index = computed(() => store.state.activeIndex)
const relations = computed<LoreRelationView[]>(() => store.state.activeRelations)
const hoverRelationId = ref<string | null>(null)
const actionError = ref('')

/** 条目展示标题：纯文本优先；图片节点「（图片）」；空节点「（空节点）」。 */
function titleOf(n: LoreNode | null | undefined): string {
  if (!n) return '（空节点）'
  const text = String(n.text || '').trim()
  if (text) return text
  return (n.images?.length ?? 0) > 0 ? '（图片）' : '（空节点）'
}

const nodeTitle = computed(() => titleOf(node.value))

/** 路径上下文：当前条目的祖先路径（不含自身）；顶层条目回落「世界设定」。 */
const parentPath = computed(() => {
  const path = store.state.activePath
  const text = path
    .slice(0, -1)
    .map((p) => titleOf(p))
    .join(' / ')
  return text || '世界设定'
})

/** 完整路径（tooltip 用）：祖先 + 自身。 */
const fullPath = computed(() => {
  const path = store.state.activePath
  const text = path.map((p) => titleOf(p)).join(' / ')
  return text || nodeTitle.value
})

const kind = computed(() => kindOf(node.value))
const weight = computed<EntryWeight>(() => {
  const n = node.value
  const dp = docPath.value
  return n && dp ? store.effectiveWeightOf(dp, n.uid) : 'standard'
})
const weightMeta = computed(() => entryWeightMeta(weight.value))

/** 直属子条目（按 sortOrder 排序，来自与大纲相同的索引）。 */
const children = computed<LoreNode[]>(() => {
  const idx = index.value
  const n = node.value
  return idx && n ? loreChildren(idx, n.uid) : []
})

/**
 * 图片：仅取当前节点 `node.html` 中已清洗的 `img.rl-image`（等价桌面端 `loreImageHtml(node.html)`）。
 * 来源为 store 用 `renderInlineMarkdown` 生成的已清洗 HTML，不拼接任何未清洗字符串。
 */
const imageHtml = computed(() => {
  const n = node.value
  if (!n || !(n.images?.length ?? 0)) return ''
  const html = n.html || ''
  if (!html.includes('rl-image')) return ''
  const box = document.createElement('div')
  box.innerHTML = html
  return Array.from(box.querySelectorAll('img.rl-image'))
    .map((img) => img.outerHTML)
    .join('')
})

/** 直属叶子正文：没有子节点、且有内容的直接子条目（与桌面端 `proseList` 同口径）。 */
const proseList = computed<Array<{ uid: string; html: string }>>(() => {
  const idx = index.value
  if (!idx) return []
  const out: Array<{ uid: string; html: string }> = []
  for (const child of children.value) {
    if ((idx.children.get(child.uid)?.length ?? 0) > 0) continue
    const html = child.html || (child.text ? escapeHtml(child.text) : '')
    if (!html) continue
    out.push({ uid: child.uid, html })
  }
  return out
})

/** 子条目编号列表 + 摘要（直接子条目的文字；无则从直属子条目文字拼出摘要）。 */
const kids = computed(() => {
  const idx = index.value
  if (!idx) return []
  return children.value.map((child, i) => {
    const childTexts = (idx.children.get(child.uid) ?? [])
      .map((c) => String(c.text || '').trim())
      .filter(Boolean)
    return {
      uid: child.uid,
      no: String(i + 1).padStart(2, '0'),
      text: titleOf(child),
      desc: childTexts.join(' ').slice(0, SUMMARY_TEXT_MAX_LENGTH),
    }
  })
})

function tagWeight(tag: string): EntryWeight {
  return tagWeightOf(store.state.meta.tagMeta, tag)
}

function tagStyle(tag: string): Record<string, string> {
  const c = tagColor(tag)
  return {
    color: c,
    borderColor: `color-mix(in srgb, ${c} 42%, transparent)`,
    background: `color-mix(in srgb, ${c} 9%, transparent)`,
  }
}

/** 所有 v-html 容器（`node.html` / 其 img 子集 / 叶子节点 html）统一走外链/双链点击委托。 */
function onHtmlClick(e: MouseEvent): void {
  const dp = docPath.value
  if (dp) handleLoreHtmlClick(e, dp, store)
}

/** 返回：有导航历史走 `goBack()`，否则回到节点大纲。 */
function back(): void {
  if (store.state.ui.historyBack.length > 0) store.goBack()
  else store.setView('write')
}

/**
 * 在条目中定位：切回 write、展开目标全部祖先、清理可能隐藏目标的搜索筛选，
 * 再 `selectNode(..., { reveal: true })` 触发大纲滚动定位与闪烁。
 */
function locate(): void {
  const n = node.value
  const dp = docPath.value
  if (!n || !dp) return
  const idx = store.state.indexes[dp]
  const folded = store.state.foldedByDoc[dp]
  if (idx && folded) {
    for (const anc of lorePath(idx, n.uid)) {
      if (folded.has(anc.uid)) store.setFold(dp, anc.uid, false)
    }
  }
  if (store.state.searchQuery) store.clearSearch()
  store.selectNode(dp, n.uid, { reveal: true, switchView: 'write' })
}

/** 查看导图：切到层级导图，并请求聚焦当前条目（MapView 监听 revealTick）。 */
function openMap(): void {
  const n = node.value
  const dp = docPath.value
  store.setView('map')
  if (n && dp) store.selectNode(dp, n.uid, { reveal: true })
}

/** 可点击标签：联动目录检索（`setSearchQuery`）。 */
function filterTag(tag: string): void {
  store.setSearchQuery(tag)
}

/** 打开关系面板（位置取触发元素坐标 + 8px 偏移；键盘触发时回退到视口中部）。 */
function openRelationPanel(e?: MouseEvent): void {
  const n = node.value
  const dp = docPath.value
  if (!n || !dp) return
  const hasPoint = Boolean(e && (e.clientX || e.clientY))
  const x = hasPoint && e ? e.clientX + 8 : Math.max(8, Math.round(window.innerWidth / 2 - 190))
  const y = hasPoint && e ? e.clientY + 8 : Math.max(8, Math.round(window.innerHeight / 4))
  store.openRelationPanel({ docPath: dp, uid: n.uid }, x, y)
}

/** 点击子条目：在阅读视图内切换到该条目。 */
function goTo(uid: string): void {
  const dp = docPath.value
  if (!dp) return
  store.selectNode(dp, uid)
}

/** 添加子条目：新建并切换到新条目（与桌面端 `addChild` 一致）。 */
function addChild(): void {
  const n = node.value
  const dp = docPath.value
  if (!n || !dp) return
  const uid = store.addChild(dp, n.uid, '新节点')
  if (!uid) {
    actionError.value = '当前条目无法添加子条目（图片节点为叶子）'
    return
  }
  actionError.value = ''
  store.selectNode(dp, uid)
}

/** 点击关系行：设定节点 → 切换条目；设定集 → 打开该设定集首个根条目；笔记 → 在 Obsidian 中打开。 */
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

/**
 * Esc 返回。浮层（tagPanel / relationPanel / linkPicker / contextMenu / peek）打开时让位给浮层关闭，
 * 输入控件聚焦或正在输入法组合时不触发。
 */
function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
  if (store.state.view !== 'detail') return
  const o = store.state.overlays
  if (o.contextMenu || o.linkPicker || o.tagPanel || o.relationPanel || o.peek) return
  const el = e.target as HTMLElement | null
  const tag = el?.tagName
  if (el?.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
  e.preventDefault()
  back()
}

// 捕获阶段注册：先于浮层的 Esc 关闭逻辑执行，此时仍能看到「有浮层打开」并让位（避免同一次 Esc 既关浮层又返回）。
onMounted(() => window.addEventListener('keydown', onKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <div class="rl-detail" role="region" aria-label="条目详情">
    <template v-if="node">
      <div class="rl-detail__toolbar">
        <button type="button" class="rl-btn rl-btn--quiet" title="返回上一位置" @click="back">
          <OIcon name="back" :size="12" />
          <span>返回</span>
        </button>
        <span class="rl-detail__context" :title="fullPath">{{ parentPath }}</span>
        <span class="rl-detail__toolbar-fill" aria-hidden="true" />
        <button type="button" class="rl-btn rl-btn--quiet" title="在条目大纲中定位并滚动到当前条目" @click="locate">
          <OIcon name="map-pin" :size="12" />
          <span>在条目中定位</span>
        </button>
        <button type="button" class="rl-btn rl-btn--quiet" title="查看层级导图并聚焦当前条目" @click="openMap">
          <OIcon name="container" :size="12" />
          <span>查看导图</span>
        </button>
      </div>

      <p v-if="actionError" class="rl-detail__error" role="alert">{{ actionError }}</p>

      <div class="rl-detail__reader">
        <article class="rl-detail__article">
          <div class="rl-detail__meta">
            <div class="rl-detail__meta-left">
              <span class="rl-detail__kind">
                <OIcon :name="kind.icon" :size="13" />
                <span>{{ kind.label }}</span>
              </span>
              <span
                v-if="weight !== 'standard'"
                class="rl-chip is-weight rl-detail__weight-pill"
                :class="`is-${weight}`"
                :title="`生效权重：${weightMeta.label}（${weightMeta.concept}）`"
              >
                <WeightIcon :weight="weight" :size="12" />
                <span>{{ weightMeta.label }}</span>
              </span>
            </div>
            <div class="rl-detail__meta-actions">
              <button
                type="button"
                class="rl-icon-btn"
                title="在条目编写中编辑"
                aria-label="在条目编写中编辑"
                @click="locate"
              >
                <OIcon name="edit" :size="13" />
              </button>
              <button
                type="button"
                class="rl-icon-btn"
                title="添加关联关系"
                aria-label="添加关联关系"
                @click="openRelationPanel"
              >
                <OIcon name="link" :size="13" />
              </button>
            </div>
          </div>

          <h2 class="rl-detail__title">{{ nodeTitle }}</h2>

          <div v-if="(node.tags || []).length" class="rl-detail__tags">
            <button
              v-for="t in node.tags"
              :key="t"
              type="button"
              class="rl-chip is-tag rl-detail__tag"
              :style="tagStyle(t)"
              :title="`筛选标签「${t}」`"
              @click="filterTag(t)"
            >
              <WeightIcon v-if="tagWeight(t) !== 'standard'" :weight="tagWeight(t)" :size="11" />
              <span class="rl-detail__tag-name">{{ t }}</span>
            </button>
          </div>

          <div
            v-if="imageHtml"
            class="rl-detail__images rl-html"
            @click="onHtmlClick"
            v-html="imageHtml"
          />

          <div
            v-for="p in proseList"
            :key="p.uid"
            class="rl-detail__prose rl-html"
            @click="onHtmlClick"
            v-html="p.html"
          />

          <section class="rl-detail__section">
            <h3 class="rl-detail__section-head">
              <span>关联关系</span>
              <small>{{ relations.length }}</small>
              <button
                type="button"
                class="rl-icon-btn"
                title="添加关联关系"
                aria-label="添加关联关系"
                @click="openRelationPanel"
              >
                <OIcon name="plus" :size="12" />
              </button>
            </h3>
            <div class="rl-detail__relgrid">
              <RelationRows
                v-if="relations.length"
                :items="relations"
                :hover-id="hoverRelationId"
                @pick="pickRelation"
                @hover="onHoverRelation"
              />
              <p v-else class="rl-detail__tiny" title="点右上「＋」添加关联关系">尚未建立关联关系</p>
            </div>
          </section>

          <section class="rl-detail__section">
            <h3 class="rl-detail__section-head">
              <span>子条目</span>
              <small>{{ kids.length }}</small>
              <button
                type="button"
                class="rl-icon-btn"
                title="添加子条目"
                aria-label="添加子条目"
                @click="addChild"
              >
                <OIcon name="plus" :size="12" />
              </button>
            </h3>
            <p v-if="!kids.length" class="rl-detail__tiny">没有更深的条目层级</p>
            <div v-for="k in kids" :key="k.uid" class="rl-detail__child">
              <span class="rl-detail__child-no" aria-hidden="true">{{ k.no }}</span>
              <button
                type="button"
                class="rl-detail__child-main"
                :title="`查看子条目：${k.text}`"
                @click="goTo(k.uid)"
              >
                <strong class="rl-detail__child-text">{{ k.text }}</strong>
                <span v-if="k.desc" class="rl-detail__child-desc">{{ k.desc }}</span>
              </button>
              <OIcon name="caret-right" :size="12" class="rl-detail__child-go" />
            </div>
          </section>
        </article>
      </div>

      <footer class="rl-detail__footer">
        <span class="rl-detail__context" :title="fullPath">{{ fullPath }}</span>
        <button
          type="button"
          class="rl-btn rl-btn--primary"
          title="回到节点大纲继续编辑"
          @click="locate"
        >
          <OIcon name="edit" :size="12" />
          <span>编辑条目</span>
        </button>
      </footer>
    </template>

    <div v-else class="rl-detail__empty">
      <p class="rl-detail__empty-title">未选择条目</p>
      <p class="rl-detail__empty-hint">在左侧目录或同级条目中选择一个条目，或返回节点大纲继续编辑。</p>
      <button type="button" class="rl-btn rl-btn--primary" @click="store.setView('write')">返回节点大纲</button>
    </div>
  </div>
</template>

<style scoped>
.rl-detail {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  color: var(--rl-text);
  background: var(--rl-bg);
}

.rl-detail__toolbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 10px 20px;
  border-bottom: 1px solid var(--rl-border);
  background: var(--rl-bg-secondary);
}

.rl-detail__context {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rl-text-muted);
  font-size: 12px;
}

.rl-detail__toolbar-fill {
  flex: 1 1 auto;
  min-width: 0;
}

.rl-detail__error {
  flex: none;
  margin: 0;
  padding: 8px 20px;
  border-bottom: 1px solid var(--rl-border);
  color: var(--text-error, var(--rl-text-muted));
  background: color-mix(in srgb, var(--text-error, #c0392b) 8%, transparent);
  font-size: 12px;
  line-height: 1.5;
}

.rl-detail__reader {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 22px 28px 32px;
}

.rl-detail__article {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-width: 760px;
  margin: 0 auto;
}

.rl-detail__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.rl-detail__meta-left {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.rl-detail__kind {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--rl-text-muted);
  font-size: 12px;
}

.rl-detail__meta-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.rl-chip.is-weight,
.rl-chip.is-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  border: 1px solid transparent;
  border-radius: var(--rl-radius-s, 4px);
  white-space: nowrap;
}

.rl-chip.is-weight {
  padding: 1px 7px;
  border-color: color-mix(in srgb, var(--rl-accent) 45%, transparent);
  background: color-mix(in srgb, var(--rl-accent) 12%, transparent);
  color: var(--rl-text);
  font-size: 11px;
  line-height: 18px;
}

.rl-detail__title {
  margin: 2px 0 2px;
  color: var(--rl-text);
  font-size: 28px;
  font-weight: 700;
  line-height: 1.32;
  letter-spacing: 0.01em;
  overflow-wrap: anywhere;
}

.rl-detail__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.rl-chip.is-tag {
  padding: 0 6px;
  font-size: 11px;
  line-height: 20px;
  transition: filter 0.12s ease, background-color 0.12s ease;
}

.rl-chip.is-tag:hover {
  filter: brightness(1.08);
  background: color-mix(in srgb, var(--rl-accent) 10%, transparent);
}

.rl-detail__tag {
  cursor: pointer;
}

.rl-detail__tag-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rl-html {
  color: var(--rl-text);
  font-size: 14px;
  line-height: 1.85;
  overflow-wrap: anywhere;
}

.rl-html :deep(.rl-image) {
  max-width: 100%;
  height: auto;
  border-radius: var(--rl-radius-s, 4px);
  vertical-align: middle;
}

.rl-html :deep(.rl-link) {
  color: var(--rl-accent);
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.rl-html :deep(.rl-link.is-unresolved),
.rl-html :deep(.rl-link.is-unsupported) {
  color: var(--rl-text-faint);
  cursor: default;
  text-decoration-style: dotted;
}

.rl-html :deep(a.rl-external-link) {
  color: var(--rl-accent);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.rl-detail__images {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rl-detail__prose {
  padding: 2px 0;
}

.rl-detail__section {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--rl-border);
}

.rl-detail__section-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 8px;
  color: var(--rl-text);
  font-size: 13.5px;
  font-weight: 600;
}

.rl-detail__section-head small {
  color: var(--rl-text-muted);
  font-size: 11px;
  font-weight: 400;
}

.rl-detail__section-head .rl-icon-btn {
  margin-left: auto;
}

.rl-detail__tiny {
  margin: 0;
  padding: 4px 0;
  color: var(--rl-text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.rl-detail__relgrid {
  min-width: 0;
}

.rl-detail__child {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 8px 6px;
  border-radius: var(--rl-radius-s, 4px);
  transition: background-color 0.12s ease;
}

.rl-detail__child:hover {
  background: var(--rl-bg-hover);
}

.rl-detail__child-no {
  flex: none;
  width: 22px;
  color: var(--rl-text-faint);
  font-family: var(--rl-font-mono, ui-monospace, monospace);
  font-size: 11px;
  letter-spacing: 0.02em;
}

.rl-detail__child-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.rl-detail__child-main:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: 2px;
  border-radius: var(--rl-radius-s, 4px);
}

.rl-detail__child-text {
  color: var(--rl-text);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.rl-detail__child-desc {
  color: var(--rl-text-muted);
  font-size: 11.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.rl-detail__child-go {
  flex: none;
  color: var(--rl-text-faint);
}

.rl-detail__footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 20px;
  border-top: 1px solid var(--rl-border);
  background: var(--rl-bg-secondary);
}

.rl-detail__footer .rl-detail__context {
  flex: 1;
  min-width: 0;
}

.rl-detail__empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px;
  text-align: center;
}

.rl-detail__empty-title {
  margin: 0;
  color: var(--rl-text);
  font-size: 16px;
  font-weight: 600;
}

.rl-detail__empty-hint {
  margin: 0 0 6px;
  max-width: 34em;
  color: var(--rl-text-muted);
  font-size: 12.5px;
  line-height: 1.7;
}

.rl-icon-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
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
  gap: 5px;
  padding: 5px 10px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.5;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.rl-btn:hover {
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

.rl-btn--quiet {
  border-color: transparent;
  color: var(--rl-text-muted);
  padding: 4px 8px;
}

.rl-btn--quiet:hover {
  color: var(--rl-text);
}

.rl-btn--primary {
  border-color: color-mix(in srgb, var(--rl-accent) 62%, var(--rl-border));
  background: color-mix(in srgb, var(--rl-accent) 14%, transparent);
  font-weight: 600;
}

.rl-btn--primary:hover {
  border-color: var(--rl-accent);
  background: color-mix(in srgb, var(--rl-accent) 22%, transparent);
}
</style>
