/**
 * 设定笔记路径清洗与新建路径校验（CONTRACTS 2.2 / 7.9 P9）。
 *
 * 说明：该文件原属 markdown owner，因交付遗漏并由主流程授权由 store owner 按契约补建；
 * 仅实现契约约定的 3 个导出，不修改其它 core 文件。
 */

/** 文档标题最大长度（字符数；按码点计）。 */
const MAX_DOCUMENT_TITLE_LENGTH = 60
/** 兜底标题（空标题/清洗后为空时使用）。 */
const FALLBACK_DOCUMENT_TITLE = '未命名设定集'
/** 文件名/链接/块语法非法字符：`[\\/:*?"<>|#^[]{}]`。 */
const ILLEGAL_TITLE_CHARS = /[\\/:*?"<>|#^[\]{}]/g
/** 控制字符（C0 与 DEL）。 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g
/** 相对路径段非法字符（Windows 非法字符 + Obsidian 链接/块语法字符 + 控制字符）。 */
const ILLEGAL_SEGMENT_CHARS = /[<>:"|?*#^[\]{}\u0000-\u001f\u007f]/

/**
 * 把任意标题清洗为可安全作为文件名、`# 标题` 行文本与 `[[...]]` 路径段的字符串：
 * - `\` → `/` 后取最后一段（basename）；
 * - 控制字符与 `[\\/:*?"<>|#^[]{}]` 全部替换为 `-`（避免 Windows 非法字符与 Obsidian `# ^ [ ] { }` 语法）；
 * - 连续空白折叠为单空格并 trim；去掉首部 `.` 与尾部 `.`/空格；
 * - 空/`.`/`..` 回落 `'未命名设定集'`；限长 60 字符后再次清理尾部点/空格，空则回落。
 */
export function sanitizeDocumentTitle(title: string): string {
  let value = String(title ?? '').replace(/\\/g, '/')
  const slash = value.lastIndexOf('/')
  if (slash >= 0) value = value.slice(slash + 1)
  value = value.replace(CONTROL_CHARS, '-').replace(ILLEGAL_TITLE_CHARS, '-')
  value = value
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!value || value === '.' || value === '..') return FALLBACK_DOCUMENT_TITLE

  let chars = Array.from(value)
  if (chars.length > MAX_DOCUMENT_TITLE_LENGTH) {
    chars = chars.slice(0, MAX_DOCUMENT_TITLE_LENGTH)
    value = chars
      .join('')
      .replace(/[. ]+$/g, '')
      .trim()
    if (!value || value === '.' || value === '..') return FALLBACK_DOCUMENT_TITLE
  }
  return value
}

/**
 * 规范化相对文件夹路径（相对仓库或设定文件夹）：
 * - `undefined` / `null` / `''` → `''`；
 * - 以 `/`、`\` 开头或形如 `C:` 盘符 → `null`（拒绝绝对路径）；
 * - `\` → `/`，跳过空段与 `.` 段；遇到 `..` 或含非法字符（`<>:"|?*#^[]{}` / 控制字符）的段 → `null`；
 * - 返回 `a/b` 形式。
 */
export function normalizeRelativeFolder(folder: string): string | null {
  if (folder === undefined || folder === null) return ''
  const raw = String(folder).trim()
  if (raw === '') return ''
  if (/^[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw)) return null
  const parts: string[] = []
  for (const segment of raw.replace(/\\/g, '/').split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') return null
    if (ILLEGAL_SEGMENT_CHARS.test(segment)) return null
    parts.push(segment)
  }
  return parts.join('/')
}

/**
 * 计算新建设定笔记的仓库相对路径；任何非法输入返回 `null`（调用方不得写文件、不得改 meta）。
 * 最终断言：路径以 `${settingsFolder}/` 开头、以 `.md` 结尾、各段无 `..` 且不含 `#^[]{}|`。
 */
export function resolveDocumentCreatePath(
  settingsFolder: string,
  folder: string | undefined,
  title: string
): string | null {
  const root = normalizeRelativeFolder(settingsFolder)
  if (root === null || root === '') return null
  const relativeFolder = normalizeRelativeFolder(folder as string)
  if (relativeFolder === null) return null
  const fileName = `${sanitizeDocumentTitle(title)}.md`
  const docPath = [root, relativeFolder, fileName].filter(Boolean).join('/')
  if (!docPath.startsWith(`${root}/`) || !docPath.endsWith('.md')) return null
  const segments = docPath.split('/')
  if (segments.some((segment) => segment === '' || segment === '..' || /[#^[\]{}|]/.test(segment))) {
    return null
  }
  return docPath
}
