// The person's say over the board's agents, in the chat: start one where none is, end one, and
// answer what one asks before it acts. Each is a plain press in the chat; an end is confirmed
// first, since the agent stops and leaves. A device that is not paired with the Mac is told so
// where it pressed.

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { assert } from '../shared/assert'
import type { Effort, Thinker, Thinkers } from '../shared/agent_models'
import type { Question } from '../shared/whiteboard'
import { AgentDisc } from './agent_disc'
import { AgentSheet, end_said } from './agent_sheet'
import type { AgentGauges } from '../shared/agent_gauges'
import { agent_tint } from './agent_color'
import type { AgentActions, AgentOutcome } from './chat_state'
import { BottomSheet } from './bottom_sheet'
import { sheet_query } from './chat_sheet'
import { ConfirmDelete } from './confirm_delete'
import { icon_agent, icon_check_small, icon_fold, icon_go, icon_plus, icon_tick } from './icons'
import { Fold, Grow, open_into_view, use_turn } from './motion'
import { use_second } from './press_hold'
import { use_media } from './use_media'
import './chat_agents.css'
import { Button } from './button'

export const unpaired_text = 'Pair this device first: run yink pair on the computer.'
const refused_text = 'The computer did not do that. Try again.'

const outcome_text = (outcome: AgentOutcome | null) =>
  outcome === 'unpaired' ? unpaired_text : outcome === 'refused' ? refused_text : null

type StartProps = {
  startable: readonly string[]
  starting: string | null
  actions: AgentActions

  // An earlier chat whose agents have left, to carry on: by the id of the agent that began it,
  // and the name of the one last heard there. The offer stands where the field would be.
  carry?: { chat: string; left: string }
}

type StartFeedback =
  | { phase: 'choosing'; last: AgentOutcome | null }
  | { phase: 'sending' }
  | { phase: 'joining'; name: string }

// Where no agent is: the agents set up on the Mac, each to start with a press. While one
// starts, its place says so until it joins. In an earlier chat each is added to that chat.
export function AgentsStart({ startable, starting, actions, carry }: StartProps) {
  const [step, tell] = useState<StartFeedback>({ phase: 'choosing', last: null })
  const joining = starting ?? (step.phase === 'joining' ? step.name : null)
  assert(startable.length > 0 || joining !== null, 'a start offers an agent')
  // The offer turns to the agent joining in its place, rather than at once.
  const turned = use_turn(joining !== null)
  const press: Press = {
    busy: step.phase === 'sending',
    told: step.phase === 'choosing' ? outcome_text(step.last) : null,
    start: async (name, model, effort) => {
      tell({ phase: 'sending' })
      const last = await actions.start(name, carry?.chat, model, effort)
      tell(last === 'done' ? { phase: 'joining', name } : { phase: 'choosing', last })
    },
  }

  if (carry) {
    const bar = { left: carry.left, startable, joining, models: actions.models }
    return <CarryBar {...bar} {...press} />
  }

  if (joining !== null) {
    return (
      <div ref={turned} className="chat__start" role="status">
        <JoiningChip name={joining} />
        <p className="chat__start-note">Joining. It names itself as it does.</p>
      </div>
    )
  }

  // The same rows as the plus offers, each with its model, where the chat would be.
  return (
    <div ref={turned} className="chat__start">
      <p className="chat__empty-title">No agent here yet.</p>
      {actions.start_place && (
        <p className="chat__start-note">{start_line(actions.start_place)}</p>
      )}
      <div className="chat__start-offer">
        <AgentRows names={startable} verb="Start" models={actions.models} press={press.start} />
      </div>
      {press.told && <p className="chat__start-note">{press.told}</p>}
    </div>
  )
}

// A press that starts or adds an agent: whether one is on its way, how the last went, in words,
// and how to press, with the model chosen or the agent's own.
type Start = (name: string, model?: string, effort?: Effort) => void
type Press = { busy: boolean; told: string | null; start: Start }

type Models = AgentActions['models']

const JoiningChip = ({ name }: { name: string }) => (
  <span className="chat__agent chat__agent--joining" data-working="true">
    <AgentDisc name={name} agents={[name]} />
    {name}
  </span>
)

