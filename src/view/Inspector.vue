<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 条目摘要列（Inspector）—— 视觉导图右侧的检查器面板。
 *
 * 数据全部来自 store（与导图 / 大纲同源，不维护本地副本）：
 * - `state.activeNode / activePath / activeIndex / activeDocPath`：面包屑、标题、标签、直属叶子前 3 段、子条目；
 * - `state.activeRelations`：当前节点的关联关系（出向在前、入向在后；含失效目标标记）；
 *
 * 底部两个操作（按契约 5.1）：
 * - 「在条目中定位」→ 切到节点大纲并展开 / 滚动到当前条目（`selectNode(..., { reveal: true })` + `setView('write')`）；
 * - 「添加关联」→ 打开关系面板 `openRelationPanel({ docPath, uid }, x, y)`（全局单例浮层）。
 *
 * 面板收起 / 展开由父级 MapView 负责（右侧细轨 40px）；本组件只 emit `collapse`。
 */

import { computed } from 'vue'
import { Notice } from 'obsidian'
import { lorePath } from '../core/tree'
import { useLoreStore } from './lore-context'
import { tagColor } from '../core/tags'
import type { LoreNode, LoreRelationView } from '../core/types'

const emit = defineEmits<{
  (e: 'collapse'): void
}>()

const store = useLoreStore()

/* ------------------------------ 基础派生 ------------------------------ */

const props = defineProps<{ target?: LoreNode; targetRelations?: LoreRelationView[]; embedded?: boolean }>()
const node = computed(() => props.target ?? store.state.activeNode)
const docPath = computed(() => node.value?.docPath ?? store.state.activeDocPath)
const index = computed(() => docPath.value ? store.state.indexes[docPath.value] : null)
const pathNodes = computed(() => node.value && index.value ? lorePath(index.value, node.value.uid) : [])
const relations = computed(() => props.targetRelations ?? store.state.activeRelations)

const hasNode = computed(() => !!node.value && !!docPath.value)

const titleText = computed(() => {
  const text = (node.value?.text ?? '').trim()
  return text || '（空节点）'
})

function truncate(text: string, max: number): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return `${chars.slice(0, max).join('')}…`
}

/* ------------------------------ 面包屑 ------------------------------ */

interface CrumbRow {
  uid: string
  text: string
  /** 深层路径省略占位（不可点击）。 */
  ellipsis?: boolean
}

/** 面包屑：根 → … → 当前条目；路径过深时保留首项与末尾 3 项，确保「当前条目」始终可见可点。 */
const crumbs = computed<CrumbRow[]>(() => {
  const all: CrumbRow[] = pathNodes.value.map((item) => ({
    uid: item.uid,
    text: truncate((item.text || '').trim() || '（空节点）', 24)
  }))
  if (all.length <= 5) return all
  return [all[0], { uid: '', text: '…', ellipsis: true }, ...all.slice(-3)]
})

/* ------------------------------ 直属叶子正文（前 3 段） ------------------------------ */

interface ParagraphRow {
  uid: string
  text: string
}

const leafParagraphs = computed<ParagraphRow[]>(() => {
  const current = node.value
  const idx = index.value
  if (!current || !idx) return []
  const out: ParagraphRow[] = []
  for (const child of idx.children.get(current.uid) ?? []) {
    const grandChildren = idx.children.get(child.uid)
    if (grandChildren && grandChildren.length) continue
    const text = (child.text || '').trim()
    if (!text) continue
    out.push({ uid: child.uid, text })
    if (out.length >= 3) break
  }
  return out
})

/* ------------------------------ 关联关系 ------------------------------ */

interface RelationRow {
  view: LoreRelationView
  arrow: '→' | '←'
  title: string
}

