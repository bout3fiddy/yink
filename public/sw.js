// The board's pictures, recordings and videos, when a page shows them by their address (an
// image, a player): the browser fetches those itself, where the page cannot send them by the
// road it has open to its computer (src/client/roads.ts). This worker hands each such request
// to the page that made it, which fetches it by its road and passes the answer back a piece
// at a time. Everything else is left to the browser: the app's own files, and whatever the
// page fetches itself. A page that does not answer is not waited on: the request goes out as
// the browser would have sent it. One the page says it could not fetch fails here, at once.
//
// What the board says never changes (a picture by its digest) is kept, as the browser's own
// cache kept it when it fetched these itself: shown again, it is not fetched again.

const head_wait_ms = 20000
const kept_name = 'board-media-1'
const kept_bytes_max = 16 * 1024 * 1024
const range_buffer_bytes_max = 2 * 1024 * 1024

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)

  if (url.origin !== self.location.origin || request.method !== 'GET') return
  if (!url.pathname.startsWith('/api/') || request.headers.has('x-board-sw')) return
  const video_range = url.pathname === '/api/video' && request.headers.has('range')
  if (request.destination === '' && !video_range) return

  event.respondWith(kept_or_asked(event))
})

async function kept_or_asked(event) {
  const request = event.request
  const ranged = request.headers.has('range')
  const cache = ranged ? null : await caches.open(kept_name).catch(() => null)
  const kept = cache ? await cache.match(request.url).catch(() => undefined) : undefined

  if (kept) return kept

  const answer = await by_page(event).catch(() => fetch(request))

  if (cache && keepable(answer)) {
    const copy = answer.clone()
    event.waitUntil(cache.put(request.url, copy).catch(() => undefined))
  }
  return answer
}

// Only a whole answer the board called unchanging, of a size worth keeping.
function keepable(answer) {
  const said = answer.headers.get('cache-control') || ''
  const length = Number(answer.headers.get('content-length') || 'NaN')
  if (answer.status !== 200 || !said.includes('immutable') || said.includes('no-store')) return false
  return Number.isFinite(length) && length > 0 && length <= kept_bytes_max
}

// Safari's media player on iPadOS can issue video range requests without a clientId: fall back
// to an open controlled window so the request still rides the page's road instead of hitting
// the handshake server.
async function client_for(event) {
  if (event.clientId) {
    const direct = await self.clients.get(event.clientId)
    if (direct) return direct
  }
  const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: false })
  return (
    open.find((one) => one.focused) ||
    open.find((one) => one.visibilityState === 'visible') ||
    open[0]
  )
}

async function by_page(event) {
  const request = event.request
  const client = await client_for(event)

  if (!client) return fetch(request)

  const url = new URL(request.url)
  const channel = new MessageChannel()
  const port = channel.port1
  const headers = []
  for (const name of ['range', 'accept', 'if-none-match', 'if-modified-since', 'if-range']) {
    const value = request.headers.get(name)
    if (value !== null) headers.push([name, value])
  }

  if (request.signal?.aborted) {
    port.close()
    return Response.error()
  }
  const reply = page_reply(port, request.signal)
  const media = { path: url.pathname + url.search, headers }
  try {
    client.postMessage({ board_media: media }, [channel.port2])
  } catch (error) {
    reply.close()
    throw error
  }

  const first = await reply.head
  if (first.pass) {
    reply.cancel()
    return fetch(request)
  }
  if (first.fail) {
    reply.close()
    return Response.error()
  }

  const bodiless = [204, 205, 304].includes(first.head.status)
  if (bodiless) {
    reply.cancel()
    return new Response(null, first.head)
  }

  // Safari's AVPlayer can reject ReadableStream-backed 206 responses (such as the initial
  // bytes=0-1 probe and small range chunks). Buffer small partial answers into a single byte
  // array before handing them back.
  const response_headers = new Headers(first.head.headers)
  const content_length = Number(response_headers.get('content-length') || 'NaN')
  const buffer_range =
    first.head.status === 206 &&
    Number.isFinite(content_length) &&
    content_length > 0 &&
    content_length <= range_buffer_bytes_max
  if (buffer_range) return range_read(reply, first.head)

  const body = new ReadableStream({
    async pull(controller) {
      const data = await reply.next()
      if (data.piece) return controller.enqueue(new Uint8Array(data.piece))
      reply.close()
      if (data.end) return controller.close()
      controller.error(new TypeError('The picture did not arrive whole.'))
    },
    cancel: reply.cancel,
  })
  return new Response(body, first.head)
}

// The page only sends a piece on demand. A bodyless answer or a failure can arrive
// between pulls, so keep that one answer until the reader asks. Closing must also
// settle a pull already waiting on the port.
function page_reply(port, signal) {
  let slot
  const head = new Promise((take) => {
    const deadline = setTimeout(() => take({ pass: true }), head_wait_ms)
    slot = { phase: 'asking', deadline, take }
  })
  port.onmessage = ({ data }) => {
    const prior = slot
    if (prior.phase === 'closed') return
    if (prior.phase === 'asking') {
      if (!data.head && !data.pass && !data.fail) return
      clearTimeout(prior.deadline)
    } else if (data.head || data.pass) return
    if (prior.phase === 'ready') {
      slot = { phase: 'queued', data }
      return
    }
    if (prior.phase === 'queued') return
    slot = { phase: 'ready' }
    prior.take(data)
  }

  const next = () => {
    if (slot.phase === 'queued') {
      const { data } = slot
      slot = { phase: 'ready' }
      return Promise.resolve(data)
    }
    if (slot.phase !== 'ready') return Promise.resolve({ fail: true })
    return new Promise((take) => {
      slot = { phase: 'pulling', take }
      port.postMessage({ more: true })
    })
  }
  const close = (stop = false) => {
    const prior = slot
    if (prior.phase === 'closed') return
    slot = { phase: 'closed' }
    if (prior.phase === 'asking') clearTimeout(prior.deadline)
    signal?.removeEventListener('abort', cancel)
    port.onmessage = null
    if (stop) port.postMessage({ stop: true })
    port.close()
    prior.take?.({ fail: true })
  }
  const cancel = () => close(true)
  signal?.addEventListener('abort', cancel, { once: true })
  return { head, next, close, cancel }
}

async function range_read(reply, head) {
  const chunks = []
  let total = 0
  for (;;) {
    const data = await reply.next()
    if (data.piece) {
      const chunk = new Uint8Array(data.piece)
      total += chunk.byteLength
      if (total > range_buffer_bytes_max) {
        reply.cancel()
        return Response.error()
      }
      chunks.push(chunk)
      continue
    }
    reply.close()
    if (!data.end) return Response.error()
    break
  }
  const whole = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    whole.set(chunk, at)
    at += chunk.byteLength
  }
  return new Response(whole, head)
}