// What an added agent does first, said by the button that adds it.
const reads_first = 'It reads what is here first.'

type CarryProps = Press & {
  left: string
  startable: readonly string[]
  joining: string | null
  models: Models
}

// An earlier chat carried on, in the field's own place and at its height: one line, who has
// left, and the agent to add, so the thread above keeps its last words in sight. Where several
// could be added, one press offers them all in a sheet from the foot of the chat, as the plus
// offers agents to start.
function CarryBar({ left, startable, joining, models, busy, told, start }: CarryProps) {
  const [choosing, choosing_set] = useState(false)
  const turned = use_turn(joining !== null)
  const only = startable.length === 1 ? startable[0]! : null
  const add = (name: string, model?: string, effort?: Effort) => {
    choosing_set(false)
    start(name, model, effort)
  }

  return (
    <div className="chat__foot">
      <div className="chat__lane">
        <Fold open={told !== null}>
          <p className="chat__start-note">{told}</p>
        </Fold>
        {joining !== null ? (
          <div ref={turned} className="chat__carry" role="status">
            <JoiningChip name={joining} />
            <p className="chat__carry-line">Joining, having read this chat.</p>
          </div>
        ) : (
          <div ref={turned} className="chat__carry" role="group" aria-label="Carry this chat on">
            <p className="chat__carry-line">{left} has left this chat</p>
            <Button
              kind="action"
              className="chat__start-button"
              aria-description={reads_first}
              aria-expanded={only === null ? choosing : undefined}
              disabled={busy}
              onClick={() => (only === null ? choosing_set(!choosing) : add(only))}
            >
              {icon_agent}
              {only === null ? 'Add an agent' : `Add ${only}`}
            </Button>
          </div>
        )}
      </div>
      <BottomSheet
        name="agent-add"
        open={choosing && joining === null}
        title="Add an agent"
        line="It reads this chat first, then carries it on."
        close={() => choosing_set(false)}
      >
        <AgentRows
          names={startable}
          verb="Add"
          description={reads_first}
          models={models}
          press={add}
        />
      </BottomSheet>
    </div>
  )
}

type Ending = (name: string) => void

// Whether the list of chats is open, and how it is opened or put away.
export type ChatsToggle = { open: boolean; toggle: () => void }

// The one sheet of the head open, if any: End for an agent, the offer to start one, or the list
// of chats. The chat holds it, as the list turns the chat's whole body to it.
export type CrewSheet = { end: string } | 'start' | 'chats' | null

type CrewProps = {
  // Who is here, as the head shows it, given how to bring up End for one of them and how to
  // open the list of chats.
  children: (end: Ending | undefined, chats: ChatsToggle) => ReactNode
  sheet: CrewSheet
  sheet_set: (sheet: CrewSheet) => void
  agents: readonly string[]
  startable: readonly string[]
  starting: string | null

  // Without them the head offers no start and no end.
  actions: AgentActions | undefined

  // The list of chats, given how to put it away.
  chats?: (close: () => void) => ReactNode

  // How hard an agent thinks, to change on its sheet over End, where it can be changed.
  tuner?: (name: string) => ReactNode

  // How much an agent has left, where its board says: then its sheet shows it, with End small.
  gauges?: (name: string) => AgentGauges | null
}

