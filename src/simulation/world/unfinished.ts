// Work agents have in hand goes on while the board ends and starts, so what is said of it may be
// further on afterwards. What was asked stays, and so does all that had ended.

import type { View } from './views'

const states_open = ['queued', 'received', 'working']

// Told anew each time some work gets on or ends.
const moves_with_work = [
  /^\/api\/latest\S* (asks|entries|boards|agents|days)\b/, /^\/api\/sessions\S* (news|named)\b/,
  /^\/api\/whiteboard\/chat\S* (changes_count|answers_count|gauges)\b/,
  /^\/api\/workflows\S* (version|cursor)\b/,
]

type Said = {
  items?: { state?: string }[] | null
  runs?: { id?: string; phase?: string }[]
  asks?: { state?: string }[]
} | null

// Where something is still under way: a request not answered, a workflow's run not ended.
export function places_open(view: View): string[] {
  return [...view].flatMap(([address, value]) => {
    const { items, runs, asks } = (value ?? {}) as NonNullable<Said>
    const asked = Array.isArray(items) ? items : []
    const begun = Array.isArray(runs) ? runs : []
    // Those of every board, of which only a few are read whole.
    const all = Array.isArray(asks) ? asks : []
    return [
      ...asked.flatMap(({ state }, at) =>
        states_open.includes(state ?? '') ? [`${address} items ${at} `] : []),
      ...all.flatMap(({ state }, at) =>
        states_open.includes(state ?? '') ? [`${address} asks ${at} `] : []),
      ...begun.flatMap(({ phase }, at) =>
        phase !== undefined && phase !== 'ended' ? [`${address} runs ${at} `] : []),
    ]
  })
}

// An agent at work may ask another meanwhile, and a workflow that was begun brings its agent and
// asks it: whether a place is that of one more in a list than were there before.
function come_since(before: View, place: string, begun: boolean): boolean {
  // It may make a board as well.
  const [, board_at] = /^\/api\/sessions sessions (\d+)$/.exec(place) ?? []
  if (board_at !== undefined) {
    const { sessions = [] } = (before.get('/api/sessions') ?? {}) as { sessions?: unknown[] }
    return Number(board_at) >= sessions.length
  }
  const lists = begun ? 'asked|items|members|crew|agents|messages' : 'asked'
  const pattern = new RegExp(`^(/api/whiteboard/chat\\S*) (${lists})(?: (\\d+))?$`)
  const [, address, list, at] = pattern.exec(place) ?? []
  if (address === undefined) return false
  const had = ((before.get(address) ?? {}) as Record<string, unknown[] | undefined>)[list!]
  return at === undefined ? had === undefined : Number(at) >= (had ?? []).length
}

// The agent of a workflow draws, too: whether a place is that of a shape more, or counts them.
function drawn_since(before: View, place: string): boolean {
  if (/^\/api\/status\S* (shapes_count|agent_revision|document_hash)$/.test(place)) return true
  const [, address, id] = /^(\/api\/drawing\.json\S*) (shape:\S+)$/.exec(place) ?? []
  return address !== undefined && !JSON.stringify(before.get(address) ?? null).includes(`"${id}"`)
}

// Whether a workflow was run since, as its time had come.
function run_since(before: View, after: View): boolean {
  const ids = (view: View) => [...view.values()].flatMap((value) => {
    const { runs } = (value ?? {}) as NonNullable<Said>
    return Array.isArray(runs) ? runs.map(({ id }) => id) : []
  })
  const had = new Set(ids(before))
  return ids(after).some((id) => !had.has(id))
}

// Whether a place may differ between two views, as the work there had not ended yet.
export function unfinished(before: View, after: View): (place: string) => boolean {
  const open = places_open(before)
  const since = run_since(before, after)
  if (open.length === 0 && !since) return () => false
  const begun = since || open.some((start) => start.includes(' runs '))
  return (place) => moves_with_work.some((pattern) => pattern.test(place)) ||
    come_since(before, place, begun) || (begun && drawn_since(before, place)) ||
    (!/ (id|text)$/.test(place) && open.some((start) => place.startsWith(start)))
}
