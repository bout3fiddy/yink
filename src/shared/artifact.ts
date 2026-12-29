// Download names are hints from editable records. The actual container decides the extension.
// Keep a single readable stem, without paths, hidden extensions or direction overrides.
import { assert } from './assert'
import { video_hash_pattern } from './chat_video'

export const pdf_type = 'application/pdf'
export const path_pdf = '/api/pdf'

export function artifact_name(value: unknown, hash: string, extension: string): string {
  assert(video_hash_pattern.test(hash), 'a download has a known digest')
  assert(/^(png|mp4|mov|pdf)$/.test(extension), 'only board file extensions')
  const raw = typeof value === 'string' ? value.split(/[\\/]/).pop()! : ''
  const clean = raw.replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{M}\p{N} _()-]/gu, '_')
  const stem = [...clean.trim()].slice(0, 60).join('') || 'Yink-' + hash.slice(0, 10)
  assert(!/[./\\]/.test(stem), 'a stem has no path and no extension of its own')
  return stem + '.' + extension
}

export function pdf_head(bytes: Uint8Array): boolean {
  assert(bytes instanceof Uint8Array, 'the header is read from the file')
  const signature = '%PDF-'
  assert(signature.length === 5, 'the version follows the signature')
  return String.fromCharCode(...bytes.subarray(0, signature.length)) === signature
}

type Named = { typeName?: unknown; type?: unknown; meta?: unknown }

export function pdf_hash(record: Named): string | null {
  const hash = (record.meta as { pdf?: unknown } | null)?.pdf
  if (record.type !== 'geo' || typeof hash !== 'string') return null
  return video_hash_pattern.test(hash) ? hash : null
}
