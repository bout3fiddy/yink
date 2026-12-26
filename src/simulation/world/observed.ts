// For an author's comparison only. Match replies by request order within a route, not by the
// order they got back. A changed order of requests is still a possible cause of a difference.
// Keep a little JSON in the worker to name the first changed field. Never print its values.

import type { Sent } from '../outside/network'
import { screens_of } from '../screen/screens'
import type { World } from './world'

const sample_max = 64 * 1024
const samples_max = 2 * 1024 * 1024
type Reply = { step: number; order: number; status: number; hash: string; sample?: string }
type Pending = {
  route: string
  at: number
  hash: Bun.CryptoHasher
  chunks: Uint8Array[]
  size: number
}
type Field = Record<string, unknown>

const kind = (value: unknown) =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value

// Describe the path through a result. Collapse long keys, generated IDs and array offsets.
function changed(a: unknown, b: unknown, depth = 0): string {
  if (
    depth < 8 &&
    a &&
    b &&
    typeof a === 'object' &&
    typeof b === 'object' &&
    kind(a) === kind(b)
  ) {
    const [left, right] = [a as Field, b as Field]
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (Bun.deepEquals(left[key], right[key])) continue
      const field = /^[a-z_]{1,32}$/i.test(key) ? `.${key}` : '[…]'
      return field + changed(left[key], right[key], depth + 1)
    }
  }
  return kind(a) === kind(b) ? ' changed' : ` changed from ${kind(a)} to ${kind(b)}`
}

function difference(a: Reply | undefined, b: Reply | undefined): string | null {
  if (!a || !b) return a ? 'no longer completed' : b ? 'now completed' : null
  if (a.status !== b.status) return `changed from HTTP ${a.status} to ${b.status}`
  if (a.hash === b.hash) return null
  if (a.sample !== undefined && b.sample !== undefined) {
    try {
      const [left, right] = [JSON.parse(a.sample), JSON.parse(b.sample)]
      if (Bun.deepEquals(left, right)) return null
      return 'body' + changed(left, right)
    } catch { /* A response need not be JSON. */ }
  }
  return 'body changed'
}

export class Observed {
  private readonly replies = new Map<string, (Reply | undefined)[]>()
  private readonly pending = new WeakMap<Sent, Pending>()
  private completed = 0
  private left = samples_max
  readonly pages: bigint[][] = []
  readonly files = new Map<string, bigint>()

  begin(about: Sent): void {
    const { pathname, protocol } = new URL(about.url)
    if (!pathname.startsWith('/api/') || !['https:', 'http:'].includes(protocol)) return
    const route = `${about.method} ${pathname}`
    const all = this.replies.get(route) ?? []
    this.replies.set(route, all)
    const at = all.push(undefined) - 1
    this.pending.set(about, {
      route,
      at,
      chunks: [],
      size: 0,
      hash: new Bun.CryptoHasher('sha256'),
    })
  }

  add(about: Sent, bytes: Uint8Array): void {
    const one = this.pending.get(about)
    if (!one || bytes.length === 0) return
    one.hash.update(bytes)
    one.size += bytes.length
    if (one.size <= sample_max && bytes.length <= this.left) {
      one.chunks.push(Uint8Array.from(bytes))
      this.left -= bytes.length
    } else one.chunks.length = 0
  }

  end(about: Sent, step: number): void {
    const one = this.pending.get(about)
    if (!one || about.status === null) return
    this.pending.delete(about)
    const bytes = Buffer.concat(one.chunks)
    this.replies.get(one.route)![one.at] = {
      step, order: ++this.completed, status: about.status, hash: one.hash.digest('hex'),
      ...(bytes.length === one.size && bytes.length > 0 && { sample: bytes.toString('utf8') }),
    }
  }

  private first_reply(now: Observed): string | null {
    let first: { step: number; order: number; words: string } | undefined
    for (const route of new Set([...this.replies.keys(), ...now.replies.keys()])) {
      const [left, right] = [this.replies.get(route) ?? [], now.replies.get(route) ?? []]
      for (let at = 0; at < Math.max(left.length, right.length); at++) {
        const [a, b] = [left[at], right[at]]
        // Locate it in the checkout. Only a missing reply needs the base's time instead.
        const when = b ?? a
        if (!when) continue
        const { step, order } = when
        if (first && (step > first.step || (step === first.step && order >= first.order))) continue
        const what = difference(a, b)
        if (what === null) continue
        const where = b ? 'step' : 'base step'
        first = { step, order, words: `${where} ${step}, ${route} reply ${at + 1} ${what}` }
      }
    }
    return first?.words ?? null
  }

  changes(now: Observed): string[] {
    const reply = this.first_reply(now)
    const lines = reply ? [reply] : []
    for (let i = 0; i < Math.max(this.pages.length, now.pages.length); i++) {
      if (Bun.deepEquals(this.pages[i], now.pages[i])) continue
      lines.push(`page snapshot changed before step ${i + 1}`)
      break
    }
    for (const file of new Set([...this.files.keys(), ...now.files.keys()])) {
      if (this.files.get(file) === now.files.get(file)) continue
      const how = this.files.has(file) ? now.files.has(file) ? 'changed' : 'removed' : 'added'
      lines.push(`file ${file.split('/').at(-1)} ${how} at the end`)
      break
    }
    return lines
  }
}

export function observe(world: World): () => Observed {
  const seen = new Observed()
  const { network, on_step } = world
  const { on_request, on_sent, on_sent_end } = network
  network.on_request = (from, request, about) => {
    seen.begin(about)
    on_request?.(from, request, about)
  }
  network.on_sent = (to, about, bytes) => {
    if (typeof bytes !== 'string') seen.add(about, bytes)
    on_sent?.(to, about, bytes)
  }
  network.on_sent_end = (about) => {
    seen.end(about, world.step)
    on_sent_end?.(about)
  }
  world.on_step = () => {
    on_step?.()
    const pages = []
    for (const { program, window } of screens_of(world).pages) {
      if (!program.gone)
        pages.push(Bun.hash((window.document as unknown as Document).body.innerHTML))
    }
    seen.pages.push(pages)
  }
  return () => {
    for (const { file, node } of world.mac.files.all()) {
      if (node.kind === 'file') seen.files.set(file, Bun.hash(node.bytes()))
    }
    return seen
  }
}
