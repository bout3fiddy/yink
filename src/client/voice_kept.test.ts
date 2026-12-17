// A recording that waits is its chat's: each piece is put after what the chat holds, joined
// into one the board takes, and a full device never lets one go.

import { afterEach, beforeEach, expect, test } from 'bun:test'
import { type VoiceDraft } from '../shared/chat_voice'
import {
  draft_chat_load,
  draft_empty,
  draft_key,
  drafts_lighten,
  send_prepare,
  type DraftStores,
} from './chat_delivery'
import { request_handed_back } from './chat_state'
import { slot_get, slot_release } from './composer_slots'
import { voice_continuable, voice_keep } from './voice_kept'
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

// The least a browser's recorder writes: a header, then a segment and clusters of unknown
// size, facts, one track, and blocks of one byte each, twenty milliseconds apart.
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

// The sounds of a joined recording and when each is heard, read from the blocks written.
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

// A lone piece is kept as it was written; joined again it reads as the others do.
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

  // What a page opened afresh reads from the device.
  const kept = draft_chat_load(session, stores, moss)
  expect(sound_of(kept.voice!)).toEqual([1, 2, 3])
  expect(kept.voice!.seconds).toBe(3.5)
  expect(kept.voice!.peaks).toHaveLength(4)
  expect(kept.strip).toEqual({ seconds: 3.5, levels: [50, 100, 50, 100], pauses: [2] })

  // The board heard each piece as it was made, never the whole.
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

  // What it went on from is not what is here now, or is gone: the board heard something else.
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

// The next message may be recorded while the last is on its way. Refused or let go, the last
// comes back before it: neither recording is lost.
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

  // Two that cannot be one recording: nothing comes back, so nothing is written over.
  const other = { ...field, voice: said([3], 'audio/mp4') }
  expect(request_handed_back(other, { ...request, voice: said([1], 'audio/mp4') }, '')).toBeNull()
})
