/**
 * 工程骨架契约测试（架构师维护）。
 * 只测试零 Obsidian 依赖的纯模块：manifest / package / settings 默认值与规范化 / hash / constants。
 * 核心算法与 store 的测试由各模块负责人在对应测试文件中补充。
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  AUTOSAVE_DEBOUNCE_MS,
  DEFAULT_SETTINGS_FOLDER,
  DEFAULT_TAB_SIZE,
  HISTORY_LIMIT,
  LORE_DATA_VERSION,
  RL_BLOCK_ID_LENGTH,
  RL_BLOCK_ID_PREFIX,
} from '../src/core/constants'
import { fnv1a32, hashText, shortHash } from '../src/core/hash'
import { DEFAULT_SETTINGS, extractSettings, normalizeSettings } from '../src/settings'

const root = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(`${root}manifest.json`, 'utf8')) as Record<string, unknown>
const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as {
  version: string
  scripts: Record<string, string>
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}

describe('manifest.json 与 package.json 发布契约', () => {
  it('manifest 字段符合插件发布约定', () => {
    expect(manifest.id).toBe('reverie-lore')
    expect(manifest.name).toBe('空想书典 · 设定')
    expect(manifest.version).toBe('1.4.2')
    expect(manifest.minAppVersion).toBe('1.6.0')
    expect(manifest.author).toBe('linque')
    expect(manifest.isDesktopOnly).toBe(false)
    expect(String(manifest.description).length).toBeGreaterThan(8)
  })

  it('manifest.version 与 package.json.version 一致', () => {
    expect(manifest.version).toBe(pkg.version)
  })

  it('package.json 声明 standalone 依赖与约定脚本', () => {
    expect(pkg.dependencies).toHaveProperty('obsidian')
    expect(pkg.dependencies).toHaveProperty('vue')
    for (const name of ['vite', '@vitejs/plugin-vue', 'typescript', 'vue-tsc', 'vitest', '@types/node']) {
      expect(pkg.devDependencies).toHaveProperty(name)
    }
    expect(pkg.scripts.dev).toBe('vite build --watch')
    expect(pkg.scripts.build).toBe('vite build')
    expect(pkg.scripts.test).toBe('vitest run')
    expect(pkg.scripts.typecheck).toBe('vue-tsc --noEmit')
    expect(pkg.scripts.verify).toBe(
      'npm run test && npm run typecheck && npm run build && node scripts/check-build.mjs'
    )
  })
})

describe('settings 默认值与规范化', () => {
  it('默认值符合已确认决策', () => {
    expect(DEFAULT_SETTINGS.settingsFolder).toBe('设定')
    expect(DEFAULT_SETTINGS.attachmentFolder).toBe('')
    expect(DEFAULT_SETTINGS.backupFolder).toBe('backups')
    expect(DEFAULT_SETTINGS.backupEnabled).toBe(true)
    expect(DEFAULT_SETTINGS.tabSize).toBe(4)
    expect(DEFAULT_SETTINGS.keepEmptyItems).toBe(true)
    expect(DEFAULT_SETTINGS.autosaveDelay).toBe(350)
    expect(DEFAULT_SETTINGS.historyLimit).toBe(60)
    expect(DEFAULT_SETTINGS.defaultView).toBe('write')
  })

  it('非法/缺失输入回退默认值', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings('nonsense')).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings({ tabSize: 'abc', autosaveDelay: -100 })).toMatchObject({
      tabSize: 4,
      autosaveDelay: 100,
    })
  })

  it('路径规范化：反斜杠、首尾斜杠、.. 段、空附件目录', () => {
    expect(normalizeSettings({ settingsFolder: '/世界/设定/' }).settingsFolder).toBe('世界/设定')
    expect(normalizeSettings({ settingsFolder: '..\\设定\\子目录' }).settingsFolder).toBe('设定/子目录')
    expect(normalizeSettings({ settingsFolder: '   ' }).settingsFolder).toBe('设定')
    // 空附件目录表示跟随 Obsidian，不应被回退成默认非空值
    expect(normalizeSettings({ attachmentFolder: '' }).attachmentFolder).toBe('')
    expect(normalizeSettings({ attachmentFolder: '/设定/附件/' }).attachmentFolder).toBe('设定/附件')
  })

  it('数值夹紧与枚举校验', () => {
    const normalized = normalizeSettings({
      tabSize: 99,
      autosaveDelay: 999999,
      historyLimit: 1,
      defaultView: 'unknown',
      defaultTreeDirection: 'double',
      defaultTreeEdgeStyle: 'bad',
      keepEmptyItems: 'yes',
    })
    expect(normalized.tabSize).toBe(8)
    expect(normalized.autosaveDelay).toBe(5000)
    expect(normalized.historyLimit).toBe(10)
    expect(normalized.defaultView).toBe('write')
    expect(normalized.defaultTreeDirection).toBe('double')
    expect(normalized.defaultTreeEdgeStyle).toBe('elbow')
    expect(normalized.keepEmptyItems).toBe(true)
  })

  it('extractSettings 兼容新格式与裸设置对象', () => {
    expect(extractSettings({ version: 1, settings: { settingsFolder: '世界设定' } }).settingsFolder).toBe(
      '世界设定'
    )
    expect(extractSettings({ settingsFolder: '裸设置' }).settingsFolder).toBe('裸设置')
    expect(extractSettings(null)).toEqual(DEFAULT_SETTINGS)
  })
})

describe('核心常量与哈希', () => {
  it('常量符合契约', () => {
    expect(LORE_DATA_VERSION).toBe(1)
    expect(RL_BLOCK_ID_PREFIX).toBe('rl-')
    expect(RL_BLOCK_ID_LENGTH).toBe(6)
    expect(DEFAULT_SETTINGS_FOLDER).toBe('设定')
    expect(DEFAULT_TAB_SIZE).toBe(4)
    expect(AUTOSAVE_DEBOUNCE_MS).toBe(350)
    expect(HISTORY_LIMIT).toBe(60)
  })

  it('FNV-1a 哈希稳定且与桌面端同算法', () => {
    // FNV-1a 32 位偏移基准值
    expect(fnv1a32('')).toBe(2166136261)
    expect(fnv1a32('')).toBe(0x811c9dc5)
    expect(hashText('')).toBe('811c9dc5')
    expect(hashText('浮世地域集')).toMatch(/^[0-9a-f]{8}$/)
    expect(hashText('浮世地域集')).toBe(hashText('浮世地域集'))
    expect(hashText('浮世地域集')).not.toBe(hashText('恋爱请在世界毁灭后'))
    expect(shortHash('abc', 6)).toMatch(/^[0-9a-z]{6}$/)
  })
})
