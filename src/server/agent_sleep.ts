import { workflow_about_valid, type WorkflowAbout } from '../shared/workflows'
import fs from 'node:fs'
import path from 'node:path'
import { file_read_bounded } from '../cli/proposal_reader'
import {
  file_forced,
  folder_forced,
  temps_swept,
  temporary_remove,
} from '../cli/context_files'
import { binding_read, private_bytes_read, type PrivateRead } from '../cli/whiteboard_file'
import { port_file } from '../cli/drawer_port'
import { assert, AssertionError } from '../shared/assert'
import {
  helper_idle_ms_default,
  hibernate_idle_ms_default,
  idle_policy_default,
  idle_tick_ms_default,
  retire_idle_ms_default,
  type IdlePolicy,
} from '../shared/agent_idle'
import { effort_valid, model_pattern, type Effort } from '../shared/agent_models'
import { member_id_valid } from '../shared/board_member'
import { board_sessions_count_max } from '../shared/constants'
import { owner_pattern, type Binding } from '../shared/whiteboard'
import { agent_name_pattern, agents_max } from './agents_config'
import { env_ms } from './env_wait'
import { blob_files, file_remove } from './storage'

export type SleepRecord = {
  readonly session: string
  readonly member: string
  readonly owner?: string
  readonly agent: string
  readonly model?: string
  readonly effort?: Effort
  readonly resume?: string
  readonly last_active_ms: number
  readonly budget_refused?: boolean

  readonly about?: WorkflowAbout
  readonly leaving?: true
}

export const resume_pattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const record_bytes_max = 4096
export const asleep_max = board_sessions_count_max * agents_max

const sleep_base_pattern = /^[0-9a-f]{16}-[0-9a-f-]{36}\.sleep$/u

export function sleep_temps_sweep(directory: string) {
  assert(path.isAbsolute(directory), 'the agents’ folder is named whole')
  temps_swept(directory, (base) => sleep_base_pattern.test(base))
}

export const sleep_file = (binding_file: string) => {
  assert(path.isAbsolute(binding_file), 'a binding is named whole')
  assert(binding_file.endsWith('.binding'), 'a record sleeps beside a binding')
  return `${binding_file.slice(0, -'.binding'.length)}.sleep`
}

export const binding_file_of = (sleep: string) => {
  assert(path.isAbsolute(sleep), 'a record is named whole')
  assert(sleep.endsWith('.sleep'), 'a binding wakes from a record')
  return `${sleep.slice(0, -'.sleep'.length)}.binding`
}

export const work_kept_file = (binding: string) => {
  assert(path.isAbsolute(binding), 'a binding is named whole')
  assert(binding.endsWith('.binding'), 'work stays beside a binding')
  return binding.replace(/\.binding$/u, '.work')
}

export function sleep_record_valid(value: unknown): value is SleepRecord {
  if (typeof value !== 'object' || value === null) return false

  const record = value as Record<string, unknown>
  const {
    session, member, owner, agent, model, effort, resume, last_active_ms, budget_refused, about,
    leaving,
  } = record
  return (
    typeof session === 'string' &&
    /^[0-9a-f]{16}$/.test(session) &&
    member_id_valid(member) &&
    (owner === undefined || (typeof owner === 'string' && owner_pattern.test(owner))) &&
    typeof agent === 'string' &&
    agent_name_pattern.test(agent) &&
    (model === undefined || (typeof model === 'string' && model_pattern.test(model))) &&
    (effort === undefined || effort_valid(effort)) &&
    (resume === undefined || (typeof resume === 'string' && resume_pattern.test(resume))) &&
    (leaving === true || typeof resume === 'string') &&
    Number.isSafeInteger(last_active_ms) &&
    (last_active_ms as number) >= 0 &&
    (budget_refused === undefined || typeof budget_refused === 'boolean') &&
    (leaving === undefined || leaving === true) &&
    (about === undefined || workflow_about_valid(about))
  )
}

