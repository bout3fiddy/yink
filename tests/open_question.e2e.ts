import path from 'node:path'
import { expect, test, type Page } from './journey'
import {
  board_pad, chat_open, chat_send, ipad_landscape, messages, mine, navigation_ms,
} from './whiteboard_board'
import { layout_faults } from './layout_faults'

test.use({ trace: 'off' })

const phone = { width: 390, height: 844 }
const first = 'Shall I push the dashboard fixes to main and ask Second to deploy them?'
const second_ask = 'Shall I clear the old pictures?'
const visual = (ask: string) => {
  const part = { root: 'q', elements: { q: { type: 'Ask', props: { ask } } } }
  return `Everything passes.\n\n\`\`\`visual\n${JSON.stringify(part)}\n\`\`\``
}
const waits = (page: Page) => page.getByRole('region', { name: 'Question waiting for you' })
const key = (n: number) => `018f1f2e-7b3c-7a11-8a22-${n.toString(16).padStart(12, '0')}`

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('an agent’s open question stays in sight under other agents’ talk', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound, cli, session, root, origin }) => {
    const other = path.join(root, 'second.json')
    const join = ['whiteboard-join', '--session', session, '--label', 'Second', '--out', other]
    expect(cli(...join).code).toBe('joined')
    const next = async () => {
      const asked = () => bound('poll').events as { id: string; text: string }[]
      await expect.poll(() => asked().length, { timeout: navigation_ms }).toBe(1)
      return asked()[0]!
    }
    const answer = (id: string, text: string) => {
      const told = (...rest: string[]) => bound('ack', '--event', id, '--state', ...rest)
      expect(told('received').status).toBe('success')
      expect(told('updated', '--message', text)).toMatchObject({ status: 'success' })
    }
    let asks = 0
    const note = async (reply: string) => {
      asks += 1
      const ask = ['--to', 'Agent', '--message', `Main moved, note ${asks}. No reply needed.`]
      const sent = cli(
        'whiteboard-ask', '--binding', other, ...ask, '--idempotency-key', key(asks),
      )
      expect(sent.code).toBe('asked_waiting')
      answer((await next()).id, reply)
    }

    await ipad.setViewportSize(ipad_landscape)
    await ipad.reload()
    await chat_open(ipad)
    await chat_send(ipad, '@Agent What do you need?')
    answer((await next()).id, visual(first))
    await expect(messages(ipad)).toContainText(first, { timeout: navigation_ms })
    await expect(waits(ipad)).toHaveCount(0)

    for (let n = 0; n < 10; n++) await note('Seen.')
    await expect(waits(ipad)).toBeInViewport({ ratio: 1, timeout: navigation_ms })
    await expect(waits(ipad)).toContainText(first)
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '1-ipad')

    await ipad.setViewportSize(phone)
    await expect(waits(ipad)).toBeInViewport({ ratio: 1 })
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '2-phone')
    await waits(ipad).getByRole('button', { name: /Go to the question/ }).click()
    await expect(messages(ipad).getByRole('group', { name: 'A question for you' }))
      .toBeInViewport()
    await shot(ipad, '3-phone-gone-to')

    await ipad.goto(`${origin}/`)
    const home = ipad.getByRole('main', { name: 'Home' })
    await expect(home).toContainText(first, { timeout: navigation_ms })
    await shot(ipad, '4-home-phone')
    await ipad.goBack()
    await ipad.setViewportSize(ipad_landscape)
    await chat_open(ipad)
    await waits(ipad).getByRole('button', { name: `Yes: ${first}` }).click()
    const said = await next()
    expect(said.text).toContain(`${first} Yes`)
    await expect(waits(ipad)).toHaveCount(0)
    answer(said.id, 'Pushed.')

    await note(visual(second_ask))
    const line = messages(ipad).locator('.chat__asked[data-asks="true"]')
    await expect(line.getByRole('button', { name: `Yes: ${second_ask}` }))
      .toBeInViewport({ timeout: navigation_ms })
    await shot(ipad, '5-in-a-reply')
    await note('Seen.')
    await expect(waits(ipad)).toContainText(second_ask, { timeout: navigation_ms })
    await ipad.goto(`${origin}/`)
    await expect(home).toContainText(second_ask, { timeout: navigation_ms })
    await home.getByRole('button', { name: `Yes: ${second_ask}` }).click()
    expect((await next()).text).toContain(`${second_ask} Yes`)
    await ipad.goBack()
    await chat_open(ipad)
    await expect(waits(ipad)).toHaveCount(0)
    await expect(mine(ipad, second_ask)).toBeVisible()
  })
})
