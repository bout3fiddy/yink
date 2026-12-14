// The list of pages draws a picture of each page while it is open: those in view first, then the
// rest in the list's order, and nothing more once it closes. Drawing ten pages in a row held a
// phone's list for five seconds while it was in use.

import { expect, test } from 'bun:test'
import { Box, type Editor } from 'tldraw'
import { PageThumbs } from './page_thumbs'

// A stand-in for the editor: one shape per page by default, pictures drawn when released.
function editor_fake(
  pages: string[],
  children = (page: string) => [`shape:${page}`],
  measure: (id: string) => Box = () => new Box(0, 0, 100, 100),
) {
  const drawn: string[] = []
  const signals: AbortSignal[] = []
  const waiting: (() => void)[] = []
  let held = false
  const editor = {
    store: { listen: () => () => {}, get: () => undefined },
    getPages: () => pages.map((id) => ({ id })),
    getPage: (id: string) => (pages.includes(id) ? { id } : undefined),
    getSortedChildIdsForParent: children,
    getShapeMaskedPageBounds: measure,
    toImage: (ids: string[], options: { signal: AbortSignal }) => {
      drawn.push(ids[0]!.replace('shape:', ''))
      signals.push(options.signal)
      const image = { blob: new Blob(['png']) }
      if (!held) return Promise.resolve(image)
      return new Promise((resolve) => waiting.push(() => resolve(image)))
    },
  }
  const hold = (holding: boolean) => (held = holding)
  const release = () => waiting.splice(0).forEach((resolve) => resolve())
  return { editor: editor as unknown as Editor, drawn, signals, hold, release }
}

// Each cold shape takes three milliseconds. The editor keeps the bounds once measured.
function slow_page(ids: () => string[]) {
  const pages = ['page:a']
  let time_ms = 0
  const now_ms = () => time_ms
  const measured = new Set<string>()
  const board = editor_fake(pages, ids, (id) => {
    if (!measured.has(id)) time_ms += 3
    measured.add(id)
    return new Box(0, 0, 100, 100)
  })
  const thumbs = new PageThumbs(board.editor, now_ms)
  return { pages, thumbs, drawn: board.drawn, now_ms }
}

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

// Lets every picture in hand finish and each turn between pictures pass.
async function turns() {
  for (let n = 0; n < 50; n++) await turn()
}

const oldest_first = ['page:a', 'page:b', 'page:c', 'page:d', 'page:e']
const newest_first = [...oldest_first].reverse()

test('pages in view are drawn first, then the rest in the order of the list', async () => {
  const board = editor_fake(oldest_first)
  const thumbs = new PageThumbs(board.editor, () => 0)
  const close = thumbs.open(newest_first)
  expect(board.drawn).toEqual(['page:e'])
  thumbs.view('page:b', true)
  thumbs.view('page:a', true)
  await turns()
  expect(board.drawn).toEqual(['page:e', 'page:b', 'page:a', 'page:d', 'page:c'])
  expect([...thumbs.shots.get().keys()].sort()).toEqual(oldest_first)
  close()
  thumbs.dispose()
})

test('closing a list interrupts a slow page without keeping a blank picture', async () => {
  const ids = ['shape:page:a', 'shape:b', 'shape:c']
  const { pages, thumbs, drawn, now_ms } = slow_page(() => ids)
  const close = thumbs.open(pages)
  expect(now_ms()).toBe(6)
  expect(drawn).toEqual([])
  close()
  await turn()
  expect(now_ms()).toBe(6)
  expect(thumbs.shots.get().size).toBe(0)

  const close_again = thumbs.open(pages)
  await turn()
  expect(drawn).toEqual(pages)
  expect(thumbs.shots.get().get('page:a')).toStartWith('blob:')
  close_again()
  thumbs.dispose()
})

test('the picture uses the shapes on the page after a turn for edits', async () => {
  let ids = ['shape:before', 'shape:other']
  const { pages, thumbs, drawn } = slow_page(() => ids)
  const close = thumbs.open(pages)
  expect(drawn).toEqual([])
  ids = ['shape:after']
  await turn()
  expect(drawn).toEqual(['after'])
  close()
  thumbs.dispose()
})

test('drawing stops as the list closes, and goes on from there when it opens again', async () => {
  const board = editor_fake(oldest_first)
  const thumbs = new PageThumbs(board.editor)
  board.hold(true)
  const close = thumbs.open(newest_first)
  expect(board.signals[0]!.aborted).toBe(false)
  close()
  expect(board.signals[0]!.aborted).toBe(true)
  board.release()
  await turns()
  expect(board.drawn).toEqual(['page:e'])

  board.hold(false)
  const close_again = thumbs.open(newest_first)
  await turns()
  expect(board.drawn).toEqual(newest_first)
  close_again()

  // Every picture is kept: opening the list once more draws nothing.
  const close_last = thumbs.open(newest_first)
  await turns()
  expect(board.drawn).toEqual(newest_first)
  close_last()
  thumbs.dispose()
})
