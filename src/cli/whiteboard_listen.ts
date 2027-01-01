import { createWriteStream, existsSync, fstatSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { grant_open, type Grant } from '../server/grant'
import { daemon_gone_ms_default, hearer_idle_ms_default } from '../shared/agent_idle'
import { error_reason, reason_sentence } from '../shared/error_reason'
import { assert, AssertionError } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { request_line, stream_busy, stream_detached, stream_path } from '../shared/request_stream'
import { time_real } from '../shared/time'
import { type Binding, whiteboard_path, whiteboard_protocol } from '../shared/whiteboard'
import { api_request, board_find } from './board_client'
import { data_directory } from './board_process'
import { help_commands } from './help'
import {
  ear_open,
  staged_sweep,
  voice_early_hear,
  hearer_each,
  hearer_staying,
  transcriber_usable,
  type Ear,
  type Hearer,
} from './listen_ear'
import { owner_unavailable, watch_owner } from './listen_owner'
import { take_inlined, takes_hear } from './listen_take'
import { spool_open, spool_put } from './listen_spool'
import { listen_retry, type StreamResult } from './listen_retry'
import { binding_read } from './whiteboard_file'
import { binding_headers } from './whiteboard_scope'

const healthy_open_ms = 5000
const connect_timeout_ms = 5000
const stdout_timeout_ms = 30_000
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const transcriber_not = 'usage_error: --transcriber names a program this user can run.'
const fail = (code: string) => {
  process.stderr.write(`${code}\n`)
  return 1
}

const binding_fix = 'Check the binding path and use a private binding file.'

function binding_message(error: unknown): string {
  const reason =
    error instanceof SyntaxError ? 'The binding file is not valid JSON.' : error_reason(error)
  const message = `invalid_binding: Cannot read the binding file. ${reason_sentence(reason)}`
  return `${message} ${binding_fix}`
}

const usage = () =>
  fail(
    'usage_error: use whiteboard-listen --binding <file> --jsonl [--session-stdin] ' +
      '[--transcriber <program> [--transcriber-stays]] [--spool <dir>]; ' +
      'read complete lines and cancel the process with SIGTERM.',
  )

export async function listen_main(args: string[]): Promise<number> {
  let values

  try {
    values = parseArgs({
      args,
      options: {
        binding: { type: 'string' },
        'session-stdin': { type: 'boolean' },
        transcriber: { type: 'string' },
        'transcriber-stays': { type: 'boolean' },
        spool: { type: 'string' },
        jsonl: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    }).values
  } catch {
    return usage()
  }

  if (values.help) {
    console.log(help_commands['whiteboard-listen'])
    return 0
  }

  if (!values.jsonl || !values.binding) return usage()

  let binding: Binding

  try {
    binding = binding_read(path.resolve(values.binding))
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return fail(binding_message(error))
  }

  const transcriber = values.transcriber === undefined ? null : path.resolve(values.transcriber)

  if (transcriber !== null && !transcriber_usable(transcriber)) return fail(transcriber_not)

  const stays = values['transcriber-stays'] === true

  if (stays && transcriber === null) {
    return fail('usage_error: --transcriber-stays goes with --transcriber <program>.')
  }

  const hears = transcriber === null ? null : { program: transcriber, stays }
  const spool = values.spool === undefined ? null : path.resolve(values.spool)
  return listen(binding, values['session-stdin'] === true, hears, spool)
}

type Hears = { program: string; stays: boolean } | null

function stdout_widen() {
  if (process.platform !== 'linux') return
  try {
    if (!fstatSync(1).isFIFO()) return
  } catch {
    return
  }
  const f_set_pipe_sz = 1031
  const pipe_bytes = 1 << 18
  try {
    const host = process as { getBuiltinModule?: (name: string) => unknown }
    type Lib = { symbols: Record<string, (...args: number[]) => number>; close: () => void }
    const ffi = host.getBuiltinModule?.('bun:ffi') as
      | { dlopen: (path: string, symbols: Record<string, unknown>) => Lib }
      | undefined
    if (ffi !== undefined) {
      const libc = ffi.dlopen('libc.so.6', {
        fcntl: { args: ['i32', 'i32', 'i32'], returns: 'i32' },
      })
      try {
        libc.symbols.fcntl!(1, f_set_pipe_sz, pipe_bytes)
      } finally {
        libc.close()
      }
      return
    }
  } catch {}
}

function output_open(spool: string | null): { write: WriteLine; close: () => void } | string {
  if (spool !== null) {
    let close

    try {
      close = spool_open(spool)
    } catch (error) {
      if (error instanceof AssertionError) throw error

      return 'usage_error: --spool names a private directory this user can write.'
    }

    if (close === null) return 'spool_busy'

    const write: WriteLine = (line, done) => {
      try {
        spool_put(spool, line)
      } catch (error) {
        if (error instanceof AssertionError) throw error

        return done(error as Error)
      }

      done()
    }
    return { write, close }
  }

  const stdout = createWriteStream('', { fd: 1, autoClose: false })
  stdout.once('error', () => process.exit(fail('output_failed')))
  return { write: (line, done) => stdout.write(line, done), close: () => stdout.end() }
}

export class StreamIdle {
  private since_ms: number | null = null

  ready(listening: boolean) {
    this.since_ms = listening ? performance.now() : null
  }

  quiet(ms: number) {
    return this.since_ms !== null && performance.now() - this.since_ms >= ms
  }
}

class HostSleep {
  readonly idle = new StreamIdle()
  private socket: WebSocket | null = null

  constructor(private sleeping: boolean) {}

  set(sleeping: boolean) {
    this.sleeping = sleeping
    this.tell()
  }

  connect(socket: WebSocket | null) {
    this.socket = socket
    socket?.addEventListener('open', () => this.tell(), { once: true })
  }

  private tell() {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(this.sleeping ? 'sleep' : 'awake')
    }
  }
}

function sleep_piped(sleep: HostSleep) {
  const read = (bytes: Buffer) => sleep.set(bytes.at(-1) === '1'.charCodeAt(0))
  process.stdin.on('data', read)

  return () => {
    process.stdin.off('data', read)
    process.stdin.pause()
  }
}

async function listen(
  binding: Binding,
  session_stdin: boolean,
  hears: Hears,
  spool: string | null,
) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  let release

  try {
    release = watch_owner(session_stdin ? 'pipe' : 'parent', controller)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return fail(owner_unavailable)
  }

  const output = output_open(spool)

  if (typeof output === 'string') {
    release()
    return fail(output)
  }

  const host = !session_stdin && process.env.YINK_HOST_SLEEP !== undefined
  const sleep = host ? new HostSleep(process.env.YINK_HOST_SLEEP === '1') : null
  const unpipe = sleep === null ? null : sleep_piped(sleep)

  for (const signal of signals) process.on(signal, stop)

  const grant = grant_open({
    kind: 'worker',
    id: 'listener',
    board: binding.session,
    time: time_real,
  })
  controller.signal.addEventListener('abort', () => grant.end(), { once: true })

  try {
    const { signal } = controller
    const log = (line: string) => process.stderr.write(`${line}\n`)
    const result = await listen_until(binding, signal, grant, output.write, hears, sleep, log)

    if (signal.reason === owner_unavailable) return fail(owner_unavailable)

    return result === 'stopped' ? 0 : fail(result)
  } finally {
    grant.end()
    release()

    for (const signal of signals) process.off(signal, stop)

    unpipe?.()
    output.close()
  }
}

