// What is longer than the part it stands in is moved within it: by a hand, or by the page itself.
// The page is told of each move at its next frame, as a browser tells it.

import type { DomModule } from './dom'
import type { Page } from './page'

type Any = any
const page_of = (node: Any): Page | null => node.ownerDocument?.defaultView?.__page ?? null

// The part something is moved within, if there is one.
export function scroller_of(page: Page, element: Element): Element | null {
  const look = page.look()
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    if (look.scrolls(at)) return at
  }
  return null
}

// How high all that is in it is, whatever is seen of it.
export function content_height(page: Page, element: Element): number {
  const own = page.window.__layout.box(element)
  if (!page.look().scrolls(element)) return own.height
  const last = element.lastElementChild
  if (last === null) return own.height
  const { y, height } = page.window.__layout.box(last)
  return Math.max(own.height, y + height + element.scrollTop - own.y)
}

export function scrolls_fill_in(dom: DomModule): void {
  const { prototype } = (dom as Any).Element
  const { get, set } = Object.getOwnPropertyDescriptor(prototype, 'scrollTop')!
  Object.defineProperty(prototype, 'scrollTop', {
    configurable: true,
    get,
    set(this: Any, to: number) {
      const page = page_of(this)
      if (page === null || !this.isConnected || this.tagName === 'TEXTAREA') {
        return void set!.call(this, to)
      }
      const most = content_height(page, this) - page.window.__layout.box(this).height
      const at = Math.round(Math.max(0, Math.min(to, most)))
      if (at === get!.call(this)) return
      set!.call(this, at)
      page.window.__layout.scrolled(this)
    },
  })
  prototype.scrollIntoView = function (this: Any, how?: { block?: string }) {
    const page = page_of(this)
    if (page === null || !this.isConnected) return
    page.window.__layout.scrolls += 1
    sight_bring(page, this, how?.block ?? 'start')
  }
}

// Moves something into what is seen of the part it stands in.
export function sight_bring(page: Page, element: Element, block = 'nearest'): void {
  const part = scroller_of(page, element)
  if (part === null) return
  const layout = page.window.__layout
  const [own, around] = [layout.box(element), layout.box(part)]
  const above = own.y - around.y
  const below = own.y + own.height - around.y - around.height
  if (block === 'nearest' && above >= 0 && below <= 0) return
  const by = block === 'center' ? (above + below) / 2
    : block === 'end' || (block === 'nearest' && above >= 0) ? below : above
  part.scrollTop += by
}
