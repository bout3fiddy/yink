// Workflows are behind a flag (src/shared/features.ts). On, Home has a Workflows tab: empty, it
// says how one comes; with workflows, a line each with Play, a long name kept within its line.
// Every run is a fresh agent of the workflow's own model (the fake Claude here), which leaves
// after: a run that fails opens to its agent's steps; one running shows that agent's work live,
// with Stop, on its line and its sheet. The sheet is the page's one sheet: a change of tab puts
// it away and nothing opens under it. When and Model have their way back and save what is set;
// the model is ticked and saved as it is pressed. Edit and Investigate start one agent of their
// own, on a board with an agent or none, put the line in that agent's composer, and end it with
// the sheet. Every agent Start offers is a choice, Antigravity too, and a run on its Gemini model
// at a level starts agy at that level's variant. At an iPad's sizes and a phone's, by touch.
// Switched off on the computer, its route is not there and the page shows nothing of it, its runs
// among the asks neither.
//
// Run: bun run build && bunx playwright test tests/workflows.e2e.ts

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { process_alive } from '../src/server/server_state'
import { host_pids, hosts_stop } from './agent_processes'
import { expect, test, type BrowserContext, type Locator, type Page } from './journey'
import { shot_checked } from './layout_faults'
import {
  chat_pill,
  command,
  field,
  home_line,
  ipad_landscape,
  ipad_portrait,
  navigation_ms,
  panel_arrived,
  pill_name,
  start_disposable,
} from './whiteboard_board'

// Each case owns its board and processes, so either Chromium worker can take it.
test.describe.configure({ mode: 'parallel' })
test.use({ trace: 'off', actionTimeout: 20_000 })

const phone = { width: 390, height: 844 }
// WORKFLOWS_SHOTS=<folder> keeps a copy of each screen for an audit against the designs.
const shots = process.env.WORKFLOWS_SHOTS ?? null
const long_name = 'Check broken links across the landing page and all the docs'
const failure = 'Could not reach the preview host. Start it, then run again.'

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

type Asker = ReturnType<typeof asker>

// Nothing on the page reaches past its right edge.
const pans = (page: Page) =>
  page.evaluate(() => document.scrollingElement!.scrollWidth > window.innerWidth)

type Board = {
  page: Page
  root: string
  session: string
  asked: Asker
  members: () => string[]
  cli: (...args: string[]) => any
}

// A disposable computer whose one agent is the fake Claude (and, asked, a stand-in Antigravity
// after it), a board on it with no agent, and a touch screen at the size given, on Home.
async function models_board(
  browser: import('@playwright/test').Browser,
  journey: (board: Board) => Promise<void>,
  more: 'antigravity' | null = null,
) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workflows-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agents = ['[Claude]', `start = "${fake}"`, 'permissions = "never-ask"', `folder = "${root}"`]
  if (more === 'antigravity') agents.push('', ...antigravity(root))
  fs.writeFileSync(path.join(config, 'agents.toml'), [...agents, ''].join('\n'))
  const env_keys = ['XDG_CONFIG_HOME', 'TLDRAW_SYNC_WARM_AGENTS'] as const
  const saved = Object.fromEntries(env_keys.map((key) => [key, process.env[key]]))
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  let context: BrowserContext | undefined
  try {
    context = await browser.newContext({ viewport: ipad_landscape, hasTouch: true })
    const page = await context.newPage()
    await start_disposable(root)
    const cli = (...args: string[]) => command(root, ...args)
    const created = cli('session-create', '--name', 'Website')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    const members = () =>
      (cli('whiteboard-members', '--session', session).members as { label: string }[]).map(
        (one) => one.label,
      )
    expect(members()).toEqual([])
    await page.goto(`http://127.0.0.1:${port}/`)
    await journey({ page, root, session, asked: asker(page), members, cli })
  } finally {
    try {
      await computer_stop(root, context)
    } finally {
      for (const key of env_keys) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }
}

// A stand-in for Antigravity's agy: it lists Gemini 4 Neon at four levels, names itself Fern,
// and answers anything else with the model it was started with.
function antigravity(root: string) {
  const file = path.join(root, 'agy')
  const variants = ['High', 'XHigh', 'Medium', 'Low'].map(
    (level) => `gemini-4-neon-${level.toLowerCase()}\tGemini 4 Neon (${level})`,
  )
  const answer = (words: string) =>
    `echo '{"event":"result","result":{"status":"SUCCESS","response":"'"${words}"'"}}'`
  const program = [
    '#!/bin/sh',
    'if [ "$1" = models ]; then',
    "cat <<'EOF'",
    ...variants,
    'EOF',
    'exit 0',
    'fi',
    'model=default',
    'while [ $# -gt 0 ]; do [ "$1" = --model ] && model="$2"; shift; done',
    'echo \'{"event":"init","conversation_id":"testing"}\'',
    'while read -r line; do',
    '  case "$line" in',
    `    *"Choose a name"*) ${answer('Fern')} ;;`,
    `    *) ${answer('I work with $model.')} ;;`,
    '  esac',
    'done',
  ]
  fs.writeFileSync(file, program.join('\n') + '\n', { mode: 0o700 })
  return ['[Antigravity]', `start = "${file}"`, 'permissions = "never-ask"', `folder = "${root}"`]
}

// Hosts write as they leave. The detached board must stop too, before its
// directory goes away, even if a browser or agent failed to close.
async function computer_stop(root: string, context?: BrowserContext) {
  try {
    try {
      await context?.close()
    } finally {
      const hosts = host_pids(root)
      hosts_stop(root)
      const remaining = () => hosts.filter(process_alive)
      await expect.poll(remaining, { timeout: 15_000, intervals: [100] }).toEqual([])
    }
  } finally {
    expect(command(root, 'stop').status).toBe('success')
  }
}

async function add(asked: Asker, session: string, name: string, recipe: string, when?: unknown) {
  const schedule = when ?? null
  const added = await asked('POST', { action: 'add', name, board: session, recipe, schedule })
  expect(added.status).toBe(200)
  return added.body.workflow as { id: string; thinking: unknown }
}

