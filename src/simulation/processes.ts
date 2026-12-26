// Shares pieces of work out to several processes. Each gets its next piece when it has told of the
// one before, so none waits for a slow one. A process that says nothing for too long hangs: it is
// stopped, its piece is told of as lost, and another takes over.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'

export type Shared<Piece, Told> = {
  // The file to run, and the words after it.
  readonly file: string
  readonly args: readonly string[]
  readonly pieces: Iterable<Piece>
  readonly count: number
  // What each process needs and one can make for all. It reads that by `given`.
  readonly given: unknown
  // How long a piece may be worked on, or each part of it that says that it begins.
  readonly work_ms_max: number
  // What came of a piece, or null when its process hung or died, and what it printed then.
  readonly told: (piece: Piece, told: Told | null, printed: string) => void
  // When all of it is over. A piece still worked on then is left, and nothing is told of it.
  readonly until_ms?: number
  // The most memory a piece may take, where there is little. Each has a process of its own then, so
  // that none pays for what another left behind.
  readonly memory_mb?: number
}

const prefix = '\u0001'
// Before what a process tells last: it has taken much memory, and another goes on in its place.
const prefix_last = '\u0002'
const printed_max = 4000
const mb = 1024 * 1024
// Above the first a process ends once its piece is done, and above the second at once.
export const memory_last = 2000 * mb
const memory_max = 3000 * mb
export const memory_words = 'It took too much memory.'
// A piece that waits for something that never comes does no work. It is ended after so many times
// as long as one may be worked on.
const waits_max = 6

export async function share_out<Piece, Told>(shared: Shared<Piece, Told>): Promise<void> {
  assert(shared.count >= 1 && shared.count <= 64, 'work is shared among a few')
  const pieces = shared.pieces[Symbol.iterator]()
  const given_file = nameless(JSON.stringify(shared.given))
  const working = new Set<Worker<Piece, Told>>()
  const started = () => {
    const process = new Worker(shared, given_file)
    working.add(process)
    return process
  }
  const stop = (process: Worker<Piece, Told>) => {
    working.delete(process)
    process.stop()
  }
  let over = false
  const end = shared.until_ms === undefined ? undefined : setTimeout(() => {
    over = true
    working.forEach(stop)
  }, Math.max(0, shared.until_ms - Date.now()))
  await Promise.all(Array.from({ length: shared.count }, async () => {
    for (let process: Worker<Piece, Told> | null = null; !over;) {
      const { done, value } = pieces.next()
      if (done) return process === null ? undefined : stop(process)
      const fresh: boolean = process === null
      process ??= started()
      let told = await process.give(value)
      // Some of the memory may have been taken by the pieces before it. Alone it says the same each
      // time.
      if (told === null && !fresh && !over && process.printed.includes(memory_words)) {
        stop(process)
        process = started()
        told = await process.give(value)
      }
      if (told === null && over) return
      shared.told(value, told, process.printed)
      if (told !== null && !process.last) continue
      stop(process)
      process = null
    }
  }))
  clearTimeout(end)
  fs.closeSync(given_file)
}

// A file that has lost its name: it stays for those who have it open, and is gone with the last
// of them, however they end.
function nameless(text: string): number {
  const name = `yink-simulation-${process.pid}-${Date.now()}`
  const file = path.join(fs.realpathSync(os.tmpdir()), name)
  const open = fs.openSync(file, 'wx+', 0o600)
  fs.unlinkSync(file)
  fs.writeFileSync(open, text)
  return open
}

// The place of that file among those a process has open, after what it reads and prints.
const given_at = 3
export function given<Given>(): Given {
  const bytes = Buffer.alloc(fs.fstatSync(given_at).size)
  // Several read it at once, so each says where.
  for (let at = 0; at < bytes.length;) {
    const count = fs.readSync(given_at, bytes, at, bytes.length - at, at)
    assert(count > 0, 'what is given is there to its end')
    at += count
  }
  return JSON.parse(bytes.toString('utf8')) as Given
}

class Worker<Piece, Told> {
  printed = ''
  // It has told of its last piece.
  last = false
  private readonly child
  private readonly lines: Promise<void>
  private heard: ((told: Told | null) => void) | null = null
  private ended = false

  constructor(shared: Shared<Piece, Told>, given_file: number) {
    // With little memory it looks more often for what is no longer used.
    const smol = shared.memory_mb === undefined ? [] : ['--smol']
    this.child = Bun.spawn([process.execPath, ...smol, shared.file, ...shared.args], {
      stdio: ['pipe', 'pipe', 'pipe', given_file],
      env: {
        ...process.env, NODE_ENV: 'test', [work_ms_name]: String(shared.work_ms_max),
        [memory_name]: String(shared.memory_mb ?? 0),
      },
    })
    const told = this.listen(this.child.stdout, (line) => {
      if (line.startsWith(prefix_last)) this.last = true
      if (line.startsWith(prefix) || this.last) this.heard?.(JSON.parse(line.slice(1)) as Told)
      else this.print(line)
    })
    // What it was stopped for comes on the other one.
    const failed = this.listen(this.child.stderr, (line) => this.print(line))
    this.lines = Promise.all([told, failed]).then(() => {
      this.ended = true
      this.heard?.(null)
    })
  }

