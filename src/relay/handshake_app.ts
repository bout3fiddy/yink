import {
  app_bytes_max,
  app_id,
  app_id_pattern,
  app_pack_decode,
  app_type,
  page_native,
  type App,
} from '../shared/app_pack'
import { assert } from '../shared/assert'
import { license_bind, license_ours } from '../shared/canvas_license_key'
import { generation_valid } from '../shared/generation'
import { kept_forget_script } from '../server/http_gate'
import type { MacState } from './handshake_core'

export type AppStore = {
  get(key: string, options: { type: 'arrayBuffer'; cacheTtl: number }): Promise<ArrayBuffer | null>
  put(key: string, value: ArrayBuffer, options: { expirationTtl: number }): Promise<void>
}

export type AppEnv = {
  readonly APPS: AppStore
  readonly APP_RELEASES: string
}

export type Pack = ReadonlyMap<string, Uint8Array>

export const handshake_headers: Readonly<Record<string, string>> = {
  'strict-transport-security': 'max-age=31536000',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
}

const kept_seconds = 90 * 24 * 3600
const missing_ms = 60_000
const held_max = 3
const loads_max = 2
const missing_max = 256
const fetches_max = 20
const fetch_window_ms = 60_000

type Held =
  | { phase: 'loading'; done: Promise<Pack | null> }
  | { phase: 'cached'; pack: Pack }

export type Builds = {
  readonly held: Map<string, Held>
  readonly missing: Map<string, number>
  readonly counts: { loading: number; fetches: number[] }
  readonly in_flight: Set<{ id: string; superseded: boolean }>
}

export function app_builds(): Builds {
  return {
    held: new Map(),
    missing: new Map(),
    counts: { loading: 0, fetches: [] },
    in_flight: new Set(),
  }
}

const shared_builds = app_builds()

export class Busy extends Error {}

export function app_pack(
  env: AppEnv,
  id: string,
  elapsed_ms: number,
  builds: Builds = shared_builds,
  wall_ms: number = elapsed_ms,
): Promise<Pack | null> {
  assert(app_id_pattern.test(id), 'a build is named by its digest')
  const { held, missing, counts, in_flight } = builds
  const found = held.get(id)
  if (found !== undefined) {
    held.delete(id)
    held.set(id, found)
    return found.phase === 'loading' ? found.done : Promise.resolve(found.pack)
  }
  if ((missing.get(id) ?? 0) > elapsed_ms) return Promise.resolve(null)
  if (counts.loading >= loads_max) return Promise.reject(new Busy('busy'))

  counts.loading += 1
  const load = { id, superseded: false }
  in_flight.add(load)
  const loaded = pack_load(env, id, wall_ms, builds).finally(() => (counts.loading -= 1))
  const entry = loaded.then(
    (pack) => {
      in_flight.delete(load)
      if (pack === null) {
        if (held.get(id) === loading) held.delete(id)
        if (!load.superseded) {
          missing.delete(id)
          missing.set(id, elapsed_ms + missing_ms)
          while (missing.size > missing_max) missing.delete(missing.keys().next().value!)
        }
      } else {
        missing.delete(id)
        for (const other of in_flight) if (other.id === id) other.superseded = true
        if (held.get(id) === loading) held.set(id, { phase: 'cached', pack })
      }
      return pack
    },
    (error) => {
      in_flight.delete(load)
      throw error
    },
  )
  const loading: Held = { phase: 'loading', done: entry }
  entry.catch(() => held.get(id) === loading && held.delete(id))
  held.set(id, loading)
  while (held.size > held_max) held.delete(held.keys().next().value!)
  const bounded = held.size <= held_max && missing.size <= missing_max
  assert(bounded, 'a handshake server holds a bounded amount')
  assert(counts.loading <= loads_max, 'a handshake server loads few builds at once')
  return entry
}

async function pack_load(
  env: AppEnv,
  id: string,
  wall_ms: number,
  builds: Builds,
): Promise<Pack | null> {
  const key = `app:${id}`
  const kept = await env.APPS.get(key, { type: 'arrayBuffer', cacheTtl: 60 })
  const known = kept === null ? null : app_pack_decode(new Uint8Array(kept))
  if (known !== null && (await app_id(known)) === id) return pack_map(known)

  const { counts } = builds
  const recent = counts.fetches.filter((at) => at > wall_ms - fetch_window_ms)
  if (recent.length >= fetches_max) {
    counts.fetches = recent
    throw new Busy('the releases were asked enough this minute')
  }
  recent.push(wall_ms)
  counts.fetches = recent

  assert(/^https?:\/\/[^/]+\/(.*\/)?$/.test(env.APP_RELEASES), 'packs are published at an address')
  const answer = await fetch(`${env.APP_RELEASES}app-${id}.pack`, { redirect: 'follow' })
  if (answer.status === 404) return null
  if (!answer.ok) throw new Error(`the packs answered ${answer.status}`)

  const bytes = await body_bounded(answer, app_bytes_max)
  const files = bytes === null ? null : app_pack_decode(bytes)
  if (files === null || (await app_id(files)) !== id) return null

  const keep = env.APPS.put(key, bytes!.buffer as ArrayBuffer, { expirationTtl: kept_seconds })
  keep.catch(() => undefined)
  return pack_map(files)
}

