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
import {
  file_forced,
  file_text_read,
  folder_forced,
  folder_make,
  folder_use,
  temp_partial,
  temporary_remove,
  temps_swept,
  text_write,
} from './context_files'
import { exit_codes, failure, success, type Outcome } from './output'
import { file_read_bounded, stdin_read_bounded } from './proposal_reader'
import {
  binding_headers,
  leaked_text,
  private_credential_refusal,
} from './whiteboard_scope'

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

function edit_read(file: string) {
  assert(file !== '', 'an edit is read from somewhere')
  return file === '-'
    ? stdin_read_bounded(native_edit_bytes_max)
    : file_read_bounded(file, native_edit_bytes_max)
}

function strings_of(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value) strings_of(item, out)
  else if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) strings_of(item, out)
  }
  return out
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

  const joined = strings_of(value).join('')
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes)
  if (leaked_text(joined) || leaked_text(raw)) return usage(private_credential_refusal)

  const lists = { adds: [], updates: [], deletes: [] }
  const fields: Record<string, unknown> = { ...lists, ...(value as Record<string, unknown>) }
  const request_id = fields.request_id ?? `file-${digest(read.bytes)}`

  if (typeof request_id !== 'string' || !native_request_id_pattern.test(request_id)) {
    return usage('request_id is 8 to 64 letters, digits, - or _.')
  }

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

function next_valid(hashes: unknown, base_sequence: unknown): boolean {
  if (hashes === undefined && base_sequence === undefined) return true

  if (!sequence_valid(base_sequence) || typeof hashes !== 'object' || hashes === null) return false

  const entries = Object.entries(hashes)
  const named = (id: string) => ['shape:', 'binding:', 'page:'].some((kind) => id.startsWith(kind))
  const valid = entries.every(([id, hash]) => named(id) && record_hash_pattern.test(String(hash)))
  return valid && entries.length <= scene_operations_max
}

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
      temps_swept(held, (base) => base === clock_file)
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
  const current = session_board_of(directory)
  const wall_now = Math.min(now_ms, monotonic_wall_ms())
  const now = current === null ? wall_now : anchored_now_ms(sessions, wall_now)
  if (!native_prune(directory, now, base)) return

  if (current === null) return

  let swept = false
  try {
    folder_use([path.dirname(sessions), 'sessions'], (held_sessions) => {
      const marker = path.join(held_sessions, '.pruned')
      temps_swept(held_sessions, (base) => base === '.pruned')
      if (now - mtime_ms(marker) < 3_600_000) return

      swept = true
      text_write(marker, '')
      for (const name of fs.readdirSync(held_sessions).slice(0, 20_000)) {
        if (name === current || !/^[0-9a-f]{16}$/u.test(name)) continue
        const board = path.join(held_sessions, name)
        if (!fs.lstatSync(board, { throwIfNoEntry: false })?.isDirectory()) continue

        if (now - newest_ms(board) > outputs_kept_ms) {
          board_discard(held_sessions, name, now)
        } else {
          try {
            folder_use([board, 'native'], (held) => prune_held(held, now))
          } catch {
          }
        }
      }
    })
  } catch {
    return
  }

  if (swept && agents !== null) agent_logs_prune(agents, now)
}

function session_board_of(directory: string): string | null {
  const board = path.basename(path.dirname(directory))
  const sessions = path.dirname(path.dirname(directory))
  const named = /^[0-9a-f]{16}$/u.test(board) && path.basename(sessions) === 'sessions'
  return path.basename(directory) === 'native' && named ? board : null
}

function board_idle(board: string, now_ms: number): boolean {
  if (!fs.lstatSync(board, { throwIfNoEntry: false })?.isDirectory()) return false
  return now_ms - newest_ms(board) > outputs_kept_ms
}