// Beside the chat at the head: a plus that starts another agent set up on the Mac, in a chat of
// its own. Holding an agent brings up End for it, which asks first, as deleting a board does;
// touching the chat opens the list of chats. One sheet is open at a time. The offer opens as a
// fold under the plus, but on a phone held upright, where it rises from the foot of the chat;
// the list takes the chat's whole body, and rises into it.
export function AgentsCrew(props: CrewProps) {
  const { agents, startable, starting, actions, sheet: open, sheet_set: open_set } = props
  const [outcome, outcome_set] = useState<AgentOutcome | null>(null)
  const told = outcome_text(outcome)
  const show = (sheet: CrewSheet) => {
    open_set(sheet)
    outcome_set(null)
  }
  const done = async (sent: Promise<AgentOutcome>) => {
    const outcome = await sent
    outcome_set(outcome)

    if (outcome === 'done') open_set(null)
  }
  const ending = typeof open === 'object' && open !== null ? open.end : null
  const end = actions === undefined ? undefined : (name: string) => show({ end: name })
  const chats = { open: open === 'chats', toggle: () => show(open === 'chats' ? null : 'chats') }

  return (
    <>
      <div className="chat__head-row">
        <div className="chat__head-who">{props.children(end, chats)}</div>
        <div className="chat__crew">
          {starting !== null && (
            <span className="chat__agent chat__agent--joining" data-working="true" role="status">
              <AgentDisc name={starting} agents={[...agents, starting]} />
              {starting}
            </span>
          )}
          {actions && startable.length > 0 && starting === null && (
            <CrewButton
              label="Start an agent"
              open={open === 'start'}
              press={() => show(open === 'start' ? null : 'start')}
            >
              {icon_plus}
            </CrewButton>
          )}
        </div>
      </div>
      {actions && ending !== null && (
        <AgentEnding
          agent={ending}
          agents={agents}
          gauges={props.gauges?.(ending) ?? null}
          tuner={props.tuner?.(ending)}
          keep={() => show(null)}
          end={() => {
            show(null)
            void actions.end(ending).then(outcome_set)
          }}
        />
      )}
      {actions && (
        <StartOffer
          open={open === 'start'}
          startable={startable}
          told={open === 'start' ? told : null}
          models={actions.models}
          place={actions.start_place}
          cancel={() => show(null)}
          start={(name, model, effort) => done(actions.start(name, undefined, model, effort))}
        />
      )}
      {open === 'chats' && props.chats?.(() => show(null))}
      {told && open !== 'start' && <p className="chat__start-note">{told}</p>}
    </>
  )
}

// What an agent's name does beside a tap: held, right-clicked, or given Shift+F10 from the
// keyboard, it brings up End. Without `end` it is a name like any other.
export function use_end_hold(name: string, end: Ending | undefined) {
  return use_second(`Hold to end ${name}`, end && (() => end(name)))
}

type CrewButtonProps = { label: string; open: boolean; press: () => void; children: ReactNode }

function CrewButton({ label, open, press, children }: CrewButtonProps) {
  return (
    <Button
      kind="disc"
      className="chat__crew-button"
      aria-label={label}
      aria-expanded={open}
      onClick={press}
    >
      {children}
    </Button>
  )
}

const start_title = 'Start an agent'
// Beside another board's chat, the agent starts on the board on screen, which is named.
const start_line = (place: string | undefined) =>
  place === undefined ? 'Each agent gets a new chat.' : `Starts on ${place}, in a new chat.`

type OfferProps = {
  open: boolean
  startable: readonly string[]

  // How the last Start pressed here went, in words, or nothing to say.
  told: string | null
  models: Models
  place?: string
  cancel: () => void
  start: Start
}

// Each agent set up on the Mac, to start in a chat of its own. On a phone held upright the offer
// rises from the foot of the chat as wide as the screen, and the plus stays a plus; elsewhere it
// is a card under the plus, which turns to a cross that puts it away. Escape puts either away.
function StartOffer({ open, startable, told, models, place, cancel, start }: OfferProps) {
  const phone = use_media(sheet_query)
  const offer = (
    <>
      <AgentRows names={startable} verb="Start" models={models} press={start} />
      {told && <p className="chat__start-note">{told}</p>}
    </>
  )

  if (phone) {
    return (
      <BottomSheet
        name="agent-start"
        open={open}
        title={start_title}
        line={start_line(place)}
        close={cancel}
      >
        {offer}
      </BottomSheet>
    )
  }

  return (
    <Fold open={open}>
      <div
        className="chat__sheet chat__start-sheet"
        role="group"
        aria-label={start_title}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return

          // The offer is put away, and only it: the chat stays open.
          event.stopPropagation()
          cancel()
        }}
      >
        <p className="chat__sheet-title">{start_title}</p>
        <p>{start_line(place)}</p>
        {offer}
      </div>
    </Fold>
  )
}

