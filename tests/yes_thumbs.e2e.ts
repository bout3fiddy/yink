// The person says yes to what an agent asks with a thumb, as they asked on 2026-12-23: they
// kept typing "yes, go ahead". On by default; the `yes_thumbs` switch turns it off. An answer
// ends with questions; a thumb up or down answers each, Send sends those pressed as one message
// the agent reads in words, and words typed take them along. One question alone is sent as it
// is pressed, also when it was only asked in a sentence. On Home an answer with one question
// has its thumb on its line. Switched off, the questions are a list to read.
//
// Run: bun run build && npx playwright test tests/yes_thumbs.e2e.ts

import { expect, test, type Page } from './journey'
import {
  answers, board_pad, chat_open, chat_send, field, field_holds, ipad_landscape, ipad_portrait,
  messages, mine, navigation_ms, send_button,
} from './whiteboard_board'
import { layout_faults } from './layout_faults'

test.use({ trace: 'off' })

const phone = { width: 390, height: 844 }
const one = 'Title: Tide table\n\nThe table is drawn.\n\nAsks:\n1. Shall I add the legend?'
const three = [
  'Charts work now. Three things before I finish.', '', 'Asks:', '1. Do charts the same way?',
  '2. Wide tables on the phone? [Swipe sideways | Smaller text]', '3. Push to main once tests pass?',
].join('\n')

