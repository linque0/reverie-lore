export function revealOutlineRow(container: HTMLElement, row: HTMLElement, dragging: () => boolean) {
  let revealFrame = 0
  // 虚拟列表中的远处行暂用估算高度。长距离平滑滚动会逐段改变这些高度，
  // 因此只滚动当前大纲，跳到目标附近后再按实际行高校正。
  const align = (frame: number) => {
    revealFrame = 0
    if (!row.isConnected || dragging()) return
    const bounds = container.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    const top = rect.top - bounds.top
    const height = container.clientHeight
    const offset = top - Math.max(0, (height - rect.height) / 2)
    const visible = top >= 0 && rect.bottom <= bounds.bottom
    if (frame === 0 && visible) return
    if (frame === 0 && Math.abs(offset) <= height) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      container.scrollBy({ top: offset, behavior: reduce ? 'instant' : 'smooth' })
      return
    }
    if (!visible && Math.abs(offset) >= 1) container.scrollBy({ top: offset, behavior: 'instant' })
    // Chromium 可能在第二帧后才替换占位高度，即使首帧已经可见也要复核。
    if (frame < 5) revealFrame = requestAnimationFrame(() => align(frame + 1))
  }
  align(0)
  return () => {
    if (revealFrame) cancelAnimationFrame(revealFrame)
  }
}
