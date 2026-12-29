/** Graph state is document-local. Never persist render indices, session UIDs or relation content. */
export type Camera = { yaw: number; pitch: number; k: number; x: number; y: number }
export type GraphMotion = 'still' | 'gentle' | 'active'
type Position = [number, number, number]
type Pose = { cam: Camera; offsets: Record<string, Position>; depth?: number }
// 0 is the document's automatic depth. -1 explicitly follows all descendants.
export const ALL_LEVELS = -1
function validDepth(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= ALL_LEVELS && n <= 100000
}
const flags = ['formal', 'links', 'mentions', 'names', 'details', 'animate', 'terrain'] as const
type Preferences = Partial<Record<(typeof flags)[number], boolean>> & {
  depth: number
  form?: number
  compareGroup?: number
  transparency?: number
  theme?: 'auto' | 'dark' | 'light'
  isolines?: 'interact' | 'still' | 'always'
  graphMotion?: GraphMotion
}
export type OrbitState = Preferences & {
  scope: string
  ancestors?: string[]
  poses: Record<string, Pose>
}
type Runtime = Preferences & {
  branch: number | null
  views: Record<string, Pose>
}
type Identity = { key: string; alias?: string; parent?: number }
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const validKey = (key: string) => /^(?:b|w|x|s|n):.+/.test(key) && key.length <= 2048
const scopeKey = (s: string) => /^g\d{0,6}$/.test(s) || (/^[bl]/.test(s) && validKey(s.slice(1)))

function preferences(v: Record<string, unknown>): Preferences {
  const out: Preferences = { depth: validDepth(v.depth) ? v.depth : 0 }
  for (const flag of flags) if (typeof v[flag] === 'boolean') out[flag] = v[flag]
  for (const [field, max] of [
    ['compareGroup', 1],
    ['transparency', 50],
  ] as const) {
    const n = v[field]
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= max) out[field] = n
  }
  if (typeof v.form === 'number' && [0, 7, 10, 11, 12, 13, 14].includes(v.form)) out.form = v.form
  if (v.theme === 'auto' || v.theme === 'dark' || v.theme === 'light') out.theme = v.theme
  if (v.isolines === 'still' || v.isolines === 'interact' || v.isolines === 'always')
    out.isolines = v.isolines
  if (v.graphMotion === 'still' || v.graphMotion === 'gentle' || v.graphMotion === 'active')
    out.graphMotion = v.graphMotion
  return out
}

export function sanitizeOrbitState(v: unknown): OrbitState | null {
  if (!object(v) || typeof v.scope !== 'string' || !scopeKey(v.scope) || !object(v.poses)) return null
  const poses: OrbitState['poses'] = {}
  for (const [key, p] of Object.entries(v.poses)) {
    if (!scopeKey(key) || !object(p) || !object(p.cam) || !object(p.offsets)) continue
    const { x, y, yaw, pitch, k } = p.cam
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof yaw !== 'number' ||
      typeof pitch !== 'number' ||
      typeof k !== 'number' ||
      k < 0.24 ||
      k > 12 ||
      ![x, y, yaw, pitch, k].every((n) => Number.isFinite(n) && Math.abs(n) < 1e6)
    )
      continue
    const offsets: Pose['offsets'] = {}
    for (const [id, pos] of Object.entries(p.offsets)) {
      if (
        validKey(id) &&
        Array.isArray(pos) &&
        pos.length === 3 &&
        pos.every((n) => Number.isFinite(n) && Math.abs(n) < 1e6)
      )
        offsets[id] = [pos[0], pos[1], pos[2]]
    }
    poses[key] = { cam: { x, y, yaw, pitch, k }, offsets }
    if (validDepth(p.depth)) poses[key].depth = p.depth
  }
  const state: OrbitState = { ...preferences(v), scope: v.scope, poses }
  if (Array.isArray(v.ancestors))
    state.ancestors = v.ancestors.filter((k) => typeof k === 'string' && validKey(k))
  return state
}

export function normalizeOrbitViews(v: unknown): Record<string, OrbitState> {
  const result: Record<string, OrbitState> = {}
  if (object(v))
    for (const [path, value] of Object.entries(v)) {
      const view = sanitizeOrbitState(value)
      if (path.endsWith('.md') && view) result[path] = view
    }
  return result
}

export function viewKey(branch: number | null) {
  return branch == null ? 'g' : 'b' + branch
}

/** Leaving smart mode for a new branch inherits the visible number, not a new estimate. */
export function nextDepth(branch: number | null, saved: Pose | undefined, current: number, smart: number) {
  if (saved?.depth != null && (branch == null || saved.depth !== 0)) return saved.depth
  if (branch == null) return 0
  return current || smart
}

export function saveOrbit(nodes: Identity[], runtime: Runtime): OrbitState {
  const poses: OrbitState['poses'] = {}
  const key = (s: string) => (s === 'g' ? s : 'b' + nodes[Number(s.slice(1))].key)
  for (const [name, p] of Object.entries(runtime.views)) {
    const offsets: Pose['offsets'] = {}
    for (const [i, pos] of Object.entries(p.offsets)) offsets[nodes[+i].key] = [...pos]
    poses[key(name)] = { ...p, cam: { ...p.cam }, offsets }
  }
  const ancestors: string[] = []
  let id = runtime.branch
  while (id != null && id >= 0) {
    const parent: number = nodes[id].parent ?? -1
    if (parent >= 0) ancestors.push(nodes[parent].key)
    id = parent
  }
  return { ...preferences(runtime), scope: key(viewKey(runtime.branch)), ancestors, poses }
}

export function restoreOrbit(
  nodes: Identity[],
  saved: OrbitState | undefined,
  active: number,
  maxDepth: number,
) {
  const ids = new Map<string, number>()
  nodes.forEach((n, i) => {
    if (n.alias) ids.set(n.alias, i)
    ids.set(n.key, i)
  })
  const views: Runtime['views'] = {}
  // In 1.4.0 gN indexed overview cameras by absolute depth and l identified
  // a local neighbourhood. Prefer the active overview and explicit branch poses.
  const previousScope = saved?.scope ?? 'g'
  const oldRoot = previousScope.startsWith('g') ? previousScope : 'g' + saved?.depth
  for (const [name, p] of Object.entries(saved?.poses ?? {})) {
    const root = name.startsWith('g')
    const id = root ? null : ids.get(name.slice(1))
    if (id === undefined) continue
    const resolved = viewKey(id)
    if (root && views.g && name !== 'g' && name !== oldRoot) continue
    if (name.startsWith('l') && views[resolved]) continue
    const offsets: Pose['offsets'] = {}
    for (const [k, pos] of Object.entries(p.offsets)) {
      const index = ids.get(k)
      if (index != null) offsets[index] = [...pos]
    }
    const pose: Pose = { cam: { ...p.cam }, offsets }
    if (p.depth != null) pose.depth = p.depth
    else if (root) pose.depth = saved?.depth ?? 0
    else if (name.startsWith('l')) pose.depth = 1
    views[resolved] = pose
  }
  const original = previousScope.startsWith('g') ? null : ids.get(previousScope.slice(1))
  const branch =
    original === undefined
      ? (saved?.ancestors?.map((k) => ids.get(k)).find((i) => i != null) ?? null)
      : original
  const pose = views[viewKey(branch)]
  const depth = pose?.depth ?? (original === undefined ? 0 : (saved?.depth ?? 0))
  return {
    ...preferences(saved ?? {}),
    depth: branch == null ? Math.min(maxDepth, depth) : depth || 1,
    views,
    center: branch ?? (nodes[active] ? active : 0),
    branch,
  }
}
