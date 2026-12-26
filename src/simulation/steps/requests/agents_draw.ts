// Agents work on a drawing: they read it, add shapes and Yink's own kinds, put pictures, films and
// documents there, and drawings with views to choose from. The commands are those of
// `agents/commands_canvas.ts`; here they are run one after another on one board, as in one task.

import { command_judged, command_start, printed_json } from '../../agents/command_checks'
import type { Json } from '../../agents/commands'
import type { Controls } from '../../agents/edit_kinds'
import { ledger_of, type Agent } from '../../agents/ledger'
import { pick, pick_weighted } from '../../outside/chance'
import { rich } from '../../pen/drawing'
import { kind_make, kinds } from '../../pen/kinds'
import type { Prng } from '../../prng'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { chat_read } from '../agents/life'
import { command_runs } from '../agents/terminal'
import { boards_list } from '../boards'
import { changed } from '../probes'
import { questions_ask } from './dashboard'
import { board_drawn } from './drawing'
import type { Question } from './feed_sql'
import { renewed } from './other_ways'

const work = [
  ['whiteboard-edit', 5], ['whiteboard-picture', 2], ['whiteboard-show', 1],
  ['whiteboard-scene', 0.5], ['whiteboard-map', 0.5],
] as const

// One that has a place on a board. Its program may have ended, and then the board has given its
// place up: in a calm moment only one the board still counts among its members.
export async function agent_some(world: World, prng: Prng): Promise<Agent | null> {
  // Nothing begins on a computer that sleeps.
  if (!world.serving() || world.mac.asleep_until_ms > world.clock.elapsed_ms()) return null
  const { sessions } = await boards_list(world.stage)
  const ledger = ledger_of(world)
  const agents = [...ledger.agents.values()].filter(({ ended_ms, board, binding }) =>
    ended_ms === null && sessions.some(({ id }) => id === board) &&
    world.mac.files.text(binding) !== null)
  if (agents.length === 0) return null
  const agent = pick(prng, agents)
  if (!world.calm) return agent
  const { members = [] } = await chat_read(world.stage, agent.board) ?? {}
  return members.some(({ id }) => id === ledger.member(agent)) ? agent : null
}

const works: Step = {
  name: 'an agent works on a drawing', weight: 3, calm: true,
  run: async (world, prng) => {
    const agent = await agent_some(world, prng)
    if (agent === null) return
    if (prng.chance(0.4)) await board_drawn(world, prng, agent.board)
    for (let left = world.calm ? 1 : prng.between(1, 4); left > 0 && world.serving(); left -= 1) {
      await command_runs(world, prng, agent.board, agent, pick_weighted(prng, work))
    }
  },
}

// Yink's own kinds of shapes, as an agent writes them, and what of a drawing can be chosen.

type Scene = {
  base_sequence: number
  records: (Json & { id: string; typeName: string; type?: string; meta?: unknown })[]
  view_controls: Controls
  path: string
}
type Shape = Record<string, unknown> & { id: string }

async function command_said(
  world: World, agent: Agent, args: readonly string[], works: boolean, odd = false,
) {
  const who = { world, by: agent.person, cwd: world.mac.home, env: world.mac.env }
  const child = command_start(who, { args })
  await command_judged(world, { name: args[0]!, args, works, odd }, child)
  return child.ending?.code === 0 ? printed_json(child.printed.out) : null
}

async function scene_read(world: World, { agent, works }: { agent: Agent; works: boolean }) {
  const args = ['whiteboard-scene', '--binding', agent.binding, '--json']
  const file = (await command_said(world, agent, args, works))?.scene_path as string | undefined
  const text = file === undefined ? null : world.mac.files.text(file)
  if (file === undefined || text === null) return null
  return { ...JSON.parse(text) as Scene, path: file }
}

// What can be chosen, as an agent changes it: a control less, one named anew, or none any more.
function controls_changed(prng: Prng, now: Controls['controls'], label: string) {
  const left = prng.chance(0.3) ? now.filter(() => prng.chance(0.5)) : [...now]
  if (left.length === 0 || prng.chance(0.1)) return []
  const at = prng.below(left.length)
  return left.map((control, place) => place === at ? { ...control, label } : control)
}

// As the agent writes it to its file. It may get something in it wrong, or leave it out.
function edit_written(world: World, prng: Prng, agent: Agent, edit: object) {
  const body = new TextEncoder().encode(JSON.stringify(edit))
  if (world.calm || prng.chance(0.7)) return { written: body, odd: false }
  const asked = { by: agent.person, method: 'POST', path: `/?session=${agent.board}`,
    headers: {}, body }
  // Only the file is changed: the command goes to the agent's own board.
  const { body: written } = renewed(world, { ...asked, body: changed(world, prng, asked).body })
  return { written: written!, odd: true }
}

