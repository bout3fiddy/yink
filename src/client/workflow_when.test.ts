import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Workflow } from '../shared/workflows'
import { browser_install, root_container } from './todo_sheet.test'
import { WhenChoices } from './workflow_when'

const workflow = { id: '000000000000000a', name: 'Digest', schedule: null } as Workflow
type Way = 'ok' | 'fail' | 'hold' | 'hold_fail'
function press(root: ReturnType<typeof createRoot>, text: string) {
  const found: (() => void)[] = []
  const walk = (node: ReturnType<typeof root_container>) => {
    const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))
    const props = key ? (node as unknown as Record<string, { onClick?: () => void }>)[key]! : null
    if (props?.onClick && node.textContent.includes(text)) found.push(props.onClick)
    node.childNodes.forEach(walk)
  }
  walk(root_container(root))
  return act(async () => found.at(-1)!())
}

async function used(way: Way, change = false) {
  const env = browser_install()
  const proto = Object.getPrototypeOf(env.doc.createElement('DIV')) as Record<string, unknown>
  Object.defineProperty(proto, 'firstElementChild', {
    configurable: true,
    get(this: { childNodes: { nodeType: number }[] }) {
      return this.childNodes.find((child) => child.nodeType === 1) ?? null
    },
  })
  Object.assign(proto, {
    getAnimations: () => [],
    getBoundingClientRect: () => ({ height: 0, width: 0 }),
  })
  const waiting: (() => void)[] = [], saved: string[] = []
  let next: Way = 'ok'
  const fetch0 = globalThis.fetch, resize0 = globalThis.ResizeObserver
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({})
    const taken = next
    next = 'ok'
    const asked = JSON.parse(String(init.body)) as { schedule: { days: number[] } }
    const days = asked.schedule.days.length === 7 ? 'every day' : 'weekdays'
    if (!taken.includes('fail')) saved.push(days)
    if (taken.startsWith('hold')) await new Promise<void>((ok) => waiting.push(ok))
    if (taken.includes('fail')) throw new TypeError('offline')
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(WhenChoices, {
      workflow,
      sheet: { open: true, close() {}, pull: false, away() {}, turned: false, line: null },
      done() {},
    })))
    await press(root, 'On a schedule')
    next = way
    await press(root, 'Done')
    if (change) await press(root, 'weekday')
    if (change) await press(root, 'Every day')
    await act(async () => root.unmount())
    await act(async () => {
      for (const go of waiting.splice(0)) go()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    return saved.join(', ')
  } finally {
    globalThis.fetch = fetch0
    globalThis.ResizeObserver = resize0
    env.restore()
  }
}

test('what the sheet showed last is saved once, however its Done went', async () => {
  expect(await used('fail')).toBe('weekdays')
  expect(await used('hold', true)).toBe('weekdays, every day')
  expect(await used('hold_fail')).toBe('weekdays')
}, 60_000)

