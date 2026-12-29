// Starting and ending agents from a board. The agents a person can start are the ones they set
// up on this Mac (agents.toml); Start runs `agent-host` for the board, which joins it like any
// agent from a terminal. End revokes an agent's membership: a hosted agent ends with it, and
// one from a terminal is let go. Both are for the person's own devices: the Mac, or a device
// paired with it (devices.ts).

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { type AgentGauges, gauges_valid } from '../shared/agent_gauges'
import { assert, AssertionError } from '../shared/assert'
import { board_default_id } from '../shared/board_session'
import { member_id_valid } from '../shared/board_member'
import {
  agents_config_path,
  agents_max,
  agents_read,
  type AgentConfig,
} from './agents_config'
import { ModelBook, type Listed } from './agent_models'
import { kept_read, kept_write, type Kept } from './agents_kept'
import {
  effort_valid,
  model_pattern,
  thinking_shown_valid,
  type Effort,
  type Thinkers,
  type ThinkingShown,
  type ThinkingWanted,
} from '../shared/agent_models'
import { request_id_pattern } from '../shared/whiteboard'
import {
  workflow_about_valid,
  type WorkflowAbout,
  type WorkflowThinking,
} from '../shared/workflows'
import { cli_entry, home_root } from '../cli/board_process'
import { grant_open, type Grant } from './grant'
import { worker_open } from './supervisor'
import type { Time } from '../shared/time'
import { body_grant, body_read, body_revoked, json_error } from './http_body'
import { json_no_store } from './http_sessions'
import type { BoardRegistry } from './board_registry'
import { device_code_ms, device_name_length_max, devices_max, type Devices } from './devices'
import { device_cookie_header, device_token } from './http_gate'
import { agent_header_claimed } from './http_todos'

export const starting_ms_max = 120_000

// Runs the host for one agent on one board, in a new chat or carrying on the one named, with
// the model given or its own, or for one workflow run alone (`take`, its request id); says when
// it has ended. A workflow's Edit or Investigate panel names the workflow it is `about`.
export type Launch = (
  session: string,
  agent: string,
  chat?: string,
  model?: string,
  effort?: Effort,
  asleep?: string,
  take?: string,
  about?: WorkflowAbout,
) => { ended: Promise<void>; take_key?: string }

// How the models an agent may work with are found, and how the one chosen is kept for its next
// start. A board under test asks no program and keeps nothing.
export type Models = {
  thinking?: () => boolean
  kept?: Kept
  ask: (agent: AgentConfig) => Promise<Listed | null>
  save: (agent: string, model: string) => boolean
  settings: (agent: AgentConfig) => string
}

const models_none: Models = { ask: async () => null, save: () => false, settings: () => '' }

// How long the page waits for an agent's program to say what it offers, the first time.
export const models_wait_ms = 8_000

type Starting = { agent: string; at_ms: number; before: readonly string[] }

// An agent the person started, as the board came to know it: who was there before, and the one
// that joined after who is not a workflow run's own agent, once that is sure.
type Started = { agent: string; before: readonly string[]; label: string | null }

type AgentsState = {
  devices: Devices
  launch: Launch
  agents: () => readonly AgentConfig[]
  starting: Map<string, Starting>
  started: Map<string, Started>
  models: ModelBook
  save: Models['save']

  // How each working agent thinks, as its host says, by board and member id; and the level the
  // person chose for it that it takes up with their next message.
  at_work: Map<string, Map<string, AtWork>>

  // How much each working agent has left, as its host last said, by board and member id.
  gauges: Map<string, Map<string, AgentGauges>>

  // Where both are kept, so a board that restarts still shows them.
  kept?: Kept
}

type AtWork = { agent: string; model?: string; effort?: Effort; wanted?: Wanted }
type Wanted = { effort: Effort; pick: ThinkingWanted }

let state: AgentsState | null = null

// The listeners of this computer serve the same devices. The forget routes end the
// admission synchronously after a successful registry write.
const grants = new Map<string, Grant>()

export function device_grant(id: string, time: Time): Grant {
  assert(/^[0-9a-f]{16}$/.test(id), 'only an admitted device has a grant')
  const prior = grants.get(id)
  if (prior?.live) return prior
  for (const known of grants.keys()) if (!state?.devices.kept(known)) devices_end(known)
  const grant = grant_open({ kind: 'device', id, time })
  if (!state?.devices.kept(id)) return grant.end(), grant
  grants.set(id, grant)
  assert(grants.size <= devices_max, 'a grant belongs to a paired device')
  return grant
}

export function devices_end(id?: string) {
  assert(id === undefined || /^[0-9a-f]{16}$/.test(id), 'forget one device or all of them')
  for (const grant of grants.values()) {
    if (id !== undefined && grant.id !== id) continue
    grants.delete(grant.id); grant.end()
    assert(grant.owned === 0, 'a forgotten device has given up its work')
  }
}

export function agents_serve(
  devices: Devices,
  launch: Launch = host_launch,
  agents: () => readonly AgentConfig[] = agents_configured,
  models: Models = models_none,
) {
  const elapsed_ms = () => devices.time.elapsed_ms()
  if (state?.devices !== devices) devices_end()
  const book = new ModelBook(models.ask, elapsed_ms, models.settings, models.thinking)
  const { at_work, gauges } = kept_read(models.kept)
  state = {
    devices, launch, agents, starting: new Map(), started: new Map(), models: book,
    save: models.save,
    at_work, gauges, kept: models.kept,
  }
  assert(state.starting.size === 0, 'a new board serves with no agent starting')
}

