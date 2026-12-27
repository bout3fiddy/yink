import { expect, test } from 'bun:test'
import { button_taps } from './contacts'
import { home_press_give, home_press_hold } from './home_press'
import { touch_wake_install } from './touch_wake'

class MockControl {
  isConnected = true
  disabled = false
  inert = false
  clicks = 0
  private aria_disabled: string | null = null
  touch_wake: string | null = null

  constructor(private readonly page: EventTarget) {}

  matches(selector: string): boolean {
    if (selector === ':disabled') return this.disabled
    return true
  }

  getAttribute(name: string): string | null {
    if (name === 'aria-disabled') return this.aria_disabled
    if (name === 'data-touch-wake') return this.touch_wake
    return null
  }

  closest(selector: string): MockControl | null {
    if (selector === '[inert]') return this.inert ? this : null
    return this
  }

  click(): void {
    this.clicks += 1
    this.page.dispatchEvent(new Event('click'))
  }
}

type Env = {
  win: EventTarget & {
    parent: unknown
    scrollTo: (x: number, y: number) => void
    setTimeout: typeof setTimeout
    clearTimeout: typeof clearTimeout
  }
  doc: EventTarget & {
    visibilityState: 'visible' | 'hidden'
    documentElement: { offsetHeight: number }
    elementFromPoint: (x: number, y: number) => unknown
  }
  scrolled: [number, number][]
  flushed: () => number
  point_to: (target: unknown) => void
  pointer: (
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    fields: Record<string, unknown>,
  ) => void
}

async function with_env(run: (env: Env) => Promise<void> | void): Promise<void> {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    Element: globalThis.Element,
    HTMLVideoElement: globalThis.HTMLVideoElement,
  }
  let reads = 0
  let pointed: unknown = null
  const scrolled: [number, number][] = []
  const win_target = new EventTarget()
  const win = Object.assign(win_target, {
    parent: null as unknown,
    scrollTo: (x: number, y: number) => scrolled.push([x, y]),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  })
  win.parent = win
  const doc_target = new EventTarget()
  const doc = Object.assign(doc_target, {
    visibilityState: 'visible' as 'visible' | 'hidden',
    documentElement: {
      get offsetHeight() {
        reads += 1
        return 844
      },
    },
    elementFromPoint: () => pointed,
  })
  const pointer = (
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    fields: Record<string, unknown>,
  ) => {
    const event = new Event(type)
    for (const [key, value] of Object.entries(fields)) {
      Object.defineProperty(event, key, { value, configurable: true })
    }
    win.dispatchEvent(event)
  }

  globalThis.window = win as unknown as Window & typeof globalThis
  globalThis.document = doc as unknown as Document
  globalThis.Element = MockControl as unknown as typeof Element
  globalThis.HTMLVideoElement = class MockVideo {} as unknown as typeof HTMLVideoElement

  try {
    await run({
      win,
      doc,
      scrolled,
      flushed: () => reads,
      point_to: (target) => (pointed = target),
      pointer,
    })
  } finally {
    globalThis.window = prev.window
    globalThis.document = prev.document
    globalThis.Element = prev.Element
    globalThis.HTMLVideoElement = prev.HTMLVideoElement
  }
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

