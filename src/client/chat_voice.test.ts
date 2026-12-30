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

import { VoiceButton } from './chat_voice'

test('a raw recording keeps a pressable Stop when the link drops', async () => {
  const { doc, saved } = browser_install()
  const extras = ['HTMLElement', 'getComputedStyle', 'requestAnimationFrame',
    'cancelAnimationFrame']
  const prior = extras.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  const write = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  Object.assign(doc, { createElementNS: (_ns: string, tag: string) => doc.createElement(tag) })
  write('HTMLElement', StubNode)
  write('getComputedStyle', () => ({ getPropertyValue: () => '0ms' }))
  write('requestAnimationFrame', () => 0)
  write('cancelAnimationFrame', () => {})
  const held = {
    levels: [0.5], pauses: [], seconds: () => 0, dead: () => false, waking: () => false,
    heard: () => true, pause() {}, resume() {}, finish: () => new Promise(() => {}), cancel() {},
  }
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => held } as unknown as ChatScope
  let voice: Voice | null = null
  function Page({ linked }: { linked: boolean }) {
    const props = { composer: { at: 'a', voice: undefined, pending: null, readable: true,
      busy: false, send() {} },
      composer_props: { session: 'abcdabcdabcdabcd', linked, online: true } }
    const current = use_voice(props as unknown as ChatProps, scope)
    voice = current
    return createElement(VoiceButton, { voice: current })
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { linked: true })) })
    await act(async () => { voice!.hold(); await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(voice!.raw).toBe(true)
    await act(async () => { root.render(createElement(Page, { linked: false })) })
    const container = (root as unknown as { _internalRoot: { containerInfo: StubNode } })
      ._internalRoot.containerInfo
    const find = (node: StubNode): StubNode | null =>
      node.tagName === 'BUTTON' ? node
      : node.childNodes.map(find).find((found) => found !== null) ?? null
    const button = find(container)!
    const key = Object.keys(button).find((name) => name.startsWith('__reactProps$'))!
    const props = (
      button as unknown as Record<string, { disabled?: boolean; 'aria-label'?: string }>
    )[key]!
    expect(props['aria-label']).toBe('Stop recording')
    expect(props.disabled).toBe(false)
    await act(async () => { voice!.discard() })
  } finally {
    await act(async () => { root.unmount() })
    for (const [name, descriptor] of prior) descriptor
      ? Object.defineProperty(globalThis, name, descriptor)
      : Reflect.deleteProperty(globalThis, name)
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

import type { Recording } from './voice_record'
import type { VoiceDraft } from '../shared/chat_voice'
import { draft_empty } from './chat_delivery'
import { board_draft_split, slot_get, slot_keep, slot_release } from './composer_slots'

test('a recording whose microphone opens after a chat appears is kept in that chat', async () => {
  const { doc, saved } = browser_install()
  const session = 'abcdabcdabcdabcd'
  const chat = 'm-1fd877e005778aba-1'
  let opened: ((value: Recording) => void) | null = null
  let voice: Voice | null = null
  const piece: VoiceDraft = {
    session, type: 'audio/webm', seconds: 1, audio: btoa('\x1a\x45\xdf\xa3'),
  }
  const held: Recording = {
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, after: undefined, pause() {}, resume() {},
    finish: async () => piece, cancel() {},
  }
  const scope = {
    primed: {}, after: () => () => {}, every: () => () => {},
    record: () => new Promise<Recording>((resolve) => { opened = resolve }),
  } as unknown as ChatScope
  function Page({ at }: { at: string | undefined }) {
    const props = {
      composer: {
        at, voice: undefined, pending: null, readable: true, busy: false, strip: undefined,
        send() {}, voice_set() {}, without() {}, aside: async () => ({}),
      },
      composer_props: { session, linked: true, online: true },
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const saved_values = new Map<string, string>()
  const store = {
    getItem: (name: string) => saved_values.get(name) ?? null,
    setItem: (name: string, value: string) => void saved_values.set(name, value),
    removeItem: (name: string) => void saved_values.delete(name),
    key: (index: number) => [...saved_values.keys()][index] ?? null,
    get length() { return saved_values.size },
  }
  Object.assign(window, { localStorage: store, sessionStorage: store })
  const initial = slot_get(session, undefined)
  slot_keep(initial, { ...draft_empty, text: 'typed before' }, {}, false)
  slot_release(initial)
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { at: undefined })) })
    await act(async () => { voice!.press() })
    expect(voice!.phase).toBe('starting')
    await act(async () => {
      root.render(createElement(Page, { at: chat }))
      board_draft_split(session, [{ id: chat, label: 'Moss' }], chat)
    })
    await act(async () => { opened!(held) })
    expect(voice!.phase).toBe('recording')
    await act(async () => {
      voice!.press()
      await Bun.sleep(0)
    })
    const shown = slot_get(session, chat).view.draft
    expect(shown.voice).toBeDefined()
    expect(shown.text).toBe('typed before')
  } finally {
    await act(async () => { root.unmount() })
    slot_release(slot_get(session, undefined))
    slot_release(slot_get(session, chat))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

test('a recording is kept when the chat list opens over it', async () => {
  const { doc, saved } = browser_install()
  const session = 'abcdabcdabcdabcd'
  let voice: Voice | null = null
  const piece: VoiceDraft = {
    session, type: 'audio/webm', seconds: 1, audio: btoa('\x1a\x45\xdf\xa3'),
  }
  const held: Recording = {
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, after: undefined, pause() {}, resume() {},
    finish: async () => piece, cancel() {},
  }
  const scope = {
    primed: {}, after: () => () => {}, every: () => () => {}, record: async () => held,
  } as unknown as ChatScope
  function Page({ listed }: { listed: boolean }) {
    const props = {
      composer: {
        at: undefined, voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() {}, voice_set() {}, without() {},
      },
      composer_props: { session, linked: true, online: true },
      listed,
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const values = new Map<string, string>()
  const store = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  }
  Object.assign(window, { localStorage: store, sessionStorage: store })
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { listed: false })) })
    await act(async () => { voice!.press() })
    expect(voice!.phase).toBe('recording')
    await act(async () => {
      root.render(createElement(Page, { listed: true }))
      await Bun.sleep(0)
    })
    expect(slot_get(session, undefined).view.draft.voice).toBeDefined()
  } finally {
    await act(async () => { root.unmount() })
    slot_release(slot_get(session, undefined))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

test('a recording being kept still holds the page when its chat has gone', () => {
  const page = `
process.on('unhandledRejection', () => {})
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import type { ChatProps } from './chat_pane'
import type { ChatScope } from './chat_scope'
import { use_voice } from './chat_voice'
import { page_held } from './page_hold'
import { slot_get, slot_release } from './composer_slots'
import type { Recording } from './voice_record'
import type { VoiceDraft } from '../shared/chat_voice'
const win = new Window({ url: 'https://localhost/' })
const values: Record<string, unknown> = {
  window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement,
  Element: win.Element, Node: win.Node, getComputedStyle: win.getComputedStyle,
  requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
  cancelAnimationFrame: (n: number) => clearTimeout(n), IS_REACT_ACT_ENVIRONMENT: true,
  MediaRecorder: class { static isTypeSupported() { return true } },
}
for (const [key, value] of Object.entries(values)) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
Object.defineProperty(navigator, 'mediaDevices', {
  value: { getUserMedia: async () => ({}) }, configurable: true,
})
const session = 'abcdabcdabcdabcd', chat = 'm-1fd877e005778aba-1'
const piece: VoiceDraft = {
  session, type: 'audio/webm', seconds: 1, audio: btoa('\\x1a\\x45\\xdf\\xa3'),
}
let settle: ((value: VoiceDraft) => void) | null = null
const held: Recording = {
  levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
  heard: () => true, pause() {}, resume() {},
  finish: () => new Promise((resolve) => { settle = resolve }), cancel() {},
}
const scope = { primed: {}, after: () => () => {}, every: () => () => {},
  record: async () => held } as unknown as ChatScope
let voice: ReturnType<typeof use_voice> | null = null
function Page() {
  const props = {
    composer: { at: chat, voice: undefined, pending: null, readable: true, busy: false,
      strip: undefined, send() {}, voice_set() {}, without() {}, aside: async () => ({}) },
    composer_props: { session, linked: true, online: true },
  }
  voice = use_voice(props as unknown as ChatProps, scope)
  return null
}
const root = createRoot(win.document.createElement('div') as unknown as Element)
await act(async () => { root.render(createElement(Page)) })
await act(async () => { voice!.press() })
const recording = page_held()
await act(async () => { root.unmount() })
const closing = page_held()
settle!(piece)
await new Promise((resolve) => setTimeout(resolve, 20))
const kept = slot_get(session, chat).view.draft.voice !== undefined
slot_release(slot_get(session, chat))
const released = page_held()
console.log(JSON.stringify({ recording, closing, kept, released })); process.exit(0)
`
  const run = Bun.spawnSync([process.execPath, '-e', page], {
    cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
  })
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1) ?? '')).toEqual({
    recording: true, closing: true, kept: true, released: false,
  })
}, 30_000)