// What the page is told about starting agents on a board: whom it can start, and whom it is
// starting now, until that one joins, its host ends, or too long has passed.
export function agents_offer(registry: BoardRegistry, session: string) {
  if (state === null || session === board_default_id) return {}

  const agents = state.agents()
  const startable = agents.map((agent) => agent.name)
  assert(new Set(startable).size === startable.length, 'each agent set up has its own name')

  // What each offers is asked ahead, and kept fresh while pages look; a page asks for it when
  // it offers a start.
  for (const agent of agents) state.models.asked(agent)

  const starting = state.starting.get(session)
  const elapsed = state.devices.time.elapsed_ms()
  assert(starting === undefined || starting.at_ms <= elapsed, 'a start is in the past')
  const members = starting === undefined
    ? []
    : registry.members(session).filter((member) => !starting.before.includes(member.id))
  const runs = members.length === 0 || !registry.workflows_on()
    ? []
    : registry.workflows().read().runs.filter((run) => run.board === session && !run.outcome)
  const taken = new Set(runs.map((run) => run.agent))
  const joined = !runs.some((run) => run.phase === 'starting') &&
    members.some((member) => !taken.has(member.label))
  const phase = starting === undefined ? 'ready'
    : joined ? 'joined'
    : elapsed - starting.at_ms > starting_ms_max ? 'expired'
    : 'reserved'

  if (phase === 'joined' || phase === 'expired') state.starting.delete(session)

  const still = phase === 'reserved' ? starting : undefined
  assert(still === undefined || state.starting.has(session), 'what is starting is still kept')
  return {
    ...(startable.length > 0 && { startable }),
    ...(still && { starting: still.agent }),
  }
}

const labels = (registry: BoardRegistry, session: string) =>
  registry.members(session).map((member) => member.label)

// The agent the person last started on this board, by its name there, once the board knows it
// for sure: one that joined after the start and is no workflow run's agent, decided only while
// no run of the board waits for its own agent to take it (that one may be joining).
export function agent_started(registry: BoardRegistry, session: string): { started?: string } {
  const started = state?.started.get(session)

  if (started === undefined) return {}

  if (started.label !== null) return { started: started.label }

  const label = agent_joined(registry, session, started.before)

  if (label === null) return {}

  started.label = label
  return { started: label }
}

// The agent that joined a board after those named `before`, and is no workflow run's; null while
// there is none, or it cannot be told.
export function agent_joined(
  registry: BoardRegistry,
  session: string,
  before: readonly string[],
): string | null {
  // Runs still open: an ended run's agent has gone, and its name may be given again.
  const runs = registry.workflows_on()
    ? registry.workflows().read().runs.filter((run) => run.board === session && !run.outcome)
    : []

  assert(runs.every((run) => run.board === session), 'the runs of this board')
  if (runs.some((run) => run.phase === 'starting')) return null

  const taken = new Set(runs.map((run) => run.agent))
  const label = registry
    .members(session)
    .map((member) => member.label)
    .find((one) => !before.includes(one) && !taken.has(one))
  assert(label === undefined || !before.includes(label), 'the one started came after')
  return label ?? null
}

// What an agent offered to start another at. It wrote it before the press, and the programs may
// offer other models by now: a level goes first, then the model, then the agent named.
export type StartWish = {
  readonly agent?: string
  readonly model?: string
  readonly effort?: Effort
}
export type StartPick = {
  readonly agent: string
  readonly model?: string
  readonly effort?: Effort
}

export async function start_wished(wish: StartWish, grant?: Grant): Promise<StartPick | null> {
  if (state === null) return null

  const agents = state.agents()
  const agent = agents.find((one) => one.name === wish.agent) ?? agents[0]
  assert(agents.length <= agents_max, 'the agents set up are few')
  assert(agent !== undefined || agents.length === 0, 'any agent will do where the one named is not')

  if (agent === undefined) return null
  if (wish.model === undefined) return { agent: agent.name }

  await offers_asked([agent], grant)
  assert(wish.model.length > 0, 'a model wished for is named')

  for (const effort of [wish.effort, undefined]) {
    const pick = start_pick(agent, wish.model, effort)
    if (typeof pick !== 'string') return { agent: agent.name, ...pick }
  }

  return { agent: agent.name }
}

function start_agent(
  registry: BoardRegistry,
  session: string,
  pick: StartPick,
): AgentConfig | null {
  assert(session.length > 0, 'a start names its board')
  assert(pick.agent.length > 0, 'a start names its agent')
  const agent = state?.agents().find((one) => one.name === pick.agent)

  if (state === null || agent === undefined || session === board_default_id) return null
  if (registry.find(session) === null) return null
  if (agents_offer(registry, session).starting !== undefined) return null
  return agent
}

export function start_can(registry: BoardRegistry, session: string, pick: StartPick): boolean {
  assert(pick.agent.length > 0, 'a start names its agent')
  return start_agent(registry, session, pick) !== null
}

