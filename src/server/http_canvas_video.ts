// The routes of the videos a canvas shows. The board's agent asks a video the board keeps to
// be shown, and is told its record; a page fetches one the canvas shows, a part at a time, as
// a browser asks for a video it plays. Safari plays nothing it cannot ask for in parts. The
// name is the hash of the bytes, so a part fetched never changes and may be kept.

import { path_pdf, pdf_hash } from '../shared/artifact'
import { assert, AssertionError } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  canvas_video_asset_id, canvas_video_hash, canvas_video_playable, mp4_picture_size,
} from '../shared/canvas_video'
import { video_hash_pattern, video_kept_valid } from '../shared/chat_video'
import { guest_meta_key, shape_is_guest } from '../shared/multiplayer'
import type { Board } from './board'
import type { BoardRegistry } from './board_registry'
import { body_read, body_revoked, body_wait, json_error, lookup_error } from './http_body'
import { json_no_store } from './http_sessions'

const body_bytes_max = 1024

const missing = () =>
  json_error(404, 'unknown_video', 'This board keeps no such video. Send it again.')

const unplayable = () => {
  const message = 'The canvas plays an MP4 or MOV video whose picture size it can read.'
  return json_error(415, 'not_playable', message)
}

export async function video_show_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
): Promise<Response> {
  assert(board_id_pattern.test(session), 'a video is shown by one board')
  const body = await body_read(request, body_bytes_max)

  if (!body.ok) return body.response

  const video = (body.value as { video?: unknown } | null)?.video

  if (!video_kept_valid(video)) {
    const message = 'Send {"video": {"type", "bytes", "sha256"}}, as the board kept it.'
    return json_error(400, 'invalid_video', message)
  }

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const { board } = lookup
  if (!board.videos.kept(video)) return missing()
  if (!canvas_video_playable(video.type)) return unplayable()

  // Only the read can outlive the request. A late result cannot publish an asset.
  const header = board.videos.blob(video).then((blob) => {
    if (blob === null) return undefined
    const read = async (from: number, length: number) =>
      new Uint8Array(await blob.slice(from, from + length).arrayBuffer())
    return mp4_picture_size(read, video.bytes)
  })
  const size = await body_wait(request, header).catch((error) => {
    // A file-backed slice can fail if a sweep or board deletion unlinked the file.
    if (error instanceof AssertionError) throw error
    if (registry.board_open(session) === board && board.videos.kept(video)) throw error
    return undefined
  })
  const denied = body_revoked(request)
  if (denied) return denied
  if (size === null) return unplayable()
  if (size === undefined || registry.board_open(session) !== board) return missing()

  const shown = board.video_record_put({ ...video, ...size })
  if (shown === 'not_kept') return missing()
  if (shown === 'not_playable') return unplayable()

  assert(shown.sha256 === video.sha256, 'the video shown is the one asked for')
  return json_no_store({ session, ...shown, asset_id: canvas_video_asset_id(shown.sha256) })
}

export async function canvas_video_get_route(
  board: Board,
  request: Request,
  url: URL,
): Promise<Response> {
  assert(board_id_pattern.test(board.session), 'a video is served by one board')
  const hash = url.searchParams.get('hash') ?? ''

  // The board is named outright: a video is never served from whichever board is home.
  if (url.searchParams.get('session') !== board.session || !video_hash_pattern.test(hash)) {
    return json_error(400, 'invalid_request', 'Name the board and the video.')
  }

  const pdf = url.pathname === path_pdf
  const shown = board.shapes().some((shape) => {
    if (shape_is_guest(shape)) return false
    const meta = (shape as { meta?: unknown }).meta
    if (typeof meta === 'object' && meta !== null && guest_meta_key in meta) return false
    return (pdf ? pdf_hash(shape) : canvas_video_hash(shape)) === hash
  })
  const video = shown ? (pdf ? board.videos.pdf(hash) : board.video_shown(hash)) : null
  const blob = video === null ? null : await board.videos.blob(video)

  if (video === null || blob === null) {
    return json_error(404, 'unknown_video', 'This board shows no such video.')
  }

  assert(blob.size === video.bytes, 'the video served is the one kept')
  const part = byte_range(request.headers.get('range'), video.bytes)
  const headers: Record<string, string> = {
    ...(pdf ? { 'content-disposition': 'attachment' } : {}),
    'content-type': video.type,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  }

  if (part === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'content-range': `bytes */${video.bytes}` },
    })
  }

  if (part === 'whole') {
    assert(blob.size === video.bytes, 'the whole video is sent')
    return new Response(blob, { headers: { ...headers, 'content-length': String(video.bytes) } })
  }

  const length = part.last - part.first + 1
  assert(length >= 1 && part.last < video.bytes, 'a part lies within the video')
  return new Response(blob.slice(part.first, part.last + 1), {
    status: 206,
    headers: {
      ...headers,
      'content-length': String(length),
      'content-range': `bytes ${part.first}-${part.last}/${video.bytes}`,
    },
  })
}

type Range = { first: number; last: number } | 'whole' | 'unsatisfiable'

// The one range of bytes a Range header asks for, as RFC 9110 reads it. A header asking for
// several, or one this does not read, has the whole file, as the RFC allows.
export function byte_range(header: string | null, size: number): Range {
  assert(Number.isSafeInteger(size) && size > 0, 'a video has bytes')

  if (header === null) return 'whole'

  const asked = /^bytes=(\d*)-(\d*)$/.exec(header.trim())

  if (asked === null) return 'whole'

  const [, from, to] = asked as unknown as [string, string, string]

  if (from === '' && to === '') return 'whole'

  // The last bytes of the file, as many as asked.
  if (from === '') {
    const suffix = Number(to)

    if (!Number.isSafeInteger(suffix) || suffix === 0) return 'unsatisfiable'

    return { first: Math.max(0, size - suffix), last: size - 1 }
  }

  const first = Number(from)
  const last = to === '' ? size - 1 : Math.min(Number(to), size - 1)

  if (!Number.isSafeInteger(first) || first >= size) return 'unsatisfiable'

  if (!Number.isSafeInteger(last) || last < first) return 'whole'

  assert(first >= 0 && last < size, 'a range lies within the file')
  return { first, last }
}