test('a retired panel does not put its schedule over one saved after it', async () => {
  const env = browser_install()
  const proto = Object.getPrototypeOf(env.doc.createElement('DIV')) as Record<string, unknown>
  Object.defineProperty(proto, 'firstElementChild', {
    configurable: true,
    get(this: { childNodes: { nodeType: number }[] }) {
      return this.childNodes.find((child) => child.nodeType === 1) ?? null
    },
  })
  Object.assign(proto, {
    getAnimations: () => [],
    getBoundingClientRect: () => ({ height: 0, width: 0 }),
  })
  const waiting: (() => void)[] = [], saved: string[] = []
  let posts = 0
  const fetch0 = globalThis.fetch, resize0 = globalThis.ResizeObserver
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({})
    posts += 1
    const asked = JSON.parse(String(init.body)) as { schedule: { days: number[] } }
    const days = asked.schedule.days.length === 7 ? 'every day' : 'weekends'
    if (posts > 1) {
      saved.push(days)
      return Response.json({})
    }
    await new Promise<void>((ok) => waiting.push(ok))
    throw new TypeError('offline')
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const panel = (open: boolean) =>
    createElement(WhenChoices, {
      workflow,
      sheet: { open, close() {}, pull: false, away() {}, turned: false, line: null },
      done() {},
    })
  const roots: ReturnType<typeof createRoot>[] = []
  const opened = async (open: boolean) => {
    const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
    roots.push(root)
    await act(async () => root.render(panel(open)))
    return root
  }
  try {
    const first = await opened(true)
    await press(first, 'On a schedule')
    await press(first, 'weekday')
    await press(first, 'Every day')
    await act(async () => first.render(panel(false)))
    roots.pop()
    await act(async () => first.unmount())
    const second = await opened(true)
    await press(second, 'On a schedule')
    await press(second, 'weekday')
    await press(second, 'Weekends')
    await press(second, 'Done')
    await act(async () => {
      for (const go of waiting.splice(0)) go()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(saved).toEqual(['weekends'])
  } finally {
    for (const root of roots) await act(async () => root.unmount())
    globalThis.fetch = fetch0
    globalThis.ResizeObserver = resize0
    env.restore()
  }
})

function stub(env: ReturnType<typeof browser_install>) {
  const proto = Object.getPrototypeOf(env.doc.createElement('DIV')) as Record<string, unknown>
  Object.defineProperty(proto, 'firstElementChild', {
    configurable: true,
    get(this: { childNodes: { nodeType: number }[] }) {
      return this.childNodes.find((child) => child.nodeType === 1) ?? null
    },
  })
  Object.assign(proto, {
    getAnimations: () => [],
    getBoundingClientRect: () => ({ height: 0, width: 0 }),
  })
}

test('a retired panel yields its retry while a newer save is pending', async () => {
  const env = browser_install()
  stub(env)
  const wf = { ...workflow, id: '000000000000000b' }
  let applied: number[] = [], posts = 0
  let fail: (error: unknown) => void = () => {}
  let answer: () => void = () => {}
  const failing = new Promise<Response>((_, reject) => (fail = reject))
  const newest = new Promise<Response>((ok) => (answer = () => ok(Response.json({}))))
  const fetch0 = globalThis.fetch, resize0 = globalThis.ResizeObserver
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({})
    posts += 1
    if (posts === 1) return failing
    const asked = JSON.parse(String(init.body)) as { schedule: { days: number[] } }
    applied = asked.schedule.days
    return posts === 2 ? newest : Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const panel = (open: boolean) =>
    createElement(WhenChoices, {
      workflow: wf,
      sheet: { open, close() {}, pull: false, away() {}, turned: false, line: null },
      done() {},
    })
  const roots: ReturnType<typeof createRoot>[] = []
  const opened = async () => {
    const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
    roots.push(root)
    await act(async () => root.render(panel(true)))
    return root
  }
  const settle = (go: () => void) =>
    act(async () => {
      go()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  try {
    const old = await opened()
    await press(old, 'On a schedule')
    await press(old, 'weekday')
    await press(old, 'Every day')
    await act(async () => old.render(panel(false)))
    roots.pop()
    await act(async () => old.unmount())
    const next = await opened()
    await press(next, 'On a schedule')
    await press(next, 'weekday')
    await press(next, 'Weekends')
    await press(next, 'Done')
    await act(async () => next.render(panel(false)))
    await settle(() => fail(new TypeError('offline')))
    expect(applied).toEqual([0, 6])
    await settle(answer)
  } finally {
    for (const root of roots) await act(async () => root.unmount())
    globalThis.fetch = fetch0
    globalThis.ResizeObserver = resize0
    env.restore()
  }
})

test('an older write arriving after the corrective does not win', async () => {
  const env = browser_install()
  stub(env)
  const wf = { ...workflow, id: '000000000000000c' }
  let applied: number[] = [], first: number[] = []
  let release: () => void = () => {}
  let posts = 0
  const held = new Promise<Response>((ok) => {
    release = () => {
      applied = first
      ok(Response.json({}))
    }
  })
  const fetch0 = globalThis.fetch, resize0 = globalThis.ResizeObserver
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({})
    posts += 1
    const asked = JSON.parse(String(init.body)) as { schedule: { days: number[] } }
    if (posts === 1) {
      first = asked.schedule.days
      return held
    }
    applied = asked.schedule.days
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const sheet = (open: boolean) =>
    createElement(WhenChoices, {
      workflow: wf,
      sheet: { open, close() {}, pull: false, away() {}, turned: false, line: null },
      done() {},
    })
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(sheet(true)))
    await press(root, 'On a schedule')
    await press(root, 'weekday')
    await press(root, 'Every day')
    await press(root, 'Done')
    await press(root, 'Weekends')
    await act(async () => root.render(sheet(false)))
    await act(async () => {
      release()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(applied).toEqual([0, 6])
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch0
    globalThis.ResizeObserver = resize0
    env.restore()
  }
})

test('the agent’s done line stands under its own word, not as the screen’s hint', async () => {
  const env = browser_install()
  stub(env)
  const wf = {
    id: '000000000000000d',
    name: 'Digest',
    schedule: {
      days: [1, 2, 3, 4, 5],
      minute: 9 * 60,
      due_ms: 0,
      on: true,
      from: null,
      until: null,
    },
    done_means: 'Every page loads in a second.',
  } as unknown as Workflow
  const resize0 = globalThis.ResizeObserver
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () =>
      root.render(
        createElement(WhenChoices, {
          workflow: wf,
          sheet: { open: true, close() {}, pull: false, away() {}, turned: false, line: null },
          done() {},
        }),
      ),
    )
    await press(root, 'no end')
    let radio: ReturnType<typeof root_container> | null = null
    const walk = (node: ReturnType<typeof root_container>) => {
      if (node.attributes.role === 'radio' && node.textContent.includes('When it’s done')) {
        radio = node
      }
      node.childNodes.forEach(walk)
    }
    walk(root_container(root))
    expect(radio).not.toBeNull()
    const parts: string[] = []
    const classes = (node: ReturnType<typeof root_container>) => {
      const named = node as unknown as { className?: string }
      return `${named.className ?? ''} ${node.attributes.class ?? ''}`
    }
    const has = (node: ReturnType<typeof root_container>, name: string) =>
      classes(node).split(/\s+/u).includes(name)
    const collect = (node: ReturnType<typeof root_container>) => {
      if (has(node, 'workflow-when__hint')) parts.push(`hint:${node.textContent}`)
      if (has(node, 'chat-text')) parts.push(`agent:${node.textContent}`)
      node.childNodes.forEach(collect)
    }
    collect(radio!)
    expect(parts).toContain('hint:Its agent says when')
    expect(parts).toContain('agent:Every page loads in a second.')
  } finally {
    await act(async () => root.unmount())
    globalThis.ResizeObserver = resize0
    env.restore()
  }
})

test('a lost switch answer is put right when the sheet is put away', async () => {
  const env = browser_install()
  stub(env)
  const wf = {
    ...workflow,
    id: '000000000000000e',
    schedule: {
      days: [1, 2, 3, 4, 5],
      minute: 540,
      due_ms: Date.now() + 60_000,
      on: false,
      from: null,
      until: null,
    },
  } as Workflow
  let on = false
  let first = true
  const posts: unknown[] = []
  const fetch0 = globalThis.fetch
  const resize0 = globalThis.ResizeObserver
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({})
    const body = JSON.parse(String(init.body)) as { scheduled?: boolean }
    posts.push(body)
    if (first) {
      first = false
      if (body.scheduled !== undefined) on = body.scheduled
      throw new TypeError('offline')
    }
    if (body.scheduled !== undefined) on = body.scheduled
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const sheet = (open: boolean) =>
    createElement(WhenChoices, {
      workflow: wf,
      sheet: { open, close() {}, pull: false, away() {}, turned: false, line: null },
      done() {},
    })
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(sheet(true)))
    await press(root, 'On a schedule')
    await press(root, 'Done')
    await press(root, 'On a schedule')
    await act(async () => root.render(sheet(false)))
    expect(on).toBe(false)
    expect(posts).toHaveLength(2)
    expect(posts[1]).toEqual({ action: 'change', id: wf.id, scheduled: false })
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch0
    globalThis.ResizeObserver = resize0
    env.restore()
  }
})

