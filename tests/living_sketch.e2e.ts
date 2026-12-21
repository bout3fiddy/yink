// Run the actual examples on disposable boards. Never retain a host credential in a trace.
import { expect, test, type Page } from './journey'
import type { TLShapeId } from 'tldraw'
import { by_text, fit, host, painted, tap_paper, tap_shape, type Json } from './script_board'
import { bells, connect, dinner, routes } from './sketch_examples'
import { finger_drift } from './finger'
import { camera_rested, canvas_editor } from './canvas_editor'
import { board_linked, phone_after_play, phone_open, type Pad } from './whiteboard_board'


test.use({ trace: 'off' })

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function flag({ cli, ipad }: Pad, on: boolean) {
  const cmd = on ? 'feature-on' : 'feature-off'
  expect(cli(cmd, '--name', 'sketches').code).toBe(on ? 'feature_on' : 'feature_off')
  await ipad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
}

function change(scene: Json, name: string, fields: Json) {
  const { id, type } = by_text(scene, name)
  return { record: { id, type, ...fields }, base_hash: scene.hashes[id] }
}

function place(board: Pad, example: ReturnType<typeof bells>, offset: number) {
  const h = host(board)
  const adds = example.adds.map((shape) => ({
    ...shape, ...('x' in shape ? { x: shape.x + offset } : {}),
    meta: { fixture: shape.id.slice('shape:new-'.length) },
  }))
  const made = h.edit(h.read(), { adds })
  expect(made.code, made.message).toBe('edit_written')
  const scene = h.read()
  const sketch = connect(example, (name) => by_text(scene, name).id)
  const meta = { sketch, fixture: offset ? sketch.action : 'Script' }
  const done = h.edit(scene, { updates: [change(scene, 'caption', { meta })] })
  expect(done.code, done.message).toBe('edit_written')
  return h
}

async function draw(board: Pad, example: ReturnType<typeof bells>) {
  const h = place(board, example, 0)
  const ready = h.read()
  await fit(board.ipad, ready)
  return { h, ready }
}

test('sketches start enabled and a local switch hides controls and route', async ({ browser }) => {
  await board_linked(browser, async (board) => {
    const { ipad, stage } = board
    const { h, ready } = await draw(board, bells())
    const listen = button(ipad, 'Listen')
    const status = () => ipad.evaluate(async (id) =>
      (await fetch('/api/sketches?session=' + id)).status, board.session)
    // An enabled endpoint only accepts POST. A disabled one is absent.
    expect(await status()).toBe(405)
    await expect(listen).toHaveText('')
    await tap_shape(ipad, ready, 'bell0')
    await expect(button(ipad, 'Done')).toHaveText('')
    await expect(ipad.getByText('Muted', { exact: true })).toHaveCount(0)
    const first = button(ipad, '392 Hz')
    await first.click()
    await expect(ipad.getByText('Muted', { exact: true })).toBeVisible()
    await expect(button(stage, 'Listen')).toBeVisible()
    await expect(button(stage, 'Done')).toHaveCount(0)
    await ipad.screenshot({ path: test.info().outputPath('bells.png') })
    await first.press('Enter')
    await expect(ipad.getByText('Muted', { exact: true })).toHaveCount(0)
    await button(ipad, 'Pause or resume').click()
    await expect(ipad.getByText('Paused', { exact: true })).toBeVisible()
    await flag(board, false)
    await expect(ipad.locator('.sketch')).toHaveCount(0)
    expect(await status()).toBe(404)
    await flag(board, true)
    await expect(listen).toBeVisible()
    await expect(button(ipad, 'Done')).toHaveCount(0)
    expect(h.read().hashes).toEqual(ready.hashes)
  })
})

test('drag, discard, tap, apply and Undo are one shared edit', async ({
  browser,
  shared_board,
}) => {
  await shared_board.linked(browser, async (board) => {
    const { ipad, stage } = board
    const { h, ready } = await draw(board, dinner())
    const jo = button(ipad, 'Jo')
    await expect(jo).toBeVisible()
    const seat = painted(ipad, ready, 'seat1')
    const box = (await seat.boundingBox())!
    const from = (await jo.boundingBox())!
    await ipad.mouse.move(from.x + 22, from.y + 22)
    await ipad.mouse.down()
    await ipad.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 })
    await ipad.mouse.up()
    await expect(button(ipad, 'Apply move')).toBeVisible()
    await expect.poll(async () => Math.round((await painted(ipad, ready, 'jo')
      .boundingBox())!.x)).toBe(Math.round(box.x))
    await expect(button(stage, 'Arrange')).toBeVisible()
    await expect(button(stage, 'Apply move')).toHaveCount(0)
    expect(h.read().hashes).toEqual(ready.hashes)
    await button(ipad, 'Discard').click()
    expect(h.read().hashes).toEqual(ready.hashes)
    await jo.click()
    await expect(button(ipad, 'Apply move')).toBeVisible()
    await expect.poll(async () => Math.round((await painted(ipad, ready, 'jo')
      .boundingBox())!.x)).toBe(Math.round(box.x))
    await expect(ipad.getByText('1 free', { exact: true })).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('dinner.png') })
    await button(ipad, 'Apply move').click()
    await expect(ipad.getByText('Applied. Undo restores the drawing.')).toBeVisible()
    expect(by_text(h.read(), 'jo').x).toBe(by_text(ready, 'seat1').x)
    await button(ipad, 'Undo').click()
    await expect.poll(() => by_text(h.read(), 'jo').x).toBe(by_text(ready, 'jo').x)
  })
})

