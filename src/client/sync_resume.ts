import { join_id } from '../shared/sync_join'

// Per paired connection, in memory only. Store the immutable messages the Mac sent.
// Local edits never enter the copy, and a return always requires a new admission.
const saved_max = 2
const chars_max = 2 * 1024 * 1024
const parts_max = 1024
type Snapshot = { readonly token: string; readonly frames: readonly string[] }
type Message = Record<string, unknown>
type Capture = { token: string; frames: string[]; parts: number; chars: number }

export class SavedOpenings {
  private entries = new Map<string, Snapshot>()
  private closed = false

  get(key: string) {
    return this.entries.get(key)
  }

  put(key: string, value: Snapshot) {
    if (this.closed) return
    this.entries.delete(key)
    this.entries.set(key, value)
    if (this.entries.size > saved_max) this.entries.delete(this.entries.keys().next().value!)
  }

  clear() {
    this.closed = true
    this.entries.clear()
  }
}

export class Resume {
  private capture: Capture | null = null
  readonly token: string

  constructor(private readonly saved: SavedOpenings, private readonly key: string) {
    this.token = saved.get(key)?.token ?? 'new'
  }

  receive(message: Message, tell: (one: Message) => void): boolean {
    if (message.type === 'connect') {
      this.capture = null
      if (message.connectRequestId !== join_id) {
        if ('resumed' in message) return false
        tell(message)
        return true
      }
      if (message.resumed !== undefined) {
        const kept = this.saved.get(this.key)
        if (!kept || message.resumed !== this.token || kept.token !== this.token) return false
        for (const frame of kept.frames) tell(JSON.parse(frame))
        return true
      }
      const { remember, ...opening } = message
      const parts = opening.parts ?? 0
      if (typeof remember === 'string' && /^[a-f0-9]{64}$/.test(remember) &&
          opening.hydrationType === 'wipe_all' && typeof parts === 'number' &&
          Number.isInteger(parts) && parts >= 0 && parts <= parts_max) {
        this.capture = { token: remember, parts, frames: [], chars: 0 }
        this.keep(opening)
      }
      tell(opening)
      return true
    }
    const copy = this.capture
    if (copy && copy.frames.length <= copy.parts) {
      const data = message.data as Message | null
      if (message.type === 'custom' && data?.part === copy.frames.length - 1) this.keep(message)
      else this.capture = null
    }
    tell(message)
    return true
  }

  private keep(message: Message) {
    const copy = this.capture!
    const text = JSON.stringify(message)
    copy.chars += text.length
    if (copy.chars > chars_max) this.capture = null
    else copy.frames.push(text)
  }

  confirm(): void {
    const copy = this.capture
    this.capture = null
    if (copy && copy.frames.length === copy.parts + 1) this.saved.put(this.key, copy)
  }
}
