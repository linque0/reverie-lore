/**
 * 关联关系（relations.ts）与标签配色 / 清洗（tags.ts）单元测试。
 * 期望值对齐桌面端 `tagcolors.js` / `relation-kinds.js` 与 CONTRACTS 1.6 / 2.3。
 */

import { describe, expect, it } from 'vitest'
import {
  REL_KIND_LABEL,
  REL_PRESETS,
  createRelationId,
  endpointKey,
  findDanglingRelations,
  isSelfRelation,
  normalizeRelationFields,
  relColor,
  relIconFor,
  relKindLabel,
  relationColor,
  relationIcon,
  relationsOf,
  remapDocRelations,
  remapNodeRelations,
  removeRelationsForNodes,
  sameEndpoint,
  validateRelationInput,
} from '../src/core/relations'
import type { RelationEndpointInfo } from '../src/core/relations'
import {
  TAG_PALETTE,
  normalizeTagName,
  sanitizeNodeTags,
  tagColor,
} from '../src/core/tags'
import type { LoreRelation, LoreRelationEndpoint } from '../src/core/types'

const NODE_A: LoreRelationEndpoint = { kind: 'node', docPath: '设定/a.md', blockId: 'n1' }
const NODE_B: LoreRelationEndpoint = { kind: 'node', docPath: '设定/a.md', blockId: 'n2' }
const NODE_C: LoreRelationEndpoint = { kind: 'node', docPath: '设定/a.md', blockId: 'n3' }
const SET_A: LoreRelationEndpoint = { kind: 'set', docPath: '设定/a.md' }
const SET_B: LoreRelationEndpoint = { kind: 'set', docPath: '设定/b.md' }
const NOTE_A: LoreRelationEndpoint = { kind: 'note', path: '设定/a.md' }
const NOTE_CHAR: LoreRelationEndpoint = { kind: 'note', path: '人物/某角色.md' }
const NOTE_OTHER: LoreRelationEndpoint = { kind: 'note', path: '人物/另一个人.md' }

function rel(
  id: string,
  from: LoreRelationEndpoint,
  to: LoreRelationEndpoint,
  extra: Partial<LoreRelation> = {}
): LoreRelation {
  return { id, from, to, label: '关联', ...extra }
}

describe('tags：色板、hash 与名称清洗', () => {
  /** 独立复刻桌面端 `tagcolors.js` 的算法，验证 tagColor 与桌面结果逐字一致。 */
  const DESKTOP_PALETTE = ['#c0392b', '#2980b9', '#27ae60', '#8e44ad', '#d35400', '#16a085', '#b8860b']
  function desktopTagColor(name: string): string {
    const s = String(name || '')
    let h = 2166136261
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i)
      h = Math.imul(h, 16777619) >>> 0
    }
    return DESKTOP_PALETTE[h % DESKTOP_PALETTE.length]
  }

  it('TAG_PALETTE 为契约规定的 7 色', () => {
    expect(TAG_PALETTE).toEqual([
      '#c0392b',
      '#2980b9',
      '#27ae60',
      '#8e44ad',
      '#d35400',
      '#16a085',
      '#b8860b',
    ])
  })

  it('tagColor 与桌面端 FNV-1a 取模结果一致且同名恒同色', () => {
    for (const name of ['核心势力', '体系', '国家', '', '长明', 'A', '__proto__', '#x', '恋爱请在世界毁灭后']) {
      expect(tagColor(name)).toBe(desktopTagColor(name))
      expect(tagColor(name)).toBe(tagColor(name))
    }
    expect(tagColor('')).toBe(tagColor(''))
    expect(TAG_PALETTE).toContain(tagColor('任意标签'))
  })

  it('normalizeTagName：trim → 去首部 # → 内部空白折叠 → 截断 20 字', () => {
    expect(normalizeTagName('  #核心  势力  ')).toBe('核心 势力')
    expect(normalizeTagName('#重要')).toBe('重要')
    expect(normalizeTagName('##双井')).toBe('双井')
    expect(normalizeTagName('# 标签')).toBe('标签')
    expect(normalizeTagName('  a\t\tb  ')).toBe('a b')
    expect(normalizeTagName('a\nb')).toBe('a b')
    expect(normalizeTagName('')).toBe('')
    expect(normalizeTagName('   ')).toBe('')
    expect(normalizeTagName('#')).toBe('')
    expect(normalizeTagName('长'.repeat(25))).toBe('长'.repeat(20))
    expect(normalizeTagName(`#${'字'.repeat(30)}`)).toBe('字'.repeat(20))
  })

  it('sanitizeNodeTags：规范化、去空、去重保序、最多 12 个', () => {
    expect(
      sanitizeNodeTags([' #核心 ', '体系', '核心', '核心  势力', '核心 势力', '', '   ', '#体系'])
    ).toEqual(['核心', '体系', '核心 势力'])
    const many = Array.from({ length: 14 }, (_, i) => `标签${i}`)
    const sanitized = sanitizeNodeTags(many)
    expect(sanitized).toHaveLength(12)
    expect(sanitized[0]).toBe('标签0')
    expect(sanitized[11]).toBe('标签11')
    expect(sanitizeNodeTags([])).toEqual([])
    // 不修改入参
    const input = [' a ', 'a', 'b']
    sanitizeNodeTags(input)
    expect(input).toEqual([' a ', 'a', 'b'])
  })
})

