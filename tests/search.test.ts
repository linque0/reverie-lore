/**
 * 检索（search.ts）单元测试：多词元 AND、相关性排序、祖先保留、跨文档合并、高亮切分。
 * 期望值对齐桌面端 `lore-search.js` 与 CONTRACTS 2.3。
 */

import { describe, expect, it } from 'vitest'
import {
  ancestorPathText,
  highlightSegments,
  matchLoreNode,
  parseLoreQuery,
  searchLoreDocuments,
  searchLoreNodes,
} from '../src/core/search'
import { indexLoreTree } from '../src/core/tree'
import { cleanTagInput, collectTagPool } from '../src/core/tags'
import type { LoreDocument, LoreNode, LoreNodeIndex } from '../src/core/types'

function makeNode(
  uid: string,
  parentId: string | null,
  text: string,
  tags: string[] = [],
  extra: Partial<LoreNode> = {}
): LoreNode {
  return {
    uid,
    blockId: null,
    docPath: '设定/搜索测试.md',
    parentId,
    sortOrder: 0,
    depth: 0,
    blockType: 'bullet',
    markdown: text,
    text,
    html: text,
    heading: 0,
    rawLevel: null,
    images: [],
    tags,
    kind: null,
    source: { lineStart: -1, lineEnd: -1, rawLines: [], blankBefore: 0, dirty: false },
    ...extra,
  }
}

