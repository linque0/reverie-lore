<script setup lang="ts">
import { vLabel } from './common/label'
/**
 * 侧边 / 浮层预览（Peek，零 props 容器，移植自桌面端 `src/components/skins/latent/lore/LorePeek.vue`）。
 *
 * 读 `state.overlays.peek`，`watch` target → `store.resolvePeek(target)` 得 `LorePeekContent`：
 * - 设定节点（`node` / `local-node`）：类型图标 + 标题 + 副标题 + 图片（`node.html` 中的 `img.rl-image`）+
 *   正文前 3 段（直属叶子子条目文字）+ 子条目（最多 8，点击可继续 Peek）+ 引用数 / 关系数；
 * - 设定集（`set`）：标题 + 文档路径 + 根条目列表（最多 8，点击可 Peek 子条目）+ 引用数 / 关系数；
 * - 普通笔记（`note`）：标题 + 路径 + `bodyLines`（store 读取的正文前若干行）+ 引用数 / 关系数。
 *
 * 「进入目标」（docs/CONTRACTS.md 3.4 / 5.1）：
 * - `node` → `openLocation({ view:'write', docPath, blockId, weakKey:null, uid })` 并关闭；
 * - `local-node` → `selectNode(docPath, uid, { reveal: true })`（同步）并关闭；
 * - `set` → `selectDocument(docPath)` 并关闭；
 * - `note` → `await store.openNote(path)`（按完整路径打开，不经 basename 解析）成功后关闭。
 * 浮层用 `FloatingLayer`（`position: fixed`，视口坐标 = `peek.x/y`；拖动 → `moveOverlay('peek', x, y)`）。
 * 外部点击 / Esc 由 FloatingLayer 处理：`closeOnOutside = !pinned`、`closeOnEsc = true`；
 * 因此 `pinned:true` 时仅显式关闭（× / 进入目标；Esc 仍可关闭浮层，不留在界面上）。
 * 所有 `v-html` 仅绑定 `node.html` 的 `img.rl-image` 子集（store 已清洗）并绑定 `handleLoreHtmlClick`。
 */
import { computed, defineComponent, h, ref, watch } from 'vue'
import type { LorePeekContent, PeekTarget } from '../core/types'
import { kindOf } from '../core/kinds'
import { useLoreStore } from './lore-context'
import { handleLoreHtmlClick } from './common/link-click'
import FloatingLayer from './components/FloatingLayer.vue'

/**
 * 本地内联图标（24 viewBox / 1.5px 描边 / 继承 currentColor；与桌面端 `OIcon.vue` 同路径）。
 * 覆盖 Peek 头部/底部按钮 + `core/kinds.ts::KINDS` 全部类型图标 + 设定集/笔记图标；组件自包含。
 */
const ICON_PATHS: Record<string, string> = {
  expand: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2v.8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9a2 2 0 0 1-1.1-1.8V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z"/>',
  close: '<path d="M6 6l12 12"/><path d="M18 6L6 18"/>',
  'arrow-right': '<path d="M5 12h14"/><path d="M12 5l7 7-7 7"/>',
  'caret-right': '<path d="M9 6l6 6-6 6"/>',
  container: '<path d="M4 8h16v12H4z"/><path d="M4 8l2-4h12l2 4"/><path d="M10 12h4"/>',
  'file-text':
    '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/>',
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

const store = useLoreStore()

const peek = computed(() => store.state.overlays.peek)
const content = ref<LorePeekContent | null>(null)
const loading = ref(false)
const loadError = ref('')
let loadSeq = 0

/** 解析目标内容；用序号防止快速切换目标时旧请求覆盖新结果。 */
async function load(target: PeekTarget | null): Promise<void> {
  const my = ++loadSeq
  loadError.value = ''
  content.value = null
  if (!target) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const result = await store.resolvePeek(target)
    if (my !== loadSeq) return
    content.value = result
    if (!result) loadError.value = '无法解析该预览目标'
  } catch {
    if (my !== loadSeq) return
    content.value = null
    loadError.value = '预览加载失败'
  } finally {
    if (my === loadSeq) loading.value = false
  }
}

watch(
  () => peek.value?.target ?? null,
  (target) => {
    void load(target)
  },
  { immediate: true }
)

