// One workflow opened from the Workflows tab, on the sheet an ask and a to-do open on: its
// board, its name, its recipe in the agent's words, how its last run failed when it did, Edit
// (and Investigate after a failure), when it runs and which model runs it, and its recent runs,
// each saying who started it and which agent ran it, and opening to that agent's work as an
// ask's sheet shows it: live, with Stop, while it runs, and its steps folded over its answer
// after. Delete and Run at its foot. When, Model, Edit and Investigate open on the same panel,
// each with its way back (workflow_when.tsx, workflow_model.tsx, workflow_chat.tsx).

import { useRef, useState, type MutableRefObject } from 'react'
import { assert } from '../shared/assert'
import type { AgentNow } from '../shared/board_agents_now'
import type { BoardSession } from '../shared/board_session'
import { board_label } from '../shared/board_session'
import type { Run, Workflow, WorkflowState } from '../shared/workflows'
import { Answered, ask_side_query, Drafted, SheetBy, use_board_item, Work } from './ask_sheet'
import { BottomSheet } from './bottom_sheet'
import { Button } from './button'
import { AnswerText } from './chat_message'
import { time_of } from './clock'
import { WorkDone } from './chat_work'
import { ConfirmDelete } from './confirm_delete'
import { Disc } from './home_work'
import { icon_done, icon_failed, icon_row_opens } from './icons'
import { Fold, fold_in_place, open_into_view } from './motion'
import { OpenRow } from './settings_parts'
import { use_media } from './use_media'
import { WorkflowChat, type ChatWhy } from './workflow_chat'
import { WhenChoices } from './workflow_when'
import { ModelChoice, ModelRow } from './workflow_model'
import {
  run_by_said,
  run_open,
  run_title,
  run_when_said,
  runs_of,
  standing,
  took_said,
  when_words,
} from './workflow_words'
import { workflow_play, workflow_remove, workflow_stop, use_write } from './workflows_data'
import './settings_page.css'
import './todo_view.css'
import './workflow_view.css'

type Props = {
  workflow: Workflow | null
  state: WorkflowState | null
  boards: readonly BoardSession[]

  // The agents at work now: a running run's agent is said as Home says it.
  agents: readonly AgentNow[]
  onClose: () => void
  onChooseBoard: (board: string) => void

  // Told by the chat whether it holds words the person typed, so a tap outside keeps them.
  typed: MutableRefObject<() => boolean>
}

type Mode =
  { kind: 'detail' } | { kind: 'when' } | { kind: 'model' } | { kind: 'chat'; why: ChatWhy }

const detail: Mode = { kind: 'detail' }

// A workflow opened starts on its detail; put away, the panel keeps what it showed as it goes.
function use_mode(id: string | null) {
  const [mode, mode_set] = useState<Mode>(detail)
  const shown = useRef<string | null>(id)

  if (shown.current !== id) {
    shown.current = id

    if (id !== null && mode.kind !== 'detail') mode_set(detail)
  }

  return [mode, mode_set] as const
}

export function WorkflowSheet(props: Props) {
  const { workflow, state, boards, onClose } = props
  const kept = useRef<Workflow | null>(workflow)

  if (workflow !== null) kept.current = workflow

  const one = workflow ?? kept.current
  const side = use_media(ask_side_query)
  const [mode, mode_set] = use_mode(workflow?.id ?? null)

  if (one === null || state === null) return null

  const board = boards.find((each) => each.id === one.board)
  const where = board === undefined ? 'A board' : board_label(board)
  const back = () => mode_set(detail)
  // The shade over the page puts it away, but not over words typed in its chat.
  const away = () => {
    if (!props.typed.current()) onClose()
  }
  const sheet = { open: workflow !== null, line: null, close: onClose, pull: !side, away }
  const named = <SheetBy back={back} words={one.name} onClose={onClose} />
  const place = { chat: 'workflow-chat', model: 'workflow-model', when: 'workflow-when' }

  if (mode.kind === 'detail') {
    const lead = <SheetBy words={where} onClose={onClose} />
    return <Detail {...props} one={one} sheet={{ ...sheet, lead }} onMode={mode_set} />
  }

  return (
    <div className="ask-sheet workflow-sheet" data-mode={mode.kind} data-place={place[mode.kind]}>
      {mode.kind === 'chat' && (
        <WorkflowChat workflow={one} why={mode.why} sheet={sheet} back={back} typed={props.typed} />
      )}
      {mode.kind === 'model' && <ModelChoice workflow={one} sheet={{ ...sheet, lead: named }} />}
      {mode.kind === 'when' && <WhenChoices workflow={one} sheet={sheet} done={back} />}
    </div>
  )
}

