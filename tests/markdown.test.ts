/**
 * Markdown 解析 / 序列化 / 块 ID 回归测试（owner: markdown）。
 * 覆盖：真实笔记夹具回归（浮世地域集 / 恋爱请在世界毁灭后）、parse→serialize→parse 语义往返、
 * 块 ID 往返与重复降级、标题模式、内容级不变式 I6、导入解析、子树/剪贴板序列化。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  appendBlockId,
  collectBlockIds,
  createBlockId,
  extractBlockId,
  isGeneratedBlockId,
  isValidBlockId,
  nodeMetaKey,
  nodeUiKey,
  parseNodeMetaKey,
  parseUiKey,
  weakNodeKey,
} from '../src/core/block-id'
import {
  expandIndentCols,
  extractMarkdownTitle,
  parseLoreImport,
  parseLoreMarkdown,
  splitSourceLines,
  validateLoreNodeContent,
} from '../src/core/markdown-parse'
import {
  serializeClipboardMarkdown,
  serializeLoreDocument,
  serializeLoreNodeLine,
  serializeNodeSubtreeMarkdown,
} from '../src/core/markdown-serialize'
import type {
  LoreBlockType,
  LoreDocument,
  LoreDocumentStats,
  LoreHeadingLevel,
  LoreMeta,
  LoreNode,
  LoreNodeIndex,
  ParsedLoreMarkdown,
} from '../src/core/types'

const FIXTURES_DIR = fileURLToPath(new URL('./fixtures/', import.meta.url))

/** 仅在 dir 内读取单层文件名；拒绝路径分隔符与 `..`，避免路径穿越。 */
function safeReadInside(dir: string, fileName: string): string | null {
  if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) return null
  const base = resolve(dir)
  const full = resolve(base, fileName)
  if (full === base || !full.startsWith(base + sep)) return null
  if (!existsSync(full)) return null
  return readFileSync(full, 'utf8')
}

/** 真实笔记夹具：优先 `LORE_TEST_NOTES_DIR`（临时副本），否则使用 tests/fixtures 下副本。 */
function loadRealNote(realName: string, fixtureName: string): string {
  const envDir = process.env.LORE_TEST_NOTES_DIR
  if (envDir) {
    const fromEnv = safeReadInside(envDir, realName)
    if (fromEnv !== null) return fromEnv
  }
  const fromFixture = safeReadInside(FIXTURES_DIR, fixtureName)
  if (fromFixture === null) throw new Error(`缺少测试夹具：${fixtureName}`)
  return fromFixture
}

const FUSHI_PATH = '设定/浮世地域集.md'
const LIANAI_PATH = '设定/恋爱请在世界毁灭后.md'

function makeDoc(
  text: string,
  parsed: ParsedLoreMarkdown,
  docPath: string,
  basename: string,
  keepEmptyItems = true
): LoreDocument {
  return {
    docPath,
    basename,
    title: parsed.title ?? basename,
    titleSource: parsed.titleSource,
    titleLine: parsed.titleLine,
    nodes: parsed.nodes,
    stats: parsed.stats,
    source: {
      text,
      eol: parsed.eol,
      endsWithNewline: parsed.endsWithNewline,
      trailingBlankLines: parsed.trailingBlankLines,
      hash: parsed.hash,
      tabSize: 4,
      keepEmptyItems,
      loadedAt: 0,
      mtime: null,
      size: null,
    },
    warnings: parsed.warnings,
  }
}

function makeIndex(nodes: LoreNode[]): LoreNodeIndex {
  const byId = new Map<string, LoreNode>()
  const children = new Map<string | null, LoreNode[]>()
  for (const node of nodes) {
    byId.set(node.uid, node)
    const list = children.get(node.parentId)
    if (list) list.push(node)
    else children.set(node.parentId, [node])
  }
  for (const list of children.values()) list.sort((a, b) => a.sortOrder - b.sortOrder)
  return { byId, children, roots: children.get(null) ?? [], live: nodes }
}

function nodeAtLine(doc: ParsedLoreMarkdown, lineNo1Based: number): LoreNode {
  const node = doc.nodes.find((n) => n.source.lineStart === lineNo1Based - 1)
  if (!node) throw new Error(`第 ${lineNo1Based} 行没有对应节点`)
  return node
}

function parentOf(doc: ParsedLoreMarkdown, node: LoreNode): LoreNode | null {
  if (!node.parentId) return null
  return doc.nodes.find((n) => n.uid === node.parentId) ?? null
}

function semanticSignature(doc: ParsedLoreMarkdown): Array<Record<string, unknown>> {
  return doc.nodes.map((n) => ({
    parentId: n.parentId,
    sortOrder: n.sortOrder,
    blockType: n.blockType,
    heading: n.heading,
    rawLevel: n.rawLevel,
    markdown: n.markdown,
    blockId: n.blockId,
  }))
}

function emptyStats(): LoreDocumentStats {
  return {
    total: 0,
    roots: 0,
    maxDepth: 0,
    bullets: 0,
    empties: 0,
    quotes: 0,
    headings: 0,
    images: 0,
    texts: 0,
    h1Count: 0,
    lineCount: 0,
  }
}

/* ============================================================================
 * 一、基础行工具
 * ========================================================================== */

describe('splitSourceLines / expandIndentCols / extractMarkdownTitle', () => {
  it('splitSourceLines 处理空串、LF/CRLF、末尾换行与末尾空行', () => {
    expect(splitSourceLines('')).toEqual({ lines: [], eol: '\n', endsWithNewline: false })
    expect(splitSourceLines('a')).toEqual({ lines: ['a'], eol: '\n', endsWithNewline: false })
    expect(splitSourceLines('a\n')).toEqual({ lines: ['a'], eol: '\n', endsWithNewline: true })
    expect(splitSourceLines('a\nb')).toEqual({ lines: ['a', 'b'], eol: '\n', endsWithNewline: false })
    expect(splitSourceLines('a\r\nb\r\n')).toEqual({
      lines: ['a', 'b'],
      eol: '\r\n',
      endsWithNewline: true,
    })
    expect(splitSourceLines('a\n\n')).toEqual({ lines: ['a', ''], eol: '\n', endsWithNewline: true })
    expect(splitSourceLines('\n')).toEqual({ lines: [''], eol: '\n', endsWithNewline: true })
    // eol 取首次出现的换行类型
    expect(splitSourceLines('a\nb\r\nc').eol).toBe('\n')
    expect(splitSourceLines('a\r\nb\nc').eol).toBe('\r\n')
  })

  it('expandIndentCols：Tab 按 4 列停靠（可配置）', () => {
    expect(expandIndentCols('')).toBe(0)
    expect(expandIndentCols('  ')).toBe(2)
    expect(expandIndentCols('\t')).toBe(4)
    expect(expandIndentCols('\t    ')).toBe(8)
    expect(expandIndentCols('\t        ')).toBe(12)
    expect(expandIndentCols(' \t')).toBe(4)
    expect(expandIndentCols('\t\t')).toBe(8)
    expect(expandIndentCols('\t ', 2)).toBe(3)
    expect(expandIndentCols('', 4)).toBe(0)
  })

  it('extractMarkdownTitle：去 #、块 ID、行内格式与双链括号', () => {
    expect(extractMarkdownTitle('# [[恋爱请在世界毁灭后]]')).toBe('恋爱请在世界毁灭后')
    expect(extractMarkdownTitle('# ***现实模版***')).toBe('现实模版')
    expect(extractMarkdownTitle('# 标题 ^rl-abc123')).toBe('标题')
    expect(extractMarkdownTitle('## 二级标题')).toBe('二级标题')
    expect(extractMarkdownTitle('# **粗体** 与 *斜体*')).toBe('粗体 与 斜体')
    expect(extractMarkdownTitle('#')).toBe('')
  })
})

/* ============================================================================
 * 二、块 ID 与持久键
 * ========================================================================== */

