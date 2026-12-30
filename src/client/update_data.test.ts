import { expect, test } from 'bun:test'
import { update_read } from './update_data'

for (const fresh of [false, true]) {
  test('leaving cancels ' + (fresh ? 'a fresh update' : 'the Settings dot'), async () => {
    const before = globalThis.fetch
    const leave = new AbortController()
    const seen: AbortSignal[] = []
    const read = async (_: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init!.signal!)
      return Response.json({ version: '1', latest: '2', refused: null, state: 'idle' })
    }
    globalThis.fetch = Object.assign(read, { preconnect: before.preconnect })
    try {
      const waiting = update_read(fresh, leave.signal)
      leave.abort()
      expect(seen).toHaveLength(1)
      expect(seen[0]!.aborted).toBe(true)
      expect(await waiting).toBeNull()
    } finally {
      globalThis.fetch = before
    }
  })
}


import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { page_holds } from './page_hold'
import { browser_install } from './todo_sheet.test'
import { use_update } from './update_data'

type Api = ReturnType<typeof use_update>

test('a finished Mac update waits for a held page before reloading', async () => {
  const env = browser_install()
  const timers = new Map<number, { run: () => void; every: boolean }>()
  let next = 1
  let reloads = 0
  const win = globalThis.window as unknown as {
    setInterval: (run: () => void) => number
    clearInterval: (id: number) => void
    setTimeout: (run: () => void) => number
    clearTimeout: (id: number) => void
    location: { reload: () => void }
  }
  win.setInterval = (run) => { const id = next++; timers.set(id, { run, every: true }); return id }
  win.clearInterval = (id) => void timers.delete(id)
  win.setTimeout = (run) => { const id = next++; timers.set(id, { run, every: false }); return id }
  win.clearTimeout = (id) => void timers.delete(id)
  win.location = { reload: () => void (reloads += 1) }
  const tick = () => {
    for (const [id, timer] of [...timers]) {
      if (!timer.every) timers.delete(id)
      timer.run()
    }
  }
  const flush = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
  })
  let version = '1'
  let state: 'idle' | 'updating' | 'done' = 'idle'
  const before = globalThis.fetch
  globalThis.fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        state = 'updating'
        return new Response('', { status: 200 })
      }
      return Response.json({ version, latest: '2', refused: null, state })
    },
    { preconnect: before.preconnect },
  ) as typeof fetch
  const seen: { api: Api | null } = { api: null }
  function Harness() {
    seen.api = use_update()
    return null
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  let release = () => {}
  try {
    await act(async () => root.render(createElement(Harness)))
    await flush()
    await act(async () => { await seen.api!.start() })
    await flush()
    release = page_holds(() => true)
    version = '2'
    state = 'done'
    tick()
    await flush()
    expect(reloads).toBe(0)
    release()
    tick()
    await flush()
    expect(reloads).toBe(1)
  } finally {
    release()
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})

test('a started update with no board answer fails and stops asking', async () => {
  const env = browser_install()
  const timers = new Map<number, { run: () => void; every: boolean }>()
  let next = 1
  const win = globalThis.window as unknown as {
    setInterval: (run: () => void) => number
    clearInterval: (id: number) => void
    setTimeout: (run: () => void) => number
    clearTimeout: (id: number) => void
  }
  win.setInterval = (run) => { const id = next++; timers.set(id, { run, every: true }); return id }
  win.clearInterval = (id) => void timers.delete(id)
  win.setTimeout = (run) => { const id = next++; timers.set(id, { run, every: false }); return id }
  win.clearTimeout = (id) => void timers.delete(id)
  const tick = () => {
    for (const [id, timer] of [...timers]) {
      if (!timer.every) timers.delete(id)
      timer.run()
    }
  }
  const flush = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
  })
  let asks = 0
  let gone = false
  const before = globalThis.fetch
  globalThis.fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Response.json({ version: '1', latest: '2', state: 'updating' })
      }
      asks += 1
      if (gone) throw new TypeError('no board')
      return Response.json({ version: '1', latest: '2', refused: null, state: 'updating' })
    },
    { preconnect: before.preconnect },
  ) as typeof fetch
  const seen: { api: Api | null } = { api: null }
  function Harness() {
    seen.api = use_update()
    return null
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    await flush()
    gone = true
    await act(async () => { await seen.api!.start() })
    await flush()
    for (let turn = 0; turn < 330; turn += 1) {
      gone = turn < 100
      tick()
      await flush()
    }
    expect(seen.api!.update?.state).toBe('failed')
    expect(seen.api!.update?.words).not.toBeNull()
    const asked = asks
    for (let turn = 0; turn < 10; turn += 1) {
      tick()
      await flush()
    }
    expect(asks).toBe(asked)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})