const relRows = computed<RelationRow[]>(() =>
  relations.value.map((view) => {
    const arrow: '→' | '←' = view.direction === 'out' ? '→' : '←'
    const others = [view.otherTitle || '（未知目标）', view.otherSubtitle].filter(Boolean).join(' · ')
    const parts = [`${arrow} ${view.label} ${others}`]
    if (view.description) parts.push(view.description)
    if (!view.resolved) parts.push('目标已失效')
    return { view, arrow, title: parts.join(' ｜ ') }
  })
)

function pickRelation(row: RelationRow): void {
  const view = row.view
  if (!view.resolved) {
    new Notice('该关联目标已失效，可在关系面板中清理')
    return
  }
  if (view.target) {
    // 目标是设定节点：在工作台内同步定位（触发 revealTick，导图会居中该条目）。
    store.selectNode(view.target.docPath, view.target.uid, { reveal: true })
    return
  }
  if (view.other.kind === 'set') {
    store.selectDocument(view.other.docPath)
    return
  }
  if (view.other.kind === 'note') {
    void store.openNote(view.other.path)
  }
}

/* ------------------------------ 子条目 ------------------------------ */

interface KidRow {
  uid: string
  text: string
  empty: boolean
  hasChildren: boolean
}

const kidRows = computed<KidRow[]>(() => {
  const path = docPath.value
  const idx = index.value
  const current = node.value
  if (!path || !idx || !current) return []
  const children = idx.children.get(current.uid) ?? []
  return children.map((child: LoreNode) => {
    const text = (child.text || '').trim()
    return {
      uid: child.uid,
      text: text || '（空节点）',
      empty: !text,
      hasChildren: (idx.children.get(child.uid)?.length ?? 0) > 0
    }
  })
})

/* ------------------------------ 交互动作 ------------------------------ */

function pickCrumb(uid: string): void {
  const path = docPath.value
  if (!path) return
  store.selectNode(path, uid, { reveal: true })
}

function pickKid(uid: string): void {
  const path = docPath.value
  if (!path) return
  store.selectNode(path, uid, { reveal: true })
}

function pickTag(tag: string): void {
  store.setSearchQuery(store.state.searchQuery === '#' + tag ? '' : '#' + tag)
}

function editTags(event: MouseEvent): void {
  if (!docPath.value || !node.value) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  store.openTagPanel({ docPath: docPath.value, uid: node.value.uid }, rect.right - 360, rect.bottom + 6)
}

function locateInOutline(): void {
  const path = docPath.value
  const current = node.value
  if (!path || !current) return
  store.selectNode(path, current.uid, { reveal: true, switchView: 'write' })
}

function openRelationPanel(event: MouseEvent): void {
  const path = docPath.value
  const current = node.value
  if (!path || !current) return
  const trigger = event.currentTarget as HTMLElement | null
  const rect = trigger?.getBoundingClientRect()
  const x = rect ? Math.max(8, Math.min(rect.left - 356, window.innerWidth - 360)) : Math.max(8, window.innerWidth / 2 - 170)
  const y = rect ? Math.max(8, Math.min(rect.top - 40, window.innerHeight - 420)) : 110
  store.openRelationPanel({ docPath: path, uid: current.uid }, x, y)
}

function collapse(): void {
  emit('collapse')
}
</script>

