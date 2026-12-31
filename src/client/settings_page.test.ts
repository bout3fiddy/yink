import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { browser_install, root_container } from './todo_sheet.test'
import { SettingsPage } from './settings_page'

type Stub = ReturnType<typeof root_container>
const nodes = (node: Stub): Stub[] => [node, ...node.childNodes.flatMap(nodes)]
const props_of = (node: Stub) => {
  const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))!
  return (node as never as Record<string, Record<string, (e: unknown) => void>>)[key]!
}
function press(root: Root, text: string) {
  const button = nodes(root_container(root)).filter(
    (node) => node.tagName === 'BUTTON' && node.textContent.includes(text),
  ).at(-1)!
  return act(async () => props_of(button).onClick?.({ currentTarget: button }))
}
async function start(hold_first: boolean) {
  const env = browser_install()
  const win = globalThis.window as unknown as Record<string, unknown>
  win.setInterval = setInterval; win.clearInterval = clearInterval
  const said: string[] = [], fetch0 = globalThis.fetch, resize0 = globalThis.ResizeObserver
  let hear = 'here', held = hold_first, release: () => void = () => {}
  const way = new Promise<void>((ok) => (release = ok))
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (!init || init.method !== 'POST') {
      if (url.includes('/api/features')) return Response.json({ features: { multiplayer: false } })
      if (url.includes('/api/settings')) {
        return Response.json({ prompt: '', agents: [], version: '2.1.0', voice: { hear } })
      }
      return Response.json({})
    }
    const body = JSON.parse(String(init.body)) as { hear?: string }
    if (held) { held = false; await way }
    hear = body.hear ?? hear
    said.push(hear)
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  await act(async () => root.render(createElement(SettingsPage, { entry: 0, onHome() {} })))
  return { root, said, send: () => release(), finish: async () => {
    release()
    await act(async () => root.unmount())
    globalThis.fetch = fetch0
    globalThis.ResizeObserver = resize0
    env.restore()
  } }
}
test('a slower earlier voice choice does not undo the one just saved', async () => {
  const page = await start(true)
  try {
    await press(page.root, 'Voice heard by')
    await press(page.root, 'This computer')
    await press(page.root, 'OpenAI')
    const find = (tag: string) => nodes(root_container(page.root)).find((n) => n.tagName === tag)!
    const field = nodes(root_container(page.root)).find((node) =>
      node.tagName === 'INPUT' && node.attributes['aria-label'] === 'OpenAI key')!
    await act(async () => {
      ;(field as unknown as { value: string }).value = 'sk-test'
      props_of(field).onChange?.({ currentTarget: field, target: field })
    })
    await act(async () => props_of(find('FORM')).onSubmit?.({ preventDefault() {} }))
    page.send()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(page.said).toEqual(['here', 'openai'])
  } finally { await page.finish() }
})


