#!/usr/bin/env node
/**
 * 空想书典 · 设定 —— 安全安装脚本（Node ESM，零第三方依赖）
 *
 * 用途：把构建产物 `dist/main.js`、`dist/styles.css`、`dist/manifest.json` 安装到
 * `<vault>/.obsidian/plugins/reverie-lore/`，可选把 `reverie-lore` 写入
 * `<vault>/.obsidian/community-plugins.json` 启用列表。
 *
 * 安全边界（见 docs/CONTRACTS.md 0.1 / ④、docs/environment.md 第 9 节）：
 * - 必须显式传 `--vault <path>`，脚本不硬编码、不猜测任何真实库路径；
 * - 只复制 3 个白名单文件，逐文件 SHA-256 校验；
 * - 不读写任何笔记（`设定/*.md`），不修改/删除插件 `data.json`，不改 `.obsidian` 其它配置；
 * - 目标插件目录已存在时先整目录备份到库外备份目录（默认 `obsidian-plugin/.install-backup/<时间戳>/`）；
 * - `--enable` 时先把 `community-plugins.json` 备份为 `community-plugins.json.bak` 再原子改写，
 *   保留已有插件的顺序与内容，写后重新解析校验，失败则恢复备份；
 * - 检测到 Obsidian 正在运行时默认中止并提示用户自己退出；**任何情况下都不会结束或启动 Obsidian 进程**；
 * - `--dry-run` 不写入任何文件，只打印计划。
 *
 * 用法：
 *   node scripts/install-to-vault.mjs --vault "<vault 路径>" --dry-run
 *   node scripts/install-to-vault.mjs --vault "<vault 路径>"
 *   node scripts/install-to-vault.mjs --vault "<vault 路径>" --enable
 *
 * 可选参数：
 *   --enable              复制后把 `reverie-lore` 加入 community-plugins.json（先备份）
 *   --dry-run             只预演，不写任何文件
 *   --force               跳过「Obsidian 正在运行」检查（有风险提示；不会杀进程）
 *   --backup-dir <dir>    指定备份根目录（默认 obsidian-plugin/.install-backup）
 *   -h, --help            显示帮助
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_ID = 'reverie-lore'
const DISPLAY_NAME = '空想书典 · 设定'
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST_DIR = join(PROJECT_ROOT, 'dist')
const REQUIRED_FILES = ['main.js', 'styles.css', 'manifest.json']
const DEFAULT_BACKUP_ROOT = join(PROJECT_ROOT, '.install-backup')
const COMMUNITY_PLUGINS_FILE = 'community-plugins.json'

class UsageError extends Error {}

class InstallError extends Error {}

/* ============================================================================
 * 输出辅助
 * ========================================================================== */

function section(title) {
  console.log(`\n== ${title} ==`)
}

function info(text) {
  console.log(`  ${text}`)
}

function warn(text) {
  console.warn(`  [警告] ${text}`)
}

/** 去掉 Windows `realpathSync.native` 可能带上的 `\\?\` 前缀，便于阅读。 */
function display(path) {
  const text = String(path ?? '')
  return process.platform === 'win32' ? text.replace(/^\\\\\?\\/, '') : text
}

/* ============================================================================
 * 参数解析
 * ========================================================================== */

function stripWrappingQuotes(value) {
  const text = String(value ?? '').trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return text.slice(1, -1)
    }
  }
  return text
}

