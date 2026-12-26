// What a person does at a page with their hands: they press what is shown, write where words can be
// written, draw, scroll and paste. The steps know nothing of what Yink shows, and choose among
// whatever is there.

import { pick, pick_weighted } from '../../outside/chance'
import { Hand, type Point, type Pointer } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import type { Prng } from '../../prng'
import { anywhere } from '../../world/person'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { board_of, page_some, until } from './pages'
import { files_picked } from './picked'
import { shown_read } from './shown'

const effect_ms_max = 5000

export const label_of = (element: Element): string => {
  const words = element.getAttribute('aria-label') ?? element.getAttribute('title') ??
    element.getAttribute('placeholder') ?? element.textContent ?? ''
  const name = (element.getAttribute('class') ?? '').split(' ')[0]
  return `${element.tagName.toLowerCase()}.${name} “${words.trim().slice(0, 40)}”`
}

export function pointer_some({ device }: Page, prng: Prng): Pointer {
  if (!device.touch) return 'mouse'
  return device.browser.kind === 'ipad' && prng.chance(0.5) ? 'pen' : 'touch'
}

const say = (world: World, page: Page, what: string) =>
  world.note(`${page.device.name}, page ${page.number}: ${what}`)

// Notices anything a press can change that a person or the board could notice.
function changes_watch(page: Page): () => boolean {
  const { window } = page
  let changed = false
  const watcher = new window.MutationObserver(() => (changed = true))
  watcher.observe(window.document, {
    attributes: true, childList: true, characterData: true, subtree: true,
  })
  const count = () => [page.entry.url, page.asked_count, page.opened_count, page.closed,
    page.device.clipboard, window.__layout.scrolls].join(' ')
  const before = count()
  return () => changed || count() !== before
}

// What each run pressed so far by the kind of thing it is, and what was there before the last
// press on a page.
const pressed_before = new WeakMap<World, Map<string, number>>()
const there_before = new WeakMap<Page, WeakSet<Element>>()
const newer = 4

// People go on with what their last press brought, and try what they have not tried yet. Of many
// alike, such as the boards in a list, one is as likely as a button that is there once.
function target_some(world: World, prng: Prng, page: Page, all: readonly Element[]): Element {
  const counts = pressed_before.get(world) ?? new Map<string, number>()
  pressed_before.set(world, counts)
  const names = all.map((one) => label_of(one).replace(/“.*zq[^]*/, '')
    .slice(0, one.hasAttribute('aria-label') ? undefined : 24))
  const alike = new Map<string, number>()
  for (const name of names) alike.set(name, (alike.get(name) ?? 0) + 1)
  const before = there_before.get(page)
  const target = pick_weighted(prng, all.map((one, at) => {
    const name = names[at]!
    const fresh = before === undefined || before.has(one) ? 1 : newer
    return [at, fresh / alike.get(name)! / (1 + (counts.get(name) ?? 0))] as const
  }))
  counts.set(names[target]!, (counts.get(names[target]!) ?? 0) + 1)
  there_before.set(page, new WeakSet(all))
  return all[target]!
}

// What was opened over the rest of the page last: people mostly go on with it, or close it.
const front = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],' +
  '.ask-sheet,.bottom-sheet'
const front_part = (hand: Hand): string | null =>
  [...hand.document.querySelectorAll(front)].some((one) => hand.look().drawn(one)) ? front : null

const moved_over = '.tl-shape,[tabindex="0"]:not(button,a,summary,select,input,[role^="t"])'

// Presses something of the page, or of one part of it, when that has anything to press.
export const press_some = async (
  world: World, prng: Prng, page: Page, where: string | null = null,
): Promise<void> => {
  const hand = new Hand(world, page)
  const part = prng.chance(0.75) ? front_part(hand) ?? where : where
  const kind = pointer_some(page, prng)
  const shapes = part === null && prng.chance(0.15) ? hand.shapes() : []
  const inside = part === null ? [] : [...hand.pressables(), ...hand.shapes()]
    .filter((one) => one.closest(part) !== null)
  const all = shapes.length > 0 ? shapes : inside.length > 0 ? inside : hand.pressables()
  if (all.length === 0) return say(world, page, 'nothing can be pressed')
  // Now and then they land beside what is there to be pressed: on words, a head or a line.
  const beside = world.calm || prng.chance(0.85) ? [] : hand.drawn(part)
  const target = beside.length > 0 ? pick(prng, beside) : target_some(world, prng, page, all)
  if (kind === 'mouse' && !world.calm && prng.chance(0.08)) {
    return pressed_oddly(world, prng, page, hand, target)
  }
  const label = label_of(target)
  if (world.calm) return press_calmly(world, page, hand, target, kind)
  // What takes the keyboard and is no button, link or choice is there to be moved over.
  const surface = beside.length > 0 || target.matches(moved_over)
  const how = pick_weighted(prng, [['tap', surface ? 3 : 12], ['twice', 1.5],
    ['hold', target.hasAttribute('aria-haspopup') ? 5 : 2],
    ['drag', surface ? 9 : 2], ['carry', target.closest('li') !== null ? 6 : 1],
    ['cancel', 1]])
  say(world, page, `${how} ${kind} on ${label}`)
  if (how === 'tap') return void await hand.press(target, kind, prng.between(5, 200))
  if (how === 'hold') return void await hand.press(target, kind, prng.between(500, 1500))
  if (how === 'twice') {
    await hand.press(target, kind, 30)
    await hand.wait(prng.between(5, 250))
    return void await hand.press(target, kind, 30)
  }
  if (how === 'carry') return carried_there(prng, hand, target, kind, pick(prng, all))
  const middle = hand.middle(target)
  // What moves on a screen moves mostly to the side, up or down.
  const line = prng.chance(0.6) ? straight_some(prng, middle)
    : line_some(prng, middle, prng.between(20, 300))
  const fingers = await hand.draw(kind, target, [line])
  for (const finger of fingers ?? []) await (how === 'cancel' ? finger.cancel() : finger.up())
}

