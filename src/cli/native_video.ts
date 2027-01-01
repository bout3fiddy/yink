import fs from 'node:fs'
import { artifact_name, pdf_type } from '../shared/artifact'
import { page_id_pattern } from '../shared/take'
import { video_hash_pattern } from '../shared/chat_video'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { canvas_video_playable, canvas_video_route } from '../shared/canvas_video'
import { status_timeout_ms } from '../shared/constants'
import {
  video_bytes_max,
  video_container,
  video_head_bytes,
  video_kept_valid,
  video_route,
  type VideoType,
} from '../shared/chat_video'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import { api_request, request_sent, type ApiAnswer } from './board_client'
import { native_picture, refusal } from './native_commands'
import { unconfirmed, type Options } from './commands'
import { failure, success, type Outcome } from './output'
import { binding_headers } from './whiteboard_scope'

const picture_help = 'yink whiteboard-picture --help'
const check = 'yink whiteboard-scene --binding <file> --json'

const read_chunk_bytes = 64 * 1024

type MediaFile = { descriptor: number; bytes: number }

function media_open(file: string): MediaFile | null {
  let descriptor: number

  try {
    descriptor = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0),
    )
  } catch {
    return null
  }

  try {
    const stat = fs.fstatSync(descriptor)
    if (!stat.isFile() || stat.nlink !== 1) {
      fs.closeSync(descriptor)
      return null
    }
    return { descriptor, bytes: stat.size }
  } catch {
    fs.closeSync(descriptor)
    return null
  }
}

export async function native_picture_or_video(port: number, binding: Binding, options: Options) {
  const file = options.file
  const page = options.page ?? 'page:page'
  if (!page_id_pattern.test(page)) return usage('Name the page with --page <page:id>.')
  if (file && /\.pdf$/i.test(file)) return native_pdf(port, binding, file, page)
  const video = file ? video_open(file) : null

  if (file === null || video === null) return native_picture(port, binding, options)

  assert(file.length > 0, 'a video is named by its file')
  return native_video(port, binding, file, video, page)
}

function video_open(file: string): (MediaFile & { type: VideoType }) | null {
  const media = media_open(file)
  if (media === null) return null

  try {
    const head = new Uint8Array(video_head_bytes)
    const read = fs.readSync(media.descriptor, head, 0, head.length, 0)
    const type = video_container(head.subarray(0, read))
    if (type === null) {
      fs.closeSync(media.descriptor)
      return null
    }
    return { ...media, type }
  } catch {
    fs.closeSync(media.descriptor)
    return null
  }
}

async function native_video(
  port: number,
  binding: Binding,
  file: string,
  media: MediaFile & { type: VideoType },
  page: string,
): Promise<Outcome> {
  assert(file.length > 0, 'a video is named by its file')
  const { descriptor, bytes, type } = media

  try {
    if (!canvas_video_playable(type)) {
      return usage('The canvas plays MP4 and MOV videos. Convert a WebM to MP4 first.')
    }

    if (bytes > video_bytes_max) return usage(`Keep the video to ${video_bytes_max} bytes.`)

    const query = board_query(binding.session)
    const sent = await video_send(port, binding, descriptor, type, bytes)

    if (sent.kind !== 'answer' || (sent.status >= 500 && sent.status !== 507)) {
      return unconfirmed(check)
    }

    if (sent.status !== 200) return refusal(sent, picture_help)

    const video = sent.body.video

    if (!video_kept_valid(video) || video.bytes !== bytes || video.type !== type) {
      return unconfirmed(check)
    }

    const route = `${whiteboard_path}${canvas_video_route}?${query}`
    const body = JSON.stringify({ video })
    const answer = await api_request(port, route, body, binding_headers(binding))

    if (answer.kind !== 'answer' || answer.status >= 500) return unconfirmed(check)

    if (answer.status !== 200) return refusal(answer, picture_help)

    const { session, sha256, asset_id, width, height } = answer.body
    const sized = [width, height].every((side) => Number.isInteger(side) && Number(side) >= 1)

    if (session !== binding.session || sha256 !== video.sha256 || !sized) return unconfirmed(check)

    assert(asset_id === `asset:${video.sha256}`, 'a shown video is named by its hash')
    const shape = video_shape(String(asset_id), Number(width), Number(height))
    shape.parentId = page
    const extension = type === 'video/mp4' ? 'mp4' : 'mov'
    shape.meta = { filename: artifact_name(file, video.sha256, extension) }
    const data = { session, hash: sha256, asset_id, width, height, bytes, type, shape }
    const human = `Kept a ${String(width)} by ${String(height)} video as ${String(asset_id)}.`
    return success('video_kept', human, String(asset_id), data)
  } finally {
    fs.closeSync(descriptor)
  }
}

