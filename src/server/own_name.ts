import fs from 'node:fs'
import path from 'node:path'
import { assert, AssertionError } from '../shared/assert'
import {
  file_forced,
  folder_forced,
  folder_use,
  temps_swept,
  temporary_remove,
} from '../cli/context_files'

export const names_service = 'https://names.yink.app'
export const https_name_file = 'https.name'
export const handshake_file = 'https.door'

const zone_current = '.yink.app'
const zone_former = '.tldraw-sync.com'
const name_pattern = /^[a-z2-9]{12}\.yink\.app$/
const name_former_pattern = /^[a-z2-9]{12}\.tldraw-sync\.com$/
const handshake_pattern = /^[a-km-np-z2-9]{26}\.yink\.app$/
const handshake_former_pattern = /^[a-km-np-z2-9]{26}\.tldraw-sync\.com$/
const secret_pattern = /^[0-9a-f]{64}$/
const identity_bytes_max = 1024

export type Identity = { readonly name: string; readonly secret: string }

export type FileRead =
  | { kind: 'missing' }
  | { kind: 'read'; text: string }
  | { kind: 'refused'; reason: string }

function refused(reason: string): { kind: 'refused'; reason: string } {
  assert(reason.length > 0, 'a refusal says why')
  assert(reason.length < 400, 'a refusal is one line')
  return { kind: 'refused', reason }
}

