// Motion on the board, as the person asked for it: what opens, closes, arrives and leaves moves
// at one set of timings rather than coming and going at once, a row of work glides into its
// answer, and a finger can pull the chat and the list of boards away. Where the reader asks
// for stillness, nothing moves and nothing waits on motion.

import { expect, test, type Locator, type Page } from './journey'
import {
  answers,
  board_pad,
  chat_button,
  chat_open,
  chat_send,
  ipad_landscape,
  panel_arrived,
} from './whiteboard_board'
import { strip_open } from './top_strip'


test.use({ contextOptions: { reducedMotion: 'no-preference' } })
// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// Every glide the page starts by script, by the class of what moves, kept on the window.
const glides_record = () => {
  const glides: string[] = []
  Object.assign(window, { glides })
  const animate = Element.prototype.animate
  Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
    glides.push(this.className)
    return animate.apply(this, args)
  }
}

const glides = (page: Page) =>
  page.evaluate(() => (window as unknown as { glides: string[] }).glides.slice())

// The width the drawing gives up on its right.
const room = (page: Page) =>
  page.locator('.surface').evaluate((surface) => getComputedStyle(surface).right)

// A round trip after the click can take longer than the entire animation. Sample
// the departing element in the same turn that marks it, before it can disappear, with the room
// the drawing has then.
async function close_with_motion(panel: Locator, close: () => Promise<void>) {
  const sample = await panel.evaluateHandle((node) => {
    const state = { leaving: false, moving: 0, room: '' }
    const observer = new MutationObserver(() => {
      if (!node.hasAttribute('data-leaving')) return
      state.leaving = true
      state.moving = node.getAnimations().length
      state.room = getComputedStyle(document.querySelector('.surface')!).right
      observer.disconnect()
    })
    observer.observe(node, { attributeFilter: ['data-leaving'] })
    return state
  })
  await close()
  await expect(panel).toHaveCount(0)
  const closing = await sample.jsonValue()
  await sample.dispose()
  expect(closing.leaving).toBe(true)
  expect(closing.moving).toBeGreaterThan(0)
  return closing
}

// Sampled in the turn it appears, as leaving is: the motions it comes in by, and the room the
// drawing has then. It is measured once it has come to rest.
async function open_with_motion(page: Page, panel: string, open: () => Promise<void>) {
  const sample = await page.evaluateHandle((selector) => {
    const state = { motions: [] as string[], room: '' }
    const observer = new MutationObserver(() => {
      const node = document.querySelector(selector)

      if (node === null) return

      const moving = node.getAnimations().filter((one) => {
        return Number(one.effect?.getComputedTiming().duration) > 0
      })
      state.motions = moving.map((one) => (one as CSSAnimation).animationName)
      state.room = getComputedStyle(document.querySelector('.surface')!).right
      observer.disconnect()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return state
  }, panel)
  await open()
  await panel_arrived(page.locator(panel))
  const opening = await sample.jsonValue()
  await sample.dispose()
  return opening
}

const drawer_width = (page: Page) =>
  page.locator('.drawer').evaluate((one: HTMLElement) => one.offsetWidth)

const drawer_state = (page: Page) =>
  page.locator('.drawer').evaluate((one) => ({
    leaving: one.hasAttribute('data-leaving'),
    moving: one.getAnimations().length,
    pull: one.style.getPropertyValue('--pull'),
    pulling: one.hasAttribute('data-pulling'),
  }))

// A press on the chat's edge, drawn `by` px to the right in small slow steps, then let go.
async function edge_pull(page: Page, by: number, step_ms: number) {
  const edge = (await page.getByRole('separator', { name: 'Chat width' }).boundingBox())!
  const at = { x: edge.x + edge.width / 2, y: edge.y + edge.height / 2 }
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  const steps = Math.ceil(by / 8)

  for (let step = 1; step <= steps; step++) {
    await page.mouse.move(at.x + (by * step) / steps, at.y)
    await page.waitForTimeout(step_ms)
  }
}

test('the chat slides away when closed, and its edge pulls it away', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    // It comes in from its edge over the drawing, which gives it the room only once it is in.
    const opening = await open_with_motion(ipad, '.drawer', () => chat_button(ipad).click())
    expect(opening).toEqual({ motions: ['from-right'], room: '0px' })
    const width = await drawer_width(ipad)
    await expect.poll(() => room(ipad)).toBe(`${width}px`)

    // Closed, it leaves rather than vanishes: still there and moving, then gone. The drawing
    // has its room back as it starts to go.
    const drawer = ipad.locator('.drawer')
    const closing = await close_with_motion(drawer, () => chat_button(ipad).click())
    expect(closing.room).toBe('0px')

    // Pulled past its narrowest, it follows the finger; let go short and slowly, it goes back.
    await chat_open(ipad)
    await edge_pull(ipad, width - 320 + 48, 40)
    const pulled = await drawer_state(ipad)
    expect(pulled.pulling).toBe(true)
    expect(parseFloat(pulled.pull)).toBeGreaterThan(30)
    await ipad.mouse.up()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(() => drawer_state(ipad)).toMatchObject({ pulling: false, pull: '' })
    await expect.poll(() => drawer_state(ipad)).toMatchObject({ moving: 0 })

    // That pull was a resize to the narrowest as well. Pulled far, the chat is put away from
    // where the finger left it, and the width it had is kept, not the one the pull showed.
    const narrowest = await drawer_width(ipad)
    expect(narrowest).toBe(320)
    await ipad.getByRole('separator', { name: 'Chat width' }).press('End')
    const widest = await drawer_width(ipad)
    await edge_pull(ipad, widest - 320 + 140, 16)
    await ipad.mouse.up()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'false')
    await expect(ipad.locator('.drawer')).toHaveCount(0)
    await chat_open(ipad)
    expect(await drawer_width(ipad)).toBe(widest)
  })
})

