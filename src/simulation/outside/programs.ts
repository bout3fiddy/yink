// Starting other programs (`node:child_process`). A copy of Yink started by another copy is a
// program of its own here too; every other program is a stand-in that answers as the real one does.

import { EventEmitter } from 'node:events'
import path from 'node:path'
import { Writable, Readable } from 'node:stream'
import { assert } from '../../shared/assert'
import type { Computer } from './computer'
import type { Open } from './files_api'
import { allowed, file_error } from './files'
import { Carried } from './pieces'
import type { Output, Program } from './program'

// What a program is called: by its file. Yink's own, which Node or Bun runs, by what it does.
export function program_name(file: string, args: readonly string[]): string {
  if (!args[0]?.endsWith('/yink.mjs')) return path.basename(file)
  return args[1] === 'serve' ? 'board' : `yink ${args[1] ?? ''}`
}

export const is_yink = ({ name }: Program): boolean => /^(board$|yink )/.test(name)

export type Asked = {
  readonly computer: Computer
  readonly file: string
  readonly args: readonly string[]
  readonly env: Record<string, string | undefined>
  readonly cwd: string
  readonly input: Uint8Array | null
}
export type Answer = {
  readonly code: number
  readonly stdout?: string | Uint8Array
  readonly stderr?: string
}
export type Stand = {
  // For a program that is asked one thing and ends. Null when it says nothing in time.
  readonly answer?: (asked: Asked) => Answer | null
  // For one that lives on, or is Yink itself.
  readonly live?: (program: Program) => void
}

type Options = {
  cwd?: string | URL
  env?: Record<string, string | undefined>
  stdio?: unknown
  detached?: boolean
  timeout?: number
  killSignal?: string
  maxBuffer?: number
  encoding?: string
  input?: string | Uint8Array
  signal?: AbortSignal
  argv0?: string
  uid?: number
}
type Pipe = 'pipe' | 'ignore' | 'inherit' | Open

const buffer_bytes_max = 1024 * 1024
const answer_ms_max = 40

// The file a name stands for, as the system finds it, or why there is none.
function program_found(program: Program, name: string, options: Options): string | Error {
  const { computer } = program
  const env = options.env ?? program.globals_env()
  const cwd = String(options.cwd ?? program.cwd)
  const names = name.includes('/') ? [path.resolve(cwd, name)]
    : (env.PATH ?? '/usr/bin:/bin').split(':').map((folder) => path.join(folder, name))
  let refused = false
  for (const file of names) {
    try {
      const { node } = computer.files.find(file, program.uid, 'spawn')
      if (node === null || node.kind !== 'file') continue
      if (allowed(node, program.uid, 1)) return computer.real_path(file)
      refused = true
    } catch {
      // Not there.
    }
  }
  const error = file_error(refused ? 'EACCES' : 'ENOENT', `spawn ${name}`)
  return Object.assign(error, { path: name })
}

export class ChildProcess extends EventEmitter {
  pid: number | undefined
  stdin: Writable | null = null
  stdout: Readable | null = null
  stderr: Readable | null = null
  exitCode: number | null = null
  signalCode: string | null = null
  killed = false
  readonly connected = false
  spawnargs: string[] = []

  constructor(private readonly owner: Program, readonly spawnfile: string) {
    super()
  }

  get stdio() { return [this.stdin, this.stdout, this.stderr] }

  kill(signal: string | number = 'SIGTERM'): boolean {
    this.owner.check()
    if (this.pid === undefined || this.exitCode !== null || this.signalCode !== null) return false
    const name = signal === 0 ? '0' : String(signal)
    try {
      this.owner.computer.kill(this.pid, name, this.owner.uid, this.owner)
    } catch {
      return false
    }
    if (name !== '0') this.killed = true
    return true
  }

  ref() { return this }
  unref() { return this }
  disconnect() {}
}

function pipes_of(program: Program, stdio: unknown): [Pipe, Pipe, Pipe] {
  const given = Array.isArray(stdio) ? stdio : [stdio, stdio, stdio]
  return [0, 1, 2].map((at): Pipe => {
    const one = given[at] as unknown
    if (one === undefined || one === null || one === 'pipe' || one === 'overlapped') return 'pipe'
    if (one === 'ignore' || one === 'inherit') return one
    if (typeof one === 'number') return one <= 2 ? 'inherit' : program.fs.opened_of(one)
    throw program.not_simulated('a stream handed to a new program')
  }) as [Pipe, Pipe, Pipe]
}

// It cannot be started: whoever asked hears so a moment later.
function start_failed(
  program: Program, child: ChildProcess, wrong: Error, args: readonly string[], input: Pipe,
): ChildProcess {
  const { clock } = program.computer
  child.stdin = input === 'pipe' ? new Writable({ write: (_c, _e, done) => done() }) : null
  Object.assign(wrong, { spawnargs: [...args] })
  clock.after(0, program, () => {
    child.exitCode = (wrong as { errno?: number }).errno ?? -2
    child.stdout?.push(null)
    child.stderr?.push(null)
    // It is closed as well, for whoever waits for its end.
    clock.after(0, program, () => child.emit('close', child.exitCode, null))
    child.emit('error', wrong)
  })
  return child
}