describe('relations：预设、图标、颜色与 ID', () => {
  it('REL_PRESETS 与 REL_KIND_LABEL 符合契约', () => {
    expect(REL_PRESETS).toEqual([
      { label: '位于', reverse: '包含', icon: 'map-pin' },
      { label: '属于', reverse: '拥有', icon: 'tag' },
      { label: '控制', reverse: '被控制', icon: 'landmark' },
      { label: '影响', reverse: '受影响', icon: 'megaphone' },
      { label: '关联', reverse: '', icon: 'link' },
    ])
    expect(REL_KIND_LABEL).toEqual({ node: '设定节点', set: '设定集', note: '笔记' })
    expect(relKindLabel('node')).toBe('设定节点')
    expect(relKindLabel('set')).toBe('设定集')
    expect(relKindLabel('note')).toBe('笔记')
    expect(relKindLabel('mubu' as never)).toBe('条目')
  })

  it('relIconFor / relColor', () => {
    expect(relIconFor('位于')).toBe('map-pin')
    expect(relIconFor('属于')).toBe('tag')
    expect(relIconFor('控制')).toBe('landmark')
    expect(relIconFor('影响')).toBe('megaphone')
    expect(relIconFor('关联')).toBe('link')
    expect(relIconFor('自定义')).toBe('link')
    expect(relIconFor('')).toBe('link')

    expect(relColor('控制')).toBe(tagColor('控制'))
    expect(relColor('')).toBe(tagColor('关联'))
    expect(relColor('自定义')).toBe(tagColor('自定义'))
  })

  it('relationColor / relationIcon：显式 color 优先', () => {
    expect(relationColor({ label: '控制' })).toBe(relColor('控制'))
    expect(relationColor({ label: '控制', color: '#123456' })).toBe('#123456')
    expect(relationColor({ label: '控制', color: '' })).toBe(relColor('控制'))
    expect(relationIcon({ label: '控制' })).toBe('landmark')
    expect(relationIcon({ label: '未知' })).toBe('link')
  })

  it('createRelationId：rel_ + 8 位 base36、注入 random、冲突重试与耗尽抛错', () => {
    expect(createRelationId()).toMatch(/^rel_[0-9a-z]{8}$/)
    expect(createRelationId(undefined, () => 0)).toBe('rel_00000000')
    expect(createRelationId(undefined, () => 0.5)).toBe('rel_iiiiiiii')
    expect(createRelationId(['rel_00000000'], () => 0.999)).toBe('rel_zzzzzzzz')

    let calls = 0
    const rnd = (): number => (calls++ < 8 ? 0 : 0.999)
    // 首次生成 rel_00000000 (calls 0..7) 冲突；第二次 (calls 8..15) 生成 rel_zzzzzzzz 成功
    expect(createRelationId(new Set(['rel_00000000']), rnd)).toBe('rel_zzzzzzzz')
    expect(calls).toBe(16)

    expect(() => createRelationId(['rel_00000000'], () => 0)).toThrow(/无法生成唯一关系 ID/)
  })
})

