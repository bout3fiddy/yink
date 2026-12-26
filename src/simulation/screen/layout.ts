// Where things are on a page. Nothing is drawn in a run and no stylesheet is read, so this gives
// each thing a plain, steady place: what holds the board fills the screen, a thing with a size of
// its own has that size, and words take the room of their letters. What Yink does with exact
// places cannot be judged by this; that it goes on working at any place can.

import { dom_changes, type PageWindow } from './dom'
import type { Page } from './page'

// `shaped` when it is a shape of the board or something in one, which has the shape's place.
type Box = { x: number; y: number; width: number; height: number; shaped?: true }
type Watching = { told: (entries: unknown[], self: unknown) => void; last: Map<Element, string> }

const letter_part = 0.55
const line_part = 1.35
const font_px = 16
const row_px = 44
const in_line = /^(A|B|BUTTON|CODE|EM|I|IMG|KBD|LABEL|SPAN|STRONG|SVG|svg)$/
const full = /^(HTML|BODY|MAIN)$/
const full_classes = /\b(tl-container|tl-canvas|tl-theme__\w+)\b/

const measure_class = /(^|\s)tl-text-measure(\s|$)/
const shape_class = /(^|\s)tl-shape(\s|$)/

const none: Box = { x: 0, y: 0, width: 0, height: 0 }

const px = (value: string | undefined): number | null => {
  const found = /^(-?[\d.]+)px$/.exec(value ?? '')
  return found === null ? null : Number(found[1])
}

const fills = (element: Element, classes: string): boolean =>
  full.test(element.tagName) || full_classes.test(classes) || element.id === 'root'

// How wide and high words are, within a width.
export function words_size(text: string, size_px: number, width_max: number): [number, number] {
  let lines = 0
  let widest = 0
  for (const line of text.split('\n')) {
    const width = line.length * size_px * letter_part
    lines += Math.max(1, Math.ceil(width / Math.max(size_px, width_max)))
    widest = Math.max(widest, Math.min(width, width_max))
  }
  return [widest, lines * size_px * line_part]
}

// Where the board tries how much room words take: as wide as they are, up to a width it gives.
function measured_box(element: HTMLElement): Box {
  const { style } = element
  const inner = element.childElementCount > 0 ? [...element.children] : [element]
  const text = inner.map((one) => one.textContent ?? '').join('\n')
  const [words, lines] = words_size(text.slice(0, 5000), px(style.fontSize) ?? font_px,
    px(style.maxWidth) ?? px(style.width) ?? Infinity)
  return { x: 0, y: 0, width: Math.max(words, px(style.minWidth) ?? 0), height: lines }
}

const alike = (one: Element, other: Element): boolean =>
  one.getAttribute('class') === other.getAttribute('class') &&
  one.getAttribute('aria-label') === other.getAttribute('aria-label') &&
  one.textContent === other.textContent

// How the board is moved and how large it is seen, from the layer that holds its shapes.
export function camera_of(layer: Element | null): { scale: number; left: number; top: number } {
  const camera = /scale\((-?[\d.e-]+)\) translate\((-?[\d.e-]+)px, ?(-?[\d.e-]+)px\)/
    .exec((layer as HTMLElement | null)?.style.transform ?? '')
  const [scale = 1, left = 0, top = 0] = (camera?.slice(1) ?? []).map(Number)
  return { scale, left, top }
}

export class Layout {
  private readonly resizes = new Set<Watching>()
  private readonly sights = new Set<Watching>()
  // Where the hand is, and on what.
  under: { x: number; y: number; element: Element } | null = null
  due = false
  // How often the page moved something into sight.
  scrolls = 0

  constructor(private readonly page: Page) {}

  private get window(): PageWindow {
    return this.page.window
  }

  box(element: Element): Box {
    const known = this.page.as_it_stands('boxes', () => new Map<Element, Box>())
    const box = known.get(element) ?? this.box_find(element)
    known.set(element, box)
    return box
  }

  private box_find(element: Element): Box {
    const { width, height } = this.page.device.size
    const { parentElement } = element
    if (parentElement === null) return element.isConnected ? { x: 0, y: 0, width, height } : none
    const around = this.box(parentElement)
    if (around === none || around.shaped) return around
    // Most have no style of their own, and to ask for one costs.
    const styled = element.getAttribute('style') !== null
    const style = styled ? (element as HTMLElement).style : null
    if (style?.display === 'none' || element.getAttribute('hidden') !== null) return none
    const classes = element.getAttribute('class') ?? ''
    if (fills(element, classes)) return { x: 0, y: 0, width, height }
    if (measure_class.test(classes)) return measured_box(element as HTMLElement)
    if (shape_class.test(classes)) return this.shape_box(element as HTMLElement)
    const text = element.childElementCount === 0 ? element.textContent ?? '' : ''
    const [words, lines] = words_size(text.slice(0, 5000), px(style?.fontSize) ?? font_px,
      Math.min(px(style?.maxWidth) ?? Infinity, around.width))
    // A block is as wide as what it is in, what stands in a line as wide as its words.
    const wide = in_line.test(element.tagName) ? Math.max(row_px, words) : around.width
    const longer = this.page.look().scrolls(parentElement)
    let order = 0
    for (let at = element.previousElementSibling; at !== null && order < 40;) {
      order += 1
      at = at.previousElementSibling
    }
    return {
      x: around.x + (px(style?.left) ?? 0),
      y: around.y - (longer ? parentElement.scrollTop : 0) + (px(style?.top) ??
        (longer ? order * row_px
          : Math.min(Math.max(0, around.height - row_px), order * row_px))),
      width: px(style?.width) ?? Math.min(wide, Math.max(row_px, around.width)),
      height: px(style?.height) ??
        Math.max(row_px / 2, lines, element.childElementCount * row_px / 2),
    }
  }

