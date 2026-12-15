// Workflows are behind a flag (src/shared/features.ts). On, Home has a Workflows tab: empty, it
// says how one comes; with workflows, a line each with Play, a long name kept within its line,
// a run that failed opening to its agent's steps, the When sheet with its three choices, Edit
// opening a new conversation with one line for the agent, the run on Home named by its
// workflow, at an iPad's sizes and a phone's. Switched off on the computer, its route is not
// there and the page shows nothing of it, its runs among the asks neither.
//
// Run: bun run build && bunx playwright test tests/workflows.e2e.ts

import fs from 'node:fs'
import { expect, test, type Page } from './journey'
import { shot_checked } from './layout_faults'
import { board_pad, field, ipad_landscape, ipad_portrait, navigation_ms } from './whiteboard_board'

test.use({ trace: 'off' })

const phone = { width: 390, height: 844 }
// WORKFLOWS_SHOTS=<folder> keeps a copy of each screen for an audit against the designs.
const shots = process.env.WORKFLOWS_SHOTS ?? null
const long_name = 'Check broken links across the landing page and all the docs'

// The record for the person, and a copy where an auditor compares it with the designs.
async function shot(page: Page, name: string) {
  await shot_checked(page, `${name}.png`)

  if (shots === null) return

  fs.mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: `${shots}/${name}.png` })
}