describe('relations：端点键、相等与自连', () => {
  it('endpointKey 三类端点格式', () => {
    expect(endpointKey(NODE_A)).toBe('node:设定/a.md#n1')
    expect(endpointKey(SET_B)).toBe('set:设定/b.md')
    expect(endpointKey(NOTE_CHAR)).toBe('note:人物/某角色.md')
  })

  it('sameEndpoint / isSelfRelation', () => {
    expect(sameEndpoint(NODE_A, { kind: 'node', docPath: '设定/a.md', blockId: 'n1' })).toBe(true)
    expect(sameEndpoint(NODE_A, NODE_B)).toBe(false)
    expect(sameEndpoint(SET_A, { kind: 'set', docPath: '设定/a.md' })).toBe(true)
    expect(sameEndpoint(SET_A, NOTE_A)).toBe(false) // set 与 note 不互相等于
    expect(sameEndpoint(NODE_A, SET_A)).toBe(false)
    expect(sameEndpoint(NOTE_CHAR, { kind: 'note', path: '人物/某角色.md' })).toBe(true)
    expect(sameEndpoint(NOTE_CHAR, NOTE_OTHER)).toBe(false)

    expect(isSelfRelation(NODE_A, NODE_A)).toBe(true)
    expect(isSelfRelation(SET_A, SET_A)).toBe(true)
    expect(isSelfRelation(NOTE_A, NOTE_A)).toBe(true)
    expect(isSelfRelation(SET_A, NOTE_A)).toBe(false)
    expect(isSelfRelation(NODE_A, NOTE_A)).toBe(false)
  })
})