describe('block-id', () => {
  it('createBlockId 生成 rl- + 6 位 base36 小写并避开 existing', () => {
    const first = createBlockId(undefined, () => 0)
    expect(first).toBe('rl-000000')
    expect(isGeneratedBlockId(first)).toBe(true)
    expect(isGeneratedBlockId('rl-abc123')).toBe(true)
    expect(isGeneratedBlockId('rl-ABC123')).toBe(false)
    expect(isGeneratedBlockId('lingneng')).toBe(false)
    expect(isGeneratedBlockId('rl-abc12')).toBe(false)
    expect(isGeneratedBlockId(null)).toBe(false)

    let n = 0
    const collisionSafe = createBlockId(['^rl-000000'], () => {
      const v = n < 6 ? 0 : 1 / 36
      n++
      return v
    })
    expect(collisionSafe).toBe('rl-111111')

    // random 返回 1 时夹紧到最后一个字符，不产生越界
    expect(createBlockId(undefined, () => 1)).toBe('rl-zzzzzz')
  })

  it('createBlockId 64 次冲突后抛错', () => {
    const existing = Array.from({ length: 4 }, () => 'rl-000000')
    expect(() => createBlockId(existing, () => 0)).toThrow(/无法生成唯一块 ID/)
  })

  it('isValidBlockId / extractBlockId / appendBlockId', () => {
    expect(isValidBlockId('lingneng')).toBe(true)
    expect(isValidBlockId('rl-a1b2c3')).toBe(true)
    expect(isValidBlockId('bad_id')).toBe(false)
    expect(isValidBlockId('a b')).toBe(false)
    expect(isValidBlockId('')).toBe(false)
    expect(isValidBlockId(null)).toBe(false)

    expect(extractBlockId('【灵能】 ^lingneng')).toEqual({ inline: '【灵能】', blockId: 'lingneng' })
    expect(extractBlockId('【灵能】 ^lingneng   ')).toEqual({ inline: '【灵能】', blockId: 'lingneng' })
    expect(extractBlockId('a ^b ^c')).toEqual({ inline: 'a ^b', blockId: 'c' })
    expect(extractBlockId('^only')).toEqual({ inline: '', blockId: 'only' })
    expect(extractBlockId('foo^bar')).toEqual({ inline: 'foo^bar', blockId: null })
    expect(extractBlockId('  plain text  ')).toEqual({ inline: 'plain text', blockId: null })
    expect(extractBlockId('x ^bad_id')).toEqual({ inline: 'x ^bad_id', blockId: null })
    expect(extractBlockId('')).toEqual({ inline: '', blockId: null })

    expect(appendBlockId('长明共和国', 'rl-a1b2c3')).toBe('长明共和国 ^rl-a1b2c3')
    expect(appendBlockId('', 'rl-a1b2c3')).toBe('^rl-a1b2c3')
    expect(appendBlockId('  ', 'rl-a1b2c3')).toBe('^rl-a1b2c3')
    expect(appendBlockId('长明共和国', null)).toBe('长明共和国')
    expect(appendBlockId('长明共和国', '')).toBe('长明共和国')
    expect(appendBlockId('x', '^rl-a1b2c3')).toBe('x ^rl-a1b2c3')
  })

  it('collectBlockIds / nodeMetaKey / parseNodeMetaKey', () => {
    const ids = collectBlockIds('a ^lingneng\nb\nc ^rl-a1b2c3  \nd foo^bar')
    expect([...ids].sort()).toEqual(['lingneng', 'rl-a1b2c3'])
    expect(collectBlockIds('no ids').size).toBe(0)

    expect(nodeMetaKey('设定/浮世地域集.md', 'lingneng')).toBe('设定/浮世地域集.md#lingneng')
    expect(parseNodeMetaKey('设定/浮世地域集.md#lingneng')).toEqual({
      docPath: '设定/浮世地域集.md',
      blockId: 'lingneng',
    })
    expect(parseNodeMetaKey('a#b#c')).toEqual({ docPath: 'a#b', blockId: 'c' })
    expect(parseNodeMetaKey('#abc')).toBeNull()
    expect(parseNodeMetaKey('abc#')).toBeNull()
    expect(parseNodeMetaKey('abc')).toBeNull()
  })

  it('weakNodeKey / nodeUiKey / parseUiKey', () => {
    const weak = weakNodeKey([0, 2, 1], '长明共和国')
    expect(weak).toMatch(/^w:[0-9a-f]{8}$/)
    expect(weak).toBe(weakNodeKey([0, 2, 1], '长明共和国'))
    expect(weak).not.toBe(weakNodeKey([0, 2, 2], '长明共和国'))
    expect(weak).not.toBe(weakNodeKey([0, 2, 1], '虚构国度'))

    expect(nodeUiKey({ blockId: 'lingneng', text: 'x' }, [0])).toBe('b:lingneng')
    expect(nodeUiKey({ blockId: null, text: '长明共和国' }, [0, 2, 1])).toBe(weak)

    expect(parseUiKey('b:lingneng')).toEqual({ kind: 'b', value: 'lingneng' })
    expect(parseUiKey('w:deadbeef')).toEqual({ kind: 'w', value: 'deadbeef' })
    expect(parseUiKey('b:')).toBeNull()
    expect(parseUiKey('x:abc')).toBeNull()
    expect(parseUiKey('')).toBeNull()
  })
})

/* ============================================================================
 * 三、真实笔记回归：浮世地域集
 * ========================================================================== */

