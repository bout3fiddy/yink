import type { Page } from '../../screen/page'
import type { Look } from '../../screen/styles'

type Json = any
export type Rule = {
  readonly what: string
  readonly held: boolean
  readonly told: string
  readonly here: Element | null
}

const mark = /zq[0-9a-z]{8}/
const plain = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase()

export class Seen {
  private readonly document: Document

  constructor(private readonly page: Page, private readonly look: Look) {
    this.document = page.window.document as unknown as Document
  }

  told(path: string): Json | null {
    const heard = this.page.heard.get(path)
    try {
      return heard === undefined ? null : JSON.parse(heard.text)
    } catch {
      return null
    }
  }

  board_told(path: string, board: string): Json | null {
    return this.page.heard.get(path)?.board === board ? this.told(path) : null
  }

  get board(): string | null {
    return /^\/s\/([^/?#]+)/.exec(new URL(this.page.entry.url).pathname)?.[1] ?? null
  }

  get whole(): Element {
    return this.document.body
  }

  all(selector: string, within: Element | null = this.whole): Element[] {
    return [...within?.querySelectorAll(selector) ?? []].filter((one) => this.look.drawn(one))
  }

  one(selector: string, within: Element | null = this.whole): Element | null {
    return this.all(selector, within)[0] ?? null
  }

  words(part: Element | null): string {
    if (part === null) return ''
    const fields = [part, ...part.querySelectorAll('input,textarea')]
      .map((one) => (one as HTMLInputElement).value ?? '')
    const said = [part, ...part.querySelectorAll('[aria-label]')]
      .map((one) => one.getAttribute('aria-label') ?? '')
    return [part.textContent ?? '', ...fields, ...said].join(' ')
  }

  says(part: Element | null, told: unknown): boolean {
    const words = String(told ?? '')
    const [marked] = mark.exec(words) ?? []
    if (marked !== undefined) return this.words(part).includes(marked)
    return plain(this.words(part)).includes(plain(words).slice(0, 24))
  }

  tab(name: string): Element | null {
    const chosen = this.one('.home [role="tab"][aria-selected="true"]')
    return chosen !== null && plain(this.words(chosen)).startsWith(plain(name))
      ? this.one('.home__view') : null
  }

  get in_project(): boolean {
    return new URL(this.page.entry.url).searchParams.get('at')?.startsWith('project-') ?? false
  }

  get touched(): boolean {
    return this.page.touched
  }

  knows(name: unknown): boolean {
    return a_word.test(String(name ?? ''))
  }

  row(selector: string, name: unknown): Element | null {
    return this.all(selector).find((one) => this.says(one, name)) ?? null
  }
}

const rule = (what: string, held: boolean, here: Element | null, ...told: unknown[]): Rule =>
  ({ what, held, here, told: told.map((one) => JSON.stringify(one)).join(' ').slice(0, 600) })

const says = (seen: Seen, what: string, here: Element | null, told: unknown): Rule =>
  rule(what, seen.says(here, told), here, told)

const besides = /^Title:.*$|\n(Asks|Comments on shapes):\n[^]*$|\]\([^)\n]*\)|^ *(```|~~~).*$/gm
const a_word = /[\p{L}\p{N}]{3,}/u
const words_all = new RegExp(a_word, 'gu')

function whole(seen: Seen, what: string, here: Element | null, told: string): Rule {
  const shown = seen.words(here)
  const lost = (told.replace(besides, ' ').match(words_all) ?? []).filter((one) =>
    !shown.includes(one))
  return rule(what, lost.length === 0, here, { lost: lost.slice(0, 20), told })
}

const boards_named = (seen: Seen): Map<string, string | null> =>
  new Map((seen.told('/api/sessions')?.sessions ?? []).map((one: Json) => [one.id, one.name]))

function door(seen: Seen): Rule[] {
  const here = seen.one('.mp-door')
  const info = seen.told('/api/multiplayer/invite-info')
  if (here === null || info === null || seen.one('form', here) === null) return []
  return [says(seen, 'the name of the board', here, info.board_name),
    says(seen, 'who invites', here, info.owner_name)]
}

function board(seen: Seen): Rule[] {
  if (seen.board === null || seen.one('.tl-canvas') === null) return []
  if (seen.one('.rail-scrim') !== null) return []
  const status = seen.board_told('/api/status', seen.board)
  const name = status?.session_name
  return typeof name === 'string' ? [says(seen, 'the name of the board', seen.whole, name)] : []
}

function list(seen: Seen): Rule[] {
  const here = seen.one('.rail__nav:not(.folders)')
  const told = seen.told('/api/sessions')
  if (here === null || told === null || seen.one('.rail__up') !== null ||
    seen.one('input', here) !== null) return []
  const inside = new Set((told.projects ?? []).flatMap(({ boards }: Json) => boards))
  const links = seen.all('a[href]', here)
  return (told.sessions ?? []).filter(({ id, name }: Json) => name !== null && !inside.has(id))
    .flatMap((one: Json) => {
      const its = links.find((link) => link.getAttribute('href')!.includes(one.id)) ?? null
      if (its === null) return [rule('a board in the list', false, here, one)]
      const words = seen.words(its)
      const [works, listens] = [told.working, told.listening].map((all) => all?.includes(one.id))
      return [says(seen, 'the name of a board in the list', its, one.name),
        rule('whether an agent works at a board', /\bagent working\b/.test(words) === works, its,
          one, told.working),
        rule('whether an agent is at a board', works === true ||
          /\bagent (listening|sleeping)\b/.test(words) === listens, its, one, told.listening)]
    })
}

function overview(seen: Seen): Rule[] {
  const here = seen.one('.lines')
  const latest = seen.told('/api/latest')
  if (here === null || latest === null) return []
  const names = boards_named(seen)
  const listed = ({ board }: Json) => names.has(board)
  const waiting = (latest.asks ?? []).filter((one: Json) =>
    listed(one) && one.state === 'attention' && one.workflow === undefined)
  const busy = (latest.agents ?? []).filter((one: Json) => listed(one) && one.state === 'working')
  const rules: Rule[] = []
  for (const ask of waiting) {
    const its = waiting.filter((one: Json) => one.board === ask.board && one.who === ask.who)
    const row = seen.all('.lines__row', here).find((one) =>
      its.some(({ title }: Json) => seen.says(one, title))) ?? null
    rules.push(rule('a question that waits', row !== null, here, its))
    if (row !== null && ask.who !== null) rules.push(says(seen, 'who asks', row, ask.who))
    if (row !== null) rules.push(says(seen, 'where it is asked', row, names.get(ask.board) ?? ''))
  }
  for (const agent of busy) {
    const row = seen.all('.lines__agent', here).find((one) => seen.says(one, agent.name) &&
      seen.says(one, names.get(agent.board) ?? '')) ?? null
    rules.push(rule('an agent at work', row !== null, here, agent))
  }
  if (busy.length === 0) {
    rules.push(rule('that no agent works', seen.one('.lines__agent', here) === null, here,
      latest.agents))
  }
  return rules
}

function todos(seen: Seen): Rule[] {
  const here = seen.tab('To do')
  const told = seen.told('/api/todos')
  if (here === null || told === null) return []
  const names = boards_named(seen)
  return (told.items ?? []).flatMap((item: Json) => {
    if (!seen.knows(item.title)) return []
    const row = seen.row('.todo__row,.todo__srow', item.title)
    if (row === null && (item.status === 'done' || seen.in_project)) return []
    if (!['open', 'done', 'suggested'].includes(item.status)) return []
    const state = row === null ? null : row.matches('.todo__srow') ? 'suggested'
      : row.hasAttribute('data-done') ? 'done' : 'open'
    const board = names.get(item.board)
    return [rule(`a to-do that is ${item.status}`, state === item.status, row ?? here, item),
      ...(row !== null && board ? [says(seen, 'the board of a to-do', row, board)] : [])]
  })
}

const stands = (runs: Json[]): string[] => {
  if (runs.some(({ phase }) => phase !== 'ended')) return ['running']
  const ended = runs.filter(({ outcome }) => outcome !== null)
  const lasts = [(run: Json) => run.outcome.ended_at_ms, (run: Json) => run.started_at_ms]
    .map((at) => [...ended].sort((a, b) => at(b) - at(a))[0])
  return lasts.map((last) => last?.outcome.outcome === 'failed' ? 'failed' : 'at rest')
}
const stands_shown = (seen: Seen, row: Element): string =>
  seen.one('[data-stand="running"],[aria-label^="Stop "]', row) !== null ? 'running'
    : seen.one('.workflows__stand[data-stand="failed"]', row) !== null ? 'failed' : 'at rest'

function workflows(seen: Seen): Rule[] {
  const here = seen.tab('Workflows')
  const told = seen.told('/api/workflows')
  if (here === null || told === null) return []
  const names = boards_named(seen)
  const named = (name: string): Json[] =>
    told.workflows.filter((other: Json) => other.name === name)
  return (told.workflows ?? []).flatMap((one: Json) => {
    if (!seen.knows(one.name)) return []
    const row = seen.row('.workflows__row', one.name)
    if (row !== null && named(one.name).length > 1) return []
    if (row === null) return seen.in_project ? [] : [rule('a workflow', false, here, one)]
    const runs = told.runs.filter(({ workflow }: Json) => workflow === one.id)
    return [
      says(seen, 'the board of a workflow', row, names.get(one.board) ?? ''),
      rule('how a workflow stands', stands(runs).includes(stands_shown(seen, row)), row, runs[0]),
      ...(one.schedule === null
        ? [rule('that a workflow runs by hand', /manual/i.test(seen.words(row)), row, one)] : []),
    ]
  })
}

function workflow(seen: Seen): Rule[] {
  const here = seen.one('.workflow-sheet[data-place="workflow-sheet"]')
  const told = seen.told('/api/workflows')
  const [one, ...others] = (told?.workflows ?? []).filter(({ name }: Json) =>
    mark.test(name) && seen.says(here, name))
  if (here === null || one === undefined || others.length > 0) return []
  const runs = told.runs.filter(({ workflow }: Json) => workflow === one.id)
  const rows = seen.all('.workflow-sheet__run', here)
  const failed = runs.filter(({ outcome }: Json) => outcome?.outcome === 'failed').length
  const running = stands(runs).includes('running')
  const run = seen.all('.sheet-foot button', here).find((button) => /^run$/i.test(
    button.textContent!.trim()))
  return [
    says(seen, 'what a workflow does', here, one.recipe),
    ...(runs.length > rows_all ? [] : [
      rule('the runs of a workflow', rows.length === runs.length, here, runs.length),
      rule('which runs failed', rows.filter((row) =>
        row.getAttribute('data-outcome') === 'failed').length === failed, here, failed)]),
    ...(run && running ? [rule('that it runs now', run.hasAttribute('disabled'), here, runs[0])]
      : []),
  ]
}
const rows_all = 12

const asks: Record<string, RegExp> = {
  'ask': /first|always/i, 'auto': /unsure|when needed|decides/i, 'never-ask': /never/i,
}
const services: Record<string, RegExp> = {
  openai: /openai/i, groq: /groq/i, here: /this computer/i,
}

function settings(seen: Seen): Rule[] {
  const here = seen.one('.settings')
  const told = seen.told('/api/settings')
  if (here === null || told === null || seen.one('.settings__columns', here) === null) return []
  const row = (name: string) => seen.all('.settings__row,.settings__said', here).find((one) =>
    plain(one.textContent ?? '').startsWith(plain(name))) ?? null
  const voice = row('Voice heard by')
  return [
    ...(told.prompt === '' || seen.touched ? [] : [rule('what every agent is told',
      seen.all('textarea,input', here).some((one) => seen.says(one, told.prompt)), here,
      told.prompt)]),
    ...told.agents.flatMap(({ name, model, permissions }: Json) => {
      const its = row(name)
      return [rule('an agent', its !== null, here, name),
        ...(model === null ? [] : [says(seen, 'the model of an agent', its, model)]),
        rule('how an agent asks', Object.entries(asks).every(([way, said]) =>
          said.test(seen.words(its).replace(name, '')) === (way === permissions)),
        its, permissions)]
    }),
    rule('who hears the voice', told.voice.hear === null ? /not set/i.test(seen.words(voice))
      : services[told.voice.hear]!.test(seen.words(voice)), voice, told.voice),
    says(seen, 'the version', here, told.version),
    ...(seen.told('/api/devices')?.devices ?? []).map(({ name }: Json) =>
      rule('a device', row(name) !== null, here, name)),
  ]
}

function people(seen: Seen): Rule[] {
  const here = seen.one('.chat')
  const told = seen.told('/api/multiplayer/chat')
  if (here === null || told === null || seen.board === null) return []
  const [knock] = told.knocks ?? []
  const thread = seen.one('.mp-people .chat__log', here)
  const last = (told.messages ?? []).at(-1)
  return [
    ...(knock === undefined || seen.one('.chat__rooms', here) !== null ? []
      : [says(seen, 'who is at the door', here, knock.name)]),
    ...(thread === null || last === undefined ? []
      : [says(seen, 'the last words of people', thread, last.text)]),
  ]
}

function pane(seen: Seen): Rule[] {
  const here = seen.one('.chat')
  const told = seen.board === null ? null : seen.board_told('/api/whiteboard/chat', seen.board)
  if (here === null || told === null || seen.one('.mp-people-switch', here) !== null) return []
  if (seen.one('.chat__origin-link', here) !== null) return []
  const names: string[] = [...told.agents ?? [],
    ...(told.items ?? []).flatMap(({ claim }: Json) => claim ? [claim.label] : [])]
  const words = plain(seen.words(here))
  return names.length === 0 ? [] : [rule('anything of its agents',
    names.some((name) => words.includes(plain(name))), here, names)]
}

function questions(seen: Seen, row: Element, reply: string): Rule[] {
  const [, block] = /(?:^|\n)Asks:\n([\s\S]*)$/.exec(reply) ?? []
  if (block === undefined || seen.told('/api/features')?.features?.yes_thumbs === false) return []
  const asked = block.trim().split('\n')
  return [rule('the questions of an answer',
    seen.all('.yes__line', row).length === asked.length, row, asked)]
}

function answerable(seen: Seen, here: Element, { question }: Json): Rule[] {
  if (!question || question.chosen !== undefined) return []
  const buttons = seen.all('button', here)
  return [rule('what can be answered', question.choices.every((choice: string) =>
    buttons.some((one) => plain(one.textContent ?? '').includes(plain(choice)))), here, question)]
}

function chat(seen: Seen): Rule[] {
  const here = seen.one('.chat__log')
  const told = seen.told('/api/whiteboard/chat')
  if (here === null || told === null) return []
  return (told.items ?? []).flatMap((item: Json) => {
    const row = seen.all('.chat__answer', here).find((one) =>
      one.getAttribute('data-key') === `${item.id}:answer`) ?? null
    if (row === null) return []
    const ended = item.reply !== null
    const asked = item.workflow === undefined ? item.text : null
    return [
      ...(mark.test(asked ?? '') ? [says(seen, 'what an agent was asked', here, asked),
        whole(seen, 'every word an agent was asked', here, asked)] : []),
      ...(item.voiced !== undefined && item.heard !== undefined ? [rule('what was heard',
        seen.all('.chat__heard', here).some((one) => seen.says(one, item.heard)), here, item)]
        : []),
      rule('whether an answer is whole', (row.getAttribute('data-work') === 'ended') === ended, row,
        item),
      ...(ended && here.lastElementChild?.contains(row) ? questions(seen, row, item.reply) : []),
      ...(ended && mark.test(item.reply) ? [says(seen, 'an answer', row, item.reply),
        whole(seen, 'every word of an answer', row, item.reply)] : []),
      ...(item.claim ? [says(seen, 'who answers', seen.one('.chat__who', row), item.claim.label)]
        : []),
      ...(item.question && item.question.chosen === undefined && item.question.detail
        ? [says(seen, 'what an agent asks to do', row, item.question.detail)] : []),
      ...answerable(seen, row, item),
    ]
  })
}

function ask(seen: Seen): Rule[] {
  const here = seen.one('.ask-sheet:not(.workflow-sheet)')
  const told = seen.told('/api/whiteboard/chat')
  const state = seen.one('.ask-sheet__state', here)
  const [one, ...others] = (seen.told('/api/latest')?.asks ?? []).filter(({ title }: Json) =>
    mark.test(title) && here !== null && seen.says(here, title))
  if (others.length > 0) return []
  const item = told?.items?.find(({ id }: Json) => id === one?.id)
  if (here === null || one === undefined || !item) return []
  return [
    ...(state === null ? [] : [rule('how a request stands',
      state.getAttribute('data-state') === one.state, here, one)]),
    ...(one.who === null ? [] : [says(seen, 'whose it is', seen.one('.ask-sheet__by', here),
      one.who)]),
    ...(item.reply && mark.test(item.reply) ? [says(seen, 'the answer', here, item.reply)] : []),
    ...answerable(seen, here, item),
    ...(item.reply && item === told.items.at(-1) && told.listening?.includes(one.who)
      ? questions(seen, here, item.reply) : []),
  ]
}

export const views: Readonly<Record<string, (seen: Seen) => Rule[]>> = {
  'the door for guests': door, 'a board': board, 'the list of boards': list, 'Home': overview,
  'the to-dos': todos,
  'the workflows': workflows, 'one workflow': workflow, 'Settings': settings,
  'the chat of people': people, 'the chat': chat, 'the pane of the chat': pane,
  'one request': ask,
}

export type Unshown = Rule & { readonly view: string }

export function unshown(page: Page, look: Look): Unshown[] {
  const seen = new Seen(page, look)
  return Object.entries(views).flatMap(([view, rules]) =>
    rules(seen).filter(({ held }) => !held).map((one) => ({ ...one, view })))
}
