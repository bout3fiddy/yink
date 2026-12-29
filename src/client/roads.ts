import { assert } from '../shared/assert'
import { device_kind } from '../shared/telemetry'
import { LineHistory } from './line_history'
import { line_meet_soon } from './direct_meet'
import { DirectRoad, given_up, type DirectState } from './direct_road'
import { elapsed_wall_safe_ms } from './direct_line'
import { page_holds } from './page_hold'

const media_wait_ms = 2000

let direct: DirectRoad | null = null
let media: Promise<void> = Promise.resolve()

function direct_noted(state: DirectState): void {
  const root = document.documentElement
  root.dataset.boardLine = state.at
  if (state.at === 'blocked') root.dataset.boardLineWhy = state.why
  else delete root.dataset.boardLineWhy
  window.dispatchEvent(new CustomEvent('board-line', { detail: state }))
  if (state.at === 'open') void media_mended()
}

const mended_kept = 'board-media-mended'
const mend_wait_ms = 1500
type Control = 'unregistered' | 'waiting' | 'ready' | 'uncontrolled' | 'repairing'
let control: Control = 'unregistered'

async function media_mended(): Promise<void> {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  if (workers === undefined || workers.controller !== null || control === 'repairing') return
  control = 'repairing'
  try {
    await workers.ready
    await new Promise<void>((done) => window.setTimeout(done, mend_wait_ms))
    if (workers.controller !== null || direct?.now.at !== 'open') return
    if (window.sessionStorage.getItem(mended_kept) !== null) return
    window.sessionStorage.setItem(mended_kept, '1')
    window.location.reload()
  } catch {
  } finally {
    control = workers.controller === null ? 'uncontrolled' : 'ready'
  }
}

export function roads_install(): void {
  if (direct !== null || window.location.protocol !== 'https:') return

  const plain = window.fetch.bind(window)
  const wait = (ms: number) => new Promise<void>((done) => window.setTimeout(done, ms))
  const timeout = (ms: number) => AbortSignal.timeout(ms)
  const wall_ms = () => Date.now()
  const now_ms = elapsed_wall_safe_ms
  const connect = (stun: readonly string[]) =>
    new RTCPeerConnection({ iceServers: [{ urls: [...stun] }] })
  const saw: { said: string | null } = { said: null }
  const dev = device_kind(navigator.userAgent, navigator.maxTouchPoints ?? 0)
  const loaded_at = Math.round(performance.timeOrigin)
  const history = new LineHistory(dev, wall_ms, () => window.localStorage, loaded_at)
  window.addEventListener('pagehide', () => history.interrupted())
  const line = new DirectRoad({
    fetch: plain,
    origin: window.location.origin,
    meet: (ended, gone) =>
      line_meet_soon({ fetch: plain, connect, now_ms: wall_ms, wait, timeout, saw, history },
        ended, gone),
    wait,
    now_ms,
    noted: direct_noted,
  })
  direct = line
  media = media_carried()
  document.documentElement.dataset.boardLine = 'idle'
  window.fetch = (async (input, init) => {
    if (typeof input === 'string' && input.startsWith('/api/')) await media
    return line.fetch(input, init)
  }) as typeof window.fetch
  window.WebSocket = sockets_by_road(window.WebSocket, line)

  const look = (event: Event) => {
    if (document.visibilityState !== 'visible') return
    if (event.type === 'visibilitychange') history.shown()
    line.look(event.type === 'online')
  }
  document.addEventListener('visibilitychange', look)
  window.addEventListener('online', look)
  window.addEventListener('pageshow', look)
}

function sockets_by_road(native: typeof WebSocket, line: DirectRoad): typeof WebSocket {
  assert(typeof native === 'function', 'the browser makes live connections')
  return new Proxy(native, {
    construct(target, args: [string | URL, (string | string[])?]) {
      const href = String(args[0])
      const made = line.live(href, args[1])
      return made ?? new target(href, args[1])
    },
  })
}

export function road_turned(tell: () => void): () => void {
  if (direct === null) return () => undefined
  return direct.on_turn(tell)
}

export async function road_socket(href: string): Promise<string> {
  if (direct === null) return href
  await media
  return direct.socket(href)
}

type MediaAsked = { readonly path: string; readonly headers: [string, string][] }

function media_carried(): Promise<void> {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined

  if (workers === undefined) return Promise.resolve()

  workers.addEventListener('message', (event) => {
    const asked = (event.data as { board_media?: MediaAsked } | null)?.board_media
    const port = event.ports[0]
    if (asked === undefined || port === undefined || event.source === null) return
    void media_answer(asked, port)
  })
  void workers.register('/sw.js', { scope: '/' }).catch(() => undefined)

  if (workers.controller !== null) {
    control = 'ready'
    return Promise.resolve()
  }

  control = 'waiting'
  return new Promise((done) => {
    const deadline = window.setTimeout(() => {
      if (control === 'waiting') control = 'uncontrolled'
      done()
    }, media_wait_ms)
    workers.addEventListener('controllerchange', () => {
      window.clearTimeout(deadline)
      control = workers.controller === null ? 'uncontrolled' : 'ready'
      done()
    }, { once: true })
  })
}

