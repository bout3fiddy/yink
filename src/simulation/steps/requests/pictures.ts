// Pictures of a drawing, or of a part of it, for an agent that wants to see it. Yink asks a page
// that is open on the computer itself, and such a page makes them. Nothing here paints: a page
// gives a picture of its own for each request, by which it is known again.

import { document_hash } from '../../../shared/document_hash'
import {
  area_valid, render_margin_units, render_scale, render_settle_ms_max, render_shapes_listed_max,
  stage_lent_idle_ms, type RenderAnswer, type RenderRequest,
} from '../../../shared/board_render'
import { shape_is_guest } from '../../../shared/multiplayer'
import { command_judged, command_start, printed_json } from '../../agents/command_checks'
import type { Agent } from '../../agents/ledger'
import { png } from '../../agents/picture'
import { untroubled } from '../../agents/untroubled'
import { pick } from '../../outside/chance'
import type { RecordLike } from '../../pen/ledger'
import type { Pen } from '../../pen/pen'
import type { Prng } from '../../prng'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { agent_some } from './agents_draw'
import { board_drawn, pen_open, pens_of } from './drawing'

type Box = { x: number; y: number; w: number; h: number }
type Picture = { readonly board: string; readonly bytes: Uint8Array; readonly answer: RenderAnswer }

const pictures_kept_max = 40
const made_known = new WeakMap<World, Picture[]>()
function made_of(world: World): Picture[] {
  const made = made_known.get(world) ?? []
  made_known.set(world, made)
  return made
}

// The page's side (`src/client/stage_render.ts`).

const number_of = (value: unknown, otherwise: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : otherwise

// The page a shape is on, and about where it is drawn there.
function placed(records: ReadonlyMap<string, RecordLike>, shape: RecordLike) {
  let [x, y] = [number_of(shape.x, 0), number_of(shape.y, 0)]
  let at = shape
  let guest = shape_is_guest(shape)
  for (let depth = 0; depth < records.size; depth += 1) {
    const holder = records.get(String(at.parentId))
    if (holder?.typeName !== 'shape') break
    x += number_of(holder.x, 0)
    y += number_of(holder.y, 0)
    guest ||= shape_is_guest(holder)
    at = holder
  }
  const { w, h } = (shape.props ?? {}) as Partial<Box>
  const box = { x, y, w: Math.max(1, number_of(w, 100)), h: Math.max(1, number_of(h, 60)) }
  return { shape, page: String(at.parentId), box, guest }
}

type Placed = ReturnType<typeof placed>

function box_common(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x)) - render_margin_units
  const y = Math.min(...boxes.map((box) => box.y)) - render_margin_units
  return {
    x, y, w: Math.max(...boxes.map((box) => box.x + box.w)) + render_margin_units - x,
    h: Math.max(...boxes.map((box) => box.y + box.h)) + render_margin_units - y,
  }
}

const meets = (a: Box, b: Box) =>
  a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y

function box_asked(asked: RenderRequest, all: readonly Placed[], shown: string) {
  if (!('shapes' in asked)) return { page: asked.page ?? shown, box: asked.area }
  const named = asked.shapes.map((id) => all.find(({ shape }) => shape.id === id))
  const page = named[0]?.page ?? shown
  const missing = asked.shapes.filter((_, at) => named[at]?.page !== page)
  if (missing.length > 0) return { error: 'unknown_shapes' as const, missing }
  const seen = named.flatMap((one) => one === undefined || one.guest ? [] : [one.box])
  if (seen.length === 0) return { error: 'nothing_there' as const }
  const box = box_common(seen)
  return area_valid(box) ? { page, box } : { error: 'too_large' as const }
}

async function picture_make(world: World, pen: Pen, asked: RenderRequest) {
  const { random: prng } = pen.browser.computer
  await waited(world, () => !pen.there || pen.hash() === asked.document_hash, render_settle_ms_max)
  const records = pen.records()
  const all = [...records.values()].filter(({ typeName }) => typeName === 'shape')
    .map((shape) => placed(records, shape))
  const shown = pen.shown ?? [...records.values()].find(({ typeName }) => typeName === 'page')?.id
  const asks = box_asked(asked, all, shown ?? '')
  if ('error' in asks) return { bytes: null, answer: asks as RenderAnswer }
  const { page, box } = asks
  const inside = all.filter((one) => one.page === page && !one.guest && meets(one.box, box))
  if (inside.length === 0) return { bytes: null, answer: { error: 'nothing_there' } as const }
  const bytes = png(prng, prng.between(1, 200), prng.between(1, 200))
  const answer: RenderAnswer = {
    document_hash: document_hash([...records.values()]), bounds: box, scale: render_scale(box),
    shapes: inside.slice(0, render_shapes_listed_max)
      .map(({ shape, box: at }) => ({ id: shape.id, type: String(shape.type), ...at })),
    shapes_count: inside.length, png: Buffer.from(bytes).toString('base64'),
  }
  return { bytes, answer }
}

// A page on the computer itself is asked, over its live connection, and answers with a request of
// its own.
export function pictures_made_by(world: World, pen: Pen): void {
  const { browser } = pen
  pen.window.page.board_render_heard = (board: string, data: unknown) => {
    const asked = data as RenderRequest | null
    if (asked?.type !== 'render') return
    void (async () => {
      const { bytes, answer } = await picture_make(world, pen, asked)
      if (!pen.there || pen.window.state === 'stopped') return
      const made = made_of(world)
      if (bytes !== null) made.push({ board, bytes, answer })
      if (made.length > pictures_kept_max) made.shift()
      const path = `/api/render?session=${board}&request=${asked.id}`
      const taken = await browser.ask(path, { json: answer })
      world.note(`${pen.name} makes a picture of ${board}: ${
        'error' in answer ? answer.error : answer.shapes_count}, ${taken.status}`)
    })()
  }
}

