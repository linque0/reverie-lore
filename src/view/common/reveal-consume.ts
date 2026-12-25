/**
 * 跨视图 reveal 请求的「已消费」记录（view 层内部工具，无 store 状态字段改动）。
 *
 * 背景：`store.selectNode(..., { switchView:'write', reveal:true })` / `openLocation({ view:'write', ... })` /
 * `goBack` 等会在同一个同步调用栈里先改 `state.view`、再递增 `state.revealTick`。
 * LoreShell 按 `:key="view"` 重新挂载新面板，新面板的 `watch(revealTick)`（未加 immediate）不会触发，
 * 导致跨视图的「在条目中定位 / 查看导图 / Peek 进入目标 / 历史返回」丢失滚动/闪烁/聚焦。
 *
 * 本模块用 WeakMap 按 store 记录最近一次已处理的 `revealTick`：
 * - 面板在 `onMounted` 时若发现 `revealTick !== 已消费值`，即视为存在未消费的 reveal 请求并主动定位；
 * - 面板正常 `watch(revealTick)` 触发时也标记已消费；
 * - 普通视图切换（tick 未变）不会重复触发定位，仍由各面板恢复各自的滚动/视口记忆。
 */

import type { LoreStore } from '../../core/contracts'

const consumedTicks = new WeakMap<LoreStore, number>()

/** 是否有一个尚未被任何大纲/导图面板消费的 reveal 请求。 */
export function isRevealPending(store: LoreStore): boolean {
  return store.state.revealTick !== (consumedTicks.get(store) ?? 0)
}

/** 标记当前 `revealTick` 已被消费（缺省取 store 当前值）。 */
export function markRevealConsumed(store: LoreStore, tick: number = store.state.revealTick): void {
  consumedTicks.set(store, tick)
}
