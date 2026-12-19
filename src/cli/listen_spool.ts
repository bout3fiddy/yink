// The listener's spool. Some agent runtimes wake only when a child process exits, so the
// thing they wait on has to end with every request, while the listener must not: it holds the
// board's socket and a transcriber whose speech model is loaded. The two are given different
// lives. A listener that stays writes each request into a private directory as a file, and
// whiteboard-next is the child that exits: it hands over the oldest request, once.
//
// The board still holds every request and its state. The spool records only which requests
// have been handed to the agent, so a request the board replays is not handed over twice.
// The waiter reads files alone and needs no socket, so it runs where the network is closed.

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { process_alive } from '../server/server_state'
import { assert } from '../shared/assert'

// Requests remembered as handed over. Past it the oldest is forgotten, and a replay of one
// that old and still unfinished is handed over again: delivery is at least once.
export const spool_taken_max = 1024
const beat_ms = 1000
export const spool_stale_ms = 5000
export const spool_claim_stale_ms = 60_000
const wait_ms = 250
const id_pattern = /^[0-9a-f-]{36}$/
const claim_pattern = /^([1-9]\d{0,9}) ([0-9a-f-]{36})\n$/
const pid_pattern = /^[1-9]\d{0,9}$/
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

const ready_of = (directory: string) => path.join(directory, 'ready')
const claims_of = (directory: string) => path.join(directory, 'claims')
const taken_of = (directory: string) => path.join(directory, 'taken')
const claim_of = (directory: string, id: string) => path.join(claims_of(directory), `${id}.claim`)
const beat_of = (directory: string) => path.join(directory, 'listening')
const code_of = (error: unknown) => (error as NodeJS.ErrnoException).code

// Whether a listener is writing here: it touches one file every second while it lives.
export function spool_listening(directory: string, now_ms: number): boolean {
  assert(path.isAbsolute(directory), 'the spool is named whole')

  try {
    return now_ms - fs.statSync(beat_of(directory)).mtimeMs < spool_stale_ms
  } catch {
    return false
  }
}

// Take the spool for one listener, and say so until the returned function is called.
// Null when another listener is writing here.
export function spool_open(directory: string): (() => void) | null {
  assert(path.isAbsolute(directory), 'the spool is named whole')

  for (const part of [directory, ready_of(directory), claims_of(directory), taken_of(directory)]) {
    fs.mkdirSync(part, { recursive: true, mode: 0o700 })
  }

  if (spool_listening(directory, Date.now())) return null

  const beat = beat_of(directory)
  fs.writeFileSync(beat, `${process.pid}\n`, { mode: 0o600 })
  const timer = setInterval(() => {
    const now = new Date()
    fs.utimesSync(beat, now, now)
  }, beat_ms)

  return () => {
    clearInterval(timer)
    fs.rmSync(beat, { force: true })
  }
}

// Keep one request for the waiter, unless it was handed over already or is waiting now.
export function spool_put(directory: string, line: string): void {
  const { id, created_at_ms } = JSON.parse(line) as { id: string; created_at_ms: number }
  assert(id_pattern.test(id), 'a delivered request has a checked id')
  assert(Number.isSafeInteger(created_at_ms) && created_at_ms >= 0, 'and the time it was made')
  const kept = path.join(taken_of(directory), `${id}.json`)

  if (fs.existsSync(kept)) return

  // Oldest first by name. A link either makes the whole file appear or changes nothing.
  const name = `${String(created_at_ms).padStart(16, '0')}-${id}.json`
  const file = path.join(ready_of(directory), name)
  const draft = path.join(directory, `draft-${process.pid}`)
  fs.writeFileSync(draft, line, { mode: 0o600 })

  try {
    fs.linkSync(draft, file)
  } catch (error) {
    if (code_of(error) !== 'EEXIST') throw error
  } finally {
    fs.rmSync(draft, { force: true })
  }

  // A waiter may have taken it between the look above and the link.
  if (fs.existsSync(kept)) fs.rmSync(file, { force: true })

  taken_prune(directory)
}

function taken_prune(directory: string): void {
  claims_prune(directory, Date.now())
  const taken = taken_of(directory)
  const names = fs.readdirSync(taken)

  if (names.length <= spool_taken_max) return

  const aged = names.map((name) => {
    const file = path.join(taken, name)
    return { file, at_ms: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }
  })
  aged.sort((a, b) => a.at_ms - b.at_ms)

  for (const { file } of aged.slice(0, names.length - spool_taken_max)) {
    fs.rmSync(file, { force: true })
  }
}

type ClaimInfo = {
  readonly raw: string
  readonly mtime_ms: number
  readonly parsed: { readonly pid: number; readonly token: string } | null
}

