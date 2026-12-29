import { expect, test, type Locator, type Page } from './journey'
import { held_watch, type Held } from './held_watch'
import { answer_given, answers, chat_open, chat_send, mine } from './whiteboard_board'
import { shot_checked } from './layout_faults'


test.use({ contextOptions: { reducedMotion: 'no-preference' } })
test.use({ trace: 'off' })

const held_chat = (path: string) => path.includes('wait=1') && path.includes('/chat?')

test('an agent’s receipt and answer reach both chats as they are given', async ({
  browser,
  shared_board,
}) => {
  const watched: { page: Page; held: Held[] }[] = []
  const watch = (ipad: Page, stage: Page) => {
    for (const page of [ipad, stage]) watched.push({ page, held: held_watch(page, held_chat) })
  }
  await shared_board.linked(browser, async ({ ipad, stage, bound, root, file, session }) => {
    expect(watched[0]?.page).toBe(ipad)
    expect(watched[1]?.page).toBe(stage)
    await chat_open(stage)
    const waits: number[] = []

    for (const round of [1, 2, 3]) {
      await chat_send(ipad, `Question ${round}`)
      const [event] = bound('poll').events
      expect(bound('ack', '--event', event.id, '--state', 'received').status).toBe('success')

      for (const { page, held } of watched) {
        await expect(mine(page, `Question ${round}`)).toHaveAttribute('data-state', 'received')
        await expect.poll(() => held.some((entry) => entry.text === null)).toBe(true)
      }

      const reply = `Answer ${round}`
      const given_ms = Date.now()
      const told = await answer_given(root, file, event.id, reply)
      expect(told).toMatchObject({ status: 'success', session, event: event.id, state: 'updated' })

      for (const { page, held } of watched) {
        await expect(answers(page, reply)).toBeVisible()
        waits.push(Date.now() - given_ms)
        const bringing = () => held.filter((entry) => entry.text?.includes(reply))
        await expect.poll(() => bringing().length).toBeGreaterThan(0)
        const brought = bringing()
        expect(Math.min(...brought.map((entry) => entry.asked_ms))).toBeLessThanOrEqual(given_ms)
      }

      await expect(mine(stage, `Question ${round}`)).toHaveAttribute('data-state', 'updated')
      await expect(stage.locator('.chat__answer[data-writing="true"]')).toHaveCount(0)
    }

    console.log('answer shown after (ms, iPad then Mac, three rounds):', waits)
  }, { watch })
})

