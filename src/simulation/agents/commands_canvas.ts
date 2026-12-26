// The commands with which an agent, or somebody with an agent's private file, looks at a board,
// draws on it and speaks there.

import type { Prng } from '../prng'
import { pick } from '../outside/chance'
import type { World } from '../world/world'
import type { Given, Json, Made, Makings } from './commands'
import { file_put } from './file_put'
import { bind, drawer_there, said } from './commands'
import { kind_added, kind_file, type Controls } from './edit_kinds'
import { ledger_of, type Request, type Take } from './ledger'
import { png_file } from './picture'
import { script_known, script_real } from './scripts_tried'

type Shape = {
  id: string; type?: string; typeName: string; parentId?: string; fromId?: string; toId?: string
  x?: number; y?: number; name?: string; isLocked?: boolean; props?: Json
  meta?: Json
}
export type Scene = {
  base_sequence: number; records: Shape[]; hashes: Record<string, string>
  view_controls?: Controls
}

export function uuid_v7(prng: Prng, now_ms: number): string {
  const hex = (count: number) =>
    Array.from({ length: count }, () => prng.below(16).toString(16)).join('')
  const time = now_ms.toString(16).padStart(12, '0')
  return `${time.slice(0, 8)}-${time.slice(8)}-7${hex(3)}-${pick(prng, ['8', '9', 'a', 'b'])}${
    hex(3)}-${hex(12)}`
}

export const file_text = (world: World, file: string): string | null =>
  file.startsWith('/') ? world.mac.files.text(file) : null

async function scene_read(given: Given): Promise<Scene | null> {
  const read = await given.ask(['whiteboard-scene', ...bind(given), '--json'])
  const file = read?.scene_path as unknown
  const text = typeof file === 'string' ? file_text(given.world, file) : null
  if (text === null) return null
  const scene = JSON.parse(text) as Scene
  ledger_of(given.world).read.set(given.board, scene.records.flatMap(({ typeName, id }) =>
    typeName === 'shape' ? [id] : []))
  return scene
}

const page_id = (scene: Scene, prng: Prng) =>
  pick(prng, scene.records.filter(({ typeName }) => typeName === 'page')).id

// An edit as an agent writes it: a few shapes added, some moved or written anew, some taken away.
async function edit_made(given: Given): Promise<Made | null> {
  const { prng, world, board } = given
  const ledger = ledger_of(world)
  const again = ledger.edits.filter((one) => one.board === board)
  if (!world.calm && again.length > 0 && prng.chance(0.12)) {
    // The same file once more, as when the answer was lost.
    return { args: [...bind(given), '--file', pick(prng, again).file, '--json'], works: false }
  }
  const scene = await scene_read(given)
  if (scene === null || scene.records.length === 0) return null
  const { mark, text } = said(given, 'shape', prng.chance(0.9) ? 200 : 4000, board)
  const page = page_id(scene, prng)
  const adds: Json[] = [{
    id: 'shape:new-a', type: pick(prng, ['geo', 'geo', 'text', 'note']), parentId: page,
    x: prng.between(-2000, 2000), y: prng.between(-2000, 2000),
  }]
  adds[0]!.props = adds[0]!.type === 'geo' ? { w: prng.between(1, 900), h: 60, text } : { text }
  if (prng.chance(0.3)) {
    adds.push({ id: 'shape:new-b', type: 'geo', parentId: page, x: 5, y: 5, props: { w: 9, h: 9 } },
      { id: 'shape:new-c', type: 'arrow', parentId: page, x: 0, y: 0,
        props: { start: { x: 0, y: 0 }, end: { x: 40, y: 0 } } },
      ...['a', 'b'].map((to, at) => ({ id: `binding:new-${to}`, type: 'arrow',
        fromId: 'shape:new-c', toId: `shape:new-${to}`,
        props: { terminal: at === 0 ? 'start' : 'end' } })))
  }
  const own = prng.chance(0.4) ? await kind_added(given, scene, page) : null
  if (own !== null) adds.push(...own.adds)
  const { updates, deletes } = changes_made(given, scene, text)
  // Shapes pasted from a drawing with views ask for controls that these may not be.
  const viewed = scene.records.some(({ meta }) => meta?.view !== undefined)
  const stale = !world.calm && prng.chance(0.1)
  if (stale) for (const one of [...updates, ...deletes]) one.base_hash = 'a'.repeat(64)
  const edit = {
    base_sequence: scene.base_sequence, adds, updates, deletes,
    ...(prng.chance(0.4) && { request_id: `edit-${mark.word}` }),
    ...(own?.view_controls && { view_controls: own.view_controls }),
  }
  const dry = prng.chance(0.15)
  const piped = prng.chance(0.2)
  const body = JSON.stringify(edit)
  const file = piped ? '-' : file_put(given, `edit-${mark.word}.json`, body)
  if (!piped && !dry) ledger.edits.push({ board, file })
  return {
    args: [...bind(given), '--file', file, ...(dry ? ['--dry-run'] : []), '--json'],
    input: piped ? body : null, leaves: { mark, where: 'scene' }, dry,
    works: (!stale || updates.length + deletes.length === 0) && !(own?.view_controls && viewed),
  }
}

