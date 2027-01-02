import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { grant_open, grant_timer, type Grant } from '../server/grant'
import { worker_open, type Run as WorkerRun, type Worker } from '../server/supervisor'
import { process_alive } from '../server/server_state'
import { hearer_idle_ms_default } from '../shared/agent_idle'
import { assert, AssertionError } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { time_real } from '../shared/time'
import {
  request_text_valid,
  whiteboard_path,
  whiteboard_protocol,
  type Binding,
} from '../shared/whiteboard'
import { api_request } from './board_client'
import { ear_refresh } from './install_voice'
import { voice_fetch } from './whiteboard_voice'
import { voice_early_pattern } from '../shared/chat_voice'
import { binding_headers, leaked_text } from './whiteboard_scope'

export const transcriber_timeout_ms = 60_000
const told_tries_max = 6
const told_rest_ms = 500
const transcript_bytes_max = 64 * 1024
const extensions: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
}

export type Ear = (line: string) => Promise<string>

export function transcriber_usable(file: string): boolean {
  assert(typeof file === 'string', 'a transcriber is named by its path')

  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

export type Hearer = (file: string) => Promise<string | null>

const words_of = (printed: string) => {
  const words = printed.replace(/\s+/gu, ' ').trim()
  return words !== '' && request_text_valid(words) ? words : null
}

const staged_prefixes = ['board-ear-', 'board-early-', 'board-take-']
const staged_pid = /-([1-9]\d{0,7})-[A-Za-z0-9]{6}$/
const staged_young_ms = 60 * 60_000
const staged_wall_base_ms = Date.now() - performance.now()
const staged_wall_ms = () =>
  Math.min(Date.now(), Math.floor(staged_wall_base_ms + performance.now()))

function staged_held(directory: string, name: string): boolean {
  const found = staged_pid.exec(name)
  if (found !== null && !process_alive(Number(found[1]))) return false

  const stat = fs.lstatSync(directory, { throwIfNoEntry: false })
  return stat !== undefined && staged_wall_ms() - stat.mtimeMs < staged_young_ms
}

function staged_own(directory: string): boolean {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false })
  const uid = process.getuid?.()
  return stat !== undefined && stat.isDirectory() && (uid === undefined || stat.uid === uid)
}

export function staged_sweep(): void {
  let names: string[]

  try {
    names = fs.readdirSync(os.tmpdir())
  } catch {
    return
  }

  for (const name of names) {
    if (!staged_prefixes.some((prefix) => name.startsWith(prefix))) continue
    const directory = path.join(os.tmpdir(), name)

    try {
      if (!staged_held(directory, name) && staged_own(directory)) {
        fs.rmSync(directory, { recursive: true, force: true })
      }
    } catch {
    }
  }
}

