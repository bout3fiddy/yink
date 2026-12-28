import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Workflow } from '../shared/workflows'
import { browser_install, root_container } from './todo_sheet.test'
import { ModelChoice } from './workflow_model'

const workflow = {
  id: '000000000000000a', board: '0123456789abcdef',
  thinking: { agent: 'claude', model: 'm1', effort: null },
  fallback: { agent: 'claude', model: 'm2', effort: null },
} as Workflow
const thinkers = { claude: { chosen: 'm1', models: [
  { id: 'm1', name: 'One', about: '' }, { id: 'm2', name: 'Two', about: '' },
  { id: 'm3', name: 'Three', about: '' },
] } }
function buttons(root: ReturnType<typeof createRoot>) {
  const found: { text: string; label: string; press: () => void }[] = []
  const walk = (node: ReturnType<typeof root_container>) => {
    const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))
    const props = key ? (node as unknown as Record<string, { onClick?: () => void }>)[key] : null
    const press = props?.onClick
    if (node.tagName === 'BUTTON' && press)
      found.push({ label: node.attributes['aria-label'] ?? '', text: node.textContent, press })
    node.childNodes.forEach(walk)
  }
  walk(root_container(root))
  return found
}
function install() {
  const env = browser_install()
  const proto = Object.getPrototypeOf(env.doc.createElement('DIV')) as Record<string, unknown>
  function first(this: { childNodes: { nodeType: number }[] }) {
    return this.childNodes.find((child) => child.nodeType === 1) ?? null
  }
  Object.defineProperty(proto, 'firstElementChild', { configurable: true, get: first })
  Object.assign(proto, { getAnimations: () => [], getBoundingClientRect: () => ({ height: 0 }) })
  const held: { resolve: (r: Response) => void }[] = [], posted: Record<string, unknown>[] = []
  const fetch0 = globalThis.fetch, resize0 = globalThis.ResizeObserver
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST')
      return Response.json(String(url).includes('agent/models') ? { thinkers } : {})
    posted.push(JSON.parse(String(init.body)) as Record<string, unknown>)
    const waiting = Promise.withResolvers<Response>()
    held.push({ resolve: waiting.resolve })
    return waiting.promise
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  return { env, held, posted, fetch0, resize0 }
}
test('a fallback model choice survives a later primary choice in flight', async () => {
  const env = install()
  const root = createRoot(env.env.doc.createElement('DIV') as unknown as Element)
  const sheet = { open: true, close() {}, pull: false, away() {}, turned: false, line: null,
    lead: null }
  try {
    await act(async () => root.render(createElement(ModelChoice, { workflow, sheet })))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    const press = async (label: string, nth: number, model: string) => {
      await act(async () => buttons(root).filter((one) => one.label === label)[nth]!.press())
      const option = buttons(root).find((one) => one.label === '' && one.text.includes(model))!
      await act(async () => option.press())
    }
    await press('Model: One', 0, 'Two')
    await press('Model: Two', 1, 'Three')
    await press('Model: Two', 0, 'Three')
    while (env.held.length > 0) {
      const one = env.held.shift()!
      await act(async () => one.resolve(Response.json({})))
    }
    const fallback = env.posted.find((body) => body.fallback) as { fallback?: { model: string } }
    expect(fallback?.fallback?.model).toBe('m3')
    const primary = env.posted.filter((body) => body.thinking) as { thinking?: { model: string } }[]
    expect(primary.some((one) => one.thinking?.model === 'm3')).toBe(true)
  } finally {
    await act(async () => root.unmount())
    Object.assign(globalThis, { fetch: env.fetch0, ResizeObserver: env.resize0 })
    env.env.restore()
  }
})
