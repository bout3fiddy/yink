// One workflow opened from the Workflows tab, on the sheet an ask and a to-do open on: its
// board, its name, its recipe in the agent's words, how its last run failed when it did, Edit
// (and Investigate after a failure), whether it is active where it has a trigger, when it runs,
// the chain it is in, its recent runs, each opening to its agent's steps and answer; Delete and
// Run at its foot.
// When opens the When sheet on the same panel; Edit and Investigate open the board's own chat
// there, with a fresh agent (workflow_chat.tsx).

import { useEffect, useRef, useState } from 'react'
import { assert } from '../shared/assert'
import type { BoardSession } from '../shared/board_session'
import { board_label } from '../shared/board_session'
import type { Run, Workflow, WorkflowState } from '../shared/workflows'
import { ask_side_query } from './ask_sheet'
import { BottomSheet } from './bottom_sheet'
import { Button } from './button'
import { AnswerText } from './chat_message'
import { time_of } from './chat_mine'
import { StepsList } from './chat_work'
import { ConfirmDelete } from './confirm_delete'
import { icon_back, icon_done, icon_failed, icon_fold_up, icon_row_opens } from './icons'
import { SwitchRow } from './settings_parts'
import { use_media } from './use_media'
import { WorkflowChat, type ChatWhy } from './workflow_chat'
import { WhenChoices } from './workflow_when'
import {
  chain_of,
  run_open,
  run_title,
  run_when_said,
  runs_of,
  standing,
  took_said,
  when_words,
} from './workflow_words'
import {
  workflow_active,
  workflow_play,
  workflow_remove,
  workflow_stop,
  use_write,
} from './workflows_data'
import './settings_page.css'
import './todo_view.css'
import './workflow_view.css'

type Props = {
  workflow: Workflow | null
  state: WorkflowState | null
  boards: readonly BoardSession[]
  onOpen: (id: string) => void
  onClose: () => void
  onChooseBoard: (board: string) => void
}

type Mode = { kind: 'detail' } | { kind: 'when' } | { kind: 'chat'; why: ChatWhy }

export function WorkflowSheet(props: Props) {
  const { workflow, state, boards, onClose } = props
  const kept = useRef<Workflow | null>(workflow)

  if (workflow !== null) kept.current = workflow

  const one = workflow ?? kept.current
  const side = use_media(ask_side_query)
  const [mode, mode_set] = useState<Mode>({ kind: 'detail' })
  useEffect(() => mode_set({ kind: 'detail' }), [workflow?.id])

  if (one === null || state === null) return null

  const board = boards.find((each) => each.id === one.board)
  const where = board === undefined ? 'A board' : board_label(board)
  const back = mode.kind === 'detail' ? null : () => mode_set({ kind: 'detail' })
  const lead = <SheetLead where={where} back={back} onClose={onClose} />
  const sheet = { open: workflow !== null, lead, line: null, close: onClose, pull: !side }

  if (mode.kind === 'chat') {
    return (
      <div className="ask-sheet workflow-sheet" data-mode="chat" data-place="workflow-chat">
        <BottomSheet {...sheet} title={one.name}>
          <WorkflowChat workflow={one} why={mode.why} onBoard={props.onChooseBoard} />
        </BottomSheet>
      </div>
    )
  }

  // When is named by its workflow over its title, and Done is the way back.
  if (mode.kind === 'when') {
    const named = <SheetLead where={one.name} back={null} onClose={onClose} />
    return (
      <div className="ask-sheet workflow-sheet" data-place="workflow-when">
        <WhenChoices workflow={one} state={state} sheet={{ ...sheet, lead: named }} done={back!} />
      </div>
    )
  }

  return <Detail {...props} one={one} sheet={sheet} onMode={mode_set} />
}

type Sheet = {
  open: boolean
  lead: React.ReactNode
  line: null
  close: () => void
  pull: boolean
}

// Over the title: the way back, where there is one, the board's name, and the cross.
function SheetLead(props: { where: string; back: (() => void) | null; onClose: () => void }) {
  return (
    <div className="ask-sheet__by">
      {props.back !== null && (
        <Button kind="disc" aria-label="Back" title="Back" onClick={props.back}>
          {icon_back}
        </Button>
      )}
      <span>{props.where}</span>
      <Button
        kind="close"
        className="ask-sheet__close"
        aria-label="Close"
        onClick={props.onClose}
      />
    </div>
  )
}