test('recovers a primary touch tap whose browser click never arrives', async () => {
  await with_env(async (env) => {
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 15)

    try {
      env.pointer('pointerdown', {
        pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 1, clientX: 41, clientY: 61, timeStamp: 140, target: button,
      })
      await wait(40)
      expect(button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('does not double-click when the browser delivers a native click', async () => {
  await with_env(async (env) => {
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 15)

    try {
      env.pointer('pointerdown', {
        pointerId: 2, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 200, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 2, clientX: 40, clientY: 60, timeStamp: 230, target: button,
      })
      button.click()
      await wait(40)
      expect(button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('ignores mouse taps, drags, disabled or inert controls, and cancels on hide', async () => {
  await with_env(async (env) => {
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 15)

    try {
      // Mouse tap: never recovered.
      env.pointer('pointerdown', {
        pointerId: 3, pointerType: 'mouse', isPrimary: true, button: 0,
        clientX: 10, clientY: 10, timeStamp: 300, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 3, clientX: 10, clientY: 10, timeStamp: 320, target: button,
      })
      // Drag past tap slop: never recovered.
      env.pointer('pointerdown', {
        pointerId: 4, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 10, clientY: 10, timeStamp: 400, target: button,
      })
      env.pointer('pointermove', { pointerId: 4, clientX: 40, clientY: 10 })
      env.pointer('pointerup', {
        pointerId: 4, clientX: 40, clientY: 10, timeStamp: 430, target: button,
      })
      // Disabled or inert: never recovered.
      button.disabled = true
      env.pointer('pointerdown', {
        pointerId: 5, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 10, clientY: 10, timeStamp: 500, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 5, clientX: 10, clientY: 10, timeStamp: 520, target: button,
      })
      button.disabled = false
      button.inert = true
      env.pointer('pointerdown', {
        pointerId: 6, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 10, clientY: 10, timeStamp: 600, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 6, clientX: 10, clientY: 10, timeStamp: 620, target: button,
      })
      button.inert = false
      // Hidden before wait expires: cancelled.
      env.pointer('pointerdown', {
        pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 10, clientY: 10, timeStamp: 700, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 7, clientX: 10, clientY: 10, timeStamp: 720, target: button,
      })
      env.doc.visibilityState = 'hidden'
      env.doc.dispatchEvent(new Event('visibilitychange'))

      await wait(40)
      expect(button.clicks).toBe(0)
    } finally {
      stop()
    }
  })
})

test('wakes the root scroll and layout on visibility return and pageshow', async () => {
  await with_env(async (env) => {
    const stop = touch_wake_install(env.doc as unknown as Document, 15)

    try {
      env.doc.visibilityState = 'visible'
      env.doc.dispatchEvent(new Event('visibilitychange'))
      env.win.dispatchEvent(new Event('pageshow'))
      expect(env.scrolled).toEqual([[0, 0], [0, 0]])
      expect(env.flushed()).toBe(2)
    } finally {
      stop()
    }
  })
})

function browser_click(page: EventTarget, target: MockControl, detail?: number): boolean {
  const event = new Event('click', { cancelable: true })
  Object.defineProperty(event, 'target', { value: target, configurable: true })
  if (detail !== undefined) Object.defineProperty(event, 'detail', { value: detail })
  let reached = false
  const observe = () => { reached = true }
  page.addEventListener('click', observe, { capture: true })
  try {
    page.dispatchEvent(event)
  } finally {
    page.removeEventListener('click', observe, { capture: true })
  }
  if (!event.defaultPrevented && reached) target.clicks += 1
  return !event.defaultPrevented && reached
}

test('suppresses one late native click after recovery without blocking others', async () => {
  await with_env(async (env) => {
    const button = new MockControl(env.doc)
    const other = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 15, 45)

    try {
      // 1. Late native click on the recovered control is suppressed once.
      env.pointer('pointerdown', {
        pointerId: 10, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 10, clientX: 40, clientY: 60, timeStamp: 120, target: button,
      })
      await wait(30)
      expect(button.clicks).toBe(1)
      expect(browser_click(env.doc, button, 1)).toBe(false)
      expect(button.clicks).toBe(1)

      // 2. Click on another control or keyboard click (detail 0) is never suppressed.
      env.pointer('pointerdown', {
        pointerId: 11, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 200, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 11, clientX: 40, clientY: 60, timeStamp: 220, target: button,
      })
      await wait(30)
      expect(button.clicks).toBe(2)
      expect(browser_click(env.doc, other, 1)).toBe(true)
      expect(other.clicks).toBe(1)
      expect(browser_click(env.doc, button, 0)).toBe(true)
      expect(button.clicks).toBe(3)

      // 3. After the ghost window expires, a dropped tap never swallows a later click.
      await wait(60)
      expect(browser_click(env.doc, button, 1)).toBe(true)
      expect(button.clicks).toBe(4)

      // 4. Starting a new contact clears prior suppression so a quick follow-up click passes.
      env.pointer('pointerdown', {
        pointerId: 12, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 400, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 12, clientX: 40, clientY: 60, timeStamp: 420, target: button,
      })
      await wait(30)
      expect(button.clicks).toBe(5)
      env.pointer('pointerdown', {
        pointerId: 13, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 460, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 13, clientX: 40, clientY: 60, timeStamp: 480, target: button,
      })
      expect(browser_click(env.doc, button, 1)).toBe(true)
      expect(button.clicks).toBe(6)
    } finally {
      stop()
    }
  })
})

function fake_timers(win: Env['win']) {
  let now = 0
  let next_id = 1
  const queue = new Map<number, { at: number; fn: () => void }>()
  win.setTimeout = ((fn: () => void, ms = 0) => {
    const id = next_id++
    queue.set(id, { at: now + ms, fn })
    return id
  }) as unknown as typeof setTimeout
  win.clearTimeout = ((id: number) => { queue.delete(id) }) as unknown as typeof clearTimeout
  return (ms: number) => {
    const target = now + ms
    while (true) {
      let due: [number, { at: number; fn: () => void }] | null = null
      for (const entry of queue) {
        if (entry[1].at <= target && (due === null || entry[1].at < due[1].at)) due = entry
      }
      if (due === null) break
      queue.delete(due[0])
      now = due[1].at
      due[1].fn()
    }
    now = target
  }
}

test('recovers quick taps on same or distinct controls without dropping prior taps', async () => {
  await with_env((env) => {
    const advance = fake_timers(env.win)
    const first = new MockControl(env.doc)
    const second = new MockControl(env.doc)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    const tap = (id: number, target: MockControl, at_ms: number) => {
      env.point_to(target)
      env.pointer('pointerdown', {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: 41, clientY: 61, timeStamp: at_ms + 20, target,
      })
    }

    try {
      // 1. Two quick taps on one control with neither click delivered: both recover.
      tap(20, first, 100)
      advance(80)
      tap(21, first, 180)
      advance(260)
      expect(first.clicks).toBe(2)

      // 2. Native click on first control cancels only first, keeping second's pending recovery.
      advance(600)
      tap(22, first, 1000)
      advance(40)
      tap(23, second, 1040)
      expect(browser_click(env.doc, first, 1)).toBe(true)
      advance(260)
      expect(first.clicks).toBe(3)
      expect(second.clicks).toBe(1)

      // 3. Tap 1 recovers, Tap 1's late click is suppressed while Tap 2 stays pending and wins.
      advance(600)
      tap(24, second, 2000)
      advance(100)
      tap(25, second, 2100)
      advance(160)
      expect(second.clicks).toBe(2)
      expect(browser_click(env.doc, second, 1)).toBe(false)
      advance(100)
      expect(second.clicks).toBe(3)

      // 4. More than 8 rapid taps stay bounded at pending_max (8).
      const burst = new MockControl(env.doc)
      for (let i = 0; i < 12; i += 1) tap(30 + i, burst, 3000 + i * 30)
      advance(300)
      expect(burst.clicks).toBe(8)
    } finally {
      stop()
    }
  })
})

test('recovers a tap from touchend alone when pointerup never arrives', async () => {
  await with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    const touch = (
      type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
      touches: { identifier: number; clientX: number; clientY: number }[],
      changed: { identifier: number; clientX: number; clientY: number }[],
      at_ms: number,
    ) => {
      const event = new Event(type)
      Object.defineProperty(event, 'target', { value: button, configurable: true })
      Object.defineProperty(event, 'touches', { value: touches, configurable: true })
      Object.defineProperty(event, 'changedTouches', { value: changed, configurable: true })
      Object.defineProperty(event, 'timeStamp', { value: at_ms, configurable: true })
      env.doc.dispatchEvent(event)
    }

    try {
      const finger = { identifier: 1, clientX: 40, clientY: 60 }
      touch('touchstart', [finger], [finger], 100)
      touch('touchend', [], [{ identifier: 1, clientX: 41, clientY: 61 }], 140)
      advance(260)
      expect(button.clicks).toBe(1)

      // Dragging past slop on touchmove does not recover.
      const drag = { identifier: 2, clientX: 40, clientY: 60 }
      touch('touchstart', [drag], [drag], 500)
      touch('touchmove', [{ identifier: 2, clientX: 80, clientY: 60 }], [
        { identifier: 2, clientX: 80, clientY: 60 },
      ], 520)
      touch('touchend', [], [{ identifier: 2, clientX: 80, clientY: 60 }], 540)
      advance(260)
      expect(button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('a touch outside controls keeps a recovered control’s ghost-click guard', async () => {
  await with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    const other = new MockControl(env.doc)
    const blank_element = Object.assign(new MockControl(env.doc), { closest: () => null })
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    const recover = (id: number, at_ms: number) => {
      env.point_to(button)
      env.pointer('pointerdown', {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target: button,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: 40, clientY: 60, timeStamp: at_ms + 20, target: button,
      })
      advance(260)
    }

    try {
      // 1. Touch on a non-Element target (e.g. blank canvas) preserves button's ghost guard.
      recover(40, 100)
      expect(button.clicks).toBe(1)
      env.pointer('pointerdown', {
        pointerId: 41, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 200, clientY: 200, timeStamp: 400, target: new EventTarget(),
      })
      expect(browser_click(env.doc, button, 1)).toBe(false)
      expect(button.clicks).toBe(1)

      // 2. Touch on a non-control Element or another control also preserves button's ghost guard.
      advance(600)
      recover(42, 1000)
      expect(button.clicks).toBe(2)
      env.pointer('pointerdown', {
        pointerId: 43, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 200, clientY: 200, timeStamp: 1300, target: blank_element,
      })
      env.pointer('pointerdown', {
        pointerId: 44, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 80, clientY: 60, timeStamp: 1320, target: other,
      })
      expect(browser_click(env.doc, button, 1)).toBe(false)
      expect(button.clicks).toBe(2)
    } finally {
      stop()
    }
  })
})

test('a drag or cancelled touch on a recovered control keeps its ghost-click guard', async () => {
  await with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    const recover = (id: number, at_ms: number) => {
      env.pointer('pointerdown', {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target: button,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: 40, clientY: 60, timeStamp: at_ms + 20, target: button,
      })
      advance(260)
    }

    try {
      // 1. A drag starting on the recovered control does not disarm its ghost-click guard.
      recover(45, 100)
      expect(button.clicks).toBe(1)
      env.pointer('pointerdown', {
        pointerId: 46, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 400, target: button,
      })
      env.pointer('pointermove', { pointerId: 46, clientX: 140, clientY: 60 })
      env.pointer('pointerup', {
        pointerId: 46, clientX: 140, clientY: 60, timeStamp: 440, target: button,
      })
      expect(browser_click(env.doc, button, 1)).toBe(false)
      expect(button.clicks).toBe(1)

      // 2. A cancelled touch on the recovered control also keeps its ghost-click guard.
      advance(600)
      recover(47, 1100)
      expect(button.clicks).toBe(2)
      env.pointer('pointerdown', {
        pointerId: 48, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 1400, target: button,
      })
      env.pointer('pointercancel', { pointerId: 48 })
      expect(browser_click(env.doc, button, 1)).toBe(false)
      expect(button.clicks).toBe(2)
    } finally {
      stop()
    }
  })
})

test('keyboard click keeps pending touch recovery while button_taps cancels it', () => {
  return with_env((env) => {
    const prev_node = globalThis.Node
    globalThis.Node = MockControl as unknown as typeof Node
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const root = Object.assign(new EventTarget(), { contains: (n: unknown) => n === button })
    const stop_taps = button_taps(root as unknown as HTMLElement)
    const detail_zero_click = () => {
      button.clicks += 1
      const event = new Event('click')
      Object.defineProperties(event, { target: { value: button }, detail: { value: 0 } })
      env.doc.dispatchEvent(event)
    }

    try {
      // 1. Keyboard click (detail 0) leaves the pending touch recovery intact.
      env.pointer('pointerdown', {
        pointerId: 50, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 50, clientX: 40, clientY: 60, timeStamp: 120, target: button,
      })
      expect(browser_click(env.doc, button, 0)).toBe(true)
      expect(button.clicks).toBe(1)
      advance(260)
      expect(button.clicks).toBe(2)

      // 2. button_taps synthetic button.click() (detail 0) cancels pending recovery once.
      advance(600)
      Object.assign(button, { contains: (n: unknown) => n === button, click: detail_zero_click })
      env.pointer('pointerdown', {
        pointerId: 51, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 1000, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 51, clientX: 40, clientY: 60, timeStamp: 1020, target: button,
      })
      const lift = new Event('touchend', { cancelable: true })
      Object.defineProperties(lift, { target: { value: button }, touches: { value: [] } })
      root.dispatchEvent(lift)
      expect(button.clicks).toBe(3)
      advance(260)
      expect(button.clicks).toBe(3)
    } finally {
      stop_taps()
      stop()
      globalThis.Node = prev_node
    }
  })
})

test('touchend and pointerup for the same tap recover at most once in either order', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }

    try {
      // 1. iOS order (touchend before pointerup) with dropped click recovers once.
      env.pointer('pointerdown', {
        pointerId: 60, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      touch('touchstart', 60, 102)
      touch('touchend', 60, 140)
      env.pointer('pointerup', {
        pointerId: 60, clientX: 40, clientY: 60, timeStamp: 141, target: button,
      })
      advance(300)
      expect(button.clicks).toBe(1)

      // 2. Native click arriving between touchend and pointerup is not doubled by pointerup.
      advance(600)
      env.pointer('pointerdown', {
        pointerId: 61, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 1000, target: button,
      })
      touch('touchstart', 61, 1001)
      touch('touchend', 61, 1040)
      expect(browser_click(env.doc, button, 1)).toBe(true)
      env.pointer('pointerup', {
        pointerId: 61, clientX: 40, clientY: 60, timeStamp: 1041, target: button,
      })
      advance(300)
      expect(button.clicks).toBe(2)
    } finally {
      stop()
    }
  })
})

test('a second touch-only tap on a pending control is recovered without losing the first', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }

    try {
      // 1. First tap schedules via pointerup + Chrome-order touchend (must stay 1 recovery).
      env.pointer('pointerdown', {
        pointerId: 70, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      touch('touchstart', 70, 101)
      env.pointer('pointerup', {
        pointerId: 70, clientX: 41, clientY: 61, timeStamp: 130, target: button,
      })
      touch('touchend', 70, 131)

      // 2. Quick second tap arrives via touchend only while the first is still pending.
      touch('touchstart', 71, 180)
      touch('touchend', 71, 210)
      advance(600)
      expect(button.clicks).toBe(2)
    } finally {
      stop()
    }
  })
})

test('rapid taps within 25 ms recover separately while opposite-source pairs dedupe', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }
    const pointer_tap = (id: number, at_ms: number) => {
      env.pointer('pointerdown', {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target: button,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: 41, clientY: 61, timeStamp: at_ms + 5, target: button,
      })
    }

    try {
      // 1. Two distinct rapid pointer taps within 25 ms each recover.
      pointer_tap(80, 100)
      pointer_tap(81, 110)
      advance(300)
      expect(button.clicks).toBe(2)

      // 2. Two rapid paired pointer+touch taps with unrelated pointerId/touch.identifier
      //    (as in real Chrome and Safari) still dedupe each pair to one recovery.
      advance(600)
      env.pointer('pointerdown', {
        pointerId: 82, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 1000, target: button,
      })
      touch('touchstart', 0, 1001)
      touch('touchend', 0, 1005)
      env.pointer('pointerup', {
        pointerId: 82, clientX: 41, clientY: 61, timeStamp: 1006, target: button,
      })

      env.pointer('pointerdown', {
        pointerId: 83, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 1012, target: button,
      })
      touch('touchstart', 0, 1013)
      touch('touchend', 0, 1017)
      env.pointer('pointerup', {
        pointerId: 83, clientX: 41, clientY: 61, timeStamp: 1018, target: button,
      })

      advance(300)
      expect(button.clicks).toBe(4)
    } finally {
      stop()
    }
  })
})