// Starts an agent as Start does, for a press on an offer (starts.ts). Null where one is starting
// on that board already, or none can be.
export function start_offered(
  registry: BoardRegistry,
  session: string,
  pick: StartPick,
): { readonly ended: Promise<void> } | null {
  const agent = start_agent(registry, session, pick)

  if (agent === null) return null

  assert(state !== null, 'agents are served')
  const starting = start_reserved(registry, session, agent)

  if (starting instanceof Response) return null

  const { ended } = state.launch(session, agent.name, undefined, pick.model, pick.effort)
  void ended.then(() => {
    if (state?.starting.get(session) === starting) state.starting.delete(session)
  })
  assert(state.started.get(session)?.agent === agent.name, 'the board knows who it starts')
  assert(state.starting.get(session) === starting, 'and starts no other meanwhile')
  return { ended }
}

// The person, at a page on the Mac itself: no agent of theirs, and no guest.
export function person_here(request: Request, local: boolean, key: string): boolean {
  assert(typeof local === 'boolean', 'a request is from the Mac or not')
  assert(key.length > 0, 'the Mac has a key')
  const grant = body_grant(request)
  return local && grant?.live !== false && grant?.kind !== 'agent' &&
    grant?.kind !== 'guest' && !agent_header_claimed(request, key)
}

export function agents_power(
  request: Request,
  local: boolean,
  key: string,
  relay = false,
): boolean {
  assert(typeof local === 'boolean', 'a request is from the Mac or not')
  const grant = body_grant(request)
  const paired = grant?.kind === 'device'
    ? grant.live
    : device_token(request, relay, device_paired) !== null
  const own = person_here(request, local, key)
  if (!own && !paired) {
    console.error(`pairing: ${device_named(request)}, not paired, asked for an agent`)
  }
  return own || paired
}

// The kind of device and browser a request came from, for the log: no more than that.
export function device_named(request: Request): string {
  const agent = request.headers.get('user-agent') ?? ''
  const device = ['iPhone', 'iPad', 'Android', 'Macintosh'].find((d) => agent.includes(d))
  const browser = agent.includes('CriOS') ? 'Chrome' : agent.includes('Safari') ? 'Safari' : 'icon'
  const named = `${device ?? 'a device'} ${browser}`
  // A log line names a device by a few words of ours, never by anything it sent.
  assert(/^[A-Za-z ]+$/.test(named), 'a device is named in plain words')
  assert(named.length < 40, 'a device is named briefly')
  return named
}

// What a device is first called in the list of paired devices: a guess from what its browser
// says it is, in a word of ours. An iPad often says it is a Mac; it can name itself after.
export function device_kind(request: Request): string {
  const agent = request.headers.get('user-agent') ?? ''
  const kinds = ['iPhone', 'iPad', 'Android', 'Macintosh', 'Windows', 'Linux']
  const kind = kinds.find((known) => agent.includes(known)) ?? 'Device'
  const named = kind === 'Macintosh' ? 'Mac' : kind
  assert(/^[A-Za-z]+$/.test(named), 'a device is named by a word of ours, never by what it sent')
  assert(named.length <= device_name_length_max, 'a guessed name is short')
  return named
}

// The id of the device whose token a live connection came in with: by it the connection is
// closed when that device is forgotten. The gate has let the request in, so a token is known.
export function device_socket_id(token: string | null): string | null {
  const id = state?.devices.id_of(token) ?? null
  assert(id === null || token !== null, 'only a token shown has an id')
  assert(id === null || /^[0-9a-f]{16}$/.test(id), 'an id is 64 bits of hex')
  return id
}

// The devices kept for the routes that list and remove them (http_devices.ts).
export function devices_serving(): Devices | null {
  return state?.devices ?? null
}

type StartRequest = {
  agent?: unknown
  chat?: unknown
  model?: unknown
  effort?: unknown
  about?: unknown
}

// The model and level an agent is started at, as Start asks it and a workflow's run alike: the
// agent's own or one its program offers, and a level that model offers, as its program takes it
// (agy takes a Gemini level as the variant's own model). No model is the agent's own.
export function start_pick(
  agent: AgentConfig,
  model: unknown,
  effort: unknown,
): { model?: string; effort?: Effort } | 'unknown_model' | 'unknown_effort' {
  assert(state !== null, 'agents are started by a board serving them')
  const named = typeof model === 'string' && model_pattern.test(model)

  if (model !== undefined && !(named && state.models.allows(agent, model))) return 'unknown_model'

  if (effort === undefined) return named ? { model: model as string } : {}

  const pick =
    named && effort_valid(effort) && state.models.resolve_effort(agent, model as string, effort)

  if (!pick) return 'unknown_effort'

  assert(model_pattern.test(pick.model), 'a level travels with a model')
  return pick.effort === undefined ? { model: pick.model } : pick
}

// What a workflow's panel says its agent is for, or the refusal.
function about_checked(about: unknown): WorkflowAbout | null | Response {
  if (about === undefined) return null

  if (workflow_about_valid(about)) return about

  return json_error(400, 'invalid_about', 'Name the workflow, and the run, by their ids.')
}

