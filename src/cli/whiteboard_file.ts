import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { generation_valid } from '../shared/generation'
import { board_id_pattern } from '../shared/board_session'
import { credential_pattern, owner_pattern, type Binding } from '../shared/whiteboard'
import { chunks_read_bounded, descriptor_read_bounded, type BoundedRead } from './proposal_reader'

const refused = () => new Error('Use a private regular binding file under a safe absolute path.')
const uid = process.getuid?.()

export function binding_directory(file: string, create: boolean): string {
  if (!path.isAbsolute(file) || file !== path.resolve(file) || file.length > 4096) throw refused()

  const parent = path.dirname(file)
  let current = path.parse(file).root

  for (const part of parent.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    let stat = fs.lstatSync(current, { throwIfNoEntry: false })

    if (!stat && create) {
      fs.mkdirSync(current, { mode: 0o700, recursive: true })
      stat = fs.lstatSync(current)
    }

    if (!stat?.isDirectory() || (stat.uid !== uid && stat.uid !== 0)) throw refused()

    if (stat.mode & 0o022 && !(stat.uid === 0 && stat.mode & 0o1000)) throw refused()
  }

  const stat = fs.statSync(parent)

  if (stat.uid !== uid || stat.mode & 0o022) throw refused()

  return parent
}

const structural_codes = new Set([
  'EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'ELOOP', 'EISDIR', 'EOPNOTSUPP', 'ENXIO',
  'ENAMETOOLONG', 'EINVAL',
])

const read_unsafe = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException).code
  return code === undefined || structural_codes.has(code)
}

export type PrivateRead = BoundedRead | { kind: 'failed' }

function private_descriptor_read(fd: number, bytes_max: number): PrivateRead {
  let failed = false
  const result = chunks_read_bounded((target, offset) => {
    try {
      return fs.readSync(fd, target, offset, target.byteLength - offset, null)
    } catch {
      failed = true
      return 0
    }
  }, bytes_max)
  return failed ? { kind: 'failed' } : result
}

export function private_bytes_read(file: string, bytes_max = 4096): PrivateRead {
  assert(path.isAbsolute(file), 'a private file is named whole')
  assert(Number.isSafeInteger(bytes_max) && bytes_max > 0, 'a read limit is a positive count')
  try {
    binding_directory(file, false)
  } catch (error) {
    return { kind: read_unsafe(error) ? 'unreadable' : 'failed' }
  }

  const flags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW
  let fd: number

  try {
    fd = fs.openSync(file, flags)
  } catch (error) {
    return { kind: read_unsafe(error) ? 'unreadable' : 'failed' }
  }

  try {
    let stat: fs.Stats

    try {
      stat = fs.fstatSync(fd)
    } catch (error) {
      return { kind: read_unsafe(error) ? 'unreadable' : 'failed' }
    }

    if (
      !stat.isFile() ||
      stat.uid !== uid ||
      (stat.mode & 0o777) !== 0o600 ||
      stat.nlink !== 1
    ) return { kind: 'unreadable' }

    if (stat.size > bytes_max) return { kind: 'too_large' }

    return private_descriptor_read(fd, bytes_max)
  } finally {
    fs.closeSync(fd)
  }
}

export function private_text(file: string, recover_binding = false, bytes_max = 4096): string {
  const flags = fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_RDONLY
  const fd = fs.openSync(file, flags)

  try {
    const stat = fs.fstatSync(fd)

    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o777) !== 0o600) throw refused()

    const link = stat.nlink === 1 ? 'installed'
      : recover_binding && stat.nlink === 2 ? 'recovering' : 'refused'
    if (link === 'refused') throw refused()

    if (stat.size > bytes_max) throw refused()
    const result = descriptor_read_bounded(fd, Math.max(1, stat.size))

    if (result.kind !== 'read') throw refused()

    const text = new TextDecoder().decode(result.bytes)

    if (link === 'recovering') retire_partial(file, text, fd, stat)

    return text
  } finally {
    fs.closeSync(fd)
  }
}

function retire_partial(file: string, text: string, fd: number, stat: fs.Stats): void {
  const install = JSON.parse(text)?.install

  if (typeof install !== 'string' || !/^[0-9a-f-]{36}$/.test(install)) throw refused()

  const temp = path.join(path.dirname(file), `.${install}.partial`)

  if (temp === file) throw refused()

  const other = fs.lstatSync(temp, { throwIfNoEntry: false })

  if (other) {
    if (!other.isFile() || other.dev !== stat.dev || other.ino !== stat.ino) throw refused()

    fs.rmSync(temp, { force: true })
  }

  if (fs.fstatSync(fd).nlink !== 1) throw refused()
}