test('a guest moves into the seat between preview and write', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async (board) => {
    const { ipad } = board
    await ipad.setViewportSize({ width: 390, height: 844 })
    const { h, ready } = await draw(board, dinner())
    await tap_shape(ipad, ready, 'jo')
    await expect(button(ipad, 'Apply move')).toBeVisible()
    const actions = (await ipad.locator('.sketch__actions').boundingBox())!
    const top = (await painted(ipad, ready, 'guest1').boundingBox())!
    expect(actions.y + actions.height).toBeLessThan(top.y)
    expect(actions.x + actions.width).toBeLessThanOrEqual(390)
    await ipad.screenshot({ path: test.info().outputPath('phone.png') })
    await ipad.route('**/api/sketches**', async (route) => {
      const { x, y } = by_text(ready, 'seat1')
      const updates = [change(ready, 'guest0', { x, y })]
      expect(h.edit(ready, { updates }).code).toBe('edit_written')
      await route.continue()
    })
    const response = ipad.waitForResponse('**/api/sketches**')
    await button(ipad, 'Apply move').click()
    expect((await response).status()).toBe(409)
    await expect(ipad.getByText(/drawing changed/)).toBeVisible()
    expect(by_text(h.read(), 'jo').x).toBe(by_text(ready, 'jo').x)
  })
})

test('routing follows bindings even after a move and a disconnect', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async (board) => {
    const { ipad } = board
    const { h, ready } = await draw(board, routes())
    await button(ipad, 'Simulate').click()
    const lines = ipad.locator('.sketch__paths path')
    await expect(lines).toHaveCount(4)
    await expect(ipad.getByText('50%', { exact: true })).toHaveCount(2)
    await button(ipad, 'Server A').press('Enter')
    await expect(lines).toHaveCount(2)
    await expect(ipad.getByText('100%', { exact: true })).toBeVisible()
    const before = await lines.first().getAttribute('d')
    const updates = [change(ready, 'b', { x: 245 })]
    expect(h.edit(ready, { updates }).code).toBe('edit_written')
    await expect.poll(() => lines.first().getAttribute('d')).not.toBe(before)
    await expect(ipad.getByText('Offline', { exact: true })).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('route.png') })
    const scene = h.read()
    const binding = scene.records.find((r: Json) => r.fromId === by_text(scene, 'bs').id)
    const deletes = [{ id: binding.id, base_hash: scene.hashes[binding.id] }]
    expect(h.edit(scene, { deletes }).code).toBe('edit_written')
    await expect(ipad.getByText('Disconnected', { exact: true })).toBeVisible()
    await expect(ipad.getByText('No route', { exact: true })).toBeVisible()
    await expect(lines).toHaveCount(0)
    await button(ipad, 'Server A').click()
    await expect(lines).toHaveCount(2)
  })
})

test('a cancelled drag restores the preview and removed parts stop it', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async (board) => {
    const { ipad } = board
    await ipad.setViewportSize({ width: 1180, height: 820 })
    const { h, ready } = await draw(board, dinner())
    await button(ipad, 'Arrange').click()
    const jo = button(ipad, 'Jo')
    const box = (await jo.boundingBox())!
    await ipad.mouse.move(box.x + 22, box.y + 22)
    await ipad.mouse.down()
    await ipad.mouse.move(box.x + 210, box.y + 22, { steps: 4 })
    await expect.poll(async () => (await jo.boundingBox())!.x).toBeGreaterThan(box.x + 100)
    await jo.dispatchEvent('pointercancel', { pointerType: 'mouse', pointerId: 1 })
    await ipad.mouse.up()
    await expect.poll(async () => (await jo.boundingBox())!.x).toBeCloseTo(box.x, 0)
    await expect(button(ipad, 'Apply move')).toHaveCount(0)
    expect(h.read().hashes).toEqual(ready.hashes)
    const id = by_text(ready, 'guest1').id
    const deletes = [{ id, base_hash: ready.hashes[id] }]
    expect(h.edit(ready, { deletes }).code).toBe('edit_written')
    await expect(ipad.getByText(/Reconnect the drawing/)).toBeVisible()
    await expect(jo).toHaveCount(0)
    await expect(ipad.locator('.sketch__label')).toHaveCount(0)
  })
})

