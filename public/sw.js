// The board's pictures, recordings and videos, when a page shows them by their address (an
// image, a player): the browser fetches those itself, where the page cannot send them by the
// road it has open to its computer (src/client/roads.ts). This worker hands each such request
// to the page that made it, which fetches it by its road and passes the answer back a piece
// at a time. Whatever the page fetches itself is left to the browser. A page that does not answer is not waited on: the request goes out as
// the browser would have sent it. One the page says it could not fetch fails here, at once.
//
// What the board says never changes (a picture by its digest) is kept, as the browser's own
// cache kept it when it fetched these itself: shown again, it is not fetched again.

const head_wait_ms = 20000
const kept_name = 'board-media-1'
const kept_bytes_max = 16 * 1024 * 1024
const range_buffer_bytes_max = 2 * 1024 * 1024

// The app's own page and files are kept too, so the app opens from the device on any network:
// the kept page is shown at once and the computer is asked for its own behind it. A newer one takes
// its place here only with every file it names, as a computer gives out no files of an older
// build. A computer that turns the device away empties it. formal/KeptPage.tla has the rules;
// src/client/kept_page.ts is the page's side.

const app_name = 'yink-app-1'
const app_page = '/kept/page'
const app_code = '/kept/code'
const app_files_max = 256
const app_address = /^\/(?:draw|s\/[0-9a-f]{16}(?:\/draw)?)?$/

function page_refused(status) {
  return status === 401 || status === 403 || status === 404
}

function page_headers(sent) {
  // The browser has already taken the cookie and decoded the body.
  const kept = new Headers(sent)
  for (const name of ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding']) {
    kept.delete(name)
  }
  return kept
}

function page_headers_same(a, b) {
  for (const [name, value] of a) if (b.get(name) !== value) return false
  for (const name of b.keys()) if (!a.has(name)) return false
  return true
}

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)

  if (url.origin !== self.location.origin || request.method !== 'GET') return
  if (request.mode === 'navigate' && app_address.test(url.pathname)) {
    // A guest's page is another person's to give, each time.
    if (!url.searchParams.has('guest')) event.respondWith(page_first(event, url))
    return
  }
  if (url.pathname.startsWith('/assets/')) return event.respondWith(file_first(event, url))
  if (!url.pathname.startsWith('/api/') || request.headers.has('x-board-sw')) return
  const video_range = url.pathname === '/api/video' && request.headers.has('range')
  if (request.destination === '' && !video_range) return

  event.respondWith(kept_or_asked(event))
})

// The page asks to be kept once it is up, after a first visit, which no worker saw. `code`: the
// pairing code in its address, which the computer has taken: an icon opens by it every time.
//
// `board_shown`: what page it is, said as soon as it can hear. The computer may have answered
// before that, when no page was there to be told.
//
// `board_look`: a page open for a while asks whether the computer has a newer one by now.
self.addEventListener('message', (event) => {
  const { board_keep, board_shown, board_look } = event.data || {}
  if (typeof board_shown === 'string') {
    const compare = () => page_compared(board_shown, event.source).catch(() => undefined)
    event.waitUntil(board_look ? compare().then(page_looked).then(compare) : compare())
  }
  if (board_keep !== undefined) event.waitUntil(page_asked(board_keep.code).catch(() => undefined))
})

let turned_away = false
const cache_for = (name) => turned_away ? null : caches.open(name).catch(() => null)
const cached = (cache, path) => cache?.match(path).catch(() => undefined)

async function page_asked(code) {
  const started = ++answer_started
  let cache = await cache_for(app_name)
  if (!(await cached(cache, app_page))) {
    cache = await page_keep(await fetch('/', { cache: 'no-store' }), started)
  }
  // Keep the code in the very cache that has the page. Never reopen one just for the code.
  if (!cache || turned_away || started < answer_last || typeof code !== 'string') return
  await cache.put(app_code, new Response(code))
}

// The computer's own page, kept in place of the one here if it is another. A computer that does
// not answer changes nothing.
async function page_looked() {
  const started = ++answer_started
  const answer = await fetch('/', { cache: 'no-store' }).catch(() => null)
  if (answer !== null) await page_keep(answer, started)
}