function printUsage() {
  console.log(`空想书典 · 设定 —— Obsidian 插件安装脚本

用法：
  node scripts/install-to-vault.mjs --vault <vault 路径> [--enable] [--dry-run] [--force] [--backup-dir <dir>]

必填：
  --vault <path>        Obsidian 库根目录（必须包含 .obsidian 文件夹）。脚本不会自动猜测路径。

可选：
  --enable              把 "${PLUGIN_ID}" 加入 <vault>/.obsidian/community-plugins.json 启用列表
                        （修改前先备份为 community-plugins.json.bak，保留已有插件与顺序）
  --dry-run             预演：只打印将要执行的操作，不写入任何文件
  --force               跳过「Obsidian 正在运行」检测（有风险提示；脚本不会结束 Obsidian 进程）
  --backup-dir <dir>    备份根目录（默认：obsidian-plugin/.install-backup）
  -h, --help            显示本帮助

示例：
  node scripts/install-to-vault.mjs --vault "D:\\MyVault" --dry-run
  node scripts/install-to-vault.mjs --vault "D:\\MyVault"
  node scripts/install-to-vault.mjs --vault "D:\\MyVault" --enable

说明：
  · 只复制 dist/main.js、dist/styles.css、dist/manifest.json 三个文件；
  · 不读写任何笔记，不修改/删除插件 data.json，不改 .obsidian 的其它配置；
  · 已有旧安装时先备份到备份目录；建议先完全退出 Obsidian 再安装。`)
}

function parseArgs(argv) {
  const opts = {
    vault: null,
    enable: false,
    dryRun: false,
    force: false,
    backupDir: null,
    help: false,
  }

  const takeValue = (index, flag) => {
    const value = argv[index + 1]
    if (value === undefined || value === '' || value.startsWith('--')) {
      throw new UsageError(`${flag} 需要一个值。`)
    }
    return value
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      opts.help = true
    } else if (arg === '--enable') {
      opts.enable = true
    } else if (arg === '--dry-run') {
      opts.dryRun = true
    } else if (arg === '--force') {
      opts.force = true
    } else if (arg === '--vault') {
      opts.vault = takeValue(i, '--vault')
      i += 1
    } else if (arg.startsWith('--vault=')) {
      const value = arg.slice('--vault='.length)
      if (!value) throw new UsageError('--vault 需要一个值。')
      opts.vault = value
    } else if (arg === '--backup-dir') {
      opts.backupDir = takeValue(i, '--backup-dir')
      i += 1
    } else if (arg.startsWith('--backup-dir=')) {
      const value = arg.slice('--backup-dir='.length)
      if (!value) throw new UsageError('--backup-dir 需要一个值。')
      opts.backupDir = value
    } else {
      throw new UsageError(`未知参数：${arg}`)
    }
  }

  return opts
}

/* ============================================================================
 * 通用工具
 * ========================================================================== */

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function formatStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

