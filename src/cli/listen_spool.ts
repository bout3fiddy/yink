import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { process_alive } from '../server/server_state'
import { assert } from '../shared/assert'
import { file_forced, file_text_read, folder_check, folder_forced } from './context_files'

export const spool_taken_max = 1024
const beat_ms = 1000
export const spool_stale_ms = 5000
export const spool_claim_stale_ms = 60_000
const wait_ms = 250
const id_pattern = /^[0-9a-f-]{36}$/
const claim_pattern = /^([1-9]\d{0,9}) ([0-9a-f-]{36})\n$/
const pid_pattern = /^[1-9]\d{0,9}$/
const draft_pattern = /^([1-9]\d{0,9})-[0-9a-f-]{36}$/
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const spool_text_bytes_max = 1024 * 1024

const ready_of = (directory: string) => path.join(directory, 'ready')
const claims_of = (directory: string) => path.join(directory, 'claims')
const taken_of = (directory: string) => path.join(directory, 'taken')
const claim_of = (directory: string, id: string) => path.join(claims_of(directory), `${id}.claim`)
const beat_of = (directory: string) => path.join(directory, 'listening')
const drafts_of = (directory: string) => path.join(directory, 'drafts')
const code_of = (error: unknown) => (error as NodeJS.ErrnoException).code
const uptime_ms = () => Math.floor(os.uptime() * 1000)
const timestamp_ms_max = 8_640_000_000_000_000

function draft_write(directory: string, text: string, at_ms: number): string {
  const draft = path.join(drafts_of(directory), `${process.pid}-${crypto.randomUUID()}`)
  try {
    fs.writeFileSync(draft, text, { mode: 0o600, flag: 'wx' })
    const stamp = new Date(at_ms)
    fs.utimesSync(draft, stamp, stamp)
    file_forced(draft)
    return draft
  } catch (error) {
    fs.rmSync(draft, { force: true })
    throw error
  }
}

function file_create(directory: string, file: string, text: string, at_ms: number): boolean {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let draft = ''
    try {
      draft = draft_write(directory, text, at_ms)
    } catch (error) {
      if (code_of(error) === 'ENOENT' && attempt === 0) continue
      throw error
    }
    let linked = false
    try {
      try {
        fs.linkSync(draft, file)
        linked = true
      } catch (error) {
        const code = code_of(error)
        if (code === 'EEXIST') return false
        if (code === 'ENOENT' && attempt === 0) continue
        const unsupported =
          ['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP', 'EXDEV', 'EMLINK'].includes(code ?? '')
        const staged = fs.lstatSync(draft, { throwIfNoEntry: false }) !== undefined
        if (!unsupported || !staged) throw error
        if (fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined) return false
        fs.renameSync(draft, file)
        linked = true
      }
    } finally {
      fs.rmSync(draft, { force: true })
    }
    if (!linked) return false
    try {
      folder_forced(path.dirname(file))
    } catch {}
    return true
  }
  return false
}

function drafts_swept(directory: string): void {
  const drafts = drafts_of(directory)
  let names: string[]
  try {
    names = fs.readdirSync(drafts)
  } catch (error) {
    if (code_of(error) === 'ENOENT') return
    throw error
  }
  const up_now_ms = uptime_ms()
  for (const name of names) {
    const match = draft_pattern.exec(name)
    if (match === null) continue
    const alive = process_alive(Number(match[1]))
    const file = path.join(drafts, name)
    if (alive) {
      const stat = fs.statSync(file, { throwIfNoEntry: false })
      if (stat === undefined || up_now_ms - stat.mtimeMs < spool_claim_stale_ms) continue
    }
    fs.rmSync(file, { force: true })
  }
}

export function spool_listening(directory: string, up_now_ms: number): boolean {
  assert(path.isAbsolute(directory), 'the spool is named whole')

  try {
    const age_ms = Math.max(up_now_ms, uptime_ms()) - fs.statSync(beat_of(directory)).mtimeMs
    return age_ms >= 0 && age_ms < spool_stale_ms
  } catch {
    return false
  }
}

function spool_parts(directory: string): string[] {
  return [
    directory,
    ready_of(directory),
    claims_of(directory),
    taken_of(directory),
    drafts_of(directory),
  ]
}

function spool_existing_checked(directory: string): void {
  for (const folder of spool_parts(directory)) {
    if (fs.lstatSync(folder, { throwIfNoEntry: false }) !== undefined) folder_check(folder)
  }
}

function spool_private(directory: string): void {
  const folders = [
    directory,
    ready_of(directory),
    claims_of(directory),
    taken_of(directory),
    drafts_of(directory),
  ]
  for (const folder of folders) folder_check(folder)
}

