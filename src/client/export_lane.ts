// One drawing at a time per editor. Its stage preview, the open list and the idle keeper
// each await one export. A departed editor never blocks its successor.
import { react, type TLStore } from 'tldraw'
import { assert } from '../shared/assert'

// Membership in the map is ownership of the one running export. The
// remaining slots hold cancellable waiters in order.
type Lane = Set<() => void>
const lanes = new WeakMap<object, Lane>()
const exports_max = 3

function queue(lane: Lane, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      if (lane.delete(begin)) reject(signal?.reason)
    }
    const begin = () => {
      signal?.removeEventListener('abort', cancel)
      assert(lane.delete(begin), 'only a waiting export can begin')
      resolve()
    }
    lane.add(begin)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

export async function export_lane<T>(
  run: () => Promise<T>,
  editor: object,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted()
  let lane = lanes.get(editor)
  if (lane) {
    if (lane.size + 1 >= exports_max) throw new Error('All drawing exports are busy.')
    await queue(lane, signal)
  } else {
    lane = new Set()
    lanes.set(editor, lane)
  }
  try {
    signal?.throwIfAborted()
    return await run()
  } finally {
    const next = lane.values().next().value
    if (next) next()
    else lanes.delete(editor)
  }
}

// Store listeners coalesce changes until the next frame. An add followed by Undo
// disappears from that diff even if a preview captured the add in between. Observe
// document transactions synchronously, without treating pointer or camera changes
// as edits. Both the stage and page pictures use the same boundary.
export function preview_changes(store: TLStore, changed: () => void) {
  const clocks = Array.from(store.scopedTypes.document, (type) => store.query.filterHistory(type))
  let listening = false
  return react('preview edits', () => {
    for (const clock of clocks) clock.get()
    if (listening) changed()
    listening = true
  })
}