test('a desktop pagehide keeps the recording in its chat', async () => {
  const { doc, saved } = browser_install()
  const { slot_get, slot_release } = await import('./composer_slots')
  const values = new Map<string, string>()
  const store = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  }
  Object.assign(window, { localStorage: store, sessionStorage: store })
  const session = 'cccccccccccccccc'
  const chat = 'm-1fd877e005778aba-2'
  const held = {
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, pause() {}, resume() {},
    finish: async () => ({
      session, type: 'audio/webm', seconds: 1, audio: btoa('\x1a\x45\xdf\xa3\x00\x00\x00\x00'),
    }),
    cancel() {},
  }
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => held } as unknown as ChatScope
  let voice: Voice | null = null
  function Page() {
    const props = { composer: { at: chat, voice: undefined, pending: null, readable: true,
      busy: false, strip: undefined, send() {}, voice_set() {}, without() {} },
      composer_props: { session, linked: true, online: true } }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page)) })
    await act(async () => { voice!.press() })
    expect(voice!.phase).toBe('recording')
    await act(async () => {
      ;(doc as unknown as { visibilityState: string }).visibilityState = 'hidden'
      window.dispatchEvent(new Event('pagehide'))
      await Bun.sleep(20)
    })
    expect(slot_get(session, chat).view.draft.voice).toBeDefined()
  } finally {
    await act(async () => { root.unmount() })
    slot_release(slot_get(session, chat))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

import type { Context } from 'react'
import { TalkBoard, type TalkBoardValue } from './talk_board'

test('a live recording keeps its chat scope as its board opens and closes', async () => {
  const { doc, saved } = browser_install()
  const { slot_get, slot_release } = await import('./composer_slots')
  const composer_mod = await import('./chat_composer')
  expect(composer_mod).toHaveProperty('use_composer_scope')
  const board_mod: unknown = await import('./talk_board')
  expect(board_mod).toHaveProperty('ChatScopeHost')
  const Host = (board_mod as { ChatScopeHost: Context<ChatScope | null | undefined> }).ChatScopeHost
  const use_scope = composer_mod.use_composer_scope
  const session = 'abcdabcdabcdabcd'
  const chat = 'm-1fd877e005778aba-1'
  const held = {
    levels: [0.5], pauses: [], seconds: () => 0, dead: () => false, waking: () => false,
    heard: () => false, pause() {}, resume() {}, finish: () => new Promise(() => {}), cancel() {},
  }
  const scope_of = () =>
    ({ primed: {}, after: () => () => {}, every: () => () => {}, record: async () => held }) as
      unknown as ChatScope
  const host = scope_of()
  const board = scope_of()
  let voice: Voice | null = null
  let seen: ChatScope | null = null
  function Page({ band }: { band: TalkBoardValue | null }) {
    const props = {
      composer: { at: chat, voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() {}, voice_set() {}, without() {}, aside: async () => ({}) },
      composer_props: { session, linked: true, online: true },
    }
    seen = use_scope(session).scope
    voice = use_voice(props as unknown as ChatProps, seen)
    return band === null ? null : createElement(TalkBoard.Provider, { value: band }, null)
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  const render = (band: TalkBoardValue | null) =>
    act(async () => {
      root.render(
        createElement(Host.Provider, { value: host }, createElement(Page, { band })),
      )
    })
  const talk_board: TalkBoardValue = {
    session, editor: null, take: null, chat_open: false, auto: null, scope: board,
  }
  try {
    await render(null)
    expect(seen === host).toBe(true)
    await act(async () => { voice!.press() })
    expect(voice!.phase).toBe('recording')
    await render(talk_board)
    expect(seen === host).toBe(true)
    expect(voice!.phase).toBe('recording')
    await render(null)
    expect(seen === host).toBe(true)
    expect(voice!.phase).toBe('recording')
    expect(slot_get(session, chat).view.draft.voice).toBeUndefined()
  } finally {
    await act(async () => { voice?.discard(); root.unmount() })
    slot_release(slot_get(session, chat))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

test('auto-send starts no recording for the chat left while the message saved', async () => {
  const { doc, saved } = browser_install()
  const { chat_scope } = await import('./chat_scope')
  const { slot_get, slot_release } = await import('./composer_slots')
  const values = new Map<string, string>()
  const storage = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  }
  Object.assign(window, { localStorage: storage, sessionStorage: storage })
  const session = 'aaaaaaaaaaaaaaaa'
  const moss = 'm-1fd877e005778aba-1'
  const pip = 'm-1fd877e005778aba-2'
  const stop = Promise.withResolvers<void>()
  const bytes = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0])
  const tracks = () => [Object.assign(new EventTarget(), {
    readyState: 'live', muted: false, stop() { this.readyState = 'ended' },
  })]
  class Recorder {
    static isTypeSupported() { return true }
    state = 'inactive'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      queueMicrotask(async () => {
        await stop.promise
        this.ondataavailable?.({ data: new Blob([bytes]) })
        this.onstop?.()
      })
    }
  }
  Object.defineProperty(globalThis, 'MediaRecorder', {
    value: Recorder, configurable: true, writable: true,
  })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true,
    value: { getUserMedia: async () => ({ getTracks: tracks, getAudioTracks: tracks }) } })
  const scope = chat_scope(session)
  let voice: Voice | null = null
  function Page({ at }: { at: string }) {
    const props = {
      composer: { at, voice: undefined, pending: null, readable: true, busy: false, send() {} },
      composer_props: { session, linked: true, online: true },
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { at: moss })) })
    await act(async () => { voice!.press(); await Bun.sleep(20) })
    expect(voice!.phase).toBe('recording')
    await act(async () => { voice!.send() })
    await act(async () => { root.render(createElement(Page, { at: pip })) })
    await act(async () => { stop.resolve(); await Bun.sleep(50) })
    expect(slot_get(session, moss).view.draft.voice).toBeDefined()
    expect(slot_get(session, pip).view.draft.voice).toBeUndefined()
    expect(voice!.phase).toBe('idle')
  } finally {
    await act(async () => { voice?.discard(); root.unmount() })
    scope.close()
    slot_release(slot_get(session, moss))
    slot_release(slot_get(session, pip))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

test('saving sound alone in one chat leaves no Stop recording in another', async () => {
  const { doc, saved } = browser_install()
  const { VoiceError } = await import('./voice_record')
  const saving = Promise.withResolvers<never>()
  const held = {
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, pause() {}, resume() {},
    finish: () => saving.promise, cancel() {},
  }
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => held } as unknown as ChatScope
  let voice: Voice | null = null
  function Page({ at }: { at: string }) {
    const props = { composer: { at, voice: undefined, pending: null, readable: true, busy: false,
      send() {} }, composer_props: { session: 'abcdabcdabcdabcd', linked: true, online: true } }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { at: 'a' })) })
    await act(async () => { voice!.hold(); await Bun.sleep(0) })
    expect(voice!.raw).toBe(true)
    await act(async () => { root.render(createElement(Page, { at: 'b' })) })
    expect(voice!.phase).toBe('idle')
    expect(voice!.raw).toBe(false)
  } finally {
    await act(async () => { saving.reject(new VoiceError('Not kept.')); await Bun.sleep(0) })
    await act(async () => { voice?.discard(); root.unmount() })
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

test('a failed save in one chat leaves no error caption on another', async () => {
  const { doc, saved } = browser_install()
  const { VoiceError } = await import('./voice_record')
  const session = 'abcdabcdabcdabcd'
  let held: unknown
  let voice: Voice | null = null
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => held } as unknown as ChatScope
  function Page({ at }: { at: string | undefined }) {
    const props = { composer: { at, voice: undefined, pending: null, readable: true, busy: false,
      send() {} }, composer_props: { session, linked: true, online: true } }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const first = createRoot(doc.createElement('DIV') as unknown as Element)
  let second: ReturnType<typeof createRoot> | null = null
  try {
    held = {
      levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
      heard: () => true, pause() {}, resume() {},
      finish: () => Promise.reject(new VoiceError('Nothing was recorded. Try again.')),
    }
    await act(async () => { first.render(createElement(Page, { at: 'a' })) })
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    expect(voice!.phase).toBe('recording')
    await act(async () => { first.render(createElement(Page, { at: 'b' })); await Bun.sleep(20) })
    expect(voice!.caption).toBe('')
    await act(async () => { first.render(createElement(Page, { at: 'a' })) })
    expect(voice!.caption).toBe('Nothing was recorded. Try again.')
    await act(async () => { first.unmount() })

    const failed = Promise.withResolvers<never>()
    held = {
      levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
      heard: () => true, pause() {}, resume() {}, cancel() {}, finish: () => failed.promise,
    }
    second = createRoot(doc.createElement('DIV') as unknown as Element)
    await act(async () => { second!.render(createElement(Page, { at: undefined })) })
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    expect(voice!.phase).toBe('recording')
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    await act(async () => { second!.render(createElement(Page, { at: 'a' })); await Bun.sleep(0) })
    await act(async () => { voice!.discard() })
    await act(async () => { failed.reject(new VoiceError('late')); await Bun.sleep(20) })
    expect(voice!.caption).toBe('late')
  } finally {
    await act(async () => { first.unmount(); second?.unmount() })
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})
test('a saving recording the board split moves to a new chat stays in that chat', async () => {
  const { doc, saved } = browser_install()
  const values = new Map<string, string>()
  const storage = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  }
  Object.assign(window, { localStorage: storage, sessionStorage: storage })
  const session = 'eeeeeeeeeeeeeeee'
  const chat = 'm-1fd877e005778aba-1'
  const other = 'm-1fd877e005778aba-2'
  const deferred = Promise.withResolvers<VoiceDraft>()
  const piece: VoiceDraft = {
    session, type: 'audio/webm', seconds: 1, audio: btoa('\x1a\x45\xdf\xa3'),
  }
  const held = (finish: () => Promise<VoiceDraft>): Recording => ({
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, after: undefined, pause() {}, resume() {}, finish, cancel() {},
  })
  let calls = 0
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => (++calls === 1 ? held(() => deferred.promise)
      : held(() => new Promise<VoiceDraft>(() => {}))) } as unknown as ChatScope
  let voice: Voice | null = null
  function Page({ at }: { at: string | undefined }) {
    const props = {
      composer: { at, voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() {}, voice_set() {}, without() {} },
      composer_props: { session, linked: true, online: true },
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { at: undefined })) })
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    await act(async () => { root.render(createElement(Page, { at: chat })); await Bun.sleep(0) })
    await act(async () => { root.render(createElement(Page, { at: other })); await Bun.sleep(0) })
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    await act(async () => { deferred.resolve(piece); await Bun.sleep(20) })
    expect(slot_get(session, chat).view.draft.voice).toBeDefined()
    expect(slot_get(session, undefined).view.draft.voice).toBeUndefined()
  } finally {
    await act(async () => { voice?.discard(); root.unmount() })
    for (const at of [undefined, chat, other]) slot_release(slot_get(session, at))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

test('a recording sent before a board split sends in the chat that received it', async () => {
  const { doc, saved } = browser_install()
  const values = new Map<string, string>()
  const store = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  }
  Object.assign(window, { localStorage: store, sessionStorage: store })
  const session = 'fadecafefadecafe'
  const chat = 'm-1fd877e005778aba-1'
  const deferred = Promise.withResolvers<VoiceDraft>()
  const held: Recording = {
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, after: undefined, pause() {}, resume() {},
    finish: () => deferred.promise, cancel() {},
  }
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => held } as unknown as ChatScope
  const sent: (string | undefined)[] = []
  let voice: Voice | null = null
  function Page({ at }: { at: string | undefined }) {
    const props = {
      composer: { at, voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() { sent.push(at) }, voice_set() {}, without() {} },
      composer_props: { session, linked: true, online: true },
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { at: undefined })) })
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    expect(voice!.recording).toBe(true)
    await act(async () => { voice!.send(); await Bun.sleep(0) })
    await act(async () => { root.render(createElement(Page, { at: chat })); await Bun.sleep(0) })
    await act(async () => {
      deferred.resolve({
        session, type: 'audio/webm', seconds: 1, audio: btoa('\x1a\x45\xdf\xa3'),
      })
      await Bun.sleep(20)
    })
    expect(sent).toEqual([chat])
  } finally {
    await act(async () => { root.unmount() })
    for (const at of [undefined, chat]) slot_release(slot_get(session, at))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

test('a caption stays with its chat when another chat fails too', async () => {
  const { doc, saved } = browser_install()
  const { VoiceError } = await import('./voice_record')
  const { slot_get, slot_release } = await import('./composer_slots')
  const session = 'abcdabcdabcdabcd'
  let calls = 0
  const held = {
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, pause() {}, resume() {},
    finish: () => Promise.reject(new VoiceError('First chat failed.')), cancel() {},
  }
  const scope = {
    primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => {
      if (++calls === 1) return held
      throw new VoiceError('Second chat failed.')
    },
  } as unknown as ChatScope
  let voice: Voice | null = null
  function Page({ at }: { at: string | undefined }) {
    const props = {
      composer: { at, voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() {}, voice_set() {}, without() {}, aside: async () => ({}) },
      composer_props: { session, linked: true, online: true },
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { at: 'a' })) })
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    expect(voice!.recording).toBe(true)
    await act(async () => { voice!.press(); await Bun.sleep(20) })
    expect(voice!.caption).toBe('First chat failed.')
    await act(async () => { root.render(createElement(Page, { at: 'b' })) })
    expect(voice!.caption).toBe('')
    await act(async () => { voice!.press(); await Bun.sleep(20) })
    expect(voice!.caption).toBe('Second chat failed.')
    await act(async () => { root.render(createElement(Page, { at: 'a' })) })
    expect(voice!.caption).toBe('First chat failed.')
  } finally {
    await act(async () => { root.unmount() })
    for (const at of ['a', 'b']) slot_release(slot_get(session, at))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

function gated_recorder(gate: Promise<void>, requests: { count: number }) {
  const bytes = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0])
  const tracks = () => [Object.assign(new EventTarget(), {
    readyState: 'live', muted: false, stop() { this.readyState = 'ended' },
  })]
  const recorders: Recorder[] = []
  class Recorder {
    static isTypeSupported() { return true }
    state = 'inactive'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    start() { this.state = 'recording'; recorders.push(this) }
    stop() {
      this.state = 'inactive'
      const wait = recorders[0] === this ? gate : Promise.resolve()
      queueMicrotask(async () => {
        await wait
        this.ondataavailable?.({ data: new Blob([bytes]) })
        this.onstop?.()
      })
    }
  }
  Object.defineProperty(globalThis, 'MediaRecorder', {
    value: Recorder, configurable: true, writable: true,
  })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true,
    value: { getUserMedia: async () => {
      requests.count += 1
      return { getTracks: tracks, getAudioTracks: tracks }
    } } })
}