<template>
  <div class="rl-inspector" v-label="'条目摘要'">
    <header v-if="!embedded" class="rl-inspector__head">
      <svg class="rl-inspector__head-icon" width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11Z"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linejoin="round"
        />
        <circle cx="12" cy="10" r="2.4" fill="none" stroke="currentColor" stroke-width="1.7" />
      </svg>
      <span class="rl-inspector__head-title">条目摘要</span>
      <button
        class="rl-inspector__close"
        type="button"
        v-label="'收起摘要'"
        @click="collapse"
      >×</button>
    </header>

    <div v-if="hasNode && node" class="rl-inspector__scroll">
      <!-- 面包屑：根 → … → 当前条目（点击祖先可直接切换） -->
      <nav class="rl-inspector__crumbs" v-label="'条目路径'">
        <template v-for="(crumb, i) in crumbs" :key="crumb.ellipsis ? 'ellipsis' : crumb.uid">
          <span v-if="i > 0" class="rl-inspector__crumb-sep" aria-hidden="true">/</span>
          <span v-if="crumb.ellipsis" class="rl-inspector__crumb-ellipsis" aria-hidden="true">{{ crumb.text }}</span>
          <button
            v-else
            class="rl-inspector__crumb"
            :class="{ 'is-current': crumb.uid === node.uid }"
            type="button"
            :aria-description="crumb.text"
            @click="pickCrumb(crumb.uid)"
          >{{ crumb.text }}</button>
        </template>
      </nav>

      <h2 class="rl-inspector__title">{{ titleText }}</h2>
      <div class="rl-inspector__meta">
        <button v-for="tag in node?.tags" :key="tag" class="rl-inspector__tag" type="button"
          :style="{ '--tag-color': tagColor(tag) }" :aria-description="'按标签筛选 ' + tag"
          @click="pickTag(tag)">#{{ tag }}</button>
        <button type="button" class="rl-inspector__tag-edit" @click="editTags">
          {{ node?.tags.length ? '编辑标签' : '+ 添加标签' }}
        </button>
      </div>

      <!-- 直属叶子正文：前 3 段 -->
      <p v-for="paragraph in leafParagraphs" :key="paragraph.uid" class="rl-inspector__p">{{ paragraph.text }}</p>

      <!-- 关联关系 -->
      <section class="rl-inspector__sec">
        <h3 class="rl-inspector__sec-title">关联关系 <small>{{ relRows.length }}</small></h3>
        <ul v-if="relRows.length" class="rl-inspector__rels">
          <li v-for="row in relRows" :key="row.view.relation.id" class="rl-inspector__rel-item">
            <button
              class="rl-inspector__rel"
              :class="{ 'is-unresolved': !row.view.resolved }"
              type="button"
              :aria-description="row.title"
              @click="pickRelation(row)"
            >
              <i class="rl-inspector__rel-dot" :style="{ background: row.view.color }" aria-hidden="true" />
              <span class="rl-inspector__rel-arrow" aria-hidden="true">{{ row.arrow }}</span>
              <span class="rl-inspector__rel-label">{{ row.view.label }}</span>
              <span class="rl-inspector__rel-other">{{ row.view.otherTitle || '（未知目标）' }}</span>
              <span v-if="!row.view.resolved" class="rl-inspector__rel-badge">失效</span>
            </button>
            <p v-if="row.view.description" class="rl-inspector__rel-desc">{{ row.view.description }}</p>
          </li>
        </ul>
        <p v-else class="rl-inspector__empty-line">暂无关联关系</p>
      </section>

      <!-- 子条目 -->
      <section class="rl-inspector__sec">
        <h3 class="rl-inspector__sec-title">子条目 <small>{{ kidRows.length }}</small></h3>
        <ul v-if="kidRows.length" class="rl-inspector__kids">
          <li v-for="kid in kidRows" :key="kid.uid">
            <button
              class="rl-inspector__child"
              :class="{ 'is-empty': kid.empty }"
              type="button"
              :aria-description="kid.text"
              @click="pickKid(kid.uid)"
            >
              <span class="rl-inspector__child-text">{{ kid.text }}</span>
              <svg class="rl-inspector__chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path
                  d="M3 1.5 6.5 5 3 8.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.4"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </button>
          </li>
        </ul>
        <p v-else class="rl-inspector__empty-line">暂无子条目</p>
      </section>
    </div>

    <div v-else class="rl-inspector__empty" role="status">选择导图节点查看内容</div>

    <footer class="rl-inspector__foot">
      <button
        class="rl-inspector__btn is-icon"
        type="button"
        v-label="'在条目中定位'"
        :disabled="!hasNode"
        @click="locateInOutline"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11Z"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linejoin="round"
          />
          <circle cx="12" cy="10" r="2.4" fill="none" stroke="currentColor" stroke-width="1.7" />
        </svg>
      </button>
      <button
        class="rl-inspector__btn is-icon"
        type="button"
        v-label="'添加关联'"
        :disabled="!hasNode"
        @click="openRelationPanel"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1.2 1.2M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1.2-1.2"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </footer>
  </div>
