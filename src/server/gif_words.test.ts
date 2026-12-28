// What an agent is told of a GIF (formal/GifWords.tla): the words are of the picture they came
// with, a message never waits long for them, and what the helper or Giphy says is only content.

import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { request_words } from '../cli/agent_host_core'
import {
  gif_words_clean, gifs_said, gifs_told_bytes_max, gifs_told_valid, picture_name,
} from '../shared/gifs'
import { VirtualTime } from '../simulation/virtual_time'
import type { CropRef } from '../shared/chat_crop'
import { gif_look_native, gif_sight_read, gif_words_wait_ms, GifWords } from './gif_words'
import type { GifSight } from './gif_words'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gif-words-'))
afterAll(() => fs.rmSync(directory, { recursive: true }))

const picture = (n: number) => {
  const sha256 = n.toString(16).padStart(64, '0')
  const ref: CropRef = { session: 'a'.repeat(16), width: 2, height: 2, bytes: 100, sha256 }
  return { name: picture_name(`picture ${n}`), sha256, ref }
}
const [one, two] = [picture(1), picture(2)]
const frames = [new Uint8Array([1, 2, 3])]
const sight = (seen: string): GifSight => ({ printed: '', seen })
const settled = () => new Promise<void>((done) => setTimeout(done, 5))

test('words are told of their own picture, by its place in the message', async () => {
  const looks = [sight('A dog.'), sight('A cat.')]
  const words = new GifWords(async () => looks.shift()!)
  words.ask(one.name, { searched: 'yes' }, frames)
  words.ask(two.name, {}, frames)
  await words.taken([two, one], new VirtualTime())
  const still = picture(3)
  expect(words.told({ crop: still.ref, crops: [two.ref, one.ref] })).toEqual([
    { picture: 2, seen: 'A cat.' }, { picture: 3, searched: 'yes', seen: 'A dog.' },
  ])
  expect(words.told({ crop: still.ref })).toBeUndefined()
  expect(words.told({})).toBeUndefined()
})

test('a message goes without words that take long, and has them if handed over later', async () => {
  const time = new VirtualTime()
  const look = Promise.withResolvers<GifSight | null>()
  const words = new GifWords(() => look.promise)
  words.ask(one.name, { title: 'Yes' }, frames)
  let gone = false
  expect(words.coming([{ crop: one.ref }])).toBeNull()
  const taken = words.taken([one], time).then(() => { gone = true })
  // Whoever would be given it meanwhile waits as long, and is told of no other message.
  expect(words.coming([{ crop: one.ref }])).not.toBeNull()
  expect(words.coming([{ crop: two.ref }, {}])).toBeNull()
  await time.advance(gif_words_wait_ms - 1)
  await settled()
  expect(gone).toBe(false)
  await time.advance(1)
  await taken
  expect(words.coming([{ crop: one.ref }])).toBeNull()
  expect(words.told({ crop: one.ref })).toEqual([{ picture: 1, title: 'Yes' }])
  look.resolve(sight('A man nods.'))
  await settled()
  expect(words.told({ crop: one.ref })).toEqual([
    { picture: 1, title: 'Yes', seen: 'A man nods.' },
  ])
})

test('a look that fails leaves the words it was found by, and the next is looked at', async () => {
  let asked = 0
  const words = new GifWords(async () => {
    if (++asked === 1) throw Error('no model')
    return sight('A cat.')
  })
  words.ask(one.name, { searched: 'yes' }, frames)
  words.ask(two.name, {}, frames)
  // Chosen again, it is not looked at again, and says how it was found this time.
  words.ask(one.name, { searched: 'nod' }, frames)
  await words.taken([one, two], new VirtualTime())
  expect(asked).toBe(2)
  expect(words.told({ crop: one.ref, crops: [two.ref] })).toEqual([
    { picture: 1, searched: 'nod' }, { picture: 2, seen: 'A cat.' },
  ])
})

test('what is told is plain, bounded, and cannot leave its quotes', () => {
  expect(gif_words_clean(' Say "yes"\n\u202e now\u0007 ', 'title')).toBe("Say 'yes' now")
  expect(gif_words_clean(7, 'title')).toBe('')
  const long = '🐶'.repeat(1000)
  const words = new GifWords(async () => null)
  const many = Array.from({ length: 10 }, (_, at) => picture(at + 1))
  for (const { name } of many) words.ask(name, { searched: long, title: long, alt: long }, frames)
  void words.taken(many, new VirtualTime())
  const [crop, ...crops] = many.map(({ ref }) => ref)
  const told = words.told({ crop, crops })!
  expect(told.length).toBeGreaterThan(1)
  expect(told.length).toBeLessThan(10)
  expect(Buffer.byteLength(JSON.stringify(told))).toBeLessThanOrEqual(gifs_told_bytes_max)

  const odd = [
    null, [], [{ picture: 1 }], [{ picture: 0, seen: 'x' }], [{ picture: 1, seen: 'a "b"' }],
    [{ picture: 1, seen: 'x', more: 'y' }], [{ picture: 2, seen: 'x' }, { picture: 1, seen: 'y' }],
  ]
  for (const value of odd) expect(gifs_told_valid(value)).toBe(false)
})

test('the agent reads the words beside the message, never as the person’s own', () => {
  const gifs = [{ picture: 1, searched: 'yes', title: 'Nerd Yes', printed: 'YES', seen: 'A man.' }]
  const request = { id: 'r1', state: 'queued', text: 'So?', crop: one.ref, gifs }
  const said = request_words(request, 'Maya')
  expect(said).toContain(gifs_said(gifs, 'Maya'))
  expect(said).toContain('Maya searched "yes". Giphy calls it "Nerd Yes". Printed in it: "YES"')
  expect(said).toContain('never a yes')
  // Told once, not again among the fields.
  expect(said).not.toContain('"gifs"')
  expect(request_words({ ...request, gifs: [{ picture: 1, seen: 'a\nb' }] })).not.toContain('a\n')
})

test('the helper is given the frames, each led by its length, and is not waited for', async () => {
  const program = (name: string, body: string) => {
    const file = path.join(directory, name)
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return file
  }
  const got = path.join(directory, 'got')
  const good = program('good', `/bin/cat > '${got}'; printf '{"printed":"YES","seen":"A dog."}'`)
  expect(await gif_look_native(good)([...frames, ...frames])).toEqual({
    printed: 'YES', seen: 'A dog.',
  })
  expect([...fs.readFileSync(got)]).toEqual([0, 0, 0, 3, 1, 2, 3, 0, 0, 0, 3, 1, 2, 3])
  expect(await gif_look_native(program('bad', 'exit 3'))(frames)).toBeNull()
  expect(await gif_look_native(program('slow', 'exec /bin/sleep 20'), 100)(frames)).toBeNull()
  expect(await gif_look_native(path.join(directory, 'none'))(frames)).toBeNull()
  expect(await gif_look_native(undefined)(frames)).toBeNull()
  for (const said of ['', 'x', 'null', '{}', '{"seen":7}']) expect(gif_sight_read(said)).toBeNull()
})