test('an auto-send save stops listening when the chat list opens', async () => {
  const { doc, saved } = browser_install()
  const { chat_scope } = await import('./chat_scope')
  const { slot_get, slot_release } = await import('./composer_slots')
  const session = 'bbbbbbbbbbbbbbbb'
  const chat = 'm-1fd877e005778aba-1'
  const gate = Promise.withResolvers<void>()
  const requests = { count: 0 }
  gated_recorder(gate.promise, requests)
  const scope = chat_scope(session)
  let voice: Voice | null = null
  function Page({ listed }: { listed: boolean }) {
    const props = {
      composer: { at: chat, voice: undefined, pending: null, readable: true, busy: false,
        send() {} },
      composer_props: { session, linked: true, online: true },
      listed,
    }
    if (listed) gate.resolve()
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { listed: false })) })
    await act(async () => { voice!.press(); await Bun.sleep(20) })
    expect(voice!.phase).toBe('recording')
    expect(requests.count).toBe(1)
    await act(async () => { voice!.send() })
    await act(async () => { root.render(createElement(Page, { listed: true })) })
    await act(async () => { await Bun.sleep(50) })
    expect(voice!.phase).toBe('idle')
    expect(requests.count).toBe(1)
    await act(async () => { root.render(createElement(Page, { listed: false })) })
    await act(async () => { voice!.press(); await Bun.sleep(20) })
    expect(voice!.phase).toBe('recording')
    expect(requests.count).toBe(2)
  } finally {
    await act(async () => { voice?.discard(); root.unmount() })
    scope.close()
    slot_release(slot_get(session, chat))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

const hold_list_page = `
process.on('unhandledRejection', () => {})
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
${StubNode.toString()}
${StubDoc.toString()}
${browser_install.toString()}
const { doc } = browser_install()
Object.assign(doc, { createElementNS: (_ns, tag) => doc.createElement(tag),
  visibilityState: 'visible' })
doc.documentElement.dataset = {}
StubNode.prototype.setPointerCapture = () => {}
Object.assign(navigator, { platform: '', userAgent: '' })
const values = new Map([
  ['yink.kept.features', JSON.stringify({ features: { hold_record: true } })],
])
const store = {
  getItem: (name) => values.get(name) ?? null,
  setItem: (name, value) => void values.set(name, value),
  removeItem: (name) => void values.delete(name),
  key: (index) => [...values.keys()][index] ?? null,
  get length() { return values.size },
}
Object.assign(window, { localStorage: store, sessionStorage: store, navigator })
for (const [name, value] of Object.entries({
  HTMLElement: StubNode, getComputedStyle: () => ({ getPropertyValue: () => '0ms' }),
  requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
})) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
const { use_voice, VoiceButton } = await import('./chat_voice')
const calls = []
const held = {
  levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
  heard: () => true, pause() {}, resume() {}, cancel() {},
  finish: async () => ({ session: 'abcdabcdabcdabcd', type: 'audio/webm', seconds: 1,
    audio: btoa('\\x1a\\x45\\xdf\\xa3') }),
}
const scope = { primed: {}, after: () => () => {}, every: () => () => {},
  record: async (_full, _spent, raw) => { calls.push(raw); return held } }
let voice = null
function Page({ listed }) {
  const props = {
    composer: { at: 'a', voice: undefined, pending: null, readable: true, busy: false,
      send() {}, voice_set() {}, without() {} },
    composer_props: { session: 'abcdabcdabcdabcd', linked: true, online: true },
    listed,
  }
  voice = use_voice(props, scope)
  return createElement(VoiceButton, { voice })
}
const root = createRoot(doc.createElement('DIV'))
await act(async () => { root.render(createElement(Page, { listed: false })) })
await act(async () => { await Bun.sleep(0) })
const container = root._internalRoot.containerInfo
const find = (node) => node.nodeName === 'BUTTON' ? node
  : node.childNodes.map(find).find((found) => found !== null) ?? null
const button = find(container)
const key = Object.keys(button).find((name) => name.startsWith('__reactProps$'))
await act(async () => {
  button[key].onPointerDown({ type: 'pointerdown', pointerId: 1, clientX: 300, clientY: 0,
    timeStamp: 0, button: 0, isPrimary: true, pointerType: 'mouse', currentTarget: button })
})
await act(async () => {
  root.render(createElement(Page, { listed: true }))
  await Bun.sleep(0)
})
await act(async () => { await Bun.sleep(420) })
const result = { calls, recording: voice.recording }
await act(async () => { root.unmount() })
console.log(JSON.stringify(result)); process.exit(0)
`

test('a hold pressed before the chat list opens starts no recording once it is open', () => {
  const run = Bun.spawnSync([process.execPath, '-e', hold_list_page], {
    cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe', timeout: 15_000,
  })
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1) ?? '')).toEqual({
    calls: [], recording: false,
  })
}, 20_000)