</template>

<style scoped>
.rl-inspector {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  color: var(--rl-text, var(--text-normal, #222222));
  background: var(--rl-bg, var(--background-primary, #ffffff));
  font-family: var(--rl-font, var(--font-text, system-ui, sans-serif));
}

/* ------------------------------ 页头 ------------------------------ */
.rl-inspector__head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 18px 12px;
  border-bottom: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  color: var(--rl-text-muted, #666666);
  font-size: 12px;
}
.rl-inspector__head-icon {
  flex: none;
  color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
}
.rl-inspector__head-title {
  flex: 1;
  min-width: 0;
  color: var(--rl-text, var(--text-normal, #222222));
  font-weight: 600;
  letter-spacing: 0.02em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rl-inspector__close {
  display: grid;
  place-items: center;
  min-width: 26px;
  min-height: 26px;
  padding: 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--rl-text-muted, #666666);
  font-family: inherit;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.rl-inspector__close:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
  color: var(--rl-text, var(--text-normal, #222222));
}

/* ------------------------------ 滚动内容区 ------------------------------ */
.rl-inspector__scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px 18px 20px;
}

.rl-inspector__crumbs {
  display: flex;
  align-items: center;
  gap: 2px;
  font-size: 11px;
  color: var(--rl-text-muted, #666666);
  white-space: nowrap;
  overflow: hidden;
}
.rl-inspector__crumb {
  flex: 0 1 auto;
  max-width: 130px;
  padding: 1px 3px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 11px;
  line-height: 1.5;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rl-inspector__crumb:hover {
  color: var(--rl-text, var(--text-normal, #222222));
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
}
.rl-inspector__crumb.is-current {
  color: var(--rl-text, var(--text-normal, #222222));
  font-weight: 600;
}
.rl-inspector__crumb-sep {
  flex: none;
  opacity: 0.55;
}
.rl-inspector__crumb-ellipsis {
  flex: none;
  padding: 0 2px;
  opacity: 0.7;
}

.rl-inspector__title {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 10px 0 12px;
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 22px;
  font-weight: 600;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.rl-inspector__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 16px;
}
.rl-inspector__meta button {
  min-width: 0;
  max-width: 100%;
  height: auto;
  min-height: 24px;
  padding: 2px 8px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  border: none;
  border-radius: var(--rl-radius-s);
  font: var(--rl-fs-xs)/1.5 var(--rl-font-ui);
  color: var(--rl-text-muted);
  background: transparent;
  cursor: pointer;
  box-shadow: none;
}
.rl-inspector__meta .rl-inspector__tag {
  color: color-mix(in srgb, var(--tag-color) 40%, var(--rl-ink));
  background: color-mix(in srgb, var(--tag-color) 9%, var(--rl-paper));
}
.rl-inspector__meta button:hover { background: var(--rl-bg-hover); color: var(--rl-text) }

.rl-inspector__p {
  margin: 0 0 10px;
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 13px;
  line-height: 1.9;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* ------------------------------ 分区 ------------------------------ */
.rl-inspector__sec {
  margin-top: 20px;
  padding-top: 14px;
  border-top: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
}
.rl-inspector__sec-title {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 0 0 8px;
  color: var(--rl-text, var(--text-normal, #222222));
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.rl-inspector__sec-title small {
  color: var(--rl-text-muted, #666666);
  font-size: 10.5px;
  font-weight: 400;
}
.rl-inspector__empty-line {
  margin: 0;
  color: var(--rl-text-faint, #999999);
  font-size: 12px;
  line-height: 1.7;
}

.rl-inspector__rels,
.rl-inspector__kids {
  list-style: none;
  margin: 0;
  padding: 0;
}
.rl-inspector__rel-item + .rl-inspector__rel-item {
  margin-top: 2px;
}
.rl-inspector__rel {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--rl-text, var(--text-normal, #222222));
  font-family: inherit;
  font-size: 12px;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
}
.rl-inspector__rel:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
}
.rl-inspector__rel.is-unresolved {
  color: var(--rl-text-muted, #666666);
}
.rl-inspector__rel.is-unresolved .rl-inspector__rel-label,
.rl-inspector__rel.is-unresolved .rl-inspector__rel-other {
  text-decoration: line-through;
  text-decoration-color: color-mix(in srgb, currentColor 45%, transparent);
}
.rl-inspector__rel-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.rl-inspector__rel-arrow {
  flex: none;
  color: var(--rl-text-muted, #666666);
  font-size: 11px;
}
.rl-inspector__rel-label {
  flex: none;
  color: var(--rl-text, var(--text-normal, #222222));
  font-weight: 600;
  white-space: nowrap;
}
.rl-inspector__rel-other {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rl-inspector__rel-badge {
  flex: none;
  padding: 0 5px;
  border: 1px solid color-mix(in srgb, var(--text-error, #c0392b) 50%, transparent);
  border-radius: 999px;
  color: var(--text-error, #c0392b);
  font-size: 10px;
  line-height: 1.6;
}
.rl-inspector__rel-desc {
  margin: 0 0 4px 19px;
  color: var(--rl-text-muted, #666666);
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.rl-inspector__child {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--rl-text, var(--text-normal, #222222));
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.55;
  text-align: left;
  cursor: pointer;
}
.rl-inspector__child:hover {
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
  color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
}
.rl-inspector__child.is-empty .rl-inspector__child-text {
  color: var(--rl-text-faint, #999999);
  font-style: italic;
}
.rl-inspector__child-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rl-inspector__chev {
  flex: none;
  color: var(--rl-text-faint, #999999);
}

/* ------------------------------ 空状态 ------------------------------ */
.rl-inspector__empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  color: var(--rl-text-muted, #666666);
  font-size: 12px;
  text-align: center;
  line-height: 1.7;
}

/* ------------------------------ 底部操作 ------------------------------ */
.rl-inspector__foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px 14px;
  border-top: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  background: var(--rl-bg-secondary, var(--background-secondary, #f7f7f7));
}
.rl-inspector__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 4px 10px;
  border: 1px solid var(--rl-border, var(--divider-color, #d0d0d0));
  border-radius: 7px;
  background: var(--rl-bg, var(--background-primary, #ffffff));
  color: var(--rl-text, var(--text-normal, #222222));
  font-family: inherit;
  font-size: 12px;
  line-height: 1.2;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.rl-inspector__btn:hover:not(:disabled) {
  background: var(--rl-bg-hover, var(--background-modifier-hover, rgba(0, 0, 0, 0.06)));
  border-color: var(--rl-border-strong, var(--background-modifier-border-hover, #b0b0b0));
}
.rl-inspector__btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.rl-inspector__btn.is-primary {
  flex: 1;
  border-color: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  background: var(--rl-accent, var(--interactive-accent, #4c6ef5));
  color: var(--rl-on-accent, var(--text-on-accent, #ffffff));
  font-weight: 600;
}
.rl-inspector__btn.is-primary:hover:not(:disabled) {
  border-color: var(--rl-accent-hover, var(--interactive-accent-hover, #3b5bdb));
  background: var(--rl-accent-hover, var(--interactive-accent-hover, #3b5bdb));
}
.rl-inspector__btn.is-icon {
  flex: none;
  width: 32px;
  padding: 4px;
  color: var(--rl-text-muted, #666666);
}
.rl-inspector__btn.is-icon:hover:not(:disabled) {
  color: var(--rl-text, var(--text-normal, #222222));
}

@media (prefers-reduced-motion: reduce) {
  .rl-inspector__btn {
    transition: none;
  }
}
</style>