test('cached Home pointer replay cancels pending recovery while keyboard replay keeps it', () => {
  return with_env((env) => {
    const prev_html = globalThis.HTMLElement
    globalThis.HTMLElement = MockControl as unknown as typeof HTMLElement
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    button.click = () => {
      const event = new Event('click', { cancelable: true })
      Object.defineProperties(event, { target: { value: button }, detail: { value: 0 } })
      env.doc.dispatchEvent(event)
      if (!event.defaultPrevented) button.clicks += 1
    }
    env.point_to(button)
    Object.assign(env.doc, { activeElement: button, body: new MockControl(env.doc) })
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    try {
      // 1. Touch tap held by cached Home and replayed by home_press_give activates once.
      home_press_hold()
      env.pointer('pointerdown', {
        pointerId: 90, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 90, clientX: 40, clientY: 60, timeStamp: 120, target: button,
      })
      const native = new Event('click', { cancelable: true })
      Object.defineProperties(native, {
        detail: { value: 1 }, clientX: { value: 40 }, clientY: { value: 60 },
      })
      env.win.dispatchEvent(native)
      expect(native.defaultPrevented).toBe(true)
      home_press_give()
      expect(button.clicks).toBe(1)
      advance(300)
      expect(button.clicks).toBe(1)

      // 2. Held keyboard click replayed by home_press_give keeps an unrelated touch recovery.
      advance(600)
      home_press_hold()
      env.pointer('pointerdown', {
        pointerId: 91, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 1000, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 91, clientX: 40, clientY: 60, timeStamp: 1020, target: button,
      })
      const key = new Event('click', { cancelable: true })
      Object.defineProperties(key, {
        detail: { value: 0 }, clientX: { value: 0 }, clientY: { value: 0 },
      })
      env.win.dispatchEvent(key)
      home_press_give()
      expect(button.clicks).toBe(2)
      advance(300)
      expect(button.clicks).toBe(3)
    } finally {
      home_press_give()
      stop()
      globalThis.HTMLElement = prev_html
    }
  })
})

