// What a GIF shows, in words, for the agent it is sent to (formal/GifWords.tla). The page tells
// this computer of each GIF it holds for a message; the model on the computer says
// what it sees in them, and the words wait here under the name of the picture sent in the GIF's
// place. Nothing leaves the computer, and nothing is written down: words lost to a restart leave
// the picture, which says the same. Without the helper there are only the words it was found by.

import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { native_program } from '../cli/board_process'
import { assert } from '../shared/assert'
import { pictures_count_max } from '../shared/chat_crop'
import {
  gif_frames_seen_max, gif_words_clean, gifs_told_bytes_max, gifs_told_valid, type GifTold,
} from '../shared/gifs'
import type { GifFrom } from '../shared/gif_giphy'
import type { Time } from '../shared/time'
import { event_pictures, type BoardEvent } from '../shared/whiteboard'

export type GifSight = { readonly printed: string; readonly seen: string }

// Looks at the frames of a GIF; null when this computer cannot.
export type GifLook = (frames: readonly Uint8Array[]) => Promise<GifSight | null>

const kept_max = 64

// The first look after the computer starts also loads its models, which has taken half a minute.
const look_ms = 45_000
const said_bytes_max = 16 * 1024

// A message waits this long at most for words that are on their way, before its agent is told of
// it. The person has their receipt meanwhile.
export const gif_words_wait_ms = 8000

type Kept = {
  words: Omit<GifTold, 'picture'>
  phase: 'looking' | 'done'
  readonly done: Promise<void>
}

// What the helper printed, or null for anything else.
export function gif_sight_read(said: string): GifSight | null {
  assert(said.length <= said_bytes_max, 'what the helper says is bounded')
  try {
    const value = JSON.parse(said) as { printed?: unknown; seen?: unknown } | null
    const sight = {
      printed: gif_words_clean(value?.printed, 'printed'),
      seen: gif_words_clean(value?.seen, 'seen'),
    }
    return sight.printed === '' && sight.seen === '' ? null : sight
  } catch {
    return null
  }
}

// Each frame is led by its length, in four bytes.
function frames_led(frames: readonly Uint8Array[]): Buffer {
  assert(frames.length > 0 && frames.length <= gif_frames_seen_max, 'a few frames are looked at')
  assert(frames.every((frame) => frame.byteLength > 0), 'a frame is a picture')
  return Buffer.concat(frames.flatMap((frame) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(frame.byteLength)
    return [length, frame]
  }))
}

// One short-lived child for each GIF: neither its failure nor its silence reaches the board.
export function gif_look_native(binary: string | undefined, ms = look_ms): GifLook {
  assert(binary === undefined || isAbsolute(binary), 'only an installed helper is started')
  assert(ms > 0, 'a look ends')
  if (binary === undefined) return async () => null

  return (frames) => new Promise((done) => {
    const parts: Buffer[] = []
    let size = 0
    const child = spawn(binary, [], {
      env: {}, stdio: ['pipe', 'pipe', 'ignore'], timeout: ms, killSignal: 'SIGKILL',
    })
    child.once('error', () => done(null))
    child.stdin.on('error', () => {})
    child.stdout.on('data', (part: Buffer) => {
      size += part.length
      if (size > said_bytes_max) child.kill('SIGKILL')
      else parts.push(part)
    })
    child.once('close', (status) => done(
      status === 0 && size <= said_bytes_max
        ? gif_sight_read(Buffer.concat(parts).toString('utf8')) : null,
    ))
    child.stdin.end(frames_led(frames))
  })
}

export class GifWords {
  // By the name of the picture sent in the GIF's place, the newest last.
  private readonly kept = new Map<string, Kept>()

  // By that picture's sha256, once a message with it was taken.
  private readonly sent = new Map<string, string>()

  // By that sha256 too, while a message with the picture waits for its words.
  private readonly waited = new Map<string, Promise<void>>()

  // One look at a time: the model answers one question at a time anyway.
  private last: Promise<void> = Promise.resolve()

  constructor(private readonly look: GifLook) {}

