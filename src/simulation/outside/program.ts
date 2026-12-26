// One running program on a simulated computer. It is given everything a program reaches the
// outside by: its files, the time, chance, the network, other programs, and its own end. Once it
// has stopped, every one of those refuses it, so nothing it still tries has any effect.

import {
  createDecipheriv, createHash, createPublicKey, verify as verify_signed, type KeyObject,
} from 'node:crypto'
import { Readable, Writable } from 'node:stream'
import { format, inspect } from 'node:util'
import { assert } from '../../shared/assert'
import type { Prng } from '../prng'
import type { Job, Owner } from './clock'
import type { Computer } from './computer'
import { database_class, database_node_class } from './database'
import { FilesApi, type Caller, type Open } from './files_api'
import { ClientSocket, type Place, type ServeOptions } from './network'
import { Carried } from './pieces'

// Thrown at a program that has stopped, by whatever it calls next.
export class Gone extends Error {
  override name = 'Gone'
}

// Thrown where a program uses something of the outside that is not simulated yet. The run tells
// of it, so nothing passes for tested that was not.
export class NotSimulated extends Error {
  override name = 'NotSimulated'
}

export type Ending = {
  readonly code: number | null
  readonly signal: string | null
  // What nobody caught, when that is what ended it.
  readonly error: unknown
}

export type ProgramOptions = {
  readonly name: string
  readonly argv: string[]
  readonly env: Record<string, string | undefined>
  readonly cwd: string
  readonly parent: Program | null
  readonly group: number | null
  readonly random: Prng
  readonly outputs: readonly [Output, Output]
  readonly stdin: 'none' | 'open' | 'terminal'
  // What the person types at its terminal, line by line, when it has one.
  readonly typed?: string[]
}

// Where a program's output goes: to whoever started it, into an open file, or nowhere.
export type Output = ((bytes: Uint8Array) => void) | Open | null

type Listener = (...args: unknown[]) => void
const RealDate = Date
const timer_ms_max = 2 ** 31 - 1
const signals_deadly = new Set([
  'SIGHUP', 'SIGINT', 'SIGTERM', 'SIGKILL', 'SIGABRT', 'SIGQUIT', 'SIGPIPE', 'SIGUSR1',
])
const signal_numbers: Record<number, string> = {
  1: 'SIGHUP', 2: 'SIGINT', 3: 'SIGQUIT', 6: 'SIGABRT', 9: 'SIGKILL', 13: 'SIGPIPE', 15: 'SIGTERM',
}
const redirects_max = 20
// Where tldraw keeps its versions for all of a program, and whether it waits to compare them. The
// simulation has loaded it too: without its own, a program would find what the real time and the
// runs before left there, and set a timer or not by that.
const tldraw_versions = '__TLDRAW_LIBRARY_VERSIONS__'

export class Timeout {
  constructor(
    readonly id: number,
    private readonly program: Program,
    public job: Job | null,
    private readonly again: () => Job,
    // What it runs.
    readonly run: Listener,
  ) {}
  ref() { return this }
  unref() { return this }
  hasRef() { return true }
  refresh() {
    this.program.check()
    if (this.job?.state === 'cancelled') return this
    this.program.computer.clock.cancel(this.job)
    this.job = this.again()
    return this
  }
  close() {
    this.program.timer_clear(this)
    return this
  }
  [Symbol.toPrimitive]() { return this.id }
  [Symbol.dispose]() { this.close() }
}

export class Program implements Owner, Caller {
  gone = false
  ending: Ending | null = null
  umask = 0o022
  cwd: string
  readonly uid: number
  readonly started_ms: number
  // The same by the time programs measure with.
  private readonly begun_ms: number
  readonly fs: FilesApi
  readonly place: Place
  readonly children = new Set<Program>()
  readonly group: number
  parent: Program | null
  // Everything it printed, kept to its last part.
  printed = { out: '', err: '' }
  // Called when it has ended, by whoever watches it.
  readonly on_end = new Set<(ending: Ending) => void>()
  private readonly closings = new Set<() => void>()
  private readonly listeners = new Map<string, Listener[]>()
  private readonly timers = new Map<number, Timeout>()
  private timers_count = 0
  private readonly read_stdin: Readable
  private stdin_ended: boolean
  private readonly given: Carried
  private readonly decoder = { out: new TextDecoder(), err: new TextDecoder() }