// With a key held, or with the other button of the mouse.
async function pressed_oddly(
  world: World, prng: Prng, page: Page, hand: Hand, target: Element,
): Promise<void> {
  const with_it = pick(prng, ['metaKey', 'shiftKey', 'altKey', 'the other button'] as const)
  say(world, page, `presses ${label_of(target)} with ${with_it}`)
  if (with_it === 'the other button') return void await hand.press_other(target)
  hand.held = { [with_it]: true }
  await hand.press(target, 'mouse')
  hand.held = {}
}

// Held until it comes along, then taken to where something else is, with a rest on the way.
async function carried_there(
  prng: Prng, hand: Hand, target: Element, kind: Pointer, other: Element,
): Promise<void> {
  const [from, to] = [hand.middle(target), hand.middle(other)]
  const past = prng.between(-30, 30)
  const finger = hand.finger(kind, target, from)
  if (!(await finger.down())) return finger.lost()
  await hand.wait(prng.between(0, 900))
  const count = prng.between(3, 10)
  const rest_at = prng.between(1, count)
  for (let at = 1; at <= count; at += 1) {
    const part = at / count
    await finger.move({ x: Math.round(from.x + (to.x - from.x) * part),
      y: Math.round(from.y + (to.y + past - from.y) * part) })
    await hand.wait(at === rest_at ? prng.between(100, 1500) : prng.between(16, 60))
  }
  await (prng.chance(0.9) ? finger.up() : finger.cancel())
}

// Pressed with nothing wrong, a thing does something that can be noticed.
async function press_calmly(
  world: World, page: Page, hand: Hand, target: Element, kind: Pointer,
): Promise<void> {
  const label = label_of(target)
  const changed = changes_watch(page)
  const was = shown_read(page).text
  say(world, page, `calmly presses ${label}`)
  if (!(await hand.press(target, kind))) return
  const well = await until(world, () => page.program.gone || changed(), effect_ms_max)
  await settled(world, 1000)
  // Something to write in only takes the keyboard.
  if (well || hand.writables().includes(target)) return
  world.finding('the rest keeps working', `pressed in vain: ${label.replace(/zq\w+/g, '…')}`,
    `Nothing at all happens when ${label} is pressed.`, was.slice(0, 1000))
}

// One person at a time has a device in their hands.
export const at_page = (
  run: (world: World, prng: Prng, page: Page) => Promise<unknown>, some = page_some,
) =>
  async (world: World, prng: Prng): Promise<void> => {
    const page = await some(world, prng)
    if (page === null || page.device.hand) return
    const { device } = page
    device.hand = true
    // It may go to another board while the hand is on it.
    const noted = () => {
      const board = board_of(page)
      if (board !== null) world.boards_paged.add(board)
    }
    noted()
    try {
      await run(world, prng, page)
      await files_picked(world, prng, page)
    } finally {
      noted()
      device.hand = false
    }
  }

const press: Step = {
  name: 'somebody presses what is shown', weight: 10, calm: true,
  run: at_page(async (world, prng, page) => {
    const count = world.calm ? 1 : prng.between(2, 12)
    for (let at = 0; at < count && !page.program.gone; at += 1) {
      await press_some(world, prng, page)
      await files_picked(world, prng, page)
      await settled(world, prng.between(0, 400))
    }
  }),
}

// A mark for words written on a page. Where they will be kept is Yink's to decide: on the board
// itself they are the board's.
export function mark_for(world: World, page: Page, field: Element) {
  const { person } = page.device.browser
  const board = board_of(page)
  const on_board = field.closest('.tl-canvas') !== null
  if (on_board && board !== null) return world.mark('shape', person, board)
  if (person.kind !== 'guest') return world.mark('typed', person, anywhere)
  return world.mark('people message', person, board)
}