function listen_until(
  binding: Binding,
  signal: AbortSignal,
  grant: Grant,
  write: WriteLine,
  hears: Hears,
  sleep: HostSleep | null,
  log?: (line: string) => void,
): Promise<StreamResult> {
  staged_sweep()
  const idle_ms = env_ms('TLDRAW_SYNC_HEARER_IDLE_MS', hearer_idle_ms_default, 100, 3_600_000)
  const gone_ms = env_ms('TLDRAW_SYNC_DAEMON_GONE_MS', daemon_gone_ms_default, 100, 86_400_000)
  const available =
    hears === null
      ? null
      : available_hearer(
          hears.program,
          hears.stays
            ? hearer_staying(hears.program, grant, idle_ms)
            : hearer_each(hears.program, grant),
          log,
        )
  const dial = () => {
    available?.check()
    return attempt_stream(binding, signal, write, available?.hear ?? null, sleep, !!hears?.stays)
  }
  return listen_retry(signal, dial, undefined, undefined, gone_ms)
}

function available_hearer(program: string, hearer: Hearer, log?: (line: string) => void) {
  let usable = transcriber_usable(program)
  const warn = () => log?.(`transcriber unavailable: ${program}; hearing recordings is off`)
  if (!usable) warn()
  const check = () => {
    const now = transcriber_usable(program)
    if (now !== usable) {
      usable = now
      if (!now) warn()
    }
    return usable
  }
  const hear: Hearer = (file) => (check() ? hearer(file) : Promise.resolve(null))
  return { hear, check }
}

