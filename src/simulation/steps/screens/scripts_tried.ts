// The same program, tried by a command on the same drawing: it tells of the same edits as made as
// a page does.

import path from 'node:path'
import type { RecordLike } from '../../pen/ledger'
import type { World } from '../../world/world'
import { told_words } from './scripts_any'

export type Trial = {
  readonly board: string; readonly own: string; readonly source: string; readonly run: string
  readonly records: readonly RecordLike[]
}

function file_put(world: World, name: string, contents: string): string {
  const { files, home } = world.mac
  const node = files.node_new('file', 0o600, files.uid)
  node.bytes_set(Buffer.from(contents))
  const folder = path.join(home, 'tried')
  files.entry_set(files.make_folder(folder), name, node)
  return path.join(folder, name)
}

// The edits the program was told were made, or null when it did not come to say so.
export async function tried(world: World, trial: Trial): Promise<Set<number> | string> {
  const { board, own, source, run, records } = trial
  const scene = file_put(world, `scene-${run}.json`, JSON.stringify(
    { session: board, base_sequence: 0, records, hashes: {} }))
  const text = file_put(world, `program-${run}.js`, source)
  const { json, err, out } = await world.command(['script-try', '--scene', scene, '--shape', own,
    '--source', text, '--tap', own, '--seconds=20', '--json'])
  for (const call of (json?.calls ?? []) as Record<string, any>[]) {
    const words = call.edit?.add?.[0]?.text as string | undefined
    if (typeof words !== 'string' || !words.startsWith(`${told_words}${run}:`)) continue
    return new Set(words.split(':')[2]!.split(',').filter((one) => one !== '').map(Number))
  }
  return `${out.slice(-700)}\n${err.slice(-300)}`
}