describe('relations：字段清洗与校验', () => {
  it('normalizeRelationFields', () => {
    expect(
      normalizeRelationFields({
        label: '  控  制\n',
        reverseLabel: '  被 控制  ',
        description: '  描述  ',
      })
    ).toEqual({ label: '控 制', reverseLabel: '被 控制', description: '描述' })
    expect(normalizeRelationFields({ label: '控制' })).toEqual({
      label: '控制',
      reverseLabel: '',
      description: '',
    })
    // label / description 不截断（超长由 validate 拒绝）；reverseLabel 截断至 24
    const long = '字'.repeat(30)
    const normalized = normalizeRelationFields({ label: long, reverseLabel: long, description: long })
    expect(normalized.label).toBe(long)
    expect(normalized.reverseLabel).toBe('字'.repeat(24))
    expect(normalized.description).toBe(long)
  })

  it('validateRelationInput：空标签、超长、自连、去重', () => {
    const base = { from: NODE_A, to: NODE_B, label: ' 控制 ', reverseLabel: '被控制', description: ' 描述 ' }
    expect(validateRelationInput(base, [])).toEqual({
      ok: true,
      normalized: { label: '控制', reverseLabel: '被控制', description: '描述' },
    })

    expect(validateRelationInput({ ...base, label: '   ' }, [])).toEqual({ ok: false, reason: 'empty-label' })
    expect(validateRelationInput({ ...base, label: 'a'.repeat(25) }, [])).toEqual({
      ok: false,
      reason: 'label-too-long',
    })
    expect(validateRelationInput({ ...base, label: 'a'.repeat(24) }, []).ok).toBe(true)
    expect(validateRelationInput({ ...base, description: 'd'.repeat(241) }, [])).toEqual({
      ok: false,
      reason: 'description-too-long',
    })
    expect(validateRelationInput({ ...base, description: 'd'.repeat(240) }, []).ok).toBe(true)

    expect(validateRelationInput({ ...base, to: NODE_A }, [])).toEqual({ ok: false, reason: 'self' })
    expect(validateRelationInput({ ...base, from: SET_A, to: SET_A }, [])).toEqual({
      ok: false,
      reason: 'self',
    })
    // set(docPath) 与 note(path) 同字符串不算自连
    expect(validateRelationInput({ ...base, from: SET_A, to: NOTE_A }, []).ok).toBe(true)
  })

  it('validateRelationInput：同向同标签去重，反向不重复，ignoreId 可排除自身', () => {
    const existing: LoreRelation[] = [
      rel('r1', NODE_A, NODE_B, { label: '控制', reverseLabel: '被控制' }),
      rel('r2', NODE_A, NODE_C, { label: ' 影响 ' }),
    ]
    expect(validateRelationInput({ from: NODE_A, to: NODE_B, label: ' 控制 ' }, existing)).toEqual({
      ok: false,
      reason: 'duplicate',
    })
    // 同端点同标签但反向（B→A）不视为重复
    expect(validateRelationInput({ from: NODE_B, to: NODE_A, label: '控制' }, existing).ok).toBe(true)
    // 同端点不同标签不重复
    expect(validateRelationInput({ from: NODE_A, to: NODE_B, label: '影响' }, existing).ok).toBe(true)
    // 不同端点不重复
    expect(validateRelationInput({ from: NODE_A, to: NOTE_CHAR, label: '控制' }, existing).ok).toBe(true)
    // 现有记录 label 首尾空白 trim 后比较
    expect(validateRelationInput({ from: NODE_A, to: NODE_C, label: '影响' }, existing)).toEqual({
      ok: false,
      reason: 'duplicate',
    })
    // ignoreId 排除正在编辑的记录
    expect(
      validateRelationInput({ from: NODE_A, to: NODE_B, label: '控制' }, existing, { ignoreId: 'r1' }).ok
    ).toBe(true)
    expect(
      validateRelationInput({ from: NODE_A, to: NODE_B, label: '控制' }, existing, { ignoreId: 'r2' })
    ).toEqual({ ok: false, reason: 'duplicate' })
  })
})

