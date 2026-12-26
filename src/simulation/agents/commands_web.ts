// The commands with which an agent, or the person in a terminal, reads the web. What they tell is
// held against what the browser printed (web.ts).

import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import type { Given, Json, Makings } from './commands'
import { file_put } from './file_put'
import { visits_of, web_installed } from './web'

const wanted = [
  'jazz in town tonight',
  'plumbers – Eindhoven',
  'wie repariert man ein Rad?',
  '夜 & 昼',
]
const address = (prng: Prng) => `https://site${prng.below(30)}.example.org/${pick(prng, [
  '', 'evening?at=2', 'a/b%20c#part', `long/${'x'.repeat(prng.below(1500))}`,
])}`
// On the computer itself, in its private network, or nothing a browser opens.
const refused = [
  'http://localhost:7357/',
  'http://127.0.0.1:7357/api/status',
  'http://2130706433/',
  'http://[::1]:7357/',
  'http://[::ffff:192.168.0.1]/',
  'http://10.0.0.7/',
  'http://printer.local/',
  'http://169.254.169.254/latest',
  'file:///etc/hosts',
  'https://ada:pw@example.org/',
  'evening',
  '',
]
// Not a number, or not one it takes.
const numbers_odd = ['0', '-1', '2.5', 'many', '1000000']

// Mostly none, now and then one it takes, and seldom one it does not.
function numbered(given: Given, name: string, least: number, most: number) {
  const { prng, world } = given
  if (!world.calm && prng.chance(0.08))
    return { args: [name, pick(prng, numbers_odd)], good: false }
  if (prng.chance(0.6)) return { args: [], good: true }
  return { args: [name, String(prng.between(least, most))], good: true }
}

type Asked = { readonly args: readonly string[]; readonly good: boolean }
function made(given: Given, parts: readonly Asked[], judge: (json: Json) => void) {
  const good = parts.every((part) => part.good)
  return {
    args: [...parts.flatMap(({ args }) => args), '--json'], odd: !good, fails: !good,
    // The browser fails by itself, too, but not once all is well.
    works: good && given.world.calm && web_installed(given.world),
    judge: (json: Json, code: number) => code === 0 ? judge(json) : undefined,
  }
}

const url_of = ({ prng, world }: Given): Asked => !world.calm && prng.chance(0.25)
  ? { args: ['--url', pick(prng, refused)], good: false }
  : { args: ['--url', address(prng)], good: true }

// What the browser may have printed for this command: it is asked up to three times.
const printed = ({ world }: Given, url: string, since_ms: number): string[] =>
  visits_of(world).filter((one) => one.url === url && one.at_ms >= since_ms)
    .map((one) => one.printed)

function wrong(given: Given, what: string, words: string, json: Json): void {
  given.world.finding(
    'what is told is so',
    `the web: ${what}`,
    words,
    JSON.stringify(json).slice(0, 900),
  )
}

function read_judge(given: Given, since_ms: number, json: Json): void {
  const { url, markdown, truncated } = json as { url: string; markdown: string; truncated: boolean }
  const whole = printed(given, url, since_ms).filter((text) => text.startsWith(markdown))
  if (whole.length === 0) {
    return wrong(
      given,
      'another page',
      'What web-read tells is not what the browser printed.',
      json,
    )
  }
  if (!truncated && whole.every((text) => text.length > markdown.length)) {
    wrong(given, 'cut', 'web-read leaves out the end of a page and does not say so.', json)
  }
}

function search_judge(given: Given, since_ms: number, most: number, json: Json): void {
  const { search_url, results } = json as { search_url: string; results: { url: string }[] }
  const [text = ''] = printed(given, search_url, since_ms)
  const strange = results.filter(({ url }) => !text.includes(url))
  if (strange.length > 0 || results.length > most) {
    wrong(given, 'found', 'web-search tells of something the search did not find.', json)
  }
}

function shot_judge(given: Given, json: Json): void {
  const { file, bytes } = json as { file: string; bytes: number }
  const kept = given.world.mac.files.find_quietly(file, 0, 'look', true)?.node
  if (kept?.kind === 'file' && kept.bytes().length === bytes) return
  wrong(given, 'no picture', 'web-shot says that it saved a picture, which is not there.', json)
}

const now = ({ world }: Given) => world.clock.elapsed_ms()

export const makings_web: Makings = {
  'web-search': {
    by: 'both', weight: 1,
    make: (given) => {
      const { prng, world } = given
      const limit = numbered(given, '--limit', 1, 20)
      const nothing = !world.calm && prng.chance(0.05)
      const query = { args: ['--query', nothing ? ' ' : pick(prng, wanted)], good: !nothing }
      const other = prng.chance(0.1)
        ? { args: ['--search-url', 'https://find.example.org/?q='], good: true }
        : { args: [], good: true }
      const most = Number(limit.args[1] ?? 8)
      const since_ms = now(given)
      return made(given, [query, limit, other, numbered(given, '--timeout', 1000, 30_000)],
        (json) => search_judge(given, since_ms, most, json))
    },
  },
  'web-read': {
    by: 'both', weight: 1,
    make: (given) => {
      const { prng } = given
      const more = ['--full', '--no-js', '--selector main'].filter(() => prng.chance(0.15))
      const since_ms = now(given)
      return made(given, [
        url_of(given), numbered(given, '--limit', 200, 50_000),
        { args: more.flatMap((one) => one.split(' ')), good: true },
        numbered(given, '--timeout', 1000, 30_000),
      ], (json) => read_judge(given, since_ms, json))
    },
  },
  'web-shot': {
    by: 'both', weight: 0.7,
    make: (given) => {
      const { prng, world } = given
      const folder = `${given.cwd}/shots ${prng.below(3)}`
      // Somebody’s file may be there already.
      const file = prng.chance(0.2) ? file_put(given, 'shot.png', 'mine') : `${folder}/page.png`
      const odd = !world.calm && prng.chance(0.08)
      const size = odd ? 'wide' : `${prng.between(10, 9999)}x${prng.between(10, 9999)}`
      return made(
        given,
        [
          url_of(given),
          { args: ['--out', file], good: true },
          { args: prng.chance(0.3) ? ['--full-page'] : [], good: true },
          prng.chance(0.3) || odd
            ? { args: ['--viewport', size], good: !odd }
            : { args: [], good: true },
        ],
        (json) => shot_judge(given, json),
      )
    },
  },
}
