// What a host runs against the shared scene of a native board: read every record with the
// hash of its bytes, and write one edit that the board applies whole or not at all. An edit may
// change any record, the person's own strokes included, from the bytes the host read. The
// person's Undo on the iPad takes an edit back as one step; the host has no undo of its own.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { artifact_name } from '../shared/artifact'
import { assert } from '../shared/assert'
import { picture_bytes_max, picture_hash_of, picture_route } from '../shared/board_picture'
import { board_query } from '../shared/board_session'
import {
  native_edit_bytes_max,
  native_request_id_pattern,
  native_route_edit,
  native_route_scene,
  scene_operations_max,
  sequence_valid,
} from '../shared/native_scene'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import { page_id_pattern } from '../shared/take'
import type { SceneRecord } from './board_context'
import { error_reason } from '../shared/error_reason'
import { record_hash_pattern } from '../server/native_room_view'
import { api_request, type ApiAnswer } from './board_client'
import { data_directory } from './board_process'
import {
  output_directory,
  output_directory_root,
  output_native_folders,
  unconfirmed,
  type Options,
} from './commands'
import { file_text_read, folder_make, folder_use, text_write } from './context_files'
import { exit_codes, failure, success, type Outcome } from './output'
import { file_read_bounded, stdin_read_bounded } from './proposal_reader'
import { binding_headers } from './whiteboard_scope'

const scene_help = 'yink whiteboard-scene --help'
const edit_help = 'yink whiteboard-edit --help'
const picture_help = 'yink whiteboard-picture --help'
const scene_check = 'yink whiteboard-scene --binding <file> --json'

export type SceneRead = {
  session: string
  base_sequence: number
  records: SceneRecord[]
  hashes: Record<string, string>
  view_controls: unknown
}

// The whole scene as the board holds it now, or why it could not be read.
export async function scene_fetch(port: number, binding: Binding): Promise<SceneRead | Outcome> {
  const route = `${whiteboard_path}${native_route_scene}?${board_query(binding.session)}`
  const answer = await api_request(port, route, null, binding_headers(binding))

  if (answer.kind !== 'answer' || answer.status !== 200) return refusal(answer, scene_help)

  const { session, base_sequence, records, hashes, view_controls } = answer.body

  if (
    session !== binding.session ||
    !sequence_valid(base_sequence) ||
    !Array.isArray(records) ||
    typeof hashes !== 'object' ||
    hashes === null
  ) {
    return failure('invalid_response', 'Unexpected response from the board.', {
      action: 'ask_human',
      message: 'Update the board and the CLI together.',
    })
  }

  const hashed = hashes as Record<string, string>
  return { session, base_sequence, records, hashes: hashed, view_controls }
}

export async function native_scene(
  port: number,
  binding: Binding,
  options: Options,
  output_root = output_directory_root,
) {
  const whole = await scene_fetch(port, binding)

  if ('kind' in whole) return whole

  // Only an area needs the page geometry and tldraw's stroke decoder.
  const scene = options.area === undefined ? whole
    : (await import('./whiteboard_map')).scene_part(whole, options.area, options.page)

  if ('kind' in scene) return scene

  const { session, base_sequence, records } = scene
  const custom = options.out ?? null
  const file = custom ?? scene_path(binding.session, base_sequence, output_root)
  if (custom === null) {
    folder_make(output_native_folders(binding.session, output_root), (held) => {
      json_write_atomic(path.join(held, path.basename(file)), scene)
    })
    outputs_prune(file, Date.now(), path.join(data_directory(), 'agents'))
  } else {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      json_write_atomic(file, scene)
    } catch {
      return failure('scene_not_saved', 'The scene could not be saved.', {
        action: 'fix_usage',
        command: 'yink whiteboard-scene --out <file>',
      })
    }
  }

  const part = options.area === undefined ? {} : { area: options.area, page: scene_page(scene) }
  const data = { session, base_sequence, records_count: records.length, scene_path: file, ...part }
  const human = `Scene at base ${base_sequence}: ${records.length} records.\n${file}`
  return success('scene_read', human, file, data)
}

const scene_page = (scene: SceneRead) => scene.records.find((r) => r.typeName === 'page')?.id

// An edit is read from its file, or from the command's own input when the file is "-", so an
// edit is written and applied in one step.
function edit_read(file: string) {
  assert(file !== '', 'an edit is read from somewhere')
  return file === '-'
    ? stdin_read_bounded(native_edit_bytes_max)
    : file_read_bounded(file, native_edit_bytes_max)
}

