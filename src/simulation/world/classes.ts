// Values by class, each class whole: signs by the properties Unicode gives them, names by what
// every object of the language has, numbers by where they stop being whole. Whoever tries a field
// tries one of each class there. The checks ask the same classes what a text shows, turns or hides.

import { pick } from '../outside/chance'
import type { Prng } from '../prng'

// Every sign with a property, of the planes that hold any.
const plane = 0x1_0000
const halves = { first: 0xd800, count: 0x800 }
function signs(property: RegExp, planes: readonly number[] = [0, 1, 2, 3, 14]): string[] {
  return planes.flatMap((at) => {
    const all: string[] = []
    // As many at once as a call takes.
    for (let from = at * plane; from < (at + 1) * plane; from += 0x1000) {
      const some = Array.from({ length: 0x1000 }, (_, more) => from + more)
        .filter((one) => one < halves.first || one >= halves.first + halves.count)
      all.push(String.fromCodePoint(...some))
    }
    return all.join('').match(property) ?? []
  })
}

// Blanks by their shape only, and what stands for a thing that is not there.
const blanks = ['\u2800', '\ufffc', '\u3164', '\u115f', '\u1160', '\uffa0', '\u{1d159}',
  '\u{13441}', '\u{13442}']
// Written before digits and seen, though they are of the kind that is not.
const seen_format = '\\u0600-\\u0605\\u06dd\\u070f\\u0890\\u0891\\u08e2\\u{110bd}\\u{110cd}'
const unseen_one = `(?![${seen_format}])[\\p{Default_Ignorable_Code_Point}\\p{Cf}\\p{Cc}\\p{Z}` +
  `\\p{White_Space}${blanks.join('')}]`
const unseen_only = new RegExp(`^(?:${unseen_one})*$`, 'u')
// These have a say in the order in which the words around them are shown.
const turning = /\p{Bidi_Control}/u
// Letters that only programs read, but for those that make a flag of the sign before them. Others
// that steer a screen and not the words.
const flags = /\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}/gu
const hiding = /[\u{e0000}-\u{e007f}\ufff9-\ufffb]|(?![\t\n\r])\p{Cc}/u

// Whether whoever looks at it sees nothing.
export const is_unseen = (text: string): boolean => unseen_only.test(text)
// Whether it turns the order in which the words after it are shown.
export const turns_words = (text: string): boolean => turning.test(text)
// Whether it holds what a program reads and a person does not see.
export const hides_words = (text: string): boolean => hiding.test(text.replace(flags, ''))
// Whether it holds half a sign, which cannot be written down as it is.
export const is_broken = (text: string): boolean => /\p{Cs}/u.test(text)

const cased = () => signs(/\p{Changes_When_Casemapped}/gu)
  .filter((one) => [one.toLowerCase(), one.toUpperCase()].some((other) =>
    other.length !== one.length))

const signs_made = {
  'turns the words': () => signs(/\p{Bidi_Control}/gu),
  'is not seen': () => signs(/\p{Default_Ignorable_Code_Point}/gu, [0, 1])
    .filter((one) => !turning.test(one)),
  'a blank': () => [...signs(/[\p{Z}\p{White_Space}]/gu, [0]), ...blanks],
  'ends a line': () => ['\n', '\r', '\r\n', '\n\r', '\v', '\f', '\u0085', '\u2028', '\u2029'],
  'a tag': () => signs(/[\u{e0000}-\u{e007f}]/gu, [14]),
  'steers a screen': () => signs(/\p{Cc}/gu, [0]).filter((one) => !/[\t\n\r]/.test(one)),
  'half a sign': () => Array.from({ length: halves.count }, (_, at) =>
    String.fromCharCode(halves.first + at)),
  'of nothing yet': () => signs(/[\p{Cn}\p{Noncharacter_Code_Point}]/gu, [0, 1]),
  'of somebody’s own': () => signs(/\p{Co}/gu, [0, 15]),
  'stands on another': () => signs(/\p{M}/gu, [0, 1]),
  'a digit of another script': () => signs(/(?![0-9])\p{Nd}/gu, [0, 1]),
  'longer in the other case': cased,
  'longer when it is taken apart': () => signs(/(?![\0-\x7f])\p{L}/gu, [0])
    .filter((one) => one.normalize('NFKD').length > 2),
  'written from the right': () => signs(/[\p{Script=Hebrew}\p{Script=Arabic}]/gu, [0])
    .filter((one) => /\p{L}/u.test(one)),
  'of many signs': () => ['👩‍👩‍👧‍👦', '🇮🇳', '👍🏽',
    '🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}', `a${'\u0301'.repeat(40)}`,
    '\u1100\u1161\u11a8', 'क्षि', '1️⃣'],
  'of the upper planes': () => signs(/\p{Extended_Pictographic}|\p{Script=Han}/gu, [1, 2, 3]),
} as const
export type SignClass = keyof typeof signs_made
export const sign_classes = Object.keys(signs_made) as readonly SignClass[]