test('cached Home mouse and Pencil replays keep pending touch recovery', () => {
  return with_env((env) => {
    const prev_html = globalThis.HTMLElement
    globalThis.HTMLElement = MockControl as unknown as typeof HTMLElement
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    button.click = () => {
      const event = new Event('click', { cancelable: true })
      Object.defineProperties(event, { target: { value: button }, detail: { value: 0 } })
      env.doc.dispatchEvent(event)
      if (!event.defaultPrevented) button.clicks += 1
    }
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const press = (id: number, type: 'touch' | 'mouse' | 'pen', at_ms: number) => {
      env.pointer('pointerdown', {
        pointerId: id, pointerType: type, isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target: button,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: 40, clientY: 60, timeStamp: at_ms + 10, target: button,
      })
    }
    const click_at = (extra: Record<string, unknown> = {}) => {
      const event = new Event('click', { cancelable: true })
      Object.defineProperties(event, {
        detail: { value: 1 }, clientX: { value: 40 }, clientY: { value: 60 }, ...extra,
      })
      env.win.dispatchEvent(event)
    }
    try {
      // Mouse and Pencil clicks held by cached Home keep a separate pending touch recovery.
      for (const [i, type] of (['mouse', 'pen'] as const).entries()) {
        home_press_hold()
        press(92 + i * 2, 'touch', 100 + i * 1000)
        press(93 + i * 2, type, 140 + i * 1000)
        click_at()
        home_press_give()
        expect(button.clicks).toBe(i * 2 + 1)
        advance(300)
        expect(button.clicks).toBe(i * 2 + 2)
        advance(600)
      }
      // WebKit touch compatibility click carrying pointerType mouse still cancels recovery.
      home_press_hold()
      press(96, 'touch', 2200)
      click_at({ pointerType: { value: 'mouse' } })
      home_press_give()
      expect(button.clicks).toBe(5)
      advance(300)
      expect(button.clicks).toBe(5)
    } finally {
      home_press_give()
      stop()
      globalThis.HTMLElement = prev_html
    }
  })
})

test('Safari Pencil stylus TouchEvents keep cached Home non-touch marker', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const prev_html = globalThis.HTMLElement
    globalThis.HTMLElement = MockControl as unknown as typeof HTMLElement
    const button = new MockControl(env.doc)
    button.click = () => {
      const event = new Event('click', { cancelable: true })
      Object.defineProperties(event, { target: { value: button }, detail: { value: 0 } })
      env.doc.dispatchEvent(event)
      if (!event.defaultPrevented) button.clicks += 1
    }
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const emit_touch = (type: 'touchstart' | 'touchend', touches: unknown[]) => {
      const event = new Event(type)
      Object.defineProperty(event, 'changedTouches', { value: touches, configurable: true })
      env.win.dispatchEvent(event)
    }
    const tap = (id: number, type: 'touch' | 'pen', at: number) => {
      env.pointer('pointerdown', {
        pointerId: id, pointerType: type, isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at, target: button,
      })
      if (type === 'pen') emit_touch('touchstart', [{ identifier: id, touchType: 'stylus' }])
      env.pointer('pointerup', {
        pointerId: id, pointerType: type, button: 0,
        clientX: 40, clientY: 60, timeStamp: at + 10, target: button,
      })
    }
    const click_at = () => {
      const event = new Event('click', { cancelable: true })
      Object.defineProperties(event, {
        detail: { value: 1 }, clientX: { value: 40 }, clientY: { value: 60 },
      })
      env.win.dispatchEvent(event)
    }
    try {
      home_press_hold()
      tap(101, 'touch', 100)
      tap(102, 'pen', 140)
      emit_touch('touchend', [{ identifier: 102, touchType: 'stylus' }])
      click_at()
      home_press_give()
      expect(button.clicks).toBe(1)
      advance(300)
      expect(button.clicks).toBe(2)

      // A direct finger touchend alongside a stylus still clears the marker and cancels recovery.
      advance(600)
      home_press_hold()
      tap(103, 'touch', 1100)
      tap(104, 'pen', 1120)
      emit_touch('touchend', [
        { identifier: 104, touchType: 'stylus' },
        { identifier: 103, touchType: 'direct' },
      ])
      click_at()
      home_press_give()
      expect(button.clicks).toBe(3)
      advance(300)
      expect(button.clicks).toBe(3)
    } finally {
      home_press_give()
      stop()
      globalThis.HTMLElement = prev_html
    }
  })
})

test('touch recovery firing during cached Home keeps newer presses and holds lone taps', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const prev_html = globalThis.HTMLElement
    globalThis.HTMLElement = MockControl as unknown as typeof HTMLElement
    const make_control = () => {
      const control = new MockControl(env.doc)
      control.click = () => {
        const event = new Event('click', { bubbles: true, cancelable: true })
        Object.defineProperties(event, {
          target: { value: control, configurable: true },
          detail: { value: 0 }, clientX: { value: 0 }, clientY: { value: 0 },
        })
        env.win.dispatchEvent(event)
        if (!event.cancelBubble) env.doc.dispatchEvent(event)
        if (!event.defaultPrevented) control.clicks += 1
      }
      return control
    }
    const touch_btn = make_control()
    const mouse_btn = make_control()
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const tap = (id: number, type: 'touch' | 'mouse', target: MockControl, at: number) => {
      env.point_to(target)
      env.pointer('pointerdown', {
        pointerId: id, pointerType: type, isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at, target,
      })
      env.pointer('pointerup', {
        pointerId: id, pointerType: type, button: 0,
        clientX: 40, clientY: 60, timeStamp: at + 10, target,
      })
    }
    try {
      // 1. Recovery firing after a newer mouse press keeps the newer press intact.
      home_press_hold()
      tap(201, 'touch', touch_btn, 100)
      tap(202, 'mouse', mouse_btn, 130)
      env.point_to(mouse_btn)
      const click = new Event('click', { bubbles: true, cancelable: true })
      Object.defineProperties(click, {
        target: { value: mouse_btn, configurable: true },
        detail: { value: 1 }, clientX: { value: 40 }, clientY: { value: 60 },
      })
      env.win.dispatchEvent(click)
      advance(300)
      home_press_give()
      expect([touch_btn.clicks, mouse_btn.clicks]).toEqual([0, 1])

      // 2. With no newer press held, a lone recovery firing during cached Home is still held.
      advance(600)
      home_press_hold()
      tap(206, 'touch', touch_btn, 2500)
      advance(300)
      home_press_give()
      expect(touch_btn.clicks).toBe(1)
    } finally {
      home_press_give()
      stop()
      globalThis.HTMLElement = prev_html
    }
  })
})