test('a take sent from the board after its draft is edited stays in the board chat', async () => {
  const { use_talk_draft } = await import('./talk_card')
  const { TalkBoard } = await import('./talk_board')
  const { TalkTake } = await import('./talk_take')
  const { slot_get, slot_keep, slot_release } = await import('./composer_slots')
  const { draft_empty } = await import('./chat_delivery')
  const { doc, saved } = browser_install()
  const values = new Map<string, string>()
  const store = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  }
  Object.assign(window, { localStorage: store, sessionStorage: store })
  Object.assign(window, { location: { protocol: 'https:', host: 'example' } })
  const session = 'abcdabcdabcdabcd'
  const moss = 'm-1fd877e005778aba-1'
  const id = '0190f3a2-7c1e-7b0a-9d3e-000000000001'
  const gate = Promise.withResolvers<void>()
  const before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/take/view')) await gate.promise
    return Response.json({ id, page: 'page:page', length_ms: 1000, stopped: true, hearing: false,
      rev: 2, phrases: [{ n: 1, start_ms: 0, end_ms: 1000, ids: [], drawn_ms: [], state: 'heard',
        text: 'hi' }] })
  }) as unknown as typeof fetch
  slot_keep(slot_get(session, undefined), { ...draft_empty, text: 'hello there' }, {}, false)
  const take = new TalkTake(session)
  take.held.set([{ id, length_ms: 1000, mode: 'sketch', board_ready: Promise.resolve(true),
    said: [{ n: 1, start_ms: 0, end_ms: 1000, ids: [], drawn_ms: [] }] }])
  const joined = [{ id: moss, label: 'Moss' }]
  const led: string[] = []
  let drafted: ReturnType<typeof use_talk_draft> | null = null
  function Field() {
    drafted = use_talk_draft({
      composer: {
        at: undefined, text: 'hello there', pending: null, readable: true, busy: false,
        send_led: async (lead: string | readonly string[], dest?: string | null) => {
          led.push(`${dest === undefined ? 'now' : dest ?? 'board'}:${lead}`)
          return true
        },
      },
      composer_props: { session, linked: true, online: true },
      chat: { agents: [], items: [], messages: [], crew: [], members: joined },
      lane: null,
    } as never)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => {
      root.render(createElement(TalkBoard.Provider,
        { value: { session, editor: null, take, chat_open: true } }, createElement(Field)))
      await Bun.sleep(0)
    })
    await act(async () => { drafted!.send(); await Bun.sleep(0) })
    const edited = slot_get(session, undefined)
    slot_keep(edited, { ...edited.view.draft, text: 'goodbye' }, {}, false)
    await act(async () => { gate.resolve(); await Bun.sleep(20) })
    expect(led).toEqual([`board:${id}`])
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    for (const chat of [undefined, moss]) slot_release(slot_get(session, chat))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

