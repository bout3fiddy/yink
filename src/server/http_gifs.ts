// GIFs looked for on Giphy, for the person's own devices. This computer asks Giphy, with the
// person's key, and hands on what comes back: the key is never read back, and Giphy meets none
// of the other devices. It is told the words looked for and nothing of any board. What it
// answers is not trusted: it is bounded, only plain ids and sizes are taken from it, and a file
// is asked for by its id alone, never by an address, and handed on only as the kind it is.

import { giphy_key, giphy_key_keep } from '../cli/giphy_key'
import { key_plain } from '../cli/install_voice'
import { assert, AssertionError } from '../shared/assert'
import { gif_bytes_max, gif_signed } from '../shared/gif'
import { crop_base64_max } from '../shared/chat_crop'
import { gif_giphy_valid, gif_id_pattern, type GifGiphy } from '../shared/gif_giphy'
import {
  gif_query_chars_max, gif_words_clean, gifs_found_max, gifs_path, picture_name, type GifFound,
  type GifLooked,
} from '../shared/gifs'
import type { Time } from '../shared/time'
import { crop_decode } from './crop_images'
import { gif_frames_cut, gif_sheet_made, gif_sheets, type Sheet } from './gif_sheets'
import { gif_words } from './gif_words'
import {
  body_discard, body_read, body_revoked, body_timeout, body_wait, json_error,
} from './http_body'
import { json_no_store } from './http_sessions'

const path_key = '/api/gifs/key'
const path_file = '/api/gifs/file'
const path_words = '/api/gifs/words'
export const gifs_paths = [gifs_path, path_key, path_file, path_words]
const paths_posted = [path_key, path_words]

const request_bytes_max = 4 * 1024
const answer_bytes_max = 2 * 1024 * 1024
const ask_ms = 12_000

// The free key is given a hundred searches an hour: the same words again, for a while, are
// answered from here.
const kept_ms = 10 * 60_000
const kept_max = 64
const kept = new Map<string, { readonly at_ms: number; readonly found: readonly GifFound[] }>()

type Asker = {
  // Whether the asker may keep a key, and whether one sent now is heard by no one else.
  readonly writer: boolean
  readonly unheard: boolean
  readonly time: Time
  readonly on_fatal: (error: AssertionError) => void
}

// Giphy, or what stands in for it on this computer in a test.
function giphy(host: 'api' | 'i', rest: string): string {
  assert(rest.startsWith('/'), 'a path is absolute')
  const stand_in = Number(process.env.YINK_GIPHY_PORT ?? 0)
  assert(Number.isInteger(stand_in) && stand_in >= 0 && stand_in < 65_536, 'a port is a port')
  return stand_in > 0 ? `http://127.0.0.1:${stand_in}${rest}` : `https://${host}.giphy.com${rest}`
}

export async function gifs_route(request: Request, url: URL, asker: Asker): Promise<Response> {
  assert(gifs_paths.includes(url.pathname), 'only its own paths come here')
  const posted = request.method === 'POST'

  if (posted !== paths_posted.includes(url.pathname) || (!posted && request.method !== 'GET')) {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'POST a key or a GIF for words. GET the rest.')
  }

  try {
    if (url.pathname === path_words) return await words_ask(request, asker.time)
    if (posted) return await key_keep(request, asker)
    if (url.pathname === path_file) return await file(request, url, asker.time)
    return await search(request, url, asker.time)
  } catch (error) {
    if (error instanceof AssertionError) asker.on_fatal(error)
    return json_error(503, 'gifs_failed', 'This did not work. Try again.')
  }
}

type Told = { readonly status: number; readonly bytes: Uint8Array }