test('mouse and Pencil clicks keep pending touch recovery and ghost guards intact', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const press = (id: number, type: 'touch' | 'mouse' | 'pen', at_ms: number) => {
      env.pointer('pointerdown', {
        pointerId: id, pointerType: type, isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target: button,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: 40, clientY: 60, timeStamp: at_ms + 10, target: button,
      })
    }

    try {
      // 1. Mouse and Pencil clicks leave a pending touch recovery scheduled.
      press(95, 'touch', 100)
      press(96, 'mouse', 140)
      expect(browser_click(env.doc, button, 1)).toBe(true)
      expect(button.clicks).toBe(1)
      advance(260)
      expect(button.clicks).toBe(2)

      advance(600)
      press(97, 'touch', 1000)
      press(98, 'pen', 1040)
      expect(browser_click(env.doc, button, 1)).toBe(true)
      expect(button.clicks).toBe(3)
      advance(260)
      expect(button.clicks).toBe(4)

      // 2. Mouse click after recovery passes while keeping the touch ghost-click guard.
      advance(600)
      press(99, 'touch', 2000)
      advance(260)
      expect(button.clicks).toBe(5)
      press(100, 'mouse', 2300)
      expect(browser_click(env.doc, button, 1)).toBe(true)
      expect(button.clicks).toBe(6)
      expect(browser_click(env.doc, button, 1)).toBe(false)
      expect(button.clicks).toBe(6)

      // 3. Mouse lift without a click expires on the next turn so ghost suppression holds.
      advance(600)
      press(101, 'touch', 3000)
      advance(260)
      expect(button.clicks).toBe(7)
      press(102, 'mouse', 3300)
      advance(1)
      expect(browser_click(env.doc, button, 1)).toBe(false)
      expect(button.clicks).toBe(7)
    } finally {
      stop()
    }
  })
})

test('a touch compatibility click with pointerType mouse still cancels pending recovery', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    try {
      env.pointer('pointerdown', {
        pointerId: 103, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 103, clientX: 40, clientY: 60, timeStamp: 120, target: button,
      })
      const compat = new Event('click', { cancelable: true })
      Object.defineProperties(compat, {
        target: { value: button }, detail: { value: 1 }, pointerType: { value: 'mouse' },
      })
      env.doc.dispatchEvent(compat)
      expect(compat.defaultPrevented).toBe(false)
      button.clicks += 1
      advance(260)
      expect(button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('a recovery burst on another control keeps an older control’s ghost-click guard', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const first = new MockControl(env.doc)
    const burst = new MockControl(env.doc)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const tap = (id: number, target: MockControl, at_ms: number) => {
      env.point_to(target)
      env.pointer('pointerdown', {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: 40, clientY: 60, timeStamp: at_ms + 10, target,
      })
    }

    try {
      tap(110, first, 0)
      advance(250)
      expect(first.clicks).toBe(1)

      for (let i = 0; i < 8; i += 1) {
        tap(111 + i, burst, 270 + i * 26)
        advance(26)
      }
      advance(260)
      expect(burst.clicks).toBe(8)

      expect(browser_click(env.doc, first, 1)).toBe(false)
      expect(first.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('touch fallback ignores taps beside another pointer and keeps lone cross-id taps', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }

    try {
      // 1. Finger lift while a mouse button is held down is not a lone tap.
      env.pointer('pointerdown', {
        pointerId: 120, pointerType: 'mouse', isPrimary: true, button: 0,
        clientX: 200, clientY: 200, timeStamp: 50, target: new EventTarget(),
      })
      env.pointer('pointerdown', {
        pointerId: 121, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      touch('touchstart', 0, 100)
      env.pointer('pointerup', {
        pointerId: 121, clientX: 40, clientY: 60, timeStamp: 140, target: button,
      })
      touch('touchend', 0, 140)
      advance(260)
      expect(button.clicks).toBe(0)
      env.pointer('pointerup', {
        pointerId: 120, clientX: 200, clientY: 200, timeStamp: 420, target: new EventTarget(),
      })

      // 2. Touch-only finger press interrupted mid-touch by a mouse press is not a lone tap.
      touch('touchstart', 0, 500)
      env.pointer('pointerdown', {
        pointerId: 122, pointerType: 'mouse', isPrimary: true, button: 0,
        clientX: 200, clientY: 200, timeStamp: 510, target: new EventTarget(),
      })
      env.pointer('pointerup', {
        pointerId: 122, clientX: 200, clientY: 200, timeStamp: 520, target: new EventTarget(),
      })
      touch('touchend', 0, 540)
      advance(260)
      expect(button.clicks).toBe(0)

      // 3. Lone touch with unrelated pointerId/touch.identifier still recovers via fallback.
      env.pointer('pointerdown', {
        pointerId: 125, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 900, target: button,
      })
      touch('touchstart', 0, 901)
      touch('touchend', 0, 930)
      advance(260)
      expect(button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('a control with data-touch-wake=off never receives synthetic recovery clicks', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    button.touch_wake = 'off'
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    try {
      env.pointer('pointerdown', {
        pointerId: 104, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 104, clientX: 40, clientY: 60, timeStamp: 120, target: button,
      })
      advance(260)
      expect(button.clicks).toBe(0)
    } finally {
      stop()
    }
  })
})

test('a touch interrupted by hiding the page or pagehide never recovers after return', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }

    try {
      // 1. Visibility change to hidden clears the fallback's active touch.
      touch('touchstart', 7, 100)
      env.doc.visibilityState = 'hidden'
      env.doc.dispatchEvent(new Event('visibilitychange'))
      env.doc.visibilityState = 'visible'
      env.doc.dispatchEvent(new Event('visibilitychange'))
      touch('touchend', 7, 140)
      advance(300)
      expect(button.clicks).toBe(0)

      // 2. pagehide also clears the fallback's active touch.
      touch('touchstart', 8, 500)
      env.win.dispatchEvent(new Event('pagehide'))
      touch('touchend', 8, 540)
      advance(300)
      expect(button.clicks).toBe(0)
    } finally {
      stop()
    }
  })
})

test('a follow-up tap passes its own click while still blocking an earlier ghost click', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch_tap = (id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      for (const type of ['touchstart', 'touchend'] as const) {
        const event = new Event(type)
        Object.defineProperties(event, {
          target: { value: button, configurable: true },
          touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
          changedTouches: { value: [finger], configurable: true },
          timeStamp: { value: type === 'touchstart' ? at_ms : at_ms + 20, configurable: true },
        })
        env.doc.dispatchEvent(event)
      }
    }
    const pointer_tap = (id: number, at_ms: number) => {
      env.pointer('pointerdown', {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target: button,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: 40, clientY: 60, timeStamp: at_ms + 20, target: button,
      })
    }

    try {
      // 1. Tap 1 recovers; tap 2 passes its own click; tap 1's late ghost click is still blocked.
      pointer_tap(130, 100)
      advance(280)
      expect(button.clicks).toBe(1)
      pointer_tap(131, 400)
      expect(browser_click(env.doc, button, 1)).toBe(true)
      expect(button.clicks).toBe(2)
      expect(browser_click(env.doc, button, 1)).toBe(false)
      advance(600)
      expect(button.clicks).toBe(2)

      // 2. Touch-only follow-up tap also passes its own click while keeping tap 1's ghost guard.
      touch_tap(132, 1100)
      advance(280)
      expect(button.clicks).toBe(3)
      touch_tap(133, 1400)
      expect(browser_click(env.doc, button, 1)).toBe(true)
      expect(button.clicks).toBe(4)
      expect(browser_click(env.doc, button, 1)).toBe(false)
      advance(600)
      expect(button.clicks).toBe(4)
    } finally {
      stop()
    }
  })
})