function makeDoc(docPath: string, nodes: LoreNode[]): LoreDocument {
  return {
    docPath,
    basename: docPath.replace(/^.*\//, '').replace(/\.md$/, ''),
    title: docPath,
    titleSource: 'filename',
    titleLine: null,
    nodes,
  } as unknown as LoreDocument
}

describe('标签候选', () => {
  it('合并跨文档使用记录、旧节点独有标签和未绑定的标签，常用标签在前', () => {
    const a = makeDoc('A.md', [makeNode('a', null, 'A', ['城市', '历史'])])
    const b = makeDoc('B.md', [makeNode('b', null, 'B', ['城市'])])
    expect(collectTagPool([a, b], ['城市', '人物'])).toEqual([
      { name: '城市', count: 2 }, { name: '历史', count: 1 }, { name: '人物', count: 0 },
    ])
  })

  it('兼容井号和空格，保留超长输入供面板提示', () => {
    expect(cleanTagInput('   ##  人物   分类  ')).toBe('人物 分类')
    expect(cleanTagInput('长'.repeat(21))).toHaveLength(21)
  })
})

describe('search：查询解析', () => {
  it('# 筛选完整标签，区分正文、相似名称和带空格的标签', () => {
    const node = makeNode('x', null, '#地理', ['地理学', 'TESt 组'])
    expect(matchLoreNode(node, parseLoreQuery('地理')).matched).toBe(true)
    expect(matchLoreNode(node, parseLoreQuery('#地理')).matched).toBe(false)
    expect(matchLoreNode(node, parseLoreQuery('  #test   组  '))).toEqual({
      matched: true, textHit: false, matchedTags: ['TESt 组'], score: 70,
    })
  })

  it('parseLoreQuery 拆分、去重、小写化与空白归一', () => {
    expect(parseLoreQuery('')).toEqual([])
    expect(parseLoreQuery('   ')).toEqual([])
    expect(parseLoreQuery('长明')).toEqual(['长明'])
    expect(parseLoreQuery('  长明   Alpha  长明  alpha ')).toEqual(['长明', 'alpha'])
    expect(parseLoreQuery('A\tB\nC')).toEqual(['a', 'b', 'c'])
  })
})

describe('search：matchLoreNode 打分', () => {
  const node = makeNode('c3', 'r2', '白霜长剑', ['武器', '长明遗物'])

  it('正文命中、标签命中与多词元 AND', () => {
    const tagOnly = matchLoreNode(node, ['长明', '武器'])
    expect(tagOnly.matched).toBe(true)
    expect(tagOnly.textHit).toBe(false)
    expect(tagOnly.matchedTags).toEqual(['武器', '长明遗物'])
    // 标签完全匹配 70 + 前缀匹配 45
    expect(tagOnly.score).toBe(115)

    const textAndTag = matchLoreNode(node, ['白霜', '长明'])
    expect(textAndTag.matched).toBe(true)
    expect(textAndTag.textHit).toBe(true)
    // 文本前缀 90 + 标签前缀 45
    expect(textAndTag.score).toBe(135)

    const fail = matchLoreNode(node, ['白霜', '不存在'])
    expect(fail).toEqual({ matched: false, textHit: false, matchedTags: [], score: 0 })
  })

  it('完全匹配 > 前缀匹配 > 中间命中；多词连续短语加分', () => {
    expect(matchLoreNode(makeNode('x', null, '长明'), ['长明']).score).toBe(120)
    expect(matchLoreNode(makeNode('x', null, '长明城'), ['长明']).score).toBe(90)
    expect(matchLoreNode(makeNode('x', null, '关于长明'), ['长明']).score).toBe(63)
    // 位置超过 40 后保底 25
    expect(matchLoreNode(makeNode('x', null, `${'甲'.repeat(50)}长明`), ['长明']).score).toBe(25)
    // 标签完全 70 / 前缀 45 / 中间 30
    expect(matchLoreNode(makeNode('x', null, '无关', ['长明']), ['长明']).score).toBe(70)
    expect(matchLoreNode(makeNode('x', null, '无关', ['长明遗物']), ['长明']).score).toBe(45)
    expect(matchLoreNode(makeNode('x', null, '无关', ['古长明']), ['长明']).score).toBe(30)

    // Hello 前缀 90 + World 中间 59 + 短语 'hello world' 35 = 184
    const phrase = matchLoreNode(makeNode('x', null, 'Hello World'), ['hello', 'world'])
    expect(phrase.matched).toBe(true)
    expect(phrase.score).toBe(184)
  })

  it('空词元 / 空节点不匹配', () => {
    expect(matchLoreNode(node, [])).toEqual({ matched: false, textHit: false, matchedTags: [], score: 0 })
    expect(matchLoreNode(null as unknown as LoreNode, ['长明']).matched).toBe(false)
  })
})

describe('search：searchLoreNodes 排序与祖先保留', () => {
  const sample: LoreNode[] = [
    makeNode('r1', null, '世界地理', ['地理']),
    makeNode('c1', 'r1', '长明城', ['城池', '核心']),
    makeNode('c2', 'c1', '长明钟塔的古老钟声', ['地标', '长明']),
    makeNode('r2', null, '神兵谱', ['器物']),
    makeNode('c3', 'r2', '白霜长剑', ['武器', '长明遗物']),
    makeNode('c4', 'r2', '关于长明的残页记载', []),
    makeNode('c5', 'r2', '长明', []),
    { ...makeNode('del', 'r1', '已删除长明节点', []), deletedAt: 123 } as LoreNode,
  ]
  const byId = new Map(sample.map((n) => [n.uid, n]))

  it('按相关性排序并排除已删除节点', () => {
    const res = searchLoreNodes(sample, byId, ' 长明 ')
    expect(res.query).toBe('长明')
    expect(res.tokens).toEqual(['长明'])
    expect(res.hits.map((h) => h.node.uid)).toEqual(['c2', 'c5', 'c1', 'c4', 'c3'])
    expect(res.hits.map((h) => h.score)).toEqual([160, 120, 90, 63, 45])
    expect(res.hitIds.has('del')).toBe(false)
    expect(res.hits.some((h) => h.node.uid === 'del')).toBe(false)
    // 首条带祖先路径与匹配标签
    expect(res.hits[0].path).toBe('世界地理 › 长明城')
    expect(res.hits[0].matchedTags).toEqual(['长明'])
    expect(res.hits[0].matchedTagSet.has('长明')).toBe(true)
    expect(res.hits[0].textHit).toBe(true)
    expect(res.hits[0].order).toBe(2)
  })

  it('hitIds 仅直接命中；keepIds 含祖先链', () => {
    const res = searchLoreNodes(sample, byId, '长明')
    expect([...res.hitIds].sort()).toEqual(['c1', 'c2', 'c3', 'c4', 'c5'])
    expect([...res.keepIds].sort()).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'r1', 'r2'])
    expect(res.hitIds.has('r1')).toBe(false)
    expect(res.hitIds.has('r2')).toBe(false)
  })

  it('空查询返回空结果与原文 query', () => {
    const res = searchLoreNodes(sample, byId, '   ')
    expect(res.query).toBe('')
    expect(res.tokens).toEqual([])
    expect(res.hits).toEqual([])
    expect(res.hitIds.size).toBe(0)
    expect(res.keepIds.size).toBe(0)
  })

  it('docPath 参数优先于 node.docPath；否则回退 node.docPath', () => {
    const override = searchLoreNodes(sample, byId, '长明', '设定/外部.md')
    expect(override.hits.every((h) => h.docPath === '设定/外部.md')).toBe(true)
    const fallback = searchLoreNodes(sample, byId, '长明')
    expect(fallback.hits.every((h) => h.docPath === '设定/搜索测试.md')).toBe(true)
  })

  it('多词元 AND：缺任一词元不命中', () => {
    const res = searchLoreNodes(sample, byId, '长明 钟塔')
    expect(res.hits.map((h) => h.node.uid)).toEqual(['c2'])
    expect(res.keepIds.has('c1')).toBe(true)
    expect(res.keepIds.has('r1')).toBe(true)
    expect(searchLoreNodes(sample, byId, '长明 不存在').hits).toEqual([])
  })
})