export async function native_edit(port: number, binding: Binding, options: Options) {
  if (!options.file) return usage('Name the edit file with --file <path>.')

  const read = await edit_read(options.file)

  if (read.kind === 'too_large')
    return usage(`Keep the edit file to ${native_edit_bytes_max} bytes.`)

  if (read.kind === 'unreadable') return usage('The edit file cannot be read.')

  let value: unknown

  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(read.bytes))
  } catch {
    return usage('The edit file is not JSON.')
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return usage('The edit file is one JSON object.')
  }

  // Without a request id, the file's own bytes name the request: running the same file again
  // is a retry, answered from the board's journal and never applied twice.
  // An edit says only the lists it uses: the board is sent all three.
  const lists = { adds: [], updates: [], deletes: [] }
  const fields: Record<string, unknown> = { ...lists, ...(value as Record<string, unknown>) }
  const request_id = fields.request_id ?? `file-${digest(read.bytes)}`

  if (typeof request_id !== 'string' || !native_request_id_pattern.test(request_id)) {
    return usage('request_id is 8 to 64 letters, digits, - or _.')
  }

  // A dry run is the same edit, decided by the board against the scene as it stands, and
  // not written: its request id is not used up.
  const dry = options.dry_run === true
  const body = JSON.stringify({ ...fields, request_id, ...(dry && { dry_run: true }) })
  const route = `${whiteboard_path}${native_route_edit}?${board_query(binding.session)}`
  const answer = await api_request(port, route, body, binding_headers(binding))
  if (answer.kind !== 'answer' || answer.status >= 500) {
    return dry ? refusal(answer, edit_help) : unconfirmed(scene_check)
  }
  if (answer.status !== 200) return refusal(answer, edit_help)

  const { session, result, sequence, minted, hashes, base_sequence } = answer.body

  if (
    session !== binding.session ||
    !['written', 'replayed', 'unchanged', 'checked'].includes(String(result)) ||
    (result === 'checked' && !dry) ||
    (result === 'written' && dry) ||
    !next_valid(hashes, base_sequence)
  ) {
    if (!dry) return unconfirmed(scene_check)
    return failure('invalid_response', 'Unexpected response from the board.', {
      action: 'ask_human', message: 'Update the board and the CLI together.',
    })
  }

  // A board started before it said hashes and the next base answers without them.
  const next = base_sequence === undefined ? {} : { hashes, base_sequence }
  const data = { session, result, sequence, minted, request_id, ...next }
  const human =
    result === 'checked'
      ? 'The edit fits the scene as it stands. Nothing was written.'
      : result === 'unchanged'
        ? 'Nothing to change.'
        : `Revision ${String(sequence)}.`
  return success(`edit_${String(result)}`, human, String(sequence ?? ''), data)
}

// The hash of each record an edit put, by id, and the base for the next edit; or neither.
function next_valid(hashes: unknown, base_sequence: unknown): boolean {
  if (hashes === undefined && base_sequence === undefined) return true

  if (!sequence_valid(base_sequence) || typeof hashes !== 'object' || hashes === null) return false

  const entries = Object.entries(hashes)
  const named = (id: string) => ['shape:', 'binding:', 'page:'].some((kind) => id.startsWith(kind))
  const valid = entries.every(([id, hash]) => named(id) && record_hash_pattern.test(String(hash)))
  return valid && entries.length <= scene_operations_max
}

// Hand the board a PNG to keep. What comes back names it, with an image shape of it at its
// own size for the edit that places it.
export async function native_picture(port: number, binding: Binding, options: Options) {
  if (!options.file) return usage('Name the picture with --file <picture.png>.', picture_help)

  const read = file_read_bounded(options.file, picture_bytes_max)

  if (read.kind === 'too_large') {
    return usage(`Keep the picture to ${picture_bytes_max} bytes.`, picture_help)
  }

  if (read.kind === 'unreadable') return usage('The picture cannot be read.', picture_help)

  const page = options.page ?? null

  if (page !== null && !page_id_pattern.test(page)) {
    return usage('Name the page with --page <page:id>, from whiteboard-scene.', picture_help)
  }

  const png = Buffer.from(read.bytes).toString('base64')
  const body = JSON.stringify(page === null ? { png } : { png, page })
  const route = `${whiteboard_path}${picture_route}?${board_query(binding.session)}`
  const answer = await api_request(port, route, body, binding_headers(binding))
  if (answer.kind !== 'answer' || answer.status >= 500) return unconfirmed(scene_check)

  if (answer.status !== 200) return refusal(answer, picture_help)

  const { session, hash, asset_id, width, height, bytes } = answer.body
  const sized = [width, height].every((side) => Number.isInteger(side) && Number(side) >= 1)

  if (session !== binding.session || picture_hash_of(asset_id) !== hash || !sized) {
    return unconfirmed(scene_check)
  }

  const shape = picture_shape(String(asset_id), Number(width), Number(height), page ?? 'page:page')
  shape.meta = { filename: artifact_name(options.file, String(hash), 'png') }
  const data = { session, hash, asset_id, width, height, bytes, shape }
  const human = `Kept ${String(width)} by ${String(height)} as ${String(asset_id)}.`
  return success('picture_kept', human, String(asset_id), data)
}

