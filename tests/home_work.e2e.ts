// Home tracks what the person asked, as they asked for it on 2026-12-10: the Latest list was
// too busy and too wordy, and they wanted to see what is going on and what needs them. Home's
// lines say it: each agent at work, and each answer or question waiting for the person, named by
// the agent's title; checked, an answer is done, for every device. Each project has a page of
// its own, opened from the list of boards, with its boards in lanes. Any line opens to how it
// went.
//
// Run: bun run build && npx playwright test tests/home_work.e2e.ts

import path from 'node:path'
import { expect, test, type Locator, type Page } from './journey'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  board_linked,
  board_pad,
  chat_send,
  field,
  field_holds,
  ipad_landscape,
  ipad_portrait,
  navigation_ms,
  send_button,
  sketch_open,
} from './whiteboard_board'
import { layout_faults, settled } from './layout_faults'


test.use({ contextOptions: { reducedMotion: 'no-preference' } })
test.use({ trace: 'off' })

// An agent's staying listener, there until it is stopped: Home tells only of agents that are.
function listener(root: string, binding: string) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', binding, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', args, {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  const closed = once(child, 'close')
  return async () => {
    child.kill('SIGTERM')
    await closed
  }
}

// Taken once whatever moves has come to rest, as a sheet sliding in; what moves for as long as
// an agent works never rests.
async function shot(page: Page, name: string) {
  await settled(page)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('an ask is tracked from At work to Waiting for you, checked, in its project too', async ({
  browser,
}) => {
  await board_pad(browser, async ({ root, file, ipad, bound, cli, session, origin }) => {
    const made = cli('project-create', '--name', 'Coast')
    expect(made.status).toBe('success')
    const project = String(made.project.id)
    expect(cli('session-move', '--session', session, '--project', project).status).toBe('success')
    await ipad.setViewportSize(ipad_landscape)
    await chat_send(ipad, 'Draw the tide table for the coast.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    expect(told('--state', 'working', '--message', 'Reading the tides')).toBe('success')
    expect(told('--state', 'working', '--message', 'Running `bun tides.ts`')).toBe('success')

    // At work tells which agents are at work and on what, as the person asked: an agent that
    // is not there is not at work, whatever it said last.
    await ipad.goto(`${origin}/`)
    const home = ipad.getByRole('main', { name: 'Home' })
    const weather = home.locator('.lines__weather')
    const waiting = home.getByRole('region', { name: 'Waiting for you' })
    const at_work = home.getByRole('region', { name: 'At work' })
    const nobody = at_work.getByText('An agent at work shows here.')
    const nothing = waiting.getByText('Questions and answers wait here.')
    await expect(nobody).toBeVisible({ timeout: navigation_ms })
    await expect(weather).toContainText('Nobody is at work.')
    const leave = listener(root, file)
    const there = () => cli('whiteboard-members', '--session', session).listening?.length ?? 0
    await expect.poll(there, { timeout: navigation_ms }).toBe(1)
    const card = at_work.getByRole('button', { name: /^Agent/ })
    await expect(card).toContainText('bun tides.ts', { timeout: navigation_ms })
    await expect(card.locator('code')).toHaveText('bun tides.ts')
    await expect(weather).toContainText('One agent is at work.')
    await expect(nothing).toBeVisible()
    await expect(weather).toContainText('Nothing waits for you.')
    await expect(home.getByRole('region', { name: 'Latest' })).toHaveCount(0)
    await expect(home.getByRole('tab')).toHaveText(['Overview', /^To do/, /^Workflows/])
    await shot(ipad, '1-now-working')
    // The agent's disc holds its status at its corner, whole, not cut off by the line's edge.
    await expect(card.locator('.home__disc')).toHaveAttribute('data-agent-status', 'awake')
    expect(await layout_faults(ipad)).toEqual([])

    // The two sentences come first, then what waits, then who is at work, as the design has it.
    const top = async (place: Locator) => (await place.boundingBox())!.y
    expect(await top(weather)).toBeLessThan(await top(waiting))
    expect(await top(waiting)).toBeLessThan(await top(at_work))

    // Opened, the agent's line shows its ask, then the work as the chat's tray shows it, the
    // same row the chat runs: what it is doing, its steps behind the caret, and Stop.
    await card.click()
    const sheet = ipad.getByRole('group', { name: 'Draw the tide table for the coast.' })
    const tray = sheet.getByRole('region', { name: 'At work' })
    await expect(tray.getByRole('status')).toHaveAccessibleName('Running bun tides.ts')
    await expect(tray.getByRole('button', { name: 'Stop' })).toBeVisible()
    // The agent wears the chat's disc on Home too: its line's disc is the creature and colour
    // the chat's tray draws for it, not a letter on a colour of Home's own.
    const look = (disc: Locator) =>
      disc.evaluate((one) => [getComputedStyle(one).backgroundColor, one.innerHTML])
    expect(await look(card.locator('.home__disc'))).toEqual(
      await look(tray.locator('.chat__task-head .chat__disc')),
    )
    await expect(sheet).not.toContainText('Then you asked')
    await shot(ipad, '2-ask-working-line')
    // The row opens downwards here, so its caret points down while shut and up once open: the
    // chat's tray opens up from the composer and points the other way.
    const caret = tray.getByRole('button', { name: /1 message/ }).locator('svg')
    const turn = () => caret.evaluate((svg) => getComputedStyle(svg).transform)
    expect(await turn()).toBe('none')
    await tray.getByRole('button', { name: 'Show 1 message' }).click()
    expect(await turn()).not.toBe('none')
    // What opens stays in sight: on a short screen the steps opened under the panel's edge and
    // the person scrolled for them. The panel follows them into view, as the list of boards does.
    await ipad.setViewportSize({ width: ipad_landscape.width, height: 460 })
    await tray.getByRole('button', { name: 'Show 2 steps' }).click()
    await expect(tray).toContainText('Reading the tides')
    await expect(tray.locator('.chat__task-steps code')).toHaveText('bun tides.ts')
    await expect(tray).not.toContainText('`')
    await expect(tray.locator('.chat__task-steps li').last()).toBeInViewport({ ratio: 1 })
    await shot(ipad, '2-steps-short')
    await ipad.setViewportSize(ipad_landscape)
    await expect(sheet.getByRole('button', { name: 'Checked' })).toHaveCount(0)
    await shot(ipad, '2-ask-working')
    await sheet.getByRole('button', { name: 'Close' }).click()
    await expect(sheet).toHaveCount(0)

    // Answered, it waits for the person, by the title the agent gave it, saying who answered and
    // where; the answer is read without its title line.
    expect(told('--state', 'updated', '--message', 'Title: Tide table\n\nDrawn the table.')).toBe(
      'success',
    )
    const titled = waiting.getByRole('button', { name: /^Tide table/ })
    await expect(titled).toBeVisible({ timeout: navigation_ms })
    await expect(titled.locator('.lines__who')).toHaveText(/answered on /)
    await expect(nobody).toBeVisible()
    await shot(ipad, '3-now-to-check')
    await titled.click()
    const answered = ipad.getByRole('group', { name: 'Tide table' })
    await expect(answered).toContainText('Drawn the table.')
    await expect(answered.locator('.ask-sheet__said')).toHaveCSS('-webkit-user-select', 'text')
    await expect(answered.locator('.ask-sheet__answer')).toHaveCSS('-webkit-user-select', 'text')
    await expect(answered).not.toContainText('Title:')
    await expect(answered.getByRole('button', { name: /^Show 2 steps/ })).toBeVisible()
    await shot(ipad, '4-ask-to-check')

    // Ticked checked, the sheet goes down, as the person asked, and it is done for every
    // device: Home read again says so.
    await answered.getByRole('button', { name: 'Checked' }).click()
    await expect(answered).toHaveCount(0)
    await expect(nothing).toBeVisible()
    await ipad.reload()
    await expect(nothing).toBeVisible({ timeout: navigation_ms })
    await expect(titled).toHaveCount(0)
    await shot(ipad, '5-done')

    // The project's name in the list of boards opens its page, as Home lays it out: nothing to
    // check, nobody at work, then its board a line, with its latest ask, today's bar of two
    // weeks and one done. Its caret only folds it.
    const boards = ipad.getByRole('complementary', { name: 'Boards' })
    const seen = () => ipad.evaluate(() => localStorage.getItem('yink.home.seen'))
    const last_home = await seen()
    expect(last_home).not.toBeNull()
    await boards.getByRole('link', { name: /^Coast/ }).click()
    await expect(ipad).toHaveURL(`${origin}/?at=project-${project}`)
    const page = ipad.getByRole('main', { name: 'Coast' })
    await expect(page.getByRole('region', { name: 'Waiting for you' })).toContainText(
      'Questions and answers wait here.',
    )
    await expect(page.getByRole('region', { name: 'At work' })).toContainText(
      'An agent at work shows here.',
    )
    expect(await seen()).toBe(last_home)
    const line = page.getByRole('region', { name: 'Boards' }).getByRole('link')
    await expect(line).toContainText('Tide table')
    await expect(line.getByRole('img', { name: '1 ask in two weeks, 1 today' })).toBeVisible()
    await expect(line).toContainText('1 done this week')
    await expect(ipad).toHaveTitle('Coast, Yink')
    await shot(ipad, '6-project')
    await page.getByRole('button', { name: 'Home' }).click()
    await expect(home).toBeVisible()

    // On a phone the lines stand as they do on the iPad, one part under the other.
    await ipad.setViewportSize({ width: 393, height: 852 })
    await expect(waiting).toBeVisible()
    await expect(at_work).toBeVisible()
    await expect.poll(() => layout_faults(ipad)).toEqual([])
    await shot(ipad, '7-phone')
    await leave()
  })
})

// Reading on Home clears the board's mark even when the person replies instead of ticking.
test('reading and replying on Home keeps the board list and chat in sync', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound, origin }) => {
    await ipad.setViewportSize(ipad_landscape)
    await chat_send(ipad, '@Agent Draw the tide table.')
    const [event] = bound('poll').events
    const told = (...args: string[]) => bound('ack', '--event', event.id, ...args).status
    expect(told('--state', 'received')).toBe('success')
    await sketch_open(ipad)
    await ipad.goto(`${origin}/`)
    const waiting = ipad.getByRole('region', { name: 'Waiting for you' })
    await expect(waiting).toBeVisible()
    expect(told('--state', 'updated', '--message', 'Title: Tides\n\nHere are the tides.')).toBe(
      'success',
    )
    const rail = ipad.getByTestId('rail-tally')
    const chat = stage.getByTestId('chat-unread')
    await expect(rail).toHaveAttribute('data-answers', '1')
    await expect(chat).toHaveText('1')
    await waiting.getByRole('button', { name: /^Tides/ }).click()
    const sheet = ipad.getByRole('group', { name: 'Tides' })
    await expect(sheet).toContainText('Here are the tides.')
    await expect(rail).toHaveCount(0)
    await expect(chat).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Checked' })).toBeVisible()

    await shot(ipad, 'answer-read')
    await field(ipad).fill('Add tomorrow.')
    await send_button(ipad).click()
    await field_holds(field(ipad), '')
    const [next] = bound('poll').events
    expect(bound('ack', '--event', next.id, '--state', 'received').status).toBe('success')
    const nothing = waiting.getByText('Questions and answers wait here.')
    await expect(nothing).toBeVisible()
    await ipad.reload()
    await expect(nothing).toBeVisible()
    await expect(rail).toHaveCount(0)

    // The next answer still waits, on both screens.
    expect(bound('ack', '--event', next.id, '--state', 'updated', '--message', 'Added.').status)
      .toBe('success')
    await expect(rail).toHaveAttribute('data-answers', '1')
    await expect(chat).toHaveText('1')
  })
})

