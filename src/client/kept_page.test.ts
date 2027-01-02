import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import {
  kept_page_install, kept_watch, offer_take, page_renew, use_offer, watch_every_ms,
} from './kept_page'
import { page_holds } from './page_hold'

function Offered() {
  return createElement('i', null, use_offer())
}

const names = ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement',
  'HTMLTextAreaElement'] as const

function page_open() {
  const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const page = { reloads: 0, asked: [] as unknown[], ports: [] as MessagePort[] }
  const workers = Object.assign(new EventTarget(), {
    controller: {
      postMessage: (said: unknown, ports: MessagePort[] = []) => {
        page.asked.push(said)
        page.ports.push(...ports)
      },
    },
    ready: new Promise(() => undefined),
    startMessages() {},
  })
  const window = Object.assign(new EventTarget(), {
    location: { protocol: 'https:', search: '', reload: () => void (page.reloads += 1) },
    sessionStorage: { getItem: () => null, setItem() {} },
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms > 1000 ? 1e6 : 5),
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
  })
  const document = Object.assign(new EventTarget(), {
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { dataset: { boardGeneration: 'n1' } },
    querySelector: (): { content: string } | null => ({ content: '/assets/one.js' }),
  })
  class Nothing {}
  const values = [window, document, { serviceWorker: workers }, Nothing, Nothing, Nothing]
  names.forEach((name, at) =>
    Object.defineProperty(globalThis, name, { value: values[at], configurable: true }))
  return {
    page,
    touch: () => window.dispatchEvent(new Event('pointerdown')),
    tell: (board_page: string) =>
      workers.dispatchEvent(Object.assign(new Event('message'), { data: { board_page } })),
    close: () => {
      document.querySelector = () => null
      kept_page_install()
      names.forEach((name, at) => {
        if (before[at]) Object.defineProperty(globalThis, name, before[at])
        else delete (globalThis as Record<string, unknown>)[name]
      })
    },
  }
}

const shown = () => /<i>(\w+)<\/i>/.exec(renderToString(createElement(Offered)))![1]
const passed = (ms: number) => new Promise((done) => setTimeout(done, ms))

test('a page in use offers the newer build, saves first, and takes it on a press', async () => {
  const { page, touch, tell, close } = page_open()
  let held = false
  const release = page_holds(() => held)
  try {
    kept_page_install()
    expect(shown()).toBe('none')
    offer_take()
    expect(page.reloads).toBe(0)

    touch()
    tell('newer')
    expect(shown()).toBe('ready')
    expect(page.reloads).toBe(0)

    held = true
    offer_take()
    expect(shown()).toBe('saving')
    tell('newer')
    await passed(30)
    expect([shown(), page.reloads]).toEqual(['saving', 0])
    offer_take()
    held = false
    await passed(30)
    expect([shown(), page.reloads]).toEqual(['ready', 0])

    held = true
    offer_take()
    await passed(30)
    expect(page.reloads).toBe(0)
    held = false
    await passed(30)
    expect([shown(), page.reloads]).toEqual(['loading', 1])
    offer_take()
    expect(page.reloads).toBe(1)
  } finally {
    release()
    close()
  }
})

test('going from screen to screen does not put off asking after a newer build', () => {
  const { page, close } = page_open()
  const now = Date.now
  try {
    kept_page_install()
    const looks = () => page.asked.filter((said) => (said as { board_look?: true }).board_look)
    const opened = now()
    for (let at = 0; at <= watch_every_ms + 60_000; at += 30_000) {
      Date.now = () => opened + at
      kept_watch()()
    }
    expect(looks().length).toBe(1)
  } finally {
    Date.now = now
    close()
  }
})

