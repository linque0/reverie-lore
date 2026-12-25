import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { builtinModules } from 'node:module'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

// 显式锚定项目根：路径含空格且 cwd 可能失效时，保证入口与产物位置稳定（与父工程 vite.config.mjs 的做法一致）
const root = fileURLToPath(new URL('.', import.meta.url))
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8'))

/**
 * 构建结束后把根目录 manifest.json 拷贝到 dist，并做最小完整性校验。
 * 注意：styles.css 的存在性由 scripts/check-build.mjs 在构建完成后统一校验，避免不同 Vite 小版本
 * writeBundle 与 CSS 资源落盘时序差异造成误报。
 */
function copyManifestPlugin() {
  return {
    name: 'reverie-lore-copy-manifest',
    apply: 'build',
    writeBundle() {
      const outDir = resolve(root, 'dist')
      mkdirSync(outDir, { recursive: true })
      copyFileSync(resolve(root, 'manifest.json'), resolve(outDir, 'manifest.json'))

      if (!existsSync(resolve(outDir, 'main.js'))) {
        this.error('dist/main.js 未生成：请检查 src/main.ts 入口与 build.lib 配置')
      }
      if (manifest.id !== 'reverie-lore') {
        this.error(`manifest.id 必须为 reverie-lore，当前为 ${String(manifest.id)}`)
      }
      if (manifest.version !== pkg.version) {
        this.warn(
          `manifest.version (${String(manifest.version)}) 与 package.json version (${String(pkg.version)}) 不一致`
        )
      }
    },
  }
}

// 外部化清单：Obsidian 运行时注入的模块与 Node 内置模块一律不进 bundle
const external = [
  'obsidian',
  'electron',
  /^electron\//,
  /^@codemirror\//,
  /^@lezer\//,
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]

export default defineConfig({
  root,
  plugins: [vue(), copyManifestPlugin()],
  define: {
    // 移动端 WebView 没有 Node 的 process；Vue 运行时的环境判断在构建期折叠为常量
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    copyPublicDir: false,
    target: 'es2020',
    sourcemap: false,
    lib: {
      entry: resolve(root, 'src/main.ts'),
      formats: ['cjs'],
      // 返回 'main.js' 时 Vite 原样使用该文件名（不追加扩展名）
      fileName: () => 'main.js',
      // 必须显式指定：fileName 为函数时若省略 cssFileName，Vite 会回落到 package name（reverie-lore.css）
      cssFileName: 'styles',
    },
    rollupOptions: {
      external,
      output: {
        exports: 'default',
        inlineDynamicImports: true,
      },
    },
  },
})
