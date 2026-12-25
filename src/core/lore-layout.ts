/**
 * 设定面板矩阵的宽度算法：纯函数、不碰 DOM（移植自桌面端 `src/components/skins/latent/lore/lore-layout.js`）。
 *
 * - 三栏宽度预算：`available = innerWidth - 56`；`extra2 = write ? 16 : 32`；
 *   `budget = available - extra2 - MAIN_MIN`；`other = detail ? (listClosed ? 40 : 240) : map ? (detailClosed ? 40 : 280) : 0`；
 *   `nav = clampWidth('nav', min(navWidth, budget - other))`，list/detail 再减去 nav，结果不小于 40。
 * - 拖拽与键盘调宽：ArrowLeft/Right ±10、Shift ±40，detail 方向取负，Home 由调用方用 `resetWidth` 复位。
 * - 窄档（≤1099）：`{ nav: 40, list: 0, detail: 0, narrow: true }`。
 */

import type { LorePaneKey, LoreViewMode } from './types'

export interface LorePaneSpec {
  min: number
  max: number
  def: number
}

/** 三栏宽度范围与默认值（与设计稿 / 桌面端一致）。 */
export const LORE_PANE: {
  nav: LorePaneSpec
  list: LorePaneSpec
  detail: LorePaneSpec
} = Object.freeze({
  nav: Object.freeze({ min: 180, max: 360, def: 220 }),
  list: Object.freeze({ min: 240, max: 420, def: 300 }),
  detail: Object.freeze({ min: 280, max: 460, def: 348 }),
})

/** 列收起后的细轨宽度（px）。 */
export const RAIL_W = 40
/** 主工作区最小宽度（px）。 */
export const MAIN_MIN = 480

export interface LoreWidthsInput {
  view: LoreViewMode
  innerWidth: number
  navWidth?: number
  listWidth?: number
  detailWidth?: number
  navClosed?: boolean
  listClosed?: boolean
  detailClosed?: boolean
}

function paneOf(size: LorePaneKey): LorePaneSpec {
  // 宽容未知 key（运行时可能来自旧数据 / 外部调用）：回退 nav 规格（与桌面端 `LORE_PANE[size] || LORE_PANE.nav` 一致）。
  return (LORE_PANE as Record<string, LorePaneSpec | undefined>)[size] || LORE_PANE.nav
}

/** 把某列的宽度夹进它的 min/max（非法值退回默认宽度；与桌面端公式逐行一致）。 */
export function clampWidth(size: LorePaneKey, width: number | string | null | undefined): number {
  const pane = paneOf(size)
  const n = Math.round(Number(width))
  if (!Number.isFinite(n)) return pane.def
  return Math.max(pane.min, Math.min(pane.max, n))
}

/**
 * 按视图 / 容器宽度 / 收起态算出三列的实际像素宽（收起 = 40px 细轨）。
 * write 只要 nav；detail 多一个 list；map 多一个 detail —— 与网格模板一致。
 * `innerWidth` 应传视图容器宽度（`LoreShell` 用 ResizeObserver，而非 `window.innerWidth`）。
 */
export function loreWidths(input: LoreWidthsInput): {
  nav: number
  list: number
  detail: number
  narrow: boolean
} {
  const src = (input ?? {}) as Partial<LoreWidthsInput>
  const { view, innerWidth, navWidth, listWidth, detailWidth, navClosed, listClosed, detailClosed } = src
  const v: LoreViewMode = view === 'detail' || view === 'map' ? view : 'write'
  const width = Number(innerWidth) || 1440
  // 窄档（≤1099）：细轨是常驻列、抽屉覆盖在 main 上，二者都不参与列宽预算。
  if (width <= 1099) return { nav: RAIL_W, list: 0, detail: 0, narrow: true }
  const available = width - 56
  const extra2 = v === 'write' ? 16 : 32
  const budget = available - extra2 - MAIN_MIN
  const other = v === 'detail' ? (listClosed ? RAIL_W : 240) : v === 'map' ? (detailClosed ? RAIL_W : 280) : 0
  const nav = navClosed
    ? RAIL_W
    : clampWidth('nav', Math.min(Number(navWidth) || LORE_PANE.nav.def, budget - other))
  const side =
    v === 'detail'
      ? listClosed
        ? RAIL_W
        : clampWidth('list', Math.min(Number(listWidth) || LORE_PANE.list.def, budget - nav))
      : v === 'map'
        ? detailClosed
          ? RAIL_W
          : clampWidth('detail', Math.min(Number(detailWidth) || LORE_PANE.detail.def, budget - nav))
        : 0
  return {
    nav: Math.max(RAIL_W, nav),
    list: v === 'detail' ? Math.max(RAIL_W, side) : 0,
    detail: v === 'map' ? Math.max(RAIL_W, side) : 0,
    narrow: width <= 1099,
  }
}

/** 各列默认宽度（双击分隔条 / Home 复位）。 */
export function resetWidth(size: LorePaneKey): number {
  return paneOf(size).def
}

/**
 * 键盘调宽的步长：ArrowLeft/Right → ±10，Shift ±40，detail 方向取负；
 * Home 由调用方用 `resetWidth` 复位（这里返回 0）。
 */
export function keyboardDelta(size: LorePaneKey, key: string, shift?: boolean): number {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return 0
  const step = shift ? 40 : 10
  const sign = size === 'detail' ? -1 : 1
  return (key === 'ArrowRight' ? step : -step) * sign
}
