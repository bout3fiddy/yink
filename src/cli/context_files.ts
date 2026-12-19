// Feature switches share the board's folder but never read its drawing.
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
  // Made anew, so that a link put under its name is not written through.
  fs.rmSync(temporary, { force: true })
  fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' })
  fs.renameSync(temporary, file)
}

// A board's folder, and pages/ in it, are never links: an agent kept to the folder can put one in
// their place, and the host would write where it leads.
export function folder_check(folder: string): void {
  if (!fs.lstatSync(folder).isDirectory()) throw new Error(`${folder} is a link, not a folder`)
}

// Writes a file of a board's folder, as the host does while the agent works there.
export function board_write(folder: string, file: string, text: string): void {
  assert(file.startsWith(folder + path.sep), "a board's file is in its folder")
  folder_check(folder)
  folder_check(path.dirname(file))
  text_write(file, text)
}