async function start_model_ready(
  request: Request,
  registry: BoardRegistry,
  session: string,
  local: boolean,
  key: string,
  agent: AgentConfig,
  model: unknown,
  effort: unknown,
): Promise<Response | null> {
  if (!(typeof model === 'string' && model_pattern.test(model) &&
    (model !== agent.model || effort_valid(effort)))) return null

  await offers_asked([agent], body_grant(request))
  const denied = body_revoked(request)
  if (denied) return denied
  if (state === null || session === board_default_id || registry.find(session) === null) {
    return json_error(404, 'unavailable', 'Agents cannot be started on this board.')
  }
  assert(state !== null, 'agents are served')
  if (!agents_power(request, local, key)) return unpaired()
  return null
}

function start_reserved(registry: BoardRegistry, session: string, agent: AgentConfig) {
  if (agents_offer(registry, session).starting !== undefined) {
    return json_error(409, 'starting', 'An agent is starting here already.')
  }

  assert(state !== null, 'agents are served')
  assert(registry.find(session) !== null, 'an agent starts on a listed board')
  const starting = {
    agent: agent.name,
    at_ms: state.devices.time.elapsed_ms(),
    before: registry.members(session).map((member) => member.id),
  }
  state.starting.set(session, starting)
  state.started.set(session, { agent: agent.name, before: labels(registry, session), label: null })
  assert(agents_offer(registry, session).starting === agent.name, 'the board says it is starting')
  return starting
}

export async function agent_start_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  local: boolean,
  key: string,
) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  if (state === null || session === board_default_id || registry.find(session) === null) {
    return json_error(404, 'unavailable', 'Agents cannot be started on this board.')
  }

  if (!agents_power(request, local, key)) return unpaired()

  const { agent: name, chat, model, effort, about: asked } = (body.value ?? {}) as StartRequest
  const agent = state.agents().find((known) => known.name === name)
  assert(agent === undefined || typeof name === 'string', 'an agent is started by its name')

  if (agent === undefined) return json_error(404, 'unknown_agent', 'No such agent here.')

  const refused = await start_model_ready(
    request, registry, session, local, key, agent, model, effort,
  )
  if (refused) return refused

  const pick = start_pick(agent, model, effort)

  if (pick === 'unknown_model') {
    return json_error(400, 'unknown_model', 'That model is not one this agent offers.')
  }

  if (pick === 'unknown_effort') {
    return json_error(400, 'unknown_effort', 'Choose a thinking level this model offers.')
  }

  // A chat carried on is named by the id of the agent that began it.
  if (chat !== undefined && !member_id_valid(chat)) {
    return json_error(400, 'invalid_chat', 'Name the chat by the id of the agent that began it.')
  }

  const about = about_checked(asked)

  if (about instanceof Response) return about

  const starting = start_reserved(registry, session, agent)
  if (starting instanceof Response) return starting

  // A level travels with a model name. Starting at Medium must not pin the program's own
  // choice in agents.toml when the person left the model alone.
  const current = agent.model ?? state.models.asked(agent).listed?.usual
  if (typeof model === 'string' && model !== current && !state.save(agent.name, model)) {
    console.error(`agents: ${agent.name}'s model is not kept in ${agents_config_path()}`)
  }

  const { ended } = state.launch(session, agent.name, chat, pick.model, pick.effort, undefined,
    undefined, about ?? undefined)
  void ended.then(() => {
    if (state?.starting.get(session) === starting) state.starting.delete(session)
  })
  return json_no_store({ status: 'success', code: 'starting', agent: agent.name })
}

// The models each agent may work with, as its program lists them, and the one it starts with.
// An agent whose program has not said within a few seconds is left out; the page asks again.
export async function agent_models_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  local: boolean,
  key: string,
) {
  if (state === null || session === board_default_id || registry.find(session) === null) {
    return json_error(404, 'unavailable', 'Agents cannot be started on this board.')
  }

  if (!agents_power(request, local, key)) return unpaired()

  const agents = state.agents()
  assert(agents.length <= agents_max, 'a few agents are set up')
  const offered = await offers_asked(agents, body_grant(request))
  const thinkers: Record<string, Thinkers> = {}

  for (const [index, agent] of agents.entries()) {
    const one = offered[index]

    if (one !== null && one !== undefined) thinkers[agent.name] = one
  }

  assert(Object.keys(thinkers).length <= agents.length, 'models are offered for agents set up')
  assert(
    Object.values(thinkers).every((one) => one.models.some((model) => model.id === one.chosen)),
    "each agent's model is among those offered",
  )
  return json_no_store({ status: 'success', code: 'models', thinkers })
}

export async function agent_end_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  key: string,
  local: boolean,
) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  if (!agents_power(request, local, key)) return unpaired()

  const label = (body.value as { agent?: unknown } | null)?.agent
  const member = registry.members(session).find((known) => known.label === label)
  assert(member === undefined || typeof label === 'string', 'an agent is ended by its name')

  if (member === undefined) return json_error(404, 'unknown_agent', 'No such agent on this board.')

  const revision = registry.membership_revision(key, session)
  const result = registry.change_members(key, session, null, member.id, revision)

  if (typeof result === 'string') {
    return json_error(409, result, 'The agent could not be ended now.')
  }

  assert(result.member === null, 'an end adds no one')
  assert(!registry.members(session).some((known) => known.id === member.id), 'an ended agent left')
  return json_no_store({ status: 'success', code: 'ended', agent: member.label })
}

