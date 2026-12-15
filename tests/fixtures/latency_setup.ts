// The two desktop windows receive the same turn. Report each one's socket
// and first message against the phone's clock, without recording addresses.
import type { Page } from '@playwright/test'
import { frame_gap_probe, sync_probe } from './latency_probe'

export async function desktop_install(page: Page) {
  await page.evaluate(() => { window.boardLatency = {} })
  await page.evaluate(sync_probe)
  await page.evaluate(frame_gap_probe)
}

export function desktop_start(session: string) {
  const state = window.boardLatency
  state.frame_gap_ms = 0
  state.visit = {
    start: performance.now(), session, connections: 0, live_bytes: 0, board_bytes: 0,
    before_gap_ms: 0, after_gap_ms: 0,
  }
}

export function desktop_sample(tap: number) {
  const { visit, frame_gap_ms } = window.boardLatency
  if (visit?.sync_ms === undefined || visit.message_ms === undefined) {
    throw Error('A following window missed the sync opening')
  }
  const start = performance.timeOrigin + visit.start - tap
  return {
    sync: Math.round(start + visit.sync_ms),
    message: Math.round(start + visit.message_ms),
    gap: frame_gap_ms,
  }
}

// The first nine pages carry long field reports. Only the newest page
// holds short labels. Stop at its first label so later idle exports are free.
export function archive_labels() {
  const count = { hidden: 0, shown: 0 }
  const rect = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function () {
    if (!count.shown && this.classList.contains('tl-text-measure')) {
      const words = this.textContent ?? ''
      if (words.startsWith('Field day ')) count.hidden++
      if (words.startsWith('Field notes 1080')) count.shown++
    }
    return rect.call(this)
  }
  return () => {
    Element.prototype.getBoundingClientRect = rect
    return count
  }
}