/** 目标所属设定集路径（节点 / 设定集目标；普通笔记为 null）。 */
const targetDocPath = computed<string | null>(() => {
  const t = peek.value?.target
  if (!t) return null
  if (t.kind === 'node' || t.kind === 'local-node' || t.kind === 'set') return t.docPath
  return null
})

/** v-html 点击委托需要的文档路径（普通笔记无内嵌 HTML）。 */
const sourceDocPath = computed<string | null>(() => content.value?.doc?.docPath ?? targetDocPath.value)

/** 头部类型图标与名称：设定节点走 `kindOf(node)`，设定集走 container，笔记走 file-text。 */
const headerKind = computed<{ icon: string; label: string }>(() => {
  const c = content.value
  if (!c) return { icon: 'file-text', label: '' }
  if (c.kind === 'node') {
    if (c.node) {
      const k = kindOf(c.node)
      return { icon: k.icon, label: k.label }
    }
    return { icon: 'tag', label: '设定节点' }
  }
  if (c.kind === 'set') return { icon: 'container', label: '设定集' }
  return { icon: 'file-text', label: '笔记' }
})

const children = computed(() => content.value?.children ?? [])
const bodyLines = computed(() => content.value?.bodyLines ?? [])

/** 正文前 3 段：设定节点的直属叶子子条目文字（与摘要列 / 详情页「直属叶子正文」同口径）。 */
const prose = computed<string[]>(() => {
  const c = content.value
  if (!c || !c.resolved || !c.node) return []
  const dp = targetDocPath.value
  const index = dp ? store.state.indexes[dp] : undefined
  if (!index) return []
  const out: string[] = []
  for (const child of index.children.get(c.node.uid) ?? []) {
    if ((index.children.get(child.uid)?.length ?? 0) > 0) continue
    const text = String(child.text || '').trim()
    if (text) out.push(text)
    if (out.length >= 3) break
  }
  return out
})

/** 当前节点自身携带的图片（`node.html` 中已清洗的 `img.rl-image`，等价桌面端 `loreImageHtml`）。 */
const imageHtml = computed(() => {
  const n = content.value?.node
  if (!n || !(n.images?.length ?? 0)) return ''
  const html = n.html || ''
  if (!html.includes('rl-image')) return ''
  const box = document.createElement('div')
  box.innerHTML = html
  return Array.from(box.querySelectorAll('img.rl-image'))
    .map((img) => img.outerHTML)
    .join('')
})

const canEnter = computed(() => Boolean(peek.value && content.value && content.value.resolved))

const enterLabel = computed(() => {
  const t = peek.value?.target
  if (!t) return '进入目标'
  if (t.kind === 'set') return '进入设定集'
  if (t.kind === 'note') return '打开笔记'
  return '进入此节点'
})

function onHtmlClick(e: MouseEvent): void {
  const dp = sourceDocPath.value
  if (dp) handleLoreHtmlClick(e, dp, store)
}

/** 点击子条目：在同一位置继续预览该子节点（保留 pinned 状态）。 */
function peekChild(child: { uid: string; text: string; hasChildren: boolean }): void {
  const p = peek.value
  const dp = targetDocPath.value
  if (!p || !dp) return
  store.openPeek({ kind: 'local-node', docPath: dp, uid: child.uid }, p.x, p.y, { pinned: p.pinned })
}

/** 进入目标（见文件头映射）；笔记打开失败时保留面板并提示。 */
async function enterTarget(): Promise<void> {
  const p = peek.value
  const c = content.value
  if (!p || !c || !c.resolved) return
  const t = p.target
  if (t.kind === 'node') {
    store.openLocation({
      view: 'write',
      docPath: t.docPath,
      blockId: t.blockId,
      weakKey: null,
      uid: c.node?.uid ?? null,
    })
    store.closePeek()
    return
  }
  if (t.kind === 'local-node') {
    store.selectNode(t.docPath, t.uid, { reveal: true })
    store.closePeek()
    return
  }
  if (t.kind === 'set') {
    store.selectDocument(t.docPath)
    store.closePeek()
    return
  }
  const ok = await store.openNote(t.path)
  if (ok) store.closePeek()
  else loadError.value = '无法打开该笔记（文件可能已不存在）'
}

