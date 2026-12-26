// The program that shows web pages to agents, `blood-browser`, as the `yink web-…` commands start
// it: behind `sandbox-exec`, which every Mac has. The web is made up here. Its pages are long,
// short, empty or broken, and the browser is slow, fails or never ends. What it printed is kept,
// to be compared with what the command tells of it.

import path from 'node:path'
import { pick, pick_weighted, prng_named } from '../outside/chance'
import type { Program } from '../outside/program'
import type { Prng } from '../prng'
import type { World } from '../world/world'
import { png_file } from './picture'

const sandbox_file = '/usr/bin/sandbox-exec'
const name = 'blood-browser'

export type Visit = { readonly url: string; readonly printed: string; readonly at_ms: number }

const visits_known = new WeakMap<World, Visit[]>()
export function visits_of(world: World): Visit[] {
  const known = visits_known.get(world) ?? []
  visits_known.set(world, known)
  return known
}

type Way = 'well' | 'slow' | 'much' | 'nothing' | 'fails' | 'late' | 'hangs'
const ways: readonly (readonly [Way, number])[] = [
  ['well', 82], ['slow', 5], ['much', 2], ['nothing', 2], ['fails', 4], ['late', 3], ['hangs', 2],
]

const line = 'The band plays at nine, and the doors open an hour before. '
const heading = (prng: Prng, at: number) =>
  `Evening ${at} – ${pick(prng, ['**Jazz**', 'Ñandú 🎷', '夜'])}`

// Pages differ by their address, and are the same each time.
type Page = (prng: Prng, whole: boolean, runs_code: boolean) => string
const pages: readonly (readonly [Page, number])[] = [
  [(prng) => `# ${heading(prng, 1)}\n\n${line.repeat(prng.between(12, 1200))}`, 5],
  // Its middle part is only a small piece of it.
  [
    (prng, whole) => `# ${heading(prng, 1)}\n\n${line.repeat(whole ? prng.between(30, 300) : 3)}`,
    3,
  ],
  [
    (_, whole) => `${whole ? line.repeat(60) : ''}This website uses cookies.\n${line.repeat(12)}`,
    2,
  ],
  // Nothing comes of its own code.
  [(_, __, runs_code) => (runs_code ? 'Something went wrong. Reload.' : line.repeat(40)), 2],
  [() => '', 1],
]

// What a search found, with what is none of it: an address twice, one of the searcher's own, and
// one of a private network.
function found(prng: Prng): string {
  const others = ['https://duckduckgo.com/y.js?ad=1', 'http://192.168.0.1/', 'mailto:a@example.org']
  const hits = Array.from({ length: prng.below(26) }, (_, at) => {
    const url = prng.chance(0.15) ? pick(prng, others)
      : `https://site${prng.below(30)}.example.org/evening?at=${at}`
    const more = prng.chance(0.2) ? '' : `\n${line.repeat(prng.between(1, 9))}`
    return `## [${heading(prng, at)}](${url}${prng.chance(0.2) ? ' "Evenings"' : ''})\n${more}\n`
  })
  return `# Search\n\n${hits.join('\n')}`
}

function text_of(world: World, url: string, words: readonly string[]): string {
  const prng = prng_named(world.seed, url)
  if (/[?&]q=/.test(url)) return found(prng)
  const whole = !words.includes('--main-only') && !words.includes('--selector')
  return pick_weighted(prng, pages)(prng, whole, !words.includes('--no-js'))
}

function browses(world: World, program: Program): void {
  const [, , profile, , what, ...words] = program.options.argv
  const { random } = program
  const { files } = world.mac
  const end = (code: number, said = '') => {
    if (said !== '') program.output(2, Buffer.from(said))
    program.finish({ code, signal: null, error: null })
  }
  const after = (name_of: string) => words[words.indexOf(name_of) + 1]
  if (files.text(profile ?? '') === null) return end(65, `sandbox-exec: ${profile}: no such file\n`)
  const url = words.at(-1)!
  const way = world.calm ? 'well' : pick_weighted(random, ways)
  world.note(`${name} ${what} ${url.slice(0, 80)}: ${way}`)
  if (way === 'hangs') return
  const patience_ms = Number(after('--timeout'))
  const ms = way === 'late' ? patience_ms
    : way === 'slow' ? random.between(3000, patience_ms) : random.between(60, 3000)
  world.clock.after(ms, program, () => {
    if (way === 'late') return end(5, 'timeout\n')
    if (way === 'fails') return end(random.between(1, 4), pick(random, ['', 'dns error\n']))
    if (way === 'nothing') return end(0)
    if (what === 'screenshot') {
      const file = after('-o')!
      // Whoever asked for it may have ended, and its folder with it.
      if (files.find_quietly(path.dirname(file), 0, 'look', true)?.node) {
        files.make_file(file, png_file(random, random.between(1, 90), random.between(1, 90)))
      }
      return end(0)
    }
    const text = text_of(world, url, words) + (way === 'much' ? line.repeat(12_000) : '')
    visits_of(world).push({ url, printed: text, at_ms: world.clock.elapsed_ms() })
    program.output(1, Buffer.from(text))
    end(0)
  })
}

export function web_install(world: World): void {
  const { mac } = world
  mac.install(sandbox_file, { live: (program) => browses(world, program) })
  const prng = prng_named(world.seed, 'web')
  const packed = `@context-dot-dev/${name}-darwin-arm64/bin/${name}`
  const place = pick(prng, [
    `/usr/local/bin/${name}`, `${mac.home}/.npm/_npx/4f1c/node_modules/${packed}`, null,
  ])
  // It runs only behind the other.
  if (place !== null) mac.install(place, { live: (program) => browses(world, program) })
  web_there.set(world, place !== null)
}

const web_there = new WeakMap<World, boolean>()
export const web_installed = (world: World): boolean => web_there.get(world) === true