function board_discard(held_sessions: string, name: string, now_ms: number): void {
  assert(/^[0-9a-f]{16}$/u.test(name), 'a board folder is named by its id')
  const board = path.join(held_sessions, name)
  if (!board_idle(board, now_ms)) return
  const lock = board_lock(held_sessions, name, now_ms)
  if (lock === null) return
  try {
    if (board_idle(board, now_ms)) discard_child(board, now_ms)
  } finally {
    try {
      fs.rmSync(lock, { recursive: true, force: true })
    } catch {
    }
  }
}

function board_lock(held_sessions: string, name: string, now_ms: number): string | null {
  const lock = path.join(held_sessions, `.pruning-${name}`)
  try {
    fs.mkdirSync(lock, { mode: 0o700 })
    return lock
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return null
  }
  const info = fs.lstatSync(lock, { throwIfNoEntry: false })
  if (info === undefined || now_ms - info.mtimeMs <= 3_600_000) return null
  try {
    fs.rmSync(lock, { recursive: true, force: true })
    fs.mkdirSync(lock, { mode: 0o700 })
    return lock
  } catch {
    return null
  }
}

function discard_directory(directory: string, now_ms: number): void {
  for (const name of names_read(directory)) {
    if (name === '.' || name === '..' || name.includes(path.sep)) continue
    const at = path.join(directory, name)
    const info = fs.lstatSync(at, { throwIfNoEntry: false })
    if (info === undefined) continue
    if (info.isDirectory()) discard_child(at, now_ms)
    else if (now_ms - info.mtimeMs > outputs_kept_ms) {
      try {
        fs.unlinkSync(at)
      } catch {
      }
    }
  }
}

function discard_child(at: string, now_ms: number): void {
  try {
    folder_use([at], (held) => {
      discard_directory(held, now_ms)
      fs.rmdirSync(at)
    })
  } catch {
  }
}

function native_prune(directory: string, now_ms: number, written?: string): boolean {
  assert(path.isAbsolute(directory), 'outputs are pruned by their full path')
  const board = path.dirname(directory)
  const parent = path.dirname(board)
  const folders = session_board_of(directory) === null
    ? [board, path.basename(directory)]
    : [path.dirname(parent), 'sessions', path.basename(board), path.basename(directory)]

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

function agent_logs_prune(directory: string, now_ms: number): void {
  assert(path.isAbsolute(directory), 'agent logs are pruned by their full path')
  const parent = path.dirname(directory)
  const folders = parent === directory ? [directory] : [parent, path.basename(directory)]

  try {
    folder_use(folders, (held) => agent_logs_held(held, now_ms))
  } catch {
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

function process_running(pid: number): boolean {
  assert(Number.isSafeInteger(pid), 'a process is named by its id')

  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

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

function newest_ms(directory: string): number {
  let newest = mtime_ms(directory)

  try {
    for (const entry of fs.readdirSync(directory).slice(0, 1000)) {
      newest = Math.max(newest, mtime_ms(path.join(directory, entry)))
    }
  } catch {
  }

  return newest
}

function json_write_atomic(file: string, value: object): void {
  const text = `${JSON.stringify(value, null, 2)}\n`
  const temporary = temp_partial(file, '.tmp')
  temporary_remove(temporary)
  try {
    fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' })
    file_forced(temporary)
    fs.renameSync(temporary, file)
    try {
      folder_forced(path.dirname(file))
    } catch {}
  } finally {
    temporary_remove(temporary)
  }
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

  if (missing || !['conflict', 'diverged', 'replay_expired', 'invalid_base'].includes(known)) {
    const next = { action: 'fix_usage', command: help } as const
    const exit_code = missing ? exit_codes.conflict : exit_codes.failure
    return failure(known, `${sentence}${detail}`, next, exit_code, found)
  }

  const scene = 'yink whiteboard-scene --binding <file> --json'
  const next = { action: 'run', command: scene } as const
  return failure(known, `${sentence}${detail}`, next, exit_codes.conflict, found)
}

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