// The phone recording: pause music, pan to another drawing, touch B, then drag Jo.
// Use the actual marks' coordinates. Clicking a button by name masks gaps in the hit area.
async function focus(page: Page, x: number) {
  const editor = await canvas_editor(page)
  await editor.evaluate((e, x) => {
    const { w, h } = e.getViewportScreenBounds()
    const z = Math.min(w / 1120, h / 930)
    e.setCamera({ x: w / 2 / z - x, y: h / 2 / z - 350, z }, { force: true })
  }, x)
  await camera_rested(page)
}

test('three sketches stay active across pans and a move review on a phone', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async (board) => {
    const { ipad } = board
    await ipad.setViewportSize({ width: 390, height: 844 })
    place(board, bells(), 0)
    place(board, routes(), 1440)
    const h = place(board, dinner(), 2880)
    const ready = h.read()
    await fit(ipad, ready)
    await expect(button(ipad, 'Simulate')).toBeVisible()
    await expect(button(ipad, 'Arrange')).toBeVisible()
    await button(ipad, 'Listen').tap()
    await camera_rested(ipad)
    const bell = (await painted(ipad, ready, 'bell0').boundingBox())!
    expect(bell.width).toBeGreaterThan(25)
    await ipad.setViewportSize({ width: 820, height: 1180 })
    await fit(ipad, ready)
    await button(ipad, 'Done').tap()
    await button(ipad, 'Listen').tap()
    await camera_rested(ipad)
    await button(ipad, 'Done').tap()
    await ipad.setViewportSize({ width: 390, height: 844 })
    await fit(ipad, ready)
    await button(ipad, 'Listen').tap()
    await button(ipad, 'Pause or resume').tap()
    await expect(ipad.getByText('Paused', { exact: true })).toBeVisible()
    await focus(ipad, 1920)
    await ipad.screenshot({ path: test.info().outputPath('switch.png') })
    await expect(button(ipad, 'Simulate')).toBeVisible()
    const b = (await painted(ipad, ready, 'b').boundingBox())!
    await ipad.touchscreen.tap(b.x + b.width * 0.94, b.y + b.height / 2)
    await expect(ipad.getByText('Offline', { exact: true })).toBeVisible()
    await expect(ipad.getByText('Paused', { exact: true })).toHaveCount(0)
    await expect(ipad.locator('.sketch__paths path')).toHaveCount(2)
    const rate = (await ipad.getByText('100 requests/s', { exact: true }).boundingBox())!
    expect(rate.x + rate.width).toBeLessThanOrEqual(390)
    await ipad.screenshot({ path: test.info().outputPath('reroute.png') })
    await focus(ipad, 3360)
    await expect(button(ipad, 'Arrange')).toBeVisible()
    const jo = (await painted(ipad, ready, 'jo').boundingBox())!
    const seat = (await painted(ipad, ready, 'seat1').boundingBox())!
    const from = { x: jo.x + jo.width / 2, y: jo.y + jo.height / 2 }
    const to = { x: seat.x + seat.width / 2, y: seat.y + seat.height / 2 }
    if (browser.browserType().name() === 'chromium') await finger_drift(ipad, from, to)
    else {
      await ipad.mouse.move(from.x, from.y)
      await ipad.mouse.down()
      await ipad.mouse.move(to.x, to.y, { steps: 8 })
      await ipad.mouse.up()
    }
    await expect(button(ipad, 'Apply move')).toBeVisible()
    await expect(ipad.locator('.sketch__paths path')).toHaveCount(2)
    expect(h.read().hashes).toEqual(ready.hashes)
    await ipad.screenshot({ path: test.info().outputPath('review.png') })
    await focus(ipad, 1920)
    await expect(ipad.getByText('Offline', { exact: true })).toBeVisible()
    await ipad.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2)
    await expect(button(ipad, 'Apply move')).toBeVisible()
    await expect(ipad.locator('.sketch__paths path')).toHaveCount(4)
    await button(ipad, 'Discard').tap()
    await button(ipad, 'Done').tap()
    await expect(ipad.locator('.sketch__paths path')).toHaveCount(0)
    await focus(ipad, 480)
    await expect(ipad.getByText('Paused', { exact: true })).toBeVisible()
    await button(ipad, 'Done').tap()
    await focus(ipad, 3360)
    await button(ipad, 'Done').tap()
    await expect(ipad.locator('.sketch[data-running]')).toHaveCount(0)
    expect(h.read().hashes).toEqual(ready.hashes)
  })
})

async function touch_profile(ipad: Page) {
  // Desktop WebKit reports no touch hardware. Install the touch profile before the
  // drawing layer first reads the device, even when sketches are enabled at startup.
  if (!await ipad.evaluate(() => navigator.maxTouchPoints)) {
    await ipad.addInitScript(() => {
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
    })
    await ipad.reload()
  }
}

