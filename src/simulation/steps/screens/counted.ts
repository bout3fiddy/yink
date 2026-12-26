// What a page counts and measures for the person’s own computer: which controls are pressed, how
// long a thing took, what a microphone did. It names what Yink calls its things, and never holds
// a word somebody wrote, said or gave a thing for a name. What the computer did not take is told
// once more, and after a write that failed all goes on.

import { telemetry_path } from '../../../shared/telemetry'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { Hand } from '../../screen/hand'
import type { Page } from '../../screen/page'
import { settled, type Check } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { yours } from '../boards'
import { unmarked } from './conventions'
import { page_calm, path_some, until } from './pages'

// Addresses a page tells its counts and measures to, and the files they are kept in. Recordings
// kept to learn from hold what was said, by the person's own switch.
const is_counted = /\/(telemetry|report)$/
const kept_in = /\/telemetry\/(?!voice\/)/
const presses_max = 10
const taken_ms_max = 60_000
const press_ms = 250

type Fields = Record<string, unknown>
const parsed = (line: string): Fields => {
  try {
    return JSON.parse(line)
  } catch {
    return {}
  }
}

// One finding for each kind of control whose name was told with somebody's words in it.
function words_judged(world: World, text: string, where: string): void {
  const marks = world.marks.in(text)
  if (marks.length === 0) return
  const records = text.startsWith('{"records"') ? (parsed(text).records ?? []) as Fields[]
    : text.split('\n').map(parsed)
  for (const mark of marks) {
    // A long text is known by a word in its middle or at its end too.
    const words = mark.long?.words ?? [mark.word]
    const holds = (told: string) => words.some((word) => told.includes(word))
    const one = records.find((each) => holds(JSON.stringify(each))) ?? {}
    const [field = 'text', value = ''] = Object.entries(one)
      .find(([, told]) => holds(String(told))) ?? []
    const at = Math.min(...words.map((word) => String(value).indexOf(word)).filter((n) => n >= 0))
    const before = String(value).slice(0, at).split(' ')[0]
    world.finding('nobody sees what is not theirs',
      `counted with somebody’s words: ${field} of ${String(one.comp ?? one.ev ?? '')}, ${before}`,
      `What is counted and measured holds a ${mark.kind} somebody gave.`,
      `${where}\n${mark.word}\n${JSON.stringify(one).slice(0, 800)}`)
  }
}

// What a page sends, seen as it leaves.
export async function counted_sent(world: World, page: Page, request: Request): Promise<void> {
  const { pathname } = new URL(request.url)
  if (request.method === 'GET' || !is_counted.test(pathname)) return
  words_judged(world, await request.text(), `${pathname} from ${page.device.name}`)
}

// What is on the disk, whoever put it there.
export const counted_check: Check = async (world) => {
  for (const { file, node } of world.mac.files.all()) {
    if (node.kind !== 'file' || !kept_in.test(file) || !file.startsWith(world.place.data)) continue
    words_judged(world, Buffer.from(node.bytes()).toString('utf8'), file)
  }
}

const refusal = (status: number) => async () => new Response('', { status })
const faults: Readonly<Record<string, () => Promise<Response>>> = {
  'is lost': async () => { throw new TypeError('Load failed') },
  'is refused by 429': refusal(429),
  'is refused by 503': refusal(503),
}
const records_in = (body: string): Fields[] => (parsed(body).records ?? []) as Fields[]