type DetailProps = Props & { one: Workflow; sheet: Sheet; onMode: (mode: Mode) => void }

// A workflow in no chain says how its last run failed under its recipe, with Investigate. In a
// chain the failure stands on its run, where Investigate is, and the chain shows where it
// stopped.
function Detail({ one, state, sheet, onMode, onOpen }: DetailProps) {
  assert(state !== null, 'a workflow is shown with the state it is in')
  const runs = runs_of(state, one.id)
  const now_ms = Date.now()
  const stands = standing(one, runs, now_ms)
  const failed =
    stands.kind === 'failed' ? (runs.find((run) => run.outcome !== null) ?? null) : null
  const chained = chain_of(state, one.id).length > 0
  const told = failed !== null && !chained
  const save = use_write()
  const [asking, asking_set] = useState(false)
  const chat = (why: ChatWhy) => onMode({ kind: 'chat', why })
  const investigate = (run: Run) => chat({ kind: 'investigate', run })
  const foot = (
    <DetailFoot {...{ one, save, told }} open={run_open(runs)} ask={() => asking_set(true)} />
  )
  return (
    <>
      <div className="ask-sheet workflow-sheet" data-place="workflow-sheet">
        <BottomSheet {...sheet} title={one.name} foot={foot}>
          <p className="workflow-sheet__recipe">{one.recipe}</p>
          {told && stands.kind === 'failed' && <Failure run={failed} words={stands.words} />}
          <div className="workflow-sheet__words">
            {told && (
              <Button kind="main" onClick={() => investigate(failed)}>
                Investigate
              </Button>
            )}
            <Button kind="action" onClick={() => chat({ kind: 'edit' })}>
              Edit
            </Button>
          </div>
          <Rows {...{ one, state, save, chained }} onWhen={() => onMode({ kind: 'when' })} />
          <Chain one={one} state={state} onOpen={onOpen} failed={failed !== null} />
          <RecentRuns
            runs={runs}
            now_ms={now_ms}
            failed={chained ? failed : null}
            onInvestigate={investigate}
          />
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

type RowsProps = {
  one: Workflow
  state: WorkflowState
  save: ReturnType<typeof use_write>
  chained: boolean
  onWhen: () => void
}

// Whether it is active, a switch, where it has a trigger to pause (a manual one has none); when
// it runs, a row that opens the When sheet, its chevron shown in a chain as the designs have it.
function Rows({ one, state, save, chained, onWhen }: RowsProps) {
  return (
    <div className="settings__list workflow-sheet__rows">
      {one.trigger.kind !== 'manual' && (
        <SwitchRow
          className="settings__row"
          on={one.active}
          onToggle={() => save.run(() => workflow_active(one.id, !one.active))}
        >
          <span className="settings__row-name">Active</span>
        </SwitchRow>
      )}
      <Button kind="row" className="settings__row" onClick={onWhen}>
        <span className="settings__row-name">When</span>
        <span className="settings__row-value">{when_words(one, state)}</span>
        {chained && <span className="settings__row-end">{icon_row_opens}</span>}
      </Button>
    </div>
  )
}

type FootProps = {
  one: Workflow
  open: Run | null
  told: boolean
  save: ReturnType<typeof use_write>
  ask: () => void
}

// Delete on the left; on the right Run, or Stop while a run is open. Where the failure is told
// under the recipe, Investigate is the one to take there, and Run a plain word.
function DetailFoot({ one, open, told, save, ask }: FootProps) {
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
          kind={told ? 'action' : 'main'}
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

type ChainProps = {
  one: Workflow
  state: WorkflowState
  failed: boolean
  onOpen: (id: string) => void
}

// The workflows of its chain in order, this one marked, each other one opening its own sheet.
// Where this one failed, those after it are grey: their runs did not come.
function Chain({ one, state, failed, onOpen }: ChainProps) {
  const chain = chain_of(state, one.id)

  if (chain.length === 0) return null

  const here = chain.findIndex((link) => link.id === one.id)
  return (
    <section className="workflow-sheet__part" aria-label="Chain">
      <h3 className="workflow-sheet__label">Chain</h3>
      <ol className="workflow-sheet__chain">
        {chain.map((link, at) =>
          link.id === one.id ? (
            <li
              key={link.id}
              className="workflow-sheet__link"
              data-here={failed ? 'failed' : 'here'}
            >
              <span className="workflow-sheet__ring" aria-hidden="true" />
              <span className="workflow-sheet__link-name">{link.name}</span>
              <span className="workflow-sheet__link-note">
                {failed ? 'Failed here' : 'This one'}
              </span>
            </li>
          ) : (
            <li key={link.id}>
              <Button
                kind="row"
                className="workflow-sheet__link-open"
                data-after={(failed && at > here) || undefined}
                onClick={() => onOpen(link.id)}
              >
                <span className="workflow-sheet__ring" aria-hidden="true" />
                <span className="workflow-sheet__link-name">{link.name}</span>
                <span className="settings__row-end" aria-hidden="true">
                  {icon_row_opens}
                </span>
              </Button>
            </li>
          ),
        )}
      </ol>
    </section>
  )
}

type RunsProps = {
  runs: readonly Run[]
  now_ms: number

  // The run that failed, where Investigate stands on its row.
  failed: Run | null
  onInvestigate: (run: Run) => void
}

// The runs kept, newest first, each opening to its agent's steps and the answer it gave.
function RecentRuns({ runs, now_ms, failed, onInvestigate }: RunsProps) {
  const [open_id, open_set] = useState<string | null>(null)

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
            open={open_id === run.id}
            onToggle={() => open_set(open_id === run.id ? null : run.id)}
            onInvestigate={run.id === failed?.id ? () => onInvestigate(run) : null}
          />
        ))}
      </ul>
    </section>
  )
}