/** 固定 / 取消固定：仅改变 pinned 语义（位置与目标不变）。 */
function togglePin(): void {
  const p = peek.value
  if (!p) return
  store.openPeek(p.target, p.x, p.y, { pinned: !p.pinned })
}

function close(): void {
  store.closePeek()
}

function onMove(x: number, y: number): void {
  store.moveOverlay('peek', x, y)
}

function onLayerClose(): void {
  store.closePeek()
}
</script>

<template>
  <FloatingLayer
    v-if="peek"
    :x="peek.x"
    :y="peek.y"
    :width="380"
    :min-width="300"
    draggable
    :close-on-outside="!peek.pinned"
    :close-on-esc="true"
    layer-key="peek"
    :z-index="990"
    @move="onMove"
    @close="onLayerClose"
  >
    <section class="rl-peek" role="dialog" v-label="'侧边查看'">
      <header class="rl-peek__head">
        <span class="rl-peek__title">
          <OIcon name="expand" :size="13" />
          <span>侧边查看</span>
        </span>
        <div class="rl-peek__head-actions">
          <button
            type="button"
            class="rl-icon-btn"
            :class="{ 'is-active': peek.pinned }"
            :aria-description="peek.pinned ? '取消固定' : '固定预览（不随点击外部关闭）'"
            :aria-pressed="peek.pinned"
            v-label="'固定预览'"
            @click="togglePin"
          >
            <OIcon name="pin" :size="13" />
          </button>
          <button
            type="button"
            class="rl-icon-btn"
            aria-description="关闭侧边查看（Esc）"
            v-label="'关闭侧边查看'"
            @click="close"
          >
            <OIcon name="close" :size="14" />
          </button>
        </div>
      </header>

      <div class="rl-peek__scroll">
        <p v-if="loading" class="rl-peek__hint">正在载入预览…</p>

        <template v-else-if="content">
          <div class="rl-peek__meta">
            <span class="rl-peek__kind">
              <OIcon :name="headerKind.icon" :size="12" />
              <span>{{ headerKind.label }}</span>
            </span>
            <span class="rl-peek__subtitle" :aria-description="content.subtitle">{{ content.subtitle }}</span>
          </div>
          <h2 class="rl-peek__heading" :aria-description="content.title">{{ content.title }}</h2>

          <template v-if="content.resolved">
            <div
              v-if="imageHtml"
              class="rl-peek__body rl-html"
              @click="onHtmlClick"
              v-html="imageHtml"
            />

            <div v-if="prose.length" class="rl-peek__prose">
              <p v-for="(p, i) in prose" :key="i" class="rl-peek__para">{{ p }}</p>
            </div>

            <div v-if="content.kind === 'note' && bodyLines.length" class="rl-peek__note">
              <p v-for="(line, i) in bodyLines" :key="i" class="rl-peek__para">{{ line }}</p>
            </div>

            <template v-if="children.length">
              <div class="rl-peek__section-label">
                <span>子条目</span>
                <small>{{ children.length }}</small>
              </div>
              <div class="rl-peek__children">
                <button
                  v-for="child in children"
                  :key="child.uid"
                  type="button"
                  class="rl-peek__child"
                  :aria-description="`预览子条目：${child.text}`"
                  @click="peekChild(child)"
                >
                  <span class="rl-peek__child-dot" aria-hidden="true" />
                  <span class="rl-peek__child-text">{{ child.text }}</span>
                  <OIcon v-if="child.hasChildren" name="caret-right" :size="11" class="rl-peek__child-go" />
                </button>
              </div>
            </template>

            <p v-if="content.kind === 'note' && !bodyLines.length" class="rl-peek__hint">
              （笔记没有正文内容）
            </p>
            <p
              v-if="content.kind !== 'note' && !children.length && !prose.length && !imageHtml"
              class="rl-peek__hint"
            >
              （没有更深的内容）
            </p>

            <div class="rl-peek__counts" v-label="'引用与关系统计'">
              <span>{{ content.backlinkCount }} 处引用</span>
              <span aria-hidden="true">·</span>
              <span>{{ content.relationCount }} 条设定关系</span>
            </div>
          </template>

          <p v-else class="rl-peek__missing">
            目标不存在或已失效：所在的设定集 / 节点 / 笔记可能已被删除。
          </p>

          <p v-if="loadError" class="rl-peek__error" role="alert">{{ loadError }}</p>
        </template>

        <p v-else class="rl-peek__hint">{{ loadError || '没有可预览的内容' }}</p>
      </div>

      <footer class="rl-peek__foot">
        <button type="button" class="rl-btn rl-btn--primary" :disabled="!canEnter" @click="enterTarget">
          <OIcon name="arrow-right" :size="13" />
          <span>{{ enterLabel }}</span>
        </button>
      </footer>
    </section>
  </FloatingLayer>