function claim_inspect(file: string): ClaimInfo | null {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  if (stat === undefined) return null
  try {
    const raw = fs.readFileSync(file, 'utf8')
    const match = claim_pattern.exec(raw)
    const parsed = match === null ? null : { pid: Number(match[1]), token: match[2]! }
    return { raw, mtime_ms: stat.mtimeMs, parsed }
  } catch (error) {
    if (code_of(error) === 'ENOENT') return null
    throw error
  }
}

function claim_expired(held: ClaimInfo, now_ms: number): boolean {
  if (held.parsed === null) return now_ms - held.mtime_ms >= spool_stale_ms
  return !process_alive(held.parsed.pid) || now_ms - held.mtime_ms >= spool_claim_stale_ms
}

function claim_drop(file: string, mine: string): void {
  try {
    if (fs.readFileSync(file, 'utf8') === mine) fs.rmSync(file, { force: true })
  } catch (error) {
    if (code_of(error) !== 'ENOENT') throw error
  }
}

function lock_stale(lock: string, now_ms: number): boolean {
  const stat = fs.statSync(lock, { throwIfNoEntry: false })
  if (stat === undefined) return true
  try {
    const raw = fs.readFileSync(lock, 'utf8').trim()
    if (pid_pattern.test(raw) && !process_alive(Number(raw))) return true
  } catch (error) {
    if (code_of(error) === 'ENOENT') return true
    throw error
  }
  return now_ms - stat.mtimeMs >= spool_stale_ms
}

function reclaim_lock_acquire(lock: string, now_ms: number): boolean {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(lock, `${process.pid}\n`, { flag: 'wx', mode: 0o600 })
      return true
    } catch (error) {
      if (code_of(error) !== 'EEXIST') throw error
    }
    if (attempt === 1 || !lock_stale(lock, now_ms)) return false
    fs.rmSync(lock, { force: true })
  }
  return false
}

// Reclaim a claim whose waiter died or timed out, gated by a per-token lock so two waiters never
// unlink a newly acquired replacement claim.
function claim_reclaim(directory: string, id: string, claim: string, now_ms: number): boolean {
  const held = claim_inspect(claim)
  if (held === null) return true
  if (!claim_expired(held, now_ms)) return false

  const key = held.parsed?.token ?? 'corrupt'
  const lock = path.join(claims_of(directory), `${id}.reclaim-${key}`)
  if (!reclaim_lock_acquire(lock, now_ms)) return false
  try {
    const again = claim_inspect(claim)
    if (again !== null && again.raw === held.raw) fs.rmSync(claim, { force: true })
  } finally {
    fs.rmSync(lock, { force: true })
  }
  return true
}

function claim_acquire(directory: string, id: string, mine: string, now_ms: number): boolean {
  const claim = claim_of(directory, id)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(claim, mine, { flag: 'wx', mode: 0o600 })
      return true
    } catch (error) {
      if (code_of(error) !== 'EEXIST') throw error
    }
    if (attempt === 1 || !claim_reclaim(directory, id, claim, now_ms)) return false
  }
  return false
}

function claims_prune(directory: string, now_ms: number): void {
  const claims = claims_of(directory)
  let names: string[]
  try {
    names = fs.readdirSync(claims)
  } catch (error) {
    if (code_of(error) === 'ENOENT') return
    throw error
  }
  if (names.length === 0) return
  const ready_ids = new Set(fs.readdirSync(ready_of(directory)).map((name) => name.slice(17, -5)))
  for (const name of names) {
    const file = path.join(claims, name)
    if (name.includes('.reclaim-')) {
      if (lock_stale(file, now_ms)) fs.rmSync(file, { force: true })
      continue
    }
    if (!name.endsWith('.claim')) continue
    const id = name.slice(0, -6)
    const done = !ready_ids.has(id) || fs.existsSync(path.join(taken_of(directory), `${id}.json`))
    if (!id_pattern.test(id) || !done) continue
    const held = claim_inspect(file)
    if (held !== null && claim_expired(held, now_ms)) fs.rmSync(file, { force: true })
  }
}

function taken_record(file: string, kept: string, line: string): void {
  try {
    fs.linkSync(file, kept)
  } catch (error) {
    if (code_of(error) !== 'EEXIST') {
      if (code_of(error) !== 'ENOENT') throw error
      try {
        fs.writeFileSync(kept, line, { flag: 'wx', mode: 0o600 })
      } catch (write_error) {
        if (code_of(write_error) !== 'EEXIST') throw write_error
      }
    }
  }
  // Counted from the handing over, so that the oldest forgotten is the oldest handed over.
  const now = new Date()
  try {
    fs.utimesSync(kept, now, now)
  } catch (error) {
    if (code_of(error) !== 'ENOENT') throw error
  }
}