// What is written to a program that was started.
function input_made(program: Program, started: Program): Writable {
  // The system closes what a program held when it ends.
  program.closing(() => started.input(null))
  return new Writable({
    write: (chunk: Buffer, _encoding, done) => {
      if (program.gone) return
      if (started.gone) {
        return done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32 }))
      }
      started.input(Buffer.from(chunk))
      done()
    },
    final: (done) => {
      started.input(null)
      done()
    },
  })
}

function end_told(
  program: Program, child: ChildProcess, started: Program, printed: readonly Carried[],
): void {
  const { clock, random } = program.computer
  started.on_end.add(({ code, signal }) => {
    clock.after(random.below(3), program, () => {
      child.exitCode = code
      child.signalCode = signal
      child.emit('exit', code, signal)
      for (const one of printed) one.write(null)
      // Closed when all it printed has been read, or nobody reads it.
      const closes = () => {
        if (printed.every(({ over }) => over)) child.emit('close', code, signal)
        else clock.after(1, program, closes)
      }
      clock.after(0, program, closes)
    })
  })
}

// Stopped after its time, or when it is called off.
function stop_asked(program: Program, child: ChildProcess, options: Options): void {
  const { clock } = program.computer
  const stop = () => child.kill(options.killSignal ?? 'SIGTERM')
  if (options.timeout !== undefined && options.timeout > 0) {
    clock.after(options.timeout, program, stop)
  }
  options.signal?.addEventListener('abort', () => {
    stop()
    clock.after(0, program, () => child.emit('error', Object.assign(
      new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' },
    )))
  }, { once: true })
}

export function spawn(
  program: Program,
  name: string,
  args: readonly string[],
  options: Options,
): ChildProcess {
  program.check()
  assert(name.length > 0, 'a program has a name')
  const { computer } = program
  const { clock } = computer
  const child = new ChildProcess(program, name)
  child.spawnargs = [name, ...args]
  const pipes = pipes_of(program, options.stdio)
  const stdout = pipes[1] === 'pipe' ? new Readable({ read: () => {} }) : null
  const stderr = pipes[2] === 'pipe' ? new Readable({ read: () => {} }) : null
  Object.assign(child, { stdout, stderr })

  const cwd = String(options.cwd ?? program.cwd)
  const found = program_found(program, name, options)
  // Where it stands itself it goes on standing, also when that folder was renamed or removed.
  const folder = options.cwd === undefined || computer.folder_there(cwd)
  const wrong = computer.start_refused(program, name) ?? (found instanceof Error ? found
    : folder ? null : Object.assign(file_error('ENOENT', `spawn ${name}`), { path: name }))
  if (wrong !== null) return start_failed(program, child, wrong, args, pipes[0])

  const printed: Carried[] = []
  const output = (pipe: Pipe, stream: Readable | null, fd: 1 | 2): Output => {
    if (pipe === 'ignore') return null
    if (pipe === 'inherit') return (bytes) => program.output(fd, bytes)
    if (pipe !== 'pipe') return pipe
    const carried = new Carried(clock, program, computer.network.pieces, (bytes) =>
      void stream!.push(bytes))
    printed.push(carried)
    return (bytes) => carried.write(bytes)
  }
  const started = computer.start(found as string, args, {
    name: program_name(name, args),
    env: options.env ?? program.globals_env(),
    cwd,
    parent: program,
    group: options.detached === true ? null : program.group,
    outputs: [output(pipes[1], stdout, 1), output(pipes[2], stderr, 2)],
    stdin: pipes[0] === 'pipe' ? 'open' : 'none',
  })
  child.pid = started.pid
  if (pipes[0] === 'pipe') child.stdin = input_made(program, started)
  clock.after(0, program, () => child.emit('spawn'))
  end_told(program, child, started, printed)
  stop_asked(program, child, options)
  return child
}

type Said = {
  pid: number
  status: number | null
  signal: string | null
  stdout: Buffer | string
  stderr: Buffer | string
  output: unknown[]
  error?: Error
}

