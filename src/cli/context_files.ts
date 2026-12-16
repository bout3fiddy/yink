// Feature switches and packs share the board's folder but never read its drawing.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'

// Where the folders are: ~/tldraw-sync for the board's own data, and beside the data of any
// other board. A test or a throwaway board never reaches the user's own folder.
export function context_home(data: string, data_own: string, home_dir = os.homedir()): string {
  const own = path.resolve(data) === path.resolve(data_own)
  const home = own ? path.join(home_dir, 'tldraw-sync') : path.join(path.resolve(data), 'home')
  assert(path.isAbsolute(home), 'the context home is a definite place')
  return home
}

export function text_write(file: string, text: string): void {
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, text, { mode: 0o600 })
  fs.renameSync(temporary, file)
}
