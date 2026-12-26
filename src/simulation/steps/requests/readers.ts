// Whoever may see a board can load whatever stands on it: a guest and a paired device get the same
// files as the person at the computer.

import type { Answer, Browser } from '../../world/browser'
import type { World } from '../../world/world'
import { guests_in } from '../people'

const readers_max = 3

// Whether the board is reached and lets them in just now. A device whose line to the computer is
// lost is told so by whatever stands at its address: how it finds the way again is looked at
// elsewhere (steps/roads.ts).
async function lets_in(browser: Browser): Promise<boolean> {
  if (browser.program.gone) return false
  const { ok, json } = await browser.ask('/api/multiplayer/me')
  return ok && (browser.person.kind === 'you' || json?.guest !== undefined)
}

// `whole` is what the person at the computer got from there.
export async function all_load(
  world: World, board: string, what: string, path: string, whole: Answer,
): Promise<void> {
  const guests = guests_in(world).filter(({ person }) => person.rights.at(-1)?.board === board)
  for (const reader of [...guests, ...world.paired].slice(0, readers_max)) {
    if (!(await lets_in(reader))) continue
    const got = await reader.ask(path)
    if (got.status === whole.status && Buffer.compare(got.bytes, whole.bytes) === 0) continue
    // A right may end just now, and a board be told to go.
    if (!(await lets_in(reader)) || !world.serving()) continue
    const { kind } = reader.person
    const who = kind === 'you' ? 'a paired device' : `a ${kind}`
    world.finding('files come back as sent', `${who} does not get ${what} on their board: ${
      got.status}`, `Someone who may see a board does not get ${what} that stands on it (${who}).`,
      `${path}\nthe computer: ${whole.status}, ${whole.bytes.length} bytes\n${
        reader.computer.host.name}: ${got.status}, ${got.bytes.length} bytes ${
        got.ok ? '' : got.text.slice(0, 300)}${got.error ?? ''}`)
  }
}