function changes_made(given: Given, scene: Scene, text: string) {
  const { prng, world } = given
  const held = new Set(scene.records.flatMap(({ parentId, fromId, toId }) =>
    [parentId, fromId, toId]))
  // Alone, so nothing hangs on it. Its text is not looked at when its kind has none.
  const alone = scene.records.filter(({ typeName, id, isLocked }) =>
    typeName === 'shape' && !held.has(id) && isLocked !== true)
  const updates: Json[] = []
  const deletes: Json[] = []
  if (alone.length === 0) return { updates, deletes }
  const taken = pick(prng, alone)
  const base_hash = scene.hashes[taken.id]
  if (prng.chance(0.5)) {
    const worded = ['geo', 'text', 'note'].includes(taken.type ?? '') && prng.chance(0.5)
    updates.push({ base_hash, record: {
      id: taken.id, type: taken.type, x: prng.between(-3000, 3000),
      ...(worded && { props: { text } }),
    } })
  } else if (prng.chance(0.4)) deletes.push({ base_hash, id: taken.id })
  if (!world.calm && prng.chance(0.05)) {
    // One that others hang on: refused, and nothing of the edit is done.
    const holding = scene.records.find(({ id, typeName }) => typeName === 'shape' && held.has(id))
    if (holding) deletes.push({ base_hash: scene.hashes[holding.id], id: holding.id })
  }
  return { updates, deletes }
}

const event_of = ({ prng, events }: Given) => events.length > 0 ? pick(prng, events) : null

// Most often a request that something came with.
type Came = 'pictures' | 'sound' | 'video' | 'take'
function event_with(given: Given, what: Came): string | null {
  const events = given.events.filter((event) => sent_of(given, event)[what] !== undefined)
  return events.length > 0 && given.prng.chance(0.9) ? pick(given.prng, events) : event_of(given)
}

const sent_of = ({ world }: Given, event: string): Partial<Request> =>
  ledger_of(world).requests.find(({ id }) => id === event) ?? {}

// What came with a request, written to a file. The agent gets what the person sent, byte by byte.
function saved(
  given: Given, event: string, out: string, sent: Uint8Array | undefined, which: string[] = [],
): Made {
  const { world, cwd } = given
  // What came with a request whose answer is still on its way, or was lost, is not known by its
  // number.
  const asked = ledger_of(world).requests.find(({ id }) => id === event)
  const known = asked !== undefined
  return {
    args: [...bind(given), '--event', event, ...which, '--out', out],
    // What the person took back is no longer to be had.
    works: given.at_work === true && sent !== undefined && asked?.stopped !== true,
    done: () => {
      const { node } = world.mac.files.find(`${cwd}/${out}`, 0, 'look')
      const got = node?.kind === 'file' ? node.bytes() : null
      if (sent !== undefined && got !== null && Buffer.compare(got, sent) === 0) return
      if (!known) return
      world.finding('what you approved is what runs', 'an agent is given another file',
        'A picture, a recording or a video an agent saved is not the one the person sent.',
        `${event} ${which.join(' ')}: ${got?.length ?? 'no'} bytes, sent ${sent?.length ?? 'none'}`)
    },
  }
}

