// The list of pages draws a picture of each page while it is open: those in view first, then the
// rest in the list's order, and nothing more once it closes. Drawing ten pages in a row held a
// phone's list for five seconds while it was in use.

import { expect, test } from 'bun:test'
import { Box, type Editor } from 'tldraw'
import { PageThumbs } from './page_thumbs'

// A stand-in for the editor: pages with one shape each, and pictures drawn when released.
function editor_fake(pages: string[]) {
  const drawn: string[] = []
  const waiting: (() => void)[] = []
  let held = false
  const editor = {
    store: { listen: () => () => {}, get: () => undefined },
    getPages: () => pages.map((id) => ({ id })),
    getPage: (id: string) => (pages.includes(id) ? { id } : undefined),
    getSortedChildIdsForParent: (page: string) => [`shape:${page}`],
    getShapeMaskedPageBounds: () => new Box(0, 0, 100, 100),
    toImage: (ids: string[]) => {
      drawn.push(ids[0]!.replace('shape:', ''))
      const image = { blob: new Blob(['png']) }
      if (!held) return Promise.resolve(image)
      return new Promise((resolve) => waiting.push(() => resolve(image)))
    },
  }
  const hold = (holding: boolean) => (held = holding)
  const release = () => waiting.splice(0).forEach((resolve) => resolve())
  return { editor: editor as unknown as Editor, drawn, hold, release }
}

// Lets every picture in hand finish and each turn between pictures pass.
async function turns() {
  for (let n = 0; n < 50; n++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const oldest_first = ['page:a', 'page:b', 'page:c', 'page:d', 'page:e']
const newest_first = [...oldest_first].reverse()

test('pages in view are drawn first, then the rest in the order of the list', async () => {
  const board = editor_fake(oldest_first)
  const thumbs = new PageThumbs(board.editor)
  const close = thumbs.open(newest_first)
  thumbs.view('page:b', true)
  thumbs.view('page:a', true)
  await turns()
  expect(board.drawn).toEqual(['page:e', 'page:b', 'page:a', 'page:d', 'page:c'])
  expect([...thumbs.shots.get().keys()].sort()).toEqual(oldest_first)
  close()
  thumbs.dispose()
})

test('drawing stops as the list closes, and goes on from there when it opens again', async () => {
  const board = editor_fake(oldest_first)
  const thumbs = new PageThumbs(board.editor)
  board.hold(true)
  const close = thumbs.open(newest_first)
  close()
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