describe('relations：relationsOf 双向展示', () => {
  const lookupMap = new Map<string, RelationEndpointInfo>([
    ['node:设定/a.md#n1', { title: '【灵能】', resolved: true, target: { docPath: '设定/a.md', uid: 'n1' } }],
    [
      'node:设定/a.md#n2',
      { title: '长明共和国', resolved: true, target: { docPath: '设定/a.md', uid: 'n2' } },
    ],
    ['node:设定/a.md#n3', { title: '势力', subtitle: '设定/a.md', resolved: false }],
    ['note:人物/某角色.md', { title: '某角色', subtitle: '人物/某角色.md', resolved: true }],
    ['set:设定/b.md', { title: '设定集', resolved: true }],
  ])
  const lookup = (endpoint: LoreRelationEndpoint): RelationEndpointInfo =>
    lookupMap.get(endpointKey(endpoint)) ?? { title: '未知', resolved: false }

  const r1 = rel('r1', NODE_A, NODE_B, {
    label: '控制',
    reverseLabel: '被控制',
    description: '国家层面的实际掌控者',
  })
  const r2 = rel('r2', NODE_C, NODE_A, { label: '属于', reverseLabel: '' })
  const r3 = rel('r3', NODE_A, NODE_C, { label: '影响', reverseLabel: '受影响' })
  const r4 = rel('r4', NOTE_CHAR, NODE_A, { label: '位于', reverseLabel: '包含' })
  const r5 = rel('r5', SET_B, NODE_A, { label: '关联' })
  const r6 = rel('r6', NOTE_OTHER, NOTE_CHAR, { label: '控制' })
  const relations = [r1, r2, r3, r4, r5, r6]

  it('出向在前、入向在后，各自保持输入顺序', () => {
    const views = relationsOf(relations, NODE_A, lookup)
    expect(views.map((v) => [v.relation.id, v.direction])).toEqual([
      ['r1', 'out'],
      ['r3', 'out'],
      ['r2', 'in'],
      ['r4', 'in'],
      ['r5', 'in'],
    ])
    // 无关端点不出现
    expect(views.some((v) => v.relation.id === 'r6')).toBe(false)
  })

  it('展示标签、对端标题/副标题、图标/颜色、解析状态与目标', () => {
    const views = relationsOf(relations, NODE_A, lookup)
    const byId = new Map(views.map((v) => [v.relation.id, v]))

    expect(byId.get('r1')).toEqual({
      relation: r1,
      direction: 'out',
      other: NODE_B,
      otherTitle: '长明共和国',
      label: '控制',
      description: '国家层面的实际掌控者',
      color: relColor('控制'),
      icon: 'landmark',
      resolved: true,
      target: { docPath: '设定/a.md', uid: 'n2' },
    })
    expect(byId.get('r3')).toMatchObject({
      direction: 'out',
      other: NODE_C,
      otherTitle: '势力',
      otherSubtitle: '设定/a.md',
      label: '影响',
      icon: 'megaphone',
      color: relColor('影响'),
      resolved: false,
    })
    expect(byId.get('r3')?.target).toBeUndefined()

    // 入向：reverseLabel 为空时回退 label
    expect(byId.get('r2')).toMatchObject({
      direction: 'in',
      other: NODE_C,
      otherTitle: '势力',
      label: '属于',
      icon: 'tag',
      color: relColor('属于'),
      resolved: false,
    })
    // 入向：展示反向名；图标/颜色仍基于关系本身 label
    expect(byId.get('r4')).toMatchObject({
      direction: 'in',
      other: NOTE_CHAR,
      otherTitle: '某角色',
      otherSubtitle: '人物/某角色.md',
      label: '包含',
      icon: 'map-pin',
      color: relColor('位于'),
      resolved: true,
    })
    expect(byId.get('r5')).toMatchObject({
      direction: 'in',
      other: SET_B,
      otherTitle: '设定集',
      label: '关联',
      icon: 'link',
      color: relColor('关联'),
      resolved: true,
    })
  })

  it('显式 color 覆盖默认颜色', () => {
    const colored = rel('rc', NODE_A, NODE_B, { label: '控制', color: '#123456' })
    const view = relationsOf([colored], NODE_A, lookup)[0]
    expect(view.color).toBe('#123456')
    expect(view.icon).toBe('landmark')
  })
})

