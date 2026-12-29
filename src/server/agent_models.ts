// The models an agent may work with, as its own program lists them today, so that the board
// offers what Claude Code or Codex offers and nothing written here goes stale: Claude Code
// answers its initialize with its models, Codex's app server answers model/list. A few are
// offered, in the program's own order, leaving out its default alias and older models.
// Choose the agent's own model or the one its
// program would use. Each program is asked again an hour on, and at once when its agent or the
// program's own settings change.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { engine_line_chars_max, lines as read_lines } from './agent_lines'
import { events_count_max } from '../shared/whiteboard'
import { assert } from '../shared/assert'
import { time_real } from '../shared/time'
import { grant_open, type Grant } from './grant'
import { worker_open } from './supervisor'
import {
  efforts as effort_order,
  effort_valid,
  model_pattern,
  offer_max,
  type Effort,
  thinker_about_max,
  thinker_name_max,
  thinkers_max,
  type Thinker,
  type Thinkers,
} from '../shared/agent_models'
import { unplain_pattern } from '../shared/multiplayer'
import {
  agent_folder,
  agent_speaks,
  claude_models_argv,
  codex_argv,
  type AgentConfig,
} from './agents_config'

// A model as its program lists it, and whether the program keeps it apart from those it offers.
type Variant = { family: string; name: string; level: Effort }
type Listing = Thinker & { readonly apart: boolean; readonly variant?: Variant }

// What a program lists, in its order, and the model it uses unless told otherwise.
// `all` offers every distinct family listed (up to offer_max), rather than only the first few.
export type Listed = {
  readonly models: readonly Listing[]
  readonly usual: string
  readonly all?: true
}

// The levels a model at work offers: `model` is the picker's id for it, which Start and a change
// of level are checked against.
export type Levels = {
  readonly model: string
  readonly efforts: readonly Effort[]
  readonly level?: Effort
}

const hidden_marks = new RegExp(unplain_pattern.source, 'gu')

function name_cut(value: string): string {
  if (value.length <= thinker_name_max) return value
  let head = ''
  for (const character of value) {
    if (head.length + character.length > thinker_name_max - 1) break
    head += character
  }
  const cut = `${head}…`
  assert(cut.length <= thinker_name_max, 'a model name fits its bound')
  return cut
}

export const ask_ms = 20_000
export const fresh_ms = 60 * 60_000
export const retry_ms = 60_000

type Entry = Record<string, unknown>
const is_entry = (value: unknown): value is Entry =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function listing(
  id: unknown,
  name: unknown,
  about: unknown,
  apart: boolean,
  levels?: unknown,
): Listing | null {
  if (typeof id !== 'string' || !model_pattern.test(id)) return null

  const plain = typeof name === 'string' ? name.replace(hidden_marks, '').trim() : ''
  const named = plain === '' ? id : plain
  const said = typeof about === 'string' ? about.replace(hidden_marks, '').trim() : ''
  const efforts = Array.isArray(levels) ? [...new Set(levels.filter(effort_valid))] : []
  const listed = {
    ...(efforts.length > 0 && { efforts }),
    id,
    name: name_cut(named),
    about: said.length > thinker_about_max ? `${said.slice(0, thinker_about_max - 1)}…` : said,
    apart,
  }
  assert(listed.name !== '' && listed.name.length <= thinker_name_max, 'a model is named briefly')
  assert(listed.about.length <= thinker_about_max, 'what a model is for is said briefly')
  assert(efforts.length <= effort_order.length, 'each level a model offers is named once')
  return listed
}

// Claude Code's models from its answer to initialize: `default` is its alias for the one it
// uses, `overflow` marks the older ones it lists apart.
export function claude_listed(models: unknown): Listed | null {
  if (!Array.isArray(models)) return null

  const entries = models.filter(is_entry)
  const usual_model = entries.find((entry) => entry.value === 'default')?.resolvedModel
  const named = entries.filter((entry) => entry.value !== 'default')
  const listed = named.flatMap((entry) => {
    const apart = entry.overflow === true
    const levels = entry.supportsEffort === false ? undefined : entry.supportedEffortLevels
    const one = listing(entry.value, entry.displayName, entry.description, apart, levels)
    return one === null ? [] : [one]
  })
  const usual = named.find((entry) => entry.resolvedModel === usual_model)?.value
  const said = listed_with(listed, usual)
  assert(said === null || said.usual !== 'default', "Claude Code's alias is no model of its own")
  assert(said !== null || listed.every((model) => model.apart), 'no offer means none is offered')
  return said
}

