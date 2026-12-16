// Workflows are behind a flag (src/shared/features.ts). On, Home has a Workflows tab: empty, it
// says how one comes; with workflows, a line each with Play, a long name kept within its line,
// a run that failed opening to its agent's steps, the When sheet with its three choices, Edit
// opening a new conversation with one line for the agent, the run on Home named by its
// workflow, at an iPad's sizes and a phone's. Every part of a line but Play opens it, and a tap
// outside an open sheet puts it away, unless its chat holds typed words. Switched off on the
// computer, its route is not there and the page shows nothing of it, its runs among the asks
// neither.
//
// Run: bun run build && bunx playwright test tests/workflows.e2e.ts

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hosts_stop } from './agent_processes'
import { expect, test, type Page } from './journey'
import { shot_checked } from './layout_faults'
import {
  board_pad,
  command,
  field,
  ipad_landscape,
  ipad_portrait,
  navigation_ms,
  start_disposable,
} from './whiteboard_board'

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
    // No week column, nor chevron: the bars say the week, and the count is in the line's name.
    await expect(list.locator('.workflows__heads')).not.toContainText(/this week/i)
    await expect(list.getByText(/this week/i).filter({ visible: true })).toHaveCount(0)
    await expect(list.locator('.workflows__chevron')).toHaveCount(0)
    await expect(row.getByRole('button', { name: /, 1 run this week$/ })).toBeVisible()
    await shot(ipad, '1-list-ipad-wide')
    await row_opens_whole(ipad, list, 'Log workout')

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
      (await asked('GET')).body.workflows.find((one: { id: string }) => one.id === links)?.schedule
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
    await expect(row.getByText('1 run this week')).toBeVisible()
    await shot(ipad, '5-list-ipad-upright')
    await when_seen(ipad, row, '5b-when-ipad-upright')
    await ipad.setViewportSize(phone)
    await expect(row).toBeVisible()
    await name_within(ipad, row)
    expect(await pans(ipad)).toBe(false)
    await row_opens_whole(ipad, list, 'Log workout')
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

    // A tap outside a sheet, at each size. Play there still runs the workflow whose schedule
    // has ended, and leaves the sheet as it was.
    await home.getByRole('tab', { name: /^Workflows/ }).click()
    const old_run = async () =>
      (await asked('GET')).body.runs.find(
        (run: { workflow: string; outcome: unknown }) =>
          run.workflow === old && run.outcome === null,
      )
    const played_old = async () => {
      await ended_row.getByRole('button', { name: 'Run Old digest' }).click()
      await expect.poll(async () => (await old_run())?.phase).not.toBeUndefined()
      expect((await asked('POST', { action: 'stop', run: (await old_run()).id })).status).toBe(200)
      await expect(ended_row.getByRole('button', { name: 'Run Old digest' })).toBeVisible({
        timeout: navigation_ms,
      })
    }
    await ipad.setViewportSize(ipad_landscape)
    await outside_tapped(ipad, list, { rows: true, played: played_old })
    await ipad.setViewportSize(ipad_portrait)
    await outside_tapped(ipad, list, { rows: true, played: null })
    await ipad.setViewportSize(phone)
    await outside_tapped(ipad, list, { rows: false, played: null })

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

// Every part of a line but Play opens its sheet: its far left, just beside Play's target, and
// its right edge over Play, where a chevron once stood and opened nothing. Each time, the sheet
// is put away again.
async function row_opens_whole(page: Page, list: ReturnType<Page['locator']>, name: string) {
  const row = list.getByRole('listitem').filter({ hasText: name })
  const sheet = page.getByRole('group', { name })
  const line = (await row.boundingBox())!
  const play = (await row.locator('.workflows__play').boundingBox())!
  const points = [
    { x: line.x + 2, y: line.y + line.height / 2 },
    { x: play.x - 4, y: play.y + play.height / 2 },
    { x: line.x + line.width - 2, y: line.y + 3 },
  ]
  for (const at of points) {
    await page.mouse.click(at.x, at.y)
    await expect(sheet, `a tap at ${at.x}, ${at.y} opens ${name}`).toBeVisible()
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(sheet).toHaveCount(0)
  }
}

// With a workflow's sheet open: a tap on another line opens that one, Play on a line plays and
// leaves the sheet, words typed in its chat keep it open through a tap outside, and with the chat
// empty a tap outside puts it away. On an iPad held upright the sheet lies over the lines' ends,
// Play among them, and on a phone over all of them: there only what shows is tapped.
async function outside_tapped(
  page: Page,
  list: ReturnType<Page['locator']>,
  reach: { rows: boolean; played: (() => Promise<void>) | null },
) {
  const sheet = page.getByRole('group', { name: long_name })
  const release = page.getByRole('group', { name: 'Release check' })
  // Pressed near its start, which the sheet leaves in view where it lies over the page.
  const opened = (name: RegExp) =>
    list.getByRole('button', { name }).click({ position: { x: 24, y: 16 } })
  await opened(/^Check broken links/)
  await expect(sheet).toBeVisible()

  if (reach.rows) {
    await opened(/^Release check/)
    await expect(release).toBeVisible()
    await expect(sheet).toHaveCount(0)

    if (reach.played !== null) await reach.played()

    await expect(release).toBeVisible()
    await tap_outside(page, list)
    await expect(release).toHaveCount(0)
    await opened(/^Check broken links/)
  }

  await sheet.getByRole('button', { name: 'Edit' }).click()
  await expect(field(page)).toContainText('Change the workflow', { timeout: navigation_ms })
  await field(page).fill('Run it on Mondays too')
  await tap_outside(page, list)
  await expect(sheet).toBeVisible()
  await expect(field(page)).toContainText('Run it on Mondays too')
  await field(page).fill('')
  await tap_outside(page, list)
  await expect(sheet).toHaveCount(0)
  await opened(/^Check broken links/)
  await tap_outside(page, list)
  await expect(sheet).toHaveCount(0)
}