function beat_reclaim(directory: string, beat: string, up_now_ms: number): boolean {
  const stat = fs.statSync(beat, { throwIfNoEntry: false })
  if (stat === undefined) return true
  const raw = file_text_read(beat, spool_text_bytes_max)
  const lock = path.join(claims_of(directory), 'listening.reclaim')
  if (!reclaim_lock_acquire(directory, lock, up_now_ms)) return false
  try {
    const again = fs.statSync(beat, { throwIfNoEntry: false })
    if (again === undefined) return true
    if (again.mtimeMs !== stat.mtimeMs || file_text_read(beat, spool_text_bytes_max) !== raw) {
      return false
    }
    if (spool_listening(directory, up_now_ms)) return false
    fs.rmSync(beat, { force: true })
    return true
  } finally {
    fs.rmSync(lock, { force: true })
  }
}

function beat_claim(directory: string, beat: string, mine: string, up_now_ms: number): boolean {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (file_create(directory, beat, mine, up_now_ms)) return true
    if (spool_listening(directory, up_now_ms)) return false
    if (attempt === 1 || !beat_reclaim(directory, beat, up_now_ms)) return false
  }
  return false
}

export function spool_open(directory: string): (() => void) | null {
  assert(path.isAbsolute(directory), 'the spool is named whole')
  spool_existing_checked(directory)

  for (const part of [directory, ready_of(directory), claims_of(directory), taken_of(directory)]) {
    fs.mkdirSync(part, { recursive: true, mode: 0o700 })
  }
  fs.mkdirSync(drafts_of(directory), { recursive: true, mode: 0o700 })
  spool_private(directory)

  drafts_swept(directory)
  const beat = beat_of(directory)
  const mine = `${process.pid} ${crypto.randomUUID()}\n`
  const up_now_ms = uptime_ms()
  if (!beat_claim(directory, beat, mine, up_now_ms)) return null

  const timer = setInterval(() => {
    const at_ms = uptime_ms()
    const stamp = new Date(at_ms)
    try {
      fs.utimesSync(beat, stamp, stamp)
    } catch (error) {
      if (code_of(error) !== 'ENOENT') throw error
      file_create(directory, beat, mine, at_ms)
    }
  }, beat_ms)

  return () => {
    clearInterval(timer)
    claim_drop(beat, mine)
  }
}

export function spool_put(directory: string, line: string): void {
  const { id, created_at_ms } = JSON.parse(line) as { id: string; created_at_ms: number }
  assert(id_pattern.test(id), 'a delivered request has a checked id')
  assert(Number.isSafeInteger(created_at_ms) && created_at_ms >= 0, 'and the time it was made')
  drafts_swept(directory)
  const kept = path.join(taken_of(directory), `${id}.json`)

  if (fs.existsSync(kept)) return

  const name = `${String(created_at_ms).padStart(16, '0')}-${id}.json`
  const file = path.join(ready_of(directory), name)
  file_create(directory, file, line, uptime_ms())

  if (fs.existsSync(kept)) fs.rmSync(file, { force: true })

  taken_prune(directory)
}

function taken_prune(directory: string): void {
  claims_prune(directory, uptime_ms())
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
  const raw = file_text_read(file, spool_text_bytes_max)
  if (raw === null) return null
  const match = claim_pattern.exec(raw)
  const parsed = match === null ? null : { pid: Number(match[1]), token: match[2]! }
  return { raw, mtime_ms: stat.mtimeMs, parsed }
}

function claim_expired(held: ClaimInfo, up_now_ms: number): boolean {
  const age_ms = Math.max(up_now_ms, uptime_ms()) - held.mtime_ms
  if (age_ms < 0) return true
  if (held.parsed === null) return age_ms >= spool_stale_ms
  return !process_alive(held.parsed.pid) || age_ms >= spool_claim_stale_ms
}

function claim_drop(file: string, mine: string): void {
  try {
    if (file_text_read(file, spool_text_bytes_max) === mine) fs.rmSync(file, { force: true })
  } catch (error) {
    if (code_of(error) !== 'ENOENT') throw error
  }
}

function lock_stale(lock: string, up_now_ms: number): boolean {
  const stat = fs.statSync(lock, { throwIfNoEntry: false })
  if (stat === undefined) return true
  const raw = file_text_read(lock, spool_text_bytes_max)
  if (raw === null) return true
  const held = raw.trim()
  if (pid_pattern.test(held) && !process_alive(Number(held))) return true
  const age_ms = Math.max(up_now_ms, uptime_ms()) - stat.mtimeMs
  return age_ms < 0 || age_ms >= spool_stale_ms
}

