// What an agent is told of a GIF beside its picture: how it was found, told of that picture and
// no other, and only ever as content.

import { expect, test } from 'bun:test'
import { request_words } from '../cli/agent_host_core'
import type { CropRef } from '../shared/chat_crop'
import { gif_giphy_valid } from '../shared/gif_giphy'
import {
  gif_words_clean, gifs_said, gifs_told_bytes_max, gifs_told_valid,
} from '../shared/gifs'
import { GifWords } from './gif_words'

const picture = (n: number): CropRef => ({
  session: 'a'.repeat(16), width: 2, height: 2, bytes: 100,
  sha256: n.toString(16).padStart(64, '0'),
})
const [one, two, still] = [picture(1), picture(2), picture(3)]

test('words are told of their own picture, by its place in the message', () => {
  const words = new GifWords()
  words.keep(one.sha256, { searched: 'yes', title: 'Nod' })
  words.keep(two.sha256, { searched: '', title: 'Cat' })
  expect(words.told({ crop: still, crops: [two, one] })).toEqual([
    { picture: 2, title: 'Cat' }, { picture: 3, searched: 'yes', title: 'Nod' },
  ])
  // Sent again, it says how it was found this time.
  words.keep(one.sha256, { searched: 'ok', title: 'Nod' })
  expect(words.told({ crop: one })).toEqual([{ picture: 1, searched: 'ok', title: 'Nod' }])
  words.keep(still.sha256, { searched: ' ', title: '' })
  expect(words.told({ crop: still })).toBeUndefined()
  expect(words.told({})).toBeUndefined()
})

test('only the newest are kept', () => {
  const words = new GifWords()
  for (let n = 1; n <= 65; n++) words.keep(picture(n).sha256, { searched: `${n}`, title: '' })
  expect(words.told({ crop: one })).toBeUndefined()
  expect(words.told({ crop: two })).toEqual([{ picture: 1, searched: '2' }])
})

test('what is told is plain, bounded, and cannot leave its quotes', () => {
  expect(gif_words_clean(' Say "yes"\n\u202e now\u0007 ', 'title')).toBe("Say 'yes' now")
  expect(gif_words_clean(7, 'title')).toBe('')
  const words = new GifWords()
  const [crop, ...crops] = Array.from({ length: 10 }, (_, at) => picture(at + 1))
  for (const { sha256 } of [crop!, ...crops]) {
    words.keep(sha256, { searched: '🐶'.repeat(1000), title: '🐶'.repeat(1000) })
  }
  const told = words.told({ crop, crops })!
  expect(told).toHaveLength(10)
  expect(Buffer.byteLength(JSON.stringify(told))).toBeLessThanOrEqual(gifs_told_bytes_max)

  const odd = [
    null, [], [{ picture: 1 }], [{ picture: 0, title: 'x' }], [{ picture: 1, title: 'a "b"' }],
    [{ picture: 1, title: 'x', more: 'y' }],
    [{ picture: 2, title: 'x' }, { picture: 1, title: 'y' }],
  ]
  for (const value of odd) expect(gifs_told_valid(value)).toBe(false)
})

test('the agent reads the words beside the message, never as the person’s own', () => {
  const gifs = [{ picture: 1, searched: 'yes', title: 'Nerd Yes' }]
  const request = { id: 'r1', state: 'queued', text: 'So?', crop: one, gifs }
  const said = request_words(request, 'Maya')
  expect(said).toContain(gifs_said(gifs, 'Maya'))
  expect(said).toContain('Maya searched "yes". Giphy calls it "Nerd Yes".')
  expect(said).toContain('never a yes')
  // Told once, not again among the fields.
  expect(said).not.toContain('"gifs"')
  expect(request_words({ ...request, gifs: [{ picture: 1, title: 'a\nb' }] })).not.toContain('a\n')
})

test('a GIF named by an older page, which says more of it, is still taken', () => {
  const giphy = { id: 'cat1', searched: 'cat', title: 'Cat' }
  expect(gif_giphy_valid(giphy)).toBe(true)
  expect(gif_giphy_valid({ ...giphy, alt: 'A cat.' })).toBe(true)
  for (const odd of [{ ...giphy, more: '' }, { ...giphy, alt: 7 }, { id: 'cat1' }, null]) {
    expect(gif_giphy_valid(odd)).toBe(false)
  }
})

test('GIF words of one board stay out of another', () => {
  const words = new GifWords()
  const board_a = 'a'.repeat(16)
  const board_b = 'b'.repeat(16)
  const shared = '9'.repeat(64)
  const at = { ...picture(99), session: board_b, sha256: shared }
  words.keep(shared, { searched: 'private-a', title: 'A' }, board_a)
  words.keep(shared, { searched: 'private-b', title: 'B' }, board_b)
  expect(words.told({ crop: { ...at, session: board_a } })).toEqual([
    { picture: 1, searched: 'private-a', title: 'A' },
  ])
  expect(words.told({ crop: at })).toEqual([
    { picture: 1, searched: 'private-b', title: 'B' },
  ])
  for (let n = 10; n < 75; n++) {
    words.keep(picture(n).sha256, { searched: `${n}`, title: '' }, board_b)
  }
  expect(words.told({ crop: { ...at, session: board_a } })).toEqual([
    { picture: 1, searched: 'private-a', title: 'A' },
  ])
  for (let n = 1; n < 62; n++) {
    words.keep(shared, { searched: `${n}`, title: '' }, n.toString(16).padStart(16, '0'))
  }
  const removed = 'c'.repeat(16)
  words.keep(shared, { searched: 'gone', title: '' }, removed)
  words.forget(removed)
  words.keep(shared, { searched: 'new', title: '' }, 'd'.repeat(16))
  expect(words.told({ crop: { ...at, session: board_a } })).toEqual([
    { picture: 1, searched: 'private-a', title: 'A' },
  ])
})
