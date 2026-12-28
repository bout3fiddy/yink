// An agent asks something at the end of its answer, in one of the forms agents write it. The person
// opens it from Home and presses what it may be answered with. That reaches the same agent, with
// the question as it was asked and the words that were pressed, and it is answered from then on for
// everything that tells of it: the list of what waits, and the page opened anew.

import type { Asked, Form } from '../../agents/forms'
import { form_some } from '../../agents/forms'
import { ledger_of } from '../../agents/ledger'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Device } from '../../screen/device'
import { Hand } from '../../screen/hand'
import type { Page } from '../../screen/page'
import { screens_of } from '../../screen/screens'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { devices, loaded, page_open } from '../screens/pages'
import { agent_start, board_some, chat_read, free, staffed, words_sent } from './life'
import { all_rests, awake } from './terminal'

const forms_max = 3
const look_ms = 3000
const line_of = '.yes__line'

type Asks = { asks?: { board: string; id: string; state: string; yes?: { text: string } }[] }

const plain = (text: string): string =>
  text.replace(/[*`_~\\]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

// The words in which the page shows something, and those it is called by for who cannot see.
const words_of = (one: Element): string =>
  `${one.textContent ?? ''} ${[one, ...one.querySelectorAll('[aria-label]')]
    .map((part) => part.getAttribute('aria-label') ?? '').join(' ')}`

const with_word = (hand: Hand, selector: string, word: string): Element | null =>
  [...hand.document.querySelectorAll(selector)].find((one) =>
    hand.look().drawn(one) && words_of(one).includes(word)) ?? null

async function home_open(world: World, device: Device, word: string): Promise<Hand | null> {
  // It may have closed its last page meanwhile.
  const tab = device.shown
  if (tab === null) return null
  tab.open('/')
  const page: Page | null = await loaded(world, tab)
  await settled(world, look_ms)
  if (page === null || page.program.gone) return null
  const hand = new Hand(world, page)
  const rows = hand.pressables().filter((one) => one.closest('.lines') !== null)
  // Where several things are asked it says so many, and not which.
  const row = rows.find((one) => words_of(one).includes(word)) ??
    rows.find((one) => / asks \d+ things on /.test(words_of(one)))
  if (row === undefined) return hand
  await hand.press(row, 'touch')
  await settled(world, look_ms)
  return hand
}

// A page that is busy takes no press: then it is pressed once more.
async function touched(hand: Hand, target: Element): Promise<boolean> {
  for (let tries = 0; tries < 3; tries += 1) {
    if (await hand.press(target, 'touch')) return true
    await settled(hand.world, 1000)
  }
  return false
}

// Presses one of what a question may be answered with. What was pressed, or null.
async function pressed(prng: Prng, hand: Hand, asked: Asked): Promise<string | null> {
  const line = with_word(hand, line_of, asked.word)
  if (line === null) return null
  const there = hand.pressables().filter((one) => line.contains(one))
  if (there.length === 0) return null
  const which = prng.below(there.length)
  const button = there[which]!
  const said = asked.choices.length > 0 ? plain(button.textContent ?? '')
    : /^yes/i.test(button.getAttribute('aria-label') ?? '') ? 'yes' : 'no'
  const done = await touched(hand, button)
  await settled(hand.world, 300)
  return done ? said : null
}

function finds(world: World, form: Form, key: string, words: string, detail: string): void {
  if (!form.well()) return
  world.finding('an answer is read as it was written', key, words,
    `${JSON.stringify(form.text('…'))}\n${detail}`)
}

// Everything that is asked can be answered with what the agent offered.
function shown_check(world: World, form: Form, hand: Hand): void {
  if (!form.told) return
  for (const asked of form.questions) {
    const line = with_word(hand, line_of, asked.word)
    if (line === null || !hand.pressables().some((one) => line.contains(one))) {
      return finds(world, form, 'a question cannot be answered by a press',
        'An agent asks as Yink told it to, and the page shows nothing to press for it.',
        `${asked.text}\n${hand.front()?.textContent?.slice(0, 900) ?? ''}`)
    }
    const words = plain(words_of(line))
    const missing = [asked.text, ...asked.choices].find((one) => !words.includes(plain(one)))
    if (missing !== undefined) {
      finds(world, form, 'a question is shown in other words',
        'What an agent asks, or offers as an answer, is shown in other words.',
        `${missing}\nshown: ${words}`)
    }
  }
}

// What is left to be answered, by the list of what waits and by the page opened anew.
async function answered_check(
  world: World, device: Device, form: Form, said: ReadonlyMap<Asked, string>,
): Promise<void> {
  const [first] = form.questions
  const { asks = [] } = (await device.browser.ask('/api/latest')).json as Asks ?? {}
  const waits = asks.find(({ state, yes }) => state === 'check' &&
    yes?.text.includes(first!.word) === true)
  if (waits !== undefined) {
    finds(world, form, 'answered, and still asked: in the list',
      'What an agent asked was answered with a press, and still waits in the list.',
      JSON.stringify(waits))
  }
  const hand = await home_open(world, device, first!.word)
  if (hand === null) return
  for (const [asked, words] of said) {
    const line = with_word(hand, line_of, asked.word)
    if (line === null) continue
    if (hand.pressables().some((one) => line.contains(one))) {
      finds(world, form, 'answered, and still asked: on a page opened anew',
        'What an agent asked was answered with a press, and a page opened anew asks it again.',
        `${asked.text}: ${words}`)
    } else if (!plain(words_of(line)).includes(words)) {
      finds(world, form, 'another answer is shown than was given',
        'A page opened anew shows another answer to a question than was given, or none.',
        `${asked.text}: ${words}\nshown: ${plain(words_of(line))}`)
    }
  }
}

async function form_tried(
  world: World, prng: Prng, device: Device, board: string,
): Promise<void> {
  const ledger = ledger_of(world)
  const form = form_some(world, prng, board, ledger.read.get(board) ?? [])
  ledger.forms.splice(0, ledger.forms.length, form)
  ledger.calm_down()
  await words_sent(world, prng, device.browser, board)
  await all_rests(world, prng, board)
  ledger.forms.length = 0
  if (form.said === null || !world.serving()) return
  const hand = await home_open(world, device, form.questions[0]!.word)
  if (hand === null || hand.front() === null && with_word(hand, line_of, '') === null) return
  shown_check(world, form, hand)
  const handed_before = ledger.handed.length
  const place = hand.page.entry.url
  const said = new Map<Asked, string>()
  for (const asked of form.questions) {
    const words = await pressed(prng, hand, asked)
    if (words !== null) said.set(asked, words)
  }
  if (said.size === 0) return
  const send = hand.pressables().find((one) =>
    one.getAttribute('aria-label') === 'Send answers' && one.closest('.yes') !== null)
  if (send !== undefined && !(await touched(hand, send))) return
  // Several are sent together. A page goes where the person goes on another screen of theirs, and
  // what was pressed on it until then is not sent.
  if (send === undefined && form.questions.length > 1 && hand.page.entry.url !== place) {
    return world.note(`${said.size} answers are not sent: the page went to ${hand.page.entry.url}`)
  }
  await settled(world, 1000)
  await all_rests(world, prng, board)
  world.note(`${said.size} of ${form.questions.length} questions are answered by a press`)
  const handed = ledger.handed.slice(handed_before)
  for (const [asked, words] of said) {
    const got = handed.find(({ text }) => text.includes(asked.word))
    const line = got?.text.split('\n').find((one) => one.includes(asked.word)) ?? ''
    if (got === undefined) {
      finds(world, form, 'an answer does not reach the agent',
        'What an agent asked was answered with a press, and it is not told.',
        `${asked.text}: ${words}`)
    } else if (ledger.agents.get(form.said.agent.binding) !== undefined &&
      !form.said.agent.hosts.has(got.program.parent!)) {
      finds(world, form, 'an answer reaches another agent',
        'What one agent asked was answered with a press, and another one is told.',
        `${asked.text}: ${words}`)
    } else if (!plain(line).endsWith(words) || !plain(line).includes(plain(asked.text))) {
      finds(world, form, 'an answer reaches the agent in other words',
        'What an agent asked was answered with a press, and it is told in other words.',
        `${asked.text}: ${words}\ntold: ${line}`)
    }
  }
  await answered_check(world, device, form, said)
}

async function forms_tried(world: World, prng: Prng): Promise<void> {
  if (!world.serving()) return
  await awake(world)
  const some = () => devices(world).filter(({ browser, shown }) =>
    browser.person === world.you && shown !== null)
  // A run without pages stays without.
  if (some().length === 0 && screens_of(world).devices.size > 0) await page_open(world, prng)
  const own = some()
  if (own.length === 0) return
  const device = pick(prng, own)
  const board = await board_some(world, prng, device.browser)
  if (board === null) return
  if (free(world, await chat_read(device.browser, board)).length === 0) {
    await agent_start(world, prng, device.browser, board)
    await staffed(world, device.browser, board)
  }
  await all_rests(world, prng, board)
  for (let count = 0; count < forms_max; count += 1) {
    if (free(world, await chat_read(device.browser, board)).length === 0) return
    await form_tried(world, prng, device, board)
  }
}

export const form_steps: readonly Step[] = [
  { name: 'questions in every form are answered by a press', weight: 2, calm: 3,
    run: forms_tried },
]
