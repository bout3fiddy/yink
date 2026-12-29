import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { assert } from '../shared/assert'
import { take_words, takes_named } from '../shared/take'
import type { WorkStep } from '../shared/whiteboard'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import { lane_words } from './chat_lanes'
import { inline_words } from './chat_markup'
import type { Answer, Entry, Mine } from './chat_thread'
import { counted, StepsList, StopButton, Typed, use_now, work_silence } from './chat_work'
import { icon_fold } from './icons'
import { Fold, glide_from } from './motion'
import { use_scroll_ends } from './scroll_ends'
import { Button } from './button'

const no_steps: readonly WorkStep[] = []

export const tray_whole_max = 3

export const work_docked = (entry: Entry): boolean =>
  entry.type === 'answer' &&
  entry.writing === true &&
  entry.text === '' &&
  entry.said === undefined

const asking = (entry: Entry): boolean =>
  entry.type === 'answer' && entry.question !== undefined && entry.question.chosen === undefined

type Stop = (id: string) => void
type TimeOf = (ms: number) => string

export function work_split(
  shown: readonly Entry[],
  agents: readonly string[],
  stop: Stop,
  time_of: TimeOf,
): { entries: Entry[]; tray: ReactNode } {
  const answers = shown.filter((entry): entry is Answer => work_docked(entry))
  const titles = new Map<string, string>()

  for (const entry of shown) if (entry.type === 'mine') titles.set(entry.key, task_title(entry))

  const entries = shown.filter((entry) => !work_docked(entry) || asking(entry))
  assert(entries.length + answers.length >= shown.length, 'every entry stands somewhere')
  const props = { answers, titles, agents, stop, time_of }
  return { entries, tray: <WorkDock {...props} /> }
}

export function use_tray_handoff(pane: RefObject<HTMLElement>, docked: readonly string[]) {
  const rows = useRef(new Map<string, DOMRect>())
  const was = useRef<readonly string[]>([])
  useLayoutEffect(() => {
    const root = pane.current

    if (root === null) return

    for (const key of was.current) {
      const from = rows.current.get(key)
      const to = root.querySelector(`.chat__log > [data-key="${CSS.escape(key)}"]`)

      if (docked.includes(key) || from === undefined || !(to instanceof HTMLElement)) continue

      glide_from(to, from)
    }

    rows.current.clear()

    for (const row of root.querySelectorAll<HTMLElement>('.chat__task[data-keys]')) {
      const rect = row.getBoundingClientRect()

      for (const key of row.dataset.keys!.split(' ')) rows.current.set(key, rect)
    }

    was.current = docked
  })
}

export function task_title(mine: Mine): string {
  const text = mine.text ?? ''
  const talked = takes_named(text).length > 0
  const words = (talked ? take_words(text) : text).trim()
  const first = (words || mine.heard?.trim() || '').split('\n')[0]!.trim()
  const sent = talked
    ? 'Talked while sketching'
    : mine.voiced !== undefined
      ? 'Voice message'
      : mine.filmed
        ? 'Video'
        : mine.cropped
          ? 'Picture'
          : mine.include_sketch || mine.selected_count
            ? 'Sketch'
            : 'Message'
  const title = first || sent
  assert(title.length > 0, 'a row is always named')
  return title
}

export type Crew = {
  readonly author: string | undefined
  readonly answers: readonly Answer[]
  readonly steps: readonly WorkStep[]
}

export function work_crews(answers: readonly Answer[]): Crew[] {
  const held = new Map<string, Answer[]>()

  for (const answer of answers) {
    const key = answer.author ?? ''
    const one = held.get(key)

    if (one === undefined) held.set(key, [answer])
    else one.push(answer)
  }

  const crews = [...held.values()].map((one) => ({
    author: one[0]!.author,
    answers: one,
    steps: one.flatMap((answer) => answer.steps ?? no_steps).sort((a, b) => a.at_ms - b.at_ms),
  }))
  const counted_all = crews.reduce((sum, crew) => sum + crew.answers.length, 0)
  assert(counted_all === answers.length, 'every request stands in one row')
  return crews
}