const folder_forced_settled = (folder: string): void => {
  try {
    folder_forced(folder)
  } catch (error) {
    if (error instanceof AssertionError) throw error
    try {
      folder_forced(folder)
    } catch (again) {
      if (again instanceof AssertionError) throw again
      console.error(`Folder ${folder} is not yet on the disk: ${String(again)}`)
    }
  }
}

export function sleep_write(binding_file: string, record: SleepRecord) {
  assert(sleep_record_valid(record), 'a host sleeps with a whole record')
  const file = sleep_file(binding_file)
  const fresh = `${file}.${process.pid}.tmp`
  const text = JSON.stringify(record)
  assert(text.length <= record_bytes_max, 'a record is small enough to be read back')
  temporary_remove(fresh)
  try {
    fs.writeFileSync(fresh, text, { mode: 0o600, flag: 'wx' })
    file_forced(fresh)
    fs.renameSync(fresh, file)
    folder_forced_settled(path.dirname(file))
  } finally {
    temporary_remove(fresh)
  }
}

type SleepRead =
  | { readonly kind: 'valid'; readonly record: SleepRecord }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'failed' }

function sleep_read_checked(
  file: string,
  read_bytes: (file: string, bytes_max: number) => PrivateRead,
): SleepRead {
  assert(path.isAbsolute(file) && file.endsWith('.sleep'), 'a record is read by its whole name')
  temps_swept(path.dirname(file), (base) => base === path.basename(file))
  const read = read_bytes(file, record_bytes_max)

  if (read.kind === 'unreadable') return { kind: 'unreadable' }

  if (read.kind === 'failed') return { kind: 'failed' }

  if (read.kind === 'too_large') return { kind: 'invalid' }

  assert(read.kind === 'read', 'only read bytes are parsed')

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes)
    const value: unknown = JSON.parse(text)
    return sleep_record_valid(value) ? { kind: 'valid', record: value } : { kind: 'invalid' }
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return { kind: 'invalid' }
  }
}

export function sleep_read(file: string): SleepRecord | null {
  const found = sleep_read_checked(file, file_read_bounded)
  assert(found.kind !== 'valid' || sleep_record_valid(found.record), 'a read record is valid')
  return found.kind === 'valid' ? found.record : null
}

export function sleep_read_private(file: string): SleepRecord | null {
  assert(path.isAbsolute(file) && file.endsWith('.sleep'), 'a record is read by its whole name')
  const found = sleep_read_checked(file, private_bytes_read)
  assert(found.kind !== 'valid' || sleep_record_valid(found.record), 'a read record is valid')
  return found.kind === 'valid' ? found.record : null
}

export function sleep_claim(file: string): SleepRecord | null {
  assert(path.isAbsolute(file) && file.endsWith('.sleep'), 'a record is claimed by its whole name')
  const found = sleep_read_checked(file, private_bytes_read)

  if (found.kind === 'failed') throw new Error('The sleep record could not be read.')

  const record = found.kind === 'valid' ? found.record : null
  assert(record === null || file.includes(`${record.session}-`), 'a record is its board’s')

  try {
    fs.unlinkSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null

    throw error
  }

  folder_forced_settled(path.dirname(file))
  assert(!fs.existsSync(file) || record === null, 'a record taken is gone')
  return record
}

export function sleepers_sweep(
  directory: string,
  visit: (file: string, record: SleepRecord) => boolean | void,
  session?: string,
  member?: string,
  on_invalid?: (file: string) => void,
): boolean {
  assert(path.isAbsolute(directory), 'the agents’ folder is named whole')
  assert(session === undefined || /^[0-9a-f]{16}$/.test(session), 'a filtered board has a valid id')
  assert(member === undefined || member_id_valid(member), 'a filtered member has a valid id')
  assert(
    on_invalid === undefined || (session === undefined && member === undefined),
    'invalid records are swept folder-wide',
  )
  let names: string[]

  try {
    names = fs.readdirSync(directory)
  } catch {
    return false
  }

  for (const name of names) {
    if (!/^[0-9a-f]{16}-[0-9a-f-]{36}\.sleep$/.test(name)) continue

    if (session !== undefined && !name.startsWith(`${session}-`)) continue

    const file = path.join(directory, name)
    const read = sleep_read_checked(file, private_bytes_read)

    if (read.kind === 'unreadable' || read.kind === 'failed') continue

    if (read.kind === 'invalid' || !name.startsWith(`${read.record.session}-`)) {
      on_invalid?.(file)
      continue
    }

    if (member !== undefined && read.record.member !== member) continue

    if (visit(file, read.record) === false) break
  }
  return true
}

