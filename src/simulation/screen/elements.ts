// What happy-dom's elements have not, or do otherwise than Safari's. Its classes are shared by all
// windows, so this is done once, and each asks the window it is in.

import type { DomModule, PageWindow } from './dom'
import { films_fill_in } from './films'
import type { Layout } from './layout'
import type { Page } from './page'
import { content_height, scrolls_fill_in } from './scrolls'

type Any = any
const window_of = (node: Any): PageWindow | null => node.ownerDocument?.defaultView ?? null
const layout_of = (node: Any): Layout | null => window_of(node)?.__layout ?? null
const page_of = (node: Any): Page | null => window_of(node)?.__page ?? null

export const focusable = 'a[href],button,input,textarea,select,summary,iframe,[tabindex],' +
  '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'

function getters(on: object, all: Record<string, (this: Any) => unknown>): void {
  for (const [name, get] of Object.entries(all)) {
    const set = Object.getOwnPropertyDescriptor(on, name)?.set ?? (() => {})
    Object.defineProperty(on, name, { get, set, configurable: true })
  }
}

export function elements_fill_in(dom: DomModule): void {
  const { Element, HTMLElement, SVGElement, Range } = dom as Any
  const zero = { x: 0, y: 0, width: 0, height: 0 }
  const box = (node: Any) => layout_of(node)?.box(node) ?? zero
  Element.prototype.getBoundingClientRect = function (this: Any) {
    return layout_of(this)?.rect(this) ?? new dom.DOMRect(0, 0, 0, 0)
  }
  Element.prototype.getClientRects = function (this: Any) {
    return [this.getBoundingClientRect()]
  }
  getters(Element.prototype, {
    clientWidth() { return box(this).width },
    clientHeight() { return box(this).height },
    scrollWidth() { return box(this).width },
    scrollHeight() {
      const page = page_of(this)
      return page === null ? 0 : content_height(page, this)
    },
  })
  getters(HTMLElement.prototype, {
    offsetWidth() { return box(this).width },
    offsetHeight() { return box(this).height },
    offsetLeft() { return box(this).x - box(this.offsetParent ?? this).x },
    offsetTop() { return box(this).y - box(this.offsetParent ?? this).y },
    offsetParent() {
      const page = page_of(this)
      if (page === null || !this.isConnected) return null
      return page.look().placed_in(this)
    },
  })
  Range.prototype.getBoundingClientRect = function (this: Any) {
    const { commonAncestorContainer: node } = this
    const element = node.nodeType === 1 ? node : node.parentElement
    return element?.getBoundingClientRect() ?? new dom.DOMRect(0, 0, 0, 0)
  }
  Range.prototype.getClientRects = function (this: Any) {
    return [this.getBoundingClientRect()]
  }
  Object.assign(SVGElement.prototype, {
    getBBox(this: Any) { return this.getBoundingClientRect() },
    getTotalLength: () => 100,
    getPointAtLength: (at: number) => ({ x: at, y: 0 }),
    getScreenCTM: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => ({}) }),
  })
  dialogs_fill_in(dom)
  focus_fill_in(HTMLElement)
  capture_fill_in(Element)
  loads_fill_in(dom)
  films_fill_in(dom)
  scrolls_fill_in(dom)
  files_fill_in(dom)
}

// Pressed, a field for files asks the person which: the system shows them theirs.
function files_fill_in(dom: DomModule): void {
  const { HTMLInputElement } = dom as Any
  const { dispatchEvent } = HTMLInputElement.prototype
  HTMLInputElement.prototype.dispatchEvent = function (this: Any, event: Any) {
    const goes_on = dispatchEvent.call(this, event)
    const page = page_of(this)
    if (event.type === 'click' && this.type === 'file' && goes_on && page) {
      page.files_asked = { field: this, url: page.entry.url, held: this.isConnected }
    }
    return goes_on
  }
}

