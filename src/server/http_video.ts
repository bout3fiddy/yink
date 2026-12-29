// A video sent from a page on the board, ahead of the message that names it. It comes as the
// file itself, not wrapped in JSON, so the page can show how far it has gone. It is written to
// the board's disk as it arrives and hashed on the way; only a whole video in a known container
// is kept, under its hash. The page is told that hash, and its message names it.

import { createHash } from 'node:crypto'
import { pdf_head, pdf_type } from '../shared/artifact'
import { assert, AssertionError } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  video_bytes_max,
  video_container,
  video_head_bytes,
  type VideoKept,
  type VideoType,
} from '../shared/chat_video'
import type { BoardRegistry } from './board_registry'
import { video_admit } from './board_videos'
import {
  body_discard, body_grant, body_reader, body_reserve, body_revoked, json_error,
  lookup_error,
} from './http_body'
import { json_no_store } from './http_sessions'
import type { VideoUpload } from './storage'

const megabytes = video_bytes_max / (1024 * 1024)

type Pdf = Omit<VideoKept, 'type'> & { type: typeof pdf_type }
type Received = { kind: 'whole'; video: VideoKept | Pdf } | { kind: 'not_video' | 'broken' }

export async function video_put_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  current: () => boolean,
  pdf = false,
): Promise<Response> {
  assert(request.method === 'POST', 'a video is sent by a POST')
  assert(board_id_pattern.test(session), 'a video is sent to one board')
  const declared = Number(request.headers.get('content-length') ?? 'NaN')
  const refusal = video_put_refusal(request, declared, pdf)

  if (refusal !== null) {
    await body_discard(request)
    return refusal
  }

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') {
    await body_discard(request, declared)
    return lookup_error(lookup)
  }

  const release = video_admit(session, lookup.board.videos, declared)

  if (typeof release === 'string') {
    await body_discard(request, declared)
    return release === 'busy' ? video_busy() : video_full()
  }

  const give_back = body_reserve(request, release)
  try {
    if (body_grant(request)?.signal.aborted) return body_revoked(request)!
    const upload = await lookup.board.videos.upload()
    const arrival = { request, registry, session, current, upload, declared, pdf }
    return await video_arrive(arrival)
  } finally {
    give_back()
  }
}

// Refused before a byte is read: a body that is not a video's, or not one of a size it may be.
function video_put_refusal(request: Request, declared: number, pdf: boolean): Response | null {
  const type = request.headers.get('content-type') ?? ''
  assert(video_bytes_max > video_head_bytes, 'a video is longer than its first bytes')
  assert(Number.isSafeInteger(megabytes), 'the bound is told in whole megabytes')

  if (pdf ? type !== pdf_type : !type.startsWith('video/')) {
    return pdf ? json_error(415, 'not_pdf', 'Send a PDF.') :
      json_error(415, 'not_video', 'Send a video file.')
  }

  if (!Number.isSafeInteger(declared) || declared <= 0) {
    return json_error(411, 'length_required', 'Send Content-Length.')
  }

  if (declared > video_bytes_max) {
    return json_error(413, 'video_too_large', `A video is up to ${megabytes} MB.`)
  }

  return null
}

type Arrival = {
  request: Request
  registry: BoardRegistry
  session: string
  current: () => boolean
  upload: VideoUpload
  pdf: boolean
  declared: number
}

