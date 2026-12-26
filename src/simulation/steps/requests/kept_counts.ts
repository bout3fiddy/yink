// How much Yink keeps on the disk of each kind of thing: the files in each folder, the things in
// each list, the rows of each table, and what it counts itself. Not what they say.

import { database_rows } from '../../outside/database'
import type { FileNode } from '../../outside/files'
import { place_key } from '../../world/moves'
import type { World } from '../../world/world'

export type Counts = ReadonlyMap<string, number>

const is_log = /\.log(\.\d+)?$|telemetry|^feeds\//
const depth_max = 6
const text_bytes_max = 2_000_000
// Any moment of a run, as Yink writes it down.
const is_date = (value: number) => value > 1e12 && value < 1e13

function walk(found: Map<string, number>, at: string, value: unknown, depth: number): void {
  if (typeof value === 'number' && !is_date(value)) found.set(at, value)
  if (typeof value !== 'object' || value === null || depth > depth_max) return
  const parts = Object.entries(value)
  if (Array.isArray(value)) found.set(`${at} how many`, value.length)
  for (const [name, one] of parts) walk(found, `${at} ${name}`, one, depth + 1)
}

function read(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // Something else, or a list to which one line is added for each thing.
    return null
  }
}

// None where the file is damaged, as the run does to some.
export function rows_kept(node: FileNode, file: string): ReturnType<typeof database_rows> {
  try {
    return database_rows(node, file)
  } catch (error) {
    if (error instanceof Error && error.name === 'SQLiteError') return {}
    throw error
  }
}

export function kept_counts(world: World): Counts {
  const found = new Map<string, number>()
  const { mac: { files }, place } = world
  for (const { file, node } of files.all()) {
    if (node.kind !== 'file' || !file.startsWith(`${place.data}/`)) continue
    const name = file.slice(place.data.length + 1)
    if (is_log.test(name)) continue
    const folder = `files in ${name.replace(/[^/]*$/, '')}`
    found.set(folder, (found.get(folder) ?? 0) + 1)
    if (node.database !== null || name.endsWith('.sqlite')) {
      for (const [table, rows] of Object.entries(rows_kept(node, file))) {
        found.set(`${name} ${table} how many`, rows.length)
      }
      continue
    }
    if (node.size > text_bytes_max) continue
    const text = Buffer.from(node.bytes()).toString()
    const json = /^\s*[[{]/.test(text) ? read(text) : null
    if (json !== null) walk(found, name, json, 0)
    else if (/^\{.*\}\n/.test(text)) found.set(`${name} lines`, text.split('\n').length)
  }
  return found
}

// All that is kept: each row of a table, line of a file and name of a file, with its place.
export function kept_texts(world: World): [string, string][] {
  const found: [string, string][] = []
  const { mac: { files }, place } = world
  const look = (at: string, text: string) =>
    void found.push([place_key(at.replace(/[0-9a-f]{12,}/g, '…')), text])
  for (const { file, node } of files.all()) {
    if (node.kind !== 'file' || !file.startsWith(`${place.data}/`)) continue
    const name = file.slice(place.data.length + 1)
    if (is_log.test(name)) continue
    look(`files in ${name.replace(/[^/]*$/, '')}`, name)
    // Pictures and sound say no words.
    if (/\.(png|jpe?g|webm|m4a|ogg|mp4|pdf)$|(^|\/)blobs\//.test(name)) continue
    if (node.database !== null || name.endsWith('.sqlite')) {
      for (const [table, rows] of Object.entries(rows_kept(node, file))) {
        for (const row of rows) look(`${name} ${table}`, JSON.stringify(row))
      }
    } else for (const line of Buffer.from(node.bytes()).toString('latin1').split('\n')) {
      look(name, line)
    }
  }
  return found
}

// Where on the disk a request can be found again, by the words and names of its own: in how many
// rows of each table, lines of each file, and names of files.
export function kept_places(world: World, words: readonly string[]): Counts {
  const found = new Map<string, number>()
  for (const [key, text] of kept_texts(world)) {
    if (words.some((word) => text.includes(word))) found.set(key, (found.get(key) ?? 0) + 1)
  }
  return found
}

export type Changed = { readonly key: string; readonly words: string }
export function counts_differ(before: Counts, after: Counts): Changed[] {
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((at) => {
    const [was, is] = [before.get(at) ?? 0, after.get(at) ?? 0]
    return was === is ? [] : [{ key: place_key(at.replace(/[0-9a-f]{12,}/g, '…')),
      words: `${at}: ${was}, then ${is}` }]
  })
}