function saving_voice(session: string, chat: string) {
  const { doc, saved } = browser_install()
  const gate = Promise.withResolvers<void>()
  const piece = { session, type: 'audio/webm', seconds: 1, audio: btoa('\x1a\x45\xdf\xa3') }
  const held = {
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, pause() {}, resume() {},
    finish: async () => { await gate.promise; return piece }, cancel() {},
  }
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => held } as unknown as ChatScope
  const values = new Map<string, string>()
  const store = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  }
  Object.assign(window, { localStorage: store, sessionStorage: store })
  let voice: Voice | null = null
  function Page({ listed = false }: { listed?: boolean }) {
    const props = {
      composer: { at: chat, voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() {}, voice_set() {}, without() {}, aside: async () => ({}) },
      composer_props: { session, linked: true, online: true }, listed,
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  return { doc, saved, gate, Page, voice: () => voice! }
}

async function voice_save_route(
  session: string,
  chat: string,
  route: (
    voice: Voice,
    root: ReturnType<typeof createRoot>,
    Page: (props: { listed?: boolean }) => null,
  ) => Promise<void>,
) {
  const { doc, saved, gate, Page, voice } = saving_voice(session, chat)
  const { slot_get, slot_release } = await import('./composer_slots')
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page)) })
    await act(async () => { voice().press(); await Bun.sleep(0) })
    expect(voice().recording).toBe(true)
    await route(voice(), root, Page)
    await act(async () => { gate.resolve(); await Bun.sleep(20) })
    expect(slot_get(session, chat).view.draft.voice).toBeDefined()
  } finally {
    await act(async () => { voice().discard(); root.unmount() })
    slot_release(slot_get(session, chat))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
}