export type ExcludedModel = {
  readonly agent: string
  readonly model: string
  readonly why: string
}

type RowsProps = {
  names: readonly string[]

  // Use is a choice kept, a workflow's: each press of a model or level saves it at once, and
  // only the model in use is ticked; no row ends in a press of its own.
  verb: 'Start' | 'Add' | 'Use'

  // The model and level chosen before, ticked as the rows open: a workflow's own.
  kept?: Kept

  // One model that cannot be chosen here (e.g. already chosen as the workflow's primary model).
  exclude?: ExcludedModel

  // What a press does beyond its name, for a reader to hear.
  description?: string
  models: Models
  press: Start
}

// The models each agent may work with, as the board last said: the same for every board, as
// the agents are the computer's. Kept while the page is open, so a sheet opens with them.
let thinkers_seen: Record<string, Thinkers> | null = null

export function use_thinkers(models: Models): Record<string, Thinkers> | null {
  const [thinkers, thinkers_set] = useState(thinkers_seen)
  useEffect(() => {
    let gone = false
    void models().then((said) => {
      if (said === null) return

      thinkers_seen = said

      if (!gone) thinkers_set(said)
    })
    return () => {
      gone = true
    }
  }, [models])
  return thinkers
}

// Each agent set up on the computer in a row of its own: its mark, its name, the model it works
// with, and one press at the end of the row, in reach of the thumb. The model is a button: its
// program's few models open under the row, each with what its program says it is for, and the
// one tapped is ticked and taken by the press. Before the board has said, the row says where
// the agent runs. One row's models are open at a time.
export function AgentRows({ names, verb, kept, exclude, description, models, press }: RowsProps) {
  const thinkers = use_thinkers(models)
  const [open, open_set] = useState<string | null>(null)
  return (
    <ul className="chat__start-places">
      {names.map((name) => (
        <AgentRow
          key={name}
          name={name}
          verb={verb}
          kept={kept?.agent === name ? kept : undefined}
          exclude={exclude?.agent === name ? exclude : undefined}
          description={description}
          offered={thinkers?.[name]}
          open={open === name}
          toggle={(opening) => open_set(opening ? name : null)}
          press={press}
        />
      ))}
    </ul>
  )
}

type RowProps = Omit<RowsProps, 'names' | 'models'> & {
  name: string
  offered: Thinkers | undefined
  open: boolean
  toggle: (opening: boolean) => void
}

const thinking_levels = {
  default: ['Auto', 'Use the model’s usual level'],
  none: ['None', 'Skip extra reasoning'],
  minimal: ['Minimal', 'Very little time to reason'],
  low: ['Low', 'Faster replies'],
  medium: ['Medium', 'Balance speed and depth'],
  high: ['High', 'More time to reason'],
  xhigh: ['Extra high', 'For harder problems'],
  max: ['Max', 'The most time to reason'],
  ultra: ['Ultra', 'Delegate parts of complex work'],
  persistent: ['Persistent', 'Keep working on long tasks'],
} satisfies Record<Effort | 'default', [string, string]>

// A level as the chat names it.
export const level_name = (level: Effort): string => thinking_levels[level][0]

function level_choice(id: Effort | 'default') {
  const [name, about] = thinking_levels[id]
  return { id, name, about }
}

function level_choices(levels: readonly Effort[], required?: boolean) {
  const choices = levels.map(level_choice)
  return required ? choices : [level_choice('default'), ...choices]
}

// A list opened at the foot of a sheet is kept in sight as it unfolds, and as it turns from the
// models to the levels.
function use_reveal(showing: boolean, show_levels: boolean) {
  const place = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (showing && place.current !== null) open_into_view(place.current)
  }, [showing, show_levels])

  return place
}

type PicksProps = {
  chosen: Thinker | undefined
  level: Effort | 'default'
  open: 'model' | 'thinking' | null
  change: (thinking: boolean) => void
}

