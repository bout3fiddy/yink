import path from 'node:path'
import type { Sqlite } from '../runtime/sqlite'
import { assert, AssertionError } from '../shared/assert'
import { person_name_clean } from '../shared/multiplayer'
import { journal_file_present, journal_open } from './approval_journal'
import {
  HomeFile, home_database_valid, home_file_name, profile_bytes, profile_decode, stamp_of,
} from './home_file'
import { mirror_read, mirror_write } from './storage'

export function profile_name_read(
  home: string | null, store?: HomeFile | string,
): string | null {
  assert(home === null || path.isAbsolute(home), 'the profile home is a definite folder')
  if (home === null) return null
  try {
    if (store && typeof store !== 'string') return store.setting_get('profile_name')
    const bytes = mirror_read(home, 'profile.json')
    if (store === undefined) return profile_decode(bytes)

    const file = path.join(store, home_file_name)
    if (!journal_file_present(file)) return profile_decode(bytes)
    let db: Sqlite | undefined
    try {
      db = journal_open(file)
      if (!home_database_valid(db)) return profile_decode(bytes)
      const row = db.prepare(`
        SELECT stamp, value FROM stamps LEFT JOIN settings ON key='profile_name'
        WHERE name='profile.json'
      `).get()
      if (row && row.stamp === stamp_of(bytes)) {
        const name = person_name_clean(row.value)
        return name !== null && name === row.value ? name : profile_decode(bytes)
      }
      return profile_decode(bytes)
    } catch (error) {
      if (error instanceof AssertionError) throw error
      return profile_decode(bytes)
    } finally {
      db?.close()
    }
  } catch (error) {
    if (error instanceof AssertionError) throw error
    return null
  }
}

export function profile_name_write(
  home: string, raw: unknown, store?: HomeFile | string,
): string | null {
  assert(path.isAbsolute(home), 'the profile home is an absolute path')
  const clearing = raw === null || (typeof raw === 'string' && raw.trim() === '')
  const name = clearing ? '' : person_name_clean(raw)
  if (name === null) return null
  assert(clearing === (name === ''), 'a name is empty only when it is cleared')
  const file = typeof store === 'string' ? HomeFile.open(store, { home }) : store
  try {
    if (!file) mirror_write(home, 'profile.json', profile_bytes(name))
    else if (clearing) file.setting_delete('profile_name')
    else file.setting_set('profile_name', name)
    return name
  } finally {
    if (typeof store === 'string') file?.close()
  }
}
