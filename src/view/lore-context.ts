/**
 * 设定工作台的 store 上下文（view 层统一读取入口；契约见 docs/CONTRACTS.md 3.5 / 5.1）。
 *
 * - `provideLoreStore(app, store)` 在 `LoreView.onOpen()` 中、`app.mount()` 之前调用，
 *   把插件级单例 `LoreStore` 注入整个 Vue 应用（所有工作台叶片共享同一个 store）；
 * - `useLoreStore()` 供零 props 容器组件在 `setup()` 中读取 store；未注入时抛出明确错误，
 *   便于在开发/测试中尽早发现挂载路径遗漏；
 * - 注入键使用 `Symbol.for('reverie-lore.store')`，与 LoreShell / NavPane / NavNode / HeaderBar
 *   内部降级注入键一致，保证 `provideLoreStore` 与这些组件的 `inject` 兜底路径也能互通。
 */

import { inject, type App, type InjectionKey } from 'vue'
import type { LoreStore } from '../core/contracts'

/** 键盘与右键菜单共用当前工作台的删除确认和撤销入口。 */
export const DELETE_EMPTY_ROW: InjectionKey<(path: string, uid: string) => void> = Symbol('delete-empty-row')
export const MERGE_ROW: InjectionKey<(path: string, uid: string, offset: number) => void> = Symbol('merge-row')
export const PASTE_LINES: InjectionKey<(path: string, uid: string, text: string, field: HTMLElement) => void> = Symbol('paste-lines')

/** 共享注入键（`LoreStore` 单例）。 */
export const LORE_STORE_KEY: InjectionKey<LoreStore> = Symbol.for(
  'reverie-lore.store'
) as unknown as InjectionKey<LoreStore>

/**
 * 把插件级 `LoreStore` 注入 Vue 应用（必须在 `app.mount()` 之前调用）。
 * 使用应用级 `provide`，因此该应用内所有组件（含 Teleport 浮层）都能 `useLoreStore()`。
 */
export function provideLoreStore(app: App, store: LoreStore): void {
  app.provide(LORE_STORE_KEY, store)
}

/** 读取当前组件的 `LoreStore`；未在 `LoreView` 中调用 `provideLoreStore` 时抛出错误。 */
export function useLoreStore(): LoreStore {
  const store = inject(LORE_STORE_KEY, null)
  if (!store) {
    throw new Error('LoreStore 未注入：请在 LoreView 中 provideLoreStore')
  }
  return store
}