// An image shape of a picture at its own size, for the adds of an edit.
function picture_shape(asset_id: string, width: number, height: number, page: string) {
  assert(picture_hash_of(asset_id) !== null, 'the shape names a kept picture')
  assert(page_id_pattern.test(page), 'the shape goes on a page')
  assert(width >= 1 && height >= 1, 'a picture has a size')
  return {
    id: 'shape:new-picture',
    typeName: 'shape',
    type: 'image',
    parentId: page,
    index: 'a1',
    x: 0,
    y: 0,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      assetId: asset_id,
      w: width,
      h: height,
      playing: true,
      url: '',
      crop: null,
      flipX: false,
      flipY: false,
      altText: '',
    },
  }
}

function scene_path(
  session: string,
  base_sequence: number,
  root = output_directory_root,
): string {
  assert(sequence_valid(base_sequence), 'a scene is read at a base')

  const directory = path.join(output_directory(session, root), 'native')
  const file = path.join(directory, `scene-${base_sequence}-${Date.now()}.json`)
  assert(path.isAbsolute(file), 'a scene path is absolute')
  return file
}

// Each read of a scene writes a file of it, and a busy board wrote hundreds a day. A scene is
// kept while an agent may still be building an edit from it, and the newest always; the files
// of boards that wrote nothing for days go too, an hour apart at most. So do pictures an agent
// had rendered, a day after, and the logs of agent hosts, a week after their last line once
// their hosts have ended: one of each is left by every render and every start of a host.
export const scene_kept_ms = 30 * 60_000
export const outputs_kept_ms = 2 * 24 * 3_600_000
export const render_kept_ms = 24 * 3_600_000
export const agent_log_kept_ms = 7 * 24 * 3_600_000

const wall_base_ms = Date.now() - performance.now()
const clock_file = '.clock'
const clock_bytes_max = 256

function monotonic_wall_ms(): number {
  return Math.floor(wall_base_ms + performance.now())
}

function uptime_ms(): number {
  return Math.floor(os.uptime() * 1000)
}

function clock_anchor_read(file: string): { wall_ms: number; up_ms: number } | null {
  const text = file_text_read(file, clock_bytes_max)
  if (text === null) return null

  try {
    const value = JSON.parse(text) as { wall_ms?: unknown; up_ms?: unknown } | null
    const wall = value?.wall_ms
    const up = value?.up_ms
    const whole = (n: unknown): n is number =>
      typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
    return whole(wall) && whole(up) ? { wall_ms: wall, up_ms: up } : null
  } catch {
    return null
  }
}

function anchored_now_ms(sessions: string, wall_now: number): number {
  try {
    return folder_use([path.dirname(sessions), 'sessions'], (held) => {
      const file = path.join(held, clock_file)
      const up = uptime_ms()
      const prior = clock_anchor_read(file)
      if (prior === null || up < prior.up_ms) {
        text_write(file, JSON.stringify({ wall_ms: wall_now, up_ms: up }))
        return wall_now
      }
      return Math.min(wall_now, prior.wall_ms + up - prior.up_ms)
    })
  } catch {
    return wall_now
  }
}

