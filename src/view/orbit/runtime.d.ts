import type { OrbitGraph, OrbitNode } from '../../core/orbit'
import type { OrbitState } from '../../core/orbit-state'
import type { RelationPatch } from '../../core/types'

export interface OrbitHost {
  saved?: OrbitState
  active: number
  intro: boolean
  save(state: OrbitState): void
  select(node: OrbitNode): void
  open(node: OrbitNode): void
  add(node: OrbitNode): void
  commit(id: string, patch?: RelationPatch): Promise<boolean>
  history(back: boolean): Promise<void>
  historyState(): { canUndo: boolean; canRedo: boolean }
  blocked(): boolean
}

export interface OrbitController {
  refreshHistory(): void
  reveal(id: number): void
  dispose(): void
}

export function mountOrbit(root: HTMLElement, graph: OrbitGraph, host: OrbitHost): OrbitController
