// An AI program asked once, with everything on its input, and answered in words: a note on a page,
// or a board's notes made shorter. What it gives for those is noted, to be compared with the file.

import { pick, pick_weighted } from '../outside/chance'
import type { Program } from '../outside/program'
import type { Prng } from '../prng'
import { whole_check } from '../world/whole'
import { words } from '../world/words'
import type { World } from '../world/world'
import { ledger_of } from './ledger'
import { board_of, input_whole } from './wire'

const asked_shorter = /^Condense the AGENTS\.md of the whiteboard [^]*?\nThe file:\n([^]*)$/
const chars_wanted = 1000

// The file as somebody makes it shorter who does as told, and as one does who does not.
function shorter(prng: Prng, text: string, more: string): string {
  const all = text.trim().split('\n')
  const kept = all.filter((line, at) =>
    (at === 0 && line.startsWith('# ')) || /^About:/i.test(line))
  for (const line of [...all, more]) {
    if (kept.includes(line) || prng.chance(0.4)) continue
    if (kept.join('\n').length + line.length < chars_wanted - 10) kept.push(line)
  }
  const good = kept.join('\n')
  return pick_weighted<() => string>(prng, [
    [() => good, 6], [() => `\`\`\`md\n${good}\n\`\`\``, 1], [() => '', 0.5],
    // Without its title or what the board is about, longer than before, or with words around it.
    [() => kept.slice(1).join('\n'), 0.7],
    [() => kept.filter((line) => !/^About:/i.test(line)).join('\n'), 0.7],
    [() => good.replace(/^# .*/, `# ${more}`), 0.5], [() => `${text}\n${more}`, 0.7],
    [() => `Here is the file:\n\n${good}`, 0.7], [() => more.repeat(pick(prng, [90, 4000])), 0.3],
  ])()
}

export async function note_writes(world: World, program: Program): Promise<void> {
  const asked = await input_whole(program)
  whole_check(world, 'A program that writes notes', 'what it is given', asked)
  const { random } = program
  const trouble = ledger_of(world).trouble()
  const [kept] = asked_shorter.exec(asked)?.slice(1) ?? []
  const long = random.chance(trouble * 0.1) ? 40 * 60_000 : 20_000
  world.clock.after(random.between(200, long), program, () => {
    const mark = world.mark('agent note', world.you, board_of(program))
    const text = kept === undefined ? words(random, mark.word, 1500)
      : shorter(random, kept, mark.word)
    if (asked.startsWith('Write the note of the page ')) {
      ledger_of(world).page_notes.push({ word: mark.word, board: board_of(program),
        from: world.marks.in(asked).map(({ word }) => word) })
    }
    if (kept !== undefined) {
      ledger_of(world).shortened.push({ before: kept, said: text })
      world.agents_did += 1
    }
    if (random.chance(0.9)) program.output(1, Buffer.from(text))
    program.finish({ code: random.chance(0.9) ? 0 : 1, signal: null, error: null })
  })
}