// A code a device pairs with: for the Mac's own command line (`mac`: loopback, with its key), and
// for a device already paired, which shows it so the person can pair another. A paired device
// may do all the Mac's person may; a code is no more than it holds already. Loopback alone is
// not enough: any program on the Mac could ask, so one that is not a paired page shows the key.
export function device_code_route(request: Request, mac: boolean, relay: boolean) {
  if (state === null) return json_error(403, 'forbidden', 'Not authorized.')

  const device = device_token(request, relay, device_paired) !== null

  if (!mac && !device) return json_error(403, 'forbidden', 'Not authorized.')

  assert(mac || device, 'only the Mac itself or a paired device mints a code')
  const now_ms = state.devices.time.now_ms()
  const code = state.devices.code()
  assert(/^[0-9a-f]{32}$/.test(code), 'a pairing code is 128 bits of hex')
  console.error(`pairing: a code minted for ${mac ? 'this computer' : device_named(request)}`)
  return json_no_store({ code, until_ms: now_ms + device_code_ms })
}

// A device already paired, by the cookie its page opened with, is told its own token again;
// another trades a code for a new one. Either way it keeps the token in a cookie as well.
export async function device_pair_route(request: Request, secure: boolean, relay: boolean) {
  assert(request.method === 'POST', 'a device pairs by a POST')
  assert(!relay || secure, 'the handshake server is always https')
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const shown = device_token(request, relay, device_paired)

  if (shown !== null) return token_given(shown, secure)

  const code = (body.value as { code?: unknown } | null)?.code
  const token = device_pair_code(code, request)

  if (token === null) return json_error(403, 'pair_refused', 'That code is spent or too old.')

  return token_given(token, secure)
}

// A page paired before cookies keeps its token in its own storage: it trades it for the cookie
// that now opens the board.
export async function device_cookie_route(request: Request, secure: boolean, relay = false) {
  assert(request.method === 'POST', 'a cookie is asked for by a POST')
  assert(typeof secure === 'boolean', 'a cookie is secure or plain')
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const token = device_token(request, relay, device_paired)

  if (token === null) return unpaired()

  return token_given(token, secure)
}

// Every device is forgotten, for the Mac's own command line only (`yink unpair`).
export function device_forget_route(local: boolean, authorized: boolean) {
  if (state === null || !local || !authorized) {
    return json_error(403, 'forbidden', 'Not authorized.')
  }

  try {
    state.devices.forget_all()
  } catch (error) {
    if (!(error instanceof AssertionError) && state.devices.list(null).length === 0) devices_end()
    throw error
  }
  assert(!state.devices.paired(null), 'no device is paired once forgotten')
  devices_end()
  console.error('pairing: every device forgotten')
  return json_no_store({ status: 'success', code: 'forgotten' })
}

function token_given(token: string, secure: boolean): Response {
  assert(device_paired(token), 'a token given out is known')
  const response = json_no_store({ token })
  response.headers.append('set-cookie', device_cookie_header(token, secure))
  assert(response.headers.get('cache-control') === 'no-store', 'a token is never cached')
  return response
}

// Whether a token shown is a paired device's: asked of every request from elsewhere, so the
// device is noted as seen now.
export function device_paired(token: string | null): boolean {
  const paired = state !== null && state.devices.seen(token)
  assert(!paired || token !== null, 'only a token shown is paired')
  return paired
}

// A code traded for a token, or null when the code is spent, too old or no code at all.
export function device_pair_code(code: unknown, request: Request): string | null {
  const token = state?.devices.pair(code, device_kind(request)) ?? null
  assert(token === null || /^[0-9a-f]{64}$/.test(token), 'a token is 256 bits of hex')
  const told = token === null ? 'a code refused to' : 'paired'
  console.error(`pairing: ${told} ${device_named(request)}`)
  return token
}

// A fresh code for a QR the Mac's own stage shows.
export function device_code_mint(): string | null {
  const code = state?.devices.code() ?? null
  assert(code === null || /^[0-9a-f]{32}$/.test(code), 'a code is 128 bits of hex')
  return code
}

export const unpaired = () => {
  const words = 'Pair this device with the computer first: run yink pair there.'
  return json_error(403, 'unpaired', words)
}

// The model and level a workflow names, as Start offers them now: an agent set up here (the
// first that offers the model when none is named), a model its program lists, and a level that
// model offers. Null when not offered; unavailable on a board that starts none.
export async function workflow_thinking_offered(
  name: string | null,
  model: string,
  effort: Effort | null,
  grant?: Grant,
): Promise<WorkflowThinking | null | 'unavailable'> {
  assert(effort === null || effort_valid(effort), 'a level asked is a level')

  if (state === null) return 'unavailable'

  const agents = state.agents().filter((one) => name === null || one.name === name)
  assert(agents.length <= agents_max, 'the agents set up are few')

  if (agents.length === 0 || !model_pattern.test(model)) return null

  await offers_asked(agents, grant)
  if (grant?.signal.aborted) return null
  const asked = effort ?? undefined
  const agent = agents.find((one) => typeof start_pick(one, model, asked) !== 'string')

  if (agent === undefined) return null

  assert(state.models.allows(agent, model), 'the agent named offers the model')
  return { agent: agent.name, model, effort }
}