const spoken = 'The table is drawn.\n\n**Shall I add the legend?**'
const down = (page: Page, text: string) => page.getByRole('button', { name: `No: ${text}` })
const send = (page: Page) => page.getByRole('button', { name: 'Send answers' })
const thumb = (page: Page, text: string) => page.getByRole('button', { name: `Yes: ${text}` })
const waiting = (page: Page) => page.getByRole('group', { name: 'Questions for you' })

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('yes is a thumb, in the chat and on Home', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound, cli, origin, draw_url }) => {
    const asked = () => bound('poll').events as { id: string; text: string }[]
    const next = async () => {
      await expect.poll(() => asked().length, { timeout: navigation_ms }).toBe(1)
      return asked()[0]!
    }
    const answer = async (text: string) => {
      const { id } = await next()
      const told = (...rest: string[]) => bound('ack', '--event', id, '--state', ...rest)
      expect(told('received').status).toBe('success')
      expect(told('updated', '--message', text)).toMatchObject({ status: 'success' })
    }
    await ipad.setViewportSize(ipad_landscape)

    // Switched off, nothing is there to press, and the questions read as a list.
    expect(cli('feature-off', '--name', 'yes_thumbs')).toMatchObject({ code: 'feature_off' })
    await ipad.reload()
    await chat_open(ipad)
    await chat_send(ipad, 'Draw the tide table.')
    await answer(one)
    await expect(answers(ipad, 'Shall I add the legend?')).toBeVisible({ timeout: navigation_ms })
    await expect(messages(ipad)).not.toContainText('Asks:')
    await expect(ipad.locator('[data-place="yes-thumbs"]')).toHaveCount(0)

    // Switched on, the one thumb sends yes, and shows it where it was pressed.
    expect(cli('feature-on', '--name', 'yes_thumbs')).toMatchObject({ code: 'feature_on' })
    await ipad.reload()
    await chat_open(ipad)
    await field(ipad).fill('Half a thought')
    await expect(thumb(ipad, 'Shall I add the legend?')).toBeVisible({ timeout: navigation_ms })
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '1-one')
    await thumb(ipad, 'Shall I add the legend?').click()
    expect((await next()).text).toBe('Shall I add the legend? Yes')
    await expect(waiting(ipad)).toHaveCount(0)
    await expect(messages(ipad).getByRole('img', { name: 'Yes' })).toBeVisible()
    await expect(mine(ipad, /legend/)).toHaveCount(0)
    await field_holds(field(ipad), 'Half a thought')
    await field(ipad).fill('')
    await shot(ipad, '2-one-said')

    // Asked in a sentence, it has its thumbs too, and is not said twice. Down is sent as no.
    await answer(spoken)
    await expect(thumb(ipad, 'Shall I add the legend?')).toBeVisible({ timeout: navigation_ms })
    await expect(messages(ipad).getByText('Shall I add the legend?')).toHaveCount(2)
    await shot(ipad, '2-spoken')
    await down(ipad, 'Shall I add the legend?').click()
    expect((await next()).text).toBe('Shall I add the legend? No')
    await expect(messages(ipad).getByRole('img', { name: 'No' })).toBeVisible()

    // Thumbs wait on the device until Send: a reload keeps them, and nothing is sent.
    await answer(three)
    await expect(send(ipad)).toBeDisabled({ timeout: navigation_ms })
    await down(ipad, 'Push to main once tests pass?').click()
    await expect(send(ipad)).toBeEnabled()
    await thumb(ipad, 'Do charts the same way?').click()
    await ipad.getByRole('button', { name: 'Smaller text' }).click()
    await ipad.reload()
    await chat_open(ipad)
    await expect(thumb(ipad, 'Do charts the same way?')).toHaveAttribute('aria-pressed', 'true')
    await expect(ipad.getByRole('button', { name: 'Smaller text' })).toHaveAttribute(
      'aria-pressed', 'true',
    )
    expect(asked()).toEqual([])
    for (const [size, name] of [
      [ipad_landscape, '3-three'], [ipad_portrait, '4-three-upright'], [phone, '5-three-phone'],
    ] as const) {
      await ipad.setViewportSize(size)
      expect(await layout_faults(ipad)).toEqual([])
      await shot(ipad, name)
    }
    await ipad.setViewportSize(ipad_landscape)

    // Pressed again it is taken back. Words typed carry the thumbs, and say nothing of the third.
    await down(ipad, 'Push to main once tests pass?').click()
    await field(ipad).fill('Not yet, show me first')
    await send_button(ipad).click()
    expect((await next()).text).toBe(
      '1. Do charts the same way? Yes\n2. Wide tables on the phone? Smaller text\n\n' +
        'Not yet, show me first',
    )
    await expect(mine(ipad, 'Not yet, show me first')).toBeVisible()
    await expect(messages(ipad).locator('.chat__slip', { hasText: 'charts' })).toHaveCount(0)
    await shot(ipad, '6-typed')

    // Yes to one, no to another, and Send: the one left alone is not in what the agent reads.
    await answer(three)
    await thumb(ipad, 'Do charts the same way?').click({ timeout: navigation_ms })
    await thumb(ipad, 'Push to main once tests pass?').click()
    await down(ipad, 'Push to main once tests pass?').click()
    expect(asked()).toEqual([])
    await send(ipad).click()
    expect((await next()).text).toBe(
      '1. Do charts the same way? Yes\n3. Push to main once tests pass? No',
    )
    await expect(waiting(ipad)).toHaveCount(0)
    await shot(ipad, '6-sent')

    // A receipt lost on the way: the message is shown whole, and sent again it is the same one.
    await answer(three)
    await expect(waiting(ipad)).toBeVisible({ timeout: navigation_ms })
    let lost = 0
    await ipad.route('**/event/v2*', async (route) => {
      await route.fetch()
      lost += 1
      await route.abort()
    }, { times: 1 })
    await ipad.getByRole('button', { name: 'Yes to all' }).click()
    await expect.poll(() => lost).toBe(1)
    const all = (await next()).text
    expect(all).toBe(
      '1. Do charts the same way? Yes\n2. Wide tables on the phone? Swipe sideways\n' +
        '3. Push to main once tests pass? Yes',
    )
    await expect(waiting(ipad)).toHaveCount(0)
    await expect(messages(ipad).getByRole('img', { name: 'Yes' })).toHaveCount(5)
    expect(asked().length).toBe(1)
    await shot(ipad, '7-all')

    // From Home, on the line itself, and the line goes once the agent has it.
    await answer(one)
    await ipad.goto(`${origin}/`)
    const home = ipad.getByRole('main', { name: 'Home' })
    await expect(thumb(ipad, 'Shall I add the legend?')).toBeVisible({ timeout: navigation_ms })
    await expect(home).toContainText('asks on')
    await shot(ipad, '8-home')
    await ipad.setViewportSize(phone)
    await expect.poll(() => layout_faults(ipad)).toEqual([])
    await shot(ipad, '9-home-phone')
    await ipad.setViewportSize(ipad_landscape)
    await thumb(ipad, 'Shall I add the legend?').click()
    expect((await next()).text).toBe('Shall I add the legend? Yes')
    await expect(thumb(ipad, 'Shall I add the legend?')).toHaveCount(0, { timeout: navigation_ms })

    // From the ask's sheet, whose reply sends it.
    await answer(three)
    await home.getByRole('button', { name: /asks 3 things/ }).click({ timeout: navigation_ms })
    await expect(waiting(ipad)).toBeVisible({ timeout: navigation_ms })
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '10-sheet')
    await ipad.getByRole('button', { name: 'Yes to all' }).click()
    expect((await next()).text).toBe(all)

    // Switched off again, what was said reads as it was sent.
    expect(cli('feature-off', '--name', 'yes_thumbs')).toMatchObject({ code: 'feature_off' })
    await ipad.goto(draw_url)
    await chat_open(ipad)
    await expect(mine(ipad, /Shall I add the legend\? Yes/).first()).toBeVisible()
    await expect(ipad.locator('[data-place="yes-thumbs"]')).toHaveCount(0)
  })
})