export function private_read(file: string, label: string, bytes_max: number): FileRead {
  assert(path.isAbsolute(file), 'a private file is read by its full path')
  assert(bytes_max > 0 && bytes_max <= 64 * 1024, 'a private file is small')
  const folder = path.dirname(file)
  const name = path.basename(file)
  let result: FileRead = { kind: 'missing' }

  try {
    folder_use([folder], (held) => {
      const opening = path.join(held, name)
      temps_swept(held, (base) => base === name)
      const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
      let fd: number

      try {
        fd = fs.openSync(opening, flags)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        result = refused(`${label} cannot be opened`)
        return
      }

      try {
        const stat = fs.fstatSync(fd)
        const plain = stat.isFile() && stat.nlink === 1
        const owned = stat.uid === process.getuid?.()
        const mode_private = (stat.mode & 0o077) === 0
        const size_ok = stat.size <= bytes_max

        if (!plain) result = refused(`${label} is not a plain file`)
        else if (!owned) result = refused(`${label} is not this user's`)
        else if (!mode_private) result = refused(`${label} is readable by others`)
        else if (!size_ok) result = refused(`${label} is too large`)
        else {
          const bytes = Buffer.alloc(stat.size)
          const count = fs.readSync(fd, bytes, 0, bytes.length, 0)
          result = count === bytes.length
            ? { kind: 'read', text: bytes.toString('utf8') }
            : refused(`${label} was cut short`)
        }
      } catch {
        result = refused(`${label} cannot be read`)
      }
      try {
        fs.closeSync(fd)
      } catch {
        result = refused(`${label} cannot be closed`)
      }
    })
  } catch (error) {
    if (error instanceof AssertionError) throw error
    if (result.kind === 'missing') {
      const code = (error as NodeJS.ErrnoException).code
      if (code === undefined || code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' }
    }
    return refused(`${label} cannot be read`)
  }
  return result
}

export function private_write(file: string, text: string): void {
  assert(path.isAbsolute(file), 'a private file is written by its full path')
  assert(text.length > 0 && text.length <= 64 * 1024, 'a private file is small and not empty')
  const folder = path.dirname(file)
  const name = path.basename(file)
  folder_use([folder], (held) => {
    const temporary = path.join(held, `${name}.${process.pid}.tmp`)
    temps_swept(held, (base) => base === name)
    temporary_remove(temporary)
    try {
      fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' })
      file_forced(temporary)
      fs.renameSync(temporary, path.join(held, name))
    } finally {
      temporary_remove(temporary)
    }
    try { folder_forced(held) } catch {}
  })
}

function name_state(name: unknown, current: RegExp, former: RegExp) {
  if (typeof name !== 'string') return { kind: 'invalid' } as const
  if (current.test(name)) return { kind: 'current', name } as const
  if (!former.test(name)) return { kind: 'invalid' } as const

  assert(name.endsWith(zone_former), 'only names in our former zone migrate')
  const migrated = `${name.slice(0, -zone_former.length)}${zone_current}`
  assert(current.test(migrated), 'a migrated name is in the current zone')
  return { kind: 'migrated', name: migrated } as const
}

export function identity_read(directory: string): Identity | { refused: string } | null {
  assert(path.isAbsolute(directory), 'the data directory is an absolute path')
  const file = path.join(directory, https_name_file)
  const read = private_read(file, https_name_file, identity_bytes_max)

  if (read.kind === 'missing') return null
  if (read.kind === 'refused') return { refused: read.reason }
  assert(read.text.length <= identity_bytes_max, 'a name file was read with a bound')

  let parsed: Partial<Identity> | null
  try {
    const value = JSON.parse(read.text)
    parsed = value !== null && typeof value === 'object' ? (value as Partial<Identity>) : null
  } catch {
    parsed = null
  }
  if (parsed === null) return { refused: `${https_name_file} holds damaged JSON` }
  if (typeof parsed.secret !== 'string' || !secret_pattern.test(parsed.secret)) {
    return { refused: `${https_name_file} holds no secret` }
  }
  const found = name_state(parsed.name, name_pattern, name_former_pattern)
  if (found.kind === 'invalid') return { refused: `${https_name_file} names no name of ours` }

  const identity = { name: found.name, secret: parsed.secret }
  if (found.kind === 'migrated') identity_write(directory, identity)
  return identity
}

export function identity_write(directory: string, identity: Identity): void {
  assert(name_pattern.test(identity.name), 'only a name from the phone book is kept')
  assert(secret_pattern.test(identity.secret), 'a secret is 32 bytes of hex')
  private_write(path.join(directory, https_name_file), `${JSON.stringify(identity)}\n`)
}

export type Names = {
  claim(): Promise<Identity>
  handshake(identity: Identity): Promise<string>
}

class NamesRefusal extends Error {}
class NamesAnswerError extends Error {}

export function names_client(base = names_service, request = fetch): Names {
  assert(/^https?:\/\//.test(base), 'the phone book is a web address')
  assert(typeof request === 'function', 'the phone book is reached by a request')
  const post = async (route: string, body: object) => {
    const response = await request(`${base}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const parsed: unknown = await response.json().catch(() => ({}))
    const answer = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
    if (!response.ok) {
      const message = `names ${route}: ${response.status} ${answer?.error ?? ''}`
      if (response.status >= 500) throw new Error(message)
      throw new NamesRefusal(message)
    }
    if (answer === null) {
      throw new NamesAnswerError(`names ${route}: an answer that is not an object`)
    }
    return answer
  }

  return {
    async claim() {
      const answer = await post('/claim', {})
      const identity = { name: String(answer.name), secret: String(answer.secret) }
      if (!name_pattern.test(identity.name) || !secret_pattern.test(identity.secret)) {
        throw new Error('names /claim: an answer that is not a name')
      }
      assert(name_pattern.test(identity.name), 'a claimed name is one of ours')
      assert(identity.secret !== identity.name, 'the secret is not the name')
      return identity
    },
    async handshake(identity) {
      assert(name_pattern.test(identity.name), 'a handshake server is asked for by our own name')
      const handshake = String((await post('/door', identity)).door)
      if (!handshake_pattern.test(handshake)) {
        throw new NamesAnswerError('names /door: an answer that is not a handshake name')
      }
      assert(handshake !== identity.name, 'the handshake server is not the name')
      return handshake
    },
  }
}

export async function handshake_ensure(directory: string, names: Names): Promise<string | null> {
  assert(path.isAbsolute(directory), 'the data directory is an absolute path')
  const file = path.join(directory, handshake_file)
  const read = private_read(file, handshake_file, identity_bytes_max)

  let cached: string | null = null

  if (read.kind === 'read') {
    const found = name_state(read.text.trim(), handshake_pattern, handshake_former_pattern)
    if (found.kind === 'migrated') {
      private_write(file, `${found.name}\n`)
      cached = found.name
    } else if (found.kind === 'current') cached = found.name
  }

  assert(cached === null || handshake_pattern.test(cached), 'a kept address is one of ours')
  const identity = identity_read(directory)
  if (identity === null || 'refused' in identity) return null

  let handshake: string
  try {
    handshake = await names.handshake(identity)
  } catch (error) {
    if (error instanceof AssertionError || error instanceof NamesAnswerError) throw error
    if (error instanceof NamesRefusal) throw error
    if (cached !== null) return cached
    throw error
  }
  assert(handshake !== identity.name, 'a handshake server is never the name')
  if (handshake !== cached) {
    private_write(file, `${handshake}\n`)
    const kept = private_read(file, handshake_file, identity_bytes_max).kind === 'read'
    assert(kept, 'the handshake server is kept')
  }
  assert(handshake_pattern.test(handshake), 'only a handshake server of ours is kept')
  return handshake
}