export type HostedListener = {
  quiet: (ms: number) => boolean
  sleeping: (sleeping: boolean) => void
  stop: () => void
  ended: Promise<string>
}

export function listen_hosted(
  binding_file: string,
  transcriber: string | null,
  sleeping: boolean,
  each: (line: string) => void,
  owner?: Grant,
  log?: (line: string) => void,
): HostedListener {
  assert(path.isAbsolute(binding_file), 'a hosted listener reads its binding by its whole path')
  const controller = new AbortController()
  const grant = grant_open({
    kind: 'worker',
    id: 'listener',
    time: owner?.time ?? time_real,
    ...(owner?.board ? { board: owner.board } : {}),
  })
  const sleep = new HostSleep(sleeping)
  const stop = () => {
    controller.abort()
    grant.end()
  }
  const release_owner = owner?.own(stop)
  const write: WriteLine = (line, done) => {
    each(line)
    done()
  }
  const result = (): Promise<StreamResult | string> => {
    if (!grant.live) return Promise.resolve('stopped')

    let binding: Binding

    try {
      binding = binding_read(binding_file)
    } catch (error) {
      if (error instanceof AssertionError) throw error

      log?.(binding_message(error))
      return Promise.resolve('invalid_binding')
    }

    const program = transcriber === null ? null : path.resolve(transcriber)
    const hears = program === null ? null : { program, stays: true }
    return listen_until(binding, controller.signal, grant, write, hears, sleep, log)
  }
  const ended = result()
    .finally(() => {
      release_owner?.()
      grant.end()
    })
    .then((reason) => (reason === 'stopped' ? '' : reason))
  const quiet = (ms: number) => sleep.idle.quiet(ms)
  return { quiet, sleeping: (sleeping) => sleep.set(sleeping), stop, ended }
}

export function stream_socket(url: string, headers: Record<string, string>) {
  type HostOptions = { headers: Record<string, string> }
  type HostConstructor = new (url: string, options: HostOptions) => WebSocket
  const HostSocket = WebSocket as unknown as HostConstructor
  return new HostSocket(url, { headers })
}

async function attempt_stream(
  binding: Binding,
  signal: AbortSignal,
  write: WriteLine,
  hearer: Hearer | null,
  sleep: HostSleep | null,
  staying = false,
) {
  if (!existsSync(data_directory())) return 'board_gone'

  const daemon = await board_find(data_directory(), signal)

  if (daemon.kind !== 'running') return 'daemon_absent'

  if (daemon.status.generation !== binding.generation) return 'generation_changed'

  if (daemon.status.protocol !== whiteboard_protocol) return 'upgrade_required'

  const { port } = daemon.status
  const query = board_query(binding.session)
  const headers = binding_headers(binding)
  const reply = await api_request(port, `${whiteboard_path}binding?${query}`, null, headers, signal)

  if (reply.kind !== 'answer' || reply.status >= 500) return 'retry'

  if (
    reply.status !== 200 ||
    reply.body.session !== binding.session ||
    reply.body.owner !== binding.owner
  )
    return 'binding_rejected'

  const url = `ws://127.0.0.1:${port}${stream_path}?${query}&protocol=${whiteboard_protocol}`

  if (signal.aborted) return 'stopped'

  const ear = hearer === null ? null : ear_open(binding, port, hearer, signal)

  const hearing = new AbortController()
  const stop = () => hearing.abort()
  signal.addEventListener('abort', stop, { once: true })
  const takes = hearer === null ? null : takes_hear(binding, port, hearer, hearing.signal)
  const early =
    hearer === null || !staying ? null : voice_early_hear(binding, port, hearer, hearing.signal)
  const inline: Inline = (line) => take_inlined(line, binding, port, signal)

  try {
    const socket = stream_socket(url, headers)
    if (reply.body.sleep === true) sleep?.connect(socket)
    return await stream_session(socket, binding, signal, write, ear, inline, sleep?.idle)
  } finally {
    sleep?.connect(null)
    stop()
    signal.removeEventListener('abort', stop)
    await Promise.all([takes, early].map((task) => task?.catch(() => {})))
  }
}

