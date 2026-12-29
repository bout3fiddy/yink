import type { TLPersistentClientSocket } from '@tldraw/sync-core'
import type { SyncJoin } from './sync_join'
import { assert } from '../shared/assert'

type OpenDiff = Readonly<Record<string, unknown>>
type Message = { readonly type?: unknown } & Record<string, unknown>
type Socket = TLPersistentClientSocket<object, object>
type Listener = (message: object) => void

export type Later = (run: () => void) => () => void

export const clock_unreached = Number.MAX_SAFE_INTEGER

const presence_prefix = 'instance_presence:'

export const turns_before_rest = 4

const looks_max = 600

export function message_aside(message: Message): boolean {
  if (message.type === 'pong') return true

  const items = message.type === 'data' ? message.data : [message]

  if (!Array.isArray(items)) return false

  return items.every((item: Message) => {
    if (item.type === 'push_result') return item.action === 'commit' || item.action === 'discard'

    if (item.type !== 'patch' || item.diff === null || typeof item.diff !== 'object') return false

    return Object.keys(item.diff).every((id) => id.startsWith(presence_prefix))
  })
}

export class StagedSocket implements Socket {
  private readonly listeners = new Set<Listener>()
  private rest: readonly OpenDiff[] = []
  private due = 0
  private clock = 0

  front: string | null = null
  private phase: 'whole' | 'prefetch' | 'hurry' | 'applying' | 'abandoned' = 'whole'
  private expected = 0

  private get partial(): boolean {
    return this.phase !== 'whole'
  }

  private last = ''
  private has: ((id: string) => boolean) | null = null
  private visit = 0
  private call_off = () => {}
  private looks = 0
  private waited = 0
  private readonly stop: () => void

  constructor(
    private readonly inner: Socket,
    private readonly later: Later,
    private readonly whole: { set(value: boolean): void },
    private readonly join?: SyncJoin,
  ) {
    assert(typeof later === 'function', 'batches are paced by the page')
    const receive = (msg: Message) => this.receive(msg)
    const unheard = inner.onReceiveMessage((message) => {
      const resume = this.join?.resume
      if (!resume) return receive(message as Message)
      if (!resume.receive(message as Message, receive)) this.restart()
    })

    const unwatched = inner.onStatusChange((event) => {
      if (event.status === 'online') this.join?.missed()
      else this.cancel()
    })
    this.stop = () => {
      unheard()
      unwatched()
    }
    assert(typeof unheard === 'function', 'the connection can be let go')
  }

  get pushStoreId() {
    return this.join?.pushStoreId
  }

  get connectionStatus() {
    return this.inner.connectionStatus
  }

  watch(has: (id: string) => boolean): void {
    assert(typeof has === 'function', 'the store answers by id')
    this.has = has
    assert(this.has === has, 'the store is watched')
  }

  sendMessage(message: object): void {
    const asked = message as Message
    const partial = asked.type === 'connect' && this.partial
    assert(asked !== null && typeof asked === 'object', 'a message is an object')

    const sent = this.join?.send(asked)
    if (sent === 'sent') return
    if (sent === 'restart') return this.restart()
    if (partial) this.halt()

    this.inner.sendMessage(partial ? { ...asked, lastServerClock: clock_unreached } : message)
    assert(!partial || this.rest.length === 0, 'batches of a lost opening are let go')
  }

  onReceiveMessage = (listener: Listener) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  onStatusChange: Socket['onStatusChange'] = (listener) => this.inner.onStatusChange(listener)

  private cancel(): void {
    if (this.join) this.join.resume = undefined
    this.halt()
  }

  restart(): void {
    this.cancel()
    this.inner.restart()
  }

  close(): void {
    this.cancel()
    this.stop()
    this.inner.close()
  }

  finish(): void {
    assert(this.rest.length === 0 || this.partial, 'batches belong to a staged opening')
    if (this.phase !== 'prefetch' && this.phase !== 'hurry') return
    this.phase = this.due ? 'hurry' : 'applying'

    if (this.rest.length === 0) return

    this.last = Object.keys(this.rest.at(-1)!).at(-1) ?? this.last

    const data = this.rest.map((diff) => ({
      type: 'patch',
      diff,
      serverClock: this.clock,
    }))
    this.rest = []
    this.tell({ type: 'data', data })
    assert(this.rest.length === 0, 'nothing waits after finishing')
  }

