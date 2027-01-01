import { afterEach, beforeEach, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { type VoiceDraft } from '../shared/chat_voice'
import {
  draft_chat_load,
  draft_empty,
  draft_key,
  drafts_lighten,
  send_prepare,
  type DraftStores,
} from './chat_delivery'
import type { ChatProps } from './chat_pane'
import type { ChatScope } from './chat_scope'
import { request_handed_back } from './chat_state'
import { use_voice } from './chat_voice'
import { slot_get, slot_release } from './composer_slots'
import { voice_continuable, voice_keep } from './voice_kept'
import type { Recording } from './voice_record'
import { webm_join } from './webm_join'

const session = 'abcdabcdabcdabcd'
const moss = 'm-1fd877e005778aba-1'
const pip = 'm-1fd877e005778aba-2'
const held = new Map<string, string>()
const storage = {
  getItem: (name: string) => held.get(name) ?? null,
  setItem: (name: string, value: string) => void held.set(name, value),
  removeItem: (name: string) => void held.delete(name),
  get length() {
    return held.size
  },
  key: (index: number) => [...held.keys()][index] ?? null,
}
const stores: DraftStores = { local: storage, tab: storage }
const before = Object.getOwnPropertyDescriptor(globalThis, 'window')

beforeEach(() => {
  const page = { localStorage: storage, sessionStorage: storage }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page })
})

afterEach(() => {
  for (const chat of [moss, pip]) slot_release(slot_get(session, chat))
  held.clear()

  if (before) Object.defineProperty(globalThis, 'window', before)
  else Reflect.deleteProperty(globalThis, 'window')
})

const unknown = [1, 255, 255, 255, 255, 255, 255, 255]
const element = (name: number[], body: number[]) => [...name, 0x80 | body.length, ...body]
function recording(sounds: number[], cut = 0) {
  const block = (sound: number, index: number) =>
    element([0xa3], [0x81, 0, index * 20, 0x80, sound])
  const bytes = [
    ...element([0x1a, 0x45, 0xdf, 0xa3], [0x42, 0x82, 0x84, 119, 101, 98, 109]),
    ...[0x18, 0x53, 0x80, 0x67, ...unknown],
    ...element([0x15, 0x49, 0xa9, 0x66], element([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40])),
    ...element([0x16, 0x54, 0xae, 0x6b], [0xae, 0x80]),
    ...[0x1f, 0x43, 0xb6, 0x75, ...unknown],
    ...element([0xe7], [0]),
    ...sounds.flatMap(block),
  ]
  return Uint8Array.from(bytes.slice(0, bytes.length - cut))
}

function blocks(bytes: Uint8Array) {
  const found: [number, number][] = []

  for (let at = 0; at + 10 <= bytes.length; at++) {
    const head = [0xa3, 0x10, 0, 0, 5, 0x81]

    if (head.every((byte, index) => bytes[at + index] === byte)) {
      found.push([bytes[at + 6]! * 256 + bytes[at + 7]!, bytes[at + 9]!])
    }
  }

  return found
}

const piece = (sounds: number[], seconds: number): VoiceDraft => ({
  session,
  type: 'audio/webm',
  seconds,
  audio: btoa(String.fromCharCode(...recording(sounds))),
  early: '00000000-0000-4000-8000-000000000000',
})

const sound_of = (voice: VoiceDraft) => {
  const bytes = Uint8Array.from(atob(voice.audio), (c) => c.charCodeAt(0))
  return blocks(webm_join([bytes])!).map(([, sound]) => sound)
}

const heard = { levels: [0.5, 1], pauses: [] }

test('pieces join in order, each after the last, and a cut block is left out', () => {
  const whole = webm_join([recording([1, 2, 3]), recording([4, 5], 2), recording([6])])!
  expect(blocks(whole)).toEqual([[0, 1], [20, 2], [40, 3], [60, 4], [80, 6]])
  expect(webm_join([whole, recording([7])])).not.toBeNull()
  expect(webm_join([recording([1]), new TextEncoder().encode('not a recording')])).toBeNull()
  expect(webm_join([recording([1]).subarray(0, 20), recording([2])])).toBeNull()
})