async function page_compared(shown, page) {
  await keeping
  const cache = await cache_for(app_name)
  const kept = await cached(cache, app_page)
  const mark = kept && page_mark(await kept.text())
  if (turned_away) return page.postMessage({ board_page: 'refused' })
  if (mark !== undefined && mark !== shown) page.postMessage({ board_page: 'newer' })
}

async function page_first(event, url) {
  const started = ++answer_started
  const cache = await cache_for(app_name)
  const kept = await cached(cache, app_page)
  const fresh = fetch(event.request)
  const code = url.searchParams.get('device')
  const serve_kept = kept && (await code_known(cache, code)) && !turned_away
  event.waitUntil(
    fresh.then((answer) => page_keep(serve_kept ? answer : answer.clone(), started))
      .catch(() => undefined),
  )
  return serve_kept ? kept : fresh
}

// A code the computer has not taken yet pairs this device as its page is opened (main_app.tsx):
// that opening is the computer's to answer.
async function code_known(cache, code) {
  if (code === null) return true
  const known = await cached(cache, app_code)
  return known !== undefined && (await known.text()) === code
}

// Writes to one cache take turns. A refusal detaches that cache at once, even if a file
// is still on its way. Only an opening after the refusal can keep a page again.
let keeping = Promise.resolve()
let answer_started = 0
let answer_last = 0

function page_keep(answer, started) {
  if (page_refused(answer.status)) {
    if (started < answer_last) return
    answer_last = started
    turned_away = true
    keeping = Promise.allSettled([caches.delete(app_name), caches.delete(kept_name)])
      .then(() => tell({ board_page: 'refused' }, started))
  } else {
    if (!answer.ok || answer.redirected) return
    keeping = keeping.then(() => page_kept(answer, started))
  }
  keeping = keeping.catch(() => undefined)
  return keeping
}

async function page_kept(answer, started) {
  const html = await answer.text()
  const files = files_named(html)
  if (files === null || started < answer_last) return

  const cache = await caches.open(app_name)
  const before = await cache.match(app_page)
  const old = before === undefined ? null : await before.text()
  const headers = page_headers(answer.headers)
  if (old !== html) {
    for (const path of files) {
      if (await cache.match(path)) continue
      const file = await fetch(path)
      if (!file.ok || started < answer_last) return
      await cache.put(path, file)
    }
  }

  if (old !== html || !page_headers_same(before.headers, headers)) {
    await cache.put(app_page, new Response(html, { headers }))
  }
  if (started < answer_last) return
  answer_last = started
  turned_away = false
  // A change of headers alone leaves both builds' files in use.
  if (old === html) return cache

  // A page of the build before may still be open, and ask for the rest of its files.
  const wanted = new Set([app_page, app_code, ...files, ...(files_named(old || '') || [])])
  for (const request of await cache.keys()) {
    if (!wanted.has(new URL(request.url).pathname)) await cache.delete(request)
  }
  if (old !== null) await tell({ board_page: 'newer' }, started)
  return cache
}

// The files the build's page names (vite.config.ts), or null for a page that is not the app's.
function files_named(html) {
  if (!html.includes('data-board-native="true"')) return null
  const named = /<meta name="yink-files" content="([^"]*)"/.exec(html)
  const files = named === null ? [] : named[1].split(' ')
  const ours = files.every((path) => /^\/assets\/[A-Za-z0-9._-]+$/.test(path))
  return files.length > 0 && files.length <= app_files_max && ours ? files : null
}

// Which page this is: its build, by the files it names, and the computer's data it writes to.
// src/client/kept_page.ts makes the same of the page it runs in.
function page_mark(html) {
  const generation = /<html[^>]* data-board-generation="([^"]*)"/.exec(html)
  return (generation ? generation[1] : '') + '|' + (files_named(html) || []).join(' ')
}

async function tell(message, started) {
  const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  if (started !== answer_last) return
  for (const page of open) page.postMessage(message)
}

// A file's name holds its digest, so a kept one is never stale.
async function file_first(event, url) {
  const cache = await cache_for(app_name)
  const kept = await cached(cache, url.pathname)
  return kept && !turned_away ? kept : fetch(event.request)
}

async function kept_or_asked(event) {
  const request = event.request
  const ranged = request.headers.has('range')
  const cache = ranged ? null : await cache_for(kept_name)
  const kept = await cached(cache, request.url)

  if (kept && !turned_away) return kept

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