</template>

<style scoped>
.rl-peek {
  display: flex;
  flex-direction: column;
  width: 380px;
  max-width: calc(100vw - 16px);
  max-height: min(560px, calc(100vh - 24px));
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-l, 12px);
  background: var(--rl-bg);
  box-shadow: var(--rl-shadow-l);
  color: var(--rl-text);
  font-family: var(--rl-font);
  overflow: hidden;
}

.rl-peek__head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--rl-border);
  background: var(--rl-bg-secondary);
  cursor: move;
  user-select: none;
}

.rl-peek__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--rl-text);
  font-size: 12.5px;
  font-weight: 600;
}

.rl-peek__head-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.rl-peek__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px 10px;
}

.rl-peek__meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--rl-text-muted);
  font-size: 11px;
}

.rl-peek__kind {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--rl-text-muted);
  white-space: nowrap;
}

.rl-peek__subtitle {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rl-text-faint);
}

.rl-peek__heading {
  margin: 6px 0 8px;
  color: var(--rl-text);
  font-size: 19px;
  font-weight: 700;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.rl-peek__body {
  margin: 6px 0 8px;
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

.rl-peek__prose {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 4px 0 8px;
}

.rl-peek__para {
  margin: 0;
  color: var(--rl-text);
  font-size: 13px;
  line-height: 1.75;
  overflow-wrap: anywhere;
}

.rl-peek__note {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 4px 0 8px;
  padding: 8px 10px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m, 8px);
  background: var(--rl-bg-secondary);
}

.rl-peek__note .rl-peek__para {
  color: var(--rl-text-muted);
  font-size: 12px;
  line-height: 1.7;
}

.rl-peek__section-label {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 12px 0 4px;
  padding-top: 10px;
  border-top: 1px solid var(--rl-border);
  color: var(--rl-text);
  font-size: 12px;
  font-weight: 600;
}

.rl-peek__section-label small {
  color: var(--rl-text-muted);
  font-size: 10.5px;
  font-weight: 400;
}

.rl-peek__children {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.rl-peek__child {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  padding: 4px 6px;
  border: none;
  border-radius: var(--rl-radius-s, 4px);
  background: transparent;
  color: var(--rl-text);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.55;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.rl-peek__child:hover {
  background: var(--rl-bg-hover);
}

.rl-peek__child:focus-visible {
  outline: 1px solid var(--rl-accent);
  outline-offset: -1px;
}

.rl-peek__child-dot {
  flex: none;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--rl-text-faint);
}

.rl-peek__child-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rl-peek__child-go {
  flex: none;
  color: var(--rl-text-faint);
}

.rl-peek__counts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--rl-border);
  color: var(--rl-text-muted);
  font-size: 11px;
}

.rl-peek__hint {
  margin: 6px 0;
  color: var(--rl-text-muted);
  font-size: 12px;
  line-height: 1.65;
}

.rl-peek__missing {
  margin: 8px 0;
  padding: 10px 12px;
  border: 1px solid var(--rl-border);
  border-radius: var(--rl-radius-m, 8px);
  background: var(--rl-bg-secondary);
  color: var(--rl-text-muted);
  font-size: 12px;
  line-height: 1.7;
}

.rl-peek__error {
  margin: 8px 0 0;
  color: var(--text-error, var(--rl-text-muted));
  font-size: 11.5px;
  line-height: 1.5;
}

.rl-peek__foot {
  flex: none;
  display: flex;
  justify-content: flex-end;
  padding: 8px 10px;
  border-top: 1px solid var(--rl-border);
  background: var(--rl-bg-secondary);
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

.rl-icon-btn.is-active {
  color: var(--rl-accent);
  background: color-mix(in srgb, var(--rl-accent) 14%, transparent);
}

.rl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 12px;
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