// What each agent's program offers, asked of it, as much as each says within a few seconds: null
// for one that has not said by then. Start, a workflow's model and a run's launch all ask here.
async function offers_asked(agents: readonly AgentConfig[], grant?: Grant) {
  assert(state !== null, 'models are asked of a board serving agents')
  assert(agents.length <= agents_max, 'the agents set up are few')
  const time = grant?.time ?? state.devices.time
  const { promise, resolve } = Promise.withResolvers<null>()
  const timer = time.timeout_set(() => resolve(null), models_wait_ms)
  const release = grant?.own(() => resolve(null))
  const offered = await Promise.all(
    agents.map((agent) => Promise.race([state!.models.offered(agent), promise])),
  ).finally(() => { release?.(); time.timeout_clear(timer) })
  assert(offered.length === agents.length, 'each agent asked has its answer or none')
  return offered
}

// The agent that runs a workflow which names none: the first Start offers, as agents.toml lists
// them (Claude, then ChatGPT, then Antigravity, as install writes it). Null when none is set up.
function agent_default_config(): AgentConfig | null {
  if (state === null) return null

  const agents = state.agents()
  assert(agents.length <= agents_max, 'the agents set up are few')
  const found = agents[0] ?? null
  assert(found === null || agents.includes(found), 'the default is one set up here')
  return found
}

export const workflow_agent_default = (): string | null => agent_default_config()?.name ?? null

export const workflow_no_agent = 'No agent is set up on this computer.'

// A new workflow's model, or an older one's that has none: the default agent at the model its
// program starts with, at its usual level. Null where no agent offers one.
export async function workflow_thinking_default(grant?: Grant): Promise<WorkflowThinking | null> {
  const agent = agent_default_config()

  if (state === null || agent === null) return null

  const [offer = null] = await offers_asked([agent], grant)

  if (offer === null || !model_pattern.test(offer.chosen)) return null

  assert(offer.models.some((model) => model.id === offer.chosen), 'the chosen one is offered')
  return { agent: agent.name, model: offer.chosen, effort: null }
}

export function workflow_agent_warm(thinking: WorkflowThinking | null): void | Promise<void> {
  if (thinking === null) return

  assert(model_pattern.test(thinking.model), 'a run names its model')
  if (state === null) return

  const name = thinking.agent ?? agent_default_config()?.name
  const agent = state.agents().find((known) => known.name === name)

  if (agent === undefined || state.models.asked(agent).listed !== null) return

  return offers_asked([agent]).then(() => {})
}

// An agent started for one workflow run, as Start starts one, at the run's model and level, or
// the default agent at its own where the workflow names none, to take that run alone
// (workflow_store.ts). Says why not when there is no such agent or its model or level is no
// longer offered.
export function workflow_agent_launch(
  session: string,
  thinking: WorkflowThinking | null,
  request_id: string,
): string | { readonly said: string; readonly ended: Promise<void> } {
  assert(request_id_pattern.test(request_id), 'an agent is started for a run by its request')
  assert(thinking === null || model_pattern.test(thinking.model), 'a run names its model')

  if (state === null) return 'Agents cannot be started on this board.'

  const name = thinking?.agent ?? agent_default_config()?.name
  const agent = state.agents().find((known) => known.name === name)

  if (name === undefined) return workflow_no_agent

  if (agent === undefined) return `${name} is not set up on this computer.`

  const effort = thinking?.effort ?? undefined
  const pick = thinking === null ? {} : start_pick(agent, thinking.model, effort)

  if (typeof pick === 'string') return 'That model or level is no longer offered here.'

  if (session === board_default_id) return 'Agents cannot be started on this board.'

  const launched = state.launch(
    session, agent.name, undefined, pick.model, pick.effort, undefined, request_id,
  )
  const key = launched.take_key
  const said = key === undefined
    ? pick.model === undefined ? 'launched' : `launched:${pick.model}`
    : `launched:${pick.model ?? ''}:${key}`
  return { said, ended: launched.ended }
}

// An agent asleep (agents_asleep.ts) is woken by a host started on its record, which carries
// its model, thinking level and session.
export function agent_wake(session: string, agent: string, file: string) {
  assert(state !== null, 'agents are woken by a board serving them')
  assert(path.isAbsolute(file) && file.endsWith('.sleep'), 'one is woken from its whole record')
  state.launch(session, agent, undefined, undefined, undefined, file)
}