// Asked and waited for at once: only for the stand-ins that answer.
export function spawn_sync(
  program: Program,
  name: string,
  args: readonly string[],
  options: Options,
): Said {
  program.check()
  const { computer } = program
  const text = (bytes: string | Uint8Array | undefined) => {
    const whole = Buffer.from(bytes ?? '')
    const { encoding } = options
    return encoding === undefined || encoding === 'buffer'
      ? whole : whole.toString(encoding as BufferEncoding)
  }
  const said = (status: number | null, out: Partial<Answer>, error?: Error, signal?: string) => {
    const [stdout, stderr] = [text(out.stdout), text(out.stderr)]
    return {
      pid: computer.pid_next(), status, signal: signal ?? null, stdout, stderr,
      output: [null, stdout, stderr], ...(error !== undefined && { error }),
    }
  }
  const found = program_found(program, name, options)
  const refused = computer.start_refused(program, name)
  if (refused !== null) return said(null, {}, refused)
  if (found instanceof Error) return said(null, {}, found)
  if (options.cwd !== undefined && !computer.folder_there(String(options.cwd))) {
    return said(null, {}, file_error('ENOENT', `spawnSync ${name}`))
  }
  const stand = computer.stand_at(found)
  if (stand?.answer === undefined) throw program.not_simulated(`waiting for ${name}`)
  const input = options.input === undefined ? null : Buffer.from(options.input)
  const answer = stand.answer({
    computer, file: found, args, env: options.env ?? program.globals_env(),
    cwd: String(options.cwd ?? program.cwd), input,
  })
  if (answer === null) {
    const late = Object.assign(new Error(`spawnSync ${name} ETIMEDOUT`), { code: 'ETIMEDOUT' })
    return said(null, {}, late, options.killSignal ?? 'SIGTERM')
  }
  const size = Buffer.byteLength(answer.stdout ?? '')
  if (size > (options.maxBuffer ?? buffer_bytes_max)) {
    const more = Object.assign(new Error(`spawnSync ${name} ENOBUFS`), { code: 'ENOBUFS' })
    return said(null, answer, more, options.killSignal ?? 'SIGTERM')
  }
  return said(answer.code, answer)
}

// What a program that only answers does when it is started and left to run.
export function stand_run(program: Program, stand: Stand): void {
  if (stand.live !== undefined) return stand.live(program)
  const { computer, options } = program
  const answer = stand.answer!({
    computer, file: options.argv[0]!, args: options.argv.slice(1), env: options.env,
    cwd: program.cwd, input: null,
  })
  if (answer === null) return
  computer.clock.after(computer.random.below(answer_ms_max), program, () => {
    if (answer.stdout !== undefined) program.output(1, Buffer.from(answer.stdout))
    if (answer.stderr !== undefined) program.output(2, Buffer.from(answer.stderr))
    program.finish({ code: answer.code, signal: null, error: null })
  })
}

type Told = (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) => void

export function child_process_module(program: Program) {
  const options_of = (rest: unknown[]): [string[], Options] => {
    const args = Array.isArray(rest[0]) ? rest[0] as string[] : []
    const options = (Array.isArray(rest[0]) ? rest[1] : rest[0]) as Options | undefined
    return [args.map(String), options ?? {}]
  }
  const execFile = (name: string, ...rest: unknown[]) => {
    const told = typeof rest.at(-1) === 'function' ? rest.pop() as Told : null
    const [args, options] = options_of(rest)
    const child = spawn(program, name, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
    const parts: { out: Buffer[]; err: Buffer[] } = { out: [], err: [] }
    const max = options.maxBuffer ?? buffer_bytes_max
    let size = 0
    let failure: Error | null = null
    let state: 'running' | 'told' = 'running'
    const text = (all: Buffer[]) => options.encoding === 'buffer'
      ? Buffer.concat(all) : Buffer.concat(all).toString('utf8')
    const tell = (error: Error | null) => {
      if (state === 'told') return
      state = 'told'
      told?.(error, text(parts.out), text(parts.err))
    }
    child.stdout!.on('data', (chunk: Buffer) => {
      size += chunk.length
      parts.out.push(chunk)
      if (size <= max) return
      failure = Object.assign(new RangeError('stdout maxBuffer length exceeded'), {
        code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      })
      child.kill(options.killSignal ?? 'SIGTERM')
    })
    child.stderr!.on('data', (chunk: Buffer) => void parts.err.push(chunk))
    child.once('error', tell)
    child.once('close', (code: number | null, signal: string | null) => {
      if (failure === null && code === 0) return tell(null)
      tell(failure ?? Object.assign(new Error(`Command failed: ${name} ${args.join(' ')}`), {
        code, signal, killed: child.killed, cmd: [name, ...args].join(' '),
      }))
    })
    return child
  }
  const execFileSync = (name: string, ...rest: unknown[]) => {
    const [args, options] = options_of(rest)
    const said = spawn_sync(program, name, args, options)
    if (said.error !== undefined) throw said.error
    if (said.status !== 0) throw Object.assign(new Error(`Command failed: ${name}`), said)
    return said.stdout
  }
  const module = {
    ChildProcess,
    spawn: (name: string, ...rest: unknown[]) => spawn(program, name, ...options_of(rest)),
    spawnSync: (name: string, ...rest: unknown[]) => spawn_sync(program, name, ...options_of(rest)),
    execFile,
    execFileSync,
    exec: () => {
      throw program.not_simulated('child_process.exec')
    },
    fork: () => {
      throw program.not_simulated('child_process.fork')
    },
  }
  return { ...module, default: module }
}
