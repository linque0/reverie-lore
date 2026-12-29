import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parse } from 'vue/compiler-sfc'

const views = import.meta.glob('../src/view/**/*.vue')

describe('工作台悬停提示', () => {
  it('大纲工具栏和图标按钮保留读屏名称', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/view/WriteToolbar.vue', import.meta.url)), 'utf8')
    const template = parse(source).descriptor.template!.content
    expect(template).toContain(`v-label="'节点大纲工具栏'"`)
    expect(template).toContain(`v-label="'撤销 (Ctrl+Z)'"`)
  })

  it('工作台模板不触发 Obsidian 和浏览器的文字气泡', () => {
    expect(Object.keys(views).length).toBeGreaterThan(0)
    for (const path of Object.keys(views)) {
      const source = readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
      const template = parse(source).descriptor.template?.content ?? ''
      expect(template, path).not.toMatch(/\s:?(?:aria-label|title)\s*=|role="tooltip"/)
    }
  })
})
