// The files of numbers behind dashboards, and the person's own program that keeps them: it writes
// new numbers, puts a new file in the place of the old one, takes a file away, or leaves something
// there that is no file of numbers. Yink only ever reads them.

import path from 'node:path'
import { pick, pick_weighted, prng_named } from '../../outside/chance'
import { database_module, type Program } from '../../outside/program'
import type { Prng } from '../../prng'
import type { World } from '../../world/world'
import { feed as spent_name } from '../../pen/kinds_text'
import { days, heads } from './feed_sql'

type Database = InstanceType<ReturnType<typeof database_module>['Database']>

// What a file held from a moment on. Null when there was none.
type State = { readonly from_ms: number; readonly bytes: Uint8Array | null }

export type Feed = {
  readonly name: string
  readonly file: string
  // Which tables it has: those made here, or that of the file every run with agents has.
  readonly kind: 'runs' | 'spent'
  // Whether changes go to a file beside it first, as Yink's own pages say to do.
  readonly wal: boolean
  // The person's program goes on having it open, or opens it for each change.
  readonly stays_open: boolean
  open: { db: Database; program: Program } | null
  states: State[]
  // Until when the program has the file to itself.
  busy_until_ms: number
  // Something else is there: the program makes the file anew.
  spoiled: boolean
}

const keeper_file = '/usr/local/bin/keep-numbers'
const states_max = 40
const feeds_max = 3
const rows_max = 260
const names = ['runs', 'spending-2027', 'a', '7_days', `${'long-'.repeat(12)}name`]

const feeds_known = new WeakMap<World, Feed[]>()
export function feeds_of(world: World): Feed[] {
  const all = feeds_known.get(world) ?? feeds_first(world)
  feeds_known.set(world, all)
  return all
}

const feed_at = (world: World, name: string, kind: Feed['kind'], prng: Prng): Feed => ({
  name, file: path.join(world.place.data, 'feeds', `${name}.sqlite`), kind,
  wal: prng.chance(0.7), stays_open: prng.chance(0.4), open: null,
  states: [], busy_until_ms: 0, spoiled: false,
})

function feeds_first(world: World): Feed[] {
  const feed = feed_at(world, spent_name, 'spent', prng_named(world.seed, spent_name))
  return feed_looked(world, feed) === null ? [] : [feed]
}

// Looks at the file as it is now. A power cut may have changed it as well.
export function feed_looked(world: World, feed: Feed): Uint8Array | null {
  const bytes = world.mac.files.read(feed.file)
  const last = feed.states.at(-1)
  const same = last !== undefined && (last.bytes === null || bytes === null
    ? last.bytes === bytes : Buffer.compare(last.bytes, bytes) === 0)
  if (!same) {
    feed.states.push({ from_ms: world.clock.elapsed_ms(), bytes: bytes?.slice() ?? null })
    if (feed.states.length > states_max) feed.states.shift()
  }
  return bytes
}

// All it held between two moments.
export function feed_held(feed: Feed, from_ms: number, until_ms: number): (Uint8Array | null)[] {
  return feed.states.filter((state, at) => state.from_ms <= until_ms &&
    (feed.states[at + 1]?.from_ms ?? Infinity) >= from_ms).map(({ bytes }) => bytes)
}

function keeper(world: World): Program {
  const { mac } = world
  for (const program of mac.programs.values()) if (program.name === 'keep-numbers') return program
  if (mac.stand_at(keeper_file) === undefined) mac.install(keeper_file, { live: () => {} })
  return mac.start(keeper_file, [], { name: 'keep-numbers' })
}

const tables = {
  runs: [
    `CREATE TABLE runs (day TEXT, what TEXT, n INTEGER, usd REAL, ${
      heads.map((head) => `"${head}"`).join(', ')})`,
    'CREATE TABLE changes (no INTEGER)',
    'INSERT INTO changes VALUES (0)',
    'CREATE VIEW totals AS SELECT day, SUM(n) AS n FROM runs GROUP BY day',
  ],
  spent: ['CREATE TABLE spent (day TEXT, what TEXT, usd REAL)'],
}

function row_some(world: World, prng: Prng, kind: Feed['kind']): (string | number | null)[] {
  const mark = world.mark('number of a dashboard', world.you, null)
  const what = prng.chance(0.1) ? null : world.words(prng, mark, 60)
  const usd = prng.chance(0.2) ? null : prng.below(9999) / 100
  return kind === 'spent' ? [pick(prng, days), what, usd] : [
    pick(prng, days), what, prng.chance(0.1) ? null : prng.between(-9, 99), usd,
    ...heads.map(() => prng.chance(0.5) ? prng.below(100) : pick(prng, days)),
  ]
}

// One change of the person's program, whole or not at all.
function change(world: World, prng: Prng, { kind }: Feed, db: Database): void {
  const { rows } = db.query(`SELECT COUNT(*) AS rows FROM ${kind}`).get() as { rows: number }
  db.transaction(() => {
    const many = rows < 20 && prng.chance(0.15) ? rows_max : prng.between(1, 6)
    for (let count = 0; count < many && rows + count < rows_max * 2; count += 1) {
      const row = row_some(world, prng, kind)
      db.query(`INSERT INTO ${kind} VALUES (${row.map(() => '?').join(', ')})`).run(...row)
    }
    if (prng.chance(0.3)) db.exec(`DELETE FROM ${kind} WHERE rowid % 3 = 0`)
    if (prng.chance(0.3)) {
      db.query(`UPDATE ${kind} SET usd = usd + 1 WHERE day = ?`).run(pick(prng, days))
    }
    if (kind === 'runs') db.exec('UPDATE changes SET no = no + 1')
  })()
}

