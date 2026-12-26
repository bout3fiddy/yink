import path from 'node:path'
import type { World } from '../world/world'
import type { Given } from './commands'

// The folder of a board now: it is called after the board, and renamed with it.
export function board_folder({ mac: { files, home } }: World, board: string): string | null {
  const place = `${home}/tldraw-sync/boards`
  const names = [...files.find(place, 0, 'look').node?.entries?.keys() ?? []]
  const name = names.find((one) => one.endsWith(`(${board})`))
  return name === undefined ? null : `${place}/${name}`
}

// Puts a file where a command is to find it, as any editor would. A program whose folder was
// renamed is still in it.
export function file_put(given: Given, name: string, contents: string | Uint8Array): string {
  const { world, board, cwd } = given
  const { files } = world.mac
  const there = files.find(cwd, 0, 'look').node !== null
  const file = path.join(there ? cwd : board_folder(world, board) ?? cwd, name)
  const node = files.node_new('file', 0o600, files.uid)
  node.bytes_set(typeof contents === 'string' ? Buffer.from(contents) : contents)
  files.entry_set(files.make_folder(path.dirname(file)), path.basename(file), node)
  return file
}