test('two local previews survive independent taps, stop, discard and apply', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async (board) => {
    const { ipad } = board
    await ipad.setViewportSize({ width: 1180, height: 820 })
    await touch_profile(ipad)
    const h = host(board)
    const source = `
      let count = 0
      board.on('tap', ({id, role}) => {
        board.label(id, role + ++count)
        board.pose({id, opacity: 0.4})
        if (role === 'Blue') board.edit({update:[{id, x: 760}]})
      })
    `
    const adds = ['Red', 'Blue'].flatMap((role, i) => {
      const id = 'shape:new-' + role
      const x = 120 + 480 * i
      return [
        { id, type: 'geo', x, y: 300, props: { w: 120, h: 120, text: role },
          meta: { fixture: role } },
        { id: id + 'cap', type: 'text', x, y: 80, props: { text: 'Start ' + role },
          meta: { fixture: i ? 'Other' : 'Script', sketch: {
            action: 'Start ' + role, source, roles: { [role]: [id] }, controls: [role],
            writable: i ? [role] : [],
          } } },
      ]
    })
    const both = { id: 'shape:new-both', type: 'text', x: 320, y: 540,
      props: { text: 'Use both' }, meta: { sketch: {
        action: 'Use both', source: "board.on('scene', ([s]) => board.label(s.id, 'Together'))",
        roles: { Both: ['shape:new-Red', 'shape:new-Blue'] }, controls: [], writable: [],
      } } }
    expect(h.edit(h.read(), { adds: [...adds, both] }).code).toBe('edit_written')
    const ready = h.read()
    await fit(ipad, ready)
    const red = painted(ipad, ready, 'Red')
    const faded = () => expect(red).toHaveCSS('filter', 'opacity(0.4)')
    const labels = ipad.locator('.sketch__label')
    await button(ipad, 'Red').tap()
    await faded()
    await button(ipad, 'Blue').tap()
    await expect(button(ipad, 'Apply move')).toBeVisible()
    await faded()
    // A conflicting start must leave both owners intact while either is in review.
    await button(ipad, 'Use both').tap()
    await button(ipad, 'Red').tap()
    await expect(labels).toHaveText(['Red2', 'Blue1'])
    await button(ipad, 'Discard').tap()
    await faded()
    await tap_shape(ipad, ready, 'Other')
    await expect(labels).toHaveText(['Red2'])
    await faded()
    await button(ipad, 'Blue').tap()
    await button(ipad, 'Apply move').tap()
    await expect(ipad.getByText('Applied. Undo restores the drawing.')).toBeVisible()
    await expect.poll(() => by_text(h.read(), 'Blue').x).toBe(760)
    await button(ipad, 'Dismiss').tap()
    await faded()
    await button(ipad, 'Red').tap()
    await expect(labels).toHaveText(['Red3'])
    await button(ipad, 'Use both').tap()
    await expect(labels).toHaveText(['Together'])
    await expect(red).toHaveCSS('filter', 'none')
    await expect(button(ipad, 'Done')).toHaveCount(1)
    await button(ipad, 'Start Red').tap()
    await button(ipad, 'Red').tap()
    await button(ipad, 'Start Blue').tap()
    await expect(button(ipad, 'Done')).toHaveCount(2)
    await expect(labels).toHaveText(['Red1'])
    await tap_paper(ipad)
    await expect(button(ipad, 'Done')).toHaveCount(0)
    await expect(labels).toHaveCount(0)
  })
})

test('two pending moves stay separate through paper taps, discard and apply', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async (board) => {
    const { ipad } = board
    await ipad.setViewportSize({ width: 1180, height: 820 })
    await touch_profile(ipad)
    const h = host(board)
    const adds = ['East', 'West'].flatMap((role, i) => {
      const id = 'shape:new-' + role
      const x = 120 + 540 * i
      return [
        { id, type: 'geo', x, y: 350, props: { w: 100, h: 100, text: role },
          meta: { fixture: role } },
        { id: id + 'cap', type: 'text', x, y: 50, props: { text: 'Start ' + role },
          meta: { fixture: i ? 'Other' : 'Script', sketch: {
            action: 'Start ' + role, roles: { [role]: [id] }, controls: [role], writable: [role],
            source: "board.on('tap', ({id}) => board.edit({update:[{id, y:500}]}))",
          } } },
      ]
    })
    expect(h.edit(h.read(), { adds }).code).toBe('edit_written')
    const ready = h.read()
    await fit(ipad, ready)
    const east = painted(ipad, ready, 'East')
    const west = painted(ipad, ready, 'West')
    const y = async (target: typeof east) => Math.round((await target.boundingBox())!.y)
    const origin = await y(east)
    await button(ipad, 'East').tap()
    await expect.poll(() => y(east)).toBeGreaterThan(origin)
    await button(ipad, 'West').tap()
    await expect(button(ipad, 'Apply move')).toHaveCount(2)
    await tap_paper(ipad)
    await expect.poll(() => y(west)).toBeGreaterThan(origin)
    expect(await y(east)).toBe(await y(west))
    const actions = ipad.locator('.sketch__actions')
    await actions.filter({ hasText: 'East' }).getByText('Discard').tap()
    await expect.poll(() => y(east)).toBe(origin)
    expect(await y(west)).toBeGreaterThan(origin)
    await actions.filter({ hasText: 'West' }).getByText('Apply move').tap()
    await expect(ipad.getByText('Applied. Undo restores the drawing.')).toBeVisible()
    const saved = h.read()
    expect(by_text(saved, 'East').y).toBe(350)
    expect(by_text(saved, 'West').y).toBe(500)
  })
})

