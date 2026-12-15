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
  await board_pad(browser, async ({ ipad, cli, bound, session, origin }) => {
    expect(cli('feature-on', '--name', 'workflows')).toMatchObject({ code: 'feature_on' })
    await ipad.setViewportSize(ipad_landscape)
    await ipad.goto(`${origin}/draw`)
    const home = ipad.getByRole('main', { name: 'Home' })
    const tab = home.getByRole('tab', { name: /^Workflows/ })
    await tab.click()
    await expect(home.getByRole('region', { name: 'Empty' })).toContainText('No workflows yet')
    await shot(ipad, '0-empty-ipad-wide')

    const asked = asker(ipad)
    const add = async (name: string, trigger: unknown, active = true) => {
      const recipe = `${name}: do it and report back in one line.`
      const added = await asked('POST', {
        action: 'add',
        name,
        board: session,
        recipe,
        trigger,
        active,
      })
      expect(added.status).toBe(200)
      return added.body.workflow.id as string
    }
    const links = await add(long_name, { kind: 'schedule', days: [5], minute: 18 * 60 })
    const release = await add('Release check', { kind: 'manual' })
    await add('Log workout', { kind: 'after', workflow: release })
    await add('Old digest', { kind: 'manual' }, false)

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

    // The list: active lines with Play, the paused folded, the long name kept to its line.
    const active = home.getByRole('region', { name: 'Active' })
    const row = active.getByRole('listitem').filter({ hasText: long_name })
    await expect(row).toContainText('Failed', { timeout: navigation_ms })
    await expect(active.getByRole('listitem')).toHaveCount(3)
    await expect(active.getByRole('button', { name: 'Run Release check' })).toBeVisible()
    await expect(home.getByRole('button', { name: '1 paused' })).toBeVisible()
    await expect(tab).toHaveText('Workflows3')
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
    await shot(ipad, '2-failed-sheet-ipad-wide')

    // When: exactly three choices; the schedule chosen; changed to Manual and saved.
    await sheet.getByRole('button', { name: /^When/ }).click()
    const when = ipad.getByRole('group', { name: 'When' })
    const choices = when.getByRole('radiogroup', { name: 'When' }).getByRole('radio')
    await expect(choices).toHaveText([/^Manual/, /^On a schedule/, /^After another workflow/])
    await expect(when.getByRole('radio', { name: /On a schedule/ })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await expect(when.getByRole('button', { name: 'Friday' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(when.getByRole('radio', { name: /^Manual/ })).toContainText('Play on Home')
    await expect(when).toContainText(long_name)
    await expect(when.getByRole('button', { name: 'Back' })).toHaveCount(0)
    await expect(when.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
    await expect(when).not.toContainText('In your own words')
    await expect(when).not.toContainText('After a merge')
    await shot(ipad, '3-when-ipad-wide')
    await when.getByRole('radio', { name: /After another workflow/ }).click()
    await expect(when.getByRole('radiogroup', { name: 'Follows' })).toBeVisible()
    await expect(when.getByRole('radio', { name: /On a schedule/ })).toContainText(
      'Fridays at 6 pm',
    )
    await shot(ipad, '3b-when-after-ipad-wide')
    await when.getByRole('radio', { name: /^Manual/ }).click()
    await when.getByRole('button', { name: 'Done' }).click()
    const trigger = async () =>
      (await asked('GET')).body.workflows.find((one: { id: string }) => one.id === links)?.trigger
        .kind
    await expect.poll(trigger).toBe('manual')
    await expect(sheet.getByRole('button', { name: /^When/ })).toContainText('Manual')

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
    await ipad.setViewportSize(phone)
    await expect(row).toBeVisible()
    await name_within(ipad, row)
    expect(await pans(ipad)).toBe(false)
    await shot(ipad, '6-list-phone')
    await active.getByRole('button', { name: /^Release check/ }).click()
    await expect(ipad.getByRole('group', { name: 'Release check' })).toBeVisible()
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

    // The run waits on Home to be checked, named by its workflow, and its sheet says the
    // workflow asked, not the person.
    await home.getByRole('tab', { name: 'Overview' }).click()
    const now = home.getByRole('region', { name: 'Now' })
    await expect(now).toContainText(long_name, { timeout: navigation_ms })
    await expect(now).not.toContainText('Run the workflow')
    await now.getByText(long_name).click()
    const asked_sheet = ipad.locator('.ask-sheet:has([data-place="workflow-mark"])')
    await expect(asked_sheet.locator('[data-place="workflow-mark"]')).toContainText(
      `Workflow ${long_name}`,
    )
    await expect(asked_sheet).not.toContainText('Why did')
    await shot(ipad, '7b-ask-phone')
    await asked_sheet.getByRole('button', { name: 'Close' }).click()

    // Off: at the next look the tab is gone, and the route with it, and the run is not on Home.
    expect(cli('feature-off', '--name', 'workflows')).toMatchObject({ code: 'feature_off' })
    await ipad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(home.getByRole('tab', { name: /^Workflows/ })).toHaveCount(0)
    await expect(ipad.locator('[data-place^="workflow"]')).toHaveCount(0)
    await expect(home).not.toContainText(long_name)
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