  // A shape is where the board's own transform puts it, seen through where the board is moved to.
  private shape_box({ style, parentElement }: HTMLElement): Box {
    const { scale, left, top } = camera_of(parentElement)
    const place = /matrix\(([^)]*)\)/.exec(style.transform)?.[1]?.split(',').map(Number)
    const [, , , , x = 0, y = 0] = place ?? []
    return {
      x: (x + left) * scale, y: (y + top) * scale,
      width: (px(style.width) ?? row_px) * scale, height: (px(style.height) ?? row_px) * scale,
      shaped: true,
    }
  }

  rect(element: Element): DOMRect {
    const { x, y, width, height } = this.box(element)
    return new this.window.DOMRect(x, y, width, height) as unknown as DOMRect
  }

  at(x: number, y: number): Element | null {
    const { under, window } = this
    if (under !== null && under.x === x && under.y === y) {
      const { element } = under
      if (element.isConnected) return element
      // What is drawn anew is where it was before.
      const like = [...window.document.querySelectorAll(element.tagName)].find((one) =>
        alike(one as unknown as Element, element))
      if (like !== undefined) return like as unknown as Element
    }
    return (window.document.querySelector('.tl-canvas') ?? window.document.body) as unknown as
      Element | null
  }

  // Observers, told between a frame's work and its picture, of what is not as they last knew it.

  observer(kind: 'resize' | 'sight') {
    const layout = this
    const all = kind === 'resize' ? this.resizes : this.sights
    return class Observer {
      readonly root = null
      readonly rootMargin = '0px'
      readonly thresholds = [0]
      private readonly watching: Watching
      constructor(told: Watching['told']) {
        this.watching = { told, last: new Map() }
      }
      observe(element: Element): void {
        all.add(this.watching)
        if (!this.watching.last.has(element)) this.watching.last.set(element, '')
        layout.changed()
      }
      unobserve(element: Element): void {
        this.watching.last.delete(element)
        if (this.watching.last.size === 0) all.delete(this.watching)
      }
      disconnect(): void {
        this.watching.last.clear()
        all.delete(this.watching)
      }
      takeRecords(): unknown[] {
        return []
      }
      get __watching() { return this.watching }
    }
  }

  changed(): void {
    this.due = true
    this.page.frame_wish()
  }

  // What was moved, of which the page is told at the next frame.
  private readonly moved = new Set<Element>()
  scrolled(element: Element): void {
    this.moved.add(element)
    this.page.changed()
    this.changed()
  }

  scrolls_tell(): void {
    const all = [...this.moved]
    this.moved.clear()
    for (const element of all) {
      const event = new this.window.Event('scroll') as unknown as Event
      this.page.guarded(() => element.dispatchEvent(event))
    }
  }

  // How many things are watched that need no watching, to notice what piles up: those that are
  // gone from the page, and the same one again and again.
  watched(): number {
    const all = [...this.resizes, ...this.sights].flatMap(({ last }) => [...last.keys()])
    const there = all.filter((one) => one.isConnected)
    return all.length - new Set(there).size
  }

  private settled = ''
  settle(): void {
    const { width, height } = this.page.device.size
    const stands = `${dom_changes(this.page.window)} ${width} ${height}`
    if (!this.due && stands === this.settled) return
    this.settled = stands
    this.due = false
    this.tell(this.resizes, (element, box) => {
      const { width, height } = box
      const size = [{ inlineSize: width, blockSize: height }]
      return {
        target: element, contentRect: new this.window.DOMRect(0, 0, width, height),
        borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size,
      }
    })
    this.tell(this.sights, (element, box) => ({
      target: element, isIntersecting: box.width > 0, intersectionRatio: box.width > 0 ? 1 : 0,
      boundingClientRect: this.rect(element), intersectionRect: this.rect(element),
      rootBounds: null, time: this.page.world.clock.elapsed_ms() - this.page.opened_ms,
    }))
  }

  private tell(all: Set<Watching>, entry: (element: Element, box: Box) => unknown): void {
    for (const watching of [...all]) {
      const entries: unknown[] = []
      for (const [element, last] of watching.last) {
        const box = this.box(element)
        const now = `${box.width} ${box.height}`
        if (now === last) continue
        watching.last.set(element, now)
        entries.push(entry(element, box))
      }
      if (entries.length === 0) continue
      this.page.guarded(() => watching.told(entries, watching))
    }
  }
}
