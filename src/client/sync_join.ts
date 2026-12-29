// The sync library gives us the schema and the address before it makes its socket,
// but assigns a request id only after it opens. Match the first reply to that id.
// Each store has a random storeId. Only the exact first address of that store wins.
import { join_chars_max, join_header, join_id } from '../shared/sync_join'
import { Resume, type SavedOpenings } from './sync_resume'
import type { Header } from '../shared/relay_frames'

const waiting = new Map<string, SyncJoin>()
const taken = new WeakMap<URL, SyncJoin>()
type Message = Record<string, unknown>
type State = 'waiting' | 'offered' | 'carried' | 'plain' | { id: string }

export function join_take(url: URL, saved?: SavedOpenings): Header | null {
  const visit = waiting.get(url.href)
  const offer = visit?.take() ?? null
  if (offer && visit) {
    taken.set(url, visit)
    if (saved) visit.remember(url, saved)
  }
  return offer
}

export function join_delivered(url: URL): void {
  const visit = taken.get(url)
  if (!visit) return
  taken.delete(url)
  visit.delivered()
}

export function join_missed(url: URL): void {
  const visit = taken.get(url)
  if (!visit) return
  taken.delete(url)
  visit.missed()
}

export class SyncJoin {
  private state: State = 'waiting'
  private readonly href: string
  resume: Resume | undefined

  constructor(
    url: URL, private readonly schema: object, private readonly version: number,
    readonly pushStoreId?: string,
  ) {
    this.href = url.href
    if (waiting.size < 64) waiting.set(this.href, this)
  }

  remember(url: URL, saved: SavedOpenings): void {
    const session = url.searchParams.get('session')
    if (!session) return
    this.resume = new Resume(saved, session)
    url.searchParams.set('resume', this.resume.token)
  }

  take(): Header | null {
    if (this.state !== 'waiting') return null
    this.stop()
    const body = JSON.stringify({
      type: 'connect', connectRequestId: join_id, schema: this.schema,
      protocolVersion: this.version, lastServerClock: -1, storeId: this.pushStoreId,
    })
    if (body.length > join_chars_max || !/^[ -~]+$/.test(body)) return null
    this.state = 'offered'
    return [join_header, body]
  }

  stop(): void {
    if (waiting.get(this.href) === this) waiting.delete(this.href)
    this.state = 'plain'
  }

  delivered(): void {
    if (this.state === 'offered') this.state = 'carried'
  }

  missed(): void {
    if (this.state === 'offered') this.stop()
  }

  send(request: Message): 'send' | 'sent' | 'restart' {
    if (request.type !== 'connect') return 'send'
    const offered = this.state === 'offered' || this.state === 'carried'
    this.stop()
    if (!offered) return 'send'
    if (request.lastServerClock !== -1 || request.protocolVersion !== this.version ||
        typeof request.connectRequestId !== 'string' ||
        JSON.stringify(request.schema) !== JSON.stringify(this.schema)) return 'restart'
    this.state = { id: request.connectRequestId }
    return 'sent'
  }

  read(message: Message): Message {
    if (message.type !== 'connect' || typeof this.state === 'string') return message
    const { id } = this.state
    this.stop()
    if (message.connectRequestId !== join_id) return message
    return { ...message, connectRequestId: id }
  }
}
