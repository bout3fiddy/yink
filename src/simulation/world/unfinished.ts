import type { View } from './views'

const states_open = ['queued', 'received', 'working']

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

export function places_open(view: View): string[] {
  return [...view].flatMap(([address, value]) => {
    const { items, runs, asks } = (value ?? {}) as NonNullable<Said>
    const asked = Array.isArray(items) ? items : []
    const begun = Array.isArray(runs) ? runs : []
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

function come_since(before: View, place: string, begun: boolean): boolean {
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

function drawn_since(before: View, place: string): boolean {
  if (/^\/api\/status\S* (shapes_count|agent_revision|document_hash)$/.test(place)) return true
  const [, address, id] = /^(\/api\/drawing\.json\S*) (shape:\S+)$/.exec(place) ?? []
  return address !== undefined && !JSON.stringify(before.get(address) ?? null).includes(`"${id}"`)
}

function run_since(before: View, after: View): boolean {
  const ids = (view: View) => [...view.values()].flatMap((value) => {
    const { runs } = (value ?? {}) as NonNullable<Said>
    return Array.isArray(runs) ? runs.map(({ id }) => id) : []
  })
  const had = new Set(ids(before))
  return ids(after).some((id) => !had.has(id))
}

export function unfinished(before: View, after: View): (place: string) => boolean {
  const open = places_open(before)
  const since = run_since(before, after)
  if (open.length === 0 && !since) return () => false
  const begun = since || open.some((start) => start.includes(' runs '))
  return (place) => moves_with_work.some((pattern) => pattern.test(place)) ||
    come_since(before, place, begun) || (begun && drawn_since(before, place)) ||
    (!/ (id|text)$/.test(place) && open.some((start) => place.startsWith(start)))
}
