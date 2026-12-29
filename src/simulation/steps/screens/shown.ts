import type { Look } from '../../screen/styles'
import type { Page } from '../../screen/page'

export type Part = {
  readonly name: string
  readonly words: string
  readonly unfolded: string | null
  readonly parts: Part[]
}
export type Shape = {
  readonly id: string
  readonly text: string | null
  readonly place: string
  readonly size: string | null
}
export const marks_out = (text: string) => text.replace(/zq[0-9a-z]{8}/g, '…')

export type Shown = {
  readonly root: Part
  readonly shapes: ReadonlyMap<string, Shape>
  readonly turned_to: string | null
  readonly view_chosen: boolean
  readonly chat_with: string | null
  readonly chat_elsewhere: boolean
  readonly touched: boolean
  readonly brought_back: boolean
  readonly camera: string
  readonly text: string
}

const written = /^(TEXTAREA|INPUT)$/
const unseen = /^(SCRIPT|STYLE|TEMPLATE|LINK|META|HEAD|NOSCRIPT|svg)$/

const times = new RegExp([
  /\b\d{1,2}:\d\d(\s?[AP]M)?/, /\b\d+ ?(s|m|h|d|sec|min|hr|hours?|days?|minutes?)\b( ago)?/,
  /\b(just )?now\b/, /\byesterday\b/,
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w* \d+\b/,
].map(({ source }) => source).join('|'), 'gi')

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

const pressed_said = /^, (not on the board now|its board is gone)$/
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
    const field = one.querySelector('[contenteditable="true"]')
    const typed = field?.textContent?.length ?? 0
    const words = (one.textContent ?? '').slice(0, -typed || undefined).trim()
    const numbers = /matrix\(([^)]*)\)/.exec(style.transform)?.[1]?.split(',') ?? []
    const id = one.getAttribute('data-shape-id')!
    const live = one.querySelector('.live-component')
    const played = live !== null &&
      (live.querySelector('pre') === null || live.querySelector('[role="alert"]') !== null)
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
    touched: page.touched || device.touched_ms > page.opened_ms }
}

const own_to_each: readonly RegExp[] = [
  /p\.lines__weather/,
  /button\.rail-toggle/, /\.title__(board|project) nothing\b/,
  /\.settings__kept/,
  /ol\.chat__log.*\(People messages\)/, /div\.mp-under > button/, /span\.chat__hint .*Ask an agent/,
  /header\.(home|settings)__top > button/, /div\.rail__project-head > button/,
  /\bnew answers?\b/,
  /cannot keep the draft/,
  /\(Places in the answer\)/,
  /span\.lines__who .*(Lost the computer|has left this chat|This was answered already)\./,
  /div\.sheet-edge/,
  /\bCopied\b/,
  /button\.chat__agent/, /span\.chat__start-picks/,
  /nav\.dw-nav\b/,
  /ol\.talk-card__phrases\b/,
  /p\.visually-hidden .*on this screen only/,
  /div\.sketch\b/, /div\.views\b/, /button\.scripts__marker/,
  /a\.rail__place .*an update is out/, /div\.settings__said .*Version/, /settings__update/,
  /section\.settings__part .*Update to \d/,
]

export type Difference = { readonly where: string; readonly was: string; readonly is: string }

export function differences(was: Shown, is: Shown): Difference[] {
  const parts: Difference[] = []
  parts_compare(was.root, is.root, is.root.name, { found: parts, whole: !was.touched })
  const one_chat = was.chat_with === is.chat_with &&
    (chat_of(was.root) === null || chat_of(was.root) === chat_of(is.root))
  const one_agent = agent_of(was.root) === agent_of(is.root)
  const one_view = !was.view_chosen && was.camera === is.camera &&
    !parts.some(({ where }) => where.includes('nav.dw-nav'))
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

const unsent = /\((Discard (take|recording)|Remove voice message|Recording|Talking)\b/

const only_in = (part: Part, other: Part): Part[] =>
  part.parts.filter(({ name }) => other.parts.every((one) => one.name !== name))

type Compared = { readonly found: Difference[]; readonly whole: boolean }

function parts_compare(was: Part, is: Part, at: string, compared: Compared): void {
  const { found, whole } = compared
  if (/^div\.chat__foot/.test(was.name) && unsent.test(text_of(was))) return
  if (was.unfolded !== is.unfolded) return
  if (was.name.startsWith('main') && was.words !== is.words) return
  const headed = /^(div\.chat$|section|aside#board-rail)/.test(was.name)
  if (headed && heading_of(was) !== heading_of(is)) return
  if (was.words !== is.words) found.push({ where: at, was: was.words, is: is.words })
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