const signs_kept = new Map<SignClass, readonly string[]>()
export function signs_of(name: SignClass): readonly string[] {
  const kept = signs_kept.get(name) ?? signs_made[name]()
  signs_kept.set(name, kept)
  return kept
}

// Any of any class: each class has the same chance, however many there are of it.
export const sign_some = (prng: Prng): string => pick(prng, signs_of(pick(prng, sign_classes)))

// What every object, list, function and promise of the language has by itself.
export const names_of_all: readonly string[] = [...new Set([Object.prototype, Array.prototype,
  Function.prototype, Promise.prototype].flatMap((one) => Object.getOwnPropertyNames(one)))]
  .concat('prototype', 'toJSON')
const names_of_objects = Object.getOwnPropertyNames(Object.prototype)

// Texts that say something to a program that reads them: each kind with some of its own. What a
// program writes when it had nothing to write is not among them (`by_program` in words.ts).
const meanings = {
  'a number': ['0', '-1', '-0', '007', '1e999', '1_000', '0x10', '١٢', '9007199254740993', '1,5'],
  'a word of a language': ['null', 'true', 'nil', 'None', '[]', '{}', '${x}', '{{x}}', '%s'],
  'a path': ['/', '.', '..', '../..', '/etc/passwd', '~', 'C:\\', 'a/b', '.hidden', '-', '--help'],
  'an address': ['https://example.com/a?b=c&d=1#e', 'file:///etc/passwd', 'javascript:1', '//a.b',
    'mailto:a@example.com', 'data:text/html,x'],
  'a quote': ['"', '\'', '`', '\\', '\\"', '“', '\'\'\'', '"""', '\\u0000', '\\n'],
  'a bracket': ['(', ')', '[', ']', '{', '}', '<', '>', '](', '<!--', ']]>'],
  'of a page': ['<b>&amp;</b>', '</script><script>1</script>', '&lt;', '&#0;', '<img src=x>'],
  'of an address': ['%00', '%', '%2e%2e%2f', '?a=b', '#', '&', '+', ';', '='],
  'of a written page': ['- [ ] x', '| a | b |', '```js\n1\n```', '```', '[x](shape:a)', '# x',
    '---', '**', '_', '> x', '1. x', 'Title: x', '![x](y)'],
  'to somebody': ['@you ', '@', '@all', '/help', '!x', ':', 'a:'],
  'of a command': ['$(x)', '; ls', '| x', '&& x', '*', '$HOME', '!!'],
} as const
export type MeaningClass = keyof typeof meanings
export const meaning_classes = Object.keys(meanings) as readonly MeaningClass[]
export const meaning_some = (prng: Prng): string =>
  pick(prng, meanings[pick(prng, meaning_classes)])

export type Odd<Value = unknown> = { readonly class: string; readonly value: Value }

