/**
 * 图片 / 附件文件名与尺寸辅助（CONTRACTS 2.2）。
 *
 * 说明：该文件原属 markdown owner，因交付遗漏并由主流程授权由 store owner 按契约补建；
 * 仅实现契约约定的 4 个导出，不修改其它 core 文件。
 */

import { DEFAULT_IMAGE_WIDTH, IMAGE_EXTS } from './constants'
import type { LoreNode } from './types'

/** 附件文件名最大长度（字符数；超长时截断主名并保留扩展名）。 */
const MAX_ATTACHMENT_NAME_LENGTH = 80

const IMAGE_EXT_SET: ReadonlySet<string> = new Set(IMAGE_EXTS.map((ext) => ext.toLowerCase()))

/** 扩展名 → MIME 映射（未知回落 `application/octet-stream`）。 */
const MIME_BY_EXT: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
}

/** 取文件名（去掉目录部分）与扩展名（不含点、小写）；无扩展名返回 ''。 */
function splitFileName(name: string): { base: string; ext: string } {
  const normalized = String(name ?? '').replace(/\\/g, '/')
  const base = normalized.slice(normalized.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return { base, ext: '' }
  return { base, ext: base.slice(dot + 1).toLowerCase() }
}

/** 文件名是否带受支持的图片扩展名（取自 `IMAGE_EXTS`，小写比较）。 */
export function isImageFileName(name: string): boolean {
  const { ext } = splitFileName(name)
  return ext !== '' && IMAGE_EXT_SET.has(ext)
}

/** 按扩展名返回图片 MIME；未知返回 `application/octet-stream`。 */
export function imageMime(fileName: string): string {
  const { ext } = splitFileName(fileName)
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

/**
 * 清洗附件文件名（用于写入附件目录与 `![[fileName]]` 嵌入）：
 * - 取 basename（`/` 与 `\` 均视为路径分隔符）；
 * - 替换 `[\\/:*?"<>|#^[]{}]` 与控制字符为 `-`（`# ^ [ ] { }` 会破坏 `![[...]]` 嵌入 / 双链语法）；
 * - trim、去掉首部 `.` 与尾部 `.`/空格；限长 80（保留扩展名）；空名回落 `image-<timestamp>`。
 */
export function sanitizeAttachmentName(name: string): string {
  let value = String(name ?? '').replace(/\\/g, '/')
  value = value.slice(value.lastIndexOf('/') + 1)
  value = value
    .replace(/[\u0000-\u001f\u007f]/g, '-')
    .replace(/[\\/:*?"<>|#^[\]{}]/g, '-')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!value) return `image-${Date.now()}`
  if (Array.from(value).length > MAX_ATTACHMENT_NAME_LENGTH) {
    const dot = value.lastIndexOf('.')
    const ext = dot > 0 ? value.slice(dot) : ''
    const stemChars = Array.from(dot > 0 ? value.slice(0, dot) : value)
    const maxStem = Math.max(1, MAX_ATTACHMENT_NAME_LENGTH - Array.from(ext).length)
    let trimmed = stemChars.slice(0, maxStem)
    while (trimmed.length > 0 && /[. ]/.test(trimmed[trimmed.length - 1])) trimmed.pop()
    value = `${trimmed.join('') || 'image'}${ext}`
  }
  return value || `image-${Date.now()}`
}

/**
 * 节点图片展示宽度：取 `node.images` 中 `width ?? defaultWidth(240)` 的最大值；无图片返回 0。
 * （导图布局列宽估算用；`![[file|300]]` 的宽度在解析阶段已写入 `image.width`。）
 */
export function nodeImageWidth(
  node: Pick<LoreNode, 'images'> | null | undefined,
  options?: { defaultWidth?: number }
): number {
  const fallback =
    typeof options?.defaultWidth === 'number' &&
    Number.isFinite(options.defaultWidth) &&
    options.defaultWidth > 0
      ? options.defaultWidth
      : DEFAULT_IMAGE_WIDTH
  let max = 0
  for (const image of node?.images ?? []) {
    const width =
      typeof image?.width === 'number' && Number.isFinite(image.width) && image.width > 0
        ? image.width
        : fallback
    if (width > max) max = width
  }
  return max
}
