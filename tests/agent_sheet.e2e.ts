// An agent's sheet, brought up by holding its name: with its gauges switched on it says the
// model, how full the agent's memory is and how much of the plan is left, and End is one small
// word at its foot that asks once. Switched off, the sheet is the question to end it, as before.
// The agent is the stand-in that speaks Claude's stream-json (fake_claude.ts), which says it
// works with Opus 5.5 with 620,000 of a million tokens in mind and 41% of the plan left.
//
// Run: bun run build && npx playwright test tests/agent_sheet.e2e.ts

import { expect, test, type Page } from './journey'
import { hosts_stop } from './agent_processes'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  action_ms,
  answers,
  chat_open,
  chat_pill,
  command,
  field,
  navigation_ms,
  send_button,
  start_disposable,
} from './whiteboard_board'
import { shot_checked } from './layout_faults'


test.use({ contextOptions: { reducedMotion: 'no-preference' } })
test.use({
  trace: 'off',
  actionTimeout: action_ms,
  navigationTimeout: navigation_ms,
})

const joined_ms = 20_000
const phone = { width: 390, height: 844 }
const ipad = { width: 1180, height: 820 }

async function sheet_seen(page: Page, name: string) {
  await chat_pill(page).focus()
  await page.keyboard.press('Shift+F10')
  const sheet = page.getByRole('dialog', { name: 'Pip' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('Claude Opus 5.5')).toBeVisible()
  await expect(sheet.getByText('62% full')).toBeVisible()
  await expect(sheet.getByText('Claude plan')).toBeVisible()
  await expect(sheet.getByText(/^41% left, back in full /)).toBeVisible()
  await expect(sheet).toBeInViewport({ ratio: 1 })
  await shot_checked(page, `${name}.png`)
  return sheet
}

test("an agent's sheet shows its model and what it has left, and End asks once", async ({
  browser,
}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sheet-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agent = [`[Claude]`, `start = "${fake}"`, 'permissions = "ask"', `folder = "${root}"`]
  fs.writeFileSync(path.join(config, 'agents.toml'), agent.join('\n') + '\n')
  const config_before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  const context = await browser.newContext({ viewport: phone, hasTouch: true })
  const page = await context.newPage()

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Agents')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    await page.goto(`http://127.0.0.1:${port}/s/${session}/draw`)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', {
      timeout: joined_ms,
    })
    const dialog = page.locator('dialog.agent-sheet')
    // Its sheet is there as soon as it has joined, before anything is said: what its program
    // said while it chose its name reaches the board once the board knows it (2026-12-16).
    await chat_pill(page).focus()
    await page.keyboard.press('Shift+F10')
    const first = page.getByRole('dialog', { name: 'Pip' })
    await expect(first).toBeVisible({ timeout: joined_ms })
    await first.getByRole('button', { name: 'Done' }).click()
    // The board under the sheet is reached once the sheet has gone.
    await expect(dialog).toHaveCount(0)
    await field(page).fill('Gauges please')
    await send_button(page).click()
    await expect(answers(page, 'Gauges please')).toBeVisible({
      timeout: joined_ms,
    })

    // On a phone it rises from the foot; End asks once, turning the sheet in place to the
    // question, and Cancel keeps the agent.
    const sheet = await sheet_seen(page, 'agent-sheet-phone')
    expect(await dialog.evaluate((one) => getComputedStyle(one).animationName)).toBe('from-foot')
    await sheet.getByRole('button', { name: 'End Pip' }).click()
    const ending = page.getByRole('dialog', { name: 'End Pip?' })
    await expect(ending).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await ending.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true')

    // On an iPad it stands in the middle; Done puts it away, back the way it came, and only
    // then is it gone. Slowed here so that its going is seen.
    await page.setViewportSize(ipad)
    const wide = await sheet_seen(page, 'agent-sheet-ipad')
    expect(await dialog.evaluate((one) => getComputedStyle(one).animationName)).toBe('pop-in')
    await page.evaluate(() => document.documentElement.style.setProperty('--standard', '2s'))
    await wide.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toHaveAttribute('data-leaving', 'true')
    expect(await dialog.evaluate((one) => getComputedStyle(one).animationName)).toBe('pop-out')
    await expect(dialog).toHaveCount(0)
  } finally {
    await context.close()
    hosts_stop(root)
    command(root, 'stop')
    if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = config_before
    fs.rmSync(root, { recursive: true, force: true })
  }
})
