// One drawing at a time per editor. Its stage preview, the open list and the idle keeper
// each await one export. A departed editor never blocks its successor.
import { react, type TLStore } from 'tldraw'
import { assert } from '../shared/assert'

type Lane = { last: Promise<void>; waiting: number }
const lanes = new WeakMap<object, Lane>()
const exports_max = 3

export async function export_lane<T>(
  run: () => Promise<T>,
  editor: object,
  signal?: AbortSignal,
): Promise<T> {
  const lane = lanes.get(editor) ?? { last: Promise.resolve(), waiting: 0 }
  if (lane.waiting >= exports_max) throw new Error('All drawing exports are busy.')

  const ahead = lane.waiting > 0 ? lane.last : null
  let release = () => {}
  lane.last = new Promise<void>((done) => (release = done))
  lane.waiting++
  lanes.set(editor, lane)
  try {
    if (ahead) await ahead
    signal?.throwIfAborted()
    return await run()
  } finally {
    assert(lane.waiting > 0, 'each export leaves once')
    lane.waiting--
    if (lane.waiting === 0) lanes.delete(editor)
    release()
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