// Nothing is wider than its place, as the person found on the iPad on 2026-12-10: cards wider
// than their column ran over the next and off the screen, and the page panned sideways; the
// sheet's body scrolled sideways; the panel lay over the page. Long titles, many waiting, those
// opened folded and opened again, an ask opened at the side: on an iPad either way and a phone.
async function overflows(page: Page): Promise<string[]> {
  const wide = await page.evaluate(() => {
    const wide: string[] = []
    const main = document.querySelector('main.home')

    if (main !== null && main.scrollWidth > main.clientWidth) wide.push('the page pans sideways')

    for (const card of document.querySelectorAll('.lines__item')) {
      const cell = card.closest('[role="cell"], .bottom-sheet__body, .lines__part')!
      const [inner, outer] = [card.getBoundingClientRect(), cell.getBoundingClientRect()]

      if (inner.right > outer.right + 0.5) wide.push(`a line runs past: ${card.textContent}`)
    }

    const body = document.querySelector('.ask-sheet .bottom-sheet__body')

    if (body !== null && body.scrollWidth > body.clientWidth) wide.push('the sheet pans sideways')

    const panel = document.querySelector('.ask-sheet .bottom-sheet')

    const tint = document.querySelector('.ask-sheet .bottom-sheet__tint')
    const dims = tint !== null && getComputedStyle(tint).display !== 'none'

    if (main !== null && panel !== null && innerWidth >= 760 && !dims) {
      const beside = main.getBoundingClientRect().right <= panel.getBoundingClientRect().left + 0.5

      if (!beside) wide.push('the panel lies over the page')
    }

    return wide
  })
  return [...wide, ...(await layout_faults(page))]
}