test('a failed first update check is asked again and recovers on Settings', async () => {
  const env = browser_install()
  const timers = new Map<number, { run: () => void; every: boolean }>()
  let next = 1
  const win = globalThis.window as unknown as {
    setInterval: (run: () => void) => number
    clearInterval: (id: number) => void
    setTimeout: (run: () => void) => number
    clearTimeout: (id: number) => void
  }
  win.setInterval = (run) => { const id = next++; timers.set(id, { run, every: true }); return id }
  win.clearInterval = (id) => void timers.delete(id)
  win.setTimeout = (run) => { const id = next++; timers.set(id, { run, every: false }); return id }
  win.clearTimeout = (id) => void timers.delete(id)
  const tick = () => {
    for (const [id, timer] of [...timers]) {
      if (!timer.every) timers.delete(id)
      timer.run()
    }
  }
  const flush = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
  })
  let asks = 0
  let down = true
  const before = globalThis.fetch
  globalThis.fetch = Object.assign(
    async () => {
      asks += 1
      if (down) throw new TypeError('no board')
      return Response.json({ version: '1', latest: '2', refused: null, state: 'idle' })
    },
    { preconnect: before.preconnect },
  ) as typeof fetch
  const seen: { api: Api | null } = { api: null }
  function Harness() {
    seen.api = use_update()
    return null
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    await flush()
    expect(seen.api!.update).toBeNull()
    down = false
    for (let turn = 0; turn < 40; turn += 1) {
      tick()
      await flush()
    }
    expect(asks).toBeGreaterThan(1)
    expect(seen.api!.update?.latest).toBe('2')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})

test('an open update view keeps the board answer past the poll bound', async () => {
  const env = browser_install()
  const timers = new Map<number, { run: () => void; every: boolean }>()
  let next = 1
  let reloads = 0
  const win = globalThis.window as unknown as {
    setInterval: (run: () => void) => number
    clearInterval: (id: number) => void
    setTimeout: (run: () => void) => number
    clearTimeout: (id: number) => void
    location: { reload: () => void }
  }
  win.setInterval = (run) => { const id = next++; timers.set(id, { run, every: true }); return id }
  win.clearInterval = (id) => void timers.delete(id)
  win.setTimeout = (run) => { const id = next++; timers.set(id, { run, every: false }); return id }
  win.clearTimeout = (id) => void timers.delete(id)
  win.location = { reload: () => void (reloads += 1) }
  const tick = () => {
    for (const [id, timer] of [...timers]) {
      if (!timer.every) timers.delete(id)
      timer.run()
    }
  }
  const flush = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
  })
  let version = '1'
  let state: 'updating' | 'done' = 'updating'
  const before = globalThis.fetch
  globalThis.fetch = Object.assign(
    async () => Response.json({ version, latest: '2', refused: null, state }),
    { preconnect: before.preconnect },
  ) as typeof fetch
  const seen: { api: Api | null } = { api: null }
  function Harness() {
    seen.api = use_update()
    return null
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    await flush()
    expect(seen.api!.update?.state).toBe('updating')
    for (let turn = 0; turn < 310; turn += 1) {
      tick()
      await flush()
    }
    expect(seen.api!.update?.state).toBe('updating')
    version = '2'
    state = 'done'
    tick()
    await flush()
    expect(reloads).toBe(1)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})

import { use_update_waiting } from './update_data'

test('the open Settings dot asks again after its check gives up and recovers', async () => {
  const env = browser_install()
  const timers = new Map<number, { run: () => void; every: boolean }>()
  let next = 1
  const win = globalThis.window as unknown as {
    setInterval: (run: () => void) => number
    clearInterval: (id: number) => void
    setTimeout: (run: () => void) => number
    clearTimeout: (id: number) => void
  }
  win.setInterval = (run) => { const id = next++; timers.set(id, { run, every: true }); return id }
  win.clearInterval = (id) => void timers.delete(id)
  win.setTimeout = (run) => { const id = next++; timers.set(id, { run, every: false }); return id }
  win.clearTimeout = (id) => void timers.delete(id)
  const tick = () => {
    for (const [id, timer] of [...timers]) {
      if (!timer.every) timers.delete(id)
      timer.run()
    }
  }
  const flush = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
  })
  let up = false
  const before = globalThis.fetch
  globalThis.fetch = Object.assign(
    async () => {
      if (!up) throw new TypeError('no board')
      return Response.json({ version: '1', latest: '2', refused: null, state: 'idle' })
    },
    { preconnect: before.preconnect },
  ) as typeof fetch
  const seen: { waits: boolean | null } = { waits: null }
  function Harness() {
    seen.waits = use_update_waiting(true)
    return null
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    await flush()
    for (let turn = 0; turn < 310; turn += 1) {
      tick()
      await flush()
    }
    up = true
    for (let turn = 0; turn < 40; turn += 1) {
      tick()
      await flush()
    }
    expect(seen.waits).toBe(true)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})