export function outputs_prune(written: string, now_ms: number, agents: string | null): void {
  const directory = path.dirname(written)
  const base = path.basename(written)
  assert(/^(?:scene|render|bundle)-/u.test(base), 'only outputs are pruned beside')
  assert(agents === null || path.isAbsolute(agents), 'agent logs are named by their full path')
  const sessions = path.dirname(path.dirname(directory))
  const wall_now = Math.min(now_ms, monotonic_wall_ms())
  const now = path.basename(sessions) === 'sessions'
    ? anchored_now_ms(sessions, wall_now)
    : wall_now
  if (!native_prune(directory, now, base)) return

  if (path.basename(sessions) !== 'sessions') return

  const current = path.basename(path.dirname(directory))
  let swept = false
  try {
    folder_use([path.dirname(sessions), 'sessions'], (held_sessions) => {
      const marker = path.join(held_sessions, '.pruned')
      if (now - mtime_ms(marker) < 3_600_000) return

      swept = true
      text_write(marker, '')
      for (const name of fs.readdirSync(held_sessions).slice(0, 20_000)) {
        if (name === current || !/^[0-9a-f]{16}$/u.test(name)) continue
        const board = path.join(held_sessions, name)
        if (!fs.lstatSync(board, { throwIfNoEntry: false })?.isDirectory()) continue

        if (now - newest_ms(board) > outputs_kept_ms) {
          fs.rmSync(board, { recursive: true, force: true })
        } else {
          try {
            folder_use([board, 'native'], (held) => prune_held(held, now))
          } catch {
            // Link or missing native folder: leave it alone.
          }
        }
      }
    })
  } catch {
    return
  }

  if (swept && agents !== null) agent_logs_prune(agents, now)
}

// The pictures a render left in a board's folder of outputs, a day after each was made, and, in the
// folder just written to, its older scenes. False when there is no such folder, or a link is in its
// place, the board's, or sessions: that leads to files that are not ours to remove.
function native_prune(directory: string, now_ms: number, written?: string): boolean {
  assert(path.isAbsolute(directory), 'outputs are pruned by their full path')
  const board = path.dirname(directory)
  const parent = path.dirname(board)
  const folders =
    path.basename(parent) === 'sessions'
      ? [path.dirname(parent), 'sessions', path.basename(board), path.basename(directory)]
      : [board, path.basename(directory)]

  try {
    folder_use(folders, (held) => prune_held(held, now_ms, written))
    return true
  } catch {
    return false
  }
}

function prune_held(held: string, now_ms: number, written?: string): void {
  const names = names_read(held)
  const newest = scene_newest(held, names)
  for (const name of names) {
    const scene = /^scene-\d+-\d+\.json(?:\.\d+\.tmp)?$/u.test(name)
    const picture = /^(?:render|bundle)-\d+-\d+\.png(?:\.\d+\.partial)?$/u.test(name)

    if (name === written || name === newest || !(scene || picture)) continue

    const file = path.join(held, name)
    const kept_ms = scene ? scene_kept_ms : render_kept_ms
    if (now_ms - mtime_ms(file) > kept_ms) fs.rmSync(file, { force: true })
  }
}

// The newest finished scene, by when it was made: that one is kept whatever its age.
function scene_newest(held: string, names: readonly string[]): string | undefined {
  const finished = /^scene-\d+-\d+\.json$/u
  let newest: string | undefined
  let newest_ms = -Infinity
  for (const name of names) {
    if (!finished.test(name)) continue
    const info = fs.lstatSync(path.join(held, name), { throwIfNoEntry: false })
    if (!info?.isFile()) continue
    if (info.mtimeMs > newest_ms) {
      newest = name
      newest_ms = info.mtimeMs
    }
  }
  return newest
}

// The log of each agent host, `<board>-<pid>.log`, a week after its last line, once that host
// has ended: a host that runs on keeps its log, however quiet. A link in its place, or in its
// parent's, leads to files that are not ours to remove.
function agent_logs_prune(directory: string, now_ms: number): void {
  assert(path.isAbsolute(directory), 'agent logs are pruned by their full path')
  const parent = path.dirname(directory)
  const folders = parent === directory ? [directory] : [parent, path.basename(directory)]

  try {
    folder_use(folders, (held) => agent_logs_held(held, now_ms))
  } catch {
    // Missing folder, or a link in its path: leave it alone.
  }
}

function agent_logs_held(held: string, now_ms: number): void {
  for (const name of names_read(held)) {
    const pid = /^[0-9a-f]{16}-(\d{1,10})\.log$/u.exec(name)?.[1]
    if (pid === undefined) continue

    const file = path.join(held, name)
    const info = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!info?.isFile()) continue

    const state = now_ms - info.mtimeMs <= agent_log_kept_ms ? 'retained'
      : process_running(Number(pid)) ? 'protected' : 'eligible'
    if (state === 'eligible') fs.rmSync(file, { force: true })
  }
}

