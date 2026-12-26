// As much of Cloudflare as Yink's two Workers use: a program that answers what is asked of its
// names, objects that live once each, keep a little, and sleep with their connections open while
// nothing happens, and a store of values by key that others see a little later.

import { assert } from '../../shared/assert'
import type { Pack } from '../yink/pack'
import type { Computer } from './computer'
import type { ServerSocket } from './network'
import type { Program } from './program'

type Message = string | ArrayBuffer
// What Yink's object is to the runtime.
type RoomObject = {
  fetch(request: Request): Promise<Response>
  webSocketMessage(ws: End, message: Message): Promise<void>
  webSocketClose(ws: End, code: number, reason: string): Promise<void>
}
type Worker = { fetch(request: Request, env: unknown): Promise<Response> }

const sleeps_after_ms = 10_000
const seen_elsewhere_ms_max = 60_000

// Values by key. One just written is there at once for whoever wrote it, for others after a while.
export class Store {
  private readonly values = new Map<string, {
    value: string | ArrayBuffer; writer: string; ends_ms: number; seen_ms: number
  }>()

  constructor(private readonly computer: Computer) {}

  for(who: string) {
    const { clock, random } = this.computer
    const copy = (value: string | ArrayBuffer) => typeof value === 'string' ? value : value.slice(0)
    return {
      get: async (key: string) => {
        const kept = this.values.get(key)
        const now_ms = clock.elapsed_ms()
        if (kept === undefined || kept.ends_ms <= now_ms) return null
        return kept.writer !== who && kept.seen_ms > now_ms ? null : copy(kept.value)
      },
      put: async (
        key: string, value: string | ArrayBuffer, options?: { expirationTtl?: number },
      ) => {
        const now_ms = clock.elapsed_ms()
        const slow = random.chance(0.1) ? random.below(seen_elsewhere_ms_max) : random.below(300)
        this.values.set(key, {
          value: copy(value), writer: who, seen_ms: now_ms + slow,
          ends_ms: now_ms + (options?.expirationTtl ?? Infinity) * 1000,
        })
      },
    }
  }
}

// One end of a pair of live connections. What one end sends, the other hears.
class End {
  static readonly OPEN = 1
  readyState = 0
  other: End | null = null
  // The visitor this end speaks to, once its connection is there.
  visitor: ServerSocket | null = null
  room: Room | null = null
  tags: readonly string[] = []
  private kept: unknown = null
  private readonly waiting: (string | Uint8Array)[] = []

  serializeAttachment(value: unknown): void {
    this.kept = structuredClone(value)
  }

  deserializeAttachment(): unknown {
    return structuredClone(this.kept)
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    if (this.readyState !== 1) throw new TypeError("Can't call WebSocket send() after close().")
    const message = typeof data === 'string' ? data : new Uint8Array(data).slice()
    const visitor = this.other!.visitor
    if (visitor === null) this.waiting.push(message)
    else visitor.send(message)
  }

  close(code = 1000, reason = ''): void {
    if (code !== 1000 && (code < 1000 || code > 4999 || [1004, 1005, 1006, 1015].includes(code))) {
      throw new DOMException(`Invalid WebSocket close code: ${code}.`, 'InvalidAccessError')
    }
    if (this.readyState >= 2) return
    this.readyState = 2
    this.other!.visitor?.close(code, reason)
  }

  // The visitor's connection is there.
  joined(visitor: ServerSocket): void {
    this.visitor = visitor
    const inside = this.other!
    for (const message of inside.waiting.splice(0)) visitor.send(message)
    if (inside.readyState === 2) visitor.close(1011, '')
  }
}

// One object by its name. It is made when it is asked something, and forgotten while nothing goes
// on: what it keeps and its connections stay.
class Room {
  private object: RoomObject | null = null
  private ready: Promise<void> = Promise.resolve()
  private busy = 0
  private readonly kept = new Map<string, unknown>()
  private ends: End[] = []
  private answers: { request: string; response: string } | null = null
  private last_ms = 0

  constructor(private readonly edge: Edge) {}

  // Looked at when it is asked something, not on a clock of its own: nobody sees the difference.
  private woken(): RoomObject {
    const now_ms = this.edge.now_ms()
    if (this.busy === 0 && now_ms - this.last_ms >= sleeps_after_ms) this.object = null
    this.last_ms = now_ms
    this.object ??= this.edge.object_make({
      storage: {
        get: async (key: string) => structuredClone(this.kept.get(key)),
        put: async (key: string, value: unknown) => void this.kept.set(key, structuredClone(value)),
      },
      blockConcurrencyWhile: (run: () => Promise<unknown>) => {
        const done = run()
        this.ready = done.then(() => {})
        return done
      },
      acceptWebSocket: (end: End, tags: string[] = []) => {
        end.room = this
        end.tags = tags
        end.readyState = 1
        this.ends.push(end)
      },
      getWebSockets: (tag?: string) =>
        this.ends.filter((end) => tag === undefined || end.tags.includes(tag)),
      getTags: (end: End) => [...end.tags],
      setWebSocketAutoResponse: (pair: { request: string; response: string }) => {
        this.answers = pair
      },
    })
    return this.object
  }

  private async work<T>(run: (object: RoomObject) => Promise<T>): Promise<T> {
    const object = this.woken()
    this.busy += 1
    try {
      await this.ready
      return await run(object)
    } finally {
      this.busy -= 1
    }
  }

  fetch(input: string | Request, init?: RequestInit): Promise<Response> {
    const request = new Request(input as string, init)
    return this.work((object) => object.fetch(request))
  }