function ModelPicks({ chosen, level, open, change }: PicksProps) {
  return (
    <span className="chat__start-picks">
      <Button
        kind="quiet"
        className="chat__start-model"
        aria-label={`Model: ${chosen?.name ?? 'Choose model'}`}
        aria-expanded={open === 'model'}
        onClick={() => change(false)}
      >
        <span>{chosen?.name ?? 'Choose model'}</span>
        {icon_fold}
      </Button>
      {chosen?.efforts && (
        <Button
          kind="quiet"
          className="chat__start-model"
          aria-label={`Thinking: ${thinking_levels[level][0]}`}
          aria-expanded={open === 'thinking'}
          onClick={() => change(true)}
        >
          <span>
            <span className="chat__start-thinking">Thinking</span> {thinking_levels[level][0]}
          </span>
          {icon_fold}
        </Button>
      )}
    </span>
  )
}

// Resolve against the latest offer. A chosen level, including Auto, takes precedence over
// Medium. If the person chose a level that disappeared, ask them to pick again.
function resolve_pick(
  offered: Thinkers | undefined,
  ticked: Thinker | null,
  picked: Effort | 'default' | null,
  excluded_model?: string,
) {
  const wanted = ticked?.id ?? offered?.chosen
  const fallback_model =
    excluded_model !== undefined && wanted === excluded_model
      ? offered?.models.find((one) => one.id !== excluded_model)
      : undefined
  const chosen = fallback_model ?? offered?.models.find((one) => one.id === wanted)
  const levels = chosen?.efforts
  const fallback = chosen?.level_required && levels?.[0] ? levels[0] : 'default'
  const level = picked ?? (levels?.includes('medium') ? 'medium' : fallback)
  const effort = level === 'default' ? undefined : level
  const unavailable = !!offered && ((!chosen && !!ticked) || (effort && !levels?.includes(effort)))
  const model = effort || chosen?.id !== offered?.chosen ? chosen?.id : undefined
  return { chosen, levels, level, effort, unavailable, model }
}

type Kept = { agent: string; model: string; effort: Effort | null }

// What a press in the open list ticks: a level keeps the model ticked; a model keeps the level
// picked only when it is the same model, still offered.
function choice_next(
  offered: Thinkers | undefined,
  pick: ReturnType<typeof resolve_pick>,
  levels_shown: boolean,
  picked: Effort | 'default' | null,
  id: string,
): { picked: Effort | 'default' | null; ticked: Thinker | null } {
  if (levels_shown) {
    const level = pick.levels?.find((one) => one === id) ?? 'default'
    return { picked: level, ticked: pick.chosen ?? null }
  }

  const ticked = offered?.models.find((one) => one.id === id) ?? null
  const same = id === pick.chosen?.id && !pick.unavailable
  return { picked: same ? picked : null, ticked }
}

// What a row ticks first: the model and level kept, or the agent's own.
const kept_tick = (kept: Kept | undefined): Thinker | null =>
  kept ? { id: kept.model, name: kept.model, about: '' } : null

function AgentRowHead({ name, chosen }: { name: string; chosen: boolean }) {
  return (
    <span className="chat__start-head">
      <span className="chat__start-name">{name}</span>
      {chosen && (
        <span className="chat__start-chosen" aria-label="Chosen">
          {icon_check_small}
        </span>
      )}
    </span>
  )
}