test('start and Done follow the same caption through zoom and pan', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async (board) => {
    const { ipad } = board
    await ipad.setViewportSize({ width: 1180, height: 820 })
    const { ready } = await draw(board, routes())
    const editor = await canvas_editor(ipad)
    const id = by_text(ready, 'Script').id
    const caption = painted(ipad, ready, 'Script')

    async function check(name: string, z: number, x: number, y: number) {
      await editor.evaluate((e, { id, z, x, y }) => {
        const box = e.getShapePageBounds(id)!
        e.setCamera({ x: x / z - box.minX, y: y / z - box.maxY, z }, { force: true })
      }, { id, z, x, y })
      await camera_rested(ipad)
      const mark = (await caption.boundingBox())!
      const action = (await button(ipad, name).boundingBox())!
      for (const [pos, size] of [['x', 'width'], ['y', 'height']] as const) {
        const offset = action[pos] - mark[pos] + (action[size] - mark[size]) / 2
        expect(Math.abs(offset)).toBeLessThan(1)
      }
      await expect(button(ipad, name)).toHaveText('')
      await expect(button(ipad, name)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      await expect(ipad.locator('.sketch__actions')).toHaveCount(0)
      expect(action.height).toBeGreaterThanOrEqual(44)
    }

    for (const name of ['Simulate', 'Done']) {
      await check(name, 0.56, 320, 250)
      await check(name, 0.54, 320, 250)
      await check(name, 0.35, 360, 199)
      await check(name, 0.35, 360, 201)
      await check(name, 0.65, 1100, 740)
      await check(name, 0.75, 320, 200)
      await button(ipad, name).tap()
    }
    await expect(button(ipad, 'Simulate')).toBeVisible()
  })
})