export function staged_open(prefix: string): string {
  staged_sweep()
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-${process.pid}-`))
  const staged = path.join(directory, '.spool')
  fs.mkdirSync(staged, { mode: 0o700 })
  return staged
}

type EarOwner = AbortSignal | Grant

function owner_grant(owner: EarOwner, id: string): { grant: Grant; close: () => void } {
  if ('own' in owner) return { grant: owner, close: () => {} }

  const grant = grant_open({ kind: 'worker', id, time: time_real })
  if (owner.aborted) {
    grant.end()
    return { grant, close: () => {} }
  }
  const end = () => grant.end()
  owner.addEventListener('abort', end, { once: true })
  return {
    grant,
    close: () => {
      owner.removeEventListener('abort', end)
      grant.end()
    },
  }
}

export function hearer_each(program: string, owner: EarOwner): Hearer {
  assert(path.isAbsolute(program), 'the transcriber is named whole')
  return (file) => transcribed(program, file, owner)
}

function staying_spawn(
  program: string,
  on_line: (words: string | null) => void,
  on_close: () => void,
): ChildProcess {
  const born = spawn(program, [], { stdio: ['pipe', 'pipe', 'ignore'] })
  let printed = ''
  let closed = false
  const finish = () => {
    if (closed) return
    closed = true
    on_close()
  }
  born.stdout!.setEncoding('utf8')
  born.stdout!.on('data', (text: string) => {
    printed += text
    const end = printed.indexOf('\n')

    if (end < 0 && printed.length <= transcript_bytes_max) return

    const line = end < 0 ? '' : printed.slice(0, end)
    printed = end < 0 ? '' : printed.slice(end + 1)
    on_line(words_of(line))
  })
  born.stdin!.on('error', () => {})
  born.on('error', finish)
  born.on('close', finish)
  return born
}

type Warm = {
  run: WorkerRun
  child: ChildProcess
  idle_clear: (() => void) | null
  pending: ((words: string | null) => void) | null
  shedding: boolean
  stop: () => void
}

type StayingFirst = { file: string; done: (words: string | null) => void }

function staying_stop(slot: Warm, grant: Grant): void {
  if (slot.shedding || !grant.live) {
    slot.child.kill('SIGTERM')
    const done = slot.pending
    slot.pending = null
    done?.(null)
    return
  }
  slot.child.kill('SIGKILL')
  const done = slot.pending
  slot.pending = null
  done?.(null)
  slot.run.exited()
}

function staying_open(
  program: string,
  grant: Grant,
  idle_ms: number,
  first: StayingFirst,
  on_warm: (slot: Warm | null, replace?: Warm) => void,
): void {
  let initial: StayingFirst | null = first
  let worker_ref: Worker | null = null
  const shed = (slot: Warm) => {
    on_warm(null, slot)
    slot.shedding = true
    slot.stop()
  }
  const idle_arm = (slot: Warm) => {
    slot.idle_clear?.()
    slot.idle_clear = grant_timer(slot.run.grant, () => shed(slot), idle_ms)
  }
  worker_ref = worker_open(grant, 'voice', transcriber_timeout_ms, (run) => {
    const start_job = initial
    initial = null
    const slot: Warm = {
      run,
      child: undefined as unknown as ChildProcess,
      idle_clear: null,
      pending: start_job?.done ?? null,
      shedding: false,
      stop: () => worker_ref?.stop(),
    }
    const born = staying_spawn(
      program,
      (words) => {
        if (!run.grant.live || slot.pending === null) return
        const done = slot.pending
        slot.pending = null
        done(words)
        if (run.rest()) idle_arm(slot)
      },
      () => {
        const live = run.grant.live
        const done = slot.pending
        slot.pending = null
        if (live) on_warm(null, slot)
        run.exited()
        done?.(null)
      },
    )
    slot.child = born
    on_warm(slot)
    if (start_job !== null) born.stdin!.write(`${start_job.file}\n`)
    else if (run.rest()) idle_arm(slot)
    return () => staying_stop(slot, grant)
  })
  if (worker_ref === null) first.done(null)
}

export function hearer_staying(
  program: string,
  owner: EarOwner,
  idle_ms = hearer_idle_ms_default,
): Hearer {
  assert(path.isAbsolute(program), 'the transcriber is named whole')
  assert(idle_ms > 0, 'transcriber idle timeout is positive')
  const { grant } = owner_grant(owner, 'voice')
  let warm: Warm | null = null
  let turn: Promise<unknown> = Promise.resolve()
  const on_warm = (slot: Warm | null, replace?: Warm) => {
    if (slot !== null) warm = slot
    else if (warm === replace) warm = null
  }
  const hear = (file: string) =>
    new Promise<string | null>((done) => {
      if (warm !== null && warm.run.grant.live) {
        warm.idle_clear?.()
        warm.idle_clear = null
        warm.pending = done
        if (warm.run.step()) {
          warm.child.stdin!.write(`${file}\n`)
          return
        }
        warm.pending = null
        warm = null
      }
      staying_open(program, grant, idle_ms, { file, done }, on_warm)
    })

  return (file) => {
    assert(path.isAbsolute(file) && !file.includes('\n'), 'the recording is named on one line')
    const heard = turn.then(() => {
      if (!grant.live) return null
      ear_refresh()
      return hear(file)
    })
    turn = heard
    return heard
  }
}

function transcribed(program: string, file: string, owner: EarOwner): Promise<string | null> {
  assert(path.isAbsolute(file), 'the recording is named whole')
  const { grant, close } = owner_grant(owner, 'voice')
  if (!grant.live) {
    close()
    return Promise.resolve(null)
  }
  ear_refresh()

  return new Promise((resolve) => {
    let worker_ref: Worker | null = null
    const finish = (words: string | null) => {
      resolve(words)
      close()
    }
    worker_ref = worker_open(grant, 'voice', transcriber_timeout_ms, (run) => {
      const child = spawn(program, [file], { stdio: ['ignore', 'pipe', 'ignore'] })
      let out = ''
      let overflow = false
      child.stdout!.setEncoding('utf8')
      child.stdout!.on('data', (chunk: string) => {
        if (overflow) return
        out += chunk
        if (Buffer.byteLength(out, 'utf8') > transcript_bytes_max) {
          overflow = true
          worker_ref?.stop()
        }
      })
      child.on('error', () => {
        worker_ref?.stop()
        run.exited()
        finish(null)
      })
      child.on('close', (code) => {
        const live = run.grant.live
        const words = live && !overflow && code === 0 ? words_of(out) : null
        finish(words)
        if (!live) worker_ref?.stop()
        run.exited()
      })
      return () => {
        child.kill('SIGKILL')
        worker_ref?.stop()
        run.exited()
        finish(null)
      }
    })
    if (worker_ref === null) finish(null)
  })
}

export async function heard_or_abandoned(
  hearer: Hearer,
  file: string,
  signal: AbortSignal,
): Promise<string | null> {
  if (signal.aborted) return null
  let abandon = () => {}
  const abandoned = new Promise<null>((resolve) => {
    abandon = () => resolve(null)
  })
  signal.addEventListener('abort', abandon, { once: true })
  try {
    return await Promise.race([hearer(file), abandoned])
  } finally {
    signal.removeEventListener('abort', abandon)
  }
}

type Receipt = { kind: 'kept'; heard?: string } | { kind: 'conflict' } | { kind: 'failed' }

export function ear_open(
  binding: Binding,
  port: number,
  hearer: Hearer,
  signal: AbortSignal,
): Ear {
  assert(Number.isInteger(port) && port > 0, 'the board listens on a port')
  const query = `?protocol=${whiteboard_protocol}&${board_query(binding.session)}`
  const told = async (event: string, state: string, heard?: string): Promise<Receipt> => {
    const body = JSON.stringify({ event, state, heard })
    const route = `${whiteboard_path}ack${query}`
    for (let attempt = 1; ; attempt += 1) {
      const answer = await api_request(port, route, body, binding_headers(binding), signal)
      if (answer.kind === 'answer') {
        if (answer.status !== 200) {
          return answer.status === 409 ? { kind: 'conflict' } : { kind: 'failed' }
        }
        const kept = answer.body.heard
        return { kind: 'kept', ...(typeof kept === 'string' && { heard: kept }) }
      }
      if (signal.aborted || attempt === told_tries_max) return { kind: 'failed' }
      await rested(told_rest_ms * attempt, signal)
    }
  }

  return async (line) => {
    const request = JSON.parse(line) as { id: string; state: string; voice?: Said }

    if (!request.voice || request.voice.raw === true) return line

    const receipt = request.state === 'queued'
      ? await told(request.id, 'received')
      : { kind: 'kept' as const }
    if (receipt.kind === 'failed') return line
    const state = request.state === 'working' || receipt.kind === 'conflict'
      ? 'working'
      : 'received'
    const sound = await voice_fetch(binding, port, request.id, signal)

    if (sound === null) return line

    const directory = staged_open(`board-ear-${binding.session}`)
    const name = `${said_name(request.voice)}.${extensions[sound.type] ?? 'audio'}`
    const file = path.join(directory, name)

    try {
      fs.writeFileSync(file, sound.bytes, { mode: 0o600, flag: 'wx' })
      const transcript = await hearer(file)
      const words = transcript === null || leaked_text(transcript) ? null : transcript

      if (words === null) return `${JSON.stringify({ ...request, state })}\n`

      const kept = await told(request.id, state, words)
      if (kept.kind === 'conflict' && state === 'received') {
        const working = await told(request.id, 'working', words)
        if (working.kind === 'kept') {
          const heard = working.heard ?? words
          const said = leaked_text(heard) ? {} : { transcript: heard }
          return `${JSON.stringify({ ...request, state: 'working', ...said })}\n`
        }
      }
      if (kept.kind !== 'kept') return `${JSON.stringify({ ...request, state })}\n`
      const heard = kept.heard ?? words
      const said = leaked_text(heard) ? {} : { transcript: heard }
      return `${JSON.stringify({ ...request, state, ...said })}\n`
    } finally {
      fs.rmSync(path.dirname(directory), { recursive: true, force: true })
    }
  }
}

type Said = { type: string; early?: unknown; raw?: unknown }

function said_name(voice: Said | undefined): string {
  const early = voice?.early
  return typeof early === 'string' && voice_early_pattern.test(early) ? `voice-${early}` : 'said'
}

const early_retry_ms = 1000
const early_unknown_ms = 30_000

export async function voice_early_hear(
  binding: Binding,
  port: number,
  hearer: Hearer,
  signal: AbortSignal,
): Promise<void> {
  assert(Number.isInteger(port) && port > 0, 'the board listens on a port')
  const route = `${whiteboard_path}voice/hear?${board_query(binding.session)}`
  const base = `http://127.0.0.1:${port}${route}`
  let heard = { draft: '', pieces: 0 }

  while (!signal.aborted) {
    const url = `${base}&wait=1&draft=${heard.draft}&pieces=${heard.pieces}`
    const sound = await early_ask(url, binding, signal)

    if (typeof sound === 'number') {
      await rested(sound, signal)
      continue
    }

    if (sound === null) continue

    try {
      const directory = staged_open(`board-early-${binding.session}`)
      const name = `voice-${sound.draft}-so-far.${extensions[sound.type] ?? 'audio'}`
      const file = path.join(directory, name)

      try {
        fs.writeFileSync(file, sound.bytes, { mode: 0o600, flag: 'wx' })
        await heard_or_abandoned(hearer, file, signal)
      } finally {
        fs.rmSync(path.dirname(directory), { recursive: true, force: true })
      }
    } catch (error) {
      if (error instanceof AssertionError) throw error
      await rested(early_retry_ms, signal)
      continue
    }

    heard = { draft: sound.draft, pieces: sound.pieces }
  }
}

async function early_ask(url: string, binding: Binding, signal: AbortSignal) {
  let reply: Response

  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(20_000)])
    const headers = binding_headers(binding)
    reply = await fetch(url, { headers, redirect: 'error', signal: bounded })
  } catch {
    return signal.aborted ? null : early_retry_ms
  }

  if (reply.status === 204) return null

  const draft = reply.headers.get('x-voice-draft') ?? ''
  const pieces = Number(reply.headers.get('x-voice-pieces'))
  const type = reply.headers.get('content-type') ?? ''

  if (!reply.ok || !voice_early_pattern.test(draft) || !Number.isSafeInteger(pieces)) {
    await reply.body?.cancel().catch(() => {})
    return reply.status === 404 ? early_unknown_ms : early_retry_ms
  }

  let bytes: Buffer

  try {
    bytes = Buffer.from(await reply.arrayBuffer())
  } catch {
    return signal.aborted ? null : early_retry_ms
  }

  assert(bytes.length > 0, 'the board sends sound or no content')
  return { draft, pieces, type, bytes }
}

const rested = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
