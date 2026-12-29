import { expect, test, type Page } from './journey'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  board_pad,
  chat_send,
  field,
  field_holds,
  ipad_landscape,
  ipad_portrait,
  navigation_ms,
  panel_arrived,
  send_button,
} from './whiteboard_board'
import { layout_faults } from './layout_faults'

test.use({ trace: 'off' })

const phone = { width: 390, height: 844 }

function listener(root: string, binding: string) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', binding, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', args, {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let heard = ''
  child.stdout.on('data', (chunk: Buffer) => (heard += chunk.toString()))
  const closed = once(child, 'close')
  const leave = async () => {
    child.kill('SIGTERM')
    await closed
  }
  return { leave, heard: () => heard }
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('an ask is answered from its sheet, with the chat’s own composer', async ({ browser }) => {
  await board_pad(browser, async ({ root, file, ipad, bound, cli, session, origin }) => {
    await ipad.setViewportSize(ipad_landscape)
    await chat_send(ipad, 'Draw the tide table for the coast.')
    const [event] = bound('poll').events
    const told = (id: string, ...rest: string[]) => bound('ack', '--event', id, ...rest).status
    expect(told(event.id, '--state', 'received')).toBe('success')
    expect(told(event.id, '--state', 'working', '--message', 'Running `bun tides.ts`')).toBe(
      'success',
    )
    const { leave, heard } = listener(root, file)
    const there = () => cli('whiteboard-members', '--session', session).listening?.length ?? 0
    await expect.poll(there, { timeout: navigation_ms }).toBe(1)

    expect(cli('feature-off', '--name', 'ask_reply')).toMatchObject({ code: 'feature_off' })
    await ipad.goto(`${origin}/`)
    const home = ipad.getByRole('main', { name: 'Home' })
    const at_work = home.getByRole('region', { name: 'At work' })
    const card = at_work.getByRole('button', { name: /^Agent/ })
    await expect(card).toContainText('bun tides.ts', { timeout: navigation_ms })
    await card.click()
    const sheet = ipad.getByRole('group', { name: 'Draw the tide table for the coast.' })
    await expect(sheet.getByRole('button', { name: 'Open in chat' })).toBeVisible()
    await expect(field(ipad)).toHaveCount(0)
    await sheet.getByRole('button', { name: 'Close' }).click()

    expect(cli('feature-on', '--name', 'ask_reply')).toMatchObject({ code: 'feature_on' })
    await ipad.reload()
    await card.click()
    await expect(field(ipad)).toBeVisible({ timeout: navigation_ms })
    await panel_arrived(sheet)
    await expect(sheet.getByRole('button', { name: 'Open in chat' })).toHaveAttribute(
      'data-kind',
      'quiet',
    )
    await expect(field(ipad)).toHaveAttribute('aria-placeholder', 'Message')
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '1-sheet-reply-ipad')

    await field(ipad).fill('Skip the legend.')
    await sheet.getByRole('button', { name: 'Close' }).click()
    await expect(sheet).toHaveCount(0)
    await card.click()
    await field_holds(field(ipad), 'Skip the legend.')

    await send_button(ipad).click()
    const steer = () =>
      heard()
        .split('\n')
        .filter((line) => line.includes('Skip the legend.'))
        .map((line) => JSON.parse(line) as { id?: string; event?: { id: string } })
        .map((one) => one.event?.id ?? one.id)
        .find((id) => id !== undefined)
    await expect.poll(steer, { timeout: navigation_ms }).toBeTruthy()
    expect(told(steer()!, '--state', 'received')).toBe('success')
    const turned = ipad.getByRole('group', { name: 'Skip the legend.' })
    await expect(turned).toBeVisible({ timeout: navigation_ms })
    await expect(field(ipad)).toBeVisible()
    await field_holds(field(ipad), '')
    await shot(ipad, '2-sheet-turned-ipad')

    for (const [size, name] of [
      [ipad_portrait, '3-sheet-reply-upright'],
      [phone, '4-sheet-reply-phone'],
    ] as const) {
      await ipad.setViewportSize(size)
      await expect(field(ipad)).toBeInViewport()
      expect(await layout_faults(ipad)).toEqual([])
      await shot(ipad, name)
    }

    expect(cli('feature-off', '--name', 'ask_reply')).toMatchObject({ code: 'feature_off' })
    await ipad.setViewportSize(ipad_landscape)
    await ipad.reload()
    await expect(card).toBeVisible({ timeout: navigation_ms })
    await card.click()
    const foot = ipad.locator('.ask-sheet')
    await expect(foot.getByRole('button', { name: 'Open in chat' })).toBeVisible()
    await expect(field(ipad)).toHaveCount(0)
    await leave()
  })
})