type Sheet = {
  open: boolean
  lead: React.ReactNode
  line: null
  close: () => void
  pull: boolean
  away: () => void
}

type DetailProps = Props & { one: Workflow; sheet: Sheet; onMode: (mode: Mode) => void }

function Detail({ one, state, sheet, agents, onMode }: DetailProps) {
  assert(state !== null, 'a workflow is shown with the state it is in')
  const runs = runs_of(state, one.id)
  const now_ms = Date.now()
  const stands = standing(runs, now_ms)
  const failed =
    stands.kind === 'failed' ? (runs.find((run) => run.outcome !== null) ?? null) : null
  const save = use_write()
  const [asking, asking_set] = useState(false)
  const chat = (why: ChatWhy) => onMode({ kind: 'chat', why })
  const foot = (
    <DetailFoot
      {...{ one, save, failed: failed !== null }}
      open={run_open(runs)}
      ask={() => asking_set(true)}
    />
  )
  return (
    <>
      <div className="ask-sheet workflow-sheet" data-place="workflow-sheet">
        <BottomSheet {...sheet} title={one.name} foot={foot}>
          <p className="workflow-sheet__recipe">{one.recipe}</p>
          {failed !== null && stands.kind === 'failed' && (
            <Failure run={failed} words={stands.words} />
          )}
          <div className="workflow-sheet__words">
            {failed !== null && (
              <Button kind="main" onClick={() => chat({ kind: 'investigate', run: failed })}>
                Investigate
              </Button>
            )}
            <Button kind="action" onClick={() => chat({ kind: 'edit' })}>
              Edit
            </Button>
          </div>
          <div className="settings__list workflow-sheet__rows">
            <OpenRow
              name="When"
              value={when_words(one, now_ms)}
              onOpen={() => onMode({ kind: 'when' })}
            />
            <ModelRow workflow={one} onOpen={() => onMode({ kind: 'model' })} />
          </div>
          <RecentRuns runs={runs} now_ms={now_ms} agents={agents} />
          {save.error !== null && (
            <p className="todo__error" role="alert">
              {save.error}
            </p>
          )}
        </BottomSheet>
      </div>
      {asking && (
        <ConfirmDelete
          title={`Delete “${one.name}”?`}
          said="This deletes the workflow and its runs. It cannot be undone."
          action="Delete"
          onCancel={() => asking_set(false)}
          onConfirm={() => {
            asking_set(false)
            save.run(() => workflow_remove(one.id))
          }}
        />
      )}
    </>
  )
}

type FootProps = {
  one: Workflow
  open: Run | null
  failed: boolean
  save: ReturnType<typeof use_write>
  ask: () => void
}

// Delete on the left; on the right Run, or Stop while a run is open. After a failure
// Investigate is the one to take, and Run a plain word.
function DetailFoot({ one, open, failed, save, ask }: FootProps) {
  return (
    <div className="sheet-foot">
      <Button kind="danger" disabled={save.busy} onClick={ask}>
        Delete
      </Button>
      {open !== null ? (
        <Button
          kind="action"
          disabled={save.busy}
          onClick={() => save.run(() => workflow_stop(open.id))}
        >
          Stop
        </Button>
      ) : (
        <Button
          kind={failed ? 'action' : 'main'}
          disabled={save.busy}
          onClick={() => save.run(() => workflow_play(one.id))}
        >
          Run
        </Button>
      )}
    </div>
  )
}

// How its last run failed, in its own words, where it went wrong.
function Failure({ run, words }: { run: Run; words: string }) {
  const output = run.outcome?.output.trim() ?? ''
  return (
    <div className="workflow-sheet__failure">
      <p className="workflow-sheet__failed">{words}</p>
      {output !== '' && <p className="workflow-sheet__output">{output}</p>}
    </div>
  )
}

type RunsProps = { runs: readonly Run[]; now_ms: number; agents: readonly AgentNow[] }

