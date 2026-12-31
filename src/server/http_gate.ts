import { assert } from '../shared/assert'
import { board_page_parse } from '../shared/board_session'
import { path_sync } from '../shared/constants'
import { cookie_read, device_cookie, relay_length_header } from '../shared/relay_frames'

export const cookie_plain = 'tldraw-sync-device'
export const device_header = 'x-board-device'
const token_pattern = /^[0-9a-f]{64}$/
const cookie_age_s = 400 * 24 * 3600

export function device_token(
  request: Request,
  relay: boolean,
  known: (token: string) => boolean,
): string | null {
  const cookies = request.headers.get('cookie')
  assert(typeof known === 'function', 'a token is checked against the devices kept')
  const shown = [
    request.headers.get(device_header),
    cookie_read(cookies, device_cookie),
    relay ? null : cookie_read(cookies, cookie_plain),
  ]
  const found = shown.find((token) => token !== null && token_pattern.test(token) && known(token))
  assert(found === undefined || found === null || token_pattern.test(found), 'a token is hex')
  return found ?? null
}

export function request_secure(url: URL, relay: boolean): boolean {
  assert(typeof relay === 'boolean', 'a request came by the handshake server or not')
  assert(url.protocol === 'http:' || url.protocol === 'https:', 'a request is web')
  const host = url.hostname.replace(/\.+$/u, '')
  return relay || url.protocol === 'https:' || host === 'ts.net' || host.endsWith('.ts.net')
}

export function device_cookie_header(token: string, secure: boolean): string {
  assert(token_pattern.test(token), 'a cookie carries a device token')
  const name = secure ? device_cookie : cookie_plain
  const attributes = `Path=/; HttpOnly; SameSite=Lax; Max-Age=${cookie_age_s}`
  assert(!name.startsWith('__Host-') || secure, 'a __Host- cookie is a secure one')
  return `${name}=${token}; ${attributes}${secure ? '; Secure' : ''}`
}

export function origin_ours(request: Request, url: URL, relay_origin: string | null): boolean {
  const secure = relay_origin === null || relay_origin.startsWith('https://')
  assert(secure, 'a handshake server is https')
  assert(url.host.length > 0, 'a request names its host')
  const origin = request.headers.get('origin')
  if (origin === null) return false
  if (relay_origin !== null) return origin === relay_origin

  try {
    return new URL(origin).host === url.host
  } catch {
    return false
  }
}

export function request_writes(request: Request): boolean {
  assert(request.method.length > 0, 'a request has a method')
  const live = request.headers.get('upgrade')?.toLowerCase() === 'websocket'
  const writes = live || (request.method !== 'GET' && request.method !== 'HEAD')
  assert(writes || !live, 'a live connection always counts as a write')
  return writes
}

export type GatePath = 'open' | 'page' | 'closed'

export function gate_path(pathname: string): GatePath {
  assert(pathname.startsWith('/'), 'a request path is absolute')
  if (pathname === '/api/devices/pair' || pathname === '/api/devices/cookie') return 'open'
  if (pathname.startsWith('/api/') || pathname === path_sync || pathname.startsWith('/.')) {
    return 'closed'
  }
  if (pathname === '/index.html' || board_page_parse(pathname) !== null) return 'page'
  assert(!pathname.startsWith('/api/') && pathname !== path_sync, 'no route of a board is open')
  return 'open'
}

export const kept_forget_script = `var yinkRescued = {}
try { localStorage.setItem('yink.refused.signal', '1') } catch {}
try {
  for (const name of Object.keys(localStorage)) {
    const kept = name.startsWith('yink.data-feed.v1.') || name.startsWith('yink.chat.drawn.')
    if (kept) try { yinkRescued[name] = localStorage.getItem(name) } catch {}
    if (kept || name.startsWith('yink.kept.') || name.startsWith('yink-page-visits-') ||
      name === 'yink-page-visit-order') localStorage.removeItem(name)
  }
} catch {}
try { localStorage.setItem('yink.refused.signal', '1') } catch {}
try {
  if (typeof caches !== 'undefined') {
    Promise.all([caches.delete('yink-app-1'), caches.delete('board-media-1')]).catch(() => {})
  }
} catch {}`

