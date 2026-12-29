import { describe, expect, it } from 'vitest'
import { DEFAULT_MUBU_SETS, KINDS, kindOf, setKindOf } from '../src/core/kinds'

describe('kinds：领域分类启发式', () => {
  it('KINDS 覆盖 12 类 + entry 兜底，DEFAULT_MUBU_SETS 为 12 类模板', () => {
    expect(Object.keys(KINDS).sort()).toEqual(
      ['belief', 'creature', 'entry', 'event', 'faction', 'history', 'object', 'place', 'power', 'record', 'resource', 'rule', 'tech'].sort()
    )
    expect(KINDS.place).toEqual({ label: '地点', icon: 'map-pin' })
    expect(KINDS.faction).toEqual({ label: '势力', icon: 'landmark' })
    expect(KINDS.power).toEqual({ label: '能力', icon: 'sparkle' })
    expect(KINDS.entry).toEqual({ label: '条目', icon: 'tag' })
    expect(DEFAULT_MUBU_SETS).toHaveLength(12)
    expect(DEFAULT_MUBU_SETS.map((s) => s.kind)).toEqual([
      'place', 'faction', 'rule', 'history', 'object', 'belief', 'tech', 'creature', 'power', 'record', 'resource', 'event',
    ])
    expect(DEFAULT_MUBU_SETS[0]).toEqual({ kind: 'place', text: '地理与场所' })
    expect(DEFAULT_MUBU_SETS.every((s) => !s.kind.includes('entry'))).toBe(true)
  })

  it('kindOf 按 node.kind → tags[0] → 名称启发式 → entry 的顺序解析', () => {
    // ① kind 键名 / 中文 label
    expect(kindOf({ kind: 'faction' })).toEqual({ kind: 'faction', label: '势力', icon: 'landmark' })
    expect(kindOf({ kind: ' 地点 ' })).toEqual({ kind: 'place', label: '地点', icon: 'map-pin' })
    // kind 命中优先于标签与名称
    expect(kindOf({ kind: 'power', tags: ['势力'], text: '地理与场所' })).toEqual({ kind: 'power', label: '能力', icon: 'sparkle' })
    // ② tags[0]（键名或中文 label）
    expect(kindOf({ tags: ['history'] })).toEqual({ kind: 'history', label: '历史', icon: 'history' })
    expect(kindOf({ tags: ['势力'], text: '地理与场所' })).toEqual({ kind: 'faction', label: '势力', icon: 'landmark' })
    // tags[0] 不命中时仍继续名称启发式（不检查 tags[1]）
    expect(kindOf({ tags: ['无关', '地点'], text: '某个物件' })).toEqual({ kind: 'object', label: '物件', icon: 'tag' })
    // ③ 名称启发式（顺序即优先级）
    expect(kindOf({ text: '地理与历史' }).kind).toBe('place')
    expect(kindOf({ text: '组织与势力' }).kind).toBe('faction')
    expect(kindOf({ text: '古老禁忌' }).kind).toBe('rule')
    expect(kindOf({ text: '大事记' }).kind).toBe('history')
    expect(kindOf({ text: '神秘线索' }).kind).toBe('object')
    expect(kindOf({ text: '民俗习惯' }).kind).toBe('belief')
    expect(kindOf({ text: '科技造物' }).kind).toBe('tech')
    expect(kindOf({ text: '异类物种' }).kind).toBe('creature')
    expect(kindOf({ text: '超凡体系' }).kind).toBe('power')
    expect(kindOf({ text: '古老文献' }).kind).toBe('record')
    expect(kindOf({ text: '经济资源' }).kind).toBe('resource')
    expect(kindOf({ text: '埋下的伏笔' }).kind).toBe('event')
    // name 作为 text 的兼容回退
    expect(kindOf({ name: '地理志' }).kind).toBe('place')
    // text 为空串时回退 name
    expect(kindOf({ text: '', name: '势力分布' }).kind).toBe('faction')
    // ④ 兜底 entry
    expect(kindOf({ text: '无明显关键词' })).toEqual({ kind: 'entry', label: '条目', icon: 'tag' })
    expect(kindOf({ kind: 'entry' })).toEqual({ kind: 'entry', label: '条目', icon: 'tag' })
    expect(kindOf(null)).toEqual({ kind: 'entry', label: '条目', icon: 'tag' })
    expect(kindOf(undefined)).toEqual({ kind: 'entry', label: '条目', icon: 'tag' })
  })

  it('setKindOf 共用同类启发式，兜底为 container 设定集', () => {
    expect(setKindOf({ kind: 'place' })).toEqual({ kind: 'place', label: '地点', icon: 'map-pin' })
    expect(setKindOf({ tags: ['能力'] })).toEqual({ kind: 'power', label: '能力', icon: 'sparkle' })
    expect(setKindOf({ text: '历史纪年' })).toEqual({ kind: 'history', label: '历史', icon: 'history' })
    expect(setKindOf({ text: '无关名称' })).toEqual({ kind: 'container', label: '设定集', icon: 'container' })
    expect(setKindOf(null)).toEqual({ kind: 'container', label: '设定集', icon: 'container' })
    // container 不进入 KINDS
    expect((KINDS as Record<string, unknown>).container).toBeUndefined()
  })
})