// Codex's models from model/list, and the model its own config names, if any: hidden ones are
// those it lists apart; isDefault is the one it uses when its config names none.
export function codex_listed(list: unknown, configured: unknown) {
  if (!is_entry(list) || !Array.isArray(list.data)) return null

  const entries = list.data.filter(is_entry)
  const listed = entries.flatMap((entry) => {
    const apart = entry.hidden === true
    const supported = entry.supportedReasoningEfforts
    const levels = Array.isArray(supported)
      ? supported.filter(is_entry).map((level) => level.reasoningEffort)
      : undefined
    const one = listing(entry.model, entry.displayName, entry.description, apart, levels)
    return one === null ? [] : [one]
  })
  const own = listed.some((model) => model.id === configured) ? configured : undefined
  const said = listed_with(listed, own ?? entries.find((entry) => entry.isDefault === true)?.model)
  assert(said === null || own === undefined || said.usual === own, 'Codex uses what it is set to')
  assert(said !== null || own === undefined, 'a model set and listed is an offer')
  return said
}

// Only group agy variants when both the id suffix and the printed parenthesised label name the
// same thinking level (e.g. `gemini-helium-high` / `Gemini Helium (High)`,
// `claude-opus-5-5-medium` / `Claude Opus 5.5 (Medium)`). Other parenthesised names such as
// `Orchestrator (Neon)` are not thinking levels and stay standalone models.
function agy_variant(one: Thinker): Variant | undefined {
  const [, family, level] = /^(.+)-([a-z]+)$/u.exec(one.id) ?? []
  const [, name, suffix] = /^(.+) \(([A-Za-z]+)\)$/u.exec(one.name) ?? []
  if (!name || !family || !effort_valid(level) || suffix?.toLowerCase() !== level) return
  return { family, name: name.trim(), level }
}

// Antigravity's models from `agy models`: a line each, the id, a tab, and the name; only Gemini
// models are offered in the picker (other models agy lists stay apart unless configured), and
// any other line (it says it is fetching) is no model. With no Gemini model listed, it starts
// with the agent's own.
export function agy_listed(text: string, own?: string): Listed | null {
  const listed = text.split('\n').flatMap((line) => {
    const [id, name] = line.trim().split('\t')
    const apart = typeof id === 'string' && !id.startsWith('gemini-')
    const one = name === undefined ? null : listing(id, name, '', apart)
    return one === null ? [] : [{ ...one, variant: agy_variant(one) }]
  })
  const first = listed.find((one) => !one.apart) ?? listed.find((one) => one.id === own)
  const said = listed_with(listed, first?.id, true)
  assert(said === null || said.usual === first?.id, 'agy starts with its first offered model')
  assert(said === null || said.models.length === listed.length, 'each model listed is kept')
  return said
}

function listed_with(models: Listing[], usual: unknown, all?: true): Listed | null {
  assert(
    models.every((model) => model_pattern.test(model.id)),
    'each model listed is named',
  )
  const known = models.find((model) => model.id === usual) ?? models.find((model) => !model.apart)

  if (known === undefined) return null

  const listed: Listed = { models, usual: known.id, ...(all && { all }) }
  assert(
    models.some((model) => model.id === listed.usual),
    'the usual model is listed',
  )
  return listed
}

// Keep the families the picker offered. Use a real model id for the tick and agents.toml.
// The selected level only changes this launch. No more are grouped than a picker offers: each
// family reads the whole list, which may name thousands.
function picker_models(listed: Listed, shown: Listing[], chosen: string, thinking: boolean) {
  const models: Thinker[] = []
  const seen = new Set<string>()
  for (const { id, name, about, efforts, variant } of shown) {
    if (models.length === offer_max) break
    if (!thinking || !variant) {
      models.push({ id, name, about, ...(thinking && efforts && { efforts }) })
      continue
    }
    if (seen.has(variant.family)) continue
    seen.add(variant.family)
    const same = listed.models.filter((one) => one.variant?.family === variant.family)
    const levels = effort_order.filter((e) => same.some((one) => one.variant?.level === e))
    const own = same.find((one) => one.id === chosen)
    assert(levels.length > 0, 'a model variant has a level')
    models.push({
      id: own?.id ?? id, name: variant.name, about, efforts: levels, level_required: true,
    })
  }
  assert(models.length <= shown.length, 'grouping adds no models')
  assert(seen.size <= models.length, 'each family seen is offered')
  return models
}

