#!/usr/bin/env node
/**
 * 空想书典 · 设定 —— 构建产物静态校验（无 Obsidian 运行时依赖）。
 *
 * 校验范围（只做静态断言，不能证明插件能在 Obsidian 中加载运行）：
 * 1. dist/main.js、dist/styles.css、dist/manifest.json 存在且非空；
 * 2. manifest.json 字段符合发布契约，且与 package.json 的版本一致；
 * 3. dist/manifest.json 与根目录 manifest.json 完全一致；
 * 4. dist/main.js 为 CommonJS（module.exports）、外部化了 obsidian（require("obsidian")）、
 *    含预期导出的默认插件类、未残留 process.env.NODE_ENV / sourceMappingURL，且通过 `node --check` 语法检查；
 * 5. dist/styles.css 含 .rl- 命名空间与 Obsidian 主题变量（var(--...）），未残留桌面端 data-skin 选择器；
 * 6. package.json 的脚本与依赖符合工程契约。
 *
 * 用法：node scripts/check-build.mjs   （通常由 `npm run verify` 在 build 之后调用）
 */

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const notes = []

function fail(message) {
  failures.push(message)
}

function pass(message) {
  notes.push(message)
}

function readText(relPath) {
  const full = resolve(root, relPath)
  if (!existsSync(full)) {
    fail(`缺少文件：${relPath}`)
    return null
  }
  const size = statSync(full).size
  if (size <= 0) {
    fail(`文件为空：${relPath}`)
    return null
  }
  return readFileSync(full, 'utf8')
}