// A tap on the page where nothing is: under the lines, or on a phone, where the sheet covers
// them, in the shade above it.
async function tap_outside(page: Page, list: ReturnType<Page['locator']>) {
  const size = page.viewportSize()!

  if (size.width < 760) return page.mouse.click(size.width / 2, 6)

  const lines = (await list.boundingBox())!
  await page.mouse.click(lines.x + 40, lines.y + lines.height + 24)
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

// A workflow's own model: chosen on its sheet from what this computer's Claude offers, and
// kept; cleared back to the board's agent; and played, a fresh agent of that model and level
// takes the run alone, answers, and leaves the board. The Claude here is the fake one.
test('a workflow runs with a model of its own, by a fresh agent that leaves after', async ({
  browser,
}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-model-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agents = [
    '[Claude]',
    `start = "${fake}"`,
    'permissions = "never-ask"',
    `folder = "${root}"`,
  ]
  fs.writeFileSync(path.join(config, 'agents.toml'), [...agents, ''].join('\n'))
  const env_keys = ['XDG_CONFIG_HOME', 'TLDRAW_SYNC_WARM_AGENTS'] as const
  const saved = Object.fromEntries(env_keys.map((key) => [key, process.env[key]]))
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  const context = await browser.newContext({ viewport: ipad_landscape, hasTouch: true })
  const page = await context.newPage()

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Models')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    const members = () =>
      command(root, 'whiteboard-members', '--session', session).members as unknown[]
    expect(members()).toEqual([])
    await page.goto(`http://127.0.0.1:${port}/draw`)
    const asked = asker(page)
    const recipe = 'Which model?'
    const added = await asked('POST', {
      action: 'add',
      name: 'Model check',
      board: session,
      recipe,
    })
    expect(added.status).toBe(200)
    const id = added.body.workflow.id as string
    const thinking = async () =>
      (await asked('GET')).body.workflows.find((one: { id: string }) => one.id === id)?.thinking
    await model_chosen(page, thinking)

    // Played with its own model: a fresh agent answers as that model, then leaves.
    const opus = { agent: 'Claude', model: 'opus', effort: 'high' }
    expect((await asked('POST', { action: 'change', id, thinking: opus })).status).toBe(200)
    const played = await asked('POST', { action: 'play', id, key: 'model-run' })
    expect(played.status).toBe(200)
    const run = async () =>
      (await asked('GET')).body.runs.find((one: { workflow: string }) => one.workflow === id)
    await expect.poll(async () => (await run())?.outcome?.outcome, { timeout: 90_000 }).toBe('done')
    expect((await run()).outcome.output).toContain('I work with opus.')
    await expect.poll(members, { timeout: navigation_ms }).toEqual([])
  } finally {
    await context.close()
    hosts_stop(root)

    for (const key of env_keys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }

    fs.rmSync(root, { recursive: true, force: true })
  }
})

// On the sheet, at each size: the Model row says the board's agent; Opus at High is chosen with
// the board's own Start row and kept; then the board's agent is chosen again, and it is cleared.
async function model_chosen(page: Page, thinking: () => Promise<unknown>) {
  const home = page.getByRole('main', { name: 'Home' })
  await home.getByRole('tab', { name: /^Workflows/ }).click()
  const sheets = [
    { size: ipad_landscape, name: 'ipad-wide' },
    { size: ipad_portrait, name: 'ipad-upright' },
    { size: phone, name: 'phone' },
  ]

  for (const { size, name } of sheets) {
    await page.setViewportSize(size)
    await home.getByRole('button', { name: /^Model check/ }).click({ position: { x: 24, y: 16 } })
    const sheet = page.getByRole('group', { name: 'Model check' })
    const row = sheet.getByRole('button', { name: /^Model/ })
    await expect(row).toContainText('Board’s agent')
    await row.click()
    const choice = page.getByRole('group', { name: 'Model' })
    await expect(choice.getByRole('radio', { name: /Board’s agent/ })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await choice.getByRole('button', { name: /^Model: / }).click()
    await choice.getByRole('radio', { name: /^Opus/ }).click()
    await choice.getByRole('button', { name: /^Thinking: / }).click()
    await choice.getByRole('radio', { name: /^High/ }).click()
    await shot(page, `9-model-${name}`)
    await choice.getByRole('button', { name: 'Use Claude' }).click()
    await expect(row).toContainText('Opus, Thinking High')
    await expect.poll(thinking).toEqual({ agent: 'Claude', model: 'opus', effort: 'high' })
    await shot(page, `9b-model-set-${name}`)

    // Opened again, Opus at High is still ticked; the board's agent clears it.
    await row.click()
    await expect(choice.getByRole('button', { name: /^Model: / })).toHaveText(/Opus/)
    await expect(choice.getByRole('button', { name: /^Thinking: / })).toHaveText(/High/)
    await choice.getByRole('radio', { name: /Board’s agent/ }).click()
    await expect(row).toContainText('Board’s agent')
    await expect.poll(thinking).toBeNull()
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(sheet).toHaveCount(0)
  }
}
