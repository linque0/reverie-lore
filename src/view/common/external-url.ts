/**
 * 外部链接安全打开（契约见 docs/CONTRACTS.md 5.1 / 7.10）。
 *
 * - `openExternalUrl(url)`：仅当 `isSafeExternalUrl(url)`（http/https 且 hostname !== 'file'）为真时，
 *   经 `window.open(url, '_blank', 'noopener,noreferrer')` 打开并返回 true；否则返回 false。
 *   **不使用 Electron `shell.openExternal`**，也不依赖 Obsidian 的默认导航；
 * - `openUnsupportedNotice(url)`：给出明确的中文提示（`Notice('不支持该链接协议：' + url)`）。
 *
 * 本模块仅依赖 core 纯函数与 Obsidian `Notice`，可被 `common/link-click.ts` 与编辑器共用。
 */

import { Notice } from 'obsidian'
import { isSafeExternalUrl } from '../../core/inline-markdown'

/**
 * 安全打开外部网页链接。
 * @returns true = 已交给 `window.open`；false = URL 不安全/缺失或宿主不支持打开。
 */
export function openExternalUrl(url: string): boolean {
  const raw = String(url ?? '').trim()
  if (!raw || !isSafeExternalUrl(raw)) return false
  if (typeof window === 'undefined' || typeof window.open !== 'function') return false
  try {
    window.open(raw, '_blank', 'noopener,noreferrer')
    return true
  } catch {
    return false
  }
}

/** 提示「不支持该链接协议」（如 `http://file/...`、`javascript:` 等被清洗掉 href 的链接）。 */
export function openUnsupportedNotice(url: string): void {
  const raw = String(url ?? '').trim()
  new Notice(`不支持该链接协议：${raw || '未知目标'}`)
}

/** 提示「双链/块引用目标不存在或已失效」。 */
export function openLinkFailedNotice(rawLink: string): void {
  const raw = String(rawLink ?? '').trim()
  new Notice(`链接目标不存在或已失效：${raw || '未知目标'}`)
}
