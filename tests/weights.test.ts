/**
 * 权重（weights.ts）与类型启发式（kinds.ts）单元测试。
 * 期望值对齐桌面端 `lore-weights.js` / `lore-kinds.js` 与 CONTRACTS 2.3。
 */

import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ENTRY_WEIGHT,
  ENTRY_WEIGHTS,
  ENTRY_WEIGHT_MAP,
  ENTRY_WEIGHT_ORDER,
  deriveWeightFromTags,
  entryWeightMeta,
  entryWeightRank,
  entryWeightScale,
  isValidEntryWeight,
  normalizeEntryWeight,
  resolveEntryWeight,
  tagMetaCreatedAt,
  tagMetaWeight,
  tagWeightOf,
} from '../src/core/weights'
import { DEFAULT_MUBU_SETS, KINDS, kindOf, setKindOf } from '../src/core/kinds'
import type { EntryWeight, LoreTagMetaRaw } from '../src/core/types'

describe('weights：五档权重常量', () => {
  it('默认权重与顺序符合契约', () => {
    expect(DEFAULT_ENTRY_WEIGHT).toBe('standard')
    expect(ENTRY_WEIGHT_ORDER).toEqual(['core', 'key', 'standard', 'accent', 'trivial'])
  })

  it('五档元数据与桌面端逐项一致', () => {
    expect(
      ENTRY_WEIGHTS.map((w) => [w.id, w.label, w.en, w.value, w.tier, w.scale, w.radialMin, w.radialMax, w.lodZoom, w.concept, w.color])
    ).toEqual([
      ['core', '核心', 'CORE', 5, 1, 1.38, 0.12, 0.32, 0, '双层四芒十字星核', '#47D7E8'],
      ['key', '关键', 'KEY', 4, 2, 1.18, 0.3, 0.52, 1.12, '日蚀星环', '#5CE1F2'],
      ['standard', '标准', 'STANDARD', 3, 3, 1.0, 0.46, 0.7, 1.25, '经典双切面实心菱晶', '#EAF3FF'],
      ['accent', '点缀', 'ACCENT', 2, 4, 0.8, 0.62, 0.8, 1.42, '双星共轭结', '#96B6FF'],
      ['trivial', '末节', 'TRIVIAL', 1, 5, 0.62, 0.72, 0.86, 1.65, '悬涡星屑', '#8CB4FF'],
    ])
    expect(ENTRY_WEIGHTS).toHaveLength(5)
    expect(ENTRY_WEIGHT_MAP.core).toBe(ENTRY_WEIGHTS[0])
    expect(ENTRY_WEIGHT_MAP.trivial).toBe(ENTRY_WEIGHTS[4])
  })

  it('isValidEntryWeight / normalizeEntryWeight / meta / rank / scale', () => {
    expect(isValidEntryWeight('core')).toBe(true)
    expect(isValidEntryWeight('trivial')).toBe(true)
    expect(isValidEntryWeight('legacy')).toBe(false)
    expect(isValidEntryWeight('')).toBe(false)
    expect(isValidEntryWeight(null)).toBe(false)
    expect(isValidEntryWeight(123)).toBe(false)
    expect(isValidEntryWeight('toString')).toBe(false)
    expect(isValidEntryWeight('constructor')).toBe(false)

    expect(normalizeEntryWeight('core')).toBe('core')
    expect(normalizeEntryWeight(undefined)).toBe('standard')
    expect(normalizeEntryWeight('legacy-unknown')).toBe('standard')
    expect(normalizeEntryWeight(null)).toBe('standard')

    expect(entryWeightMeta('core').label).toBe('核心')
    expect(entryWeightMeta('nope').id).toBe('standard')
    expect(entryWeightRank('core')).toBe(5)
    expect(entryWeightRank('trivial')).toBe(1)
    expect(entryWeightRank(undefined)).toBe(3)
    expect(entryWeightScale('core')).toBe(1.38)
    expect(entryWeightScale('accent')).toBe(0.8)
    expect(entryWeightScale('bogus')).toBe(1.0)
  })
})

