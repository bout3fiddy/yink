import { expect, test } from 'bun:test'
import { fold_in_place } from './motion'

function scroller_harness(initial_inline: string, css_padding = 0, initial_content = 1000) {
  const names = ['document', 'getComputedStyle'] as const
  const prior = names.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  const body = {}
  const listeners = new Set<() => void>()
  let content = initial_content
  const scroller = {
    parentElement: body,
    scrollTop: 400,
    clientHeight: 500,
    style: { paddingBottom: initial_inline },
    get computed_padding() {
      return this.style.paddingBottom ? parseFloat(this.style.paddingBottom) || 0 : css_padding
    },
    get scrollHeight() {
      return content + this.computed_padding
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
  const settle = () => {
    const most = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    if (scroller.scrollTop <= most) return
    scroller.scrollTop = most
    for (const run of [...listeners]) run()
  }
  return {
    scroller,
    listeners,
    child: () => ({ parentElement: scroller }) as unknown as HTMLElement,
    shrink(by: number) {
      content -= by
    },
    scroll_to(top: number, clamp = false) {
      scroller.scrollTop = top
      for (const run of [...listeners]) run()
      if (clamp) settle()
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

test('overlapping folds keep needed room as content shrinks and release at top', () => {
  const env = scroller_harness('')
  try {
    fold_in_place(env.child(), 300)
    env.shrink(300)
    expect(env.scroller.style.paddingBottom).toBe('200px')

    fold_in_place(env.child(), 300)
    env.shrink(300)
    expect(env.scroller.style.paddingBottom).toBe('500px')

    env.scroll_to(200, true)
    expect(env.scroller.scrollTop).toBe(200)
    expect(env.scroller.style.paddingBottom).toBe('300px')

    // Combined removals still need 200px at scrollTop 100, so scrollTop must not clamp to 0.
    env.scroll_to(100, true)
    expect(env.scroller.scrollTop).toBe(100)
    expect(env.scroller.style.paddingBottom).toBe('200px')

    // Scrolling to the top releases all kept padding and removes the scroll listener.
    env.scroll_to(50, true)
    expect(env.scroller.scrollTop).toBe(50)
    expect(env.scroller.style.paddingBottom).toBe('150px')

    env.scroll_to(0, true)
    expect(env.scroller.scrollTop).toBe(0)
    expect(env.scroller.style.paddingBottom).toBe('')
    expect(env.listeners.size).toBe(0)
  } finally {
    env.cleanup()
  }
})

test('shrinking folds preserve exact natural CSS padding without double-counting', () => {
  const env = scroller_harness('', 16, 984)
  try {
    fold_in_place(env.child(), 300)
    env.shrink(300)
    expect(env.scroller.style.paddingBottom).toBe('216px')

    fold_in_place(env.child(), 300)
    env.shrink(300)
    expect(env.scroller.style.paddingBottom).toBe('516px')

    env.scroll_to(100, true)
    expect(env.scroller.scrollTop).toBe(100)
    expect(env.scroller.style.paddingBottom).toBe('216px')

    env.scroll_to(0, true)
    expect(env.scroller.style.paddingBottom).toBe('')
    expect(env.listeners.size).toBe(0)
  } finally {
    env.cleanup()
  }
})

test('a fold deeper than scrollTop still releases padding at the top', () => {
  const env = scroller_harness('', 0, 600)
  env.scroller.scrollTop = 100
  try {
    fold_in_place(env.child(), 300)
    env.shrink(300)
    expect(env.scroller.style.paddingBottom).toBe('300px')

    env.scroll_to(50, true)
    expect(env.scroller.scrollTop).toBe(50)
    expect(env.scroller.style.paddingBottom).toBe('300px')

    env.scroll_to(0, true)
    expect(env.scroller.style.paddingBottom).toBe('')
    expect(env.listeners.size).toBe(0)
  } finally {
    env.cleanup()
  }
})
