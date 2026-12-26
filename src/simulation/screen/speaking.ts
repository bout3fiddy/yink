// What is heard beside a device, a tenth of a second at a time. A recording holds the words that
// were said and the number of each moment it heard, so that whatever comes of it later tells what
// it holds: each moment once and in order, and none from a time when nobody was to listen.

import { assert } from '../../shared/assert'

export const moment_ms = 100
const digits = 5

// What a moment holds: somebody talks, a room in which nobody does, or no sound at all.
export type Loudness = 'voice' | 'room' | 'none'
export type Moment = { readonly at: number; readonly holds: Loudness }

const signs: Record<Loudness, string> = { voice: '~', room: '^', none: '_' }
const by_sign = new Map(Object.entries(signs).map(([holds, sign]) => [sign, holds as Loudness]))
const moments_pattern = /([~^_])([0-9a-z]{5})/g

const moments_text = (holds: Loudness, first: number, after: number) =>
  Array.from({ length: after - first }, (_, count) =>
    signs[holds] + (first + count).toString(36).padStart(digits, '0')).join('')

// From a time on: words, a room in which nobody talks (''), or no sound at all (null).
type Heard = { readonly at_ms: number; readonly words: string | null }

export class Speaking {
  private readonly all: Heard[] = []

  // What is heard from now on.
  from(at_ms: number, words: string | null): void {
    const last = this.all.at(-1)
    if (last?.words === words) return
    assert(last === undefined || last.at_ms <= at_ms, 'what is heard is told in order')
    this.all.push({ at_ms, words })
  }

  get now(): Heard {
    return this.all.at(-1)!
  }

  // What a recorder makes of the time between two moments.
  text(from_ms: number, to_ms: number): string {
    let text = ''
    this.all.forEach(({ at_ms, words }, at) => {
      const until_ms = this.all[at + 1]?.at_ms ?? to_ms
      const first = Math.ceil(Math.max(from_ms, at_ms) / moment_ms)
      const after = Math.ceil(Math.min(to_ms, until_ms) / moment_ms)
      if (after <= first) return
      const holds = words === null ? 'none' : words === '' ? 'room' : 'voice'
      text += ` ${words ?? ''} ${moments_text(holds, first, after)}`
    })
    return text
  }
}

// The moments a recording holds, in the order it has them.
export const moments_in = (sound: Uint8Array): Moment[] =>
  [...Buffer.from(sound).toString('latin1').matchAll(moments_pattern)]
    .map(([, sign, at]) => ({ at: parseInt(at!, 36), holds: by_sign.get(sign!)! }))

// The kinds of file that browsers record. WebM may be cut into pieces and put together again from
// its parts, MP4 is only ever one, and Ogg goes on from page to page.
export type FileKind = 'webm' | 'mp4' | 'ogg'

const size = (length: number) => [0x10 | length >>> 24, length >>> 16 & 255, length >>> 8 & 255,
  length & 255]
const part = (id: readonly number[], body: ArrayLike<number>): number[] =>
  [...id, ...size(body.length), ...Array.from(body)]
const endless = [0x01, 255, 255, 255, 255, 255, 255, 255]
const ascii = (text: string) => [...Buffer.from(text, 'latin1')]

// As Matroska has it: what kind of file this is, and one track of Opus.
const webm_head = [
  ...part([0x1a, 0x45, 0xdf, 0xa3], [
    ...part([0x42, 0x86], [1]), ...part([0x42, 0xf7], [1]), ...part([0x42, 0xf2], [4]),
    ...part([0x42, 0xf3], [8]), ...part([0x42, 0x82], ascii('webm')), ...part([0x42, 0x87], [4]),
    ...part([0x42, 0x85], [2]),
  ]),
  0x18, 0x53, 0x80, 0x67, ...endless,
  ...part([0x15, 0x49, 0xa9, 0x66], [
    ...part([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40]), ...part([0x4d, 0x80], ascii('a browser')),
    ...part([0x57, 0x41], ascii('a browser')),
  ]),
  ...part([0x16, 0x54, 0xae, 0x6b], part([0xae], [
    ...part([0xd7], [1]), ...part([0x73, 0xc5], [1]), ...part([0x83], [2]),
    ...part([0x86], ascii('A_OPUS')),
    ...part([0xe1], [...part([0xb5], [0x47, 0x3b, 0x80, 0]), ...part([0x9f], [1])]),
  ])),
]
const mp4_head = [0, 0, 0, 24, ...ascii('ftypmp42')]

// A page of an Ogg file: its number, how far the sound has come, and what is in it, whose length
// stands before it in parts of 255.
const ogg_page_max = 255 * 254
function ogg_page(first: boolean, number: number, samples: number, body: readonly number[]) {
  assert(body.length <= ogg_page_max, 'a page holds this much')
  const four = (value: number) => [value & 255, value >>> 8 & 255, value >>> 16 & 255,
    value >>> 24 & 255]
  const parts = [...Array(Math.floor(body.length / 255)).fill(255), body.length % 255]
  return [...ascii('OggS'), 0, first ? 2 : 0, ...four(samples), 0, 0, 0, 0, 1, 0, 0, 0,
    ...four(number), 0, 0, 0, 0, parts.length, ...parts, ...body]
}

function ogg_piece(first: boolean, at_ms: number, text: string): number[] {
  const head = [...ascii('OpusHead'), 1, 1, 0, 0, 0x80, 0xbb, 0, 0, 0, 0, 0]
  const words = ascii(text)
  const pages = first ? ogg_page(true, 0, 0, head) : []
  for (let from = 0; from < words.length; from += ogg_page_max) {
    pages.push(...ogg_page(false, Math.floor(at_ms / 20) + from, at_ms * 48,
      words.slice(from, from + ogg_page_max)))
  }
  return pages
}

// What a recorder hands over next. The first piece begins as every such file does.
export function piece_make(kind: FileKind, first: boolean, at_ms: number, text: string) {
  if (kind === 'ogg') return new Uint8Array(ogg_piece(first, at_ms, text))
  if (kind === 'mp4') return new Uint8Array([...first ? mp4_head : [], ...ascii(text)])
  const time = [at_ms >>> 24 & 255, at_ms >>> 16 & 255, at_ms >>> 8 & 255, at_ms & 255]
  // Its one track, at the time of its cluster, and complete in itself.
  const block = [0x81, 0, 0, 0x80, ...ascii(text)]
  return new Uint8Array([
    ...first ? webm_head : [], 0x1f, 0x43, 0xb6, 0x75, ...endless, ...part([0xe7], time),
    ...part([0xa3], block),
  ])
}