function AgentRow(props: RowProps) {
  const { name, verb, kept, exclude, description, offered, open, toggle, press } = props
  const [ticked, ticked_set] = useState<Thinker | null>(() => kept_tick(kept))
  const initial_picked: Effort | 'default' | null = kept ? (kept.effort ?? 'default') : null
  const [picked, picked_set] = useState(initial_picked)
  const [thinking, thinking_set] = useState(false)
  const pick = resolve_pick(offered, ticked, picked, exclude?.model)
  const { chosen, levels, level, effort, unavailable, model } = pick
  const showing = open && offered !== undefined
  const show_levels = thinking && levels !== undefined
  const saves = verb === 'Use'
  const ticks = !saves || kept !== undefined
  const change = (next: boolean) => {
    toggle(!showing || next !== show_levels)
    thinking_set(next)
  }
  const choose = (id: string) => {
    if (!show_levels && exclude?.model === id) return
    const next = choice_next(offered, pick, show_levels, picked, id)
    picked_set(next.picked)
    ticked_set(next.ticked)
    toggle(false)
    const kept_now = resolve_pick(offered, next.ticked, next.picked, exclude?.model)
    if (saves && !kept_now.unavailable) {
      press(name, kept_now.chosen && kept_now.model, kept_now.chosen && kept_now.effort)
    }
  }
  const place = use_reveal(showing, show_levels)
  const options = show_levels ? level_choices(levels, chosen?.level_required) : offered?.models
  const disabled_id = show_levels ? undefined : exclude?.model
  const disabled_why = show_levels ? undefined : exclude?.why
  return (
    <li className="chat__start-place" ref={place}>
      <div className="chat__start-row">
        <span className="chat__start-mark">{icon_agent}</span>
        <span className="chat__start-what">
          <AgentRowHead name={name} chosen={saves && kept !== undefined} />
          {offered ? (
            <ModelPicks
              chosen={chosen}
              level={level}
              open={showing ? (show_levels ? 'thinking' : 'model') : null}
              change={change}
            />
          ) : (
            <span className="chat__start-line">Uses the model set on this Mac</span>
          )}
        </span>
        <RowEnd
          {...{ name, verb, description }}
          disabled={!!unavailable}
          press={() => press(name, chosen && model, chosen && effort)}
        />
      </div>
      {unavailable && <ChoiceGone model={chosen ? null : ticked} />}
      <Fold open={showing}>
        <Grow>
          {options && (
            <ModelChoices
              {...{ name, options, disabled_id, disabled_why, choose }}
              thinking={show_levels}
              chosen={ticks ? (show_levels ? level : chosen?.id) : undefined}
            />
          )}
        </Grow>
      </Fold>
    </li>
  )
}

type RowEndProps = {
  name: string
  verb: RowsProps['verb']
  description?: string
  disabled: boolean
  press: () => void
}

// The press at a row's end that starts or adds the agent. A kept choice has none: a model or
// level pressed in a row is the choice, and its tick says which is in use.
function RowEnd({ name, verb, description, disabled, press }: RowEndProps) {
  if (verb === 'Use') return null

  return (
    <Button
      kind="send"
      className="chat__sheet-start"
      aria-label={`${verb} ${name}`}
      aria-description={description}
      disabled={disabled}
      onClick={press}
    >
      {icon_go}
    </Button>
  )
}

function ChoiceGone({ model }: { model: Thinker | null }) {
  return (
    <p className="chat__start-note" role="status">
      {model
        ? model.name + ' is unavailable. Choose another model.'
        : 'Choose a new thinking level or model.'}
    </p>
  )
}

type ChoicesProps = {
  name: string
  options: readonly Thinker[]
  thinking: boolean
  chosen: string | undefined
  disabled_id?: string
  disabled_why?: string
  choose: (id: string) => void
}

// The models an agent may work with, the chosen one ticked. Turned from the models to the
// levels, the levels rise in where the models were.
export function ModelChoices({
  name,
  options,
  thinking,
  chosen,
  disabled_id,
  disabled_why,
  choose,
}: ChoicesProps) {
  const label = name + (thinking ? "'s thinking" : "'s model")
  const turned = use_turn(thinking)
  return (
    <div ref={turned} className="chat__models" role="radiogroup" aria-label={label}>
      {options.map((one) => {
        const disabled = disabled_id !== undefined && one.id === disabled_id
        const about = disabled && disabled_why ? disabled_why : one.about
        return (
          <Button
            kind="row"
            key={one.id}
            role="radio"
            aria-checked={!disabled && one.id === chosen}
            disabled={disabled}
            className="chat__model"
            onClick={() => choose(one.id)}
          >
            <span className="chat__model-tick">
              <span className="chat__model-disc">{icon_tick}</span>
            </span>
            <span className="chat__model-what">
              <span className="chat__model-name">{one.name}</span>
              {about !== '' && <span className="chat__model-about">{about}</span>}
            </span>
          </Button>
        )
      })}
    </div>
  )
}

