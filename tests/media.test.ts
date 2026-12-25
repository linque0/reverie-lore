/**
 * doc-path.ts / media.ts 契约测试（CONTRACTS 2.2）。
 * 说明：两个 core 模块由主流程授权 store owner 在原 markdown 线遗漏后按契约补建；
 * 本测试覆盖标题清洗、相对目录校验、新建路径断言、附件名清洗、扩展名/MIME 与图片宽度。
 */

import { describe, expect, it } from 'vitest'
import {
  normalizeRelativeFolder,
  resolveDocumentCreatePath,
  sanitizeDocumentTitle,
} from '../src/core/doc-path'
import {
  imageMime,
  isImageFileName,
  nodeImageWidth,
  sanitizeAttachmentName,
} from '../src/core/media'
import { parseLoreMarkdown } from '../src/core/markdown-parse'
import { buildNoteLink, parseWikilinks } from '../src/core/wikilinks'
import type { LoreImageRef } from '../src/core/types'

const FORBIDDEN_OUTPUT = /[\\/:*?"<>|#^[\]{}\u0000-\u001f\u007f]/

function image(width: number | null): LoreImageRef {
  return { alt: '', target: 'x.png', embed: true, width, raw: '![[x.png]]' }
}

describe('doc-path：sanitizeDocumentTitle', () => {
  it('取 basename、替换非法字符、折叠空白、去首尾点/空格、空值回落', () => {
    expect(sanitizeDocumentTitle('../x')).toBe('x')
    expect(sanitizeDocumentTitle('a/b')).toBe('b')
    expect(sanitizeDocumentTitle('a\\b\\c')).toBe('c')
    expect(sanitizeDocumentTitle('设定:1')).toBe('设定-1')
    expect(sanitizeDocumentTitle('  多   余   空白  ')).toBe('多 余 空白')
    expect(sanitizeDocumentTitle('.hidden')).toBe('hidden')
    expect(sanitizeDocumentTitle('a. . ')).toBe('a')
    expect(sanitizeDocumentTitle('')).toBe('未命名设定集')
    expect(sanitizeDocumentTitle('   ')).toBe('未命名设定集')
    expect(sanitizeDocumentTitle('.')).toBe('未命名设定集')
    expect(sanitizeDocumentTitle('..')).toBe('未命名设定集')
    expect(sanitizeDocumentTitle('///')).toBe('未命名设定集')
    expect(sanitizeDocumentTitle('a\nb\tc')).toBe('a-b-c')
  })

  it('清洗 Obsidian 链接/块语法字符 # ^ [ ] { } 以及 Windows 非法字符', () => {
    for (const raw of ['C#', 'a ^b', '[x]', '{y}', 'a*b?c"d<e>f|g', 'a:b/c\\d']) {
      const clean = sanitizeDocumentTitle(raw)
      expect(clean).not.toMatch(FORBIDDEN_OUTPUT)
      expect(clean.length).toBeGreaterThan(0)
    }
    expect(sanitizeDocumentTitle('C#')).toBe('C-')
    expect(sanitizeDocumentTitle('a ^b')).toBe('a -b')
    expect(sanitizeDocumentTitle('[x]')).toBe('-x-')
    expect(sanitizeDocumentTitle('{y}')).toBe('-y-')
  })

  it('限长 60 字符并在截断后清理尾部点/空格（空则回落）', () => {
    const long = '长'.repeat(100)
    expect(Array.from(sanitizeDocumentTitle(long))).toHaveLength(60)
    const dotted = `${'a'.repeat(58)}..${'b'.repeat(20)}`
    const clean = sanitizeDocumentTitle(dotted)
    expect(Array.from(clean).length).toBeLessThanOrEqual(60)
    expect(clean.endsWith('.')).toBe(false)
    expect(clean.endsWith(' ')).toBe(false)
    expect(sanitizeDocumentTitle(`${'.'.repeat(5)}${'x'.repeat(70)}`)).toBe('x'.repeat(60))
  })

  it('清洗结果写入 `# 标题` 后不会被解析为块 ID，标题文本与清洗结果一致', () => {
    for (const raw of ['C#', 'a ^b', '[x]', '{y}', '标题 #1 ^id', 'a'.repeat(90)]) {
      const clean = sanitizeDocumentTitle(raw)
      const text = `# ${clean}\n`
      const parsed = parseLoreMarkdown(text, { titleMode: 'none' })
      expect(parsed.nodes).toHaveLength(1)
      const heading = parsed.nodes[0]
      expect(heading.blockType).toBe('heading')
      expect(heading.rawLevel).toBe(1)
      expect(heading.blockId).toBeNull()
      expect(heading.markdown).toBe(clean)
      // lone-h1 模式：标题文本等于清洗结果
      const asTitle = parseLoreMarkdown(text, { titleMode: 'lone-h1' })
      expect(asTitle.titleLine).toBe(`# ${clean}`)
      expect(asTitle.title).toBe(clean)
    }
  })
})

describe('doc-path：normalizeRelativeFolder / resolveDocumentCreatePath', () => {
  it('规范化相对目录；拒绝绝对路径、盘符、.. 与非法字符', () => {
    expect(normalizeRelativeFolder('')).toBe('')
    expect(normalizeRelativeFolder(undefined as unknown as string)).toBe('')
    expect(normalizeRelativeFolder('.')).toBe('')
    expect(normalizeRelativeFolder('./a/./b')).toBe('a/b')
    expect(normalizeRelativeFolder('a\\b\\c')).toBe('a/b/c')
    expect(normalizeRelativeFolder('分卷/一')).toBe('分卷/一')
    expect(normalizeRelativeFolder('../x')).toBeNull()
    expect(normalizeRelativeFolder('a/../b')).toBeNull()
    expect(normalizeRelativeFolder('a/..')).toBeNull()
    expect(normalizeRelativeFolder('/abs')).toBeNull()
    expect(normalizeRelativeFolder('\\abs')).toBeNull()
    expect(normalizeRelativeFolder('C:/abs')).toBeNull()
    expect(normalizeRelativeFolder('c:rel')).toBeNull()
    expect(normalizeRelativeFolder('a#b')).toBeNull()
    expect(normalizeRelativeFolder('a^b')).toBeNull()
    expect(normalizeRelativeFolder('a[1]')).toBeNull()
    expect(normalizeRelativeFolder('a{b}')).toBeNull()
    expect(normalizeRelativeFolder('a:b')).toBeNull()
    expect(normalizeRelativeFolder('a\u0000b')).toBeNull()
  })

  it('生成安全的新建文档路径并做最终断言', () => {
    expect(resolveDocumentCreatePath('设定', undefined, '新集')).toBe('设定/新集.md')
    expect(resolveDocumentCreatePath('设定', '', '新集')).toBe('设定/新集.md')
    expect(resolveDocumentCreatePath('设定', '分卷/一', ' 子目录集 ')).toBe('设定/分卷/一/子目录集.md')
    expect(resolveDocumentCreatePath('世界/设定', './分卷', 'C#')).toBe('世界/设定/分卷/C-.md')
    expect(resolveDocumentCreatePath('设定', undefined, '')).toBe('设定/未命名设定集.md')
    expect(resolveDocumentCreatePath('设定', undefined, '../危险/标题')).toBe('设定/标题.md')
    // 非法输入 → null
    expect(resolveDocumentCreatePath('设定', '../x', '标题')).toBeNull()
    expect(resolveDocumentCreatePath('设定', '/abs', '标题')).toBeNull()
    expect(resolveDocumentCreatePath('设定', 'C:/abs', '标题')).toBeNull()
    expect(resolveDocumentCreatePath('设定', 'a#b', '标题')).toBeNull()
    expect(resolveDocumentCreatePath('', undefined, '标题')).toBeNull()
    expect(resolveDocumentCreatePath('/', undefined, '标题')).toBeNull()
    expect(resolveDocumentCreatePath('../设定', undefined, '标题')).toBeNull()
  })

  it('生成的路径作为笔记链接时 linkpath 可被 parseWikilinks 完整解析（不截断）', () => {
    for (const title of ['C#', 'a ^b', '[x]', '{y}', '标题 #1']) {
      const path = resolveDocumentCreatePath('设定', '分卷', title) as string
      expect(path.startsWith('设定/分卷/')).toBe(true)
      const link = buildNoteLink(path, '设定/源.md', { alias: '别名' })
      const parsed = parseWikilinks(link)
      expect(parsed).toHaveLength(1)
      expect(parsed[0].linkpath).toBe(path.replace(/\.md$/i, ''))
      expect(parsed[0].alias).toBe('别名')
      expect(parsed[0].subpath).toBeNull()
    }
  })
})

describe('media：附件名 / 扩展名 / MIME / 图片宽度', () => {
  it('isImageFileName / imageMime 按 IMAGE_EXTS 小写比较', () => {
    for (const name of ['a.png', 'A.JPG', 'a.jpeg', 'a.gif', 'a.webp', 'a.svg', 'a.bmp', 'a.avif', 'dir/a.PNG']) {
      expect(isImageFileName(name)).toBe(true)
    }
    for (const name of ['a.exe', 'a.md', 'a.txt', 'png', 'a.', '', 'a.png.txt']) {
      expect(isImageFileName(name)).toBe(false)
    }
    expect(imageMime('a.png')).toBe('image/png')
    expect(imageMime('a.JPG')).toBe('image/jpeg')
    expect(imageMime('a.jpeg')).toBe('image/jpeg')
    expect(imageMime('a.gif')).toBe('image/gif')
    expect(imageMime('a.webp')).toBe('image/webp')
    expect(imageMime('a.svg')).toBe('image/svg+xml')
    expect(imageMime('a.bmp')).toBe('image/bmp')
    expect(imageMime('a.avif')).toBe('image/avif')
    expect(imageMime('a.exe')).toBe('application/octet-stream')
    expect(imageMime('无扩展名')).toBe('application/octet-stream')
  })

  it('sanitizeAttachmentName：取 basename、替换 # ^ [ ] { } 等非法字符、去前导点、限长保留扩展名、空名回落', () => {
    expect(sanitizeAttachmentName('a/b/c.png')).toBe('c.png')
    expect(sanitizeAttachmentName('a\\b\\c.png')).toBe('c.png')
    expect(sanitizeAttachmentName('图片 #1.png')).toBe('图片 -1.png')
    expect(sanitizeAttachmentName('a:b*c?.png')).toBe('a-b-c-.png')
    // 逻辑删除：] 与 { 相邻，各自替换为 '-' → 出现连续 '--'
    expect(sanitizeAttachmentName('a^b[c]{d}.png')).toBe('a-b-c--d-.png')
    expect(sanitizeAttachmentName('../evil.png')).toBe('evil.png')
    expect(sanitizeAttachmentName('.hidden.png')).toBe('hidden.png')
    expect(sanitizeAttachmentName('  空格.png  ')).toBe('空格.png')
    expect(sanitizeAttachmentName('a\nb.png')).toBe('a-b.png')

    const longName = `${'x'.repeat(120)}.png`
    const cleaned = sanitizeAttachmentName(longName)
    expect(Array.from(cleaned).length).toBeLessThanOrEqual(80)
    expect(cleaned.endsWith('.png')).toBe(true)
    expect(cleaned.startsWith('xxx')).toBe(true)

    const longNoExt = 'y'.repeat(200)
    const cleaned2 = sanitizeAttachmentName(longNoExt)
    expect(Array.from(cleaned2).length).toBeLessThanOrEqual(80)

    expect(sanitizeAttachmentName('')).toMatch(/^image-\d+$/)
    expect(sanitizeAttachmentName('///')).toMatch(/^image-\d+$/)
    expect(sanitizeAttachmentName('#^[]{}.png')).not.toMatch(FORBIDDEN_OUTPUT)
  })

  it('nodeImageWidth：取 images 中 width ?? defaultWidth 的最大值；无图片返回 0', () => {
    expect(nodeImageWidth(null)).toBe(0)
    expect(nodeImageWidth({ images: [] })).toBe(0)
    expect(nodeImageWidth({ images: [image(300), image(null)] })).toBe(300)
    expect(nodeImageWidth({ images: [image(null)] })).toBe(240)
    expect(nodeImageWidth({ images: [image(null)] }, { defaultWidth: 100 })).toBe(100)
    expect(nodeImageWidth({ images: [image(180), image(120)] }, { defaultWidth: 100 })).toBe(180)
    expect(nodeImageWidth({ images: [image(0), image(50)] })).toBe(240)
  })
})
