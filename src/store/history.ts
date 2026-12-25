/**
 * 撤销 / 重做历史原语（按文档维护）。
 *
 * 契约（docs/CONTRACTS.md 1.8 / 2.3 `src/core/history.ts`）：
 * - `checkpointLore` 在**变更前**压入当前快照；每篇文档独立 `{ past, future, group, at }`；
 * - `past` 上限 `limit`（默认 60，即 `settings.historyLimit`）；
 * - 文本输入：`group = 'text:' + docPath + ':' + uid`，距上次 `at` ≤ 1200ms 且 group 相同则不重复压栈（合并）；
 * - 结构操作 / 元数据 / 关系：`group = null`，每步独立成组；
 * - `stepLoreHistory` 弹出 `past`（undo）或 `future`（redo），把 `current` 压入另一侧，返回要恢复的快照；`group` 清空。
 *
 * 说明：契约把同名纯函数列在 `src/core/history.ts`（algorithms owner）；本任务的文件所有权将历史划归
 * `src/store/history.ts`，因此在此实现等价原语（签名、语义与契约一致）供 `lore-store.ts` 使用。
 */

import { HISTORY_LIMIT, HISTORY_TEXT_GROUP_MS } from '../core/constants'
import type { LoreHistorySnapshot, LoreHistoryState } from '../core/types'

/** 创建一篇文档的空历史状态。 */
export function createLoreHistory(): LoreHistoryState {
  return { past: [], future: [], group: null, at: 0 }
}

/** 深拷贝任意可序列化值（优先 structuredClone；遇到 Vue 响应式 Proxy 等不可克隆对象时回退 JSON）。 */
function deepClone<T>(value: T): T {
  try {
    return structuredClone(value)
  } catch {
    return JSON.parse(JSON.stringify(value)) as T
  }
}

/** 深拷贝历史快照，避免快照与内存树共享引用。 */
export function cloneHistorySnapshot(snapshot: LoreHistorySnapshot): LoreHistorySnapshot {
  return {
    nodes: deepClone(snapshot.nodes),
    meta: {
      nodes: deepClone(snapshot.meta.nodes),
      relations: deepClone(snapshot.meta.relations),
    },
    activeUid: snapshot.activeUid,
    selectedUids: [...snapshot.selectedUids],
    ...(snapshot.label !== undefined ? { label: snapshot.label } : {}),
  }
}

export interface CheckpointLoreOptions {
  /** 合并组；null/缺省 = 独立成步（结构操作、元数据、关系）。 */
  group?: string | null
  /** 当前时间戳（毫秒）；默认 `Date.now()`。 */
  at?: number
  /** `past` 上限；默认 60。 */
  limit?: number
  /** 文本输入合并窗口（毫秒）；默认 1200。 */
  textGroupMs?: number
}

/**
 * 在**变更前**压入当前快照。
 * 若 `group` 为空（独立成步），或 group 变化，或距上次超过 textGroupMs，或 past 为空 → push；
 * 否则视为同一输入组内合并，不重复压栈。每次调用都清空 future 并更新 group/at。
 */
export function checkpointLore(
  history: LoreHistoryState,
  snapshotBefore: LoreHistorySnapshot,
  options?: CheckpointLoreOptions
): void {
  const group = options?.group ?? null
  const at = options?.at ?? Date.now()
  const limit = Math.max(1, Math.floor(options?.limit ?? HISTORY_LIMIT))
  const textGroupMs = options?.textGroupMs ?? HISTORY_TEXT_GROUP_MS

  const shouldPush =
    group === null ||
    group !== history.group ||
    at - history.at > textGroupMs ||
    history.past.length === 0

  if (shouldPush) {
    history.past.push(cloneHistorySnapshot(snapshotBefore))
    if (history.past.length > limit) {
      history.past.splice(0, history.past.length - limit)
    }
  }
  history.group = group
  history.at = at
  history.future = []
}

/**
 * 撤销 / 重做一步：`undo` 从 past 弹出并把 current 压入 future；`redo` 对称。
 * 返回要恢复的快照（调用方负责应用）；空栈返回 null。`group` 清空。
 */
export function stepLoreHistory(
  history: LoreHistoryState,
  current: LoreHistorySnapshot,
  direction: 'undo' | 'redo'
): LoreHistorySnapshot | null {
  history.group = null
  if (direction === 'undo') {
    const snapshot = history.past.pop()
    if (!snapshot) return null
    history.future.push(cloneHistorySnapshot(current))
    return snapshot
  }
  const snapshot = history.future.pop()
  if (!snapshot) return null
  history.past.push(cloneHistorySnapshot(current))
  if (history.past.length > HISTORY_LIMIT) {
    history.past.splice(0, history.past.length - HISTORY_LIMIT)
  }
  return snapshot
}

export function canUndo(history: LoreHistoryState): boolean {
  return history.past.length > 0
}

export function canRedo(history: LoreHistoryState): boolean {
  return history.future.length > 0
}