// What Giphy answers, whole, or that it says more than is taken, or null when it does not.
async function told(
  request: Request, address: string, bytes_max: number, time: Time,
): Promise<Told | 'too_long' | null> {
  assert(bytes_max > 0 && bytes_max <= gif_bytes_max, 'an answer is bounded')
  assert(/^https?:\/\//.test(address), 'an address is whole')
  const { signal, cancel } = body_timeout(request, ask_ms, time)
  const read = async (): Promise<Told | 'too_long'> => {
    const answer = await fetch(address, { signal, redirect: 'error' })
    const chunks: Uint8Array[] = []
    let size = 0

    for await (const chunk of answer.body ?? []) {
      size += chunk.byteLength
      if (size > bytes_max) return 'too_long'
      chunks.push(chunk)
    }

    const bytes = Buffer.concat(chunks)
    assert(bytes.byteLength === size && size <= bytes_max, 'the answer is whole, and bounded')
    return { status: answer.status, bytes }
  }

  try {
    return (await body_wait(request, read().catch(() => null))) ?? null
  } finally {
    cancel?.()
  }
}

const refused = (status: number) => status === 401 || status === 403
const away = () => json_error(502, 'giphy_away', 'Giphy did not answer. Try again.')

// `{"key": "..."}`: tried on Giphy first, and kept only if it is taken.
async function key_keep(request: Request, asker: Asker): Promise<Response> {
  assert(request.method === 'POST', 'a key is sent, never asked for')
  if (!asker.writer) {
    await body_discard(request)
    return json_error(403, 'unpaired', 'Pair this device first: scan the code on your computer.')
  }

  const body = await body_read(request, request_bytes_max)

  if (!body.ok) return body.response

  // Over plain http anyone on the network reads the key as it passes.
  if (!asker.unheard) return json_error(400, 'key_in_clear', 'Open the board by its https address.')

  const key = (body.value as { key?: unknown } | null)?.key

  if (typeof key !== 'string' || !key_plain(key)) {
    return json_error(400, 'invalid_key', 'That is not a key.')
  }

  const address = giphy(
    'api',
    `/v1/gifs/trending?${new URLSearchParams({ api_key: key, limit: '1' })}`,
  )
  const answer = await told(request, address, answer_bytes_max, asker.time)
  const denied = body_revoked(request)

  if (denied !== null) return denied
  if (answer === null || answer === 'too_long') return away()
  if (refused(answer.status)) return json_error(403, 'key_refused', 'Giphy refused that key.')
  if (answer.status !== 200 && answer.status !== 429) return away()

  giphy_key_keep(key)
  return json_no_store({ status: 'success', code: 'key_kept' })
}

// A GIF a page holds for a message, told as it is chosen so that the message only names it:
// `{"giphy"}` by its id on Giphy, which this computer then fetches, or `{"sheet", "cells"}` as the
// picture of its frames, with where each is. The words for its agent are begun with it.
async function words_ask(request: Request, time: Time): Promise<Response> {
  assert(request.method === 'POST', 'a GIF is sent')
  const body = await body_read(request, crop_base64_max + request_bytes_max)

  if (!body.ok) return body.response

  const { giphy, sheet, cells } = (body.value ?? {}) as Record<string, unknown>
  const taken = () => json_no_store({ status: 'success', code: 'gif_taken' })

  if (giphy !== undefined) {
    if (!gif_giphy_valid(giphy)) return json_error(400, 'invalid_id', 'Name a GIF by its id.')

    const made = await giphy_sheet(request, giphy, time)
    return body_revoked(request) ?? (made === null ? away() : taken())
  }

  const picture = crop_decode(sheet, String((sheet as { session?: unknown } | null)?.session))
  const frames = picture && gif_frames_cut(Buffer.from(picture.png, 'base64'), cells)

  if (!picture || !frames) {
    return json_error(400, 'invalid_gif', 'Send the frames of one GIF on a picture.')
  }

  const { ref: { width, height }, png } = picture
  const name = picture_name(png)
  gif_sheets.hold({ name, width, height, png, frames })
  gif_words.ask(name, {}, frames)
  assert(frames.length > 0, 'it is put in words from its frames')
  return taken()
}

// The picture of a GIF from Giphy, with its words begun; null when Giphy does not give it.
export async function giphy_sheet(
  request: Request, giphy: GifGiphy, time: Time,
): Promise<Sheet | null> {
  assert(gif_giphy_valid(giphy), 'a GIF is named by a plain id')
  const { id, ...from } = giphy
  const sheet = await gif_sheets.giphy(id, async () => {
    const answer = await look_told(request, id, looks.whole, time)
    if (answer === null || answer.status !== 200 || !gif_signed(answer.bytes)) return null
    return gif_sheet_made(answer.bytes, time)
  })
  if (sheet === null) return null

  assert(sheet.frames.length > 0, 'it is put in words from its frames')
  gif_words.ask(sheet.name, from, sheet.frames)
  return sheet
}

const whole = (value: unknown): number => {
  const size = Number(value)
  return Number.isSafeInteger(size) && size > 0 && size <= 10_000 ? size : 0
}

// Only what a tile needs of each: its id, its shape, and what it is said to be.
export function gifs_found(value: unknown): GifFound[] {
  assert(value !== undefined, 'an answer was read')
  const data = (value as { data?: unknown } | null)?.data

  if (!Array.isArray(data)) return []

  const found: GifFound[] = []

  for (const one of data.slice(0, gifs_found_max)) {
    const { id, title, alt_text, images } = (one ?? {}) as Record<string, unknown>
    const { width, height } = ((images as Record<string, unknown> | undefined)?.fixed_width ??
      {}) as Record<string, unknown>
    const shape = { width: whole(width), height: whole(height) }

    if (typeof id !== 'string' || !gif_id_pattern.test(id)) continue
    if (shape.width === 0 || shape.height === 0 || found.some((other) => other.id === id)) continue

    // Giphy ends a title with the word, and often with whose it is.
    const words = typeof title === 'string' ? title.replace(/\s*\bGIF\b.*$/i, '').trim() : ''
    const alt = gif_words_clean(alt_text, 'alt')
    found.push({ id, ...shape, title: words.slice(0, 80) || 'GIF', ...(alt && { alt }) })
  }

  assert(found.length <= gifs_found_max, 'what is found is bounded')
  return found
}

// `?q=words`, or without them what is liked now.
async function search(request: Request, url: URL, time: Time): Promise<Response> {
  assert(url.pathname === gifs_path, 'only a search is answered here')
  const words = (url.searchParams.get('q') ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

  if (words.length > gif_query_chars_max)
    return json_error(400, 'words_too_long', 'Use fewer words.')

  const key = giphy_key()

  if (key === null) return json_error(409, 'no_key', 'Add a Giphy key.')

  const before = kept.get(words)

  if (before !== undefined && time.now_ms() - before.at_ms < kept_ms) {
    return json_no_store({ found: before.found })
  }

  const asked = new URLSearchParams({
    api_key: key, limit: String(gifs_found_max), rating: 'pg-13', ...(words && { q: words }),
  })
  const address = giphy('api', `/v1/gifs/${words === '' ? 'trending' : 'search'}?${asked}`)
  const answer = await told(request, address, answer_bytes_max, time)
  const denied = body_revoked(request)

  if (denied !== null) return denied
  if (answer === null || answer === 'too_long') return away()
  if (refused(answer.status)) return json_error(409, 'no_key', 'Giphy no longer takes this key.')
  if (answer.status === 429)
    return json_error(429, 'giphy_full', 'Enough for this hour. Try later.')
  if (answer.status !== 200) return away()

  const found = gifs_found(JSON.parse(Buffer.from(answer.bytes).toString('utf8')))
  assert(words.length <= gif_query_chars_max, 'what is kept is bounded')
  kept.delete(words)
  kept.set(words, { at_ms: time.now_ms(), found })

  for (const old of [...kept.keys()].slice(0, -kept_max)) kept.delete(old)

  assert(kept.size <= kept_max, 'only the newest words are kept')

  return json_no_store({ found })
}

const webp_signed = (bytes: Uint8Array) =>
  Buffer.from(bytes.subarray(0, 4)).toString('latin1') === 'RIFF' &&
  Buffer.from(bytes.subarray(8, 12)).toString('latin1') === 'WEBP'

// What a page may ask to see of a GIF: a light moving copy for its tile, its first frame for
// someone who asks that nothing move, and the GIF itself. Not every GIF has every size: one that
// is small already has none made smaller, so the next name is asked for.
type Look = { readonly names: readonly string[]; readonly type: string }
const looks: Readonly<Record<GifLooked, Look>> = {
  tile: { names: ['200w.webp'], type: 'image/webp' },
  still: { names: ['200w_s.gif'], type: 'image/gif' },
  whole: { names: ['giphy-downsized.gif', 'giphy.gif', '200w.gif'], type: 'image/gif' },
}

// The first of a look's names that this GIF has, no longer than is taken.
async function look_told(request: Request, id: string, look: Look, time: Time) {
  assert(gif_id_pattern.test(id), 'a GIF is asked for by a plain id')
  assert(look.names.length > 0, 'a look has a file')
  for (const name of look.names) {
    const answer = await told(request, giphy('i', `/media/${id}/${name}`), gif_bytes_max, time)
    if (answer === null) return null
    if (answer !== 'too_long' && answer.status !== 404) return answer
  }
  return null
}

async function file(request: Request, url: URL, time: Time): Promise<Response> {
  assert(url.pathname === path_file, 'only a file is given here')
  const id = url.searchParams.get('id') ?? ''

  if (!gif_id_pattern.test(id)) return json_error(400, 'invalid_id', 'Name a GIF by its id.')

  const asked = url.searchParams.get('look') ?? 'whole'
  const look = Object.hasOwn(looks, asked) ? looks[asked as GifLooked] : null

  if (look === null) return json_error(400, 'invalid_look', 'Ask for a tile, a still or the whole.')

  assert(gif_id_pattern.test(id), 'only the file named is asked for')
  const answer = await look_told(request, id, look, time)
  const denied = body_revoked(request)

  if (denied !== null) return denied
  if (answer === null || answer.status !== 200) return away()
  if (!(look.type === 'image/webp' ? webp_signed : gif_signed)(answer.bytes)) return away()

  return new Response(answer.bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      'content-type': look.type,
      'cache-control': 'private, max-age=86400',
      'x-content-type-options': 'nosniff',
    },
  })
}