const kind_drawn: Step = {
  name: 'an agent draws one of the kinds of Yink’s own', weight: 2.5, calm: true,
  run: async (world, prng) => {
    const agent = await agent_some(world, prng)
    const { calm } = world
    const scene = agent === null ? null : await scene_read(world, { agent, works: calm })
    const page = scene?.records.find(({ typeName }) => typeName === 'page')?.id
    if (agent === null || scene === null || page === undefined) return
    const { controls, base_hash } = scene.view_controls
    const words = (most: number) =>
      world.words(prng, world.mark('shape', agent.person, agent.board), most).replaceAll('\0', '')
    const id = (name: string) => `shape:new-${name}`
    const kind = prng.chance(0.25) ? 'views' : pick(prng, Object.keys(kinds))
    const made = kind_make({ prng, words, id, controls }, kind)
    const [x, y] = [prng.between(-900, 900), prng.between(-900, 900)]
    const adds: Shape[] = made.shapes.map(({ name, inside, ...shape }) => ({
      ...shape, id: id(name), parentId: inside === undefined ? page : id(inside),
      ...(inside === undefined && { x: x + shape.x, y: y + shape.y }),
    }))
    // Plain words on one line.
    const label = `Part ${prng.below(100)}`
    const chosen = controls.length > 0 && prng.chance(0.3)
      ? controls_changed(prng, controls, label) : controls.length === 0 ? made.controls : undefined
    const edit = { base_sequence: scene.base_sequence, adds, updates: [], deletes: [],
      ...(chosen !== undefined && { view_controls: { base_hash, controls: chosen } }) }
    const file = `${world.mac.home}/kind-${prng.below(1e6)}.json`
    const { written, odd } = edit_written(world, prng, agent, edit)
    world.mac.files.make_file(file, written, 0o600)
    if (prng.chance(0.4)) await edit_tried(world, agent, { adds, file, scene })
    const args = ['whiteboard-edit', '--binding', agent.binding, '--file', file, '--json']
    // Shapes there may hang on a choice that is taken away, and then it is refused.
    const told = await command_said(world, agent, args, calm &&
      (controls.length === 0 || chosen === undefined), odd)
    world.note(`an agent draws ${adds.length} on ${agent.board}, ${
      chosen?.length ?? 'as before'} to choose: ${told?.code ?? 'refused'}`)
    if (calm && told !== null) await edit_there(world, agent, { adds, chosen, told })
  },
}

type Checked = { shape: string; field: string; ok: boolean; row_count?: number }
type Asks = { feed: string; sql: string; params?: Question['params'] }

// Every question an edit holds can be tried before it is written. The page that then shows the
// shape has the same answer.
async function edit_tried(
  world: World, agent: Agent, { adds, file, scene }: { adds: Shape[]; file: string; scene: Scene },
): Promise<void> {
  const args = ['feed-query', '--edit', file, '--scene', scene.path, '--sample', '3', '--json']
  const told = await command_said(world, agent, args, false)
  if (told === null || !world.calm) return
  for (const { shape, field, row_count } of told.results as Checked[]) {
    const { widget, bind } = adds.find(({ id }) => id === shape)!.meta as { [part: string]: Asks }
    const asks = field === 'meta.widget.sql' ? widget : field === 'meta.bind.sql' ? bind : undefined
    if (asks === undefined) continue
    const params = { ...told.state as Question['params'], ...asks.params }
    const one = (await questions_ask(world, world.stage, asks.feed, [{ sql: asks.sql, params }],
      () => {}))?.q0
    if (one === undefined || (one.ok && one.rows.length === row_count)) continue
    world.finding('a dashboard shows its numbers', 'a question tried is answered otherwise',
      'What a command says of a question in an edit is not what a page is told.',
      `${asks.sql}\n${JSON.stringify(params)}\ntried: ${row_count}\npage: ${
        JSON.stringify(one).slice(0, 600)}`)
  }
}

// What was written is what the next to read the drawing is given.
async function edit_there(
  world: World, agent: Agent,
  { adds, chosen, told }: { adds: Shape[]; chosen: Controls['controls'] | undefined; told: Json },
): Promise<void> {
  const scene = await scene_read(world, { agent, works: true })
  if (scene === null) return
  const minted = new Map(((told.minted ?? []) as { placeholder: string; id: string }[])
    .map(({ placeholder, id }) => [placeholder, id]))
  const named = (value: unknown) => [...minted].reduce((text, [from, to]) =>
    text.replaceAll(`"${from}"`, `"${to}"`), JSON.stringify(value))
  const wrong = adds.filter(({ id, type, meta, parentId, x, y, isLocked, props }) => {
    const now = scene.records.find((one) => one.id === minted.get(id))
    if (now === undefined) return true
    world.comparison('shape fields')
    const { text, ...given } = props as Json
    if (typeof text === 'string') given.richText = rich(text)
    const parent = minted.get(String(parentId)) ?? parentId
    return now.type !== type || now.parentId !== parent || now.x !== x || now.y !== y ||
      now.isLocked !== (isLocked ?? false) || !Bun.deepEquals(now.meta, JSON.parse(named(meta))) ||
      Object.entries(given).some(([key, value]) =>
        !Bun.deepEquals((now.props as Json)?.[key], value))
  })
  const { controls } = scene.view_controls
  const same = chosen === undefined || Bun.deepEquals(controls, chosen)
  if (wrong.length === 0 && same) return
  world.finding('what was saved stays saved', `an edit is not there: ${
    same ? 'shapes' : 'what can be chosen'}`,
  'An agent was told that its edit is written, and the drawing does not hold it.',
  `${agent.board}\nwrote ${JSON.stringify(same ? wrong[0] : chosen)}\nis ${JSON.stringify(same
    ? scene.records.find(({ id }) => id === minted.get(wrong[0]!.id)) : controls)}`)
}

export const agents_draw_steps: readonly Step[] = [works, kind_drawn]