test('a delayed pointerup after touchend recovery does not recover the same tap twice', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }

    try {
      env.pointer('pointerdown', {
        pointerId: 140, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      touch('touchstart', 0, 100)
      touch('touchend', 0, 140)
      advance(250)
      expect(button.clicks).toBe(1)

      // Matching pointerup arrives after the recovery timer fired; it must still dedupe.
      env.pointer('pointerup', {
        pointerId: 140, clientX: 41, clientY: 61, timeStamp: 141, target: button,
      })
      advance(300)
      expect(button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('touch recovery skips non-HTML role=button controls without click()', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const svg_control = new MockControl(env.doc)
    ;(svg_control as { click?: unknown }).click = undefined
    env.point_to(svg_control)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    try {
      env.pointer('pointerdown', {
        pointerId: 150, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: svg_control,
      })
      env.pointer('pointerup', {
        pointerId: 150, clientX: 40, clientY: 60, timeStamp: 120, target: svg_control,
      })
      expect(() => advance(300)).not.toThrow()
    } finally {
      stop()
    }
  })
})

test('recovers a chrome button click when WebKit lets a tap fall through to the canvas', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const chat_button = new MockControl(env.doc)
    Object.assign(chat_button, {
      getBoundingClientRect: () => ({
        left: 320, top: 50, right: 364, bottom: 94, width: 44, height: 44,
      }),
    })
    const canvas_bg = new MockControl(env.doc)
    canvas_bg.closest = (selector: string) => (selector === '.surface' ? canvas_bg : null)
    let covered = false
    Object.assign(env.doc, {
      querySelector: () => (covered ? canvas_bg : null),
      querySelectorAll: (selector: string) =>
        selector.includes('.headline button') ? [chat_button] : [],
    })
    env.point_to(canvas_bg)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    try {
      // Tap falls through to canvas at (340, 70), inside chat_button's box -> recovers.
      env.pointer('pointerdown', {
        pointerId: 160, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 340, clientY: 70, timeStamp: 100, target: canvas_bg,
      })
      env.pointer('pointerup', {
        pointerId: 160, clientX: 340, clientY: 70, timeStamp: 130, target: canvas_bg,
      })
      advance(260)
      expect(chat_button.clicks).toBe(1)

      // Tap outside button box on canvas -> does not click chat_button.
      env.pointer('pointerdown', {
        pointerId: 161, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 150, clientY: 70, timeStamp: 500, target: canvas_bg,
      })
      env.pointer('pointerup', {
        pointerId: 161, clientX: 150, clientY: 70, timeStamp: 530, target: canvas_bg,
      })
      advance(260)
      expect(chat_button.clicks).toBe(1)

      // While a covering dialog/drawer/sheet is open -> does not click through.
      covered = true
      env.pointer('pointerdown', {
        pointerId: 162, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 340, clientY: 70, timeStamp: 900, target: canvas_bg,
      })
      env.pointer('pointerup', {
        pointerId: 162, clientX: 340, clientY: 70, timeStamp: 930, target: canvas_bg,
      })
      advance(260)
      expect(chat_button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('disjoint rapid taps across pointer and touch fallback paths each recover', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }
    const pointer_tap = (id: number, start_ms: number, end_ms: number) => {
      env.pointer('pointerdown', {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: start_ms, target: button,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: 40, clientY: 60, timeStamp: end_ms, target: button,
      })
    }

    try {
      // 1. Pointer-only tap [100, 110] followed by touch-only tap [115, 125] both recover.
      pointer_tap(170, 100, 110)
      touch('touchstart', 1, 115)
      touch('touchend', 1, 125)
      advance(300)
      expect(button.clicks).toBe(2)

      // 2. Touch-only tap [1000, 1010] followed by pointer-only tap [1015, 1025] both recover.
      advance(600)
      touch('touchstart', 2, 1000)
      touch('touchend', 2, 1010)
      pointer_tap(171, 1015, 1025)
      advance(300)
      expect(button.clicks).toBe(4)

      // 3. Out-of-order arrival: later tap [2015, 2025] lifts before delayed earlier [2000, 2010].
      advance(600)
      touch('touchstart', 3, 2015)
      touch('touchend', 3, 2025)
      pointer_tap(172, 2000, 2010)
      advance(300)
      expect(button.clicks).toBe(6)
    } finally {
      stop()
    }
  })
})

test('a pointer lift delayed past the ghost window still deduplicates one physical tap', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }

    try {
      env.pointer('pointerdown', {
        pointerId: 180, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 1000, target: button,
      })
      touch('touchstart', 1, 1000)
      touch('touchend', 1, 1040)

      // Advance past wait_ms + ghost_ms (750 ms) before the stalled pointerup arrives.
      advance(800)
      expect(button.clicks).toBe(1)
      env.pointer('pointerup', {
        pointerId: 180, clientX: 40, clientY: 60, timeStamp: 1040, target: button,
      })
      advance(300)
      expect(button.clicks).toBe(1)

      // A later distinct tap still recovers cleanly.
      env.pointer('pointerdown', {
        pointerId: 181, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 2000, target: button,
      })
      env.pointer('pointerup', {
        pointerId: 181, clientX: 40, clientY: 60, timeStamp: 2040, target: button,
      })
      advance(300)
      expect(button.clicks).toBe(2)
    } finally {
      stop()
    }
  })
})

test('docked rail allows chrome fall-through outside its box while scrim and modal block all',
  () => {
    return with_env((env) => {
      const advance = fake_timers(env.win)
      const chat = new MockControl(env.doc)
      Object.assign(chat, {
        getBoundingClientRect: () => ({
          left: 320, top: 50, right: 364, bottom: 94, width: 44, height: 44,
        }),
      })
      const covered_btn = new MockControl(env.doc)
      Object.assign(covered_btn, {
        getBoundingClientRect: () => ({
          left: 80, top: 50, right: 124, bottom: 94, width: 44, height: 44,
        }),
      })
      const rail = new MockControl(env.doc)
      Object.assign(rail, {
        getBoundingClientRect: () => ({
          left: 0, top: 0, right: 288, bottom: 844, width: 288, height: 844,
        }),
      })
      const canvas = new MockControl(env.doc)
      canvas.closest = (selector: string) => (selector === '.surface' ? canvas : null)
      let modal_or_scrim: Element | null = null
      Object.assign(env.doc, {
        querySelector: (selector: string) =>
          selector.includes('dialog[open]') ? modal_or_scrim : null,
        querySelectorAll: (selector: string) => {
          if (selector.includes('.headline button')) return [covered_btn, chat]
          if (selector.includes('.rail:not([data-leaving])')) return [rail]
          return []
        },
      })
      env.point_to(canvas)
      const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
      const tap = (id: number, x: number, at_ms: number) => {
        env.pointer('pointerdown', {
          pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
          clientX: x, clientY: 70, timeStamp: at_ms, target: canvas,
        })
        env.pointer('pointerup', {
          pointerId: id, clientX: x, clientY: 70, timeStamp: at_ms + 30, target: canvas,
        })
        advance(260)
      }
      try {
        // Docked rail leaves Chat at x=340 uncovered -> recovers.
        tap(190, 340, 100)
        expect(chat.clicks).toBe(1)
        // Control inside the docked rail's box (x=100) is covered -> blocked.
        tap(191, 100, 500)
        expect(covered_btn.clicks).toBe(0)
        // Overlay scrim or open modal dialog blocks recovery even outside the rail box.
        modal_or_scrim = rail as unknown as Element
        tap(192, 340, 900)
        expect(chat.clicks).toBe(1)
      } finally {
        stop()
      }
    })
  })

