import { loreRowAtOffset, type LoreFlatRow } from './tree'

/** 行高只属于当前视口。窗口之外用占位距离表示，完整节点树仍由 store 持有。 */
export class OutlineMetrics {
  readonly offsets: number[] = [0]
  readonly byUid = new Map<string, number>()
  readonly heights: number[] = []

  constructor(readonly rows: readonly LoreFlatRow[], known: ReadonlyMap<string, number>, lineHeight: number) {
    for (const [i, row] of rows.entries()) {
      const { node } = row
      this.byUid.set(node.uid, i)
      const height = known.get(node.uid) ?? (node.blockType === 'image' ? 200
        : node.blockType === 'heading' ? lineHeight * 1.7 : lineHeight)
      this.heights.push(height)
      this.offsets.push(this.offsets[i] + height)
    }
  }

  get total() { return this.offsets[this.rows.length] }
  at(y: number) { return Math.min(this.rows.length - 1, loreRowAtOffset(this.offsets, Math.max(0, y))) }

  /** 宽度改变导致段落重新换行，按原条目内的阅读比例换算新的滚动位置。 */
  reflowTop(previous: OutlineMetrics, top: number) {
    if (top <= 0) return top
    const i = previous.at(top)
    if (i < 0) return top
    const next = this.byUid.get(previous.rows[i].node.uid)
    if (next === undefined) return top
    const fraction = (top - previous.offsets[i]) / previous.heights[i]
    return this.offsets[next] + Math.min(fraction * this.heights[next], this.heights[next] - 1)
  }

  /** 合并一次 ResizeObserver 回调中的所有变化，返回锚点上方增加的高度。 */
  measure(changes: ReadonlyMap<string, number>, top: number) {
    const anchor = this.at(top)
    let from = this.rows.length
    let shift = 0
    for (const [uid, h] of changes) {
      const i = this.byUid.get(uid)
      if (i === undefined || !Number.isFinite(h) || h <= 0) continue
      const delta = h - this.heights[i]
      if (Math.abs(delta) < 0.01) continue
      this.heights[i] = h
      from = Math.min(from, i)
      if (i < anchor) shift += delta
    }
    if (from === this.rows.length) return null
    for (let i = from; i < this.rows.length; i++) this.offsets[i + 1] = this.offsets[i] + this.heights[i]
    return shift
  }

  slice(start: number, end: number, pins: readonly string[]) {
    const indices = new Set<number>()
    for (let i = Math.max(0, start); i < Math.min(this.rows.length, end); i++) indices.add(i)
    for (const uid of pins) {
      const i = this.byUid.get(uid)
      if (i !== undefined) indices.add(i)
    }
    let next = 0
    const items = [...indices].sort((a, b) => a - b).map(i => {
      const gap = this.offsets[i] - next
      next = this.offsets[i + 1]
      return { row: this.rows[i], gap }
    })
    return { items, tail: this.total - next }
  }
}