/** Windows 路径大小写不敏感；用于包含关系比较。 */
function pathKey(path) {
  const resolved = resolve(String(path))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isSamePath(a, b) {
  return pathKey(a) === pathKey(b)
}

/** child 是否严格位于 parent 之内（不包含相等）。 */
function isInside(parent, child) {
  const rel = relative(pathKey(parent), pathKey(child))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 生成一个当前尚不存在的 `<root>/<stamp>`（同秒重复时追加 -2、-3…）。 */
function uniqueRunDir(root, stamp) {
  let candidate = join(root, stamp)
  let seq = 2
  while (existsSync(candidate)) {
    candidate = join(root, `${stamp}-${seq}`)
    seq += 1
  }
  return candidate
}

function uniqueFilePath(file) {
  if (!existsSync(file)) return file
  const dir = dirname(file)
  const name = basename(file)
  let seq = 1
  let candidate = join(dir, `${name}-${seq}`)
  while (existsSync(candidate)) {
    seq += 1
    candidate = join(dir, `${name}-${seq}`)
  }
  return candidate
}

/**
 * 原子写入：先写同目录临时文件 → fsync → rename 覆盖。rename 失败（如 Windows 文件锁）时
 * 回退直接覆盖写入并清理临时文件。
 */
function atomicWriteFile(file, data) {
  const dir = dirname(file)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.${basename(file)}.tmp-${process.pid}-${Date.now()}`)
  let fd
  try {
    fd = openSync(tmp, 'w')
    writeFileSync(fd, data)
    try {
      fsyncSync(fd)
    } catch {
      // 部分文件系统不支持 fsync，忽略
    }
    closeSync(fd)
    fd = undefined
    renameSync(tmp, file)
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // 忽略
      }
    }
    try {
      if (existsSync(tmp)) rmSync(tmp, { force: true })
    } catch {
      // 忽略
    }
    // 回退：直接覆盖写入（仍会保持完整内容；调用方随后会重新校验）
    writeFileSync(file, data)
  }
}

/**
 * 递归复制目录树（备份用）。
 * 不用 `fs.cpSync`：Node 24 在 Windows 上从含中文/跨盘路径递归复制时可能静默退出（exit 127），
 * 这里改用 readdir + copyFile 的显式递归，行为可控且便于报错。
 */
function copyTreeSync(src, dest) {
  const st = lstatSync(src)
  if (st.isSymbolicLink()) {
    mkdirSync(dirname(dest), { recursive: true })
    symlinkSync(readlinkSync(src), dest)
    return
  }
  if (st.isDirectory()) {
    mkdirSync(dest, { recursive: true })
    for (const entry of readdirSync(src)) {
      copyTreeSync(join(src, entry), join(dest, entry))
    }
    return
  }
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(src, dest)
}

/** 复制单个文件到目标（临时文件 + rename 原子替换，失败回退直接复制）。 */
function copyFileAtomic(src, dest) {
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = join(dirname(dest), `.${basename(dest)}.tmp-${process.pid}-${Date.now()}`)
  try {
    copyFileSync(src, tmp)
    renameSync(tmp, dest)
  } catch {
    try {
      if (existsSync(tmp)) rmSync(tmp, { force: true })
    } catch {
      // 忽略
    }
    copyFileSync(src, dest)
  }
}

/* ============================================================================
 * 构建产物校验
 * ========================================================================== */

function validateDist() {
  if (!existsSync(DIST_DIR)) {
    throw new InstallError(
      `未找到构建产物目录：${display(DIST_DIR)}\n  请先在 obsidian-plugin/ 目录执行 npm run build（或 npm run verify）。`
    )
  }

  const problems = []
  const files = []
  for (const name of REQUIRED_FILES) {
    const src = join(DIST_DIR, name)
    if (!existsSync(src)) {
      problems.push(`缺少 dist/${name}`)
      continue
    }
    const stat = statSync(src)
    if (!stat.isFile()) {
      problems.push(`dist/${name} 不是文件`)
      continue
    }
    if (stat.size <= 0) {
      problems.push(`dist/${name} 为空文件`)
      continue
    }
    files.push({ name, src, size: stat.size, sha256: sha256File(src) })
  }
  if (problems.length > 0) {
    throw new InstallError(
      `构建产物校验失败：\n  - ${problems.join('\n  - ')}\n  请先在 obsidian-plugin/ 目录执行 npm run build。`
    )
  }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(DIST_DIR, 'manifest.json'), 'utf8'))
  } catch (error) {
    throw new InstallError(`dist/manifest.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new InstallError('dist/manifest.json 内容不是对象。')
  }
  if (typeof manifest.id !== 'string' || !/^[a-z0-9-]+$/.test(manifest.id)) {
    throw new InstallError(`dist/manifest.json 的 id 不合法：${String(manifest.id)}`)
  }
  if (manifest.id !== PLUGIN_ID) {
    throw new InstallError(
      `dist/manifest.json 的 id 为「${manifest.id}」，但本脚本只支持安装「${PLUGIN_ID}」（目标目录与启用列表项均依赖该 id）。`
    )
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new InstallError('dist/manifest.json 缺少有效的 version 字段。')
  }

  return { manifest, files }
}

/* ============================================================================
 * 目标 Vault 校验
 * ========================================================================== */

function validateVault(rawVault) {
  const raw = stripWrappingQuotes(rawVault)
  if (!raw) throw new UsageError('--vault 不能为空。')

  const abs = resolve(raw)
  if (!existsSync(abs)) {
    throw new InstallError(
      `Vault 目录不存在：${display(abs)}\n  请确认 --vault 指向 Obsidian 库根目录（包含 .obsidian 文件夹）。`
    )
  }
  if (!statSync(abs).isDirectory()) {
    throw new InstallError(`--vault 指向的不是目录：${display(abs)}`)
  }

  const vaultRoot = display(realpathSync.native(abs))
  const obsidianDir = join(vaultRoot, '.obsidian')
  if (!existsSync(obsidianDir)) {
    throw new InstallError(
      `不是有效的 Obsidian 库：未找到 ${display(obsidianDir)}\n  请确认 --vault 指向库根目录，而不是 .obsidian 或子目录。`
    )
  }
  const obsidianStat = lstatSync(obsidianDir)
  if (obsidianStat.isSymbolicLink()) {
    throw new InstallError(`.obsidian 是符号链接/重解析点，拒绝写入：${display(obsidianDir)}`)
  }
  if (!obsidianStat.isDirectory()) {
    throw new InstallError(`.obsidian 不是目录：${display(obsidianDir)}`)
  }

  const pluginsDir = join(obsidianDir, 'plugins')
  if (existsSync(pluginsDir)) {
    const pluginsStat = lstatSync(pluginsDir)
    if (pluginsStat.isSymbolicLink()) {
      throw new InstallError(`.obsidian/plugins 是符号链接/重解析点，拒绝写入：${display(pluginsDir)}`)
    }
    if (!pluginsStat.isDirectory()) {
      throw new InstallError(`.obsidian/plugins 不是目录：${display(pluginsDir)}`)
    }
    // 校验真实路径仍在库内（防止中间路径是 junction / 符号链接逃逸）
    const pluginsReal = display(realpathSync.native(pluginsDir))
    if (!isSamePath(pluginsReal, pluginsDir)) {
      throw new InstallError(
        `.obsidian/plugins 的真实路径与预期不一致（可能通过链接指向库外），拒绝写入：${display(pluginsReal)}`
      )
    }
  }

  const targetDir = join(pluginsDir, PLUGIN_ID)
  if (!isInside(pluginsDir, targetDir)) {
    throw new InstallError('目标插件目录逃逸出 .obsidian/plugins，拒绝写入。')
  }

  if (existsSync(targetDir)) {
    const targetStat = lstatSync(targetDir)
    if (targetStat.isSymbolicLink()) {
      throw new InstallError(`目标插件目录是符号链接/重解析点，拒绝写入：${display(targetDir)}`)
    }
    if (!targetStat.isDirectory()) {
      throw new InstallError(`目标路径已存在但不是目录：${display(targetDir)}`)
    }
    const targetReal = display(realpathSync.native(targetDir))
    if (!isSamePath(targetReal, targetDir)) {
      throw new InstallError(`目标插件目录的真实路径异常，拒绝写入：${display(targetReal)}`)
    }
  }

  return { vaultRoot, obsidianDir, pluginsDir, targetDir }
}

/* ============================================================================
 * Obsidian 进程检测（只读；绝不结束/启动进程）
 * ========================================================================== */

function detectObsidian() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Obsidian.exe', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 8000,
      })
      return { running: /obsidian\.exe/i.test(out), checked: true }
    }
    // 注意：只用精确进程名 -x，不用 -f，避免匹配到脚本自身路径中的 "obsidian-plugin"
    const out = execFileSync('pgrep', ['-i', '-x', 'obsidian'], {
      encoding: 'utf8',
      timeout: 8000,
    })
    return { running: out.trim().length > 0, checked: true }
  } catch (error) {
    // pgrep 无匹配时退出码为 1
    if (error && typeof error === 'object' && error.status === 1) {
      return { running: false, checked: true }
    }
    return {
      running: false,
      checked: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/* ============================================================================
 * community-plugins.json 读取、格式探测与序列化
 * ========================================================================== */

function detectJsonFormat(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const trailingNewline = /\r?\n$/.test(text)
  const indentMatch = text.match(/\r?\n([ \t]+)"/)
  let indent = 2
  if (indentMatch) {
    const rawIndent = indentMatch[1]
    indent = rawIndent.length <= 10 ? rawIndent : rawIndent.slice(0, 10)
  }
  return { eol, trailingNewline, indent }
}

function readCommunityPlugins(vaultRoot) {
  const file = join(vaultRoot, '.obsidian', COMMUNITY_PLUGINS_FILE)
  const defaultFormat = { eol: '\n', trailingNewline: false, indent: 2 }

  if (!existsSync(file)) {
    return { file, exists: false, rawBuf: null, ids: [], format: defaultFormat }
  }

  const stat = lstatSync(file)
  if (stat.isSymbolicLink()) {
    throw new InstallError(`community-plugins.json 是符号链接/重解析点，拒绝修改：${display(file)}`)
  }
  if (!stat.isFile()) {
    throw new InstallError(`community-plugins.json 不是文件，拒绝修改：${display(file)}`)
  }

  const rawBuf = readFileSync(file)
  const raw = rawBuf.toString('utf8')
  const withoutBom = raw.replace(/^\uFEFF/, '')

  let parsed
  try {
    parsed = JSON.parse(withoutBom)
  } catch (error) {
    throw new InstallError(
      `community-plugins.json 不是合法 JSON，拒绝修改：${error instanceof Error ? error.message : String(error)}\n  文件：${display(file)}`
    )
  }
  if (!Array.isArray(parsed)) {
    throw new InstallError(`community-plugins.json 不是 JSON 数组，拒绝修改：${display(file)}`)
  }
  if (!parsed.every((item) => typeof item === 'string')) {
    throw new InstallError(`community-plugins.json 含有非字符串项，拒绝修改：${display(file)}`)
  }

  return {
    file,
    exists: true,
    rawBuf,
    ids: parsed,
    format: detectJsonFormat(withoutBom),
  }
}

function serializeCommunityPlugins(ids, format) {
  const json = JSON.stringify(ids, null, format.indent)
  let out = format.eol === '\r\n' ? json.replace(/\n/g, '\r\n') : json
  if (format.trailingNewline) out += format.eol
  return out
}

function readCommunityPluginsVerified(file) {
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error('写回后不是 JSON 数组')
  if (!parsed.every((item) => typeof item === 'string')) throw new Error('写回后含有非字符串项')
  return parsed
}

/* ============================================================================
 * 主流程
 * ========================================================================== */

function describePlan({ opts, dist, vault, targetExists, existingFiles, dataJsonExists, cp, enableNeeded }) {
  section('预演：将要执行的操作（--dry-run，不会写入任何文件）')

  info('源文件：')
  for (const f of dist.files) {
    info(`  · dist/${f.name} → ${display(join(vault.targetDir, f.name))}（${f.size} 字节，SHA-256 ${f.sha256}）`)
  }

  info('目标目录：')
  info(`  · ${display(vault.targetDir)}${targetExists ? '（已存在）' : '（不存在，将创建）'}`)
  if (targetExists) {
    info(`  · 现有文件：${existingFiles.length ? existingFiles.join('、') : '（空目录）'}`)
    info(`  · 现有插件目录将先整目录备份到 ${opts.plannedPluginBackup}`)
  }
  if (dataJsonExists) {
    info('  · 现有 data.json 将被保留（不覆盖、不删除）。')
  } else if (targetExists) {
    info('  · 现有目录中没有 data.json（插件首次保存时会自动创建）。')
  } else {
    info('  · 不会创建 data.json（插件首次保存时自动生成）。')
  }

  info('community-plugins.json：')
  if (!opts.enable) {
    info('  · 未指定 --enable：不会修改 community-plugins.json。')
  } else if (!cp.exists) {
    info(`  · 文件不存在：将新建 ${display(cp.file)}，内容为 ["${PLUGIN_ID}"]（无原文件可备份）。`)
  } else if (!enableNeeded) {
    info(`  · 已包含 "${PLUGIN_ID}"：无需修改，不重写文件。`)
  } else {
    info(`  · 将备份原文件 → ${display(opts.plannedCommunityBak)}`)
    info(`  · 启用前（${cp.ids.length} 项）：${JSON.stringify(cp.ids)}`)
    info(`  · 启用后（${cp.ids.length + 1} 项）：${JSON.stringify([...cp.ids, PLUGIN_ID])}`)
  }

  info('不会做：')
  info('  · 不读写任何笔记（设定/*.md），不改 .obsidian 其它配置；')
  info('  · 不结束或启动 Obsidian 进程。')
  line()
  line('预演完成：未写入任何文件。去掉 --dry-run 即执行真实安装。')
}

function line(text = '') {
  console.log(text)
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    printUsage()
    return
  }
  if (!opts.vault) {
    throw new UsageError('缺少必填参数 --vault <vault 路径>。')
  }

  /* ---------------- 1. 校验构建产物 ---------------- */
  section('1. 校验构建产物')
  const dist = validateDist()
  info(`插件：${dist.manifest.name || DISPLAY_NAME}（id=${dist.manifest.id}，version=${dist.manifest.version}）`)
  for (const f of dist.files) {
    info(`dist/${f.name}：${f.size} 字节，SHA-256 ${f.sha256}`)
  }

  /* ---------------- 2. 校验目标 Vault ---------------- */
  section('2. 校验目标库')
  const vault = validateVault(opts.vault)
  info(`库目录：${display(vault.vaultRoot)}`)
  info(`目标插件目录：${display(vault.targetDir)}`)

  /* ---------------- 3. 检查 Obsidian 进程 ---------------- */
  section('3. 检查 Obsidian 进程')
  const proc = detectObsidian()
  if (!proc.checked) {
    warn(`无法检测 Obsidian 进程（${proc.error}），请自行确认 Obsidian 已完全退出。`)
  } else if (proc.running) {
    if (!opts.force) {
      throw new InstallError(
        '检测到 Obsidian 正在运行。请先完全退出 Obsidian 后再重试（脚本不会结束 Obsidian 进程）。\n' +
          '  · 仅做预演可加 --dry-run --force；确认风险后可用 --force 跳过本检查。\n' +
          '  · 注意：Obsidian 退出时可能回写 .obsidian 配置，建议退出后再安装。'
      )
    }
    warn('检测到 Obsidian 正在运行，但已用 --force 跳过检查；Obsidian 退出时可能回写 .obsidian 配置，建议退出后重试。')
  } else {
    info('未检测到运行中的 Obsidian。')
  }

  /* ---------------- 4. 计算安装计划 ---------------- */
  const targetExists = existsSync(vault.targetDir)
  let existingFiles = []
  let dataJsonBefore = null
  if (targetExists) {
    existingFiles = readdirSync(vault.targetDir).sort()
    const dataFile = join(vault.targetDir, 'data.json')
    if (existsSync(dataFile)) dataJsonBefore = { file: dataFile, sha256: sha256File(dataFile) }
  }

  let cp = null
  let enableNeeded = false
  if (opts.enable) {
    cp = readCommunityPlugins(vault.vaultRoot)
    enableNeeded = !cp.ids.includes(PLUGIN_ID)
  }

  const backupRoot = opts.backupDir ? resolve(stripWrappingQuotes(opts.backupDir)) : DEFAULT_BACKUP_ROOT
  if (isSamePath(backupRoot, vault.targetDir) || isInside(vault.targetDir, backupRoot)) {
    throw new InstallError(`备份目录不能位于目标插件目录内：${display(backupRoot)}`)
  }
  if (isInside(vault.vaultRoot, backupRoot)) {
    warn(`备份目录位于 Vault 内部：${display(backupRoot)}（建议放在库外，避免被 Obsidian 扫描/同步）。`)
  }

  const stamp = formatStamp()
  const needPluginBackup = targetExists
  const needCommunityBackup = Boolean(opts.enable && enableNeeded && cp && cp.exists)
  const backupRunDir = needPluginBackup || needCommunityBackup ? uniqueRunDir(backupRoot, stamp) : null

  const communityBakPrimary = join(vault.obsidianDir, `${COMMUNITY_PLUGINS_FILE}.bak`)
  const plannedCommunityBak =
    needCommunityBackup ? (existsSync(communityBakPrimary) ? uniqueFilePath(join(vault.obsidianDir, `${COMMUNITY_PLUGINS_FILE}.${stamp}.bak`)) : communityBakPrimary) : null

  /* ---------------- 5. 预演 ---------------- */
  if (opts.dryRun) {
    describePlan({
      opts: {
        ...opts,
        plannedPluginBackup: backupRunDir ? join(backupRunDir, 'plugin', PLUGIN_ID) : null,
        plannedCommunityBak,
      },
      dist,
      vault,
      targetExists,
      existingFiles,
      dataJsonExists: Boolean(dataJsonBefore),
      cp: cp ?? { file: join(vault.obsidianDir, COMMUNITY_PLUGINS_FILE), exists: false, ids: [] },
      enableNeeded,
    })
    return
  }

  /* ---------------- 6. 备份 ---------------- */
  section('4. 备份')
  if (backupRunDir) {
    mkdirSync(backupRunDir, { recursive: true })
    info(`备份目录：${display(backupRunDir)}`)
  } else {
    info('没有需要备份的旧插件目录或 community-plugins.json。')
  }

  if (needPluginBackup) {
    const pluginBackupDest = join(backupRunDir, 'plugin', PLUGIN_ID)
    mkdirSync(dirname(pluginBackupDest), { recursive: true })
    try {
      copyTreeSync(vault.targetDir, pluginBackupDest)
    } catch (error) {
      throw new InstallError(
        `备份旧插件目录失败，已中止安装（未修改目标）：${error instanceof Error ? error.message : String(error)}`
      )
    }
    info(`已备份现有插件目录 → ${display(pluginBackupDest)}`)
  }

  let communityBakPath = null
  if (opts.enable && enableNeeded && cp && cp.exists) {
    communityBakPath = plannedCommunityBak
    try {
      atomicWriteFile(communityBakPath, cp.rawBuf)
    } catch (error) {
      throw new InstallError(
        `备份 community-plugins.json 失败，已中止安装（未修改目标）：${error instanceof Error ? error.message : String(error)}`
      )
    }
    info(`已备份 ${COMMUNITY_PLUGINS_FILE} → ${display(communityBakPath)}`)
    if (backupRunDir) {
      const copyInRun = join(backupRunDir, `${COMMUNITY_PLUGINS_FILE}.bak`)
      try {
        atomicWriteFile(copyInRun, cp.rawBuf)
      } catch (error) {
        warn(`写入备份副本失败（不影响已生成的 .bak）：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /* ---------------- 7. 复制 3 个文件 ---------------- */
  section('5. 复制插件文件')
  try {
    if (!existsSync(vault.pluginsDir)) {
      mkdirSync(vault.pluginsDir, { recursive: true })
      info(`已创建目录：${display(vault.pluginsDir)}`)
    }
    if (!existsSync(vault.targetDir)) {
      mkdirSync(vault.targetDir, { recursive: true })
      info(`已创建插件目录：${display(vault.targetDir)}`)
    }
    for (const f of dist.files) {
      const dest = join(vault.targetDir, f.name)
      copyFileAtomic(f.src, dest)
      const destHash = sha256File(dest)
      if (destHash !== f.sha256) {
        throw new InstallError(
          `复制后 SHA-256 校验失败：${f.name}（源 ${f.sha256}，目标 ${destHash}）。` +
            (backupRunDir
              ? `\n  请把备份 ${display(join(backupRunDir, 'plugin', PLUGIN_ID))} 复制回目标目录后重试。`
              : '\n  请检查磁盘/权限后重试。')
        )
      }
      info(`已复制 ${f.name}（${f.size} 字节，SHA-256 校验通过）`)
    }
  } catch (error) {
    if (error instanceof InstallError) throw error
    throw new InstallError(
      `复制插件文件失败：${error instanceof Error ? error.message : String(error)}` +
        (backupRunDir
          ? `\n  旧插件备份位于：${display(join(backupRunDir, 'plugin', PLUGIN_ID))}`
          : '')
    )
  }

  if (dataJsonBefore) {
    if (!existsSync(dataJsonBefore.file) || sha256File(dataJsonBefore.file) !== dataJsonBefore.sha256) {
      throw new InstallError(`检测到 data.json 在安装过程中发生变化，请立即检查：${display(dataJsonBefore.file)}`)
    }
    info('已保留现有 data.json（未修改、未删除）。')
  } else {
    info('未创建 data.json（插件首次保存数据时自动生成）。')
  }
  if (targetExists && existingFiles.length > 0) {
    info('目标目录中的其它已有文件保持不变。')
  }

  /* ---------------- 8. community-plugins.json ---------------- */
  section('6. 处理 community-plugins.json')
  let enableResult = '未指定 --enable（未修改 community-plugins.json）'
  if (!opts.enable) {
    info(enableResult)
  } else if (!enableNeeded) {
    enableResult = `已包含 "${PLUGIN_ID}"，无需修改`
    info(enableResult)
  } else {
    const nextIds = [...cp.ids, PLUGIN_ID]
    const out = serializeCommunityPlugins(nextIds, cp.format)
    try {
      atomicWriteFile(cp.file, out)
      const verified = readCommunityPluginsVerified(cp.file)
      const expected = JSON.stringify(nextIds)
      if (JSON.stringify(verified) !== expected) {
        throw new Error(`写回校验不一致（期望 ${expected}，实际 ${JSON.stringify(verified)}）`)
      }
      if (verified.filter((id) => id === PLUGIN_ID).length !== 1) {
        throw new Error(`写回后 "${PLUGIN_ID}" 出现次数不为 1`)
      }
    } catch (error) {
      let restored = false
      if (cp.exists && cp.rawBuf) {
        try {
          atomicWriteFile(cp.file, cp.rawBuf)
          restored = true
        } catch {
          restored = false
        }
      }
      const recovery = !cp.exists
        ? `  community-plugins.json 原本不存在：可删除该文件后重试。`
        : restored
          ? `  已恢复原文件内容（备份位于：${display(communityBakPath)}）。`
          : `  自动恢复失败，请手动把备份复制回 ${display(cp.file)}。`
      throw new InstallError(
        `修改 community-plugins.json 失败：${error instanceof Error ? error.message : String(error)}\n${recovery}`
      )
    }
    enableResult = cp.exists
      ? `已将 "${PLUGIN_ID}" 追加到启用列表（原 ${cp.ids.length} 项 → 现 ${nextIds.length} 项，原有顺序保留）`
      : `已新建 community-plugins.json 并写入 "${PLUGIN_ID}"`
    info(enableResult)
  }

  /* ---------------- 9. 结果摘要 ---------------- */
  section('安装完成')
  info(`已安装到：${display(vault.targetDir)}`)
  info(`插件：${dist.manifest.name || DISPLAY_NAME} v${dist.manifest.version}（${REQUIRED_FILES.join('、')}）`)
  info(`community-plugins.json：${enableResult}`)
  if (backupRunDir) info(`备份目录：${display(backupRunDir)}`)
  info('未修改任何笔记（设定/*.md）与 data.json。')

  line()
  line('下一步：')
  line('  1. 重新打开 Obsidian（如刚才退出了），等待社区插件加载。')
  line('  2. 设置 → 第三方插件（Community plugins）→ 已安装插件中确认「空想书典 · 设定」已启用；')
  line('     若未使用 --enable，请在此处手动打开开关（首次使用还需允许社区插件 / 关闭安全模式）。')
  line('  3. 点击左侧 Ribbon「打开空想书典 · 设定」，或命令面板执行「打开设定工作台」。')
  line('  4. 首次使用建议先在测试库或笔记副本上验证；插件首次写回某篇笔记前会在插件目录 backups/ 生成原文快照。')

  if (backupRunDir) {
    line()
    line('如需恢复旧版本：')
    const pluginBackup = join(backupRunDir, 'plugin', PLUGIN_ID)
    line(
      `  · 把 ${display(pluginBackup)} 中的 main.js、styles.css、manifest.json 复制回 ${display(vault.targetDir)}` +
        '（需要回滚元数据时再复制其中的 data.json）'
    )
    if (communityBakPath) {
      line(`  · 把 ${display(communityBakPath)} 复制回 ${display(cp.file)}`)
    }
  }
}

try {
  main()
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`\n错误：${message}`)
  if (error instanceof UsageError) {
    console.error('使用 --help 查看用法。')
  }
  process.exitCode = 1
}
