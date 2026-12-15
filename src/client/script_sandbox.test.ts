// The frame a script runs in: its text is carried so that nothing in it can end the frame's
// script element or reach the frame's own document, and the frame allows no network.

import { expect, test } from 'bun:test'
import { script_api } from '../shared/board_script'
import { harness, Sandbox, sandbox_document, type SandboxEvent } from './script_sandbox'

test('no script text can close its element or leave the worker', () => {
  const hostile = 'board.label("shape:a", "</script><img src=x onerror=alert(1)>")\n// </SCRIPT>'
  const page = sandbox_document(hostile)
  expect(page.match(/<\/script>/gi)).toHaveLength(1)
  expect(page.endsWith('</script>')).toBe(true)
  expect(page).not.toContain('<img')
  expect(page).toContain('\\u003c/script>')

  // The script is data for a worker, never markup or code of the frame itself.
  expect(page).toContain('new Worker(URL.createObjectURL(program))')
  expect(page.indexOf('new Blob([')).toBeLessThan(page.indexOf('\\u003c/script>'))
})

test('the frame allows no network, form or other document', () => {
  const page = sandbox_document('1')
  const policy = /content="([^"]+)"/.exec(page)![1]!
  expect(policy.split('; ')).toEqual([
    "default-src 'none'",
    "script-src 'unsafe-inline' blob:",
    'worker-src blob:',
    "form-action 'none'",
    "base-uri 'none'",
  ])
  expect(policy).not.toMatch(/connect-src|http|\*/)
})

// Agents learn what a script can do from `script_api`, and from nowhere else. So the worker
// offers what the table names, all of it and no more, and a call sends what the page reads.
test('the worker offers what agents are told, and nothing they are not', () => {
  const sent: unknown[] = []
  const scope = { postMessage: (message: unknown) => sent.push(message), addEventListener() {} }
  const made = new Function('self', `${harness}; return { board, handlers }`)(scope) as {
    board: Record<string, (...given: unknown[]) => unknown>
    handlers: Record<string, unknown>
  }
  const offered = [
    ...Object.keys(made.handlers).map((name) => `on:${name}`),
    ...Object.keys(made.board).filter((name) => name !== 'on'),
  ]
  expect(offered.sort()).toEqual(script_api.flatMap((row) => row.names).sort())
  expect(Object.isFrozen(made.board)).toBe(true)

  made.board.tone!({ hz: 440, for: 0.5, extra: 1 })
  made.board.hush!()
  made.board.tone!(null)
  made.board.end!()
  made.board.pose!({ id: 'shape:a', x: 1 })
  made.board.grab!('shape:a')
  expect(sent).toEqual([
    { kind: 'tone', tone: { hz: 440, at: undefined, for: 0.5, gain: undefined, wave: undefined } },
    { kind: 'hush' },
    { kind: 'tone', tone: {} },
    { kind: 'end' },
    { kind: 'pose', poses: [{ id: 'shape:a', x: 1 }] },
    { kind: 'grab', ids: ['shape:a'] },
  ])
})

test('only the live frame may flush the last 64 events, with one latest scene', () => {
  const prior = ['document', 'window'].map((key) => ({
    key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
  }))
  const window = new EventTarget()
  const sent: SandboxEvent[] = []
  const contentWindow = { postMessage: (event: SandboxEvent) => sent.push(event) }
  const frame = {
    contentWindow, style: {}, isConnected: true, setAttribute() {},
    remove() { this.isConnected = false },
  }
  const document = { body: { append() {} }, createElement: () => frame }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  const ready = (source: unknown) => {
    const data = { kind: 'ready' }
    window.dispatchEvent(Object.assign(new Event('message'), { data, source }))
  }
  const tap = (detail: number): SandboxEvent => ({ kind: 'event', name: 'tap', detail })
  const scene = (detail: number): SandboxEvent => ({ kind: 'event', name: 'scene', detail })
  try {
    const sandbox = new Sandbox('', () => {})
    for (let i = 0; i < 80; i++) sandbox.tell(tap(i))
    sandbox.tell(scene(0))
    sandbox.tell(tap(80))
    sandbox.tell(scene(1))
    ready({})
    expect(sent).toHaveLength(0)
    ready(contentWindow)
    ready(contentWindow)
    expect(sent).toHaveLength(64)
    expect(sent[0]).toEqual(tap(18))
    expect(sent.slice(-2)).toEqual([scene(1), tap(80)])
    sandbox.tell(tap(81))
    sandbox.stop()
    sandbox.tell(tap(82))
    ready(contentWindow)
    expect(sent.at(-1)).toEqual(tap(81))
    expect(frame.isConnected).toBe(false)
  } finally {
    for (const { key, descriptor } of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
