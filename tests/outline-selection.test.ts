import { describe, expect, it } from 'vitest'
import { parseLoreMarkdown } from '../src/core/markdown-parse'
import { outlineScrollSpeed, outlineSelectionText } from '../src/core/outline-selection'
import { OutlineMetrics } from '../src/core/outline-window'
import { flattenVisibleRows, indexLoreTree } from '../src/core/tree'

function visible(text: string, folded = new Set<string>()) {
  const index = indexLoreTree(parseLoreMarkdown(text).nodes)
  return flattenVisibleRows(index, index.roots.map(n => n.uid), folded)
}

describe('大纲跨节点文字选区', () => {
  it('两端按所选字符截取，中间保留软换行、批注、双链别名和空行，跳过折叠内容', () => {
    const rows = visible([
      '- 自新世界',
      '  - **角色**<br>[[文档|名字]]<br><small data-rl-note>按势力划分</small> ^role',
      '    - 不在可见大纲中',
      '  -',
      '  - 神光独白',
    ].join('\n'), new Set(['b:role']))
    expect(outlineSelectionText(rows, 0, 3, '新世界', '神光')).toBe('新世界\n角色\n名字\n按势力划分\n\n神光')
    expect(outlineSelectionText(rows, 1, 1, '名字\n按势力', '名字\n按势力')).toBe('名字\n按势力')
    expect(outlineSelectionText(rows, 0, 4, '失效', '选区')).toBe('')
  })

  it('跨越 1000 行时，窗口仅额外挂载两端，复制仍包括未渲染的行', () => {
    const lines = Array.from({ length: 1031 }, (_, i) => '第' + i + '条')
    const rows = visible(lines.map(text => '- ' + text).join('\n'))
    const metrics = new OutlineMetrics(rows, new Map(), 40)
    const window = metrics.slice(500, 510, [rows[0].node.uid, rows[1030].node.uid])
    expect(window.items.map(item => item.row.index)).toEqual([0, 500, 501, 502, 503, 504, 505, 506, 507, 508, 509, 1030])
    expect(outlineSelectionText(rows, 0, 1030, '0条', '第10').split('\n')).toEqual(['0条', ...lines.slice(1, -1), '第10'])
  })

  it('鼠标靠近上边缘向上滚，靠近下边缘向下滚，速度有上限，回到中间即停', () => {
    expect(outlineScrollSpeed(100, 100, 600)).toBeLessThan(outlineScrollSpeed(130, 100, 600))
    expect(outlineScrollSpeed(130, 100, 600)).toBeLessThan(0)
    expect(outlineScrollSpeed(350, 100, 600)).toBe(0)
    expect(outlineScrollSpeed(580, 100, 600)).toBeGreaterThan(0)
    expect(outlineScrollSpeed(1000, 100, 600)).toBe(outlineScrollSpeed(600, 100, 600))
    expect(outlineScrollSpeed(100, 100, 100)).toBe(0)
  })
})
