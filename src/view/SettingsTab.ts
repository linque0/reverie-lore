/**
 * 设置页（阶段 0 骨架）：读写 settings.ts 的字段，保存到 data.json 的 settings 字段。
 * store 接入后，更改设置应改调 `store.updateSettings(patch)` 以触发重扫设定文件夹。
 */

import { App, PluginSettingTab, Setting } from 'obsidian'
import type ReverieLorePlugin from '../main'
import { normalizeSettings, type LoreSettings } from '../settings'

export class LoreSettingTab extends PluginSettingTab {
  private readonly plugin: ReverieLorePlugin

  constructor(app: App, plugin: ReverieLorePlugin) {
    super(app, plugin)
    this.plugin = plugin
  }

  display(): void {
    const { containerEl } = this
    containerEl.empty()
    containerEl.createEl('h2', { text: '空想书典 · 设定' })
    containerEl.createEl('p', {
      text: '设定数据以 Markdown 笔记为真源；标签、权重、关系与界面状态保存在插件 data.json 中。',
      cls: 'setting-item-description',
    })

    new Setting(containerEl)
      .setName('设定文件夹')
      .setDesc('仓库内放置设定笔记的文件夹（相对仓库根，默认「设定」）。修改后需重新载入设定。')
      .addText((text) =>
        text
          .setPlaceholder('设定')
          .setValue(this.plugin.settings.settingsFolder)
          .onChange(async (value) => {
            await this.commit({ settingsFolder: value })
          })
      )

    new Setting(containerEl)
      .setName('附件文件夹')
      .setDesc(
        '图片附件的写入目录（相对仓库根）。留空 = 跟随 Obsidian 的附件配置；若库未配置，则兜底为「设定文件夹/附件」。'
      )
      .addText((text) =>
        text
          .setPlaceholder('留空跟随 Obsidian')
          .setValue(this.plugin.settings.attachmentFolder)
          .onChange(async (value) => {
            await this.commit({ attachmentFolder: value })
          })
      )

    new Setting(containerEl)
      .setName('备份文件夹')
      .setDesc('首次写入某篇笔记前，原文快照保存在插件数据目录下的该子目录（默认 backups）。')
      .addText((text) =>
        text
          .setPlaceholder('backups')
          .setValue(this.plugin.settings.backupFolder)
          .onChange(async (value) => {
            await this.commit({ backupFolder: value })
          })
      )

    new Setting(containerEl)
      .setName('首次写入前自动备份')
      .setDesc('关闭后首次写回不再生成原文快照；建议保持开启。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.backupEnabled).onChange(async (value) => {
          await this.commit({ backupEnabled: value })
        })
      )

    new Setting(containerEl)
      .setName('Tab 缩进列宽')
      .setDesc('解析列表缩进时 Tab 停靠的列宽（1-8，默认 4；真实笔记「浮世地域集.md」按 4 列解析）。')
      .addText((text) => {
        text.inputEl.type = 'number'
        text.inputEl.min = '1'
        text.inputEl.max = '8'
        return text.setValue(String(this.plugin.settings.tabSize)).onChange(async (value) => {
          await this.commit({ tabSize: Number(value) })
        })
      })

    new Setting(containerEl)
      .setName('保留空列表项')
      .setDesc('开启后空列表项（`- `）保留为空节点，保证笔记无损往返。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.keepEmptyItems).onChange(async (value) => {
          await this.commit({ keepEmptyItems: value })
        })
      )

    new Setting(containerEl)
      .setName('默认视图')
      .setDesc('工作台首次打开时显示的视图。')
      .addDropdown((dropdown) =>
        dropdown
          .addOption('write', '节点大纲')
          .addOption('detail', '阅读视图')
          .addOption('map', '视觉导图')
          .setValue(this.plugin.settings.defaultView)
          .onChange(async (value) => {
            await this.commit({ defaultView: value as LoreSettings['defaultView'] })
          })
      )

    new Setting(containerEl)
      .setName('写回防抖（毫秒）')
      .setDesc('编辑停止后等待多久写回 Markdown（100-5000，默认 350）。')
      .addText((text) => {
        text.inputEl.type = 'number'
        text.inputEl.min = '100'
        text.inputEl.max = '5000'
        return text.setValue(String(this.plugin.settings.autosaveDelay)).onChange(async (value) => {
          await this.commit({ autosaveDelay: Number(value) })
        })
      })
  }

  private async commit(patch: Partial<LoreSettings>): Promise<void> {
    this.plugin.settings = normalizeSettings({ ...this.plugin.settings, ...patch })
    await this.plugin.saveSettings()
  }
}
