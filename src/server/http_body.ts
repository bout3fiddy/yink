import type { Time } from '../shared/time'
import { assert } from '../shared/assert'
import { image_size_bytes_max } from '../shared/constants'
import { video_bytes_max } from '../shared/chat_video'
import { grant_timer, type Grant } from './grant'
import type { BoardLookupFailure } from './board_registry'

type Body = { ok: true; value: unknown } | { ok: false; response: Response }

export function lookup_error(lookup: BoardLookupFailure): Response {
  if (lookup.kind === 'not_found') {
    return json_error(404, 'unknown_session', 'No board has that session id. List the boards.')
  }

  assert(lookup.kind === 'damaged', 'every lookup failure is handled')
  const cause = storage_cause(lookup.message)
  return json_error(503, 'storage_damaged', `${cause}. Nothing was overwritten. Restore the board `
    + 'saved data from a backup, or delete the board and start a new one.')
}

const storage_cause_max = 240

function storage_cause(message: string): string {
  const reason = message.replace(/\s+/gu, ' ').trim().replace(/\.+$/u, '')

  if (reason === '' || reason.length > storage_cause_max) return 'The board saved data is damaged'
  return reason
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
// can also withdraw independently of connection callbacks, so body_admit accepts a predicate.
const admitted = new WeakMap<Request, { current?: () => boolean; grant?: Grant }>()
const feature_refusals = new WeakMap<Request, () => Response | null>()

export const body_grant = (request: Request) => admitted.get(request)?.grant

export const body_feature = (request: Request, refusal: () => Response | null) => {
  feature_refusals.set(request, refusal)
}

// A service request has its own deadline. Its timer leaves with the request or the device.
export const body_timeout = (request: Request, ms: number, time: Time) => {
  const grant = body_grant(request)
  const stop = new AbortController()
  if (!grant) {
    const timer = time.timeout_set(() => stop.abort(), ms, true)
    return { signal: stop.signal, cancel: () => time.timeout_clear(timer) }
  }
  const cancel = grant_timer(grant, () => stop.abort(), ms)
  return { signal: AbortSignal.any([stop.signal, grant.signal]), cancel }
}

// Closing a socket can finish requests before teardown reaches reservations: return space once.
export const body_reserve = (request: Request | undefined, give_back: () => void) => {
  let held = true
  const release = () => { if (held) { held = false; give_back() } }
  const detach = request && body_grant(request)?.own(release)
  return () => { detach?.(); release() }
}

// Cancel a stalled reader immediately. Normal completion detaches it from the grant.
export const body_reader = (request: Request, stop?: () => void, worker?: Grant) => {
  const reader = request.body?.getReader()
  const cancel = () => { stop?.(); void reader?.cancel().catch(() => {}) }
  const r1 = body_grant(request)?.own(cancel), r2 = worker?.own(cancel)
  return { reader, release: () => { r1?.(); r2?.() } }
}

// The underlying job may be shared. Only this request's wait ends with its grant.
export async function body_wait<T>(
  request: Request, job: Promise<T>, worker?: Grant,
): Promise<T | undefined> {
  const grant = body_grant(request)
  if (!grant && !worker) return job
  const ended = Promise.withResolvers<undefined>()
  const stop = () => ended.resolve(undefined)
  const r1 = grant?.own(stop), r2 = worker?.own(stop)
  try { return await Promise.race([job, ended.promise]) } finally {
    r2?.(); r1?.()
    assert(!grant || r1 !== null || grant.signal.aborted, 'only a closed grant refuses a wait')
  }
}

export function body_admit(request: Request, current: (() => boolean) | Grant, grant?: Grant) {
  assert(!request.bodyUsed, 'a write is admitted before the first byte is consumed')
  assert(!admitted.has(request), 'a request starts with one credential')
  admitted.set(request, typeof current === 'function' ? { current, grant } : { grant: current })
}

// A request that ends its own access, as a device that forgets itself, is told that it did.
export function body_released(request: Request): void {
  assert(request.bodyUsed, 'access is given up by a request read whole')
  admitted.delete(request)
  assert(!admission_revoked(request), 'nothing more is asked of its access')
}

export function body_revoked(request: Request, feature = true): Response | null {
  const refused = feature ? feature_refusals.get(request)?.() ?? null : null
  if (refused !== null) return refused
  return admission_revoked(request)
    ? json_error(403, 'access_ended', 'Board access ended while receiving this request.')
    : null
}

export function admission_revoked(request: Request): boolean {
  const access = admitted.get(request)
  return !!access && (access.grant?.live === false || access.current?.() === false)
}

// Reject before allocating. The HTTP server also enforces its own maximum request body size.
export async function body_read(
  request: Request, size_bytes_max: number, worker?: Grant,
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
    for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
      if ((length += part.value.byteLength) > size_bytes_max) {
        await reader!.cancel().catch(() => {})
        break
      }
      chunks.push(part.value)
    }
  } finally { release() }
  const denied = body_revoked(request)
  if (denied) return { ok: false, response: denied }
  if (length > size_bytes_max) return { ok: false, response: too_large_error(size_bytes_max) }
  try {
    const bytes = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, length)
    return { ok: true, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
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
  request: Request, size_bytes_max = image_size_bytes_max, worker?: Grant,
): Promise<void> {
  assert(size_bytes_max > 0 && size_bytes_max <= video_bytes_max, 'a drain is bounded')
  const { reader, release } = body_reader(request, undefined, worker)
  if (!reader) return release()
  let size_bytes = 0
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      if ((size_bytes += chunk.value.byteLength) > size_bytes_max) return void await reader.cancel()
    }
  } catch {
    // The sender went away mid-body. There is nobody left to hear the refusal.
  } finally { release() }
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
    for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
      if (used + part.value.byteLength > declared) {
        await reader!.cancel().catch(() => {})
        return json_error(400, 'wrong_length', 'Send the picture at its declared size.')
      }
      bytes.set(part.value, used)
      used += part.value.byteLength
    }
    if (admission_revoked(request) || !owner()) {
      return json_error(403, 'unpaired', 'Pair this device again.')
    }
    if (used !== declared) {
      return json_error(400, 'wrong_length', 'Send the picture at its declared size.')
    }
    assert(bytes.byteLength <= bytes_max, 'the board receives a bounded picture')
    return await commit(bytes)
  } finally { release(); give_back() }
}