// As the page writes: with the board's generation (client/page_generation.ts).
function asker(page: Page) {
  return (method: string, body?: unknown) =>
    page.evaluate(
      async ({ method, body }) => {
        const generation = document.documentElement.dataset.boardGeneration
        const answer = await fetch('/api/workflows', {
          method,
          headers: {
            'content-type': 'application/json',
            ...(generation === undefined ? {} : { 'x-board-generation': generation }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        return { status: answer.status, body: await answer.json() }
      },
      { method, body },
    )
}

// Nothing on the page reaches past its right edge.
const pans = (page: Page) =>
  page.evaluate(() => document.scrollingElement!.scrollWidth > window.innerWidth)

test('workflows show on Home when on, and switched off nothing of them is there', async ({
  browser,
}) => {
  await board_pad(browser, async ({ ipad, cli, bound, file, session, origin }) => {
    // On for everyone: nothing to switch on first.
    expect(cli('feature-list').features).toContainEqual(
      expect.objectContaining({ name: 'workflows', on: true }),
    )
    await ipad.setViewportSize(ipad_landscape)
    await ipad.goto(`${origin}/draw`)
    const home = ipad.getByRole('main', { name: 'Home' })
    const tab = home.getByRole('tab', { name: /^Workflows/ })
    await tab.click()
    const empty = home.getByRole('region', { name: 'Empty' })
    await expect(empty).toContainText('No workflows yet')
    // The hint is one line on an iPad: it was held to 480 wide and broke in two.
    const hint = await empty.locator('p').evaluate((p) => ({
      height: p.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(p).lineHeight),
    }))
    expect(hint.height).toBeLessThan(hint.line * 1.5)
    await shot(ipad, '0-empty-ipad-wide')

    const asked = asker(ipad)
    const add = async (name: string, schedule: unknown) => {
      const recipe = `${name}: do it and report back in one line.`
      const added = await asked('POST', { action: 'add', name, board: session, recipe, schedule })
      expect(added.status).toBe(200)
      return added.body.workflow.id as string
    }
    const links = await add(long_name, { days: [5], minute: 18 * 60 })
    const release = await add('Release check', null)
    await add('Log workout', null)
    // A schedule whose last day has passed: it has ended, and Play still runs it.
    const old = await add('Old digest', { days: [1], minute: 9 * 60, until: day_of(-10) })

    // A run of the first fails, having said two steps on the way.
    const played = await asked('POST', { action: 'play', id: links, key: 'first' })
    expect(played.body.run).toMatchObject({ phase: 'started' })
    const [event] = bound('poll').events
    const ack = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(ack('--state', 'received')).toBe('success')
    expect(ack('--state', 'working', '--message', 'Looked for the preview host')).toBe('success')
    expect(ack('--state', 'working', '--message', 'Connection refused on port 4321')).toBe(
      'success',
    )
    const failure = 'Could not reach the preview host. Start it, then run again.'
    expect(ack('--state', 'failed', '--message', failure)).toBe('success')
    const ended = async () =>
      (await asked('GET')).body.runs.find((run: { workflow: string }) => run.workflow === links)
        ?.outcome?.outcome
    await expect.poll(ended, { timeout: navigation_ms }).toBe('failed')

    // An agent plays another, by its binding: the run is said to be the agent's.
    const by_agent = command_bound(cli, file)('workflow-play', '--id', release)
    expect(by_agent).toMatchObject({ code: 'workflow_played' })
    const [agent_event] = bound('poll').events
    for (const state of ['received', 'updated']) {
      const said = ['--state', state, ...(state === 'updated' ? ['--message', 'All green'] : [])]
      expect(bound('ack', '--event', agent_event.id, ...said).status).toBe('success')
    }
    const agent_run = async () =>
      (await asked('GET')).body.runs.find((run: { workflow: string }) => run.workflow === release)
    await expect.poll(async () => (await agent_run())?.outcome?.outcome).toBe('done')
    const agent = (await agent_run()).by
    expect(agent.kind).toBe('agent')

    // The list: a line each with Play, the long name kept to its line.
    const list = home.getByRole('region', { name: 'Workflows' })
    const row = list.getByRole('listitem').filter({ hasText: long_name })
    await expect(row).toContainText('Failed', { timeout: navigation_ms })
    await expect(list.getByRole('listitem')).toHaveCount(4)
    await expect(list.getByRole('button', { name: 'Run Release check' })).toBeVisible()
    await expect(row).toContainText('Fridays 6 pm')
    await expect(list.getByRole('listitem').filter({ hasText: 'Log workout' })).toContainText(
      'Manual',
    )
    await expect(home).not.toContainText('paused')
    await expect(tab).toHaveText('Workflows4')
    const ended_row = list.getByRole('listitem').filter({ hasText: 'Old digest' })
    await expect(ended_row).toContainText('Ended')
    await name_within(ipad, row)
    expect(await pans(ipad)).toBe(false)
    await shot(ipad, '1-list-ipad-wide')

    // The failed workflow's sheet: the failure, Investigate, and its run opening to its steps.
    await row.getByRole('button', { name: new RegExp(`^${long_name}`) }).click()
    const sheet = ipad.getByRole('group', { name: long_name })
    await expect(sheet.getByRole('button', { name: 'Investigate' })).toBeVisible()
    await expect(sheet).toContainText(failure)
    const runs = sheet.getByRole('region', { name: 'Recent runs' })
    await runs.getByRole('button').first().click()
    const log = runs.getByRole('group', { name: 'Work log' })
    await expect(log).toContainText('Connection refused on port 4321')
    await expect(log).toContainText('Looked for the preview host')
    await expect(runs.getByRole('listitem').first()).toContainText('You')
    await expect(sheet.getByRole('switch')).toHaveCount(0)
    await expect(sheet).not.toContainText('Chain')
    await shot(ipad, '2-failed-sheet-ipad-wide')

    // When: Manual is always on; the schedule is switched off and saved, then on again.
    await sheet.getByRole('button', { name: /^When/ }).click()
    const when = ipad.getByRole('group', { name: 'When' })
    const manual = when.getByRole('group', { name: 'Manual' })
    await expect(manual).toContainText('Play on Home')
    await expect(manual).toContainText('On, always')
    const scheduled = when.getByRole('switch', { name: /On a schedule/ })
    await expect(scheduled).toHaveAttribute('aria-checked', 'true')
    await expect(when.getByRole('button', { name: 'Friday' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(when).toContainText('Fridays at 6 pm')
    await expect(when).toContainText(long_name)
    await expect(when.getByRole('button', { name: 'Back' })).toHaveCount(0)
    await expect(when.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
    await expect(when.getByRole('radio')).toHaveCount(0)
    for (const gone of ['After another workflow', 'In your own words', 'After a merge']) {
      await expect(when).not.toContainText(gone)
    }
    await shot(ipad, '3-when-ipad-wide')
    const schedule = async () =>
      (await asked('GET')).body.workflows.find((one: { id: string }) => one.id === links)
        ?.schedule
    const friday = { days: [5], minute: 18 * 60 }

    // Switched off, it keeps its days and time; switched on again, they come back.
    await scheduled.click()
    await expect(scheduled).toHaveAttribute('aria-checked', 'false')
    await expect(when.getByRole('group', { name: 'Days' })).toHaveCount(0)
    await shot(ipad, '3b-when-off-ipad-wide')
    await when.getByRole('button', { name: 'Done' }).click()
    await expect.poll(schedule).toMatchObject({ ...friday, on: false })
    await expect(sheet.getByRole('button', { name: /^When/ })).toContainText('Manual')
    await sheet.getByRole('button', { name: /^When/ }).click()
    await expect(scheduled).toHaveAttribute('aria-checked', 'false')
    await scheduled.click()
    await expect(when.getByRole('button', { name: 'Friday' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(when.locator('.workflow-when__well').first()).toHaveText('6 pm')
    await when.getByRole('button', { name: 'Done' }).click()
    await expect.poll(schedule).toMatchObject({ ...friday, on: true, from: null, until: null })
    await expect(sheet.getByRole('button', { name: /^When/ })).toContainText('Fridays 6 pm')

    // Its first and last days, each said in words, saved, and one cleared again.
    await sheet.getByRole('button', { name: /^When/ }).click()
    const [from, until] = [day_of(1), day_of(60)]
    await when.getByLabel('From', { exact: true }).fill(from)
    await when.getByLabel('Until', { exact: true }).fill(until)
    await expect(when.getByRole('button', { name: 'Clear Until' })).toBeVisible()
    await expect(when.locator('.workflow-when__note')).toContainText('Fridays at 6 pm, ')
    await expect(when).not.toContainText(until)
    await shot(ipad, '3c-when-window-ipad-wide')
    await when.getByRole('button', { name: 'Done' }).click()
    await expect.poll(schedule).toMatchObject({ ...friday, on: true, from, until })
    await sheet.getByRole('button', { name: /^When/ }).click()
    await when.getByRole('button', { name: 'Clear From' }).click()
    await when.getByRole('button', { name: 'Done' }).click()
    await expect.poll(schedule).toMatchObject({ ...friday, on: true, from: null, until })

    // Edit opens a new conversation in the sheet: one plain line for the agent in its composer,
    // and nothing of the board's earlier talk, the workflow's run among it.
    await sheet.getByRole('button', { name: 'Edit' }).click()
    await expect(field(ipad)).toContainText(`Change the workflow ${long_name}:`, {
      timeout: navigation_ms,
    })
    await expect(field(ipad)).not.toContainText(links)
    const pane = ipad.locator('.workflow-sheet__pane')
    await expect(pane.locator('.chat__run')).toHaveCount(0)
    await expect(pane.locator('.chat__switch')).toBeHidden()
    await expect(pane.locator('.chat__day')).toBeHidden()
    await shot(ipad, '4-edit-chat-ipad-wide')
    await ipad.getByRole('button', { name: 'Close' }).click()

    // An iPad held upright, then a phone: the same lines, said over two or three.
    await ipad.setViewportSize(ipad_portrait)
    await expect(row).toBeVisible()
    await name_within(ipad, row)
    expect(await pans(ipad)).toBe(false)
    await shot(ipad, '5-list-ipad-upright')
    await when_seen(ipad, row, '5b-when-ipad-upright')
    await ipad.setViewportSize(phone)
    await expect(row).toBeVisible()
    await name_within(ipad, row)
    expect(await pans(ipad)).toBe(false)
    await shot(ipad, '6-list-phone')
    await when_seen(ipad, row, '6b-when-phone')
    // The run the agent started says so, by the agent's name.
    await list.getByRole('button', { name: /^Release check/ }).click()
    const release_sheet = ipad.getByRole('group', { name: 'Release check' })
    await expect(release_sheet.getByRole('region', { name: 'Recent runs' })).toContainText(
      agent.name,
    )
    await shot(ipad, '7-sheet-phone')
    await ipad.getByRole('button', { name: 'Close' }).click()

    // Investigate asks the agent one plain line; left unsent, the line goes with the sheet.
    await row.getByRole('button', { name: new RegExp(`^${long_name}`) }).click()
    await sheet.getByRole('button', { name: 'Investigate' }).click()
    await expect(field(ipad)).toContainText(`Why did ${long_name} fail?`, {
      timeout: navigation_ms,
    })
    await shot(ipad, '7c-investigate-phone')
    await ipad.getByRole('button', { name: 'Close' }).click()

    // The latest run waits on Home to be checked, named by its workflow, and its sheet says the
    // workflow asked, not the person.
    await home.getByRole('tab', { name: 'Overview' }).click()
    const now = home.getByRole('region', { name: 'Now' })
    await expect(now).toContainText('Release check', { timeout: navigation_ms })
    await expect(now).not.toContainText('Run the workflow')
    await now.getByText('Release check').click()
    const asked_sheet = ipad.locator('.ask-sheet:has([data-place="workflow-mark"])')
    await expect(asked_sheet.locator('[data-place="workflow-mark"]')).toContainText(
      'Workflow Release check',
    )
    await expect(asked_sheet).not.toContainText('Why did')
    await shot(ipad, '7b-ask-phone')
    await asked_sheet.getByRole('button', { name: 'Close' }).click()

    // Play still runs the workflow whose schedule has ended.
    await home.getByRole('tab', { name: /^Workflows/ }).click()
    await ended_row.getByRole('button', { name: 'Run Old digest' }).click()
    const old_run = async () =>
      (await asked('GET')).body.runs.find((run: { workflow: string }) => run.workflow === old)
    await expect.poll(async () => (await old_run())?.phase).not.toBeUndefined()
    expect((await asked('POST', { action: 'stop', run: (await old_run()).id })).status).toBe(200)

    // Off: at the next look the tab is gone, and the route with it, and the run is not on Home.
    expect(cli('feature-off', '--name', 'workflows')).toMatchObject({ code: 'feature_off' })
    await ipad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(home.getByRole('tab', { name: /^Workflows/ })).toHaveCount(0)
    await expect(ipad.locator('[data-place^="workflow"]')).toHaveCount(0)
    await expect(home).not.toContainText('Release check')
    await expect(home).not.toContainText('Run the workflow')
    expect((await asked('GET')).status).toBe(404)
    expect(cli('feature-list').features).toContainEqual(
      expect.objectContaining({ name: 'workflows', on: false }),
    )
    await shot(ipad, '8-off-phone')
  })
})

// A long name keeps within its line: no wider than the line that holds it, nor the screen. The
// page may still be settling into a new size, so it is asked until it has.
async function name_within(page: Page, row: ReturnType<Page['locator']>) {
  const name = row.locator('.workflows__name')
  const fits = () =>
    name.evaluate((node) => {
      const words = node.getBoundingClientRect()
      const line = node.closest('li')!.getBoundingClientRect()
      return (
        words.right <= line.right + 1 &&
        line.right <= window.innerWidth &&
        node.scrollWidth <= node.clientWidth + 1
      )
    })
  await expect.poll(fits).toBe(true)
}

// A workflow command as a bound agent gives it, through its binding.
const command_bound =
  (cli: (...args: string[]) => any, file: string) =>
  (action: string, ...args: string[]) =>
    cli(action, '--binding', file, ...args)

// A day this many days from today on this computer's calendar, as a date field holds it.
function day_of(ahead: number): string {
  const day = new Date()
  day.setDate(day.getDate() + ahead)
  const month = String(day.getMonth() + 1).padStart(2, '0')
  return `${day.getFullYear()}-${month}-${String(day.getDate()).padStart(2, '0')}`
}

// The When sheet of a line, looked at and put away as it was.
async function when_seen(page: Page, row: ReturnType<Page['locator']>, name: string) {
  await row.getByRole('button', { name: /^Check broken links/ }).click()
  await page.getByRole('button', { name: /^When/ }).click()
  const when = page.getByRole('group', { name: 'When' })
  await expect(when.getByLabel('Until', { exact: true })).toBeAttached()
  expect(await pans(page)).toBe(false)
  await shot(page, name)
  await when.getByRole('button', { name: 'Done' }).click()
  await page.getByRole('button', { name: 'Close' }).click()
}
