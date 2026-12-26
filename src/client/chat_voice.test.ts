import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { ChatProps } from './chat_pane'
import type { ChatScope } from './chat_scope'
import { use_voice, type Voice } from './chat_voice'

class StubNode extends EventTarget {
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  parentNode: StubNode | null = null
  childNodes: StubNode[] = []
  style = { setProperty() {}, removeProperty() {} }
  constructor(readonly nodeType: number, readonly nodeName: string,
    readonly ownerDocument: StubDoc | null = null) { super() }
  get tagName() { return this.nodeName }
  appendChild(c: StubNode) { this.childNodes.push(c); c.parentNode = this; return c }
  insertBefore(c: StubNode) { this.childNodes.unshift(c); c.parentNode = this; return c }
  removeChild(c: StubNode) { this.childNodes = this.childNodes.filter((n) => n !== c); return c }
  setAttribute() {} removeAttribute() {} focus() {} blur() {}
  get firstChild(): StubNode | null { return this.childNodes[0] ?? null }
  get lastChild(): StubNode | null { return this.childNodes.at(-1) ?? null }
  get nextSibling(): StubNode | null { const l = this.parentNode?.childNodes ?? []
    return l[l.indexOf(this) + 1] ?? null }
  set textContent(_value: string) { this.childNodes = [] } get textContent() { return '' }
  contains(n: StubNode): boolean { return n === this || this.childNodes.some((c) => c.contains(n)) }
}
class StubDoc extends StubNode {
  documentElement = new StubNode(1, 'HTML', this)
  body = new StubNode(1, 'BODY', this)
  constructor() { super(9, '#document', null); this.documentElement.appendChild(this.body) }
  createElement(tag: string) { return new StubNode(1, tag.toUpperCase(), this) }
  createTextNode() { return new StubNode(3, '#text', this) }
  getElementById() { return null } querySelector() { return null } querySelectorAll() { return [] }
  getSelection() { return null }
}

function browser_install() {
  const doc = new StubDoc()
  const store = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 }
  const entries: Record<string, unknown> = {
    document: doc, window: Object.assign(new EventTarget(), { document: doc,
      isSecureContext: true, location: { reload() {} }, HTMLIFrameElement: class {},
      localStorage: store, sessionStorage: store }),
    navigator: { mediaDevices: { getUserMedia: async () => ({}) }, maxTouchPoints: 0 },
    MediaRecorder: class { static isTypeSupported() { return true } },
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const saved = Object.entries(entries).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
    return [key, prior] as const
  })
  return { doc, saved }
}

test('a recording being saved for another chat lets this chat send', async () => {
  const { doc, saved } = browser_install()
  const held = { finish: () => new Promise(() => {}) }
  let opened: ((value: unknown) => void) | null = null; let voice: Voice | null = null
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: () => new Promise((resolve) => { opened = resolve }) } as unknown as ChatScope
  function Page({ at }: { at: string | undefined }) {
    const props = { composer: { at, voice: undefined, pending: null, readable: true, busy: false,
      send() {} }, composer_props: { session: 'abcdabcdabcdabcd', linked: true, online: true } }
    voice = use_voice(props as unknown as ChatProps, scope); return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { at: 'a' })) })
    await act(async () => { voice!.press() })
    await act(async () => { opened!(held) })
    expect(voice!.capturing).toBe(true)
    await act(async () => { root.render(createElement(Page, { at: 'b' })) })
    expect(voice!.capturing).toBe(false)
  } finally {
    await act(async () => { root.unmount() })
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

import { late_text } from './voice_record'

test('a recording that cannot start says so and can be pressed again', () => {
  const page = `
process.on('unhandledRejection', () => {})
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { ChatProps } from './chat_pane'
import { AssertionError } from '../shared/assert'
import { chat_scope } from './chat_scope'
import { use_voice } from './chat_voice'
${StubNode.toString()}
${StubDoc.toString()}
${browser_install.toString()}
const session = 'abcdabcdabcdabcd'
const { doc } = browser_install()
let refuse = true
const stream_of = () => {
  const track = Object.assign(new EventTarget(), {
    readyState: 'live', muted: false, getSettings: () => ({}), stop() { this.readyState = 'ended' },
  })
  return { getTracks: () => [track], getAudioTracks: () => [track] }
}
class Context {
  createAnalyser = () => ({
    fftSize: 0, connect() {}, getFloatTimeDomainData: (wave: Float32Array) => wave.fill(0.5),
  })
  createMediaStreamSource() {
    if (refuse) throw new DOMException('Different sample rates', 'NotSupportedError')
    return { connect() {} }
  }
  createMediaStreamDestination() { return {} }; async resume() {}; async close() {}
}
class Recorder {
  static isTypeSupported() { return true }
  state = 'inactive'
  start() { this.state = 'recording' }; stop() { this.state = 'inactive'; this.onstop?.() }
}
Object.assign(window, { AudioContext: Context }); globalThis.MediaRecorder = Recorder
Object.defineProperty(navigator, 'mediaDevices', {
  value: { getUserMedia: async () => stream_of() }, configurable: true,
})
const scope = chat_scope(session); let voice: ReturnType<typeof use_voice> | null = null
function Page() {
  const props = {
    composer: { at: 'a', voice: undefined, pending: null, readable: true, busy: false, send() {} },
    composer_props: { session, linked: true, online: true },
  }
  voice = use_voice(props as unknown as ChatProps, scope)
  return null
}
const root = createRoot(doc.createElement('DIV') as unknown as Element)
const press = () => act(async () => {
  voice!.press()
  await new Promise((resolve) => setTimeout(resolve, 20))
})
await act(async () => { root.render(createElement(Page)) })
await press()
const failed = { phase: voice!.phase, caption: voice!.caption }; refuse = false
await press(); const again = voice!.phase
await act(async () => { voice!.discard() })
scope.record = () => Promise.reject(new AssertionError('test'))
await press()
console.log(JSON.stringify({ failed, again, assertion: voice!.phase })); process.exit(0)
`
  const run = Bun.spawnSync([process.execPath, '-e', page], {
    cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe', timeout: 15_000,
  })
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1) ?? '')).toEqual({
    failed: { phase: 'idle', caption: late_text }, again: 'recording', assertion: 'idle',
  })
}, 20_000)