function press_back(root: ReturnType<typeof createRoot>) {
  const found: (() => void)[] = []
  const walk = (node: ReturnType<typeof root_container>) => {
    const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))
    const props = key ? (node as unknown as Record<string, { onClick?: () => void }>)[key]! : null
    const where = (node as unknown as { attributes: Record<string, string> }).attributes
    if (props?.onClick && where['aria-label'] === 'Back') found.push(props.onClick)
    node.childNodes.forEach(walk)
  }
  walk(root_container(root))
  return act(async () => found.at(-1)!())
}

test('a queued Back save from a retired panel yields to a save begun after it', async () => {
  const env = browser_install()
  stub(env)
  const wf = { ...workflow, id: '000000000000000f' }
  let weekends = 0
  let posts = 0
  let answer: () => void = () => {}
  const held = new Promise<Response>((_, reject) => {
    answer = () => reject(new TypeError('offline'))
  })
  const fetch0 = globalThis.fetch
  const resize0 = globalThis.ResizeObserver
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({})
    posts += 1
    if (posts === 1) return held
    const asked = JSON.parse(String(init.body)) as { schedule?: { days: number[] } }
    if (asked.schedule?.days.join() === '0,6') weekends += 1
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const sheet = (open: boolean) =>
    createElement(WhenChoices, {
      workflow: wf,
      sheet: { open, close() {}, pull: false, away() {}, turned: false, line: null },
      done() {},
    })
  const roots: ReturnType<typeof createRoot>[] = []
  const opened = async (open: boolean) => {
    const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
    roots.push(root)
    await act(async () => root.render(sheet(open)))
    return root
  }
  try {
    const first = await opened(true)
    await press(first, 'On a schedule')
    await press(first, 'weekday')
    await press(first, 'Weekends')
    await press(first, 'Done')
    await press_back(first)
    await act(async () => first.render(sheet(false)))
    roots.pop()
    await act(async () => first.unmount())
    const second = await opened(true)
    await press(second, 'On a schedule')
    await press(second, 'weekday')
    await press(second, 'Weekends')
    await act(async () => second.render(sheet(false)))
    await act(async () => {
      answer()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(weekends).toBe(1)
  } finally {
    for (const root of roots) await act(async () => root.unmount())
    globalThis.fetch = fetch0
    globalThis.ResizeObserver = resize0
    env.restore()
  }
})




type Node = ReturnType<typeof root_container>

function find_node(root: ReturnType<typeof createRoot>, test: (node: Node) => boolean) {
  const found: Node[] = []
  const walk = (node: Node) => {
    if (test(node)) found.push(node)
    node.childNodes.forEach(walk)
  }
  walk(root_container(root))
  return found.at(-1) ?? null
}

function node_events(node: Node) {
  const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))!
  return (node as unknown as Record<string, Record<string, (event: never) => void>>)[key]!
}