test('one-edit sketch delivers tap coordinates, styled paths, opacity-0 handles and pen pass-through', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async (board) => {
    const { ipad } = board
    await ipad.setViewportSize({ width: 1180, height: 820 })
    const h = host(board)
    const source = `
      let hidden = false
      board.on('tap', ({ id, role, x, y }) => {
        if (role === 'Pad') {
          const b = parts.Pad && parts.Pad.bounds
          const ok = b && Math.round(b.x) === 100 && Math.round(b.y) === 160 &&
            Math.round(b.w) === 420 && Math.round(b.h) === 300 &&
            Math.round(b.cx) === 310 && Math.round(b.cy) === 310
          board.label(id, Math.round(x) + ',' + Math.round(y))
          board.paths([
            { points: [{ x, y }, { x: x + 40, y }], color: ok ? 'amber' : 'green', width: 'thick' },
            { points: [{ x, y: y + 20 }, { x: x + 40, y: y + 20 }], color: 'rose', width: 'thin' },
          ])
          if (hidden) {
            hidden = false
            board.pose({ id: parts.Hide.id })
          }
          return
        }
        if (role === 'Hide') {
          hidden = true
          board.pose({ id, opacity: 0 })
        }
      })
      let parts = {}
      board.on('scene', (shapes) => {
        parts = Object.fromEntries(shapes.map((s) => [s.role, s]))
      })
    `
    const one_edit = h.edit(h.read(), {
      adds: [
        {
          id: 'shape:new-pad', type: 'geo', x: 100, y: 160,
          props: { geo: 'rectangle', w: 420, h: 300, dash: 'solid', fill: 'none', color: 'black' },
          meta: { fixture: 'pad' },
        },
        {
          id: 'shape:new-hide', type: 'geo', x: 560, y: 160,
          props: { geo: 'rectangle', w: 120, h: 80, text: 'Hide' },
          meta: { fixture: 'hide' },
        },
        {
          id: 'shape:new-cap', type: 'text', x: 100, y: 60,
          props: { text: 'Surface', font: 'sans', size: 'l', autoSize: true },
          meta: {
            fixture: 'Script',
            sketch: {
              action: 'Play',
              source,
              roles: { Pad: ['shape:new-pad'], Hide: ['shape:new-hide'] },
              controls: ['Pad', 'Hide'],
              starts: ['Pad'],
              writable: [],
            },
          },
        },
      ],
    })
    expect(one_edit.code, one_edit.message).toBe('edit_written')
    const ready = h.read()
    await fit(ipad, ready)
    await expect(button(ipad, 'Hide')).toHaveCount(0)
    await button(ipad, 'Pad').press('Enter')
    await expect(button(ipad, 'Hide')).toBeVisible()
    await expect(ipad.locator('.sketch__paths path')).toHaveCount(2)
    await button(ipad, 'Done').press('Enter')
    await expect(button(ipad, 'Hide')).toHaveCount(0)
    await button(ipad, 'Play').click()

    // Tap two distinct points on the single Pad surface; verify coordinates and styled paths.
    const pad_box = (await painted(ipad, ready, 'pad').boundingBox())!
    const tap_at = async (fx: number, fy: number) => {
      await ipad.mouse.click(pad_box.x + pad_box.width * fx, pad_box.y + pad_box.height * fy)
    }
    await tap_at(0.25, 0.25)
    const first_label = await ipad.locator('.sketch__label').textContent()
    const [x1, y1] = first_label!.split(',').map(Number)
    expect(x1).toBeGreaterThan(150)
    expect(x1).toBeLessThan(260)
    expect(y1).toBeGreaterThan(190)
    expect(y1).toBeLessThan(290)

    const paths = ipad.locator('.sketch__paths path')
    await expect(paths).toHaveCount(2)
    await expect(paths.nth(0)).toHaveAttribute('data-color', 'amber')
    await expect(paths.nth(0)).toHaveAttribute('data-width', 'thick')
    await expect(paths.nth(1)).toHaveAttribute('data-color', 'rose')
    await expect(paths.nth(1)).toHaveAttribute('data-width', 'thin')

    await tap_at(0.75, 0.75)
    await expect.poll(async () => {
      const text = await ipad.locator('.sketch__label').textContent()
      return Number(text?.split(',')[0])
    }).toBeGreaterThan(x1! + 120)

    // Apple Pencil down on Pad passes through instead of triggering a Pad tap.
    const before_pen = await ipad.locator('.sketch__label').textContent()
    await button(ipad, 'Pad').dispatchEvent('pointerdown', {
      pointerId: 9, pointerType: 'pen', isPrimary: true, button: 0,
      clientX: pad_box.x + pad_box.width * 0.15, clientY: pad_box.y + pad_box.height * 0.15,
    })
    await button(ipad, 'Pad').dispatchEvent('pointerup', {
      pointerId: 9, pointerType: 'pen', isPrimary: true, button: 0,
      clientX: pad_box.x + pad_box.width * 0.15, clientY: pad_box.y + pad_box.height * 0.15,
    })
    expect(await ipad.locator('.sketch__label').textContent()).toBe(before_pen)

    // Setting opacity: 0 removes the Hide handle from DOM and focus; restoring brings it back.
    await button(ipad, 'Hide').click()
    await expect(button(ipad, 'Hide')).toHaveCount(0)
    await tap_at(0.5, 0.5)
    await expect(button(ipad, 'Hide')).toHaveCount(1)
  })
})

test('first tap reaches a mark with the caption offscreen, empty paper stops', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async (board) => {
    const { ipad } = board
    await ipad.setViewportSize({ width: 390, height: 844 })
    await touch_profile(ipad)
    const { h, ready } = await draw(board, routes())
    const editor = await canvas_editor(ipad)
    const id = by_text(ready, 'a').id
    await editor.evaluate((e, id) => {
      const centre = e.getShapePageBounds(id)!.center
      e.setCamera({ x: 195 - centre.x, y: 145 - centre.y, z: 1 }, { force: true })
    }, id)
    await camera_rested(ipad)
    const before = await editor.evaluate((e) => e.getCamera())
    await expect(button(ipad, 'Simulate')).toHaveCount(0)
    await editor.evaluate((e) => {
      e.updateInstanceState({ isPenMode: false })
      e.setCurrentTool('draw')
    })
    await expect(button(ipad, 'Server A')).toHaveCount(0)
    await editor.evaluate((e) => { e.setCurrentTool('select') })
    await expect(button(ipad, 'Server A')).toBeVisible()
    await tap_shape(ipad, ready, 'a')
    await expect(ipad.getByText('Offline', { exact: true })).toBeVisible()
    expect(await editor.evaluate((e) => e.getCamera())).toEqual(before)
    await ipad.touchscreen.tap(36, 670)
    await expect(ipad.locator('.sketch__paths path')).toHaveCount(0)
    await button(ipad, 'Server A').click()
    await expect(ipad.locator('.sketch__paths path')).toHaveCount(2)
    await ipad.mouse.move(36, 670)
    await ipad.mouse.down()
    await ipad.mouse.move(120, 670, { steps: 6 })
    await ipad.mouse.up()
    await camera_rested(ipad)
    expect(await editor.evaluate((e) => e.getCamera().x)).not.toBe(before.x)
    await expect(ipad.locator('.sketch__paths path')).toHaveCount(2)
    await ipad.mouse.click(36, 670)
    await expect(ipad.locator('.sketch__paths path')).toHaveCount(0)
    await expect(ipad.locator('.sketch__label')).toHaveCount(0)
    expect(h.read().hashes).toEqual(ready.hashes)
  })
})