// The host runs on its own, apart from the board: a board restarted leaves its agents running.
function host_launch(
  session: string,
  agent: string,
  chat?: string,
  model?: string,
  effort?: Effort,
  asleep?: string,
  take?: string,
  about?: WorkflowAbout,
) {
  assert(/^[0-9a-f]{16}$/.test(session), 'a host runs for one listed board')
  assert(about === undefined || workflow_about_valid(about), 'a workflow and run by their ids')
  assert(about === undefined || asleep === undefined, 'a record says what it is for')
  assert(take === undefined || request_id_pattern.test(take), 'a run taken is named by its id')
  assert(agent.length > 0 && !agent.startsWith('-'), 'an agent name is no option')
  assert(chat === undefined || member_id_valid(chat), 'a chat carried on is named')
  assert(model === undefined || model_pattern.test(model), 'a model is named, never an option')
  assert(effort === undefined || effort_valid(effort), 'a level is never an option')
  assert(effort === undefined || model !== undefined, 'an override follows its model')
  const carried = chat === undefined ? [] : ['--chat', chat]
  const thinking = model === undefined ? [] : ['--model', model]
  if (effort !== undefined) thinking.push('--effort', effort)
  assert(asleep === undefined || (chat === undefined && model === undefined), 'a record says all')
  const take_key = take === undefined ? undefined : crypto.randomBytes(32).toString('hex')
  const woken = asleep === undefined ? [] : ['--adopt', asleep]
  if (take !== undefined) woken.push('--take', take, '--take-key', take_key!)
  const purpose = about === undefined ? [] : ['--workflow', about.workflow]
  if (about?.run !== undefined) purpose.push('--run', about.run)
  const argv = [
    ...[cli_entry, 'agent-host', '--session', session, '--agent', agent],
    ...[...carried, ...thinking, ...woken, ...purpose],
  ]
  assert(state !== null, 'a host is launched by a board serving agents')
  const owner = grant_open({
    kind: 'worker',
    id: `launch:${agent}`,
    board: session,
    time: state.devices.time,
  })
  const done = Promise.withResolvers<void>()
  worker_open(owner, 'agent', starting_ms_max, (run) => {
    const child = spawn(process.execPath, argv, {
      cwd: home_root,
      detached: true,
      stdio: 'ignore',
      env: process.env,
    })
    child.unref()
    // Detached hosts supervise themselves and outlive a board restart.
    run.rest()
    const finish = () => {
      run.exited()
      owner.end()
      done.resolve()
    }
    child.once('exit', finish)
    child.once('error', finish)
    return () => {}
  })
  return { ended: done.promise, ...(take_key === undefined ? {} : { take_key }) }
}

// The agents file is read again only when it has changed.
let configured: { mtime_ms: number; agents: readonly AgentConfig[] } | null = null

function agents_configured(): readonly AgentConfig[] {
  const file = agents_config_path()
  const mtime_ms = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? -1

  if (configured?.mtime_ms === mtime_ms) return configured.agents

  const read = agents_read(file)
  configured = { mtime_ms, agents: Array.isArray(read) ? read : [] }
  assert(configured.agents.length <= agents_max, 'the agents set up are few')
  return configured.agents
}

// A working agent's host says how it thinks: when it joins or takes over, when it listens again
// after the board restarts, and when it has taken up a level the person chose.
export async function thinking_report_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  member: string,
) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  if (state === null) return json_error(404, 'unavailable', 'Not here.')

  const { agent: name, model, effort } = (body.value ?? {}) as Record<string, unknown>
  assert(state.agents().length <= agents_max, 'the agents set up are few')
  const agent = state.agents().find((known) => known.name === name)
  const named = model === undefined || (typeof model === 'string' && model_pattern.test(model))

  if (agent === undefined || !named || (effort !== undefined && !effort_valid(effort))) {
    return json_error(400, 'invalid', 'Say the agent, its model and its level.')
  }

  assert(registry.members(session).some((one) => one.id === member), 'a member reports')
  const board = state.at_work.get(session) ?? new Map<string, AtWork>()
  const was = board.get(member)
  // A level chosen is let go once the agent works at it, or when the offer of the model
  // reported is not known or does not include it: it goes with a level it offers, or none.
  const hold = was?.wanted
  const levels = hold === undefined
    ? null
    : state.models.levels(agent, typeof model === 'string' ? model : undefined)
  const kept = hold !== undefined && hold.effort !== effort_at(agent, model, effort) &&
    levels !== null && levels.efforts.includes(hold.effort) ? hold : undefined
  board.set(member, {
    agent: agent.name,
    ...(model !== undefined && { model: model as string }),
    ...(effort !== undefined && { effort: effort as Effort }),
    ...(kept && { wanted: kept }),
  })
  at_work_tidy(board, registry, session)
  state.at_work.set(session, board)
  kept_write(state.kept, state.at_work, state.gauges)
  assert(board.get(member)?.agent === agent.name, 'the report is kept')
  return json_no_store({ status: 'success', code: 'reported' })
}

// The level an agent works at: as it was started, else as its Gemini variant names it.
function effort_at(agent: AgentConfig, model: unknown, effort: unknown): Effort | undefined {
  assert(state !== null, 'agents are served')
  if (effort_valid(effort)) return effort
  const level = state.models.levels(agent, typeof model === 'string' ? model : undefined)?.level
  assert(level === undefined || effort_valid(level), 'a variant names a level')
  return level
}

// Only the board's members are kept: one that left is forgotten.
function at_work_tidy(board: Map<string, AtWork>, registry: BoardRegistry, session: string) {
  const ids = new Set(registry.members(session).map((member) => member.id))
  for (const id of board.keys()) if (!ids.has(id)) board.delete(id)
  assert(board.size <= ids.size, 'no more agents at work than members')
}

