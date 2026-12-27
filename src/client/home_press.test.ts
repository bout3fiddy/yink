import { expect, test } from 'bun:test'
import { home_press_give, home_press_hold } from './home_press'

class MockElement {
  isConnected: boolean | undefined = undefined
  constructor(
    private readonly on_click: () => void,
    private readonly rect: {
      left: number
      top: number
      width: number
      height: number
    } | null = null,
  ) {}

  click(): void {
    this.on_click()
  }

  getBoundingClientRect() {
    return this.rect ?? { left: 0, top: 0, width: 0, height: 0 }
  }
}

function with_dom(
  run: (env: {
    page: EventTarget
    doc: {
      activeElement: unknown
      body: unknown
      documentElement: unknown
      elementFromPoint: (x: number, y: number) => unknown
    }
  }) => void,
  element_from_point: (x: number, y: number) => unknown,
): void {
  const page = new EventTarget()
  const doc = {
    activeElement: null as unknown,
    body: new MockElement(() => {}),
    documentElement: new MockElement(() => {}),
    elementFromPoint: element_from_point,
  }
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
  }
  Object.assign(globalThis, { window: page, document: doc, HTMLElement: MockElement })
  try {
    run({ page, doc })
  } finally {
    home_press_give()
    Object.assign(globalThis, previous)
  }
}

test('keyboard activation on replaced snapshot markup replays at the focused control box', () => {
  let stale_clicks = 0
  let live_clicks = 0
  let decoy_clicks = 0
  const stale = new MockElement(() => { stale_clicks += 1 }, {
    left: 100,
    top: 200,
    width: 80,
    height: 40,
  })
  stale.isConnected = true
  const live = new MockElement(() => { live_clicks += 1 })
  const decoy = new MockElement(() => { decoy_clicks += 1 })
  const points: [number, number][] = []

  with_dom(
    ({ page, doc }) => {
      doc.activeElement = stale
      home_press_hold()
      const press = new Event('click', { bubbles: true, cancelable: true })
      Object.assign(press, { clientX: 0, clientY: 0, detail: 0 })
      page.dispatchEvent(press)
      // React mounts and replaces the snapshot DOM node before home_press_give runs.
      stale.isConnected = false
      home_press_give()
    },
    (x, y) => {
      points.push([x, y])
      return x === 140 && y === 220 ? live : decoy
    },
  )

  expect(points).toEqual([[140, 220]])
  expect([stale_clicks, live_clicks, decoy_clicks]).toEqual([0, 1, 0])
})

test('connected keyboard activation clicks directly and unfocused clicks do nothing', () => {
  let opened = 0
  let wrong = 0
  const focused = new MockElement(() => { opened += 1 })
  focused.isConnected = true
  const decoy = new MockElement(() => { wrong += 1 })

  with_dom(
    ({ page, doc }) => {
      doc.activeElement = focused
      home_press_hold()
      const press = new Event('click', { bubbles: true, cancelable: true })
      Object.assign(press, { clientX: 0, clientY: 0, detail: 0 })
      page.dispatchEvent(press)
      home_press_give()

      // No focused control at (0, 0) must not click whatever sits at the viewport origin.
      doc.activeElement = doc.body
      home_press_hold()
      const body_press = new Event('click', { bubbles: true, cancelable: true })
      Object.assign(body_press, { clientX: 0, clientY: 0, detail: 0 })
      page.dispatchEvent(body_press)
      home_press_give()
    },
    () => decoy,
  )

  expect([opened, wrong]).toEqual([1, 0])
})

test('pointer clicks continue to replay at their viewport coordinates', () => {
  let clicked = 0
  const hit = new MockElement(() => { clicked += 1 })
  const points: [number, number][] = []

  with_dom(
    ({ page }) => {
      home_press_hold()
      const press = new Event('click', { bubbles: true, cancelable: true })
      Object.assign(press, { clientX: 64, clientY: 92, detail: 1 })
      page.dispatchEvent(press)
      home_press_give()
    },
    (x, y) => {
      points.push([x, y])
      return hit
    },
  )

  expect(points).toEqual([[64, 92]])
  expect(clicked).toBe(1)
})

test('a touch tap on cached Home with no click activates the live control once', () => {
  const page = new EventTarget() as EventTarget & {
    setTimeout: (fn: () => void, ms?: number) => number
    clearTimeout: (id: number) => void
  }
  let now = 0
  let next_id = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  page.setTimeout = (fn, ms = 0) => {
    const id = next_id++
    timers.set(id, { at: now + ms, fn })
    return id
  }
  page.clearTimeout = (id) => {
    timers.delete(id)
  }
  let clicks = 0
  const live = new MockElement(() => {
    clicks += 1
  })
  const doc = {
    activeElement: null as unknown,
    body: new MockElement(() => {}),
    documentElement: new MockElement(() => {}),
    elementFromPoint: () => live,
  }
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
  }
  Object.assign(globalThis, { window: page, document: doc, HTMLElement: MockElement })
  const pointer = (type: string, fields: Record<string, unknown>) => {
    const event = new Event(type)
    for (const [key, value] of Object.entries(fields)) {
      Object.defineProperty(event, key, { value })
    }
    page.dispatchEvent(event)
  }
  try {
    home_press_hold()
    pointer('pointerdown', {
      pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0,
      clientX: 40, clientY: 60, timeStamp: 100, target: live,
    })
    pointer('pointerup', {
      pointerId: 7, clientX: 40, clientY: 60, timeStamp: 120, target: live,
    })
    home_press_give()
    now += 600
    for (const [id, one] of [...timers]) {
      if (one.at > now) continue
      timers.delete(id)
      one.fn()
    }
    expect(clicks).toBe(1)
  } finally {
    home_press_give()
    Object.assign(globalThis, previous)
  }
})
