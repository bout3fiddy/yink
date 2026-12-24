// The microphone held records sound alone: it ends as the finger lifts and waits to be sent,
// even where messages otherwise go by themselves, and the agent is told it is not speech. With
// the flag off, a held press is the tap it always was.

import { expect, test } from './journey'
import { chat_open, read_event } from './whiteboard_board'
import { finger_hold } from './finger'
import { microphone_fake, microphone_state, microphone_wake, say } from './microphone_fake'

test.use({ trace: 'off', permissions: ['microphone'] })

test('held, the microphone records sound alone and waits for Send', async ({
  browser,
  browserName,
  shared_board,
}) => {
  test.skip(browserName === 'webkit', 'the finger is put down through Chromium')
  await shared_board.pad(browser, async ({ root, cli, file, ipad }) => {
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const pause = ipad.getByRole('button', { name: 'Pause recording' })
    const take = ipad.getByRole('group', { name: 'Voice message' })
    const holdable = ipad.locator('.chat__voice[data-holdable]')

    expect(cli('feature-off', '--name', 'hold_record')).toMatchObject({ code: 'feature_off' })
    await ipad.reload()
    await chat_open(ipad)
    await microphone_fake(ipad)
    await expect(holdable).toHaveCount(0)
    await finger_hold(ipad, record, 900)
    await microphone_wake(ipad)
    await expect(pause).toBeVisible()
    await ipad.getByRole('button', { name: 'Discard recording' }).click()

    for (const name of ['hold_record', 'auto_send']) {
      expect(cli('feature-on', '--name', name)).toMatchObject({ code: 'feature_on' })
    }
    await ipad.reload()
    await chat_open(ipad)
    await microphone_fake(ipad)
    await expect(holdable).toBeVisible()
    await say(ipad, true)
    await finger_hold(ipad, record, 2500)
    await expect(ipad.locator('.chat__mine')).toHaveCount(0)

    // The lift ended it: the microphone is shut and the sound waits above the field.
    await expect(take).toBeVisible()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)
    await say(ipad, false)
    await ipad.waitForTimeout(3000)
    await expect(take).toBeVisible()

    await ipad.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(take).toHaveCount(0)
    const event = await read_event(root, file)
    expect(event.voice.raw).toBe(true)
    expect(event.voice.early).toBeUndefined()
    expect(event.voice.seconds).toBeGreaterThan(1)

    // Slid left, it locks: the lift leaves it recording, and one tap on the button stops it.
    const stop = ipad.getByRole('button', { name: 'Stop recording' })
    // Part way, the button has gone with the finger.
    const rest = (await record.boundingBox())!
    const cdp = await ipad.context().newCDPSession(ipad)
    const at = { x: rest.x + rest.width / 2, y: rest.y + rest.height / 2, id: 1 }
    const touch = (type: string, touchPoints: object[]) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)
    await touch('touchStart', [at])
    await ipad.waitForTimeout(900)
    await touch('touchMove', [{ ...at, x: at.x - 56 }])
    await expect.poll(async () => (await stop.boundingBox())!.x).toBeLessThan(rest.x - 40)
    await touch('touchMove', [{ ...at, x: at.x - 120 }])
    await touch('touchEnd', [])
    await cdp.detach()
    await expect.poll(async () => (await stop.boundingBox())!.x).toBe(rest.x)
    await ipad.waitForTimeout(1500)
    await expect(stop).toBeVisible()
    expect((await microphone_state(ipad)).live).toBe(1)
    await finger_hold(ipad, stop, 60)
    await expect(take).toBeVisible()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)
    await expect(ipad.locator('.chat__mine')).toHaveCount(1)
  })
})
