import { expect, test, type Page } from './journey'
import { chat_open, read_event } from './whiteboard_board'
import { microphone_fake, microphone_slow, microphone_state, say } from './microphone_fake'

test.use({ trace: 'off', permissions: [] })

const button = (page: Page) => page.locator('.chat__voice')
const stop = (page: Page) => page.getByRole('button', { name: 'Stop recording' })
const pill = (page: Page) => page.getByRole('group', { name: 'Recording', exact: true })
const take = (page: Page) => page.getByRole('group', { name: 'Voice message' })
const middle = async (page: Page) => {
  const box = (await button(page).boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function finger(page: Page, engine: string) {
  if (engine === 'webkit') {
    return {
      down: async (x: number, y: number) => {
        await page.mouse.move(x, y)
        await page.mouse.down()
      },
      move: (x: number, y: number) => page.mouse.move(x, y),
      up: () => page.mouse.up(),
      cancel: null,
    }
  }
  const cdp = await page.context().newCDPSession(page)
  const send = (type: string, touchPoints: object[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)
  return {
    down: (x: number, y: number) => send('touchStart', [{ x, y, id: 1 }]),
    move: (x: number, y: number) => send('touchMove', [{ x, y, id: 1 }]),
    up: () => send('touchEnd', []),
    cancel: () => send('touchCancel', []),
  }
}

const flight = (page: Page) =>
  page.evaluate(() => new Promise<number[]>((done) => {
    const at: number[] = []
    let still = 0
    const look = () => {
      const { x, width } = document.querySelector('.chat__voice')!.getBoundingClientRect()
      const now = x + width / 2
      still = Math.abs(now - (at.at(-1) ?? -1)) < 0.05 ? still + 1 : 0
      at.push(now)
      if (still > 20 || at.length > 400) done(at)
      else requestAnimationFrame(look)
    }
    look()
  }))

test('flicked left, the microphone records until it is tapped', async ({
  browser,
  browserName,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ root, cli, file, ipad }) => {
    for (const name of ['hold_record', 'auto_send']) {
      expect(cli('feature-on', '--name', name)).toMatchObject({ code: 'feature_on' })
    }
    await ipad.setViewportSize({ width: 393, height: 760 })
    await ipad.emulateMedia({ reducedMotion: 'no-preference' })
    await ipad.reload()
    await chat_open(ipad)
    await microphone_fake(ipad)
    await expect(ipad.locator('.chat__voice[data-holdable]')).toBeVisible()
    const home = await middle(ipad)
    const hand = await finger(ipad, browserName)

    await hand.down(home.x, home.y)
    await hand.move(home.x - 20, home.y)
    await expect.poll(async () => (await middle(ipad)).x).toBeLessThan(home.x - 14)
    await ipad.waitForTimeout(120)
    await hand.up()
    await expect.poll(async () => Math.abs((await middle(ipad)).x - home.x)).toBeLessThan(0.5)
    expect((await microphone_state(ipad)).asked).toBe(0)
    await expect(button(ipad)).toHaveAccessibleName('Record a voice message')

    await hand.down(home.x, home.y)
    for (const pulled of [16, 34, 52]) await hand.move(home.x - pulled, home.y)
    await expect.poll(async () => (await middle(ipad)).x).toBeLessThan(home.x - 40)
    expect((await microphone_state(ipad)).asked).toBe(0)
    const flown = flight(ipad)
    await hand.up()
    const path = await flown
    await say(ipad, true)

    const well = (await ipad.locator('.chat__composer').boundingBox())!
    const rest = path.at(-1)!
    expect(Math.abs(rest - (well.x + 26))).toBeLessThan(1)
    const landed = path.findIndex((x) => x < rest)
    expect(landed).toBeGreaterThan(0)
    expect(Math.min(...path)).toBeLessThan(rest - 3)
    expect(Math.max(...path.slice(landed))).toBeGreaterThan(rest + 6)

    await expect(pill(ipad)).toBeVisible()
    await expect(pill(ipad).locator('time')).toHaveText('0:02')
    await expect(ipad.locator('.chat__take')).toHaveCount(0)
    expect((await microphone_state(ipad)).live).toBe(1)

    await stop(ipad).click()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)
    await expect(take(ipad)).toBeVisible()
    const send = ipad.getByRole('button', { name: 'Send', exact: true })
    await expect(send).toBeVisible()
    await expect(button(ipad)).toHaveCount(0)
    const sends = (await send.boundingBox())!
    expect(Math.abs(sends.x + sends.width / 2 - home.x)).toBeLessThan(1)
    await expect(ipad.locator('.chat__mine')).toHaveCount(0)
    await send.click()
    const event = await read_event(root, file)
    expect(event.voice.raw).toBe(true)
    expect(event.voice.seconds).toBeGreaterThan(1)
    await expect(button(ipad)).toBeVisible()

    await button(ipad).press('ArrowLeft')
    await expect(pill(ipad)).toBeVisible()
    await ipad.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(async () => Math.abs((await middle(ipad)).x - home.x)).toBeLessThan(0.5)
    await expect(take(ipad)).toHaveCount(0)
    expect((await microphone_state(ipad)).live).toBe(0)

    if (hand.cancel === null) return
    await microphone_slow(ipad, 60)
    await hand.down(home.x, home.y)
    await expect(stop(ipad)).toBeVisible()
    await hand.cancel()
    await expect.poll(async () => (await middle(ipad)).x).toBeLessThan(home.x - 100)
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(1)
    await ipad.waitForTimeout(1200)
    await stop(ipad).click()
    await expect(take(ipad)).toBeVisible()
    expect((await microphone_state(ipad)).live).toBe(0)
  })
})