describe('真实笔记回归：浮世地域集.md', () => {
  const fushiText = loadRealNote('浮世地域集.md', 'fushi.md')
  const doc = parseLoreMarkdown(fushiText, { docPath: FUSHI_PATH })

  it('文件事实：102637 字节 / 1036 行 / LF / 无 BOM / 末尾无换行', () => {
    expect(Buffer.byteLength(fushiText, 'utf8')).toBe(102637)
    expect(fushiText.includes('\r')).toBe(false)
    expect(fushiText.charCodeAt(0)).not.toBe(0xfeff)
    expect(fushiText.endsWith('\n')).toBe(false)
    expect(fushiText.split('\n').length).toBe(1036)
    expect(doc.eol).toBe('\n')
    expect(doc.endsWithNewline).toBe(false)
    expect(doc.trailingBlankLines).toBe(0)
  })

  it('标题模式 auto → none；统计口径符合基线', () => {
    expect(doc.titleMode).toBe('none')
    expect(doc.title).toBeNull()
    expect(doc.titleLine).toBeNull()
    expect(doc.titleSource).toBe('filename')
    expect(doc.warnings).toEqual([])
    expect(doc.stats).toEqual({
      total: 1031,
      roots: 3,
      maxDepth: 9,
      bullets: 1010,
      empties: 6,
      quotes: 3,
      headings: 3,
      images: 9,
      texts: 0,
      h1Count: 3,
      lineCount: 1036,
    })
  })

  it('3 个 H1 根节点：现实模版 / 虚构国度 / 设定', () => {
    const roots = doc.nodes.filter((n) => n.parentId === null)
    expect(roots.map((n) => n.text)).toEqual(['现实模版', '虚构国度', '设定'])
    expect(roots.map((n) => n.source.lineStart)).toEqual([1, 790, 920])
    for (const root of roots) {
      expect(root.blockType).toBe('heading')
      expect(root.heading).toBe(1)
      expect(root.rawLevel).toBe(1)
      expect(root.depth).toBe(0)
      expect(root.uid).toMatch(/^n\d+$/)
    }
    expect(roots.map((n) => n.sortOrder)).toEqual([0, 1000, 2000])
    expect(roots.map((n) => n.source.blankBefore)).toEqual([1, 1, 1])
  })

  it('Tab=4 父子关系（明澜市 / 长明等 6 项 / 谋易）', () => {
    const minglan = nodeAtLine(doc, 9)
    expect(minglan.text).toBe('明澜市')
    expect(parentOf(doc, minglan)?.text).toBe('东部经济特区')
    expect(minglan.depth).toBe(5)

    for (const lineNo of [504, 505, 506, 507, 508, 509]) {
      const node = nodeAtLine(doc, lineNo)
      expect(parentOf(doc, node)?.text).toBe('恒常席位')
      expect(node.depth).toBe(7)
    }

    const mouyi = nodeAtLine(doc, 523)
    expect(mouyi.text).toBe('谋易')
    expect(parentOf(doc, mouyi)?.text).toBe('势力')
    expect(mouyi.depth).toBe(3)
  })

  it('空列表项保留为 blockType:empty（6 个）', () => {
    const emptyLines = doc.nodes
      .filter((n) => n.blockType === 'empty')
      .map((n) => n.source.lineStart + 1)
    expect(emptyLines).toEqual([10, 629, 632, 659, 919, 1036])
    for (const lineNo of emptyLines) {
      const node = nodeAtLine(doc, lineNo)
      expect(node.blockType).toBe('empty')
      expect(node.markdown).toBe('')
      expect(node.heading).toBe(0)
      expect(node.html).toBe('')
    }
  })

  it('引用行：41-42 合并为一个 quote 节点，442、600 各自成节点', () => {
    const quotes = doc.nodes.filter((n) => n.blockType === 'quote')
    expect(quotes.map((q) => [q.source.lineStart + 1, q.source.lineEnd + 1])).toEqual([
      [41, 43],
      [442, 443],
      [600, 601],
    ])
    const merged = quotes[0]
    expect(merged.markdown.split('\n')).toHaveLength(2)
    expect(merged.markdown.split('\n')[0]).toBe('**续国院档案摘录《关于神性社会的不可行性报告》：**')
    expect(merged.markdown.split('\n')[1].startsWith('“如果承认伟力合理')).toBe(true)
    expect(merged.markdown.split('\n')[1].startsWith(' ')).toBe(false)
    expect(merged.source.rawLines).toEqual(fushiText.split('\n').slice(40, 42))
    expect(merged.html).toContain('<br>')
    expect(merged.html).not.toContain('****')
    expect(quotes[1].source.rawLines).toHaveLength(1)
    expect(quotes[2].markdown.startsWith('永戍环垣严格的土地开发政策')).toBe(true)
  })

  it('独立图片行：9 个 image 节点挂到正确父节点', () => {
    const images = doc.nodes.filter((n) => n.blockType === 'image')
    expect(images).toHaveLength(9)
    const expected: Array<[number, number, string]> = [
      [107, 101, '局徽：监察之眼（对外：九州共识传媒）'],
      [128, 127, '寓意： 象征情报网络如根系般深入地下的每一个角落，从混沌中汲取信息，转化为可视的数据。'],
      [138, 129, '三科：若木 —— 隐秘办事科'],
      [148, 139, '四科：扶桑 —— 武装镇暴科'],
      [158, 149, '常识塑造处：北斗'],
      [168, 159, '后勤维护处：堙洪'],
      [188, 179, '下层决策室：幽荧'],
      [198, 189, '设备研发处：天工'],
      [209, 199, '境外行动处：山海'],
    ]
    for (const [imgLine, parentLine, parentText] of expected) {
      const img = nodeAtLine(doc, imgLine)
      expect(img.blockType).toBe('image')
      expect(img.heading).toBe(0)
      expect(img.rawLevel).toBeNull()
      expect(img.images).toHaveLength(1)
      expect(img.images[0].embed).toBe(false)
      expect(img.images[0].alt).toBe('image-1')
      expect(img.images[0].target.startsWith('https://api2.mubu.com/v3/document_image/')).toBe(true)
      expect(img.markdown).toBe(`![image-1](${img.images[0].target})`)
      expect(img.text).toBe('image-1')
      expect(img.html).toContain('<img class="rl-image"')
      expect(img.html).toContain('src="https://api2.mubu.com/v3/document_image/')
      const parent = parentOf(doc, img)
      expect(parent?.source.lineStart).toBe(parentLine - 1)
      expect(parent?.text).toBe(parentText)
      // 图片是叶子：没有子节点
      expect(doc.nodes.some((n) => n.parentId === img.uid)).toBe(false)
    }
  })

  it('列表内 ### 标题（75 行）与行内格式', () => {
    const n75 = nodeAtLine(doc, 75)
    expect(n75.blockType).toBe('bullet')
    expect(n75.heading).toBe(3)
    expect(n75.markdown).toBe('**阶级划分（以火焰热度命名）：**')
    expect(n75.text).toBe('阶级划分（以火焰热度命名）：')
    expect(serializeLoreNodeLine(n75, 8)).toBe('        - ### **阶级划分（以火焰热度命名）：**')

    expect(nodeAtLine(doc, 2).text).toBe('现实模版')
    expect(nodeAtLine(doc, 2).html).toContain('<strong><em>现实模版</em></strong>')

    const n103 = nodeAtLine(doc, 103)
    expect(n103.text.startsWith('形态描述： * 外层： 为正八边形')).toBe(true)
    expect(n103.text).not.toContain('**')
    expect(n103.html).toContain('<strong>形态描述：</strong> * <strong>外层：</strong>')

    const n933 = nodeAtLine(doc, 933)
    expect(n933.text).toBe('本质： 它是“逻辑的真空”。在这里， $1+1=2$ 不一定成立，苹果不一定落地。')
    expect(n933.html).not.toContain('****')
    expect(n933.html).toContain('<strong>本质：</strong>')
    expect(n933.html).toContain('<strong>“逻辑的真空”</strong>')
    expect(n933.html).toContain('$1+1=2$')

    // 371 行 ***组织理念：复古与解放**（三开两闭，沿用桌面端正则优先级）
    const n371 = nodeAtLine(doc, 371)
    expect(n371.text).toBe('*组织理念：复古与解放')
    expect(n371.html).toContain('<strong>组织理念：复古与解放</strong>')

    // 373 行相邻粗体
    const n373 = nodeAtLine(doc, 373)
    expect(n373.markdown).toBe(
      '**目标：****“重连天通”**。撕开现实的帷幕，让灵气（异象）回归，让神话重临，让人类重新拥有修炼成神的机会。'
    )
    expect(n373.text.startsWith('目标：“重连天通”。')).toBe(true)
  })

  it('双链与已有块 ID（^lingneng）', () => {
    const n403 = nodeAtLine(doc, 403)
    expect(n403.markdown).toBe('[[大静默]]')
    expect(n403.html).toContain('class="rl-link"')
    expect(n403.html).toContain('data-linkpath="大静默"')
    expect(n403.html).toContain('data-subpath=""')
    expect(n403.html).toContain('data-rl-link="1"')
    expect(n403.html).toContain('contenteditable="false"')
    expect(n403.html).toContain('>大静默</span>')

    const n406 = nodeAtLine(doc, 406)
    expect(n406.markdown).toContain('[[恋爱请在世界毁灭后]]')
    expect(n406.html).toContain('data-linkpath="恋爱请在世界毁灭后"')

    const n554 = nodeAtLine(doc, 554)
    expect(n554.markdown).toContain('[[#^lingneng|【灵能】]]')
    expect(n554.html).toContain('data-linkpath=""')
    expect(n554.html).toContain('data-subpath="^lingneng"')
    expect(n554.html).toContain('>【灵能】</span>')
    expect(n554.text).toContain('【灵能】')

    const n628 = nodeAtLine(doc, 628)
    expect(n628.blockId).toBe('lingneng')
    expect(n628.uid).toBe('b:lingneng')
    expect(n628.markdown).toBe('【灵能】')
    expect(n628.text).toBe('【灵能】')
    expect(serializeLoreNodeLine(n628, 4)).toBe('    - 【灵能】 ^lingneng')
  })

  it('meta 水合（不水合 heading；拷贝 tags 数组）', () => {
    const tags = ['能力', '体系']
    const meta: LoreMeta = {
      nodes: {
        '设定/浮世地域集.md#lingneng': { tags, kind: 'power', heading: 2 },
      },
      tagMeta: {},
      relations: [],
    }
    const hydrated = parseLoreMarkdown(fushiText, { docPath: FUSHI_PATH, meta })
    const n628 = nodeAtLine(hydrated, 628)
    expect(n628.tags).toEqual(['能力', '体系'])
    expect(n628.tags).not.toBe(tags)
    expect(n628).not.toHaveProperty('weight')
    expect(n628.kind).toBe('power')
    expect(n628.heading).toBe(0)
    // 原 meta 不被修改
    expect(meta.nodes['设定/浮世地域集.md#lingneng'].tags).toEqual(['能力', '体系'])
    // 其它节点不水合
    expect(nodeAtLine(hydrated, 4).tags).toEqual([])
  })

  it('不安全外链（http://file/... 439 行）不产生 <a>/href', () => {
    const n439 = nodeAtLine(doc, 439)
    expect(n439.markdown).toContain('[3](http://file/')
    expect(n439.markdown).toContain('[4](http://file/')
    expect(n439.html).not.toContain('<a ')
    expect(n439.html).not.toContain('href=')
    expect(n439.html).toContain('class="rl-link is-unsupported"')
    expect(n439.html).toContain('data-md="[3](http://file/')
    expect(n439.html).toContain('>3</span>')
  })

  it('未修改往返字节级一致', () => {
    const loreDoc = makeDoc(fushiText, doc, FUSHI_PATH, '浮世地域集')
    expect(serializeLoreDocument(loreDoc)).toBe(fushiText)
  })

  it('每个节点满足内容级不变式 I6', () => {
    for (const node of doc.nodes) {
      expect(validateLoreNodeContent(node), `${node.uid} @ line ${node.source.lineStart + 1}`).toEqual([])
    }
  })

  it('整篇规范化后重解析：结构/文本/块 ID 等价，且每条规范行可往返', () => {
    const loreDoc = makeDoc(fushiText, doc, FUSHI_PATH, '浮世地域集')
    const normalized = serializeLoreDocument(loreDoc, { preserveRaw: false })
    expect(normalized.endsWith('\n')).toBe(true)
    const reparsed = parseLoreMarkdown(normalized, { docPath: FUSHI_PATH })
    expect(semanticSignature(reparsed)).toEqual(semanticSignature(doc))
    expect(reparsed.stats.total).toBe(doc.stats.total)
    for (const node of reparsed.nodes) {
      expect(validateLoreNodeContent(node)).toEqual([])
    }
    // 幂等：再次规范化输出一致
    const normalized2 = serializeLoreDocument(makeDoc(normalized, reparsed, FUSHI_PATH, '浮世地域集'), {
      preserveRaw: false,
    })
    expect(normalized2).toBe(normalized)
  })

  it('懒生成块 ID：仅追加到目标行行尾，其它行字节不变，重解析复用已有 ID', () => {
    const lines = fushiText.split('\n')
    const targetLine = 3 // 第 4 行：- **长明共和国**
    expect(lines[targetLine]).toBe('- **长明共和国**')
    const newId = 'rl-a1b2c3'
    expect(extractBlockId(lines[targetLine]).blockId).toBeNull()
    lines[targetLine] = appendBlockId(lines[targetLine], newId)
    const mutated = lines.join('\n')
    expect(mutated).not.toBe(fushiText)
    const originLines = fushiText.split('\n')
    expect(mutated.split('\n').filter((l, idx) => l !== originLines[idx])).toHaveLength(1)

    const reparsed = parseLoreMarkdown(mutated, { docPath: FUSHI_PATH })
    const node = nodeAtLine(reparsed, 4)
    expect(node.blockId).toBe(newId)
    expect(node.uid).toBe(`b:${newId}`)
    expect(node.markdown).toBe('**长明共和国**')
    expect(node.text).toBe('长明共和国')
    expect(nodeAtLine(reparsed, 628).blockId).toBe('lingneng')
    expect(reparsed.stats.total).toBe(doc.stats.total)
    expect(reparsed.warnings).toEqual([])
    // 再次规范写回该行保留块 ID
    expect(serializeLoreNodeLine(node, 0)).toBe(`- **长明共和国** ^${newId}`)
  })

  it('keepEmptyItems=false 时丢空列表项，节点数 1025', () => {
    const dropped = parseLoreMarkdown(fushiText, { docPath: FUSHI_PATH, keepEmptyItems: false })
    expect(dropped.stats.total).toBe(1025)
    expect(dropped.stats.empties).toBe(0)
    expect(dropped.stats.bullets).toBe(1010)
    expect(dropped.nodes.some((n) => n.blockType === 'empty')).toBe(false)
    expect(nodeAtLine(dropped, 9).depth).toBe(5)
  })
})

/* ============================================================================
 * 四、真实笔记回归：恋爱请在世界毁灭后
 * ========================================================================== */

