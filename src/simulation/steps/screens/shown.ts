// What a page shows to a person, taken apart as the page itself is built, so that two pages of the
// same place can be laid beside each other. What stands only on one, such as an open menu, is that
// page's own; where both have the same part, it must say the same.

import type { Look } from '../../screen/styles'
import type { Page } from '../../screen/page'

export type Part = {
  readonly name: string
  // Its own words and those said to people who cannot see it.
  readonly words: string
  // What a button that folds something says of it, or null.
  readonly unfolded: string | null
  readonly parts: Part[]
}
export type Shape = {
  readonly id: string
  // Null out of sight, where what is in it is made as it comes into sight, and where it goes by
  // what was chosen on this page.
  readonly text: string | null
  readonly place: string
  // Null while somebody writes in it on this page, where it takes the room of what they type.
  readonly size: string | null
}
// A text without the words that only this run has.
export const marks_out = (text: string) => text.replace(/zq[0-9a-z]{8}/g, '…')

export type Shown = {
  readonly root: Part
  readonly shapes: ReadonlyMap<string, Shape>
  // Which page of the board was turned to last, as this browser noted it.
  readonly turned_to: string | null
  // Whether the drawing shows what was chosen on this page alone (src/client/view_switch.tsx).
  readonly view_chosen: boolean
  // The board whose agents the chat is with, open or not (src/client/chat_pin.ts).
  readonly chat_with: string | null
  // Whether the open chat is that of another board than the page is on.
  readonly chat_elsewhere: boolean
  // Whether anybody pressed or wrote anything there since it was opened. What was folded or opened
  // stays so.
  readonly touched: boolean
  // Whether it brought back, as it opened, what was recorded here before and broke off
  // (src/client/voice_kept.ts). A page that was open already has it no sooner than when it is
  // opened anew.
  readonly brought_back: boolean
  // Where the board is moved to, and how large it is seen.
  readonly camera: string
  readonly text: string
}

const written = /^(TEXTAREA|INPUT)$/
const unseen = /^(SCRIPT|STYLE|TEMPLATE|LINK|META|HEAD|NOSCRIPT|svg)$/

// The hour, and how long ago something was: they are counted from when each page last looked.
const times = new RegExp([
  /\b\d{1,2}:\d\d(\s?[AP]M)?/, /\b\d+ ?(s|m|h|d|sec|min|hr|hours?|days?|minutes?)\b( ago)?/,
  /\b(just )?now\b/, /\byesterday\b/,
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w* \d+\b/,
].map(({ source }) => source).join('|'), 'gi')

// What is chosen at a switch, a choice or a divider: it is kept, so each page says the same of it.
const chosen_by = '[role="switch"],[role="radio"],[role="menuitemradio"],[role="checkbox"],' +
  '[role="separator"],[role="slider"]'
const choices = ['aria-checked', 'aria-valuenow'] as const
function chosen_of(element: Element): string {
  if (!element.matches(chosen_by)) return ''
  const said = choices.map((name) => element.getAttribute(name)).find((value) => value !== null)
  return said === undefined || said === null ? '' : `[${said}]`
}