type EndProps = { agent: string; tuner?: ReactNode; keep: () => void; end: () => void }

type EndingProps = EndProps & { agents: readonly string[]; gauges: AgentGauges | null }

// Where the board says how much the agent has left, its own sheet comes first, and End there
// asks once; elsewhere the question to end it, with the tuner over it.
function AgentEnding({ agent, agents, gauges, tuner, keep, end }: EndingProps) {
  if (gauges === null) return <EndAsk agent={agent} tuner={tuner} keep={keep} end={end} />

  return (
    <AgentSheet agent={agent} agents={agents} gauges={gauges} tuner={tuner} done={keep} end={end} />
  )
}

// Ending is asked first, as deleting a board is: the agent stops and leaves, and only its words
// stay. Asked, the question is put away at once; if the computer did not end it, the chat says
// so under its head. Where its thinking can be changed, the tuner stands over the question.
function EndAsk({ agent, tuner, keep, end }: EndProps) {
  return (
    <ConfirmDelete
      above={tuner}
      title={`End ${agent}?`}
      said={end_said}
      action={`End ${agent}`}
      onCancel={keep}
      onConfirm={end}
    />
  )
}

type QuestionProps = {
  question: Question
  author: string
  agents: readonly string[]
  choose: (choice: number) => Promise<AgentOutcome>
}

// What an agent asks before it goes on: what it wants to do, where, and the choices. A command
// is set as code, coloured by its parts. Once chosen, the card says what was chosen.
export function QuestionCard({ question, author, agents, choose }: QuestionProps) {
  const [outcome, outcome_set] = useState<AgentOutcome | null>(null)
  const [chosen, chosen_set] = useState<number | null>(null)
  const settled = question.chosen ?? (outcome === 'done' ? chosen : null)

  return (
    <div
      className="chat__question"
      style={agent_tint(author, agents)}
      role="group"
      aria-label={`${author} ${question.text}`}
    >
      <p className="chat__question-text">
        <AgentDisc name={author} agents={agents} />
        <span>
          <b>{author}</b> {question.text}
        </span>
      </p>
      {question.detail !== undefined && (
        <pre className="chat__question-detail">
          <code>{question.shell ? shell_parts(question.detail) : question.detail}</code>
        </pre>
      )}
      {question.folder !== undefined && (
        <p className="chat__question-folder">in {question.folder}</p>
      )}
      {settled === null ? (
        <div className="chat__sheet-actions">
          {question.choices.map((choice, index) => (
            <Button
              key={choice}
              kind={index === question.choices.length - 1 ? 'main' : 'action'}
              className="chat__question-choice"
              disabled={chosen !== null && outcome === null}
              onClick={async () => {
                chosen_set(index)
                outcome_set(null)
                outcome_set(await choose(index))
              }}
            >
              {choice}
            </Button>
          ))}
        </div>
      ) : (
        <p className="chat__question-chosen">{chosen_word(question.choices[settled]!)}</p>
      )}
      {outcome_text(outcome) && <p className="chat__start-note">{outcome_text(outcome)}</p>}
    </div>
  )
}

const chosen_word = (choice: string) =>
  choice === 'Allow' ? 'Allowed' : choice === 'Deny' ? 'Denied' : choice

// A command in its parts: the program, its subcommands, its flags and its quoted words.
export function shell_parts(command: string) {
  const parts = command.match(/"[^"]*"?|'[^']*'?|\s+|[^\s"']+/gu) ?? []
  let first = true
  return parts.map((part, index) => {
    if (/^\s+$/u.test(part)) {
      if (part.includes('\n')) first = true

      return part
    }

    const kind = /^["']/u.test(part)
      ? 'string'
      : first
        ? 'program'
        : /^-/u.test(part)
          ? 'flag'
          : /^[&|;]+$/u.test(part)
            ? 'operator'
            : /:/u.test(part)
              ? 'name'
              : 'word'
    first = kind === 'operator'
    return (
      <span key={index} className={`chat__shell-${kind}`}>
        {part}
      </span>
    )
  })
}