describe('真实笔记回归：恋爱请在世界毁灭后.md', () => {
  const loveText = loadRealNote('恋爱请在世界毁灭后.md', 'lianai.md')
  const doc = parseLoreMarkdown(loveText, { docPath: LIANAI_PATH })

  it('文件事实与统计', () => {
    expect(Buffer.byteLength(loveText, 'utf8')).toBe(708)
    expect(loveText.includes('\r')).toBe(false)
    expect(loveText.endsWith('\n')).toBe(false)
    expect(loveText.split('\n').length).toBe(15)
    expect(doc.eol).toBe('\n')
    expect(doc.endsWithNewline).toBe(false)
    expect(doc.trailingBlankLines).toBe(0)
    expect(doc.stats.h1Count).toBe(1)
    expect(doc.stats.total).toBe(10)
    expect(doc.stats.lineCount).toBe(15)
  })

  it('auto 探测 → lone-h1；标题行不进入节点树', () => {
    expect(doc.titleMode).toBe('lone-h1')
    expect(doc.title).toBe('恋爱请在世界毁灭后')
    expect(doc.titleLine).toBe('# [[恋爱请在世界毁灭后]]')
    expect(doc.titleSource).toBe('h1')
    expect(doc.stats.roots).toBe(10)
    expect(doc.stats.maxDepth).toBe(0)
    expect(doc.stats.bullets).toBe(10)
    expect(doc.nodes.every((n) => n.blockType === 'bullet' && n.parentId === null && n.depth === 0)).toBe(true)
    expect(doc.nodes.some((n) => n.text.includes('恋爱请在世界毁灭后'))).toBe(false)
  })

  it('10 个根节点顺序、空行 blankBefore 与双链', () => {
    expect(doc.nodes.map((n) => n.text)).toEqual([
      '大静默',
      '持续数十年的大雨：无隙雨',
      '没有祝福，没有烟花，相拥的二人，将一切铭刻的，唯有那倾覆世界的大雨',
      '大雨褪去，被遗忘的阳光穿过云层，将淅沥的雨滴照得清新',
      '“所以说，这就结束了。”并肩而立的一人这样说',
      '“大概吧，习惯了雨天，这样还有点不习惯呢。”并肩而立的另一人这样说',
      '“是啊。”并肩而立的两人牵起手，瞭望远方',
      '“这样的景色，能持续多久呢？”',
      '“直到下一次，世界毁灭的时候吧。”',
      '自世界毁灭后，开始恋爱的二人 ，就算是下一次世界毁灭，也不会分离',
    ])
    expect(doc.nodes.map((n) => n.source.blankBefore)).toEqual([1, 1, 1, 1, 0, 0, 0, 0, 0, 0])
    expect(doc.nodes[0].markdown).toBe('[[大静默]]')
    expect(doc.nodes[0].html).toContain('data-linkpath="大静默"')
    expect(doc.nodes.map((n) => n.sortOrder)).toEqual([
      0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000,
    ])
  })

  it('未修改往返字节级一致（含 4 个空行与标题行）', () => {
    const loreDoc = makeDoc(loveText, doc, LIANAI_PATH, '恋爱请在世界毁灭后')
    expect(serializeLoreDocument(loreDoc)).toBe(loveText)
    for (const node of doc.nodes) expect(validateLoreNodeContent(node)).toEqual([])
  })

  it('持久化 lone-h1 后新增第二个 H1 仍保持首 H1 为标题', () => {
    const extended = `${loveText}\n# 第二节\n- 新节点`
    const reparsed = parseLoreMarkdown(extended, { docPath: LIANAI_PATH, titleMode: 'lone-h1' })
    expect(reparsed.titleMode).toBe('lone-h1')
    expect(reparsed.title).toBe('恋爱请在世界毁灭后')
    expect(reparsed.titleLine).toBe('# [[恋爱请在世界毁灭后]]')
    const headings = reparsed.nodes.filter((n) => n.blockType === 'heading')
    expect(headings.map((h) => h.markdown)).toEqual(['第二节'])
    expect(headings[0].rawLevel).toBe(1)
    expect(headings[0].depth).toBe(0)
    const child = reparsed.nodes.find((n) => n.text === '新节点')
    expect(child?.parentId).toBe(headings[0].uid)
    expect(child?.depth).toBe(1)
  })

  it('titleMode:none 时首 H1 成为根 heading，列表成为其子节点', () => {
    const reparsed = parseLoreMarkdown(loveText, { docPath: LIANAI_PATH, titleMode: 'none' })
    expect(reparsed.titleMode).toBe('none')
    expect(reparsed.title).toBeNull()
    expect(reparsed.titleLine).toBeNull()
    expect(reparsed.titleSource).toBe('filename')
    expect(reparsed.stats.total).toBe(11)
    const heading = reparsed.nodes[0]
    expect(heading.blockType).toBe('heading')
    expect(heading.text).toBe('恋爱请在世界毁灭后')
    expect(heading.depth).toBe(0)
    expect(reparsed.nodes.slice(1).every((n) => n.parentId === heading.uid && n.depth === 1)).toBe(true)
    const loreDoc = makeDoc(loveText, reparsed, LIANAI_PATH, '恋爱请在世界毁灭后')
    const round = parseLoreMarkdown(serializeLoreDocument(loreDoc, { preserveRaw: false }), {
      docPath: LIANAI_PATH,
      titleMode: 'none',
    })
    expect(semanticSignature(round)).toEqual(semanticSignature(reparsed))
  })

  it("titleMode:'lone-h1' 找不到 H1 时回退 none", () => {
    const fallback = parseLoreMarkdown('- 只有列表\n- 第二项', { titleMode: 'lone-h1' })
    expect(fallback.titleMode).toBe('none')
    expect(fallback.title).toBeNull()
    expect(fallback.titleLine).toBeNull()
    expect(fallback.stats.total).toBe(2)
  })
})

/* ============================================================================
 * 五、标题模式 / 边界解析
 * ========================================================================== */