test('the list of boards is pulled away to the left, and slides away', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    const boards = ipad.getByRole('complementary', { name: 'Boards' })
    const open = ipad.getByRole('button', { name: 'Boards', exact: true })
    await strip_open(ipad)

    // It comes in from the left, the edge it stands on.
    expect((await open_with_motion(ipad, '.rail', () => open.click())).motions).toEqual([
      'from-left',
    ])

    // A finger drawn to the left over the list takes it along, and let go far, puts it away.
    await boards.evaluate(async (rail) => {
      const box = rail.getBoundingClientRect()
      const y = box.top + box.height / 2
      const at = (type: string, x: number) =>
        rail.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerId: 7,
            pointerType: 'touch',
            isPrimary: true,
            clientX: x,
            clientY: y,
          }),
        )
      const start = box.left + box.width - 40
      at('pointerdown', start)

      for (let step = 1; step <= 12; step++) {
        at('pointermove', start - step * 14)
        await new Promise((done) => setTimeout(done, 16))
      }

      const moved = rail.style.getPropertyValue('--pull')
      at('pointerup', start - 12 * 14)
      return moved
    })
    await expect(open).toBeVisible()
    await expect(boards).toHaveCount(0)

    // Closed from its scrim, it slides away rather than vanishing.
    await open.click()
    await expect(boards).toBeVisible()
    await close_with_motion(boards, () =>
      ipad.locator('.rail-scrim').click({ position: { x: 700, y: 600 } }),
    )
  })
})

test('a row of work glides into its answer, and steps fold open and shut', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, bound }) => {
    await ipad.addInitScript(glides_record)
    await ipad.reload()
    await chat_send(ipad, 'Smooth the board.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    expect(told('--state', 'working', '--message', 'Reading the motion')).toBe('success')
    const tray = ipad.getByRole('region', { name: 'At work' })
    await expect(tray.locator('.chat__task')).toHaveCount(1)
    expect(told('--state', 'working', '--message', 'Writing the fold')).toBe('success')
    await expect(tray.locator('.chat__task .chat__status')).toHaveText('Writing the fold')

    // The answer's first words: the row leaves the tray and the answer glides from it.
    expect(told('--state', 'updated', '--message', 'It moves now.')).toBe('success')
    const answer = answers(ipad, 'It moves now.')
    await expect(answer).toBeVisible()
    await expect(tray).toHaveCount(0)
    expect(await glides(ipad)).toContain('chat__answer')

    // Under the answer, the count opens into its steps and closes again, the height gliding.
    const before = (await glides(ipad)).length
    await answer.getByRole('button', { name: /^Show 2 steps/ }).click()
    const opened = answer.getByRole('button', { name: 'Hide 2 steps' })
    await expect(opened.locator('li')).toHaveCount(2)
    await opened.click()
    await expect(answer.getByRole('button', { name: /^Show 2 steps/ })).toBeVisible()
    const after = (await glides(ipad)).slice(before)
    expect(after.filter((one) => one.startsWith('grow')).length).toBeGreaterThanOrEqual(2)
  })
})

// Turned to another of what it shows, a place stands and what it holds rises in where the last
// stood: a tab of Home, and Home turned to Settings.
test('turned to another tab or page, the place stands and what it holds rises in', async ({
  browser,
}) => {
  await board_pad(browser, async ({ ipad, origin }) => {
    await ipad.addInitScript(glides_record)
    await ipad.setViewportSize(ipad_landscape)
    await ipad.goto(`${origin}/draw`)
    const home = ipad.getByRole('main', { name: 'Home' })
    await expect(home).toBeVisible()
    const since = async (before: number) => (await glides(ipad)).slice(before)
    const shown = (await glides(ipad)).length
    await home.getByRole('tab', { name: /^To do/ }).click()
    await expect.poll(() => since(shown)).toContain('home__view')
    const tabbed = (await glides(ipad)).length
    const rail = ipad.getByRole('complementary', { name: 'Boards' })
    await rail.getByRole('link', { name: 'Settings' }).click()
    await expect(ipad.getByRole('main', { name: 'Settings' })).toBeVisible()
    await expect.poll(() => since(tabbed)).toContain('page-turn')
  })
})

test('where the reader asks for stillness, nothing moves or waits', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    await ipad.emulateMedia({ reducedMotion: 'reduce' })
    await chat_open(ipad)
    await chat_button(ipad).click()
    // Gone at once: no leaving motion holds it on screen.
    expect(await ipad.locator('.drawer').count()).toBe(0)
  })
})