function readJson(relPath) {
  const text = readText(relPath)
  if (text == null) return null
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(`${relPath} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

/* ---------------- 1. 读取输入 ---------------- */

const pkg = readJson('package.json')
const rootManifestText = readText('manifest.json')
const distManifestText = readText('dist/manifest.json')
const mainJs = readText('dist/main.js')
const stylesCss = readText('dist/styles.css')

const manifest = rootManifestText ? safeParse(rootManifestText, 'manifest.json') : null
const distManifest = distManifestText ? safeParse(distManifestText, 'dist/manifest.json') : null

function safeParse(text, label) {
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(`${label} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

/* ---------------- 2. manifest 契约 ---------------- */

if (manifest) {
  const expected = {
    id: 'reverie-lore',
    name: '空想书典 · 设定',
    author: 'linque',
    isDesktopOnly: false,
  }
  for (const [key, value] of Object.entries(expected)) {
    if (manifest[key] !== value) {
      fail(`manifest.${key} 应为 ${JSON.stringify(value)}，实际为 ${JSON.stringify(manifest[key])}`)
    }
  }
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    fail(`manifest.version 应为 x.y.z 语义化版本，实际为 ${JSON.stringify(manifest.version)}`)
  }
  if (typeof manifest.minAppVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(manifest.minAppVersion)) {
    fail(`manifest.minAppVersion 应为 x.y.z，实际为 ${JSON.stringify(manifest.minAppVersion)}`)
  }
  if (typeof manifest.description !== 'string' || manifest.description.trim().length < 8) {
    fail('manifest.description 缺失或过短（应提供中文描述）')
  }
  if (pkg && manifest.version !== pkg.version) {
    fail(`manifest.version (${manifest.version}) 与 package.json version (${pkg.version}) 不一致`)
  }
  pass(`manifest 字段校验通过：${manifest.id} ${manifest.version} / minApp ${manifest.minAppVersion}`)
}

if (rootManifestText != null && distManifestText != null && rootManifestText !== distManifestText) {
  fail('dist/manifest.json 与根目录 manifest.json 内容不一致')
} else if (distManifest) {
  pass('dist/manifest.json 与根目录 manifest.json 一致')
}

/* ---------------- 3. package.json 契约 ---------------- */

if (pkg) {
  const requiredDeps = ['obsidian', 'vue']
  const requiredDevDeps = [
    'vite',
    '@vitejs/plugin-vue',
    'typescript',
    'vue-tsc',
    'vitest',
    '@types/node',
  ]
  for (const name of requiredDeps) {
    if (!pkg.dependencies || !pkg.dependencies[name]) fail(`package.json dependencies 缺少 ${name}`)
  }
  for (const name of requiredDevDeps) {
    if (!pkg.devDependencies || !pkg.devDependencies[name]) {
      fail(`package.json devDependencies 缺少 ${name}`)
    }
  }
  const requiredScripts = ['dev', 'build', 'test', 'typecheck', 'verify']
  for (const name of requiredScripts) {
    if (!pkg.scripts || typeof pkg.scripts[name] !== 'string' || !pkg.scripts[name]) {
      fail(`package.json scripts 缺少 ${name}`)
    }
  }
  if (pkg.scripts?.dev !== 'vite build --watch') {
    fail(`package.json scripts.dev 应为 "vite build --watch"，实际为 ${JSON.stringify(pkg.scripts?.dev)}`)
  }
  if (pkg.scripts?.build !== 'vite build') {
    fail(`package.json scripts.build 应为 "vite build"，实际为 ${JSON.stringify(pkg.scripts?.build)}`)
  }
  if (pkg.scripts?.test !== 'vitest run') {
    fail(`package.json scripts.test 应为 "vitest run"，实际为 ${JSON.stringify(pkg.scripts?.test)}`)
  }
  if (pkg.scripts?.typecheck !== 'vue-tsc --noEmit') {
    fail(
      `package.json scripts.typecheck 应为 "vue-tsc --noEmit"，实际为 ${JSON.stringify(pkg.scripts?.typecheck)}`
    )
  }
  if (pkg.scripts?.verify !== 'npm run test && npm run typecheck && npm run build && node scripts/check-build.mjs') {
    fail('package.json scripts.verify 必须为 "npm run test && npm run typecheck && npm run build && node scripts/check-build.mjs"')
  }
  pass('package.json 脚本与依赖契约校验通过')
}

/* ---------------- 4. dist/main.js 静态校验 ---------------- */

if (mainJs != null) {
  const sizeKb = (Buffer.byteLength(mainJs, 'utf8') / 1024).toFixed(1)
  if (mainJs.length < 2000) {
    fail(`dist/main.js 体积异常小（${mainJs.length} 字符）：疑似未打包 Vue 或入口为空`)
  }
  if (!/module\.exports\s*=/.test(mainJs)) {
    fail('dist/main.js 不是预期的 CommonJS 默认导出（未找到 module.exports =）')
  }
  if (!/require\(\s*["']obsidian["']\s*\)/.test(mainJs)) {
    fail('dist/main.js 未找到 require("obsidian")：obsidian 可能未外部化或被错误打包/移除')
  }
  if (/process\.env\.NODE_ENV/.test(mainJs)) {
    fail('dist/main.js 残留 process.env.NODE_ENV（移动端 WebView 无 process，应在 vite define 中折叠）')
  }
  if (/sourceMappingURL=/.test(mainJs)) {
    fail('dist/main.js 包含 sourceMappingURL，但发布契约要求 sourcemap: false')
  }
  if (/data-skin\s*=/.test(mainJs)) {
    fail('dist/main.js 残留桌面端皮肤标记 data-skin')
  }

  // 语法检查：复制为 .cjs 后用当前 Node 解析（package.json 为 type: module，直接 check .js 会按 ESM 解析）
  const tmpFile = resolve(root, 'dist/.check-build-main.cjs')
  try {
    copyFileSync(resolve(root, 'dist/main.js'), tmpFile)
    execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' })
    pass(`dist/main.js 语法检查通过（node --check，${sizeKb} KB）`)
  } catch (error) {
    const detail = error?.stderr ? String(error.stderr).trim().split('\n').slice(0, 4).join(' | ') : String(error)
    fail(`dist/main.js 语法检查失败：${detail}`)
  } finally {
    rmSync(tmpFile, { force: true })
  }

  // 粗检关键符号：产物应包含继承自 obsidian.Plugin 的入口类与继承自 obsidian.ItemView 的视图类
  // （生产构建会压缩类名，因此匹配 `extends <命名空间>.Plugin` 而不是具体类名）
  if (!/class\s+[A-Za-z0-9_$]+\s+extends\s+[A-Za-z0-9_$]+\.Plugin\b/.test(mainJs)) {
    fail('dist/main.js 未找到继承自 obsidian.Plugin 的插件入口类')
  }
  if (!/class\s+[A-Za-z0-9_$]+\s+extends\s+[A-Za-z0-9_$]+\.ItemView\b/.test(mainJs)) {
    fail('dist/main.js 未找到继承自 obsidian.ItemView 的工作台视图类')
  }
  pass('dist/main.js CJS 导出形状与 external 校验通过')
}

/* ---------------- 5. dist/styles.css 静态校验 ---------------- */

if (stylesCss != null) {
  const sizeKb = (Buffer.byteLength(stylesCss, 'utf8') / 1024).toFixed(1)
  if (!/\.rl-[a-z0-9_-]+/i.test(stylesCss)) {
    fail('dist/styles.css 未找到 .rl- 前缀选择器：样式入口可能未引入')
  }
  if (!/var\(--/.test(stylesCss)) {
    fail('dist/styles.css 未使用 Obsidian CSS 变量（var(--...)）')
  }
  if (/data-skin/.test(stylesCss)) {
    fail('dist/styles.css 残留桌面端皮肤选择器 data-skin')
  }
  for (const selector of ['.rl-nav-pane', '.rl-row__guide', '.rl-write-toolbar', '.rl-inspector', '.rl-refs__head', '.rl-tm-node']) {
    if (!stylesCss.includes(`:where(${selector})`)) fail(`dist/styles.css 缺少共享样式 ${selector}`)
  }
  pass(`dist/styles.css 校验通过（${sizeKb} KB，.rl- 命名空间 + 主题变量）`)
}

/* ---------------- 6. 汇总 ---------------- */

for (const line of notes) console.log(`  ✓ ${line}`)
if (failures.length > 0) {
  console.error('\n构建产物校验失败：')
  for (const line of failures) console.error(`  ✗ ${line}`)
  process.exit(1)
}
console.log('\n构建产物校验通过（仅静态检查；Obsidian 运行时加载/渲染/交互未验证）。')
