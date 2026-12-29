import { expect, test } from 'bun:test'
import { start } from './live_runtime'
import { live_message } from './live_frame_messages'
import { compile_error } from './live_compile'

type Posted = { kind?: string; message?: string; key?: string }

function preview_error(message: string): string {
  const events = new EventTarget()
  const posted: Posted[] = []
  const prior: [string, PropertyDescriptor | undefined][] = []
  const set = (key: string, value: unknown) => {
    prior.push([key, Object.getOwnPropertyDescriptor(globalThis, key)])
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  try {
    set('window', events)
    set('addEventListener', events.addEventListener.bind(events))
    set('parent', { parent: { postMessage: (one: Posted) => posted.push(one) } })
    set('document', { createElement: () => ({}), body: { append: () => {} } })
    start('', {}, 'key')
    const event = new Event('error', { cancelable: true })
    Object.defineProperty(event, 'message', { value: message })
    events.dispatchEvent(event)
    return posted.find((one) => one.kind === 'error')!.message!
  } finally {
    for (const [key, descriptor] of prior.reverse()) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

test('a cut live quote keeps what fits and marks the cut', () => {
  const cut_sign = /…/
  const fits = 'a'.repeat(298) + '😀' + 'b'
  expect(preview_error(fits)).toBe(fits)
  const long = 'a'.repeat(299) + '😀' + 'b'
  const shown = preview_error(long)
  expect([...shown].length).toBe(300)
  expect(shown).toMatch(cut_sign)
  expect(shown.endsWith('…')).toBe(true)
  expect(new TextDecoder().decode(new TextEncoder().encode(shown))).toBe(shown)

  const parent = live_message({ kind: 'error', key: 'key', message: long }, 'key')
  expect(parent).toEqual({ kind: 'error', message: shown })

  const compiled = compile_error(new Error('b'.repeat(255) + '😀' + 'c'))
  expect([...compiled].length).toBe(256)
  expect(compiled).toMatch(cut_sign)
  expect(compiled.endsWith('…')).toBe(true)
  expect(new TextDecoder().decode(new TextEncoder().encode(compiled))).toBe(compiled)
})