function pack_map(files: readonly { path: string; bytes: Uint8Array }[]): Pack {
  return new Map(files.map((f) => [f.path, f.bytes]))
}

async function body_bounded(answer: Response, max: number): Promise<Uint8Array | null> {
  const said = Number(answer.headers.get('content-length') ?? 0)
  if (said > max || answer.body === null) return null
  const reader = answer.body.getReader()
  const parts: Uint8Array[] = []
  let length = 0
  for (;;) {
    const read = await reader.read()
    if (read.done) break
    length += read.value.length
    if (length > max) {
      await reader.cancel()
      return null
    }
    parts.push(read.value)
  }
  const bytes = new Uint8Array(length)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  assert(at === length && length <= max, 'a body read whole and bounded')
  return bytes
}

export function app_page(pack: Pack, app: App, cookie: string | null, head: boolean): Response {
  const index = pack.get('/index.html')
  if (index === undefined) return handshake_text(503, 'This build of Yink has no page.')
  const html = page_native(new TextDecoder().decode(index), app.generation)
  const page = license_bind(html, license_ours)
  const headers = new Headers({
    ...handshake_headers,
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  })
  if (cookie !== null) headers.append('set-cookie', cookie)
  return new Response(head ? null : page, { headers })
}

export function app_file(pack: Pack, path: string, head: boolean): Response {
  const bytes = pack.get(path)
  if (bytes === undefined || path === '/index.html') return handshake_text(404, 'Nothing here.')
  const cache = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
  const headers = { ...handshake_headers, 'content-type': app_type(path), 'cache-control': cache }
  return new Response(head ? null : (bytes as Uint8Array<ArrayBuffer>), { headers })
}

export function pair_first(): Response {
  assert(!kept_forget_script.includes('</script'), 'the script cannot end its own element')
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
<body><main><h1>Pair this device first</h1><p>On your computer, open the board and press
<b>Open on a phone or tablet</b>. Then scan the code with this device.</p></main>
<script>${kept_forget_script}</script></body></html>
`
  const headers = {
    ...handshake_headers,
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy':
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
  }
  return new Response(html, { status: 403, headers })
}

export const build_unknown =
  'This computer runs a build of Yink that was never published, so its handshake ' +
  'server cannot show it. Install a release on it, or publish the build first.'

export function handshake_text(status: number, words: string): Response {
  assert(status >= 400 && status <= 599, 'the handshake server speaks for itself only to refuse')
  const headers = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
  return new Response(`${words}\n`, { status, headers: { ...handshake_headers, ...headers } })
}

function app_valid(a: unknown): a is App {
  return (
    typeof a === 'object' &&
    a !== null &&
    typeof (a as App).id === 'string' &&
    app_id_pattern.test((a as App).id) &&
    ((a as App).generation === null || generation_valid((a as App).generation)) &&
    ((a as App).direct === undefined || typeof (a as App).direct === 'boolean')
  )
}

export function app_said(kept: unknown[]): App | null {
  const apps = kept.filter(app_valid)
  return new Set(apps.map((a) => JSON.stringify(a))).size === 1 ? apps[0]! : null
}

export function direct_said(kept: unknown[]): boolean {
  return kept.some((item) => {
    if (typeof item !== 'object' || item === null) return false
    const app = 'app' in item ? (item as { app?: unknown }).app : item
    return app_valid(app) && app.direct === true
  })
}

export function mac_state_said(kept: unknown[]): MacState | null {
  if (kept.length === 0) return null
  const states: MacState[] = []
  for (const item of kept) {
    if (typeof item !== 'object' || item === null) return null
    const { app, epoch } = item as { app?: unknown; epoch?: unknown }
    if (typeof epoch !== 'number' || !Number.isInteger(epoch) || epoch < 0 || epoch > 0xffff) {
      return null
    }
    if (app !== null && !app_valid(app)) return null
    states.push({ app, epoch })
  }
  return { app: app_said(states.map((s) => s.app)), epoch: Math.max(...states.map((s) => s.epoch)) }
}