test('a line found again soon after an opening still asks, once it may', () => {
  const { page, close } = page_open()
  const now = Date.now
  const later: { run: () => void; ms: number }[] = []
  Object.assign(window, {
    setTimeout: (run: () => void, ms: number) => later.push({ run, ms }),
    clearTimeout: (at: number) => void (later[at - 1] = { run: () => undefined, ms: 0 }),
  })
  const line = (at: string) => {
    document.documentElement.dataset.boardLine = at
    window.dispatchEvent(Object.assign(new Event('board-line'), { detail: { at } }))
  }
  const looks = () => page.asked.filter((said) => (said as { board_look?: true }).board_look)
  try {
    const opened = now()
    Date.now = () => opened
    kept_page_install()
    Date.now = () => opened + 12_000
    line('open')
    line('open')
    expect(looks().length).toBe(0)
    const waits = later.filter((one) => one.ms === 8_000)
    expect(waits.length).toBe(1)

    Date.now = () => opened + 20_000
    line('meeting')
    waits[0]!.run()
    expect(looks().length).toBe(0)
    line('open')
    expect(looks().length).toBe(1)
  } finally {
    Date.now = now
    close()
  }
})

test('a forward date step while hidden does not take the hand mark', () => {
  const { page, touch, tell, close } = page_open()
  const date_now = Date.now
  const perf_now = performance.now
  let wall_ms = 0
  let elapsed_ms = 0
  const sight = (state: string) => {
    Object.assign(document, { visibilityState: state })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  Date.now = () => date_now() + wall_ms
  performance.now = () => perf_now.call(performance) + elapsed_ms
  try {
    kept_page_install()
    touch()
    tell('newer')
    expect(page.reloads).toBe(0)

    sight('hidden')
    wall_ms = 45_000
    elapsed_ms = 5_000
    sight('visible')
    expect(page.reloads).toBe(0)

    sight('hidden')
    wall_ms += 45_000
    elapsed_ms += 45_000
    sight('visible')
    expect(page.reloads).toBe(1)
  } finally {
    Date.now = date_now
    performance.now = perf_now
    close()
  }
})

test('a backward date step does not stretch the page waits', () => {
  const { page, close } = page_open()
  const now = Date.now
  let wall = now()
  Date.now = () => wall
  const looks = () => page.asked.filter((said) => (said as { board_look?: true }).board_look)
  const sight = () => document.dispatchEvent(new Event('visibilitychange'))
  try {
    kept_page_install()
    wall += 30_000
    sight()
    expect(looks().length).toBe(1)

    wall -= 3_600_000
    wall += 30_000
    sight()
    expect(looks().length).toBe(2)
  } finally {
    Date.now = now
    close()
  }
})

test('a page on the computer itself asks again when come back to', async () => {
  const { page, close } = page_open()
  const date_now = Date.now
  const perf_now = performance.now
  const before = globalThis.fetch
  const parser_before = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser')
  let wall = 0
  let elapsed = 0
  let calls = 0
  class Parser {
    parseFromString() {
      return {
        documentElement: { dataset: { boardGeneration: 'n1' } },
        querySelector: () => ({ content: '/assets/two.js' }),
      }
    }
  }
  try {
    Object.assign(window.location, { protocol: 'http:' })
    Object.defineProperty(globalThis, 'DOMParser', { value: Parser, configurable: true })
    const base = date_now()
    Date.now = () => base + wall
    performance.now = () => perf_now.call(performance) + elapsed
    globalThis.fetch = Object.assign(
      async () => {
        calls += 1
        return new Response('<html data-board-generation="n1"></html>', {
          headers: { 'content-type': 'text/html' },
        })
      },
      { preconnect: before.preconnect },
    ) as typeof fetch
    const sight = (state: string) => {
      Object.assign(document, { visibilityState: state })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    kept_page_install()
    sight('hidden')
    wall += 60_000
    elapsed += 60_000
    sight('visible')
    await passed(20)
    expect(calls).toBe(1)
    expect(page.reloads).toBe(1)
  } finally {
    globalThis.fetch = before
    if (parser_before) Object.defineProperty(globalThis, 'DOMParser', parser_before)
    else delete (globalThis as Record<string, unknown>).DOMParser
    Date.now = date_now
    performance.now = perf_now
    close()
  }
})

test('Reload asks for the newest page, saves what is held, then loads, newer or not', async () => {
  const { page, touch, tell, close } = page_open()
  let held = true
  const release = page_holds(() => held)
  try {
    kept_page_install()
    touch()
    const asked_before = page.asked.length
    const renewed = page_renew()
    void page_renew()
    expect(page.asked.slice(asked_before)).toEqual([
      { board_shown: 'n1|/assets/one.js', board_look: true },
    ])
    tell('newer')
    await passed(30)
    expect(page.reloads).toBe(0)

    page.ports[0]!.postMessage({ board_looked: true })
    await renewed
    await passed(30)
    expect([shown(), page.reloads]).toEqual(['saving', 0])
    offer_take()
    held = false
    await passed(30)
    expect([shown(), page.reloads]).toEqual(['ready', 0])

    const again = page_renew()
    page.ports[1]!.postMessage({ board_looked: true })
    await again
    expect([shown(), page.reloads]).toEqual(['loading', 1])
  } finally {
    release()
    close()
  }
})

test('Reload loads the page it has when nothing answers in time', async () => {
  const { page, close } = page_open()
  const waits: { run: () => void; ms: number }[] = []
  Object.assign(window, {
    setTimeout: (run: () => void, ms: number) => waits.push({ run, ms }),
    clearTimeout: () => undefined,
  })
  try {
    kept_page_install()
    const renewed = page_renew()
    expect(page.reloads).toBe(0)
    waits.find(({ ms }) => ms === 15_000)!.run()
    await renewed
    expect(page.reloads).toBe(1)
  } finally {
    close()
  }
})

test('an automatic update waits for words open in a field', async () => {
  const { page, close } = page_open()
  const field = new (globalThis.HTMLTextAreaElement)() as HTMLTextAreaElement
  field.value = 'half-typed'
  Object.assign(document, { activeElement: field })
  try {
    const { reload_when_free } = await import('./kept_page')
    reload_when_free()
    expect(page.reloads).toBe(0)
    field.value = ''
    await passed(30)
    expect(page.reloads).toBe(1)
  } finally {
    close()
  }
})

test('a look asks again for the device code to be kept', () => {
  const { page, close } = page_open()
  const now = Date.now
  const code = 'a'.repeat(32)
  try {
    Object.assign(window.location, { search: `?device=${code}` })
    const opened = now()
    Date.now = () => opened
    kept_page_install()
    Date.now = () => opened + 30_000
    document.dispatchEvent(new Event('visibilitychange'))
    expect(page.asked).toContainEqual({
      board_shown: 'n1|/assets/one.js', board_look: true, board_keep: { code },
    })
  } finally {
    Date.now = now
    close()
  }
})

test('an automatic reload is not held by focused date and range controls', async () => {
  const { page, close } = page_open()
  class Control {
    value = ''
    type = 'text'
  }
  class Area {
    value = ''
  }
  Object.defineProperty(globalThis, 'HTMLInputElement', { configurable: true, value: Control })
  Object.defineProperty(globalThis, 'HTMLTextAreaElement', { configurable: true, value: Area })
  try {
    const { reload_when_free } = await import('./kept_page')
    const moved: boolean[] = []
    for (const [type, value] of [['date', '2026-01-02'], ['range', '50']] as const) {
      const control = new Control()
      control.type = type
      control.value = value
      Object.assign(document, { activeElement: control })
      const before = page.reloads
      reload_when_free()
      moved.push(page.reloads - before === 1)
      Object.assign(document, { activeElement: null })
    }
    expect(moved).toEqual([true, true])
  } finally {
    close()
  }
})

test('an away busy page keeps its real away time across a backward clock step', () => {
  const { page, touch, tell, close } = page_open()
  const date_now = Date.now
  const perf_now = performance.now
  let wall = date_now()
  let perf = perf_now()
  Date.now = () => wall
  performance.now = () => perf
  let held = true
  const release = page_holds(() => held)
  try {
    kept_page_install()
    touch()
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    perf += 5_000
    wall += 60_000
    wall -= 3_600_000
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    held = false
    tell('newer')
    expect(page.reloads).toBe(1)
  } finally {
    held = false
    release()
    Date.now = date_now
    performance.now = perf_now
    close()
  }
})
