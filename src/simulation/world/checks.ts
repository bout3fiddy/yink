// What must hold once everything that went wrong is over: the board is back, what was last saved is
// there, a restart changes nothing, and nobody's words are where they should not be.

import { pick, pick_weighted, prng_fork, shuffled } from '../outside/chance'
import type { Prng } from '../prng'
import { Calmly } from './calmly'
import { key_of } from './findings'
import { idle_check } from './idle'
import { gone_with_program, place_key } from './moves'
import { Recovery } from './recovery'
import { remains_check } from './remains'
import { settled, waited, type Check } from './run'
import type { Step } from './step'
import { unfinished } from './unfinished'
import { meanwhile, told, views_differ, views_read, type View } from './views'
import type { World } from './world'

export { told }

const up_ms_max = 60_000
const calm_steps_count = 5
// How often the pages stay in sight while somebody asks very much.
const seen_chance = 0.25
// Longer than any request waits for a network that says nothing.
const steps_ms_max = 180_000
// Two waits for a board to answer, and the downloading.
const update_ms_max = 180_000
// How often nobody does anything for a while then, and how often two devices are compared.
const idle_chance = 0.25
const devices_chance = 0.25
// How often what each step changes is looked at, one after another.
const calmly_chance = 0.35

// What a quiet time is used for: what must hold, and what must work.
export type Looked = {
  readonly checks: readonly Check[]; readonly calm_steps: readonly Step[]
  readonly explore?: Step | undefined
}

export async function quiet(world: World, prng: Prng, looked: Looked): Promise<void> {
  world.quiet = true
  await quiet_time(world, prng, looked)
  world.quiet = false
}

async function quiet_time(world: World, prng: Prng, looked: Looked): Promise<void> {
  const { checks } = looked
  heal(world)
  // An update goes on to its end. One that was stopped is not taken up again by itself.
  await waited(world, () => !updating(world), update_ms_max)
  world.installing = false
  world.board_start_again()
  const asleep_ms = world.mac.asleep_until_ms - world.clock.elapsed_ms()
  // One that was told to stop ends before it is started again.
  await settled(world, Math.max(0, asleep_ms) + 1000)
  await waited(world, () => world.server?.gone !== false || world.serving(), up_ms_max)
  world.board_start_again()
  if (!(await waited(world, () => world.serving(), up_ms_max))) {
    const said = world.server?.printed.err.trim().split('\n').slice(-5).join('\n') ?? ''
    const last = key_of(said.split('\n').at(-1)!)
    world.finding('the board comes back', `the board does not come back: ${last}`,
      'The board does not run again a minute after all trouble ended.', said)
    return
  }
  // Those asleep wake first.
  const awake_ms = Math.max(...world.browsers.map(({ computer }) => computer.asleep_until_ms))
  await settled(world, Math.max(0, awake_ms - world.clock.elapsed_ms()) + 2000)
  const ended = await waited(world, () => world.steps_waiting === 0, steps_ms_max)
  // A step that still went on may have stopped it.
  if (world.server?.gone) world.board_start_again()
  await waited(world, () => world.serving(), up_ms_max)
  for (const browser of world.browsers) if (!browser.paged) await browser.open('/')
  await world.roads?.reached()
  await world.stage.open('/')
  // What is known to go on until the board ends is found by this, before all else.
  await world.stage.ask('/api/settings')
  world.late_check()
  // While a step still goes on somebody does something.
  if (prng.chance(idle_chance) && ended) await idle_check(world, prng)
  if (prng.chance(devices_chance)) await devices_check(world, prng)
  await held_check(world, prng, checks)
  if (ended) await calm(world, prng, looked.calm_steps, calm_steps_count, looked.explore)
  else world.note(`${world.steps_waiting} steps still wait`)
  if (await restart_check(world, prng)) await held_check(world, prng, checks)
}

// Some that the run has not done yet, for a step that goes over all that was asked. Those that
// make what the others need come first.
function others_first(
  { steps_done, clock, jobs_most }: World, prng: Prng, steps: readonly Step[],
  { after = 0 }: Step,
): Step[] {
  if (after === 0 || clock.jobs_count > jobs_most / 2) return []
  const left = steps.filter(({ name, calm: is_calm }) => is_calm === true && !steps_done.has(name))
  const some = shuffled(prng, left.filter(({ makes }) => !makes)).slice(0, after)
  return [...left.filter(({ makes }) => makes), ...some]
}