  constructor(
    readonly computer: Computer,
    readonly pid: number,
    readonly options: ProgramOptions,
  ) {
    const { clock, files } = computer
    this.cwd = options.cwd
    this.uid = computer.uid
    this.parent = options.parent
    this.group = options.group ?? pid
    this.started_ms = clock.elapsed_ms()
    this.begun_ms = this.computer.awake_ms()
    this.place = { host: computer.host, owner: this }
    this.fs = new FilesApi(files, this, clock, () => this.letters(6),
      () => computer.disk_delay_ms(this.random), this)
    this.read_stdin = new Readable({ read: () => {} })
    this.stdin_ended = options.stdin === 'none'
    this.given = new Carried(clock, this, computer.network.pieces, (bytes) => {
      if (this.gone || this.read_stdin.readableEnded || this.read_stdin.destroyed) return
      this.stdin_ended ||= bytes === null
      this.read_stdin.push(bytes)
    })
    if (this.stdin_ended) this.read_stdin.push(null)
    options.parent?.children.add(this)
  }

  get name(): string {
    return this.options.name
  }

  // What runs it. Each gives a program some things the other does not.
  get runtime(): 'node' | 'bun' {
    return this.options.argv[0]!.endsWith('/node') ? 'node' : 'bun'
  }

  get random(): Prng {
    return this.options.random
  }

  private letters(count: number): string {
    const all = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    let text = ''
    while (text.length < count) text += all[this.random.below(all.length)]
    return text
  }

  // Running and stopping.

  // It waits in a call that never comes back, and does nothing else.
  stands_still = false

  waits_for_ever(file: string, only_this: boolean): void {
    this.computer.on_wait?.(this, file)
    if (only_this) return
    this.stands_still = true
    this.check()
  }

  enter(run: () => void): void {
    if (this.gone || this.stands_still) return
    try {
      run()
    } catch (error) {
      this.failed(error, 'uncaughtException')
    }
  }

  check(): void {
    if (this.gone || this.stands_still) throw new Gone(`${this.name} has stopped`)
  }

  // Something it threw reached nobody. A program that does not listen for that ends.
  failed(error: unknown, kind: 'uncaughtException' | 'unhandledRejection'): void {
    if (this.gone || error instanceof Gone) return
    const heard = this.listeners.get(kind) ?? []
    if (heard.length > 0) {
      try {
        for (const listener of [...heard]) listener(error, kind)
        return
      } catch (again) {
        error = again
      }
    }
    const told = error instanceof Error ? error.stack ?? error.message : inspect(error)
    this.output(2, Buffer.from(`${told}\n`))
    this.finish({ code: 1, signal: null, error })
  }

  exit(code: number): never {
    this.check()
    this.emit('exit', code)
    this.finish({ code, signal: null, error: null })
    throw new Gone(`${this.name} has stopped`)
  }

  // A signal reaches it: it may listen for all but one of them.
  // Set once it was asked to end: it may take a moment over it.
  told_to_end = false
  signal(name: string): void {
    if (this.gone || name === '0') return
    if (signals_deadly.has(name)) this.told_to_end = true
    const heard = this.listeners.get(name) ?? []
    if (name !== 'SIGKILL' && heard.length > 0) {
      if (this.stands_still) return
      this.enter(() => this.emit(name, name))
      return
    }
    if (signals_deadly.has(name)) this.finish({ code: null, signal: name, error: null })
  }

  // What the system does for a program that ends in any way: all it held is let go of, and those
  // who started it and those it was connected to are told.
  finish(ending: Ending): void {
    if (this.gone) return
    this.gone = true
    this.ending = ending
    for (const close of [...this.closings]) close()
    this.closings.clear()
    this.timers.clear()
    this.computer.network.owner_gone(this)
    for (const child of this.children) child.parent = null
    this.parent?.children.delete(this)
    this.computer.program_ended(this)
    for (const heard of [...this.on_end]) heard(ending)
  }