test('a quiet restart after the chat stops listening keeps the saved recording', async () => {
  await voice_save_route('dddddddddddddddd', 'm-1fd877e005778aba-1', async (voice, root, Page) => {
    const mine = voice
    await act(async () => { root.render(createElement(Page, { listed: true })) })
    mine.close()
    mine.restart()
  })
})

test('a quiet restart or close while the recording saves keeps it in its draft', async () => {
  await voice_save_route('eeeeeeeeeeeeeeee', 'm-1fd877e005778aba-1', async (voice) => {
    await act(async () => { voice.send(); await Bun.sleep(0) })
    voice.restart()
    voice.close()
  })
})

test('a microphone granted during a slow chat leave starts nothing', async () => {
  const { doc, saved } = browser_install()
  const { useLayoutEffect } = await import('react')
  const { slot_get, slot_release } = await import('./composer_slots')
  const values = new Map<string, string>()
  const store = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  }
  Object.assign(window, { localStorage: store, sessionStorage: store })
  const session = 'abcdabcdabcdabcd', chat = 'm-1fd877e005778aba-1'
  const piece: VoiceDraft = {
    session, type: 'audio/webm', seconds: 1, audio: btoa('\x1a\x45\xdf\xa3'),
  }
  let opened: ((value: Recording) => void) | null = null
  let voice: Voice | null = null
  let cancelled = 0
  let armed = false
  const held: Recording = {
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, after: undefined, pause() {}, resume() {},
    finish: async () => piece,
    cancel() { cancelled += 1 },
  }
  const scope = {
    primed: {}, after: () => () => {}, every: () => () => {},
    record: () => new Promise<Recording>((resolve) => { opened = resolve }),
  } as unknown as ChatScope
  function Page({ at, listed }: { at: string | undefined; listed: boolean }) {
    const props = {
      composer: {
        at, voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() {}, voice_set() {}, without() {}, aside: async () => ({}),
      },
      composer_props: { session, linked: true, online: true },
      listed,
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    useLayoutEffect(() => {
      if (!armed || (at === chat && !listed)) return
      const until = Date.now() + 12
      while (Date.now() < until) {}
      opened?.(held)
    }, [at, listed])
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    for (const next of [{ at: 'm-1fd877e005778aba-2', listed: false },
      { at: undefined, listed: false }, { at: chat, listed: true }]) {
      await act(async () => { root.render(createElement(Page, { at: chat, listed: false })) })
      opened = null; cancelled = 0
      await act(async () => { voice!.press() })
      expect(voice!.phase).toBe('starting')
      armed = true
      root.render(createElement(Page, next))
      await Bun.sleep(50)
      expect(cancelled).toBe(1)
      expect(slot_get(session, chat).view.draft.voice).toBeUndefined()
    }
  } finally {
    await act(async () => { voice?.discard(); root.unmount() })
    slot_release(slot_get(session, chat))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

test('a saving recording stays in its chat through a chat with no agent', async () => {
  const { doc, saved } = browser_install()
  const values = new Map<string, string>()
  const storage = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  }
  Object.assign(window, { localStorage: storage, sessionStorage: storage })
  const session = 'abababababababab'
  const first = 'm-1fd877e005778aba-1'
  const other = 'm-1fd877e005778aba-2'
  const deferred = Promise.withResolvers<VoiceDraft>()
  const piece: VoiceDraft = {
    session, type: 'audio/webm', seconds: 1, audio: btoa('\x1a\x45\xdf\xa3'),
  }
  const held: Recording = {
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, after: undefined, pause() {}, resume() {},
    finish: () => deferred.promise, cancel() {},
  }
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => held } as unknown as ChatScope
  let voice: Voice | null = null
  function Page({ at }: { at: string | undefined }) {
    const props = {
      composer: { at, voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() {}, voice_set() {}, without() {} },
      composer_props: { session, linked: true, online: true },
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Page, { at: first })) })
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    expect(voice!.capturing).toBe(true)
    await act(async () => {
      root.render(createElement(Page, { at: undefined }))
      await Bun.sleep(0)
    })
    await act(async () => { root.render(createElement(Page, { at: other })); await Bun.sleep(0) })
    await act(async () => { deferred.resolve(piece); await Bun.sleep(20) })
    expect(slot_get(session, other).view.draft.voice).toBeUndefined()
    expect(slot_get(session, first).view.draft.voice).toBeDefined()
  } finally {
    await act(async () => { voice?.discard(); root.unmount() })
    for (const at of [undefined, first, other]) slot_release(slot_get(session, at))
    for (const [key, prior] of saved) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
  }
})

