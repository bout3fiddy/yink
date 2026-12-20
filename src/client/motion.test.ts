import { expect, test } from 'bun:test'
import { fold_in_place } from './motion'

function scroller_harness(initial_inline: string, css_padding = 0) {
  const names = ['document', 'getComputedStyle'] as const
  const prior = names.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  const body = {}
  const listeners = new Set<() => void>()
  const scroller = {
    parentElement: body,
    scrollTop: 400,
    clientHeight: 500,
    style: { paddingBottom: initial_inline },
    get computed_padding() {
      return this.style.paddingBottom ? parseFloat(this.style.paddingBottom) || 0 : css_padding
    },
    get scrollHeight() {
      return 1000 + this.computed_padding
    },
    addEventListener(type: string, run: () => void) {
      if (type === 'scroll') listeners.add(run)
    },
    removeEventListener(type: string, run: () => void) {
      if (type === 'scroll') listeners.delete(run)
    },
  }
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { body, documentElement: {} },
  })
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: (element: unknown) => ({
      overflowY: element === scroller ? 'auto' : 'visible',
      paddingBottom: element === scroller ? `${scroller.computed_padding}px` : '0px',
    }),
  })
  return {
    scroller,
    listeners,
    child: () => ({ parentElement: scroller }) as unknown as HTMLElement,
    scroll_to(top: number) {
      scroller.scrollTop = top
      for (const run of [...listeners]) run()
    },
    cleanup() {
      for (const [name, descriptor] of prior) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor)
        else Reflect.deleteProperty(globalThis, name)
      }
    },
  }
}

// Overlapping folds on one scroller share one baseline and give back their room as each is
// scrolled past, restoring the original inline padding with no lingering listener.
test('fold_in_place gives back overlapping folds room and restores baseline', () => {
  const env = scroller_harness('0px')
  try {
    fold_in_place(env.child(), 300)
    expect(env.scroller.style.paddingBottom).toBe('200px')

    fold_in_place(env.child(), 600)
    expect(env.scroller.style.paddingBottom).toBe('500px')

    // Scrolling past the first fold releases only its 200px; the second still holds 300px.
    env.scroll_to(150)
    expect(env.scroller.style.paddingBottom).toBe('300px')
    expect(env.listeners.size).toBeGreaterThan(0)

    // Scrolling past the second restores the original inline value and drops the listener.
    env.scroll_to(100)
    expect(env.scroller.style.paddingBottom).toBe('0px')
    expect(env.listeners.size).toBe(0)
  } finally {
    env.cleanup()
  }
})

test('fold_in_place restores empty inline padding and starts fresh on later folds', () => {
  const env = scroller_harness('', 16)
  try {
    fold_in_place(env.child(), 300)
    fold_in_place(env.child(), 600)
    expect(env.scroller.style.paddingBottom).toBe('500px')

    env.scroll_to(100)
    expect(env.scroller.style.paddingBottom).toBe('')
    expect(env.listeners.size).toBe(0)

    env.scroller.scrollTop = 400
    fold_in_place(env.child(), 250)
    expect(env.scroller.style.paddingBottom).toBe('150px')
    env.scroll_to(250)
    expect(env.scroller.style.paddingBottom).toBe('')
    expect(env.listeners.size).toBe(0)
  } finally {
    env.cleanup()
  }
})
