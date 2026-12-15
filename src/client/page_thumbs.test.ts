// The list of pages draws a picture of each page while it is open: those in view first, then the
// rest in the list's order, and nothing more once it closes. Drawing ten pages in a row held a
// phone's list for five seconds while it was in use.

import { expect, test } from 'bun:test'
import {
  atom,
  Box,
  createShapeId,
  createTLSchema,
  createTLStore,
  PageRecordType,
  type Editor,
  type IndexKey,
  type TLShape,
} from 'tldraw'
import { export_lane } from './export_lane'
import { PageThumbs } from './page_thumbs'
import type { PageShotsIO } from './page_shots'

// A stand-in for the editor: one shape per page by default, pictures drawn when released.
function editor_fake(
  pages: string[],
  children = (page: string) => [`shape:${page}`],
  measure: (id: string) => Box = () => new Box(0, 0, 100, 100),
) {
  const revision = atom('test edit', 0)
  const drawn: string[] = []
  const signals: AbortSignal[] = []
  const waiting: (() => void)[] = []
  let held = false
  let change = (_changes: object) => {}
  const editor = {
    store: {
      scopedTypes: { document: new Set(['shape']) },
      query: { filterHistory: () => revision },
      listen(listener: (entry: object) => void) {
        change = listener
        return () => (change = () => {})
      },
      get: () => undefined,
    },
    getCurrentPageId: () => pages.at(-1),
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
  const edit = (typeName = 'shape') => {
    revision.update((value) => value + 1)
    const record = { typeName, parentId: pages[0] }
    change({ changes: { added: { item: record }, updated: {}, removed: {} } })
  }
  return { editor: editor as unknown as Editor, drawn, signals, hold, release, edit }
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
  for (let n = 0; n < 10; n++) await turn()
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

test('cold bounds yield to input before another batch, even when timers are busy', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  const priorities: string[] = []
  let resume!: () => void
  const waiting = new Promise<void>((done) => { resume = done })
  const postTask = (task: () => void, options: { priority: string }) => {
    priorities.push(options.priority)
    return waiting.then(task)
  }
  Object.defineProperty(globalThis, 'scheduler', {
    configurable: true, value: { postTask },
  })
  const ids = ['shape:page:a', 'shape:b', 'shape:c']
  const { pages, thumbs, drawn, now_ms } = slow_page(() => ids)
  const close = thumbs.open(pages)
  try {
    expect(priorities).toEqual(['background'])
    expect(now_ms()).toBe(6)
    expect(drawn).toEqual([])
  } finally {
    close()
    resume()
    await waiting
    if (descriptor) Object.defineProperty(globalThis, 'scheduler', descriptor)
    else Reflect.deleteProperty(globalThis, 'scheduler')
    thumbs.dispose()
  }
  expect(now_ms()).toBe(6)
  expect(drawn).toEqual([])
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

const page = 'page:a'
const hash_a = 'a'.repeat(16)
const hash_b = 'b'.repeat(16)
const address = (page: string, hash: string) => '/api/page-shots?' + page + hash

function pictures(pages = [page]) {
  const board = editor_fake(pages)
  const current = new Map(pages.map((id) => [id, hash_a]))
  const offered = new Map<string, string>()
  const uploads: string[] = []
  const io: PageShotsIO = {
    hashes: () => current,
    address,
    offered: async () => offered,
    give: async (id, hash) => {
      uploads.push(id + hash)
      offered.set(id, hash)
      return true
    },
  }
  const thumbs = new PageThumbs(board.editor, undefined, io)
  return { ...board, thumbs, io, current, offered, uploads }
}

for (const mode of ['list', 'keeper']) {
  test(mode + ' leaves a failed export due on the next visit, with no blank upload', async () => {
    const { editor, thumbs, drawn, uploads } = pictures()
    const original = editor.toImage
    let failures = 0
    editor.toImage = async () => {
      failures++
      throw new Error('Drawing not mounted')
    }
    const stop = mode === 'list' ? thumbs.open([page]) : thumbs.board_keep(async () => {})
    await turns()
    expect(uploads).toEqual([])
    expect(failures).toBe(1)
    stop()
    editor.toImage = original
    const close = thumbs.open([page])
    await turns()
    expect(drawn).toEqual([page])
    expect(uploads).toEqual([page + hash_a])
    close()
    thumbs.dispose()
  })
}

test('a current picture needs no export and a missing file is drawn here once', async () => {
  const { thumbs, offered, drawn } = pictures()
  offered.set(page, hash_a)
  const close = thumbs.open([page])
  await turns()
  expect(drawn).toEqual([])
  expect(thumbs.shots.get().get(page)).toBe(address(page, hash_a))
  thumbs.missing(page, address(page, hash_a))
  await turns()
  expect(drawn).toEqual([page])
  expect(thumbs.shots.get().get(page)).toStartWith('blob:')
  close()
  thumbs.dispose()
})

test('old hosts, guests and unavailable offers draw locally and never try to upload', async () => {
  const { thumbs, io, drawn, uploads } = pictures()
  io.offered = async () => null
  const close = thumbs.open([page])
  await turns()
  close()
  thumbs.dispose()
  expect(drawn).toEqual([page])
  expect(uploads).toEqual([])
})

for (const mode of ['list', 'keeper']) {
  for (const wait of ['offer', 'draw', 'upload']) {
    test(mode + ' aborts at departure during ' + wait, async () => {
      const { thumbs, io, hold, release, uploads, drawn } = pictures()
      let signal: AbortSignal | undefined
      if (wait === 'offer') {
        io.offered = async (gone) => {
          signal = gone
          return null
        }
      }
      if (wait === 'draw') hold(true)
      if (wait === 'upload') {
        io.give = async (_, hash, __, gone) => {
          signal = gone
          uploads.push(hash)
          return false
        }
      }
      const close = mode === 'list' ? thumbs.open([page]) : thumbs.board_keep(async () => {})
      await turns()
      close()
      thumbs.dispose()
      release()
      await turns()
      if (wait !== 'draw') expect(signal?.aborted).toBe(true)
      if (wait === 'draw') expect(drawn).toEqual([page])
      expect(uploads.length).toBe(wait === 'upload' ? 1 : 0)
      expect(thumbs.shots.get().size).toBe(0)
    })
  }
}

for (const wait of ['draw', 'upload']) {
  test('an edit during ' + wait + ' leaves the new revision due', async () => {
    const { thumbs, io, hold, release, uploads, current, edit } = pictures()
    let finish = () => {}
    if (wait === 'draw') hold(true)
    io.give = async (_, hash) => {
      uploads.push(hash)
      if (hash === hash_a) await new Promise<void>((done) => (finish = done))
      return false
    }
    const stop = thumbs.board_keep(async () => {})
    await turns()
    current.set(page, hash_b)
    edit()
    hold(false)
    release()
    finish()
    await turns()
    stop()
    thumbs.dispose()
    expect(uploads).toEqual(wait === 'draw' ? [hash_b] : [hash_a, hash_b])
  })
}

test('the keeper starts at the front and never repeats a refused revision', async () => {
  const { thumbs, io, drawn, edit } = pictures(oldest_first)
  io.give = async () => false
  const stop = thumbs.board_keep(async () => {})
  await turns()
  edit()
  await turns()
  stop()
  thumbs.dispose()
  expect(drawn).toEqual(['page:e', ...oldest_first.slice(0, -1)])
})

for (const kind of ['shape', 'asset', 'binding', 'document']) {
  test(kind + ' changes invalidate even a previously shown picture', async () => {
    const { thumbs, offered, current, edit, uploads } = pictures()
    offered.set(page, hash_a)
    const close = thumbs.open([page])
    await turns()
    close()
    current.set(page, hash_b)
    edit(kind)
    const again = thumbs.open([page])
    await turns()
    again()
    thumbs.dispose()
    expect(uploads).toEqual([page + hash_b])
  })
}

test('a late response for an old picture cannot replace a newer one', async () => {
  const { thumbs, offered, current, edit, drawn } = pictures()
  offered.set(page, hash_a)
  const close = thumbs.open([page])
  await turns()
  close()
  current.set(page, hash_b)
  offered.set(page, hash_b)
  edit()
  const again = thumbs.open([page])
  await turns()
  thumbs.missing(page, address(page, hash_a))
  await turns()
  expect(thumbs.shots.get().get(page)).toBe(address(page, hash_b))
  expect(drawn).toEqual([])
  again()
  thumbs.dispose()
})

test('a concurrent edit also invalidates a local draw when no hashes are shared', async () => {
  const { thumbs, io, drawn, edit, hold, release, uploads } = pictures()
  io.offered = async () => null
  hold(true)
  const close = thumbs.open([page])
  await turns()
  expect(drawn).toEqual([page])
  edit()
  hold(false)
  release()
  await turns()
  close()
  thumbs.dispose()
  expect(drawn).toEqual([page, page])
  expect(uploads).toEqual([])
})

for (const mode of ['list', 'keeper']) {
  test(mode + ' rejects intermediate pixels after an edit and undo', async () => {
    const { thumbs, hold, release, edit, current, uploads, drawn } = pictures()
    hold(true)
    const stop = mode === 'list' ? thumbs.open([page]) : thumbs.board_keep(async () => {})
    await turns()
    current.set(page, hash_b)
    edit()
    current.set(page, hash_a)
    edit()
    release()
    await turns()
    expect(uploads).toEqual([])
    expect(thumbs.shots.get().size).toBe(0)
    expect(drawn).toEqual([page, page])
    hold(false)
    release()
    await turns()
    expect(uploads).toEqual([page + hash_a])
    stop()
    thumbs.dispose()
  })
}

test('one store frame cannot publish an added then removed shape', async () => {
  const store = createTLStore({ schema: createTLSchema() })
  const record: TLShape = {
    typeName: 'shape',
    type: 'group',
    id: createShapeId('transient'),
    index: 'a1' as IndexKey,
    parentId: PageRecordType.createId('a'),
    props: {},
    meta: {},
    x: 0,
    y: 0,
    rotation: 0,
    opacity: 1,
    isLocked: false,
  }
  const { editor, io, uploads, thumbs: unused } = pictures()
  unused.dispose()
  const scope = globalThis as typeof globalThis & { __FORCE_RAF_IN_TESTS__?: boolean }
  const keys = ['requestAnimationFrame', '__FORCE_RAF_IN_TESTS__']
  const old = keys.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  const frames: FrameRequestCallback[] = []
  scope.__FORCE_RAF_IN_TESTS__ = true
  scope.requestAnimationFrame = (run) => frames.push(run)
  io.hashes = () => new Map([[page, store.has(record.id) ? hash_b : hash_a]])
  const real = { ...editor, store } as Editor
  const thumbs = new PageThumbs(real, undefined, io)
  let resume = () => {}
  const held = export_lane(() => new Promise<void>((done) => (resume = done)), real)
  const captured: boolean[] = []
  real.toImage = async () => {
    captured.push(store.has(record.id))
    store.remove([record.id])
    return { blob: new Blob(['png']), width: 1, height: 1 }
  }
  const close = thumbs.open([page])
  try {
    await Promise.resolve()
    store.put([record])
    resume()
    await held
    await turns()
    expect(uploads).toHaveLength(1)
    expect(captured.at(-1)).toBe(false)
  } finally {
    close()
    for (const run of frames.splice(0)) run(performance.now())
    thumbs.dispose()
    store.dispose()
    for (const [index, name] of keys.entries()) {
      const was = old[index]
      if (was) Object.defineProperty(globalThis, name, was)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

for (const mode of ['list', 'keeper']) {
  for (const kind of ['shape', 'asset', 'binding', 'document']) {
    test(mode + ' stops rendering at the first ' + kind + ' edit', async () => {
      const { thumbs, hold, release, edit, signals, uploads, current } = pictures()
      hold(true)
      const stop = mode === 'list' ? thumbs.open([page]) : thumbs.board_keep(async () => {})
      try {
        await turns()
        const drawing = signals[0]!
        expect(drawing.aborted).toBe(false)
        current.set(page, hash_b)
        edit(kind)
        expect(drawing.aborted).toBe(true)
        hold(false)
        release()
        await turns()
        expect(uploads).toEqual([page + hash_b])
        expect(signals).toHaveLength(2)
      } finally {
        stop()
        release()
        thumbs.dispose()
      }
    })
  }
}
