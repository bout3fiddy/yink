// The way back to the newest message. A reader who has scrolled far up a long chat gets one
// control above the field that takes them to the bottom, and it says when an answer has come
// in below. At the newest message there is no such control.

import { expect, test, type Page } from './journey'
import { answers, board_pad, chat_send, field } from './whiteboard_board'
import { chat_reflow } from './chat_reflow'
import { settled, shot_checked } from './layout_faults'


test.use({ contextOptions: { reducedMotion: 'no-preference' } })
// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// Neither end of the thread fades, with more beyond it or not: words are cut clean under the
// head and above the field.
const unfaded = async (page: Page) => {
  const masks = await page
    .locator('.chat__scroll')
    .evaluate((thread) => [
      getComputedStyle(thread).maskImage,
      getComputedStyle(thread).webkitMaskImage,
    ])
  expect(masks.filter((mask) => mask !== undefined && mask !== 'none')).toEqual([])
}

// Each way back pops in where it stands and pops out as it goes, as what opens from a control
// does: the motions the page has started on it, by name, kept on the window.
const pops_record = (page: Page) =>
  page.evaluate(() => {
    const pops: string[] = []
    Object.assign(window, { pops })
    document.addEventListener('animationstart', (event) => {
      const target = event.target as Element
      if (target.classList.contains('chat__newest')) pops.push(event.animationName)
    })
  })
const pops = (page: Page) =>
  page.evaluate(() => (window as unknown as { pops: string[] }).pops.slice())

// How far the thread's last words are below what is in sight.
const gap = (page: Page) =>
  page
    .locator('.chat__scroll')
    .evaluate((thread) => thread.scrollHeight - thread.scrollTop - thread.clientHeight)

test('a reader scrolled up is taken to the newest message by one press', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound }) => {
    const long = Array.from({ length: 40 }, (_, line) => `Line ${line} of a long answer.`)
    const answer = (reply: string) => {
      const [event] = bound('poll').events
      expect(bound('ack', '--event', event.id, '--state', 'received').status).toBe('success')
      const told = bound('ack', '--event', event.id, '--state', 'updated', '--message', reply)
      expect(told).toMatchObject({ status: 'success' })
    }
    // The way back as it stands: one that goes as the other comes is not it.
    const stone = ipad
      .locator('.presence:not([data-leaving])')
      .getByRole('button', { name: /newest message$/ })

    for (const round of [1, 2, 3]) {
      await chat_send(ipad, `Question ${round}`)
      answer(`Answer ${round}.\n\n${long.join('\n\n')}`)
      await expect(answers(ipad, `Answer ${round}.`)).toBeVisible()
    }

    // At the newest words nothing is offered, and they do not fade into the composer.
    await expect.poll(() => gap(ipad)).toBeLessThan(48)
    await expect(stone).toHaveCount(0)
    await unfaded(ipad)

    // The field grown past a line and cleared glides back, and the thread kept at the newest
    // is not taken for the reader moving away from it.
    await pops_record(ipad)
    await field(ipad).fill('A message\nthat runs\nto three lines')
    await settled(ipad)
    await field(ipad).fill('')
    await settled(ipad)
    expect(await pops(ipad)).toEqual([])
    expect(await gap(ipad)).toBeLessThan(48)

    // Scrolled to the top, the stone pops in above the field, a full touch target, round.
    await pops_record(ipad)
    await ipad.locator('.chat__scroll').evaluate((thread) => thread.scrollTo({ top: 0 }))
    await expect(stone).toHaveAccessibleName('Go to newest message')
    // The lane and tray can still be resizing. The reader's place is the top.
    expect(await chat_reflow(ipad)).toBeGreaterThan(1000)
    expect(await ipad.locator('.chat__scroll').evaluate((thread) => thread.scrollTop)).toBe(0)
    await unfaded(ipad)
    await settled(ipad)
    expect(await pops(ipad)).toContain('pop-in')
    const box = (await stone.boundingBox())!
    const well = (await ipad.locator('.chat__composer').boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    expect(box.y + box.height).toBeLessThanOrEqual(well.y)
    await shot_checked(ipad, 'away.png')

    // The list of chats open, the stone waits, so it never stands on the list.
    const chats = ipad.locator('[aria-controls="chat-rooms"]')
    await chats.click()
    await expect(ipad.locator('.chat__rooms')).toBeVisible()
    await expect(stone).toBeHidden()
    await chats.click()
    await expect(stone).toBeVisible()

    // An answer that comes in below is said, and the reader is left where they are.
    await chat_send(ipad, 'Question 4')
    answer('Answer 4.')
    await expect(stone).toHaveAccessibleName('New answer, go to newest message')
    await expect(stone).toHaveText('New answer')
    expect(await chat_reflow(ipad)).toBeGreaterThan(1000)
    await expect(stone).toHaveText('New answer')
    expect(await gap(ipad)).toBeGreaterThan(1000)
    await shot_checked(ipad, 'fresh.png')

    // One press, and the newest answer is in sight with the stone gone: it pops out.
    await stone.click()
    await expect.poll(() => gap(ipad)).toBeLessThan(48)
    await expect(ipad.locator('.chat__newest')).toHaveCount(0)
    await expect(answers(ipad, 'Answer 4.')).toBeInViewport()
    expect((await pops(ipad)).at(-1)).toBe('pop-out')
  })
})