// The agent's side.

type Asking = { readonly args: string[]; readonly right: boolean }

// What it asks to see: some shapes it read of, or a part of a page.
function asking_some(world: World, prng: Prng, pen: Pen | null): Asking {
  const records = [...pen?.records().values() ?? []]
  const shapes = records.filter((one) => one.typeName === 'shape')
  const map = new Map(records.map((one) => [one.id, one]))
  const pages = records.filter(({ typeName }) => typeName === 'page').map(({ id }) => id)
  if (shapes.length === 0 || prng.chance(0.3)) {
    const area = [prng.between(-400, 400), prng.between(-400, 400), prng.between(1, 3000),
      prng.between(1, 3000)].join(',')
    const page = pages.length > 0 && prng.chance(0.5) ? ['--page', pick(prng, pages)] : []
    // Nothing need be there.
    return { args: [`--area=${area}`, ...page], right: false }
  }
  const from = prng.below(shapes.length)
  const some = shapes.slice(from, from + prng.between(1, 4)).map((shape) => placed(map, shape))
  const box = box_common(some.map((one) => one.box))
  const right = area_valid(box) && some.every(({ guest, page }) => !guest && page === some[0]!.page)
  const ids = some.map(({ shape }) => shape.id)
  if (!world.calm && prng.chance(0.1)) ids.push('shape:not-there')
  return { args: ['--shapes', ids.join(',')], right }
}

// The picture it was given is one a page of this board made.
function picture_judged(world: World, agent: Agent, out: string): void {
  const said = printed_json(out)
  const data = (said?.data ?? said) as { path?: unknown } | null
  if (typeof data?.path !== 'string') return
  const { node } = world.mac.files.find(data.path, 0, 'look')
  const bytes = node == null ? null : Buffer.from(node.bytes())
  const made = made_of(world).filter(({ board }) => board === agent.board)
  if (bytes !== null && made.some((one) => bytes.equals(one.bytes))) return
  // Nobody but a page of its own gives the board one.
  const text = bytes?.toString('base64') ?? ' '
  if (world.asked.some(({ path, body }) => path.startsWith('/api/render?') &&
    path.includes(agent.board) && body !== null && Buffer.from(body).includes(text))) return
  world.finding('files come back as sent', 'not as sent: a picture for an agent',
    'The picture an agent gets of a drawing is none that a page of that board made.',
    `${data.path}: ${bytes === null ? 'not there' : `${bytes.length} bytes`}, ${
      made.length} were made of ${agent.board}`)
}

const looked: Step = {
  name: 'an agent looks at a drawing', weight: 2, calm: true,
  run: async (world, prng) => {
    const agent = await agent_some(world, prng)
    if (agent === null) return
    const { board, binding } = agent
    if (prng.chance(0.5)) await board_drawn(world, prng, board)
    const pens = pens_of(world).there().filter((pen) => pen.board === board && pen.ready)
    const here = pens.find((pen) => pen.browser === world.stage && pen.settled)
    const pen = here ?? (pens.length > 0 ? pick(prng, pens) : null)
    const { args: asks, right } = asking_some(world, prng, pen)
    const out = prng.chance(0.4) ? ['--out', `${world.mac.home}/seen-${prng.below(1e6)}.png`] : []
    const args = ['whiteboard-render', '--binding', binding, ...asks, ...out,
      ...(prng.chance(0.4) ? ['--no-open'] : []), '--json']
    const who = { world, by: agent.person, cwd: world.mac.home, env: world.mac.env }
    const child = command_start(who, { args })
    const well = untroubled(world)
    await command_judged(world, { name: 'whiteboard-render', args, works: false }, child)
    world.note(`an agent looks at ${board}: ${child.printed.out.slice(0, 120)}`)
    const { code } = child.ending!
    if (code === 0) picture_judged(world, agent, child.printed.out)
    // The page may have been closed, or what it asked for erased, while it was asked.
    if (!world.calm || !right || !here?.settled || !well() || agent.ended_ms !== null) return
    world.works('look at a drawing, as an agent', { ok: code === 0, status: code ?? 0,
      text: `${args.join(' ').slice(0, 300)}\n${child.printed.out.slice(0, 600)}` })
  },
}

// A page Yink opens on the computer by itself, because it needs one there. It closes itself when
// nothing was asked of it for a while (`src/client/stage_lent.ts`).
export function pages_opened(world: World): void {
  const lend = async (board: string) => {
    const pen = await pen_open(world, world.stage, board)
    if (pen === null) return
    await settled(world, stage_lent_idle_ms)
    if (pen.there) pens_of(world).close(pen, true)
  }
  world.mac.install('/usr/bin/open', { answer: ({ args }) => {
    const url = URL.parse(args.at(-1) ?? '')
    const board = /^\/s\/([\w-]+)$/.exec(url?.pathname ?? '')?.[1]
    if (board !== undefined) void lend(board)
    return { code: 0 }
  } })
}

export const picture_steps: readonly Step[] = [looked]
