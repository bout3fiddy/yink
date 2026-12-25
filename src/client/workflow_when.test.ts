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