// Things with names somebody gave are pressed while nothing of what is counted arrives. Then the
// next tries bring each record, and each once.
async function told_later(world: World, prng: Prng, page: Page): Promise<void> {
  const hand = new Hand(world, page)
  const [lost, came] = [new Map<string, number>(), new Map<string, number>()]
  const count = (all: Map<string, number>, body: string) => {
    for (const one of records_in(body)) {
      const text = JSON.stringify(one)
      all.set(text, (all.get(text) ?? 0) + 1)
    }
  }
  const how = pick(prng, Object.keys(faults))
  let fails = true
  page.failing = async (request, send) => {
    if (new URL(request.url).pathname !== telemetry_path) return send()
    const body = await request.clone().text()
    if (fails) {
      count(lost, body)
      return faults[how]!()
    }
    const answer = await send()
    if (answer.ok) count(came, body)
    return answer
  }
  const tried = new Set<string>()
  for (let left = presses_max; left > 0 && hand.there; left -= 1) {
    const all = hand.pressables().filter((one) => !tried.has(unmarked(one)))
    const named = all.filter((one) => world.marks.in(`${one.getAttribute('aria-label')} ${
      one.getAttribute('title')} ${one.textContent}`).length > 0)
    if (all.length === 0) break
    const one = pick(prng, named.length > 0 ? named : all)
    tried.add(unmarked(one))
    await hand.press(one, page.device.touch ? 'touch' : 'mouse')
    await settled(world, press_ms)
  }
  await until(world, () => lost.size > 0 || !hand.there, 8000)
  fails = false
  const missing = () => [...lost.keys()].filter((one) => !came.has(one))
  await until(world, () => missing().length === 0 || !hand.there, taken_ms_max)
  if (!hand.there || page.window.document.visibilityState !== 'visible') return
  world.note(`${page.device.name}, page ${page.number}: ${tried.size} things pressed, ${
    lost.size} counts told, which ${how}, and ${missing().length} never came`)
  const twice = [...came].filter(([, times]) => times > 1)
  for (const [key, some] of [['is never told', missing()], ['is told twice', twice]] as const) {
    if (some.length === 0) continue
    world.finding('every request is done once', `counted: what ${how} ${key}`,
      `What a page counted ${how}, and then it ${key}.`,
      `${page.device.name}, page ${page.number}\n${some.slice(0, 5).join('\n')}`)
  }
}

// After a write that failed, what is told next is kept again.
async function written_later(world: World, prng: Prng): Promise<void> {
  const browser = yours(world, prng)
  const { mac } = world
  const tell = async (name: string) => {
    const record = { t: browser.computer.date_ms(), ev: 'load', dev: 'mac', scr: 'board', name,
      page: prng.below(2 ** 32).toString(16).padStart(8, '0'), ms: 1 }
    const { ok } = await browser.ask(telemetry_path, { json: { records: [record], dropped: 0 } })
    await settled(world, 500)
    return ok
  }
  const kept = (name: string) => [...mac.files.all()].some(({ file, node }) =>
    node.kind === 'file' && kept_in.test(file) && Buffer.from(node.bytes()).includes(name))
  const before = mac.trouble
  const why = pick(prng, ['full', 'broken'] as const)
  mac.trouble = { ...before, changing: (program, what, file) => kept_in.test(file) ? why
    : before?.changing?.(program, what, file) ?? 'go on' }
  const failed = `failed-${prng.below(1e6)}`
  await tell(failed)
  mac.trouble = before
  const name = `after-${prng.below(1e6)}`
  if (kept(failed) || !(await tell(name))) return
  world.note(`a write of what is counted failed (${why}), and the next is kept: ${kept(name)}`)
  if (kept(name)) return
  world.finding('the rest keeps working', 'counted: nothing is kept after a write that failed',
    'One write of what the pages count failed, and what is told after it is not kept either.', why)
}

const counted_step: Step = {
  name: 'what is counted is told again and holds nobody’s words', weight: 1, calm: 2,
  run: async (world, prng) => {
    if (!world.calm) return
    await written_later(world, prng)
    const page = await page_calm(world, prng, ({ has_road }) => !has_road,
      () => path_some(world, prng))
    if (page === null) return
    page.device.hand = true
    try {
      await told_later(world, prng, page)
    } finally {
      page.failing = null
      page.device.hand = false
    }
  },
}

export const counted_steps: readonly Step[] = [counted_step]
