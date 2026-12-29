import { describe, expect, it } from 'vitest'
import { drift, glintProgress, idleMotion, transmission } from '../src/view/orbit/motion'
import { restoreOrbit, sanitizeOrbitState, saveOrbit } from '../src/core/orbit-state'

describe('图谱动效', () => {
  it.each(['still', 'gentle', 'active'] as const)('按设定集保留 %s，不影响等高线或关闭的交互动效', (graphMotion) => {
    const nodes = [{ key: 'b:star' }]
    const saved = saveOrbit(nodes, {
      branch: null, depth: 0, views: {}, animate: false, isolines: 'always', graphMotion,
    })
    const clean = sanitizeOrbitState(JSON.parse(JSON.stringify(saved)))!
    expect(restoreOrbit(nodes, clean, 0, 2)).toMatchObject({
      graphMotion, animate: false, isolines: 'always', views: {},
    })
  })
  it('兼容旧设置，忽略未知动效，不将临时偏移或时间写入视角', () => {
    const old = { scope: 'g', depth: 0, poses: {}, animate: false }
    const input = { ...old, graphMotion: 'auto', idleTime: 192, tilt: 12, drift: [1, 2] }
    expect(sanitizeOrbitState(input)).toEqual(old)
    expect(restoreOrbit([], old, 0, 2).animate).toBe(false)
  })
  it('静止模式和大图不请求待机帧，中等图谱降低频率', () => {
    expect(idleMotion('still', 1, 0)).toBeNull()
    expect(idleMotion('active', 1031, 1030)).toBeNull()
    expect(idleMotion('gentle', 22, 241)).toBeNull()
    const gentle = idleMotion('gentle', 20, 25)!
    expect(idleMotion('gentle', 84, 119)!.fps).toBeLessThan(gentle.fps)
    expect(idleMotion('active', 20, 25)!.strength).toBeGreaterThan(gentle.strength)
  })
  it('近景浮动大于远景，小节点限制振幅，悬停能完全稳定', () => {
    const distance = ({ x, y }: { x: number; y: number }) => Math.hypot(x, y)
    const sample = (depth: number, r: number, strength = 1) => distance(drift(2, 1, depth, r, 6, strength))
    expect(sample(1, 30)).toBeGreaterThan(sample(0, 30))
    expect(sample(1, 30, 0)).toBe(0)
    expect(sample(1, 4, 2)).toBeLessThan(2)
  })
  it('微光轮流经过各边，同时发亮的边数有上限', () => {
    const seen = new Set()
    for (let i = 0; i < 20; i++) {
      const live = Array.from({ length: 17 }, (_, index) => index)
        .filter(index => glintProgress(index, 17, 2, i + 0.4) != null)
      expect(live.length).toBeLessThanOrEqual(2)
      live.forEach(index => seen.add(index))
    }
    expect(seen.size).toBe(17)
  })
  it('点击节点时沿直连边传光，到达后照亮邻居，忽略记录的书写方向', () => {
    const flow = transmission([{ a: 2, b: 1, key: 2 }, { a: 1, b: 3, key: 3 }], 1, 0.5, () => 160)
    expect(flow.rays.get(2)).toMatchObject([{ from: 1, to: 0 }])
    expect(flow.rays.get(3)).toMatchObject([{ from: 0, to: 1 }])
    expect(flow.arrivals.get(1)).toEqual({ source: null, delay: 0 })
    expect(flow.arrivals.get(2)!.source).toBe(1)
    expect(flow.arrivals.get(2)!.delay).toBeGreaterThan(300)
    expect(flow.until).toBeGreaterThan(flow.arrivals.get(3)!.delay)
  })
  it('在弧线四分之一处点击，从该点向两端扩散，近端先收到光', () => {
    const flow = transmission([{ a: 2, b: 5, key: 1 }], null, 0.25, () => 200)
    expect(flow.rays.get(1)).toMatchObject([{ from: 0.25, to: 0 }, { from: 0.25, to: 1 }])
    expect(flow.arrivals.get(2)!.delay).toBeLessThan(flow.arrivals.get(5)!.delay)
    expect(flow.arrivals.get(5)!.source).toBe(2)
  })
})