describe('relations：级联、合并、重命名与失效清理辅助', () => {
  it('removeRelationsForNodes 移除指定文档块端点的关系并保持顺序', () => {
    const relations: LoreRelation[] = [
      rel('r1', NODE_A, NODE_B),
      rel('r2', SET_A, NOTE_CHAR),
      rel('r3', NOTE_A, NOTE_CHAR),
      rel('r4', { kind: 'node', docPath: '设定/other.md', blockId: 'n1' }, NODE_C),
      rel('r5', NODE_C, NODE_B),
      rel('r6', NODE_A, NOTE_CHAR),
    ]
    const snapshot = relations.slice()
    const blockIds = (function* (): Generator<string> {
      yield 'n1'
      yield 'n2'
    })()
    const { kept, removed } = removeRelationsForNodes(relations, '设定/a.md', blockIds)
    expect(kept.map((r) => r.id)).toEqual(['r2', 'r3', 'r4'])
    expect(removed.map((r) => r.id)).toEqual(['r1', 'r5', 'r6'])
    // 不修改原数组
    expect(relations).toEqual(snapshot)
    expect(kept[0]).toBe(relations[1])
  })

  it('remapNodeRelations 改指源块 ID 到目标块 ID，不修改入参', () => {
    const relations: LoreRelation[] = [
      rel('r1', NODE_A, NODE_C),
      rel('r2', NODE_C, NODE_A),
      rel('r3', { kind: 'node', docPath: '设定/other.md', blockId: 'n1' }, NODE_C),
      rel('r4', SET_A, NODE_A),
      rel('r5', NODE_A, NOTE_CHAR),
    ]
    const result = remapNodeRelations(relations, '设定/a.md', 'n1', 'n2')
    expect(result.changed).toBe(true)
    expect(result.relations.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5'])
    expect(result.relations[0].from).toEqual(NODE_B)
    expect(result.relations[1].to).toEqual(NODE_B)
    expect(result.relations[2]).toBe(relations[2]) // 其他文档不变
    expect(result.relations[3].to).toEqual(NODE_B)
    expect(result.relations[4].from).toEqual(NODE_B)
    // 原对象不被修改
    expect(relations[0].from).toEqual(NODE_A)
    expect(relations[0]).not.toBe(result.relations[0])

    const same = remapNodeRelations(relations, '设定/a.md', 'n1', 'n1')
    expect(same.changed).toBe(false)
    expect(same.relations).not.toBe(relations)
    expect(same.relations[0]).toBe(relations[0])
    expect(remapNodeRelations([], '设定/a.md', 'n1', 'n2')).toEqual({ relations: [], changed: false })
  })

  it('remapDocRelations 迁移 node/set docPath 与 note path', () => {
    const relations: LoreRelation[] = [
      rel('r1', NODE_A, SET_A),
      rel('r2', NOTE_A, NOTE_CHAR),
      rel('r3', SET_B, { kind: 'node', docPath: '设定/other.md', blockId: 'x' }),
      rel('r4', NOTE_OTHER, NOTE_A),
    ]
    const result = remapDocRelations(relations, '设定/a.md', '设定/新.md')
    expect(result.changed).toBe(true)
    expect(result.relations.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4'])
    expect(result.relations[0].from).toEqual({ kind: 'node', docPath: '设定/新.md', blockId: 'n1' })
    expect(result.relations[0].to).toEqual({ kind: 'set', docPath: '设定/新.md' })
    expect(result.relations[1].from).toEqual({ kind: 'note', path: '设定/新.md' })
    expect(result.relations[1].to).toEqual(NOTE_CHAR)
    expect(result.relations[2]).toBe(relations[2])
    expect(result.relations[3].to).toEqual({ kind: 'note', path: '设定/新.md' })
    // 原对象不被修改
    expect(relations[0].from).toEqual(NODE_A)
    expect(relations[1].from).toEqual(NOTE_A)

    const same = remapDocRelations(relations, '设定/a.md', '设定/a.md')
    expect(same.changed).toBe(false)
    expect(same.relations).not.toBe(relations)
    expect(same.relations[0]).toBe(relations[0])
  })

  it('findDanglingRelations 按端点存在性拆分并保持顺序', () => {
    const relations: LoreRelation[] = [
      rel('r1', NODE_A, NODE_B),
      rel('r2', NODE_A, NODE_C),
      rel('r3', NODE_C, NODE_A),
      rel('r4', NODE_B, NODE_B),
      rel('r5', NOTE_CHAR, SET_B),
    ]
    const existing = new Set([endpointKey(NODE_A), endpointKey(NODE_B)])
    const { valid, dangling } = findDanglingRelations(relations, (ep) => existing.has(endpointKey(ep)))
    expect(valid.map((r) => r.id)).toEqual(['r1', 'r4'])
    expect(dangling.map((r) => r.id)).toEqual(['r2', 'r3', 'r5'])
    expect(findDanglingRelations([], () => true)).toEqual({ valid: [], dangling: [] })
  })
})
