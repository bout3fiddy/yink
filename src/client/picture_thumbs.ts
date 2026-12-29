import { useCallback, useRef, useState } from 'react'
import { bytes_base64, picture_resizer } from './picture_attach'
import { assert } from '../shared/assert'
import {
  pictures_count_max,
  preview_length_max,
  preview_valid,
  type CropDraft,
} from '../shared/chat_crop'
import { request_id_pattern } from '../shared/whiteboard'

export const thumb_edge_max = 96
const thumb_edges = [thumb_edge_max, 64, 48] as const

export const thumbs_requests_max = 16
export const thumbs_length_max = 512 * 1024
assert(
  pictures_count_max * preview_length_max <= thumbs_length_max,
  'the newest message is always remembered whole',
)

export type Thumbs = Readonly<Record<string, readonly string[]>>
type Store = Pick<Storage, 'getItem' | 'setItem'>

export const thumbs_key = (session: string) => `tldraw-sync.thumbs.${session}`

export const film_key = (request_id: string) => `${request_id}:video`
const thumb_key_valid = (key: string, urls: readonly unknown[]) =>
  request_id_pattern.test(key) ||
  (key.endsWith(':video') && request_id_pattern.test(key.slice(0, -6)) && urls.length === 1)

const thumbs_length = (thumbs: Thumbs) =>
  Object.values(thumbs).reduce((total, urls) => total + urls.join('').length, 0)

export function thumbs_read(raw: string | null): Thumbs {
  if (raw === null || raw.length > 2 * thumbs_length_max) return {}

  let saved: unknown

  try {
    saved = JSON.parse(raw)
  } catch {
    return {}
  }

  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}

  const kept = Object.entries(saved).filter(
    ([key, urls]) =>
      Array.isArray(urls) &&
      thumb_key_valid(key, urls) &&
      urls.length > 0 &&
      urls.length <= pictures_count_max &&
      urls.every(preview_valid),
  )
  return thumbs_bounded(Object.fromEntries(kept))
}

export function thumbs_bounded(thumbs: Thumbs): Thumbs {
  const entries = Object.entries(thumbs).slice(-thumbs_requests_max)

  while (entries.length > 0 && thumbs_length(Object.fromEntries(entries)) > thumbs_length_max) {
    entries.shift()
  }

  assert(entries.length <= thumbs_requests_max, 'a device remembers a few messages')
  return Object.fromEntries(entries)
}

export function thumbs_added(thumbs: Thumbs, key: string, urls: readonly string[]): Thumbs {
  assert(thumb_key_valid(key, urls), 'thumbnails belong to a request, or its video')
  assert(urls.length > 0 && urls.length <= pictures_count_max, 'one for each picture')
  const { [key]: _, ...rest } = thumbs
  return thumbs_bounded({ ...rest, [key]: urls })
}

function thumbs_stored(storage: () => Store, session: string): Thumbs {
  try {
    return thumbs_read(storage().getItem(thumbs_key(session)))
  } catch {
    return {}
  }
}

async function thumb_of(picture: CropDraft): Promise<string | null> {
  const bytes = Uint8Array.from(atob(picture.png), (c) => c.charCodeAt(0))
  const resize = picture_resizer(new Blob([bytes], { type: 'image/png' }))
  for (const edge of thumb_edges) {
    const scale = Math.min(1, edge / Math.max(picture.width, picture.height))
    const width = Math.max(1, Math.round(picture.width * scale))
    const height = Math.max(1, Math.round(picture.height * scale))
    const blob = await resize({ width, height })
    const url = 'data:image/png;base64,' + bytes_base64(new Uint8Array(await blob.arrayBuffer()))
    if (preview_valid(url)) return url
  }
  return null
}

export async function thumbs_make(pictures: readonly CropDraft[]): Promise<string[] | null> {
  assert(pictures.length > 0 && pictures.length <= pictures_count_max, 'a message’s pictures')

  try {
    const urls = await Promise.all(pictures.map(thumb_of))
    return urls.every((url): url is string => url !== null) ? urls : null
  } catch {
    return null
  }
}

export function use_thumbs(session: string, storage: () => Store) {
  const [thumbs, thumbs_set] = useState<Thumbs>(() => thumbs_stored(storage, session))
  const current = useRef(thumbs)
  const write = useCallback(
    (next: Thumbs) => {
      current.current = next
      thumbs_set(next)

      try {
        storage().setItem(thumbs_key(session), JSON.stringify(next))
      } catch {
      }
    },
    [session, storage],
  )
  const keep = useCallback(
    async (request_id: string, pictures: readonly CropDraft[], frame?: string) => {
      if (frame !== undefined && preview_valid(frame)) {
        write(thumbs_added(current.current, film_key(request_id), [frame]))
      }

      const urls = pictures.length > 0 ? await thumbs_make(pictures) : null

      if (urls !== null) write(thumbs_added(current.current, request_id, urls))
    },
    [write],
  )
  const forget = useCallback(
    (request_id: string) => {
      const { [request_id]: gone, [film_key(request_id)]: filmed, ...rest } = current.current

      if (gone !== undefined || filmed !== undefined) write(rest)
    },
    [write],
  )
  return { thumbs, keep, forget }
}
