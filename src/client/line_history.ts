// What the page tells its Mac of each line it opens: how long each step took, and the meetings
// before it that failed. Those wait in a small outbox, shared across reloads: a page that had no
// line can only tell the Mac later. Use the actual open channel, never a request through the
// handshake.
import { generation_headers } from '../shared/generation'
import { page_generation, reply_unused } from './page_generation'
import { attempt_read, history_max, type Arrival, type Attempt } from '../shared/line_history'
import { telemetry_path, type TelemetryDevice } from '../shared/telemetry'
import type { Met } from './direct_meet'
import type { PageLine } from './direct_line'

const key = 'yink.direct.failures'
type StorageOf = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export class LineHistory {
  private memory: Attempt[] = []
  private sending = false
  private local = true
  private active = new Set<Attempt>()
  private came: Arrival = 'load'

  constructor(
    private readonly dev: TelemetryDevice,
    private readonly now: () => number,
    private readonly store: () => StorageOf,
    private came_at = now(),
  ) {
    this.save(this.read())
  }

  private read(): Attempt[] {
    let source: unknown = this.memory
    try {
      if (this.local) {
        const text = this.store().getItem(key)
        source = text === null ? [] : JSON.parse(text)
      }
    } catch { /* Storage may be unavailable. */ }
    if (!Array.isArray(source)) return []
    const now = this.now()
    return source.slice(-history_max).map((a) => attempt_read(a, now)).filter((a) => a !== null)
  }

  private save(records: Attempt[]): void {
    this.memory = records.slice(-history_max)
    try {
      if (this.memory.length) this.store().setItem(key, JSON.stringify(this.memory))
      else this.store().removeItem(key)
      this.local = true
    } catch {
      this.local = false
    }
  }

  // The page is in sight again.
  shown(): void {
    this.came = 'sight'
    this.came_at = this.now()
  }

  begin(): Attempt {
    const start = this.now()
    const a: Attempt = {
      start, ms: 0, dev: this.dev, stage: 'offer', why: 'interrupted',
      status: 0, meeting: '', sent: null, got: null, heard: null,
      steps: {}, came: this.came, came_ms: Math.max(0, start - this.came_at),
    }
    if (this.active.size < history_max) this.active.add(a)
    return a
  }

  interrupted(): void {
    for (const a of this.active) this.failed(a)
    this.active.clear()
  }

  finish(a: Attempt, met: Met | null): void {
    const active = this.active.delete(a)
    if (met === null || (!active && !('line' in met))) return
    if ('line' in met) {
      const recovered = { ...a, ms: met.took_ms, stage: 'open', why: 'open' } as const
      void this.opened(met, recovered).catch(() => undefined)
    } else if ('why' in met || met.unmet !== 'off') {
      this.failed({ ...a, why: 'why' in met ? met.why : 'unmet' })
    }
  }

  private async opened(met: Extract<Met, { line: PageLine }>, up: Attempt): Promise<void> {
    const way = await met.way
    await this.deliver(met.line, window.location.origin, { ...up, ...way })
  }

  failed(a: Attempt): void {
    const now = this.now()
    const record = attempt_read({ ...a, ms: now - a.start }, now)
    if (record) this.save([...this.read(), record])
  }

  async deliver(line: Pick<PageLine, 'fetch'>, origin: string, recovered: Attempt): Promise<void> {
    if (this.sending) return
    const pending = this.read()
    this.sending = true
    try {
      const response = await line.fetch(new Request(origin + telemetry_path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...generation_headers(page_generation) },
        body: JSON.stringify({ failures: pending, recovered }), signal: AbortSignal.timeout(5000),
      }))
      // An older host may ignore a new kind of report. Remove only acknowledged records.
      reply_unused(response)
      if (!response.ok || response.headers.get('x-yink-history') !== 'kept') return
      const sent = new Set(pending.map((a) => JSON.stringify(a)))
      this.save(this.read().filter((a) => !sent.has(JSON.stringify(a))))
    } catch { /* The next open line can try again. */ }
    finally { this.sending = false }
  }
}