  closing(close: () => void): void {
    this.closings.add(close)
  }

  // Changes to the disk, each one a moment at which a run may stop the program.

  changing(what: string, file: string, grows: boolean): void {
    this.check()
    this.computer.changing(this, what, file, grows)
  }

  // Some calls wait for another program, and nothing else of this one is run meanwhile.
  private waiting_until_ms = 0

  waits(until_ms: number, most_ms: number): boolean {
    const { clock } = this.computer
    const from_ms = Math.max(clock.elapsed_ms(), this.waiting_until_ms)
    if (from_ms >= until_ms) return true
    this.waiting_until_ms = Math.min(until_ms, from_ms + most_ms)
    clock.hold((owner) => owner === this, this.waiting_until_ms, false)
    return this.waiting_until_ms === until_ms
  }

  changed(what: string, file: string): void {
    this.computer.changed(this, what, file)
  }

  output(fd: number, bytes: Uint8Array): void {
    const which = fd === 2 ? 'err' : 'out'
    const text = this.decoder[which].decode(bytes, { stream: true })
    this.printed[which] = (this.printed[which] + text).slice(-256 * 1024)
    const output = this.options.outputs[fd === 2 ? 1 : 0]
    if (output === null) return
    if (typeof output === 'function') return output(bytes)
    const { node } = output
    node.bytes_write(output.appends ? node.size : output.at, bytes)
    if (!output.appends) output.at += bytes.length
    this.computer.files.contents_changed(node, output.folder, output.name)
  }

  input(bytes: Uint8Array | null): void {
    this.given.write(bytes)
  }

  get typed(): string[] | undefined {
    return this.options.typed
  }

  get input_kind(): 'pipe' | 'device' {
    return this.options.stdin === 'open' ? 'pipe' : 'device'
  }

  input_read(into: Uint8Array): number {
    this.check()
    if (this.read_stdin.readableLength === 0) this.given.arrives()
    const all = this.read_stdin.read() as Buffer | null
    if (all === null) {
      if (this.read_stdin.readableEnded || this.stdin_ended) return 0
      throw this.not_simulated('a program that waits for its input and does nothing else')
    }
    into.set(all.subarray(0, into.length))
    if (all.length > into.length) this.read_stdin.unshift(all.subarray(into.length))
    return Math.min(all.length, into.length)
  }

  // Events of the program itself.