export function binding_valid(data: unknown): data is Binding {
  const binding = data as Binding | null
  return Boolean(
    binding &&
    typeof binding.session === 'string' &&
    board_id_pattern.test(binding.session) &&
    binding.session !== 'default' &&
    typeof binding.owner === 'string' &&
    owner_pattern.test(binding.owner) &&
    typeof binding.token === 'string' &&
    credential_pattern.test(binding.token) &&
    (binding.generation === undefined || generation_valid(binding.generation)),
  )
}

export function binding_read(file: string): Binding {
  binding_directory(file, false)
  const data = JSON.parse(private_text(file, true)) as unknown

  if (!binding_valid(data)) throw new Error('The binding file does not hold a valid binding.')

  const generation = data.generation ? { generation: data.generation } : {}
  return { session: data.session, owner: data.owner, token: data.token, ...generation }
}

export function path_real_or_null(file: string): string | null {
  if (file === '') return null

  try {
    return fs.realpathSync(file)
  } catch {
    return null
  }
}

export function binding_install(file: string, binding: Binding): void {
  const parent = binding_directory(file, true)
  const install = crypto.randomUUID()
  const temp = path.join(parent, `.${install}.partial`)
  const fd = fs.openSync(temp, 'wx', 0o600)

  try {
    try {
      fs.writeFileSync(fd, JSON.stringify({ ...binding, install }))
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }

    try {
      fs.linkSync(temp, file)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') {
        const unsupported =
          ['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP', 'EXDEV', 'EMLINK'].includes(code ?? '')
        if (!unsupported) throw error
        const kept = fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined
        if (!kept) fs.renameSync(temp, file)
      }
    }
  } finally {
    fs.rmSync(temp, { force: true })
  }

  const installed = binding_read(file)

  if (
    installed.owner !== binding.owner ||
    installed.session !== binding.session ||
    installed.token !== binding.token ||
    installed.generation !== binding.generation
  )
    throw refused()

  try {
    const dir = fs.openSync(parent, 'r')

    try {
      fs.fsyncSync(dir)
    } finally {
      fs.closeSync(dir)
    }
  } catch {}
}

const bindings_scanned_max = 10_000
const installer_working_copy = /^\.[0-9a-f-]{36}\.partial$/u

export type LiveBindings = ReadonlySet<string> & {
  keeps?: (binding: Binding) => boolean
}

export function bindings_prune(directory: string, live: LiveBindings): number {
  assert(path.isAbsolute(directory), 'bindings are pruned by their full path')
  let names: string[]

  try {
    names = fs.readdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0

    throw error
  }

  let stale = 0

  for (const name of names.slice(0, bindings_scanned_max)) {
    const revision = /^([0-9a-f]{64})\.json$/u.exec(name)?.[1]
    const working_copy = installer_working_copy.test(name)

    if (revision === undefined ? !working_copy : live.has(revision)) continue

    const file = path.join(directory, name)
    stale += 1

    if (revision !== undefined && live.keeps !== undefined) {
      let binding: Binding | null = null

      try {
        const data = JSON.parse(private_text(file, true)) as unknown
        if (binding_valid(data)) binding = data
      } catch {}

      if (binding !== null && live.keeps(binding)) continue
    }

    fs.rmSync(file, { force: true })
  }

  assert(stale <= names.length, 'only stale bindings that were there count')
  return stale
}

const working_copy_lifetime_ms = 24 * 60 * 60 * 1000

export function binding_working_copies_sweep(directory: string): void {
  assert(path.isAbsolute(directory), 'bindings are swept by their full path')
  let names: string[]

  try {
    names = fs.readdirSync(directory)
  } catch {
    return
  }

  for (const name of names) {
    if (!installer_working_copy.test(name)) continue
    const file = path.join(directory, name)
    let stat: fs.Stats

    try {
      stat = fs.lstatSync(file)
    } catch {
      continue
    }

    if (!stat.isFile() || Date.now() - stat.mtimeMs < working_copy_lifetime_ms) continue

    try {
      fs.rmSync(file, { force: true })
    } catch (error) {
      console.error(`The removal of a binding working copy failed: ${file}: ${String(error)}`)
    }
  }
}
