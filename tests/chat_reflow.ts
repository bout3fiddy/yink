import type { Page } from './journey'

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