test(
  'open right drawer blocks chrome fall-through inside its box while keeping outside chrome active',
  () => with_env((env) => {
    const advance = fake_timers(env.win)
    const box_of = (left: number, top: number, width: number, height: number) => () => ({
      left, top, right: left + width, bottom: top + height, width, height,
    })
    const headline_btn = Object.assign(new MockControl(env.doc), {
      getBoundingClientRect: box_of(72, 50, 44, 44),
    })
    const covered_btn = Object.assign(new MockControl(env.doc), {
      getBoundingClientRect: box_of(720, 50, 44, 44),
    })
    const drawer = Object.assign(new MockControl(env.doc), {
      getBoundingClientRect: box_of(700, 0, 300, 800),
    })
    const canvas = new MockControl(env.doc)
    canvas.closest = (selector: string) => (selector === '.surface' ? canvas : null)
    Object.assign(env.doc, {
      querySelector: () => null,
      querySelectorAll: (selector: string) => {
        if (selector.includes('.headline button')) return [headline_btn, covered_btn]
        if (selector.includes('.drawer:not([data-leaving])')) return [drawer]
        return []
      },
    })
    env.point_to(canvas)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch_tap = (id: number, x: number, at_ms: number) => {
      const finger = { identifier: id, clientX: x, clientY: 70 }
      for (const [type, ts] of [['touchstart', at_ms], ['touchend', at_ms + 30]] as const) {
        const event = new Event(type)
        Object.defineProperties(event, {
          target: { value: canvas, configurable: true },
          touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
          changedTouches: { value: [finger], configurable: true },
          timeStamp: { value: ts, configurable: true },
        })
        env.doc.dispatchEvent(event)
      }
      advance(260)
    }
    const pointer_tap = (id: number, x: number, at_ms: number) => {
      env.pointer('pointerdown', {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: x, clientY: 70, timeStamp: at_ms, target: canvas,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: x, clientY: 70, timeStamp: at_ms + 30, target: canvas,
      })
      advance(260)
    }
    try {
      // Touchend-only and pointer taps on headline outside the open drawer recover.
      touch_tap(200, 94, 100)
      expect(headline_btn.clicks).toBe(1)
      pointer_tap(201, 94, 700)
      expect(headline_btn.clicks).toBe(2)
      // Touchend-only and pointer taps inside the drawer box stay blocked.
      touch_tap(202, 742, 1300)
      pointer_tap(203, 742, 1900)
      expect(covered_btn.clicks).toBe(0)
    } finally {
      stop()
    }
  }),
)

test('touch fallback ignores taps beside a Pencil held or pressed on a video', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    const video = new (globalThis.HTMLVideoElement as new () => unknown)()
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }
    const pen = (type: 'pointerdown' | 'pointerup', id: number, at_ms: number) => {
      env.pointer(type, {
        pointerId: id, pointerType: 'pen', isPrimary: true, button: 0,
        clientX: 300, clientY: 400, timeStamp: at_ms, target: video,
      })
    }
    try {
      // 1. Pencil held on a video before and during the finger tap blocks recovery.
      pen('pointerdown', 200, 100)
      touch('touchstart', 1, 120)
      touch('touchend', 1, 140)
      advance(300)
      expect(button.clicks).toBe(0)
      pen('pointerup', 200, 160)

      // 2. Pencil press + lift on a video mid-finger-touch also blocks recovery.
      touch('touchstart', 2, 500)
      pen('pointerdown', 201, 510)
      pen('pointerup', 201, 520)
      touch('touchend', 2, 540)
      advance(300)
      expect(button.clicks).toBe(0)

      // 3. Once the Pencil is gone, a lone finger tap recovers normally.
      touch('touchstart', 3, 900)
      touch('touchend', 3, 920)
      advance(300)
      expect(button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('a touch interrupted by top-level window blur never recovers on a late touchend', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }

    try {
      // 1. Touch with pointerdown reset by top-level window blur does not recover on touchend.
      env.pointer('pointerdown', {
        pointerId: 210, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      touch('touchstart', 1, 100)
      env.win.dispatchEvent(new Event('blur'))
      touch('touchend', 1, 140)
      advance(300)
      expect(button.clicks).toBe(0)

      // 2. Touch-only fallback contact without pointerdown also clears on top-level window blur.
      touch('touchstart', 2, 500)
      env.win.dispatchEvent(new Event('blur'))
      touch('touchend', 2, 540)
      advance(300)
      expect(button.clicks).toBe(0)

      // 3. A fresh tap after focus returns still recovers normally.
      touch('touchstart', 3, 900)
      touch('touchend', 3, 930)
      advance(300)
      expect(button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('a touch drag reported only by pointermove never recovers on touchend', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, x: number, at_ms: number) => {
      const finger = { identifier: id, clientX: x, clientY: 60 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: button, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }

    try {
      // 1. touchend without pointerup after pointermove-only drag away and back.
      env.pointer('pointerdown', {
        pointerId: 220, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 100, target: button,
      })
      touch('touchstart', 1, 40, 100)
      env.pointer('pointermove', { pointerId: 220, clientX: 100, clientY: 60 })
      touch('touchend', 1, 41, 140)
      advance(300)
      expect(button.clicks).toBe(0)
      env.pointer('pointerup', {
        pointerId: 220, clientX: 41, clientY: 60, timeStamp: 145, target: button,
      })

      // 2. pointerup before touchend after pointermove-only drag away and back.
      env.pointer('pointerdown', {
        pointerId: 221, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: 600, target: button,
      })
      touch('touchstart', 2, 40, 600)
      env.pointer('pointermove', { pointerId: 221, clientX: 100, clientY: 60 })
      env.pointer('pointerup', {
        pointerId: 221, clientX: 41, clientY: 60, timeStamp: 640, target: button,
      })
      touch('touchend', 2, 41, 645)
      advance(300)
      expect(button.clicks).toBe(0)

      // 3. A clean tap afterward still recovers.
      touch('touchstart', 3, 40, 1200)
      touch('touchend', 3, 40, 1240)
      advance(300)
      expect(button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('touchend recovers chrome fall-through and deduplicates against pointerup', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const chat = new MockControl(env.doc)
    Object.assign(chat, {
      getBoundingClientRect: () => ({
        left: 320, top: 50, right: 364, bottom: 94, width: 44, height: 44,
      }),
    })
    const canvas = new MockControl(env.doc)
    canvas.closest = (selector: string) => (selector === '.surface' ? canvas : null)
    Object.assign(env.doc, {
      querySelector: () => null,
      querySelectorAll: (selector: string) => (selector.includes('.rail') ? [] : [chat]),
    })
    env.point_to(canvas)

    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 340, clientY: 70 }
      const event = new Event(type)
      Object.defineProperties(event, {
        target: { value: canvas, configurable: true },
        touches: { value: type === 'touchstart' ? [finger] : [], configurable: true },
        changedTouches: { value: [finger], configurable: true },
        timeStamp: { value: at_ms, configurable: true },
      })
      env.doc.dispatchEvent(event)
    }

    try {
      // 1. touchend alone on a canvas fall-through recovers the chrome button.
      touch('touchstart', 1, 100)
      touch('touchend', 1, 130)
      advance(300)
      expect(chat.clicks).toBe(1)

      // 2. pointerup + touchend for one fall-through tap deduplicate to a single click.
      env.pointer('pointerdown', {
        pointerId: 230, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 340, clientY: 70, timeStamp: 1000, target: canvas,
      })
      touch('touchstart', 2, 1000)
      env.pointer('pointerup', {
        pointerId: 230, clientX: 340, clientY: 70, timeStamp: 1030, target: canvas,
      })
      touch('touchend', 2, 1035)
      advance(300)
      expect(chat.clicks).toBe(2)
    } finally {
      stop()
    }
  })
})

test('resets drifted root viewport on focusout, dialog/video close, and visualViewport', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const view = Object.assign(new EventTarget(), {
      offsetTop: 0, offsetLeft: 0, height: 844, width: 390, scale: 1,
    })
    Object.assign(env.win, { innerHeight: 844, scrollY: 0, scrollX: 0, visualViewport: view })
    const field = new MockControl(env.doc)
    field.closest = (selector: string) => (selector.includes('contenteditable') ? field : null)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    try {
      // 1. Blurring an editable field snaps root scroll immediately and again after settle.
      const out = new Event('focusout')
      Object.defineProperty(out, 'target', { value: field, configurable: true })
      env.doc.dispatchEvent(out)
      expect(env.scrolled.length).toBe(1)
      advance(360)
      expect(env.scrolled.length).toBe(2)

      // 2. Dialog close and webkitendfullscreen snap root scroll back to (0, 0).
      env.doc.dispatchEvent(new Event('close'))
      expect(env.scrolled.length).toBe(3)
      env.doc.dispatchEvent(new Event('webkitendfullscreen'))
      expect(env.scrolled.length).toBe(4)

      // 3. visualViewport scroll with keyboard open does NOT fight the keyboard.
      view.height = 500
      view.offsetTop = 64
      view.dispatchEvent(new Event('scroll'))
      expect(env.scrolled.length).toBe(4)

      // 4. Once keyboard closes with leftover offsetTop, visualViewport resize snaps to (0, 0).
      view.height = 844
      view.offsetTop = 64
      view.dispatchEvent(new Event('resize'))
      expect(env.scrolled.length).toBe(5)
    } finally {
      stop()
    }
  })
})

test('viewport repair does not fight an upward-shifted iOS keyboard', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const view = Object.assign(new EventTarget(), {
      offsetTop: 300, offsetLeft: 0, height: 544, width: 390, scale: 1,
    })
    Object.assign(env.win, { innerHeight: 844, scrollY: 0, scrollX: 0, visualViewport: view })
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)

    try {
      // iPhone geometry: offsetTop + height === innerHeight makes keyboard_covered_px() === 0.
      view.dispatchEvent(new Event('scroll'))
      view.dispatchEvent(new Event('resize'))
      expect(env.scrolled.length).toBe(0)

      // Overscroll and zoomed upward-shifted keyboard also keep viewport repair quiet.
      view.offsetTop = 305
      view.dispatchEvent(new Event('scroll'))
      view.scale = 2
      view.height = 272
      view.offsetTop = 300
      view.dispatchEvent(new Event('scroll'))
      expect(env.scrolled.length).toBe(0)

      // Settle timer after a close event does not fight an open upward-shifted keyboard.
      env.doc.dispatchEvent(new Event('close'))
      expect(env.scrolled.length).toBe(1)
      advance(360)
      expect(env.scrolled.length).toBe(1)

      // Once dismissed with leftover offsetTop, visualViewport resize snaps back to (0, 0).
      view.scale = 1
      view.height = 844
      view.offsetTop = 64
      view.dispatchEvent(new Event('resize'))
      expect(env.scrolled.length).toBe(2)
    } finally {
      stop()
    }
  })
})

