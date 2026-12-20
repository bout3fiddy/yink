import { expect, test } from 'bun:test'
import { pencil_chat_boundary } from './pencil_contact'

type BoundaryParams = Parameters<typeof pencil_chat_boundary>

function boundary_harness(
  board: { right: number; bottom: number },
  drawer: { offsetWidth: number; offsetHeight: number; rect?: { left: number; top: number } },
) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  let notify: (() => void) | null = null
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(run: () => void) {
        notify = run
      }
      observe() {}
      disconnect() {}
    },
  })
  const heard = new Map<string, (event: unknown) => void>()
  let completed = 0
  const editor = {
    isIn: (state: string) => state === 'draw.drawing',
    complete: () => completed++,
    on: (name: string, run: (event: unknown) => void) => heard.set(name, run),
    off: () => {},
  }
  const board_el = { getBoundingClientRect: () => board }
  const drawer_el = {
    get offsetWidth() {
      return drawer.offsetWidth
    },
    get offsetHeight() {
      return drawer.offsetHeight
    },
    getBoundingClientRect: () => drawer.rect ?? { left: 0, top: 0 },
  }
  const stop = pencil_chat_boundary(
    editor as unknown as BoundaryParams[0],
    drawer_el as unknown as BoundaryParams[1],
    board_el as unknown as BoundaryParams[2],
  )
  const move = (x: number, y: number) =>
    heard.get('before-event')!({
      type: 'pointer',
      isPen: true,
      name: 'pointer_move',
      point: { x, y },
    })
  return {
    move,
    resize: () => notify?.(),
    completed: () => completed,
    cleanup() {
      stop()
      if (prior) Object.defineProperty(globalThis, 'ResizeObserver', prior)
      else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    },
  }
}

// On a phone the open chat is a full-width bottom sheet. Pen samples on the exposed canvas
// above the sheet keep drawing, while samples on the sheet finish the stroke.
test('phone bottom sheet keeps exposed canvas strokes and ends strokes over the sheet', () => {
  // 375x812 board with a half-height sheet (438px tall) still sliding in from the foot.
  const drawer = { offsetWidth: 375, offsetHeight: 438, rect: { left: 0, top: 812 } }
  const run = boundary_harness({ right: 375, bottom: 812 }, drawer)
  try {
    run.move(200, 100)
    run.move(200, 373)
    expect(run.completed()).toBe(0)

    run.move(200, 374)
    expect(run.completed()).toBe(1)

    // Raised to full height, the sheet covers the board; lowered again, the top is exposed.
    drawer.offsetHeight = 812
    run.resize()
    run.move(200, 100)
    expect(run.completed()).toBe(2)

    drawer.offsetHeight = 438
    run.resize()
    run.move(200, 100)
    expect(run.completed()).toBe(2)
  } finally {
    run.cleanup()
  }
})

// On a wide board the right-hand drawer opens with a translate animation. Using layout size
// from the board's edges finds the resting boundary even during the opening slide.
test('wide right-hand drawer uses resting layout edge even while sliding in', () => {
  const drawer = { offsetWidth: 380, offsetHeight: 768, rect: { left: 1024, top: 0 } }
  const run = boundary_harness({ right: 1024, bottom: 768 }, drawer)
  try {
    run.move(643, 300)
    expect(run.completed()).toBe(0)

    run.move(644, 300)
    expect(run.completed()).toBe(1)
  } finally {
    run.cleanup()
  }
})
