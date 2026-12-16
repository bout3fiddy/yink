// Which agent runs a workflow, on the panel its sheet stands on: the board's agents, as they
// take any request, or a fresh agent of a model and thinking level chosen here, started for each
// run and gone after it. The choices are the board's own Start rows (chat_agents.tsx), Claude's
// and ChatGPT's, as this computer's programs offer them. A choice is saved as it is pressed.

import { useMemo, type ReactNode } from 'react'
import type { Thinkers } from '../shared/agent_models'
import type { Workflow, WorkflowThinking } from '../shared/workflows'
import { BottomSheet } from './bottom_sheet'
import { AgentRows, ModelChoices, level_name, use_thinkers } from './chat_agents'
import { agent_models } from './chat_delivery'
import { OpenRow } from './settings_parts'
import { use_write, workflow_thinking } from './workflows_data'

// Only these run a workflow's model: an agent of another kind is not offered.
const offered_agents = ['Claude', 'ChatGPT'] as const

const board_said = 'Board’s agent'
const board_choice = {
  id: 'board',
  name: board_said,
  about: 'The agents on its board take each run',
}

// The models this computer's agents offer, asked of the workflow's board, or nothing asked
// where there is no board to ask.
export function use_workflow_thinkers(board: string | null) {
  const models = useMemo(
    () => () => (board === null ? Promise.resolve(null) : agent_models(board)),
    [board],
  )
  return { models, thinkers: use_thinkers(models) }
}

// As the Model row says it: "Board’s agent", or the model and level as the chat names them,
// "Opus, Thinking High".
export function thinking_said(
  thinking: WorkflowThinking | null | undefined,
  thinkers: Record<string, Thinkers> | null,
): string {
  if (!thinking) return board_said

  const models = thinkers?.[thinking.agent]?.models ?? []
  const model = models.find((one) => one.id === thinking.model)?.name ?? thinking.model
  return thinking.effort === null ? model : `${model}, Thinking ${level_name(thinking.effort)}`
}

// The row on a workflow's sheet that says who runs it and opens the choice. The models are asked
// for only where one is chosen, to say its name.
export function ModelRow({ workflow, onOpen }: { workflow: Workflow; onOpen: () => void }) {
  const { thinkers } = use_workflow_thinkers(workflow.thinking ? workflow.board : null)
  return <OpenRow name="Model" value={thinking_said(workflow.thinking, thinkers)} onOpen={onOpen} />
}

type Sheet = {
  open: boolean
  lead: ReactNode
  line: null
  close: () => void
  pull: boolean
  away: () => void
}

type Props = { workflow: Workflow; sheet: Sheet; done: () => void }

export function ModelChoice({ workflow, sheet, done }: Props) {
  const { models, thinkers } = use_workflow_thinkers(workflow.board)
  const save = use_write()
  const names = offered_agents.filter((name) => thinkers?.[name] !== undefined)
  const chosen = (thinking: WorkflowThinking | null) =>
    save.run(() => workflow_thinking(workflow.id, thinking), done)
  return (
    <BottomSheet {...sheet} title="Model">
      <div className="workflow-model">
        <ModelChoices
          name={workflow.name}
          options={[board_choice]}
          thinking={false}
          chosen={workflow.thinking ? undefined : board_choice.id}
          choose={() => chosen(null)}
        />
        <h3 className="workflow-sheet__label">Or a fresh agent for each run</h3>
        {thinkers === null ? (
          <p className="home__none" role="status">
            Asking your Mac for its models.
          </p>
        ) : names.length === 0 ? (
          <p className="home__none">No Claude or ChatGPT is set up on this Mac.</p>
        ) : (
          <AgentRows
            names={names}
            verb="Use"
            kept={workflow.thinking ?? undefined}
            models={models}
            press={(name, model, effort) =>
              chosen({
                agent: name,
                model: model ?? thinkers[name]!.chosen,
                effort: effort ?? null,
              })
            }
          />
        )}
      </div>
      {save.error !== null && (
        <p className="todo__error" role="alert">
          {save.error}
        </p>
      )}
    </BottomSheet>
  )
}
