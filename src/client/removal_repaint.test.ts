import { expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { removal_repaint_install, repaint_layer } from './removal_repaint'

type Changes = { removed: Record<string, unknown> }

function board() {
  const canvas = { style: { willChange: '' } }
  const waiting = new Map<number, () => void>()
  let listener: ((entry: { changes: Changes }) => void) | null = null
  let handles = 0
  const editor = {
    getContainer: () => canvas,
    store: {
      listen(run: (entry: { changes: Changes }) => void) {
        listener = run
        return () => void (listener = null)
      },
    },
  } as unknown as Pick<Editor, 'getContainer' | 'store'>
  const frames = {
    request(run: () => void) {
      waiting.set((handles += 1), run)
      return handles
    },
    cancel: (handle: number) => void waiting.delete(handle),
  }
  return {
    canvas,
    editor,
    frames,
    waiting,
    remove: (...ids: string[]) =>
      listener?.({ changes: { removed: Object.fromEntries(ids.map((id) => [id, {}])) } }),
    frame() {
      const runs = [...waiting.values()]
      waiting.clear()

      for (const run of runs) run()
    },
  }
}

test('a removed stroke repaints the canvas after its nodes leave, then lets go', () => {
  const { canvas, editor, frames, waiting, remove, frame } = board()
  const stop = removal_repaint_install(editor, true, frames)
  remove('shape:a')

  expect(canvas.style.willChange).toBe('')
  frame()
  expect(canvas.style.willChange).toBe(repaint_layer)
  frame()
  expect(canvas.style.willChange).toBe('')
  expect(waiting.size).toBe(0)

  remove('shape:b')
  remove('shape:c')
  expect(waiting.size).toBe(1)
  frame()
  frame()
  expect(canvas.style.willChange).toBe('')
  stop()
})

test('only a removed shape asks for it, and uninstalling leaves no layer behind', () => {
  const { canvas, editor, frames, waiting, remove, frame } = board()
  const stop = removal_repaint_install(editor, true, frames)
  remove('instance_page_state:page', 'pointer:pointer')
  remove()
  expect(waiting.size).toBe(0)
  remove('shape:a')
  frame()
  expect(canvas.style.willChange).toBe(repaint_layer)
  stop()
  expect(canvas.style.willChange).toBe('')
  expect(waiting.size).toBe(0)
  remove('shape:b')
  expect(waiting.size).toBe(0)
})

test('a browser that clears removed ink itself is left alone', () => {
  const { canvas, editor, frames, waiting, remove } = board()
  const stop = removal_repaint_install(editor, false, frames)
  remove('shape:a')
  expect(waiting.size).toBe(0)
  expect(canvas.style.willChange).toBe('')
  stop()
})
