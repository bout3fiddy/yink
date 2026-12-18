import { assert } from '../shared/assert'
import { image_size_bytes_max } from '../shared/constants'
import { video_bytes_max } from '../shared/chat_video'
import { grant_own, grant_timer, type Grant } from './grant'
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

// One grant follows the request from admission through its last wait. A credential source
// can also withdraw independently of the connection callbacks, so the body and answer
// boundaries still accept its predicate. Local commands have no pairing to check.
const admitted = new WeakMap<Request, { current: () => boolean; grant?: Grant }>()

export const body_grant = (request: Request) => admitted.get(request)?.grant

// The client going away ends its own wait, never the other pages of its device.
export const body_signal = (request: Request) => {
  const grant = body_grant(request)
  return grant ? AbortSignal.any([request.signal, grant.signal]) : request.signal
}

// A service request has its own deadline. Its timer leaves with the request or the device.
export const body_timeout = (request: Request, ms: number) => {
  const grant = body_grant(request)
  if (!grant) return { signal: AbortSignal.timeout(ms), cancel: null }
  const controller = new AbortController()
  const cancel = grant_timer(grant, () => controller.abort(), ms)
  const signal = AbortSignal.any([controller.signal, grant.signal])
  assert(cancel !== null || signal.aborted, 'a refused timer leaves no fetch running')
  return { signal, cancel }
}

// Closing a socket can complete its requests inside grant teardown, before the grant
// reaches their reservations. Whichever arrives first returns the space exactly once.
export const body_reserve = (request: Request | undefined, give_back: () => void) => {
  let held = true
  const release = () => {
    if (!held) return
    held = false
    give_back()
  }
  const detach = request && body_grant(request)?.own(release)
  return () => {
    detach?.()
    release()
  }
}

// Cancel a stalled reader immediately. Normal completion detaches it from the grant.
export const body_reader = (request: Request, stop?: () => void, worker?: Grant) => {
  const grant = body_grant(request)
  const reader = request.body?.getReader()
  const cancel = () => {
    stop?.()
    void reader?.cancel().catch(() => undefined)
  }
  const release = grant?.own(cancel)
  const detach = worker?.own(cancel)
  return {
    reader,
    release: () => {
      release?.()
      detach?.()
    },
  }
}

// The underlying job may be shared. Only this request's wait ends with its grant.
export async function body_wait<T>(
  request: Request, job: Promise<T>, worker?: Grant,
): Promise<T | undefined> {
  const grant = body_grant(request)
  if (!grant) return job
  const ended = Promise.withResolvers<undefined>()
  const stop = () => ended.resolve(undefined)
  const release = grant_own(grant, stop)
  const detach = worker?.own(stop)
  try {
    return await Promise.race([job, ended.promise])
  } finally {
    detach?.()
    release?.()
    assert(release !== null || grant.signal.aborted, 'only a closed grant refuses a wait')
  }
}

export function body_admit(request: Request, current: () => boolean, grant?: Grant) {
  assert(!request.bodyUsed, 'a write is admitted before the first byte is consumed')
  assert(!admitted.has(request), 'a request starts with one credential')
  assert(typeof current === 'function', 'a credential can be checked after a wait')
  admitted.set(request, { current, grant })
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
  const access = admitted.get(request)
  return !!access && (access.grant?.live === false || !access.current())
}

// Reject before allocating. The HTTP server also enforces its own maximum request body size.
export async function body_read(
  request: Request,
  size_bytes_max: number,
  worker?: Grant,
): Promise<Body> {
  assert(size_bytes_max > 0 && size_bytes_max <= image_size_bytes_max, 'bounded JSON body')
  const refusal = headers_refusal(request, size_bytes_max)

  if (refusal !== null) {
    await body_discard(request, image_size_bytes_max, worker)
    return { ok: false, response: refusal }
  }

  const { reader, release } = body_reader(request, undefined, worker)
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (reader) {
      const part = await reader.read()
      if (part.done) break
      length += part.value.byteLength
      if (length > size_bytes_max) {
        await reader.cancel().catch(() => undefined)
        break
      }
      if (part.value.byteLength) chunks.push(part.value)
    }
  } finally {
    release()
  }
  const denied = body_revoked(request)
  if (denied) return { ok: false, response: denied }

  if (length > size_bytes_max) {
    return { ok: false, response: too_large_error(size_bytes_max) }
  }

  try {
    const bytes = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, length)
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
  worker?: Grant,
): Promise<void> {
  assert(size_bytes_max > 0 && size_bytes_max <= video_bytes_max, 'a drain is bounded')

  if (request.body === null) return

  const { reader, release } = body_reader(request, undefined, worker)
  assert(reader !== undefined, 'a body to drain has a reader')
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
  } finally {
    release()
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
  const { reader, release } = body_reader(request)
  budget.available -= declared
  const give_back = body_reserve(request, () => { budget.available += declared })
  try {
    const bytes = new Uint8Array(declared)
    let used = 0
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
    if (body_grant(request)?.signal.aborted) {
      return json_error(403, 'unpaired', 'Pair this device again.')
    }
    if (used !== declared) {
      return json_error(400, 'wrong_length', 'Send the picture at its declared size.')
    }
    if (!owner()) return json_error(403, 'unpaired', 'Pair this device again.')
    assert(bytes.byteLength <= bytes_max, 'the board receives a bounded picture')
    return await commit(bytes)
  } finally {
    release()
    give_back()
  }
}