const cookie_restore = `try {
  const token = localStorage.getItem('tldraw-sync.device')
  if (token && /^[0-9a-f]{64}$/.test(token) && !sessionStorage.getItem('tldraw-sync.restore')) {
    sessionStorage.setItem('tldraw-sync.restore', '1')
    fetch('/api/devices/cookie', { method: 'POST', headers: { '${device_header}': token } })
      .then((answer) => {
        if (!answer.ok) return
        localStorage.removeItem('yink.refused.signal')
        try {
          for (const [name, value] of Object.entries(yinkRescued)) localStorage.setItem(name, value)
        } catch {}
        location.reload()
      })
  }
} catch {}`

export const page_guard_headers = {
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
} as const

export function pair_page(spent: boolean): Response {
  assert(typeof spent === 'boolean', 'a code was spent or there was none')
  assert(!cookie_restore.includes('</script'), 'the script cannot end its own element')
  assert(!kept_forget_script.includes('</script'), 'nor can the script before it')
  const words = spent
    ? 'That code was used up or is too old. Show the code on your computer again, ' +
      'and scan it once more.'
    : 'On your computer, open the board and press <b>Open on a phone or tablet</b>. ' +
      'Then scan the code with this device.'
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pair this device</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f2ea;
    color: #23302a; font: 18px/1.5 -apple-system, system-ui, sans-serif; }
  main { max-width: 26rem; padding: 2rem; }
  h1 { color: #2f5d46; font-size: 1.5rem; margin: 0 0 0.75rem; }
  p { margin: 0; }
</style></head>
<body><main><h1>Pair this device first</h1><p>${words}</p></main>
<script>${kept_forget_script}
${cookie_restore}</script></body></html>
`
  return new Response(html, {
    status: 403,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      ...page_guard_headers,
    },
  })
}

export function relay_request(request: Request, relay_origin: string): Request {
  assert(relay_origin.startsWith('https://'), 'a handshake server is https')
  const url = new URL(request.url)
  const at = `${relay_origin}${url.pathname}${url.search}`
  assert(new URL(at).origin === relay_origin, 'a path keeps the handshake server its address')

  if (request.headers.get('upgrade') !== null) return request

  const said = request.headers.get(relay_length_header)
  const headers = new Headers(request.headers)
  headers.delete(relay_length_header)

  if (said === null) {
    const whole = { method: request.method, headers, body: request.body, signal: request.signal }
    return new Request(at, { ...whole, duplex: 'half' } as RequestInit)
  }

  headers.delete('content-length')
  const length = /^\d{1,12}$/.test(said) ? Number(said) : null
  assert(length === null || Number.isSafeInteger(length), 'a length said is whole')

  if (length !== null && request.body !== null) headers.set('content-length', String(length))

  const body = length === null || request.body === null ? null : body_held(request.body, length)
  const kept = headers.get('content-length')
  assert(body === null || kept === String(length), 'a body keeps its length')
  const init = { method: request.method, headers, body, duplex: 'half', signal: request.signal }
  return new Request(at, init as RequestInit)
}

function body_held(body: ReadableStream<Uint8Array>, length: number): ReadableStream<Uint8Array> {
  assert(Number.isSafeInteger(length) && length >= 0, 'a body is held to a whole length')
  let read = 0
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        read += chunk.byteLength
        if (read > length) return controller.error(new Error('a body longer than it said'))
        assert(read <= length, 'never more than it said is passed on')
        controller.enqueue(chunk)
      },
      flush(controller) {
        assert(read <= length, 'a body held ends within its length')
        if (read !== length) controller.error(new Error('a body shorter than it said'))
      },
    }),
  )
}
