// A page gets the board back by itself, whichever way the network fails it: nobody has to
// reload. An attempt can hang, as one begun while an iPad's Wi-Fi dozes; a connection can open
// and never be answered; and one held open can die without a word while the iPad sleeps, the
// drawing's and the chat's alike.
// Method: the pad reaches the board through a relay that can fail in each of these ways.

import { expect, test, type Browser, type Page } from './journey'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { segment_points, segments_free } from '../src/shared/ink_points'
import { canvas_editor, canvas_only } from './canvas_editor'
import { held_watch } from './held_watch'
import { sync_gate } from './sync_gate'
import { action_ms, chat_open, ipad_portrait, navigation_ms } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

async function relay(port: number) {
  // `silent`: a new connection is taken and nothing is said on it. `unanswered`: so many of the
  // next live connections open, and then nothing the board says on them arrives.
  const state = { silent: false, held: 0, unanswered: 0, unheard: 0 }
  const open = new Set<net.Socket>()
  const dead = new WeakSet<net.Socket>()
  const forgotten = new WeakSet<net.Socket>()
  const server = net.createServer((near) => {
    open.add(near)
    near.on('close', () => open.delete(near))
    near.on('error', () => near.destroy())

    if (state.silent) return void state.held++

    const far = net.connect(port, '127.0.0.1')
    let opened_only = false

    // The board closes a page it has not heard from. One that is cut off never learns of it.
    const ended = () => void (dead.has(near) || near.destroy())
    far.on('error', ended)
    far.on('close', ended)
    near.on('close', () => far.destroy())
    near.on('data', (bytes) => {
      if (state.unanswered > 0 && /^GET \/sync.*upgrade: websocket/is.test(String(bytes))) {
        state.unanswered--
        opened_only = true
      }

      if (forgotten.has(near)) return void near.resetAndDestroy()

      if (!dead.has(near)) far.write(bytes)
    })
    far.on('data', (bytes) => {
      if (!dead.has(near)) near.write(bytes)

      if (opened_only && !dead.has(near)) {
        dead.add(near)
        state.unheard++
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as net.AddressInfo
  return {
    state,
    origin: `http://127.0.0.1:${address.port}`,
    // Every connection in hand is cut, as a network is when it drops.
    cut: () => open.forEach((socket) => socket.destroy()),

    // Every connection in hand stays open and carries nothing more, as when an iPad slept.
    deaden: () => open.forEach((socket) => dead.add(socket)),

    // The same, but the other side is there and knows nothing of them: it says so to whoever
    // sends something. A page that only waits for an answer is never told.
    forget: () => open.forEach((socket) => void (dead.add(socket), forgotten.add(socket))),
    close: () => {
      open.forEach((socket) => socket.destroy())
      server.close()
    },
  }
}

async function sight_set(page: Page, seen: boolean) {
  await page.evaluate((seen) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !seen })
    Object.defineProperty(document, 'visibilityState', {
      configurable: true, get: () => seen ? 'visible' : 'hidden',
    })
    document.dispatchEvent(new Event('visibilitychange'))
  }, seen)
}

test('a reconnect that hangs is made again by the page, with no reload', async ({
  browser,
  shared_board,
}) => {
  await shared_board.host(async ({ origin, session }) => {
    const way = await relay(Number(new URL(origin).port))
    const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })

    try {
      const pad = await profile.newPage()
      let loads = 0
      pad.on('load', () => loads++)
      await pad.goto(`${way.origin}/s/${session}/draw`)
      await expect(pad.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
      await chat_open(pad)
      const notice = pad.locator('.chat__notice')
      await expect(notice).toHaveCount(0)

      // The network drops, and what comes back takes each new connection and says nothing.
      way.state.silent = true
      way.cut()
      await expect(notice).toContainText('Lost the computer')
      await expect.poll(() => way.state.held).toBeGreaterThan(0)

      // The board can be reached again. The attempt in hand still hangs: only a new one gets
      // through, and the page makes it.
      way.state.silent = false
      await expect(notice).toHaveCount(0, { timeout: 15_000 })
      expect(loads).toBe(1)
    } finally {
      await profile.close()
      way.close()
    }
  })
})

test('a connection that opens and is never answered is made again, with what was drawn', async ({
  browser,
  shared_board,
}) => {
  await shared_board.host(async ({ bound, file: binding, origin, session }) => {
    const way = await relay(Number(new URL(origin).port))
    const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
    const file = path.join(path.dirname(binding), 'few.ts')
    fs.writeFileSync(file, 'export const one = 1')

    try {
      const pad = await profile.newPage()
      let loads = 0
      pad.on('load', () => loads++)
      await pad.goto(`${way.origin}/s/${session}/draw`)
      await expect(pad.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
      await chat_open(pad)
      const notice = pad.locator('.chat__notice')

      // The network drops and is back at once, but the answer to the page's return is lost.
      way.state.unanswered = 1
      way.cut()
      await expect.poll(() => way.state.unheard).toBe(1)

      // What is drawn now, and what the Mac puts on the board now, has no way across.
      const editor = await canvas_editor(pad)
      await editor.evaluate((editor) => {
        editor.createShape({ type: 'geo', x: 40, y: 40, meta: { drawn: 'while dead' } })
      })
      expect(bound('show', '--file', file)).toMatchObject({ code: 'block_shown' })

      // This is what a person cannot tell from a working board: it says nothing is wrong.
      await expect(notice).toHaveCount(0)
      await expect(pad.locator('.board-block' + canvas_only)).toHaveCount(0)

      // The page lets that connection go by itself: both are on both sides, once.
      await expect(pad.locator('.board-block' + canvas_only)).toHaveCount(1, { timeout: 20_000 })
      const held = async () => {
        const drawing = await (await fetch(`${origin}/api/drawing.json?session=${session}`)).text()
        return drawing.split('while dead').length - 1
      }
      await expect.poll(held).toBe(1)
      expect(loads).toBe(1)
    } finally {
      await profile.close()
      way.close()
    }
  })
})

test('a connection that died while the page was out of sight is made again on return', async ({
  browser,
  shared_board,
}) => {
  await shared_board.host(async ({ bound, file: binding, origin, session }) => {
    const way = await relay(Number(new URL(origin).port))
    const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
    const file = path.join(path.dirname(binding), 'few.ts')
    fs.writeFileSync(file, 'export const one = 1')

    try {
      const pad = await profile.newPage()
      let loads = 0
      pad.on('load', () => loads++)
      await pad.goto(`${way.origin}/s/${session}/draw`)
      await expect(pad.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()

      await sight_set(pad, false)
      way.deaden()
      expect(bound('show', '--file', file)).toMatchObject({ code: 'block_shown' })

      // Back in sight, the page finds out at once, not at the library's next slow look.
      await sight_set(pad, true)
      await expect(pad.locator('.board-block' + canvas_only)).toHaveCount(1, { timeout: 8_000 })
      expect(loads).toBe(1)
    } finally {
      await profile.close()
      way.close()
    }
  })
})

test('a question the chat was waiting on when the page went out of sight is asked again', async ({
  browser,
  shared_board,
}) => {
  await shared_board.host(async ({ bound, origin, session }) => {
    const way = await relay(Number(new URL(origin).port))
    const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })

    try {
      const pad = await profile.newPage()
      let loads = 0
      pad.on('load', () => loads++)
      const held = held_watch(pad, (path) =>
        path.startsWith('/api/whiteboard/chat?') && path.includes('wait=1'))
      await pad.goto(`${way.origin}/s/${session}/draw`)
      await chat_open(pad)
      await expect.poll(() => held.some((entry) => entry.text === null)).toBe(true)

      await sight_set(pad, false)
      way.forget()
      const key = '00000000-0000-7000-8000-000000000001'
      const words = 'Said while the iPad slept.'
      const said = bound('say', '--idempotency-key', key, '--message', words)
      expect(said.code).toBe('message_sent')

      await sight_set(pad, true)
      await expect(pad.getByText(words)).toBeVisible({ timeout: 8_000 })
      expect(loads).toBe(1)
    } finally {
      await profile.close()
      way.close()
    }
  })
})

type DrawnSegment = {
  type: string
  path?: string
  points?: { x: number; y: number; z?: number }[]
}

type Drawn = {
  id: string
  type: string
  x: number
  y: number
  props?: { segments?: DrawnSegment[] }
}

const points_a = [[0, 0], [20, 10]] as const
const points_b = [[0, 0], [20, 10], [40, 20]] as const
const points_c = [[0, 0], [20, 10], [40, 20], [70, 35]] as const

const stroke_segments = (points: readonly (readonly [number, number])[]) =>
  segments_free(points.map(([x, y]) => ({ x, y, z: 0.5 })))

const seg_a = stroke_segments(points_a)
const seg_b = stroke_segments(points_b)
const seg_c = stroke_segments(points_c)

async function board_shapes(origin: string, session: string): Promise<Drawn[]> {
  const response = await fetch(`${origin}/api/drawing.json?session=${session}`)
  expect(response.ok).toBe(true)
  return (await response.json()) as Drawn[]
}

async function page_shapes(page: Page): Promise<Drawn[]> {
  const editor = await canvas_editor(page)
  try {
    return await editor.evaluate((editor) =>
      editor.getCurrentPageShapes().map((shape) => ({
        id: shape.id,
        type: shape.type,
        x: shape.x,
        y: shape.y,
        props:
          shape.type === 'draw'
            ? {
                segments: (shape as { props: { segments: DrawnSegment[] } }).props.segments,
              }
            : undefined,
      })),
    )
  } finally {
    await editor.dispose()
  }
}

function summary_of(shapes: readonly Drawn[]) {
  return [...shapes]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((shape) => ({
      id: shape.id,
      x: shape.x,
      ...(shape.type === 'draw'
        ? {
            points: (shape.props?.segments ?? []).flatMap((segment) =>
              segment_points(segment).map(({ x, y }) => [x, y]),
            ),
          }
        : {}),
    }))
}

async function open_pad(browser: Browser) {
  const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  profile.setDefaultTimeout(action_ms)
  profile.setDefaultNavigationTimeout(navigation_ms)
  const pad = await profile.newPage()
  pad.setDefaultTimeout(action_ms)
  pad.setDefaultNavigationTimeout(navigation_ms)
  return { profile, pad }
}

test('a lost push answer keeps offline edits and undos once on reconnect', async ({
  browser,
  shared_board,
}) => {
  await shared_board.host(async ({ origin, session }) => {
    const { profile, pad } = await open_pad(browser)
    try {
      let loads = 0
      pad.on('load', () => loads++)
      const gate = await sync_gate(pad)
      await pad.goto(`${origin}/s/${session}/draw`)
      await expect(pad.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
      await expect.poll(() => gate.state.connects).toBe(1)

      const stroke_id = 'shape:stroke'
      const undo_id = 'shape:undo'
      const offline_id = 'shape:offline'
      const mac = async () => summary_of(await board_shapes(origin, session))
      const local = async () => summary_of(await page_shapes(pad))
      const editor = await canvas_editor(pad)
      try {
        // Drop the Mac's commit answers while the page draws, extends, and makes an earlier edit.
        gate.drop_answers()
        await editor.evaluate(
          (editor, { id, segments }) => {
            editor.markHistoryStoppingPoint('stroke-start')
            editor.createShape({
              id: id as never,
              type: 'draw',
              x: 80,
              y: 120,
              props: { segments, isComplete: true },
            })
          },
          { id: stroke_id, segments: seg_a },
        )
        await expect.poll(mac).toEqual([{ id: stroke_id, x: 80, points: points_a }])
        await expect.poll(() => gate.state.acks_dropped).toBe(1)

        await editor.evaluate(
          (editor, { id, segments }) => {
            editor.markHistoryStoppingPoint('stroke-grow')
            editor.updateShape({ id: id as never, type: 'draw', props: { segments } })
          },
          { id: stroke_id, segments: seg_b },
        )
        await expect.poll(mac).toEqual([{ id: stroke_id, x: 80, points: points_b }])
        await expect.poll(() => gate.state.acks_dropped).toBe(2)

        await editor.evaluate((editor, id) => {
          editor.markHistoryStoppingPoint('before-undo')
          editor.createShape({ id: id as never, type: 'geo', x: 260, y: 120 })
          editor.markHistoryStoppingPoint('after-undo')
        }, undo_id)
        await expect.poll(mac).toEqual([
          { id: stroke_id, x: 80, points: points_b },
          { id: undo_id, x: 260 },
        ])
        await expect.poll(() => gate.state.acks_dropped).toBe(3)

        // Offline: undo the earlier edit and extend the drawing.
        await gate.offline()
        await pad.getByRole('button', { name: 'Undo', exact: true }).click()
        await expect.poll(local).toEqual([{ id: stroke_id, x: 80, points: points_b }])
        await editor.evaluate(
          (editor, { stroke, offline, segments }) => {
            editor.run(() => {
              editor.updateShape({ id: stroke as never, type: 'draw', props: { segments } })
              editor.createShape({ id: offline as never, type: 'geo', x: 340, y: 120 })
            })
          },
          { stroke: stroke_id, offline: offline_id, segments: seg_c },
        )

        const expected = [
          { id: offline_id, x: 340 },
          { id: stroke_id, x: 80, points: points_c },
        ]
        expect(await local()).toEqual(expected)
        gate.reconnect()
        await expect.poll(() => gate.state.connects, { timeout: 10_000 }).toBeGreaterThanOrEqual(2)
        expect(gate.state.last_next_clock).toBeGreaterThanOrEqual(3)
        await expect.poll(mac).toEqual(expected)
        await expect.poll(local).toEqual(expected)
        expect(loads).toBe(1)
      } finally {
        await editor.dispose()
      }
    } finally {
      await profile.close()
    }
  })
})

test(
  'after a lost push answer, another page’s edits stay unless an offline edit touched them',
  async ({ browser, shared_board }) => {
  await shared_board.host(async ({ origin, session }) => {
    const first = await open_pad(browser)
    const second = await open_pad(browser)
    try {
      let loads = 0
      first.pad.on('load', () => loads++)
      const gate = await sync_gate(first.pad)
      await Promise.all([
        first.pad.goto(`${origin}/s/${session}/draw`),
        second.pad.goto(`${origin}/s/${session}/draw`),
      ])
      await Promise.all([
        expect(first.pad.getByRole('button', { name: 'Pen', exact: true })).toBeVisible(),
        expect(second.pad.getByRole('button', { name: 'Pen', exact: true })).toBeVisible(),
      ])
      await expect.poll(() => gate.state.connects).toBe(1)

      const contested_id = 'shape:contested'
      const committed_id = 'shape:committed'
      const stroke_id = 'shape:stroke'
      const undo_id = 'shape:undo'
      const peer_id = 'shape:peer'
      const mac = async () => summary_of(await board_shapes(origin, session))
      const on_first = async () => summary_of(await page_shapes(first.pad))
      const on_second = async () => summary_of(await page_shapes(second.pad))
      const editor1 = await canvas_editor(first.pad)
      const editor2 = await canvas_editor(second.pad)
      try {
        await editor1.evaluate((editor, id) => {
          editor.markHistoryStoppingPoint('contested')
          editor.createShape({ id: id as never, type: 'geo', x: 50, y: 50 })
        }, contested_id)
        await expect.poll(() => gate.state.acks_passed).toBe(1)
        await expect.poll(on_second).toEqual([{ id: contested_id, x: 50 }])

        // Drop commit answers while page 1 draws, extends, creates a shape it will leave alone
        // offline, and creates an earlier edit it will undo offline.
        gate.drop_answers()
        await editor1.evaluate(
          (editor, { id, segments }) => {
            editor.markHistoryStoppingPoint('stroke-start')
            editor.createShape({
              id: id as never,
              type: 'draw',
              x: 80,
              y: 120,
              props: { segments, isComplete: true },
            })
          },
          { id: stroke_id, segments: seg_a },
        )
        await expect.poll(() => gate.state.acks_dropped).toBe(1)

        await editor1.evaluate(
          (editor, { stroke, committed, segments }) => {
            editor.markHistoryStoppingPoint('stroke-and-committed')
            editor.run(() => {
              editor.updateShape({ id: stroke as never, type: 'draw', props: { segments } })
              editor.createShape({ id: committed as never, type: 'geo', x: 100, y: 120 })
            })
          },
          { stroke: stroke_id, committed: committed_id, segments: seg_b },
        )
        await expect.poll(() => gate.state.acks_dropped).toBe(2)

        await editor1.evaluate((editor, id) => {
          editor.markHistoryStoppingPoint('before-undo')
          editor.createShape({ id: id as never, type: 'geo', x: 260, y: 120 })
          editor.markHistoryStoppingPoint('after-undo')
        }, undo_id)
        await expect.poll(() => gate.state.acks_dropped).toBe(3)
        await expect.poll(on_second).toEqual([
          { id: committed_id, x: 100 },
          { id: contested_id, x: 50 },
          { id: stroke_id, x: 80, points: points_b },
          { id: undo_id, x: 260 },
        ])

        // Offline on page 1: undo `undo_id`, extend `stroke_id`, and move `contested_id`.
        await gate.offline()
        await first.pad.getByRole('button', { name: 'Undo', exact: true }).click()
        await expect.poll(on_first).toEqual([
          { id: committed_id, x: 100 },
          { id: contested_id, x: 50 },
          { id: stroke_id, x: 80, points: points_b },
        ])
        await editor1.evaluate(
          (editor, { stroke, contested, segments }) => {
            editor.run(() => {
              editor.updateShape({ id: stroke as never, type: 'draw', props: { segments } })
              editor.updateShape({ id: contested as never, type: 'geo', x: 300 })
            })
          },
          { stroke: stroke_id, contested: contested_id, segments: seg_c },
        )

        // Meanwhile page 2 edits `committed_id` (untouched offline), adds `peer_id`, and moves
        // `contested_id` (which page 1's unsent offline edit also moved).
        await editor2.evaluate(
          (editor, { committed, contested, peer }) => {
            editor.run(() => {
              editor.updateShape({ id: committed as never, type: 'geo', x: 400 })
              editor.createShape({ id: peer as never, type: 'geo', x: 500, y: 120 })
              editor.updateShape({ id: contested as never, type: 'geo', x: 200 })
            })
          },
          { committed: committed_id, contested: contested_id, peer: peer_id },
        )
        await expect.poll(mac).toEqual([
          { id: committed_id, x: 400 },
          { id: contested_id, x: 200 },
          { id: peer_id, x: 500 },
          { id: stroke_id, x: 80, points: points_b },
          { id: undo_id, x: 260 },
        ])

        const pushes_before = gate.state.pushes.length
        gate.reconnect()
        await expect.poll(() => gate.state.connects, { timeout: 10_000 }).toBeGreaterThanOrEqual(2)
        expect(gate.state.last_next_clock).toBeGreaterThanOrEqual(3)

        const expected = [
          { id: committed_id, x: 400 },
          { id: contested_id, x: 300 },
          { id: peer_id, x: 500 },
          { id: stroke_id, x: 80, points: points_c },
        ]
        await expect.poll(mac).toEqual(expected)
        await expect.poll(on_first).toEqual(expected)
        await expect.poll(on_second).toEqual(expected)
        const replayed = gate.state.pushes.slice(pushes_before)
        expect(replayed.length).toBeGreaterThan(0)
        expect(replayed.every((diff) => !(committed_id in diff))).toBe(true)
        expect(loads).toBe(1)
      } finally {
        await editor1.dispose()
        await editor2.dispose()
      }
    } finally {
      await Promise.all([first.profile.close(), second.profile.close()])
    }
  })
})