function media_stream(descriptor: number, bytes: number): ReadableStream<Uint8Array> {
  let offset = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset === bytes) {
        controller.close()
        return
      }
      const size = Math.min(read_chunk_bytes, bytes - offset)
      const chunk = new Uint8Array(size)
      try {
        const read = fs.readSync(descriptor, chunk, 0, size, offset)
        if (read <= 0) throw new Error('the file ended before its size')
        offset += read
        controller.enqueue(read === size ? chunk : chunk.subarray(0, read))
      } catch (error) {
        controller.error(error)
      }
    },
  })
}

async function video_send(
  port: number,
  binding: Binding,
  descriptor: number,
  type: VideoType | typeof pdf_type,
  bytes: number,
): Promise<ApiAnswer> {
  assert(bytes > 0 && bytes <= video_bytes_max, 'a video sent is bounded')
  const action = type === pdf_type ? 'pdf' : video_route
  const route = `${whiteboard_path}${action}?${board_query(binding.session)}`
  let response: Response

  try {
    response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST',
      headers: {
        ...binding_headers(binding),
        'content-type': type,
        'content-length': String(bytes),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(status_timeout_ms * 10),
      body: media_stream(descriptor, bytes),
      duplex: 'half',
    } as RequestInit)
  } catch (error) {
    return { kind: 'unreachable', sent: request_sent(error) }
  }

  const parsed = (await response.json().catch(() => null)) as unknown
  const object = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
  const body = object ? (parsed as Record<string, unknown>) : {}
  return { kind: 'answer', status: response.status, body }
}

function video_shape(asset_id: string, width: number, height: number) {
  assert(asset_id.startsWith('asset:'), 'the shape names a kept video')
  assert(width >= 1 && height >= 1, 'a video has a size')
  return {
    id: 'shape:new-video',
    typeName: 'shape',
    type: 'video',
    parentId: 'page:page',
    index: 'a1',
    x: 0,
    y: 0,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      assetId: asset_id,
      w: width,
      h: height,
      time: 0,
      playing: false,
      autoplay: false,
      url: '',
      altText: '',
    },
  }
}

function usage(message: string): Outcome {
  return failure('usage_error', message, { action: 'fix_usage', command: picture_help })
}

async function native_pdf(port: number, binding: Binding, file: string, page: string) {
  const media = media_open(file)
  if (media === null) return usage('Choose a PDF file.')
  const { descriptor, bytes } = media

  try {
    if (!bytes) return usage('Choose a PDF file.')
    if (bytes > video_bytes_max) return usage(`Keep the PDF to ${video_bytes_max} bytes.`)
    const sent = await video_send(port, binding, descriptor, pdf_type, bytes)
    if (sent.kind !== 'answer' || (sent.status >= 500 && sent.status !== 507)) {
      return unconfirmed(check)
    }
    if (sent.status !== 200) return refusal(sent, picture_help)
    const pdf = sent.body.pdf as { sha256?: string; bytes?: number; type?: string } | null
    const hash = pdf?.sha256
    if (!hash || !video_hash_pattern.test(hash) || sent.body.session !== binding.session ||
        pdf?.bytes !== bytes || pdf.type !== pdf_type) return unconfirmed(check)
    const filename = artifact_name(file, hash, 'pdf')
    const shape = {
      id: 'shape:new-pdf', type: 'geo', parentId: page, x: 0, y: 0,
      meta: { pdf: hash, filename, bytes },
      props: { text: filename, font: 'sans', size: 's', w: 380, h: 132, fill: 'semi' },
    }
    const data = { session: binding.session, hash, bytes, type: pdf_type, shape }
    return success('pdf_kept', 'Kept ' + filename, hash, data)
  } finally {
    fs.closeSync(descriptor)
  }
}
