import { describe, expect, it } from 'vitest'
import { introPlan } from '../src/view/orbit/intro'

describe('图谱入场', () => {
  it('按可见图的最短距离逐层显现，反向记录也由中心向外生长', () => {
    const edges = [
      { a: 6, b: 3 },
      { a: 6, b: 9 },
      { a: 2, b: 9 },
      { a: 3, b: 2 },
    ]
    const { delay, links } = introPlan([2, 3, 6, 9], edges, 3)
    expect(delay.get(3)).toBe(0)
    expect(delay.get(6)).toBeGreaterThan(0)
    expect(delay.get(9)).toBeGreaterThan(Math.max(delay.get(6)!, delay.get(2)!))
    expect(links.map((link) => link.introBack)).toEqual([true, false, false, false])
    expect(links[1].introAt).toBeGreaterThan(links[0].introAt)
    expect(introPlan([2, 3, 6, 9], edges.slice().reverse(), 3).delay).toEqual(delay)
  })

  it('断开的分量和孤立点都能出现，且不额外连向中心', () => {
    const { delay, links } = introPlan([9, 4, 3, 8], [{ a: 3, b: 4 }], 9)
    expect(delay.size).toBe(4)
    expect(delay.get(4)).toBeGreaterThan(0)
    expect(delay.get(3)).toBeGreaterThan(delay.get(4)!)
    expect(delay.get(8)).toBeGreaterThan(0)
    expect(links).toHaveLength(1)
    expect(links[0].introBack).toBe(true)
    expect(introPlan([7], [], 7).delay.get(7)).toBe(0)
    expect(introPlan([], [], 0).delay.size).toBe(0)
  })

  it('深链保持向外生长，节点、文字和边在同一个入场时长内结束', () => {
    const shown = Array.from({ length: 1031 }, (_, i) => i)
    const edges = shown.slice(1).map((a) => ({ a, b: a - 1 }))
    const { delay, links } = introPlan(shown, edges, 0)
    expect(delay.size).toBe(shown.length)
    expect(links.every((e) => e.introBack && e.introAt + 0.21 <= 1)).toBe(true)
    expect(Math.max(...delay.values()) + 0.25 + 0.18).toBeLessThanOrEqual(1)
  })
})