export async function write_some(
  world: World, prng: Prng, page: Page, part: string | null = null,
): Promise<void> {
  const hand = new Hand(world, page)
  const keys = new Keys(hand)
  const everywhere = hand.writables()
  const inside = everywhere.filter((one) => part !== null && one.closest(part) !== null)
  const all = inside.length > 0 ? inside : everywhere
  // Without a place to write in, they press something that may bring one.
  if (all.length === 0) return press_some(world, prng, page, part)
  const field = pick(prng, all)
  const mark = mark_for(world, page, field)
  const text = world.words(prng, mark, 200)
  const kind = pointer_some(page, prng)
  const how = pick(prng, ['keys', 'whole', 'guessed'] as const)
  say(world, page, `writes ${how} in ${label_of(field)}: ${text.slice(0, 60)}`)
  if (hand.document.activeElement !== field && !(await hand.press(field, kind))) return
  if (!(await keys.write(text, how, prng.between(5, 80)))) return
  if (world.calm) written_check(world, page, hand, field, mark.word)
  const enters = prng.chance(0.6)
  if (enters) await keys.key('Enter')
  else if (prng.chance(0.5)) await press_some(world, prng, page, part)
  if (!world.calm) return
  await settled(world, 1500)
  if (!enters) return
  // While it is sent it stands there still, and nothing can be written.
  const under_way = () => field.getAttribute('aria-readonly') === 'true' && field.isConnected
  if (await until(world, () => page.program.gone || !under_way(), sent_ms_max)) {
    emptied_check(world, page, field, mark.word)
  }
}

const sent_ms_max = 20_000

// A message that stands among those sent is no longer there to be sent.
const for_messages = /^(message|reply)\b/i
function emptied_check(world: World, page: Page, field: Element, word: string): void {
  const name = field.getAttribute('aria-label') ?? field.getAttribute('placeholder') ?? ''
  if (page.program.gone || !field.isConnected || !for_messages.test(name)) return
  if (!`${(field as HTMLInputElement).value ?? ''}${field.textContent ?? ''}`.includes(word)) return
  const sent = [...(page.window.document as unknown as Document).querySelectorAll('li')]
    .find((one) => !one.contains(field) && (one.textContent ?? '').includes(word))
  if (sent === undefined) return
  world.finding('done once, in order', `sent and still there to send: ${label_of(field)}`,
    'A message was sent, and its words still stand in the field to be sent.',
    `${word}\n${sent.textContent?.slice(0, 400)}\n${shown_read(page).text.slice(0, 800)}`)
}

const write: Step = {
  name: 'somebody writes on a page', weight: 6, calm: true,
  run: at_page((world, prng, page) => write_some(world, prng, page)),
}

function written_check(world: World, page: Page, hand: Hand, field: Element, word: string): void {
  if (page.program.gone) return
  // Shut out while they wrote, a guest has nothing left to write in.
  if (!field.isConnected && hand.writables().length === 0) return
  const active = hand.document.activeElement ?? field
  const there = [field, active].some((one) =>
    `${(one as HTMLInputElement).value ?? ''}${one.textContent ?? ''}`.includes(word))
  // Fields for a number or a date take nothing else, and short ones keep the beginning.
  const { type = 'text', maxLength = -1 } = field as HTMLInputElement
  if (there || !/^(text|search|textarea|)$/.test(type) || maxLength > 0 && maxLength < 200) return
  world.finding('the rest keeps working', `written in vain: ${label_of(field)}`,
    `Words written in ${label_of(field)} are not there once they are written.`,
    `${word}\n${shown_read(page).text.slice(0, 1000)}`)
}

export function line_some(
  prng: Prng, from: Point, length: number, count = prng.between(2, 14),
): Point[] {
  const angle = prng.fraction() * Math.PI * 2
  const bend = (prng.fraction() - 0.5) * 2
  return Array.from({ length: count }, (_, at) => {
    const part = at / Math.max(1, count - 1)
    const turned = angle + bend * part
    return { x: Math.round(from.x + Math.cos(turned) * length * part),
      y: Math.round(from.y + Math.sin(turned) * length * part) }
  })
}

function straight_some(prng: Prng, { x, y }: Point): Point[] {
  const by = prng.between(20, 300) * pick(prng, [1, -1])
  const sideways = prng.chance(0.6)
  const count = prng.between(3, 14)
  return Array.from({ length: count }, (_, at) => {
    const part = Math.round(by * at / (count - 1))
    return sideways ? { x: x + part, y } : { x, y: y + part }
  })
}