function env_ms(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (raw === undefined || !/^\d{1,9}$/.test(raw)) return fallback
  const value = Number(raw)
  return value >= min && value <= max ? value : fallback
}

type Inline = (line: string) => Promise<string>

function close_reason(code: number): StreamResult {
  if (code === stream_detached) return 'binding_rejected'

  if (code === stream_busy) return 'listener_busy'

  return code === 1002 ? 'invalid_frame' : 'retry'
}

type WriteLine = (line: string, done: (error?: Error | null) => void) => void

function timed(line: string, arrived_at_ms: number, hears: boolean): string {
  const request = JSON.parse(line) as Record<string, unknown>
  const heard_ms = Date.now() - arrived_at_ms
  const heard = hears && request.voice !== undefined ? { heard_ms } : {}
  return `${JSON.stringify({ ...request, arrived_at_ms, ...heard })}\n`
}

function finish_after_timeout(
  closed: StreamResult | null,
  finish: (result: StreamResult) => void,
) {
  if (closed !== 'stopped') finish('output_failed')
}

async function line_filled(line: string, ear: Ear | null, inline: Inline | null) {
  const heard = ear === null ? line : await ear(line).catch(() => line)
  return inline === null ? heard : inline(heard).catch(() => heard)
}

export function stream_session(
  socket: WebSocket,
  binding: Binding,
  signal: AbortSignal,
  write: WriteLine,
  ear: Ear | null = null,
  inline: Inline | null = null,
  idle?: StreamIdle,
): Promise<StreamResult> {
  return new Promise((resolve) => {
    let closed: StreamResult | null = null
    let output: 'ready' | 'filling' | 'writing' | 'draining' = 'ready'
    let delivered = false
    let opened_ms: number | undefined
    const finish = (result: StreamResult, force = false) => {
      if (closed === null) idle?.ready(false)
      if (closed === null || closed === 'retry' || result === 'output_failed') closed = result
      if (socket.readyState < WebSocket.CLOSING) socket.close()
      if (output !== 'ready' && closed !== 'output_failed' && !force) {
        stdout_widen()
        output = 'draining'
      } else {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        const stable = opened_ms !== undefined && performance.now() - opened_ms >= healthy_open_ms
        resolve(closed === 'retry' && (delivered || stable) ? 'retry_after_healthy' : closed)
      }
    }
    const stop = () => {
      idle?.ready(false)
      closed = 'stopped'
      finish('stopped')
      queueMicrotask(() => closed === 'stopped' && finish('stopped', true))
    }
    let timer = setTimeout(() => finish('retry'), connect_timeout_ms)
    signal.addEventListener('abort', stop, { once: true })
    socket.onopen = () => {
      if (closed !== null) return
      opened_ms = performance.now()
      idle?.ready(true)
      clearTimeout(timer)
    }
    socket.onerror = () => finish('retry')
    socket.onclose = ({ code }) => finish(close_reason(code))
    socket.onmessage = ({ data }) => {
      if (closed !== null) return
      idle?.ready(false)
      const line = request_line(data, binding)
      if (output !== 'ready' || line === null) return finish('invalid_frame')
      output = 'filling'
      const arrived_at_ms = Date.now()
      const emit = (heard: string) => {
        if (closed === 'stopped') return
        if (output === 'filling') output = 'writing'
        timer = setTimeout(() => finish_after_timeout(closed, finish), stdout_timeout_ms)
        write(timed(heard, arrived_at_ms, ear !== null), (error) => {
          clearTimeout(timer)
          output = 'ready'
          if (error) return finish('output_failed')
          delivered = true
          if (closed !== null) return finish(closed)
          idle?.ready(true)
          if (socket.readyState === WebSocket.OPEN) socket.send('next')
        })
      }

      void line_filled(line, ear, inline).then(emit)
    }
  })
}