describe('标题模式与边界解析', () => {
  it('浮世地域集 auto/none 一致；显式 lone-h1 把首个 H1 作为标题', () => {
    const fushiText = loadRealNote('浮世地域集.md', 'fushi.md')
    const auto = parseLoreMarkdown(fushiText)
    const none = parseLoreMarkdown(fushiText, { titleMode: 'none' })
    expect(auto.titleMode).toBe('none')
    expect(semanticSignature(none)).toEqual(semanticSignature(auto))

    const lone = parseLoreMarkdown(fushiText, { titleMode: 'lone-h1' })
    expect(lone.titleMode).toBe('lone-h1')
    expect(lone.title).toBe('现实模版')
    expect(lone.titleLine).toBe('# ***现实模版***')
    expect(lone.titleSource).toBe('h1')
    const rootHeads = lone.nodes.filter((n) => n.blockType === 'heading' && n.parentId === null)
    expect(rootHeads.map((h) => h.text)).toEqual(['虚构国度', '设定'])
    // 原本挂在「现实模版」下的长明共和国成为根级 bullet
    const changming = lone.nodes.find((n) => n.text === '长明共和国')
    expect(changming?.parentId).toBeNull()
    expect(changming?.depth).toBe(0)
    expect(lone.stats.total).toBe(auto.stats.total - 1)
  })

  it('auto 探测：无列表 / 多个 H1 / 首行非 H1 → none', () => {
    expect(parseLoreMarkdown('# 只有标题\n正文').titleMode).toBe('none')
    expect(parseLoreMarkdown('- a\n# 唯一 H1 但不在首行').titleMode).toBe('none')
    const multi = parseLoreMarkdown('# A\n- a\n# B\n- b')
    expect(multi.titleMode).toBe('none')
    expect(multi.stats.total).toBe(4)
    expect(multi.stats.h1Count).toBe(2)
  })

  it('CRLF / 空文档 / 只有空行 / 末尾空行往返', () => {
    const crlf = '# 标题\r\n\r\n- 项一\r\n  - 子项\r\n'
    const d1 = parseLoreMarkdown(crlf, { titleMode: 'none' })
    expect(d1.eol).toBe('\r\n')
    expect(d1.endsWithNewline).toBe(true)
    expect(d1.stats.total).toBe(3)
    expect(d1.nodes[0].source.rawLines).toEqual(['# 标题'])
    expect(d1.nodes[2].source.rawLines).toEqual(['  - 子项'])
    expect(serializeLoreDocument(makeDoc(crlf, d1, '', 'x'))).toBe(crlf)

    for (const tail of ['', '\n', '\n\n', '\n\n\n']) {
      const text = `- a${tail}`
      const parsed = parseLoreMarkdown(text)
      expect(parsed.nodes).toHaveLength(1)
      expect(parsed.trailingBlankLines).toBe(tail.length === 0 ? 0 : tail.length - 1)
      expect(serializeLoreDocument(makeDoc(text, parsed, '', 'x'))).toBe(text)
    }

    const empty = parseLoreMarkdown('')
    expect(empty.nodes).toEqual([])
    expect(empty.titleMode).toBe('none')
    expect(empty.eol).toBe('\n')
    expect(empty.endsWithNewline).toBe(false)
    expect(empty.trailingBlankLines).toBe(0)
    expect(serializeLoreDocument(makeDoc('', empty, '', 'x'))).toBe('')

    const blanks = parseLoreMarkdown('\n\n')
    expect(blanks.nodes).toEqual([])
    expect(blanks.trailingBlankLines).toBe(2)
    expect(serializeLoreDocument(makeDoc('\n\n', blanks, '', 'x'))).toBe('\n\n')
  })

  it('列表标记 - * +、空列表项、标题前缀与块 ID 顺序', () => {
    const text = [
      '* 星号项',
      '+ 加号项 ^rl-aaa111',
      '  - ### 三级标题 ^rl-bbb222',
      '  - ### ',
      '  - ',
      '-',
      '- ^rl-ccc333',
    ].join('\n')
    const parsed = parseLoreMarkdown(text, { docPath: '设定/x.md' })
    expect(parsed.nodes[0]).toMatchObject({ blockType: 'bullet', markdown: '星号项', heading: 0 })
    expect(parsed.nodes[1]).toMatchObject({
      blockType: 'bullet',
      markdown: '加号项',
      blockId: 'rl-aaa111',
    })
    expect(parsed.nodes[2]).toMatchObject({
      blockType: 'bullet',
      heading: 3,
      markdown: '三级标题',
      blockId: 'rl-bbb222',
    })
    // 第三条缩进 2 → 挂到第二条（加号项）下
    expect(parsed.nodes[2].parentId).toBe(parsed.nodes[1].uid)
    // `- ### ` trim 后为 `###`，不构成 `#{1,6}\s+` 标题前缀 → 普通 bullet 文本
    expect(parsed.nodes[3]).toMatchObject({ blockType: 'bullet', heading: 0, markdown: '###' })
    expect(parsed.nodes[4]).toMatchObject({ blockType: 'empty', heading: 0, markdown: '' })
    expect(parsed.nodes[5]).toMatchObject({ blockType: 'empty', markdown: '', blockId: null })
    expect(parsed.nodes[6]).toMatchObject({ blockType: 'empty', markdown: '', blockId: 'rl-ccc333' })
    for (const node of parsed.nodes) expect(validateLoreNodeContent(node)).toEqual([])
    expect(serializeLoreDocument(makeDoc(text, parsed, '设定/x.md', 'x'))).toBe(text)
  })

  it('引用：空 > 行中断合并；块 ID 只在最后一行提取', () => {
    const text = ['> 第一行', '> 第二行 ^rl-q11111', '>', '> 新引用', '    > 缩进引用'].join('\n')
    const parsed = parseLoreMarkdown(text)
    expect(parsed.nodes).toHaveLength(3)
    expect(parsed.nodes[0]).toMatchObject({
      blockType: 'quote',
      markdown: '第一行\n第二行',
      blockId: 'rl-q11111',
    })
    expect(parsed.nodes[0].source).toMatchObject({ lineStart: 0, lineEnd: 2, blankBefore: 0 })
    expect(parsed.nodes[0].source.rawLines).toEqual(['> 第一行', '> 第二行 ^rl-q11111'])
    expect(parsed.nodes[1]).toMatchObject({ blockType: 'quote', markdown: '新引用', blockId: null })
    expect(parsed.nodes[2]).toMatchObject({ blockType: 'quote', markdown: '缩进引用' })
    expect(parsed.nodes[2].parentId).toBe(parsed.nodes[1].uid)
    expect(parsed.nodes[2].depth).toBe(1)
    expect(parsed.nodes[0].html).toBe('第一行<br>第二行')
    expect(parsed.nodes[0].text).toBe('第一行\n第二行')
    for (const node of parsed.nodes) expect(validateLoreNodeContent(node)).toEqual([])
    // 空 `>` 行按契约跳过并中断合并（不进入 rawLines，故该行不参与字节级往返）
    const serialized = serializeLoreDocument(makeDoc(text, parsed, '', 'x'))
    expect(serialized).toBe('> 第一行\n> 第二行 ^rl-q11111\n\n> 新引用\n    > 缩进引用')
    expect(parseLoreMarkdown(serialized).nodes.map(n => n.markdown)).toEqual(parsed.nodes.map(n => n.markdown))
    expect(serializeLoreNodeLine(parsed.nodes[0], 2)).toBe('  > 第一行\n  > 第二行 ^rl-q11111')
    // 无空 `>` 行时字节级往返
    const clean = ['> 第一行', '> 第二行 ^rl-q11111', '> 新引用', '    > 缩进引用'].join('\n')
    expect(serializeLoreDocument(makeDoc(clean, parseLoreMarkdown(clean), '', 'x'))).toBe(clean)
  })

  it('裸文本行（text）：按缩进入树、可带块 ID、缩进 # 行不当作标题', () => {
    const text = ['# 标题', '正文行 ^rl-txt001', '  子文本', '  # 缩进井号', '  - 实际是列表'].join('\n')
    const parsed = parseLoreMarkdown(text, { titleMode: 'none', docPath: '设定/x.md' })
    expect(parsed.nodes).toHaveLength(5)
    const heading = parsed.nodes[0]
    expect(heading.blockType).toBe('heading')
    const body = parsed.nodes[1]
    expect(body.blockType).toBe('text')
    expect(body.markdown).toBe('正文行')
    expect(body.blockId).toBe('rl-txt001')
    expect(body.parentId).toBe(heading.uid)
    expect(body.depth).toBe(1)
    const childText = parsed.nodes[2]
    expect(childText.blockType).toBe('text')
    expect(childText.parentId).toBe(body.uid)
    expect(childText.depth).toBe(2)
    const indentedHash = parsed.nodes[3]
    expect(indentedHash.blockType).toBe('text')
    expect(indentedHash.markdown).toBe('# 缩进井号')
    expect(indentedHash.parentId).toBe(body.uid)
    expect(parsed.nodes[4].blockType).toBe('bullet')
    expect(parsed.nodes[4].parentId).toBe(body.uid)

    // 未修改时字节级往返（保留缩进）
    expect(serializeLoreDocument(makeDoc(text, parsed, '设定/x.md', 'x'))).toBe(text)
    // 规范规范行保留缩进：reparse 仍为 text 节点
    const canonical = serializeLoreNodeLine(indentedHash, 4)
    expect(canonical).toBe('    # 缩进井号')
    const reparsedCanon = parseLoreMarkdown(`# 标题\n- a\n${canonical}`, { titleMode: 'none' })
    expect(reparsedCanon.nodes[2].blockType).toBe('text')
    expect(reparsedCanon.nodes[2].markdown).toBe('# 缩进井号')
    // 但按冻结契约 I6c，validateLoreNodeContent 对 text 的 `# ` 行首语法报 text-line（见 knownGaps）
    expect(validateLoreNodeContent(indentedHash).map((v) => v.code)).toContain('text-line')
  })

  it('独立嵌入图片行 ![[附件.png|300]]：解析、text、inlineOptions.resolveEmbed、块 ID', () => {
    const text = [
      '- 父节点',
      '  ![[附件/a.png|300]] ^rl-img001',
      '    ![[b.png]]',
      '  ![alt](https://example.com/x.png)',
    ].join('\n')
    const parsed = parseLoreMarkdown(text, {
      docPath: '设定/x.md',
      inlineOptions: {
        resolveEmbed: (target) => (target === '附件/a.png' ? 'app://local/attachments/a.png' : null),
      },
    })
    const imgs = parsed.nodes.filter((n) => n.blockType === 'image')
    expect(imgs).toHaveLength(3)
    const first = imgs[0]
    expect(first.markdown).toBe('![[附件/a.png|300]]')
    expect(first.blockId).toBe('rl-img001')
    expect(first.uid).toBe('b:rl-img001')
    expect(first.images).toEqual([
      { alt: '', target: '附件/a.png', embed: true, width: 300, raw: '![[附件/a.png|300]]' },
    ])
    expect(first.text).toBe('a')
    expect(first.html).toContain('src="app://local/attachments/a.png"')
    expect(first.html).toContain('width="300"')
    expect(first.html).toContain('data-embed="1"')
    expect(first.html).toContain('data-target="附件/a.png"')
    expect(parentOf(parsed, first)?.text).toBe('父节点')
    expect(parentOf(parsed, first)?.depth).toBe(0)
    expect(first.depth).toBe(1)
    // 第二个缩进 4 的图片：父节点仍为「父节点」（同缩进/更深不挂到前一图片）
    expect(parentOf(parsed, imgs[1])?.text).toBe('父节点')
    expect(imgs[1].depth).toBe(1)
    expect(imgs[1].text).toBe('b')
    // 未解析 embed：没有 src 属性
    expect(imgs[1].html).not.toContain(' src=')
    expect(imgs[1].html).toContain('data-target="b.png"')
    // 外链图片
    expect(imgs[2].images[0]).toEqual({
      alt: 'alt',
      target: 'https://example.com/x.png',
      embed: false,
      width: null,
      raw: '![alt](https://example.com/x.png)',
    })
    expect(imgs[2].text).toBe('alt')
    expect(imgs[2].html).toContain('src="https://example.com/x.png"')
    expect(serializeLoreDocument(makeDoc(text, parsed, '设定/x.md', 'x'))).toBe(text)
    for (const node of parsed.nodes) expect(validateLoreNodeContent(node)).toEqual([])
  })

  it('异常标题行（# 空标题 / 仅块 ID）降级为 text 且满足 I6', () => {
    const text = '#   \n## ^rl-empty1\n- 项'
    const parsed = parseLoreMarkdown(text, { titleMode: 'none' })
    expect(parsed.nodes[0]).toMatchObject({ blockType: 'text', markdown: '#', blockId: null, heading: 0 })
    expect(parsed.nodes[1]).toMatchObject({
      blockType: 'text',
      markdown: '##',
      blockId: 'rl-empty1',
      heading: 0,
    })
    expect(parsed.nodes[2].blockType).toBe('bullet')
    for (const node of parsed.nodes) expect(validateLoreNodeContent(node)).toEqual([])
    // 规范化后重解析稳定
    const norm = serializeLoreDocument(makeDoc(text, parsed, '', 'x'), { preserveRaw: false })
    const reparsed = parseLoreMarkdown(norm, { titleMode: 'none' })
    expect(semanticSignature(reparsed)).toEqual(semanticSignature(parsed))
  })

  it('重复块 ID：首个保留 b:<id>，后续降级并写 warnings，原行保留', () => {
    const text = [
      '- 第一 ^lingneng',
      '- 第二 ^lingneng',
      '  - 子项',
      '- 第三 ^rl-aaa111',
      '- 第四 ^rl-aaa111 ^rl-bbb222',
    ].join('\n')
    const parsed = parseLoreMarkdown(text, { docPath: '设定/dup.md' })
    expect(parsed.nodes).toHaveLength(5)
    expect(parsed.nodes[0]).toMatchObject({ uid: 'b:lingneng', blockId: 'lingneng', markdown: '第一' })
    expect(parsed.nodes[1]).toMatchObject({ uid: 'n1', blockId: null, markdown: '第二' })
    expect(parsed.nodes[1].source.dirty).toBe(false)
    expect(parsed.nodes[1].source.rawLines).toEqual(['- 第二 ^lingneng'])
    expect(parsed.nodes[2]).toMatchObject({ uid: 'n2', blockId: null, parentId: 'n1' })
    expect(parsed.nodes[3]).toMatchObject({ uid: 'b:rl-aaa111', blockId: 'rl-aaa111' })
    // 行尾两个块 ID：只取最后一个合法 ID；前面的仍留在正文里
    expect(parsed.nodes[4].blockId).toBe('rl-bbb222')
    expect(parsed.nodes[4].markdown).toBe('第四 ^rl-aaa111')
    expect(parsed.nodes[4].uid).toBe('b:rl-bbb222')
    expect(parsed.warnings).toHaveLength(1)
    expect(parsed.warnings[0]).toContain('lingneng')
    expect(parsed.warnings[0]).toContain('第 2 次出现')
    expect(parsed.warnings[0]).toContain('行 2')
    // 重复节点降级后不水合 meta
    const meta: LoreMeta = {
      nodes: {
        '设定/dup.md#lingneng': { tags: ['甲'] },
        '设定/dup.md#rl-aaa111': { tags: ['乙'] },
      },
      tagMeta: {},
      relations: [],
    }
    const hydrated = parseLoreMarkdown(text, { docPath: '设定/dup.md', meta })
    expect(hydrated.nodes[0].tags).toEqual(['甲'])
    expect(hydrated.nodes[1].tags).toEqual([])
    expect(hydrated.nodes[3].tags).toEqual(['乙'])
    // 未修改时原行保留（重复 ID 原样留在磁盘）
    expect(serializeLoreDocument(makeDoc(text, parsed, '设定/dup.md', 'dup'))).toBe(text)
  })

  it('非法行不抛错：降级为 text 保留原文', () => {
    const text = ['- 正常', 'http://not-a-list', '<div>raw html line</div>', '###'].join('\n')
    const parsed = parseLoreMarkdown(text)
    expect(parsed.nodes).toHaveLength(4)
    expect(parsed.nodes[1]).toMatchObject({ blockType: 'text', markdown: 'http://not-a-list' })
    expect(parsed.nodes[2]).toMatchObject({ blockType: 'text', markdown: '<div>raw html line</div>' })
    expect(parsed.nodes[3]).toMatchObject({ blockType: 'text', markdown: '###' })
    expect(serializeLoreDocument(makeDoc(text, parsed, '', 'x'))).toBe(text)
    for (const node of parsed.nodes) expect(validateLoreNodeContent(node)).toEqual([])
  })

  it('YAML frontmatter 原样保留（未修改字节级往返；规范化后重解析结构等价）', () => {
    const text = [
      '---',
      'title: 测试设定',
      'tags:',
      '  - 甲',
      '  - 乙',
      'aliases: []',
      '---',
      '# 标题',
      '- 项',
    ].join('\n')
    const parsed = parseLoreMarkdown(text)
    // 契约未定义 frontmatter 节点类型：各非空行按普通行分类入树（text/list），rawLines 原样保留
    expect(parsed.nodes[0]).toMatchObject({ blockType: 'text', markdown: '---', depth: 0 })
    expect(parsed.nodes[1]).toMatchObject({ blockType: 'text', markdown: 'title: 测试设定' })
    expect(parsed.nodes.map((n) => n.text)).toContain('甲')
    expect(serializeLoreDocument(makeDoc(text, parsed, '', 'x'))).toBe(text)
    // 即使整篇规范化，frontmatter 文本仍保留且重解析结构等价
    const normalized = serializeLoreDocument(makeDoc(text, parsed, '', 'x'), { preserveRaw: false })
    expect(normalized).toContain('---\ntitle: 测试设定\ntags:\n  - 甲\n  - 乙\naliases: []\n---')
    const round = parseLoreMarkdown(normalized, { titleMode: 'none' })
    expect(round.nodes.map((n) => n.markdown)).toEqual(
      expect.arrayContaining(['---', 'title: 测试设定', 'tags:', '甲', '乙', 'aliases: []'])
    )
    for (const node of parsed.nodes) expect(validateLoreNodeContent(node)).toEqual([])
  })

  it('复杂层级：列表内引用 / 图片子级 / 4-6 级 heading / 标题兄弟不增层级', () => {
    const text = [
      '# A',
      '- 项',
      '  > 引用第一行',
      '  > 引用第二行',
      '    - 引用子项',
      '  ![x](https://example.com/x.png)',
      '#### H4',
      '## B',
      '- b',
    ].join('\n')
    const parsed = parseLoreMarkdown(text)
    // auto：多个 H1 中仅一个（但首个非空 # A 是 H1）→ h1Count=1 且 hasLists → lone-h1！
    expect(parsed.titleMode).toBe('lone-h1')
    expect(parsed.title).toBe('A')
    const quote = parsed.nodes.find((n) => n.blockType === 'quote')!
    const item = parsed.nodes.find((n) => n.text === '项')!
    expect(quote.parentId).toBe(item.uid)
    expect(quote.markdown).toBe('引用第一行\n引用第二行')
    expect(quote.source.lineStart).toBe(2)
    expect(quote.source.lineEnd).toBe(4)
    const quoteChild = parsed.nodes.find((n) => n.text === '引用子项')!
    expect(quoteChild.parentId).toBe(quote.uid)
    expect(quoteChild.depth).toBe(2) // 项(0) → 引用(1) → 引用子项(2)（标题 A 已作 titleLine）
    const image = parsed.nodes.find((n) => n.blockType === 'image')!
    expect(image.parentId).toBe(item.uid)
    expect(image.depth).toBe(1)
    const h4 = parsed.nodes.find((n) => n.text === 'H4')!
    expect(h4).toMatchObject({ blockType: 'heading', rawLevel: 4, heading: 3, parentId: null })
    const h2 = parsed.nodes.find((n) => n.text === 'B')!
    expect(h2).toMatchObject({ blockType: 'heading', rawLevel: 2, heading: 2, parentId: null })
    for (const node of parsed.nodes) expect(validateLoreNodeContent(node)).toEqual([])
    expect(serializeLoreDocument(makeDoc(text, parsed, '', 'x'))).toBe(text)

    // 显式 titleMode none：全部 H1 为节点
    const all = parseLoreMarkdown(text, { titleMode: 'none' })
    expect(all.nodes[0]).toMatchObject({ blockType: 'heading', markdown: 'A', rawLevel: 1 })
    expect(all.nodes.find((n) => n.text === '项')?.parentId).toBe(all.nodes[0].uid)
    // 规范化（indentStep=2）往返
    const norm = serializeLoreDocument(makeDoc(text, all, '', 'x'), { preserveRaw: false })
    expect(norm).toBe('# A\n- 项\n  > 引用第一行\n  > 引用第二行\n    - 引用子项\n  ![x](https://example.com/x.png)\n#### H4\n## B\n- b\n')
    const round = parseLoreMarkdown(norm, { titleMode: 'none' })
    expect(semanticSignature(round)).toEqual(semanticSignature(all))
    // indentStep=4：缩进改为 4 空格，重解析结构等价
    const step4 = serializeLoreDocument(makeDoc(text, all, '', 'x'), { preserveRaw: false, indentStep: 4 })
    expect(step4).toContain('\n- 项\n    > 引用第一行\n    > 引用第二行\n        - 引用子项')
    expect(semanticSignature(parseLoreMarkdown(step4, { titleMode: 'none' }))).toEqual(semanticSignature(all))
  })

  it('结构不变式：标题/标题子级/列表父子与规范缩进', () => {
    const text = ['# 根', '## 二级', '- 列表', '  - 子项', '# 另一根', '- 项'].join('\n')
    const parsed = parseLoreMarkdown(text, { titleMode: 'none' })
    expect(parsed.nodes.map((n) => [n.text, n.blockType, n.depth])).toEqual([
      ['根', 'heading', 0],
      ['二级', 'heading', 1],
      ['列表', 'bullet', 2],
      ['子项', 'bullet', 3],
      ['另一根', 'heading', 0],
      ['项', 'bullet', 1],
    ])
    expect(parsed.nodes[1].parentId).toBe(parsed.nodes[0].uid)
    expect(parsed.nodes[2].parentId).toBe(parsed.nodes[1].uid)
    expect(parsed.nodes[3].parentId).toBe(parsed.nodes[2].uid)
    expect(parsed.nodes[5].parentId).toBe(parsed.nodes[4].uid)
    // preserveRaw:false 规范缩进：标题的子节点从 0 缩进开始；仅根 heading 前插空行
    const normalized = serializeLoreDocument(makeDoc(text, parsed, '', 'x'), { preserveRaw: false })
    expect(normalized).toBe('# 根\n## 二级\n- 列表\n  - 子项\n\n# 另一根\n- 项\n')
    const round = parseLoreMarkdown(normalized, { titleMode: 'none' })
    expect(semanticSignature(round)).toEqual(semanticSignature(parsed))
  })
})