describe('weights：tagMeta 兼容与标签推导', () => {
  const tagMeta: LoreTagMetaRaw = {
    旧标签: 1700000000000,
    常规: { createdAt: 1700000001000, weight: 'standard' },
    支柱: { createdAt: 1700000002000, weight: 'core' },
    枢纽: { createdAt: 1700000003000, weight: 'key' },
    风物: { createdAt: 1700000004000, weight: 'accent' },
    注脚: { createdAt: 1700000005000, weight: 'trivial' },
    坏权重: { createdAt: 1700000006000, weight: 'bogus' as EntryWeight },
  }

  it('tagMetaCreatedAt 兼容旧数字、对象与非法值', () => {
    expect(tagMetaCreatedAt(tagMeta.旧标签)).toBe(1700000000000)
    expect(tagMetaCreatedAt({ createdAt: 42, weight: 'key' })).toBe(42)
    expect(tagMetaCreatedAt(Number.NaN)).toBe(0)
    expect(tagMetaCreatedAt({ createdAt: 'abc' as unknown as number, weight: 'key' })).toBe(0)
    expect(tagMetaCreatedAt(null)).toBe(0)
    expect(tagMetaCreatedAt(undefined)).toBe(0)
  })

  it('tagMetaWeight 兼容旧数字条目与非法权重', () => {
    expect(tagMetaWeight(tagMeta.旧标签)).toBe('standard')
    expect(tagMetaWeight(tagMeta.支柱)).toBe('core')
    expect(tagMetaWeight(tagMeta.坏权重)).toBe('standard')
    expect(tagMetaWeight(null)).toBe('standard')
    expect(tagMetaWeight(undefined)).toBe('standard')
  })

  it('tagWeightOf 缺失 / 空名回退 standard', () => {
    expect(tagWeightOf(tagMeta, '支柱')).toBe('core')
    expect(tagWeightOf(tagMeta, '旧标签')).toBe('standard')
    expect(tagWeightOf(tagMeta, '未知')).toBe('standard')
    expect(tagWeightOf(tagMeta, '')).toBe('standard')
    expect(tagWeightOf(null, '支柱')).toBe('standard')
    expect(tagWeightOf(undefined, '支柱')).toBe('standard')
  })

  it('deriveWeightFromTags：取非标准标签中优先级最高者', () => {
    expect(deriveWeightFromTags([], tagMeta)).toBe('standard')
    expect(deriveWeightFromTags(undefined, tagMeta)).toBe('standard')
    expect(deriveWeightFromTags(['支柱'], null)).toBe('standard')
    expect(deriveWeightFromTags(['旧标签', '常规'], tagMeta)).toBe('standard')
    // 非标准标签（即便为末节）应覆盖默认标准
    expect(deriveWeightFromTags(['常规', '注脚'], tagMeta)).toBe('trivial')
    // 核心 > 关键 > 点缀 > 末节
    expect(deriveWeightFromTags(['注脚', '风物'], tagMeta)).toBe('accent')
    expect(deriveWeightFromTags(['风物', '枢纽'], tagMeta)).toBe('key')
    expect(deriveWeightFromTags(['枢纽', '支柱', '注脚'], tagMeta)).toBe('core')
    // 标签名首尾空白被 trim；空项跳过
    expect(deriveWeightFromTags(['  支柱  ', '', '   '], tagMeta)).toBe('core')
    expect(deriveWeightFromTags(['不存在', '注脚'], tagMeta)).toBe('trivial')
    // 非法权重标签按 standard 跳过
    expect(deriveWeightFromTags(['坏权重'], tagMeta)).toBe('standard')
  })

  it('resolveEntryWeight：显式合法权重优先，否则标签推导', () => {
    expect(resolveEntryWeight({ tags: ['支柱'] }, tagMeta)).toBe('core')
    expect(resolveEntryWeight({ tags: ['支柱'], weight: 'accent' }, tagMeta)).toBe('accent')
    // 显式 standard 也属于合法覆盖（不能被标签推导覆盖）
    expect(resolveEntryWeight({ tags: ['支柱'], weight: 'standard' }, tagMeta)).toBe('standard')
    // 非法显式值回退标签推导
    expect(resolveEntryWeight({ tags: ['支柱'], weight: 'bogus' }, tagMeta)).toBe('core')
    expect(resolveEntryWeight({ tags: [], weight: 'invalid' }, tagMeta)).toBe('standard')
    expect(resolveEntryWeight(null, tagMeta)).toBe('standard')
    expect(resolveEntryWeight(undefined, tagMeta)).toBe('standard')
    expect(resolveEntryWeight({ tags: ['风物'] }, tagMeta)).toBe('accent')
  })
})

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