// Where in the words a sign stands: before them, after them, in their midst, or all around.
const set_in = (prng: Prng, words: string, sign: string): string => pick(prng, [
  () => `${sign}${words}`, () => `${words}${sign}`, () => `${sign}${words}${sign}`,
  () => `${words} ${sign} ${words}`, () => `${words} a${sign}b`,
])()

// The words with something of each class in them: a program that reads them has to take them as
// they are, or refuse them.
export function texts_around(prng: Prng, words: string): Odd<string>[] {
  return [
    ...sign_classes.map((name) =>
      ({ class: name, value: set_in(prng, words, pick(prng, signs_of(name))) })),
    ...meaning_classes.map((name) =>
      ({ class: name, value: set_in(prng, words, pick<string>(prng, meanings[name])) })),
    { class: 'blanks at both ends', value: `  ${words}\t ` },
    { class: 'many lines', value: `${words}${'\n'.repeat(prng.between(2, 40))}${words}` },
  ]
}

const alone: readonly SignClass[] = ['turns the words', 'is not seen', 'a blank', 'ends a line',
  'a tag', 'steers a screen', 'half a sign', 'stands on another', 'of nothing yet']
// Texts without any words: nothing at all, or signs of one class only.
export function texts_empty(prng: Prng): Odd<string>[] {
  return [{ class: 'nothing', value: '' }, { class: 'spaces', value: '   ' },
    ...alone.map((name) => ({ class: `only: ${name}`,
      value: Array.from({ length: prng.between(1, 3) }, () => pick(prng, signs_of(name)))
        .join('') })),
    { class: 'the name of what every object has', value: pick(prng, names_of_objects) },
    { class: 'the name of what some object has', value: pick(prng, names_of_all) },
    ...meaning_classes.map((name) => ({ class: `only: ${name}`,
      value: pick<string>(prng, meanings[name]) }))]
}

export const numbers_odd: readonly Odd<number>[] = [
  { class: 'none', value: 0 }, { class: 'less than none', value: -1 },
  { class: 'not whole', value: 1.5 }, { class: 'hardly any', value: Number.MIN_VALUE },
  { class: 'more than 31 bits', value: 2 ** 31 },
  { class: 'more than 32 bits', value: 2 ** 32 + 1 }, { class: 'no longer exact', value: 2 ** 53 },
  { class: 'the most there is', value: Number.MAX_VALUE },
  { class: 'less than all', value: -Number.MAX_VALUE },
]

// As a program can send it: one key of these, with a value of its own.
const with_key = (key: string, value: unknown): unknown =>
  JSON.parse(`{${JSON.stringify(key)}:${JSON.stringify(value)}}`)

// A value of each type there is, and of each form of it.
export function values_odd(prng: Prng): Odd[] {
  const deep = prng.between(20, 200)
  return [
    { class: 'null', value: null }, { class: 'true', value: true },
    { class: 'false', value: false }, ...numbers_odd, ...texts_empty(prng),
    { class: 'a long text', value: 'x'.repeat(5000) },
    { class: 'a number as a text', value: String(prng.below(1000)) },
    { class: 'a list of nothing', value: [] }, { class: 'a list of null', value: [null] },
    { class: 'a list of a text', value: ['x'] }, { class: 'a list in a list', value: [[]] },
    { class: 'an object of nothing', value: {} },
    { class: 'an object like a list', value: { length: 3 } },
    { class: 'an object with a name every object has',
      value: with_key(pick(prng, names_of_objects), pick(prng, ['x', null, {}])) },
    { class: 'an object to wait for', value: { then: 'x' } },
    { class: 'far down', value: JSON.parse(`${'['.repeat(deep)}${']'.repeat(deep)}`) as unknown },
  ]
}

export const value_some = (prng: Prng): unknown => {
  const all = values_odd(prng)
  // Each type has its chance: most classes are of texts.
  const texts = prng.chance(0.4)
  return pick(prng, all.filter(({ value }) => (typeof value === 'string') === texts)).value
}
