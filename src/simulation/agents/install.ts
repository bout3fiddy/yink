// The AI programs on the simulated computer, and the person's file that says how each is started.

import { Database } from 'bun:sqlite'
import { pick, prng_named } from '../outside/chance'
import type { Program } from '../outside/program'
import type { World } from '../world/world'
import { acks_install } from './acks'
import { asks_watch } from './command_asks'
import { agy_live } from './agy'
import { by_hand_install } from './by_hand'
import { claude_live } from './claude'
import { codex_live } from './codex'
import { ear_file, ear_there, ears_install } from './ears'
import { ledger_of } from './ledger'
import { folders_watch } from './own_folders'
import { receiver_install } from './receiver'
import { web_install } from './web'

// A file of numbers another program keeps, for commands and boards to read.
let feed: Uint8Array | null = null

function feed_install(world: World): void {
  if (feed === null) {
    const made = new Database(':memory:')
    made.run('CREATE TABLE spent (day TEXT, what TEXT, usd REAL)')
    made.run("INSERT INTO spent VALUES ('mon', 'tea', 3.5), ('tue', 'paper', 12), ('wed', NULL, 0)")
    feed = made.serialize()
    made.close()
  }
  const file = `${world.place.data}/feeds/spending.sqlite`
  world.mac.files.make_file(file, new Uint8Array(feed), 0o600)
}

export function agents_install(world: World): void {
  const { mac } = world
  const live = (run: (world: World, program: Program) => void) =>
    ({ live: (program: Program) => run(world, program) })
  mac.install('/opt/homebrew/bin/claude', {
    ...live(claude_live),
    answer: ({ args }) => args.includes('--version')
      ? { code: 0, stdout: '2.1.358 (Claude Code)\n' } : { code: 1 },
  })
  mac.install('/opt/homebrew/bin/codex', live(codex_live))
  mac.install(`${mac.home}/.local/bin/agy`, live(agy_live))
  mac.install('/bin/sleep', live((_, program) => {
    const seconds = Number(program.options.argv[1])
    world.clock.after(seconds * 1000, program, () =>
      program.finish({ code: 0, signal: null, error: null }))
  }))

  // What became of an agent is asked long after its program ended.
  mac.remembers = ({ options }) => options.argv.includes('agent-host')
  acks_install(world)
  asks_watch(world)
  folders_watch(world)
  by_hand_install(world)
  receiver_install(world)
  ears_install(world)
  feed_install(world)
  web_install(world)
  const prng = prng_named(world.seed, 'agents')
  const ledger = ledger_of(world)
  ledger.temper.trouble = prng.chance(0.35) ? 0 : prng.fraction() * 1.2
  ledger.temper.slow = prng.chance(0.5) ? 0 : prng.fraction()

  // How many agents stay awake when nobody asks them anything: fewer in some runs.
  if (prng_named(world.seed, 'floors').chance(0.4)) {
    const kept = prng_named(world.seed, 'kept')
    const warm = kept.below(2)
    mac.env.TLDRAW_SYNC_WARM_AGENTS = String(warm)
    mac.env.TLDRAW_SYNC_KEPT_AGENTS = String(warm + kept.below(2))
  }

  const permissions = () => pick(prng, ['never-ask', 'never-ask', 'auto', 'ask'])
  const ear = ear_there(world) ? [`transcriber = "${ear_file(world)}"`] : []
  const table = (name: string, start: string, notes: string, drawer: string) => [
    `[${name}]`, `start = "${start}"`, `permissions = "${permissions()}"`, 'folder = "~"', ...ear,
    ...(prng.chance(0.4) ? [`notes = "${notes}"`] : []),
    ...(prng.chance(0.5) ? [`drawer = "${drawer}"`] : []),
    ...(prng.chance(0.2) ? [`model = "${drawer}"`] : []), '',
  ]
  const text = [
    ...table('Claude', 'claude', 'haiku', 'sonnet'),
    ...(prng.chance(0.8) ? table('ChatGPT', 'codex', 'gpt-small', 'gpt-small') : []),
    ...(prng.chance(0.8) ? table('Antigravity', 'agy', 'gemini-flash', 'gemini-flash') : []),
  ].join('\n')
  mac.files.make_file(`${mac.home}/.config/tldraw-sync/agents.toml`, text, 0o600)
}