// The runs kept, newest first, each opening to its agent's work. One that is running is open
// from the start: its work is what there is to see.
function RecentRuns({ runs, now_ms, agents }: RunsProps) {
  const [open_id, open_set] = useState<string | null>(() => run_open(runs)?.id ?? null)

  if (runs.length === 0) {
    return (
      <section className="workflow-sheet__part" aria-label="Recent runs">
        <h3 className="workflow-sheet__label">Recent runs</h3>
        <p className="home__none">No runs yet. Run starts one now.</p>
      </section>
    )
  }

  return (
    <section className="workflow-sheet__part" aria-label="Recent runs">
      <h3 className="workflow-sheet__label">Recent runs</h3>
      <ul className="workflow-sheet__runs">
        {runs.slice(0, 12).map((run) => (
          <RunRow
            key={run.id}
            run={run}
            now_ms={now_ms}
            agents={agents}
            open={open_id === run.id}
            onToggle={() => open_set(open_id === run.id ? null : run.id)}
          />
        ))}
      </ul>
    </section>
  )
}

type RunProps = {
  run: Run
  now_ms: number
  agents: readonly AgentNow[]
  open: boolean
  onToggle: () => void
}

// A run: how it ended, or the dot of work going on; its title, when it started, who started it
// and which agent ran it; how long it took; and the caret that turns as it opens, in its place.
function RunRow({ run, now_ms, open, onToggle }: RunProps) {
  const outcome = run.outcome
  const kind = outcome?.outcome ?? 'running'
  const took = outcome === null ? null : took_said(run.started_at_ms, outcome.ended_at_ms)
  const place = useRef<HTMLLIElement>(null)
  const toggle = () => {
    const row = place.current

    if (row !== null && !open) open_into_view(row)

    if (row !== null && open) {
      fold_in_place(row, row.querySelector('.fold')?.getBoundingClientRect().height ?? 0)
    }

    onToggle()
  }
  return (
    <li className="workflow-sheet__run" data-outcome={kind} ref={place}>
      <Button
        kind="row"
        className="workflow-sheet__run-open"
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="workflow-sheet__run-mark" aria-hidden="true">
          {run_mark(kind)}
        </span>
        <span className="workflow-sheet__run-body">
          <span className="workflow-sheet__run-title">{run_title(run)}</span>
          <span className="workflow-sheet__run-when">
            <span>{run_when_said(run.started_at_ms, now_ms)}</span>
            <span>{run_by_said(run.by)}</span>
            {run.agent !== undefined && (
              <span className="workflow-sheet__run-agent">
                <Disc who={run.agent} board={run.board} small />
                {run.agent}
              </span>
            )}
          </span>
        </span>
        {took !== null && <span className="workflow-sheet__run-took">{took}</span>}
        <span className="home__fold" data-open={open || undefined} aria-hidden="true">
          {icon_row_opens}
        </span>
      </Button>
      <Fold open={open}>
        <RunLog run={run} />
      </Fold>
    </li>
  )
}

function run_mark(kind: string) {
  if (kind === 'done') return icon_done

  if (kind === 'failed') return icon_failed

  return kind === 'running' ? <span className="work__dot" /> : null
}

// A run opened: while it runs, its request as the board's chat has it, in the chat's own tray:
// what the agent is doing, its steps, and Stop; once ended, its steps folded to a count over
// its answer, as the chat shows an answer. The board's chat is read only while the run's agent
// is there; an ended run says what the computer kept of it.
function RunLog({ run }: { run: Run }) {
  const live = run.phase === 'started' && run.outcome === null
  const asked = { board: run.board, id: run.request_id, by: 'request' as const, state: null }
  const loaded = use_board_item(live ? asked : null)
  const item = loaded?.item ?? null
  const outcome = run.outcome
  return (
    <div className="workflow-sheet__log" aria-label="Work log" role="group">
      {item !== null && !item.reply && live && (
        <>
          <Work item={item} board={run.board} who={run.agent ?? null} />
          <Drafted item={item} />
        </>
      )}
      {item?.reply && <Answered item={item} ended_ms={outcome?.ended_at_ms ?? Date.now()} />}
      {item === null && outcome === null && (
        <p className="home__none" role="status">
          {run.phase === 'starting' ? 'Starting a fresh agent for it.' : 'Working on it.'}
        </p>
      )}
      {item === null && outcome !== null && <RunKept run={run} />}
    </div>
  )
}

// What the computer kept of a run that ended: its last steps, folded, and its answer.
function RunKept({ run }: { run: Run }) {
  const outcome = run.outcome
  assert(outcome !== null, 'a run kept has ended')
  const said = outcome.output.trim()
  return (
    <div className="ask-sheet__answer">
      {outcome.steps.length === 0 ? (
        <p className="home__none">No steps were kept.</p>
      ) : (
        <WorkDone steps={outcome.steps} ended_ms={outcome.ended_at_ms} time_of={time_of} />
      )}
      {![run_title(run), ''].includes(said) && <AnswerText text={outcome.output} />}
    </div>
  )
}