/* ============================================================================
 * 六、parseLoreImport
 * ========================================================================== */

describe('parseLoreImport', () => {
  it('md：titleMode 固定 none，保留 H1，剥离块 ID 并重排 uid/parentId，source 为新建 dirty', () => {
    const text = ['# H', '- a ^rl-aaa111', '  - b ^lingneng', '## 小节', '- c', '# 另一节'].join('\n')
    const result = parseLoreImport(text, { format: 'md', docPath: '设定/x.md' })
    expect(
      result.nodes.map((n) => [
        n.uid,
        n.blockType,
        n.markdown,
        n.heading,
        n.rawLevel,
        n.blockId,
        n.parentId,
        n.depth,
      ])
    ).toEqual([
      ['n1', 'heading', 'H', 1, 1, null, null, 0],
      ['n2', 'bullet', 'a', 0, null, null, 'n1', 1],
      ['n3', 'bullet', 'b', 0, null, null, 'n2', 2],
      // ## 小节 是 H 的二级小节（标题层级按 rank 入树）
      ['n4', 'heading', '小节', 2, 2, null, 'n1', 1],
      ['n5', 'bullet', 'c', 0, null, null, 'n4', 2],
      ['n6', 'heading', '另一节', 1, 1, null, null, 0],
    ])
    for (const node of result.nodes) {
      expect(node.source).toEqual({ lineStart: -1, lineEnd: -1, rawLines: [], blankBefore: 0, dirty: true })
      expect(validateLoreNodeContent(node)).toEqual([])
    }
    expect(result.stats.total).toBe(6)
    expect(result.stats.headings).toBe(3)
    expect(result.stats.roots).toBe(2)
    // 不吞标题：单一 H1 也不会变成 title
    const single = parseLoreImport('# 唯一标题\n- 项')
    expect(single.nodes.map((n) => n.blockType)).toEqual(['heading', 'bullet'])
  })

  it('md：空列表项保留；重复块 ID 在导入后全部剥离', () => {
    const result = parseLoreImport('- a ^dup\n- b ^dup\n-\n')
    expect(result.nodes.map((n) => n.blockType)).toEqual(['bullet', 'bullet', 'empty'])
    expect(result.nodes.every((n) => n.blockId === null)).toBe(true)
    expect(result.nodes.map((n) => n.uid)).toEqual(['n1', 'n2', 'n3'])
  })

  it('txt：每行 trim 为顶层 bullet，行首 # 转 heading 前缀并剥离，空行跳过', () => {
    const result = parseLoreImport('  第一行  \n\n### 小节\n# 标题\n# \n普通', {
      format: 'txt',
      docPath: '导入.txt',
    })
    expect(result.nodes.map((n) => [n.blockType, n.markdown, n.heading, n.parentId, n.depth])).toEqual([
      ['bullet', '第一行', 0, null, 0],
      ['bullet', '小节', 3, null, 0],
      ['bullet', '标题', 1, null, 0],
      ['bullet', '#', 0, null, 0],
      ['bullet', '普通', 0, null, 0],
    ])
    for (const node of result.nodes) {
      expect(node.source.dirty).toBe(true)
      expect(node.source.lineStart).toBe(-1)
      expect(validateLoreNodeContent(node)).toEqual([])
    }
    expect(result.stats.bullets).toBe(5)
    expect(result.stats.headings).toBe(0)
  })
})

