import { preview_size_bytes_max } from '../shared/constants'
import { time_real, type Time, type TimerHandle } from '../shared/time'

const boards_max = 2
const retention_ms = 120_000
type Picture = { hash: string; png: Blob }
type Entry = Picture & { timer: TimerHandle; expires_ms: number }

export class StagePreviewCache {
  private readonly recent = new Map<string, Entry>()

  constructor(private readonly time: Time) {}

  candidate(session: string): Picture | undefined {
    const entry = this.recent.get(session)

    if (entry && this.time.elapsed_ms() >= entry.expires_ms) this.forget(session)
    else return entry
  }

  forget(session: string) {
    const entry = this.recent.get(session)

    if (!entry) return

    this.time.timeout_clear(entry.timer)
    this.recent.delete(session)
  }

  remember(session: string, hash: string, png: Blob) {
    this.forget(session)

    if (png.size === 0 || png.size > preview_size_bytes_max) return

    if (this.recent.size === boards_max) this.forget(this.recent.keys().next().value!)

    const timer = this.time.timeout_set(() => {
      if (this.recent.get(session)?.timer === timer) this.forget(session)
    }, retention_ms)
    const expires_ms = this.time.elapsed_ms() + retention_ms
    this.recent.set(session, { hash, png, timer, expires_ms })
  }

  clear() {
    for (const session of this.recent.keys()) this.forget(session)
  }
}

export const preview_cache = new StagePreviewCache(time_real)

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => preview_cache.clear())