export function sleepers(
  directory: string,
  session?: string,
  member?: string,
): Map<string, SleepRecord> {
  assert(path.isAbsolute(directory), 'the agents’ folder is named whole')
  assert(member === undefined || member_id_valid(member), 'a filtered member has a valid id')
  const found = new Map<string, SleepRecord>()

  sleepers_sweep(
    directory,
    (file, record) => {
      found.set(file, record)
      return found.size < asleep_max
    },
    session,
    member,
  )

  assert(found.size <= asleep_max, 'the sleeping are bounded')
  return found
}

export function bindings_sweep(
  directory: string,
  visit: (file: string, binding: Binding) => boolean | void,
  session?: string,
): void {
  assert(path.isAbsolute(directory), 'the agents’ folder is named whole')
  assert(session === undefined || /^[0-9a-f]{16}$/.test(session), 'a filtered board has a valid id')
  let names: string[]

  try {
    names = blob_files.readdir_sync(directory)
  } catch {
    return
  }

  for (const name of names) {
    if (!/^[0-9a-f]{16}-[0-9a-f-]{36}\.binding$/.test(name)) continue
    if (session !== undefined && !name.startsWith(`${session}-`)) continue

    const file = path.join(directory, name)
    let binding: Binding

    try {
      binding = binding_read(file)
    } catch {
      continue
    }

    if (!name.startsWith(`${binding.session}-`)) continue
    if (visit(file, binding) === false) break
  }
}

export function binding_drop(binding: string) {
  assert(
    path.isAbsolute(binding) && binding.endsWith('.binding'),
    'a dropped binding is named whole',
  )
  const sleep = path.basename(sleep_file(binding))
  const port = path.basename(port_file(binding))
  temps_swept(path.dirname(binding), (base) => base === sleep || base === port)
  const work = work_kept_file(binding)
  for (const file of [`${work}.tmp`, work, port_file(binding), binding]) {
    try {
      file_remove(file)
    } catch (error) {
      if (error instanceof AssertionError) throw error
      console.error(`The removal of an agent file failed: ${String(error)}`)
    }
  }
}

export function sleep_drop(file: string) {
  const binding = binding_file_of(file)
  try {
    file_remove(file)
  } catch (error) {
    if (error instanceof AssertionError) throw error
    console.error(`The removal of a sleep record failed: ${String(error)}`)
  }
  binding_drop(binding)
}

export function idle_policy_from_env(): IdlePolicy {
  const policy = {
    ...idle_policy_default,
    helper_idle_ms: env_ms('TLDRAW_SYNC_IDLE_HELPER_MS', helper_idle_ms_default, 50),
    hibernate_idle_ms: env_ms('TLDRAW_SYNC_IDLE_HIBERNATE_MS', hibernate_idle_ms_default, 50),
    retire_idle_ms: env_ms('TLDRAW_SYNC_IDLE_RETIRE_MS', retire_idle_ms_default, 100),
  }
  assert(policy.helper_idle_ms >= 50 && policy.hibernate_idle_ms >= 50, 'waits are not instant')
  assert(policy.retire_idle_ms >= 100, 'a retirement waits')
  return policy
}

export const idle_tick_from_env = () => env_ms('TLDRAW_SYNC_IDLE_TICK_MS', idle_tick_ms_default, 50)