const run_of = async (asked: Asker, id: string) =>
  (await asked('GET')).body.runs.find((run: { workflow: string }) => run.workflow === id)

const workflow_of = async (asked: Asker, id: string) =>
  (await asked('GET')).body.workflows.find((one: { id: string }) => one.id === id)

// A run played, and waited for until it has ended as asked.
async function played(asked: Asker, id: string, key: string, outcome: string) {
  expect((await asked('POST', { action: 'play', id, key })).status).toBe(200)
  await expect
    .poll(async () => (await run_of(asked, id))?.outcome?.outcome, { timeout: 90_000 })
    .toBe(outcome)
}

test('every run is a fresh agent: a failed one opens to its steps, and the list says it', async ({
  browser,
}) => {
  await models_board(browser, async ({ page, session, asked, members, cli }) => {
    expect(cli('feature-list').features).toContainEqual(
      expect.objectContaining({ name: 'workflows', on: true }),
    )
    const home = page.getByRole('main', { name: 'Home' })
    const tab = home.getByRole('tab', { name: /^Workflows/ })
    await tab.click()
    const empty = home.getByRole('region', { name: 'Empty' })
    await expect(empty).toContainText('No workflows yet')
    const hint = await empty.locator('p').evaluate((p) => ({
      height: p.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(p).lineHeight),
    }))
    expect(hint.height).toBeLessThan(hint.line * 1.5)
    await shot(page, '0-empty-ipad-wide')

    // Added with no model, a workflow has the default: the computer's Claude.
    const links = await add(asked, session, long_name, `fail: ${failure}`, {
      days: [5],
      minute: 18 * 60,
    })
    expect(links.thinking).toMatchObject({ agent: 'Claude' })
    const release = await add(asked, session, 'Release check', 'All green?')
    await add(asked, session, 'Log workout', 'Note the workout.')
    await add(asked, session, 'Old digest', 'Digest.', {
      days: [1],
      minute: 9 * 60,
      until: day_of(-10),
    })

    // Its run is a fresh agent's, never the board's, and it leaves after: the board has none.
    await played(asked, links.id, 'first', 'failed')
    const run = await run_of(asked, links.id)
    expect(run.agent).toEqual(expect.any(String))
    expect(run.outcome.output).toContain('preview host')
    await expect.poll(members, { timeout: navigation_ms }).toEqual([])
    await played(asked, release.id, 'first', 'done')

    const list = home.getByRole('region', { name: 'Workflows' })
    const row = list.getByRole('listitem').filter({ hasText: long_name })
    await expect(row).toContainText('Failed', { timeout: navigation_ms })
    await expect(list.getByRole('listitem')).toHaveCount(4)
    await expect(row).toContainText('Fridays 6 pm')
    await expect(list.getByRole('listitem').filter({ hasText: 'Log workout' })).toContainText(
      'Manual',
    )
    await expect(tab).toHaveText('Workflows4')
    await expect(list.getByRole('listitem').filter({ hasText: 'Old digest' })).toContainText(
      'Ended',
    )
    // The two weeks are Home's own bars, the failed day in rose.
    await expect(row.locator('.work__bars .work__bar[data-failed]')).toHaveCount(1)
    await columns_aligned(list)
    await name_within(row)
    expect(await pans(page)).toBe(false)
    await shot(page, '1-list-ipad-wide')

    // The failed sheet: the failure, Investigate, and its run, the agent that ran it named,
    // opening to its steps under the chat's own fold, its times the chat's.
    await row.getByRole('button', { name: new RegExp(`^${long_name}`) }).click()
    const sheet = page.getByRole('group', { name: long_name })
    await expect(sheet.getByRole('button', { name: 'Investigate' })).toBeVisible()
    await expect(sheet.locator('.workflow-sheet__failed')).toHaveText(/^Failed /)
    // Why it failed is said once: the run's title, the run open under Recent runs.
    await expect(sheet.getByText(failure, { exact: true })).toHaveCount(1)
    await expect(sheet).not.toContainText('Board’s agent')
    const runs = sheet.getByRole('region', { name: 'Recent runs' })
    const first = runs.getByRole('listitem').first()
    await expect(first).toContainText(run.agent)
    await expect(first).toContainText(/Today \d\d:\d\d/)
    const opener = first.getByRole('button').first()
    await expect(opener).toHaveAttribute('aria-expanded', 'true')
    await expect(first.locator('.home__fold[data-open]')).toHaveCount(1)
    const log = runs.getByRole('group', { name: 'Work log' })
    // A failed run's steps carry no tick: only work done is ticked.
    await expect(log.locator('.chat__work-tick')).toHaveCount(0)
    await log.getByRole('button', { name: /^Show 2 steps/ }).click()
    await expect(log).toContainText('Looked for the preview host')
    for (const time of await log.locator('time').allTextContents()) {
      expect(time).toMatch(/^\d\d:\d\d$/)
    }
    await expect(page.locator('.workflow-sheet__fold-disc')).toHaveCount(0)
    await shot(page, '2-failed-sheet-ipad-wide')

    // The app opened again lands on the tab it was left on.
    await page.reload()
    await expect(home.getByRole('tab', { name: /^Workflows/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )

    // An iPad held upright, then a phone: the same lines, said over two or three.
    await page.setViewportSize(ipad_portrait)
    await expect(row).toBeVisible()
    await name_within(row)
    await columns_aligned(list)
    expect(await pans(page)).toBe(false)
    await expect(row.getByText('1 run this week')).toBeVisible()
    // One order on every line: the board, how it stands, when it runs, this week's count.
    const order = (name: string) =>
      list
        .getByRole('listitem')
        .filter({ hasText: name })
        .locator('.workflows__meta')
        .evaluate((meta) => (meta as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
    expect(await order(long_name)).toBe('Website Failed just now Fridays 6 pm 1 run this week')
    expect(await order('Release check')).toBe('Website Manual 1 run this week')
    await shot(page, '5-list-ipad-upright')
    await page.setViewportSize(phone)
    await expect(row).toBeVisible()
    await name_within(row)
    expect(await pans(page)).toBe(false)
    await row_opens_whole(page, list, 'Log workout')
    // A short line: its name, then how it stands beside its bars and Play, no line of their own.
    const short = list.getByRole('listitem').filter({ hasText: 'Log workout' })
    expect((await short.boundingBox())!.height).toBeLessThanOrEqual(100)
    const bars = (await short.locator('.workflows__bars').boundingBox())!
    const meta = (await short.locator('.workflows__meta').boundingBox())!
    expect(bars.y).toBeLessThan(meta.y + meta.height)
    await shot(page, '6-list-phone')

    // Off: at the next look the tab is gone, and the route with it, and the run is not on Home.
    expect(cli('feature-off', '--name', 'workflows')).toMatchObject({ code: 'feature_off' })
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(home.getByRole('tab', { name: /^Workflows/ })).toHaveCount(0)
    await expect(page.locator('[data-place^="workflow"]')).toHaveCount(0)
    await expect(home).not.toContainText('Release check')
    expect((await asked('GET')).status).toBe(404)
  })
})

test('a page too old to read the workflows says so, and Reload brings them', async ({ browser }) => {
  await models_board(browser, async ({ page, session, asked }) => {
    const home = page.getByRole('main', { name: 'Home' })
    await add(asked, session, 'Release check', 'All green?')
    const tab = home.getByRole('tab', { name: /^Workflows/ })
    await expect(tab).toHaveText('Workflows1')
    await tab.click()
    const said = home.getByText('Yink has a newer version')
    await expect(said).toHaveCount(0)

    // As a newer computer answers: in a way this page does not know.
    await page.route('**/api/workflows*', async (route) => {
      const answer = await route.fetch()
      const body = await answer.json()
      await route.fulfill({ response: answer, json: { ...body, cursor: 'later' } })
    })
    await add(asked, session, long_name, 'Look for broken links.')
    // Opened again, it asks by an ordinary request: a held one goes another way (held_fetch.ts).
    await page.reload()
    await expect(said).toBeVisible()
    await expect(tab).toHaveText('Workflows1')
    for (const [size, name] of [
      [ipad_landscape, 'behind-wide'],
      [phone, 'behind-phone'],
    ] as const) {
      await page.setViewportSize(size)
      // The list of boards folds away where there is no room for it beside Home.
      const boards = page.getByRole('complementary', { name: 'Boards' })
      if (size === phone) await expect(boards).toBeHidden()
      await shot(page, name)
      expect(await pans(page)).toBe(false)
    }

    await page.unroute('**/api/workflows*')
    await home.getByRole('button', { name: 'Reload' }).click()
    await expect(tab).toHaveText('Workflows2')
    await expect(said).toHaveCount(0)
  })
})

test('the sheet is the page’s one: tabs, asks, the shade and the list put it away', async ({
  browser,
}) => {
  await models_board(browser, async ({ page, session, asked }) => {
    const home = page.getByRole('main', { name: 'Home' })
    const release = await add(asked, session, 'Release check', 'All green?')
    await add(asked, session, long_name, 'Look for broken links.')
    await played(asked, release.id, 'first', 'done')
    // Open with both saved workflows. The empty-to-four and phone cases
    // above and below rely on live updates without a reload.
    await page.reload()
    await expect(home.getByRole('tab', { name: /^Workflows/ })).toHaveText('Workflows2')
    const list = home.getByRole('region', { name: 'Workflows' })
    const opened = (name: RegExp) =>
      list.getByRole('button', { name }).click({ position: { x: 24, y: 16 } })
    const sheet = page.getByRole('group', { name: long_name })
    const sheets = page.locator('.bottom-sheet')

    for (const size of [ipad_landscape, ipad_portrait, phone]) {
      await page.setViewportSize(size)
      await home.getByRole('tab', { name: /^Workflows/ }).click()
      // Wide, the tabs stay in sight beside the sheet and take a finger. Narrower the shade
      // lies over them, and the tab is turned as a keyboard turns it.
      const tab_to = (name: string | RegExp) => {
        const tab = home.getByRole('tab', { name })
        return size === ipad_landscape ? tab.click() : tab.dispatchEvent('click')
      }

      // Overview puts it away, and it is not there on coming back.
      await opened(/^Check broken links/)
      await expect(sheet).toBeVisible()
      await tab_to('Overview')
      await expect(sheets).toHaveCount(0)
      await tab_to(/^Workflows/)
      await expect(sheets).toHaveCount(0)

      if (size === phone) {
        await opened(/^Check broken links/)
        await page.mouse.click(size.width / 2, 6)
        await expect(sheet).toHaveCount(0)
      }

      // An ask opened from Overview stands alone, never over or under a workflow's sheet. Opened
      // once, it waits among the answers opened.
      await opened(/^Check broken links/)
      await expect(sheet).toBeVisible()
      await tab_to('Overview')
      await (await home_line(page, /^Release check/)).click()
      await expect(sheets).toHaveCount(1)
      await expect(page.locator('[data-place="workflow-mark"]')).toContainText(
        'Workflow Release check',
      )
      await page.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(sheets).toHaveCount(0)
      await home.getByRole('tab', { name: /^Workflows/ }).click()
      await expect(sheets).toHaveCount(0)
    }

    // Upright, the shade over the lines puts the sheet away and opens nothing under it.
    await page.setViewportSize(ipad_portrait)
    await opened(/^Check broken links/)
    await expect(sheet).toBeVisible()
    // The shade is even: over the list of boards as over the page.
    await settle(page)
    const shaded = (x: number, y: number) =>
      page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.className, [x, y])
    expect(await shaded(100, 600)).toBe('bottom-sheet__tint')
    expect(await shaded(320, 600)).toBe('bottom-sheet__tint')
    await page.mouse.click(60, 400)
    await expect(sheets).toHaveCount(0)

    // Wide, the list's Home puts it away; a line beside it opens another.
    await page.setViewportSize(ipad_landscape)
    await opened(/^Check broken links/)
    await opened(/^Release check/)
    await expect(page.getByRole('group', { name: 'Release check' })).toBeVisible()
    await expect(sheet).toHaveCount(0)
    await page.locator('a.rail__place', { hasText: 'Home' }).click()
    await expect(sheets).toHaveCount(0)
  })
})

test('When and Model have their way back, say what is wrong, and keep what is set', async ({
  browser,
}) => {
  await models_board(browser, async ({ page, session, asked }) => {
    const home = page.getByRole('main', { name: 'Home' })
    const links = await add(asked, session, long_name, 'Look for broken links.', {
      days: [5],
      minute: 18 * 60,
    })
    await home.getByRole('tab', { name: /^Workflows/ }).click()
    const list = home.getByRole('region', { name: 'Workflows' })
    const sheet = page.getByRole('group', { name: long_name })
    const schedule = async () => (await workflow_of(asked, links.id))?.schedule
    const thinking = async () => (await workflow_of(asked, links.id))?.thinking

    for (const [size, name] of [
      [ipad_landscape, 'ipad-wide'],
      [ipad_portrait, 'ipad-upright'],
      [phone, 'phone'],
    ] as const) {
      await page.setViewportSize(size)
      await list.getByRole('button', { name: /^Check broken links/ }).click({
        position: { x: 24, y: 16 },
      })
      const when_row = sheet.getByRole('button', { name: /^When/ })
      await when_row.click()
      const when = page.getByRole('group', { name: 'When' })
      // The schedule said as one sentence, each of its parts a word that opens what sets it.
      await expect(when.locator('.workflow-when__line')).toHaveText(
        'Every Friday at 6 pm, starting today, with no end.',
      )
      await expect(when.getByRole('button', { name: 'Time: 6 pm' })).toBeVisible()
      expect(await pans(page)).toBe(false)
      await shot(page, `3-when-${name}`)
      await when.getByRole('button', { name: /^Days: / }).click()
      await days_one_line(when)
      await days_centred(when)
      await shot(page, `3-when-days-${name}`)
      await when.getByRole('button', { name: /^Time: / }).click()
      await expect(when.getByRole('slider', { name: 'Time' })).toHaveAttribute(
        'aria-valuetext',
        '6 pm',
      )
      await shot(page, `3-when-time-${name}`)
      await when.getByRole('button', { name: /^Days: / }).click()

      // Back saves what was set, as Done does.
      const days = (await schedule()).days as number[]
      await when.getByRole('button', { name: 'Monday', exact: true }).click()
      await expect(when.locator('.workflow-when__line').first()).toContainText('Every Monday')
      await when.getByRole('button', { name: 'Back' }).click()
      const toggled = days.includes(1) ? days.filter((d) => d !== 1) : [...days, 1].sort()
      await expect.poll(async () => (await schedule()).days).toEqual(toggled)
      await expect(sheet.getByRole('region', { name: 'Recent runs' })).toBeVisible()

      // The cross saves it too, and the sheet goes as it was, never turning to its detail.
      await when_row.click()
      await when.getByRole('button', { name: /^Days: / }).click()
      await when.getByRole('button', { name: 'Monday', exact: true }).click()
      const turned = await closed_showing(page, 'Recent runs')
      expect(turned).toBe(false)
      await expect.poll(async () => (await schedule()).days).toEqual(days)

      // Model: the computer's agents as Start offers them, the one in use ticked, its model
      // checked in its list; a press saves it at once.
      await list.getByRole('button', { name: /^Check broken links/ }).click({
        position: { x: 24, y: 16 },
      })
      await sheet.getByRole('button', { name: /^Model/ }).click()
      const model = page.getByRole('group', { name: 'Model' })
      await expect(model).not.toContainText('Board’s agent')
      // No press of its own at a row's end: a model pressed is the choice.
      await expect(model.getByRole('button', { name: /^Use / })).toHaveCount(0)
      await model.getByRole('button', { name: /^Model: / }).click()
      await expect(model.getByRole('radio', { checked: true })).toHaveCount(1)
      await shot(page, `4-model-${name}`)
      await model.getByRole('radio', { name: /^Sonnet/ }).click()
      await expect.poll(thinking).toEqual({ agent: 'Claude', model: 'sonnet', effort: null })
      await model.getByRole('button', { name: /^Model: / }).click()
      await expect(model.getByRole('radio', { name: /^Sonnet/ })).toHaveAttribute(
        'aria-checked',
        'true',
      )
      await expect(model.getByRole('radio', { checked: true })).toHaveCount(1)
      await model.getByRole('radio', { name: /^Opus/ }).click()
      // Opus is kept, with its own thinking, before High is chosen over it.
      await expect.poll(thinking).toMatchObject({ agent: 'Claude', model: 'opus' })
      await model.getByRole('button', { name: /^Thinking: / }).click()
      await model.getByRole('radio', { name: /^High/ }).click()
      await expect.poll(thinking).toEqual({ agent: 'Claude', model: 'opus', effort: 'high' })
      await model.getByRole('button', { name: 'Back' }).click()
      await expect(sheet.getByRole('button', { name: /^Model/ })).toContainText(
        'Opus, Thinking High',
      )
      await page.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(sheet).toHaveCount(0)
    }

    // A window whose first day is after its last, or a last day passed, says so, and Done
    // keeps the sheet until it is right.
    await page.setViewportSize(ipad_landscape)
    await list.getByRole('button', { name: /^Check broken links/ }).click({
      position: { x: 24, y: 16 },
    })
    await sheet.getByRole('button', { name: /^When/ }).click()
    const when = page.getByRole('group', { name: 'When' })
    // Two weeks open under the last day's word; a day gone cannot be chosen.
    await when.getByRole('button', { name: 'Stops: no end' }).click()
    await expect(when.getByRole('radio', { checked: true })).toHaveText('No end')
    await when.getByRole('radio', { name: /^When it’s done/ }).click()
    await expect(when.getByRole('button', { name: 'Stops: it’s done' })).toBeVisible()
    await expect(when.getByRole('group', { name: 'Last day' })).toHaveCount(0)
    await shot(page, '5-when-stops-done-ipad-wide')
    await when.getByRole('radio', { name: 'On a date' }).click()
    const last = when.getByRole('group', { name: 'Last day' })
    await last.getByRole('button', { name: said_of(day_of(1)), exact: true }).click()
    await shot(page, '5-when-last-day-ipad-wide')
    await when.getByRole('button', { name: 'First day: today' }).click()
    const first = when.getByRole('group', { name: 'First day' })
    await first.getByRole('button', { name: 'Week after' }).click()
    await first.getByRole('button', { name: said_of(day_of(9)), exact: true }).click()
    const note = when.locator('.workflow-when__note')
    await expect(note).toHaveText('The first day is after the last.')
    await expect(note).toHaveAttribute('role', 'alert')
    await when.getByRole('button', { name: 'Done' }).click()
    await expect(when).toBeVisible()
    // Said once, and gone once it is put right: the first day today again.
    await expect(when.getByRole('alert')).toHaveCount(1)
    await first.getByRole('button', { name: 'Week before' }).click()
    await first.getByRole('button', { name: said_of(day_of(0)), exact: true }).click()
    await expect(when.getByRole('alert')).toHaveCount(0)
    await when.getByRole('button', { name: /^Stops: / }).click()
    await expect(when.getByRole('radio', { checked: true })).toHaveText('On a date')
    await when.getByRole('radio', { name: 'No end' }).click()
    await when.getByRole('button', { name: 'Done' }).click()
    await expect.poll(async () => (await schedule()).until).toBeNull()

    // Several times a day: a press on the arc adds a bead, one drawn off it is dropped, and the
    // keys do the same. The sentence counts them.
    await sheet.getByRole('button', { name: /^When/ }).click()
    await when.getByRole('button', { name: 'Time: 6 pm' }).click()
    const beads = when.getByRole('slider', { name: 'Time' })
    const drawn = when.getByRole('group', { name: 'Times' })
    const at_minute = async (minute: number, out = 0) => {
      const box = (await drawn.boundingBox())!
      const angle = Math.PI * (1 - minute / (24 * 60))
      const [x, y] = [163 + (132 + out) * Math.cos(angle), 150 - (132 + out) * Math.sin(angle)]
      return [box.x + (x / 326) * box.width, box.y + (y / 160) * box.height] as const
    }
    await expect(async () => {
      const before = await drawn.boundingBox()
      await page.waitForTimeout(100)
      expect(await drawn.boundingBox()).toEqual(before)
    }).toPass()
    for (const minute of [6 * 60, 9 * 60 + 45, 14 * 60]) {
      await page.mouse.click(...(await at_minute(minute)))
    }
    await expect(beads).toHaveCount(4)
    await expect(when.getByRole('button', { name: /: 4 times$/ })).toBeVisible()
    await shot(page, '6-when-times-ipad-wide')
    await page.mouse.move(...(await at_minute(14 * 60)))
    await page.mouse.down()
    await page.mouse.move(...(await at_minute(15 * 60)), { steps: 4 })
    await page.mouse.up()
    await expect(when.locator('[aria-valuetext="3 pm"]')).toBeVisible()
    await page.mouse.move(...(await at_minute(6 * 60)))
    await page.mouse.down()
    await page.mouse.move(...(await at_minute(6 * 60, -80)), { steps: 4 })
    await page.mouse.up()
    await expect(beads).toHaveCount(3)
    await when.locator('[aria-valuetext="3 pm"]').focus()
    await page.keyboard.press('ArrowRight')
    await expect(when.locator('[aria-valuetext="3:15 pm"]')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(when.locator('[aria-valuetext="6:15 pm"]')).toBeFocused()
    await page.keyboard.press('Delete')
    await expect(beads).toHaveCount(3)
    await page.setViewportSize(phone)
    await expect(page.getByRole('complementary', { name: 'Boards' })).toBeHidden()
    await when.getByRole('button', { name: 'Every few hours' }).click()
    await expect(beads).toHaveCount(6)
    await shot(page, '6-when-few-hours-phone')
    await when.getByRole('button', { name: 'Set times' }).click()
    await expect(beads).toHaveCount(3)
    await shot(page, '6-when-times-phone')
    await page.setViewportSize(ipad_landscape)
    await when.getByRole('button', { name: 'Done', exact: true }).click()
    await expect
      .poll(async () => (await schedule()).also)
      .toEqual([15 * 60 + 15, 18 * 60])
    await expect(sheet.getByRole('button', { name: /^When/ })).toContainText('Fridays, 3 times')

    // Until it is done: its agent ends it, the sheet says why, and chosen again it begins anew.
    await sheet.getByRole('button', { name: /^When/ }).click()
    await when.getByRole('button', { name: 'Stops: no end' }).click()
    await when.getByRole('radio', { name: /^When it’s done/ }).click()
    await when.getByRole('button', { name: 'Done', exact: true }).click()
    await expect.poll(async () => (await schedule()).done).toEqual({ at_ms: null, why: null })
    await asked('POST', { action: 'done', id: links.id, why: 'No link is broken.' })
    await expect(sheet.getByRole('button', { name: /^When/ })).toContainText('Done')
    await sheet.getByRole('button', { name: /^When/ }).click()
    await expect(note).toContainText(': No link is broken.')
    await page.setViewportSize(phone)
    await when.getByRole('button', { name: 'Stops: it’s done' }).click()
    await shot(page, '5-when-stopped-phone')
    await when.getByRole('radio', { name: 'On a date' }).click()
    await expect(when.getByRole('group', { name: 'Last day' })).toBeVisible()
    // The tick stays with what the sentence says until a day is pressed.
    await expect(when.getByRole('radio', { checked: true })).toContainText('When it’s done')
    await shot(page, '5-when-stops-date-phone')
    await when.getByRole('radio', { name: /^When it’s done/ }).click()
    await expect(note).toHaveCount(0)
    await when.getByRole('button', { name: 'Done', exact: true }).click()
    await expect.poll(async () => (await schedule()).done).toEqual({ at_ms: null, why: null })
    await page.setViewportSize(ipad_landscape)

    // Played with its own model: a fresh agent answers as that model, then leaves.
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    const check = await add(asked, session, 'Model check', 'Which model?')
    const opus = { agent: 'Claude', model: 'opus', effort: 'high' }
    expect((await asked('POST', { action: 'change', id: check.id, thinking: opus })).status).toBe(
      200,
    )
    await played(asked, check.id, 'model-run', 'done')
    expect((await run_of(asked, check.id)).outcome.output).toContain('I work with opus.')
    // A workflow always has a model: none is refused.
    const cleared = await asked('POST', { action: 'change', id: check.id, thinking: null })
    expect(cleared.status).toBe(400)
  })
})

test('Antigravity is a Model choice as on Start, and a run on it starts agy at its level', async ({
  browser,
}) => {
  await models_board(
    browser,
    async ({ page, session, asked }) => {
      const home = page.getByRole('main', { name: 'Home' })
      const check = await add(asked, session, 'Gemini check', 'Which model?')
      // The default stays the first agent Start offers: Claude.
      expect(check.thinking).toMatchObject({ agent: 'Claude' })
      await home.getByRole('tab', { name: /^Workflows/ }).click()
      const list = home.getByRole('region', { name: 'Workflows' })
      const sheet = page.getByRole('group', { name: 'Gemini check' })
      const thinking = async () => (await workflow_of(asked, check.id))?.thinking

      for (const [size, name] of [
        [ipad_landscape, 'ipad-wide'],
        [phone, 'phone'],
      ] as const) {
        await page.setViewportSize(size)
        await list.getByRole('button', { name: /^Gemini check/ }).click({
          position: { x: 24, y: 16 },
        })
        await sheet.getByRole('button', { name: /^Model/ }).click()
        const model = page.getByRole('group', { name: 'Model' })
        // Start's rows, in Start's order: Claude, then Antigravity.
        const rows = model.locator('.chat__start-row')
        await expect(rows).toHaveCount(2)
        await expect(rows.last()).toContainText('Antigravity')
        expect(await pans(page)).toBe(false)
        await shot(page, `4-model-antigravity-${name}`)
        await page.getByRole('button', { name: 'Close', exact: true }).click()
        await expect(sheet).toHaveCount(0)
      }

      // Neon at Extra high, pressed as on Start, is saved at once.
      const open = { position: { x: 24, y: 16 } }
      await list.getByRole('button', { name: /^Gemini check/ }).click(open)
      await sheet.getByRole('button', { name: /^Model/ }).click()
      const gemini = page.getByRole('group', { name: 'Model' }).getByRole('listitem').last()
      await gemini.getByRole('button', { name: /^Thinking:/ }).click()
      await gemini.getByRole('radio', { name: /^Extra high/ }).click()
      const neon = expect.stringMatching(/^gemini-4-neon-/)
      await expect.poll(thinking).toEqual({ agent: 'Antigravity', model: neon, effort: 'xhigh' })
      await page.getByRole('button', { name: 'Close', exact: true }).click()

      // Played, a fresh agy takes the run at that level's own model, answers, and leaves.
      await played(asked, check.id, 'gemini-run', 'done')
      const run = await run_of(asked, check.id)
      expect(run.outcome.output).toContain('I work with gemini-4-neon-xhigh.')
    },
    'antigravity',
  )
})

test('a running run shows its agent at work, live, with Stop, as Home and the chat do', async ({
  browser,
}) => {
  await models_board(browser, async ({ page, session, asked, members }) => {
    const home = page.getByRole('main', { name: 'Home' })
    const slow = await add(asked, session, 'Slow audit', 'slow: audit every page.')
    await home.getByRole('tab', { name: /^Workflows/ }).click()
    const list = home.getByRole('region', { name: 'Workflows' })

    // Run pressed on the open sheet: the run opens as it starts, its agent's work in it.
    await list.getByRole('button', { name: /^Slow audit/ }).click({ position: { x: 24, y: 16 } })
    const started = page.getByRole('group', { name: 'Slow audit' })
    await started.getByRole('button', { name: 'Run', exact: true }).click()
    const live = started.getByRole('group', { name: 'Work log' })
    await expect(live).toContainText('Wait for the slow thing', { timeout: 90_000 })
    await expect(started.getByRole('button', { name: 'Run', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await expect.poll(async () => (await run_of(asked, slow.id))?.agent, { timeout: 90_000 })
      .toEqual(expect.any(String))
    const agent = (await run_of(asked, slow.id)).agent as string
    const row = list.getByRole('listitem').filter({ hasText: 'Slow audit' })
    await expect(row).toContainText(agent, { timeout: navigation_ms })
    await expect(row).toContainText('Wait for the slow thing', { timeout: navigation_ms })

    for (const size of [ipad_landscape, phone]) {
      await page.setViewportSize(size)
      await list.getByRole('button', { name: /^Slow audit/ }).click({ position: { x: 24, y: 16 } })
      const sheet = page.getByRole('group', { name: 'Slow audit' })
      const log = sheet.getByRole('group', { name: 'Work log' })
      await expect(log).toContainText('Wait for the slow thing', { timeout: navigation_ms })
      await expect(log).not.toContainText('Working on it.')
      // One Stop, with the work, as the chat has it.
      await expect(log.getByRole('button', { name: 'Stop' })).toBeVisible()
      await expect(sheet.getByRole('button', { name: 'Stop' })).toHaveCount(1)
      await shot(page, `6-running-${size === phone ? 'phone' : 'ipad-wide'}`)
      await page.getByRole('button', { name: 'Close', exact: true }).click()
    }

    // Stop from the run's own tray ends it stopped, and its agent leaves.
    await list.getByRole('button', { name: /^Slow audit/ }).click({ position: { x: 24, y: 16 } })
    await page.getByRole('group', { name: 'Work log' }).getByRole('button', { name: 'Stop' }).click()
    await expect
      .poll(async () => (await run_of(asked, slow.id))?.outcome?.outcome, { timeout: 60_000 })
      .toBe('stopped')
    await expect.poll(members, { timeout: navigation_ms }).toEqual([])

    // Stopped, it says so in a word, with no full stop and no tick on its steps.
    const stopped = page.getByRole('group', { name: 'Slow audit' })
    const ended = stopped.getByRole('region', { name: 'Recent runs' }).getByRole('listitem').first()
    await expect(ended.locator('.workflow-sheet__run-title')).toHaveText('Stopped', {
      timeout: navigation_ms,
    })
    await expect(stopped).not.toContainText('Stopped.')
    await expect(stopped.locator('.chat__work-tick')).toHaveCount(0)
  })
})

// Edit and Investigate are the board's chat, kept to the chats begun from them: started with the
// chat's own Start, each agent told its workflow (and run), and still there when the panel is
// opened again. The board's other agents, such as a run's at work, are not shown there.
test('Edit and Investigate are the board chat, kept to their own chats, which stay', async ({
  browser,
}) => {
  await models_board(browser, async ({ page, session, asked, members }) => {
    const home = page.getByRole('main', { name: 'Home' })
    const links = await add(asked, session, long_name, `fail: ${failure}`)
    const release = await add(asked, session, 'Release check', 'All green?')
    await played(asked, links.id, 'first', 'failed')
    const slow = await add(asked, session, 'Slow audit', 'slow: audit every page.')
    expect((await asked('POST', { action: 'play', id: slow.id, key: 'busy' })).status).toBe(200)
    await expect.poll(async () => (await run_of(asked, slow.id))?.agent, { timeout: 90_000 })
      .toEqual(expect.any(String))
    const busy = (await run_of(asked, slow.id)).agent as string
    await page.reload()
    await home.getByRole('tab', { name: /^Workflows/ }).click()
    const list = home.getByRole('region', { name: 'Workflows' })
    const row = (name: string) =>
      list.getByRole('button', { name: new RegExp('^' + name.slice(0, 12)) })
    // A sheet slides in as it opens: pressed before it has arrived, a press and its lift can
    // fall either side of a frame, and the lift lands where the button no longer is. Turned to
    // Edit or Investigate, the panel stands: it does not come in again.
    const open = async (name: string, button: 'Edit' | 'Investigate') => {
      await row(name).click({ position: { x: 24, y: 16 } })
      const detail = page.getByRole('group', { name })
      await panel_arrived(detail)
      await detail.getByRole('button', { name: button }).click()
      const panel = page.getByRole('group', { name: button, exact: true })
      expect(await panel.evaluate((sheet) => sheet.getAnimations().length)).toBe(0)
      return panel
    }
    const send = async (words: string) => {
      await field(page).fill(words)
      await page.getByRole('button', { name: 'Send', exact: true }).click()
    }
    const said = (words: string) => new RegExp(`You said: (@\\S+ )?${words}`)
    const abouts: unknown[] = []
    page.on('request', (request) => {
      if (request.url().includes('/agent/start')) abouts.push(request.postDataJSON()?.about)
    })

    // Nothing begun from Edit yet: the chat's own Start, none of the board's other agents, and
    // nothing put in the field.
    const edit = await open('Release check', 'Edit')
    await edit.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', {
      timeout: navigation_ms,
    })
    expect(abouts).toEqual([{ workflow: release.id }])
    await expect(field(page)).toHaveText('')
    await expect(edit).not.toContainText(busy)
    const agent = (await pill_name(page).textContent())!.trim()
    await shot(page, '7-edit-chat-ipad-wide')
    await send('Say hello')
    await expect(edit).toContainText(said('Say hello'), { timeout: navigation_ms })

    // Put away, its agent stays; opened again, it is on Edit, its chat as it was, and goes on.
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    expect(members()).toEqual(expect.arrayContaining([busy, agent]))
    await row('Release check').click({ position: { x: 24, y: 16 } })
    const again = page.getByRole('group', { name: 'Edit', exact: true })
    await panel_arrived(again)
    await expect(again).toContainText(said('Say hello'), { timeout: navigation_ms })
    await expect(pill_name(page)).toHaveText(agent)
    await send('And again')
    await expect(again).toContainText(said('And again'), { timeout: navigation_ms })
    await expect(again).toContainText(said('Say hello'))
    expect(abouts).toHaveLength(1)
    await page.getByRole('button', { name: 'Close', exact: true }).click()

    // Investigate of another workflow begins its own chat, told the run; Edit's is not there.
    await page.setViewportSize(phone)
    const investigate = await open(long_name, 'Investigate')
    await investigate.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', {
      timeout: navigation_ms,
    })
    const failed = await run_of(asked, links.id)
    expect(abouts.at(-1)).toEqual({ workflow: links.id, run: failed.id })
    await expect(investigate).not.toContainText('Say hello')
    await expect(investigate).not.toContainText(agent)
    await shot(page, '8-investigate-phone')
  })
})

test('on a phone a run folds in place, and a long recipe is cut clean under the title', async ({
  browser,
}) => {
  await models_board(browser, async ({ page, session, asked }) => {
    const home = page.getByRole('main', { name: 'Home' })
    const recipe = Array.from(
      { length: 24 },
      (_, n) => `${n + 1}. Check the page and say what is broken there, if anything is.`,
    ).join('\n')
    const long = await add(asked, session, 'Update documentation', `fail: ${failure}`)
    expect(
      (await asked('POST', { action: 'change', id: long.id, recipe: `${recipe}\nfail: no` }))
        .status,
    ).toBe(200)
    await played(asked, long.id, 'first', 'failed')
    await page.setViewportSize(phone)
    await home.getByRole('tab', { name: /^Workflows/ }).click()
    // The page reads the workflows every few seconds: the line says the run once it has read it.
    const line = home.getByRole('button', { name: /^Update documentation/ })
    await expect(line).toHaveAccessibleName(/Failed/, { timeout: navigation_ms })
    await line.click()
    const sheet = page.getByRole('group', { name: 'Update documentation' })
    // Measured once it is up: rising, what is under the title moves as it is read.
    await panel_arrived(sheet)
    const body = sheet.locator('.bottom-sheet__body')
    const recipe_box = sheet.locator('.workflow-sheet__recipe')
    const top = async (box: Locator) => (await box.boundingBox())!.y
    // However long the recipe, what to do with it comes first: Investigate and Edit are in sight
    // unscrolled, under the title and not cut by it, and the recipe follows them.
    const shown = (await body.boundingBox())!
    for (const name of ['Investigate', 'Edit']) {
      const button = (await sheet.getByRole('button', { name, exact: true }).boundingBox())!
      expect(button.y).toBeGreaterThanOrEqual(shown.y - 1)
      expect(button.y + button.height).toBeLessThanOrEqual(shown.y + shown.height + 1)
    }
    const edit_top = await top(sheet.getByRole('button', { name: 'Edit', exact: true }))
    expect(await top(recipe_box)).toBeGreaterThan(edit_top)
    await expect(sheet).not.toHaveAttribute('data-scrolled')

    // Scrolled to its runs, the cut under the head has its rule.
    const runs = sheet.getByRole('region', { name: 'Recent runs' })
    await runs.scrollIntoViewIfNeeded()
    await expect(page.locator('.bottom-sheet[data-scrolled]')).toHaveCount(1)
    const ruled = await sheet
      .locator('.bottom-sheet__head')
      .evaluate((head) => getComputedStyle(head).boxShadow)
    expect(ruled).not.toBe('none')

    // A run opens in place, its work in sight above the foot, and folds without a jump.
    const opener = runs.getByRole('button').first()
    // Its last run failed: it is open from the start. Folded, then opened again.
    await expect(opener).toHaveAttribute('aria-expanded', 'true')
    await opener.click()
    await expect(runs.getByRole('group', { name: 'Work log' })).toHaveCount(0)
    await settle(page)
    await opener.click()
    const log = runs.getByRole('group', { name: 'Work log' })
    await expect(log).toBeVisible()
    await settle(page)
    const room = (await body.boundingBox())!
    const seen = (await log.boundingBox())!
    expect(seen.y + seen.height).toBeLessThanOrEqual(room.y + room.height + 1)
    const at = await top(opener)
    await opener.click()
    await expect(log).toHaveCount(0)
    await settle(page)
    expect(Math.abs((await top(opener)) - at)).toBeLessThanOrEqual(2)
    await shot(page, '9-folded-phone')
  })
})

// A long name keeps within its line: no wider than the line that holds it, nor the screen.
async function name_within(row: Locator) {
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

// The heads stand over their columns: each line's bars start where "Two weeks" does.
async function columns_aligned(list: Locator) {
  const heads = list.locator('.workflows__heads')

  if (!(await heads.isVisible())) return

  const head = await list.locator('.workflows__col-bars').boundingBox()
  const bars = await list.locator('.workflows__bars').evaluateAll((all) =>
    all.map((one) => one.getBoundingClientRect().left),
  )
  for (const left of bars) expect(Math.abs(left - head!.x)).toBeLessThanOrEqual(1)
}

// Every part of a line but Play opens its sheet: its far left, beside Play, and its right edge.
async function row_opens_whole(page: Page, list: Locator, name: string) {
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

// The week stands on one line.
async function days_one_line(when: Locator) {
  const tops = await when
    .getByRole('group', { name: 'Days' })
    .getByRole('button')
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top))
  expect(tops).toHaveLength(7)
  expect(new Set(tops).size).toBe(1)
}

// Each day's word stands in the middle of its button.
async function days_centred(when: Locator) {
  const off = await when
    .getByRole('group', { name: 'Days' })
    .getByRole('button')
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const range = document.createRange()
        range.selectNodeContents(button)
        const words = range.getBoundingClientRect()
        const box = button.getBoundingClientRect()
        return Math.max(
          Math.abs(words.left + words.width / 2 - (box.left + box.width / 2)),
          Math.abs(words.top + words.height / 2 - (box.top + box.height / 2)),
        )
      }),
    )
  for (const by of off) expect(by).toBeLessThanOrEqual(1.5)
}