// The video arrives into its partial, and is kept only whole, in a known container, and while
// the board is still linked; otherwise its partial goes.
async function video_arrive(arrival: Arrival): Promise<Response> {
  const { request, registry, session, current, upload, declared } = arrival
  assert(request.body !== null, 'a video with a length has a body')
  assert(declared <= video_bytes_max, 'room was given for a bounded video')
  let kept = false
  let discarded: Promise<void> | undefined
  const discard = () => (discarded ??= upload.discard())
  const { reader, release } = body_reader(request, () => void discard().catch(() => {}))
  assert(reader !== undefined, 'a video body has a reader')
  try {
    const signal = body_grant(request)?.signal
    const received = await video_receive(reader, upload, declared, arrival.pdf, signal)
    const denied = body_revoked(request)
    if (denied) return denied

    if (arrival.pdf && received.kind === 'not_video') {
      return json_error(415, 'not_pdf', 'Send a PDF file.')
    }
    if (received.kind !== 'whole') return received.kind === 'not_video' ? not_video() : broken()

    const { bytes, type } = received.video
    assert(bytes === declared, 'a whole video has the length it declared')
    assert(!arrival.pdf || type === pdf_type, 'a PDF upload keeps nothing but a PDF')

    if (!current()) return json_error(403, 'not_linked', 'Board assignment changed.')

    // Looked up after the body has arrived: the board may have been set aside meanwhile.
    const lookup = registry.board(session)

    if (lookup.kind !== 'board') return lookup_error(lookup)

    // From here the disk owns the atomic rename. Never race it with discard.
    release()
    try {
      await lookup.board.videos.keep(upload, received.video.sha256, signal)
    } catch (error) {
      if (error instanceof AssertionError) throw error
      if (!current()) return json_error(403, 'not_linked', 'Board assignment changed.')
      const after = registry.board(session)
      if (after.kind !== 'board') return lookup_error(after)
      throw error
    }
    if (signal?.aborted) return body_revoked(request)!
    kept = true
    if (received.video.type === pdf_type) {
      assert(arrival.pdf, 'only a PDF upload can store a document')
      const stored = lookup.board.videos.pdf(received.video.sha256)
      assert(stored?.bytes === declared, 'a whole PDF is on disk before sharing its hash')
      return json_no_store({ session, pdf: received.video })
    }
    assert(lookup.board.videos.kept(received.video), 'the board holds what it says it kept')
    return json_no_store({ status: 'success', code: 'video_kept', session, video: received.video })
  } finally {
    release()
    if (!kept) await discard()
  }
}

type Probe =
  | { kind: 'checking'; head: Uint8Array }
  | { kind: 'writing'; type: VideoType | typeof pdf_type }
  | { kind: 'draining' }

// Reads the body to its end, writing it as it comes. A body whose first bytes are not a video's
// is read to its end too, written nowhere, so the page that sent it reads why it was refused.
async function video_receive(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  upload: VideoUpload,
  declared: number,
  pdf: boolean,
  signal?: AbortSignal,
): Promise<Received> {
  assert(Number.isSafeInteger(declared) && declared > 0, 'a video arrives with its length')
  const hash = createHash('sha256')
  let probe: Probe = { kind: 'checking', head: new Uint8Array(0) }
  let bytes = 0

  try {
    for (;;) {
      const chunk = await reader.read()

      if (signal?.aborted || chunk.done) break

      bytes += chunk.value.byteLength

      if (bytes > declared) {
        await reader.cancel()
        return { kind: 'broken' }
      }

      if (probe.kind === 'checking') {
        const first = chunk.value.subarray(0, video_head_bytes - probe.head.length)
        const head: Uint8Array = new Uint8Array([...probe.head, ...first])
        if (head.length < video_head_bytes) {
          probe.head = head
        } else {
          const type: VideoType | typeof pdf_type | null =
            pdf ? (pdf_head(head) ? pdf_type : null) : video_container(head)
          probe = type === null ? { kind: 'draining' } : { kind: 'writing', type }
        }
      }

      if (probe.kind === 'draining') continue

      hash.update(chunk.value)
      await upload.write(chunk.value)
    }
  } catch {
    // The sender went away mid-video. Nobody is left to hear why it was not kept.
    return { kind: 'broken' }
  }

  if (probe.kind !== 'writing') return { kind: 'not_video' }

  assert(bytes >= video_head_bytes, 'a container is known only from a whole head')

  if (bytes !== declared) return { kind: 'broken' }

  const video = { type: probe.type, bytes, sha256: hash.digest('hex') }
  assert(video.bytes <= video_bytes_max, 'a kept video is within its bound')
  return { kind: 'whole', video }
}

const not_video = () =>
  json_error(415, 'not_video', 'This is not a video the board can keep: MP4, MOV or WebM.')

const broken = () =>
  json_error(400, 'video_broken', 'The video did not arrive whole. Send it again.')

const video_busy = () =>
  json_error(429, 'video_busy', 'Other videos are arriving. Send this one again in a moment.')

const video_full = () =>
  json_error(
    507,
    'videos_full',
    'This board holds as much video as it can. Send the video waiting, or wait for an answer.',
  )
