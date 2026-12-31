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

type Variant = { family: string; name: string; level: Effort }
type Listing = Thinker & { readonly apart: boolean; readonly variant?: Variant }

export type Listed = {
  readonly models: readonly Listing[]
  readonly usual: string
  readonly all?: true
}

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

function agy_variant(one: Thinker): Variant | undefined {
  const [, family, level] = /^(.+)-([a-z]+)$/u.exec(one.id) ?? []
  const [, name, suffix] = /^(.+) \(([A-Za-z]+)\)$/u.exec(one.name) ?? []
  if (!name || !family || !effort_valid(level) || suffix?.toLowerCase() !== level) return
  return { family, name: name.trim(), level }
}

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

export class ModelBook {
  private readonly kept = new Map<string, Kept>()

  constructor(
    private readonly ask: (agent: AgentConfig) => Promise<Listed | null>,
    private readonly now_ms: () => number,
    private readonly settings: (agent: AgentConfig) => string,
    private readonly thinking: () => boolean = () => false,
  ) {}

  async offered(agent: AgentConfig): Promise<Thinkers | null> {
    assert(agent.model === undefined || model_pattern.test(agent.model), 'its model is named')
    const kept = this.asked(agent)

    if (kept.listed === null && kept.query.phase === 'querying') await kept.query.done

    return kept.listed === null ? null : thinkers_offered(kept.listed, agent.model, this.thinking())
  }

  allows(agent: AgentConfig, model: string): boolean {
    assert(model_pattern.test(model), 'a model is named')
    assert(agent.model === undefined || model_pattern.test(agent.model), 'its model is named')
    const listed = this.asked(agent).listed
    return model === agent.model || (listed?.models.some((one) => one.id === model) ?? false)
  }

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

    const family = listed.models.find((one) => one.id === model)?.variant?.family
    const variant = listed.models.find((one) =>
      one.variant?.family === family && one.variant?.level === effort,
    )
    return variant ? { model: variant.id, effort: undefined } : null
  }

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

  asked(agent: AgentConfig): Kept {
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

      let exited = false
      let stopped = false
      let out = ''
      child.stdout!.setEncoding('utf8')
      child.stdout!.on('data', (chunk: string) => {
        if (out.length < 256 * 1024) out += chunk
      })
      child.once('error', () => {
        exited = true
        child.stdout?.destroy()
        run.exited()
        settle(null)
      })
      child.once('exit', () => {
        exited = true
        if (stopped) child.stdout?.destroy()
      })
      child.once('close', (code) => {
        exited = true
        const live = run.grant.live
        run.exited()
        settle(live && code === 0 ? agy_listed(out, agent.model) : null)
      })
      return () => {
        stopped = true
        if (exited) child.stdout?.destroy()
        else child.kill('SIGTERM')
        settle(null)
      }
    })
    if (opened === null) settle(null)
  })
}

function settings_home(configured: string | undefined, folder: string): string {
  assert(folder !== '' && !folder.includes(path.sep), 'a default settings folder is one name')
  if (configured !== undefined && configured !== '' && path.isAbsolute(configured)) {
    return configured
  }
  const home = path.resolve(os.homedir(), folder)
  assert(path.isAbsolute(home), 'an agent settings home is a whole path')
  return home
}

export function settings_files(agent: AgentConfig): string[] {
  const folder = agent_folder(agent)
  const speaks = agent_speaks(agent)

  if (speaks === 'codex') {
    const home = settings_home(process.env.CODEX_HOME, '.codex')
    return [path.join(home, 'config.toml'), path.join(folder, '.codex', 'config.toml')]
  }

  if (speaks === 'claude') {
    const home = settings_home(process.env.CLAUDE_CONFIG_DIR, '.claude')
    const local = path.join(folder, '.claude')
    return [
      path.join(home, 'settings.json'),
      path.join(local, 'settings.json'),
      path.join(local, 'settings.local.json'),
    ]
  }

  return []
}

export function settings_stamp(agent: AgentConfig): string {
  const files = settings_files(agent)
  assert(
    files.every((file) => path.isAbsolute(file)),
    'settings are found by whole paths',
  )
  return files.map((file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0).join(' ')
}