const moved_ms = (answer: Answer) => answer.steps?.at(-1)?.at_ms ?? answer.at_ms
const crew_moved_ms = (crew: Crew) => Math.max(...crew.answers.map(moved_ms))

export function crew_doing(crew: Crew): string | undefined {
  if (crew.answers.some(asking)) return 'Waiting for you'

  const told = crew.answers.filter((answer) => answer.status !== undefined)

  if (told.length === 0) return undefined

  const latest = told.reduce((a, b) => (moved_ms(b) >= moved_ms(a) ? b : a))
  return inline_words(latest.status!)
}

export function crew_line(crew: Crew, quiet_min: number | null = null): string {
  const count = crew.answers.length
  assert(count > 0, 'a crew has work in hand')
  const parts = [crew.author ?? 'Agent']

  if (count > 1) parts.push(`${count} messages`)

  if (crew.steps.length > 0) parts.push(counted(crew.steps))

  if (quiet_min !== null) parts.push(`quiet ${quiet_min} min`)

  return parts.join(', ')
}

type DockProps = {
  answers: readonly Answer[]
  titles: ReadonlyMap<string, string>
  agents: readonly string[]
  stop: Stop
  time_of: TimeOf
}

function WorkDock({ answers, titles, agents, stop, time_of }: DockProps) {
  const [all, all_set] = useState(false)
  const crews = work_crews(answers)
  const folds = crews.length > tray_whole_max
  const held = use_scroll_ends<HTMLDivElement>('y', `${crews.length > 0}:${folds}`)
  assert(answers.every(work_docked), 'only work not yet written stands in the tray')

  if (crews.length === 0) return null

  const freshest = crews.reduce((a, b) => (crew_moved_ms(b) > crew_moved_ms(a) ? b : a))
  const folded = crews.filter((crew) => crew !== freshest)
  const row = (crew: Crew) => (
    <CrewRow
      key={crew.author ?? ''}
      crew={crew}
      titles={titles}
      agents={agents}
      stop={stop}
      time_of={time_of}
    />
  )
  return (
    <section className="chat__dock" aria-label="At work">
      <div className="chat__lane">
        <div className="chat__tray">
          <div className="chat__tray-window scroll-ends" {...held.props}>
            <ul className="chat__tray-list">{folds ? row(freshest) : crews.map(row)}</ul>
            {folds && (
              <>
                <Fold open={all}>
                  <ul className="chat__tray-list chat__tray-more">{folded.map(row)}</ul>
                </Fold>
                <TrayFold folded={folded} agents={agents} open={all} press={() => all_set(!all)} />
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

type FoldProps = {
  folded: readonly Crew[]
  agents: readonly string[]
  open: boolean
  press: () => void
}

function TrayFold({ folded, agents, open, press }: FoldProps) {
  assert(open || folded.length > 0, 'a folded tray holds some work back')
  return (
    <Button kind="row" className="chat__tray-fold" aria-expanded={open} onClick={press}>
      {!open && (
        <span className="chat__tray-discs" aria-hidden="true">
          {folded.slice(0, 3).map((crew) => (
            <span key={crew.author ?? ''} style={agent_tint(crew.author, agents)}>
              <AgentDisc name={crew.author} agents={agents} />
            </span>
          ))}
        </span>
      )}
      <span className="chat__tray-fold-words">
        {open ? 'Show fewer' : `${folded.length} more at work`}
      </span>
      <span className="chat__tray-caret" data-open={open} aria-hidden="true">
        {icon_fold}
      </span>
    </Button>
  )
}

type RowProps = Omit<DockProps, 'answers'> & { crew: Crew }

function CrewRow({ crew, titles, agents, stop, time_of }: RowProps) {
  const [open, open_set] = useState(false)
  const { answers, steps } = crew
  const quiet_min = work_silence(steps, use_now(steps.length > 0))
  const quiet = quiet_min !== null
  const doing = crew_doing(crew)
  const names = crew.author === undefined ? [] : [crew.author]
  const asks = answers.map((answer) => {
    const title = (answer.request && titles.get(answer.request)) || 'Message'
    return { key: answer.key, words: lane_words(title, agents, names) }
  })
  const requests = answers.flatMap((answer) => answer.request ?? [])
  const toggle = () => open_set(!open)
  return (
    <li
      className="chat__task"
      data-keys={answers.map((answer) => answer.key).join(' ')}
      data-work={answers.some((answer) => answer.at_work) ? 'working' : 'taken'}
      data-quiet={quiet}
      data-told={doing !== undefined}
      aria-busy="true"
      style={agent_tint(crew.author, agents)}
    >
      <div className="chat__task-head" onClick={toggle}>
        <AgentDisc name={crew.author} agents={agents} />
        <div className="chat__task-words">
          <p className="chat__task-title">
            <span className="chat__status" role="status" aria-label={doing ?? 'Thinking'}>
              <Typed text={doing ?? ''} />
            </span>
            {doing === undefined && <span aria-hidden="true">{asks.at(-1)!.words}</span>}
          </p>
          <p className="chat__task-line">{crew_line(crew, quiet_min)}</p>
        </div>
        <RowToggle count={answers.length} open={open} press={toggle} />
        {requests.length > 0 && (
          <StopButton key={requests.join(' ')} stop={() => stop_all(requests, stop)} />
        )}
      </div>
      <Fold open={open} className="chat__task-fold">
        <CrewMore asks={asks} steps={steps} time_of={time_of} />
      </Fold>
    </li>
  )
}

function stop_all(requests: readonly string[], stop: Stop) {
  assert(requests.length > 0, 'Stop stops something')

  for (const id of requests) stop(id)
}

type RowToggleProps = { count: number; open: boolean; press: () => void }

function RowToggle({ count, open, press }: RowToggleProps) {
  assert(count > 0, 'a row holds some messages')
  const messages = `${count} ${count === 1 ? 'message' : 'messages'}`
  return (
    <Button
      kind="icon"
      className="chat__task-open"
      aria-expanded={open}
      aria-label={`${open ? 'Hide' : 'Show'} ${messages}`}
      onClick={(event) => {
        event.stopPropagation()
        press()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {icon_fold}
    </Button>
  )
}

type MoreProps = {
  asks: readonly { key: string; words: string }[]
  steps: readonly WorkStep[]
  time_of: TimeOf
}

function CrewMore({ asks, steps, time_of }: MoreProps) {
  const [open, open_set] = useState(false)
  assert(asks.length > 0, 'an opened row lists its messages')
  return (
    <div className="chat__task-more">
      <ol className="chat__task-asks">
        {asks.map((ask) => (
          <li key={ask.key}>{ask.words}</li>
        ))}
      </ol>
      {steps.length > 0 && (
        <StepsToggle steps={steps} open={open} press={() => open_set(!open)} />
      )}
      <Fold open={open && steps.length > 0} className="chat__task-steps-fold">
        <TaskSteps steps={steps} time_of={time_of} close={() => open_set(false)} />
      </Fold>
    </div>
  )
}

type ToggleProps = { steps: readonly WorkStep[]; open: boolean; press: () => void }

function StepsToggle({ steps, open, press }: ToggleProps) {
  assert(steps.length > 0, 'only steps open')
  return (
    <Button
      kind="action"
      className="chat__task-count"
      aria-expanded={open}
      onClick={press}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {`${open ? 'Hide' : 'Show'} ${counted(steps)}`}
    </Button>
  )
}

type StepsProps = { steps: readonly WorkStep[]; time_of: TimeOf; close(): void }

function TaskSteps({ steps, time_of, close }: StepsProps) {
  assert(steps.length > 0, 'opened steps have some')
  return (
    <div className="chat__steps chat__task-steps" data-live="true" onClick={close}>
      <StepsList steps={steps} time_of={time_of} />
    </div>
  )
}
