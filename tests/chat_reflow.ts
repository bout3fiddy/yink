import type { Page } from './journey'

// A temporary loss of the footer can clamp scrollTop to zero. Replace it with
// the same node so both the lane and viewport have their original final sizes.
// Force layout while absent, then yield to the browser's real scroll event.
export function chat_reflow(page: Page) {
  return page.locator('.chat__scroll').evaluate(async (thread) => {
    const parent = thread.parentElement!
    const foot = parent.querySelector(':scope > .chat__foot')!
    const next = foot.nextSibling
    foot.remove()
    void thread.getBoundingClientRect()
    parent.insertBefore(foot, next)
    await new Promise<void>((done) => requestAnimationFrame(() => done()))
    return thread.scrollHeight - thread.clientHeight - thread.scrollTop
  })
}
