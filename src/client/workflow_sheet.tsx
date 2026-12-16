// One workflow opened from the Workflows tab, on the sheet an ask and a to-do open on: its
// board, its name, its recipe in the agent's words, how its last run failed when it did, Edit
// (and Investigate after a failure), when it runs, and its recent runs, each saying who started
// it and opening to its agent's steps and answer; Delete and Run at its foot.
// When opens the When sheet on the same panel, and Model the choice of who runs it
// (workflow_model.tsx); Edit and Investigate open the board's own chat
// there, with a fresh agent (workflow_chat.tsx).

import { useEffect, useRef, useState, type MutableRefObject } from 'react'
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
  onClose: () => void
  onChooseBoard: (board: string) => void

  // Told by the chat whether it holds words the person typed, so a tap outside keeps them.
  typed: MutableRefObject<() => boolean>
}

type Mode =
  { kind: 'detail' } | { kind: 'when' } | { kind: 'model' } | { kind: 'chat'; why: ChatWhy }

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
  // The shade over the page puts it away, but not over words typed in its chat.
  const away = () => {
    if (!props.typed.current()) onClose()
  }
  const sheet = { open: workflow !== null, lead, line: null, close: onClose, pull: !side, away }

  if (mode.kind === 'chat') {
    return (
      <div className="ask-sheet workflow-sheet" data-mode="chat" data-place="workflow-chat">
        <BottomSheet {...sheet} title={one.name}>
          <WorkflowChat
            workflow={one}
            why={mode.why}
            typed={props.typed}
            onBoard={props.onChooseBoard}
          />
        </BottomSheet>
      </div>
    )
  }

  // When and Model are named by their workflow over the title, and a choice is the way back.
  const named = <SheetLead where={one.name} back={null} onClose={onClose} />

  if (mode.kind === 'model') {
    return (
      <div className="ask-sheet workflow-sheet" data-place="workflow-model">
        <ModelChoice workflow={one} sheet={{ ...sheet, lead: named }} done={back!} />
      </div>
    )
  }

  if (mode.kind === 'when') {
    return (
      <div className="ask-sheet workflow-sheet" data-place="workflow-when">
        <WhenChoices workflow={one} sheet={{ ...sheet, lead: named }} done={back!} />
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
  away: () => void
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

function Detail({ one, state, sheet, onMode }: DetailProps) {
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
          <RecentRuns runs={runs} now_ms={now_ms} />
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

// The runs kept, newest first, each opening to its agent's steps and the answer it gave.
function RecentRuns({ runs, now_ms }: { runs: readonly Run[]; now_ms: number }) {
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
          />
        ))}
      </ul>
    </section>
  )
}

type RunProps = { run: Run; now_ms: number; open: boolean; onToggle: () => void }

const run_marks = { done: icon_done, failed: icon_failed } as const

// A run: how it ended, its title, when it started and who started it, and how long it took.
function RunRow({ run, now_ms, open, onToggle }: RunProps) {
  const outcome = run.outcome
  const kind = outcome?.outcome ?? 'running'
  const took = outcome === null ? null : took_said(run.started_at_ms, outcome.ended_at_ms)
  const mark = kind === 'done' || kind === 'failed' ? run_marks[kind] : <span />
  return (
    <li className="workflow-sheet__run" data-outcome={kind}>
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
            <span>{run_when_said(run.started_at_ms, now_ms)}</span>
            <span className="workflow-sheet__run-by">{run_by_said(run.by)}</span>
          </span>
        </span>
        {took !== null && <span className="workflow-sheet__run-took">{took}</span>}
        {!open && (
          <span className="workflow-sheet__run-caret" aria-hidden="true">
            {icon_row_opens}
          </span>
        )}
      </Button>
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