/* ============================================================================
 * 七、validateLoreNodeContent（I6）
 * ========================================================================== */

describe('validateLoreNodeContent（I6a–I6g）', () => {
  interface ContentNodeInput {
    uid: string
    parentId: string | null
    blockType: LoreBlockType
    markdown: string
    heading: LoreHeadingLevel
    rawLevel: number | null
    blockId: string | null
  }
  const base: ContentNodeInput = {
    uid: 'n1',
    parentId: null,
    blockType: 'bullet',
    markdown: '文本',
    heading: 0,
    rawLevel: null,
    blockId: null,
  }
  const codes = (patch: Partial<ContentNodeInput>): string[] =>
    validateLoreNodeContent({ ...base, ...patch }).map((v) => v.code)

  it('合法节点返回空数组', () => {
    expect(validateLoreNodeContent(base)).toEqual([])
    expect(validateLoreNodeContent({ ...base, blockType: 'bullet', heading: 3, markdown: '**标题**' })).toEqual([])
    expect(validateLoreNodeContent({ ...base, blockType: 'bullet', heading: 1, markdown: '# 文本' })).toEqual([])
    expect(validateLoreNodeContent({ ...base, blockType: 'empty', markdown: '' })).toEqual([])
    expect(validateLoreNodeContent({ ...base, blockType: 'quote', markdown: '行一\n行二' })).toEqual([])
    expect(
      validateLoreNodeContent({ ...base, blockType: 'heading', markdown: '标题', heading: 2, rawLevel: 2 })
    ).toEqual([])
    expect(
      validateLoreNodeContent({ ...base, blockType: 'heading', markdown: '标题', heading: 3, rawLevel: 6 })
    ).toEqual([])
    expect(validateLoreNodeContent({ ...base, blockType: 'image', markdown: '![a](https://x/y.png)' })).toEqual([])
    expect(validateLoreNodeContent({ ...base, blockType: 'image', markdown: '![[a.png|300]]' })).toEqual([])
    expect(validateLoreNodeContent({ ...base, blockType: 'text', markdown: '裸文本' })).toEqual([])
    expect(validateLoreNodeContent({ ...base, blockType: 'text', markdown: 'Hu < 60' })).toEqual([])
  })

  it('empty-content / empty-heading', () => {
    expect(codes({ blockType: 'empty', markdown: '' })).toEqual([])
    expect(codes({ blockType: 'empty', markdown: 'x' })).toContain('empty-content')
    expect(codes({ blockType: 'empty', markdown: '   ' })).toEqual([])
    expect(codes({ blockType: 'empty', markdown: ' ', heading: 1 })).toEqual(['empty-heading'])
    expect(codes({ blockType: 'bullet', markdown: '   ' })).toContain('empty-content')
    expect(codes({ blockType: 'bullet', markdown: ' x' })).toContain('empty-content')
    expect(codes({ blockType: 'bullet', markdown: '' })).toContain('empty-content')
  })

  it('bullet-heading 仅在 heading=0 且以 `# ` 开头时触发', () => {
    expect(codes({ blockType: 'bullet', markdown: '# 标题', heading: 0 })).toContain('bullet-heading')
    expect(codes({ blockType: 'bullet', markdown: '## 二', heading: 0 })).toContain('bullet-heading')
    expect(codes({ blockType: 'bullet', markdown: '# 标题', heading: 1 })).not.toContain('bullet-heading')
    expect(codes({ blockType: 'bullet', markdown: '#无空格', heading: 0 })).not.toContain('bullet-heading')
  })

  it('text-line：允许清空，禁止未 trim、行首标题/列表/引用/图片语法与非零 heading', () => {
    expect(codes({ blockType: 'text', markdown: '' })).toEqual([])
    for (const md of [' ', ' x', 'x ', '# x', '## x', '- x', '* x', '+ x', '-', '> x', '![a](b)', '![[a.png]]']) {
      expect(codes({ blockType: 'text', markdown: md }), JSON.stringify(md)).toContain('text-line')
    }
    expect(codes({ blockType: 'text', markdown: '正常文本', heading: 1 })).toContain('text-line')
    expect(codes({ blockType: 'text', markdown: '正常文本', rawLevel: 1 })).toContain('text-line')
    expect(codes({ blockType: 'text', markdown: '---' })).toEqual([])
    expect(codes({ blockType: 'text', markdown: '![a](b) 后有文字' })).toEqual([])
  })

  it('quote-empty / heading-content / heading-level', () => {
    expect(codes({ blockType: 'quote', markdown: '' })).toEqual([])
    expect(codes({ blockType: 'quote', markdown: 'a\n\nb' })).toContain('quote-empty')
    expect(codes({ blockType: 'quote', markdown: ' a\nb' })).toContain('quote-empty')
    expect(codes({ blockType: 'quote', markdown: 'a\n ' })).toContain('quote-empty')

    expect(codes({ blockType: 'heading', markdown: '', heading: 1, rawLevel: 1 })).toEqual([])
    expect(codes({ blockType: 'heading', markdown: ' x', heading: 1, rawLevel: 1 })).toContain('heading-content')
    expect(codes({ blockType: 'heading', markdown: 'x', heading: 1, rawLevel: 0 })).toContain('heading-level')
    expect(codes({ blockType: 'heading', markdown: 'x', heading: 1, rawLevel: 7 })).toContain('heading-level')
    expect(codes({ blockType: 'heading', markdown: 'x', heading: 1, rawLevel: null })).toContain('heading-level')
    expect(codes({ blockType: 'heading', markdown: 'x', heading: 2, rawLevel: 1 })).toContain('heading-level')
  })

  it('image-syntax', () => {
    expect(codes({ blockType: 'image', markdown: '' })).toContain('image-syntax')
    expect(codes({ blockType: 'image', markdown: ' ![a](b)' })).toContain('image-syntax')
    expect(codes({ blockType: 'image', markdown: '![a](b) extra' })).toContain('image-syntax')
    expect(codes({ blockType: 'image', markdown: '![a](b)', heading: 1 })).toContain('image-syntax')
    expect(codes({ blockType: 'image', markdown: '![[a.png|abc]]' })).toEqual([])
  })

  it('block-id-suffix：任意节点正文末尾含 ` ^id` 即违规', () => {
    expect(codes({ markdown: '文本 ^abc' })).toContain('block-id-suffix')
    expect(
      codes({ blockType: 'heading', markdown: '标题 ^rl-a1b2c3', heading: 1, rawLevel: 1 })
    ).toContain('block-id-suffix')
    expect(codes({ blockType: 'quote', markdown: 'a\nb ^x1' })).toContain('block-id-suffix')
    expect(codes({ blockType: 'image', markdown: '![a](b) ^x1' })).toEqual(
      expect.arrayContaining(['image-syntax', 'block-id-suffix'])
    )
    expect(codes({ markdown: 'foo^bar' })).not.toContain('block-id-suffix')
    expect(codes({ markdown: '文本 ^abc 更多' })).not.toContain('block-id-suffix')
  })
})

