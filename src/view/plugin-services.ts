/**
 * 入口与视图共用的插件服务（非 Vue 组件，可由 main.ts / LoreView.ts 导入）。
 *
 * 1. `provideLoreStoreCompat`：把插件级单例 `LoreStore` 注入某个 Vue 应用实例。
 *    契约（docs/CONTRACTS.md 3.5）约定 `src/view/lore-context.ts` 导出
 *    `provideLoreStore(app, store)`（内部用共享 `InjectionKey` `LORE_STORE_KEY`）。
 *    为避免在该文件尚未交付时阻塞入口/构建，这里用 `import.meta.glob` 延迟发现
 *    `./lore-context.ts`：存在则调用其 `provideLoreStore`（组件的 `useLoreStore()` 可正常 inject）；
 *    不存在则降级为不注入并返回 false（阶段 0 骨架 LoreShell 不读取 store）。
 *    视图工程师交付 lore-context.ts 后无需改动本文件，构建时会自动编入并生效。
 * 2. `NewSettingDocumentModal`：命令「新建设定集」的标题输入弹窗（Obsidian Modal）。
 */

import { Modal, Setting, type App } from 'obsidian'
import type { App as VueApplication } from 'vue'
import type { LoreStore } from '../core/contracts'

/** 与 src/view/lore-context.ts 的契约导出形状对齐（仅在运行时按鸭子类型调用）。 */
type ProvideLoreStoreFn = (app: VueApplication, store: LoreStore) => void

/**
 * 构建期 glob 探测 `src/view/lore-context.ts`。
 * - 文件存在：返回 `{ './lore-context.ts': () => import('./lore-context.ts') }`；
 * - 文件缺失：返回 `{}`（Vite 对无匹配的 glob 不报错），此时降级为不注入。
 */
const loreContextModules = import.meta.glob('./lore-context.ts')

/**
 * 把 store 注入 Vue 应用（需在 `app.mount()` 之前调用）。
 * @returns 是否成功完成注入（false = lore-context.ts 尚未交付或未导出 provideLoreStore）
 */
export async function provideLoreStoreCompat(
  app: VueApplication,
  store: LoreStore
): Promise<boolean> {
  const loader = loreContextModules['./lore-context.ts']
  if (!loader) return false
  try {
    const mod = (await loader()) as { provideLoreStore?: ProvideLoreStoreFn }
    if (typeof mod.provideLoreStore !== 'function') {
      console.warn(
        '[reverie-lore] src/view/lore-context.ts 未导出 provideLoreStore(app, store)，已跳过 store 注入'
      )
      return false
    }
    mod.provideLoreStore(app, store)
    return true
  } catch (error) {
    console.error('[reverie-lore] 加载 src/view/lore-context.ts 失败，已跳过 store 注入', error)
    return false
  }
}

/**
 * 「新建设定集」弹窗：输入标题后把标题交给回调（由 main.ts 调 `store.createDocument(title)`）。
 * 空标题会交给 `sanitizeDocumentTitle` 回落为「未命名设定集」（与 store 行为一致）。
 */
export class NewSettingDocumentModal extends Modal {
  private readonly onSubmit: (title: string) => void | Promise<void>
  private value = ''
  private submitting = false

  constructor(app: App, onSubmit: (title: string) => void | Promise<void>) {
    super(app)
    this.onSubmit = onSubmit
  }

  onOpen(): void {
    const { contentEl, titleEl } = this
    titleEl.setText('新建设定集')
    contentEl.empty()
    contentEl.createEl('p', {
      cls: 'setting-item-description',
      text: '输入设定集标题：将在设定文件夹中新建同名 Markdown 笔记（内容为 `# 标题`）；重名时自动追加序号。',
    })

    let inputEl: HTMLInputElement | null = null
    new Setting(contentEl)
      .setName('设定集标题')
      .addText((text) => {
        inputEl = text.inputEl
        text
          .setPlaceholder('例如：新的世界观')
          .setValue(this.value)
          .onChange((value) => {
            this.value = value
          })
        text.inputEl.addEventListener('keydown', (event: KeyboardEvent) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          void this.submit()
        })
      })

    new Setting(contentEl)
      .addButton((button) => button.setButtonText('取消').onClick(() => this.close()))
      .addButton((button) =>
        button
          .setButtonText('创建')
          .setCta()
          .onClick(() => {
            void this.submit()
          })
      )

    window.setTimeout(() => inputEl?.focus(), 0)
  }

  onClose(): void {
    this.contentEl.empty()
    this.value = ''
    this.submitting = false
  }

  private async submit(): Promise<void> {
    if (this.submitting) return
    this.submitting = true
    const title = this.value.trim()
    this.close()
    try {
      await this.onSubmit(title)
    } catch (error) {
      console.error('[reverie-lore] 新建设定集失败', error)
    } finally {
      this.submitting = false
    }
  }
}
