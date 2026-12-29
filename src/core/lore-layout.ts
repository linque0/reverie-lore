/**
 * 设定面板矩阵的宽度算法：纯函数、不碰 DOM（移植自桌面端 `src/components/skins/latent/lore/lore-layout.js`）。
 *
 * - 两视图列宽预算：`available = innerWidth - 56`；`extra2 = write ? 1 : 2`；
 *   `budget = available - extra2 - MAIN_MIN`；`other = map ? (detailClosed ? 40 : 280) : 0`；
 *   `nav = clampWidth('nav', min(navWidth, budget - other))`，导图右侧摘要列再减去 nav，结果不小于 40。
 * - 拖拽与键盘调宽：ArrowLeft/Right ±10、Shift ±40，detail 方向取负，Home 由调用方用 `resetWidth` 复位。
 * - 窄档（≤1099）：`{ nav: 40, detail: 0, narrow: true }`。
 */

import type { LorePaneKey, LoreViewMode } from './types'

export interface LorePaneSpec {
  min: number
  max: number
  def: number
}

/** 两栏宽度范围与默认值（与设计稿 / 桌面端一致）。 */
export const LORE_PANE: {
  nav: LorePaneSpec
  detail: LorePaneSpec
} = Object.freeze({
  nav: Object.freeze({ min: 180, max: 360, def: 220 }),
  detail: Object.freeze({ min: 280, max: 460, def: 348 }),
})

/** 列收起后的细轨宽度（px）。 */
export const RAIL_W = 40
/** 主工作区最小宽度（px）。 */
export const MAIN_MIN = 480
/** 仅可见分隔线占据列宽，拖拽热区覆盖相邻内边距。 */
export const DIVIDER_W = 1

export interface LoreWidthsInput {
  view: LoreViewMode
  innerWidth: number
  navWidth?: number
  detailWidth?: number
  navClosed?: boolean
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
 * 按视图 / 容器宽度 / 收起态算出各列的实际像素宽（收起 = 40px 细轨）。
 * write 只要 nav；map 多一个右侧摘要列 detail —— 与网格模板一致。
 * `innerWidth` 应传视图容器宽度（`LoreShell` 用 ResizeObserver，而非 `window.innerWidth`）。
 */
export function loreWidths(input: LoreWidthsInput): {
  nav: number
  detail: number
  narrow: boolean
} {
  const src = (input ?? {}) as Partial<LoreWidthsInput>
  const { view, innerWidth, navWidth, detailWidth, navClosed, detailClosed } = src
  const v: LoreViewMode = view === 'map' ? 'map' : 'write'
  const width = Number(innerWidth) || 1440
  // 窄档（≤1099）：细轨是常驻列、抽屉覆盖在 main 上，二者都不参与列宽预算。
  if (width <= 1099) return { nav: RAIL_W, detail: 0, narrow: true }
  const available = width - 56
  const extra2 = (v === 'write' ? 1 : 2) * DIVIDER_W
  const budget = available - extra2 - MAIN_MIN
  const other = v === 'map' ? (detailClosed ? RAIL_W : 280) : 0
  const nav = navClosed
    ? RAIL_W
    : clampWidth('nav', Math.min(Number(navWidth) || LORE_PANE.nav.def, budget - other))
  const side =
    v === 'map'
      ? detailClosed
        ? RAIL_W
        : clampWidth('detail', Math.min(Number(detailWidth) || LORE_PANE.detail.def, budget - nav))
      : 0
  return {
    nav: Math.max(RAIL_W, nav),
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

/** 主编辑区和引用栏各保留最小宽度。空间不足时引用栏停靠在下方，避免遮挡工具栏。 */
export function referenceColumnLimit(width: number, nav: number): number {
  const available = width - MAIN_MIN - DIVIDER_W - (nav > 0 ? nav + DIVIDER_W : 0)
  return available < LORE_PANE.detail.min ? 0 : Math.min(available, LORE_PANE.detail.max)
}

/** 只为实际覆盖当前分屏底边的 Obsidian 浮动状态栏留白。 */
type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>
export function statusBarInset(view: Bounds, bar?: Bounds): number {
  if (!bar || bar.right <= bar.left || bar.bottom <= bar.top || bar.left >= view.right || bar.right <= view.left || bar.bottom < view.bottom - 1 ||
    bar.top <= view.top || bar.top >= view.bottom) return 0
  return Math.ceil(view.bottom - bar.top)
}

/** 仅在宿主确实覆盖主栏时让出横向空间。主栏可能右接引用列，也可能处在分屏中。 */
export function footerLayout(view: Bounds, main: Pick<Bounds, 'left' | 'right'>,
  bar?: Bounds, profile?: Bounds, focused = false) {
  const inset = statusBarInset(view, bar)
  const blocked = inset && bar && bar.left < main.right ? Math.ceil(main.right - bar.left) : 0
  const available = main.right - main.left - blocked
  // 留足条目计数、保存状态和内边距。状态栏横跨窄分屏时才整行避让。
  const below = blocked && (focused || available < 220) ? inset : 0
  const profileHeight = profile && profile.right > profile.left && profile.right <= view.left + 1 &&
    Math.abs(profile.bottom - view.bottom) <= 1 && profile.top > view.top
    ? Math.max(0, view.bottom - profile.top) : 0
  return {
    height: Math.max(profileHeight, below || !blocked ? 0 : inset),
    below,
    end: below ? 0 : blocked,
    detailBottom: below || main.right >= view.right ? 0 : inset,
    compact: !below && available < 340,
  }
}
