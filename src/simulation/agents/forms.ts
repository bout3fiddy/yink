// Answers that end with questions, in every form agents write them. Yink tells them of one
// ("Asks:", then a numbered line each, src/cli/whiteboard_directives.ts); others come near it.
// What was asked is kept, to be compared with what the person is shown and what comes back.

import { pick } from '../outside/chance'
import type { Program } from '../outside/program'
import type { Prng } from '../prng'
import type { World } from '../world/world'
import type { Agent } from './ledger'
import { untroubled } from './untroubled'

export type Asked = {
  readonly text: string
  // The one word of it that stands nowhere else.
  readonly word: string
  // What it may be answered with: none for a yes or no.
  readonly choices: readonly string[]
}

export type Form = {
  readonly board: string
  // As Yink told the agent to write it.
  readonly told: boolean
  readonly questions: readonly Asked[]
  // What the answer says, given its own words.
  text(plain: string): string
  // Whether nothing went wrong since it was thought of.
  readonly well: () => boolean
  // Once an agent answered in it.
  said: { readonly agent: Agent; readonly program: Program; readonly ids: readonly string[] } | null
}

const befores = ['', '', '', 'Push ', '“Keep” ', '"Keep" and ', '`src/a.ts`: ', '**Now**: ',
  '*whole* ', '@lib ', '@Ada ', '[draft] ', '(small) ', '- ', '# ', '> ', '1. ', '2) ', '$5 for ',
  '3 ', '<b> ', '\\', '| a | ', '🛶 ', 'https://example.com/a?b=1 ', '[x] ', '~~old~~ ', '_so_ ']
const afters = ['', '', '', ' now', ' (or later)', ' in `b.ts`', ' “today”', ' 2.', ' to 1.5',
  ' **fully**', ' [draft] too', ' — all', ' at 10:30', ' for @lib', ' yes', ' No', ' é']
const choice_words = ['Swipe', 'Smaller text', 'Yes', 'No', 'yes', '1', '2', '1. First', 'a',
  'Keep', 'Keep all', '`main`', '**Both**', '@lib', '“Now”', 'Now, not later', '10 %', 'Ja, é',
  '(none)', '3 px', '-', 'x?', '…'] as const
const ends = ['?', '?', '?', '?', ' ?', '', '.', '??', '?!']
const heads = ['Asks:', '**Asks:**', 'Asks', '## Asks:', 'asks:', '**Asks**:', 'Asks: ']
const breaks = ['\r\n', '\n\n', '  \n', '\r', '\u2028']

function question(world: World, prng: Prng, board: string, told: boolean): Asked {
  const { word } = world.mark('question', world.you, board)
  const text = `${pick(prng, befores)}${word}${pick(prng, afters)}${
    told ? '?' : pick(prng, ends)}`
  if (prng.chance(0.5)) return { text, word, choices: [] }
  const choices = new Set<string>()
  const count = prng.between(2, 5)
  while (choices.size < count) choices.add(pick(prng, choice_words))
  return { text, word, choices: [...choices] }
}

const line = ({ text, choices }: Asked): string =>
  `${text}${choices.length > 0 ? ` [${choices.join(' | ')}]` : ''}`

export function form_some(
  world: World, prng: Prng, board: string, shapes: readonly string[],
): Form {
  const told = prng.chance(0.6)
  const spoken = !told && prng.chance(0.4)
  const questions = Array.from({ length: spoken ? 1 : pick(prng, [1, 1, 2, 3, 8]) }, () =>
    question(world, prng, board, told))
  const pinned = shapes.length > 0 && prng.chance(0.3)
    ? [`Comments on shapes:\n1. [${pick(prng, shapes)}] look here`] : []
  const numbered = questions.map((one, at) =>
    `${at + 1}${told || prng.chance(0.8) ? '.' : ')'} ${line(one)}`)
  const block = spoken ? `Shall I go on with ${questions[0]!.word}?`
    : [told ? 'Asks:' : pick(prng, heads), ...numbered].join('\n')
  const after = !told && prng.chance(0.2) ? ['That is all.'] : []
  const ends_with = told ? '\n' : prng.chance(0.5) ? '\n' : pick(prng, breaks)
  const title = prng.chance(0.3) ? ['# What I did'] : []
  return {
    board, told, said: null, well: untroubled(world),
    questions: spoken ? [{ ...questions[0]!, text: block, choices: [] }] : questions,
    text: (plain) =>
      [...title, plain, ...pinned, block, ...after].join('\n\n').replaceAll('\n', ends_with),
  }
}