  private tell(message: object): void {
    assert(message !== null && typeof message === 'object', 'a message is an object')

    const visit = this.visit
    try {
      for (const listener of [...this.listeners]) listener(message)
    } catch (error) {
      if (this.visit === visit) this.restart()
      throw error
    }

    assert(this.listeners.size >= 0, 'listeners may leave while being told')
  }

  private halt(): void {
    this.visit++
    this.join?.stop()
    this.call_off()
    this.call_off = () => {}
    this.rest = []
    this.due = 0
    if (this.partial) this.phase = 'abandoned'
    assert(this.rest.length === 0, 'nothing waits after a halt')
  }

  private receive(message: Message): void {
    assert(message !== null && typeof message === 'object', 'the board sends objects')

    if (message.type === 'connect') return this.open(this.join?.read(message) ?? message)

    if (this.batch_read(message)) return

    if (this.rest.length > 0 && !message_aside(message)) this.finish()

    this.clock_read(message)
    this.tell(message)
    assert(this.rest.length === 0 || message_aside(message), 'order is kept')
  }

  private clock_read(message: Message): void {
    const items = message.type === 'data' && Array.isArray(message.data) ? message.data : [message]
    assert(items.length >= 0, 'a message carries its items')

    for (const item of items as Message[]) {
      if (typeof item.serverClock === 'number') this.clock = Math.max(this.clock, item.serverClock)
    }

    assert(Number.isFinite(this.clock), 'the clock is a number')
  }

  private batch_read(message: Message): boolean {
    const data = message.type === 'custom' ? (message.data as Message | null) : null
    const diff = data !== null && typeof data === 'object' ? data.diff : null

    if (diff === null || typeof diff !== 'object' || typeof data?.part !== 'number') return false

    if (this.due === 0) return true

    if (data.part !== this.expected || Array.isArray(diff) || !Object.keys(diff).length) {
      this.halt()
      this.inner.restart()
      return true
    }
    this.expected++
    this.due -= 1
    this.rest = [...this.rest, diff as OpenDiff]
    this.looks = 0
    assert(this.partial, 'a batch that is due belongs to a staged opening')

    if (this.phase === 'hurry') this.finish()

    return true
  }

  private open(message: Message): void {
    this.halt()
    const visit = this.visit
    const { parts, front, ...opening } = message
    this.front = null
    const plain = message.hydrationType === 'wipe_all' && typeof message.serverClock === 'number'
    const staged = plain && Number.isInteger(parts) && (parts as number) > 0
    assert(message.type === 'connect', 'only an opening comes in parts')

    if (!staged) {
      this.tell(opening)
      if (plain && this.visit === visit) this.confirmed()
      return
    }

    this.front = typeof front === 'string' ? front : null
    this.whole.set(false)
    this.phase = 'prefetch'
    this.expected = 0
    this.due = parts as number
    this.last = ''
    this.clock = message.serverClock as number
    this.waited = 0
    this.looks = 0
    this.tell(opening)
    this.schedule(visit)
  }

  private schedule(visit: number): void {
    if (this.visit === visit) this.call_off = this.later(() => this.step(visit))
  }

  private confirmed(): void {
    this.phase = 'whole'
    this.join?.resume?.confirm()
    this.whole.set(true)
    assert(this.rest.length === 0, 'a whole drawing has nothing waiting')
  }

  private step(visit: number): void {
    if (visit !== this.visit) return
    const [batch, ...rest] = this.rest
    const told = this.due === 0 && batch === undefined
    assert(this.partial, 'steps belong to a staged opening')

    if (batch !== undefined && this.waited < turns_before_rest) {
      this.waited += 1
    } else if (batch !== undefined && this.has === null) {
      this.looks += 1
    } else if (batch !== undefined) {
      this.rest = rest
      if (this.due === 0 && !rest.length) this.phase = 'applying'
      this.last = Object.keys(batch).at(-1) ?? this.last
      this.looks = 0
      this.tell({ type: 'data', data: [{ type: 'patch', diff: batch, serverClock: this.clock }] })
    } else if (told && this.phase === 'applying' && this.has?.(this.last) === true) {
      return this.confirmed()
    } else {
      this.looks += 1
    }

    if (this.looks > looks_max) {
      this.halt()
      return this.inner.restart()
    }

    this.schedule(visit)
  }
}