test('an open Settings page follows name and agents changed on another device', async () => {
  const env = browser_install()
  const proto = Object.getPrototypeOf(env.doc.createElement('DIV')) as Record<string, unknown>
  Object.defineProperty(proto, 'firstElementChild', {
    configurable: true,
    get(this: { childNodes: { nodeType: number }[] }) {
      return this.childNodes.find((child) => child.nodeType === 1) ?? null
    },
  })
  Object.defineProperty(proto, 'nodeValue', {
    configurable: true,
    get(this: { textContent: string }) { return this.textContent },
    set(this: { textContent: string }, value: string) { this.textContent = value },
  })
  Object.assign(proto, {
    getAnimations: () => [],
    getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, height: 0, width: 0 }),
    animate: () => ({ id: '', addEventListener() {}, cancel() {} }),
  })
  const win = globalThis.window as unknown as Record<string, unknown>
  const timers: (() => void)[] = []
  win.setInterval = ((run: () => void) => timers.push(run)) as unknown as typeof setInterval
  win.clearInterval = (() => {}) as typeof clearInterval
  const state = { name: 'Old Name', model: 'Model One', permissions: 'ask' }
  const before = globalThis.fetch
  const resize = globalThis.ResizeObserver
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path === '/api/settings') {
        return Response.json({
          prompt: '',
          agents: [{
            name: 'Writer', model: state.model, permissions: state.permissions,
            folder: '/boards/one',
          }],
          voice: { hear: null, keep: false }, link: null, version: '1.0.0',
        })
      }
      if (path === '/api/multiplayer/name') return Response.json({ name: state.name })
      if (path === '/api/devices') return Response.json({ devices: [] })
      if (path === '/api/features') return Response.json({ features: { multiplayer: true } })
      return Response.json({})
    },
    { preconnect: before.preconnect },
  ) as typeof fetch
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const text = () => root_container(root).textContent
  try {
    await act(async () => root.render(createElement(SettingsPage, { entry: 0, onHome() {} })))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(text()).toContain('Old Name')
    expect(text()).toContain('Model One, asks first')
    Object.assign(state, { name: 'New Name', model: 'Model Two', permissions: 'never-ask' })
    await act(async () => { for (const timer of timers) timer() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(text()).toContain('New Name')
    expect(text()).toContain('Model Two, never asks')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    globalThis.ResizeObserver = resize
    env.restore()
  }
})

test('Settings leaves out Agents when there are none', async () => {
  const page = await start(false)
  try {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    const headings = nodes(root_container(page.root))
      .filter((node) => node.tagName === 'H2')
      .map((node) => node.textContent)
    expect(headings).toContain('System prompt')
    expect(headings).not.toContain('Agents')
  } finally { await page.finish() }
})

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

test('Settings says it could not be read and retries until it can', async () => {
  const env = browser_install()
  const win = globalThis.window as unknown as Record<string, unknown>
  win.setInterval = setInterval
  win.clearInterval = clearInterval
  let answer = () => Response.json({ code: 'storage_failure' }, { status: 503 })
  const before = globalThis.fetch
  const resize = globalThis.ResizeObserver
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    if (url.includes('/api/settings')) return answer()
    if (url.includes('/api/devices')) return Response.json({ code: 'unpaired' }, { status: 403 })
    if (url.includes('/api/features')) return Response.json({ features: {} })
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const text = () => root_container(root).textContent
  try {
    await act(async () => root.render(createElement(SettingsPage, { entry: 0, onHome() {} })))
    await settle()
    expect(text()).toContain('could not')
    expect(text()).toContain('Retry')
    answer = () => Response.json({ prompt: '', agents: [], version: '2.1.0', voice: null })
    await press(root, 'Retry')
    await settle()
    expect(text()).toContain('could not')
    answer = () => Response.json({
      prompt: '', agents: [], voice: { hear: null, keep: false }, link: null, version: '2.1.0',
    })
    await press(root, 'Retry')
    await settle()
    expect(text()).toContain('System prompt')
    expect(text()).not.toContain('could not')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    globalThis.ResizeObserver = resize
    env.restore()
  }
})

