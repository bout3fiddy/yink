// Answers as agents write them: not one line of words alone, but several parts in the marks that
// Yink reads (src/client/chat_markup.ts), with questions at the end for the person to say yes or
// no to (src/shared/answer_yes.ts). The mark of the answer stands in it once.

import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import type { World } from '../world/world'
import { ledger_of } from './ledger'

// Longer ones are at the limit of what may be sent, and stay as they are.
const shaped_max = 1000
const shapes_max = 200

const nouns = ['the plan', 'tests', 'both pages', 'a wider table', 'the boat', 'budget', 'colours']
// Some words, few enough for that many characters.
type Say = (length_max?: number) => string
const say_with = (prng: Prng): Say => (length_max = 80) =>
  Array.from({ length: prng.between(1, Math.max(1, Math.floor(length_max / 14))) },
    () => pick(prng, nouns)).join(' and ')

const table = (say: Say, prng: Prng) => {
  const columns = prng.between(1, 4)
  const row = () => `| ${Array.from({ length: columns }, () => say(20)).join(' | ')} |`
  const line = `|${' --- |'.repeat(columns)}`
  return [row(), line, ...Array.from({ length: prng.between(1, 6) }, row)].join('\n')
}

const many = (prng: Prng, one: (at: number) => string) =>
  Array.from({ length: prng.between(1, 6) }, (_, at) => one(at)).join('\n')

const languages = ['', 'ts', 'sh', 'diff', 'json']
const parts: readonly ((say: Say, prng: Prng) => string)[] = [
  (say) => say(300), (say) => `${say()}. ${say()}.\n${say()}`,
  (say, prng) => `${'#'.repeat(prng.between(1, 4))} ${say(50)}`,
  (say, prng) => many(prng, () => `- ${say()}`),
  (say, prng) => many(prng, (at) => `${at + 1}. ${say()}`),
  (say, prng) => many(prng, (at) => `${' '.repeat(at % 3 * 2)}* **${say(20)}**: ${say()}`),
  (say, prng) => many(prng, () => `- [${prng.chance(0.5) ? 'x' : ' '}] ${say()}`),
  (say) => `> ${say()}\n> ${say()}`,
  (say, prng) => `\`\`\`${pick(prng, languages)}\n${say()}\n  ${say()}\n\`\`\``,
  table,
  (say, prng) => `See \`src/${say(20)}.ts:${prng.below(900)}\` and [${say(20)}](${
    `https://example.com/${prng.below(99)}`}).`,
  (say) => `*${say(30)}* and __${say(30)}__, ~~${say(30)}~~.`,
  (say) => `![${say(20)}](https://example.com/picture.png)`,
  () => '---',
]

function question(say: Say, prng: Prng, at: number): string {
  const choices = Array.from({ length: prng.between(2, 4) }, (_, which) =>
    `${which + 1} ${say(20)}`)
  return `${at + 1}. ${pick(prng, ['Push', 'Keep', 'Draw'])} ${say(60)} in part ${at + 1}?${
    prng.chance(0.4) ? ` [${choices.join(' | ')}]` : ''}`
}

const ends: readonly ((say: Say, prng: Prng) => string)[] = [
  (say, prng) => `Asks:\n${Array.from({ length: prng.between(1, 4) },
    (_, at) => question(say, prng, at)).join('\n')}`,
  (say) => `Shall I build ${say(60)}?`,
]

// The shapes an agent knows of: those a request names, and those it last read the board to have.
export function shapes_read(world: World, id: string): string[] {
  const ledger = ledger_of(world)
  const handed = ledger.handed.filter((one) => one.id === id).at(-1)
  if (handed === undefined) return []
  const board = ledger.requests.find((one) => one.id === id)?.board
  const told = `${handed.text}\n${JSON.stringify(handed.raw)}`
  const named = [...told.matchAll(/\b(shape:[\w.-]{1,128})/g)].map(([, one]) => one!)
  const known = [...named, ...(board === undefined ? [] : ledger.read.get(board) ?? [])]
  return [...new Set(known)].slice(0, shapes_max)
}

// Words that lead to shapes of the drawing, as Yink's help has agents write them.
function places(say: Say, prng: Prng, shapes: readonly string[]): string {
  const line = prng.chance(0.2) ? ` @${prng.between(1, 40)}` : ''
  return many(prng, () => {
    const some = Array.from({ length: line === '' ? prng.between(1, 3) : 1 }, () =>
      pick(prng, shapes))
    return `${say(30)} is in [${say(30)}](${some.join(' ')}${line}).`
  })
}

// Notes that fit no sentence, each pinned to its shapes (src/shared/shape_comments.ts).
function pinned(say: Say, prng: Prng, shapes: readonly string[]): string {
  const lines = Array.from({ length: prng.between(1, 4) }, (_, at) => {
    const some = [...new Set([pick(prng, shapes), pick(prng, shapes)])].sort()
    return `${at + 1}. [${some.slice(0, prng.between(1, 2)).join(' ')}] ${say(80)}`
  })
  return `Comments on shapes:\n${lines.join('\n')}`
}

// `text` as it is, or among other parts.
export function answer_shaped(prng: Prng, text: string, shapes: readonly string[]): string {
  if (text.length > shaped_max || prng.chance(0.4)) return text
  const say = say_with(prng)
  const some = Array.from({ length: prng.between(0, 4) }, () => pick(prng, parts)(say, prng))
  if (shapes.length > 0 && prng.chance(0.5)) some.push(places(say, prng, shapes))
  const end = shapes.length > 0 && prng.chance(0.3) ? [pinned(say, prng, shapes)]
    : prng.chance(0.4) ? [pick(prng, ends)(say, prng)] : []
  return [text, ...some, ...end].join('\n\n')
}