// Words said along with drawing, written to a file: phrase by phrase, each with what was drawn.
function take_saved(given: Given, take: Take | undefined): Made {
  const { world, cwd, prng } = given
  const id = take?.id ?? uuid_v7(prng, world.mac.date_ms())
  const out = `take-${id}-${prng.below(1e6)}.json`
  return {
    // A board keeps so many of them, and lets the oldest go.
    args: [...bind(given), '--take', id, '--out', out, '--json'], works: false,
    done: () => {
      const kept = JSON.parse(file_text(world, `${cwd}/${out}`) ?? '{}') as Json
      const got = (kept.phrases as { ids: string[] }[] | undefined)?.map(({ ids }) => ids)
      if (take === undefined || Bun.deepEquals(got, take.phrases)) return
      world.finding('what you approved is what runs', 'an agent is given another file',
        'What was said along with drawing is not what an agent saved of it.',
        `${id}: ${JSON.stringify(got)}, sent ${JSON.stringify(take.phrases)}`)
    },
  }
}

const words_given = (given: Given, text: string, word: string): string[] =>
  given.prng.chance(0.7) ? ['--message', text]
    : ['--message-file', file_put(given, `words-${word}.txt`, text)]

export const makings_canvas: Makings = {
  'whiteboard-map': {
    by: 'agent', weight: 4,
    make: async (given) => {
      if (given.prng.chance(0.6)) return { args: [...bind(given), '--json'] }
      const map = await given.ask(['whiteboard-map', ...bind(given), '--json'])
      const pages = (map?.pages ?? []) as { page: string; regions: { words: string[] }[] }[]
      if (pages.length === 0) return null
      const page = pick(given.prng, pages)
      // Words that stand there, or some that may not.
      const words = page.regions.flatMap((region) => region.words).join(' ').split(' ')
        .filter((word) => word !== '')
      const some = words.length === 0 ? ['the', 'boat']
        : Array.from({ length: given.prng.between(1, 2) }, () => pick(given.prng, words))
      const find = given.prng.chance(0.9) ? some.join(' ') : 'the boat'
      const on = given.prng.chance(0.4) ? ['--page', page.page] : []
      return { args: [...bind(given), `--find=${find.slice(0, 200)}`, ...on, '--json'] }
    },
  },
  'whiteboard-scene': {
    by: 'agent', weight: 3,
    make: async (given) => {
      const { prng } = given
      if (prng.chance(0.6)) return { args: [...bind(given), '--json'] }
      const map = await given.ask(['whiteboard-map', ...bind(given), '--json'])
      const pages = (map?.pages ?? []) as { page: string }[]
      if (pages.length === 0) return null
      const { page } = pick(prng, pages)
      const area = [prng.between(-500, 500), prng.between(-500, 500), 800, 600].join(',')
      return { args: [...bind(given), `--area=${area}`, '--page', page, '--json'] }
    },
  },
  'whiteboard-edit': { by: 'agent', weight: 6, make: edit_made },
  'whiteboard-say': {
    by: 'agent', weight: 3,
    make: (given) => {
      const { mark, text } = said(given, 'agent message', 4000, given.board)
      const key = uuid_v7(given.prng, given.world.mac.date_ms())
      return {
        args: [...bind(given), ...words_given(given, text, mark.word), '--idempotency-key', key,
          '--json'],
        leaves: { mark, where: 'chat' }, works: text.trim() !== '',
      }
    },
  },
  'whiteboard-ask': {
    by: 'agent', weight: 2.5,
    make: async (given) => {
      const { prng, board, world } = given
      const told = await given.ask(['whiteboard-members', '--session', board, '--json'])
      const members = (told?.members ?? []) as { id: string; label: string }[]
      const others = members.filter(({ id }) => id !== ledger_of(world).member_of(given.binding))
      if (others.length === 0) return null
      const { mark, text } = said(given, 'request', 2000, board)
      const key = uuid_v7(prng, world.mac.date_ms())
      return {
        args: [...bind(given), '--to', pick(prng, others).label,
          ...words_given(given, text, mark.word), '--idempotency-key', key,
          ...(prng.chance(0.5) ? ['--wait', String(prng.between(1, 90))] : []), '--json'],
        leaves: { mark, where: 'chat' },
        // One that waits for the asker, or is asked by too many in a row, is not asked.
        works: false,
      }
    },
  },
  'whiteboard-draw': {
    by: 'agent', weight: 1.5,
    make: (given) => {
      const { mark, text } = said(given, 'agent message', 1000, given.board)
      const waits = given.prng.chance(0.4)
      return {
        args: [...bind(given), ...words_given(given, text, mark.word),
          ...(waits ? ['--wait', '60'] : []), '--json'],
        works: !waits && given.at_work === true && drawer_there(given),
      }
    },
  },
  'whiteboard-ack': {
    by: 'agent', weight: 3,
    make: (given) => {
      const { prng, board } = given
      const event = event_of(given)
      if (event === null) return null
      const { mark, text } = said(given, 'agent step', 250, board)
      const how = prng.chance(0.6) ? ['--message', text] : ['--said', text]
      return {
        args: [...bind(given), '--event', event, '--state', 'working', ...how, '--json'],
        // Of work for another agent the chat shows how it stands, and no words of it.
        ...(ledger_of(given.world).requests.some(({ id }) => id === event) &&
          { leaves: { mark, where: 'chat' } }), works: false,
      }
    },
  },
  'whiteboard-crop': {
    by: 'agent', weight: 1,
    make: (given) => {
      const event = event_with(given, 'pictures')
      if (event === null) return null
      const { pictures = [] } = sent_of(given, event)
      const place = pictures.length > 0 ? given.prng.below(pictures.length) : 0
      const which = place > 0 ? ['--picture', String(place + 1)] : []
      return saved(given, event, `crop-${given.prng.below(1e6)}.png`, pictures[place], which)
    },
  },
  'whiteboard-voice': {
    by: 'agent', weight: 1.5,
    make: (given) => {
      const event = event_with(given, 'sound')
      return event === null ? null
        : saved(given, event, `voice-${given.prng.below(1e6)}.webm`, sent_of(given, event).sound)
    },
  },
  'whiteboard-video': {
    by: 'agent', weight: 0.5,
    make: (given) => {
      const event = event_with(given, 'video')
      return event === null ? null
        : saved(given, event, `video-${given.prng.below(1e6)}.mp4`, sent_of(given, event).video)
    },
  },
  'whiteboard-take': {
    by: 'agent', weight: 0.5,
    make: (given) => {
      const event = event_with(given, 'take')
      const take = event === null ? undefined : sent_of(given, event).take
      return take_saved(given, take)
    },
  },
  'whiteboard-poll': {
    by: 'agent', weight: 0.5,
    // Refused while its host listens.
    make: (given) => ({ args: ['--protocol', '4', ...bind(given), '--json'], works: false }),
  },
  'whiteboard-picture': {
    by: 'agent', weight: 1,
    make: (given) => {
      const { prng, world } = given
      const good = world.calm || prng.chance(0.8)
      if (good && prng.chance(0.5)) {
        return { args: [...bind(given), '--file', kind_file(given), '--json'] }
      }
      const bytes = png_file(prng, prng.between(1, 200), prng.between(1, 200))
      const file = file_put(given, `picture-${prng.below(1e6)}.png`,
        good ? bytes : bytes.subarray(0, prng.below(bytes.length)))
      return { args: [...bind(given), '--file', file, '--json'], works: good, odd: !good }
    },
  },
  'whiteboard-show': {
    by: 'agent', weight: 1,
    make: (given) => {
      const { prng, board } = given
      const { mark, text } = said(given, 'shape', 500, board)
      const lines = Array.from({ length: prng.between(1, 60) }, (_, at) => `const a${at} = ${at}`)
      const file = file_put(given, `code-${mark.word}.ts`, `// ${text}\n${lines.join('\n')}\n`)
      const some = prng.chance(0.4) ? ['--lines', '1-9'] : []
      return {
        args: [...bind(given), '--file', file, ...some, '--json'],
        // On several pages it asks for one.
        leaves: { mark, where: 'scene' }, works: false,
      }
    },
  },
  'whiteboard-render': {
    by: 'agent', weight: 0.7,
    make: (given) => ({
      args: [...bind(given), '--area=0,0,500,400', '--no-open', '--json'], works: false,
    }),
  },
  'script-try': {
    by: 'both', weight: 2.5,
    make: (given) => given.prng.chance(0.5) ? script_known(given) : script_real(given),
  },
}