/* ============================================================================
 * 八、序列化细节（规范行 / 子树 / 剪贴板）
 * ========================================================================== */

describe('markdown-serialize', () => {
  it('serializeLoreNodeLine：各 blockType 规范行与块 ID 后缀', () => {
    const parsed = parseLoreMarkdown(
      [
        '- 普通',
        '- 标题项',
        '- 空项 ^rl-e11111',
        '-',
        '> 引用 ^rl-q11111',
        '![a](https://x/y.png) ^rl-i11111',
        '  裸文本 ^rl-t11111',
        '# 标题 ^rl-h11111',
      ].join('\n'),
      { titleMode: 'none' }
    )
    const nodes = parsed.nodes
    expect(serializeLoreNodeLine(nodes[0], 0)).toBe('- 普通')
    expect(serializeLoreNodeLine(nodes[0], 2)).toBe('  - 普通')
    expect(serializeLoreNodeLine(nodes[0], 0, { includeBlockId: false })).toBe('- 普通')
    expect(serializeLoreNodeLine(nodes[1], 0, { includeBlockId: true })).toBe('- 标题项')
    expect(serializeLoreNodeLine({ ...nodes[1], heading: 2 }, 4)).toBe('    - ## 标题项')
    expect(serializeLoreNodeLine({ ...nodes[1], heading: 2, blockId: 'rl-a1b2c3' }, 0)).toBe(
      '- ## 标题项 ^rl-a1b2c3'
    )
    expect(serializeLoreNodeLine(nodes[2], 0)).toBe('- 空项 ^rl-e11111')
    expect(serializeLoreNodeLine({ ...nodes[2], markdown: '', heading: 0 }, 2)).toBe('  - ^rl-e11111')
    expect(serializeLoreNodeLine(nodes[3], 0)).toBe('-')
    expect(serializeLoreNodeLine({ ...nodes[3], blockId: 'rl-x' }, 2)).toBe('  - ^rl-x')
    // empty 防线：非空正文按 bullet 输出
    expect(serializeLoreNodeLine({ ...nodes[3], markdown: '不能丢' }, 0)).toBe('- 不能丢')
    expect(serializeLoreNodeLine({ ...nodes[3], markdown: '不能丢', blockId: 'rl-x' }, 0)).toBe(
      '- 不能丢 ^rl-x'
    )
    // quote 多行
    expect(serializeLoreNodeLine(nodes[4], 2)).toBe('  > 引用 ^rl-q11111')
    expect(serializeLoreNodeLine({ ...nodes[4], markdown: 'a\nb', blockId: null }, 0)).toBe('> a\n> b')
    expect(serializeLoreNodeLine({ ...nodes[4], markdown: 'a\nb', blockId: 'rl-q' }, 2)).toBe(
      '  > a\n  > b ^rl-q'
    )
    expect(serializeLoreNodeLine({ ...nodes[4], markdown: 'a\nb', blockId: 'rl-q' }, 0, { eol: '\r\n' })).toBe(
      '> a\r\n> b ^rl-q'
    )
    // image
    expect(serializeLoreNodeLine(nodes[5], 0)).toBe('![a](https://x/y.png) ^rl-i11111')
    expect(serializeLoreNodeLine(nodes[5], 2, { includeBlockId: false })).toBe('  ![a](https://x/y.png)')
    // text
    expect(serializeLoreNodeLine(nodes[6], 2)).toBe('  裸文本 ^rl-t11111')
    // heading
    expect(serializeLoreNodeLine(nodes[7], 0)).toBe('# 标题 ^rl-h11111')
    expect(serializeLoreNodeLine({ ...nodes[7], rawLevel: 4, heading: 3 }, 0)).toBe('#### 标题 ^rl-h11111')
  })

  it('serializeLoreDocument：preserveRaw 空行/标题行/末尾换行；dirty 节点走规范行', () => {
    const text = ['', '# 标题', '', '- a', '  - b', '', '- c', ''].join('\n')
    const parsed = parseLoreMarkdown(text, { titleMode: 'none' })
    const doc = makeDoc(text, parsed, '', 'x')
    expect(serializeLoreDocument(doc)).toBe(text)
    expect(serializeLoreDocument(doc, { includeTitleLine: false })).toBe(text)
    // 修改一个节点 → 仅该行按规范输出，其它行保持原样
    const editedNodes = parsed.nodes.map((n) =>
      n.markdown === 'b' ? { ...n, markdown: 'b2', source: { ...n.source, dirty: true } } : n
    )
    const edited = serializeLoreDocument({ ...doc, nodes: editedNodes })
    expect(edited).toBe(text.replace('  - b', '  - b2'))
    // 空行保持（- c 前的空行）
    expect(edited.split('\n')[5]).toBe('')
    expect(edited.split('\n')[6]).toBe('- c')
  })

  it('serializeLoreDocument：preserveRaw=false 根 heading 前插空行、无末尾空行', () => {
    const text = ['- 前言', '# A', '- a', '  - a1', '# B', '- b', ''].join('\n')
    const parsed = parseLoreMarkdown(text)
    const doc = makeDoc(text, parsed, '', 'x')
    const normalized = serializeLoreDocument(doc, { preserveRaw: false })
    expect(normalized).toBe('- 前言\n\n# A\n- a\n  - a1\n\n# B\n- b\n')
    expect(serializeLoreDocument(doc, { preserveRaw: false, finalNewline: false })).toBe(
      '- 前言\n\n# A\n- a\n  - a1\n\n# B\n- b'
    )
    expect(serializeLoreDocument(doc, { preserveRaw: false, trailingBlankLines: 2 })).toBe(
      '- 前言\n\n# A\n- a\n  - a1\n\n# B\n- b\n\n\n'
    )
  })

  it('serializeLoreDocument：仅 titleLine 文档与空文档', () => {
    const titleOnly = '# [[标题]]\n'
    const parsed = parseLoreMarkdown(titleOnly)
    expect(serializeLoreDocument(makeDoc(titleOnly, parsed, '', 'x'))).toBe(titleOnly)
    const emptyDoc: LoreDocument = {
      docPath: '',
      basename: 'x',
      title: 'x',
      titleSource: 'filename',
      titleLine: null,
      nodes: [],
      stats: emptyStats(),
      source: {
        text: '',
        eol: '\n',
        endsWithNewline: false,
        trailingBlankLines: 0,
        hash: '',
        tabSize: 4,
        keepEmptyItems: true,
        loadedAt: 0,
        mtime: null,
        size: null,
      },
      warnings: [],
    }
    expect(serializeLoreDocument(emptyDoc)).toBe('')
    expect(serializeLoreDocument(emptyDoc, { preserveRaw: false })).toBe('\n')
  })

  it('serializeNodeSubtreeMarkdown / serializeClipboardMarkdown：stripBlockIds、baseIndentCols、count', () => {
    const text = [
      '# 根',
      '- 甲 ^rl-a1b2c3',
      '  - 甲一 ^rl-d4e5f6',
      '    - 甲一一',
      '- 乙',
      '  - 乙一',
    ].join('\n')
    const parsed = parseLoreMarkdown(text, { titleMode: 'none' })
    const index = makeIndex(parsed.nodes)
    const jia = parsed.nodes.find((n) => n.text === '甲')!
    const yi = parsed.nodes.find((n) => n.text === '乙')!
    const root = parsed.nodes[0]

    const sub = serializeNodeSubtreeMarkdown(index, jia.uid)
    expect(sub.count).toBe(3)
    expect(sub.markdown).toBe('- 甲\n  - 甲一\n    - 甲一一')

    const keepIds = serializeNodeSubtreeMarkdown(index, jia.uid, { stripBlockIds: false })
    expect(keepIds.markdown).toBe('- 甲 ^rl-a1b2c3\n  - 甲一 ^rl-d4e5f6\n    - 甲一一')

    const indented = serializeNodeSubtreeMarkdown(index, jia.uid, { baseIndentCols: 4 })
    expect(indented.markdown).toBe('    - 甲\n      - 甲一\n        - 甲一一')

    const headingSub = serializeNodeSubtreeMarkdown(index, root.uid, { stripBlockIds: false })
    expect(headingSub.count).toBe(6)
    expect(headingSub.markdown).toBe(
      '# 根\n- 甲 ^rl-a1b2c3\n  - 甲一 ^rl-d4e5f6\n    - 甲一一\n- 乙\n  - 乙一'
    )

    const clipboard = serializeClipboardMarkdown(index, [jia.uid, yi.uid])
    expect(clipboard).toBe('- 甲\n  - 甲一\n    - 甲一一\n- 乙\n  - 乙一')

    expect(serializeNodeSubtreeMarkdown(index, 'missing')).toEqual({ markdown: '', count: 0 })
    expect(serializeClipboardMarkdown(index, ['missing'])).toBe('')
  })

  it('往返：子树 / 剪贴板结果可被 parseLoreImport 还原为等价结构', () => {
    const text = ['# 根', '- 甲', '  - 甲一', '- 乙', '  - 乙一'].join('\n')
    const parsed = parseLoreMarkdown(text, { titleMode: 'none' })
    const index = makeIndex(parsed.nodes)
    const jia = parsed.nodes.find((n) => n.text === '甲')!
    const sub = serializeNodeSubtreeMarkdown(index, jia.uid).markdown
    const imported = parseLoreImport(sub)
    expect(imported.nodes.map((n) => [n.markdown, n.parentId])).toEqual([
      ['甲', null],
      ['甲一', 'n1'],
    ])
    const clip = serializeClipboardMarkdown(index, [parsed.nodes[0].uid])
    const importedClip = parseLoreImport(clip)
    expect(importedClip.nodes.map((n) => n.markdown)).toEqual(['根', '甲', '甲一', '乙', '乙一'])
  })
})
