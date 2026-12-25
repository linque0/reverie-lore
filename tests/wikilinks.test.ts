/**
 * 双链 / 嵌入解析、生成、目标解析与反向链接索引测试（owner: markdown）。
 */

import { describe, expect, it } from 'vitest'
import {
  backlinksForNode,
  backlinksForNote,
  buildBacklinkIndex,
  buildBlockLink,
  buildNoteLink,
  isSettingNotePath,
  parseEmbed,
  parseWikilinks,
  resolveWikilinkTarget,
  sanitizeLinkAlias,
  scanNodeLinks,
  type WikilinkResolver,
} from '../src/core/wikilinks'
import { parseLoreMarkdown } from '../src/core/markdown-parse'
import type { LoreDocument, LoreNode } from '../src/core/types'

/* ============================================================================
 * 辅助：构造节点 / 文档 / 解析器
 * ========================================================================== */

function mkNode(patch: Partial<LoreNode> & { uid: string; docPath: string }): LoreNode {
  return {
    blockId: null,
    parentId: null,
    sortOrder: 0,
    depth: 0,
    blockType: 'bullet',
    markdown: '',
    text: '',
    html: '',
    heading: 0,
    rawLevel: null,
    images: [],
    tags: [],
    weight: null,
    kind: null,
    source: { lineStart: 0, lineEnd: 1, rawLines: [], blankBefore: 0, dirty: false },
    ...patch,
  }
}