// What the board offers for an agent: the first few its program offers (or all distinct families
// when the program lists variants, as agy does), and the agent's own model ticked, added after
// them when it is not among them, as the program names it if listed.
export function thinkers_offered(
  listed: Listed,
  own: string | undefined,
  thinking = false,
): Thinkers {
  assert(own === undefined || model_pattern.test(own), "the agent's own model is named")
  const chosen = own ?? listed.usual
  const found = listed.models.find((model) => model.id === chosen)
  const its: Listing = found ?? {
    id: chosen, name: name_cut(chosen), about: '', apart: true,
  }
  const available = listed.models.filter((model) => !model.apart)
  let models: Thinker[]

  if (thinking && listed.all) {
    const grouped = picker_models(listed, available, chosen, true)
    models = grouped.some((model) => model.id === chosen)
      ? grouped
      : [...grouped.slice(0, offer_max - 1), ...picker_models(listed, [its], chosen, true)]
  } else {
    const offered = available.slice(0, thinkers_max)
    const shown = offered.some((model) => model.id === chosen) ? offered : [...offered, its]
    models = picker_models(listed, shown, chosen, thinking)
  }

  assert(models.length <= offer_max, 'a few models are offered')
  assert(thinking || models.every((one) => !one.efforts), 'levels are hidden when off')
  assert(
    models.some((model) => model.id === chosen),
    'the chosen model is among them',
  )
  return { models, chosen }
}

// The models the agent's program lists, or null when it does not say in time.
export async function models_ask(agent: AgentConfig): Promise<Listed | null> {
  if (agent_speaks(agent) === 'claude') {
    const asked = JSON.stringify({
      type: 'control_request',
      request_id: 'models',
      request: { subtype: 'initialize' },
    })
    const answer = await program_ask(agent, claude_models_argv(agent), [asked], (message) => {
      const response = is_entry(message.response) ? message.response : null
      const answered = message.type === 'control_response' && response?.request_id === 'models'
      return answered && is_entry(response.response) ? { models: response.response.models } : null
    })
    return answer === null ? null : claude_listed(answer.models)
  }

  if (agent_speaks(agent) === 'agy') return agy_models(agent)

  const calls = [
    { id: 2, method: 'model/list', params: {} },
    { id: 3, method: 'config/read', params: { cwd: agent_folder(agent) } },
  ]
  let list: unknown = null
  let config: unknown = undefined
  const answer = await codex_ask(agent, calls, (message) => {
    if (message.id === 2) list = message.result ?? {}

    if (message.id === 3) config = is_entry(message.result) ? message.result.config : {}

    return list !== null && config !== undefined ? { list, config } : null
  })
  const configured = is_entry(answer?.config) ? answer.config.model : undefined
  return answer === null ? null : codex_listed(answer.list, configured)
}

// Short, read-only queries. No thread is started or resumed.
export function codex_ask<Answer>(
  agent: AgentConfig,
  calls: readonly Entry[],
  answered: (message: Entry) => Answer | null,
  owner?: Grant,
): Promise<Answer | null> {
  const client = { name: 'yink', title: 'Yink', version: '1' }
  const lines = [
    { id: 1, method: 'initialize', params: { clientInfo: client, capabilities: null } },
    { method: 'initialized' },
    ...calls,
  ].map(call => JSON.stringify(call))
  return program_ask(agent, codex_argv(agent), lines, answered, owner)
}