// A few things done one after another, with nothing wrong: each must work.
export async function calm(
  world: World,
  prng: Prng,
  steps: readonly Step[],
  steps_count = calm_steps_count,
  explore?: Step,
): Promise<void> {
  if (steps.length === 0) return
  world.calm = true
  const calmly = prng.chance(calmly_chance) ? new Calmly(world) : null
  await calmly?.begin()
  const often = steps.map((step) => [step, Number(step.calm)] as const)
  let serves = world.server
  // Those who are away find the way to one that was started again.
  const there = async () => {
    if (world.server !== serves) await world.roads?.reached()
    serves = world.server
  }
  const done = async ({ name, run, much }: Step) => {
    // One that fell over, which is told of already, is started again a moment later. And the step
    // before may have begun an update, during which nobody is answered.
    await waited(world, () => !updating(world), update_ms_max)
    await waited(world, () => world.serving(), up_ms_max)
    await there()
    world.note(`calm: ${name}`)
    world.steps_done.add(name)
    calmly?.before()
    if (much && !prng.chance(seen_chance)) for (const leave of world.leaves) await leave(true)
    await run(world, prng_fork(prng, name))
    await settled(world, 50)
    await calmly?.after(name)
  }
  for (let count = 0; count < steps_count; count += 1) {
    if (count > 0 && world.clock.jobs_count > world.jobs_most) break
    const step = count === steps_count - 1 && explore ? explore : pick_weighted(prng, often)
    for (const one of others_first(world, prng, steps, step)) await done(one)
    await done(step)
  }
  await waited(world, () => world.serving(), up_ms_max)
  await there()
  world.writes = null
  world.calm = false
}

async function held_check(world: World, prng: Prng, checks: readonly Check[]): Promise<void> {
  world.sightings_check()
  await world.slots.check()
  remains_check(world)
  for (const check of checks) await check(world, prng)
}

const updating = ({ mac }: World) =>
  [...mac.programs.values()].some(({ options }) => options.argv[0] === '/bin/sh')

function heal(world: World): void {
  world.mac.trouble = null
  world.mac.start_refusal = null
  world.mac.disk_ms_max = 4
  world.trouble.disk_full = false
  for (const site of world.sites) if (site.reach !== 'up') world.network.reach_set(site, 'up')
  world.roads?.heal()
  for (const put_right of world.heals) put_right()
  for (const { computer } of world.browsers) {
    const { host } = computer
    if (host.reach !== 'up' && !(computer.asleep_until_ms > world.clock.elapsed_ms())) {
      world.network.reach_set(host, 'up')
    }
    host.delay_ms_max = 1
    host.lost_per_thousand = 0
    host.late_per_thousand = 0
  }
}

// Which devices there are is told to the computer itself only, as the source says, and the door
// for https pages says where it stands itself.
const of_the_device = [/^\/api\/devices\b/, /^\/api\/status (port|stage_url)$/,
  // Of two that are recorded at once, each device is told of its own.
  /^\/api\/whiteboard\/take\/now\b/]

// A person is told the same on each of their devices.
async function devices_check(world: World, prng: Prng): Promise<void> {
  const devices = [...world.paired].filter(({ person, program }) =>
    person.kind === 'you' && !program.gone)
  if (devices.length === 0 || !world.serving()) return
  const device = pick(prng, devices)
  const first = await told(world)
  // Where an agent is at work, more is told with every look.
  if (world.work_goes_on.some((goes_on) => goes_on())) return
  const other = await views_read(world, device)
  const moving = new Set(views_differ(first, await views_read(world, world.stage)).keys())
  const both = new Map([...first].filter(([view]) => other.has(view)))
  if (both.size > 0) world.comparison('paired device')
  for (const [at, [here, there]] of views_differ(both, new Map([...other].filter(([view]) =>
    first.has(view))))) {
    const place = place_key(at)
    if (moving.has(at) || of_the_device.some((pattern) => pattern.test(place))) continue
    world.finding('each device is told the same', `told otherwise on a device: ${place}`,
      `On ${device.computer.host.name} ${place} is not what the computer itself is told.`,
      `${at}\nhere ${JSON.stringify(here)?.slice(0, 800)}\nthere ${
        JSON.stringify(there)?.slice(0, 800)}`)
  }
}

// One file was damaged while the board did not run. The board may say that it cannot read it. It
// may not show less than there was as if nothing had happened, and what it cannot read it leaves
// as it is, so that it can be put right. Nothing else goes on meanwhile.
const damages =
  ['a byte turned', 'cut short', 'emptied', 'zeros at its end', 'far too long'] as const
// Longer than anything Yink keeps in one file, but for films.
const far_too_long = 24 * 1024 * 1024