  private print(line: string): void {
    this.printed = `${this.printed}${line}\n`.slice(-printed_max)
  }

  private async listen(stream: ReadableStream<Uint8Array>, line: (text: string) => void) {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let rest = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const lines = (rest + decoder.decode(value, { stream: true })).split('\n')
      rest = lines.pop()!
      lines.forEach(line)
    }
    if (rest !== '') line(rest)
  }

  async give(piece: Piece): Promise<Told | null> {
    if (this.ended) return null
    const told = new Promise<Told | null>((heard) => this.heard = heard)
    this.child.stdin.write(`${JSON.stringify(piece)}\n`)
    void this.child.stdin.flush()
    const answer = await told
    this.heard = null
    return answer
  }

  stop(): void {
    this.child.kill('SIGKILL')
    void this.lines
  }
}

// Looks after the process from a thread of its own, so that a piece that never ends cannot keep
// it from that. When whoever gives the pieces is gone, however it ended, nobody hears what comes
// of them, and the process stops. So does one that takes more and more memory. The work of a
// piece is counted by the time the processor gave to it, which other programs do not lengthen, and
// how long it waits by the looks, as the computer may sleep between two.
const look_ms = 500
const work_ms_name = 'SIMULATION_WORK_MS_MAX'
// None when it is 0.
const memory_name = 'SIMULATION_MEMORY_MB'
const guard = (parent: number, work_ms_max: number, memory_max: number) => `
  const there = () => {
    try { return process.kill(${parent}, 0) } catch { return false }
  }
  const worked_ms = () => {
    const { user, system } = process.cpuUsage()
    return (user + system) / 1000
  }
  let begun_ms = null
  let looks = 0
  onmessage = ({ data }) => {
    begun_ms = data === 'begun' ? worked_ms() : null
    looks = 0
  }
  setInterval(() => {
    const bytes = process.memoryUsage.rss()
    const work_ms = begun_ms === null ? 0 : worked_ms() - begun_ms
    looks += 1
    const waits = begun_ms !== null && looks * ${look_ms} > ${waits_max * work_ms_max}
    const heard = there()
    if (heard && bytes < ${memory_max} && work_ms < ${work_ms_max} && !waits) return
    const reason = bytes < ${memory_max} ? '' : '${memory_words} '
    const words = reason + 'It was stopped after ' + Math.round(work_ms) + ' ms of work in ' +
      looks * ${look_ms} + ' ms, with ' + Math.round(bytes / ${mb}) + ' MB.\\n'
    if (heard) require('fs').writeSync(2, words)
    process.kill(process.pid, 'SIGKILL')
  }, ${look_ms})
  postMessage('on')`

// Gives what tells the guard that a piece has begun or is done.
async function guarded(memory: number): Promise<(told: 'begun' | 'done') => void> {
  const work_ms_max = Number(process.env[work_ms_name])
  assert(work_ms_max > 0, 'a piece may be worked on for some time')
  const code = guard(process.ppid, work_ms_max, memory === 0 ? memory_max : memory)
  const thread = new globalThis.Worker(URL.createObjectURL(new Blob([code])))
  // One that has not begun by then would wait for the first piece to end.
  await new Promise<void>((begun) => thread.onmessage = () => begun())
  return (told) => thread.postMessage(told)
}

// The other side: does each piece as it comes. One made of several parts says as each begins.
export async function pieces_do<Piece, Told>(
  work: (piece: Piece, part_begins: () => void) => Promise<Told>,
) {
  const memory = Number(process.env[memory_name]) * mb
  const tell_guard = await guarded(memory)
  const lines: string[] = []
  let came = () => {}
  let rest = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (text: string) => {
    const all = (rest + text).split('\n')
    rest = all.pop()!
    lines.push(...all)
    came()
  })
  process.stdin.on('end', () => process.exit(0))
  for (;;) {
    const line = lines.shift()
    if (line === undefined) {
      await new Promise<void>((next) => came = next)
      continue
    }
    tell_guard('begun')
    const told = await work(JSON.parse(line) as Piece, () => tell_guard('begun'))
    tell_guard('done')
    const last = memory > 0 || process.memoryUsage.rss() > memory_last
    process.stdout.write(`${last ? prefix_last : prefix}${JSON.stringify(told)}\n`)
  }
}