// Runs the program in the agent's folder, writes it the lines, and reads the lines it prints
// as JSON until `answered` makes an answer of them; then it is stopped. Null when it ends, or
// fails to start, or the time runs out, before that.
function program_ask<Answer>(
  agent: AgentConfig,
  argv: readonly string[],
  lines: readonly string[],
  answered: (message: Entry) => Answer | null,
  parent?: Grant,
): Promise<Answer | null> {
  assert(argv.length > 0 && argv[0] !== '', 'a program is asked')
  assert(lines.length > 0, 'the program is asked something')
  const owner = grant_open({ kind: 'worker', id: 'models', time: parent?.time ?? time_real })
  return new Promise((resolve) => {
    const settle = (answer: Answer | null) => {
      if (!owner.live) return

      owner.end()
      resolve(answer)
    }
    // Completing a query stops only its helper. Leaving the host stops any unfinished read.
    const release = parent?.own(() => settle(null))
    if (release) owner.own(release)
    const opened = worker_open(owner, 'helper', ask_ms, (run) => {
      let child: ReturnType<typeof spawn>

      try {
        child = spawn(argv[0]!, argv.slice(1), {
          cwd: agent_folder(agent),
          stdio: ['pipe', 'pipe', 'ignore'],
          env: process.env,
        })
      } catch {
        run.exited()
        settle(null)
        return () => {}
      }

      child.once('error', () => { run.exited(); settle(null) })
      child.once('exit', () => { run.exited(); settle(null) })
      child.stdin!.on('error', () => {})
      // A saved thread can include the entire history, with pictures, in one line.
      read_lines(child.stdout!, message => {
        if (!run.grant.live) return
        const answer = answered(message)
        if (answer !== null) settle(answer)
      }, events_count_max * engine_line_chars_max)

      for (const line of lines) child.stdin!.write(`${line}\n`)
      return () => {
        child.kill()
        settle(null)
      }
    })
    if (opened === null) settle(null)
  })
}

type Kept = {
  readonly key: string
  listed: Listed | null
  query:
    | { phase: 'cold' }
    | { phase: 'querying'; done: Promise<void> }
    | { phase: 'cached' | 'failed'; at_ms: number }
}

// The models each agent's program lists, kept: asked when first wanted, again an hour on, a
// minute on when it did not say, and at once when the agent's command or folder changes,
// or the settings where its program keeps the model it uses (`settings_stamp`).
// Asked by one question at a time for each agent.
export class ModelBook {
  private readonly kept = new Map<string, Kept>()

  constructor(
    private readonly ask: (agent: AgentConfig) => Promise<Listed | null>,
    private readonly now_ms: () => number,
    private readonly settings: (agent: AgentConfig) => string,
    private readonly thinking: () => boolean = () => false,
  ) {}

  // What is offered for the agent now, asking its program first when nothing is known yet.
  async offered(agent: AgentConfig): Promise<Thinkers | null> {
    assert(agent.model === undefined || model_pattern.test(agent.model), 'its model is named')
    const kept = this.asked(agent)

    if (kept.listed === null && kept.query.phase === 'querying') await kept.query.done

    return kept.listed === null ? null : thinkers_offered(kept.listed, agent.model, this.thinking())
  }

  // Whether the agent may start with the model: its own, or one its program lists.
  allows(agent: AgentConfig, model: string): boolean {
    assert(model_pattern.test(model), 'a model is named')
    assert(agent.model === undefined || model_pattern.test(agent.model), 'its model is named')
    const listed = this.asked(agent).listed
    return model === agent.model || (listed?.models.some((one) => one.id === model) ?? false)
  }

  // Accept an override only for a model and level in the same live offer.
  resolve_effort(agent: AgentConfig, model: string, effort: Effort) {
    assert(model_pattern.test(model), 'a thinking level has a named model')
    assert(effort_valid(effort), 'the level is a known program option')
    if (!this.thinking()) return null
    const listed = this.asked(agent).listed
    if (listed === null) return null
    const offer = thinkers_offered(listed, agent.model, true)
    const selected = offer.models.find((one) => one.id === model)
    if (!selected?.efforts?.includes(effort)) return null
    if (!selected.level_required) return { model, effort }

    // agy accepts the exact variant as --model, with no --effort argument.
    const family = listed.models.find((one) => one.id === model)?.variant?.family
    const variant = listed.models.find((one) =>
      one.variant?.family === family && one.variant?.level === effort,
    )
    return variant ? { model: variant.id, effort: undefined } : null
  }

  // The levels offered for the model an agent works with, as the picker names that model, and
  // the level an agy variant is; null when the offer has no levels for it.
  levels(agent: AgentConfig, model: string | undefined): Levels | null {
    assert(model === undefined || model_pattern.test(model), 'a model at work is named')
    if (!this.thinking()) return null
    const listed = this.asked(agent).listed
    if (listed === null) return null
    const id = model ?? agent.model ?? listed.usual
    const family = listed.models.find((one) => one.id === id)?.variant
    const offer = thinkers_offered(listed, agent.model, true)
    const same = (one: Thinker) =>
      one.id === id ||
      (family !== undefined &&
        listed.models.find((listing) => listing.id === one.id)?.variant?.family === family.family)
    const entry = offer.models.find(same)
    if (entry?.efforts === undefined) return null
    assert(entry.efforts.length > 0, 'a model with levels offers one')
    assert(entry.efforts.every(effort_valid), 'a model offers only levels')
    assert(family === undefined || effort_valid(family.level), 'a variant names a level')
    return { model: entry.id, efforts: entry.efforts, ...(family && { level: family.level }) }
  }