test('each chat keeps its own recording, and going on adds to it', () => {
  expect(voice_keep(session, moss, piece([1, 2], 1), heard)).toBe(true)
  expect(voice_keep(session, pip, piece([9], 1), heard)).toBe(true)
  expect(voice_keep(session, moss, piece([3], 2.5), heard)).toBe(true)

  const kept = draft_chat_load(session, stores, moss)
  expect(sound_of(kept.voice!)).toEqual([1, 2, 3])
  expect(kept.voice!.seconds).toBe(3.5)
  expect(kept.voice!.peaks).toHaveLength(4)
  expect(kept.strip).toEqual({ seconds: 3.5, levels: [50, 100, 50, 100], pauses: [2] })

  expect(kept.voice!.early).toBeUndefined()
  expect(draft_chat_load(session, stores, pip).voice!.early).toBeDefined()
  expect(sound_of(draft_chat_load(session, stores, pip).voice!)).toEqual([9])
})

test('going on from what is kept, the piece names the whole as the board heard it', () => {
  voice_keep(session, moss, piece([1, 2], 1), heard)
  const after = draft_chat_load(session, stores, moss).voice!.audio
  voice_keep(session, moss, piece([3], 1), { ...heard, after })
  const whole = draft_chat_load(session, stores, moss).voice!
  expect(sound_of(whole)).toEqual([1, 2, 3])
  expect(whole.early).toBe(piece([3], 1).early!)

  voice_keep(session, moss, piece([4], 1), { ...heard, after })
  expect(draft_chat_load(session, stores, moss).voice!.early).toBeUndefined()
  voice_keep(session, pip, piece([5], 1), { ...heard, after })
  expect(draft_chat_load(session, stores, pip).voice!.early).toBeUndefined()
})

test('a piece that cannot be added leaves what was held', () => {
  expect(voice_keep(session, moss, piece([1], 1), heard)).toBe(true)
  const broken = { ...piece([2], 1), audio: btoa('not a recording') }
  expect(voice_keep(session, moss, broken, heard)).toBe(false)
  expect(sound_of(draft_chat_load(session, stores, moss).voice!)).toEqual([1])
})

test('a full recording, or one that cannot be joined, is not gone on with', () => {
  expect(voice_continuable(piece([1], 60))).toBe(true)
  expect(voice_continuable(piece([1], 119.5))).toBe(false)
  expect(voice_continuable({ ...piece([1], 1), type: 'audio/mp4' })).toBe(false)
})

test('a full device never lets a recording go', () => {
  const other = draft_key('1111111111111111')
  const parked = { text: '', include_sketch: false, pending: null, voice: piece([1], 1) }
  held.set(other, JSON.stringify(parked))
  expect(drafts_lighten(storage, draft_key(session))).toBe(false)
  expect(JSON.parse(held.get(other)!).voice).toBeDefined()
})

test('a message handed back keeps what was recorded since, after its own', () => {
  const said = (sounds: number[], type: VoiceDraft['type'] = 'audio/webm'): VoiceDraft => ({
    session,
    type,
    seconds: 1,
    audio: Buffer.from(recording(sounds)).toString('base64'),
  })
  const crop = { session, png: 'AA', width: 1, height: 1 }
  const request = { ...send_prepare('@Moss look'), crop, voice: said([1, 2]) }
  const strip = { seconds: 1, levels: [50], pauses: [] }
  const field = { ...draft_empty, pending: request, voice: said([3]), strip }
  const back = request_handed_back(field, request, 'look')!
  expect(back).toMatchObject({ text: 'look', crop, pending: null })
  const heard = blocks(Uint8Array.from(Buffer.from(back.voice!.audio, 'base64')))
  expect(heard.map(([, sound]) => sound)).toEqual([1, 2, 3])
  expect(back.voice!.seconds).toBe(2)

  const words = send_prepare('@Moss look')
  expect(request_handed_back(field, words, 'look')).toMatchObject({ voice: field.voice, strip })

  const other = { ...field, voice: said([3], 'audio/mp4') }
  expect(request_handed_back(other, { ...request, voice: said([1], 'audio/mp4') }, '')).toBeNull()
})

