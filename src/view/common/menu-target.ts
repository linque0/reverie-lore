/** 只保留同一编辑器中实际点中的选区。多行选区不能用包围盒判断。 */
export function insideSelection(range: Range, field: HTMLElement, x: number, y: number) {
  return !range.collapsed && field.contains(range.commonAncestorContainer) &&
    Array.from(range.getClientRects()).some(rect =>
      rect.width > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)
}

export function menuLinkAt(event: MouseEvent) {
  const span = (event.target as Element | null)?.closest<HTMLElement>('span.rl-link[data-rl-link]')
  const raw = span?.dataset.md
  const field = span?.closest('.rl-row__text, .rl-row__image, .rl-tm-content')
  if (!span || !raw || !field) return
  const links = Array.from(field.querySelectorAll<HTMLElement>('span.rl-link[data-rl-link]'))
  const occurrence = links.filter(item => item.dataset.md === raw).indexOf(span)
  return occurrence < 0 ? undefined : { raw, occurrence }
}

export interface MenuItem {
  id: string
  label: string
  icon: string
  hint?: string
  separator?: boolean
  children?: MenuItem[]
  colors?: MenuItem[]
  color?: string
  run?: () => unknown
}
