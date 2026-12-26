// An agent builds its answer from small parts (`chat_builds`, on by default): things to choose,
// set and send. Off, it is the code it was sent as. On, what is set stays through a reload, Send
// says what it will send, one press answers, and the answer shows what it was told.
//
// Run: bun run build && npx playwright test tests/chat_builds.e2e.ts --project chromium

import { expect, test, type Page } from './journey'
import {
  board_pad, chat_open, chat_send, ipad_landscape, messages, navigation_ms,
} from './whiteboard_board'
import { layout_faults } from './layout_faults'

test.use({ trace: 'off', deviceScaleFactor: 2 })
const phone = { width: 390, height: 844 }
const fence = '```'
const fenced = (spec: object) => `${fence}visual\n${JSON.stringify(spec)}\n${fence}`
const text = (words: string, role = 'body', tone?: string) => ({
  type: 'Text', props: { text: words, role, ...(tone && { tone }) },
})
const plan = (value: string, ...children: string[]) => ({
  type: 'Option', props: { bind: '/plan', value }, children,
})

const shore = [[4, 40], [40, 30], [80, 42], [120, 30], [166, 40]]
const peaks = [[4, 54], [50, 14], [84, 44], [120, 8], [166, 54]]
const trip = {
  root: 'all',
  state: { plan: '', nights: 3 },
  elements: {
    all: { type: 'Box', props: { gap: 'large' }, children: ['ways', 'set', 'cost', 'send'] },
    ways: { type: 'Grid', props: { columns: 2 }, children: ['coast', 'hills'] },
    coast: plan('Coast', 'coast_at', 'coast_name', 'coast_note'),
    coast_at: {
      type: 'Drawing',
      props: {
        alt: 'A shore', width: 170, height: 60,
        marks: [
          { kind: 'line', points: shore, curve: true, tone: 'blue' },
          { kind: 'circle', x: 130, y: 16, r: 10, fill: 'amber', tone: 'amber' },
        ],
      },
    },
    coast_name: text('Coast', 'title'),
    coast_note: text('$90 a night, by train', 'small', 'quiet'),
    hills: plan('Hills', 'hills_at', 'hills_name', 'hills_note'),
    hills_at: {
      type: 'Drawing',
      props: {
        alt: 'Two hills', width: 170, height: 60,
        marks: [{ kind: 'line', points: peaks, tone: 'green' }],
      },
    },
    hills_name: text('Hills', 'title'),
    hills_note: text('$70 a night, by car', 'small', 'quiet'),
    set: { type: 'Box', children: ['nights', 'dog', 'note'] },
    nights: {
      type: 'Slider',
      props: { label: 'Nights', bind: '/nights', min: 1, max: 7, said: '${/nights} nights' },
    },
    dog: {
      type: 'Check',
      props: { label: 'Bring the dog', bind: '/dog', note: 'Adds $10 a night' },
    },
    note: {
      type: 'Field',
      props: { label: 'Anything else', bind: '/note', hint: 'A window seat', optional: true },
    },
    cost: {
      type: 'Number',
      props: { label: 'Coast, in all', value: '$${/nights * (90 + /dog * 10)}' },
    },
    send: {
      type: 'Send',
      props: { ask: 'Which trip shall I book?', says: '${/plan}, ${/nights} nights. ${/note}' },
    },
  },
}
const push = { root: 'a', elements: { a: { type: 'Ask', props: { ask: 'Push this to main?' } } } }

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('an agent builds an answer the person sets and sends', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound, cli, origin }) => {
    const polled = async () => {
      let event: { id: string; text?: string } | undefined
      await expect
        .poll(
          () => (event = (bound('poll').events as { id: string }[])[0]),
          { timeout: navigation_ms },
        )
        .toBeTruthy()
      return event!
    }
    const answer = async (words: string) => {
      const { id } = await polled()
      const told = (...rest: string[]) => bound('ack', '--event', id, '--state', ...rest)
      expect(told('received').status).toBe('success')
      expect(told('updated', '--message', words)).toMatchObject({ status: 'success' })
    }
    const seen = ipad.locator('.visual')
    await ipad.setViewportSize(ipad_landscape)
    await chat_open(ipad)

    // Switched off, it is the code it was sent as.
    expect(cli('feature-off', '--name', 'chat_builds')).toMatchObject({ code: 'feature_off' })
    await ipad.reload()
    await chat_open(ipad)
    await chat_send(ipad, 'Plan the weekend')
    await answer(`Title: A weekend away\n\nTwo fit the dates.\n\n${fenced(trip)}`)
    await expect(messages(ipad).locator('.chat-code')).toHaveCount(1, { timeout: navigation_ms })
    await expect(seen).toHaveCount(0)

    expect(cli('feature-on', '--name', 'chat_builds')).toMatchObject({ code: 'feature_on' })
    await ipad.reload()
    await chat_open(ipad)
    await expect(seen).toHaveCount(1, { timeout: navigation_ms })
    const send = seen.getByRole('button', { name: /^Send/ })
    await expect(send).toBeDisabled()
    await expect(seen.getByText('Still needs a choice')).toBeVisible()
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '1-waits')
    // A switch's words line up with the label of the field under it.
    const left_of = async (words: string) => (await seen.getByText(words).boundingBox())!.x
    const apart = (await left_of('Adds $10 a night')) - (await left_of('Anything else'))
    expect(Math.abs(apart)).toBeLessThan(1)

    // What is set counts at once, and is here after a reload.
    await seen.getByRole('radio', { name: 'Coast' }).click()
    await seen.getByRole('slider', { name: 'Nights' }).fill('5')
    await seen.getByRole('switch', { name: 'Bring the dog' }).click()
    await seen.getByRole('textbox', { name: 'Anything else' }).fill('A sea view')
    await expect(seen.getByText('$500')).toBeVisible()
    await ipad.reload()
    await chat_open(ipad)
    await expect(seen.getByRole('radio', { name: 'Coast' })).toBeChecked({ timeout: navigation_ms })
    await expect(seen.locator('.visual-send__says')).toHaveText('Coast, 5 nights. A sea view')
    expect(bound('poll').events).toEqual([])
    await shot(ipad, '2-set')
    await ipad.setViewportSize(phone)
    await seen.evaluate((node) => node.scrollIntoView({ block: 'end' }))
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '3-phone')
    await ipad.setViewportSize(ipad_landscape)

    // One press sends those words, once, and the answer shows them where they were asked.
    await send.click()
    await expect(seen.locator('.visual-send__told')).toHaveText('Coast, 5 nights. A sea view', {
      timeout: navigation_ms,
    })
    await expect(send).toHaveCount(0)
    expect((await polled()).text).toBe('Which trip shall I book? Coast, 5 nights. A sea view')
    await shot(ipad, '4-sent')

    // Still being written, a visual shows its whole parts so far, and nothing to send yet.
    const { id } = await polled()
    const half = `Booked.\n\n${fenced(trip)}`
    const so_far = half.slice(0, half.indexOf('"hills_name"', half.indexOf('"hills_name"') + 1))
    expect(bound('ack', '--event', id, '--state', 'received').status).toBe('success')
    const draft = bound('ack', '--event', id, '--state', 'working', '--draft', so_far)
    expect(draft).toMatchObject({ status: 'success' })
    const written = ipad.locator('.chat__answer[data-writing="true"] .visual')
    await expect(written.getByRole('radio', { name: 'Hills' })).toBeVisible({
      timeout: navigation_ms,
    })
    await expect(written.getByText('$90 a night, by train')).toBeVisible()
    await expect(written.getByRole('button', { name: /^Send/ })).toHaveCount(0)
    await expect(ipad.locator('.chat__answer[data-writing="true"] .chat-code')).toHaveCount(0)
    await shot(ipad, '4-writing')

    // A yes or no is a visual too, and a message in other words lets it go.
    const booked = `Booked, and written down.\n\n${fenced(push)}`
    bound('ack', '--event', id, '--state', 'updated', '--message', booked)
    await expect(seen).toHaveCount(2, { timeout: navigation_ms })
    await seen.last().getByRole('button', { name: 'Yes: Push this to main?' }).click()
    expect((await polled()).text).toBe('Push this to main? Yes')
    await answer(`Pushed.\n\n${fenced(push)}`)
    await expect(seen).toHaveCount(3, { timeout: navigation_ms })
    await chat_send(ipad, 'Leave it for today')
    await expect(seen.last().getByRole('button')).toHaveCount(0)
    await shot(ipad, '5-asked')

    // On Home a lone yes or no has its thumb on its line; more is set and sent in its sheet.
    await answer(`Ready.\n\n${fenced(push)}`)
    await ipad.goto(`${origin}/`)
    const home = ipad.getByRole('main', { name: 'Home' })
    const thumb = home.getByRole('button', { name: 'Yes: Push this to main?' })
    await expect(thumb).toBeVisible({ timeout: navigation_ms })
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '6-home')
    await thumb.click()
    expect((await polled()).text).toBe('Push this to main? Yes')
    await answer(`Title: A weekend away\n\nTwo fit the dates.\n\n${fenced(trip)}`)
    await home.getByRole('button', { name: /Which trip shall I book/ }).click({
      timeout: navigation_ms,
    })
    await seen.getByRole('radio', { name: 'Hills' }).click({ timeout: navigation_ms })
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '7-sheet')
    await send.click()
    expect((await polled()).text).toBe('Which trip shall I book? Hills, 3 nights.')
    await expect(send).toHaveCount(0)
    await shot(ipad, '8-sheet-sent')
  })
})