test('a settings read from before a save does not replace the words just saved', async () => {
  const env = browser_install()
  const proto = Object.getPrototypeOf(env.doc.createElement('DIV')) as Record<string, unknown>
  Object.defineProperty(proto, 'firstElementChild', {
    configurable: true,
    get(this: { childNodes: { nodeType: number }[] }) {
      return this.childNodes.find((child) => child.nodeType === 1) ?? null
    },
  })
  Object.defineProperty(proto, 'nodeValue', {
    configurable: true,
    get(this: { textContent: string }) { return this.textContent },
    set(this: { textContent: string }, value: string) { this.textContent = value },
  })
  Object.assign(proto, {
    getAnimations: () => [],
    getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, height: 0, width: 0 }),
    animate: () => ({ id: '', addEventListener() {}, cancel() {} }),
  })
  const win = globalThis.window as unknown as Record<string, unknown>
  const timers: (() => void)[] = []
  win.setInterval = ((run: () => void) => timers.push(run)) as unknown as typeof setInterval
  win.clearInterval = (() => {}) as typeof clearInterval
  let prompt = 'base', hold = false, release: () => void = () => {}
  const before = globalThis.fetch, resize = globalThis.ResizeObserver
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname
    if (!init || init.method !== 'POST') {
      if (path === '/api/settings') {
        const shot = prompt
        if (hold) { hold = false; await new Promise<void>((ok) => (release = ok)) }
        return Response.json({ prompt: shot, agents: [], voice: { hear: null, keep: false },
          link: null, version: '1.0.0' })
      }
      if (path === '/api/devices') return Response.json({ devices: [] })
      if (path === '/api/features') return Response.json({ features: { multiplayer: false } })
      return Response.json({})
    }
    if (path === '/api/settings/prompt') {
      prompt = (JSON.parse(String(init.body)) as { text: string }).text
      return Response.json({ status: 'success', code: 'prompt_kept' })
    }
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  const field = () => nodes(root_container(root)).find((node) => node.tagName === 'TEXTAREA')!
  try {
    await act(async () => root.render(createElement(SettingsPage, { entry: 0, onHome() {} })))
    await settle()
    await act(async () => { props_of(field()).onChange?.({ target: { value: 'one' } }) })
    await act(async () => { props_of(field()).onBlur?.({}) })
    await settle()
    hold = true
    await act(async () => { for (const timer of timers) timer() })
    await settle()
    await act(async () => { props_of(field()).onChange?.({ target: { value: 'two' } }) })
    await act(async () => { props_of(field()).onBlur?.({}) })
    await settle()
    await act(async () => { release() })
    await settle()
    expect(prompt).toBe('two')
    expect((field() as unknown as { value: string }).value).toBe('two')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before; globalThis.ResizeObserver = resize
    env.restore()
  }
})

test('open Settings controls follow voice choices saved on another device', async () => {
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
    getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, height: 0, width: 0 }),
    animate: () => ({ id: '', addEventListener() {}, cancel() {} }),
  })
  const win = globalThis.window as unknown as Record<string, unknown>
  const timers: (() => void)[] = []
  win.setInterval = ((run: () => void) => timers.push(run)) as unknown as typeof setInterval
  win.clearInterval = (() => {}) as typeof clearInterval
  const state = { hear: 'here' as 'here' | 'openai', keep: true }
  const before = globalThis.fetch
  const resize = globalThis.ResizeObserver
  globalThis.fetch = (async (input: unknown) => {
    const path = new URL(String(input), 'http://localhost').pathname
    if (path === '/api/settings') {
      return Response.json({
        prompt: '', agents: [], voice: { hear: state.hear, keep: state.keep },
        link: null, version: '1.0.0',
      })
    }
    if (path === '/api/devices') return Response.json({ devices: [] })
    if (path === '/api/features') return Response.json({ features: { multiplayer: false } })
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const shown = () => root_container(root)
  const control = (role: string, name: string) => nodes(shown()).find((node) =>
    node.attributes['role'] === role && node.textContent.includes(name))!
  try {
    await act(async () => root.render(createElement(SettingsPage, { entry: 0, onHome() {} })))
    await settle()
    expect(control('switch', 'Keep voice messages').attributes['aria-checked']).toBe('true')
    state.keep = false
    await act(async () => { for (const timer of timers) timer() })
    await settle()
    expect(control('switch', 'Keep voice messages').attributes['aria-checked']).toBe('false')
    await press(root, 'Voice heard by')
    await settle()
    expect(control('radio', 'This computer').attributes['aria-checked']).toBe('true')
    state.hear = 'openai'
    await act(async () => { for (const timer of timers) timer() })
    await settle()
    expect(control('radio', 'OpenAI').attributes['aria-checked']).toBe('true')
    expect(control('radio', 'This computer').attributes['aria-checked']).toBe('false')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    globalThis.ResizeObserver = resize
    env.restore()
  }
})
