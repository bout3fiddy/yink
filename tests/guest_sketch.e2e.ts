// A guest plays the board's living sketch on their own phone: they see it move, a mark they
// draw inside its gathering area joins the game on their screen and on the owner's, and a mark
// too large for it is left out rather than stopping it.
//
// Run: bun run build && bunx playwright test tests/guest_sketch.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import os from 'node:os'
import { generation_header } from '../src/shared/generation'
import { segments_free } from '../src/shared/ink_points'
import { camera_rested, canvas_editor } from './canvas_editor'
import { fit, host, painted } from './script_board'
import { board_linked, ipad_landscape, scan } from './whiteboard_board'

test.use({ trace: 'off' })

const phone = { width: 390, height: 844 }
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

function network_origin(scanned: URL): string {
  const address = Object.values(os.networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .find((entry) => entry.family === 'IPv4' && !entry.internal)

  if (address === undefined) throw Error('This computer has no address but loopback.')

  return `${scanned.protocol}//${address.address}:${scanned.port}`
}

async function post(page: Page, path: string, body: unknown) {
  return page.evaluate(
    async ([to, sent, header]) => {
      const generation = document.documentElement.dataset.boardGeneration ?? ''
      const res = await fetch(to as string, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [header]: generation },
        body: JSON.stringify(sent),
      })
      return { status: res.status, body: await res.json().catch(() => null) }
    },
    [path, body, generation_header] as const,
  )
}

test('a guest plays a living sketch and the marks they draw join it', async ({ browser }) => {
  await board_linked(browser, async (board) => {
    const { ipad, stage, cli, session } = board
    expect(cli('feature-on', '--name', 'multiplayer')).toMatchObject({
      code: 'feature_on',
    })
    const scanned = await scan(stage)
    const origin = network_origin(scanned)
    await ipad.setViewportSize(ipad_landscape)
    await ipad.goto(`${origin}/s/${session}/draw${scanned.search}`)

    const h = host(board)
    const source = `
      board.on('scene', (shapes) => {
        const area = shapes.find((s) => s.role === 'Area')
        const dot = shapes.find((s) => s.role === 'Dot')
        board.label(area.id, shapes.filter((s) => s.role === 'Ink').length + ' marks')
        board.pose([{ id: dot.id, x: dot.x + 60, y: dot.y }])
      })
    `
    const made = h.edit(h.read(), {
      adds: [
        {
          id: 'shape:new-area',
          type: 'geo',
          x: 100,
          y: 160,
          props: { geo: 'rectangle', w: 420, h: 300 },
          meta: { fixture: 'area' },
        },
        {
          id: 'shape:new-dot',
          type: 'geo',
          x: 600,
          y: 160,
          props: { geo: 'ellipse', w: 60, h: 60 },
          meta: { fixture: 'dot' },
        },
        {
          id: 'shape:new-cap',
          type: 'text',
          x: 100,
          y: 60,
          props: { text: 'Gather', font: 'sans', size: 'l', autoSize: true },
          meta: {
            fixture: 'Script',
            sketch: {
              action: 'Play',
              source,
              roles: { Area: ['shape:new-area'], Dot: ['shape:new-dot'] },
              gather: { Ink: 'Area' },
            },
          },
        },
      ],
    })
    expect(made.code, made.message).toBe('edit_written')
    const scene = h.read()

    // The owner names themself and makes an invite; the guest knocks and is let in.
    expect((await post(ipad, '/api/multiplayer/name', { name: 'Maya' })).status).toBe(200)
    const invite = await post(ipad, `/api/multiplayer/invite?session=${session}`, {})
    expect(invite.status).toBe(200)
    const link = new URL(invite.body.url)
    const guest_ctx = await browser.newContext({ viewport: phone })
    const guest = await guest_ctx.newPage()
    try {
      await guest.goto(`${origin}${link.pathname}${link.search}`)
      await guest.getByRole('textbox', { name: 'Your name' }).fill('Sam')
      const knocked = guest.waitForResponse((res) => res.url().endsWith('/api/multiplayer/knock'))
      await guest.getByRole('button', { name: 'Ask to join' }).click()
      const knock = await (await knocked).json()
      const admitted = await post(ipad, `/api/multiplayer/admit?session=${session}`, {
        knock_id: knock.id,
      })
      expect(admitted.status).toBe(200)
      await expect(guest.locator('.mp-guest-bar__badge')).toHaveText('Guest')

      // Both screens play the sketch, each its own copy.
      await fit(ipad, scene)
      await button(ipad, 'Play').press('Enter')
      await expect(ipad.locator('.sketch__label')).toHaveText(['0 marks'])
      // The guest's page may still be settling after it was let in: fit once it holds still.
      await expect
        .poll(async () => {
          try {
            await (
              await canvas_editor(guest)
            ).evaluate((editor) => {
              editor.zoomToFit({ animation: { duration: 0 } })
            })
            return true
          } catch {
            return false
          }
        })
        .toBe(true)
      await camera_rested(guest)
      await button(guest, 'Play').press('Enter')
      await expect(guest.locator('.sketch__label')).toHaveText(['0 marks'])
      const moved = (page: Page) =>
        painted(page, scene, 'dot').evaluate((el) => (el as HTMLElement).style.translate)
      await expect.poll(() => moved(guest)).not.toBe('')

      // The guest draws a stroke inside the area: it counts on their screen and the owner's.
      const box = (await painted(guest, scene, 'area').boundingBox())!
      const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2]
      await guest.mouse.move(cx - 40, cy)
      await guest.mouse.down()
      for (let k = 1; k <= 8; k++) await guest.mouse.move(cx - 40 + k * 10, cy + (k % 2) * 6)
      await guest.mouse.up()
      await expect(guest.locator('.sketch__label')).toHaveText(['1 marks'])
      await expect(ipad.locator('.sketch__label')).toHaveText(['1 marks'])

      // One stroke of more points than a sketch may read is left out, and the game goes on.
      const points = Array.from({ length: 9000 }, (_, k) => ({ x: k % 300, y: k / 45, z: 0.5 }))
      const segments = segments_free(points)
      await (
        await canvas_editor(guest)
      ).evaluate((editor, segments) => {
        editor.createShape({
          type: 'draw',
          x: 160,
          y: 200,
          props: { segments, isComplete: true },
        })
      }, segments)
      await guest.mouse.move(cx - 40, cy + 40)
      await guest.mouse.down()
      for (let k = 1; k <= 8; k++) await guest.mouse.move(cx - 40 + k * 10, cy + 40 + (k % 2) * 6)
      await guest.mouse.up()
      await expect(guest.locator('.sketch__label')).toHaveText(['2 marks'])
      await expect(ipad.locator('.sketch__label')).toHaveText(['2 marks'])
    } finally {
      await guest_ctx.close()
    }
  })
})
