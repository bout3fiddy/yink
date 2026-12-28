// One workflow opened from the Workflows tab, on the sheet an ask and a to-do open on: its
// board, its name, how its last run failed when it did, Edit (and Investigate after a failure)
// before its recipe in the agent's words, however long, then when it runs and which model runs
// it, and its recent runs, each saying who started it and which agent ran it, and opening to
// that agent's work as an ask's sheet shows it: live, with Stop, while it runs, and its steps
// folded over its answer after. Delete and Run at its foot. When, Model, Edit and Investigate
// open on the same panel, which turns to them in place, each with its way back
// (workflow_when.tsx, workflow_model.tsx, workflow_chat.tsx); opened again, it is where it was.

import { useRef, useState, type MutableRefObject } from 'react'
import { assert } from '../shared/assert'
import type { AgentNow } from '../shared/board_agents_now'
import type { BoardSession } from '../shared/board_session'
import { board_label } from '../shared/board_session'
import type { ChatItem } from '../shared/board_chat'
import type { Run, Workflow, WorkflowState } from '../shared/workflows'
import { Answered, Drafted, SheetBy, use_board_item, use_sheet_turn, Work } from './ask_sheet'
import { BottomSheet, type SheetPlace } from './bottom_sheet'
import { Button } from './button'
import { AnswerText } from './chat_message'
import { time_of } from './clock'
import { WorkDone } from './chat_work'
import { ConfirmDelete } from './confirm_delete'
import { Disc } from './home_work'
import { icon_done, icon_failed, icon_row_opens } from './icons'
import { Fold, fold_in_place, Grow, open_into_view } from './motion'
import { OpenRow } from './settings_parts'
import { use_linked_known } from './use_linked'
import { ask_side_query, use_media } from './use_media'
import { WorkflowChat, type ChatWhy } from './workflow_chat'
import { WhenChoices } from './workflow_when'
import { ModelChoice, ModelRow } from './workflow_model'
import {
  run_by_said,
  run_open,
  run_title,
  run_title_agent,
  run_when_said,
  runs_of,
  standing,
  when_words,
} from './workflow_words'
import { workflow_play, workflow_remove, use_write } from './workflows_data'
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

  // Turned to from another kind of sheet of the page's panel, which stood just there.
  turned?: boolean
}

type Mode =
  { kind: 'detail' } | { kind: 'when' } | { kind: 'model' } | { kind: 'chat'; why: ChatWhy }

const detail: Mode = { kind: 'detail' }

// The chat each workflow's panel showed last, while the page is open: a chat is gone on with,
// where a choice made (When, Model) is done once the panel is put away.
const shown_last = new Map<string, Mode>()

const mode_kept = (id: string | null): Mode =>
  id === null ? detail : (shown_last.get(id) ?? detail)

// What the panel shows of the workflow open on it. Put away, it keeps what it showed as it goes;
// opened again, it shows the chat it showed, Edit or Investigate, and else its detail, as does
// another workflow. `turned` says the panel turned to what it shows from another of its pages,
// or from another workflow's, standing: that is drawn in its place, not brought in again. The
// id is kept with the mode, so a render React discards never marks a workflow shown while
// another's page is still mounted.
function use_mode(id: string | null) {
  const [at, at_set] = useState(() => ({ id, mode: mode_kept(id), turned: false }))
  let now = at

  if (at.id !== id) {
    now = id === null ? { ...at, id } : { id, mode: mode_kept(id), turned: at.id !== null }
    at_set(now)
  }

  const turn = (mode: Mode) => {
    if (now.id !== null) shown_last.set(now.id, mode.kind === 'chat' ? mode : detail)

    at_set({ ...now, mode, turned: true })
  }
  return { mode: now.mode, turned: now.turned, turn }
}

export function WorkflowSheet(props: Props) {
  const { workflow, state, boards, onClose } = props
  const kept = useRef<Workflow | null>(workflow)

  if (workflow !== null) kept.current = workflow

  const one = workflow ?? kept.current
  const side = use_media(ask_side_query)
  const { mode, turned, turn } = use_mode(workflow?.id ?? null)

  if (one === null || state === null) return null

  const board = boards.find((each) => each.id === one.board)
  const where = board === undefined ? 'A board' : board_label(board)
  const back = () => turn(detail)
  // The shade over the page puts it away, but not over words typed in its chat.
  const away = () => {
    if (!props.typed.current()) onClose()
  }
  const sheet = {
    open: workflow !== null,
    line: null,
    close: onClose,
    pull: !side,
    away,
    turned: turned || props.turned === true,
  }
  const named = <SheetBy back={back} words={one.name} onClose={onClose} />
  const place = { chat: 'workflow-chat', model: 'workflow-model', when: 'workflow-when' }

  if (mode.kind === 'detail') {
    const lead = <SheetBy words={where} onClose={onClose} />
    return <Detail key={one.id} {...props} one={one} sheet={{ ...sheet, lead }} onMode={turn} />
  }

  return (
    <div className="ask-sheet workflow-sheet" data-mode={mode.kind} data-place={place[mode.kind]}>
      {mode.kind === 'chat' && (
        <WorkflowChat
          workflow={one}
          why={mode.why}
          sheet={sheet}
          back={back}
          open_board={(board) => {
            onClose()
            props.onChooseBoard(board)
          }}
          typed={props.typed}
        />
      )}
      {mode.kind === 'model' && <ModelChoice workflow={one} sheet={{ ...sheet, lead: named }} />}
      {mode.kind === 'when' && <WhenChoices workflow={one} sheet={sheet} done={back} />}
    </div>
  )
}

type Sheet = SheetPlace & { lead: React.ReactNode; line: null }

type DetailProps = Props & { one: Workflow; sheet: Sheet; onMode: (mode: Mode) => void }