function damaged(bytes: Uint8Array, how: typeof damages[number], prng: Prng): Uint8Array {
  if (how === 'emptied' || bytes.length < 2) return new Uint8Array(0)
  if (how === 'cut short') return bytes.slice(0, prng.between(1, bytes.length - 1))
  if (how === 'far too long') {
    // Spaces after its end mean nothing in most kinds of files, and letters are wrong in all.
    const long = new Uint8Array(far_too_long).fill(prng.chance(0.5) ? 0x20 : 0x78)
    long.set(bytes)
    return long
  }
  const next = bytes.slice()
  const at = prng.below(bytes.length)
  if (how === 'a byte turned') next[at] = next[at]! ^ (1 << prng.below(8))
  else next.fill(0, at)
  return next
}

// What starts anew when its file is damaged, on purpose, and what then says something else.
const fresh_meant: readonly [RegExp, RegExp][] = [
  // As src/server/follow_store.ts says, rather than keep any board from opening.
  [/^follow\.state$/, /^\/api\/follow\b/],
  // What agents said of themselves: each says it again in its next turn.
  [/^agents\.state$/, /^\/api\/whiteboard\/chat gauges\b/],
]

async function stopped(world: World): Promise<void> {
  world.wanted = false
  world.server?.signal('SIGTERM')
  await waited(world, () => world.server === null || world.server.gone, 30_000)
}

export async function damage_check(world: World, prng: Prng): Promise<void> {
  if (!world.serving()) return
  const { mac: { files }, place } = world
  await world.roads?.linked()
  const before = await told(world)
  // An agent may give a command as soon as the board is there again: what is told is another then.
  const { agents_did } = world
  const same = (after: Awaited<ReturnType<typeof told>>, words: string, key: string): number =>
    world.agents_did > agents_did ? 1 : differences(world, before, after,
      { words, key, exempt: [...gone_with_program, ...meant], others: true })
  await stopped(world)
  const all = [...files.all()].filter(({ file, node }) =>
    node.kind === 'file' && file.startsWith(`${place.data}/`) && node.size > 0)
  if (all.length === 0) return
  const { file, node } = pick(prng, all)
  const name = file.slice(place.data.length + 1).replace(/[0-9a-f]{12,}/g, '…')
  const how = pick(prng, damages)
  const meant = fresh_meant.flatMap(([wrong_one, says]) => wrong_one.test(name) ? [says] : [])
  const whole = node.bytes().slice()
  const wrong = damaged(whole, how, prng)
  world.note(`${file} is damaged: ${how}`)
  world.trouble.damaged = name
  // In its place: a picture has several names, and what is wrong with it is so under all.
  node.bytes_set(wrong)
  files.synced(node)
  world.board_start()
  await waited(world, () => world.serving(), up_ms_max)
  await settled(world, 2000)
  let refused = world.serving() ? '' : 'the board does not start'
  let silent = 0
  if (refused === '') {
    await world.stage.open('/')
    await world.roads?.linked()
    const during = await told(world)
    refused = [...before.keys()].filter((view) => !during.has(view) &&
      !gone_with_program.some((pattern) => pattern.test(place_key(view)))).join(', ')
    silent = same(during, `${name} was damaged (${how})`, `silent: ${name}`)
  }
  await stopped(world)
  const now = files.read(file)
  if (refused !== '' && (now === null || Buffer.compare(now, wrong) !== 0)) {
    world.finding('what was saved stays saved', `written over when damaged: ${name}`,
      `The board could not read the damaged file ${name} (${how}), and wrote over it.`,
      `${file}\nnot told any more: ${refused}`)
  }
  if (files.find(file, 0, 'put right').node === node) {
    node.bytes_set(whole)
    files.synced(node)
  } else files.make_file(file, whole, node.mode)
  // What the board said of it before it stopped has come by then.
  await settled(world, 2000)
  world.trouble.damaged = null
  world.trouble.mended.push(name)
  world.board_start_again()
  if (!(await waited(world, () => world.serving(), up_ms_max))) {
    world.finding('the board comes back', `does not come back once ${name} is put right`,
      `The board does not start after the damaged file ${name} was put right.`,
      world.server?.printed.err)
    return
  }
  // What was taken for right meanwhile may have been written since.
  if (silent > 0) return
  await world.stage.open('/')
  await world.roads?.linked()
  const after = await told(world)
  same(after, `${name} was damaged (${how}) and put right`, `after: ${name}`)
}

// A board that has no address on the internet yet gets one.
const comes_later = /^\/api\/settings link$/