  // The agent's entry, its program asked again when what is kept is out of date.
  asked(agent: AgentConfig): Kept {
    // What agy offers depends on the agent's own model too (agy_listed).
    const own = agent_speaks(agent) === 'agy' ? agent.model : undefined
    const key = [agent.start, agent.folder, own, this.settings(agent)].join('\n')
    const was = this.kept.get(agent.name)
    const kept: Kept = was?.key === key ? was : { key, listed: null, query: { phase: 'cold' } }
    this.kept.set(agent.name, kept)
    const { query } = kept
    if (query.phase === 'querying') return kept

    const wait_ms = query.phase === 'failed' ? retry_ms : fresh_ms
    if (query.phase === 'cold' || this.now_ms() - query.at_ms >= wait_ms) {
      const done = this.ask(agent)
        .catch(() => null)
        .then((listed) => {
          kept.listed = listed ?? kept.listed
          // A failed refresh leaves an earlier usable offer on its normal refresh schedule.
          const phase = kept.listed === null ? 'failed' : 'cached'
          kept.query = { phase, at_ms: this.now_ms() }
        })
      kept.query = { phase: 'querying', done }
    }

    assert(this.kept.get(agent.name) === kept, 'the agent is kept')
    assert(kept.key === key, 'what is kept is for the agent as it is now')
    assert(kept.query.phase !== 'cold', 'its program is asked, or was')
    return kept
  }
}

// The models `agy models` lists, or null when it does not say in time.
function agy_models(agent: AgentConfig): Promise<Listed | null> {
  const words = agent.start.split(/\s+/u)
  assert(words[0] !== '', 'a command has a program')
  assert(agent_speaks(agent) === 'agy', 'only agy is asked this way')
  const owner = grant_open({ kind: 'worker', id: 'agy-models', time: time_real })
  return new Promise((resolve) => {
    const settle = (listed: Listed | null) => {
      if (!owner.live) return
      owner.end()
      resolve(listed)
    }
    const opened = worker_open(owner, 'helper', ask_ms, (run) => {
      let child: ReturnType<typeof spawn>
      try {
        child = spawn(words[0]!, [...words.slice(1), 'models'], {
          cwd: agent_folder(agent),
          stdio: ['ignore', 'pipe', 'ignore'],
        })
      } catch {
        run.exited()
        settle(null)
        return () => {}
      }

      let out = ''
      child.stdout!.setEncoding('utf8')
      child.stdout!.on('data', (chunk: string) => {
        if (out.length < 256 * 1024) out += chunk
      })
      child.once('error', () => { run.exited(); settle(null) })
      child.once('close', (code) => {
        const live = run.grant.live
        run.exited()
        settle(live && code === 0 ? agy_listed(out, agent.model) : null)
      })
      return () => {
        child.kill()
        settle(null)
      }
    })
    if (opened === null) settle(null)
  })
}

// The files where each program keeps the model it uses unless told otherwise. On 2026-12-12 the
// person set Codex to a new model in its own config, and the board went on offering the old one
// for up to an hour. Antigravity keeps none that it names.
export function settings_files(agent: AgentConfig): string[] {
  const folder = agent_folder(agent)
  const speaks = agent_speaks(agent)

  if (speaks === 'codex') {
    const home = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
    return [path.join(home, 'config.toml'), path.join(folder, '.codex', 'config.toml')]
  }

  if (speaks === 'claude') {
    const home = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')
    const local = path.join(folder, '.claude')
    return [
      path.join(home, 'settings.json'),
      path.join(local, 'settings.json'),
      path.join(local, 'settings.local.json'),
    ]
  }

  return []
}

// When each of those files last changed, as one word; one that is not there counts as 0.
export function settings_stamp(agent: AgentConfig): string {
  const files = settings_files(agent)
  assert(
    files.every((file) => path.isAbsolute(file)),
    'settings are found by whole paths',
  )
  return files.map((file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0).join(' ')
}