function mkDoc(docPath: string, nodes: LoreNode[]): LoreDocument {
  return {
    docPath,
    basename: docPath.replace(/^.*\//, '').replace(/\.md$/i, ''),
    title: docPath,
    titleSource: 'filename',
    titleLine: null,
    nodes,
    stats: {
      total: nodes.length,
      roots: nodes.length,
      maxDepth: 0,
      bullets: nodes.length,
      empties: 0,
      quotes: 0,
      headings: 0,
      images: 0,
      texts: 0,
      h1Count: 0,
      lineCount: nodes.length,
    },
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
}

interface ResolverConfig {
  /** linkpath（完整路径去 .md 或 basename）→ 目标完整路径。 */
  paths?: Record<string, string>
  /** `${docPath}#${blockId}` → uid。 */
  blocks?: Record<string, string>
  /** 若设置，按完整 docPath 的 basename 自动匹配。 */
  docs?: string[]
}

function makeResolver(config: ResolverConfig = {}): WikilinkResolver {
  const paths = config.paths ?? {}
  const blocks = config.blocks ?? {}
  const docs = config.docs ?? []
  return {
    resolveLinkpath(linkpath: string, _sourceDocPath: string): string | null {
      const key = linkpath.trim()
      if (Object.prototype.hasOwnProperty.call(paths, key)) return paths[key]
      const withExt = key.toLowerCase().endsWith('.md') ? key : `${key}.md`
      if (docs.includes(withExt)) return withExt
      const base = withExt.replace(/^.*\//, '')
      const hit = docs.find((d) => d.replace(/^.*\//, '') === base)
      return hit ?? null
    },
    resolveNodeByBlock(docPath: string, blockId: string): { uid: string } | null {
      const uid = blocks[`${docPath}#${blockId}`]
      return uid ? { uid } : null
    },
  }
}

/* ============================================================================
 * 一、parseWikilinks
 * ========================================================================== */

describe('parseWikilinks', () => {
  it('解析 [[笔记]] / [[笔记|别名]] / 标题链 / 块引用', () => {
    expect(parseWikilinks('[[笔记]]')).toEqual([
      {
        raw: '[[笔记]]',
        start: 0,
        end: 6,
        linkpath: '笔记',
        subpath: null,
        blockId: null,
        heading: null,
        alias: null,
      },
    ])

    const block = parseWikilinks('见 [[浮世地域集#^rl-a1b2c3|长明共和国]] 与 [[笔记]]')
    expect(block).toHaveLength(2)
    expect(block[0]).toMatchObject({
      raw: '[[浮世地域集#^rl-a1b2c3|长明共和国]]',
      linkpath: '浮世地域集',
      subpath: '^rl-a1b2c3',
      blockId: 'rl-a1b2c3',
      heading: null,
      alias: '长明共和国',
    })
    expect(block[0].start).toBe(2)
    expect(block[0].end).toBe(2 + block[0].raw.length)
    expect(block[1]).toMatchObject({ raw: '[[笔记]]', linkpath: '笔记', subpath: null, alias: null })
    expect(block[1].start).toBe('见 [[浮世地域集#^rl-a1b2c3|长明共和国]] 与 '.length)

    expect(parseWikilinks('[[#^lingneng|【灵能】]]')[0]).toMatchObject({
      linkpath: '',
      subpath: '^lingneng',
      blockId: 'lingneng',
      heading: null,
      alias: '【灵能】',
    })
    expect(parseWikilinks('[[笔记#标题|别名]]')[0]).toMatchObject({
      linkpath: '笔记',
      subpath: '标题',
      blockId: null,
      heading: '标题',
      alias: '别名',
    })
    expect(parseWikilinks('[[#本页标题|跳转]]')[0]).toMatchObject({
      linkpath: '',
      subpath: '本页标题',
      blockId: null,
      heading: '本页标题',
      alias: '跳转',
    })
    expect(parseWikilinks('[[笔记#标题]]')[0]).toMatchObject({
      linkpath: '笔记',
      subpath: '标题',
      heading: '标题',
      alias: null,
    })
    expect(parseWikilinks('[[笔记|]]')[0]).toMatchObject({ linkpath: '笔记', alias: null })
  })

  it('别名含 |、表格 \\|、首尾空白与特殊字符', () => {
    expect(parseWikilinks('[[笔记|别名|带竖线]]')[0]).toMatchObject({
      linkpath: '笔记',
      alias: '别名|带竖线',
    })
    // 表格中常见转义 `\|`
    expect(parseWikilinks('[[笔记\\|别名]]')[0]).toMatchObject({ linkpath: '笔记', alias: '别名' })
    expect(parseWikilinks('[[#^id1\\|别名]]')[0]).toMatchObject({
      linkpath: '',
      subpath: '^id1',
      blockId: 'id1',
      alias: '别名',
    })
    expect(parseWikilinks('[[  笔记  #  ^abc  |  别名  ]]')[0]).toMatchObject({
      linkpath: '笔记',
      subpath: '^abc',
      blockId: 'abc',
      alias: '别名',
    })
    const special = parseWikilinks('[[目录/笔记 (1)#标题 1|别名 & <y> (x)]]')[0]
    expect(special).toMatchObject({
      linkpath: '目录/笔记 (1)',
      subpath: '标题 1',
      heading: '标题 1',
      alias: '别名 & <y> (x)',
    })
    const blockSpecial = parseWikilinks('[[a/b#^block-1|别名]]')[0]
    expect(blockSpecial).toMatchObject({ linkpath: 'a/b', blockId: 'block-1', alias: '别名' })
  })

  it('跳过嵌入 ![[...]] 与转义 \\[[...]]，不匹配跨行/空目标', () => {
    expect(parseWikilinks('![[图片.png]]')).toEqual([])
    expect(parseWikilinks('![[图片.png|300]]')).toEqual([])
    expect(parseWikilinks('前 ![[图片.png]] 后 [[链接]]')).toEqual([
      expect.objectContaining({ raw: '[[链接]]', linkpath: '链接' }),
    ])
    expect(parseWikilinks('\\[[转义]]')).toEqual([])
    expect(parseWikilinks('![[a]] [[b]]')).toEqual([expect.objectContaining({ linkpath: 'b' })])
    expect(parseWikilinks('[[a\nb]]')).toEqual([])
    expect(parseWikilinks('[[a]]\n[[b]]').map((l) => l.linkpath)).toEqual(['a', 'b'])
    expect(parseWikilinks('[[ ]] [[#]] [[]]')).toEqual([])
    expect(parseWikilinks('[[]]')).toEqual([])
    expect(parseWikilinks('普通文本 no links')).toEqual([])
    expect(parseWikilinks('')).toEqual([])
  })

  it('同一行多个链接的偏移量正确覆盖原文', () => {
    const md = 'A [[一|1]] B [[二#^id2|2]] C [[#^id3]] D'
    const links = parseWikilinks(md)
    expect(links.map((l) => l.raw)).toEqual(['[[一|1]]', '[[二#^id2|2]]', '[[#^id3]]'])
    for (const l of links) {
      expect(md.slice(l.start, l.end)).toBe(l.raw)
    }
    expect(links.map((l) => l.blockId)).toEqual([null, 'id2', 'id3'])
  })

  it('与真实笔记中的双链一致', () => {
    const n403 = parseWikilinks('[[大静默]]')[0]
    expect(n403).toMatchObject({ linkpath: '大静默', subpath: null, alias: null })
    const n554 = parseWikilinks('前缀 [[#^lingneng|【灵能】]] 后缀')[0]
    expect(n554).toMatchObject({
      linkpath: '',
      subpath: '^lingneng',
      blockId: 'lingneng',
      heading: null,
      alias: '【灵能】',
    })
    expect('前缀 [[#^lingneng|【灵能】]] 后缀'.slice(n554.start, n554.end)).toBe('[[#^lingneng|【灵能】]]')
  })
})

/* ============================================================================
 * 二、parseEmbed / sanitizeLinkAlias
 * ========================================================================== */

describe('parseEmbed', () => {
  it('解析 ![[target]] 与 ![[target|width]]', () => {
    expect(parseEmbed('![[图片.png]]')).toEqual({ target: '图片.png', width: null, raw: '![[图片.png]]' })
    expect(parseEmbed('![[图片.png|300]]')).toEqual({ target: '图片.png', width: 300, raw: '![[图片.png|300]]' })
    expect(parseEmbed('![[附件/a b.png|120]]')).toEqual({
      target: '附件/a b.png',
      width: 120,
      raw: '![[附件/a b.png|120]]',
    })
    // 末段非纯数字 → 整段作为 target
    expect(parseEmbed('![[a.png|说明]]')).toEqual({ target: 'a.png|说明', width: null, raw: '![[a.png|说明]]' })
    expect(parseEmbed('![[a.png|0]]')).toEqual({ target: 'a.png|0', width: null, raw: '![[a.png|0]]' })
    // 多段时最后一段为数字 → width，前段保留在 target
    expect(parseEmbed('![[a.png|300|400]]')).toEqual({ target: 'a.png|300', width: 400, raw: '![[a.png|300|400]]' })
    expect(parseEmbed('![[ a.png | 300 ]]')).toEqual({ target: 'a.png', width: 300, raw: '![[ a.png | 300 ]]' })
    // 表格转义
    expect(parseEmbed('![[a.png\\|200]]')).toEqual({ target: 'a.png', width: 200, raw: '![[a.png\\|200]]' })
    // 子路径 / # 原样保留
    expect(parseEmbed('![[a/b.png#x]]')).toEqual({ target: 'a/b.png#x', width: null, raw: '![[a/b.png#x]]' })
  })

  it('不规范写法返回 null', () => {
    for (const bad of [
      '',
      '![[a.png]] ',
      ' ![[a.png]]',
      '[[a.png]]',
      '![a](b.png)',
      '![[ ]]',
      '![[|300]]',
      '![[a.png',
      '![[a.png]] tail',
      'x ![[a.png]]',
      '![[a.png]]![[b.png]]',
    ]) {
      expect(parseEmbed(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('sanitizeLinkAlias', () => {
  it('去掉 [] | # 与换行并折叠空白', () => {
    expect(sanitizeLinkAlias('  别名 [x] | # 你好\n世界  ')).toBe('别名 x 你好世界')
    expect(sanitizeLinkAlias('a[[b]]|c#d\ne')).toBe('abcde')
    expect(sanitizeLinkAlias('a\n\nb')).toBe('ab')
    expect(sanitizeLinkAlias('a \t  b')).toBe('a b')
    expect(sanitizeLinkAlias('a\u0000b')).toBe('a b')
    expect(sanitizeLinkAlias('')).toBe('')
    expect(sanitizeLinkAlias('   ')).toBe('')
    expect(sanitizeLinkAlias('正常别名（保留括号）')).toBe('正常别名（保留括号）')
  })
})

/* ============================================================================
 * 三、buildBlockLink / buildNoteLink
 * ========================================================================== */

describe('buildBlockLink', () => {
  it('同文档 → [[#^id|alias]]；跨文档默认完整路径去 .md', () => {
    expect(buildBlockLink('设定/浮世地域集.md', '设定/浮世地域集.md', 'rl-a1b2c3', { alias: '长明共和国' })).toBe(
      '[[#^rl-a1b2c3|长明共和国]]'
    )
    expect(buildBlockLink('设定/浮世地域集.md', '设定/浮世地域集.md', 'rl-a1b2c3')).toBe('[[#^rl-a1b2c3]]')
    expect(
      buildBlockLink('设定/恋爱请在世界毁灭后.md', '设定/浮世地域集.md', 'lingneng', { alias: '【灵能】' })
    ).toBe('[[设定/浮世地域集#^lingneng|【灵能】]]')
    expect(buildBlockLink('设定/恋爱请在世界毁灭后.md', '设定/浮世地域集.md', 'lingneng')).toBe(
      '[[设定/浮世地域集#^lingneng]]'
    )
    // shortest 仅在显式 true 时使用 basename
    expect(
      buildBlockLink('设定/恋爱请在世界毁灭后.md', '设定/浮世地域集.md', 'lingneng', {
        alias: '【灵能】',
        shortest: true,
      })
    ).toBe('[[浮世地域集#^lingneng|【灵能】]]')
    expect(
      buildBlockLink('设定/恋爱请在世界毁灭后.md', '设定/浮世地域集.md', 'lingneng', { shortest: false })
    ).toBe('[[设定/浮世地域集#^lingneng]]')
  })

  it('规范化：^ 前缀剥离、alias 清洗、路径反斜杠、空块 ID', () => {
    expect(buildBlockLink('a.md', 'a.md', '^rl-a1b2c3', { alias: ' 标题 [x] | # a ' })).toBe(
      '[[#^rl-a1b2c3|标题 x a]]'
    )
    expect(buildBlockLink('设定\\子目录\\a.md', '设定\\子目录\\a.md', 'id1')).toBe('[[#^id1]]')
    expect(buildBlockLink('a.md', 'b.md', 'id1')).toBe('[[b#^id1]]')
    expect(buildBlockLink('a.md', 'a', 'id1')).toBe('[[#^id1]]')
    expect(buildBlockLink('a.md', 'b.md', '')).toBe('')
    expect(buildBlockLink('a.md', 'b.md', '   ')).toBe('')
    expect(buildBlockLink('a.md', 'b.md', 'id1', { alias: '   ' })).toBe('[[b#^id1]]')
    expect(buildBlockLink('a.md', '目录/子 目录/笔记.md', 'id1')).toBe('[[目录/子 目录/笔记#^id1]]')
  })

  it('生成结果可经 parseWikilinks 还原', () => {
    const link = buildBlockLink('设定/恋爱请在世界毁灭后.md', '设定/浮世地域集.md', 'rl-a1b2c3', {
      alias: '长明共和国',
    })
    expect(parseWikilinks(link)[0]).toMatchObject({
      linkpath: '设定/浮世地域集',
      subpath: '^rl-a1b2c3',
      blockId: 'rl-a1b2c3',
      heading: null,
      alias: '长明共和国',
    })
    const same = buildBlockLink('设定/a.md', '设定/a.md', 'lingneng', { alias: '【灵能】' })
    expect(parseWikilinks(same)[0]).toMatchObject({
      linkpath: '',
      subpath: '^lingneng',
      blockId: 'lingneng',
      alias: '【灵能】',
    })
    const special = buildBlockLink('a.md', '目录/笔记 (1).md', 'id-1', { alias: '别名 & <x>' })
    expect(parseWikilinks(special)[0]).toMatchObject({
      linkpath: '目录/笔记 (1)',
      blockId: 'id-1',
      alias: '别名 & <x>',
    })
  })
})

describe('buildNoteLink', () => {
  it('默认完整路径去 .md；shortest 用 basename；alias 可选', () => {
    expect(buildNoteLink('人物/某角色.md', '设定/浮世地域集.md')).toBe('[[人物/某角色]]')
    expect(buildNoteLink('人物/某角色.md', null, { shortest: true })).toBe('[[某角色]]')
    expect(buildNoteLink('人物/某角色.md', '设定/浮世地域集.md', { alias: '某角色' })).toBe(
      '[[人物/某角色|某角色]]'
    )
    expect(buildNoteLink('note.MD', null)).toBe('[[note]]')
    expect(buildNoteLink('设定/浮世地域集.md', '设定/浮世地域集.md')).toBe('[[设定/浮世地域集]]')
    expect(buildNoteLink('', null)).toBe('')
    expect(buildNoteLink('   ', null)).toBe('')
    expect(buildNoteLink('人物/某角色.md', null, { alias: ' 角色 [x] | # y ' })).toBe(
      '[[人物/某角色|角色 x y]]'
    )
    expect(buildNoteLink('人物\\某角色.md', null)).toBe('[[人物/某角色]]')
  })

  it('生成结果可经 parseWikilinks 还原', () => {
    const link = buildNoteLink('人物/某角色.md', '设定/浮世地域集.md', { alias: '某角色' })
    expect(parseWikilinks(link)[0]).toMatchObject({
      linkpath: '人物/某角色',
      subpath: null,
      blockId: null,
      alias: '某角色',
    })
    const plain = buildNoteLink('人物/某角色.md', null)
    expect(parseWikilinks(plain)[0]).toMatchObject({ linkpath: '人物/某角色', alias: null, subpath: null })
  })
})

describe('isSettingNotePath', () => {
  it('仅设定文件夹下的 .md 笔记（扩展名大小写不敏感）', () => {
    expect(isSettingNotePath('设定/浮世地域集.md', '设定')).toBe(true)
    expect(isSettingNotePath('设定/sub/a.MD', '设定')).toBe(true)
    expect(isSettingNotePath('设定/sub/deep/a.md', '设定')).toBe(true)
    expect(isSettingNotePath('设定/浮世地域集.md', '设定/')).toBe(true)
    expect(isSettingNotePath('设定\\浮世地域集.md', '设定')).toBe(true)
    expect(isSettingNotePath('设定/a.txt', '设定')).toBe(false)
    expect(isSettingNotePath('设定2/a.md', '设定')).toBe(false)
    expect(isSettingNotePath('foo/设定/a.md', '设定')).toBe(false)
    expect(isSettingNotePath('设定/a.md', '')).toBe(false)
    expect(isSettingNotePath('设定', '设定')).toBe(false)
    expect(isSettingNotePath('设定/a.md', '/')).toBe(false)
  })
})

/* ============================================================================
 * 四、目标解析与出链扫描
 * ========================================================================== */

const SOURCE = '设定/恋爱请在世界毁灭后.md'
const FUSHI = '设定/浮世地域集.md'
const CHARACTER = '人物/某角色.md'

function buildResolver(): WikilinkResolver {
  return makeResolver({
    paths: { 浮世地域集: FUSHI, 某角色: CHARACTER, 大静默: '设定/大静默.md' },
    blocks: {
      [`${FUSHI}#lingneng`]: 'b:lingneng',
      [`${SOURCE}#local1`]: 'b:local1',
      [`${SOURCE}#n3id`]: 'b:n3id',
    },
  })
}

describe('resolveWikilinkTarget / scanNodeLinks', () => {
  it('resolveWikilinkTarget：块引用 / 页链 / 标题链 / 同笔记 / 未解析', () => {
    const r = buildResolver()
    expect(resolveWikilinkTarget({ linkpath: '浮世地域集', blockId: 'lingneng', heading: null }, SOURCE, r)).toEqual({
      kind: 'block',
      targetDocPath: FUSHI,
      targetUid: 'b:lingneng',
      resolved: true,
    })
    // 文档解析成功但块不存在 → unresolved，targetDocPath 仍保留
    expect(resolveWikilinkTarget({ linkpath: '浮世地域集', blockId: 'nope', heading: null }, SOURCE, r)).toEqual({
      kind: 'unresolved',
      targetDocPath: FUSHI,
      targetUid: null,
      resolved: false,
    })
    // 目标笔记不存在
    expect(resolveWikilinkTarget({ linkpath: '不存在', blockId: 'x', heading: null }, SOURCE, r)).toEqual({
      kind: 'unresolved',
      targetDocPath: null,
      targetUid: null,
      resolved: false,
    })
    expect(resolveWikilinkTarget({ linkpath: '某角色', blockId: null, heading: null }, SOURCE, r)).toEqual({
      kind: 'note',
      targetDocPath: CHARACTER,
      targetUid: null,
      resolved: true,
    })
    expect(resolveWikilinkTarget({ linkpath: '某角色', blockId: null, heading: '标题' }, SOURCE, r)).toEqual({
      kind: 'heading',
      targetDocPath: CHARACTER,
      targetUid: null,
      resolved: true,
    })
    // 同笔记块引用
    expect(resolveWikilinkTarget({ linkpath: '', blockId: 'local1', heading: null }, SOURCE, r)).toEqual({
      kind: 'block',
      targetDocPath: SOURCE,
      targetUid: 'b:local1',
      resolved: true,
    })
    // 同笔记块引用块不存在
    expect(resolveWikilinkTarget({ linkpath: '', blockId: 'missing', heading: null }, SOURCE, r)).toEqual({
      kind: 'unresolved',
      targetDocPath: SOURCE,
      targetUid: null,
      resolved: false,
    })
    // 同笔记标题链
    expect(resolveWikilinkTarget({ linkpath: '', blockId: null, heading: '本页标题' }, SOURCE, r)).toEqual({
      kind: 'heading',
      targetDocPath: SOURCE,
      targetUid: null,
      resolved: true,
    })
    // 页链未解析
    expect(resolveWikilinkTarget({ linkpath: '不存在', blockId: null, heading: null }, SOURCE, r)).toEqual({
      kind: 'unresolved',
      targetDocPath: null,
      targetUid: null,
      resolved: false,
    })
  })

  it('scanNodeLinks 按出现顺序返回出链及解析结果', () => {
    const md = [
      '见 [[浮世地域集#^lingneng|【灵能】]]',
      '见 [[某角色]] 与 [[某角色|别名]]',
      '见 [[#^local1]] 与 [[#^不存在的块]]',
      '见 [[不存在]]',
      '见 [[浮世地域集#标题]] 与 [[#本页标题]]',
      '见 [[浮世地域集#^nope]]',
    ].join('\n')
    const parsed = parseLoreMarkdown(`- ${md.split('\n')[0]}`)
    const node = mkNode({
      uid: 'n1',
      docPath: SOURCE,
      markdown: md,
      text: parsed.nodes[0].text,
    })
    const links = scanNodeLinks(node, buildResolver())
    expect(links.map((l) => [l.linkpath, l.blockId, l.kind, l.targetDocPath, l.targetUid, l.resolved])).toEqual([
      ['浮世地域集', 'lingneng', 'block', FUSHI, 'b:lingneng', true],
      ['某角色', null, 'note', CHARACTER, null, true],
      ['某角色', null, 'note', CHARACTER, null, true],
      ['', 'local1', 'block', SOURCE, 'b:local1', true],
      ['', '不存在的块', 'unresolved', SOURCE, null, false],
      ['不存在', null, 'unresolved', null, null, false],
      ['浮世地域集', null, 'heading', FUSHI, null, true],
      ['', null, 'heading', SOURCE, null, true],
      ['浮世地域集', 'nope', 'unresolved', FUSHI, null, false],
    ])
    expect(links[0]).toMatchObject({
      raw: '[[浮世地域集#^lingneng|【灵能】]]',
      subpath: '^lingneng',
      alias: '【灵能】',
    })
    expect(links[1]).toMatchObject({ raw: '[[某角色]]', subpath: null, alias: null })
    expect(links[2]).toMatchObject({ raw: '[[某角色|别名]]', alias: '别名' })
    expect(links[3]).toMatchObject({ raw: '[[#^local1]]', subpath: '^local1', alias: null })
  })

  it('scanNodeLinks 无链接返回空数组；嵌入不计入出链', () => {
    const plain = mkNode({ uid: 'n1', docPath: SOURCE, markdown: '纯文本 ![[图片.png]]' })
    expect(scanNodeLinks(plain, buildResolver())).toEqual([])
  })
})

/* ============================================================================
 * 五、反向链接索引
 * ========================================================================== */

describe('buildBacklinkIndex / backlinksForNode / backlinksForNote', () => {
  const resolver = buildResolver()

  it('块引用 / 页链 / 标题链 / 同笔记块引用 / 自引用排除 / 去重', () => {
    const docA = mkDoc('设定/A.md', [
      mkNode({
        uid: 'n1',
        docPath: '设定/A.md',
        markdown: '链接到 [[B#^b1|块]] 和 [[B]]',
        text: '链接到 块 和 B',
        source: { lineStart: 2, lineEnd: 3, rawLines: [], blankBefore: 0, dirty: false },
      }),
      mkNode({ uid: 'n2', docPath: '设定/A.md', markdown: '[[#^a1]]', source: { lineStart: 4, lineEnd: 5, rawLines: [], blankBefore: 0, dirty: false } }),
      mkNode({ uid: 'b:n3id', docPath: '设定/A.md', blockId: 'n3id', markdown: '自引用 [[#^n3id]]' }),
      mkNode({
        uid: 'n4',
        docPath: '设定/A.md',
        markdown: '重复 [[B#^b1|块]] 两次 [[B#^b1|块]]',
        source: { lineStart: 9, lineEnd: 10, rawLines: [], blankBefore: 0, dirty: false },
      }),
      mkNode({ uid: 'n5', docPath: '设定/A.md', markdown: '标题链 [[B#标题]]' }),
      mkNode({ uid: 'n6', docPath: '设定/A.md', markdown: '悬空 [[B#^nope]] 与 [[不存在]]' }),
    ])
    const docB = mkDoc('设定/B.md', [
      mkNode({
        uid: 'b:b1',
        docPath: '设定/B.md',
        blockId: 'b1',
        markdown: '被引用节点',
        text: '被引用节点',
        source: { lineStart: 0, lineEnd: 1, rawLines: [], blankBefore: 0, dirty: false },
      }),
    ])
    const r = makeResolver({
      docs: ['设定/A.md', '设定/B.md'],
      blocks: { '设定/B.md#b1': 'b:b1', '设定/A.md#a1': 'b:a1', '设定/A.md#n3id': 'b:n3id' },
    })
    const index = buildBacklinkIndex([docA, docB], r)

    // 块引用聚合到 byNodeKey
    const b1 = index.byNodeKey['设定/B.md#b1']
    expect(b1).toHaveLength(2)
    expect(b1[0]).toEqual({
      sourceDocPath: '设定/A.md',
      sourceUid: 'n1',
      sourceBlockId: null,
      sourceLine: 2,
      sourceText: '链接到 块 和 B',
      excerpt: '链接到 [[B#^b1|块]] 和 [[B]]',
      raw: '[[B#^b1|块]]',
      kind: 'block',
      targetDocPath: '设定/B.md',
      targetBlockId: 'b1',
      targetPath: null,
    })
    // 同一节点内完全相同链接去重
    expect(b1[1].sourceUid).toBe('n4')
    expect(b1[1].excerpt).toBe('重复 [[B#^b1|块]] 两次 [[B#^b1|块]]')

    // 同笔记块引用
    const a1 = index.byNodeKey['设定/A.md#a1']
    expect(a1).toHaveLength(1)
    expect(a1[0]).toMatchObject({
      sourceDocPath: '设定/A.md',
      sourceUid: 'n2',
      kind: 'block',
      targetDocPath: '设定/A.md',
      targetBlockId: 'a1',
      targetPath: null,
      raw: '[[#^a1]]',
    })

    // 自引用被排除
    expect(index.byNodeKey['设定/A.md#n3id']).toBeUndefined()

    // 悬空块引用仍按目标文档 + blockId 入索引
    const nope = index.byNodeKey['设定/B.md#nope']
    expect(nope).toHaveLength(1)
    expect(nope[0]).toMatchObject({ sourceUid: 'n6', kind: 'block', targetBlockId: 'nope' })

    // 页链 / 标题链 → byNotePath
    const noteB = index.byNotePath['设定/B.md']
    expect(noteB).toHaveLength(2)
    expect(noteB[0]).toMatchObject({
      sourceDocPath: '设定/A.md',
      sourceUid: 'n1',
      kind: 'note',
      targetDocPath: '设定/B.md',
      targetBlockId: null,
      targetPath: '设定/B.md',
      raw: '[[B]]',
    })
    expect(noteB[1]).toMatchObject({ sourceUid: 'n5', raw: '[[B#标题]]', kind: 'note' })

    // 未解析笔记链接不入索引
    expect(index.byNotePath['不存在.md']).toBeUndefined()
    expect(Object.keys(index.byNotePath)).toEqual(['设定/B.md'])

    // 查询辅助
    expect(backlinksForNode(index, '设定/B.md', 'b1')).toBe(b1)
    expect(backlinksForNote(index, '设定/B.md')).toBe(noteB)
    expect(backlinksForNode(index, '设定/B.md', 'missing')).toEqual([])
    expect(backlinksForNote(index, 'missing.md')).toEqual([])
  })

  it('截断：sourceText 120 字、excerpt 160 字；sourceLine 未知为 null', () => {
    const longText = '字'.repeat(150)
    const longLinkLine = `${'前'.repeat(200)} [[B#^b1]]`
    const docA = mkDoc('设定/A.md', [
      mkNode({
        uid: 'n1',
        docPath: '设定/A.md',
        markdown: longLinkLine,
        text: longText,
        source: { lineStart: -1, lineEnd: -1, rawLines: [], blankBefore: 0, dirty: true },
      }),
    ])
    const docB = mkDoc('设定/B.md', [mkNode({ uid: 'b:b1', docPath: '设定/B.md', blockId: 'b1' })])
    const r = makeResolver({
      docs: ['设定/A.md', '设定/B.md'],
      blocks: { '设定/B.md#b1': 'b:b1' },
    })
    const index = buildBacklinkIndex([docA, docB], r)
    const entry = index.byNodeKey['设定/B.md#b1'][0]
    expect(entry.sourceText).toHaveLength(120)
    expect(entry.sourceText).toBe('字'.repeat(120))
    expect(entry.excerpt).toHaveLength(160)
    expect(entry.sourceLine).toBeNull()
    expect(entry.raw).toBe('[[B#^b1]]')
  })

  it('多行 quote 节点：excerpt 取链接所在行而不是整段', () => {
    const docA = mkDoc('设定/A.md', [
      mkNode({
        uid: 'n1',
        docPath: '设定/A.md',
        blockType: 'quote',
        markdown: '第一行没有链接\n第二行 [[B#^b1|块]]\n第三行',
      }),
    ])
    const docB = mkDoc('设定/B.md', [mkNode({ uid: 'b:b1', docPath: '设定/B.md', blockId: 'b1' })])
    const r = makeResolver({ docs: ['设定/A.md', '设定/B.md'], blocks: { '设定/B.md#b1': 'b:b1' } })
    const entry = backlinksForNode(buildBacklinkIndex([docA, docB], r), '设定/B.md', 'b1')[0]
    expect(entry.excerpt).toBe('第二行 [[B#^b1|块]]')
  })

  it('真实笔记：恋爱请标题/节点中的 [[大静默]] 可解析为页链并进入反向链接', () => {
    const loveMd = '- [[大静默]]\n- 其他'
    const parsed = parseLoreMarkdown(loveMd, { docPath: SOURCE })
    const doc = mkDoc(SOURCE, parsed.nodes)
    const r = makeResolver({ docs: ['设定/大静默.md', SOURCE] })
    const index = buildBacklinkIndex([doc], r)
    const noteBacklinks = backlinksForNote(index, '设定/大静默.md')
    expect(noteBacklinks).toHaveLength(1)
    expect(noteBacklinks[0]).toMatchObject({
      sourceDocPath: SOURCE,
      sourceUid: 'n1',
      raw: '[[大静默]]',
      kind: 'note',
      targetDocPath: '设定/大静默.md',
      targetPath: '设定/大静默.md',
      targetBlockId: null,
      excerpt: '[[大静默]]',
    })
  })
})