// What a view said before and says otherwise now, and how much of it there is. One that is refused
// now says so.
export function differences(
  world: World,
  was: View,
  now: View,
  // `others`: whether others may ask for changes between the two.
  { words, key, exempt, others = false }:
  { words: string; key: string; exempt: readonly RegExp[]; others?: boolean },
): number {
  let count = 0
  const told = new Map([...was].filter(([view]) => now.has(view)))
  const same = new Map([...now].filter(([view]) => was.has(view)))
  const going_on = unfinished(was, now)
  const asked_for = others ? meanwhile(world, was) : () => false
  for (const [at, [old, next]] of views_differ(told, same)) {
    const place = place_key(at)
    if (going_on(at) || exempt.some((pattern) => pattern.test(place))) continue
    // Nothing is lost of what was empty.
    if (old === '' || (old === null && comes_later.test(place)) || asked_for(at, next)) continue
    count += 1
    world.finding('what was saved stays saved', `${key}: ${place}`,
      `${words}, and ${place} is not as it was, without a word.`,
      `${at}\nwas ${JSON.stringify(old)?.slice(0, 800)}\nis ${
        JSON.stringify(next)?.slice(0, 800)}`)
  }
  return count
}

// What is another as soon as something is drawn.
const drawn = /^\/api\/status (shapes_count|agent_revision|document_hash)$/

// Told that the computer goes down, an agent ends what it does, also for another agent, which is
// counted and not shown, and one in a terminal leaves.
const ends_with_computer = new RegExp('^/api/(status linked$|sessions named\\b|' +
  'whiteboard/chat ((agents|asked|crew|gauges|items|listening|members)\\b|' +
  '(answers|changes)_count$))')

// What bears a later date than the moment it was missing at came meanwhile: an agent says something
// when it likes to.
function dated_after(value: unknown, from_ms: number): boolean {
  const all = Array.isArray(value) ? value : [value]
  return all.length > 0 && all.every((one) =>
    (one as { created_at_ms?: number } | null)?.created_at_ms! >= from_ms)
}

const version_told = (view: View) =>
  (view.get('/api/settings') as { version?: string } | undefined)?.version

// All that the person is told is the same after the program ended and began again. Whether it did.
async function restart_check(world: World, prng: Prng): Promise<boolean> {
  const recovery = new Recovery()
  const first = await told(world, recovery)
  await settled(world, 1500)
  const before_ms = world.mac.date_ms()
  const { agents_did } = world
  const before = await views_read(world, world.stage, recovery)
  const moving = new Set([...views_differ(first, before).keys()].map(place_key))
  // An agent at work goes on drawing, whatever becomes of the board meanwhile.
  const draws = world.work_goes_on.some((goes_on) => goes_on())
  const how = pick(prng, ['SIGTERM', 'SIGKILL', 'power', 'the computer'] as const)
  const { server, wrong } = world
  if (server === null || server.gone) return false
  if (how === 'power') world.power_cut()
  else if (how === 'the computer') await world.shut_down()
  else server.signal(how)
  await waited(world, () => server.gone, 30_000)
  if (!server.gone) {
    world.finding('the board stops', 'the board does not stop',
      'The board still runs 30 seconds after it was told to stop.')
    server.signal('SIGKILL')
  }
  world.board_start_again()
  if (!(await waited(world, () => world.serving(), up_ms_max))) {
    world.finding('the board comes back', 'the board does not come back',
      `The board does not run again after ${how}, with nothing else wrong.`,
      world.server?.printed.err)
    return false
  }
  await world.stage.open('/')
  await world.roads?.linked()
  const after = await told(world, recovery)
  await settled(world, 1500)
  // What was known to be wrong with the one before is right again.
  if (wrong !== null) return true
  // An update that was stopped half way had put another release there.
  if (version_told(before) !== version_told(after)) return true
  // An agent gave commands as soon as the board was there again: what is told is another by them.
  if (world.agents_did > agents_did) {
    world.note('an agent did something by itself meanwhile')
    return true
  }
  const going_on = unfinished(before, after)
  if (before.size > 0 && after.size > 0) world.comparison('restart')
  const asked_for = meanwhile(world, before)
  const what = how === 'power' ? 'a power cut changes'
    : how === 'the computer' ? 'a restart of the computer changes' : 'restart changes'
  for (const [place, [was, is]] of views_differ(before, after)) {
    const key = place_key(place)
    if (going_on(place) || moving.has(key) || asked_for(place, is)) continue
    if (gone_with_program.some((pattern) => pattern.test(key))) continue
    if (was === null && comes_later.test(key)) continue
    if (was === undefined && dated_after(is, before_ms)) continue
    if (how === 'the computer' && ends_with_computer.test(key)) continue
    if (draws && (drawn.test(key) || (was === undefined && / shape$/.test(key)))) continue
    world.finding('a restart changes nothing', `${what}: ${key}`,
      `After a restart (${how}) ${key} says something else.`,
      `${place}\nwas ${JSON.stringify(was)?.slice(0, 800)}\nis ${
        JSON.stringify(is)?.slice(0, 800)}`)
  }
  return true
}
