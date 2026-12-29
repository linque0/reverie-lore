import type { Directive } from 'vue'
import { nodeMetaKey } from '../../core/block-id'
import type { LoreStore } from '../../core/contracts'
import type { LoreImageUi, LoreNode } from '../../core/types'
import { nodeImageWidth } from '../../core/media'

export function imageConfig(store: LoreStore, node: LoreNode) {
  return node.blockId ? store.state.meta.nodes[nodeMetaKey(node.docPath, node.blockId)]?.imageUi : undefined
}

export function imageSettings(store: LoreStore, node?: LoreNode | null) {
  if (!node?.images.length) return
  const ui = imageConfig(store, node)
  if (ui) return node.images.map(image => ui[image.raw] ?? ui[image.target])
}

export function mapImageWidth(store: LoreStore, node: LoreNode) {
  const ui = imageSettings(store, node)
  if (!ui) return nodeImageWidth(node)
  const images = node.images.flatMap((image, i) => ui[i]?.hidden
    ? [] : [{ ...image, width: ui[i]?.width ?? image.width }])
  return nodeImageWidth({ images })
}

// 只处理只读卡片。编辑中的内容保留原始图片标记，避免把显示偏好写到 Markdown。
export const vCardImages: Directive<HTMLElement, (LoreImageUi | undefined)[] | undefined> = (el, binding) => {
  if (!binding.value && !binding.oldValue) return
  el.querySelectorAll<HTMLImageElement>('img.rl-image').forEach((img, i) => {
    const ui = binding.value?.[i]
    img.style.width = ui?.width ? ui.width + 'px' : ''
    img.style.display = ui?.hidden ? 'none' : ''
  })
  el.classList.toggle('has-hidden-image', !!binding.value?.some(ui => ui?.hidden))
}
