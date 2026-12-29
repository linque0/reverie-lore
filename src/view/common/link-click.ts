/**
 * `v-html` 内容点击委托（契约见 docs/CONTRACTS.md 5.1 / 5.2 / 7.10）。
 *
 * 任何渲染 `node.html`（或 `renderInlineMarkdown(...)` 输出）的容器都必须绑定：
 *   `@click="e => handleLoreHtmlClick(e, docPath, store)"`
 * 以免 Obsidian Electron 对 `a.rl-external-link` 走默认导航，并让双链原子统一落到 store：
 *
 * - `a.rl-external-link`：只经 `openExternalUrl(href)`（`window.open(..., 'noopener,noreferrer')`）；
 *   失败/不安全（如 `http://file/...`）→ `openUnsupportedNotice(url)`；
 * - `span.rl-link[data-rl-link]`：
 *   - `data-md` 以 `[[` 开头 → `store.openLink(dataMd, docPath, event.ctrlKey || event.metaKey ? { newLeaf: true } : undefined)`（块引用/设定集/笔记跳转）；
 *     解析失败时给出「目标不存在或已失效」提示（编辑态外的阅读/导图/Peek 也生效）；
 *   - Markdown 外链（`[label](url)`）→ 安全则经 `openExternalUrl(url)`，否则提示不支持；
 *   - `is-unsupported` 或非安全 URL → `openUnsupportedNotice(url)`；
 * - 未命中任何链接原子时返回 false（不阻止事件，交给行选择等上层逻辑）。
 */

import type { LoreStore } from '../../core/contracts'
import { isSafeExternalUrl } from '../../core/inline-markdown'
import { openExternalUrl, openLinkFailedNotice, openUnsupportedNotice } from './external-url'

const MARKDOWN_LINK_URL_RE = /\]\(([^)\s]+)\)\s*$/

function isElementLike(node: EventTarget | null): node is Element {
  return Boolean(node) && typeof (node as Element).closest === 'function'
}

/**
 * 处理 `v-html` 容器内的链接点击。
 * @param event 原生 click 事件（`currentTarget` 为绑定了委托的容器元素）
 * @param docPath 该容器所属文档的 docPath（用于 sourceDocPath）
 * @param store 插件级 LoreStore
 * @returns true = 命中链接原子并已处理（已 preventDefault/stopPropagation）；false = 未命中。
 */
export function handleLoreHtmlClick(event: MouseEvent, docPath: string, store: LoreStore): boolean {
  const target = event.target as EventTarget | null
  if (!isElementLike(target)) return false

  const currentTarget = event.currentTarget
  const root = isElementLike(currentTarget) ? currentTarget : null

  // 1) 外链：a.rl-external-link
  const anchor = target.closest('a.rl-external-link') as HTMLAnchorElement | null
  if (anchor && (!root || root.contains(anchor))) {
    event.preventDefault()
    event.stopPropagation()
    const href = anchor.getAttribute('href') ?? ''
    const dataMd = anchor.getAttribute('data-md') ?? ''
    const url = href.trim() || dataMd
    if (!openExternalUrl(href)) openUnsupportedNotice(url)
    return true
  }

  // 2) 原子双链 / 不支持链接：span.rl-link[data-rl-link]
  const span = target.closest('span.rl-link[data-rl-link]') as HTMLElement | null
  if (span && (!root || root.contains(span))) {
    event.preventDefault()
    event.stopPropagation()
    const dataMd = (span.getAttribute('data-md') ?? '').trim()
    if (dataMd.startsWith('[[')) {
      void store
        .openLink(dataMd, docPath, event.ctrlKey || event.metaKey ? { newLeaf: true } : undefined)
        .then((ok) => {
          if (!ok) openLinkFailedNotice(dataMd)
        })
        .catch(() => openLinkFailedNotice(dataMd))
      return true
    }
    const url = dataMd.match(MARKDOWN_LINK_URL_RE)?.[1] ?? ''
    const isUnsupported = (span.getAttribute('class') ?? '').split(/\s+/).includes('is-unsupported')
    if (!isUnsupported && url && isSafeExternalUrl(url)) {
      if (!openExternalUrl(url)) openUnsupportedNotice(url)
    } else {
      openUnsupportedNotice(url || dataMd || span.textContent || '')
    }
    return true
  }

  return false
}