test('a mark drawn inside a gathering area joins the running sketch, takes taps, and leaves', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async (board) => {
    const { ipad } = board
    await ipad.setViewportSize({ width: 1180, height: 820 })
    const h = host(board)
    const source = `
      board.on('scene', (shapes) => {
        const area = shapes.find((s) => s.role === 'Area')
        board.label(area.id, shapes.filter((s) => s.role === 'Pegs').length + ' marks')
      })
      board.on('tap', ({ id, role }) => { if (role === 'Pegs') board.label(id, 'tapped') })
    `
    const made = h.edit(h.read(), {
      adds: [
        {
          id: 'shape:new-area', type: 'geo', x: 100, y: 160,
          props: { geo: 'rectangle', w: 420, h: 300 }, meta: { fixture: 'area' },
        },
        {
          id: 'shape:new-cap', type: 'text', x: 100, y: 60,
          props: { text: 'Gather', font: 'sans', size: 'l', autoSize: true },
          meta: {
            fixture: 'Script',
            sketch: {
              action: 'Play', source, roles: { Area: ['shape:new-area'] },
              gather: { Pegs: 'Area' }, controls: ['Area', 'Pegs'], starts: ['Area'],
            },
          },
        },
      ],
    })
    expect(made.code, made.message).toBe('edit_written')
    await fit(ipad, h.read())
    await button(ipad, 'Area').press('Enter')
    const labels = ipad.locator('.sketch__label')
    await expect(labels).toHaveText(['0 marks'])
    await expect(button(ipad, 'Pegs')).toHaveCount(0)

    // Another screen draws one mark inside the area and one beside it, mid-run.
    const drawn = h.edit(h.read(), {
      adds: [
        {
          id: 'shape:new-peg', type: 'geo', x: 260, y: 280,
          props: { geo: 'ellipse', w: 60, h: 60 }, meta: { fixture: 'peg' },
        },
        {
          id: 'shape:new-away', type: 'geo', x: 700, y: 280,
          props: { geo: 'ellipse', w: 60, h: 60 }, meta: { fixture: 'away' },
        },
      ],
    })
    expect(drawn.code, drawn.message).toBe('edit_written')
    await expect(labels).toHaveText(['1 marks'])
    await button(ipad, 'Pegs').press('Enter')
    await expect(labels).toHaveText(['1 marks', 'tapped'])

    // Erased, the mark leaves the drawing's rules and the sketch keeps running.
    const scene = h.read()
    const peg = by_text(scene, 'peg')
    const erased = h.edit(scene, { deletes: [{ id: peg.id, base_hash: scene.hashes[peg.id] }] })
    expect(erased.code, erased.message).toBe('edit_written')
    await expect(labels).toHaveText(['0 marks'])
    await expect(button(ipad, 'Pegs')).toHaveCount(0)
    await expect(button(ipad, 'Done')).toHaveCount(1)
  })
})