// The person chooses the level a working agent thinks at, from their next message on.
export async function thinking_want_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  local: boolean,
  key: string,
) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  if (state === null) return json_error(404, 'unavailable', 'Not here.')

  if (!agents_power(request, local, key)) return unpaired()

  const { member, effort } = (body.value ?? {}) as Record<string, unknown>
  const known = registry.members(session).some((one) => one.id === member)
  const work = known ? state.at_work.get(session)?.get(member as string) : undefined
  const agent = state.agents().find((known) => known.name === work?.agent)

  if (work === undefined || agent === undefined || !effort_valid(effort)) {
    return json_error(404, 'unknown_agent', 'That agent is not at work here.')
  }

  await offers_asked([agent], body_grant(request))
  const denied = body_revoked(request)
  if (denied) return denied
  if (state === null) return json_error(404, 'unavailable', 'Not here.')
  if (!agents_power(request, local, key)) return unpaired()
  const stillKnown = registry.members(session).some((one) => one.id === member)
  const stillWork = stillKnown ? state.at_work.get(session)?.get(member as string) : undefined
  const stillAgent = state.agents().find((known) => known.name === stillWork?.agent)

  if (stillWork === undefined || stillAgent === undefined) {
    return json_error(404, 'unknown_agent', 'That agent is not at work here.')
  }

  const levels = state.models.levels(stillAgent, stillWork.model)
  assert(levels === null || levels.efforts.every(effort_valid), 'a model offers only levels')
  const pick = levels?.efforts.includes(effort)
    ? state.models.resolve_effort(stillAgent, levels.model, effort)
    : null

  if (!levels || !pick) {
    return json_error(400, 'unknown_effort', 'Choose a thinking level this model offers.')
  }

  assert(model_pattern.test(pick.model), 'the level is changed with its model')
  const now = effort_at(stillAgent, stillWork.model, stillWork.effort)
  const same = now === effort && pick.model === (stillWork.model ?? levels.model)
  stillWork.wanted = same ? undefined : { effort, pick: pick_wanted(pick) }
  assert(
    stillWork.wanted === undefined || levels.efforts.includes(stillWork.wanted.effort),
    'offered',
  )
  return json_no_store({ status: 'success', code: 'chosen', effort })
}

function pick_wanted(pick: { model: string; effort: Effort | undefined }): ThinkingWanted {
  assert(model_pattern.test(pick.model), 'a level travels with its model')
  assert(pick.effort === undefined || effort_valid(pick.effort), 'a level is a level')
  return { model: pick.model, ...(pick.effort !== undefined && { effort: pick.effort }) }
}

// How each working agent of the board thinks, for the chat, where its level can be changed.
export function thinking_shown(
  registry: BoardRegistry,
  session: string,
): Record<string, ThinkingShown> | undefined {
  if (state === null) return undefined

  const board = state.at_work.get(session)
  if (board === undefined) return undefined

  at_work_tidy(board, registry, session)
  const shown: Record<string, ThinkingShown> = {}

  for (const [member, work] of board) {
    const agent = state.agents().find((known) => known.name === work.agent)
    const levels = agent && state.models.levels(agent, work.model)
    if (!agent || !levels) continue

    const at = effort_at(agent, work.model, work.effort)
    shown[member] = {
      efforts: levels.efforts,
      ...(at !== undefined && levels.efforts.includes(at) && { effort: at }),
      ...(work.wanted && levels.efforts.includes(work.wanted.effort) &&
        { wanted: work.wanted.effort }),
    }
    assert(thinking_shown_valid(shown[member]), 'the page is told a level it can read')
  }

  return Object.keys(shown).length > 0 ? shown : undefined
}

// What the agent taking a request is to work with, when the person chose another level.
export function thinking_wanted(session: string, member: string): ThinkingWanted | undefined {
  if (state === null) return undefined
  const pick = state.at_work.get(session)?.get(member)?.wanted?.pick
  assert(pick === undefined || model_pattern.test(pick.model), 'a level travels with its model')
  return pick
}

// A working agent's host says how much it has left, when a turn ends.
export async function gauges_report_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  member: string,
) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  if (state === null) return json_error(404, 'unavailable', 'Not here.')

  if (!gauges_valid(body.value)) return json_error(400, 'invalid', 'Say the gauges whole.')

  assert(registry.members(session).some((one) => one.id === member), 'a member reports')
  const board = state.gauges.get(session) ?? new Map<string, AgentGauges>()
  board.set(member, body.value)
  const ids = new Set(registry.members(session).map((one) => one.id))
  for (const id of board.keys()) if (!ids.has(id)) board.delete(id)
  state.gauges.set(session, board)
  kept_write(state.kept, state.at_work, state.gauges)
  assert(board.size <= ids.size, 'no more gauges than members')
  return json_no_store({ status: 'success', code: 'reported' })
}

// How much each working agent of the board has left, for its sheet in the chat.
export function gauges_shown(
  registry: BoardRegistry,
  session: string,
): Record<string, AgentGauges> | undefined {
  if (state === null) return undefined

  const board = state.gauges.get(session)
  const work = state.at_work.get(session)
  const members = registry.members(session)
  // Every agent of the board has its sheet, with what is known of it so far: its model as its
  // host last said, else as it was started.
  const shown: Record<string, AgentGauges> = {}

  for (const { id } of members) {
    const said = board?.get(id) ?? {}
    const started = work?.get(id)?.model
    const model = said.model ?? (started && model_pattern.test(started) ? started : undefined)
    shown[id] = { ...said, ...(model !== undefined && { model }) }
  }

  assert(Object.keys(shown).length === members.length, 'each member has its sheet')
  assert(Object.values(shown).every(gauges_valid), 'the page is told gauges it can read')
  return members.length > 0 ? shown : undefined
}