describe('search：ancestorPathText', () => {
  const byId = new Map<string, LoreNode>([
    ['r1', makeNode('r1', null, '世界地理')],
    ['c1', makeNode('c1', 'r1', '长明城')],
    ['c2', makeNode('c2', 'c1', '长明钟塔的古老钟声')],
  ])

  it('生成多级祖先路径、支持自定义分隔符', () => {
    expect(ancestorPathText(byId.get('r1') as LoreNode, byId)).toBe('')
    expect(ancestorPathText(byId.get('c2') as LoreNode, byId)).toBe('世界地理 › 长明城')
    expect(ancestorPathText(byId.get('c2') as LoreNode, byId, ' / ')).toBe('世界地理 / 长明城')
    // 无文本的祖先使用占位名
    const blank = new Map(byId)
    blank.set('c1', makeNode('c1', 'r1', '   '))
    expect(ancestorPathText(byId.get('c2') as LoreNode, blank)).toBe('世界地理 › 未命名节点')
  })

  it('防环与断链', () => {
    const loop = new Map<string, LoreNode>([
      ['a', makeNode('a', 'b', 'A')],
      ['b', makeNode('b', 'a', 'B')],
    ])
    expect(ancestorPathText(loop.get('a') as LoreNode, loop)).toBe('B')
    const orphan = makeNode('o', 'ghost', '孤儿')
    expect(ancestorPathText(orphan, new Map([[orphan.uid, orphan]]))).toBe('')
  })
})