export type Taken = { line: string; done: () => void; release: () => void }

// Claim the oldest waiting request. An exclusive file in claims/ is the in-flight claim (reclaimed
// if its waiter dies); taken/ records only completed hand-overs so a dead waiter never hides a
// request from future waiters or board replays.
export function spool_take(directory: string, now_ms = Date.now()): Taken | null {
  assert(path.isAbsolute(directory), 'the spool is named whole')
  fs.mkdirSync(claims_of(directory), { recursive: true, mode: 0o700 })

  for (const name of fs.readdirSync(ready_of(directory)).sort()) {
    const id = name.slice(17, -5)

    if (!id_pattern.test(id)) continue

    const file = path.join(ready_of(directory), name)
    const kept = path.join(taken_of(directory), `${id}.json`)

    if (fs.existsSync(kept)) {
      fs.rmSync(file, { force: true })
      continue
    }

    const claim = claim_of(directory, id)
    const mine = `${process.pid} ${crypto.randomUUID()}\n`
    if (!claim_acquire(directory, id, mine, now_ms)) continue

    if (fs.existsSync(kept)) {
      fs.rmSync(file, { force: true })
      claim_drop(claim, mine)
      continue
    }

    let line: string
    try {
      line = fs.readFileSync(file, 'utf8')
    } catch (error) {
      claim_drop(claim, mine)
      if (code_of(error) === 'ENOENT') continue
      throw error
    }

    // A repeated callback must never release the next waiter's claim.
    let phase: 'claimed' | 'handed' | 'released' = 'claimed'
    const finish = (end: 'handed' | 'released') => {
      if (phase !== 'claimed') return
      phase = end
      if (end === 'handed') {
        taken_record(file, kept, line)
        fs.rmSync(file, { force: true })
      }
      claim_drop(claim, mine)
    }
    return { line, done: () => finish('handed'), release: () => finish('released') }
  }

  return null
}

// One watch on the spool for the whole wait. A watch opened for each turn of the wait is never
// wholly let go by the runtime, and a waiter left overnight fills the machine's table of open
// files. Watching is only for speed: where it is not to be had, the short wait finds the file.
type Watch = { changed: (signal: AbortSignal) => Promise<void>; close: () => void }

function spool_watch(directory: string): Watch {
  let wake: (() => void) | null = null
  let watcher: fs.FSWatcher | null = null

  try {
    watcher = fs.watch(ready_of(directory), () => wake?.())
    watcher.on('error', () => {})
  } catch {
    watcher = null
  }

  // Until something is written to the spool, the wait runs out, or the waiter is told to stop.
  const changed = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      assert(wake === null, 'one wait at a time')
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        wake = null
        resolve()
      }
      const timer = setTimeout(done, wait_ms)
      signal.addEventListener('abort', done, { once: true })
      wake = done
    })
  return { changed, close: () => watcher?.close() }
}

const fail = (code: string) => {
  process.stderr.write(`${code}\n`)
  return 1
}

const hand_over = (line: string) =>
  new Promise<boolean>((resolve) => {
    const stdout = fs.createWriteStream('', { fd: 1, autoClose: false })
    stdout.once('error', () => resolve(false))
    stdout.write(line, (error) => resolve(!error))
  })

export async function next_main(args: string[], help: string): Promise<number> {
  let values

  try {
    const options = { spool: { type: 'string' }, help: { type: 'boolean', short: 'h' } } as const
    values = parseArgs({ args, options }).values
  } catch {
    values = {}
  }

  if (values.help) {
    console.log(help)
    return 0
  }

  const directory = values.spool === undefined ? null : path.resolve(values.spool)

  if (directory === null || !fs.existsSync(ready_of(directory))) {
    return fail('usage_error: use whiteboard-next --spool <dir>, the --spool of a listener.')
  }

  const controller = new AbortController()
  const stop = () => controller.abort()

  for (const signal of signals) process.once(signal, stop)

  const watch = spool_watch(directory)

  try {
    return await next_wait(directory, controller.signal, watch)
  } finally {
    watch.close()
  }
}

async function next_wait(directory: string, signal: AbortSignal, watch: Watch) {
  while (!signal.aborted) {
    const taken = spool_take(directory)

    if (taken !== null) {
      if (await hand_over(taken.line)) {
        taken.done()
        return 0
      }

      taken.release()
      return fail('output_failed')
    }

    // What was waiting is handed over first, even after its listener has gone.
    if (!spool_listening(directory, Date.now())) return fail('listener_stopped')

    await watch.changed(signal)
  }

  return 0
}