class StubNode extends EventTarget {
  nodeType: number
  nodeName: string
  tagName: string
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  ownerDocument: StubDoc | null
  parentNode: StubNode | null = null
  childNodes: StubNode[] = []
  attributes: Record<string, string> = {}
  style = { setProperty() {} }
  private text = ''
  constructor(type: number, name: string, doc: StubDoc | null) {
    super()
    this.nodeType = type
    this.nodeName = name
    this.tagName = name
    this.ownerDocument = doc
  }
  appendChild(child: StubNode) {
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }
  insertBefore(child: StubNode, before: StubNode | null) {
    child.parentNode = this
    const at = before ? this.childNodes.indexOf(before) : -1
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child)
    return child
  }
  removeChild(child: StubNode) {
    const at = this.childNodes.indexOf(child)
    if (at >= 0) this.childNodes.splice(at, 1)
    child.parentNode = null
    return child
  }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v) }
  removeAttribute(k: string) { delete this.attributes[k] }
  get firstChild(): StubNode | null { return this.childNodes[0] ?? null }
  get lastChild(): StubNode | null { return this.childNodes.at(-1) ?? null }
  get nextSibling(): StubNode | null {
    const list = this.parentNode?.childNodes
    return list ? (list[list.indexOf(this) + 1] ?? null) : null
  }
  get textContent(): string {
    return this.nodeType === 3 ? this.text : this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(value: string) {
    if (this.nodeType === 3) this.text = value
    else this.childNodes = value && this.ownerDocument
      ? [this.ownerDocument.createTextNode(value)]
      : []
  }
  contains(node: StubNode): boolean {
    return node === this || this.childNodes.some((child) => child.contains(node))
  }
  get parentElement() { return this.parentNode }
  focus() {}
  blur() {}
}

class StubDoc extends StubNode {
  documentElement: StubNode
  body: StubNode
  activeElement: StubNode | null
  constructor() {
    super(9, '#document', null)
    this.documentElement = new StubNode(1, 'HTML', this)
    this.body = new StubNode(1, 'BODY', this)
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
  }
  createElement(tag: string) { return new StubNode(1, tag.toUpperCase(), this) }
  createElementNS(_ns: string, tag: string) { return new StubNode(1, tag.toUpperCase(), this) }
  createTextNode(text: string) {
    const node = new StubNode(3, '#text', this)
    node.textContent = text
    return node
  }
  createComment() { return new StubNode(8, '#comment', this) }
  getElementById() { return null }
  querySelector() { return null }
  querySelectorAll() { return [] }
  getSelection() { return null }
}

function browser_install() {
  const doc = new StubDoc()
  const entries: Record<string, unknown> = {
    document: doc,
    window: Object.assign(new EventTarget(), {
      document: doc, localStorage: storage, sessionStorage: storage,
      isSecureContext: true, location: { reload() {} }, HTMLIFrameElement: class {},
    }),
    navigator: { mediaDevices: { getUserMedia: async () => ({}) } },
    MediaRecorder: class { static isTypeSupported() { return true } },
    AudioContext: class {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const saved = Object.entries(entries).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
    return [key, prior] as const
  })
  return {
    doc,
    restore() {
      for (const [key, prior] of saved) {
        if (prior) Object.defineProperty(globalThis, key, prior)
        else Reflect.deleteProperty(globalThis, key)
      }
    },
  }
}