test('long asks fit their lines, and an ask opened at the side leaves the page in view', async ({
  browser,
}) => {
  await board_pad(browser, async ({ root, file, ipad, bound, cli, session, origin }) => {
    const made = cli('project-create', '--name', 'Harbour')
    expect(cli('session-move', '--session', session, '--project', made.project.id).status).toBe(
      'success',
    )
    // A board with nothing this week, to fold under the busy one.
    const breakwater = cli('session-create', '--name', 'Breakwater', '--project', made.project.id)
    expect(breakwater.status).toBe('success')
    await ipad.setViewportSize(ipad_landscape)

    // One still at work on the initial agent, and six answered by distinct agents so each gets
    // its own line waiting for the person, each the latest of its agent.
    await chat_send(ipad, 'Measure the harbour wall, part 0')
    const [first] = bound('poll').events as { id: string }[]
    expect(bound('ack', '--event', first!.id, '--state', 'received').status).toBe('success')

    const extras = ['Alder', 'Birch', 'Cedar', 'Fern', 'Moss']
    const bindings = [
      { name: 'Agent', file },
      ...extras.map((name) => {
        const out = path.join(root, `${name.toLowerCase()}.json`)
        expect(cli('whiteboard-join', '--session', session, '--label', name, '--out', out).code).toBe(
          'joined',
        )
        return { name, file: out }
      }),
    ]

    const asked: { file: string; id: string }[] = []
    for (const [at, who] of bindings.entries()) {
      await chat_send(ipad, `@${who.name} Measure the harbour wall, part ${at + 1}`)
      const polled = cli('whiteboard-poll', '--binding', who.file, '--protocol', '4').events as {
        id: string
      }[]
      const event = polled.at(-1)!
      expect(
        cli('whiteboard-ack', '--binding', who.file, '--event', event.id, '--state', 'received')
          .status,
      ).toBe('success')
      asked.push({ file: who.file, id: event.id })
    }

    // Answered while the person is on Home, not in the chat where they would be read.
    await ipad.goto(`${origin}/`)
    const waiting = ipad.getByRole('region', { name: 'Waiting for you' })
    await expect(waiting).toBeVisible({ timeout: navigation_ms })
    for (const [at, event] of asked.entries()) {
      const n = at + 1
      const title = `Title: The harbour wall measured end to end, part ${n} of it`
      expect(
        cli(
          'whiteboard-ack',
          '--binding',
          event.file,
          '--event',
          event.id,
          '--state',
          'updated',
          '--message',
          `${title}\n\nMeasured.`,
        ).status,
      ).toBe('success')
    }

    const card = (part: number) =>
      waiting.getByRole('button', { name: new RegExp(`^The harbour wall .* part ${part}`) })
    await expect(waiting.locator('.lines__row')).toHaveCount(6, { timeout: navigation_ms })

    for (const size of [ipad_landscape, ipad_portrait, { width: 393, height: 852 }]) {
      await ipad.setViewportSize(size)
      await expect.poll(() => overflows(ipad)).toEqual([])
    }

    // Opened at the side, the page narrows beside it; nothing scrolls sideways.
    await ipad.setViewportSize(ipad_landscape)
    await card(6).click()
    const sheet = ipad.getByRole('group', { name: /part 6 of it/ })
    await expect(sheet).toContainText('Measured.')
    await expect.poll(() => overflows(ipad)).toEqual([])
    await shot(ipad, 'beside')

    // Turned to another ask while it stands open, it keeps the one it had until the other's
    // request is read, and only then turns: it is never empty between the two.
    const reading = Promise.withResolvers<void>()
    let read = false
    await ipad.route('**/api/whiteboard/chat?**', async (route) => {
      read = true
      await reading.promise
      await route.continue()
    })
    const fifth = ipad.getByRole('group', { name: /part 5 of it/ })
    try {
      await card(5).click()
      await expect.poll(() => read).toBe(true)
      await expect(sheet).toContainText('Measured.')
      await expect(fifth).toHaveCount(0)
    } finally {
      reading.resolve()
      await ipad.unrouteAll({ behavior: 'wait' })
    }
    await expect(fifth).toContainText('Measured.')

    // The answers opened here fold into one line naming whose they are, which opens them again;
    // its caret points the way the list goes: along while shut, down once open.
    const opened = waiting.getByRole('button', { name: /^2 you have opened: / })
    await expect(opened).toHaveText('2 you have opened: Moss and Fern')
    await expect(card(6)).toBeHidden()
    const caret = () =>
      opened.locator('.home__fold').evaluate((node) => getComputedStyle(node).rotate)
    expect(await caret()).toBe('none')
    await opened.click()
    await expect.poll(caret).toBe('90deg')
    await card(6).click()
    await expect(sheet).toContainText('Measured.')

    // Upright, beside the list of boards, there is no room beside it: it lies over the page.
    await ipad.setViewportSize(ipad_portrait)
    await expect.poll(() => overflows(ipad)).toEqual([])
    await shot(ipad, 'over')
    await sheet.getByRole('button', { name: 'Close' }).click()
    await ipad.setViewportSize(ipad_landscape)

    await ipad.goto(`${origin}/?at=project-${made.project.id}`)
    const harbour = ipad.getByRole('main', { name: 'Harbour' })
    // A project shares Home's lines, including its fold of answers already opened.
    await expect(harbour.locator('.lines__weather')).toContainText('Six answers wait for you.')
    await expect(harbour.getByRole('region', { name: 'At work' })).toBeVisible()
    await expect(opened).toBeVisible()
    await expect(card(6)).toBeHidden()
    const lines = harbour.getByRole('region', { name: 'Boards' }).getByRole('link')
    await expect(lines).toHaveCount(1, { timeout: navigation_ms })
    await expect(lines.locator('.work__line-latest')).toBeVisible()

    for (const size of [
      { width: 1440, height: 900 },
      ipad_landscape,
      ipad_portrait,
      { width: 393, height: 852 },
    ]) {
      await ipad.setViewportSize(size)
      await expect.poll(() => overflows(ipad)).toEqual([])
      await shot(ipad, `project-${size.width}`)
    }

    // The same folded answers open their sheet on a phone.
    await opened.click()
    await card(6).click()
    await expect(sheet).toContainText('Measured.')
    await sheet.getByRole('button', { name: 'Close' }).click()
    await opened.click()
    await expect(lines).toHaveCount(1)
    await expect(lines.locator('.work__line-latest')).toBeHidden()

    // Opened, a quiet board is a busy board's line, quieter: as tall, its name in the same
    // column, its two weeks and none done, no chevron. On the iPhone they came as project rows,
    // half again as tall, each with a chevron, their names at the margin while the busy ones
    // stood after their discs; then as bare names, which looked empty (2026-12-16).
    await harbour.getByRole('button', { name: '1 quiet board' }).click()
    const quiet = harbour.locator('.work__quiet').getByRole('link', { name: 'Breakwater' })
    await expect(quiet).toBeVisible()
    await harbour
      .locator('.work__quiet')
      .evaluate((node) =>
        Promise.all(node.getAnimations({ subtree: true }).map((one) => one.finished)),
      )
    const name_x = async (row: typeof quiet) =>
      (await row.locator('.work__board-name > span:last-child').boundingBox())!.x
    expect((await quiet.boundingBox())!.height).toBe((await lines.first().boundingBox())!.height)
    expect(await name_x(quiet)).toBe(await name_x(lines.first()))
    await expect(quiet.locator('svg')).toHaveCount(0)
    await expect(quiet.locator('.work__bars')).toBeVisible()
    await expect(quiet.locator('.work__line-done')).toHaveText(/^0/)
    await expect.poll(() => overflows(ipad)).toEqual([])
    await shot(ipad, 'project-quiet')

    // On a phone it rises as the chat does: square, the page above it not dimmed. Its X stands
    // where it stays while the answer comes: on the iPhone the sheet rose short and grew when
    // the chat came, and the X went up from under the finger (2026-12-10).
    await ipad.goto(`${origin}/`)
    await waiting.getByRole('button', { name: /you have opened/ }).click()
    // Hold the real response until the first measurement. A timer could expire
    // during the slide and let us compare two measurements of the loaded sheet.
    const chat_read = '**/api/whiteboard/chat?**'
    const hold = Promise.withResolvers<void>()
    let requested = false
    await ipad.route(chat_read, async (route) => {
      requested = true
      await hold.promise
      await route.continue()
    })
    const close = sheet.getByRole('button', { name: 'Close' })
    let coming
    try {
      await card(6).click()
      await sheet.evaluate((node) => Promise.all(node.getAnimations().map((one) => one.finished)))
      await expect.poll(() => requested).toBe(true)
      await expect(sheet).not.toContainText('Measured.')
      await expect(close).toBeInViewport({ ratio: 1 })
      coming = await close.boundingBox()
      expect(coming).not.toBeNull()
    } finally {
      hold.resolve()
      await ipad.unrouteAll({ behavior: 'wait' })
    }
    await expect(sheet).toContainText('Measured.')
    expect(await close.boundingBox()).toEqual(coming)
    const looks = await ipad.evaluate(() => ({
      corner: getComputedStyle(document.querySelector('.ask-sheet .bottom-sheet')!)
        .borderTopLeftRadius,
      tint: getComputedStyle(document.querySelector('.ask-sheet .bottom-sheet__tint')!).display,
    }))
    expect(looks).toEqual({ corner: '0px', tint: 'none' })
    await shot(ipad, 'phone-sheet')

    // Turned sideways it stands at the side, and back upright at the foot: each width has its own
    // way in, but the sheet is in already, and does not come in again from either. Read as the
    // width takes hold, when a way in played again would be running.
    const ways = () =>
      sheet.evaluate((node) => {
        const { animationName: names, animationDuration: times } = getComputedStyle(node)
        const timed = times.split(', ').map((time) => parseFloat(time) > 0)
        const css = node.getAnimations().filter((one) => one instanceof CSSAnimation)
        return {
          in: names.split(', ').filter((_, at) => timed[at]),
          again: css.filter((one) => one.playState === 'running').length,
        }
      })
    const turned = async (size: { width: number; height: number }, way: string) => {
      await ipad.setViewportSize(size)
      let seen = await ways()
      await expect.poll(async () => (seen = await ways()).in).toEqual([way])
      expect(seen.again).toBe(0)
    }
    expect(await ways()).toEqual({ in: ['from-foot'], again: 0 })
    await turned({ width: 852, height: 393 }, 'from-right')
    await turned({ width: 393, height: 852 }, 'from-foot')

    // Opened in chat, the chat opens right over Home with the answer, without leaving Home.
    await ipad.evaluate(() => localStorage.setItem('tldraw-sync.view.draw', 'sketch'))
    await sheet.getByRole('button', { name: 'Open in chat' }).click()
    await expect(ipad).toHaveURL(`${origin}/`)
    const chat = ipad.getByRole('complementary', { name: 'Chat' })
    await expect(chat).toContainText('Measured.', { timeout: navigation_ms })
    await shot(ipad, 'phone-chat')
  })
})