type RunProps = {
  run: Run
  now_ms: number
  open: boolean
  onToggle: () => void
  onInvestigate: (() => void) | null
}

const run_marks = { done: icon_done, failed: icon_failed } as const

function RunRow({ run, now_ms, open, onToggle, onInvestigate }: RunProps) {
  const outcome = run.outcome
  const kind = outcome?.outcome ?? 'running'
  const took = outcome === null ? null : took_said(run.started_at_ms, outcome.ended_at_ms)
  const mark = kind === 'done' || kind === 'failed' ? run_marks[kind] : <span />
  return (
    <li className="workflow-sheet__run" data-outcome={kind}>
      <div className="workflow-sheet__run-line">
        <Button
          kind="row"
          className="workflow-sheet__run-open"
          aria-expanded={open}
          onClick={onToggle}
        >
          <span className="workflow-sheet__run-mark" aria-hidden="true">
            {mark}
          </span>
          <span className="workflow-sheet__run-body">
            <span className="workflow-sheet__run-title">{run_title(run)}</span>
            <span className="workflow-sheet__run-when">
              {run_when_said(run.started_at_ms, now_ms)}
            </span>
          </span>
          {took !== null && onInvestigate === null && (
            <span className="workflow-sheet__run-took">{took}</span>
          )}
          {!open && (
            <span className="workflow-sheet__run-caret" aria-hidden="true">
              {icon_row_opens}
            </span>
          )}
        </Button>
        {onInvestigate !== null && (
          <span className="workflow-sheet__investigate">
            <Button kind="action" onClick={onInvestigate}>
              Investigate
            </Button>
          </span>
        )}
      </div>
      {open && <RunLog run={run} onFold={onToggle} />}
    </li>
  )
}

// A run opened: its steps with their times as the chat shows them, then its answer, and the
// disc that folds them away again.
function RunLog({ run, onFold }: { run: Run; onFold: () => void }) {
  const outcome = run.outcome
  const steps = outcome?.steps ?? []
  return (
    <div className="workflow-sheet__log" aria-label="Work log" role="group">
      <div className="workflow-sheet__log-words">
        {steps.length > 0 ? (
          <div className="chat__steps workflow-sheet__steps">
            <StepsList steps={steps} time_of={time_of} />
          </div>
        ) : (
          <p className="home__none">
            {outcome === null ? 'Working on it.' : 'No steps were kept.'}
          </p>
        )}
        {outcome !== null && ![run_title(run), ''].includes(outcome.output.trim()) && (
          <div className="workflow-sheet__answer">
            <AnswerText text={outcome.output} />
          </div>
        )}
      </div>
      <Button kind="icon" className="workflow-sheet__fold" aria-label="Fold" onClick={onFold}>
        <span className="workflow-sheet__fold-disc">{icon_fold_up}</span>
      </Button>
    </div>
  )
}
