import type { LoreFlatRow } from './tree'

/** 首尾是实际选中的文字。中间按可见树顺序取值，包括已离开渲染窗口的行。 */
export function outlineSelectionText(
  rows: readonly LoreFlatRow[], first: number, last: number, head: string, tail: string
): string {
  if (first < 0 || last >= rows.length || first > last) return ''
  if (first === last) return head
  const lines = [head]
  for (let i = first + 1; i < last; i++) {
    const { node } = rows[i]
    if (node.blockType === 'image') continue
    lines.push(node.text)
    if (node.annotation) lines.push(node.annotation)
  }
  lines.push(tail)
  return lines.join('\n')
}

/** 边缘滚动速度（像素/秒）。越靠近上下边缘越快，移回正文立即停止。 */
export function outlineScrollSpeed(y: number, top: number, bottom: number): number {
  const band = Math.min(44, (bottom - top) / 4)
  if (band <= 0) return 0
  const distance = Math.min(y - top, bottom - y)
  if (distance >= band) return 0
  return (y < top + band ? -1 : 1) * (60 + 920 * (1 - Math.max(0, distance) / band) ** 2)
}