// The sheet closed by its cross, watched frame by frame as it goes: whether it showed these
// words on the way.
function closed_showing(page: Page, words: string) {
  return page.evaluate((words) => {
    const close = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (one) => one.getAttribute('aria-label') === 'Close' && one.closest('.bottom-sheet'),
    )!
    close.click()
    return new Promise<boolean>((done) => {
      const until = performance.now() + 600
      let seen = false
      const look = () => {
        const sheets = [...document.querySelectorAll('.bottom-sheet')]
        seen ||= sheets.some((sheet) => sheet.textContent?.includes(words))

        if (performance.now() < until) requestAnimationFrame(look)
        else done(seen)
      }
      look()
    })
  }, words)
}

// Whatever glides has come to rest.
const settle = (page: Page) =>
  page.waitForFunction(
    () => document.getAnimations().every((one) => one.playState !== 'running'),
    undefined,
    { timeout: 5_000 },
  )

// A day this many days from today on this computer's calendar, as a date field holds it.
// A day as the sheet says it, "23 Dec", with its year where it is not this one.
function said_of(date: string): string {
  const at = Date.parse(`${date}T12:00:00Z`)
  const year = date.startsWith(`${new Date().getFullYear()}-`)
  const format = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(year ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  })
  return format.format(at)
}

function day_of(ahead: number): string {
  const day = new Date()
  day.setDate(day.getDate() + ahead)
  const month = String(day.getMonth() + 1).padStart(2, '0')
  return `${day.getFullYear()}-${month}-${String(day.getDate()).padStart(2, '0')}`
}