  heard(end: End, message: string | Uint8Array): void {
    // Answered without waking it.
    if (this.answers !== null && message === this.answers.request) {
      return end.send(this.answers.response)
    }
    const data = typeof message === 'string' ? message : message.slice().buffer as ArrayBuffer
    this.edge.apart(this.work((object) => object.webSocketMessage(end, data)))
  }

  ended(end: End, code: number, reason: string): void {
    end.readyState = 3
    this.edge.apart(this.work((object) => object.webSocketClose(end, code, reason))
      .finally(() => {
        this.ends = this.ends.filter((one) => one !== end)
      }))
  }

  // Its place is given to a new copy of the program: every connection breaks off.
  restarted(): void {
    this.object = null
    for (const end of this.ends.splice(0)) {
      end.readyState = 3
      end.other?.visitor?.close(1012, '')
    }
  }
}

export type EdgeOptions = {
  readonly name: string
  readonly computer: Computer
  readonly pack: Pack
  readonly env: Record<string, unknown>
  // The object's class among what the pack gives, and the name the Worker finds it by.
  readonly object?: { readonly class: string; readonly binding: string }
}

const far_file = (name: string) => `/cloudflare/${name}`

// One Worker, on a computer of its own that everybody reaches.
export class Edge {
  private readonly rooms = new Map<string, Room>()
  private program: Program | null = null
  private exported: Record<string, unknown> = {}

  constructor(private readonly options: EdgeOptions) {
    const { computer, name } = options
    computer.install(far_file(name), { live: (program) => this.serve(program) })
    this.start()
  }

  get owner(): Program | null {
    return this.program
  }

  now_ms(): number {
    return this.options.computer.clock.elapsed_ms()
  }

  start(): void {
    const { computer, name } = this.options
    this.program = computer.start(far_file(name), [], { name })
  }

  // A new copy of it is put in place, as when it is published anew.
  restart(): void {
    for (const room of this.rooms.values()) room.restarted()
    this.program?.finish({ code: 0, signal: null, error: null })
    this.start()
  }

  object_make(state: unknown): RoomObject {
    const { object, env } = this.options
    const made = this.exported[object!.class] as new (state: unknown, env: unknown) => RoomObject
    return new made(state, { ...env, ...this.bindings() })
  }

  // What an object throws ends that one event.
  apart(work: Promise<unknown>): void {
    void work.catch((error: unknown) => this.said(error))
  }

  // Errors it met, for whoever looks on.
  on_error: ((error: unknown) => void) | null = null
  private said(error: unknown): void {
    if (this.program !== null && !this.program.gone) this.on_error?.(error)
  }

  private bindings(): Record<string, unknown> {
    const { object } = this.options
    if (object === undefined) return {}
    return {
      [object.binding]: {
        idFromName: (name: string) => name,
        get: (name: string) => {
          let room = this.rooms.get(name)
          if (room === undefined) this.rooms.set(name, room = new Room(this))
          return room
        },
      },
    }
  }

  private serve(program: Program): void {
    const { computer, pack, env } = this.options
    // It goes on after an error nobody caught. That a visitor broke off is none.
    for (const kind of ['unhandledRejection', 'uncaughtException']) {
      program.on(kind, (error) => {
        if ((error as Error | null)?.name !== 'AbortError') this.said(error)
      })
    }
    this.exported = pack.start(program, 'file:///worker.js', globals_far)
    const worker = this.exported.default as Worker
    assert(typeof worker?.fetch === 'function', 'a Worker answers requests')
    const given = { ...env, ...this.bindings() }
    computer.network.serve(program.place, {
      port: 443,
      fetch: async (request, server) => {
        const headers = new Headers(request.headers)
        headers.set('cf-connecting-ip', server.requestIP(request)?.address ?? '')
        headers.delete('host')
        const asked = new Request(request, { headers })
        const answer = await worker.fetch(asked, given).catch((error: unknown) => {
          this.said(error)
          return new Response('error code: 1101', { status: 500 })
        })
        const { end } = answer as { end?: End }
        if (end === undefined) return answer
        if (server.upgrade(request, { data: end })) return undefined
        return new Response(null, { status: 426 })
      },
      websocket: {
        maxPayloadLength: 32 * 1024 * 1024,
        open: (socket) => (socket.data as End).joined(socket),
        message: (socket, message) => {
          const inside = (socket.data as End).other!
          const heard = typeof message === 'string' ? message : new Uint8Array(message)
          inside.room?.heard(inside, heard)
        },
        close: (socket, code, reason) => {
          const inside = (socket.data as End).other!
          inside.room?.ended(inside, code, reason)
        },
      },
    })
  }
}

// An answer that opens a live connection has a status that plain ones may not have.
class FarResponse extends Response {
  readonly end?: End

  constructor(body?: BodyInit | null, init: ResponseInit & { webSocket?: unknown } = {}) {
    const opens = init.status === 101
    super(body, opens ? { headers: init.headers } : init)
    if (opens) {
      this.end = init.webSocket as unknown as End
      Object.defineProperty(this, 'status', { value: 101 })
    }
  }
}

export const names_far = ['Response', 'WebSocketPair', 'WebSocketRequestResponsePair'] as const
const globals_far: Record<string, unknown> = {
  Response: FarResponse,
  WebSocket: End,
  WebSocketPair: function WebSocketPair() {
    const [outside, inside] = [new End(), new End()]
    outside.other = inside
    inside.other = outside
    return { 0: outside, 1: inside }
  },
  WebSocketRequestResponsePair: class {
    constructor(readonly request: string, readonly response: string) {}
  },
}