// A line that goes round something and ends where it began.
function round(hand: Hand, element: Element): Point[] {
  const { x, y } = hand.middle(element)
  const { width, height } = element.getBoundingClientRect()
  const count = 16
  return Array.from({ length: count + 1 }, (_, at) => {
    const angle = Math.PI * 2 * at / count
    return { x: Math.round(x + Math.cos(angle) * (width / 2 + 15)),
      y: Math.round(y + Math.sin(angle) * (height / 2 + 15)) }
  })
}

const draw: Step = {
  name: 'somebody draws on a board', weight: 6,
  run: at_page(async (world, prng, page) => {
    const hand = new Hand(world, page)
    const canvas = hand.canvas()
    if (canvas === null) return press_some(world, prng, page)
    const { width, height } = page.device.size
    const kind = pointer_some(page, prng)
    const count = prng.between(1, 4)
    const fingers_count = kind === 'touch' && prng.chance(0.3) ? prng.between(2, 3) : 1
    const tools = hand.pressables().filter((one) => one.matches('.strip__button'))
    if (tools.length > 0 && prng.chance(0.4)) {
      const tool = pick(prng, tools)
      say(world, page, `takes ${label_of(tool)}`)
      await hand.press(tool, kind)
    }
    say(world, page, `draws ${count} lines by ${kind}, ${fingers_count} at once`)
    for (let at = 0; at < count && !page.program.gone; at += 1) {
      const from = () => ({ x: prng.between(20, width - 20), y: prng.between(60, height - 60) })
      const shapes = prng.chance(0.3) ? hand.shapes() : []
      const lines = shapes.length > 0 ? [round(hand, pick(prng, shapes))]
        : Array.from({ length: fingers_count }, () =>
          line_some(prng, from(), prng.between(0, 400)))
      const fingers = await hand.draw(kind, canvas, lines, prng.between(4, 30))
      const cancelled = prng.chance(0.08)
      for (const one of fingers ?? []) await (cancelled ? one.cancel() : one.up())
      await settled(world, prng.between(0, 300))
    }
  }),
}

const all_keys = ['Escape', 'Escape', 'Enter', 'Tab', 'Backspace', 'Delete', 'ArrowDown', 'ArrowUp',
  'ArrowLeft', 'ArrowRight', ' ', 'v', 'd', 'e', 't']
const held_keys = ['z', 'z', 'a', 'k', 'c', 'v', 'x', 'd', 'Enter']

// They go to what has the keyboard.
export async function keys_some(world: World, prng: Prng, page: Page): Promise<void> {
  const keys = new Keys(new Hand(world, page))
  const count = prng.between(1, 4)
  for (let at = 0; at < count; at += 1) {
    const held = prng.chance(0.35)
    // Such keys write other letters, or move about in what is written.
    const other = prng.chance(0.08) ? pick(prng, ['ctrlKey', 'altKey'] as const) : null
    const one = pick(prng, held ? held_keys : all_keys)
    say(world, page, `key ${held ? 'command ' : ''}${one}`)
    const shiftKey = prng.chance(0.1)
    const with_it = { metaKey: held, shiftKey, ...(other !== null && { [other]: true }) }
    if (!(await keys.key(one, with_it))) return
    await settled(world, prng.between(0, 200))
  }
}

const key: Step = {
  name: 'somebody presses keys', weight: 2, run: at_page(keys_some),
}

const paste: Step = {
  name: 'somebody pastes', weight: 1,
  run: at_page(async (world, prng, page) => {
    const hand = new Hand(world, page)
    const active = hand.document.activeElement ?? hand.document.body
    const mark = mark_for(world, page, hand.canvas() ?? active)
    const picture = prng.chance(0.4) ? hand.picture() : null
    // Now and then the whole of a long file.
    const file = picture === null && prng.chance(0.15)
    const text = picture !== null ? '' : file
      ? `${mark.word} ${'a line of it\n'.repeat(prng.between(500, 12_000))}`
      : world.words(prng, mark, 3000)
    say(world, page, picture === null ? `pastes ${text.slice(0, 40)}` : 'pastes a picture')
    await new Keys(hand).paste(text, picture)
  }),
}

const scroll: Step = {
  name: 'somebody scrolls', weight: 1.5,
  run: at_page(async (world, prng, page) => {
    const hand = new Hand(world, page)
    const canvas = hand.canvas()
    const count = prng.between(1, 5)
    for (let at = 0; at < count && !page.program.gone; at += 1) {
      const parts = hand.scrollers()
      if (parts.length > 0 && (canvas === null || prng.chance(0.6))) {
        await hand.scroll(pick(prng, parts), prng.between(-900, 900))
      } else if (canvas !== null && !page.device.touch) {
        await hand.wheel(canvas, prng.between(-400, 400), prng.chance(0.3))
      }
      await settled(world, prng.between(5, 100))
    }
  }),
}

export const hand_steps: readonly Step[] = [press, write, draw, key, paste, scroll]