describe('search：searchLoreDocuments 跨文档合并', () => {
  const nodesA = [
    makeNode('a0', null, '长明', [], { docPath: '设定/a.md', sortOrder: 0 }),
    makeNode('a1', null, '长明城', [], { docPath: '设定/a.md', sortOrder: 1000 }),
  ]
  const nodesB = [
    makeNode('rB', null, '钟塔谱系', [], { docPath: '设定/b.md', sortOrder: 0 }),
    makeNode('b0', null, '无关但有标签', ['长明'], { docPath: '设定/b.md', sortOrder: 1000 }),
    makeNode('b1', 'rB', '长明钟塔', ['长明'], { docPath: '设定/b.md', sortOrder: 0 }),
    makeNode('b2', null, '别的', [], { docPath: '设定/b.md', sortOrder: 2000 }),
  ]
  const docs = [makeDoc('设定/a.md', nodesA), makeDoc('设定/b.md', nodesB)]
  const indexes: Record<string, LoreNodeIndex> = {
    '设定/a.md': indexLoreTree(nodesA),
    '设定/b.md': indexLoreTree(nodesB),
  }

  it('合并命中并按全局相关性排序，order 使用文档偏移 + 文档内顺序', () => {
    const res = searchLoreDocuments(docs, indexes, '长明')
    expect(res.query).toBe('长明')
    expect(res.tokens).toEqual(['长明'])
    // b1 160（order 2+2=4）、a0 120（0）、a1 90（1）、b0 70（2+1=3）
    expect(res.hits.map((h) => h.node.uid)).toEqual(['b1', 'a0', 'a1', 'b0'])
    expect(res.hits.map((h) => h.order)).toEqual([4, 0, 1, 3])
    expect(res.hits.map((h) => h.docPath)).toEqual([
      '设定/b.md',
      '设定/a.md',
      '设定/a.md',
      '设定/b.md',
    ])
  })

  it('hitIds / keepIds 按文档分桶（命中 + 祖先）', () => {
    const res = searchLoreDocuments(docs, indexes, '长明')
    expect([...res.hitIds['设定/a.md']].sort()).toEqual(['a0', 'a1'])
    expect([...res.keepIds['设定/a.md']].sort()).toEqual(['a0', 'a1'])
    expect([...res.hitIds['设定/b.md']].sort()).toEqual(['b0', 'b1'])
    expect([...res.keepIds['设定/b.md']].sort()).toEqual(['b0', 'b1', 'rB'])
  })

  it('空查询返回契约规定的最小结果对象', () => {
    expect(searchLoreDocuments(docs, indexes, '   ')).toEqual({
      query: '',
      tokens: [],
      hits: [],
      hitIds: {},
      keepIds: {},
    })
  })

  it('无文档但查询非空：返回 tokens 与空结果', () => {
    expect(searchLoreDocuments([], {}, '长明')).toEqual({
      query: '长明',
      tokens: ['长明'],
      hits: [],
      hitIds: {},
      keepIds: {},
    })
  })

  it('缺索引时退化使用 doc.nodes（宽容）', () => {
    const nodeC = makeNode('c0', null, '长明', [], { docPath: '设定/c.md' })
    const res = searchLoreDocuments([makeDoc('设定/c.md', [nodeC])], {}, '长明')
    expect(res.hits).toHaveLength(1)
    expect(res.hits[0].docPath).toBe('设定/c.md')
    expect(res.hits[0].order).toBe(0)
    expect(res.hitIds['设定/c.md'].has('c0')).toBe(true)
  })
})

describe('search：highlightSegments', () => {
  it('切分、大小写无关与重叠区间合并', () => {
    expect(highlightSegments('长明城的古老长明钟', ['长明'])).toEqual([
      { text: '长明', mark: true },
      { text: '城的古老', mark: false },
      { text: '长明', mark: true },
      { text: '钟', mark: false },
    ])
    expect(highlightSegments('HelloWorld', ['hello', 'lowo'])).toEqual([
      { text: 'HelloWo', mark: true },
      { text: 'rld', mark: false },
    ])
    expect(highlightSegments('普通文本', ['无命中'])).toEqual([{ text: '普通文本', mark: false }])
    // 相邻区间合并
    expect(highlightSegments('abcd', ['ab', 'cd'])).toEqual([{ text: 'abcd', mark: true }])
    // 重叠区间合并
    expect(highlightSegments('abcd', ['abc', 'bcd'])).toEqual([{ text: 'abcd', mark: true }])
  })

  it('空文本 / 空词元 / 空词项', () => {
    expect(highlightSegments('', ['x'])).toEqual([{ text: '', mark: false }])
    expect(highlightSegments('abc', [])).toEqual([{ text: 'abc', mark: false }])
    expect(highlightSegments('abc', [''])).toEqual([{ text: 'abc', mark: false }])
  })
})