test('pointer recovery ignores a finger tap that overlaps a Pencil on a video', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    const video = new (globalThis.HTMLVideoElement as new () => unknown)()
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const finger = (type: 'pointerdown' | 'pointerup', id: number, at_ms: number) => {
      env.pointer(type, {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target: button,
      })
    }
    const pen = (type: 'pointerdown' | 'pointerup', id: number, at_ms: number) => {
      env.pointer(type, {
        pointerId: id, pointerType: 'pen', isPrimary: true, button: 0,
        clientX: 300, clientY: 400, timeStamp: at_ms, target: video,
      })
    }
    try {
      pen('pointerdown', 200, 100)
      finger('pointerdown', 201, 120)
      finger('pointerup', 201, 140)
      advance(300)
      expect(button.clicks).toBe(0)
      pen('pointerup', 200, 160)

      finger('pointerdown', 202, 500)
      pen('pointerdown', 203, 510)
      pen('pointerup', 203, 520)
      finger('pointerup', 202, 540)
      advance(300)
      expect(button.clicks).toBe(0)

      finger('pointerdown', 204, 900)
      finger('pointerup', 204, 920)
      advance(300)
      expect(button.clicks).toBe(1)
    } finally {
      stop()
    }
  })
})

test('a second tap cancels its own pending recovery, not the first', () => {
  return with_env((env) => {
    const advance = fake_timers(env.win)
    const button = new MockControl(env.doc)
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const tap = (id: number, at_ms: number) => {
      env.pointer('pointerdown', {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target: button,
      })
      env.pointer('pointerup', {
        pointerId: id, clientX: 40, clientY: 60, timeStamp: at_ms + 20, target: button,
      })
    }
    try {
      tap(10, 100)
      advance(80)
      tap(11, 180)
      expect(browser_click(env.doc, button, 1)).toBe(true)
      expect(button.clicks).toBe(1)
      advance(190)
      expect(button.clicks).toBe(2)
      advance(100)
      expect(button.clicks).toBe(2)
    } finally {
      stop()
    }
  })
})

test('a late lift does not double press and a fresh lift still presses', async () => {
  const { lift_presses } = await import('./contacts')
  return with_env((env) => {
    const prev_html = globalThis.HTMLElement
    globalThis.HTMLElement = MockControl as unknown as typeof HTMLElement
    const advance = fake_timers(env.win)
    const target = new EventTarget()
    const button = Object.assign(new MockControl(env.doc), {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 44, bottom: 44 }),
    })
    button.click = () => {
      const event = new Event('click', { cancelable: true })
      Object.defineProperties(event, { target: { value: button }, detail: { value: 0 } })
      env.doc.dispatchEvent(event)
      if (!event.defaultPrevented) button.clicks += 1
    }
    env.point_to(button)
    const stop = touch_wake_install(env.doc as unknown as Document, 250, 500)
    const stop_lift = lift_presses(button as unknown as HTMLButtonElement)
    const pointer = (type: 'pointerdown' | 'pointerup', id: number, at_ms: number) => {
      env.pointer(type, {
        pointerId: id, pointerType: 'touch', isPrimary: true, button: 0,
        clientX: 40, clientY: 60, timeStamp: at_ms, target: button,
      })
    }
    const touch = (type: 'touchstart' | 'touchend', id: number, at_ms: number) => {
      const finger = { identifier: id, clientX: 40, clientY: 60 }
      const event = new Event(type, { cancelable: true })
      Object.defineProperties(event, {
        target: { value: button }, changedTouches: { value: [finger] },
        touches: { value: type === 'touchstart' ? [finger] : [] }, timeStamp: { value: at_ms },
      })
      env.doc.dispatchEvent(event)
      button.dispatchEvent(event)
    }
    try {
      pointer('pointerdown', 220, 1000)
      touch('touchstart', 1, 1000)
      pointer('pointerup', 220, 1050)
      advance(260)
      expect(button.clicks).toBe(1)
      touch('touchend', 1, 1350)
      expect(button.clicks).toBe(1)

      pointer('pointerdown', 221, 1400)
      touch('touchstart', 2, 1400)
      pointer('pointerup', 221, 1950)
      touch('touchend', 2, 1950)
      expect(button.clicks).toBe(2)
      advance(600)
      expect(button.clicks).toBe(2)
    } finally {
      stop_lift()
      stop()
      globalThis.HTMLElement = prev_html
    }
  })
})
