import { expect, test } from 'bun:test'
import { live_frame, live_shell, type LiveMessage } from './live_frame'
import { live_message, still_chars_max } from './live_frame_messages'
import { png_blank } from '../shared/png'

test('the navigation guard allows one data document and never grants same-origin', () => {
  const shell = live_shell('abc', 'YWJj')
  expect(shell).toContain("default-src 'none'")
  expect(shell).toContain("script-src 'nonce-abc'")
  expect(shell).toContain('frame-src data:')
  expect(shell).toContain('sandbox="allow-scripts" referrerpolicy="no-referrer"')
  expect(shell).toContain('src="data:text/html;base64,YWJj"')
  expect(shell).not.toContain('allow-same-origin')
  expect(shell).not.toContain('allow-forms')
  expect(shell).not.toContain('allow-popups')
})

test('only bounded display values survive the frame boundary', () => {
  const message = { kind: 'event', name: 'pick', key: 'a', value: 1, extra: true }
  expect(live_message(message, 'a')).toEqual({ kind: 'event', name: 'pick', value: 1 })
  expect(live_message(message, 'b')).toBeNull()
  expect(live_message({ ...message, kind: 'edit' }, 'a')).toBeNull()
  expect(live_message({ ...message, name: 'x'.repeat(65) }, 'a')).toBeNull()
  for (const value of [Infinity, NaN, {}, [], 'x'.repeat(513)]) {
    expect(live_message({ ...message, value }, 'a')).toBeNull()
  }
  for (const value of [null, true, 'x'.repeat(512), 0]) {
    expect(live_message({ ...message, value }, 'a')).toMatchObject({ value })
  }
})