function reclaim_lock_acquire(directory: string, lock: string, up_now_ms: number): boolean {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (file_create(directory, lock, `${process.pid}\n`, uptime_ms())) return true
    if (attempt === 1 || !lock_stale(lock, up_now_ms)) return false
    fs.rmSync(lock, { force: true })
  }
  return false
}

function claim_reclaim(directory: string, id: string, claim: string, up_now_ms: number): boolean {
  const held = claim_inspect(claim)
  if (held === null) return true
  if (!claim_expired(held, up_now_ms)) return false

  const key = held.parsed?.token ?? 'corrupt'
  const lock = path.join(claims_of(directory), `${id}.reclaim-${key}`)
  if (!reclaim_lock_acquire(directory, lock, up_now_ms)) return false
  try {
    const again = claim_inspect(claim)
    if (again !== null && again.raw === held.raw) fs.rmSync(claim, { force: true })
  } finally {
    fs.rmSync(lock, { force: true })
  }
  return true
}

function claim_acquire(directory: string, id: string, mine: string, up_now_ms: number): boolean {
  const claim = claim_of(directory, id)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (file_create(directory, claim, mine, uptime_ms())) return true
    if (attempt === 1 || !claim_reclaim(directory, id, claim, up_now_ms)) return false
  }
  return false
}

function claims_prune(directory: string, up_now_ms: number): void {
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
      if (lock_stale(file, up_now_ms)) fs.rmSync(file, { force: true })
      continue
    }
    if (!name.endsWith('.claim')) continue
    const id = name.slice(0, -6)
    const done = !ready_ids.has(id) || fs.existsSync(path.join(taken_of(directory), `${id}.json`))
    if (!id_pattern.test(id) || !done) continue
    const held = claim_inspect(file)
    if (held !== null && claim_expired(held, up_now_ms)) fs.rmSync(file, { force: true })
  }
}

function taken_stamp_ms(directory: string): number {
  const taken = taken_of(directory)
  let newest = 0
  for (const name of fs.readdirSync(taken)) {
    const at_ms = fs.statSync(path.join(taken, name), { throwIfNoEntry: false })?.mtimeMs ?? 0
    if (at_ms > newest) newest = at_ms
  }
  const after = Math.floor(newest) + 1
  return Math.min(timestamp_ms_max, Math.max(uptime_ms(), after))
}

function taken_record(directory: string, kept: string, line: string): void {
  const stamp_ms = taken_stamp_ms(directory)
  if (file_create(directory, kept, line, stamp_ms)) return

  const prior = fs.statSync(kept, { throwIfNoEntry: false })?.mtimeMs ?? 0
  const at_ms = Math.min(timestamp_ms_max, Math.max(stamp_ms, Math.floor(prior) + 1))
  const stamp = new Date(at_ms)
  try {
    fs.utimesSync(kept, stamp, stamp)
  } catch (error) {
    if (code_of(error) !== 'ENOENT') throw error
  }
}

export type Taken = { line: string; done: () => void; release: () => void }

export function spool_take(directory: string, up_now_ms = uptime_ms()): Taken | null {
  assert(path.isAbsolute(directory), 'the spool is named whole')
  spool_existing_checked(directory)
  fs.mkdirSync(claims_of(directory), { recursive: true, mode: 0o700 })
  fs.mkdirSync(taken_of(directory), { recursive: true, mode: 0o700 })
  fs.mkdirSync(drafts_of(directory), { recursive: true, mode: 0o700 })
  spool_private(directory)
  drafts_swept(directory)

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
    if (!claim_acquire(directory, id, mine, up_now_ms)) continue

    if (fs.existsSync(kept)) {
      fs.rmSync(file, { force: true })
      claim_drop(claim, mine)
      continue
    }

    const line = file_text_read(file, spool_text_bytes_max)

    if (line === null) {
      claim_drop(claim, mine)
      continue
    }

    let phase: 'claimed' | 'handed' | 'released' = 'claimed'
    const finish = (end: 'handed' | 'released') => {
      if (phase !== 'claimed') return
      phase = end
      if (end === 'handed') {
        taken_record(directory, kept, line)
        fs.rmSync(file, { force: true })
      }
      claim_drop(claim, mine)
    }
    return { line, done: () => finish('handed'), release: () => finish('released') }
  }

  return null
}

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

  for (const signal of signals) process.on(signal, stop)

  const watch = spool_watch(directory)

  try {
    return await next_wait(directory, controller.signal, watch)
  } finally {
    for (const signal of signals) process.off(signal, stop)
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

    if (!spool_listening(directory, uptime_ms())) return fail('listener_stopped')

    await watch.changed(signal)
  }

  return 0
}