test('an agent’s steps are one row in the tray that opens into the list', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, bound }) => {
    await chat_send(ipad, 'Fix the paste while recording.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    const tray = ipad.getByRole('region', { name: 'At work' })
    const place = tray.locator('.chat__task')
    const title = place.locator('.chat__task-title')
    const under = place.locator('.chat__task-line')
    await expect(place).toHaveCount(1)
    await expect(title).toHaveText('Fix the paste while recording.')
    await expect(under).not.toContainText('step')
    expect(told('--state', 'working', '--message', 'Reading the composer')).toBe('success')
    const line = place.getByRole('status', { name: 'Reading the composer' })
    await expect(line).toBeVisible()
    await expect(title).toHaveText('Reading the composer')
    await expect(under).toHaveText(/, 1 step$/)
    await expect(ipad.getByRole('log', { name: 'Messages' }).getByRole('status')).toHaveCount(0)
    const composer = (await ipad.locator('.chat__composer').boundingBox())!
    const docked = (await tray.locator('.chat__tray').boundingBox())!
    expect(composer.y - (docked.y + docked.height)).toBeGreaterThanOrEqual(0)
    expect(composer.y - (docked.y + docked.height)).toBeLessThan(24)
    const turned = (button: Locator) =>
      button.locator('svg').evaluate((one) => getComputedStyle(one).transform)
    expect(await turned(place.getByRole('button', { name: 'Show 1 message' }))).toBe(
      'matrix(-1, 0, 0, -1, 0, 0)',
    )
    expect(told('--state', 'working', '--message', 'Running the browser tests')).toBe('success')
    await expect(place.getByRole('status', { name: 'Running the browser tests' })).toBeVisible()
    await expect(line).toHaveCount(0)
    await shot_checked(ipad, 'line.png')

    await place.getByRole('status').click()
    await expect(place.locator('.chat__task-asks li')).toHaveText([
      'Fix the paste while recording.',
    ])
    const hide = place.getByRole('button', { name: 'Hide 1 message' })
    await expect.poll(() => turned(hide)).toBe('none')
    await place.getByRole('button', { name: 'Show 2 steps' }).click()
    const list = place.locator('.chat__task-steps li')
    await expect(list).toHaveText([
      /^\d\d:\d\dReading the composer$/,
      /^\d\d:\d\dRunning the browser tests$/,
    ])
    const opening = place.locator('.chat__task-steps-fold')
    expect(await opening.evaluate((one) => one.getAnimations().length)).toBeGreaterThan(0)
    await settled(opening)
    const stop = place.getByRole('button', { name: 'Stop' })
    await squircle_inside(stop, tray.locator('.chat__tray'), true)
    expect(told('--state', 'working', '--message', 'Committing')).toBe('success')
    await expect(list).toHaveCount(3)
    await ipad.screenshot({ path: test.info().outputPath('open.png'), animations: 'disabled' })
    await place.getByRole('button', { name: 'Hide 3 steps' }).click()
    await expect(place.locator('.chat__task-steps')).toBeHidden()
    await expect(place.getByRole('button', { name: 'Show 3 steps' })).toBeVisible()
    await hide.click()
    await expect(place.locator('.chat__task-asks')).toBeHidden()

    expect(told('--state', 'updated', '--message', 'Pasting no longer stops it.')).toBe('success')
    const answer = answers(ipad, 'Pasting no longer stops it.')
    await expect(tray).toHaveCount(0)
    const folded = answer.getByRole('button', { name: /^Show 3 steps, / })
    await expect(folded).toHaveText(/^3 steps, under a minute/)
    await shot_checked(ipad, 'answered.png')
    await folded.click()
    const opened = answer.getByRole('button', { name: 'Hide 3 steps' })
    await expect(opened.locator('li')).toHaveCount(3)
    await expect(opened.locator('.chat__steps-close')).toBeVisible()
  })
})

test('a tray that scrolls fades at an end that holds more, not cutting its lines', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, bound }) => {
    await chat_send(ipad, 'Tidy the tray.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    const many = 24

    for (let index = 1; index <= many; index++) {
      expect(told('--state', 'working', '--message', `Step ${index} of the tidy`)).toBe('success')
    }

    const tray = ipad.getByRole('region', { name: 'At work' })
    await tray.getByRole('button', { name: 'Show 1 message' }).click()
    await tray.getByRole('button', { name: `Show ${many} steps` }).click()
    await expect(tray.locator('.chat__task-steps li')).toHaveCount(many)
    await settled(tray.locator('.chat__task-fold'))
    await settled(tray.locator('.chat__task-steps-fold'))
    const moss = tray.locator('.chat__tray')
    const held = tray.locator('.chat__tray-window')
    const mask = (one: Locator) =>
      one.evaluate((node) => {
        const style = getComputedStyle(node)
        return style.maskImage || style.getPropertyValue('-webkit-mask-image')
      })
    const ends = async (before: boolean, after: boolean) => {
      await expect(held).toHaveAttribute('data-before', String(before))
      await expect(held).toHaveAttribute('data-after', String(after))
    }

    const room = await held.evaluate((one) => ({
      shown: one.clientHeight,
      whole: one.scrollHeight,
      tray: one.parentElement!.scrollHeight - one.parentElement!.clientHeight,
      bar: getComputedStyle(one).scrollbarWidth,
    }))
    expect(room.whole).toBeGreaterThan(room.shown)
    expect(room.bar).toBe('none')
    expect(room.shown).toBeLessThanOrEqual(400)
    expect(room.tray).toBe(0)
    expect(['none', '']).toContain(await mask(moss))
    await ends(false, true)
    const at_top = await mask(held)

    await held.evaluate((one) => one.scrollTo({ top: (one.scrollHeight - one.clientHeight) / 2 }))
    await ends(true, true)
    expect(await mask(held)).not.toBe(at_top)
    await ipad.screenshot({ path: test.info().outputPath('tray-scrolled.png'), animations: 'disabled' })

    await held.evaluate((one) => one.scrollTo({ top: one.scrollHeight }))
    await ends(true, false)

    expect(told('--state', 'working', '--message', 'One more step')).toBe('success')
    await expect(tray.locator('.chat__task-steps li')).toHaveCount(many + 1)
    await ends(true, true)
  })
})

