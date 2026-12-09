export const POPOVER_SCROLL_COOLDOWN_MS = 240

export interface RectLike {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

export interface PinnedScrollCheckInput {
  anchorRect: RectLike
  startTop: number
  startLeft: number
  viewportWidth: number
  viewportHeight: number
}

export function isHoverSuppressedByScroll(lastScrollAt: number, now: number): boolean {
  return lastScrollAt > 0 && now - lastScrollAt < POPOVER_SCROLL_COOLDOWN_MS
}

export function shouldClosePinnedPopoverOnScroll({
  anchorRect,
  startTop,
  startLeft,
  viewportWidth,
  viewportHeight,
}: PinnedScrollCheckInput): boolean {
  const maxDrift = Math.min(180, Math.max(110, viewportHeight * 0.22))
  const drift = Math.hypot(anchorRect.top - startTop, anchorRect.left - startLeft)
  if (drift > maxDrift) return true

  if (anchorRect.bottom < 64 || anchorRect.top > viewportHeight - 48) return true
  if (anchorRect.right < 24 || anchorRect.left > viewportWidth - 24) return true

  if (anchorRect.height > 0) {
    const visibleTop = Math.max(0, anchorRect.top)
    const visibleBottom = Math.min(viewportHeight, anchorRect.bottom)
    const visibleHeight = Math.max(0, visibleBottom - visibleTop)
    if (visibleHeight / anchorRect.height < 0.35) return true
  }

  return false
}