function opened(feed: Feed, program: Program, file: string): Database {
  const { Database } = database_module(program)
  const db = new Database(file)
  db.exec(`PRAGMA journal_mode = ${feed.wal ? 'WAL' : 'DELETE'}`)
  if (db.query('SELECT name FROM sqlite_master LIMIT 1').get() === null) {
    db.transaction(() => tables[feed.kind].forEach((table) => db.exec(table)))()
  }
  return db
}

function written_by(world: World, prng: Prng, feed: Feed, program: Program): void {
  if (feed.open?.program !== program) feed.open = null
  const db = feed.open?.db ?? opened(feed, program, feed.file)
  change(world, prng, feed, db)
  if (feed.stays_open) feed.open = { db, program }
  else db.close()
}

function let_go(feed: Feed): void {
  if (feed.open?.program.gone === false) feed.open.db.close()
  feed.open = null
}

const beside = ['-wal', '-shm']

// What stands in for the program's own file calls.
type Calls = Record<'renameSync' | 'rmSync' | 'mkdirSync' | 'writeFileSync',
  (...args: unknown[]) => void> & { existsSync(file: string): boolean }
const calls = (program: Program) => program.fs.api as unknown as Calls

function gone(feed: Feed, program: Program): void {
  let_go(feed)
  for (const end of [...beside, '']) calls(program).rmSync(feed.file + end, { force: true })
}

type Way = 'writes' | 'replaces' | 'takes away' | 'spoils' | 'has to itself'
const ways: Record<Way, (world: World, prng: Prng, feed: Feed, program: Program) => void> = {
  'writes': written_by,
  // A new file is made beside it and takes its place, as many programs do it.
  'replaces': (world, prng, feed, program) => {
    const next = `${feed.file}.next`
    calls(program).rmSync(next, { force: true })
    const db = opened({ ...feed, wal: false }, program, next)
    change(world, prng, feed, db)
    db.close()
    let_go(feed)
    calls(program).renameSync(next, feed.file)
  },
  'takes away': (_, __, feed, program) => gone(feed, program),
  // What a download that broke off leaves, or a list saved under the wrong name.
  'spoils': (_, prng, feed, program) => {
    const old = feed.states.at(-1)?.bytes ?? new Uint8Array(0)
    gone(feed, program)
    calls(program).writeFileSync(feed.file, pick(prng, [
      new Uint8Array(0), 'day,n\nmon,1\n', old.slice(0, prng.below(old.length + 1)),
      new Uint8Array(prng.between(1, 5000)),
    ]))
  },
  // A long change to a file without one beside it: nobody else reads it until that is done.
  'has to itself': (world, prng, feed, program) => {
    written_by(world, prng, feed, program)
    const { node } = world.mac.files.find(feed.file, 0, 'look')
    if (feed.wal || !node?.database) return
    const for_ms = pick(prng, [50, 900, 5000, 60_000])
    feed.busy_until_ms = world.clock.elapsed_ms() + for_ms
    node.database.locked_until_ms = feed.busy_until_ms
    world.note(`nobody else reads ${feed.name} for ${for_ms} ms`)
  },
}
const weights: readonly (readonly [Way, number])[] = [
  ['writes', 10], ['replaces', 2], ['takes away', 1], ['spoils', 1], ['has to itself', 1],
]

// A dashboard's numbers go where Yink says they do.
async function feed_new(world: World, prng: Prng): Promise<Feed | null> {
  const all = feeds_of(world)
  const free = names.filter((name) => !all.some((feed) => feed.name === name))
  if (free.length === 0) return null
  const name = pick(prng, free)
  const { code, out } = await world.command(['feed-path', '--feed', name, '-q'])
  if (code !== 0 || feeds_of(world).some((feed) => feed.name === name)) return null
  const feed = feed_at(world, name, 'runs', prng)
  if (out.trim() !== feed.file) {
    world.finding('the rest keeps working', 'where the numbers go',
      'Yink names another place for the numbers of a dashboard than the one it reads.',
      `${out.trim()}, not ${feed.file}`)
  }
  all.push(feed)
  return feed
}

// The one that every run has is asked for by commands that must be answered: it stays a file.
function way_some(world: World, prng: Prng, { kind }: Feed): Way {
  if (world.calm) return pick(prng, ['writes', 'replaces'])
  const way = pick_weighted(prng, weights)
  return kind === 'spent' && ['takes away', 'spoils'].includes(way) ? 'writes' : way
}

// The numbers change. Null when they could not, as with a full disk.
export async function numbers_change(world: World, prng: Prng): Promise<Feed | null> {
  const all = feeds_of(world)
  const more = all.length === 0 || (all.length < feeds_max && prng.chance(0.1))
  const feed = more ? await feed_new(world, prng) : pick(prng, all)
  if (feed === null || feed.busy_until_ms > world.clock.elapsed_ms()) return null
  const how = way_some(world, prng, feed)
  const spoiled = feed.spoiled || !is_ours(feed_looked(world, feed))
  try {
    const program = keeper(world)
    // What is no file of numbers any more is made anew.
    if (spoiled) gone(feed, program)
    ways[how](world, prng, feed, program)
    feed.spoiled = how === 'spoils'
  } catch (error) {
    feed.open = null
    feed.spoiled = true
    world.note(`the numbers of ${feed.name} could not be changed: ${String(error)}`)
    return null
  } finally {
    feed_looked(world, feed)
  }
  world.note(`the person's program ${how} the numbers of ${feed.name}`)
  return feed
}

const is_ours = (bytes: Uint8Array | null) => bytes !== null &&
  Buffer.from(bytes.subarray(0, 15)).toString() === 'SQLite format 3'
