// A board's own notes, AGENTS.md in its folder: agents write there what the next one should know,
// and take away what is over.

import type { Prng } from '../prng'
import type { Mark } from '../world/marks'
import type { World } from '../world/world'
import { board_folder } from './file_put'
import { board_words_written } from '../steps/requests/settings'

// As long as an agent lets them grow, though it is told to stay far below.
const chars_most = 5000

export function notes_file(world: World, board: string): string | null {
  const file = `${board_folder(world, board)}/AGENTS.md`
  return world.mac.files.text(file) === null ? null : file
}

// Adds a few lines, each with a mark of its own, or puts them in the place of others.
export function notes_edit(
  world: World, prng: Prng, board: string, mark: () => Mark,
): void {
  const file = notes_file(world, board)
  if (file === null) return
  const lines = world.mac.files.text(file)!.trimEnd().split('\n')
  const more = Array.from({ length: prng.between(1, 7) }, () =>
    `- ${world.words(prng, mark(), 200, 0.05)} ${'and so on '.repeat(prng.below(50))}`.trimEnd())
  // The title and what the board is about stay.
  const from = Math.min(lines.length, 4)
  if (prng.chance(0.2)) lines.splice(from + prng.below(lines.length - from + 1), prng.below(4))
  const text = [...lines, ...more].join('\n')
  if (text.length > chars_most) return
  world.mac.files.make_file(file, Buffer.from(`${text}\n`), 0o600)
  world.agents_did += 1
  board_words_written(world, board, text)
}
