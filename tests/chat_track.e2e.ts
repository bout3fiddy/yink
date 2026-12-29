import { expect, test } from './journey'
import { board_pad, chat_send } from './whiteboard_board'
import { shot_checked } from './layout_faults'

test.use({ trace: 'off' })

test('an answer in several messages reads as stops on a line, the work between', async ({
  browser,
}) => {
  await board_pad(browser, async ({ ipad, bound }) => {
    await chat_send(ipad, 'Whisper keeps writing my board names wrong. Can you fix it?')
    const [event] = bound('poll').events
    const ack = (...args: string[]) => {
      const told = bound('ack', '--event', event.id, ...args)
      expect(told).toMatchObject({ status: 'success' })
    }
    const first =
      'Board and agent names stay in `CleanupTaggerV3`\'s protected terms, so they are never ' +
      'deleted. Only the words you add in `voice.toml` go to Whisper. 11 of 11 tests pass; I ' +
      'will merge once the gate is green.'
    ack('--state', 'received')
    ack('--state', 'working', '--message', 'Running `bun test src/cli/voice`')
    await expect(ipad.locator('.chat__task').getByRole('button', { name: 'Stop' })).toBeVisible()
    await shot_checked(ipad, 'tray.png')
    ack('--state', 'working', '--message', 'Editing `voice.toml`')
    ack('--state', 'working', '--said', `Title: Board names heard right\n\n${first}`)
    ack('--state', 'working', '--message', 'Running `bun run gate`')
    ack('--state', 'working', '--said', 'Merged the fix to `main` and restarted the ear.')
    ack('--state', 'working', '--message', 'Waiting for main’s gate, browser 4 of 6')

    const track = ipad.locator('.chat__track')
    await expect(track.locator('.chat__stop')).toHaveCount(3)
    await expect(track.getByText('Merged the fix to')).toBeVisible()
    const now = track.locator('.chat__stop--now')
    await expect(now).toContainText('Waiting for main’s gate')
    const stop = now.getByRole('button', { name: 'Stop' })
    await expect(stop).toBeVisible()
    await shot_checked(ipad, 'at-work.png')
    const at = ipad.viewportSize()!
    await ipad.setViewportSize({ width: 390, height: 844 })
    await stop.scrollIntoViewIfNeeded()
    await shot_checked(ipad, 'phone-at-work.png')
    await ipad.setViewportSize(at)
    const look = await stop.evaluate((button) => {
      const style = getComputedStyle(button)
      return { shadow: style.boxShadow, fill: style.backgroundColor }
    })
    expect(look).toEqual({ shadow: 'none', fill: 'rgba(0, 0, 0, 0)' })

    const all = `Title: Board names heard right\n\n${first}\n\nMerged the fix to \`main\` and ` +
      'restarted the ear.\n\nMain’s gate passed. Reload and say a board name.'
    ack('--state', 'updated', '--message', all)
    await expect(track.locator('.chat__stop--now')).toHaveCount(0)
    const stops = track.locator('.chat__stop')
    await expect(stops).toHaveCount(3)
    await expect(stops.last()).toHaveText(/Main’s gate passed/)
    await expect(stops.last()).not.toContainText('Merged the fix')
    await expect(track.getByText('Title:')).toHaveCount(0)

    const counts = track.getByRole('button', { name: /^Show \d+ steps?/ })
    await expect(counts).toHaveCount(3)
    await counts.first().click()
    await expect(track.getByText(/^Editing/)).toBeVisible()
    await shot_checked(ipad, 'answered.png')

    await ipad.setViewportSize({ width: 390, height: 844 })
    await shot_checked(ipad, 'phone.png')
  })
})