test('a voice recording stays on the board where it was spoken when switching boards', async () => {
  const old_board = 'aaaaaaaaaaaaaaaa'
  const new_board = 'bbbbbbbbbbbbbbbb'
  const env = browser_install()
  const draft: VoiceDraft = { ...piece([1, 2], 1), session: old_board }
  const held_rec: Recording = {
    levels: [0.5], pauses: [], seconds: () => 1, dead: () => false, waking: () => false,
    heard: () => true, after: undefined, pause() {}, resume() {},
    finish: async () => draft, cancel() {},
  }
  const scope = {
    signal: new AbortController().signal,
    primed: {}, after: () => () => {}, every: () => () => {},
    record: async () => held_rec,
    auto_send: () => { throw new Error('unused') },
    pause() {}, resume() {}, close() {},
  } as unknown as ChatScope
  let voice: ReturnType<typeof use_voice> | null = null
  function Probe({ board }: { board: string }) {
    const props = {
      composer: {
        at: moss, voice: undefined, pending: null, readable: true, busy: false,
        strip: undefined, send() {}, voice_set() {}, without() {}, aside: async () => ({}),
      },
      composer_props: { session: board, linked: true, online: true },
      chat: { agents: [], crew: [], items: [], messages: [] },
      lane: moss, linked: true, online: true, role: 'draw', title: '',
    } as unknown as ChatProps
    voice = use_voice(props, scope)
    return null
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => { root.render(createElement(Probe, { board: old_board })) })
    await act(async () => { voice!.press() })
    await act(async () => { root.render(createElement(Probe, { board: new_board })) })
    expect(storage.getItem(`${draft_key(new_board)}.to.${moss}`)).toBeNull()
    expect(storage.getItem(`${draft_key(old_board)}.to.${moss}`)).not.toBeNull()
    expect(draft_chat_load(new_board, stores, moss).voice).toBeUndefined()
    expect(draft_chat_load(old_board, stores, moss).voice?.session).toBe(old_board)
  } finally {
    await act(async () => { root.unmount() })
    slot_release(slot_get(old_board, moss))
    slot_release(slot_get(new_board, moss))
    env.restore()
  }
})

test('joining held sound with speech keeps it held and names no transcriber', () => {
  const { early: _, ...without_early } = piece([9], 1)
  const held: VoiceDraft = { ...without_early, raw: true }
  const speech = piece([1], 1)

  expect(voice_keep(session, moss, held, heard)).toBe(true)
  const after = draft_chat_load(session, stores, moss).voice!.audio
  expect(voice_keep(session, moss, speech, { ...heard, after })).toBe(true)
  const continued = draft_chat_load(session, stores, moss).voice!
  expect(continued.raw).toBe(true)
  expect(continued.early).toBeUndefined()

  const request = { ...send_prepare('look'), voice: speech }
  const back = request_handed_back(
    { ...draft_empty, pending: request, voice: held },
    request,
    'look',
  )!
  expect(back.voice?.raw).toBe(true)
  expect(back.voice?.early).toBeUndefined()

  const raw_request = { ...request, voice: held }
  const reversed = request_handed_back(
    { ...draft_empty, pending: raw_request, voice: speech },
    raw_request,
    'look',
  )!
  expect(reversed.voice?.raw).toBe(true)
  expect(reversed.voice?.early).toBeUndefined()
})

test('a recording saved while sending keeps sent words out of the saved draft', async () => {
  const { draft_load } = await import('./chat_delivery')
  const { slot_keep, slot_set, slot_store } = await import('./composer_slots')
  const slot = slot_get(session, undefined)
  const request = send_prepare('hello there')
  try {
    slot_keep(slot, { ...draft_empty, text: 'hello there' }, {}, false)
    slot_store(slot, { ...draft_empty, pending: request })
    slot_set(slot, {
      draft: { ...draft_empty, text: 'hello there', pending: request }, busy: true,
    })
    expect(voice_keep(session, undefined, piece([1], 1), heard)).toBe(true)
    const saved = draft_load(session, stores)
    expect(saved.text).toBe('')
    expect(saved.pending?.request_id).toBe(request.request_id)
    expect(saved.voice?.seconds).toBe(1)
    expect(slot.view.draft.text).toBe('hello there')
    expect(slot.view.draft.voice?.seconds).toBe(1)
  } finally {
    slot_set(slot, { busy: false })
    slot_release(slot)
  }
})