  ask(name: string, from: Partial<GifFrom>, frames: readonly Uint8Array[]): void {
    assert(/^[0-9a-f]{16}$/.test(name), 'a picture is named by its hash')
    assert(frames.length > 0 && frames.length <= gif_frames_seen_max, 'a few frames are given')
    const found = Object.fromEntries((['searched', 'title', 'alt'] as const)
      .map((word) => [word, gif_words_clean(from[word], word)]).filter(([, said]) => said !== ''))
    const before = this.kept.get(name)

    // Chosen again, it is not looked at again; how it was found last is how it was meant.
    if (before !== undefined) {
      const { printed, seen } = before.words
      before.words = { ...(printed && { printed }), ...(seen && { seen }), ...found }
      return
    }

    // One let go of before its turn is not looked at.
    const looked = this.last.then(async () => {
      const sight = this.kept.get(name) === one ? await this.look(frames).catch(() => null) : null
      one.phase = 'done'
      if (sight === null) return

      const { printed, seen } = sight
      one.words = { ...one.words, ...(printed && { printed }), ...(seen && { seen }) }
    })
    const one: Kept = { words: found, phase: 'looking', done: looked }
    this.kept.set(name, one)
    this.last = looked
    for (const old of [...this.kept.keys()].slice(0, -kept_max)) this.kept.delete(old)
    assert(this.kept.size <= kept_max, 'only the newest are kept')
  }

  // The pictures of a message taken, each by its name and its sha256. Resolves when no words of
  // theirs are on their way, or the message has waited long enough.
  async taken(pictures: readonly { name: string; sha256: string }[], time: Time): Promise<void> {
    assert(pictures.length <= pictures_count_max, 'a message carries a few pictures')
    const coming: Promise<void>[] = []

    for (const { name, sha256 } of pictures) {
      const one = this.kept.get(name)
      assert(/^[0-9a-f]{64}$/.test(sha256), 'a picture taken has its sha256')
      if (one === undefined) continue

      this.sent.delete(sha256)
      this.sent.set(sha256, name)
      if (one.phase === 'looking') coming.push(one.done)
    }

    for (const old of [...this.sent.keys()].slice(0, -kept_max)) this.sent.delete(old)
    assert(this.sent.size <= kept_max, 'only the newest are kept')
    if (coming.length === 0) return

    assert(coming.length <= pictures.length, 'a picture is waited for once')
    const waiting = this.wait(Promise.all(coming), time)
    for (const { sha256 } of pictures) this.waited.set(sha256, waiting)
    await waiting
    for (const { sha256 } of pictures) {
      if (this.waited.get(sha256) === waiting) this.waited.delete(sha256)
    }
  }

  private async wait(coming: Promise<unknown>, time: Time): Promise<void> {
    assert(gif_words_wait_ms > 0, 'a wait ends')
    const tired = Promise.withResolvers<void>()
    const timer = time.timeout_set(() => tired.resolve(), gif_words_wait_ms, true)
    await Promise.race([coming, tired.promise])
    time.timeout_clear(timer)
    assert(this.kept.size <= kept_max, 'only the newest are kept')
  }

  // Ends when no request of these still waits for words, as each does for a little while. Null
  // when none waits now: whoever would be given them is given them at once.
  coming(events: readonly Pick<BoardEvent, 'crop' | 'crops'>[]): Promise<void> | null {
    const waits = events.flatMap((event) =>
      event_pictures(event).flatMap(({ sha256 }) => this.waited.get(sha256) ?? []))
    assert(waits.length <= events.length * pictures_count_max, 'a picture waits once')
    assert(waits.length === 0 || this.waited.size > 0, 'only what waits is waited for')
    return waits.length === 0 ? null : Promise.all(waits).then(() => {})
  }

  // What is known now of the GIFs a request carries, or undefined when nothing is.
  told(event: Pick<BoardEvent, 'crop' | 'crops'>): readonly GifTold[] | undefined {
    const told: GifTold[] = []

    for (const [index, { sha256 }] of event_pictures(event).entries()) {
      const words = this.kept.get(this.sent.get(sha256) ?? '')?.words
      if (words === undefined || Object.keys(words).length === 0) continue

      const next = [...told, { picture: index + 1, ...words }]
      // More than fits goes without: its picture is still there.
      if (Buffer.byteLength(JSON.stringify(next)) > gifs_told_bytes_max) break

      told.push(next.at(-1)!)
    }

    assert(told.length <= pictures_count_max, 'a picture is told of once')
    assert(told.length === 0 || gifs_told_valid(told), 'a host is told only what it can read')
    return told.length === 0 ? undefined : told
  }
}

export const gif_words = new GifWords(gif_look_native(native_program('gif')))