function Detail({ one, workflow, state, sheet, agents, onMode }: DetailProps) {
  assert(state !== null, 'a workflow is shown with the state it is in')
  const body = use_sheet_turn(workflow?.id ?? null)
  const runs = runs_of(state, one.id)
  const now_ms = Date.now()
  const stands = standing(runs, now_ms)
  const failed =
    stands.kind === 'failed' ? (runs.find((run) => run.outcome !== null) ?? null) : null
  const save = use_write(one.id)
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
        <BottomSheet name="workflow" {...sheet} title={one.name} foot={foot}>
          <div className="ask-sheet__turn" ref={body}>
            {failed !== null && stands.kind === 'failed' && <Failure words={stands.words} />}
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
            <p className="workflow-sheet__recipe">{one.recipe}</p>
            <div className="settings__list workflow-sheet__rows">
              <OpenRow
                name="When"
                value={when_words(one, now_ms)}
                onOpen={() => onMode({ kind: 'when' })}
              />
              <ModelRow workflow={one} onOpen={() => onMode({ kind: 'model' })} />
            </div>
            <RecentRuns key={one.id} runs={runs} now_ms={now_ms} agents={agents} />
            {save.error !== null && (
              <p className="todo__error" role="alert">
                {save.error}
              </p>
            )}
          </div>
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

// Delete on the left; Run on the right, not while a run is open: its Stop is with its work, as
// in the chat. After a failure Investigate is the one to take, and Run a plain word.
function DetailFoot({ one, open, failed, save, ask }: FootProps) {
  return (
    <div className="sheet-foot">
      <Button kind="danger" disabled={save.busy} onClick={ask}>
        Delete
      </Button>
      <Button
        kind={failed ? 'action' : 'main'}
        disabled={save.busy || open !== null}
        onClick={() => save.run(() => workflow_play(one.id))}
      >
        Run
      </Button>
    </div>
  )
}

// That its last run failed, and when: why, in its own words, is its run's title under Recent
// runs, opened.
function Failure({ words }: { words: string }) {
  return (
    <div className="workflow-sheet__failure">
      <p className="workflow-sheet__failed">{words}</p>
    </div>
  )
}

type RunsProps = { runs: readonly Run[]; now_ms: number; agents: readonly AgentNow[] }

// The runs kept, newest first, each opening to its agent's work. One that is running is open
// from the start, or one started while the sheet is open, and else the newest where it failed:
// its work is what there is to see.
function RecentRuns({ runs, now_ms, agents }: RunsProps) {
  const running = run_open(runs)?.id ?? null
  const newest = runs[0]
  const failed = newest?.outcome?.outcome === 'failed' ? newest.id : null
  const [open_id, open_set] = useState<string | null>(running ?? failed)
  const seen = useRef(running)

  // A run started while the sheet is open opens as it starts.
  if (seen.current !== running) {
    seen.current = running

    if (running !== null) open_set(running)
  }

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
// and which agent ran it; and the caret that turns as it opens, in its place. How long it took
// is said once, by its steps.
function RunRow({ run, now_ms, open, onToggle }: RunProps) {
  const outcome = run.outcome
  const kind = outcome?.outcome ?? 'running'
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
          <span className="workflow-sheet__run-title">
            {run_title_agent(run) ? (
              <span className="chat-text">
                <span className="chat-text__paragraph">{run_title(run)}</span>
              </span>
            ) : (
              run_title(run)
            )}
          </span>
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
// what the agent is doing, its steps, and Stop. Once ended, its steps folded to a count over its
// answer, as the chat shows an answer: all of them from the board's chat where an agent there
// lets it be read, else those the computer kept. Nothing is said while the request is looked for.
function RunLog({ run }: { run: Run }) {
  const live = run.phase === 'started' && run.outcome === null
  const readable = use_linked_known(run.board) === true
  const asked = { board: run.board, id: run.request_id, by: 'request' as const, state: null }
  const loaded = use_board_item(live || readable ? asked : null)
  const item = loaded?.item ?? null
  // Opened while it runs and not yet read, the log is empty: its tray glides in as it lands.
  return (
    <Grow>
      <div className="workflow-sheet__log" aria-label="Work log" role="group">
        {live && item !== null && !item.reply && (
          <>
            <Work item={item} board={run.board} who={run.agent ?? null} />
            <Drafted item={item} />
          </>
        )}
        {live && item?.reply && <Answered item={item} ended_ms={Date.now()} />}
        {run.phase === 'starting' && run.outcome === null && (
          <p className="home__none" role="status">
            Starting a fresh agent for it.
          </p>
        )}
        {run.outcome !== null && <RunEnded run={run} item={item} />}
      </div>
    </Grow>
  )
}

// A run that ended: its steps, ticked only where it was done, and its answer, from its request
// where the board's chat has it, else what the computer kept.
function RunEnded({ run, item }: { run: Run; item: ChatItem | null }) {
  const outcome = run.outcome
  assert(outcome !== null, 'a run shown ended has its outcome')
  const told = item?.steps ?? []
  const steps = told.length >= outcome.steps.length ? told : outcome.steps
  const said = (item?.reply ?? outcome.output).trim()
  const done = outcome.outcome === 'done'
  // An answer that is only the run's title, full stop or not, is said once, as the title.
  const repeats = said === '' || [said, said.replace(/\.$/u, '')].includes(run_title(run))
  return (
    <div className="ask-sheet__answer">
      {steps.length === 0 ? (
        <p className="home__none">No steps were kept.</p>
      ) : (
        <WorkDone steps={steps} ended_ms={outcome.ended_at_ms} time_of={time_of} done={done} />
      )}
      {!repeats && <AnswerText text={said} />}
    </div>
  )
}
