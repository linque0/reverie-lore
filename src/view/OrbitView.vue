<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { vLabel } from './common/label'
import { Notice } from 'obsidian'
import { buildOrbitGraph, type OrbitNode } from '../core/orbit'
import { useLoreStore } from './lore-context'
import { mountOrbit, type OrbitController } from './orbit/runtime.js'

const store = useLoreStore()
const state = store.state
const root = ref<HTMLElement | null>(null)
const graph = computed(() => buildOrbitGraph(state))
let scene: OrbitController | undefined
let historyPath = ''
let historyRevision = -1

function select(node: OrbitNode) {
  const e = node.endpoint
  if (e.kind === 'node' && e.uid && !node.external && e.uid !== state.activeUid) {
    store.selectNode(e.docPath, e.uid, { reveal: false })
  }
}

function open(node: OrbitNode) {
  const e = node.endpoint
  if (e.kind === 'node' && e.uid) {
    store.selectNode(e.docPath, e.uid, { switchView: 'write', reveal: true })
  } else if (e.kind === 'set') {
    store.selectDocument(e.docPath, { view: 'write' })
  } else if (e.kind === 'note') {
    void store.openNote(e.path, { newLeaf: true })
  }
}

function add(node: OrbitNode) {
  const e = node.endpoint
  if (e.kind !== 'node' || !e.uid || !root.value || node.external) return
  select(node)
  const rect = root.value.getBoundingClientRect()
  store.openRelationPanel(
    { docPath: e.docPath, uid: e.uid },
    rect.left + Math.max(0, (rect.width - 380) / 2),
    rect.top + 24,
  )
}

function dispose() {
  scene?.dispose()
  scene = undefined
}

watch(
  [root, graph],
  ([element, data], [, prev]) => {
    const same = prev?.path === data?.path
    // The store can publish the same backlinks twice (cached and resolved).
    // Leave the camera, current gesture and open dialogs intact in this case.
    if (
      scene &&
      element &&
      same &&
      data &&
      prev &&
      JSON.stringify([prev.title, prev.nodes, prev.links]) ===
        JSON.stringify([data.title, data.nodes, data.links])
    )
      return
    const hadFocus = element?.contains(element.ownerDocument.activeElement)
    // The computed graph can be available before Vue assigns the root element.
    // Only an existing scene rebuilding the same document should skip entry.
    const intro = !scene || !same
    dispose()
    if (!data?.localCount || !element) return
    const { path } = data
    if (!same) historyPath = ''
    function historyDoc() {
      return historyPath && store.menuHistory(historyPath).revision === historyRevision ? historyPath : path
    }
    scene = mountOrbit(element, data, {
      active: data.ids.get(state.activeUid ?? '') ?? -1,
      intro,
      saved: state.ui.orbitViews?.[path],
      save(view) {
        store.setOrbitView(path, view)
      },
      select,
      open,
      add,
      async commit(id, patch) {
        const relation = state.meta.relations.find((r) => r.id === id)
        if (!relation) return false
        const ends = [relation.from, relation.to]
        const owner = ends.find((e) => e.kind === 'node') ?? ends.find((e) => e.kind === 'set')
        try {
          const ok = await (patch ? store.updateRelation(id, patch) : store.removeRelation(id))
          if (ok) {
            historyPath = owner?.docPath ?? path
            historyRevision = store.menuHistory(historyPath).revision
            scene?.refreshHistory()
            new Notice(patch ? '关系已更新' : '关系已解除，正文双链已保留')
          } else new Notice('关系未保存，请检查名称、重复关系与只读状态')
          return ok
        } catch (error) {
          new Notice('关系保存失败 · ' + String(error))
          return false
        }
      },
      historyState() {
        return store.menuHistory(historyDoc())
      },
      async history(back) {
        const doc = historyDoc()
        try {
          const ok = await (back ? store.undo(doc) : store.redo(doc))
          if (ok && doc === historyPath) historyRevision = store.menuHistory(doc).revision
        } catch (error) {
          new Notice('无法恢复操作 · ' + String(error))
        } finally {
          scene?.refreshHistory()
        }
      },
      blocked() {
        const o = state.overlays
        return !!(o.tagPanel || o.linkPicker || o.contextMenu || o.relationPanel)
      },
    })
    if (hadFocus) element.focus({ preventScroll: true })
  },
  { flush: 'post' },
)

watch(
  () => state.revealTick,
  () => {
    const id = graph.value?.ids.get(state.activeUid ?? '')
    if (id != null) scene?.reveal(id)
  },
  { flush: 'post' },
)
onBeforeUnmount(dispose)
</script>

<template>
  <div v-if="graph?.localCount" ref="root" class="rl-orbit" tabindex="0" v-label="'设定关系图谱'" />
  <div v-else class="rl-empty" role="status">
    <strong>这篇设定集还没有条目</strong>
    <button type="button" class="rl-btn" @click="store.setView('write')">前往大纲</button>
  </div>
</template>