// Reproduces Bug 2: on a phone (touch screen with no Pencil, so `isPenMode: false` and default
// `select` tool), FingerBoard's `shape_scripted` only checks legacy `meta.script` and ignores
// living sketches (`meta.sketch`). Tapping any non-control component of a sketched game selects
// that individual shape instead of keeping the game playable, and dragging then moves the shape.
test('on a phone, playing a living sketch game does not select or drag its components', async ({
  browser,
  shared_board,
}) => {
  await shared_board.host(async (board) => {
    const { context, page: phone } = await phone_open(browser, board.draw_url)
    try {
      const h = host(board)
      const source = `
        let shots = 0
        board.on('tap', ({ id, role }) => {
          shots += 1
          board.label(id, role + ':' + shots)
        })
        board.on('drag', ({ id, role, phase }) => {
          board.label(id, role + ':' + phase)
        })
      `
      const made = h.edit(h.read(), {
        adds: [
          {
            id: 'shape:new-arena', type: 'geo', x: 0, y: 40,
            props: { geo: 'rectangle', w: 1280, h: 740, fill: 'semi' }, meta: { fixture: 'arena' },
          },
          {
            id: 'shape:new-castle', type: 'geo', x: 70, y: 400,
            props: { geo: 'rectangle', w: 120, h: 120, text: 'Castle' }, meta: { fixture: 'castle' },
          },
          {
            id: 'shape:new-cannon', type: 'geo', x: 256, y: 514,
            props: { geo: 'rectangle', w: 86, h: 44, text: 'FIRE' }, meta: { fixture: 'cannon' },
          },
          {
            id: 'shape:new-wheel', type: 'geo', x: 268, y: 546,
            props: { geo: 'ellipse', w: 34, h: 34 }, meta: { fixture: 'wheel' },
          },
          {
            id: 'shape:new-cap', type: 'text', x: 0, y: -16,
            props: { text: 'Play Game', font: 'draw', size: 'l', autoSize: true },
            meta: {
              fixture: 'Script',
              sketch: {
                action: 'Play Game',
                source,
                roles: {
                  Arena: ['shape:new-arena'],
                  Castle: ['shape:new-castle'],
                  Cannon: ['shape:new-cannon'],
                },
                controls: ['Cannon'],
                gather: { Ink: 'Arena' },
                writable: [],
              },
            },
          },
        ],
      })
      expect(made.code, made.message).toBe('edit_written')
      const ready = h.read()
      await fit(phone, ready)
      const editor = await canvas_editor(phone)
      expect(await editor.evaluate((e) => e.getInstanceState().isPenMode)).toBe(false)
      expect(await editor.evaluate((e) => e.getCurrentToolId())).toBe('select')

      // Start the game from its caption.
      await button(phone, 'Play Game').tap()
      await camera_rested(phone)
      await expect(button(phone, 'Done')).toHaveCount(1)

      // Tapping a non-control role component (Castle) or the Arena while playing must not select
      // individual shapes on the canvas.
      const castle = (await painted(phone, ready, 'castle').boundingBox())!
      await phone.touchscreen.tap(castle.x + castle.width / 2, castle.y + castle.height / 2)
      expect(await editor.evaluate((e) => e.getSelectedShapeIds())).toEqual([])

      const arena = (await painted(phone, ready, 'arena').boundingBox())!
      await phone.touchscreen.tap(arena.x + arena.width * 0.6, arena.y + arena.height * 0.5)
      expect(await editor.evaluate((e) => e.getSelectedShapeIds())).toEqual([])

      // Dragging across the game area must never move the Arena component.
      const before = await editor.evaluate((e) => {
        const s = e.getCurrentPageShapes().find((one) => one.meta.fixture === 'arena')!
        return { x: s.x, y: s.y }
      })
      const from = { x: arena.x + arena.width * 0.55, y: arena.y + arena.height * 0.5 }
      const to = { x: arena.x + arena.width * 0.7, y: arena.y + arena.height * 0.6 }
      if (browser.browserType().name() === 'chromium') await finger_drift(phone, from, to)
      else {
        await phone.mouse.move(from.x, from.y)
        await phone.mouse.down()
        await phone.mouse.move(to.x, to.y, { steps: 8 })
        await phone.mouse.up()
      }
      const after = await editor.evaluate((e) => {
        const s = e.getCurrentPageShapes().find((one) => one.meta.fixture === 'arena')!
        return { x: s.x, y: s.y }
      })
      expect(after).toEqual(before)

      // Controls still respond to taps while playing.
      const cannon = (await painted(phone, ready, 'cannon').boundingBox())!
      await phone.touchscreen.tap(cannon.x + cannon.width / 2, cannon.y + cannon.height / 2)
      await expect(phone.locator('.sketch__label')).toHaveText(['Cannon:1'])

      if (browser.browserType().name() === 'chromium') {
        await pinch_game(phone, by_text(ready, 'cannon').id)
        await expect(phone.locator('.sketch__label')).toHaveText(['Cannon:1'])
      }

      await fit(phone, ready)
      await button(phone, 'Done').tap()
      await expect(phone.locator('.sketch[data-running]')).toHaveCount(0)
      await phone_after_play(phone)
    } finally {
      await context.close()
    }
  })
})

// Pinch on a game control, then with the first finger on paper and the second on the control.
// A symmetric pinch keeps the paper under its midpoint in place. Neither finger pans alone.
async function pinch_game(phone: Page, id: TLShapeId) {
  const editor = await canvas_editor(phone)
  const cdp = await phone.context().newCDPSession(phone)
  try {
    for (const x of [190, 145]) {
      const centre = { x, y: 330 }
      const paper = await editor.evaluate((e, { id, centre }) => {
        const mark = e.getShapePageBounds(id as TLShapeId)!.center
        e.setCamera({ x: 95 - mark.x, y: 165 - mark.y, z: 2 }, { force: true })
        const { x, y } = e.screenToPage(centre)
        return { x, y }
      }, { id: String(id), centre })
      await camera_rested(phone)
      const points = (d: number) => [{ x: x - d, y: 330, id: 1 }, { x: x + d, y: 330, id: 2 }]
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(75) })
      for (const d of [60, 45, 30]) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(d) })
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect.poll(() => editor.evaluate((e) => e.getZoomLevel())).toBeLessThan(2)
      await expect.poll(() => editor.evaluate((e) => e.inputs.getIsPinching())).toBe(false)
      const after = await editor.evaluate((e, point) => e.pageToScreen(point).x, paper)
      expect(Math.abs(after - x)).toBeLessThan(2)
    }
  } finally {
    await cdp.detach()
  }
}