function memory_storage() {
  const values = new Map<string, string>()
  return {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  }
}

function voice_piece(session: string, sound: number): VoiceDraft {
  const unknown = [1, 255, 255, 255, 255, 255, 255, 255]
  const element = (name: number[], body: number[]) => [...name, 0x80 | body.length, ...body]
  const bytes = Uint8Array.from([
    ...element([0x1a, 0x45, 0xdf, 0xa3], [0x42, 0x82, 0x84, 119, 101, 98, 109]),
    ...[0x18, 0x53, 0x80, 0x67, ...unknown],
    ...element([0x15, 0x49, 0xa9, 0x66], element([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40])),
    ...element([0x16, 0x54, 0xae, 0x6b], [0xae, 0x80]),
    ...[0x1f, 0x43, 0xb6, 0x75, ...unknown],
    ...element([0xe7], [0]),
    ...element([0xa3], [0x81, 0, 0, 0x80, sound]),
  ])
  return { session, type: 'audio/webm', seconds: 1,
    audio: btoa(String.fromCharCode(...bytes)) }
}

test('a held take and recording sent together follow a board split', async () => {
  const { use_talk_draft } = await import('./talk_card')
  const { TalkBoard } = await import('./talk_board')
  const { TalkTake } = await import('./talk_take')
  const { doc, saved } = browser_install(), store = memory_storage()
  Object.assign(window, { localStorage: store, sessionStorage: store,
    location: { protocol: 'https:', host: 'example', reload() {} } })
  const before = globalThis.fetch, id = '0190f3a2-7c1e-7b0a-9d3e-000000000001'
  globalThis.fetch = (async () => Response.json({ id, page: 'page:page', length_ms: 1000,
    stopped: true, hearing: false, rev: 1, phrases: [{ n: 1, start_ms: 0, end_ms: 1000,
      ids: [], drawn_ms: [], state: 'heard', text: 'hi' }] })) as unknown as typeof fetch
  const session = 'cafebabecafebabe'
  const first = 'm-1fd877e005778aba-1', other = 'm-1fd877e005778aba-2'
  const gate = Promise.withResolvers<VoiceDraft>()
  const held: Recording = { levels: [0.5], pauses: [], seconds: () => 1, dead: () => false,
    waking: () => false, heard: () => true, after: undefined, pause() {}, resume() {},
    finish: () => gate.promise, cancel() {} }
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => held } as unknown as ChatScope
  const take = new TalkTake(session)
  take.held.set([{ id, length_ms: 1000, mode: 'sketch', board_ready: Promise.resolve(true),
    said: [{ n: 1, start_ms: 0, end_ms: 1000, ids: [], drawn_ms: [] }] }])
  const joined = [{ id: first, label: 'Moss' }, { id: other, label: 'Pip' }]
  const led: string[] = []
  let voice: Voice | null = null, talk: { send: () => void } | null = null
  function Page({ at }: { at: string | undefined }) {
    const props = {
      composer: {
        at, text: '', voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() {}, voice_set() {}, without() {}, aside: async () => ({}),
        send_led: async (lead: string | readonly string[], dest?: string | null) => {
          led.push(`${dest ?? 'board'}:${String(lead)}`); return true
        },
      },
      composer_props: { session, linked: true, online: true },
      chat: { agents: [], items: [], messages: [], members: joined },
      lane: at === undefined ? null : at === first ? 'Moss' : 'Pip',
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    talk = use_talk_draft(props as unknown as ChatProps)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  const show = (at: string | undefined) => act(async () => {
    root.render(createElement(TalkBoard.Provider,
      { value: { session, editor: null, take, chat_open: true } }, createElement(Page, { at })))
    await Bun.sleep(0)
  })
  try {
    await show(undefined)
    await act(async () => { voice!.press(); await Bun.sleep(0) })
    expect(voice!.recording).toBe(true)
    await act(async () => { voice!.kept_then(talk!.send); await Bun.sleep(0) })
    await show(first)
    await act(async () => {
      gate.resolve({ session, type: 'audio/webm', seconds: 1, audio: btoa('\x1a\x45\xdf\xa3') })
      await Bun.sleep(30)
    })
    expect(led).toEqual([`${first}:${id}`])
    expect(take.held.get()).toEqual([])
  } finally {
    await act(async () => { voice?.discard(); root.unmount() })
    for (const at of [undefined, first, other]) slot_release(slot_get(session, at))
    globalThis.fetch = before
    for (const [key, prior] of saved) {
      if (prior === undefined) Reflect.deleteProperty(globalThis, key)
      else Object.defineProperty(globalThis, key, prior)
    }
  }
})

test('an older recording stays first and a discarded one stays out', async () => {
  const { doc, saved } = browser_install()
  const store = memory_storage()
  Object.assign(window, { localStorage: store, sessionStorage: store })
  const session = 'dadabadadabadaba'
  const first = 'm-1fd877e005778aba-1'
  const other = 'm-1fd877e005778aba-2'
  const gates = [0, 1, 2].map(() => Promise.withResolvers<VoiceDraft>())
  const pieces = [voice_piece(session, 1), voice_piece(session, 3), voice_piece(session, 9)]
  let calls = 0
  const scope = { primed: {}, after: () => () => {}, every: () => () => {},
    record: async (): Promise<Recording> => {
      const gate = gates[calls]!.promise
      calls += 1
      return { levels: [0.5], pauses: [], seconds: () => 1, dead: () => false,
        waking: () => false, heard: () => true, after: undefined, pause() {}, resume() {},
        finish: () => gate, cancel() {} }
    } } as unknown as ChatScope
  let voice: Voice | null = null
  function Page({ at }: { at: string | undefined }) {
    const props = {
      composer: { at, voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() {}, voice_set() {}, without() {}, aside: async () => ({}) },
      composer_props: { session, linked: true, online: true },
    }
    voice = use_voice(props as unknown as ChatProps, scope)
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  const show = (at: string | undefined) => act(async () => {
    root.render(createElement(Page, { at })); await Bun.sleep(0)
  })
  const turn = () => act(async () => { voice!.press(); await Bun.sleep(0) })
  try {
    await show(first)
    await turn(); await turn()
    await show(other)
    await turn(); await turn()
    expect(calls).toBe(2)
    await show(first)
    await turn(); await turn()
    expect(calls).toBe(3)
    await act(async () => { gates[2]!.resolve(pieces[2]!); await Bun.sleep(20) })
    expect(slot_get(session, first).view.draft.voice).toBeUndefined()
    await act(async () => { voice!.discard(); gates[0]!.resolve(pieces[0]!); await Bun.sleep(20) })
    expect(slot_get(session, first).view.draft.voice?.audio).toBe(pieces[0]!.audio)
    await act(async () => { gates[1]!.resolve(pieces[1]!); await Bun.sleep(10) })
  } finally {
    await act(async () => { voice?.discard(); root.unmount() })
    for (const at of [first, other]) slot_release(slot_get(session, at))
    for (const [key, prior] of saved) {
      if (prior === undefined) Reflect.deleteProperty(globalThis, key)
      else Object.defineProperty(globalThis, key, prior)
    }
  }
})
