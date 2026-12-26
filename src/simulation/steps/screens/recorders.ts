// A person talks to a page in any browser there is: one that records a single kind of file, whose
// recorder fails as it starts, on the way or as it ends, or that hears nobody at all; and they
// throw away what they said, also while it is on its way. Whatever happens, the microphone is
// closed afterwards. What arrives is held against what was said (said.ts), by whichever way.

import { pick } from '../../outside/chance'
import { Hand } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import { formats, type Failing } from '../../screen/microphone'
import type { Page } from '../../screen/page'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { says } from './failing'
import { label_of } from './hands'
import { board_of, loaded, page_calm, until } from './pages'
import { board_path } from './scripts'
import { mixed } from './scripts_any'
import { sounding_check } from './said'
import {
  begins, into_of, left_quiet, named, opens, records_any, said_of, sends, shows, Speaker,
  throws_away,
} from './speech'
import { shown_read } from './shown'

const closed_ms_max = 6000
const late_ms = 2500
const told_ms_max = 8000
const told_look_ms = 400
const tries_max = 3
type How = Failing | 'nobody says anything' | 'thrown away' | 'thrown away on its way' | 'all well'
const hows: readonly How[] = ['at its start', 'in the middle', 'at its end',
  'nobody says anything', 'thrown away', 'thrown away on its way', 'all well']
const is_failing = (how: How): how is Failing => /^(at|in) /.test(how)

// Another browser on the device: its page is opened anew.
async function browser_changed(world: World, prng: Prng, page: Page): Promise<Page | null> {
  const { device } = page
  const what = pick(prng, Object.keys(formats) as (keyof typeof formats)[])
  device.microphone.format = formats[what]
  const tab = device.shown
  if (tab === null) return null
  tab.reload()
  await loaded(world, tab)
  const next = () => tab.page !== null && !tab.page.program.gone && tab.page.connected().size > 0
    ? tab.page : null
  await until(world, () => next() !== null, 20_000)
  world.note(`${device.name} records ${what}`)
  return next()
}

async function talk_found(world: World, prng: Prng, hand: Hand): Promise<Element | null> {
  for (let count = 0; count < 3 && hand.there; count += 1) {
    const all = named(hand, begins)
    if (all.length > 0) return pick(prng, all)
    const [way] = named(hand, opens)
    if (way === undefined) await new Keys(hand).key('Escape')
    else await hand.press(way, hand.page.device.touch ? 'touch' : 'mouse')
    await settled(world, 800)
  }
  return null
}

const says_of = ({ device, number }: Page, how: How, what: string) =>
  `${device.name}, page ${number}, ${device.microphone.format.says}, ${how}: ${what}`

// Nobody records any more, and nothing listens but what the person left on themselves.
async function closed_judged(world: World, page: Page, how: How, what: string): Promise<void> {
  const { device } = page
  const { microphone } = device
  const open = () => microphone.open_on(page) > 0 || shows(page, records_any)
  const over = () => page.program.gone || !open()
  if (!(await until(world, over, closed_ms_max))) await left_quiet(device, true)
  if (await until(world, over, closed_ms_max)) return
  world.finding('nothing piles up', `the microphone stays open: ${is_failing(how) ? 'its recorder '
    + `failed ${how}` : how}`, 'A recording is over, and the page still has the microphone, or ' +
    'shows that it records.', `${says_of(page, how, what)}\n${microphone.open_on(page)} open\n${
    shown_read(page).text.slice(0, 600)}`)
}

async function says_soon(world: World, page: Page): Promise<boolean> {
  const now = () => page.program.gone ? 0 : says(page.window.document.body.textContent ?? '')
  const before = now()
  for (let ms = 0; ms < told_ms_max && !page.program.gone; ms += told_look_ms) {
    await settled(world, told_look_ms)
    if (now() > before) return true
  }
  return false
}

async function once(world: World, prng: Prng, page: Page, how: How): Promise<void> {
  const hand = new Hand(world, page)
  const button = await talk_found(world, prng, hand)
  if (button === null) return
  const { microphone } = page.device
  const kind = page.device.touch ? 'touch' : 'mouse'
  const what = label_of(button)
  microphone.fails = is_failing(how) ? how : null
  const hold_ms = said_of(button).some((said) => /\bhold to\b/i.test(said)) ? 3000 : 60
  const speaker = new Speaker(world, prng, page, kind, into_of(button))
  if (how === 'nobody says anything') microphone.talking = false
  // Words that tell of it may stand there for a while only.
  const told = how === 'at its start' ? says_soon(world, page) : false
  await speaker.begins(button, hold_ms)
  const recorded = shows(page, records_any)
  await settled(world, prng.between(300, 4000))
  if (!page.program.gone) sounding_check(world, page, true)
  if (how === 'thrown away on its way') await sent_and_thrown(world, hand)
  await speaker.ends(how === 'thrown away' ? 'throw away' : 'send')
  microphone.fails = null
  await settled(world, 500)
  microphone.talking = true
  world.note(says_of(page, how, what))
  if (how === 'at its start' && !(await told) && !page.program.gone && !recorded) {
    world.finding('whoever waits is told', 'a recorder cannot start, and nothing is said',
      'A page was asked to record, its browser could not, and the page does not say so.',
      `${says_of(page, how, what)}\n${shown_read(page).text.slice(0, 800)}`)
  }
  await closed_judged(world, page, how, what)
}

// What is said is sent, its sending takes long, and meanwhile it is taken back.
async function sent_and_thrown(world: World, hand: Hand): Promise<void> {
  const { page } = hand
  page.failing = async (request, send) => {
    if (request.method !== 'GET') await settled(world, late_ms)
    return send()
  }
  const press = async (words: RegExp) => {
    const one = named(hand, words)[0]
    if (one !== undefined) await hand.press(one, page.device.touch ? 'touch' : 'mouse')
    return one !== undefined
  }
  if (await press(sends)) {
    await settled(world, 300)
    await press(throws_away)
  }
  await settled(world, late_ms)
  page.failing = null
}

const recorder_step: Step = {
  name: 'somebody talks in any browser there is', weight: 1.2, calm: true,
  run: async (world, prng) => {
    if (!world.calm) return
    const first = await page_calm(world, prng, (one) => board_of(one) !== null,
      () => board_path(world, prng), ({ secure }) => secure)
    if (first === null) return
    const { device } = first
    device.hand = true
    device.microphone_allowed = 'granted'
    device.microphone.hearing = 'speech'
    const page = await browser_changed(world, prng, first)
    try {
      for (const how of mixed(prng, hows).slice(0, tries_max)) {
        if (page !== null && !page.program.gone && device.shown?.page === page) {
          await once(world, prng, page, how)
        }
      }
    } finally {
      device.hand = false
      device.microphone.fails = null
      if (page !== null) page.failing = null
    }
  },
}

export const recorder_steps: readonly Step[] = [recorder_step]