function with_frame(check: (page: ReturnType<typeof page_make>) => void) {
  const prior = ['window', 'Worker'].map((key) => ({
    key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
  }))
  const page = page_make()
  const set = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, { configurable: true, value })
  try {
    set('window', page.events)
    set('Worker', page.Compiler)
    check(page)
  } finally {
    for (const { key, descriptor } of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

function page_make() {
  const events = new EventTarget()
  const jobs: Compiler[] = []
  class Compiler {
    key = ''
    ended = false
    onmessage?: (e: { data: { document: string } }) => void
    postMessage({ key }: { key: string }) {
      this.key = key
      jobs.push(this)
    }
    terminate() { this.ended = true }
    answer() { this.onmessage!({ data: { document: 'YWJj' } }) }
  }
  const inner = {}
  const outer = { 0: inner }
  const frame = {
    contentWindow: outer,
    srcdoc: '',
    setAttribute(k: string, v: string) {
      expect([k, v]).toEqual(['sandbox', 'allow-scripts'])
    },
  } as unknown as HTMLIFrameElement
  const send = (key: string, msg: object, source = inner, origin = 'null') => {
    const data = { ...msg, key }
    events.dispatchEvent(Object.assign(new Event('message'), { source, data, origin }))
  }
  const heard: LiveMessage[] = []
  const play = () => live_frame(frame, '<p>One</p>', message => heard.push(message))
  return { frame, events, jobs, send, Compiler, heard, play, inner, outer }
}

test('replay same source, then receive late build, stop, error, event and ready', () => {
  with_frame(({ frame, jobs, send, heard, play, inner, outer }) => {
    const stale = play()
    const stop = play()
    try {
      const first = jobs[0]!
      const last = jobs[1]!
      expect(first.ended).toBe(true)
      expect(first.key).not.toBe(last.key)
      first.answer()
      expect(frame.srcdoc).toBe('')
      last.answer()
      stale()
      expect(frame.srcdoc).toContain(last.key)
      expect(last.ended).toBe(true)
      const event: LiveMessage = { kind: 'event', name: 'pick', value: 'Monday' }
      send(first.key, { kind: 'error', message: 'Old run' })
      send(last.key, { kind: 'ready' }, outer)
      send(last.key, { kind: 'ready' }, {})
      send(last.key, { kind: 'ready' }, inner, 'https://example.com')
      send(last.key, event)
      expect(heard).toEqual([])
      send(last.key, { kind: 'ready' })
      send(last.key, { kind: 'ready' })
      send(last.key, event)
      expect(heard).toEqual([{ kind: 'ready' }, event])
      send(last.key, { kind: 'error', message: 'Navigation' }, outer)
      expect(frame.srcdoc).toBe('')
      send(last.key, event)
      expect(heard.at(-1)).toEqual({ kind: 'error', message: 'Navigation' })
    } finally {
      stop()
    }
  })
})

test('excess input events close the preview without forwarding the overflow', () => {
  with_frame(({ play, jobs, send, frame, heard }) => {
    const stop = play()
    try {
      const job = jobs[0]!
      job.answer()
      send(job.key, { kind: 'ready' })
      for (let i = 0; i < 61; i++) send(job.key, { kind: 'event', name: 'n', value: i })
      expect(heard.filter(m => m.kind === 'event')).toHaveLength(60)
      expect(heard.at(-1)?.kind).toBe('error')
      expect(frame.srcdoc).toBe('')
    } finally {
      stop()
    }
  })
})

test('one bounded still from the current inner document, only after it is ready', () => {
  const png = btoa(String.fromCharCode(...png_blank()))
  const still: LiveMessage = { kind: 'still', png }
  const large = png_blank()
  new DataView(large.buffer).setUint32(16, 2000)
  const huge = btoa(String.fromCharCode(...large))
  with_frame(({ play, jobs, send, heard, outer }) => {
    const stop = play()
    try {
      const job = jobs[0]!
      job.answer()
      send(job.key, still)
      send(job.key, { kind: 'ready' })
      send(job.key, still, outer)
      send(job.key, { ...still, png: '<svg />' })
      send(job.key, { ...still, png: huge })
      send(job.key, { ...still, png: png + 'a'.repeat(still_chars_max) })
      send(job.key, still)
      send(job.key, still)
      expect(heard).toEqual([{ kind: 'ready' }, still])
    } finally {
      stop()
    }
  })
})

test('huge error text from a frame is clipped without reading it whole', () => {
  const original = String.prototype[Symbol.iterator]
  let steps = 0
  Object.defineProperty(String.prototype, Symbol.iterator, {
    configurable: true,
    writable: true,
    value: function* (this: string) {
      for (const character of original.call(this)) {
        steps += 1
        yield character
      }
    },
  })
  let out: LiveMessage | null = null
  try {
    out = live_message({ kind: 'error', key: 'k', message: 'x'.repeat(1_000_000) }, 'k')
  } finally {
    Object.defineProperty(String.prototype, Symbol.iterator, {
      configurable: true,
      writable: true,
      value: original,
    })
  }
  expect(steps).toBeLessThan(100_000)
  expect(out).toEqual({ kind: 'error', message: 'x'.repeat(299) + '…' })
  const unplain = live_message(
    { kind: 'error', key: 'k', message: 'a\u0000b' + 'c'.repeat(500) }, 'k',
  )
  expect(unplain).toEqual({ kind: 'error', message: 'ab' + 'c'.repeat(297) + '…' })
  expect(live_message({ kind: 'error', key: 'k', message: '\u0000' }, 'k')).toEqual({
    kind: 'error', message: 'The component failed.',
  })
})

test('an unplain error tail stops after a bounded scan', () => {
  const original = String.prototype[Symbol.iterator]
  let steps = 0
  Object.defineProperty(String.prototype, Symbol.iterator, {
    configurable: true,
    writable: true,
    value: function* (this: string) {
      for (const character of original.call(this)) {
        steps += 1
        yield character
      }
    },
  })
  let out: LiveMessage | null = null
  try {
    out = live_message(
      { kind: 'error', key: 'k', message: 'a'.repeat(300) + '\u0000'.repeat(500_000) },
      'k',
    )
  } finally {
    Object.defineProperty(String.prototype, Symbol.iterator, {
      configurable: true,
      writable: true,
      value: original,
    })
  }
  expect(steps).toBeLessThan(100_000)
  expect(out).toEqual({ kind: 'error', message: 'a'.repeat(299) + '…' })
})

test('duplicate stills are dropped before decoding their header', () => {
  const png = btoa(String.fromCharCode(...png_blank()))
  with_frame(({ play, jobs, send }) => {
    const stop = play()
    try {
      const job = jobs[0]!
      job.answer()
      send(job.key, { kind: 'ready' })
      send(job.key, { kind: 'still', png })
      const original = String.prototype.startsWith
      let headers = 0
      Object.defineProperty(String.prototype, 'startsWith', {
        configurable: true,
        writable: true,
        value: function (this: string, search: string, ...rest: unknown[]) {
          if (search === 'iVBORw0KGgo') headers += 1
          return original.call(this, search, ...rest as [number?])
        },
      })
      try {
        for (let n = 0; n < 1000; n += 1) send(job.key, { kind: 'still', png })
      } finally {
        Object.defineProperty(String.prototype, 'startsWith', {
          configurable: true,
          writable: true,
          value: original,
        })
      }
      expect(headers).toBeLessThan(100)
    } finally {
      stop()
    }
  })
})

test('a live component starts its compiler without fetching an unlisted asset', () => {
  const events = new EventTarget()
  const jobs: { arg: unknown }[] = []
  class Compiler {
    arg: unknown
    constructor(arg?: unknown) {
      this.arg = arg
    }
    terminate() {}
    postMessage() {}
  }
  class Recorder extends Compiler {
    constructor(arg?: unknown) {
      super(arg)
      jobs.push(this)
    }
  }
  const prior = ['window', 'Worker'].map((key) => ({
    key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
  }))
  Object.defineProperty(globalThis, 'window', { configurable: true, value: events })
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: Recorder })
  const frame = {
    contentWindow: {},
    srcdoc: '',
    referrerPolicy: '',
    setAttribute() {},
  } as unknown as HTMLIFrameElement
  const self_contained = (arg: unknown) =>
    arg === undefined || arg === null || typeof arg === 'function' ||
    String(arg).startsWith('blob:') || String(arg).startsWith('data:')
  try {
    const stop = live_frame(frame, '<p>One</p>', () => undefined)
    try {
      expect(jobs).toHaveLength(1)
      expect(jobs.every((job) => self_contained(job.arg))).toBe(true)
    } finally {
      stop()
    }
  } finally {
    for (const { key, descriptor } of prior.reverse()) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
