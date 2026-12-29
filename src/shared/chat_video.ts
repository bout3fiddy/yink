import { assert } from './assert'
import { board_id_pattern } from './board_session'

export const video_bytes_max = 512 * 1024 * 1024

export const videos_bytes_max = 4 * video_bytes_max

export const video_uploads_max = 4

export const video_seconds_max = 24 * 60 * 60

export const video_unsent_ms_max = 24 * 60 * 60 * 1000

export const video_route = 'video'

export const video_types = ['video/mp4', 'video/quicktime', 'video/webm'] as const
export type VideoType = (typeof video_types)[number]
export const video_head_bytes = 12
export const video_hash_pattern = /^[a-f0-9]{64}$/

export type VideoRef = {
  session: string
  type: VideoType
  seconds?: number
  bytes: number
  sha256: string
}

export type VideoKept = Pick<VideoRef, 'type' | 'bytes' | 'sha256'>

export function video_container(bytes: Uint8Array): VideoType | null {
  assert(bytes instanceof Uint8Array, 'a video is bytes')
  assert(video_head_bytes >= 12, 'the brand of an ISO media file is read')

  if (bytes.length < video_head_bytes) return null

  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to))

  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return 'video/webm'
  }

  if (ascii(4, 8) !== 'ftyp') return null

  return ascii(8, 12) === 'qt  ' ? 'video/quicktime' : 'video/mp4'
}

export const video_seconds_valid = (seconds: unknown): seconds is number =>
  typeof seconds === 'number' &&
  Number.isFinite(seconds) &&
  seconds > 0 &&
  seconds <= video_seconds_max &&
  Math.round(seconds * 10) === seconds * 10

export const video_kept_valid = (value: unknown): value is VideoKept => {
  const v = value as Partial<VideoKept> | null
  return (
    !!v &&
    typeof v === 'object' &&
    video_types.some((type) => type === v.type) &&
    Number.isSafeInteger(v.bytes) &&
    v.bytes! > 0 &&
    v.bytes! <= video_bytes_max &&
    typeof v.sha256 === 'string' &&
    video_hash_pattern.test(v.sha256)
  )
}

export const video_ref_valid = (value: unknown, session?: string): value is VideoRef => {
  const v = value as Partial<VideoRef> | null
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length === (v.seconds === undefined ? 4 : 5) &&
    typeof v.session === 'string' &&
    board_id_pattern.test(v.session) &&
    (session === undefined || session === v.session) &&
    (v.seconds === undefined || video_seconds_valid(v.seconds)) &&
    video_kept_valid(v)
  )
}

export const video_same = (a: VideoRef | undefined, b: VideoRef | undefined) =>
  a?.sha256 === b?.sha256 &&
  a?.bytes === b?.bytes &&
  a?.type === b?.type &&
  a?.session === b?.session &&
  a?.seconds === b?.seconds

assert(videos_bytes_max >= video_bytes_max, 'a board keeps at least one video at its largest')
assert(Number.isSafeInteger(videos_bytes_max), 'a board counts its videos in whole bytes')