  on(name: string, listener: Listener, once = false): void {
    const given = once ? (...args: unknown[]) => {
      this.off(name, given)
      listener(...args)
    } : listener
    if (once) (given as { listener?: Listener }).listener = listener
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), given])
  }

  off(name: string, listener: Listener): void {
    const kept = (this.listeners.get(name) ?? []).filter((one) =>
      one !== listener && (one as { listener?: Listener }).listener !== listener)
    this.listeners.set(name, kept)
  }

  emit(name: string, ...args: unknown[]): boolean {
    const heard = this.listeners.get(name) ?? []
    for (const listener of [...heard]) listener(...args)
    return heard.length > 0
  }

  // Timers.

  timer(run: Listener, delay_ms: unknown, repeats: boolean, args: unknown[]): Timeout {
    this.check()
    assert(typeof run === 'function', 'a timer runs something')
    const asked = Number(delay_ms)
    // A wait too long for the runtime ends at once, as in life.
    const ms = asked >= 1 && asked <= timer_ms_max ? Math.trunc(asked) : 1
    const id = ++this.timers_count
    const set = () => this.computer.clock.after(ms, this, () => {
      if (!repeats) this.timers.delete(id)
      run(...args)
    }, repeats ? ms : null)
    const timeout = new Timeout(id, this, set(), set, run)
    this.timers.set(id, timeout)
    return timeout
  }

  immediate(run: Listener, args: unknown[]): Timeout {
    this.check()
    const id = ++this.timers_count
    const set = () => this.computer.clock.after(0, this, () => {
      this.timers.delete(id)
      run(...args)
    })
    const timeout = new Timeout(id, this, set(), set, run)
    this.timers.set(id, timeout)
    return timeout
  }

  timer_clear(given: unknown): void {
    this.check()
    const timeout = given instanceof Timeout ? given : this.timers.get(Number(given))
    if (timeout === undefined) return
    this.computer.clock.cancel(timeout.job)
    this.timers.delete(timeout.id)
  }

  // How many of its timers wait to run the same words.
  timers_waiting(): Map<string, number> {
    const kinds = new Map<string, number>()
    for (const { run } of this.timers.values()) {
      const words = String(run).slice(0, 300)
      kinds.set(words, (kinds.get(words) ?? 0) + 1)
    }
    return kinds
  }

  // The network.

  async fetch(input: string | URL | Request, init?: RequestInit, base?: string): Promise<Response> {
    this.check()
    const { network } = this.computer
    const url = typeof input === 'string' && base !== undefined ? new URL(input, base) : input
    let request = new Request(url as string, init)
    const manner = init?.redirect ?? request.redirect
    for (let count = 0; count <= redirects_max; count += 1) {
      const kept = request.body === null ? null : new Uint8Array(await request.arrayBuffer())
      const { method, headers, signal } = request
      const again = (to: string, how = method, body = kept) => new Request(to, {
        method: how, headers, signal, ...(body !== null && { body: body as BodyInit }),
      })
      const answer = await network.ask(this.place, again(request.url)).catch((error: unknown) => {
        const named = this.runtime === 'node' && (error as { code?: unknown } | null)?.code
        throw typeof named === 'string' ? new TypeError('fetch failed', { cause: error }) : error
      })
      const to = answer.headers.get('location')
      if (![301, 302, 303, 307, 308].includes(answer.status) || to === null) return answer
      if (manner === 'manual') return answer
      if (manner === 'error') throw new TypeError('The answer sends elsewhere.')
      const next = new URL(to, request.url).href
      const get = answer.status === 303 || (answer.status < 303 && method === 'POST')
      request = again(next, get ? 'GET' : method, get ? null : kept)
    }
    throw new TypeError('Too many redirects.')
  }

  // The names a program finds without asking for them. A client adds a page's own to these.
  private globals_made: Record<string, unknown> | null = null

  globals(): Record<string, unknown> {
    this.globals_made ??= this.globals_make()
    return this.globals_made
  }

  private globals_make(): Record<string, unknown> {
    const { computer } = this
    const now = () => {
      this.check()
      return computer.date_ms()
    }
    const crypto = this.crypto()
    const timers = {
      setTimeout: (run: Listener, ms?: unknown, ...args: unknown[]) =>
        this.timer(run, ms ?? 0, false, args),
      setInterval: (run: Listener, ms?: unknown, ...args: unknown[]) =>
        this.timer(run, ms ?? 0, true, args),
      setImmediate: (run: Listener, ...args: unknown[]) => this.immediate(run, args),
      clearTimeout: (given: unknown) => this.timer_clear(given),
      clearInterval: (given: unknown) => this.timer_clear(given),
      clearImmediate: (given: unknown) => this.timer_clear(given),
    }
    const globals: Record<string, unknown> = {
      ...timers,
      process: this.process_make(),
      console: this.console_make(),
      queueMicrotask: (run: () => void) => queueMicrotask(() => this.enter(run)),
      Date: date_class(now),
      performance: this.performance_make(),
      crypto,
      fetch: Object.assign(
        (input: string, init?: RequestInit) => this.fetch(input, init), { preconnect: () => {} },
      ),
      WebSocket: socket_class(this),
      AbortSignal: this.signal_class(),
      Bun: this.runtime === 'bun' ? this.bun_make() : undefined,
      // Between the threads of one program, where Yink says nothing.
      BroadcastChannel: class extends EventTarget {
        postMessage(): void {}
        close(): void {}
      },
      __math_random: () => {
        this.check()
        return this.random.fraction()
      },
    }
    const all = Object.create(globalThis) as Record<string, unknown>
    for (const [name, value] of Object.entries(globals)) {
      Object.defineProperty(all, name, { value, writable: true, configurable: true })
    }
    Object.defineProperty(all, tldraw_versions, { value: undefined, configurable: true })
    globals.globalThis = globals.global = all
    Object.defineProperty(all, 'globalThis', { value: all, writable: true, configurable: true })
    Object.defineProperty(all, 'global', { value: all, writable: true, configurable: true })
    return globals
  }

  // Its settings, as it may have changed them since it began.
  globals_env(): Record<string, string | undefined> {
    return (this.globals().process as { env: Record<string, string | undefined> }).env
  }

  random_bytes(count: number): Buffer<ArrayBuffer> {
    this.check()
    const bytes = Buffer.alloc(count)
    this.random.fill_bytes(bytes)
    return bytes
  }

  random_uuid(): string {
    const bytes = this.random_bytes(16)
    bytes[6] = (bytes[6]! & 0x0f) | 0x40
    bytes[8] = (bytes[8]! & 0x3f) | 0x80
    const hex = bytes.toString('hex')
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20),
      hex.slice(20)].join('-')
  }

  private crypto() {
    const digest = async (algorithm: string | { name: string }, data: BufferSource) => {
      this.check()
      const name = typeof algorithm === 'string' ? algorithm : algorithm.name
      const view = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data)
      const made = createHash(hash_named(name)).update(view).digest()
      return made.buffer.slice(made.byteOffset, made.byteOffset + made.byteLength)
    }
    return {
      getRandomValues: <T extends ArrayBufferView>(view: T): T => {
        const bytes = this.random_bytes(view.byteLength)
        new Uint8Array(view.buffer, view.byteOffset, view.byteLength).set(bytes)
        return view
      },
      randomUUID: () => this.random_uuid(),
      subtle: new Proxy({ digest, ...keys_make(this) } as Record<string, unknown>, {
        get: (own, name) => {
          if (typeof name === 'string' && name in own) return own[name]
          throw this.not_simulated(`crypto.subtle.${String(name)}`)
        },
      }),
    }
  }

  not_simulated(what: string): NotSimulated {
    this.computer.not_simulated(what)
    return new NotSimulated(`${what} is not simulated.`)
  }

  private performance_make() {
    const origin_ms = this.computer.date_ms()
    // Never the same twice, as a real one hardly is, and never ahead of the next millisecond.
    let count = 0
    const now = () => {
      this.check()
      count = (count + 1) % 1000
      return this.computer.awake_ms() - this.begun_ms + count / 1000
    }
    return {
      now, timeOrigin: origin_ms, mark: () => {}, measure: () => {}, clearMarks: () => {},
      clearMeasures: () => {}, getEntriesByName: () => [], getEntriesByType: () => [],
      getEntries: () => [], toJSON: () => ({}),
    }
  }

  // The runtime holds the wait of such a signal, not the program: it is none of its timers.
  private signal_class() {
    const timeout = (ms: number) => {
      this.check()
      const stop = new AbortController()
      this.computer.clock.after(ms, this, () =>
        stop.abort(new DOMException('The operation timed out.', 'TimeoutError')))
      return stop.signal
    }
    return new Proxy(AbortSignal, {
      get: (own, name) => name === 'timeout' ? timeout : Reflect.get(own, name, own) as unknown,
    })
  }

  private console_make() {
    const say = (fd: number) => (...args: unknown[]) => {
      if (this.gone) return
      this.output(fd, Buffer.from(`${format(...args)}\n`))
    }
    const nothing = () => {}
    return {
      log: say(1), info: say(1), debug: say(1), dir: say(1), error: say(2), warn: say(2),
      trace: say(2), assert: nothing, group: nothing, groupCollapsed: nothing,
      groupEnd: nothing, time: nothing, timeEnd: nothing, timeLog: nothing, table: say(1),
      count: nothing,
    }
  }

  private bun_make() {
    const { network } = this.computer
    return {
      version: '1.5.0',
      revision: '0',
      hash: { wyhash: (bytes: Uint8Array, seed?: bigint) => Bun.hash.wyhash(bytes, seed) },
      file: (file: string) => {
        const { api } = this.fs
        const read = () => (api.readFileSync as (file: string) => Buffer<ArrayBuffer>)(file)
        return new Blob([read()])
      },
      serve: (options: ServeOptions) => {
        this.check()
        const { idleTimeout: silent_s = 10 } = options as { idleTimeout?: number }
        return network.serve(this.place, { ...options, silent_ms: () => silent_s * 1000 })
      },
      which: () => {
        throw this.not_simulated('Bun.which')
      },
      stdin: {
        stream: () => Readable.toWeb(this.read_stdin),
      },
    }
  }

  private output_stream(fd: 1 | 2) {
    const write = (bytes: Uint8Array) => {
      this.check()
      this.output(fd, bytes)
    }
    const stream = new Writable({
      write: (chunk: Buffer | string, _encoding, done) => {
        try {
          write(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
          done()
        } catch (error) {
          if (!(error instanceof Gone)) done(error as Error)
        }
      },
    })
    const terminal = this.options.stdin === 'terminal'
    return Object.assign(stream, { fd, isTTY: terminal, columns: 80, rows: 24 })
  }

  // What a program finds in `process`.
  private process_make() {
    const program = this
    const streams: { out?: unknown; err?: unknown } = {}
    // Those asked for only when they are read stay so in the first of the parts.
    const self = {
      exitCode: undefined as number | undefined,
      get ppid() { return program.parent?.pid ?? 1 },
      get stdout() { return (streams.out ??= program.output_stream(1)) },
      get stderr() { return (streams.err ??= program.output_stream(2)) },
    }
    return Object.assign(
      self, this.process_facts(), this.process_calls(self), this.process_listening(self))
  }

  private process_facts() {
    const { options } = this
    return {
      argv: [...options.argv],
      argv0: options.argv[0],
      execArgv: [],
      execPath: options.argv[0],
      env: { ...options.env },
      pid: this.pid,
      platform: 'darwin',
      arch: 'arm64',
      version: 'v24.3.0',
      versions: { node: '24.3.0', ...(this.runtime === 'bun' && { bun: '1.5.0' }) },
      release: { name: 'node' },
      title: this.runtime,
      stdin: Object.assign(this.read_stdin, { fd: 0, isTTY: options.stdin === 'terminal' }),
    }
  }

  private process_calls(self: { exitCode: number | undefined }) {
    const { computer } = this
    return {
      cwd: () => {
        this.check()
        return this.cwd
      },
      chdir: (folder: string) => {
        this.check()
        this.cwd = folder
      },
      umask: (mask?: number) => {
        const old = this.umask
        if (mask !== undefined) this.umask = mask
        return old
      },
      getuid: () => this.uid,
      geteuid: () => this.uid,
      getgid: () => 20,
      exit: (code?: number) => this.exit(code ?? self.exitCode ?? 0),
      abort: () => {
        this.finish({ code: null, signal: 'SIGABRT', error: null })
        throw new Gone(`${this.name} has stopped`)
      },
      kill: (pid: number, signal: string | number = 'SIGTERM') => {
        this.check()
        const name = typeof signal === 'number' ? signal_numbers[signal] ?? '0' : signal
        return computer.kill(pid, name, this.uid, this)
      },
      nextTick: (run: Listener, ...args: unknown[]) => {
        this.check()
        process.nextTick(() => this.enter(() => run(...args)))
      },
      hrtime: Object.assign(() => {
        const ms = computer.clock.elapsed_ms()
        return [Math.floor(ms / 1000), Math.round((ms % 1000) * 1e6)]
      }, { bigint: () => BigInt(Math.round(computer.clock.elapsed_ms() * 1e6)) }),
      uptime: () => (computer.clock.elapsed_ms() - this.started_ms) / 1000,
      memoryUsage: Object.assign(() => ({
        rss: 2e8, heapTotal: 1e8, heapUsed: 5e7, external: 1e6, arrayBuffers: 1e6,
      }), { rss: () => 2e8 }),
      cpuUsage: () => ({ user: 1000, system: 1000 }),
      emitWarning: () => {},
    }
  }

  private process_listening<Self extends object>(self: Self) {
    const on = (name: string, listener: Listener): Self => {
      this.on(name, listener)
      return self
    }
    const off = (name: string, listener: Listener): Self => {
      this.off(name, listener)
      return self
    }
    return {
      on, off, addListener: on, removeListener: off, prependListener: on,
      once: (name: string, listener: Listener): Self => {
        this.on(name, listener, true)
        return self
      },
      removeAllListeners: (name: string): Self => {
        this.listeners.delete(name)
        return self
      },
      emit: (name: string, ...args: unknown[]) => this.emit(name, ...args),
      listenerCount: (name: string) => this.listeners.get(name)?.length ?? 0,
      listeners: (name: string) => [...(this.listeners.get(name) ?? [])],
    }
  }
}