// A dialog that is opened over the whole page takes the keyboard: what in it can have it first, or
// else itself. Once it is closed, what had the keyboard before has it again.
function dialogs_fill_in(dom: DomModule): void {
  const { HTMLDialogElement, HTMLElement } = dom as Any
  const { showModal, close } = HTMLDialogElement.prototype
  const { focus } = HTMLElement.prototype
  const before = new WeakMap<object, Any>()
  HTMLDialogElement.prototype.showModal = function (this: Any) {
    const was = this.ownerDocument.activeElement
    showModal.call(this)
    before.set(this, was)
    const look = page_of(this)?.look()
    const all = [...this.querySelectorAll(focusable)].filter((one) =>
      !one.matches(':disabled,[tabindex="-1"]') && look?.drawn(one) === true)
    const first = all.find((one) => one.hasAttribute('autofocus')) ?? all[0]
    focus.call(first ?? this)
  }
  HTMLDialogElement.prototype.close = function (this: Any, ...given: unknown[]) {
    const [was, open] = [before.get(this), this.open]
    before.delete(this)
    close.apply(this, given)
    if (open && was?.isConnected === true) was.focus()
  }
}

// Only what can hold the keyboard takes it.
function focus_fill_in(HTMLElement: Any): void {
  const { focus } = HTMLElement.prototype
  HTMLElement.prototype.focus = function (this: Any, ...given: unknown[]) {
    if (this.matches(focusable)) focus.apply(this, given)
  }
}

// The runtime's own says nothing of where it was thrown.
function no_pointer(): DOMException {
  const error = new DOMException('The object can not be found here.', 'NotFoundError')
  const { stack = '' } = new Error()
  Object.defineProperty(error, 'stack', { value: `${error}\n${stack}` })
  return error
}

// A pointer held by an element is let go when it lifts, and the element is told of both.
function capture_fill_in(Element: Any): void {
  const { setPointerCapture, releasePointerCapture } = Element.prototype
  const tell = (element: Any, name: string, pointerId: number) => {
    const window = window_of(element)
    if (window === null || !element.isConnected) return
    page_of(element)?.guarded(() => element.dispatchEvent(
      new window.PointerEvent(name, { bubbles: true, pointerId })))
  }
  Element.prototype.setPointerCapture = function (this: Any, id: number) {
    const page = page_of(this)
    if (page === null || !page.pointers.has(id)) {
      throw no_pointer()
    }
    const held = page.pointers.get(id)
    if (held === this) return
    if (held) held.releasePointerCapture(id)
    setPointerCapture.call(this, id)
    page.pointers.set(id, this)
    tell(this, 'gotpointercapture', id)
  }
  Element.prototype.hasPointerCapture = function (this: Any, id: number) {
    return page_of(this)?.pointers.get(id) === this
  }
  Element.prototype.releasePointerCapture = function (this: Any, id: number) {
    const page = page_of(this)
    if (page === null || !page.pointers.has(id)) {
      throw no_pointer()
    }
    if (page.pointers.get(id) !== this) return
    releasePointerCapture.call(this, id)
    page.pointers.set(id, null)
    tell(this, 'lostpointercapture', id)
  }
}

// Pictures come over the run's network, and say when they are here.
function loads_fill_in(dom: DomModule): void {
  const { HTMLImageElement } = dom as Any
  getters(HTMLImageElement.prototype, {
    complete() { return this.__loaded !== undefined || !this.getAttribute('src') },
    naturalWidth() { return this.__loaded === true ? 64 : 0 },
    naturalHeight() { return this.__loaded === true ? 64 : 0 },
    width() { return box_or(this, 'width') },
    height() { return box_or(this, 'height') },
  })
  HTMLImageElement.prototype.decode = function (this: Any) {
    if (this.complete) return this.__loaded === false ? undecoded() : Promise.resolve()
    return new Promise<void>((done, fail) => {
      this.addEventListener('load', () => done(), { once: true })
      this.addEventListener('error', () => void undecoded().catch(fail), { once: true })
    })
  }
}

const undecoded = () => Promise.reject(new DOMException('Decoding error.', 'EncodingError'))

function box_or(element: Any, name: 'width' | 'height'): number {
  const given = Number(element.getAttribute(name))
  return given > 0 ? given : element.__loaded === true ? 64 : 0
}