// Whether a process of this id runs, as far as this computer says: one that runs as another
// user counts too.
function process_running(pid: number): boolean {
  assert(Number.isSafeInteger(pid), 'a process is named by its id')

  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// The names in a folder, as many as a prune looks at, or none when there is no such folder.
function names_read(directory: string): string[] {
  try {
    return fs.readdirSync(directory).slice(0, 10_000)
  } catch {
    return []
  }
}

function mtime_ms(file: string): number {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return 0
  }
}

// When anything in a board's folder last changed: the folder or one of its own.
function newest_ms(directory: string): number {
  let newest = mtime_ms(directory)

  try {
    for (const entry of fs.readdirSync(directory).slice(0, 1000)) {
      newest = Math.max(newest, mtime_ms(path.join(directory, entry)))
    }
  } catch {
    // Gone already.
  }

  return newest
}

function json_write_atomic(file: string, value: object): void {
  text_write(file, `${JSON.stringify(value, null, 2)}\n`)
  assert(fs.statSync(file).size > 0, 'the scene file was written')
}

export function digest(bytes: Uint8Array): string {
  const hex = createHash('sha256').update(bytes).digest('hex').slice(0, 40)
  assert(hex.length === 40, 'a digest names a request')
  return hex
}

function usage(message: string, help = edit_help): Outcome {
  return failure('usage_error', message, { action: 'fix_usage', command: help })
}

// The board's own code and sentence, with the next step for the ones a host can act on.
export function refusal(answer: ApiAnswer, help: string): Outcome {
  if (answer.kind === 'unreachable') {
    return failure(
      'not_running',
      'The board is not answering.',
      { action: 'ask_human', message: 'Check the board daemon on the computer.' },
      exit_codes.not_running,
    )
  }

  const { code, message } = answer.body
  const known = typeof code === 'string' && /^[a-z_]+$/.test(code) ? code : 'request_failed'
  const sentence = typeof message === 'string' && message.endsWith('.') ? message : 'Refused.'
  const errors = Array.isArray(answer.body.errors) ? answer.body.errors.slice(0, 8) : []
  const reason = typeof answer.body.reason === 'string' ? error_reason(answer.body.reason) : null
  const named = [
    ...conflicts_named(answer.body.conflicts),
    ...errors.map(String),
    ...(reason === null ? [] : [reason]),
  ]
  const detail = named.length === 0 ? '' : ` ${named.join('; ').slice(0, 2000)}.`
  const found = refusal_found(answer.body, reason)
  const missing = Array.isArray(found.missing) && found.missing.length > 0

  // Records a delete would leave behind are named with their hashes: delete them as well.
  if (missing || !['conflict', 'diverged', 'replay_expired', 'invalid_base'].includes(known)) {
    const next = { action: 'fix_usage', command: help } as const
    const exit_code = missing ? exit_codes.conflict : exit_codes.failure
    return failure(known, `${sentence}${detail}`, next, exit_code, found)
  }

  const scene = 'yink whiteboard-scene --binding <file> --json'
  const next = { action: 'run', command: scene } as const
  return failure(known, `${sentence}${detail}`, next, exit_codes.conflict, found)
}

// What a refusal found, for an agent to act on: the reason the room gave, the first conflicts,
// and each record a delete would leave behind with its hash.
function refusal_found(body: Record<string, unknown>, reason: string | null) {
  const found: Record<string, unknown> = {}

  if (reason !== null) found.reason = reason

  if (Array.isArray(body.conflicts)) found.conflicts = body.conflicts.slice(0, 64)

  if (Array.isArray(body.missing)) {
    found.missing = body.missing.slice(0, scene_operations_max)
    found.missing_count = body.missing_count
  }

  assert(Object.keys(found).length <= 4, 'a refusal says at most what it found')
  return found
}

// The first few conflicts, each as the record and the reason: enough to read the scene again
// and know what moved.
function conflicts_named(value: unknown): string[] {
  if (!Array.isArray(value)) return []

  const named = value.slice(0, 8).map((conflict) => {
    const { id, reason, related_id } = (conflict ?? {}) as Record<string, unknown>
    const related = typeof related_id === 'string' ? ` (${related_id})` : ''
    return `${String(id)} ${String(reason)}${related}`
  })
  assert(named.length <= 8, 'named conflicts are bounded')
  return named
}