// The date as a program reads it: the run's, with everything else of the real one.
export function date_class(now: () => number) {
  function SimulatedDate(...args: unknown[]) {
    if (new.target === undefined) return new RealDate(now()).toString()
    return args.length === 0 ? new RealDate(now())
      : new (RealDate as unknown as new (...given: unknown[]) => Date)(...args)
  }
  SimulatedDate.prototype = RealDate.prototype
  return Object.assign(SimulatedDate, { now, parse: RealDate.parse, UTC: RealDate.UTC })
}

// Bun's own ways of using a live connection, besides those of a page.
const socket_ways = {
  on(this: ClientSocket, kind: string, listener: (value: unknown) => void) {
    this.addEventListener(kind, (event) => {
      if (kind === 'message') listener((event as MessageEvent).data)
      else if (kind === 'close') listener((event as CloseEvent).code)
      else listener(event)
    })
    return this
  },
  terminate(this: ClientSocket) {
    if (this.readyState < 2) this.close()
  },
}

export function socket_class(program: Program) {
  function SimulatedSocket(url: string | URL, options?: unknown) {
    program.check()
    const headers = options !== null && typeof options === 'object' && 'headers' in options
      ? options.headers as Record<string, string> : {}
    const client = program.computer.network.connect(program.place, String(url), headers)
    return program.runtime === 'bun' ? Object.assign(client, socket_ways) : client
  }
  SimulatedSocket.prototype = ClientSocket.prototype
  return Object.assign(SimulatedSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })
}

