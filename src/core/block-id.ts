/**
 * 块 ID 与持久身份键（`^id` / `^rl-xxxxxx` / `data.json` 节点键 / 弱键）。
 * 契约见 docs/CONTRACTS.md 1.3、2.2 `block-id.ts`。
 *
 * 规则摘要：
 * - 合法 Obsidian 块 ID：`/^[A-Za-z0-9-]+$/`（如已有 `^lingneng` 直接复用）；
 * - 插件生成：`rl-` + 6 位 base36 小写；不依赖时间戳，冲突重试 ≤ 64 次；
 * - 行尾识别：`/(?:^|\s)\^([A-Za-z0-9-]+)$/`（`^` 前必须有空白，取最后一个合法 ID）；
 * - 元数据键：`${docPath}#${blockId}`，按最后一个 `#` 切分；
 * - UI 键：有块 ID 用 `b:<blockId>`，否则弱键 `w:<hash>`。
 */

import { META_KEY_SEP, RL_BLOCK_ID_LENGTH, RL_BLOCK_ID_PREFIX } from './constants'
import { hashText } from './hash'
import type { LoreNode } from './types'

const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz'
const MAX_ID_ATTEMPTS = 64
const VALID_BLOCK_ID_RE = /^[A-Za-z0-9-]+$/
const GENERATED_BLOCK_ID_RE = /^rl-[0-9a-z]{6}$/
const BLOCK_ID_SUFFIX_RE = /(?:^|\s)\^([A-Za-z0-9-]+)$/

function normalizeExisting(id: string): string {
  const text = String(id ?? '').trim()
  return text.startsWith('^') ? text.slice(1) : text
}

/**
 * 生成唯一块 ID：`rl-` + 6 位 `[0-9a-z]`。
 * 与 `existing` 冲突时重试（≤ 64 次），耗尽抛 `Error('无法生成唯一块 ID')`。
 */
export function createBlockId(existing?: Iterable<string>, random: () => number = Math.random): string {
  const taken = new Set<string>()
  if (existing) {
    for (const id of existing) {
      if (typeof id === 'string' && id.length > 0) taken.add(normalizeExisting(id))
    }
  }
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt++) {
    let body = ''
    for (let i = 0; i < RL_BLOCK_ID_LENGTH; i++) {
      let r = Number(random())
      if (!Number.isFinite(r)) r = 0
      let idx = Math.floor(r * BASE36.length)
      if (idx < 0) idx = 0
      if (idx >= BASE36.length) idx = BASE36.length - 1
      body += BASE36[idx]
    }
    const id = `${RL_BLOCK_ID_PREFIX}${body}`
    if (!taken.has(id)) return id
  }
  throw new Error('无法生成唯一块 ID')
}

/** 合法 Obsidian 块 ID（不含 `^`）：`/^[A-Za-z0-9-]+$/`。 */
export function isValidBlockId(id: string | null | undefined): boolean {
  return typeof id === 'string' && VALID_BLOCK_ID_RE.test(id)
}

/** 是否为插件生成的块 ID：`rl-` + 6 位 base36 小写。 */
export function isGeneratedBlockId(id: string | null | undefined): boolean {
  return typeof id === 'string' && GENERATED_BLOCK_ID_RE.test(id)
}

/**
 * 从行内容中提取行尾块 ID。
 * - 对 `content` 去掉行尾空白后匹配 `/(?:^|\s)\^([A-Za-z0-9-]+)$/`；
 * - 命中：`inline = 前段.trim()`、`blockId = 捕获组`；
 * - 未命中：`inline = content.trim()`、`blockId = null`。
 */
export function extractBlockId(content: string): { inline: string; blockId: string | null } {
  const text = String(content ?? '')
  const trimmedEnd = text.replace(/\s+$/, '')
  const match = trimmedEnd.match(BLOCK_ID_SUFFIX_RE)
  if (match && typeof match.index === 'number') {
    const cut = trimmedEnd.length - match[0].length
    const inline = trimmedEnd.slice(0, cut).trim()
    return { inline, blockId: match[1] }
  }
  return { inline: text.trim(), blockId: null }
}

/**
 * 将块 ID 追加到行内正文末尾。
 * - `blockId` 为空 → 原样返回 `inline`；
 * - `inline` 为空 → `'^' + blockId`；
 * - 否则 `${inline} ^${blockId}`。
 */
export function appendBlockId(inline: string, blockId: string | null | undefined): string {
  const text = String(inline ?? '')
  const id = typeof blockId === 'string' ? blockId.trim().replace(/^\^/, '') : ''
  if (!id) return text
  if (text.trim() === '') return `^${id}`
  return `${text} ^${id}`
}

/** 逐行提取文本中出现的所有块 ID（不要求行是合法节点），用于查重。 */
export function collectBlockIds(text: string): Set<string> {
  const ids = new Set<string>()
  const src = String(text ?? '')
  for (const line of src.split(/\r?\n/)) {
    const { blockId } = extractBlockId(line)
    if (blockId) ids.add(blockId)
  }
  return ids
}

/** `data.json` 节点元数据键：`${docPath}#${blockId}`。 */
export function nodeMetaKey(docPath: string, blockId: string): string {
  return `${String(docPath ?? '')}${META_KEY_SEP}${String(blockId ?? '')}`
}

/** 按最后一个 `#` 切分节点元数据键；`#` 在首位或末尾 → null。 */
export function parseNodeMetaKey(key: string): { docPath: string; blockId: string } | null {
  const text = String(key ?? '')
  const idx = text.lastIndexOf(META_KEY_SEP)
  if (idx <= 0 || idx === text.length - 1) return null
  return { docPath: text.slice(0, idx), blockId: text.slice(idx + 1) }
}

/** 无块 ID 节点的弱键：`'w:' + hashText(pathIndex.join('.') + '|' + plainText)`。 */
export function weakNodeKey(pathIndex: readonly number[], plainText: string): string {
  const path = Array.isArray(pathIndex) ? pathIndex.join('.') : ''
  return `w:${hashText(`${path}|${String(plainText ?? '')}`)}`
}

/** 节点 UI 键：有块 ID → `b:<blockId>`；否则弱键。 */
export function nodeUiKey(node: Pick<LoreNode, 'blockId' | 'text'>, pathIndex: readonly number[]): string {
  if (node.blockId) return `b:${node.blockId}`
  return weakNodeKey(pathIndex, node.text)
}

/** 解析 UI 键：`b:` / `w:` 前缀；其它或空值返回 null。 */
export function parseUiKey(key: string): { kind: 'b' | 'w'; value: string } | null {
  const text = String(key ?? '')
  if (text.length > 2 && text.startsWith('b:')) return { kind: 'b', value: text.slice(2) }
  if (text.length > 2 && text.startsWith('w:')) return { kind: 'w', value: text.slice(2) }
  return null
}