test('a right press leaves a workflow day unpainted while a primary press paints', async () => {
  const env = browser_install()
  const resize0 = globalThis.ResizeObserver
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  stub(env)
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    const sheet = { open: true, close() {}, pull: false, away() {}, turned: false, line: null }
    await act(async () =>
      root.render(createElement(WhenChoices, { workflow, sheet, done() {} })),
    )
    await press(root, 'On a schedule')
    await press(root, 'weekday')
    const week = find_node(root, (node) => node.attributes['aria-label'] === 'Days')!
    const days = ['1', '2', '3', '4'].map((day) =>
      find_node(root, (node) => node.attributes['data-day'] === day)!)
    const painted = (day: number) => days[day - 1]!.attributes['aria-pressed']
    expect(days.map((_, day) => painted(day + 1))).toEqual(['true', 'true', 'true', 'true'])
    let under = '1'
    Object.assign(env.doc, {
      elementFromPoint: () => ({
        closest: (selector: string) =>
          selector === '[data-day]' ? { dataset: { day: under } } : null,
      }),
    })
    const fire = (name: string, event: unknown) =>
      act(async () => node_events(week)[name]!(event as never))
    const down = (pointerId: number, button: number, primary = true) =>
      fire('onPointerDown', {
        pointerId, button, buttons: button === 0 ? 1 : 2, isPrimary: primary,
        clientX: 10, clientY: 10, currentTarget: { setPointerCapture() {} },
      })
    const move = (pointerId: number) => fire('onPointerMove', { pointerId })
    const up = (pointerId: number) => fire('onPointerUp', { pointerId })
    await down(2, 2)
    await up(2)
    await down(3, 0, false)
    expect(painted(1)).toBe('true')
    await down(1, 0)
    expect(painted(1)).toBe('false')
    under = '2'
    await move(2)
    expect(painted(2)).toBe('true')
    await move(1)
    expect(painted(2)).toBe('false')
    await up(2)
    under = '3'
    await move(1)
    expect(painted(3)).toBe('false')
    await up(1)
    under = '4'
    await move(1)
    expect(painted(4)).toBe('true')
  } finally {
    await act(async () => root.unmount())
    globalThis.ResizeObserver = resize0
    env.restore()
  }
})

test('closing after another device changed the days puts the shown days back', async () => {
  const env = browser_install()
  stub(env)
  const id = '000000000000001a'
  const panel = (days: number[], on: boolean, open: boolean) =>
    createElement(WhenChoices, {
      workflow: {
        id,
        name: 'Digest',
        schedule: {
          days,
          minute: 540,
          due_ms: Date.now() + 60_000,
          on,
          from: null,
          until: null,
        },
      } as unknown as Workflow,
      sheet: { open, close() {}, pull: false, away() {}, turned: false, line: null },
      done() {},
    })
  const server = { on: false, days: [1, 2, 3, 4, 5] }
  let answer: () => void = () => {}
  const held = new Promise<Response>((ok) => {
    answer = () => {
      server.on = true
      ok(Response.json({}))
    }
  })
  let posts = 0
  const fetch0 = globalThis.fetch
  const resize0 = globalThis.ResizeObserver
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({})
    posts += 1
    if (posts === 1) return held
    const body = JSON.parse(String(init.body)) as {
      scheduled?: boolean
      schedule?: { on: boolean; days: number[] }
    }
    if (body.schedule !== undefined) {
      server.on = body.schedule.on
      server.days = [...body.schedule.days]
    }
    if (body.scheduled !== undefined) server.on = body.scheduled
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(panel([1, 2, 3, 4, 5], false, true)))
    await press(root, 'On a schedule')
    await press(root, 'Done')
    server.days = [0, 6]
    await act(async () => root.render(panel([0, 6], false, true)))
    await act(async () => root.render(panel([0, 6], false, false)))
    await act(async () => {
      answer()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(server.days).toEqual([1, 2, 3, 4, 5])
    expect(server.on).toBe(true)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch0
    globalThis.ResizeObserver = resize0
    env.restore()
  }
})