export function database_module(program: Program) {
  const Database = database_class(program.computer.files, program, (close) =>
    program.closing(close))
  return { Database, default: Database, constants: {} }
}

export function database_node_module(program: Program) {
  const DatabaseSync = database_node_class(program.computer.files, program, (close) =>
    program.closing(close))
  return { DatabaseSync }
}

const bytes_of = (data: BufferSource): Uint8Array => ArrayBuffer.isView(data)
  ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data)

// The two ways in which what Yink packs uses a key: to read a film that is locked with it, and to
// see whether the key of the drawing library was signed by those who give them out.
function keys_make(program: Program) {
  type Film = { readonly counter: BufferSource }
  type Signed = { readonly hash: { readonly name: string } }
  const importKey = async (form: string, given: BufferSource, { name }: { name: string }) => {
    program.check()
    const bytes = Uint8Array.from(bytes_of(given))
    if (form === 'raw' && name === 'AES-CTR') return { type: 'secret', key: bytes }
    if (form !== 'spki' || name !== 'ECDSA') throw program.not_simulated(`a key for ${name}`)
    return { type: 'public',
      key: createPublicKey({ key: Buffer.from(bytes), format: 'der', type: 'spki' }) }
  }
  const decrypt = async ({ counter }: Film, { key }: { key: Uint8Array }, data: BufferSource) => {
    program.check()
    const cipher = createDecipheriv(`aes-${key.length * 8}-ctr`, key, bytes_of(counter))
    return Uint8Array.from(cipher.update(bytes_of(data))).buffer
  }
  const verify = async (
    { hash }: Signed, { key }: { key: KeyObject }, signature: BufferSource, data: BufferSource,
  ) => {
    program.check()
    return verify_signed(hash_named(hash.name), bytes_of(data),
      { key, dsaEncoding: 'ieee-p1363' }, bytes_of(signature))
  }
  return { importKey, decrypt, verify }
}

const hash_named = (name: string) => name.replace('-', '').toLowerCase()
