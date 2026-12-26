// What the commands tell that read files and ask no board: numbers of other programs, and what was
// tapped in the last days. It is counted here again from the same files.

import { Database } from 'bun:sqlite'
import type { World } from '../world/world'
import type { Json } from './commands'

// All that is in files under these folders, to see whether any changed.
export function files_mark(world: World, part: string): string {
  return [...world.mac.files.all()].filter(({ file, node }) =>
    file.includes(part) && node.kind === 'file').map(({ file, node }) =>
    `${file} ${Bun.hash(node.bytes())}`).join('\n')
}

type Wrong = (what: string) => void
type Line = { ev?: unknown; t?: unknown; dev?: string; page?: string }

function lines_of(world: World, file: string): Line[] {
  return (world.mac.files.text(file) ?? '').split('\n').flatMap((line) => {
    try {
      const one = JSON.parse(line) as Line | null
      return typeof one?.t === 'number' && typeof one.ev === 'string' ? [one] : []
    } catch {
      return []
    }
  })
}

export function telemetry_look(world: World, told: Json, days: number, wrong: Wrong): void {
  // Asked to be quiet, it tells one number and no days.
  if (!Array.isArray(told.days)) return
  const named = told.days as string[]
  if (named.length !== days || new Set(named).size !== days) wrong(`${named} are not ${days} days`)
  const files = [...world.mac.files.all()].map(({ file }) => file)
  const all = named.flatMap((day) => {
    const file = files.find((one) => one.startsWith(`${told.directory}/`) && one.includes(day))
    return file === undefined ? [] : lines_of(world, file)
  })
  const sum = (numbers: number[]) => numbers.reduce((one, other) => one + other, 0)
  const taps = all.filter(({ ev }) => ev === 'tap').length
  const controls = told.controls as { taps: number }[]
  const counted = { records: all.length, taps,
    sittings: new Set(all.map(({ page }) => page ?? '').filter((page) => page !== '')).size }
  const said = { records: told.records as number, taps: sum(told.hours as number[]),
    sittings: told.sittings as number }
  if (!Bun.deepEquals(counted, said)) {
    wrong(`counted ${JSON.stringify(counted)}, told ${JSON.stringify(said)}`)
  }
  const pressed = sum(controls.map((one) => one.taps))
  // Only the most pressed are listed.
  if (pressed > taps || (controls.length < 15 && pressed !== taps)) {
    wrong(`${taps} taps, told ${pressed} of single controls`)
  }
}

export function schema_look(world: World, told: Json, wrong: Wrong): void {
  const { node } = world.mac.files.find(told.path as string, 0, 'look')
  if (node?.kind !== 'file') return wrong(`no file ${told.path}`)
  // One that a program has open is told of by that program.
  if (node.database !== null) return
  const base = Database.deserialize(new Uint8Array(node.bytes()))
  try {
    const held = base.query('SELECT name FROM sqlite_master WHERE type IN (\'table\', \'view\') ' +
      'AND name NOT LIKE \'sqlite_%\'').all() as { name: string }[]
    const tables = told.tables as { name: string; rows: number; columns: { name: string }[] }[]
    const names = (all: { name: string }[]) => JSON.stringify(all.map(({ name }) => name).sort())
    if (names(held) !== names(tables)) return wrong(`told ${names(tables)}, held ${names(held)}`)
    for (const { name, rows, columns } of tables) {
      const quoted = `"${name.replaceAll('"', '""')}"`
      const count = (base.query(`SELECT COUNT(*) AS n FROM ${quoted}`).get() as { n: number }).n
      const own = base.query(`PRAGMA table_xinfo(${quoted})`).all() as { name: string }[]
      if (rows !== count) wrong(`${name} has ${count} rows, told ${rows}`)
      if (names(own) !== names(columns)) wrong(`${name} has ${names(own)}, told ${names(columns)}`)
    }
  } finally {
    base.close()
  }
}
