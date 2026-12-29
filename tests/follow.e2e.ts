import { expect, test, type Page } from './journey'
import path from 'node:path'
import { board_home_open, page_turn, strip_open } from './top_strip'
import {
  action_ms,
  board_linked,
  chat_button,
  chat_open,
  field,
  field_holds,
  ipad_landscape,
  navigation_ms,
  protocol,
  send_button,
  sketch_open,
} from './whiteboard_board'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const unread = (page: Page) => page.getByTestId('chat-unread')
const wake = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

test('follow is off by default and syncs board, page, chat, reads and drafts when on', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, ipad, stage, cli, bound, session, origin }) => {
    await ipad.setViewportSize(ipad_landscape)
    const second = cli(
      'whiteboard-link',
      '--protocol',
      protocol,
      '--owner',
      'second',
      '--out',
      path.join(root, 'second.binding'),
    )
    expect(second.status).toBe('success')
    const second_id = String(second.session)
    expect(cli('session-rename', '--session', second_id, '--name', 'Second').status).toBe('success')

    expect(cli('feature-off', '--name', 'follow')).toMatchObject({ code: 'feature_off' })
    await wake(ipad)
    await wake(stage)
    const status_off = await ipad.evaluate(async () => (await fetch('/api/follow')).status)
    expect(status_off).toBe(404)
    expect(cli('feature-list').features).toContainEqual(
      expect.objectContaining({ name: 'follow', on: false }),
    )
    await sketch_open(stage)
    await chat_open(ipad)
    await expect(chat_button(stage)).toHaveAttribute('aria-expanded', 'false')
    await sketch_open(ipad)

    const prior_key = '00000000-0000-7000-8000-000000000098'
    expect(bound('say', '--idempotency-key', prior_key, '--message', 'Before follow').code).toBe(
      'message_sent',
    )
    await expect(unread(ipad)).toHaveText('1')
    await expect(unread(stage)).toHaveText('1')
    await chat_open(ipad)
    await expect(unread(ipad)).toHaveCount(0)
    await expect(unread(stage)).toHaveText('1')
    await sketch_open(ipad)

    expect(cli('feature-on', '--name', 'follow')).toMatchObject({ code: 'feature_on' })
    await wake(ipad)
    await wake(stage)
    await expect
      .poll(() => ipad.evaluate(async () => (await fetch('/api/follow')).status))
      .toBe(200)
    await expect(unread(stage)).toHaveCount(0)

    const key = '00000000-0000-7000-8000-000000000099'
    expect(bound('say', '--idempotency-key', key, '--message', 'Hello both!').code).toBe(
      'message_sent',
    )
    await expect(unread(ipad)).toHaveText('1')
    await expect(unread(stage)).toHaveText('1')

    await chat_open(ipad)
    await expect(unread(ipad)).toHaveCount(0)
    await expect(chat_button(stage)).toHaveAttribute('aria-expanded', 'true')
    await expect(unread(stage)).toHaveCount(0)

    await field(ipad).fill('Pick up right here')
    await field_holds(field(stage), 'Pick up right here')

    await send_button(ipad).click()
    await field_holds(field(ipad), '')
    await field_holds(field(stage), '')

    await sketch_open(ipad)
    await expect(chat_button(stage)).toHaveAttribute('aria-expanded', 'false')
    await ipad.getByRole('button', { name: 'Menu' }).click()
    await ipad.getByRole('button', { name: 'Boards' }).click()
    await ipad.getByRole('link', { name: /Second/ }).click()
    await expect(ipad).toHaveURL(new RegExp(`/s/${second_id}`))
    await expect(stage).toHaveURL(new RegExp(`/s/${second_id}$`))

    await chat_open(ipad)
    await expect(chat_button(stage)).toHaveAttribute('aria-expanded', 'true')
    await field(ipad).fill('Fresh tab handoff')
    await field_holds(field(stage), 'Fresh tab handoff')

    await sketch_open(ipad)
    await board_home_open(ipad)
    await ipad.getByRole('button', { name: 'New page' }).click()
    await strip_open(stage)
    await expect(stage.getByRole('button', { name: /^Pages/ })).toHaveAccessibleName(
      'Pages, page 2 of 2',
    )
    await page_turn(ipad, /^Page 1/)
    await strip_open(stage)
    await expect(stage.getByRole('button', { name: /^Pages/ })).toHaveAccessibleName(
      'Pages, page 1 of 2',
    )

    await chat_open(ipad)
    await expect(chat_button(stage)).toHaveAttribute('aria-expanded', 'true')

    const fresh = await browser.newPage({ viewport: ipad_landscape })
    try {
      await fresh.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
      await fresh.goto(`${origin}/`)
      await expect(fresh).toHaveURL(new RegExp(`/s/${second_id}$`))
      await strip_open(fresh)
      await expect(fresh.getByRole('button', { name: /^Pages/ })).toHaveAccessibleName(
        'Pages, page 1 of 2',
      )
      await expect(chat_button(fresh)).toHaveAttribute('aria-expanded', 'true')
      await field_holds(field(fresh), 'Fresh tab handoff')
    } finally {
      await fresh.close()
    }

    const tab = await browser.newPage({ viewport: ipad_landscape })
    const icon = await browser.newPage({ viewport: ipad_landscape })
    try {
      await tab.goto(`${origin}/s/${session}`)
      await icon.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true })
      })
      await icon.goto(`${origin}/s/${session}`)
      await expect(icon).toHaveURL(new RegExp(`/s/${second_id}$`))
      await expect(tab).toHaveURL(new RegExp(`/s/${session}$`))
    } finally {
      await tab.close()
      await icon.close()
    }

    await sketch_open(ipad)
    await strip_open(ipad)
    await ipad.getByRole('button', { name: 'Boards' }).click()
    await ipad.getByRole('link', { name: /Scratch pad|Board/ }).first().click()
    await expect(stage).toHaveURL(new RegExp(`/s/${session}$`))

    expect(cli('feature-off', '--name', 'follow')).toMatchObject({ code: 'feature_off' })
    expect(await ipad.evaluate(async () => (await fetch('/api/follow')).status)).toBe(404)
  })
})