const name_of = (element: Element) =>
  `${element.tagName.toLowerCase()}${element.id !== '' && !/\d|:/.test(element.id)
    ? `#${element.id}` : ''}${(element.getAttribute('class') ?? '').split(/\s+/)
    .filter((one) => /^[a-z][\w-]*$/.test(one)).slice(0, 1).map((one) => `.${one}`).join('')}`

// What a press on a comment was answered (src/client/place_context.ts) stands there until the next.
const pressed_said = /^, (not on the board now|its board is gone)$/
// So does why the last thing asked for in the list of boards was not done, on the page where it
// was asked for (`problem` in src/client/session_rail.tsx).
const undone_said = new RegExp('^(The computer did not answer\\. |There are as many boards as |' +
  '(Project )?not (made|renamed|deleted)\\b)', 'i')
const says_of_press = (element: Element): boolean => {
  const words = element.textContent ?? ''
  return element.tagName === 'SMALL' && pressed_said.test(words) ||
    element.matches('.rail__problem[role="status"]') && undone_said.test(words)
}

function part_of(element: Element, look: Look): Part | null {
  if (unseen.test(element.tagName) || !look.drawn(element)) return null
  if (says_of_press(element)) return null
  if (element.classList.contains('tl-canvas')) return null
  const own: string[] = []
  const parts: Part[] = []
  // What somebody is writing is that page's own.
  if (written.test(element.tagName) || element.hasAttribute('contenteditable')) {
    return { name: name_of(element), words: '', unfolded: null, parts }
  }
  for (const node of element.childNodes) {
    if (node.nodeType === 3) own.push(node.textContent ?? '')
    if (node.nodeType !== 1) continue
    const part = part_of(node as Element, look)
    if (part !== null) parts.push(part)
  }
  const label = element.getAttribute('aria-label')
  const words = [own.join('').trim(), label === null ? '' : `(${label})`, chosen_of(element)]
    .filter((one) => one !== '').join(' ').replace(times, '…')
  return { name: name_of(element), words, unfolded: element.getAttribute('aria-expanded'), parts }
}

export const text_of = (part: Part): string =>
  [part.words, ...part.parts.map(text_of)].filter((one) => one !== '').join(' ')

function shapes_of(document: Document, touched: boolean): Map<string, Shape> {
  const shapes = new Map<string, Shape>()
  for (const one of document.querySelectorAll('.tl-shape[data-shape-id]')) {
    const { style } = one as HTMLElement
    // While they are written, the words stand there twice: as they are kept, and as they are typed.
    const field = one.querySelector('[contenteditable="true"]')
    const typed = field?.textContent?.length ?? 0
    const words = (one.textContent ?? '').slice(0, -typed || undefined).trim()
    const numbers = /matrix\(([^)]*)\)/.exec(style.transform)?.[1]?.split(',') ?? []
    const id = one.getAttribute('data-shape-id')!
    // Widgets show the day or the kind chosen on this page (src/client/data_feed.tsx).
    // Whether a component runs, the picture its last run left and what went wrong with it are
    // known only to the page it was started on (src/client/live_component.tsx).
    const live = one.querySelector('.live-component')
    const played = live !== null &&
      (live.querySelector('pre') === null || live.querySelector('[role="alert"]') !== null)
    // A long file is scrolled on each page by itself (src/client/board_block.tsx).
    const chosen = touched &&
      (played || one.querySelector('[class^="dw-"],.board-block') !== null)
    shapes.set(id, {
      id, text: style.display === 'none' || chosen ? null : words,
      place: `${one.getAttribute('data-shape-type')} ${
        numbers.map((part, at) => Number(part).toFixed(at < 4 ? 2 : 0)).join(' ')}`,
      size: field === null ? `${style.width} ${style.height}` : null,
    })
  }
  return shapes
}

export function shown_read(page: Page): Shown {
  const document = page.window.document as unknown as Document
  const { root, text } = page.as_it_stands('shown', () => {
    const root = part_of(document.body, page.look()) ??
      { name: 'body', words: '', unfolded: null, parts: [] }
    return { root, text: text_of(root) }
  })
  const { device, entry } = page
  const board = /^\/s\/([^/]+)/.exec(new URL(entry.url).pathname)?.[1]
  // As src/client/page_visits.ts keeps it, newest first.
  const visits = device.browser.storage.get(`yink-page-visits-${board}`) ?? ''
  const turned_to = /"id":"([^"]+)"/.exec(visits)?.[1] ?? null
  const view_chosen = page.touched && document.querySelector('.views') !== null
  const shapes = page.as_it_stands(`shapes ${page.touched}`, () =>
    shapes_of(document, page.touched))
  const chat_with = page.heard.get('/api/whiteboard/chat')?.board ?? null
  const chat_elsewhere = document.querySelector('.chat__origin-link') !== null
  const layer = document.querySelector('.tl-html-layer')
  const camera = layer?.getAttribute('style') ?? ''
  return { root, shapes, text, turned_to, view_chosen, chat_with, chat_elsewhere,
    camera,
    brought_back: !page.touched && [...page.kept].some((name) => /\.chat\./.test(name)),
    // What was chosen on one page of a browser counts for the next one opened there.
    touched: page.touched || device.touched_ms > page.opened_ms }
}

// Meant to be each page's own, by what its source says or because it tells of what the person did
// on that page.
const own_to_each: readonly RegExp[] = [
  // What is new since this person was here last: a visit is counted for each page.
  /p\.lines__weather/,
  // Whether the row of buttons at the top is folded, and with it what its button opens. The name
  // of the board is a button there, or plain words.
  /button\.rail-toggle/, /\.title__(board|project) nothing\b/,
  // That what was just changed here is kept, or why it is not.
  /\.settings__kept/,
  // Whom one writes to: the people here, or an agent.
  /ol\.chat__log.*\(People messages\)/, /div\.mp-under > button/, /span\.chat__hint .*Ask an agent/,
  // Whether the list of boards stands beside the page, and what is folded in it, "for this visit".
  /header\.(home|settings)__top > button/, /div\.rail__project-head > button/,
  // Answers that came while this page was open, counted as they come (src/client/session_rail.tsx).
  /\bnew answers?\b/,
  // That this page could not keep what is being written, when the browser took no more.
  /cannot keep the draft/,
  // The way through the places an answer names, begun on this page.
  /\(Places in the answer\)/,
  // Why the yes that was given on this page was not taken, in place of who asked.
  /span\.lines__who .*(Lost the computer|has left this chat|This was answered already)\./,
  // How high the chat was drawn on a small screen.
  /div\.sheet-edge/,
  // That something was copied here, on the button that did it.
  /\bCopied\b/,
  // Which agent the chat is open with, and what one would start another with.
  /button\.chat__agent/, /span\.chat__start-picks/,
  // The way back among the views of a dashboard, the ones this page went through, and which is
  // open on it.
  /nav\.dw-nav\b/,
  // How much of what somebody said beside a drawing is unfolded here.
  /ol\.talk-card__phrases\b/,
  // Said once to who cannot see it: what was just chosen here.
  /p\.visually-hidden .*on this screen only/,
  // What one starts and plays with, and the views of a drawing: "on this screen only". There are
  // handles for what this page looks at.
  /div\.sketch\b/, /div\.views\b/, /button\.scripts__marker/,
  // Whether an update is out or was made: read once for each visit (src/client/update_data.ts).
  /a\.rail__place .*an update is out/, /div\.settings__said .*Version/, /settings__update/,
  /section\.settings__part .*Update to \d/,
]

export type Difference = { readonly where: string; readonly was: string; readonly is: string }

// Where two pages show another thing in the same part: `was` on the one that lived, `is` on the one
// freshly opened.
export function differences(was: Shown, is: Shown): Difference[] {
  const parts: Difference[] = []
  parts_compare(was.root, is.root, is.root.name, { found: parts, whole: !was.touched })
  // The button of the chat tells of the agents of the board the chat is with.
  const one_chat = was.chat_with === is.chat_with &&
    (chat_of(was.root) === null || chat_of(was.root) === chat_of(is.root))
  // Which agent's chat was opened stays so on that page.
  const one_agent = agent_of(was.root) === agent_of(is.root)
  // The marks of what is said about a drawing stand where its shapes are seen, and a view of the
  // drawing hides some.
  const one_view = !was.view_chosen && was.camera === is.camera &&
    !parts.some(({ where }) => where.includes('nav.dw-nav'))
  // A page keeps its chat open wherever it goes, and stands beside it otherwise.
  const chat_too = has_chat(was.root) === has_chat(is.root) &&
    was.chat_elsewhere === is.chat_elsewhere
  const { brought_back } = is
  const found = parts.filter(({ where, was, is }) =>
    !own_to_each.some((one) => one.test(`${where} ${was} ${is}`)) &&
    (chat_too || !/aside#board-chat|div\.corner|div\.chat-edge/.test(where)) &&
    (!brought_back || !where.includes('div.chat__foot')) &&
    (one_chat || !where.includes('button.chat-toggle')) &&
    (one_agent || !where.includes('div.chat >')) &&
    (one_view || !where.includes('div.agent-marks')))
  const both = [...was.shapes.keys()].filter((id) => is.shapes.has(id))
  // They stand on two pages of the board, which have nothing in common.
  if (was.turned_to !== is.turned_to && both.length === 0) return found
  if (both.length === 0 && was.shapes.size > 0 && is.shapes.size > 0) return found
  if (was.view_chosen) return found
  const say = (shape: Shape | undefined, words: boolean, sized: boolean) =>
    shape === undefined ? 'nothing' : [shape.place, ...(sized ? [shape.size] : []),
      ...(words ? [`“${shape.text?.slice(0, 200)}”`] : [])].join(' ')
  for (const id of new Set([...was.shapes.keys(), ...is.shapes.keys()])) {
    const [before, after] = [was.shapes.get(id), is.shapes.get(id)]
    const words = before?.text !== null && after?.text !== null
    const sized = before?.size !== null && after?.size !== null
    const [one, other] = [say(before, words, sized), say(after, words, sized)]
    if (one !== other) found.push({ where: 'a shape on the board', was: one, is: other })
  }
  return found
}

function heading_of(part: Part): string {
  if (/^h[12]\b/.test(part.name)) return text_of(part)
  return part.parts.map(heading_of).find((words) => words !== '') ?? ''
}

function chat_of(part: Part): string | null {
  if (part.name === 'div.chat') return heading_of(part)
  return part.parts.map(chat_of).find((words) => words !== null) ?? null
}

function agent_of(part: Part): string | null {
  if (part.name === 'button.chat__agent') return text_of(part).split(',')[0]!
  return part.parts.map(agent_of).find((name) => name !== null) ?? null
}

export const has_chat = (part: Part): boolean =>
  part.name.startsWith('aside#board-chat') || part.parts.some(has_chat)

// What was said and not sent yet is known only to the page it was said on
// (src/client/talk_take.ts), and stands where one writes to an agent, with the buttons to send it.
const unsent = /\((Discard (take|recording)|Remove voice message|Recording|Talking)\b/

// The parts of one that the other has none of by that name.
const only_in = (part: Part, other: Part): Part[] =>
  part.parts.filter(({ name }) => other.parts.every((one) => one.name !== name))

// `whole`: nobody folded or opened anything, so that what stands on one stands on the other.
type Compared = { readonly found: Difference[]; readonly whole: boolean }

function parts_compare(was: Part, is: Part, at: string, compared: Compared): void {
  const { found, whole } = compared
  if (/^div\.chat__foot/.test(was.name) && unsent.test(text_of(was))) return
  // It was unfolded on one of the two, and may say so in words.
  if (was.unfolded !== is.unfolded) return
  // One window went on to another place, under the same address.
  if (was.name.startsWith('main') && was.words !== is.words) return
  // An open chat may stay with the board it was opened for (src/client/chat_pin.ts).
  // The parts of Home take each other's place, and so do the projects in the list of boards.
  const headed = /^(div\.chat$|section|aside#board-rail)/.test(was.name)
  if (headed && heading_of(was) !== heading_of(is)) return
  if (was.words !== is.words) found.push({ where: at, was: was.words, is: is.words })
  // What came while the page was open may lie in one more box, from the way it came in.
  const [own, other] = [only_in(was, is), only_in(is, was)].map((all) => all.map(text_of).join(' '))
  const boxed = own !== '' && own === other
  for (const name of new Set([...was.parts, ...is.parts].map((part) => part.name))) {
    const before = was.parts.filter((part) => part.name === name)
    const after = is.parts.filter((part) => part.name === name)
    const where = `${at} > ${name}`
    if (before.length === 0 || after.length === 0) {
      const [one, other] = [before, after].map((all) => all.map(text_of).join(' / ').trim())
      if (whole && one !== other && !boxed) {
        found.push({ where, was: one || 'nothing', is: other || 'nothing' })
      }
      continue
    }
    if (before.length === after.length) {
      before.forEach((part, which) => parts_compare(part, after[which]!, where, compared))
      continue
    }
    found.push({ where, was: before.map(text_of).join(' / '), is: after.map(text_of).join(' / ') })
  }
}
