/**
 * 轻量稳定哈希（FNV-1a 32 位）。
 * 用途：笔记文本的冲突检测哈希、自身写入标记、折叠弱键、标签稳定配色（与桌面端 tagcolors 同算法同种子）。
 * 注意：不是密码学哈希，只用于一致性/去重，不可用于安全校验。
 */

/** FNV-1a 32 位哈希，返回无符号整数。默认种子与桌面端 `tagcolors.js` 完全一致。 */
export function fnv1a32(input: string, seed = 2166136261): number {
  const text = String(input ?? '')
  let hash = seed >>> 0
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash >>> 0
}

/** 文本 → 8 位小写十六进制哈希（定长，可直接存进 data.json 用于冲突判断）。 */
export function hashText(input: string): string {
  return fnv1a32(input).toString(16).padStart(8, '0')
}

/** 文本 → 定长短哈希（base36，最多 7 位），用于弱键/短标识。 */
export function shortHash(input: string, length = 6): string {
  const size = Math.max(1, Math.min(7, Math.floor(length)))
  return fnv1a32(input).toString(36).padStart(7, '0').slice(0, size)
}
