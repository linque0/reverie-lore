import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // npm 的 obsidian 仅提供类型声明，运行时替身仅供测试使用。
  resolve: { alias: { obsidian: fileURLToPath(new URL('./tests/helpers/obsidian.ts', import.meta.url)) } },
  test: {
    // 核心纯逻辑测试运行在 Node 环境；依赖 DOM 的模块（inline-dom.ts）不在默认单测范围
    environment: 'node',
    include: ['tests/**/*.test.{ts,mts,mjs,js}'],
    passWithNoTests: false,
  },
})
