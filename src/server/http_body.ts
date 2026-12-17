import { assert } from '../shared/assert'
import { image_size_bytes_max } from '../shared/constants'
import { video_bytes_max } from '../shared/chat_video'
import type { BoardLookupFailure } from './board_registry'

type Body = { ok: true; value: unknown } | { ok: false; response: Response }

export function lookup_error(lookup: BoardLookupFailure): Response {
  if (lookup.kind === 'not_found') {
    return json_error(404, 'unknown_session', 'No board has that session id. List the boards.')
  }

  assert(lookup.kind === 'damaged', 'every lookup failure is handled')
  return json_error(503, 'storage_damaged', `${lookup.message} Nothing was overwritten.`)
}

export function json_error(
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  assert(status >= 400 && status < 600, 'an error has an error status')
  assert(/^[a-z_]+$/.test(code) && message.endsWith('.'), 'an error has a code and a sentence')
  return Response.json(
    { ...extra, code, message },
    { status, headers: { 'cache-control': 'no-store' } },
  )
}

// Bind a write, delayed picture read or held read to the device or guest that began it. Reading
// the body, copying a file or waiting for change can outlive it. Weak keys retire with the
// request, including refused, aborted and expired waits. Local commands have no pairing to
// recheck.
const admitted = new WeakMap<Request, () => boolean>()

export function body_admit(request: Request, current: () => boolean) {
  assert(!request.bodyUsed, 'a write is admitted before the first byte is consumed')
  assert(!admitted.has(request), 'a request starts with one credential')
  assert(typeof current === 'function', 'a credential can be checked after a wait')
  admitted.set(request, current)
}

// A request that ends its own access, as a device that forgets itself, is told that it did.
export function body_released(request: Request): void {
  assert(request.bodyUsed, 'access is given up by a request read whole')
  admitted.delete(request)
  assert(!admission_revoked(request), 'nothing more is asked of its access')
}

export function body_revoked(request: Request): Response | null {
  return admission_revoked(request)
    ? json_error(403, 'access_ended', 'Board access ended while receiving this request.')
    : null
}

export function admission_revoked(request: Request): boolean {
  const current = admitted.get(request)
  return current !== undefined && !current()
}

// Reject before allocating. The HTTP server also enforces its own maximum request body size.
export async function body_read(request: Request, size_bytes_max: number): Promise<Body> {
  assert(size_bytes_max > 0 && size_bytes_max <= image_size_bytes_max, 'bounded JSON body')
  const refusal = headers_refusal(request, size_bytes_max)

  if (refusal !== null) {
    await body_discard(request)
    return { ok: false, response: refusal }
  }

  const bytes = new Uint8Array(await request.arrayBuffer())
  const denied = body_revoked(request)
  if (denied) return { ok: false, response: denied }

  if (bytes.byteLength > size_bytes_max) {
    return { ok: false, response: too_large_error(size_bytes_max) }
  }

  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return { ok: true, value }
  } catch {
    return { ok: false, response: json_error(400, 'invalid_json', 'The body is not valid JSON.') }
  }
}

function headers_refusal(request: Request, size_bytes_max: number): Response | null {
  const content_type = request.headers.get('content-type') ?? ''

  if (!content_type.startsWith('application/json')) {
    return json_error(415, 'not_json', 'Send application/json.')
  }

  const size_declared = Number(request.headers.get('content-length') ?? 'NaN')

  if (!Number.isSafeInteger(size_declared) || size_declared < 0) {
    return json_error(411, 'length_required', 'Send Content-Length.')
  }

  return size_declared > size_bytes_max ? too_large_error(size_bytes_max) : null
}

function too_large_error(size_bytes_max: number): Response {
  return json_error(413, 'too_large', `The body exceeds ${size_bytes_max} bytes.`)
}

// Drain before responding so a refused upload receives the error rather than a connection reset.
// A refused video is drained as far as it said it goes: the browser is sending it regardless.
export async function body_discard(
  request: Request,
  size_bytes_max = image_size_bytes_max,
): Promise<void> {
  assert(size_bytes_max > 0 && size_bytes_max <= video_bytes_max, 'a drain is bounded')

  if (request.body === null) return

  const reader = request.body.getReader()
  let size_bytes = 0

  try {
    while (size_bytes <= size_bytes_max) {
      const chunk = await reader.read()

      if (chunk.done) return

      size_bytes += chunk.value.byteLength
    }

    await reader.cancel()
  } catch {
    // The sender went away mid-body. There is nobody left to hear the refusal.
  }
}

// Both listeners and all boards share space for four full-size pictures in flight.
const previews = { available: 4 * image_size_bytes_max }

// A mutable preview has two gates. Check its declared size before reading and check
// ownership again after the last byte, synchronously with the write. A paired device
// may have been forgotten or a board put aside while its upload was in flight.
export async function preview_put(
  request: Request,
  bytes_max: number,
  owner: () => boolean,
  commit: (bytes: Uint8Array) => Response | Promise<Response>,
  budget = previews,
): Promise<Response> {
  assert(request.method === 'PUT', 'a preview is sent by PUT')
  assert(bytes_max > 0 && bytes_max <= image_size_bytes_max, 'bounded preview')
  const declared = Number(request.headers.get('content-length') ?? 'NaN')
  if (!Number.isSafeInteger(declared) || declared < 0) {
    return json_error(411, 'length_required', 'Send Content-Length.')
  }
  if (declared > bytes_max) return too_large_error(bytes_max)

  if (declared > budget.available) {
    return json_error(503, 'busy', 'Too many pictures are arriving. Try again shortly.')
  }
  budget.available -= declared
  try {
    const bytes = new Uint8Array(declared)
    let used = 0
    const reader = request.body?.getReader()
    while (reader) {
      const part = await reader.read()
      if (part.done) break
      if (used + part.value.byteLength > declared) {
        await reader.cancel().catch(() => undefined)
        return json_error(400, 'wrong_length', 'Send the picture at its declared size.')
      }
      bytes.set(part.value, used)
      used += part.value.byteLength
    }
    if (used !== declared) {
      return json_error(400, 'wrong_length', 'Send the picture at its declared size.')
    }
    if (!owner()) return json_error(403, 'unpaired', 'Pair this device again.')
    assert(bytes.byteLength <= bytes_max, 'the board receives a bounded picture')
    return await commit(bytes)
  } finally {
    budget.available += declared
  }
}
