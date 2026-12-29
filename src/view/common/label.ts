import type { ObjectDirective } from 'vue'

// Obsidian 把 aria-label 当作悬停提示。用隐藏的文本作为读屏名称，不拦截鼠标事件。
// 按窗口复用相同的名称，避免长大纲和导图为每个操作按钮额外生成一个文本节点。
type Label = { name: string; text: HTMLSpanElement; uses: number }
const labels = new WeakMap<Document, Map<string, Label>>()
const bindings = new WeakMap<Element, Label>()
let sequence = 0

function release(el: Element) {
  const label = bindings.get(el)
  if (!label) return
  bindings.delete(el)
  el.removeAttribute('aria-labelledby')
  if (--label.uses === 0) {
    labels.get(label.text.ownerDocument)?.delete(label.name)
    label.text.remove()
  }
}

function setName(el: Element, name?: string | null) {
  const doc = el.ownerDocument
  const previous = bindings.get(el)
  if (previous && previous.text.ownerDocument === doc && previous.name === name) return
  release(el)
  if (!name) return
  let names = labels.get(doc)
  if (!names) {
    names = new Map()
    labels.set(doc, names)
  }
  let label = names.get(name)
  if (!label) {
    const text = doc.createElement('span')
    text.hidden = true
    text.id = 'rl-label-' + ++sequence
    text.textContent = name
    doc.body.appendChild(text)
    label = { name, text, uses: 0 }
    names.set(name, label)
  }
  label.uses++
  bindings.set(el, label)
  el.setAttribute('aria-labelledby', label.text.id)
}

export const vLabel: ObjectDirective<Element, string | null | undefined> = {
  mounted: (el, binding) => setName(el, binding.value),
  updated: (el, binding) => setName(el, binding.value),
  beforeUnmount: release,
}