test('a tray of one row that fits does not fade once the row has arrived', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, bound }) => {
    await chat_send(ipad, 'Check the fade.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    expect(told('--state', 'working', '--message', 'Reading the tray')).toBe('success')
    const tray = ipad.getByRole('region', { name: 'At work' })
    await expect(tray.getByRole('status', { name: 'Reading the tray' })).toBeVisible()
    const held = tray.locator('.chat__tray-window')
    await settled(tray.locator('.chat__task'))
    const room = await held.evaluate((one) => ({ shown: one.clientHeight, whole: one.scrollHeight }))
    expect(room.whole).toBe(room.shown)
    await expect(held).toHaveAttribute('data-before', 'false')
    await expect(held).toHaveAttribute('data-after', 'false')
  })
})

test('several requests to one agent stand as one row in the tray', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, bound }) => {
    const words = ['Add videos', 'Tidy the rail', 'Rename the stage', 'Check the paste']

    for (const one of words) await chat_send(ipad, one)

    const events = bound('poll').events
    expect(events).toHaveLength(4)

    for (const [index, event] of events.entries()) {
      const ack = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
      expect(ack('--state', 'received')).toBe('success')
      expect(ack('--state', 'working', '--message', `Step for ${words[index]}`)).toBe('success')
    }

    const tray = ipad.getByRole('region', { name: 'At work' })
    const rows = tray.locator('.chat__task')
    await expect(rows.locator('.chat__task-line')).toHaveText(/, 4 messages, 4 steps$/)
    await expect(rows).toHaveCount(1)
    await expect(rows.locator('.chat__status')).toHaveText('Step for Check the paste')
    await expect(tray.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(1)
    await expect(tray.getByRole('button', { name: /more at work$/ })).toHaveCount(0)
    await ipad.screenshot({
      path: test.info().outputPath('tray-folded.png'),
      animations: 'disabled',
    })
    await tray.getByRole('button', { name: 'Show 4 messages' }).click()
    await expect(rows.locator('.chat__task-asks li')).toHaveText(words)
    await tray.getByRole('button', { name: 'Show 4 steps' }).click()
    await expect(rows.locator('.chat__task-steps li span')).toHaveText(
      words.map((one) => `Step for ${one}`),
    )
    await ipad.screenshot({ path: test.info().outputPath('tray-all.png'), animations: 'disabled' })

    const room = await tray.locator('.chat__tray').evaluate((one) => one.clientHeight)
    expect(room).toBeLessThanOrEqual(400)
  })
})

async function settled(moving: Locator) {
  await moving.evaluate((one) =>
    Promise.allSettled(one.getAnimations().map((motion) => motion.finished)),
  )
}

async function squircle_inside(control: Locator, tray: Locator, cornered = false) {
  const shape = await control.evaluate((one) => {
    const style = getComputedStyle(one)
    const corner = style.getPropertyValue('corner-shape')
    return { radius: parseFloat(style.borderTopRightRadius), corner }
  })
  const box = (await control.boundingBox())!
  const around = (await tray.boundingBox())!
  expect(shape.corner.includes('squircle') || shape.radius < box.width / 2 - 4).toBe(true)
  const side = around.x + around.width - (box.x + box.width)
  expect(side).toBeGreaterThanOrEqual(12)

  if (cornered) expect(Math.abs(box.y - around.y - side)).toBeLessThan(1.5)
}