async function media_answer(asked: MediaAsked, port: MessagePort): Promise<void> {
  const gone = new AbortController()
  type Transfer = { phase: 'reading' | 'ended' } | { phase: 'waiting'; resume: () => void }
  let transfer: Transfer = { phase: 'reading' }
  let wanted = 0
  port.onmessage = (event) => {
    if (transfer.phase === 'ended') return
    const said = event.data as { more?: boolean; stop?: boolean }
    if (said.stop) gone.abort()
    else if (said.more) wanted += 1
    else return
    if (transfer.phase === 'waiting') {
      const { resume } = transfer
      transfer = { phase: 'reading' }
      resume()
    }
  }
  const turn = () =>
    new Promise<void>((resume) => {
      transfer = { phase: 'waiting', resume }
    })

  try {
    if (typeof asked.path !== 'string' || !asked.path.startsWith('/api/')) throw new Error('path')
    if (direct?.now.at === 'off') return port.postMessage({ pass: true })
    const asked_headers = new Headers(asked.headers)
    asked_headers.set('x-board-sw', '1')
    const answer = await window.fetch(asked.path, { headers: asked_headers, signal: gone.signal })
    if (gone.signal.aborted) return void answer.body?.cancel().catch(() => undefined)
    const headers: [string, string][] = []
    answer.headers.forEach((value, name) => headers.push([name, value]))
    port.postMessage({ head: { status: answer.status, headers } })
    const reader = answer.body?.getReader()
    if (reader === undefined) return port.postMessage({ end: true })

    for (;;) {
      while (wanted === 0 && !gone.signal.aborted) await turn()
      if (gone.signal.aborted) return void reader.cancel().catch(() => undefined)
      const read = await reader.read()
      if (gone.signal.aborted) return void reader.cancel().catch(() => undefined)
      if (read.done) break
      wanted -= 1
      const piece = read.value.slice().buffer
      port.postMessage({ piece }, [piece])
    }

    port.postMessage({ end: true })
  } catch {
    if (!gone.signal.aborted) port.postMessage({ fail: true })
  } finally {
    transfer = { phase: 'ended' }
    port.onmessage = null
  }
}

export type Sent = { readonly status: number; readonly body: unknown }

export function road_send(
  path: string,
  headers: Record<string, string>,
  body: Blob,
  progress: (part: number) => void,
  road = direct,
): { done: Promise<Sent>; abort: () => void } {
  assert(path.startsWith('/api/'), 'only the board is sent to')

  if (road === null || road.now.at === 'off') {
    const sent = sent_plainly(path, headers, body, progress)
    const release = page_holds(() => true)
    return { done: sent.done.finally(release), abort: () => { release(); sent.abort() } }
  }

  const gone = new AbortController()
  let plainly: { abort: () => void } | null = null
  const told = (bytes: number) => progress(body.size === 0 ? 1 : bytes / body.size)
  const init = { method: 'POST', headers, body, signal: gone.signal }
  const ready = given_up(road.ready(), gone.signal)
  const done = ready.then(async (line): Promise<Sent> => {
    if (gone.signal.aborted) throw new DOMException('The request was given up.', 'AbortError')
    if (line === 'blocked') throw new TypeError('This network does not reach your computer.')
    if (line === 'handshake') {
      const sent = sent_plainly(path, headers, body, progress)
      plainly = sent
      return sent.done
    }
    const answer = await road.fetch(path, init, told)
    return { status: answer.status, body: (await answer.json().catch(() => null)) as unknown }
  })
  const abort = () => {
    gone.abort()
    plainly?.abort()
  }
  const release = page_holds(() => true)
  return { done: done.finally(release), abort }
}

function sent_plainly(
  url: string,
  headers: Record<string, string>,
  body: Blob,
  progress: (part: number) => void,
): { done: Promise<Sent>; abort: () => void } {
  const request = new XMLHttpRequest()
  const done = new Promise<Sent>((resolve, reject) => {
    request.open('POST', url)
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value)
    request.responseType = 'json'
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) progress(event.loaded / event.total)
    }
    request.onload = () => resolve({ status: request.status, body: request.response as unknown })
    request.onerror = request.onabort = () => reject(new TypeError('The body was not sent.'))
    request.send(body)
  })
  return { done, abort: () => request.abort() }
}
