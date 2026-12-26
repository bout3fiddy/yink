// Who an agent is told that a message is from: the person, a guest by their name and as a guest,
// or another agent as an agent, by its name where the board knows it.

import type { Mark } from '../world/marks'
import type { World } from '../world/world'
import type { Agent } from './ledger'
import { makers_look } from '../steps/requests/makers'

const header = /^([^\n]*?) says on the board \(request [0-9a-f-]{36}\):\n\n([^]*)$/

const says_kind = { guest: /\bguest\b/i, agent: /\bagent\b/i }

// Whose words they are, where all in it are of one.
function author_of(world: World, words: string): Mark['author'] | null {
  const all = new Set(world.marks.in(words).map(({ author }) => author))
  return all.size === 1 ? [...all][0]! : null
}

export function sender_check(
  world: World, agent: Agent, text: string, raw: Record<string, unknown> | null,
): void {
  if (raw !== null) makers_look(world, 'what is handed to an agent', [raw])
  const [, from, rest = ''] = header.exec(text) ?? []
  if (from === undefined) return
  // What stands after the words may tell of others.
  const words = rest.split('\n\n')[0]!
  const author = author_of(world, words)
  if (author === null || author === agent.person) return
  const wrong = (what: string) => {
    world.finding('it is told who said it', `${what}: ${author.kind}`,
      `An agent is handed words of ${author.name} as those of “${
        world.marks.in(from).reduce((now, { word }) => now.replaceAll(word, '…'), from)}”.`,
      `${words.slice(0, 300)}\n${text.slice(0, 1500)}`)
  }
  if (author.kind === 'you') {
    // What a guest suggests the person may write anew before it goes to an agent.
    if (says_kind.agent.test(from)) wrong('the person’s words are said to be another’s')
    return
  }
  if (author.kind !== 'guest' && author.kind !== 'agent') return
  if (!says_kind[author.kind].test(from)) wrong('not told that it is one')
}
